import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_ROW_LIMIT, OVERVIEW_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import {
  CODING_DATABASE,
  CodingSessionStore,
  toDirectoryEntries,
} from "@molis-ai/molis-work-plugin-coding";
import { codingLibrary, noEffect } from "./fixtures/coding-sessions.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";

/**
 * C3 的数据层：存储跑在平台借出的 Coding 自己的分区库上（`PluginDatabase`），读同步、写一律先过 `beforeEffect()`。
 * 单元用例用只依赖合同类型的内存库；"真的重开"那一条走宿主真实的服务与文件库。
 */

const BOARD = "board-a";

/** 一个只含 Coding 表的内存库（`coding_*` 外键指向项目根行），和它上面的存储。 */
function open() {
  const database = memoryPluginDatabase(CODING_DATABASE.schema, [BOARD]);
  return { database, store: new CodingSessionStore(database) };
}

test("会话落库并在真正重开数据库之后完整保留", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coding-store-"));
  try {
    const first = codingLibrary(directory, DEMO_PROJECT_ID), store = first.sessions;
    await store.create(noEffect, {
      project_id: DEMO_PROJECT_ID,
      session_id: "s1",
      title: "修好 runtime 连接提示",
      runtime_id: "prologue",
      goal_id: "g1",
      at: "2026-09-19T14:00:00Z",
    });
    await store.setState(noEffect, DEMO_PROJECT_ID, "s1", "waiting-approval", "2026-09-19T15:00:00Z");
    first.close();

    // 换一个连接重开，模拟关掉再打开产品
    const second = codingLibrary(directory, DEMO_PROJECT_ID);
    const reopened = second.sessions.get(DEMO_PROJECT_ID, "s1");
    assert.equal(reopened.title, "修好 runtime 连接提示");
    assert.equal(reopened.state, "waiting-approval");
    assert.equal(reopened.goal_id, "g1");
    assert.equal(reopened.updated_at, "2026-09-19T15:00:00Z");
    assert.equal(reopened.created_at, "2026-09-19T14:00:00Z");
    second.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("关联 Goal 可加可撤，撤掉之后会话还在", async () => {
  const { database, store } = open();
  await store.create(noEffect, { project_id: BOARD, session_id: "s1", title: "无目标", runtime_id: "cli", at: "2026-09-19T14:00:00Z" });
  assert.equal(store.get(BOARD, "s1").goal_id, null);
  assert.equal((await store.setGoal(noEffect, BOARD, "s1", "g9", "2026-09-19T14:10:00Z")).goal_id, "g9");
  assert.equal((await store.setGoal(noEffect, BOARD, "s1", null, "2026-09-19T14:20:00Z")).goal_id, null);
  assert.equal(store.list(BOARD).length, 1, "撤掉关联不等于删掉会话");
  database.close();
});

test("CDSTORE-01/CDSTORE-02: 同一个会话 id 不会被悄悄覆盖", async () => {
  const { database, store } = open();
  const input = { project_id: BOARD, session_id: "s1", title: "第一次", runtime_id: "cli", at: "2026-09-19T14:00:00Z" };
  await store.create(noEffect, input);
  await assert.rejects(store.create(noEffect, { ...input, title: "第二次" }),
    (error: unknown) => error instanceof ActionError && error.code === "coding.session_duplicate" && error.kind === "invalid" && error.message === "会话已存在：s1");
  assert.equal(store.get(BOARD, "s1").title, "第一次");
  database.close();
});

test("归档会话从活动目录移出，直接读取仍保留原执行引用", async () => {
  const { database, store } = open();
  await store.create(noEffect, { project_id: BOARD, session_id: "s1", title: "旧会话", runtime_id: "prologue", at: "2026-09-19T14:00:00Z" });
  await store.setRuntimeSession(noEffect, BOARD, "s1", "runtime-s1", "2026-09-19T15:00:00Z");
  assert.equal((await store.archive(noEffect, BOARD, "s1", "2026-09-19T16:00:00Z")).archived, true);
  assert.equal(store.list(BOARD).length, 0);
  assert.equal(store.get(BOARD, "s1").runtime_session_id, "runtime-s1");
  await assert.rejects(store.archive(noEffect, BOARD, "s1", "2026-09-19T17:00:00Z"), /已归档/);
  await assert.rejects(store.archive(noEffect, BOARD, "s1", "2026-09-19T17:00:00Z"), { code: "coding.session_unknown", message: "会话已归档", kind: "not_found" });
  assert.equal(store.get(BOARD, "s1").runtime_session_id, "runtime-s1");
  database.close();
});

test("Goal 标题在读的时候解析；解析不到就退回 id，会话不会消失", async () => {
  const { database, store } = open();
  await store.create(noEffect, { project_id: BOARD, session_id: "s1", title: "有目标", runtime_id: "cli", goal_id: "g1", at: "2026-09-19T14:00:00Z" });
  await store.create(noEffect, { project_id: BOARD, session_id: "s2", title: "目标没了", runtime_id: "cli", goal_id: "gone", at: "2026-09-19T13:00:00Z" });

  const entries = toDirectoryEntries(store.list(BOARD), (goalId) =>
    goalId === "g1" ? "让首次使用不再卡住" : undefined);
  assert.equal(entries.find((entry) => entry.session_id === "s1")?.goal_title, "让首次使用不再卡住");
  assert.equal(entries.find((entry) => entry.session_id === "s2")?.goal_title, "gone");
  assert.equal(entries.length, 2);
  database.close();
});

test("W5-01-CODING-22: 写入等 beforeEffect 的时候会话开始了一轮，事务里的检查照样拒绝，库里一行不改", async () => {
  const { database, store } = open();
  await store.create(noEffect, { project_id: BOARD, session_id: "s1", title: "会话", runtime_id: "prologue", goal_id: "g1", at: "2026-09-19T14:00:00Z" });
  const source = { session_id: "s1", run_id: "r1", task: "修好连接提示", workspace_path: "." };
  const content = { title: "计划", steps: [{ title: "改提示", acceptance: "重开后仍显示" }], blockers: "", change_reason: "" };
  await store.savePlan(noEffect, BOARD, "s1", 0, { revision: 1, content, source, confirmed: null });
  // 路由自己的检查：写之前过一次，写落下的那一刻（事务体第一句）要再成立一次。
  const busy = new Set<string>();
  const guard = () => { if (busy.has("s1")) throw new Error("会话正在提交任务"); };
  // 写入在等平台核对原调用的这段时间里，同一条会话开始了一轮。
  const startsRound = async () => { await Promise.resolve(); busy.add("s1"); };
  const writes = [
    () => store.archive(startsRound, BOARD, "s1", "2026-09-19T16:00:00Z", guard),
    () => store.savePlan(startsRound, BOARD, "s1", 1, { revision: 2, content: { ...content, title: "下一版" }, source, confirmed: null }, guard),
    () => store.confirmPlan(startsRound, BOARD, "s1", { revision: 1, content, source, confirmed: { artifact_id: "coding-plan:s1:1", version: 1 } }, guard),
    () => store.setGoal(startsRound, BOARD, "s1", "g2", "2026-09-19T16:00:00Z", guard),
  ];
  for (const write of writes) {
    busy.clear();
    guard();
    const before = database.committed();
    await assert.rejects(write(), /会话正在提交任务/);
    assert.equal(database.committed(), before + 1, "检查在 beforeEffect 之后、事务体里跑");
  }
  const record = store.get(BOARD, "s1");
  assert.equal(record.archived, false);
  assert.equal(record.goal_id, "g1");
  assert.equal(record.updated_at, "2026-09-19T14:00:00Z");
  assert.deepEqual(store.plan(BOARD, "s1"), { revision: 1, content, source, confirmed: null });
  // 没有一轮插进来，同一个带检查的写照常落下。
  busy.clear();
  assert.equal((await store.setGoal(noEffect, BOARD, "s1", "g2", "2026-09-19T16:00:00Z", guard)).goal_id, "g2");
  database.close();
});

test("B113-R5 every committed change to a session row is told once with that session; a refused write tells nothing", async () => {
  const database = memoryPluginDatabase(CODING_DATABASE.schema, [BOARD]), told: Array<[string, boolean]> = [];
  const store = new CodingSessionStore(database, (id, indexed) => told.push([id, indexed]));
  await store.create(noEffect, { project_id: BOARD, session_id: "s1", title: "会话", runtime_id: "prologue", at: "2026-09-19T14:00:00Z" });
  await store.setState(noEffect, BOARD, "s1", "running", "2026-09-19T14:01:00Z");
  await store.setSteps(noEffect, "s1", { mine: 1, subtasks: 0, unowned: 0 });
  await store.setBackground(noEffect, "s1", null);
  await store.rename(noEffect, BOARD, "s1", "新名字", "2026-09-19T14:02:00Z");
  // Steps and background commands are not in what search holds (its revision is the row's time and state).
  assert.deepEqual(told, [["s1", true], ["s1", true], ["s1", false], ["s1", false], ["s1", true]]);
  told.length = 0;
  await assert.rejects(store.setGoal(noEffect, BOARD, "s1", "g1", "2026-09-19T14:03:00Z", () => { throw new Error("拒绝"); }), /拒绝/);
  await assert.rejects(store.archive(async () => { throw new Error("撤权"); }, BOARD, "s1", "2026-09-19T14:04:00Z"), /撤权/);
  assert.deepEqual(told, [], "nothing committed, nothing told");
  database.close();
});

test("B113-R5 the session directory pages by cursor with the size the caller asks for, past any fixed ceiling", async () => {
  const { database, store } = open();
  for (let i = 0; i < 120; i++) {
    await store.create(noEffect, { project_id: BOARD, session_id: "s" + String(i).padStart(3, "0"), title: "会话 " + i, runtime_id: "prologue", at: "2026-09-19T14:00:00Z" });
  }
  const first = store.page(BOARD, false, { page_size: 110 });
  assert.equal(first.items.length, 110);
  assert.ok(first.next_cursor);
  const rest = store.page(BOARD, false, { cursor: first.next_cursor, page_size: 110 });
  assert.equal(rest.items.length, 10);
  assert.equal(rest.next_cursor, null);
  assert.equal(new Set([...first.items, ...rest.items].map(item => item.session_id)).size, 120, "every session once");
  assert.equal(store.page(BOARD, false, { cursor: null }).items.length, 50, "Coding's own default page");
  assert.deepEqual(store.page(BOARD, false, { page_size: Number.MAX_SAFE_INTEGER }), { items: [...first.items, ...rest.items], next_cursor: null }, "the largest size reads them all");
  assert.throws(() => store.page(BOARD, false, { page_size: 0 }), { code: "coding.session_unknown" });
  assert.throws(() => store.page(BOARD, true, { cursor: first.next_cursor }), { code: "coding.session_unknown" }, "a cursor of the active directory is not the archived one's");
  database.close();
});

test("AP-14 CodingSessionStore.summed bounds its overview rows to OVERVIEW_ROW_LIMIT without throwing on the 501st session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coding-store-cap-"));
  try {
    const local = codingLibrary(directory, DEMO_PROJECT_ID);
    try {
      const store = local.sessions;
      const baseMs = Date.parse("2026-11-26T00:00:00.000Z");
      for (let i = 0; i <= OVERVIEW_ROW_LIMIT; i += 1) {
        const id = `s-${String(i).padStart(4, "0")}`;
        const at = new Date(baseMs + i * 1_000).toISOString();
        await store.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: id, title: `会话 ${i}`, runtime_id: "prologue", at });
        await store.setState(noEffect, DEMO_PROJECT_ID, id, "running", at);
      }
      const rows = local.database.all(`SELECT row_id FROM ${OVERVIEW_TABLE} WHERE kind = 'background_task' ORDER BY row_id`) as Array<{ row_id: string }>;
      assert.equal(rows.length, OVERVIEW_ROW_LIMIT, "overview rows stay bounded at OVERVIEW_ROW_LIMIT");
      assert.equal(rows.some(row => row.row_id === "s-0000"), false, "oldest overflow session is evicted");
      assert.equal(rows.some(row => row.row_id === `s-${String(OVERVIEW_ROW_LIMIT).padStart(4, "0")}`), true, "newest session is retained");
    } finally {
      local.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

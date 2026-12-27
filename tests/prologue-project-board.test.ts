import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { createConversationBoards } from "@molis-ai/molis-work-service-agent-host/testing";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { boardReport } from "./fixtures/board-report.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + Math.random(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};
type Block = { type?: string; text?: string; content?: unknown };
type Body = { system: unknown; messages: Array<{ role: string; content: string | Block[] }> };
const bodyOf = (init: RequestInit): Body => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
const opening = (message: Body["messages"][number]) => typeof message.content === "string" ? message.content : message.content.map(block => block.text ?? block.content ?? "").join("");
const versionIn = (messages: string) => Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
const placeIn = (system: string) => ({ board: system.match(/Confirmed plan on conversation board (\S+):/)![1]!, prefix: system.match(/cells (plan-\d+)\./)![1]! });
/** The latest tool result the round was given. */
const lastResult = (body: Pick<Body, "messages">) => JSON.stringify([...body.messages].reverse().find(message => Array.isArray(message.content) && message.content.some(block => block.type === "tool_result")) ?? "");
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const until = async (what: string, check: () => boolean, ms = 20_000) => {
  for (const deadline = Date.now() + ms; !check();) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};

const plan = (title: string, file: string) => ({ source: { version_uuid: randomUUID() }, title, steps: [
  { id: "step-1", title: `改 ${file}`, acceptance: `${file} 的测试通过` },
  { id: "step-2", title: `给 ${file} 补用例`, acceptance: "新用例通过" },
] });
/** A session title well past any list's width, emoji included: it is kept whole. */
const titleOf = (task: string) => `${task.slice(0, 3)} ${"标题🟢".repeat(1_000)}`;
const materialOf = (one: ReturnType<typeof plan>) => ({ material_id: "plan", source_version_uuid: one.source.version_uuid, title: one.title, text: JSON.stringify(one) });

// PA-03 (specs/prologue-adoption §4.6.10): each conversation of a project works its confirmed plan on its own board (one
// board per conversation, the user's 12-01 decision; the project's board carries only what goes between conversations).
// Two of them read and then report at once, and both land; the one whose step someone else changed meanwhile is told so,
// naming the step; another conversation's step, held live, is not anyone else's to report on; a session of another
// project reaches neither the boards nor the sessions on them.
test("PA-03: two conversations report at once on their own boards and both land; a step changed by someone else is a named conflict; another conversation's step and another project are refused", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-project-board-"));
  const seen: Record<string, string[]> = {}, place: Record<string, { board: string; prefix: string }> = {}, used: Record<string, number> = {};
  let reads = 0, releaseReads!: () => void; const bothRead = new Promise<void>(resolve => { releaseReads = resolve; });
  let reported = 0; let releaseAmended!: () => void; const amended = new Promise<void>(resolve => { releaseAmended = resolve; });
  let ids: Record<string, string> = {};
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), messages = JSON.stringify(body.messages), system = JSON.stringify(body.system);
    const who = body.messages.filter(message => message.role === "user").map(opening).reverse().map((text: string) => text.match(/^(ONE|TWO|OUT)_TASK/)?.[1]).find(Boolean);
    if (!who) return response("其他。");
    const turns = (seen[who] ??= []); turns.push(messages); const turn = turns.length;
    if (who === "OUT") {
      // Another project's session: the project's board and its sessions are out of reach.
      const board = place.ONE!.board;
      if (turn === 1) return response("", { name: "board-read", input: { board } });
      // A round writes to another board only by handing it a step (board-plan with that board), and only from a step it
      // holds; a letter likewise needs a held step. OUT takes one up on its own board, so what refuses both is the Host's rule.
      if (turn === 2) return response("", { name: "board-open", input: { id: "look", title: "看看隔壁", onFailure: "block-for-human" } });
      if (turn === 3) return response("", { name: "board-plan", input: { board, nodes: [{ id: "from-out", title: "隔壁交来", dependsOn: [], onFailure: "block-for-human", session: ids.ONE }] } });
      if (turn === 4) return response("", { name: "session-send", input: { to: ids.ONE, kind: "notice", body: "隔壁项目的通知", idempotencyKey: "out-notice" } });
      if (turn === 5) return response("", boardReport(messages, "look", "blocked", "隔壁够不着"));
      return response("够不着。");
    }
    if (turn === 1) { place[who] = placeIn(system); return response("", { name: "board-read", input: { board: place[who]!.board } }); }
    const { board, prefix } = place[who]!;
    if (turn === 2) {
      // Both have read before either goes on: they take up their step-1 and report on it at once.
      used[who] = versionIn(messages);
      if (++reads === 2) releaseReads();
      await bothRead;
      return response("", { name: "board-open", input: { node: `${prefix}.step-1` } });
    }
    if (turn === 3) return response("", { name: "board-report", input: { board, node: `${prefix}.step-1`, state: "running", note: "开始", version: versionIn(messages) } });
    if (who === "ONE") {
      if (turn === 4) { used.ONE_AFTER = versionIn(messages); reported++; return response("", { name: "board-read", input: { board } }); }
      // TWO's board, once the person has changed it: reading it is fine, reporting on TWO's live step is not.
      if (turn === 5) { await amended; return response("", { name: "board-read", input: { board: place.TWO!.board } }); }
      if (turn === 6) return response("", { name: "board-report", input: { board: place.TWO!.board, node: `${place.TWO!.prefix}.step-1`, state: "failed", note: "替它报失败", version: versionIn(messages) } });
      // Each round is kept to its plan: it puts its step aside, on its own board, before it ends.
      if (turn === 7) return response("", { name: "board-report", input: { board, node: `${prefix}.step-1`, state: "blocked", note: "等本人看", version: used.ONE_AFTER } });
      return response("一号这轮到此。");
    }
    if (turn === 4) {
      // TWO knows the board as of its own report; then the person changes TWO's plan (a step inserted before step-2).
      used.TWO_AFTER = used.TWO_LATER = versionIn(messages); reported++;
      await amended;
      return response("", { name: "board-report", input: { board, node: `${prefix}.step-2`, state: "running", note: "按旧版本接着做", version: used.TWO_LATER } });
    }
    if (turn === 5) return response("", { name: "board-report", input: { board, node: `${prefix}.step-1`, state: "blocked", note: "等本人看", version: versionIn(messages) } });
    return response("二号这轮到此。");
  });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "cc7d3161-a175-4231-9069-2fd086f80b27", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const host = new AgentHost({ prompts: await registeredCodingPrompts(join(root, "home"), "4195638c-0ef3-4d89-9f95-e97baad5e8c8"), reviews: queue }); host.register(adapter);
  const ended = async (ref: { session_id: string; run_id: string }) => {
    for (const deadline = Date.now() + 30_000; ;) {
      const view = await adapter.read(ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
      if (Date.now() > deadline) throw new Error("timed out " + view.phase);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  try {
    const one = await adapter.createSession({ ...owner, title: "一号" }), two = await adapter.createSession({ ...owner, title: "二号" });
    const out = await adapter.createSession({ ...owner, project_id: "other", title: "隔壁" });
    ids = { ONE: one.session_id, TWO: two.session_id, OUT: out.session_id };
    const start = (session: typeof one, task: string, file?: string) => {
      const execution_plan = file ? plan(task, file) : undefined;
      return host.start("prologue", { ...owner, ...(session === out ? { project_id: "other" } : {}), session, directory, role_id: "builder", task,
        session_title: titleOf(task), ...(execution_plan ? { execution_plan, text_materials: [materialOf(execution_plan)] } : {}) } as never, authority);
    };
    const [oneRound, twoRound] = await Promise.all([start(one, "ONE_TASK 改 a.ts", "a.ts"), start(two, "TWO_TASK 改 b.ts", "b.ts")]);
    await until("both reported", () => reported === 2);
    // The conversations are listed on the project's board under the session titles they were started with, whole.
    const listed = (await adapter.projectBoard!.read("b")).items;
    for (const [round, task] of [[oneRound, "ONE_TASK 改 a.ts"], [twoRound, "TWO_TASK 改 b.ts"]] as const) {
      assert.equal(listed.find(item => item.session_id === round.ref.session_id)?.title, titleOf(task));
    }
    // A board for each conversation; both read before either reported, and both reports landed, each moving its own board on.
    assert.notEqual(place.ONE!.board, place.TWO!.board);
    for (const who of ["ONE", "TWO"]) assert.doesNotMatch(lastResult({ messages: JSON.parse(seen[who]![3]!) }), /TASKBOARD_|TOOL_DENIED|blocked/, `${who}'s report landed`);
    assert.ok(used.ONE! < used.ONE_AFTER! && used.TWO! < used.TWO_AFTER!, JSON.stringify(used));
    // The person inserts a step before TWO's step-2: that step changed after the version TWO knows.
    const { node } = await adapter.collaboration!.revise(twoRound.ref.session_id, { kind: "add", title: "先补类型" }, "user");
    await adapter.collaboration!.revise(twoRound.ref.session_id, { kind: "order", node: "plan-1.step-2", after: node }, "user");
    releaseAmended();
    const [oneDone, twoDone] = await Promise.all([ended(oneRound.ref), ended(twoRound.ref)]);
    assert.equal(oneDone.phase, "completed", oneDone.stop_reason ?? "");
    assert.equal(twoDone.phase, "completed", twoDone.stop_reason ?? "");
    // TWO is told plainly which step changed, and from which version.
    assert.match(lastResult({ messages: JSON.parse(seen.TWO![4]!) }), new RegExp(`TASKBOARD_CONFLICT: Step \\\\"${literal(place.TWO!.prefix)}\\.step-2\\\\" changed after version ${used.TWO_LATER} \\(the board is at version \\d+\\); read it again`));
    // ONE cannot report on TWO's step: the run holds its own step-1 on its own board, so a report elsewhere is refused
    // before anything is looked up on TWO's board (rc.4: the held step bounds where a run reports).
    assert.match(lastResult({ messages: JSON.parse(seen.ONE![6]!) }), new RegExp(`TASKBOARD_NOT_ASSIGNED: You hold \\\\"${literal(place.ONE!.prefix)}\\.step-1\\\\" on board ${literal(place.ONE!.board)}; report on that board\\. Nothing changed\\.`));
    // What landed, and nothing more: both step-1s as their own rounds left them, the person's step,
    // TWO's step-2 with the person's change of its order, untouched by the refused report.
    assert.deepEqual(oneDone.step_board!.nodes.map(node => [node.id, node.state]), [["step-1", "blocked"], ["step-2", "not-started"]]);
    assert.deepEqual(twoDone.step_board!.nodes.map(node => [node.title, node.state, node.reports.length]),
      [["改 b.ts", "blocked", 2], ["先补类型", "not-started", 0], ["给 b.ts 补用例", "not-started", 1]]);
    // Another project's session: the board is not its to read or report on, and the sessions on it are not its to write to.
    const outRound = await start(out, "OUT_TASK 看看隔壁");
    assert.equal((await ended(outRound.ref)).phase, "completed");
    // The runtime asks the Host's board rule and reach rule (rc.4) and refuses in its own words, nothing changed.
    assert.match(lastResult({ messages: JSON.parse(seen.OUT![1]!) }), new RegExp(`TASKBOARD_ACCESS_DENIED: This session may not read task board ${literal(place.ONE!.board)}; the app's board rule refuses it\\. Nothing changed\\.`));
    assert.doesNotMatch(lastResult({ messages: JSON.parse(seen.OUT![2]!) }), /TASKBOARD_|TOOL_DENIED|blocked/, "OUT holds a step of its own");
    assert.match(lastResult({ messages: JSON.parse(seen.OUT![3]!) }), new RegExp(`TASKBOARD_ACCESS_DENIED: This session may not change task board ${literal(place.ONE!.board)}; the app's board rule refuses it\\. Nothing changed\\.`));
    assert.match(lastResult({ messages: JSON.parse(seen.OUT![4]!) }), /DELIVERY_SCOPE_REFUSED: /);
    assert.deepEqual((await adapter.read(oneRound.ref)).step_board, oneDone.step_board, "the other project changed nothing");
    assert.deepEqual(await adapter.messages!.read("b", one.session_id), []);
  } finally { releaseReads(); releaseAmended(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

/** A runtime whose task boards live in memory: enough for the Host's project board and a conversation's own. */
function memoryBoards() {
  type Cell = { id: string; title: string; state: string; reports: Array<{ note: string; atMs: number }>; generation: number; attempts: unknown[] };
  const held = new Map<string, { version: number; nodes: Cell[] }>();
  const board = (id: string) => held.get(id)!;
  const runtime = { boards: {
    open: async ({ key }: { key: string }) => { if (!held.has(key)) held.set(key, { version: 1, nodes: [] }); return { ref: { kind: "task-board", id: key, revision: 1 } }; },
    get: (ref: { id: string }) => ({ ref, ...board(ref.id) }),
    add: async ({ ref, nodes }: { ref: { id: string }; nodes: Array<{ id: string; title: string }> }) => {
      board(ref.id).nodes.push(...nodes.map(node => ({ ...node, state: "ready", reports: [], generation: 1, attempts: [] }))); board(ref.id).version++;
    },
    report: async ({ ref, nodeId, note, atMs, to }: { ref: { id: string }; nodeId: string; note: string; atMs: number; to?: string }) => {
      const cell = board(ref.id).nodes.find(node => node.id === nodeId)!; cell.reports.push({ note, atMs }); if (to) cell.state = to; board(ref.id).version++;
    },
    transition: async ({ ref, nodeId, to }: { ref: { id: string }; nodeId: string; to: string }) => { board(ref.id).nodes.find(node => node.id === nodeId)!.state = to; board(ref.id).version++; },
  } };
  return { runtime, board };
}

// Decision 91: the project's list of conversations carries each one's title and latest request as the person gave them, and a
// round queued behind another conversation names it whole.
test("the project board keeps a conversation's title and request whole, however long, and a queued round names the conversation it waits for whole", async () => {
  const { runtime, board } = memoryBoards();
  const saved: Array<Record<string, { task: string; title?: string }>> = [];
  const store = { load: async () => ({}), save: async (_project: string, scopes: Record<string, { task: string; title?: string }>) => { saved.push(structuredClone(scopes)); } };
  const index = { read: async (id: string) => ({ ref: { kind: "session", id, revision: 1 }, owner: { project_id: "p", actor_id: "user" }, title: "对话" }) };
  const boards = createConversationBoards(runtime as never, index as never, store as never, () => true);
  const title = "周报整理🟢\n" + "第二行标题 ".repeat(12_000);
  const task = "请把下面这些都做完：\n" + Array.from({ length: 6_000 }, (_, i) => `${i}. 处理 🙂 第 ${i} 条\n`).join("").padEnd(60_000, "🟢");
  await boards.project.begin("a", { run_id: "run-a", title, task, directory: "/w", paths: [] }, () => undefined);
  const listed = (await boards.project.read("p")).items.find(item => item.session_id === "a")!;
  assert.equal(listed.title, title);
  assert.equal(listed.doing, task);
  assert.equal(board("molis-project:p").nodes.length, 0, "a live round without unfinished tasks occupies no project cell");

  const later = `${task}\n再补一句`;
  await boards.project.queueCell("b", { after: "a", task: later, directory: "/w", paths: [], person: "user" });
  assert.equal(board("molis-project:p").nodes.find(node => node.id === "molis-conversation:a")!.title, title, "its cell on the project board is named by the whole title");
  assert.equal(saved.at(-1)!.b!.task, later, "the queued round's request is kept whole");
  const queued = board("molis-conversation:b").nodes.find(node => node.id.startsWith("queue-"))!;
  assert.ok(queued.title.includes(title) && queued.reports.at(-1)!.note.includes(title), "the conversation it waits for is named whole");
  assert.equal((await boards.project.read("p")).items.find(item => item.session_id === "b")!.doing, later);
});

// Decision 124 ⑥: a conversation stays on the person's line while steps of it are left; the cell that holds its rounds together is no step.
test("a conversation is in hand while a step of its own is open, not for the cell that holds its rounds together", async () => {
  const { runtime, board } = memoryBoards();
  const index = { read: async (id: string) => ({ ref: { kind: "session", id, revision: 1 }, owner: { project_id: "p", actor_id: "user" }, title: "对话" }) };
  const boards = createConversationBoards(runtime as never, index as never, { load: async () => ({}), save: async () => undefined } as never, () => false);
  await boards.project.begin("a", { run_id: "run-a", title: "订场地", task: "订场地", directory: "/w", paths: [] }, () => undefined);
  const cell = (id: string, state: string) => ({ id, title: id, state, reports: [], generation: 1, attempts: [], assignee: { kind: "session", id: "a", revision: 1 } }), mine = board("molis-conversation:a").nodes;
  mine.push(cell("work", "running"));
  await boards.project.sync("p", "a");
  assert.deepEqual(await boards.project.inHand("p"), []);
  mine.push(cell("step-1", "ready"));
  await boards.project.sync("p", "a");
  assert.deepEqual(await boards.project.inHand("p"), ["a"]);
  mine.at(-1)!.state = "succeeded";
  await boards.project.sync("p", "a");
  assert.deepEqual(await boards.project.inHand("p"), []);
});

test("a stale project scope cannot point to another project's conversation, title or wait", async () => {
  const { runtime } = memoryBoards();
  const store = { load: async () => ({
    foreign: { task: "Other project", title: "Private", directory: "/w", paths: ["a.ts"], touched: [], queue: { after: "x", cell: "q", wait_id: "old" } },
    local: { task: "In this project", title: "Local", directory: "/w", paths: ["b.ts"], touched: [] },
  }), save: async () => assert.fail("an unrelated wait must not change the project") };
  const index = { read: async (id: string) => ({ ref: { kind: "session", id, revision: 1 },
    owner: { project_id: id === "local" ? "p" : "elsewhere", actor_id: "user", plugin_id: "task" }, title: id, attempts: [] }) };
  const boards = createConversationBoards({ ...runtime, sessions: { open: async () => ({ state: "active" }) } } as never, index as never, store as never, () => true);
  const { items, overlaps } = await boards.project.read("p", { directory: "/w", paths: ["a.ts"] });
  assert.deepEqual(items.map(row => row.session_id), ["local"]);
  assert.deepEqual(overlaps, []);
  assert.equal(await boards.project.title("p", "foreign"), undefined);
  assert.equal(await boards.project.title("p", "local"), "Local");
  assert.equal(await boards.project.latest("p", ["task"]), "local");
  assert.equal(await boards.project.release("p", { wait_id: "old" }, "person", "Stop"), false);
  await assert.rejects(boards.project.sync("p", "foreign"), { code: "agent.history_scope" });
  assert.equal(boards.boardOf("foreign"), undefined);
});

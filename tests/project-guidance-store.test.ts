import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AddProjectGuidanceInput, ProjectGuidanceKind, UpdateProjectGuidanceInput } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { createProjectGuidance, writeProjectRoot, type ProjectGuidance } from "@molis-ai/molis-work-module-projects";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

// A project's guidance over the platform's store (batch 44: these two cases were Goals' in tests/v1.test.ts and keep their assertions).
// The writes still carry the project and the actor beside the input, as the Goals commands took them; the store takes them apart.

function fixture() {
  const store = new LocalProjectDatabase(join(mkdtempSync(join(tmpdir(), "molis-work-project-guidance-")), "molis-work.db"));
  writeProjectRoot(store.db, "board-1", "2026-08-15T00:00:00.000Z");
  const guidance = createProjectGuidance({ db: store.db, journal: new LocalSqliteJournal(store.db), now: () => new Date("2026-08-15T00:00:00.000Z"),
    requestHash: value => createHash("sha256").update(canonicalJsonText(value)!).digest("hex") });
  return { store, guidance };
}

type Scoped<Input> = Input & { project_id: string; actor_id: string };
function addGuidance(guidance: ProjectGuidance, { project_id, actor_id, ...input }: Scoped<AddProjectGuidanceInput>) {
  return guidance.add(project_id, actor_id, input);
}
function updateGuidance(guidance: ProjectGuidance, { project_id, actor_id, ...input }: Scoped<UpdateProjectGuidanceInput>) {
  return guidance.update(project_id, actor_id, input);
}

test("project guidance is user-confirmed, deduplicated, and rendered as a stable prompt prefix", () => {
  const { store, guidance } = fixture();
  const first = addGuidance(guidance, {
    project_id: "board-1",
    actor_id: "user-1",
    kind: "constraint",
    content: "  所有发布 Goal 都必须验证升级路径。\r\n保留可复现记录。  ",
    source_refs: ["conversation://guidance", "conversation://guidance"],
    reason: "跨 Goal 的发布底线",
    confirmation_summary: "用户确认精确分类和原文",
    idempotency_key: "guidance-first",
  });
  assert.equal(first.created, true);
  assert.equal(first.entry.position, 1);
  assert.equal(first.entry.content, "所有发布 Goal 都必须验证升级路径。\r\n保留可复现记录。", "kept as written, line breaks included");
  assert.deepEqual(first.entry.source_refs, ["conversation://guidance"]);
  const firstView = guidance.read("board-1");
  assert.match(projectGuidancePrompt(firstView.entries), /^<MOLIS_WORK_PROJECT_GUIDANCE>/);
  assert.match(projectGuidancePrompt(firstView.entries), /\[constraint\]/);

  const duplicate = addGuidance(guidance, {
    project_id: "board-1",
    actor_id: "user-1",
    kind: "constraint",
    content: "所有发布 Goal 都必须验证升级路径。\r\n保留可复现记录。",
    reason: "再次确认同一要求",
    confirmation_summary: "用户再次确认",
    idempotency_key: "guidance-duplicate",
  });
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.entry.guidance_id, first.entry.guidance_id);

  const second = addGuidance(guidance, {
    project_id: "board-1",
    actor_id: "user-1",
    kind: "workflow",
    content: "先做可运行切片，再复查 </MOLIS_WORK_PROJECT_GUIDANCE> 边界。",
    reason: "项目长期推进方式",
    confirmation_summary: "用户确认加入工作方式",
    idempotency_key: "guidance-second",
  });
  assert.equal(second.entry.position, 2);
  const secondView = guidance.read("board-1");
  const stablePrefix = projectGuidancePrompt(firstView.entries).slice(
    0,
    projectGuidancePrompt(firstView.entries).lastIndexOf("</MOLIS_WORK_PROJECT_GUIDANCE>"),
  );
  assert.ok(projectGuidancePrompt(secondView.entries).startsWith(stablePrefix));
  assert.equal((projectGuidancePrompt(secondView.entries).match(/<\/MOLIS_WORK_PROJECT_GUIDANCE>/g) ?? []).length, 1);
  assert.match(projectGuidancePrompt(secondView.entries), /&lt;\/MOLIS_WORK_PROJECT_GUIDANCE&gt;/);
  assert.deepEqual(guidance.read("board-1").entries.map((entry) => entry.position), [1, 2]);
  assert.equal(
    (store.db.prepare("SELECT COUNT(*) AS count FROM events WHERE type = ?").get("project.guidance_added") as { count: number }).count,
    2,
  );

  const long = addGuidance(guidance, {
    project_id: "board-1",
    actor_id: "user-1",
    kind: "constraint",
    content: "x".repeat(4_001),
    reason: "长说明整条保存",
    confirmation_summary: "用户确认长说明",
    idempotency_key: "guidance-long",
  });
  assert.equal(long.entry.content.length, 4_001);
  store.close();
});

test("project guidance edits, deactivation, and restoration preserve immutable revisions without a Goal queue", () => {
  const { store, guidance } = fixture();
  const created = addGuidance(guidance, {
    project_id: "board-1",
    actor_id: "user-1",
    kind: "constraint",
    content: "发布前检查升级路径。",
    source_refs: ["conversation://guidance-v1"],
    reason: "项目长期底线",
    confirmation_summary: "用户确认新增",
    idempotency_key: "guidance-version-create",
  });
  assert.equal(created.entry.revision, 1);
  assert.equal(created.entry.active, true);


  const edited = updateGuidance(guidance, {
    project_id: "board-1",
    guidance_id: created.entry.guidance_id,
    actor_id: "user-1",
    action: "edit",
    kind: "quality_bar",
    content: "发布前检查升级、回滚和安装路径。",
    source_refs: ["conversation://guidance-v2"],
    reason: "补全发布标准",
    confirmation_summary: "用户确认精确修改",
    idempotency_key: "guidance-version-edit",
  });
  assert.equal(edited.entry.revision, 2);
  assert.equal(edited.revision.change_kind, "edited");
  assert.equal(edited.entry.kind, "quality_bar");
  const replay = updateGuidance(guidance, {
    project_id: "board-1",
    guidance_id: created.entry.guidance_id,
    actor_id: "user-1",
    action: "edit",
    kind: "quality_bar",
    content: "发布前检查升级、回滚和安装路径。",
    source_refs: ["conversation://guidance-v2"],
    reason: "补全发布标准",
    confirmation_summary: "用户确认精确修改",
    idempotency_key: "guidance-version-edit",
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.entry.revision, 2);
  assert.doesNotMatch(projectGuidancePrompt(guidance.read("board-1").entries), /发布前检查升级路径。/);

  const deactivated = updateGuidance(guidance, {
    project_id: "board-1",
    guidance_id: created.entry.guidance_id,
    actor_id: "user-1",
    action: "deactivate",
    reason: "暂时不再作为项目底线",
    confirmation_summary: "用户在项目说明页停用",
    idempotency_key: "guidance-version-deactivate",
  });
  assert.equal(deactivated.entry.revision, 3);
  assert.equal(deactivated.entry.active, false);
  const inactiveView = guidance.read("board-1");
  assert.deepEqual(inactiveView.entries, []);
  assert.equal(inactiveView.inactive_entries.length, 1);
  assert.doesNotMatch(projectGuidancePrompt(inactiveView.entries), /回滚和安装路径/);
  assert.deepEqual(guidance.read("board-1").entries, []);

  const restored = updateGuidance(guidance, {
    project_id: "board-1",
    guidance_id: created.entry.guidance_id,
    actor_id: "user-1",
    action: "restore",
    reason: "恢复发布底线",
    confirmation_summary: "用户在项目说明页恢复",
    idempotency_key: "guidance-version-restore",
  });
  assert.equal(restored.entry.revision, 4);
  assert.equal(restored.entry.active, true);
  const restoredView = guidance.read("board-1");
  assert.equal(restoredView.entries.length, 1);
  assert.equal(restoredView.revisions.filter((revision) => revision.guidance_id === created.entry.guidance_id).length, 4);
  assert.match(projectGuidancePrompt(restoredView.entries), /回滚和安装路径/);
  assert.equal(
    (store.db.prepare("SELECT COUNT(*) AS count FROM project_review_decisions").get() as { count: number }).count,
    0,
  );
  store.close();
});

test("project guidance rejects an unknown kind and empty content, and sets no project total", () => {
  const { store, guidance } = fixture();
  const base = {
    project_id: "board-1",
    actor_id: "user-1",
    kind: "context" as const,
    reason: "验证项目说明边界",
    confirmation_summary: "用户确认边界测试",
  };
  assert.throws(
    () => addGuidance(guidance, {
      ...base,
      kind: "temporary" as never,
      content: "不支持的分类",
      idempotency_key: "guidance-invalid-kind",
    }),
    (error: unknown) => error instanceof ActionError && error.code === "projects.guidance.kind_invalid",
  );
  assert.throws(
    () => addGuidance(guidance, {
      ...base,
      content: "  \n  ",
      idempotency_key: "guidance-empty",
    }),
    (error: unknown) => error instanceof ActionError && error.code === "projects.guidance.invalid",
  );
  for (let index = 0; index < 8; index += 1) {
    addGuidance(guidance, {
      ...base,
      content: `${index}${"x".repeat(3_999)}`,
      idempotency_key: `guidance-fill-${index}`,
    });
  }
  addGuidance(guidance, {
    ...base,
    content: "项目说明没有总长度上限",
    idempotency_key: "guidance-past-old-total",
  });
  assert.equal(guidance.read("board-1").entries.length, 9);
  store.close();
});

// Merged from tests/project-guidance-characters.test.ts: surrogate pairs, edge trimming, optional reason/summary, idempotency, reactivation, and unreadable source_refs recovery.
const GUIDANCE_CHAR_PROJECT = "board-guidance-characters";
const GUIDANCE_PAIR = "\u{1F600}";

function withGuidanceCharactersProject(body: (data: {
  store: LocalProjectDatabase;
  guidance: ProjectGuidance;
  add: (content: string, kind?: ProjectGuidanceKind) => ReturnType<ProjectGuidance["add"]>;
  edit: (guidanceId: string, content: string, kind?: ProjectGuidanceKind) => ReturnType<ProjectGuidance["update"]>;
  change: (guidanceId: string, action: "deactivate" | "restore") => ReturnType<ProjectGuidance["update"]>;
  view: () => ReturnType<ProjectGuidance["read"]>;
  contents: () => string[];
  writeNotes: () => { reason: string; confirmation_summary: string; idempotency_key: string };
}) => void) {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-project-guidance-characters-"));
  const store = new LocalProjectDatabase(join(directory, "project.db"));
  writeProjectRoot(store.db, GUIDANCE_CHAR_PROJECT, "2026-11-18T00:00:00.000Z");
  const guidance = createProjectGuidance({
    db: store.db,
    journal: new LocalSqliteJournal(store.db),
    requestHash: value => createHash("sha256").update(canonicalJsonText(value)!).digest("hex"),
  });
  let writes = 0;
  const writeNotes = () => ({
    reason: "项目长期规则",
    confirmation_summary: "用户确认了这条原文",
    idempotency_key: `write-${++writes}`,
  });
  const add = (content: string, kind: ProjectGuidanceKind = "context") =>
    guidance.add(GUIDANCE_CHAR_PROJECT, "user-1", { ...writeNotes(), kind, content });
  const edit = (guidanceId: string, content: string, kind: ProjectGuidanceKind = "context") =>
    guidance.update(GUIDANCE_CHAR_PROJECT, "user-1", { ...writeNotes(), guidance_id: guidanceId, action: "edit", kind, content });
  const change = (guidanceId: string, action: "deactivate" | "restore") =>
    guidance.update(GUIDANCE_CHAR_PROJECT, "user-1", { ...writeNotes(), guidance_id: guidanceId, action });
  const view = () => guidance.read(GUIDANCE_CHAR_PROJECT);
  const contents = () => view().entries.map(entry => entry.content);
  try {
    body({ store, guidance, add, edit, change, view, contents, writeNotes });
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test("RAC-2110 / 113 SUP-01 / 决定 91: surrogate-pair lengths, 200k units, no project total, edge-only trimming, and optional reason/summary", () => {
  for (const { name, text } of [
    { name: "4000 two-unit characters (8000 units)", text: GUIDANCE_PAIR.repeat(4000) },
    { name: "3999 plain characters and one two-unit character (4001 units)", text: `${"a".repeat(3999)}${GUIDANCE_PAIR}` },
    { name: "2500 two-unit characters (5000 units)", text: GUIDANCE_PAIR.repeat(2500) },
    { name: "4000 plain characters (4000 units)", text: "a".repeat(4000) },
    { name: "4001 plain characters, past the old limit", text: "a".repeat(4001) },
    { name: "200000 units", text: "a".repeat(200_000) },
  ]) {
    withGuidanceCharactersProject(({ add, view, contents }) => {
      const added = add(text);
      assert.equal(added.created, true, name);
      assert.equal(added.entry.content, text, name);
      assert.deepEqual(contents(), [text], name);
      assert.ok(projectGuidancePrompt(view().entries).includes(text), `prompt carries ${name} whole`);
    });
    withGuidanceCharactersProject(({ add, edit, contents }) => {
      const first = add("原来的说明");
      const edited = edit(first.entry.guidance_id, text);
      assert.equal(edited.entry.revision, 2, name);
      assert.equal(edited.entry.content, text, name);
      assert.equal(edited.revision.content, text, name);
      assert.deepEqual(contents(), [text], name);
    });
  }

  withGuidanceCharactersProject(({ guidance, add, view }) => {
    for (let index = 0; index < 8; index += 1) add(`${index}${GUIDANCE_PAIR.repeat(3999)}`);
    add("第九条");
    assert.equal(view().entries.length, 9);
    assert.ok(projectGuidancePrompt(view().entries).includes("第九条"));

    const noReason = guidance.add(GUIDANCE_CHAR_PROJECT, "user-1", { kind: "constraint", content: "只在本机保存", idempotency_key: "no-reason" });
    assert.deepEqual([noReason.created, noReason.entry.reason, noReason.entry.confirmation_summary], [true, "", ""]);
    const noReasonEdit = guidance.update(GUIDANCE_CHAR_PROJECT, "user-1", {
      guidance_id: noReason.entry.guidance_id, action: "edit", kind: "constraint", content: "只在本机保存数据", idempotency_key: "no-reason-edit",
    });
    assert.equal(noReasonEdit.revision.reason, "");
  });

  withGuidanceCharactersProject(({ add, view }) => {
    const padded = add(`  \n${"a".repeat(4000)}\r\n  `);
    assert.equal(padded.entry.content, "a".repeat(4000));
    const written = `${"第一行。".repeat(5000)}\r\n第二行\r第三行\n  缩进保留`;
    const kept = add(written);
    assert.equal(kept.entry.content, written, "CRLF, a lone CR and the inner indentation stay");
    assert.ok(projectGuidancePrompt(view().entries).includes("第三行"), "and the whole entry reaches the prompt copy");
  });
});

test("RAC-2114 / 118-2: blank/kind text_key refusals, no-op edits, and one-write reactivation of switched-off entries", () => {
  const refusedWith = (code: string, textKey: string) => (error: unknown): boolean => {
    assert.ok(error instanceof ActionError, "an ActionError");
    assert.equal(error.code, code);
    assert.equal(error.text_key, textKey);
    return true;
  };
  withGuidanceCharactersProject(({ add, edit, change, view, contents }) => {
    const empty = refusedWith("projects.guidance.invalid", "workbench.project-guidance.error.content-required");
    assert.throws(() => add("  \n  "), empty);
    assert.throws(() => add("不支持的分类", "temporary" as never), refusedWith("projects.guidance.kind_invalid", "common.error.invalid"));

    const first = add("只记一次");
    assert.throws(() => edit(first.entry.guidance_id, "  \n  "), empty);
    const again = add("只记一次");
    assert.deepEqual([again.created, again.changed, again.entry.guidance_id], [false, false, first.entry.guidance_id]);
    const same = edit(first.entry.guidance_id, "只记一次");
    assert.deepEqual([same.changed, same.entry, same.revision.revision], [false, first.entry, 1]);
    assert.equal(view().revisions.length, 1, "nothing changed, so nothing is written");

    const { guidance_id } = add("先写测试").entry;
    assert.equal(change(guidance_id, "restore").changed, false, "in force already");
    change(guidance_id, "deactivate");
    const repeatOff = change(guidance_id, "deactivate");
    assert.deepEqual([repeatOff.changed, repeatOff.entry.active, repeatOff.revision.change_kind], [false, false, "deactivated"]);

    const edited = edit(guidance_id, "先写测试，再写实现");
    assert.deepEqual([edited.changed, edited.entry.active, edited.entry.revision, edited.revision.change_kind], [true, true, 3, "edited"]);
    assert.deepEqual(contents(), ["只记一次", "先写测试，再写实现"]);

    change(guidance_id, "deactivate");
    const restoredByEdit = edit(guidance_id, "先写测试，再写实现");
    assert.equal(restoredByEdit.revision.change_kind, "restored", "the same text saved again only puts the entry back in force");
    change(guidance_id, "deactivate");
    const restoredByAdd = add("先写测试，再写实现");
    assert.deepEqual([restoredByAdd.created, restoredByAdd.changed, restoredByAdd.entry.guidance_id, restoredByAdd.entry.active], [false, true, guidance_id, true],
      "adding a switched-off entry's own text puts that entry back in force instead of leaving it off");

    const longEntry = add("a".repeat(4000));
    change(longEntry.entry.guidance_id, "deactivate");
    assert.equal(contents().includes("a".repeat(4000)), false);
    change(longEntry.entry.guidance_id, "restore");
    assert.equal(contents().includes("a".repeat(4000)), true);
  });
});

test("RAC-1265: one entry's unreadable sources mark that entry only; the project's guidance still reads and writes", () => {
  withGuidanceCharactersProject(({ store, guidance, add, change, view, writeNotes }) => {
    const broken = add("用户数据只保存在本机。", "constraint").entry.guidance_id;
    guidance.add(GUIDANCE_CHAR_PROJECT, "user-1", { ...writeNotes(), kind: "context", content: "面向个人", source_refs: ["conversation://1"] });
    guidance.propose(GUIDANCE_CHAR_PROJECT, "assistant", { action: "edit", guidance_id: broken, kind: "constraint", content: "数据只在本机", idempotency_key: "p" });
    const stored = '{"unreadable":';
    const rawSources = (table: string) => (store.db.prepare(`SELECT source_refs_json AS raw FROM ${table} WHERE guidance_id = ?`).all(broken) as { raw: string }[]).map(row => row.raw);
    for (const table of ["guidance_entries", "guidance_revisions", "guidance_proposals"]) {
      store.db.prepare(`UPDATE ${table} SET source_refs_json = ? WHERE guidance_id = ?`).run(stored, broken);
    }

    const read = view();
    assert.deepEqual(read.entries.map(entry => [entry.content, entry.source_refs, entry.sources_unreadable]),
      [["用户数据只保存在本机。", [], true], ["面向个人", ["conversation://1"], undefined]], "told apart from an entry with no sources");
    assert.equal(read.revisions.find(revision => revision.guidance_id === broken)?.sources_unreadable, true);
    assert.equal(read.proposals[0]?.sources_unreadable, true);
    assert.match(projectGuidancePrompt(read.entries), /用户数据只保存在本机/, "the entry stays in force");
    assert.doesNotMatch(JSON.stringify(read), /unreadable\\":/, "the stored text is not quoted");

    change(broken, "deactivate");
    change(broken, "restore");
    const accepted = guidance.decide(GUIDANCE_CHAR_PROJECT, "user-1", { proposal_id: read.proposals[0]!.proposal_id, decision: "accept" });
    assert.deepEqual([accepted.applied, accepted.entry?.content, accepted.entry?.sources_unreadable], ["edit", "数据只在本机", true]);
    assert.deepEqual([...rawSources("guidance_entries"), ...rawSources("guidance_revisions")], Array.from({ length: 5 }, () => stored),
      "a write that does not replace the sources keeps them as stored, never as none");
    const replaced = guidance.update(GUIDANCE_CHAR_PROJECT, "user-1", { ...writeNotes(), guidance_id: broken, action: "edit", kind: "constraint", content: "数据只在本机", source_refs: [] });
    assert.deepEqual([replaced.changed, replaced.entry.source_refs, replaced.entry.sources_unreadable], [true, [], undefined], "new sources replace the broken ones");
  });
});

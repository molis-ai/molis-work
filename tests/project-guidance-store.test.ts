import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectGuidanceActions as actions, type AddProjectGuidanceInput, type UpdateProjectGuidanceInput } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { LocalProjectDatabase, projectGuidanceActionProvider } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createProjectGuidance, writeProjectRoot, type ProjectGuidance } from "@molis-ai/molis-work-module-projects";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

// A project's guidance over the platform's store (batch 44: these two cases were Goals' in tests/v1.test.ts and keep their assertions).
// The writes still carry the project and the actor beside the input, as the Goals commands took them; the store takes them apart.

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-project-guidance-"));
  const store = new LocalProjectDatabase(join(directory, "molis-work.db"));
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  writeProjectRoot(store.db, "board-1", "2026-08-15T00:00:00.000Z");
  class Ports {
    readonly db = store.db;
    readonly journal = new LocalSqliteJournal(store.db);
    readonly #digest = "sha256";
    now() { return new Date("2026-08-15T00:00:00.000Z"); }
    requestHash(value: unknown) { return createHash(this.#digest).update(canonicalJsonText(value)!).digest("hex"); }
  }
  const guidance = createProjectGuidance(new Ports());
  return { store, guidance };
}

type Scoped<Input> = Input & { project_id: string; actor_id: string };
function addGuidance(guidance: ProjectGuidance, { project_id, actor_id, ...input }: Scoped<AddProjectGuidanceInput>) {
  return guidance.add(project_id, actor_id, input);
}
function updateGuidance(guidance: ProjectGuidance, { project_id, actor_id, ...input }: Scoped<UpdateProjectGuidanceInput>) {
  return guidance.update(project_id, actor_id, input);
}

test("project guidance is user-confirmed, deduplicated, and rendered as a stable prompt prefix", t => {
  const { store, guidance } = fixture(t);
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
});

test("project guidance edits, deactivation, and restoration preserve immutable revisions without a Goal queue", t => {
  const { store, guidance } = fixture(t);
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
});

test("project guidance undo through the page's provider checks the current history before writing", async t => {
  const { store, guidance } = fixture(t);
  const project = "board-1";
  let beforeWrite: (() => void) | undefined;
  const service = new ActionService(undefined, { beforeEffect: () => { beforeWrite?.(); } });
  service.registerProvider(projectGuidanceActionProvider(project, store.db));
  const caller: ActionCallContext = {
    actor_id: "me", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["projects:guidance-read", "projects:guidance"],
  };
  const page = bindActionClient(service, () => caller);
  const original = await page.invoke(actions.add, { kind: "context", content: "Original", source_refs: ["source:1"], idempotency_key: "add" });
  const guidance_id = original.entry.guidance_id;
  const edit = { action: "edit" as const, guidance_id, kind: "constraint" as const, content: "New", source_refs: ["source:2"], idempotency_key: "edit" };
  const { proposal } = guidance.propose(project, "assistant", edit);
  const accepted = await page.invoke(actions.decide, { proposal_id: proposal.proposal_id, decision: "accept" });
  const undo = { action: "undo" as const, guidance_id, undo_revision_id: accepted.revision_id, idempotency_key: "undo" };
  const writeOnly = bindActionClient(service, () => ({ ...caller, permissions: ["projects:guidance"] }));
  await assert.rejects(writeOnly.invoke(actions.update, undo), { code: "actions.forbidden" });
  assert.deepEqual(guidance.read(project).entries, [accepted.entry]);
  const restored = await page.invoke(actions.update, undo);
  assert.deepEqual([restored.entry.content, restored.entry.source_refs], ["Original", ["source:1"]]);
  const edited = await writeOnly.invoke(actions.update, edit);
  beforeWrite = () => { guidance.update(project, "other", { ...edit, content: "Later", source_refs: ["source:3"] }); };
  await assert.rejects(page.invoke(actions.update, { ...undo, undo_revision_id: edited.revision.revision_id, idempotency_key: "late" }),
    { code: "projects.guidance.undo_changed" });
  assert.deepEqual(guidance.read(project).entries.map(e => [e.content, e.source_refs]), [["Later", ["source:3"]]]);
});

test("project guidance undo restores only the preceding revision, including a sources-only change and a retry", t => {
  const { guidance } = fixture(t);
  const project = "board-1", person = "user-1";
  const original = { kind: "context" as const, content: "Original\r\n  原文", source_refs: ["source:1"] };
  const added = guidance.add(project, person, { ...original, idempotency_key: "add" });
  const guidance_id = added.entry.guidance_id;
  const propose = (key: string, source: string) => guidance.propose(project, "assistant", {
    action: "edit", guidance_id, ...original, source_refs: [source], idempotency_key: key,
  }).proposal.proposal_id;
  const proposal_id = propose("suggest", "source:2");
  const edit = { action: "edit" as const, guidance_id, ...original, source_refs: ["source:1b"], idempotency_key: "edit" };
  guidance.update(project, "other", edit);
  const accepted = guidance.decide(project, person, { decision: "accept", proposal_id });
  assert.deepEqual(accepted.entry?.source_refs, ["source:2"]);
  assert.equal(accepted.revision_id, guidance.read(project).revisions[0]!.revision_id);
  const undo = { action: "undo" as const, guidance_id, undo_revision_id: accepted.revision_id, idempotency_key: "undo" };
  const restored = guidance.update(project, person, undo);
  assert.deepEqual([restored.entry.content, restored.entry.source_refs, restored.entry.revision], [original.content, ["source:1b"], 4]);
  assert.deepEqual(guidance.read(project).revisions.map(r => r.source_refs), [["source:1b"], ["source:2"], ["source:1b"], ["source:1"]]);
  const next = guidance.update(project, "other", { ...edit, content: "Later", idempotency_key: "later" });
  assert.deepEqual(guidance.update(project, person, undo), { ...restored, replayed: true });
  assert.deepEqual(guidance.read(project).entries, [next.entry], "a late retry can't write over a later edit");
  assert.throws(() => guidance.update(project, person, { ...undo, undo_revision_id: added.revision_id }),
    { code: "projects.guidance.idempotency_key_reused" });
});

test("project guidance undo checks the person, entry and exact current change even after the wording returns", t => {
  const { guidance, store } = fixture(t);
  const project = "board-1", person = "user-1";
  const add = (content: string) => guidance.add(project, person, { kind: "context", content, idempotency_key: content });
  const original = add("Original"), other = add("Another");
  const guidance_id = original.entry.guidance_id;
  const edit = { action: "edit" as const, guidance_id, kind: "constraint" as const, content: "New", source_refs: ["source:2"], idempotency_key: "edit" };
  const changed = guidance.update(project, person, edit);
  const undo = { action: "undo" as const, guidance_id, undo_revision_id: changed.revision.revision_id, idempotency_key: "undo" };
  const events = () => store.db.prepare("SELECT COUNT(*) AS n FROM events").get();
  const conflict = { code: "projects.guidance.undo_changed", text_key: "workbench.project-guidance.error.undo-changed" };
  assert.throws(() => guidance.update(project, "other", undo), conflict);
  assert.throws(() => guidance.update(project, person, { ...undo, guidance_id: other.entry.guidance_id }), conflict);
  assert.throws(() => guidance.update(project, person, { ...undo, undo_revision_id: undefined }), { code: "projects.guidance.invalid" });
  guidance.update(project, "other", { ...edit, content: "In between", source_refs: ["source:3"] });
  const returned = guidance.update(project, person, { ...edit, idempotency_key: "back" });
  assert.equal(returned.entry.content, changed.entry.content);
  const before = guidance.read(project), cursor = events();
  assert.throws(() => guidance.update(project, person, undo), conflict);
  assert.deepEqual(guidance.read(project), before);
  assert.deepEqual(events(), cursor);
  const off = guidance.update(project, person, { guidance_id, action: "deactivate", idempotency_key: "stop" });
  assert.equal(guidance.update(project, person, { ...undo, undo_revision_id: off.revision.revision_id }).entry.active, true);
  const undoneAdd = guidance.update(project, person, { ...undo, guidance_id: other.entry.guidance_id, undo_revision_id: other.revision_id, idempotency_key: "undo-add" });
  assert.equal(undoneAdd.entry.active, false);
  const again = guidance.add(project, person, { kind: "context", content: "Another", idempotency_key: "again" });
  assert.equal(again.created, false);
  assert.equal(again.entry.active, true);
  assert.equal(guidance.update(project, person, { ...undo, guidance_id: other.entry.guidance_id, undo_revision_id: again.revision_id, idempotency_key: "undo-restore" }).entry.active, false);
});

test("project guidance undo preserves unreadable sources in place and refuses a missing or unreadable prior version", t => {
  const { guidance, store } = fixture(t);
  const project = "board-1", person = "user-1";
  const added = guidance.add(project, person, { kind: "context", content: "Original", source_refs: ["source:1"], idempotency_key: "add" });
  const guidance_id = added.entry.guidance_id;
  const broken = '{"broken":';
  for (const table of ["guidance_entries", "guidance_revisions"]) {
    store.db.prepare(`UPDATE ${table} SET source_refs_json = ? WHERE guidance_id = ?`).run(broken, guidance_id);
  }
  const edit = { action: "edit" as const, guidance_id, kind: "context" as const, content: "Edited", idempotency_key: "edit" };
  const changed = guidance.update(project, person, edit);
  const undo = { action: "undo" as const, guidance_id, undo_revision_id: changed.revision.revision_id, idempotency_key: "undo" };
  const restored = guidance.update(project, person, undo);
  assert.equal(restored.entry.content, "Original");
  assert.equal(restored.entry.sources_unreadable, true);
  assert.deepEqual(store.db.prepare("SELECT source_refs_json FROM guidance_entries WHERE guidance_id = ?").get(guidance_id), { source_refs_json: broken });
  const replaced = guidance.update(project, person, { ...edit, source_refs: ["source:2"], idempotency_key: "replace" });
  const unavailable = { code: "projects.guidance.undo_unavailable", text_key: "workbench.project-guidance.error.undo-unavailable" };
  const revert = () => guidance.update(project, person, { ...undo, undo_revision_id: replaced.revision.revision_id, idempotency_key: "revert" });
  assert.throws(revert, unavailable);
  assert.deepEqual(guidance.read(project).entries, [replaced.entry]);
  store.db.prepare("DELETE FROM guidance_revisions WHERE revision_id = ?").run(restored.revision.revision_id);
  assert.throws(revert, unavailable);
  assert.deepEqual(guidance.read(project).entries, [replaced.entry]);
});

test("project guidance rejects an unknown kind and empty content, and sets no project total", t => {
  const { guidance } = fixture(t);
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
});

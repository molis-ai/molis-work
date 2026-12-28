import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AddProjectGuidanceInput, UpdateProjectGuidanceInput } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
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

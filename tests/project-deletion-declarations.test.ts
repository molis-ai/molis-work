import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { CONTEXT_ONBOARDING_HOME_TABLES, ensurePreinstalled, openHomePluginStore, ownerLabel, PREINSTALLED_LIST, projectDeletedHooksFor } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { pluginManifestDigest, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

const catalog = PREINSTALLED_LIST;

/** The test's own plugins, by the name the test calls them: a deletion step is named by the plugin's UUID. */
const uuids = new Map<string, string>();
const uuidFor = (id: string) => uuids.get(id) ?? uuids.set(id, randomUUID()).get(id)!;

/**
 * An entry for the test: a real entry's other parts with a probe library in each partition that says what its project's deletion shows
 * (the deletion reads only that library's `deletion`), under its own id.
 */
function declaringEntry(id: string, deletion: { label: string; order?: number }): PluginManifest {
  const template = catalog.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("work-brief"));
  assert.ok(template);
  const library = { version: 1, read_permission: "storage:private", write_permission: "storage:private",
    schema: "CREATE TABLE probe_rows (id TEXT PRIMARY KEY);", deletion };
  return { ...template.manifest, plugin_uuid: uuidFor(id), databases: { partition: library } } as PluginManifest;
}

/** A real install table and per-test archived declarations. No process-wide catalog is mutated. */
function populate(home: string, extra: PluginManifest[] = []) {
  const { db } = openHomePluginStore(home);
  try {
    ensurePreinstalled({ key: db, db, home });
    const rows = new SqlitePluginRuntimeRepository(db);
    const template = rows.get(builtinPluginUuid("work-brief"))!;
    extra.forEach((manifest, index) => {
      const id = manifest.plugin_uuid;
      rows.save({ ...template, plugin_id: id, install_id: id, installation_generation: randomUUID(),
        package_digest: undefined, package_source: undefined, manifest_digest: pluginManifestDigest(manifest),
        installed_at: new Date(Date.UTC(2026, 11, 18, 0, 0, index)).toISOString() }, manifest);
    });
  } finally { db.close(); }
}

async function withFreshHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-declarations-"));
  const home = join(directory, "home");
  try { return await run(home); } finally { releaseHeldHomeSqlite(home); await rm(directory, { recursive: true, force: true }); }
}

test("RAC-563 a plugin's project data is what it declares, and the confirmation dialog lists it in the declared order", async () => {
  installHostUiText();
  await withFreshHome(async home => {
    populate(home);
    const owners = projectDeletedHooksFor(home).owners();
    // The ids are the receipt's stable names, so a change here orphans the steps of receipts that are still pending. Batch 106 adds
    // `partition-platform`: the due entries, overview rows and evidence holds the platform keeps for a partition. Batch 108 adds Issues,
    // Cognia and Jelly, whose library in each partition goes with it; they declare no words of their own, so the platform names them.
    // Batch 109-3 removes `plugin-project-reach`: no Home package reads or writes a project any more, so there is no consent of that kind to clear.
    // Batch 113 B1 adds Risk, whose library in each partition goes with it (after Todo, its declared order 70).
    // Batch 113 B1 adds Coding, whose library in each partition goes with it (its declared order 75).
    // Batch 113-5 K1 removes `plugin-builder`: the old Studio and its project data are gone.
    // 113-4 ② item 9: the steps of the Home's blocks come from the owners' `forgetProject` in the Host's list, adding `context-onboarding`;
    // the `observation` block's two steps (work records, then their evaluation) run last of all (`WORK_RECORDS_PRIORITY`).
    // Batch 113 P3a removes `task-grants`: a task reads by the space's default, so there is no grant ledger to clear (D-23).
    // Wave A2 (`SLIM-05`) + Wave B3a (`SLIM-09`): `outbound-mcp`, `functions`, `characters`, `blueprints`, and `external-sessions`
    // tables live in `home/home.db` (`HOME_DATABASE_TABLES`), so their `forgetProject` steps run together via `homeBlockProjectOwners`.
    // Batch 111 adds `asset-blobs`: the bodies of fixed versions kept for this project. Batch 111-3b removes `artifacts`: the 成果库's big
    // originals are assets of the project now, which `asset-blobs` forgets with the bodies. 125-3a adds `notifications`: what the person was told there.
    // 115-9 adds Git, whose library in each partition goes with it (its declared order 66). Batch 132 adds `discussion`: what was said in the project. 115-2A adds `agent-works`: the work plugins had an AI do there.
    // The convergence round adds `page-letters`, the letters the person sent from the platform's card there, and `change-undos`, how what an AI changed there is undone.
    // Proactive help (117-5) adds `assistant-proactive`: when the Assistant looked the project over by itself, and what it said there.
    // Daily review fix (SLIM-05) adds `skill-settings`: per-project skill switches, scene bindings, uses, lineage, and cases in `home.db`.
    assert.deepEqual(owners.map(owner => owner.id), [
      ...["goals", "pages", "form", "dataset", "ppt", "work-brief", "feed", "workflows", "inbox", "todo", "schedule", "git", "risk", "coding", "lingguang", "images",
        "cognia", "issues", "jelly"].map(builtinPluginUuid), "assistant", "mainline", "context-onboarding", "knowledge", "asset-blobs", "assistant-proactive", "agent-works", "change-undos", "recent-deletions", "page-letters", "team-page-drafts", "skill-settings", "outbound-mcp", "plugin-originals", "conversation-attachments",
      "functions", "notifications", "characters", "blueprints", "external-sessions", "discussion", "plugin-connections", "automation-recommendations", "partition-platform", "memory", "agent-sessions", "search", "observation-holds", "observation", "evaluation",
    ]);
    assert.deepEqual(runWithLocale("zh", () => owners.flatMap(owner => owner.label ? [ownerLabel(owner)] : [])), [
      "项目中的目标、关系、进展及提案、审批等记录", "文档与文件夹", "问卷及收到的全部回答", "数据表及历史版本", "演示稿", "简报、历史版本与编辑记录", "订阅来源、消息与捕捉规则", "工作流与运行记录", "收件箱的下一步规则设置与处理记录", "本空间的待办事项与修改记录", "定时任务及执行记录", "本地 PR 发送记录、待发送内容、修复记录和 PR 评论处理记录", "当前空间的风险、关联内容与变更记录",
      "Coding 对话、计划草稿与已保存历史", "灵光中的想法与对话", "图片生成记录与已生成的图片",
      "Cognia 在这个项目里的数据", "问题记录 在这个项目里的数据", "Jelly 在这个项目里的数据", "助理在这个项目里的工作", "这个项目主线上的事项与排列", "项目资料的卡片与整理记录",
      "这个项目用哪些判断规则，以及判断记录", "此项目的角色、默认角色与角色执行记录", "本项目允许 AI 读取外部会话的授权和会话归属建议", "这个项目讨论里的消息、话题和结论",
      "此项目及其角色的记忆", "这个项目里和 AI 的对话、它们的子任务与存下的输出", "这个项目的工作记录与核验备份",
    ]);
    // No catalog entry carries code that clears a project's data.
    // A library in each partition says what goes with it (`deletion`); the platform removes its whole file.
    const declared = catalog.flatMap(entry => {
      const label = entry.manifest.databases?.partition?.deletion?.label;
      return label ? [{ id: entry.manifest.plugin_uuid, label }] : [];
    });
    assert.deepEqual(declared.map(entry => entry.id).sort(), ["coding", "dataset", "feed", "form", "git", "goals", "images", "inbox", "lingguang", "pages", "ppt", "risk", "schedule", "todo", "work-brief", "workflows"].map(builtinPluginUuid).sort());
    assert.deepEqual(catalog.filter(entry => "project_data" in entry).map(entry => entry.manifest.plugin_uuid), []);
    for (const entry of declared) assert.equal(owners.find(owner => owner.id === entry.id)?.label, entry.label, entry.id);
  });
});

test("an installed plugin's declaration is cleared by project deletion without the Host naming it", async () => {
  await withFreshHome(async home => {
    populate(home, [declaringEntry("declared-in-test", { label: "声明里的数据", order: 0 })]);
    const hooks = projectDeletedHooksFor(home);
    const owners = hooks.owners();
    assert.equal(owners[0]?.id, uuidFor("declared-in-test"), "its declared order puts it first");
    assert.equal(owners[0]?.label, "声明里的数据");
    assert.equal(await hooks.clear(uuidFor("declared-in-test"), "project-1"), true);
    assert.equal(existsSync(join(home, "projects", "project-1")), false, "a library that does not exist yet has nothing to clear and is not made");
  });
});

test("declarations without an order run after every numbered one, in directory order", async () => {
  const entry = (id: string, order?: number) => declaringEntry(id, { label: id, ...(order === undefined ? {} : { order }) });
  await withFreshHome(async home => {
    populate(home, [entry("unordered-a"), entry("early", 5), entry("unordered-b")]);
    const ids = projectDeletedHooksFor(home).owners().map(owner => owner.id);
    assert.equal(ids[0], uuidFor("early"));
    const [a, b, images, host] = [ids.indexOf(uuidFor("unordered-a")), ids.indexOf(uuidFor("unordered-b")), ids.indexOf(builtinPluginUuid("images")), ids.indexOf("assistant")];
    assert.ok(images >= 0 && images < a && a < b && b < host, ids.join(","));
  });
});

test("a release's uninstall keeps a deletion owner only while its data is retained", async () => {
  await withFreshHome(async home => {
    populate(home);
    const retained = builtinPluginUuid("todo"), removed = builtinPluginUuid("pages");
    const { db } = openHomePluginStore(home);
    try {
      const rows = new SqlitePluginRuntimeRepository(db);
      for (const id of [removed, retained]) rows.save({ ...rows.get(id)!, state: "uninstalled", retain_private_data: id === retained });
    } finally { db.close(); }
    const owners = projectDeletedHooksFor(home).owners();
    assert.equal(owners.some(owner => owner.id === removed), false);
    assert.equal(owners.some(owner => owner.id === retained), true);
  });
});

test("BL-onboarding-journeys-project-deleted a deleted project's onboarding journeys go with it (one transaction: the forgetHomeProject case in storage-partition-library); other projects' stay", async () => {
  await withFreshHome(async home => {
    const owner = projectDeletedHooksFor(home).owners().find(item => item.id === "context-onboarding");
    assert.ok(owner);
    await owner.clear("gone");
    assert.equal(existsSync(join(home, "home")), false, "a Home that never made home.db has nothing to forget and gets no file");
    mkdirSync(home, { recursive: true });
    try {
      withHomeDatabase(home, CONTEXT_ONBOARDING_HOME_TABLES, ({ writer }) => {
        for (const [id, project] of [["j1", "gone"], ["j2", "kept"], ["j3", "gone"], ["j4", null]] as const)
          writer.prepare("INSERT INTO context_onboarding_journeys VALUES (?, ?, '2026-12-02T00:00:00.000Z')").run(id, JSON.stringify({ id, project_id: project }));
      });
      await owner.clear("gone");
      assert.deepEqual(withHomeDatabase(home, CONTEXT_ONBOARDING_HOME_TABLES, ({ reader }) =>
        reader.prepare("SELECT id FROM context_onboarding_journeys ORDER BY id").all().map(row => row.id)), ["j2", "j4"]);
    } finally { releaseHeldHomeSqlite(home); }
  });
});

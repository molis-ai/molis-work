import { pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, openHomePluginStore, partitionPluginScope, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { SNAPSHOT_SOURCE, snapshotSourcePlugin } from "./fixtures/snapshot-source-plugin.js";
import { createGitPlugin } from "@molis-ai/molis-work-plugin-git";
import { createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";
import { SNAPSHOT_READER, snapshotReaderPlugin } from "./fixtures/snapshot-reader-plugin.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack } from "./fixtures/page-text.js";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "coding-companion-inputs-"));
  const databasePath = join(directory, "project.db");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const artifacts = new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }), processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  // Git keeps a library in each partition, so it starts only with the Home's install table and its own scope in this one.
  const git = createGitPlugin(), installs = openHomePluginStore(directory);
  const partitionScope = partitionPluginScope(directory, DEMO_PROJECT_ID, git.manifest.plugin_uuid, installIdentity(git.manifest));
  mkdirSync(partitionScope.root, { recursive: true });
  const platform = createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db,
    artifacts, processItems, ui: new UiHost(), home: null, installDatabase: installs.db, partitionScope, privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  const contexts = new Map<string, PluginStartContext>();
  const capture = (definition: PluginDefinition): PluginDefinition => ({ ...definition, async start(context) {
    contexts.set(context.plugin_id, context);
    return definition.start(context);
  } });
  const close = async () => {
    for (const { install_id } of contexts.values()) await platform.runtime.stop(install_id);
    store.close(); installs.db.close(); rmSync(directory, { recursive: true, force: true });
  };
  const report = await platform.start([snapshotSourcePlugin(), git, createDiffPlugin(), snapshotReaderPlugin()]
    .map(definition => (preinstalledEntry(platform, capture(definition)))));
  if (report.failed.length || report.blocked.length) await close();
  assert.deepEqual(report.failed, []); assert.deepEqual(report.blocked, []);
  const id = (name: string) => isPluginUuid(name) ? name : builtinPluginUuid(name);
  const bind = (target: string, targetPort: string, source: string, sourcePort: string) => platform.wiring.bind({
    project_id: DEMO_PROJECT_ID, actor_id: "tester", target_plugin_id: id(target), target_port: targetPort,
    source_plugin_id: id(source), source_port: sourcePort, origin: "user",
  });
  bind("diff", "git-changeset", "git", "changeset");
  bind(SNAPSHOT_READER.plugin_id, SNAPSHOT_READER.port, SNAPSHOT_SOURCE.plugin_id, "before");
  const outputs = (plugin: string) => contexts.get(id(plugin))!.services!.outputs!;
  await platform.wiring.drain();
  const state = async (plugin: "diff" | "snapshot-reader") => {
    const restore = installTextForTest({ locale: "zh", packs: plugin === "diff" ? [pagePack(plugin, "zh")] : [] });
    try {
      const pluginId = plugin === "diff" ? "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb" : SNAPSHOT_READER.plugin_id;
      const response = await platform.router().dispatch({ method: "GET", pathname: `/api/plugins/${pluginId}/state`, actor_id: "tester", query: {} });
      assert.equal(response?.status, 200, JSON.stringify(response?.body));
      return (response!.body as { view: Record<string, any> }).view;
    } finally { restore(); }
  };
  return { artifacts, processItems, platform, outputs, state, close };
}

test("Diff consumes its selected Git input group and preserves that group while input is missing", async () => {
  const host = await fixture();
  try {
    host.platform.wiring.selectInputGroup("b146d5da-fb05-4e3a-9e7a-1b1038f79ceb", "git-change-set");
    await host.platform.wiring.drain();
    const waiting = await host.state("diff");
    assert.equal(waiting.phase, "waiting"); assert.equal(waiting.group, "git-change-set");
    host.outputs("git").publish({ port: "changeset", content: { kind: "inline", payload: {
      workspace: { workspace_id: "ws", name: "项目" }, path: ["note.txt"], before_exists: true, after_exists: true,
      before: "old\n", after: "new\n", source: { kind: "comparison", comparison_id: "fixed-git-diff" },
    } } });
    await host.platform.wiring.drain();
    const ready = await host.state("diff");
    assert.equal(ready.phase, "ready"); assert.equal(ready.group, "git-change-set");
    assert.deepEqual(ready.rows.map((row: { kind: string; text: string }) => [row.kind, row.text]), [["delete", "old"], ["insert", "new"]]);
    host.outputs("git").invalidate("changeset", "重新选择原变更");
    await host.platform.wiring.drain();
    const invalidated = await host.state("diff");
    assert.equal(invalidated.phase, "waiting"); assert.equal(invalidated.group, "git-change-set");
    assert.deepEqual(invalidated.rows, []);
  } finally { await host.close(); }
});

test("a required input never hands on retained payload from an unavailable or archived Artifact", async () => {
  const host = await fixture();
  try {
    assert.equal((await host.state("snapshot-reader")).phase, "waiting");
    const publish = () => host.outputs(SNAPSHOT_SOURCE.plugin_id).publish({ port: "before", content: { kind: "inline", payload: {
      workspace: { workspace_id: "ws", name: "项目" }, path: ["note.txt"], text: "中文🙂\n",
    } } }).artifact;
    publish(); await host.platform.wiring.drain();
    host.outputs(SNAPSHOT_SOURCE.plugin_id).invalidate("before", "已切换工作区，请固定新快照");await host.platform.wiring.drain();
    const reset = await host.state("snapshot-reader");
    assert.equal(reset.phase, "waiting");assert.equal(reset.text, undefined);
    const first = publish(); await host.platform.wiring.drain();
    const ready = await host.state("snapshot-reader");
    assert.equal(ready.phase, "ready"); assert.equal(ready.text, "中文🙂\n"); assert.equal(ready.content_version, first.version);
    host.processItems.commands.markUnavailable({ project_id: DEMO_PROJECT_ID, actor_id: "tester", version_uuid: first.version_uuid, reason: "原内容不可读取" });
    const unavailable = await host.state("snapshot-reader");
    assert.equal(unavailable.phase, "unavailable"); assert.equal(unavailable.text, undefined);
    const second = publish(); await host.platform.wiring.drain();
    assert.equal((await host.state("snapshot-reader")).phase, "ready");
    host.processItems.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, actor_id: "tester", version_uuid: second.version_uuid });
    const archived = await host.state("snapshot-reader");
    assert.equal(archived.phase, "unavailable"); assert.equal(archived.text, undefined);
  } finally { await host.close(); }
});

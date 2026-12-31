import { fakeAgentHostActions, pluginActions } from "./fixtures/plugin-actions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, openHomePluginStore, partitionPluginScope, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { acquireStorageOwner, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { CODING_PLUGIN_ID, codingManifest, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

/**
 * Coding really starts under Plugin Runtime.
 *
 * This is what has to be true before the Manifest may say `app`: not that the
 * code exists, but that the Runtime activates it, isolates it, and starts it
 * holding every permission it declares (install means grant).
 */

/** A project's platform; given a plugin with a library in each partition (Coding), it starts that plugin as the per-partition assembly does. */
function project(directory: string, partition?: PluginManifest) {
  const file = join(directory, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const home = partition ? join(directory, "home") : null;
  if (home) mkdirSync(home, { recursive: true });
  const storageOwner = home ? acquireStorageOwner(join(home, "agent-runtime")) : null;
  const withCatalog: NonNullable<Parameters<typeof seedConfiguredModels>[3]> | undefined = storageOwner
    ? (options, operation) => withMolisWorkProjectCatalog({ ...options, storageOwner }, operation)
    : undefined;
  const installs = home ? openHomePluginStore(home) : null;
  const partitionScope = partition && home && installs
    ? partitionPluginScope(home, DEMO_PROJECT_ID, partition.plugin_uuid, installIdentity(partition))
    : undefined;
  if (partitionScope) mkdirSync(partitionScope.root, { recursive: true });
  const artifacts = new ArtifactsModule({
    db: store.db,
    appendEvent: (event) => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId),
  });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: (event) => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  const platform = createPluginPlatform({ actions,
    project_id: DEMO_PROJECT_ID,
    actor_id: "tester",
    db: store.db,
    artifacts,
    processItems,
    ui: new UiHost(),
    home: home ? { directory: home, completeText: () => undefined, consents: new MemoryPluginConsentLedger(),
      assertStorageOwner: () => { throw new Error("this platform holds no Home storage owner"); }, storedServiceAllows: () => undefined } : null,
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    ...(installs && partitionScope ? { installDatabase: installs.db, partitionScope } : {}),
  });
  return {
    store: {
      close: () => {
        store.close();
        installs?.db.close();
        if (home) releaseHeldHomeSqlite(home);
        storageOwner?.release();
      },
    },
    platform, actions, home, withCatalog,
  };
}

test("Coding 由 Plugin Runtime 启动，并注册它声明的视图", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coding-activation-"));
  try {
    const { store, platform } = project(directory, codingManifest);
    const report = await platform.start([
      preinstalledEntry(platform, createCodingPlugin()),
    ]);
    assert.deepEqual(report.failed, []);
    assert.deepEqual(report.blocked, []);
    assert.deepEqual(report.running, [CODING_PLUGIN_ID], "Coding 必须真的跑起来");
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Moved from project-plugin-startup.test.ts when Coding left the project's group for its own instance in each partition (batch 113 B1).
test("Coding 起来时 Agent 服务还没接上：它的状态路由按没人提供的动作拒绝；接上之后同一个实例列出 Home 的模型", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coding-activation-"));
  try {
    // A Home the Host has opened once, so its own catalog (where the models are configured) is there.
    await new MolisWorkLocalHost({ homeDirectory: join(directory, "home"), completeText: null }).close();
    const { store, platform, actions, home, withCatalog } = project(directory, codingManifest);
    try {
      const report = await platform.start([preinstalledEntry(platform, createCodingPlugin())]);
      assert.deepEqual(report.running, [CODING_PLUGIN_ID]);
      const install = platform.supervisor.installation(CODING_PLUGIN_ID)!;
      const invokeState = () => platform.router().dispatch({ method: "GET", pathname: `/api/plugins/${CODING_PLUGIN_ID}/state`, actor_id: "tester", query: {}, holds: install.holds });
      // Before the Agent service is attached: the first call, to its runtime directory, is the one that fails, as an action nobody provides.
      // Coding has no `ready` gate of its own to answer first, and the Agent actions initialize themselves when called.
      let agentCalls = 0;
      const refused = await invokeState();
      assert.notEqual(refused!.status, 200);
      assert.match(JSON.stringify(refused!.body), /actions\.dependency_missing/);
      assert.equal(agentCalls, 0, "the first call was the refused one; nothing was waited on before it");
      // The model list is not a port a later caller attaches: it is the Home's own provider catalog through `services.model`, so a model
      // configured now is listed as soon as the Agent service answers, by the same plugin instance.
      await seedConfiguredModels(home!, [{ provider_id: "late", model_id: "chosen" }], undefined, withCatalog);
      fakeAgentHostActions(actions, definition => {
        agentCalls++;
        if (definition.capability_id === agentHostCapabilities.listRuntimes.capability_id) return [];
        throw new Error(`Unexpected agent action ${definition.capability_id}`);
      });
      const response = await invokeState();
      assert.equal(response!.status, 200, JSON.stringify(response));
      assert.equal(platform.supervisor.installation(CODING_PLUGIN_ID)?.install_id, install.install_id, "the same instance answers");
      const models = (response!.body as { models: Array<{ provider_id: string; model_id: string }> }).models;
      assert.deepEqual(models.map(({ provider_id, model_id }) => ({ provider_id, model_id })), [{ provider_id: "late", model_id: "chosen" }]);
    } finally { store.close(); }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Batch 109 (install means grant, user decision 2026-11-28): the one consent at install grants every permission the Manifest declares,
// so there is no install that lacks a declared permission and no start check that refuses one. What stays true: a plugin that is not
// of the Host's build and declares artifact:write starts holding it, and is never left running short of it until it publishes.
test("装上即授予：声明了 artifact:write 的插件起来时就持有它，而不是起来之后在发布时才炸", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coding-activation-"));
  try {
    const { store, platform } = project(directory);
    // 随宿主发布的构建（Coding）一律拿到它声明的全部权限（安装即授权，`installPreinstalled`）；这里用一个不随宿主发布、同样声明 artifact:write 的插件。
    const needsWrite = definePlugin({ manifest: { plugin_uuid: "beb15c18-4a1a-40a8-91b3-9a11f660e003", name: "需要写成果",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [{ permission: "artifact:write", reason: "发布成果" }], capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [] }, async start() { return {}; } });
    const report = await platform.start([{ definition: needsWrite }]);
    assert.deepEqual(report.failed, []); assert.deepEqual(report.blocked, []);
    assert.deepEqual(report.running, ["beb15c18-4a1a-40a8-91b3-9a11f660e003"], "装上即授予，起得来");
    const started = platform.runtime.list().find(record => record.plugin_id === "beb15c18-4a1a-40a8-91b3-9a11f660e003");
    assert.deepEqual(started?.grants, ["artifact:write"], "装上时记下声明的 artifact:write");
    assert.equal(platform.supervisor.installation("beb15c18-4a1a-40a8-91b3-9a11f660e003")?.holds("artifact:write"), true, "起来时就持有它");
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("跑起来的贡献，恰好兑现 Manifest 声明的那两个视图", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coding-activation-"));
  try {
    const { store, platform } = project(directory, codingManifest);
    const report = await platform.start([preinstalledEntry(platform, createCodingPlugin())]);
    assert.deepEqual(report.running, [CODING_PLUGIN_ID]);

    const contribution = platform.supervisor.contribution(CODING_PLUGIN_ID);
    assert.notEqual(contribution, null, "跑着就该拿得到它的贡献");
    assert.ok(contribution);

    const rendered = (contribution as { views?: ReadonlyArray<{ descriptor: { contribution_id: string } }> })
      .views?.map((view) => view.descriptor.contribution_id).sort() ?? [];
    const declared = [...new Set((codingManifest.ui.views ?? []).map((view) => view.contribution_id))].sort();
    assert.deepEqual(rendered, declared,
      "声明了几个视图就要兑现几个——平台会因为少一个而拒绝激活");
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

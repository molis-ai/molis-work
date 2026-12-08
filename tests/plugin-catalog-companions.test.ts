import assert from "node:assert/strict";
import test from "node:test";

import {
  BUILTIN_PLUGIN_CATALOG, railEntries,
} from "@molis-ai/molis-work-app-workbench";
import { availableProjectPluginIds, BUILTIN_PLUGIN_REGISTRY, BUILTIN_PLUGIN_IDS, requiredCompanions } from "@molis-ai/molis-work-app-local-host";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { SNAPSHOT_READER, snapshotReaderManifest } from "./fixtures/snapshot-reader-plugin.js";
import { snapshotSourcePlugin } from "./fixtures/snapshot-source-plugin.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

/**
 * Enabling a Plugin has to leave the user with something that can work.
 *
 * A Plugin whose required input nobody in the project can publish is a
 * navigation entry that will never fill, with nothing on screen to explain why.
 * These assertions are about that, not about a particular list.
 */

test("工作目录由项目系统服务提供，Git 不安装旧 Workspace 插件；Files 已退役，不再是可启用的插件", () => {
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has("files"), false);
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.companions("git"), []);
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has("workspace"), false);
});

/** A catalog entry for the fixtures: only what the companions are worked out from (the key and the Manifest). */
const entry = (project_plugin_id: string, manifest: PluginManifest) => ({ project_plugin_id, manifest }) as PluginRegistration;

test("必选输入从 Manifest 推出伴随插件：有人发布这类过程项就带上它，可选输入与没人发布的类型不拉人", () => {
  const reader = entry(SNAPSHOT_READER.project_plugin_id, snapshotReaderManifest), source = entry("snapshot-source", snapshotSourcePlugin().manifest);
  // Its required snapshot defaults to the platform's materials, which every project has; no plugin in this catalog publishes one.
  assert.deepEqual(requiredCompanions(reader.project_plugin_id, [reader]), []);
  // A plugin that publishes the type comes along, because enabled alone the input could never be bound.
  assert.deepEqual(requiredCompanions(reader.project_plugin_id, [reader, source]), ["snapshot-source"]);
  const optional = entry("optional-reader", { ...snapshotReaderManifest, ports: { inputs: snapshotReaderManifest.ports!.inputs.map(port => ({ ...port, optional: true })), outputs: [] } });
  assert.deepEqual(requiredCompanions(optional.project_plugin_id, [optional, source]), [], "an optional input brings nobody");
  // No built-in plugin has a required input any longer, so none brings a companion of its own.
  for (const id of BUILTIN_PLUGIN_IDS) assert.deepEqual(requiredCompanions(id), [], id);
});

test("输入全是可选的插件不拉人：单独开着也是能解释的状态", () => {
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.companions("diff"), []);
  // Coding's inputs are all optional too, so they bring nobody; Git comes along only because its Manifest declares it `enable_with`
  // (batch 109-2 V9: enabling Coding enables Git by default, and Git can still be removed on its own, V10).
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.companions("coding"), ["git"]);
  assert.deepEqual(requiredCompanions("coding"), [], "no required input of Coding brings a companion");
});

test("Feed 仍然带上 Inbox：手写的伴随关系没有被推导覆盖掉", () => {
  assert.equal(BUILTIN_PLUGIN_REGISTRY.companions("feed").includes("inbox"), true);
});

test("新插件都能被项目启用，否则面板永远挂不上去", () => {
  for (const id of ["git", "diff", "coding"]) {
    assert.equal(BUILTIN_PLUGIN_REGISTRY.has(id), true, `${id} 应当可以被项目启用`);
    assert.equal(BUILTIN_PLUGIN_IDS.includes(id), true);
  }
});

test("每个目录里的插件都在导航条上有自己的一格", () => {
  const enabled = BUILTIN_PLUGIN_IDS;
  const rail = railEntries(enabled).map((entry) => entry.id);
  for (const entry of BUILTIN_PLUGIN_CATALOG) {
    const hasNavigator = (entry.manifest.ui.views ?? []).some((view) => view.slot === "navigator");
    if (!hasNavigator) continue;
    assert.equal(rail.includes(entry.project_plugin_id), true,
      `${entry.project_plugin_id} 声明了 navigator 视图却没出现在导航条上`);
  }
});

test("W1-c 内置插件在导航条上的顺序由各自声明的 order 决定，与插件身份无关", () => {
  // Batch 113 W1-c: identities became UUIDs, so the built-ins that shared an order (todo/workflows, git/inbox, jelly/schedule, form/issues)
  // now declare distinct ones. The rail is the one main showed when they were still ordered by their readable ids, in every language.
  const keys = BUILTIN_PLUGIN_CATALOG.map(entry => entry.project_plugin_id);
  assert.deepEqual(railEntries(keys).map(entry => entry.id), ["work-brief", "goals", "workflows", "todo", "git", "inbox", "jelly", "schedule", "cognia",
    "feed", "risk", "coding", "pages", "form", "issues", "dataset", "ppt", "images", "artifacts", "diff", "sessions"]);
  const orders = BUILTIN_PLUGIN_CATALOG.flatMap(entry => (entry.manifest.ui.views ?? []).filter(view => view.slot === "navigator").map(view => view.order));
  assert.equal(new Set(orders).size, orders.length, "no two built-in navigator views share an order, so none is placed by its plugin's identity");
});

test("没被启用的插件不会出现在导航条上，平台成果入口始终可见", () => {
  const rail = railEntries(["goals"]).map((entry) => entry.id);
  assert.deepEqual(rail, ["goals", "artifacts", "sessions"]);
  assert.deepEqual(railEntries([]).map(entry => entry.id), ["artifacts", "sessions"]);
});


test("embedded surfaces follow unknown plugin declarations, transitively and without changing navigation", () => {
  const base = BUILTIN_PLUGIN_CATALOG[0]!;
  const entry = (id: string, dependencies: string[] = []) => ({ project_plugin_id: id, workbench: base.workbench, manifest: {
    ...base.manifest, plugin_uuid: testPluginUuid(`com.example.${id}`), ui: { contributions: [], embedded_plugins: dependencies },
  } });
  const catalog = [entry("parent", ["2549b39d-3565-4c22-a029-27c7d53fe6ec", "4f67ab8a-d6eb-4741-ab0e-d186b407f875"]), entry("child", ["0f0bc983-bb5e-4ac4-af73-97b1f614f1f8"]),
    entry("leaf", ["2e514b5d-a8e3-44b3-8fb9-417679ae06b8"]), entry("unrelated")];
  assert.deepEqual([...availableProjectPluginIds(["parent"], catalog)].sort(), ["child", "leaf", "parent"]);
  assert.deepEqual([...availableProjectPluginIds([], catalog)], []);
  assert.equal(availableProjectPluginIds(["coding"]).has("diff"), true);
  assert.equal(availableProjectPluginIds(["git"]).has("coding"), false);
  assert.equal(availableProjectPluginIds([]).has("diff"), false);
  assert.equal(railEntries(["coding"]).some(entry => entry.id === "diff"), false);
});

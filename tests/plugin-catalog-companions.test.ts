import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";

import { railEntries } from "@molis-ai/molis-work-app-workbench/testing";
import { BUILTIN_PLUGIN_IDS, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_REGISTRY, pagePluginDirectory, requiredCompanions } from "@molis-ai/molis-work-app-local-host/testing";
import { snapshotReaderManifest } from "./fixtures/snapshot-reader-plugin.js";
import { snapshotSourcePlugin } from "./fixtures/snapshot-source-plugin.js";

installHostUiText();

/**
 * Enabling a Plugin has to leave the user with something that can work.
 *
 * A Plugin whose required input nobody in the project can publish is a
 * navigation entry that will never fill, with nothing on screen to explain why.
 * These assertions are about that, not about a particular list.
 */

test("工作目录由项目系统服务提供，Git 不安装旧 Workspace 插件；Files 已退役，不再是可启用的插件", () => {
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has("files"), false);
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.companions(builtinPluginUuid("git")), []);
  assert.equal(BUILTIN_PLUGIN_REGISTRY.has("workspace"), false);
});

test("必选输入从 Manifest 推出伴随插件：有人发布这类过程项就带上它，可选输入与没人发布的类型不拉人", () => {
  const reader = { manifest: snapshotReaderManifest }, source = { manifest: snapshotSourcePlugin().manifest };
  // Its required snapshot defaults to the platform's materials, which every project has; no plugin in this catalog publishes one.
  assert.deepEqual(requiredCompanions(reader.manifest.plugin_uuid, [reader]), []);
  // A plugin that publishes the type comes along, because enabled alone the input could never be bound.
  assert.deepEqual(requiredCompanions(reader.manifest.plugin_uuid, [reader, source]), [source.manifest.plugin_uuid]);
  const optional = { manifest: { ...snapshotReaderManifest, ports: { inputs: snapshotReaderManifest.ports!.inputs.map(port => ({ ...port, optional: true })), outputs: [] } } };
  assert.deepEqual(requiredCompanions(optional.manifest.plugin_uuid, [optional, source]), [], "an optional input brings nobody");
  // No built-in plugin has a required input any longer, so none brings a companion of its own.
  for (const id of BUILTIN_PLUGIN_IDS) assert.deepEqual(requiredCompanions(id), [], id);
});

test("输入全是可选的插件不拉人：单独开着也是能解释的状态", () => {
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.companions(builtinPluginUuid("diff")), []);
  // Coding's inputs are all optional too, so they bring nobody; Git comes along only because its Manifest declares it `enable_with`
  // (batch 109-2 V9: enabling Coding enables Git by default, and Git can still be removed on its own, V10).
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.companions(builtinPluginUuid("coding")), [builtinPluginUuid("git")]);
  assert.deepEqual(requiredCompanions(builtinPluginUuid("coding")), [], "no required input of Coding brings a companion");
});

test("Feed 仍然带上 Inbox：手写的伴随关系没有被推导覆盖掉", () => {
  assert.equal(BUILTIN_PLUGIN_REGISTRY.companions(builtinPluginUuid("feed")).includes(builtinPluginUuid("inbox")), true);
});

test("新插件都能被项目启用，否则面板永远挂不上去", () => {
  for (const id of ["git", "diff", "coding"].map(builtinPluginUuid)) {
    assert.equal(BUILTIN_PLUGIN_REGISTRY.has(id), true, `${id} 应当可以被项目启用`);
    assert.equal(BUILTIN_PLUGIN_IDS.includes(id), true);
  }
});

test("每个目录里的插件都在导航条上有自己的一格", () => {
  const enabled = BUILTIN_PLUGIN_IDS;
  const rail = railEntries(enabled, pagePluginDirectory()).map((entry) => entry.id);
  for (const entry of PAGE_REGISTRATIONS) {
    const hasNavigator = (entry.manifest.ui.views ?? []).some((view) => view.slot === "navigator");
    if (!hasNavigator) continue;
    assert.equal(rail.includes(entry.manifest.plugin_uuid), true,
      `${entry.manifest.plugin_uuid} 声明了 navigator 视图却没出现在导航条上`);
  }
});

test("W1-c 内置插件在导航条上的顺序由各自声明的 order 决定，与插件身份无关", () => {
  // Batch 113 W1-c: identities became UUIDs, so the built-ins that shared an order (todo/workflows, git/inbox, jelly/schedule, form/issues)
  // now declare distinct ones. The rail is the one main showed when they were still ordered by their readable ids, in every language.
  const keys = PAGE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid);
  assert.deepEqual(railEntries(keys).map(entry => entry.surface), ["artifacts", "sessions", "memory"], "IDs alone do not register plugin pages");
  assert.deepEqual(railEntries(keys, pagePluginDirectory()).map(entry => entry.surface), [...["work-brief", "goals", "workflows", "todo", "git", "inbox", "jelly", "schedule", "cognia",
    "feed", "risk", "coding", "pages", "form", "issues", "dataset", "ppt", "images"].map(builtinPluginUuid), "artifacts", builtinPluginUuid("diff"), "sessions", "memory"]);
  const orders = PAGE_REGISTRATIONS.flatMap(entry => (entry.manifest.ui.views ?? []).filter(view => view.slot === "navigator").map(view => view.order));
  assert.equal(new Set(orders).size, orders.length, "no two built-in navigator views share an order, so none is placed by its plugin's identity");
});

test("没被启用的插件不会出现在导航条上，平台成果入口始终可见", () => {
  const rail = railEntries([builtinPluginUuid("goals")], pagePluginDirectory()).map(entry => entry.surface);
  assert.deepEqual(rail, [builtinPluginUuid("goals"), "artifacts", "sessions", "memory"]);
  assert.deepEqual(railEntries([], pagePluginDirectory()).map(entry => entry.surface), ["artifacts", "sessions", "memory"]);
});

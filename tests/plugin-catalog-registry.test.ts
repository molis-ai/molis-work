import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { pluginTabTitles } from "@molis-ai/molis-work-app-workbench";
import { clientPluginDirectory, islandEntries, railEntries, settingsEntries } from "@molis-ai/molis-work-app-workbench/testing";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { creatableKinds, UiViewRegistry, type PluginDirectory } from "@molis-ai/molis-work-ui-host";

installHostUiText();

const sharedId = testPluginUuid("selected");
const directory: PluginDirectory = [
  { plugin_id: sharedId, name: "项目插件", ui: { views: [
    { view_id: "open", slot: "navigator", title: "项目入口", order: 20, group: "advance", rail: "core", pinned_default: true,
      creates: { station: "one", title: "新文稿" } },
    { view_id: "side", slot: "side", title: "项目侧栏", order: 20 },
    { view_id: "settings", slot: "settings", title: "项目设置", order: 1 },
  ] } },
  { plugin_id: testPluginUuid("stalled-package"), name: "旧安装", home: true, ui: { views: [
    { view_id: "open", slot: "navigator", title: "旧安装入口", order: 21, group: "advance", rail: "extend" },
    { view_id: "side", slot: "side", title: "旧安装侧栏", order: 21 },
    { view_id: "settings", slot: "settings", title: "旧安装设置", order: 2 },
  ] } },
  { plugin_id: testPluginUuid("disabled"), name: "停用插件", ui: { views: [
    { view_id: "open", slot: "navigator", title: "停用入口", order: 1 },
    { view_id: "side", slot: "side", title: "停用侧栏", order: 1 },
    { view_id: "settings", slot: "settings", title: "停用设置" },
  ] } },
  { plugin_id: "c2eb2fe7-c119-4366-9243-212e928ac4db", name: "原包名称", ui: { views: [
    { view_id: "later", slot: "stage", title: "次要舞台", order: 20 },
    { view_id: "first", slot: "stage", title: "首个舞台", icon: "file", order: 10 },
  ] } },
  { plugin_id: "1104b0ab-5503-4b74-9847-7049cc3bb729", name: "岛屿插件", ui: { views: [
    { view_id: "open", slot: "island", title: "岛屿入口", order: 1, group: "personal",
      creates: { station: "two", title: "新笔记" } },
    { view_id: "stage", slot: "stage", title: "岛屿舞台", order: 1 },
  ] } },
];
const stalledId = directory[1]!.plugin_id, stageId = directory[3]!.plugin_id, islandId = directory[4]!.plugin_id;
const enabled = directory.filter(entry => entry.plugin_id !== testPluginUuid("disabled")).map(entry => entry.plugin_id);

test("BRC-03 · one registry preserves the source of tied view ids and the old read shape", () => {
  const registry = new UiViewRegistry(directory.map(manifest => ({ manifest, enabled: enabled.includes(manifest.plugin_id) })));
  const placements = registry.placements("side");
  assert.deepEqual(placements.map(({ manifest, view }) => [manifest.plugin_id, view.title]), [
    [sharedId, "项目侧栏"], [stalledId, "旧安装侧栏"],
  ]);
  assert.equal(placements[0]!.manifest, directory[0]);
  assert.equal(placements[1]!.manifest, directory[1]);
  assert.deepEqual(registry.slot("side"), placements.map(({ view }) => view));
  assert.equal(registry.view(sharedId, "side")?.title, "项目侧栏");
  assert.ok(registry.views().every(view => !Object.hasOwn(view, "manifest")));
  placements[0]!.view.title = "读到的副本";
  assert.equal(registry.view(sharedId, "side")?.title, "项目侧栏");
});

test("BRC-03 · navigation keeps shell owners, titles and enabled views", () => {
  const rail = railEntries(enabled, directory);
  // A view's `pinned_default` is not read: the top strip keeps no plugins of its own (specs/screen-polish §3 方案 C).
  // Ruling A5: `chosen` is gone; every plugin's declared `rail` is honored equally, and only platform surfaces set `platform: true`.
  assert.deepEqual(rail.map(({ surface, label, group, rail, platform }) =>
    [surface, label, group, rail, platform ?? false]), [
    [sharedId, "项目入口", "advance", "core", false],
    [stalledId, "旧安装入口", "advance", "extend", false],
    ["artifacts", "成果", "make", null, true],
    ["sessions", "外部 AI 会话", "make", null, true],
    [stageId, "原包名称", null, null, false],
  ]);
  assert.ok(rail.every(entry => !("chosen" in entry)));
  assert.ok(rail.every(entry => !("pinned_default" in entry)));
  assert.equal(rail.at(-1)!.glyph, "file");
  assert.deepEqual(islandEntries(enabled, directory).map(({ surface, label, group }) => [surface, label, group]), [[islandId, "岛屿入口", "personal"]]);
  // Shelf's settings come last: it is a platform part framed in every project (44B PR2b), not a plugin a project enables.
  assert.deepEqual(settingsEntries(enabled, directory).map(view => view.title), ["项目设置", "旧安装设置", "置物架"]);
  assert.deepEqual(creatableKinds(enabled, directory).map(({ plugin_id, title }) => [plugin_id, title]), [[sharedId, "新文稿"], [islandId, "新笔记"]]);
  const titles = pluginTabTitles(directory);
  assert.equal(titles.memory, "记忆", "the personal menu opens a titled tab without a plugin tile");
  assert.equal(titles[sharedId], "项目入口");
  assert.equal(titles[stalledId], "旧安装入口");
  assert.equal(titles[stageId], "原包名称");
  assert.equal(titles[islandId], "岛屿入口");
});

test("BRC-03 U1 the tab directory carries platform icons and uses the plugin's opening view in Manifest order", () => {
  const glyphs = new Map(clientPluginDirectory([...pagePluginDirectory(), ...directory]).map(({ id, icon }) => [id, icon]));
  assert.equal(glyphs.get("home"), "home");
  assert.equal(glyphs.get("market"), "grid");
  assert.equal(glyphs.get("artifacts"), "package");
  assert.equal(glyphs.get("sessions"), "history");
  assert.equal(glyphs.get("memory"), "note");
  assert.equal(glyphs.get(stageId), "package", "the first declared stage has no icon, even though the rail places the file view first");
  assert.equal(railEntries([builtinPluginUuid("goals")], pagePluginDirectory()).find(entry => entry.surface === builtinPluginUuid("goals"))?.glyph, "target", "the navigator keeps its own icon");
});

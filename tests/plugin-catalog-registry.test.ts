import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  builtinPluginDirectory, clientPluginDirectory, creatableKinds, islandEntries, pluginTabTitles, railEntries, settingsEntries,
} from "@molis-ai/molis-work-app-workbench";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { UiViewRegistry, type PluginDirectory } from "@molis-ai/molis-work-ui-host";

const sharedId = testPluginUuid("selected");
const directory: PluginDirectory = [
  { id: "selected", plugin_id: sharedId, name: "项目插件", chosen: true, ui: { views: [
    { view_id: "open", slot: "navigator", title: "项目入口", order: 20, group: "advance", rail: "core", pinned_default: true,
      creates: { station: "one", title: "新文稿" } },
    { view_id: "side", slot: "side", title: "项目侧栏", order: 20 },
    { view_id: "settings", slot: "settings", title: "项目设置", order: 1 },
  ] } },
  { id: "stalled-package", plugin_id: testPluginUuid("stalled-package"), name: "旧安装", chosen: false, home: true, ui: { views: [
    { view_id: "open", slot: "navigator", title: "旧安装入口", order: 21, group: "advance", rail: "extend" },
    { view_id: "side", slot: "side", title: "旧安装侧栏", order: 21 },
    { view_id: "settings", slot: "settings", title: "旧安装设置", order: 2 },
  ] } },
  { id: "disabled", plugin_id: testPluginUuid("disabled"), name: "停用插件", chosen: true, ui: { views: [
    { view_id: "open", slot: "navigator", title: "停用入口", order: 1 },
    { view_id: "side", slot: "side", title: "停用侧栏", order: 1 },
    { view_id: "settings", slot: "settings", title: "停用设置" },
  ] } },
  { id: "stage-only", plugin_id: "c2eb2fe7-c119-4366-9243-212e928ac4db", name: "原包名称", chosen: false, ui: { views: [
    { view_id: "later", slot: "stage", title: "次要舞台", order: 20 },
    { view_id: "first", slot: "stage", title: "首个舞台", icon: "file", order: 10 },
  ] } },
  { id: "island", plugin_id: "1104b0ab-5503-4b74-9847-7049cc3bb729", name: "岛屿插件", chosen: true, ui: { views: [
    { view_id: "open", slot: "island", title: "岛屿入口", order: 1, group: "personal",
      creates: { station: "two", title: "新笔记" } },
    { view_id: "stage", slot: "stage", title: "岛屿舞台", order: 1 },
  ] } },
];
const enabled = directory.filter(entry => entry.id !== "disabled").map(entry => entry.plugin_id);

test("BRC-03 · one registry preserves the source of tied view ids and the old read shape", () => {
  const registry = new UiViewRegistry(directory.map(manifest => ({ manifest, enabled: enabled.includes(manifest.plugin_id) })));
  const placements = registry.placements("side");
  assert.deepEqual(placements.map(({ manifest, view }) => [manifest.id, view.title]), [
    ["selected", "项目侧栏"], ["stalled-package", "旧安装侧栏"],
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
  assert.deepEqual(rail.map(({ surface, label, group, rail, chosen }) =>
    [surface, label, group, rail, chosen]), [
    ["selected", "项目入口", "advance", "core", true],
    ["stalled-package", "旧安装入口", "advance", null, false],
    ["artifacts", "成果", "make", null, false],
    ["sessions", "外部会话", "make", null, false],
    ["stage-only", "原包名称", null, null, false],
  ]);
  assert.ok(rail.every(entry => !("pinned_default" in entry)));
  assert.equal(rail.at(-1)!.glyph, "file");
  assert.deepEqual(islandEntries(enabled, directory).map(({ surface, label, group }) => [surface, label, group]), [["island", "岛屿入口", "personal"]]);
  // Shelf's settings come last: it is a platform part framed in every project (44B PR2b), not a plugin a project enables.
  assert.deepEqual(settingsEntries(enabled, directory).map(view => view.title), ["项目设置", "旧安装设置", "Shelf"]);
  assert.deepEqual(creatableKinds(enabled, directory).map(({ plugin_id, title }) => [plugin_id, title]), [[sharedId, "新文稿"], [directory.find(entry => entry.id === "island")!.plugin_id, "新笔记"]]);
  const titles = pluginTabTitles(directory);
  assert.equal(titles.selected, "项目入口");
  assert.equal(titles["stalled-package"], "旧安装入口");
  assert.equal(titles["stage-only"], "原包名称");
  assert.equal(titles.island, "岛屿入口");
});

test("BRC-03 U1 the tab directory carries platform icons and uses the plugin's opening view in Manifest order", () => {
  const glyphs = new Map(clientPluginDirectory([...builtinPluginDirectory(), ...directory]).map(({ id, icon }) => [id, icon]));
  assert.equal(glyphs.get("home"), "home");
  assert.equal(glyphs.get("market"), "grid");
  assert.equal(glyphs.get("artifacts"), "package");
  assert.equal(glyphs.get("sessions"), "history");
  assert.equal(glyphs.get("stage-only"), "package", "the first declared stage has no icon, even though the rail places the file view first");
  assert.equal(railEntries([builtinPluginUuid("goals")]).find(entry => entry.surface === "goals")?.glyph, "target", "the navigator keeps its own icon");
});

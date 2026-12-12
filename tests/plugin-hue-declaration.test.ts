import { BUILDER_PLUGIN_ID, SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// A plugin's tab-strip colour is its Manifest's, and the design system keeps no list of plugins (W5-02 PR-D, PG-075). The two hand-written
// tables, `MW_PLUGINS` (id, label, hue) and `PLUGIN_ICON` (id to glyph), are gone: the glyph is the view's `icon` the Manifests already
// declare, the colour a view's `hue`, one of the design system's colour names. Every plugin is drawn the same way, whoever wrote it.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { UI_VIEW_HUES, type UiViewDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import * as designSystem from "@molis-ai/molis-work-design-system";
import {
  BUILTIN_PLUGIN_CATALOG,
  HOST_FRAMED_SURFACES,
  builtinPluginDirectory,
  clientPluginDirectory,
  hostSurfaceDirectory,
  renderPluginDirectoryData,
  sanitizePluginDirectory,
} from "@molis-ai/molis-work-app-workbench";
import { renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench/board";
import {
  renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchClientScript, renderMolisWorkWorkbenchStylesheet,
} from "./workbench-renderer-fixture.js";

/** The colour each built-in plugin's group had on the tab strip when the design system held the table; the Manifests now say the same. */
const COLOURS: Readonly<Record<string, string>> = {
  [builtinPluginUuid("coding")]: "cyan", [builtinPluginUuid("cognia")]: "blue", [builtinPluginUuid("dataset")]: "green", [builtinPluginUuid("diff")]: "cyan", [builtinPluginUuid("feed")]: "brown",
  [builtinPluginUuid("form")]: "orange", [builtinPluginUuid("git")]: "orange", [builtinPluginUuid("goals")]: "blue", [builtinPluginUuid("images")]: "pink", [builtinPluginUuid("inbox")]: "mint", [builtinPluginUuid("jelly")]: "mint", [builtinPluginUuid("lingguang")]: "yellow", [builtinPluginUuid("pages")]: "cyan",
  [BUILDER_PLUGIN_ID]: "indigo", [builtinPluginUuid("ppt")]: "red", [builtinPluginUuid("risk")]: "orange", [builtinPluginUuid("schedule")]: "yellow", [SHELF_PLUGIN_ID]: "slate", [builtinPluginUuid("todo")]: "green", [builtinPluginUuid("work-brief")]: "indigo", [builtinPluginUuid("workflows")]: "orange",
};
const SPARE_HUES = ["blue", "green", "orange", "purple", "cyan", "pink", "yellow", "mint", "red", "indigo"];

/** The first hue a plugin's views declare: the plugin's colour. */
const hueOf = (views: readonly UiViewDeclaration[] | undefined) => views?.find(view => view.hue !== undefined)?.hue;

test("RAC-701 the Manifest's hue names are the design system's colour names, one list", () => {
  assert.deepEqual([...UI_VIEW_HUES], designSystem.MW_HUES.map(hue => hue.id));
});

test("RAC-702 each built-in plugin declares the colour it had on the tab strip before the table was deleted", () => {
  // The platform's own framed surface (the studio, 47-1 C) keeps the colour it had as a plugin.
  const declared = Object.fromEntries([...BUILTIN_PLUGIN_CATALOG, ...HOST_FRAMED_SURFACES].flatMap(entry => {
    const hue = hueOf(entry.manifest.ui?.views);
    return hue ? [[entry.manifest.plugin_uuid, hue]] : [];
  }));
  assert.deepEqual(declared, COLOURS);
  assert.equal(BUILTIN_PLUGIN_CATALOG.some(entry => entry.manifest.plugin_uuid === "artifacts"), false, "the platform surface is not a Plugin");
});

test("RAC-703 the directory keeps a design-system hue and drops anything else; the page's data carries the first one declared", () => {
  const view = (hue: unknown, id = "main") => ({ view_id: id, slot: "navigator" as const, title: "Ext", hue: hue as UiViewDeclaration["hue"] });
  const entry = (...views: ReturnType<typeof view>[]) => ({ plugin_id: "8561f861-76c7-4761-8983-a598ed7de99b", name: "Ext", chosen: false, ui: { views } });
  const platform = clientPluginDirectory([]);
  assert.equal(platform.find(item => item.id === "artifacts")?.hue, "pink", "the platform has its own colours without any plugins");
  assert.equal(platform.find(item => item.id === "sessions")?.hue, "indigo");
  const externalHue = (...views: ReturnType<typeof view>[]) => clientPluginDirectory(sanitizePluginDirectory([entry(...views)])).find(item => item.id === entry().plugin_id)?.hue;
  assert.equal(externalHue(view("pink")), "pink");
  for (const hostile of ["magenta", "#ff0000", "url(javascript:alert(1))", "pink; color: red", 3, null]) {
    assert.equal(externalHue(view(hostile)), null, String(hostile));
  }
  assert.equal(externalHue(view(undefined, "a"), view("slate", "b"), view("red", "c")), "slate",
    "a plugin has one colour: the first of its views that declares one");
  assert.match(renderPluginDirectoryData(sanitizePluginDirectory([entry(view("mint"))])), /"hue":"mint"/);
});

test("RAC-704 the design system keeps no table of plugins and defines no custom property per plugin", () => {
  assert.equal("MW_PLUGINS" in designSystem, false);
  assert.equal("PLUGIN_ICON" in designSystem, false);
  const tokens = designSystem.renderPaletteTokens("light") + designSystem.renderPaletteTokens("dark");
  assert.doesNotMatch(tokens, /--plugin-/);
  for (const sheet of [renderMolisWorkWorkbenchStylesheet(), renderMolisWorkSettingsStylesheet(), renderMolisWorkArrivalStylesheet()]) {
    assert.doesNotMatch(sheet, /--plugin-(?!tint\b|color\b|rail-)[a-z]/, "no stylesheet defines or reads a per-plugin colour");
  }
});

test("RAC-705 the tint rule names no plugin, and no row of a directory or a tab is written for one", () => {
  const sheet = renderMolisWorkWorkbenchStylesheet();
  const rule = /body\.immersive-workbench :is\([^{}]*\) \{ --plugin-tint: var\(--ink-soft\); \}/u.exec(sheet)?.[0];
  assert.ok(rule, "the workbench sheet carries the one neutral tint rule");
  for (const selector of [".plugin-rail [data-plugin-id]", "[data-plugin-section]", "[data-directory-panel]",
    "[data-market-plugin]", "[data-market-focus]", "[data-work-surface]", ".tab-item[data-plugin]"]) assert.ok(rule.includes(selector), selector);
  for (const { manifest: { plugin_uuid: id } } of BUILTIN_PLUGIN_CATALOG) {
    assert.doesNotMatch(rule, new RegExp(`="${id}"`, "u"), `${id} has no selector of its own`);
    assert.doesNotMatch(sheet, new RegExp(`\\.mw-dir-row\\[data-settings-section="${id}"\\]`, "u"), `${id} has no settings row of its own`);
  }
  assert.match(sheet, /\.mw-catalog \[data-plugin-id\] \{ --plugin-tint: var\(--ink-soft\); \}/);
});

// SH1303-03: the empty hues map also covers a page with no plugin-directory script.
test("RAC-706 the tab strip takes a plugin's colour from the page's directory, the workbench's own surfaces from the Host, the rest from a spare list", () => {
  const { outputFiles } = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/scripts/client/plugin-tab-groups.ts", import.meta.url))],
    bundle: true, write: false, format: "iife", globalName: "TabGroups", platform: "browser", target: "es2022" });
  const factory = vm.runInNewContext(`${outputFiles[0]!.text};TabGroups.PLUGIN_TAB_GROUPS_FACTORY`, {}) as string;
  const element = () => ({ className: "", setAttribute() {}, append() {}, style: { setProperty() {} } });
  const window = { addEventListener() {} };
  const document = { createElement: element, body: element(), addEventListener() {} };
  const groups = (hues?: Record<string, string>) => vm.runInNewContext(`(${factory})`, { window, document })({
    getState: () => ({}), ops: {}, apply() {}, persist() {}, L: (text: string) => text, rows: [], embedded: true, notify() {}, editable: () => false, appendTab() {}, hues,
  }) as { hueOf(plugin: string): string };
  const given = groups({ [builtinPluginUuid("pages")]: "cyan", ext: "pink" });
  assert.equal(given.hueOf(builtinPluginUuid("pages")), "cyan");
  assert.equal(given.hueOf("ext"), "pink", "a plugin the platform has never heard of keeps the colour it declared");
  assert.deepEqual(["home", "characters", "workspace", "settings"].map(given.hueOf), ["gray", "purple", "slate", "steel"], "the workbench's own surfaces");
  const bare = groups();
  for (const { manifest: { plugin_uuid: id } } of BUILTIN_PLUGIN_CATALOG.filter(entry => entry.manifest.plugin_uuid in COLOURS)) {
    assert.ok(SPARE_HUES.includes(bare.hueOf(id)), `${id} with no directory is a spare colour, not a built-in's own`);
    assert.equal(bare.hueOf(id), bare.hueOf(id), `${id}'s spare colour is stable`);
  }
  const script = renderMolisWorkWorkbenchClientScript();
  assert.match(script, /script\[data-plugin-directory\]/);
  assert.match(script, /\b[a-zA-Z_$][\w$]*\.hue\b/, "the shipped directory projection reads the declared hue after minification");
  assert.doesNotMatch(script, /PLUGIN_COLOR|var\(--plugin-(?!tint|color|rail)/);
});

test("RAC-707 the icon inventory on the board keeps the platform surfaces and the Manifests' glyphs", () => {
  const board = renderMolisWorkPrimitiveCatalog();
  const directory = [...builtinPluginDirectory(), ...hostSurfaceDirectory()];
  const tabs = clientPluginDirectory(directory);
  assert.ok(board.includes("<strong>成果库</strong><code>package</code>"), "the board pairs the platform surface with its glyph");
  for (const { plugin_id: id, name } of directory) {
    const tab = tabs.find(entry => entry.id === id);
    assert.ok(tab && board.includes(`<strong>${name}</strong><code>${tab.icon}</code>`), name);
  }
});

test("RAC-708 a plugin installed at run time is drawn like a built-in: its hue reaches the page's data the same way", () => {
  const installed = sanitizePluginDirectory([...builtinPluginDirectory(), ...hostSurfaceDirectory()].map(entry => ({ ...entry, chosen: false })));
  const hues = Object.fromEntries(clientPluginDirectory(installed).flatMap(entry => entry.hue ? [[entry.id, entry.hue]] : []));
  assert.deepEqual(hues, { artifacts: "pink", sessions: "indigo", ...COLOURS });
});

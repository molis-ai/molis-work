import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { UI_VIEW_HUES } from "@molis-ai/molis-work-contracts/platform/ui";
import * as designSystem from "@molis-ai/molis-work-design-system";
import { HOST_FRAMED_SURFACES, sanitizePluginDirectory } from "@molis-ai/molis-work-app-workbench";
import { clientPluginDirectory, hostSurfaceDirectory, renderPluginDirectoryData } from "@molis-ai/molis-work-app-workbench/testing";
import { renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench/board";
import {
  renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchClientScript, renderMolisWorkWorkbenchStylesheet,
} from "./workbench-renderer-fixture.js";

test("RAC-701 the platform hue names remain aligned with the design system palette", () => {
  assert.deepEqual([...UI_VIEW_HUES], designSystem.MW_HUES.map(hue => hue.id));
});

test("Decision 102 built-in plugins and host framed surfaces declare no manifest hue", () => {
  for (const entry of [...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES]) {
    for (const view of entry.manifest.ui?.views ?? []) {
      assert.equal("hue" in view, false, `${entry.manifest.plugin_uuid}/${view.view_id} must not declare manifest hue`);
    }
  }
  assert.equal(PAGE_REGISTRATIONS.some(entry => entry.manifest.plugin_uuid === "artifacts"), false, "the platform surface is not a Plugin");
});

test("Decision 102 the directory projection omits plugin hue", () => {
  const entry = { plugin_id: "8561f861-76c7-4761-8983-a598ed7de99b", name: "Ext", ui: { views: [{ view_id: "main", slot: "navigator" as const, title: "Ext", hue: "pink" }] } } as unknown as Parameters<typeof sanitizePluginDirectory>[0][number];
  const projected = clientPluginDirectory(sanitizePluginDirectory([entry]));
  const ext = projected.find(item => item.id === entry.plugin_id);
  assert.ok(ext);
  assert.equal("hue" in ext, false);
  assert.doesNotMatch(renderPluginDirectoryData(sanitizePluginDirectory([entry])), /"hue":/);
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
  for (const { manifest: { plugin_uuid: id } } of PAGE_REGISTRATIONS) {
    assert.doesNotMatch(rule, new RegExp(`="${id}"`, "u"), `${id} has no selector of its own`);
    assert.doesNotMatch(sheet, new RegExp(`\\.mw-dir-row\\[data-settings-section="${id}"\\]`, "u"), `${id} has no settings row of its own`);
  }
  assert.doesNotMatch(sheet, /\.mw-catalog/);
});

test("Decision 102 plugin tab groups use neutral gray while workbench surfaces keep their own tones", () => {
  const element = () => ({ className: "", setAttribute() {}, append() {}, style: { setProperty() {} } });
  const window = { addEventListener() {} };
  const document = { createElement: element, body: element(), addEventListener() {} };
  const groups = browserModule("shell/pane-clones", { window, document }).createPluginGroups({
    getState: () => ({}), ops: {}, apply() {}, persist() {}, rows: () => null, editable: () => false, appendTab() {},
  }) as { hueOf(plugin: string): string };
  assert.deepEqual(["home", "characters", "workspace", "settings"].map(groups.hueOf), ["gray", "purple", "slate", "steel"], "the workbench's own surfaces");
  for (const { manifest: { plugin_uuid: id } } of PAGE_REGISTRATIONS) {
    assert.equal(groups.hueOf(id), "gray", `${id} uses neutral gray`);
  }
  const script = renderMolisWorkWorkbenchClientScript();
  assert.match(script, /script\[data-plugin-directory\]/);
  assert.doesNotMatch(script, /PLUGIN_COLOR|var\(--plugin-(?!tint|color|rail)/);
});

test("RAC-707 the icon inventory on the board keeps the platform surfaces and the Manifests' glyphs", () => {
  const board = renderMolisWorkPrimitiveCatalog(undefined, undefined, undefined, undefined, undefined, "all", undefined, pagePluginDirectory());
  assert.match(board, /\.mw-catalog \[data-plugin-id\] \{ --plugin-tint: var\(--ink-soft\); \}/);
  const directory = [...pagePluginDirectory(), ...hostSurfaceDirectory()];
  const tabs = clientPluginDirectory(directory);
  assert.ok(board.includes("<strong>成果库</strong><code>package</code>"), "the board pairs the platform surface with its glyph");
  for (const { plugin_id: id, name } of directory) {
    const tab = tabs.find(entry => entry.id === id);
    assert.ok(tab && board.includes(`<strong>${name}</strong><code>${tab.icon}</code>`), name);
  }
});

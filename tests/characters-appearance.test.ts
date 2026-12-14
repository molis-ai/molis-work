import { BUILDER_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { INBOX_PLUGIN_ID } from "@molis-ai/molis-work-plugin-inbox";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import assert from "node:assert/strict";
import test from "node:test";
import { renderPaletteTokens, renderPluginTintBindings } from "../packages/design-system/dist/palette.js";
import { railEntries, pluginMarketCards } from "../apps/workbench/src/plugin-catalog.ts";
import { groupedGlobalSettingsSections } from "../apps/workbench/src/settings-sections.ts";
import { renderPluginRail } from "../apps/workbench/src/immersive-shell.ts";
import { chinesePagePacks, pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const packs = chinesePagePacks("goals", "pages", "plugin-builder", "inbox");
const inChinese = <T>(draw: () => T): T => withPagePacks("zh", packs, draw);

// Soft Workbench (DESIGN.md → Plugin identity): plugins carry no identity colour on screen. Characters is a surface of the
// workbench, not a plugin: its purple is the tab strip's hue for it (the Host's own list, pinned by RAC-706 in
// tests/plugin-hue-declaration.test.ts), while its tint resolves to the neutral secondary ink in both themes like every plugin's.
test("Characters keeps its tab-strip hue as the Host's data and a neutral tint on screen", () => {
  const light = renderPaletteTokens("light");
  const dark = renderPaletteTokens("dark");
  assert.doesNotMatch(light + dark, /--plugin-characters/);
  assert.match(light, /--hue-purple: #6b54a8;/);
  assert.match(dark, /--hue-purple: #b59ee8;/);
});

test("Characters navigation and work surface receive the one neutral tint every plugin surface gets", () => {
  const bindings = renderPluginTintBindings();
  assert.match(bindings, /\.plugin-rail \[data-plugin-id\][^{}]*\{ --plugin-tint: var\(--ink-soft\); \}/);
  assert.match(bindings, /\[data-work-surface\][^{}]*\{ --plugin-tint: var\(--ink-soft\); \}/);
  assert.doesNotMatch(bindings, /"characters"/);
});

// Characters is how AI is asked to work, so its page is Settings › 角色, not a navigation entry (specs/archive/page-interaction-flow).
// RAC-73: since CHR-1 that page is the Host's own section (D3), between 助理 and 能力包, and a project cannot hide it.
/** Settings' sections in navigation order for the plugins a page shows (the Host's list, W5-02 B1): the grouped list the page draws, read as one list. */
const settingsSections = (shown?: readonly string[]) => inChinese(() => groupedGlobalSettingsSections(shown).flatMap((group) => group.sections));

test("Characters' page is the Host's Settings › 角色 with the user glyph, not in navigation", () => {
  const artifacts = { id: "artifacts", surface: "artifacts", glyph: "package", group: "make", rail: null, platform: true };
  const sessions = { id: "sessions", surface: "sessions", glyph: "history", group: "make", rail: null, platform: true };
  assert.deepEqual(inChinese(() => railEntries(["characters"])), [{ ...artifacts, label: "成果" }, { ...sessions, label: "外部会话" }]);
  assert.deepEqual(withPagePacks("en", [...packs, shippedPagePack("workbench", "en")], () => railEntries(["characters"])), [{ ...artifacts, label: "Artifacts" }, { ...sessions, label: "External Sessions" }]);
  const sections = settingsSections(["characters"]);
  const pages = sections.filter((item) => item.id === "characters");
  assert.deepEqual(pages.map(({ label, icon, group, kind }) => ({ label, icon, group, kind })), [{ label: "角色", icon: "user", group: "AI", kind: "host" }]);
  const ids = sections.map((item) => item.id);
  assert.deepEqual(ids.slice(ids.indexOf("characters") - 1, ids.indexOf("characters") + 2), ["assistant", "characters", "kit"]);
  assert.ok(settingsSections([]).some((item) => item.id === "characters"), "a page that shows no plugin still has the Host's page");
  // Settings › 角色 is the one place for it: the market neither lists it nor lets a project add or remove it.
  assert.equal(inChinese(() => pluginMarketCards().find((item) => item.id === "characters")), undefined);
});

test("Characters is not among the plugins", () => {
  const primitives = {
    readText: pageTextForPacks("zh", packs),
    escapeHtml: (value: unknown) => String(value),
    icon: (name: string) => `<svg data-icon="${name}"></svg>`,
  };
  const html = inChinese(() => renderPluginRail(primitives, [GOALS_PLUGIN_ID, "characters", PAGES_PLUGIN_ID, BUILDER_PLUGIN_ID, INBOX_PLUGIN_ID]));
  const items = html.slice(html.indexOf("plugin-rail-items"), html.indexOf("</nav>"));
  // Backbone first, then this project's plugins in groups, and the toggle that opens them all.
  // Groups read as purposes (plugin-e2e-review §3.1): 推进 holds the backbone, 写与做 the things one makes.
  assert.match(items, new RegExp(String.raw`data-rail-zone="core"[^>]*data-plugin-id="home"[\s\S]*>推进<[\s\S]*data-work-surface-open="${GOALS_PLUGIN_ID}"[\s\S]*data-work-surface-open="${INBOX_PLUGIN_ID}"[\s\S]*写与做[\s\S]*data-rail-zone="tool"[^>]*data-work-surface-open="${PAGES_PLUGIN_ID}"[\s\S]*data-rail-tools-toggle`));
  // Every entry carries one line saying what the person gets there.
  assert.match(items, new RegExp(String.raw`data-work-surface-open="${PAGES_PLUGIN_ID}"[^>]*>[\s\S]*?<span>Pages<\/span><small class="plugin-rail-hint">[^<]+<\/small>`));
  // 角色 is a settings page (Settings › 角色), not a plugin to switch to.
  assert.doesNotMatch(items, new RegExp(`data-plugin-id="(market|${BUILDER_PLUGIN_ID}|characters)"|data-work-surface-open="characters"|__SYSTEM_CAPABILITIES__`));
  // RAC-1821: the rail writes no island slot of its own; the island lives in the bar.
  assert.doesNotMatch(html, /assistant-island/, "the rail writes no island slot");
  assert.doesNotMatch(html, /plugin-rail-rule|navigation-labels-toggle/);

  const without = inChinese(() => renderPluginRail(primitives, [GOALS_PLUGIN_ID]));
  assert.doesNotMatch(without, /data-plugin-id="characters"|data-plugin-tile="characters"|>创作</);
  // 更多 now lists what the project could add: grey entries that open nothing, never a Character.
  const more = without.slice(without.indexOf(">更多<"), without.indexOf("data-rail-tools-toggle"));
  // Files is retired (batch 06); Diff is one such entry for a project that has only Goals.
  assert.ok(more.includes(`data-plugin-tile="${builtinPluginUuid("diff")}"`));
  assert.doesNotMatch(more, /data-plugin-id=|data-plugin-tile="characters"/, "a plugin the project does not have opens nothing");
});

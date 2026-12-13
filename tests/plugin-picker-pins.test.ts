import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WORKBENCH_TEXT_OWNER, installTextForTest, parseLocalePack } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderImmersiveHeader, renderPluginRail } from "../apps/workbench/src/immersive-shell.ts";
import { BUILTIN_PLUGIN_CATALOG, builtinPluginDirectory, extendPluginIds, pluginMarketCards } from "../apps/workbench/src/plugin-catalog.ts";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

import { builtinPluginUuid, BUILDER_PLUGIN_ID, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";

// The switcher lists every plugin a project could have, once, as a tile that reads the same in both states, and each tile
// carries the same two buttons (open it beside; add it to or remove it from the project) — specs/archive/plugin-picker-dock. The
// keep pin that once kept a plugin in the Dock is gone: the top strip keeps no plugins of its own (specs/screen-polish §3 方案 C).

// The bar's Assistant says stable keys (`t`) since K3 (unified input): the Workbench's own words, as the Host installs them when it starts.
const workbenchWords = parseLocalePack(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8"), { owner: WORKBENCH_TEXT_OWNER });
if (!workbenchWords.ok) throw new Error(`the Workbench's words do not read: ${JSON.stringify(workbenchWords.problems)}`);
installTextForTest({ packs: [workbenchWords.value], locale: "zh" });

const primitives = {
  readText: (value: string) => value,
  escapeHtml: (value: unknown) => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;"),
  icon: (name: string) => `<svg data-icon="${name}"></svg>`,
};

/**
 * The directory as the Host writes it (W5-02 B1): its own registry puts the marks on the chosen entries, and the switcher only reads
 * them. Feed comes with Inbox.
 */
const HOST_MARKS: Readonly<Record<string, { companions?: readonly string[] }>> = {
  [builtinPluginUuid("feed")]: { companions: [builtinPluginUuid("inbox")] },
};
const marked = () => builtinPluginDirectory().map(entry => ({ ...entry, ...HOST_MARKS[entry.plugin_id] }));

/** One tile, as written: its wrapper's open tag, its entry, and its two buttons. */
function tileOf(html: string, id: string): { wrapper: string; entry: string; beside: string; toggle: string; all: string } {
  const at = html.indexOf(`data-plugin-tile="${id}"`);
  const opening = html.lastIndexOf('<div class="plugin-rail-tile', at);
  assert.ok(at >= 0 && opening >= 0, `a tile for ${id}`);
  const end = html.indexOf("</span></div>", opening) + "</span></div>".length;
  const all = html.slice(opening, end);
  return {
    all,
    wrapper: all.slice(0, all.indexOf(">") + 1),
    entry: all.match(/<(?:button|a)[^>]*class="immersive-plugin-link plugin-rail-item"[\s\S]*?<\/(?:button|a)>/)![0],
    beside: all.match(/<button[^>]*data-rail-beside="[^"]*"[^>]*>/)?.[0] ?? "",
    toggle: all.match(/<button[^>]*data-plugin-toggle="[^"]*"[^>]*>/)?.[0] ?? "",
  };
}

test("DOCK-02 a plugin the project has opens and is in colour; one it does not have is grey and opens nothing — the same structure", () => {
  const html = renderPluginRail(primitives, ["goals", "pages"].map(builtinPluginUuid));
  const have = tileOf(html, builtinPluginUuid("pages")), lack = tileOf(html, builtinPluginUuid("schedule"));
  assert.doesNotMatch(have.wrapper, /is-available/);
  assert.match(have.entry, new RegExp(`data-plugin-id="${builtinPluginUuid("pages")}"[^>]*data-work-surface-open="${builtinPluginUuid("pages")}"`));
  assert.match(lack.wrapper, /is-available/);
  assert.doesNotMatch(lack.entry, /data-plugin-id=|data-work-surface-open=/, "nothing opens");
  assert.match(lack.entry, /aria-disabled="true"[^>]*tabindex="-1"/);
  // Both read the same: glyph, name, one line, the line a removal asks in, and the two buttons — so a state change is attributes only.
  for (const tile of [have, lack]) {
    assert.match(tile.entry, /<svg[^>]*><\/svg><span>[^<]+<\/span><small class="plugin-rail-hint">[^<]+<\/small><small class="plugin-rail-confirm"/);
    assert.ok(tile.beside && tile.toggle, "two buttons");
    assert.match(tile.all, /<span class="plugin-rail-ops" role="group"/);
  }
});

test("DOCK-01 every plugin the market offers is listed once, and the Dock has no second list", () => {
  const html = renderPluginRail(primitives, [builtinPluginUuid("goals")]);
  for (const card of pluginMarketCards()) {
    if (card.id === BUILDER_PLUGIN_ID) continue;
    assert.equal(html.split(`data-plugin-tile="${card.id}"`).length - 1, 1, `${card.id} is listed once`);
  }
  const bar = renderImmersiveHeader(primitives, [], { rail: html, projectChrome: "", enabled: [builtinPluginUuid("goals")] });
  assert.doesNotMatch(bar, /data-dock-choices|class="dock-choices"|常驻在 Dock<\/p>/);
  assert.doesNotMatch(bar, /dock-settings|personal-sidebar-footer/, "and no list at the foot of the switcher");
});

test("DOCK-01 DOCK-13 the market and the plugin studio are two buttons at the head of the switcher, beside search and above the project's own entry", () => {
  // 47-1 C: the studio is the platform's framed surface, offered whenever the page carries the host surfaces, not a plugin the project picks.
  const enabled = [builtinPluginUuid("goals")];
  const bar = renderImmersiveHeader(primitives, [], { rail: renderPluginRail(primitives, enabled), projectChrome: "", enabled, hostSurfaces: true });
  const head = bar.slice(bar.indexOf('<div class="plugin-picker-head">'), bar.indexOf('class="plugin-rail-items"'));
  assert.match(head, new RegExp(String.raw`data-global-search-open[\s\S]*<div class="plugin-picker-extend" data-global-menu[^>]*>[\s\S]*data-plugin-id="market"[\s\S]*data-work-surface-open="${BUILDER_PLUGIN_ID}"`), "search, then the market, then the studio");
  for (const id of ["market", BUILDER_PLUGIN_ID]) {
    const button = head.match(new RegExp(`<button[^>]*data-work-surface-open="${id}"[^>]*>`))?.[0] ?? "";
    assert.match(button, /class="mw-btn mw-btn--secondary mw-btn--sm plugin-picker-extend-btn"/, `${id} is a design-system button`);
    assert.match(button, /data-work-surface-open="[^"]+"/, `${id} opens its page`);
  }
  assert.match(head, /data-plugin-id="market"[\s\S]*?data-market-update-count hidden[^>]*><\/b><\/button>/, "the market's update count is inside its button");
  assert.ok(bar.indexOf('class="plugin-picker-extend"') < bar.indexOf('data-plugin-id="home"'), "above the project's own entry");
  assert.doesNotMatch(bar, /dock-settings|personal-sidebar-footer/, "nothing at the foot");
  // Without the host surfaces there is one button, not an empty slot.
  const without = renderImmersiveHeader(primitives, [], { rail: renderPluginRail(primitives, [builtinPluginUuid("goals")]), projectChrome: "", enabled: [builtinPluginUuid("goals")] });
  assert.match(without, /data-plugin-id="market"/);
  assert.doesNotMatch(without, new RegExp(String.raw`data-work-surface-open="${BUILDER_PLUGIN_ID}"`));
});

test("DOCK-04 方案 C: no tile keeps a plugin in the top strip — no pin, no kept mark — its two buttons are 在旁边打开 and the plus or trash can; Shelf has no tile", () => {
  const html = renderPluginRail(primitives, [builtinPluginUuid("goals"), builtinPluginUuid("pages"), SHELF_PLUGIN_ID, builtinPluginUuid("lingguang")]);
  assert.doesNotMatch(html, /data-dock-choice|dock-keep|is-kept|plugin-rail-mark/);
  for (const id of ["goals", "pages", "lingguang"]) {
    const tile = tileOf(html, builtinPluginUuid(id));
    assert.match(tile.beside, new RegExp(`data-rail-beside="${builtinPluginUuid(id)}"`)); assert.doesNotMatch(tile.beside, / disabled/);
    assert.equal(tile.all.match(/<button[^>]*class="[^"]*mw-btn/g)?.length, 2, `${id}: two buttons`);
  }
  // A plugin the project does not have cannot be opened beside.
  assert.match(tileOf(html, builtinPluginUuid("schedule")).beside, / disabled/);
  // Shelf is a platform part, a tab of the side panel: no tile.
  assert.doesNotMatch(html, new RegExp(String.raw`data-plugin-id="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
});

/** A plugin that runs in the project with a stage view, as the Host reports it. */
const installed = (id: string, name: string) => ({ plugin_id: testPluginUuid(id), name,
  ui: { views: [{ view_id: "app", slot: "stage" as const, title: name }] } });

test("Ruling A5: an installed external plugin opens beside and carries the exact same membership toggle as a built-in plugin", () => {
  const html = renderPluginRail(primitives, [builtinPluginUuid("goals"), testPluginUuid("app-notes")], [installed("app-notes", "笔记")]);
  const own = tileOf(html, testPluginUuid("app-notes"));
  assert.match(own.entry, new RegExp(`data-work-surface-open="${testPluginUuid("app-notes")}"`));
  assert.match(own.beside, new RegExp(`data-rail-beside="${testPluginUuid("app-notes")}"`));
  assert.match(own.toggle, new RegExp(`data-plugin-toggle="${testPluginUuid("app-notes")}"[^>]*data-state="added"`));
  // Platform surfaces (Artifacts, Sessions) remain non-plugin entries without a membership toggle.
  assert.equal(tileOf(html, "artifacts").toggle, "");
  assert.equal(tileOf(html, "sessions").toggle, "");
});

test("names and glyphs come out escaped", () => {
  const html = renderPluginRail(primitives, [builtinPluginUuid("goals"), testPluginUuid("app-x")], [installed("app-x", "<b>笔记</b>")]);
  assert.doesNotMatch(html, /<b>笔记<\/b>/);
  assert.match(html, /&lt;b>笔记/);
});

// ---- W5-02 PR-D (PG-074): the rail's backbone and its extend entry are what the views declare ----------

/** A plugin whose one navigator view says `over`, as a Manifest would. */
const probe = (id: string, over: Record<string, unknown>) => ({ plugin_id: testPluginUuid(`io.molis.work.probe.${id}`), name: id,
  ui: { views: [{ view_id: "directory", slot: "navigator" as const, title: id, icon: "note", order: 20, ...over }] } });
/** The plugins drawn in one zone of the rail, in the order they are drawn (the project home's own entry is not a plugin). */
const zoneOf = (html: string, zone: string) => [...html.matchAll(new RegExp(`<button data-rail-zone="${zone}"[^>]*data-work-surface-open="([^"]+)"`, "g"))].map(match => match[1]!).filter(id => id !== "home");

test("RAC-694 the tables are gone: the backbone and the extend entry come out as before, read from the views", () => {
  // 47-1 C: the studio left the catalog for a platform package, so no shipped plugin declares an extend place now.
  assert.deepEqual([...extendPluginIds()], []);
  const html = renderPluginRail(primitives, [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed"), BUILDER_PLUGIN_ID, builtinPluginUuid("pages")]);
  assert.deepEqual(zoneOf(html, "core"), ["goals", "inbox", "feed"].map(builtinPluginUuid), "the backbone, in the views' order");
  assert.ok(!zoneOf(html, "tool").includes(BUILDER_PLUGIN_ID) && !html.includes(`data-plugin-tile="${BUILDER_PLUGIN_ID}"`), "the studio is not among the tools");
});

test("RAC-695 a new plugin takes a backbone place and an extend place by declaring them, and nothing else", () => {
  // A view's `pinned_default` is still a Manifest field, but the workbench no longer reads it (specs/screen-polish §3 方案 C).
  const directory = [...builtinPluginDirectory(), probe("probe", { rail: "core", pinned_default: true })];
  const html = renderPluginRail(primitives, [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed"), testPluginUuid("io.molis.work.probe.probe")], directory);
  assert.deepEqual(zoneOf(html, "core"), [builtinPluginUuid("goals"), testPluginUuid("io.molis.work.probe.probe"), builtinPluginUuid("inbox"), builtinPluginUuid("feed")], "by its view's order, between Goals (10) and Inbox (30)");
  assert.doesNotMatch(tileOf(html, testPluginUuid("io.molis.work.probe.probe")).all, /is-kept|data-dock-choice/);
  // An extend entry is offered from the Dock menu and the switcher's head, never listed among the tools or offered to add.
  const extend = [...builtinPluginDirectory(), probe("studio-two", { rail: "extend" })];
  assert.ok(extendPluginIds(extend).has(testPluginUuid("io.molis.work.probe.studio-two")));
  const bare = renderPluginRail(primitives, [builtinPluginUuid("goals"), testPluginUuid("io.molis.work.probe.studio-two")], extend);
  assert.ok(!bare.includes(`data-plugin-tile="${testPluginUuid("io.molis.work.probe.studio-two")}"`), "not a tile");
  const plain = [...builtinPluginDirectory(), probe("plain", {})];
  assert.ok(tileOf(renderPluginRail(primitives, [builtinPluginUuid("goals"), testPluginUuid("io.molis.work.probe.plain")], plain), testPluginUuid("io.molis.work.probe.plain")).wrapper.includes("plugin-rail-tile"), "an undeclared plugin is an ordinary tool");
  assert.deepEqual(zoneOf(renderPluginRail(primitives, [builtinPluginUuid("goals"), testPluginUuid("io.molis.work.probe.plain")], plain), "core"), [builtinPluginUuid("goals")]);
});

test("RAC-695 Ruling A5: external plugins and built-ins have 100% parity in rail declarations, and explicit user pins control the pinned zone", () => {
  const extCore = probe("ext-core", { rail: "core" });
  const extExtend = probe("ext-extend", { rail: "extend" });
  assert.equal(extendPluginIds([extExtend]).has(extExtend.plugin_id), true, "external extend declarations are honored identically");
  assert.deepEqual(zoneOf(renderPluginRail(primitives, [extCore.plugin_id], [extCore]), "core"), [extCore.plugin_id], "external core declarations are honored identically when no user pins override them");
  // When explicit user pins are supplied (including empty `[]` or external plugins in user-chosen order), user pins are authoritative over manifest `rail: "core"`.
  const extPlain = probe("ext-plain", { group: "make" });
  const directory = [...builtinPluginDirectory(), extPlain];
  const enabled = [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed"), extPlain.plugin_id];
  assert.deepEqual(zoneOf(renderPluginRail(primitives, enabled, directory, true, []), "core"), [], "unpinning everything leaves zero plugins forced into the core zone");
  assert.deepEqual(zoneOf(renderPluginRail(primitives, enabled, directory, true, [extPlain.plugin_id, builtinPluginUuid("goals")]), "core"),
    [extPlain.plugin_id, builtinPluginUuid("goals")], "user pins place external and built-in plugins in the person's exact order");
});

/** RAC-1821 (replaces RAC-1461): the rail's third argument is the directory; the nav opens on the rail's own items, with no island slot before them and no account footer after them. */
test("RAC-1821 the rail's third argument is the directory: the nav opens on its own items, with no island slot before them and no account footer after them", () => {
  const html = renderPluginRail(primitives, ["goals", "pages"].map(builtinPluginUuid), marked());
  assert.match(html, /<nav [^>]*data-plugin-strip[^>]*>\s*<div class="plugin-rail-items"/, "the nav opens on the rail's own items");
  assert.doesNotMatch(html, /\[object Object\]|assistant-island/, "the directory is read as a directory, and no island slot is written");
  assert.doesNotMatch(tileOf(html, builtinPluginUuid("goals")).toggle, / disabled/, "and no mark makes a plugin one nobody can remove (44B: nothing is 常开)");
  assert.doesNotMatch(html, /personal-sidebar-footer/, "no account footer section is written");
  assert.doesNotMatch(html, /account-global-items/, "and no placeholder for its items");
  assert.match(html, /<\/div>\s*<\/nav>\s*$/, "the rail's nav closes right after its own content");
});

// V10 (batch 109): removing a plugin takes along only what requires it; one that only turns on with it stays and is named as affected.
test("removing Git names Coding as affected, not as removed with it, since Coding only turns on with Git; Feed still goes with Inbox", () => {
  const directory = builtinPluginDirectory().filter(entry => ["goals", "inbox", "feed", "git", "coding"].map(builtinPluginUuid).includes(entry.plugin_id))
    .map(entry => ({ ...entry, ...entry.plugin_id === builtinPluginUuid("feed") ? { companions: [builtinPluginUuid("inbox")], requires: [builtinPluginUuid("inbox")] } : entry.plugin_id === builtinPluginUuid("coding") ? { companions: [builtinPluginUuid("git")], requires: [] } : {} }));
  for (const id of ["git", "coding"]) assert.ok(directory.some(entry => entry.plugin_id === builtinPluginUuid(id)), `the build ships ${id}`);
  const html = renderPluginRail(primitives, ["goals", "inbox", "feed", "git", "coding"].map(builtinPluginUuid), directory);
  const git = tileOf(html, builtinPluginUuid("git")).wrapper;
  assert.doesNotMatch(git, /data-dependents=/, "removing Git removes nothing else");
  assert.match(git, /data-affected="[^"]*Coding/u, "and says Coding is affected");
  assert.match(tileOf(html, builtinPluginUuid("inbox")).wrapper, /data-dependents="Feed/u, "a plugin that requires Inbox still goes with it");
});

/** RAC-1822: only the project home has a label of its own; an entry of the directory named market is a plugin like any other. */
test("RAC-1822 an entry the directory calls market gets the same switch-to label as any plugin; only the project home is told apart", () => {
  const directory = [...builtinPluginDirectory(), probe("market", {})];
  const html = renderPluginRail(primitives, [builtinPluginUuid("goals"), testPluginUuid("io.molis.work.probe.market")], directory);
  assert.match(html, new RegExp(`data-work-surface-open="${testPluginUuid("io.molis.work.probe.market")}"[^>]*aria-label="切换到插件：[^"]+"`), "the market entry is labelled like the others");
  assert.match(html, /data-plugin-id="home"[^>]*aria-label="项目主页"/, "the project home keeps its own label");
});

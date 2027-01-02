import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { pluginNameWords, projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import assert from "node:assert/strict";
import test from "node:test";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { escapeHtml, fixedUiText, inspectPluginLocales, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTabTitles, renderPluginRail, sanitizePluginDirectory, type PluginDirectoryEntry } from "@molis-ai/molis-work-app-workbench";
import { createWorkbenchSettingsNavigation } from "@molis-ai/molis-work-app-workbench/board-parts";
import { islandEntries, pluginDirectoryFor, pluginMarketCards, railEntries, renderPickerExtend, renderPluginDirectoryData, renderPluginMarket, renderPluginTabTitlesData } from "@molis-ai/molis-work-app-workbench/testing";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory, runningPluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { BUILDER_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pagePack } from "./fixtures/page-text.js";

installHostUiText();
const primitives = { readText: t.text, escapeHtml, icon: (name: string) => `<svg data-icon="${name}"></svg>` };
const LEDGER = "1f4e90b7-2849-4c0c-9168-2d858a54f9d8", STAGE = "93ee2972-95af-454a-9191-12272731b886";
const PREFIXES: Record<string, string> = { [LEDGER]: "ledger", [STAGE]: "stage" };
const view = (pluginId: string, id: string, slot: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ view_id: id, slot, title, contribution_id: `${pluginId}.${id}`, icon: "list", ...extra });
const manifestOf = (id: string, name: string, views: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}, locales = true) => ({
  plugin_uuid: id, name,
  publisher: { publisher_id: "example" },
  entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
  ...extra, ui: { contributions: views.map(item => item.contribution_id), views, ...(locales ? { locales: { default: "zh", available: ["zh", "en"], text_prefix: PREFIXES[id] ?? "images" } } : {}) },
});

test("FSS-36 RAC-1720 only fixed owner-bound display references replace the old locale-specific fields", () => {
  const withName = (name_text: unknown, locales = true) => manifestOf(LEDGER, "账本", [view(LEDGER, "nav", "navigator", "记账")], { name_text }, locales);
  assert.equal(parsePluginManifest(withName({ key: "ledger.directory.name" })).name, "账本");
  assert.equal(parsePluginManifest(withName({ literal: "😀".repeat(80) }, false)).name, "账本");
  const longName = { literal: "😀".repeat(81) };
  assert.deepEqual(parsePluginManifest(withName(longName, false)).name_text, longName);
  for (const [word, locales] of [
    [{ key: "other.directory.name" }, true], [{ key: "ledger.directory.name" }, false],
    [{ key: "ledger.directory.name", args: [{ name: "count", kind: "number", number: 1 }] }, true],
    [{ key: "ledger.directory.name", fallback: "Some different source" }, true],
    [{ literal: " " }, false], [{ literal: " Ledger" }, false], [{ literal: "Line\nbreak" }, false],
    ["Not a reference", true],
  ] as const) assert.throws(() => parsePluginManifest(withName(word, locales)), declarationRefusal(/name_text/u));
  assert.doesNotThrow(() => parsePluginManifest(withName({ key: "common.control.open" }, false)));
  assert.throws(() => parsePluginManifest(manifestOf(LEDGER, "账本", [], { name_en: "Ledger" })), /name_en/u);
  for (const slot of ["navigator", "side", "stage"]) assert.throws(() =>
    parsePluginManifest(manifestOf(LEDGER, "账本", [view(LEDGER, "nav", slot, "记账", { title_en: "Ledger" })])), declarationRefusal(/title_en/u));
  assert.throws(() => parsePluginManifest(manifestOf(LEDGER, "账本", [], { summary_text: { literal: "Summary" } })), declarationRefusal(/summary/u));
});

test("W1-c2 a list that names a plugin reads its name and summary by the prefix its Manifest declares, as its directory entry does", () => {
  const manifest = parsePluginManifest(manifestOf(LEDGER, "账本", [view(LEDGER, "nav", "navigator", "记账")],
    { name_text: { key: "ledger.directory.name" }, summary: "记一笔", summary_text: { key: "ledger.directory.summary" } }));
  const words: Record<string, string> = { "ledger.directory.name": "Ledger", "ledger.directory.summary": "Keep the books" };
  const resolve = (ref: { key: string }, original: string) => words[ref.key] ?? original;
  assert.deepEqual(pluginNameWords(manifest, resolve), { name: "Ledger", summary: "Keep the books" });
  const { name, summary } = projectDirectoryWords(manifest, resolve);
  assert.deepEqual({ name, summary }, pluginNameWords(manifest, resolve));
});

test("FSS-36 a directory's own locale files reject argument-bearing or multiline names before use", () => {
  const declared = parsePluginManifest(manifestOf(LEDGER, "账本", [view(LEDGER, "nav", "navigator", "记账", { title_text: { key: "ledger.directory.title" } })],
    { name_text: { key: "ledger.directory.name" } }));
  const packs = (message: unknown) => (file: string) => {
    const locale = file === "locales/zh.json" ? "zh" : "en";
    return JSON.stringify({ format_version: 1, owner: LEDGER, locale, messages: {
      "ledger.directory.name": locale === "en" ? message : "账本", "ledger.directory.title": locale === "en" ? "Ledger" : "记账",
    } });
  };
  assert.deepEqual(inspectPluginLocales(declared, packs("Ledger Book")), []);
  for (const invalid of ["Ledger {count}", "Ledger\nBook", { plural_arg: "count", forms: { one: "One {count}", other: "{count}" } }]) {
    assert.ok(inspectPluginLocales(declared, packs(invalid)).some(problem => problem.blocking && problem.key === "ledger.directory.name"), JSON.stringify(invalid));
  }
});

test("RAC-1721 RAC-1722 RAC-1723 RAC-1724 navigation uses the view's own title, and only a stage-only entry uses the Manifest name", () => {
  const ledger = parsePluginManifest(manifestOf(LEDGER, "原账本", [
    view(LEDGER, "nav", "navigator", "导航原名"), view(LEDGER, "isle", "island", "小岛原名", { title_text: { literal: "Original island brand" } }),
  ], { name_text: { literal: "Publisher’s ledger name" } }, false));
  const stage = parsePluginManifest(manifestOf(STAGE, "原舞台名", [
    view(STAGE, "stage", "stage", "舞台视图", { title_text: { literal: "View title" } }),
  ], { name_text: { literal: "Stage publisher title" } }, false));
  const unknown = parsePluginManifest(manifestOf("98ad8919-eae1-4129-8894-3bfc9dcdb860", "未运行", [
    view("98ad8919-eae1-4129-8894-3bfc9dcdb860", "nav", "navigator", "原视图", { title_text: { key: "images.directory.view-directory" } }),
  ]));
  const records = [ledger, stage, unknown];
  runWithLocale("en", () => {
    const directory = pluginDirectoryFor(runningPluginDirectory({
      enabledPluginIds: () => records.map(item => item.plugin_uuid), state: () => ({ status: "running" }),
      manifest: id => records.find(item => item.plugin_uuid === id),
    }));
    assert.equal(directory.find(entry => entry.plugin_id === LEDGER)?.name, "Publisher’s ledger name");
    // A5 places a plugin on the rail or island only when its UUID is enabled in this project.
    const members = records.map(item => item.plugin_uuid), rail = railEntries(members, directory);
    assert.ok(!railEntries([], directory).some(entry => entry.id === LEDGER));
    assert.equal(rail.find(entry => entry.id === LEDGER)?.label, "导航原名");
    assert.equal(islandEntries(members, directory).find(entry => entry.id === LEDGER)?.label, "Original island brand");
    assert.equal(rail.find(entry => entry.id === STAGE)?.label, "Stage publisher title");
    assert.equal(rail.find(entry => entry.id === unknown.plugin_uuid)?.label, "原视图", "a registration of the same prefix cannot supply this instance's words");
    assert.ok(!JSON.stringify(directory).includes("title_text"));
  });
  const raw: PluginDirectoryEntry = JSON.parse(JSON.stringify({ plugin_id: "a41f5b85-a5ae-4822-9161-967d8a5aa365", name: "  A\u0007B  ", ui: { views: [
    { view_id: "nav", slot: "navigator", title: "😀".repeat(100) }, { view_id: "isle", slot: "island", title: "\u0007" }, { view_id: "other", slot: "navigator", title: 5 },
  ] } }));
  const [clean] = sanitizePluginDirectory([raw]);
  assert.equal(clean?.name, "A B");
  assert.equal(clean!.ui.views[0]!.title, "😀".repeat(100), "113 U1: a long view title is kept whole; overflow is CSS's job");
  assert.equal(clean?.ui.views.length, 1);
});

const en = { artifacts: "Artifacts", "plugin-builder": "Plugin Studio", images: "Images", lingguang: "Lingguang", todo: "Todo", workflows: "Workflows" };
const zh = { artifacts: "成果", "plugin-builder": "插件创作工作台", images: "图片", lingguang: "灵光", todo: "待办", workflows: "工作流" };

test("FSS-36 RAC-1725 RAC-1728 the built-in names, market summaries and tab names follow their exact registration", () => {
  for (const [locale, names] of [["zh", zh], ["en", en]] as const) runWithLocale(locale, () => {
    const directory = pagePluginDirectory(), titles = pluginTabTitles(directory), enabled = directory.map(item => item.plugin_id);
    const rail = renderPluginRail(primitives, enabled, directory), market = renderPluginMarket(primitives, directory);
    const extend = renderPickerExtend(primitives, [], true);
    const projectPanel = createWorkbenchSettingsNavigation(primitives).renderProjectPanel({ project_id: "probe", display_name: "Project" }, []);
    for (const [id, name] of Object.entries(names)) {
      const key = id === "artifacts" ? id : id === "plugin-builder" ? BUILDER_PLUGIN_ID : builtinPluginUuid(id);
      assert.equal(titles[key], name);
      const menu = id === "artifacts" ? projectPanel : id === "plugin-builder" ? extend : rail;
      assert.match(menu, new RegExp(`<span(?: [^>]*)?>${name}</span>`, "u"), id);
      if (pluginMarketCards(directory).some(card => card.surface === key)) assert.ok(market.includes(`<h3>${name}</h3>`), id);
    }
    assert.equal(pluginMarketCards(directory).find(entry => entry.id === builtinPluginUuid("todo"))?.copy, pagePack("todo", locale).messages["todo.directory.summary"]);
    assert.equal(t.text("workbench.settings-navigation.expand-directory"), locale === "en" ? "Expand directory" : "展开目录");
  });
});

test("RAC-1726 RAC-1729 RAC-2733 all shipped Manifests keep their names through a round trip", () => {
  for (const entry of PAGE_REGISTRATIONS) {
    const roundTrip = parsePluginManifest(JSON.parse(JSON.stringify(entry.manifest)));
    const id = entry.manifest.ui.locales!.text_prefix!;
    assert.ok(roundTrip.name_text && "key" in roundTrip.name_text, id);
    const name = roundTrip.name_text.key;
    assert.ok(roundTrip.summary_text && "key" in roundTrip.summary_text, id);
    const summary = roundTrip.summary_text.key;
    for (const locale of ["zh", "en", "ja"]) {
      const { messages } = pagePack(id, locale);
      assert.ok(messages[name] && messages[summary], id);
      const shown = runWithLocale(locale, () => pagePluginDirectory().find(item => item.plugin_id === roundTrip.plugin_uuid));
      assert.equal(shown?.name, messages[name], id);
      assert.equal(shown?.summary, fixedUiText(messages[summary], locale), id);
    }
  }
});

test("RAC-1727 RAC-2732-2 publisher names are escaped in the rail and absent from the placement-only JSON", () => runWithLocale("en", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const manifest = parsePluginManifest(manifestOf(LEDGER, "原名", [view(LEDGER, "nav", "navigator", "导航", { title_text: { literal: evil } })], {}, false));
  const projected = { ...projectDirectoryWords(manifest), plugin_id: LEDGER };
  const rendered = renderPluginRail(primitives, [LEDGER], pluginDirectoryFor([projected]));
  assert.doesNotMatch(rendered, /<img src=x/u);
  assert.match(rendered, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/u);
  const data = renderPluginDirectoryData([projected]);
  assert.ok(data.includes(`"id":"${LEDGER}"`));
  assert.doesNotMatch(data, /原名|img src|onerror/u);
}));

test("RAC-1727 RAC-2732-1 RAC-2732-3 hostile publisher titles stay escaped in inert JSON title data and market headings", () => {
  const hostile = '</script><img src=x onerror="alert(1)">';
  const directory = runWithLocale("en", () => pagePluginDirectory());
  const todo = directory.find(entry => entry.plugin_id === builtinPluginUuid("todo"));
  assert.ok(todo?.ui.views.some(v => v.slot === "navigator"));
  const poisoned = directory.map(entry => entry === todo
    ? { ...entry, name: hostile, ui: { ...entry.ui, views: entry.ui.views.map(v => v.slot === "navigator" ? { ...v, title: hostile } : v) } }
    : entry);

  const titles = renderPluginTabTitlesData(pluginTabTitles(poisoned));
  assert.match(titles, /^<script type="application\/json" id="workbench-plugin-titles" data-ui-language-model>/u);
  assert.match(titles, new RegExp(String.raw`"${builtinPluginUuid("todo")}":"\\u003c/script\\u003e\\u003cimg`, "u"));
  assert.doesNotMatch(titles, /<img/u);
  assert.equal(titles.match(/<\/script>/gu)?.length, 1);
  const json = titles.slice(titles.indexOf(">") + 1, titles.lastIndexOf("</script>"));
  assert.equal(JSON.parse(json)[builtinPluginUuid("todo")], hostile);

  const market = renderPluginMarket(primitives, poisoned);
  assert.match(market, /<h3>&lt;\/script&gt;&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;<\/h3>/u);
  assert.doesNotMatch(market, /<img src=x/u);
});

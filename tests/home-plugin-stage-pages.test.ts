import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";
import { MolisWorkLocalHost, builtinMarketDirectory, homePluginDirectory, installHostUiText, installedStageSection } from "@molis-ai/molis-work-app-local-host";
import { CLIENT_SCRIPT, clientPluginDirectory, pluginDirectoryFor, railEntries, type PluginDirectoryEntry } from "@molis-ai/molis-work-app-workbench";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { pluginDocuments } from "./fixtures/plugin-documents.js";

// BL-713 (PG-011; specs/archive/repository-anti-corruption/slices/pg011-pg017-remaining.md §5, T-401): the parts of a Home package's stage that need
// no sandbox, so they run on Linux CI as well. `home-plugin-stage-navigation.test.ts` installs a signed package and runs it in the macOS
// sandbox, which only a Mac has.

// 07-1 S4b removed the titlebar's and the arrival page's personal-tool slot, and with it `HomePluginHost.navigation()` and
// `renderHomePluginNavigation`: a Home package is offered by the plugin directory the Host gives every page, as every plugin is, in the
// switcher. Projects decide which installed Home packages appear alongside their own stages.


test("RAC-2620.1 SCS-11 installed stages defer the exact installation, and only enabled Home packages appear with their declared icon", () => {
  const pluginId = "00000000-0000-4000-8000-000000000000";
  const installation = { scope: "project", install_id: "install", installation_generation: "generation", version: "1.0.0", manifest_digest: "digest" } as const;
  // The stage's words come from the Host's text context, as a page the Host serves has it.
  installHostUiText();
  const stage = installedStageSection({ pluginId, surface: "app-b1", label: "Notes & <Tasks>", prefix: "/projects/p", installation });
  assert.match(stage, /data-work-surface="app-b1" data-work-surface-label="Notes &amp; &lt;Tasks&gt;"/u);
  assert.ok(stage.includes(`data-installed-plugin="${pluginId}" data-plugin-page-source="/projects/p/plugins/${pluginId}?frame=workbench&amp;installation=${encodeURIComponent(JSON.stringify(installation))}" data-deferred-surface hidden`));
  assert.doesNotMatch(stage, /<iframe\b/u, "the package is loaded when its surface opens");
  assert.deepEqual(pluginDocuments(stage), [
    '<link rel="stylesheet" href="/assets/molis-work-plugins/installed-plugin.css"><main class="installed-plugin-page" data-installed-plugin="' + pluginId + '"></main>',
  ]);
  // Two packages installed in the Home and a third supplied by the project.
  const pkg = (id: string, name: string, marks: Partial<PluginDirectoryEntry>, glyph?: string): PluginDirectoryEntry => ({ id, plugin_id: id, name, chosen: false, ...marks,
    ui: { views: [{ view_id: "app", slot: "stage", title: name, ...glyph ? { icon: glyph } : {} }] } } as PluginDirectoryEntry);
  const notes = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", books = "d3c8bfff-843c-434d-8b8c-41a5526c7346", local = "d91497f8-e430-4ba8-8966-840b283bcb0d";
  const directory = pluginDirectoryFor([pkg(notes, "Notes <1>", { home: true }), pkg(books, "Books", { home: true }, "book"), pkg(local, "Local", {})]);
  const available = railEntries([], directory).map(item => item.id);
  assert.ok(available.includes(local) && !available.includes(notes) && !available.includes(books));
  const rail = railEntries([notes, books], directory), entry = (id: string) => rail.find(item => item.id === id);
  assert.deepEqual({ group: entry(notes)?.group, glyph: entry(notes)?.glyph, label: entry(notes)?.label, surface: entry(notes)?.surface },
    { group: null, glyph: "package", label: "Notes <1>", surface: notes }, "the default icon; the name is escaped where the switcher writes it");
  assert.deepEqual({ group: entry(books)?.group, glyph: entry(books)?.glyph }, { group: null, glyph: "book" }, "the icon the package picked");
  assert.equal(entry(local)?.group, null, "a package a project runs is not the person's own");
  const plus = clientPluginDirectory(directory);
  assert.ok([notes, books, local].every(id => plus.some(entry => entry.id === id && !("personal" in entry))));
  assert.ok(builtinMarketDirectory().every(entry => !("personal" in entry)));
});

test("BL-912 an installed stage tells the tab strip the icon its package picked, and says nothing when it picked none", () => {
  const base = { pluginId: "d3c8bfff-843c-434d-8b8c-41a5526c7346", surface: "d3c8bfff-843c-434d-8b8c-41a5526c7346", label: "Books", prefix: "", installation: { scope: "home" as const, install_id: "books", installation_generation: "generation", version: "1.0.0", manifest_digest: "digest" } };
  assert.match(installedStageSection({ ...base, icon: "book" }), /data-installed-plugin="d3c8bfff-843c-434d-8b8c-41a5526c7346"[^>]*data-installed-plugin-icon="book" data-deferred-surface hidden>/u);
  assert.ok(!installedStageSection(base).includes("data-installed-plugin-icon"), "no icon picked, no attribute");
  assert.match(installedStageSection({ ...base, icon: 'a"b' }), /data-installed-plugin-icon="a&quot;b"/u, "the value is escaped like the others");
  // The tab strip's own line, taken from the shipped workbench program: the picked icon wins, a built-in plugin's icon and `package` stay.
  const line = /document\.querySelectorAll\("\[data-work-surface\]"\)\.forEach\(\(surface\) => \{\s*const id = surface\.dataset\.workSurface;[\s\S]*?\n\s*\}\);/u.exec(CLIENT_SCRIPT)?.[0];
  assert.ok(line, "the shipped program names the tabs of installed stages");
  const surfaces = [
    { dataset: { workSurface: "app-1", installedPluginIcon: "book" } },
    { dataset: { workSurface: "app-2" } },
    { dataset: { workSurface: "mine", pluginClient: "goals", installedPluginIcon: "chart" } },
    { dataset: { workSurface: "built-in", pluginClient: "goals" } },
  ];
  const icons: Record<string, string> = { goals: "target" }, titles: Record<string, string> = {};
  vm.runInNewContext(line, { document: { querySelectorAll: () => surfaces }, PLUGIN_TAB_ICON: icons, PLUGIN_TAB_TITLES: titles });
  assert.deepEqual(icons, { goals: "target", "app-1": "book", "app-2": "package", mine: "chart", "built-in": "target" });
});

test("RAC-2621.4 a page key nothing registers has no page, framed or not, even as the first request after a start; a built-in Home plugin's key frames no package", async t => {
  const first = await openTestHome(t);
  await first.close(); await first.host.close();
  const host = new MolisWorkLocalHost({ homeDirectory: first.home, completeText: null });
  const served = await serveTestHost(null, { home: first.home, host });
  try {
    for (const key of ["20945565-8c94-4e97-adeb-d56c306b0d91", "00000000-0000-4000-8000-000000000000"]) {
      for (const query of ["", "?frame=workbench"]) {
        // The first of these is the first request this Host has served: it asks the Home to start and still answers 404.
        const response = await fetch(`${served.origin}/plugins/${key}${query}`);
        const text = await response.text();
        assert.equal(response.status, 404, `${key}${query}: there is no such page`);
        assert.ok(!text.includes('"mode":"installed"') && !text.includes("page_id"), `${key}${query}: no installed page and no page token is given out`);
      }
    }
    // A built-in Home plugin answers with its own page, which has its own page token and frames no package.
    const builtin = await (await fetch(`${served.origin}/plugins/work-brief?frame=workbench`)).text();
    assert.ok(!builtin.includes('"mode":"installed"') && !builtin.includes("?frame=workbench"), "the answer is not an installed package's page");
  } finally { await served.close(); await host.close(); }
});

test("RAC-2621.5 a Home whose plugin library breaks after it started offers no package in its directory, and the directory's read does not throw", async t => {
  const first = await openTestHome(t);
  await first.close(); await first.host.close();
  const host = new MolisWorkLocalHost({ homeDirectory: first.home, completeText: null });
  try {
    const homePlugins = host.homePlugins!;
    await homePlugins.ready();
    const packages = async () => (await homePluginDirectory(homePlugins)).filter(entry => !entry.chosen);
    assert.deepEqual(await packages(), [], "a Home that started and holds no package offers none");
    // The library breaks while the Home runs: the next read of its installations fails, and the tool bar has nothing to offer for them.
    const library = new DatabaseSync(join(first.home, "plugin-runtime", "plugin-runtime.db"));
    const away = (from: string, to: string) => library.exec(`ALTER TABLE ${from} RENAME TO ${to}`);
    try {
      away("plugin_runtime_installs", "plugin_runtime_installs_away");
      // `registered()` is the Home's start list since batch 109-3 and reads no table; its installations are read from the library.
      assert.throws(() => homePlugins.installations(), { code: "ERR_SQLITE_ERROR", message: /no such table: plugin_runtime_installs/ }, "the library really is unreadable now");
      assert.deepEqual(await packages(), []);
    } finally { away("plugin_runtime_installs_away", "plugin_runtime_installs"); library.close(); }
  } finally { await host.close(); }
});

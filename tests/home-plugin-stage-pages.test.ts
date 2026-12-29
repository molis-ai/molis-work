import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MolisWorkLocalHost, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory, openHomePluginStore, readHomePluginInstallations } from "@molis-ai/molis-work-app-local-host/testing";
import { renderStagePage, type PluginDirectoryEntry } from "@molis-ai/molis-work-app-workbench";
import { clientPluginDirectory, pluginDirectoryFor, railEntries } from "@molis-ai/molis-work-app-workbench/testing";
import type { UiViewDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { installedStagePath } from "../apps/local-host/dist/installed-stage-identity.js";
import { packageManifest } from "./fixtures/code-package.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { platformDocuments } from "./fixtures/frame-documents.js";
import { assertReleaseInstallations } from "./fixtures/plugin-installations.js";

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
  const title = "Notes & <Tasks>", contribution_id = pluginId + ".notes";
  const manifest = packageManifest("notes-publisher", { pluginId, name: title });
  manifest.ui = { contributions: [contribution_id], views: [{ slot: "stage", view_id: "notes", title, contribution_id }] };
  const stage = renderStagePage(manifest, { descriptor: { contribution_id, kind: "primary-page", label: title, slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] } },
  { title, projection: installedStagePath("/projects/p", pluginId, installation) }).html;
  assert.match(stage, new RegExp(`data-work-surface="${pluginId}" data-work-surface-label="Notes &amp; &lt;Tasks&gt;"`, "u"));
  assert.ok(stage.includes(`data-installed-plugin="${pluginId}" data-plugin-page-source="/projects/p/plugins/${pluginId}?frame=workbench&amp;installation=${encodeURIComponent(JSON.stringify(installation))}" data-deferred-surface hidden`));
  assert.doesNotMatch(stage, /<iframe\b/u, "the package is loaded when its surface opens");
  assert.deepEqual(platformDocuments(stage), []);
  const source = /data-plugin-initial>(.*?)<\/script>/su.exec(stage);
  assert.ok(source);
  assert.deepEqual(JSON.parse(source[1]!), { query: false, styles: [] }, "the package supplies its own stylesheet, outside the shell");
  // Two packages installed in the Home and a third supplied by the project.
  const pkg = (id: string, name: string, marks: Partial<PluginDirectoryEntry>, glyph?: string): PluginDirectoryEntry => ({ plugin_id: id, name, ...marks,
    ui: { views: [{ view_id: "app", slot: "stage", title: name, ...glyph ? { icon: glyph } : {} }] } } as PluginDirectoryEntry);
  const notes = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", books = "d3c8bfff-843c-434d-8b8c-41a5526c7346", local = "d91497f8-e430-4ba8-8966-840b283bcb0d";
  const directory = pluginDirectoryFor([pkg(notes, "Notes <1>", { home: true }), pkg(books, "Books", { home: true }, "book"), pkg(local, "Local", {})]);
  const available = railEntries([local], directory).map(item => item.id);
  assert.ok(available.includes(local) && !available.includes(notes) && !available.includes(books));
  const rail = railEntries([notes, books, local], directory), entry = (id: string) => rail.find(item => item.id === id);
  assert.deepEqual({ group: entry(notes)?.group, glyph: entry(notes)?.glyph, label: entry(notes)?.label, surface: entry(notes)?.surface },
    { group: null, glyph: "package", label: "Notes <1>", surface: notes }, "the default icon; the name is escaped where the switcher writes it");
  assert.deepEqual({ group: entry(books)?.group, glyph: entry(books)?.glyph }, { group: null, glyph: "book" }, "the icon the package picked");
  assert.equal(entry(local)?.group, null, "a package a project runs is not the person's own");
  const plus = clientPluginDirectory(directory);
  assert.ok([notes, books, local].every(id => plus.some(entry => entry.id === id && !("personal" in entry))));
  assert.ok(pagePluginDirectory().every(entry => !("personal" in entry)));
});

test("BL-912 U1 an external package's tab uses its opening Manifest view and carries the individual retention preferences", () => {
  const manifest = packageManifest("books-publisher", { name: "Books" });
  const tabFor = (...views: UiViewDeclaration[]) => {
    const words = projectDirectoryWords({ ...manifest, ui: { ...manifest.ui, views } });
    const directory = pluginDirectoryFor([{ ...words, plugin_id: manifest.plugin_uuid }]);
    const tab = clientPluginDirectory(directory).find(entry => entry.id === manifest.plugin_uuid);
    assert.ok(tab);
    return tab;
  };
  const nav = { view_id: "shelves", title: "Shelves", slot: "navigator", icon: "library" } as const;
  const stage = { view_id: "reader", title: "Read", slot: "stage", icon: "book", keep_alive: true } as const;
  const side = { view_id: "notes", title: "Notes", slot: "side", icon: "note", keep_alive: true } as const;
  const tab = tabFor(nav, stage, side);
  assert.equal(tab.icon, stage.icon);
  assert.deepEqual(tab.keep_alive_views, [stage.view_id, side.view_id]);
  assert.equal(tabFor(nav, { ...stage, icon: undefined }).icon, nav.icon);
  assert.equal(tabFor(nav, { ...stage, icon: "unregistered-book" }).icon, nav.icon);
  assert.equal(tabFor(side, nav).icon, nav.icon);
  assert.equal(tabFor(side).icon, "package");
  assert.deepEqual(tabFor(nav, { ...stage, keep_alive: false }).keep_alive_views, []);
});

test("RAC-2621.4 unknown page keys stay absent on first read and a preinstalled project stage opens from its installation", async t => {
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
        assert.ok(!text.includes('"mode":"code"') && !text.includes("page_id"), `${key}${query}: no installed page and no page token is given out`);
      }
    }
    const plugin = builtinPluginUuid("work-brief");
    const project = await served.createProject("Brief", [plugin]);
    const page = `/projects/${project.project_id}/plugins/${plugin}`;
    const framed = await fetch(`${served.origin}${page}?frame=workbench`);
    const framedText = await framed.text();
    assert.equal(framed.status, 200);
    assert.ok(framedText.includes('"mode":"code"') && framedText.includes('"page_id"'));
    assert.ok(framedText.includes(page + "/client.mjs?v="), "the page names the installed package's client");
    const response = await fetch(`${served.origin}/projects/${project.project_id}/?openPlugin=${plugin}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /^text\/html/i);
    const builtin = await response.text();
    assert.ok(builtin.includes(`data-work-surface="${plugin}"`), "the workbench offers the brief in its own stage");
    assert.ok(!builtin.includes("data-work-brief-body"), "only the authorized frame draws the brief");
    assert.ok(builtin.includes(`data-installed-plugin="${plugin}" data-plugin-page-source="${page}?frame=workbench&amp;installation=`));
    assert.ok(!builtin.includes(page + "/client.mjs?"), "the parent never embeds the package's client address");
  } finally { await served.close(); await host.close(); }
});

test("RAC-2621.5 a Home whose plugin library breaks refuses reads of the install table without taking down the built-in market directory", async t => {
  const first = await openTestHome(t);
  await first.close(); await first.host.close();
  const host = new MolisWorkLocalHost({ homeDirectory: first.home, completeText: null });
  try {
    openHomePluginStore(first.home).db.close();
    assertReleaseInstallations(first.home);
    // The library breaks while the Home runs: reading its installations fails, while the built-in market directory still reads cleanly.
    const library = new DatabaseSync(join(first.home, "home", "home.db"));
    try {
      library.prepare("INSERT INTO plugin_runtime_installs (install_id, record_json) VALUES (?, ?)").run("corrupt-row", "{not-json");
      assert.throws(() => readHomePluginInstallations(first.home), SyntaxError, "the library really is unreadable now");
      assert.ok(pagePluginDirectory().length > 0);
    } finally { library.prepare("DELETE FROM plugin_runtime_installs WHERE install_id = ?").run("corrupt-row"); library.close(); }
  } finally { await host.close(); }
});

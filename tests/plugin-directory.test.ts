import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// W5-06 remainder, slice 2 (BL-388, BL-542): the shell is drawn from the declarations of the plugins the Runtimes run in the project, one
// shape for a built-in and for a plugin installed at run time; what such a plugin declares is text from its publisher and is written
// into the page escaped.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodeTest from "node:test";
import type { PersonIntake } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MolisWorkLocalHost, installHostUiText, BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { watchPluginManifests, DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, ensureProjectPlugins, mergePluginDirectories, openProjectVersionStores, projectPluginPlatform, projectPluginPlatforms, pluginPackageText, pagePluginDirectory, PREINSTALLED_LIST, releaseProjectPlugins, runningPluginDirectory, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { keptPluginDeclarations, spacePlugins } from "../apps/local-host/dist/plugin-directory.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ownerUnavailableCard } from "../apps/local-host/dist/web-project-settings.js";
import { homeSqlitePath, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { writeFileSync } from "node:fs";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { pluginTabTitles, sanitizePluginDirectory, type PluginDirectoryEntry } from "@molis-ai/molis-work-app-workbench";
import { clientPluginDirectory, hostSurfaceDirectory, islandEntries, pluginDirectoryFor, railEntries, renderPluginDirectoryData, scriptJson, settingsEntries } from "@molis-ai/molis-work-app-workbench/testing";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { creatableKinds, directoryRegistry, UiHost, type PluginDirectory } from "@molis-ai/molis-work-ui-host";
import { defineWorkflowContentActions } from "@molis-ai/molis-work-plugin-sdk";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { buildMolisWorkWebView } from "./fixtures/web-view.js";
import { renderGoalDocumentFragment, renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { homeWithWordedPackage, listedWord, WORDED_LOCALES } from "./fixtures/worded-installations.js";

/**
 * A station whose blank `create` is one of 「从目标新建…」's kinds and, with `start`, the home's starting point too: what a view's `creates`
 * and `start` were before batch 44 (specs/plugin-equal-standing/contract-design.md §2.3, §2.4). Its handlers refuse: reading the directory runs none.
 */
function startingStation(id: string, title: string, start?: { title: string; hint: string }) {
  const station = defineWorkflowContentActions({ id, title, icon: "note", subject_kind: "note", read_permissions: [], write_permissions: [], create: { title } });
  const create = station.create!, intake = create.action.intake as PersonIntake;
  const definitions = [station.list, station.read, station.receive, start ? { ...create, action: { ...create.action, intake: { ...intake, start } } } : create];
  return { definitions, bound: definitions.map(action => ({ ...action, handle: () => assert.fail("Reading the directory must not invoke business actions") })) };
}

const test = (name: string, check: () => void | Promise<void>) => nodeTest(name, () => runWithLocale("zh", check));

const HOSTILE = "</script><img src=x onerror=alert(1)>&\u2028tail";
const EVERYTHING = [...BUILTIN_PLUGIN_IDS];
const PROJECT = "project-plugin-directory";

/** A plugin that runs in the project, as the Host reports it (built-in and external share one shape). */
function installed(id: string, over: Partial<PluginDirectoryEntry["ui"]["views"][number]> = {}, name = "Notes"): PluginDirectoryEntry {
  return { plugin_id: testPluginUuid(`com.example.${id}`), name,
    ui: { views: [{ view_id: "main", slot: "navigator", title: name, icon: "note", ...over }] } };
}

function view(directory?: readonly PluginDirectoryEntry[]): MolisWorkWebView {
  return {
    snapshot: {
      board: { project_id: PROJECT, title: "Directory", active_goal_id: null, created_at: "2026-10-25T00:00:00.000Z", updated_at: "2026-10-25T00:00:00.000Z" },
      cursor: 0, goals: [], relations: [], goal_tree_proposals: [], 
    },
    project: { project_id: PROJECT, display_name: "Directory" },
    projects: [{ project_id: PROJECT, display_name: "Directory" }],
    route_prefix: `/projects/${PROJECT}`,
    demo: false, active_goal_id: null, goals: [], archived_goals: [], trashed_goals: [], counts: {},
    input_bindings: [], policy_bindings: [], events: [],
    feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
    enabled_plugins: [...EVERYTHING, ...(directory ?? []).map(entry => entry.plugin_id)],
    ...(directory ? { plugin_directory: mergePluginDirectories(directory, pagePluginDirectory()) } : {}),
  } as MolisWorkWebView;
}

/** The Demo project's view with a Goal, so the Goal's own page (its 「为这个 Goal 新建」 buttons) is drawn, and the directory laid over it. */
async function withGoal<T>(directory: readonly PluginDirectoryEntry[], run: (render: () => string) => T): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), "molis-work-directory-goal-"));
  const databasePath = join(folder, "demo.db");
  let store: LocalProjectDatabase | undefined;
  try {
    await seedDemoGoals(databasePath);
    store = new LocalProjectDatabase(databasePath);
    const goals = PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("goals"));
    assert.ok(goals);
    const words = pluginPackageText(goals.manifest);
    assert.ok(words);
    const db = store;
    const base = runWithRegisteredText(words, () => buildMolisWorkWebView(db, new GoalProjectApplication(db), { databasePath, projectId: DEMO_PROJECT_ID, demo: true }));
    const shown = { ...base, shown_plugins: [...EVERYTHING, ...directory.map(entry => entry.plugin_id)], plugin_directory: mergePluginDirectories(directory, pagePluginDirectory()) } as MolisWorkWebView;
    // Post-SLIM-06 6B, Goals' document (including its 「为这个 Goal 新建」 buttons) renders via the Goal document fragment rather than inline in the workbench shell.
    return await run(() => renderGoalDocumentFragment(shown, base.goals[0]!.goal.goal_id)!);
  } finally { store?.close(); rmSync(folder, { recursive: true, force: true }); }
}

const unescape = (value: string) => value.replaceAll("&quot;", '"').replace(/&#0?39;/gu, "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const directoryData = (html: string) => /<script type="application\/json" data-plugin-directory>([^]*?)<\/script>/u.exec(html)![1]!;
const createButtons = (html: string) => [...html.matchAll(/data-placement-create="([^"]*)" data-placement-create-title="([^"]*)"/gu)].map(([, station, title]) => ({ station, title: unescape(title!) }));

function railTiles(html: string) {
  const rail = html.split("data-plugin-strip")[1]?.split("</nav>")[0];
  assert.ok(rail, "the page has a rail");
  return new Map([...rail.matchAll(/data-plugin-tile="([^"]+)"([^>]*)/gu)].map(([, id, attrs]) =>
    [id!, /data-rail-group="([^"]+)"/u.exec(attrs!)?.[1] ?? null] as const));
}

test("RAC-605 a plugin's name and declared texts come out escaped, and the directory data cannot end its script element", () => {
  const hostile = installed("evil", {
    title: HOSTILE, icon: "https://evil.example/x.svg", group: "make", accepts_objects: true,
    // BLIND-21: the kinds a view opens in place reach the client as plain keys only.
    record_kinds: ["memo", HOSTILE, 7 as unknown as string, "memo"],
    creates: { station: "notes", title: HOSTILE },
  }, HOSTILE);
  const html = renderMolisWorkWeb(view([hostile]));
  const data = directoryData(html);
  assert.doesNotMatch(data, /[<>&\u2028\u2029]/u, "no bare `<`, `>`, `&`, U+2028 or U+2029 in the data element");
  // RAC-605-CLIENT-02: untrusted text still exercises the existing serializer after names leave the client projection.
  assert.match(scriptJson({ text: HOSTILE }), /\\u003c\/script\\u003e\\u003cimg src=x onerror=alert\(1\)\\u003e\\u0026\\u2028tail/u);
  const parsed = JSON.parse(data) as Array<{ id: string; accepts_objects: boolean }>;
  // 07-S2 (口径 8): ＋ reads a rail plugin's position from the directory (`order`), so it is one of the fields the client consumes.
  const evil = parsed.find(entry => entry.id === hostile.plugin_id) as { order?: unknown } | undefined;
  assert.equal(typeof evil?.order, "number", "the rail offers the installed plugin, and the client gets its position");
  assert.deepEqual(evil, { id: hostile.plugin_id, icon: "package", opening_view: "main", keep_alive_views: [], accepts_objects: true, record_views: { memo: "main" }, order: evil?.order }, "the client receives a registered icon and routing fields without the publisher's display words");
  assert.deepEqual(clientPluginDirectory([hostile]).find(entry => entry.id === hostile.plugin_id),
    { id: hostile.plugin_id, icon: "package", opening_view: "main", keep_alive_views: [], accepts_objects: true, record_views: { memo: "main" } }, "an unknown icon also gets the default in the direct projection");
  // Nothing the plugin wrote is markup in the page: its tag is text, its icon names no artwork.
  assert.doesNotMatch(html, /<img\b[^>]*src=x/u);
  assert.doesNotMatch(html, /<svg onload/u);
  assert.doesNotMatch(html, /evil\.example/u);
  assert.match(html, /&lt;\/script&gt;&lt;img src=x onerror=alert\(1\)&gt;&amp;/u, "the interface shows the text as it was written");
  assert.equal(railEntries([hostile.plugin_id], pluginDirectoryFor([hostile])).find(entry => entry.id === hostile.plugin_id)?.label, HOSTILE, "the server still keeps the rail's declared display text");
  assert.doesNotMatch(html, /data-home-starts/u, "the shell does not publish unverified homepage actions");
  // The one place text becomes script JSON escapes every case.
  assert.equal(scriptJson({ text: "a</script>&\u2028\u2029" }), '{"text":"a\\u003c/script\\u003e\\u0026\\u2028\\u2029"}');
});

test("RAC-605 what is taken into the directory is held to plain keys, one line of text and the icons the design system has", () => {
  const longName = "工作记录📖".repeat(60) + " End";
  const entries = sanitizePluginDirectory([
    { ...installed("invalid"), plugin_id: 'has"quote' }, installed("ok", { icon: "package" }), installed("bad-icon", { icon: "javascript:alert(1)" }),
    { ...installed("odd-view"), ui: { views: [{ view_id: "x y", slot: "navigator", title: "Odd" }, { view_id: "main", slot: "nowhere" as never, title: "Odd" }, { view_id: "okay", slot: "stage", title: "Odd" }] } },
    installed("ok", {}, "same key twice"), installed("long", {}, longName),
    installed("group", { group: "elsewhere" as never }),
  ]);
  assert.deepEqual(entries.map(entry => entry.plugin_id), ["ok", "bad-icon", "odd-view", "long", "group"].map(id => installed(id).plugin_id), "a key outside the plain pattern, and a repeated key, are dropped");
  assert.equal(entries.find(entry => entry.plugin_id === installed("bad-icon").plugin_id)!.ui.views[0]!.icon, undefined);
  assert.deepEqual(entries.find(entry => entry.plugin_id === installed("odd-view").plugin_id)!.ui.views.map(declared => declared.view_id), ["okay"], "a view the Host does not define is dropped");
  assert.equal(entries.find(entry => entry.plugin_id === installed("long").plugin_id)!.name, longName);
  assert.equal(entries.find(entry => entry.plugin_id === installed("group").plugin_id)!.ui.views[0]!.group, undefined);
});

test("U1 the rail and side panel render every plugin and view in the runtime directory", () => {
  const plugins = Array.from({ length: 201 }, (_, index) => installed(`notebook-${index}`, { group: "make" }));
  const last = plugins.at(-1)!;
  const sidebar = Array.from({ length: 32 }, (_, index) => ({ view_id: `shelf-${index}`, slot: "side" as const, title: `Shelf ${index}` }));
  const html = renderMolisWorkWeb(view([...plugins.slice(0, -1), { ...last, ui: { views: [...last.ui.views, ...sidebar] } }]));
  const tiles = railTiles(html);
  for (const plugin of plugins) assert.ok(tiles.has(plugin.plugin_id), `missing rail entry for ${plugin.plugin_id}`);
  for (const side of sidebar) assert.ok(html.includes(`data-side-tool="plugin:${last.plugin_id}/${side.view_id}"`), `missing side view ${side.view_id}`);
});

test("U1 directory labels keep the full text and replace control characters with spaces", () => {
  const stem = "跨项目工作记录📖".repeat(50);
  const raw = `\u0000${stem}\u0007结尾\u007f`, display = `${stem} 结尾`;
  const plugin = { ...installed("notebook", {
    title: raw, creates: { station: "capture", title: raw, label: raw },
  }, raw), summary: raw };
  const [entry] = sanitizePluginDirectory([plugin]);
  assert.deepEqual([entry!.name, entry!.summary], [display, display]);
  const [view] = entry!.ui.views;
  assert.equal(view!.title, display);
  assert.deepEqual(view!.creates, { station: "capture", title: display, label: display });
  assert.equal(railEntries([plugin.plugin_id], pluginDirectoryFor([plugin])).find(row => row.id === plugin.plugin_id)?.label, display);
});

test("FSS-06 PAS-08 the runtime directory keeps the declared focused-object binding for a side view", () => {
  const entries = sanitizePluginDirectory([
    installed("focused-side", { slot: "side", context_binding: "focused-object" }),
    installed("wrong-slot", { slot: "stage", context_binding: "focused-object" }),
    installed("unknown-binding", { slot: "side", context_binding: "foreign-object" as never }),
  ]);
  assert.deepEqual(entries.map(entry => entry.ui.views[0]!.context_binding), ["focused-object", undefined, undefined]);
});

test("RAC-605-KEY-01 a Runtime publisher sharing a built-in Manifest id is refused to start (S-75) and contributes no second route or action", async () => {
  const folder = mkdtempSync(join(tmpdir(), "directory-publisher-")), database = join(folder, "project.db");
  seedDemoBoard(database); const store = new LocalProjectDatabase(database);
  const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
  const platform = createPluginPlatform({ db: store.db, project_id: DEMO_PROJECT_ID, actor_id: "tester", actions: pluginActions(store, DEMO_PROJECT_ID),
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(), home: null,
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  const builtin = PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("pages"))!;
  const pluginId = builtin.manifest.plugin_uuid;
  const station = startingStation("publisher-notes", "Other note", { title: "Start other publisher", hint: "Keep this publisher's surface" });
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: pluginId, name: "Other publisher",
      publisher: { publisher_id: "directory-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, actions: station.definitions,
      ui: { contributions: [`${pluginId}.main`], views: [{ view_id: "main", slot: "navigator", title: "Other publisher", icon: "note", group: "make" }] } },
    async start() { return { actions: station.bound,
      views: [{ descriptor: { contribution_id: `${pluginId}.main`, kind: "primary-page", label: "Other publisher", slots: [] } }] }; },
  };
  try {
    assert.notEqual(definition.manifest.publisher?.publisher_id, builtin.manifest.publisher?.publisher_id);
    // S-75: the Host's build owns its plugin ids, so the publisher's start is refused; a start that failed keeps its place in the directory.
    const report = await platform.start([{ definition }]);
    assert.deepEqual(report.failed.map(entry => [entry.plugin_id, entry.code]), [[pluginId, "plugin.id_namespace_conflict"]]);
    assert.deepEqual(report.blocked, []); assert.deepEqual(report.running, []);
    const running = runningPluginDirectory(platform.supervisor);
    assert.deepEqual(running, [], "a rejected publisher cannot supply any view or creation action");
    const directory = pluginDirectoryFor([...running, ...pagePluginDirectory()]);
    const rail = railEntries([pluginId], directory).filter(entry => entry.id === pluginId);
    assert.deepEqual(rail.map(entry => [entry.surface, entry.label]), [[pluginId, "文档"]]);
    assert.equal("chosen" in rail[0]!, false);
    assert.equal(creatableKinds([pluginId], directory).some(entry => entry.station === "publisher-notes"), false);
  } finally {
    await platform.closeCoordination();
    for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    store.close(); rmSync(folder, { recursive: true, force: true });
  }
});

test("RAC-605-KEY-03 only a sanitized Runtime entry overrides its matching market key", () => {
  const market = pagePluginDirectory().find(entry => entry.plugin_id === builtinPluginUuid("pages"))!;
  const valid: PluginDirectoryEntry = { ...market, name: "Running pages", ui: { views: [{ view_id: "main", slot: "navigator", title: "Running pages" }] } };
  const invalid: PluginDirectoryEntry = { ...valid, plugin_id: 'bad"id' };
  assert.deepEqual(pluginDirectoryFor([invalid, market]).find(entry => entry.plugin_id === builtinPluginUuid("pages")), pluginDirectoryFor([market])[0], "a rejected entry cannot hide the valid market fallback");
  const directory = pluginDirectoryFor([invalid, valid, { ...valid, name: "Duplicate" }]);
  assert.deepEqual(directory.filter(entry => entry.plugin_id === builtinPluginUuid("pages")), [valid], "the first valid Runtime declaration wins over duplicate keys and market data");
  assert.equal(railEntries([builtinPluginUuid("pages")], directory).find(entry => entry.surface === builtinPluginUuid("pages"))?.label, "Running pages");
  assert.equal(railEntries([], directory).some(entry => entry.surface === builtinPluginUuid("pages")), false);
});

test("RAC-619 the directory keeps declared companions and Home scope equally for every plugin, and strips retired personal and always-on marks", () => {
  const marked = (id: string, marks: Record<string, unknown>): PluginDirectoryEntry => ({ ...installed(id), ...marks } as PluginDirectoryEntry);
  const companions = Array.from({ length: 50 }, (_, index) => `p${index}`);
  const reasons = Object.fromEntries(companions.map(id => [id, `${id} ${"supports this view ".repeat(16)}fully`]));
  const [kept, externalMarked, loose, many, looseHome] = sanitizePluginDirectory([
    marked("kept", { personal: true, home: true, always_on: true, companions: ["inbox", "feed", "inbox", 'bad"key', 7] }),
    marked("external-marked", { personal: true, home: true, always_on: true, companions: ["inbox"] }),
    marked("loose", { personal: "yes", home: 1, always_on: 1, companions: "inbox" }),
    marked("many", { companions, requires: companions, dependency_reasons: reasons }),
    marked("loose-home", { personal: "yes", home: 1 }),
  ]) as PluginDirectoryEntry[];
  assert.deepEqual(["personal" in kept!, kept!.companions], [false, ["inbox", "feed"]], "a plain key is kept once; a repeated one, a key outside the pattern and a non-string are dropped");
  // Ruling A5: every plugin keeps sanitized Home scope and companions equally, with zero `chosen` flag.
  assert.deepEqual(Object.keys(externalMarked!).sort(), ["companions", "home", "name", "plugin_id", "ui"]);
  assert.deepEqual(externalMarked!.companions, ["inbox"]);
  assert.deepEqual(Object.keys(looseHome!).sort(), ["name", "plugin_id", "ui"], "only true counts as a Home mark");
  assert.deepEqual(Object.keys(loose!).filter(name => ["personal", "home", "always_on", "companions", "chosen"].includes(name)), [], "only true counts as a flag, only an array as companions");
  assert.deepEqual(many!.companions, companions);
  assert.deepEqual(many!.requires, companions);
  assert.deepEqual(many!.dependency_reasons, reasons);
  assert.doesNotMatch(renderPluginDirectoryData([kept!]), /always_on|companions/u, "the page's scripts get neither of the other marks");
  // RAC-619-CLIENT-03: scripts get routing fields only.
  assert.deepEqual(JSON.parse(directoryData(renderPluginDirectoryData([kept!]))).find((entry: { id: string }) => entry.id === kept!.plugin_id),
    { id: kept!.plugin_id, icon: "note", opening_view: "main", keep_alive_views: [], accepts_objects: false });
  const perProject = sanitizePluginDirectory([marked("per-project", { personal: true })]);
  assert.deepEqual(JSON.parse(directoryData(renderPluginDirectoryData(perProject))).find((entry: { id: string }) => entry.id === perProject[0]!.plugin_id),
    { id: perProject[0]!.plugin_id, icon: "note", opening_view: "main", keep_alive_views: [], accepts_objects: false });
});

// V10 (batch 109) + Ruling A5: every plugin entry keeps sanitized one-line dependency reasons per plain key equally.
test("the directory keeps dependency reasons as one line per plain key equally across all plugins", () => {
  const given: Record<string, unknown> = { "920e5488-c8d1-41dc-a336-5bcfd3581a69": "子任务的独立工作树\n由 Git 提供", 'bad"key': "dropped", "9ff33873-1eea-4e42-9690-484c0cbf8291": "   ", "13b20210-6032-4e39-81e1-9a68d633bca1": 7 };
  const reasons = given as Record<string, string>;
  const [first, second] = sanitizePluginDirectory([
    { ...installed("coding"), companions: ["git"], requires: [], dependency_reasons: reasons },
    { ...installed("page-own"), dependency_reasons: reasons },
  ]);
  assert.deepEqual(first!.dependency_reasons, { "920e5488-c8d1-41dc-a336-5bcfd3581a69": "子任务的独立工作树 由 Git 提供" });
  assert.deepEqual(second!.dependency_reasons, { "920e5488-c8d1-41dc-a336-5bcfd3581a69": "子任务的独立工作树 由 Git 提供" });
});

test("RAC-605 the Host reads the directory from the Manifests the project's Runtime runs, built-in and installed alike", async () => {
  const home = mkdtempSync(join(tmpdir(), "plugin-directory-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const database = join(home, "project.db");
  seedDemoBoard(database);
  const store = new LocalProjectDatabase(database);
  const installedByHand = new Set<PluginDefinition>();
  /** The test acts as the Host's code: each definition it hands the platform is admitted to the process as that object (S-75 ⑥). */
  const admit = (value: PluginDefinition): PluginDefinition => { installedByHand.add(value); return value; };
  const ports = { store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actorId: "web-user", homeDirectory: home, membersWithoutCatalog: "every shipped plugin" as const,
    actions: pluginActions(store, DEMO_PROJECT_ID), escapeHtml: String, translate: (value: string) => value, installedByHand };
  const pluginId = "59b27d03-3be2-4c00-b815-5a9035999fdc";
  const station = startingStation("directory-notes", "笔记", { title: "写一条笔记", hint: "先写下来。" });
  const definition = (name: string): PluginDefinition => admit({
    manifest: { plugin_uuid: pluginId, name,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, actions: station.definitions,
      ui: { contributions: [`${pluginId}.main`], views: [{ view_id: "main", slot: "navigator", title: name, icon: "note", group: "make", accepts_objects: true }] } },
    async start() {
      return { actions: station.bound, views: [{ descriptor: { contribution_id: `${pluginId}.main`, kind: "primary-page" as const, label: "Directory fixture", slots: [] } }] };
    },
  });
  try {
    const state = await ensureProjectPlugins(ports);
    const diffId = PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("diff"))!.manifest.plugin_uuid;
    const platform = projectPluginPlatform(state, diffId);
    assert.ok(platform);
    const report = await platform.start([{ definition: definition("Directory fixture") }]);
    assert.ok(report.running.includes(pluginId), JSON.stringify(report));
    const directory = () => projectPluginPlatforms(state).flatMap(instance => runningPluginDirectory(instance.supervisor));
    const running = directory();
    const diff = running.find(entry => entry.plugin_id === diffId)!;
    assert.equal("chosen" in diff, false, "Ruling A5: built-in entries carry no `chosen` runtime privilege flag");
    // A title is worded in the reader's language on the way; everything else is as the Manifest has it.
    const wordless = (views: readonly object[]) => views.map(view => { const { title: _title, title_text: _text, ...rest } = view as { title?: string; title_text?: unknown }; return rest; });
    assert.deepEqual(wordless(diff.ui.views ?? []), wordless(PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("diff"))!.manifest.ui.views ?? []), "it declares what its Manifest declares");
    assert.equal(diff.ui.views[0]!.title, "差异对比");
    const fixture = running.find(entry => entry.plugin_id === pluginId)!;
    assert.deepEqual([fixture.plugin_id, "chosen" in fixture, fixture.name], [pluginId, false, "Directory fixture"], "an installed plugin has the exact same shape as a built-in, keyed by its Manifest id");
    // The directory the shell is given keeps every built-in's rail declarations whole once taken in.
    const taken = pluginDirectoryFor([...running, ...pagePluginDirectory()]);
    // The installed fixture's start is its station's blank create, so it is also one of the kinds; every built-in's stays as it was.
    assert.deepEqual(creatableKinds([...EVERYTHING, pluginId], taken).filter(kind => kind.plugin_id !== pluginId), creatableKinds(EVERYTHING, pagePluginDirectory()), "creates survive being taken in");
    assert.deepEqual(creatableKinds([...EVERYTHING, pluginId], taken).filter(kind => kind.plugin_id === pluginId).map(kind => [kind.station, kind.title]), [["directory-notes", "笔记"]]);
    // RAC-609: a plugin turned off leaves the directory at the next read.
    platform.supervisor.revoke(pluginId);
    assert.equal(directory().some(entry => entry.plugin_id === pluginId), false, "turned off, it has no entry");
    assert.ok(directory().some(entry => entry.plugin_id === diffId), "the others stay");
  } finally {
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("RAC-609-BLOCK-01 an installed plugin blocked by a missing dependency leaves the real Host directory and page while its sibling remains", async () => {
  const folder = mkdtempSync(join(tmpdir(), "directory-blocked-")), database = join(folder, "project.db");
  seedDemoBoard(database); const store = new LocalProjectDatabase(database);
  const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
  const platform = createPluginPlatform({ db: store.db, project_id: DEMO_PROJECT_ID, actor_id: "tester", actions: pluginActions(store, DEMO_PROJECT_ID),
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(), home: null,
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  const blockedId = "c79e3f41-6995-416d-9215-f29f657105da", siblingId = "01a78d10-6347-45a6-94ea-bdbf74bc4a0c", starts: string[] = [];
  const stations = new Map<string, ReturnType<typeof startingStation>>(([[blockedId, "blocked"], [siblingId, "sibling"]] as const).map(([id, kind]) => [id, startingStation(kind, "Note", { title: `Start ${kind}`, hint: "An actual Runtime entry" })]));
  const definition = (pluginId: string, missing = false): PluginDefinition => ({
    manifest: { plugin_uuid: pluginId, name: pluginId,
      publisher: { publisher_id: "directory-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: []}, artifacts: { produces: [], consumes: [] },
      ...(missing ? { requires: [{ capability_id: "directory.missing.v1", reason: "Directory regression" }] } : {}),
      actions: stations.get(pluginId)!.definitions,
      ui: { contributions: [`${pluginId}.main`], views: [{ view_id: "main", slot: "navigator", title: pluginId }] } },
    async start() { starts.push(pluginId); return { actions: stations.get(pluginId)!.bound, views: [{ descriptor: { contribution_id: `${pluginId}.main`, kind: "primary-page", label: pluginId, slots: [] } }] }; },
  });
  try {
    const blocked = definition(blockedId, true);
    const installed = platform.runtime.install({ definition: blocked, deployment: "local" });
    assert.equal(platform.runtime.get(installed.install.install_id).state, "installed", "the blocked case has a real installation record");
    const report = await platform.start([{ definition: blocked }, { definition: definition(siblingId) }]);
    assert.deepEqual(report.running, [siblingId]); assert.deepEqual(report.failed, []);
    assert.deepEqual(report.blocked.map(state => [state.plugin_id, state.status, state.code]), [[blockedId, "blocked", "plugin.capability_missing"]]);
    assert.equal(platform.supervisor.state(blockedId)?.status, "blocked");
    assert.equal(platform.runtime.get(installed.install.install_id).state, "installed", "dependency refusal does not pretend the installation was removed");
    assert.deepEqual(starts, [siblingId], "the blocked factory never executes, while the independent sibling really runs");
    const directory = runningPluginDirectory(platform.supervisor);
    assert.deepEqual(directory.map(entry => entry.plugin_id), [siblingId], "the actual Host directory excludes the blocked install without hiding its running sibling");
    const html = renderMolisWorkWeb(view(directory));
    assert.equal((JSON.parse(directoryData(html)) as Array<{ id: string }>).some(entry => entry.id === blockedId), false);
    assert.equal(railTiles(html).get(blockedId), undefined); assert.ok(railTiles(html).has(siblingId));
  } finally {
    await platform.closeCoordination();
    for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    store.close(); rmSync(folder, { recursive: true, force: true });
  }
});

test("RAC-606 the page carries the directory for its scripts: a plugin that declares accepts_objects opens as a tab, and the script lists none", () => {
  const html = renderMolisWorkWeb(view([installed("notes", { accepts_objects: true }), installed("plain")]));
  const parsed = JSON.parse(directoryData(html)) as Array<{ id: string; accepts_objects: boolean }>;
  // RAC-606-CLIENT-01: both Runtime entries and market fallbacks use exactly the fields the real script consumes.
  // ＋ reads a rail entry's position (`order`); platform pages also accept direct links without a picker entry. The tab
  // workspace reads where opening a plugin lands in the side panel (`side`, `side_item`: a side tab key) from the same data, and
  // publishing the kinds it offers to projects (`publishes`, 111-3a), 「记一句」 the entry that keeps a sentence (`sentence_intake`).
  for (const entry of parsed as Array<Record<string, unknown>>) {
    assert.deepEqual(Object.keys(entry).filter(key => !["order", "platform", "side", "side_item", "opening_view", "deep_link_aliases", "page_routes", "record_views", "search_row", "record_row", "style_features", "publishes", "sentence_intake"].includes(key)).sort(), ["accepts_objects", "icon", "id", "keep_alive_views"]);
    assert.equal(entry.platform, ["artifacts", "sessions", "memory"].includes(String(entry.id)) ? true : undefined);
    if (entry.platform) assert.equal(entry.order, undefined, `the new-tab plugin list omits ${entry.id}`);
    assert.match(String(entry.id), /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
    if ("opening_view" in entry) assert.equal(typeof entry.opening_view, "string");
    if ("order" in entry) assert.equal(typeof entry.order, "number");
    if ("publishes" in entry) assert.ok(Array.isArray(entry.publishes));
    if ("sentence_intake" in entry) assert.equal(typeof entry.sentence_intake, "string");
    if ("deep_link_aliases" in entry) assert.ok(Array.isArray(entry.deep_link_aliases));
    if ("record_views" in entry) assert.equal(typeof entry.record_views, "object");
    if ("search_row" in entry) assert.equal(typeof entry.search_row, "object");
    if ("record_row" in entry) assert.equal(typeof entry.record_row, "object");
    if ("style_features" in entry) assert.ok(Array.isArray(entry.style_features));
    assert.equal(Object.hasOwn(entry, "personal"), false);
    for (const key of ["side", "side_item"] as const) if (key in entry) assert.match(String(entry[key]), new RegExp(`^plugin:${String(entry.id)}/`, "u"));
  }
  assert.deepEqual(parsed.filter(entry => entry.accepts_objects).map(entry => entry.id).includes(installed("notes").plugin_id), true);
  assert.equal(parsed.find(entry => entry.id === installed("plain").plugin_id)?.accepts_objects, false);
  assert.equal(parsed.find(entry => entry.id === builtinPluginUuid("pages"))?.accepts_objects, true, "a built-in the Host did not list is the market's, read the same way");
  // All installed declarations reach the client in release order, including plugins without a page.
  const ids = clientPluginDirectory(pagePluginDirectory()).map(entry => entry.id);
  assert.deepEqual(ids, ["home", "market", "artifacts", "sessions", "memory", ...PREINSTALLED_LIST.map(entry => entry.plugin_uuid)]);
  const pages = PAGE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid);
  assert.deepEqual(ids.filter(id => pages.includes(id)), pages, "the released page registrations keep their order");
});

test("RAC-607 the rail lists an installed plugin with its declared group and order", () => {
  const html = renderMolisWorkWeb(view([installed("makes", { group: "make" }, "Makes"), installed("plain", {}, "Plain")]));
  assert.equal(railTiles(html).get(installed("makes").plugin_id), "make");
  assert.equal(railTiles(html).get(installed("plain").plugin_id), null);
  const own = { ...installed("own", { group: "make" }, "Own"), home: true } as PluginDirectoryEntry;
  const marked = renderMolisWorkWeb(view([own, installed("named", { group: "personal" }, "Named")]));
  assert.equal(railTiles(marked).get(installed("own").plugin_id), "make", "a Home installation keeps its declared group");
  assert.equal(railTiles(marked).get(installed("named").plugin_id), "personal", "the navigator uses its declared planning group within the project");
  assert.match(html, new RegExp(`data-work-surface-open="${installed("makes").plugin_id}"`), "it opens its own surface");
  assert.match(html, new RegExp(`data-plugin-toggle="${installed("makes").plugin_id}"`), "Ruling A5: installed plugins share the same project membership toggle as built-ins");
  assert.deepEqual([...railTiles(renderMolisWorkWeb(view([installed("order-a", { order: 5 }), installed("order-b", { order: 1 })]))).keys()].filter(id => [installed("order-a").plugin_id, installed("order-b").plugin_id].includes(id)),
    [installed("order-b").plugin_id, installed("order-a").plugin_id], "order is the declared order");
});

test("RAC-608 creatableKinds reads an installed plugin like a built-in one, and the Goal's page writes its declared texts escaped", async () => {
  const notes = installed("notes", { creates: { station: "notes", title: "笔记" } });
  const directory = pluginDirectoryFor([notes]);
  assert.deepEqual(creatableKinds([builtinPluginUuid("goals"), notes.plugin_id], directory).map(kind => [kind.plugin_id, kind.station, kind.title]), [[notes.plugin_id, "notes", "笔记"]]);
  await withGoal([notes], render => {
    const html = render();
    assert.ok(createButtons(html).some(button => button.station === "notes" && button.title === "笔记"), "the Goal's new buttons take it in");
  });
  const hostile = installed("evil", { creates: { station: "notes", title: HOSTILE } }, "Evil");
  await withGoal([hostile], render => {
    const html = render();
    assert.equal(createButtons(html).find(button => button.station === "notes")?.title, HOSTILE, "the button keeps the publisher's full title");
    assert.doesNotMatch(html, /<img\b[^>]*src=x/u, "and it is text, not markup");
  });
});

test("RAC-609 a plugin not in the directory has no entry in the page; a built-in none runs stays one to add", () => {
  const html = renderMolisWorkWeb(view([]));
  assert.doesNotMatch(html, new RegExp(`data-plugin-tile="${installed("notes").plugin_id}"`));
  assert.doesNotMatch(directoryData(html), new RegExp(installed("notes").plugin_id));
  const without = renderMolisWorkWeb(view([installed("notes", { group: "make" })]));
  assert.equal(railTiles(without).get(installed("notes").plugin_id), "make");
  const gone = renderMolisWorkWeb(view(mergePluginDirectories([])));
  assert.equal(railTiles(gone).get(installed("notes").plugin_id), undefined, "the next read, with the plugin off, has no entry for it");
  // A built-in the Runtime does not run is the market's declaration, so it can be added again.
  assert.ok(railTiles(renderMolisWorkWeb(view([]))).has(builtinPluginUuid("pages")), "pages is listed from the market when nothing runs it");
});

// RAC-707 (PG-075): the Manifests are the one source of a plugin's glyph; the design system keeps no table of its own to hold them to.
test("shipped tabs use the stage or navigator glyph, with distinct declared marks and a shared default", () => {
  const directory = [...pagePluginDirectory(), ...hostSurfaceDirectory()];
  const tabs = new Map(clientPluginDirectory(directory).map(({ id, icon }) => [id, icon]));
  const declared = new Map<string, string>();
  for (const { plugin_id: id, ui: { views } } of directory) {
    const icon = views.find(view => view.slot === "stage")?.icon ?? views.find(view => view.slot === "navigator")?.icon;
    assert.equal(tabs.get(id), icon ?? "package", id);
    if (!icon) continue;
    assert.notEqual(icon, "sparkles", "the shipped plugins reserve the AI mark");
    assert.equal(declared.get(icon), undefined, `${id} shares a declared glyph with ${declared.get(icon)}`);
    declared.set(icon, id);
  }
});

test("RAC-707 U1 a stage tab falls back to the first navigator's icon and still opens the stage", () => {
  const plugin = installed("reading", { icon: "file" });
  const navigator = plugin.ui.views[0]!;
  const stage = { view_id: "reader", slot: "stage", title: "Reader" } as const;
  const tabFor = (views: PluginDirectoryEntry["ui"]["views"]) =>
    clientPluginDirectory([{ ...plugin, ui: { views } }]).find(entry => entry.id === plugin.plugin_id);

  const tab = tabFor([navigator, stage]);
  assert.equal(tab?.opening_view, stage.view_id);
  assert.equal(tab?.icon, "file");
  assert.equal(tabFor([navigator, { ...stage, icon: "book" }])?.icon, "book");
  assert.equal(tabFor([{ view_id: "index", slot: "navigator", title: "Index" }, navigator, stage])?.icon, "package");
});

// Characters is the Host's Settings › 角色, not a plugin with a tab of its own.
test("Characters has no tab in the client directory", () => {
  assert.equal(clientPluginDirectory(pagePluginDirectory()).find(entry => entry.id === "characters"), undefined);
});

// 129-6 ③: the market and the directory ask one question of every plugin — which package does its installation run — and read its
// words there, whether the release preinstalled it or a person installed it (decision 97: words belong to their owner).
nodeTest("129-6 the market reads a preinstalled plugin and an installed package alike, release order first, then by install time", async t => {
  installHostUiText();
  const fixture = await homeWithWordedPackage(t);
  const todo = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === builtinPluginUuid("todo"))!;
  const kept = keptPluginDeclarations(fixture.home);
  for (const locale of WORDED_LOCALES) {
    const directory = runWithLocale(locale, () => pagePluginDirectory(fixture.home));
    for (const [manifest, expected] of [[todo.manifest, listedWord(todo.manifest, locale, "todo.directory.name")], [fixture.manifest, fixture.word(locale, "worded.name")]] as const) {
      assert.equal(directory.find(entry => entry.plugin_id === manifest.plugin_uuid)?.name, expected, `${locale}: ${manifest.plugin_uuid} in the market`);
      const declaration = kept(manifest.plugin_uuid);
      assert.equal(declaration?.manifest.plugin_uuid, manifest.plugin_uuid);
      assert.equal(declaration?.text?.pack(locale)?.messages[(manifest.name_text as { key: string }).key], expected, `${locale}: ${manifest.plugin_uuid} kept words`);
    }
  }
  const order = pagePluginDirectory(fixture.home).map(entry => entry.plugin_id);
  const listed = order.filter(id => PREINSTALLED_LIST.some(entry => entry.plugin_uuid === id));
  assert.deepEqual(listed, PREINSTALLED_LIST.map(entry => entry.plugin_uuid).filter(id => listed.includes(id)), "the release's plugins in its list's order");
  assert.ok(order.indexOf(fixture.manifest.plugin_uuid) > order.indexOf(listed.at(-1)!), "a plugin a person installed comes after them");
});

nodeTest("129-6 a plugin whose store cannot be opened is named alike, preinstalled or installed; with the ledger unreadable, a plugin, never its UUID", async t => {
  installHostUiText();
  const fixture = await homeWithWordedPackage(t);
  const todo = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === builtinPluginUuid("todo"))!.manifest;
  const card = (pluginId: string) => ownerUnavailableCard({ block: { kind: "plugin", plugin_id: pluginId }, project_id: null, reason: "structure_mismatch", diagnostic_id: "D-0000" }, null, "/", fixture.home).title;
  for (const locale of WORDED_LOCALES) {
    assert.equal(runWithLocale(locale, () => card(todo.plugin_uuid)), listedWord(todo, locale, "todo.directory.name"), locale);
    assert.equal(runWithLocale(locale, () => card(fixture.manifest.plugin_uuid)), fixture.word(locale, "worded.name"), locale);
  }
  releaseHeldHomeSqlite(fixture.home);
  writeFileSync(homeSqlitePath(fixture.home, "home"), "not a database");
  const generic = runWithLocale("en", () => [card(todo.plugin_uuid), card(fixture.manifest.plugin_uuid)]);
  assert.equal(generic[0], generic[1], "the same word for both");
  assert.ok(!generic.some(title => title.includes(todo.plugin_uuid) || title.includes(fixture.manifest.plugin_uuid)), "never a UUID");
});

test("what a round is told of a space follows the space's own switch: a plugin that is on and not running is never offered as one to add", async () => {
  const home = mkdtempSync(join(tmpdir(), "space-plugins-"));
  try {
    // The first start puts the shipped plugins in the Home's list.
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    const pages = builtinPluginUuid("pages"), todo = builtinPluginUuid("todo");
    const [here, there] = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
      const made = [await catalog.createProject({ display_name: "甲", actor_id: "owner" }), await catalog.createProject({ display_name: "乙", actor_id: "owner" })];
      const only = (project_id: string, plugin_id: string) => {
        for (const id of catalog.projectPluginMembershipWithRevision(project_id).plugins) if (id !== plugin_id) catalog.setPartitionPlugins(project_id, "owner", { changes: [{ plugin_id: id, enabled: false }] });
        catalog.addProjectPlugin({ project_id, plugin_id, actor_id: "owner" });
      };
      only(made[0]!.project_id, pages); only(made[1]!.project_id, todo);
      return made.map(project => project.project_id) as [string, string];
    });
    const listed = (projectId: string) => { const { in_use, can_be_added } = spacePlugins(projectId, home); return { on: in_use.map(row => row.plugin_id), off: can_be_added.map(row => row.plugin_id) }; };
    // A supervisor that holds the plugin and does not run it: it is starting, or its start failed.
    const unwatch = watchPluginManifests({ project_id: here, alive: () => true, knownPluginIds: () => [pages], effectiveManifests: () => [] }, here, home);
    try {
      const one = listed(here), other = listed(there);
      assert.ok(one.on.includes(pages) && !one.off.includes(pages), "still on in its space");
      assert.ok(one.off.includes(todo) && !one.on.includes(todo));
      assert.ok(other.on.includes(todo) && other.off.includes(pages), "another space answers for itself");
    } finally { unwatch(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("BRC-03 · one registry preserves the source of tied view ids, shell owners, titles, enabled views and opening-view icons", () => {
  installHostUiText();
  const sharedId = testPluginUuid("selected");
  const stalledId = testPluginUuid("stalled-package");
  const stageId = "c2eb2fe7-c119-4366-9243-212e928ac4db";
  const islandId = "1104b0ab-5503-4b74-9847-7049cc3bb729";
  const catalogDirectory: PluginDirectory = [
    { plugin_id: sharedId, name: "项目插件", ui: { views: [
      { view_id: "open", slot: "navigator", title: "项目入口", order: 20, group: "advance", rail: "core", pinned_default: true,
        creates: { station: "one", title: "新文稿" } },
      { view_id: "side", slot: "side", title: "项目侧栏", order: 20 },
      { view_id: "settings", slot: "settings", title: "项目设置", order: 1 },
    ] } },
    { plugin_id: stalledId, name: "旧安装", home: true, ui: { views: [
      { view_id: "open", slot: "navigator", title: "旧安装入口", order: 21, group: "advance", rail: "extend" },
      { view_id: "side", slot: "side", title: "旧安装侧栏", order: 21 },
      { view_id: "settings", slot: "settings", title: "旧安装设置", order: 2 },
    ] } },
    { plugin_id: testPluginUuid("disabled"), name: "停用插件", ui: { views: [
      { view_id: "open", slot: "navigator", title: "停用入口", order: 1 },
      { view_id: "side", slot: "side", title: "停用侧栏", order: 1 },
      { view_id: "settings", slot: "settings", title: "停用设置" },
    ] } },
    { plugin_id: stageId, name: "原包名称", ui: { views: [
      { view_id: "later", slot: "stage", title: "次要舞台", order: 20 },
      { view_id: "first", slot: "stage", title: "首个舞台", icon: "file", order: 10 },
    ] } },
    { plugin_id: islandId, name: "岛屿插件", ui: { views: [
      { view_id: "open", slot: "island", title: "岛屿入口", order: 1, group: "personal",
        creates: { station: "two", title: "新笔记" } },
      { view_id: "stage", slot: "stage", title: "岛屿舞台", order: 1 },
    ] } },
  ];
  const enabled = catalogDirectory.filter(entry => entry.plugin_id !== testPluginUuid("disabled")).map(entry => entry.plugin_id);

  // Registry preserves original manifest identity and copy-on-read isolation.
  const registry = directoryRegistry(catalogDirectory, enabled);
  const placements = registry.placements("side");
  assert.deepEqual(placements.map(({ manifest, view }) => [manifest.plugin_id, view.title]), [
    [sharedId, "项目侧栏"], [stalledId, "旧安装侧栏"],
  ]);
  assert.equal(placements[0]!.manifest, catalogDirectory[0]);
  assert.equal(placements[1]!.manifest, catalogDirectory[1]);
  assert.deepEqual(registry.slot("side"), placements.map(({ view }) => view));
  assert.ok(registry.slot("side").every(v => !Object.hasOwn(v, "manifest")));
  placements[0]!.view.title = "读到的副本";
  assert.equal(registry.slot("side").find(v => v.plugin_id === sharedId && v.view_id === "side")?.title, "项目侧栏");

  // Rail, island, settings (Shelf last), creatableKinds, and platform tab titles.
  const rail = railEntries(enabled, catalogDirectory);
  assert.deepEqual(rail.map(({ surface, label, group, rail: zone }) => [surface, label, group, zone]), [
    [sharedId, "项目入口", "advance", "core"],
    [stalledId, "旧安装入口", "advance", "extend"],
    [stageId, "原包名称", null, null],
  ]);
  assert.ok(rail.every(entry => !("chosen" in entry)));
  assert.ok(rail.every(entry => !("pinned_default" in entry)));
  assert.equal(rail.at(-1)!.glyph, "file");
  assert.deepEqual(islandEntries(enabled, catalogDirectory).map(({ surface, label, group }) => [surface, label, group]), [[islandId, "岛屿入口", "personal"]]);
  assert.deepEqual(settingsEntries(enabled, catalogDirectory).map(v => v.title), ["项目设置", "旧安装设置", "置物架"]);
  assert.deepEqual(creatableKinds(enabled, catalogDirectory).map(({ plugin_id, title }) => [plugin_id, title]), [[sharedId, "新文稿"], [islandId, "新笔记"]]);
  const titles = pluginTabTitles(catalogDirectory);
  assert.equal(titles.artifacts, "成果");
  assert.equal(titles.sessions, "外部 AI 会话");
  assert.equal(titles.memory, "记忆", "the personal menu opens a titled tab without a plugin tile");
  assert.equal(titles[sharedId], "项目入口");
  assert.equal(titles[stalledId], "旧安装入口");
  assert.equal(titles[stageId], "原包名称");
  assert.equal(titles[islandId], "岛屿入口");

  // BRC-03 U1: platform icons and opening view in Manifest order.
  const glyphs = new Map(clientPluginDirectory([...pagePluginDirectory(), ...catalogDirectory]).map(({ id, icon }) => [id, icon]));
  assert.equal(glyphs.get("home"), "home");
  assert.equal(glyphs.get("market"), "grid");
  assert.equal(glyphs.get("artifacts"), "package");
  assert.equal(glyphs.get("sessions"), "history");
  assert.equal(glyphs.get("memory"), "note");
  assert.equal(glyphs.get(stageId), "package", "the first declared stage has no icon, even though the rail places the file view first");
  assert.equal(railEntries([builtinPluginUuid("goals")], pagePluginDirectory()).find(entry => entry.surface === builtinPluginUuid("goals"))?.glyph, "target", "the navigator keeps its own icon");
});

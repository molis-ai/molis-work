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
import { UI_VIEW_GROUPS } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  DEMO_PROJECT_ID, LocalProjectDatabase, MolisWorkLocalHost, createPluginPlatform, ensureProjectPlugins, mergePluginDirectories, openProjectVersionStores, projectPluginPlatform, projectPluginPlatforms, registeredBuiltinText,
  releaseProjectPlugins, runningPluginDirectory, runWithLocale, runWithRegisteredText, seedDemoBoard, BUILTIN_PLUGIN_IDS,
} from "@molis-ai/molis-work-app-local-host";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import {
  BUILTIN_PLUGIN_CATALOG, CLIENT_SCRIPT, builtinPluginDirectory, clientPluginDirectory, creatableKinds, homeStarts, hostSurfaceDirectory,
  islandEntries, pluginDirectoryFor, railEntries, renderPluginDirectoryData, sanitizePluginDirectory, scriptJson, settingsEntries, type PluginDirectoryEntry,
} from "@molis-ai/molis-work-app-workbench";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { defineWorkflowContentActions } from "@molis-ai/molis-work-plugin-sdk";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { buildMolisWorkWebView } from "./fixtures/web-view.js";
import { renderGoalDocumentFragment, renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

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

/** A plugin that runs in the project without the project choosing it, as the Host reports it. */
function installed(id: string, over: Partial<PluginDirectoryEntry["ui"]["views"][number]> = {}, name = "Notes"): PluginDirectoryEntry {
  return { id, plugin_id: testPluginUuid(`com.example.${id}`), name, chosen: false,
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
    enabled_plugins: [...EVERYTHING],
    ...(directory ? { plugin_directory: directory } : {}),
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
    const goals = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === "goals");
    assert.ok(goals);
    const words = registeredBuiltinText(goals.manifest);
    assert.ok(words);
    const db = store;
    const base = runWithRegisteredText(words, () => buildMolisWorkWebView(db, new GoalProjectApplication(db), { databasePath, projectId: DEMO_PROJECT_ID, demo: true }));
    const shown = { ...base, enabled_plugins: [...EVERYTHING], plugin_directory: directory } as MolisWorkWebView;
    // Post-SLIM-06 6B, Goals' document (including its 「为这个 Goal 新建」 buttons) renders via the Goal document fragment rather than inline in the workbench shell.
    return await run(() => renderGoalDocumentFragment(shown, base.goals[0]!.goal.goal_id)!);
  } finally { store?.close(); rmSync(folder, { recursive: true, force: true }); }
}

const unescape = (value: string) => value.replaceAll("&quot;", '"').replace(/&#0?39;/gu, "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const directoryData = (html: string) => /<script type="application\/json" data-plugin-directory>([^]*?)<\/script>/u.exec(html)![1]!;
const createButtons = (html: string) => [...html.matchAll(/data-placement-create="([^"]*)" data-placement-create-title="([^"]*)"/gu)].map(([, station, title]) => ({ station, title: unescape(title!) }));

/** The rail's headings, top to bottom, each with the plugin tiles under it. */
function railSections(html: string): Array<{ heading: string; tiles: string[] }> {
  const start = html.indexOf('class="plugin-rail-items"');
  assert.ok(start >= 0, "the page has a rail");
  const items = html.slice(start, html.indexOf("data-rail-tools-toggle", start));
  return items.split(/<p class="plugin-rail-(?:group|subgroup)"[^>]*>/).slice(1).map(part => ({
    heading: part.slice(0, part.indexOf("</p>")),
    tiles: [...part.matchAll(/data-plugin-tile="([^"]+)"/g)].map(match => match[1]!),
  }));
}
const headingOf = (html: string, id: string) => railSections(html).find(section => section.tiles.includes(id))?.heading;

test("RAC-605 a plugin's name and declared texts come out escaped, and the directory data cannot end its script element", () => {
  const hostile = installed("evil", {
    title: HOSTILE, icon: "https://evil.example/x.svg", group: "make", accepts_objects: true,
    // BLIND-21: the kinds a view opens in place reach the client as plain keys only.
    record_kinds: ["memo", HOSTILE, 7 as unknown as string, "memo"],
    creates: { station: "notes", title: HOSTILE },
    start: { title: HOSTILE, hint: `${HOSTILE} hint`, icon: "<svg onload=x>" },
  }, HOSTILE);
  const html = renderMolisWorkWeb(view([hostile]));
  const data = directoryData(html);
  assert.doesNotMatch(data, /[<>&\u2028\u2029]/u, "no bare `<`, `>`, `&`, U+2028 or U+2029 in the data element");
  // RAC-605-CLIENT-02: untrusted text still exercises the existing serializer after names leave the client projection.
  assert.match(scriptJson({ text: HOSTILE }), /\\u003c\/script\\u003e\\u003cimg src=x onerror=alert\(1\)\\u003e\\u0026\\u2028tail/u);
  const parsed = JSON.parse(data) as Array<{ id: string; accepts_objects: boolean }>;
  // 07-S2 (口径 8): ＋ reads a rail plugin's position from the directory (`order`), so it is one of the fields the client consumes.
  const evil = parsed.find(entry => entry.id === "evil") as { order?: unknown } | undefined;
  assert.equal(typeof evil?.order, "number", "the rail offers the installed plugin, and the client gets its position");
  assert.deepEqual(evil, { id: "evil", uuid: hostile.plugin_id, icon: "package", opening_view: "main", keep_alive_views: [], accepts_objects: true, record_views: { memo: "main" }, hue: null, order: evil?.order }, "the client receives a registered icon and routing fields without the publisher's display words");
  assert.deepEqual(clientPluginDirectory([hostile]).find(entry => entry.id === "evil"),
    { id: "evil", uuid: hostile.plugin_id, icon: "package", opening_view: "main", keep_alive_views: [], accepts_objects: true, record_views: { memo: "main" }, hue: null }, "an unknown icon also gets the default in the direct projection");
  // Nothing the plugin wrote is markup in the page: its tag is text, its icon names no artwork.
  assert.doesNotMatch(html, /<img\b[^>]*src=x/u);
  assert.doesNotMatch(html, /<svg onload/u);
  assert.doesNotMatch(html, /evil\.example/u);
  assert.match(html, /&lt;\/script&gt;&lt;img src=x onerror=alert\(1\)&gt;&amp;/u, "the interface shows the text as it was written");
  assert.equal(railEntries(EVERYTHING, pluginDirectoryFor([hostile])).find(entry => entry.id === "evil")?.label, HOSTILE, "the server still keeps the rail's declared display text");
  assert.doesNotMatch(html, /data-home-starts/u, "the shell does not publish unverified homepage actions");
  // The one place text becomes script JSON escapes every case.
  assert.equal(scriptJson({ text: "a</script>&\u2028\u2029" }), '{"text":"a\\u003c/script\\u003e\\u0026\\u2028\\u2029"}');
});

test("RAC-605 what is taken into the directory is held to plain keys, one line of text and the icons the design system has", () => {
  const longName = "工作记录📖".repeat(60) + " End";
  const entries = sanitizePluginDirectory([
    installed('has"quote'), installed("ok", { icon: "package" }), installed("bad-icon", { icon: "javascript:alert(1)" }),
    { ...installed("odd-view"), ui: { views: [{ view_id: "x y", slot: "navigator", title: "Odd" }, { view_id: "main", slot: "nowhere" as never, title: "Odd" }, { view_id: "okay", slot: "stage", title: "Odd" }] } },
    installed("ok", {}, "same key twice"), installed("long", {}, longName),
    installed("group", { group: "elsewhere" as never }),
  ]);
  assert.deepEqual(entries.map(entry => entry.id), ["ok", "bad-icon", "odd-view", "long", "group"], "a key outside the plain pattern, and a repeated key, are dropped");
  assert.equal(entries.find(entry => entry.id === "bad-icon")!.ui.views[0]!.icon, undefined);
  assert.deepEqual(entries.find(entry => entry.id === "odd-view")!.ui.views.map(declared => declared.view_id), ["okay"], "a view the Host does not define is dropped");
  assert.equal(entries.find(entry => entry.id === "long")!.name, longName);
  assert.equal(entries.find(entry => entry.id === "group")!.ui.views[0]!.group, undefined);
});

test("U1 the rail and side panel render every plugin and view in the runtime directory", () => {
  const plugins = Array.from({ length: 201 }, (_, index) => installed(`notebook-${index}`, { group: "make" }));
  const last = plugins.at(-1)!;
  const sidebar = Array.from({ length: 32 }, (_, index) => ({ view_id: `shelf-${index}`, slot: "side" as const, title: `Shelf ${index}` }));
  const html = renderMolisWorkWeb(view([...plugins.slice(0, -1), { ...last, ui: { views: [...last.ui.views, ...sidebar] } }]));
  const tiles = new Set(railSections(html).flatMap(section => section.tiles));
  for (const plugin of plugins) assert.ok(tiles.has(plugin.id), `missing rail entry for ${plugin.id}`);
  for (const side of sidebar) assert.ok(html.includes(`data-side-tab="plugin:${last.id}/${side.view_id}"`), `missing side view ${side.view_id}`);
});

test("U1 directory labels keep the full text and replace control characters with spaces", () => {
  const stem = "跨项目工作记录📖".repeat(50);
  const raw = `\u0000${stem}\u0007结尾\u007f`, display = `${stem} 结尾`;
  const plugin = { ...installed("notebook", {
    title: raw, creates: { station: "capture", title: raw, label: raw }, start: { title: raw, hint: raw },
  }, raw), summary: raw };
  const [entry] = sanitizePluginDirectory([plugin]);
  assert.deepEqual([entry!.name, entry!.summary], [display, display]);
  const [view] = entry!.ui.views;
  assert.equal(view!.title, display);
  assert.deepEqual(view!.creates, { station: "capture", title: display, label: display });
  assert.deepEqual(view!.start, { title: display, hint: display });
  assert.equal(railEntries([], pluginDirectoryFor([plugin])).find(row => row.id === plugin.id)?.label, display);
});

test("FSS-06 PAS-08 the runtime directory keeps the declared focused-object binding for a side view", () => {
  const entries = sanitizePluginDirectory([
    installed("focused-side", { slot: "side", context_binding: "focused-object" }),
    installed("wrong-slot", { slot: "stage", context_binding: "focused-object" }),
    installed("unknown-binding", { slot: "side", context_binding: "foreign-object" as never }),
  ]);
  assert.deepEqual(entries.map(entry => entry.ui.views[0]!.context_binding), ["focused-object", undefined, undefined]);
});

test("RAC-605-KEY-01 a Runtime publisher sharing a built-in Manifest id is refused to start (S-75) and its place keeps its own shell key and views and leaves the market entry intact", async () => {
  const folder = mkdtempSync(join(tmpdir(), "directory-publisher-")), database = join(folder, "project.db");
  seedDemoBoard(database); const store = new LocalProjectDatabase(database);
  const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
  const platform = createPluginPlatform({ db: store.db, project_id: DEMO_PROJECT_ID, actor_id: "tester", actions: pluginActions(store, DEMO_PROJECT_ID),
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(), home: null,
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  const builtin = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === "pages")!;
  const pluginId = builtin.manifest.plugin_uuid;
  const station = startingStation("publisher-notes", "Other note", { title: "Start other publisher", hint: "Keep this publisher's surface" });
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: pluginId, name: "Other publisher", kind: "app",
      publisher: { publisher_id: "directory-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, actions: station.definitions,
      ui: { contributions: [`${pluginId}.main`], views: [{ view_id: "main", slot: "navigator", title: "Other publisher", icon: "note", group: "make" }] } },
    async start() { return { kind: "app", actions: station.bound,
      views: [{ descriptor: { contribution_id: `${pluginId}.main`, kind: "primary-page", label: "Other publisher", slots: [] }, render: () => "<section>Other publisher</section>" }] }; },
  };
  try {
    assert.notEqual(definition.manifest.publisher?.publisher_id, builtin.manifest.publisher?.publisher_id);
    // S-75: the Host's build owns its plugin ids, so the publisher's start is refused; a start that failed keeps its place in the directory.
    const report = await platform.start([{ definition }]);
    assert.deepEqual(report.failed.map(entry => [entry.plugin_id, entry.code]), [[pluginId, "plugin.id_namespace_conflict"]]);
    assert.deepEqual(report.blocked, []); assert.deepEqual(report.running, []);
    const running = runningPluginDirectory(platform.supervisor);
    assert.deepEqual(running.map(entry => [entry.id, entry.plugin_id, entry.chosen]), [[pluginId, pluginId, false]], "the real Host directory does not grant the built-in key or trust to a different publisher");
    assert.equal(Object.hasOwn(running[0]!, "personal"), false);
    const directory = pluginDirectoryFor(running), market = builtinPluginDirectory().find(entry => entry.id === "pages")!;
    assert.deepEqual(directory.find(entry => entry.id === "pages"), market, "a different Runtime key does not remove the not-running built-in market entry");
    const rail = railEntries(["pages"], directory);
    assert.deepEqual(rail.filter(entry => entry.label === "Other publisher").map(entry => [entry.id, entry.surface, entry.chosen]), [[pluginId, pluginId, false]]);
    assert.deepEqual(creatableKinds(["pages"], directory).filter(entry => entry.station === "publisher-notes"), [{ id: pluginId, plugin_id: pluginId, station: "publisher-notes", title: "Other note", label: "Other note" }]);
    const start = { id: pluginId, plugin_id: pluginId, title: "Start other publisher", hint: "Keep this publisher's surface", glyph: "note" };
    assert.deepEqual(homeStarts(["pages"], directory).find(entry => entry.title === start.title), start);
    const html = renderMolisWorkWeb({ ...view(running), enabled_plugins: ["pages"] });
    assert.ok(html.includes(`data-plugin-tile="${pluginId}"`), "the actual rail points to this publisher's shell surface");
    assert.equal(html.includes(`data-plugin-toggle="${pluginId}"`), false, "sharing a Manifest id does not turn it into a built-in project choice");
    assert.equal(headingOf(html, pluginId), "写与做");
  } finally {
    await platform.closeCoordination();
    for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    store.close(); rmSync(folder, { recursive: true, force: true });
  }
});

test("RAC-605-KEY-02 equal Manifest ids retain each entry's slots, chosen state, view identity and the original ordering", () => {
  const pluginId = "1f3cf3e8-ff31-4d04-80cd-bbe328f9657c";
  const entry = (id: string, chosen: boolean, order: number): PluginDirectoryEntry => ({ id, plugin_id: pluginId, name: id, chosen, ui: { views: [
    { view_id: "main", slot: "navigator", title: `${id} nav`, order },
    { view_id: "island", slot: "island", title: `${id} island`, order },
    { view_id: "details", slot: "side", title: `${id} details`, order },
    { view_id: "preferences", slot: "settings", title: `${id} settings`, order },
  ] } });
  const alpha = entry("alpha", false, 4), beta = entry("beta", true, 2);
  const stage: PluginDirectoryEntry = { id: "stage-runtime", plugin_id: pluginId, name: "Stage runtime", chosen: false,
    ui: { views: [{ view_id: "main", slot: "stage", title: "Stage view", order: 0 }] } };
  const other = installed("other", { order: 3 });
  const directory = pluginDirectoryFor([alpha, stage, other, beta]);
  const rail = railEntries(["beta"], directory);
  assert.deepEqual(rail.map(item => [item.id, item.label, item.chosen]), [["beta", "beta nav", true], ["other", "Notes", false], ["alpha", "alpha nav", false], ["artifacts", "成果", false], ["sessions", "外部会话", false], ["stage-runtime", "Stage runtime", false]]);
  assert.deepEqual(railEntries([], directory).map(item => item.id), ["other", "alpha", "artifacts", "sessions", "stage-runtime"], "only chosen entries need membership; the platform and other running entries still open their own stage");
  assert.deepEqual(islandEntries(["beta"], directory).map(item => [item.id, item.label]), [["beta", "beta island"], ["alpha", "alpha island"]]);
  assert.deepEqual(settingsEntries(["beta"], directory).map(item => [item.plugin_title, item.plugin_id, item.view_id, item.contribution_id]),
    [["beta", pluginId, "preferences", `${pluginId}.preferences`], ["alpha", pluginId, "preferences", `${pluginId}.preferences`],
      ["Shelf", "system.shelf", "settings", "io.molis.work.native.shelf.settings.v1"]], "shell keys do not rewrite Manifest or contribution identity; the platform's Shelf follows");
  const tie = pluginDirectoryFor([entry("z-first", false, 1), entry("a-second", false, 1)]);
  assert.deepEqual(railEntries([], tie).map(item => item.id), ["z-first", "a-second", "artifacts", "sessions"], "equal order, Manifest id and view id retain declaration order, rather than sorting by shell key");
  const copied: PluginDirectoryEntry = { ...entry("copied-runtime", false, 1), name: "Same name", ui: { views: [{ view_id: "main", slot: "navigator", title: "Same title", order: 1 }] } };
  assert.deepEqual(railEntries(["copied-market"], pluginDirectoryFor([copied, { ...copied, id: "copied-market", chosen: true }])).map(item => item.id),
    ["copied-runtime", "copied-market", "artifacts", "sessions"], "identical untrusted names and view declarations still belong to their own shell keys");
});

test("RAC-605-KEY-03 only a sanitized Runtime entry overrides its matching market key", () => {
  const market = builtinPluginDirectory().find(entry => entry.id === "pages")!;
  const valid: PluginDirectoryEntry = { ...market, name: "Running pages", ui: { views: [{ view_id: "main", slot: "navigator", title: "Running pages" }] } };
  const invalid: PluginDirectoryEntry = { ...valid, plugin_id: 'bad"id' };
  assert.deepEqual(pluginDirectoryFor([invalid]).find(entry => entry.id === "pages"), market, "a rejected entry cannot hide the valid market fallback");
  const directory = pluginDirectoryFor([invalid, valid, { ...valid, name: "Duplicate" }]);
  assert.deepEqual(directory.filter(entry => entry.id === "pages"), [valid], "the first valid Runtime declaration wins over duplicate keys and market data");
  assert.equal(railEntries(["pages"], directory).find(entry => entry.id === "pages")?.label, "Running pages");
  assert.equal(railEntries([], directory).some(entry => entry.id === "pages"), false);
});

test("RAC-619 the directory keeps declared companions and Home scope, and strips retired personal and always-on marks", () => {
  const marked = (id: string, chosen: boolean, marks: Record<string, unknown>): PluginDirectoryEntry => ({ ...installed(id), chosen, ...marks } as PluginDirectoryEntry);
  const companions = Array.from({ length: 50 }, (_, index) => `p${index}`);
  const reasons = Object.fromEntries(companions.map(id => [id, `${id} ${"supports this view ".repeat(16)}fully`]));
  const [kept, notChosen, loose, many, looseHome] = sanitizePluginDirectory([
    marked("kept", true, { personal: true, home: true, always_on: true, companions: ["inbox", "feed", "inbox", 'bad"key', 7] }),
    marked("not-chosen", false, { personal: true, home: true, always_on: true, companions: ["inbox"] }),
    marked("loose", true, { personal: "yes", home: 1, always_on: 1, companions: "inbox" }),
    marked("many", true, { companions, requires: companions, dependency_reasons: reasons }),
    marked("loose-home", false, { personal: "yes", home: 1 }),
  ]) as PluginDirectoryEntry[];
  assert.deepEqual(["personal" in kept!, kept!.companions], [false, ["inbox", "feed"]], "a plain key is kept once; a repeated one, a key outside the pattern and a non-string are dropped");
  // Only the installation scope survives directory sanitization.
  assert.deepEqual(Object.keys(notChosen!).sort(), ["chosen", "home", "id", "name", "plugin_id", "ui"], "an entry the project does not choose retains its Home runtime scope");
  assert.deepEqual(Object.keys(looseHome!).sort(), ["chosen", "id", "name", "plugin_id", "ui"], "on it too only true counts as a Home mark");
  assert.deepEqual(Object.keys(loose!).filter(name => ["personal", "home", "always_on", "companions"].includes(name)), [], "only true counts as a flag, only an array as companions");
  assert.deepEqual(many!.companions, companions);
  assert.deepEqual(many!.requires, companions);
  assert.deepEqual(many!.dependency_reasons, reasons);
  assert.doesNotMatch(renderPluginDirectoryData([kept!]), /always_on|companions/u, "the page's scripts get neither of the other marks");
  // RAC-619-CLIENT-03: scripts get routing fields only.
  assert.deepEqual(JSON.parse(directoryData(renderPluginDirectoryData([kept!]))).find((entry: { id: string }) => entry.id === "kept"),
    { id: "kept", uuid: kept!.plugin_id, icon: "note", opening_view: "main", keep_alive_views: [], accepts_objects: false, hue: null });
  const perProject = sanitizePluginDirectory([marked("per-project", true, { personal: true })]);
  assert.deepEqual(JSON.parse(directoryData(renderPluginDirectoryData(perProject))).find((entry: { id: string }) => entry.id === "per-project"),
    { id: "per-project", uuid: perProject[0]!.plugin_id, icon: "note", opening_view: "main", keep_alive_views: [], accepts_objects: false, hue: null });
});

// V10 (batch 109): a chosen entry keeps its one-line reason for each dependency, so removing Git can say what Coding loses; a page's own entry keeps none.
test("the directory keeps a chosen entry's dependency reasons as one line per plain key, and none on an entry the project does not choose", () => {
  const given: Record<string, unknown> = { "920e5488-c8d1-41dc-a336-5bcfd3581a69": "子任务的独立工作树\n由 Git 提供", 'bad"key': "dropped", "9ff33873-1eea-4e42-9690-484c0cbf8291": "   ", "13b20210-6032-4e39-81e1-9a68d633bca1": 7 };
  const reasons = given as Record<string, string>;
  const [chosen, other] = sanitizePluginDirectory([
    { ...installed("coding"), chosen: true, companions: ["git"], requires: [], dependency_reasons: reasons },
    { ...installed("page-own"), chosen: false, dependency_reasons: reasons },
  ]);
  assert.deepEqual(chosen!.dependency_reasons, { "920e5488-c8d1-41dc-a336-5bcfd3581a69": "子任务的独立工作树 由 Git 提供" });
  assert.equal("dependency_reasons" in other!, false);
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
    manifest: { plugin_uuid: pluginId, name, kind: "app",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, actions: station.definitions,
      ui: { contributions: [`${pluginId}.main`], views: [{ view_id: "main", slot: "navigator", title: name, icon: "note", group: "make", accepts_objects: true }] } },
    async start() {
      return { kind: "app", actions: station.bound, views: [{ descriptor: { contribution_id: `${pluginId}.main`, kind: "primary-page" as const, label: "Directory fixture", slots: [] },
        render: () => "<section data-work-surface=\"directory-fixture\"></section>" }] };
    },
  });
  try {
    const state = await ensureProjectPlugins(ports);
    const diffId = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === "diff")!.manifest.plugin_uuid;
    const platform = projectPluginPlatform(state, diffId);
    assert.ok(platform);
    const report = await platform.start([{ definition: definition("Directory fixture") }]);
    assert.ok(report.running.includes(pluginId), JSON.stringify(report));
    const directory = () => projectPluginPlatforms(state).flatMap(instance => runningPluginDirectory(instance.supervisor));
    const running = directory();
    const diff = running.find(entry => entry.id === "diff")!;
    assert.equal(diff.chosen, true, "a built-in is chosen by the project's plugin list, under the project key the catalog gives it");
    assert.deepEqual(diff.ui.views, BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === "diff")!.manifest.ui.views, "it declares what its Manifest declares");
    const fixture = running.find(entry => entry.plugin_id === pluginId)!;
    assert.deepEqual([fixture.id, fixture.chosen, fixture.name], [pluginId, false, "Directory fixture"], "an installed plugin has the same shape, keyed by its Manifest id");
    // The directory the shell is given keeps every built-in's rail declarations whole once taken in.
    const taken = pluginDirectoryFor(running);
    // The installed fixture's start is its station's blank create, so it is also one of the kinds; every built-in's stays as it was.
    assert.deepEqual(creatableKinds(EVERYTHING, taken).filter(kind => kind.id !== pluginId), creatableKinds(EVERYTHING), "creates survive being taken in");
    assert.deepEqual(creatableKinds(EVERYTHING, taken).filter(kind => kind.id === pluginId).map(kind => [kind.station, kind.title]), [["directory-notes", "笔记"]]);
    assert.deepEqual(homeStarts(EVERYTHING, taken).filter(start => start.id === pluginId).map(start => [start.title, start.hint]), [["写一条笔记", "先写下来。"]], "the installed plugin's start is read from its intake");
    assert.deepEqual(homeStarts(EVERYTHING, taken).filter(start => start.id !== pluginId), homeStarts(EVERYTHING), "starts survive being taken in");
    // RAC-609: a plugin turned off leaves the directory at the next read.
    platform.supervisor.revoke(pluginId);
    assert.equal(directory().some(entry => entry.plugin_id === pluginId), false, "turned off, it has no entry");
    assert.ok(directory().some(entry => entry.id === "diff"), "the others stay");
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
    manifest: { plugin_uuid: pluginId, name: pluginId, kind: "app",
      publisher: { publisher_id: "directory-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: []}, artifacts: { produces: [], consumes: [] },
      ...(missing ? { requires: [{ capability_id: "directory.missing.v1", reason: "Directory regression" }] } : {}),
      actions: stations.get(pluginId)!.definitions,
      ui: { contributions: [`${pluginId}.main`], views: [{ view_id: "main", slot: "navigator", title: pluginId }] } },
    async start() { starts.push(pluginId); return { kind: "app", actions: stations.get(pluginId)!.bound, views: [{ descriptor: { contribution_id: `${pluginId}.main`, kind: "primary-page", label: pluginId, slots: [] },
      render: () => "<section>Directory fixture</section>" }] }; },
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
    assert.deepEqual(directory.map(entry => entry.id), [siblingId], "the actual Host directory excludes the blocked install without hiding its running sibling");
    const html = renderMolisWorkWeb(view(directory));
    assert.equal((JSON.parse(directoryData(html)) as Array<{ id: string }>).some(entry => entry.id === blockedId), false);
    assert.equal(headingOf(html, blockedId), undefined); assert.ok(headingOf(html, siblingId));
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
  // ＋ (07-S2, 口径 8) also reads a rail plugin's position (`order`, a number) and the personal mark (only ever true); the tab
  // workspace reads where opening a plugin lands in the side panel (`side`, `side_item`: a side tab key) from the same data.
  for (const entry of parsed as Array<Record<string, unknown>>) {
    assert.deepEqual(Object.keys(entry).filter(key => !["order", "personal", "side", "side_item", "opening_view", "uuid", "deep_link_aliases", "record_views", "search_row", "record_row", "style_features"].includes(key)).sort(), ["accepts_objects", "hue", "icon", "id", "keep_alive_views"]);
    // A plugin's entry names its UUID, so a link made where this page's keys are not known still opens it; the platform's own places have none.
    if ("uuid" in entry) assert.match(String(entry.uuid), /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
    if ("opening_view" in entry) assert.equal(typeof entry.opening_view, "string");
    if ("order" in entry) assert.equal(typeof entry.order, "number");
    if ("deep_link_aliases" in entry) assert.ok(Array.isArray(entry.deep_link_aliases));
    if ("record_views" in entry) assert.equal(typeof entry.record_views, "object");
    if ("search_row" in entry) assert.equal(typeof entry.search_row, "object");
    if ("record_row" in entry) assert.equal(typeof entry.record_row, "object");
    if ("style_features" in entry) assert.ok(Array.isArray(entry.style_features));
    assert.equal(Object.hasOwn(entry, "personal"), false);
    for (const key of ["side", "side_item"] as const) if (key in entry) assert.match(String(entry[key]), new RegExp(`^plugin:${String(entry.id)}/`, "u"));
  }
  assert.deepEqual(parsed.filter(entry => entry.accepts_objects).map(entry => entry.id).includes("notes"), true);
  assert.equal(parsed.find(entry => entry.id === "plain")?.accepts_objects, false);
  assert.equal(parsed.find(entry => entry.id === "pages")?.accepts_objects, true, "a built-in the Host did not list is the market's, read the same way");
  assert.deepEqual(clientPluginDirectory(builtinPluginDirectory()).map(entry => entry.id), ["home", "market", "artifacts", "sessions", ...BUILTIN_PLUGIN_CATALOG.map(entry => entry.project_plugin_id)]);
  assert.match(CLIENT_SCRIPT, /script\[data-plugin-directory\]/u);
  // The two platform tabs (成果, and 资料 since batch 06) lead; every plugin after them comes from the page's directory, never a literal.
  assert.doesNotMatch(CLIENT_SCRIPT, /\["artifacts",\s*"(?!materials")/u);
  assert.doesNotMatch(CLIENT_SCRIPT, /\["artifacts",\s*"materials",\s*"/u);
});

test("RAC-607 the rail lists an installed plugin under the group its view names, the one that names none under 更多", () => {
  const html = renderMolisWorkWeb(view([installed("makes", { group: "make" }, "Makes"), installed("plain", {}, "Plain")]));
  const sections = railSections(html);
  // B2: the rail groups come from the views of the enabled plugins.
  const headings = ["推进", "写与做", "计划与整理", "编码"].slice(0, UI_VIEW_GROUPS.length);
  assert.deepEqual(sections.map(section => section.heading), [...headings, "更多"]);
  assert.equal(headingOf(html, "makes"), "写与做");
  assert.equal(headingOf(html, "plain"), "更多");
  const own = { ...installed("own", { group: "make" }, "Own"), home: true } as PluginDirectoryEntry;
  const marked = renderMolisWorkWeb(view([own, installed("named", { group: "personal" }, "Named")]));
  assert.deepEqual(railSections(marked).map(section => section.heading), [...headings, "更多"]);
  assert.equal(headingOf(marked, "own"), "写与做", "a Home installation keeps its declared group");
  assert.equal(headingOf(marked, "named"), "计划与整理", "the navigator uses its declared planning group within the project");
  assert.match(html, /data-plugin-tile="makes"[^>]*>[^]*?data-plugin-id="makes"/u, "it opens its own surface");
  assert.doesNotMatch(html, /data-plugin-toggle="makes"/u, "taking it out is not this list's");
  assert.deepEqual(railSections(renderMolisWorkWeb(view([installed("order-a", { order: 5 }), installed("order-b", { order: 1 })]))).find(s => s.heading === "更多")!.tiles.filter(id => id.startsWith("order-")),
    ["order-b", "order-a"], "order is the declared order");
});

test("RAC-608 creatableKinds and homeStarts read an installed plugin like a built-in one, and the Goal's page writes its declared texts escaped", async () => {
  const notes = installed("notes", { creates: { station: "notes", title: "笔记" }, start: { title: "写一条笔记", hint: "先写下来。" } });
  const directory = pluginDirectoryFor([notes]);
  assert.deepEqual(creatableKinds(["goals"], directory).map(kind => [kind.id, kind.station, kind.title]), [["notes", "notes", "笔记"]]);
  assert.deepEqual(homeStarts(["goals"], directory).filter(start => start.id === "notes").map(start => [start.title, start.hint, start.glyph]), [["写一条笔记", "先写下来。", "note"]]);
  await withGoal([notes], render => {
    const html = render();
    assert.ok(createButtons(html).some(button => button.station === "notes" && button.title === "笔记"), "the Goal's new buttons take it in");
  });
  const hostile = installed("evil", { creates: { station: "notes", title: HOSTILE }, start: { title: HOSTILE, hint: HOSTILE } }, "Evil");
  await withGoal([hostile], render => {
    const html = render();
    assert.equal(createButtons(html).find(button => button.station === "notes")?.title, HOSTILE, "the button keeps the publisher's full title");
    assert.doesNotMatch(html, /<img\b[^>]*src=x/u, "and it is text, not markup");
  });
});

test("RAC-609 a plugin not in the directory has no entry in the page; a built-in none runs stays one to add", () => {
  const html = renderMolisWorkWeb(view([]));
  assert.doesNotMatch(html, /data-plugin-tile="notes"/u);
  assert.doesNotMatch(directoryData(html), /"notes"/u);
  const without = renderMolisWorkWeb(view([installed("notes", { group: "make" })]));
  assert.equal(headingOf(without, "notes"), "写与做");
  const gone = renderMolisWorkWeb(view(mergePluginDirectories([])));
  assert.equal(headingOf(gone, "notes"), undefined, "the next read, with the plugin off, has no entry for it");
  // A built-in the Runtime does not run is the market's declaration, so it can be added again.
  assert.ok(headingOf(renderMolisWorkWeb(view([])), "pages"), "pages is listed from the market when nothing runs it");
});

// RAC-707 (PG-075): the Manifests are the one source of a plugin's glyph; the design system keeps no table of its own to hold them to.
test("shipped tabs use the stage or navigator glyph, with distinct declared marks and a shared default", () => {
  const directory = [...builtinPluginDirectory(), ...hostSurfaceDirectory()];
  const tabs = new Map(clientPluginDirectory(directory).map(({ id, icon }) => [id, icon]));
  const declared = new Map<string, string>();
  for (const { id, ui: { views } } of directory) {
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
    clientPluginDirectory([{ ...plugin, ui: { views } }]).find(entry => entry.id === plugin.id);

  const tab = tabFor([navigator, stage]);
  assert.equal(tab?.opening_view, stage.view_id);
  assert.equal(tab?.icon, "file");
  assert.equal(tabFor([navigator, { ...stage, icon: "book" }])?.icon, "book");
  assert.equal(tabFor([{ view_id: "index", slot: "navigator", title: "Index" }, navigator, stage])?.icon, "package");
});

// Characters is the Host's Settings › 角色, not a plugin with a tab of its own.
test("Characters has no tab in the client directory", () => {
  assert.equal(clientPluginDirectory(builtinPluginDirectory()).find(entry => entry.id === "characters"), undefined);
});

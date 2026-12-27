import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { installedPluginDeclarations, pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// Where a plugin is listed, made new and started from is its Manifest's (W5-06 2b): a view names its rail `group` and a settings
// view its `icon`; what it makes new is a station's `create: { title }` and where it starts an intake's `start` (contract-design
// §2.3, §2.4), placed on its first navigator or island view. The SDK refuses a declaration the workbench could not honour; the
// workbench reads the declarations and keeps only the group names and their order.
import assert from "node:assert/strict";
import test from "node:test";
import { UI_VIEW_GROUPS, type UiContributionDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { manifestSettingsViews } from "@molis-ai/molis-work-app-workbench";
import { pluginDirectoryFor, findPluginSettingsNavItem, pluginSettingsNavItemsFrom } from "@molis-ai/molis-work-app-workbench/testing";
import { creatableKinds } from "@molis-ai/molis-work-ui-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineWorkflowContentActions, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { DECLARATION_PLUGIN_ID, declarationManifest, manifestProblems, declarationIssues } from "./fixtures/declaration-manifest.js";
import { renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";
import { directorySettingsNavItems } from "../apps/workbench/dist/plugin-settings-catalog.js";
import { createWorkbenchSettingsNavigation } from "../apps/workbench/dist/settings-navigation.js";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

type Part = Record<string, unknown>;


const STATION = { id: "notes", title: "Notes", icon: "note", subject_kind: "note", read_permissions: [], write_permissions: [] };
const creating = defineWorkflowContentActions({ ...STATION, create: true });
const CREATES = [creating.list, creating.read, creating.receive, creating.create];
/** The same station when it makes a blank one in words: its `create` carries the blank intake a person starts from (contract-design §2.3). */
const worded = defineWorkflowContentActions({ ...STATION, create: { title: "笔记" } });
const WORDED = [worded.list, worded.read, worded.receive, worded.create!];
const started = (start: unknown) => [worded.list, worded.read, worded.receive, { ...worded.create!, action: { ...worded.create!.action, intake: { ...worded.create!.action.intake!, start } } }];
const START_INVALID = "Action notes.content.create intake declaration is invalid: requires stable id, item_kind, title, verb, describe, and at least one example (optional when text is not accepted), and start must have title and hint";
const GROUPS = `(${UI_VIEW_GROUPS.join(", ")})`;

/** A Manifest with one view, `main`, in the navigator, laid over by `over`; its actions are a station that can create `notes`. */
function placed(over: Part = {}, actions: unknown = CREATES): Record<string, unknown> {
  return declarationManifest({
    actions,
    ui: { contributions: [`${DECLARATION_PLUGIN_ID}.main`], views: [{ view_id: "main", slot: "navigator", title: "Main", icon: "note", ...over }] },
  });
}

const RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "a view that declares none of them", manifest: placed(), expected: "" },
  { rule: "a navigator view with a group over a station that makes a blank one with a start", manifest: placed({ group: "make" }, started({ title: "写一条笔记", hint: "先写下来。", icon: "note" })), expected: "" },
  { rule: "an island view with a group", manifest: placed({ slot: "island", group: "personal" }, WORDED), expected: "" },
  // icon
  { rule: "an icon that is not a name", manifest: placed({ icon: 3 }), expected: "View main icon must be a platform icon name or { svg_path }" },
  { rule: "a blank icon", manifest: placed({ icon: " " }), expected: "View main icon must be a platform icon name or { svg_path }" },
  // group
  { rule: "a group the workbench does not have", manifest: placed({ group: "tools" }), expected: `View main group tools is not a workbench group ${GROUPS}` },
  { rule: "a group that is not a name", manifest: placed({ group: 7 }), expected: `View main group 7 is not a workbench group ${GROUPS}` },
  { rule: "a group on a stage view", manifest: placed({ slot: "stage", group: "make" }), expected: "View main group is only allowed on navigator or island views" },
  { rule: "an unknown group on a settings view", manifest: placed({ slot: "settings", group: "tools" }),
    expected: `View main group is only allowed on navigator or island views；View main group tools is not a workbench group ${GROUPS}` },
  // creates and start (contract-design §2.3, §2.4): what a project makes new is the station's `create: { title }`, a blank intake, and where
  // it starts is that intake's `start`. A view that still says either is refused and told where it goes now.
  { rule: "creates on a view", manifest: placed({ creates: { station: "notes", title: "笔记" } }, WORDED),
    expected: "View main no longer accepts creates; declare creatable kinds on content station create: { title }" },
  { rule: "start on a view", manifest: placed({ slot: "island", start: { title: "记下来", hint: "以后再整理。" } }, WORDED),
    expected: "View main no longer accepts start; declare start on intake.start" },
  { rule: "a station that makes a blank one in words", manifest: placed({}, WORDED), expected: "" },
  { rule: "start without a hint", manifest: placed({}, started({ title: "写" })), expected: START_INVALID },
  { rule: "start with a blank title", manifest: placed({}, started({ title: " ", hint: "先写下来。" })), expected: START_INVALID },
  { rule: "start that is not an object", manifest: placed({}, started(true)), expected: START_INVALID },
  { rule: "a start icon that is not a name", manifest: placed({}, started({ title: "写", hint: "先写下来。", icon: 1 })), expected: START_INVALID },
];

for (const { rule, manifest, expected } of RULES) {
  test(`RAC-75 W5-06-PLACE-01 view placement: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

// W5-02 PR-D (PG-074, RAC-693): a navigator view alone says its plugin is part of the backbone or an extend entry, and is pinned by default.
const RAIL_RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "a navigator view with a backbone place and a default pin", manifest: placed({ rail: "core", pinned_default: true }), expected: "" },
  { rule: "a navigator view that is an extend entry", manifest: placed({ rail: "extend" }), expected: "" },
  { rule: "rail on an island view", manifest: placed({ slot: "island", rail: "core" }), expected: "View main rail is only allowed on navigator views" },
  { rule: "pinned_default on a settings view", manifest: placed({ slot: "settings", pinned_default: true }), expected: "View main pinned_default is only allowed on navigator views" },
  { rule: "a rail place the workbench does not have", manifest: placed({ rail: "top" }), expected: "View main rail top must be one of core or extend" },
  { rule: "pinned_default that is not true", manifest: placed({ pinned_default: false }), expected: "View main pinned_default must be true" },
];

for (const { rule, manifest, expected } of RAIL_RULES) {
  test(`RAC-693 view placement: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

// W5-02 PR-D (PG-072, RAC-696): a settings view alone names the read action its page gets its data with, and the SDK refuses one
// the Host could not call as the person (a command, a write, an action for others, an action the Manifest does not have).
const readAction = (over: Part = {}, id = "notes.snapshot") => ({ capability_id: id, operation: "query", action: {
  title: "读取", description: "读取设置页的数据", kind: "query", effect: "read", scope: "home", audiences: ["user"], permissions: [], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "object" }, ...over } });
const settingsView = (over: Part = {}, actions: unknown[] = [readAction()]) =>
  placed({ slot: "settings", settings_data: { action: "notes.snapshot" }, ...over }, [...CREATES, ...actions]);
const NO_ACTION = "View main settings_data references notes.snapshot, which is not a read-only user query in this Manifest";

const DATA_RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "a settings view that names a read action of its own for the person", manifest: settingsView(), expected: "" },
  { rule: "a settings view that names none", manifest: placed({ slot: "settings" }), expected: "" },
  { rule: "settings_data on a navigator view", manifest: placed({ settings_data: { action: "notes.snapshot" } }, [...CREATES, readAction()]), expected: "View main settings_data is only allowed on settings views" },
  { rule: "settings_data without an action", manifest: settingsView({ settings_data: {} }), expected: "View main settings_data must declare action" },
  { rule: "settings_data that is not an object", manifest: settingsView({ settings_data: "notes.snapshot" }), expected: "View main settings_data must declare action" },
  { rule: "an action the Manifest does not have", manifest: settingsView({ settings_data: { action: "notes.other" } }),
    expected: "View main settings_data references notes.other, which is not a read-only user query in this Manifest" },
  { rule: "a command", manifest: settingsView({}, [{ ...readAction({ effect: "local_write" }), operation: "command", action: { ...readAction({ effect: "local_write" }).action, kind: "operation" } }]), expected: NO_ACTION },
  { rule: "a query that writes", manifest: settingsView({}, [readAction({ effect: "local_write" })]), expected: NO_ACTION },
  { rule: "an action that is not for the person", manifest: settingsView({}, [readAction({ audiences: ["workflow", "agent"] })]), expected: NO_ACTION },
  { rule: "an action declared twice", manifest: settingsView({}, [readAction(), readAction({}, "notes.snapshot")]), expected: `Duplicate action: notes.snapshot；${NO_ACTION}` },
];

for (const { rule, manifest, expected } of DATA_RULES) {
  test(`RAC-696 settings data: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

test("a read-only overview belongs to a settings view and accepts only declared words", () => {
  const title = { literal: "Preferences" };
  const overview = { description: title, sections: [{ title, rows: [{ name: title, hint: title }] }], projects: { title, hint: title } };
  assert.equal(manifestProblems(settingsView({ settings_overview: overview })), "");
  for (const manifest of [
    placed({ settings_overview: overview }),
    settingsView({ settings_overview: { ...overview, description: "<b>inline</b>" } }),
    settingsView({ settings_overview: { ...overview, sections: [{ title, rows: [{ name: title }] }] } }),
    settingsView({ settings_overview: { ...overview, projects: { title } } }),
  ]) assert.match(manifestProblems(manifest), /settings_overview/);
});

test("FIX-4 a settings view can request runtimes with or without a data action", () => {
  assert.equal(manifestProblems(settingsView({ settings_runtimes: true })), "");
  assert.equal(manifestProblems(settingsView({ settings_mcp_connections: true })), "");
  assert.equal(manifestProblems(settingsView({ settings_data: undefined, settings_runtimes: true })), "");
});

for (const slot of ["navigator", "stage", "side", "island"]) {
  test(`FIX-4 the SDK refuses a runtime-list request on ${slot}`, () => {
    assert.equal(manifestProblems(placed({ slot, settings_mcp_connections: true })), "View main settings_mcp_connections is only allowed on settings views");
    assert.equal(manifestProblems(placed({ slot, settings_runtimes: true })), "View main settings_runtimes is only allowed on settings views");
  });
}

for (const value of [false, null, "true", 1, {}, []]) {
  test(`FIX-4 the SDK refuses settings_runtimes=${JSON.stringify(value)}`, () => {
    assert.equal(manifestProblems(settingsView({ settings_runtimes: value })), "View main settings_runtimes must be true");
  });
}

// T-362 (RAC-2745): a settings view may declare the address parameters it reads. The SDK keeps the lists explicit and bounded and
// refuses a declaration the shell could not honour: the defaults and the shell's entry parameters stay the shell's, and bad names,
// too many, or a repeat are refused (BL-543).
const ADDRESS = (over: Part = {}) => placed({ slot: "settings", settings_data: { action: "notes.snapshot" }, settings_address: over },
  [...CREATES, readAction()]);
const ADDRESS_VALUE = (value: unknown) => placed({ slot: "settings", settings_data: { action: "notes.snapshot" }, settings_address: value },
  [...CREATES, readAction()]);
const ADDRESS_RULES: ReadonlyArray<{ rule: string; manifest: Record<string, unknown>; expected: string }> = [
  { rule: "a settings view declaring query names and fragments", manifest: ADDRESS({ query: ["tab", "filter"], hash: ["#section", "#top"] }), expected: "" },
  { rule: "a settings view declaring only query names", manifest: ADDRESS({ query: ["tab"] }), expected: "" },
  { rule: "a settings view declaring only fragments", manifest: ADDRESS({ hash: ["#section"] }), expected: "" },
  { rule: "a settings view declaring none", manifest: placed({ slot: "settings" }), expected: "" },
  { rule: "a settings view declaring an empty list", manifest: ADDRESS({ query: [] }), expected: "" },
  { rule: "settings_address on a navigator view", manifest: placed({ settings_address: { query: ["tab"] } }), expected: "View main settings_address is only allowed on settings views" },
  { rule: "settings_address that is not an object", manifest: ADDRESS_VALUE("tab"), expected: "View main settings_address must be an object" },
  { rule: "settings_address with an unknown key", manifest: ADDRESS({ tab: ["x"] }), expected: "View main settings_address may only declare query and hash" },
  { rule: "query that is not an array", manifest: ADDRESS({ query: "tab" }), expected: "View main settings_address.query must be an array of parameter names" },
  { rule: "query with a non-string name", manifest: ADDRESS({ query: ["tab", 7] }), expected: "View main settings_address.query must be an array of parameter names" },
  { rule: "query with a name outside the pattern", manifest: ADDRESS({ query: ["tab!"] }), expected: "View main settings_address.query parameter tab! is invalid ([A-Za-z0-9_-]{1,32})" },
  { rule: "query with a name too long", manifest: ADDRESS({ query: ["x".repeat(33)] }), expected: `View main settings_address.query parameter ${"x".repeat(33)} is invalid ([A-Za-z0-9_-]{1,32})` },
  { rule: "query with more than 8 names", manifest: ADDRESS({ query: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }), expected: "View main settings_address.query allows at most 8 parameter names" },
  { rule: "query repeating a name", manifest: ADDRESS({ query: ["tab", "tab"] }), expected: "View main settings_address.query declares tab more than once" },
  { rule: "query naming project", manifest: ADDRESS({ query: ["project"] }), expected: "View main settings_address.query cannot declare reserved shell parameter project" },
  { rule: "query naming settings", manifest: ADDRESS({ query: ["settings"] }), expected: "View main settings_address.query cannot declare reserved shell parameter settings" },
  { rule: "hash that is not an array", manifest: ADDRESS({ hash: "#section" }), expected: "View main settings_address.hash must be an array of fragments" },
  { rule: "hash with a fragment not starting with #", manifest: ADDRESS({ hash: ["section"] }), expected: "View main settings_address.hash fragment section is invalid (must match #[A-Za-z0-9][A-Za-z0-9._~-]{0,31})" },
  { rule: "hash with a fragment that is only #", manifest: ADDRESS({ hash: ["#"] }), expected: "View main settings_address.hash fragment # is invalid (must match #[A-Za-z0-9][A-Za-z0-9._~-]{0,31})" },
  { rule: "hash with more than 8 fragments", manifest: ADDRESS({ hash: ["#a", "#b", "#c", "#d", "#e", "#f", "#g", "#h", "#i"] }), expected: "View main settings_address.hash allows at most 8 fragments" },
  { rule: "hash repeating a fragment", manifest: ADDRESS({ hash: ["#section", "#section"] }), expected: "View main settings_address.hash declares #section more than once" },
];

test("RAC-2745 public Manifest parsing refuses the settings embed control parameter", () => {
  assert.throws(() => parsePluginManifest(ADDRESS({ query: ["embed"] })), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "plugin.declaration_invalid");
    assert.equal(error.kind, "invalid");
    assert.equal(declarationIssues(error), "View main settings_address.query cannot declare reserved shell parameter embed");
    return true;
  });
});

test("RAC-2745 public Manifest parsing retains eight legal names and fragments at their length limits", () => {
  const address = {
    query: ["plugin", "q", "filter", "format", "section", "tab", "A_-09", "x".repeat(32)],
    hash: ["#a", "#b", "#c", "#d", "#e", "#f", "#A._~-09", "#" + "x".repeat(32)],
  };
  assert.deepEqual(parsePluginManifest(ADDRESS(address)).ui?.views?.[0]?.settings_address, address);
});

for (const { rule, manifest, expected } of ADDRESS_RULES) {
  test(`RAC-2745 settings address: ${rule}`, () => {
    assert.equal(manifestProblems(manifest), expected);
  });
}

test("RAC-75 W5-06-PLACE-01 every bundled Manifest's placement declarations pass", () => {
  for (const entry of PAGE_REGISTRATIONS) assert.equal(manifestProblems(entry.manifest), "", entry.manifest.plugin_uuid);
});

// ---- the rail -----------------------------------------------------------------------------------------------------------

const PROJECT = "project-view-placement";
const BACKBONE = new Set([...["goals", "inbox", "feed"].map(builtinPluginUuid), "sessions"]);

function projectView(enabled: readonly string[]): MolisWorkWebView {
  return {
    snapshot: {
      board: { project_id: PROJECT, title: "Placement", active_goal_id: null, created_at: "2026-10-23T00:00:00.000Z", updated_at: "2026-10-23T00:00:00.000Z" },
      cursor: 0, goals: [], relations: [], goal_tree_proposals: [], 
    },
    project: { project_id: PROJECT, display_name: "Placement" },
    projects: [{ project_id: PROJECT, display_name: "Placement" }],
    route_prefix: `/projects/${PROJECT}`,
    demo: false, active_goal_id: null, goals: [], archived_goals: [], trashed_goals: [], counts: {},
    input_bindings: [], policy_bindings: [], events: [],
    feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
    enabled_plugins: [...enabled],
  } as MolisWorkWebView;
}

function railTiles(html: string) {
  const rail = html.split("data-plugin-strip")[1]?.split("</nav>")[0];
  assert.ok(rail);
  return [...rail.matchAll(/data-plugin-tile="([^"]+)"([^>]*)/gu)].map(([, id, attrs]) =>
    ({ id: id!, group: /data-rail-group="([^"]+)"/u.exec(attrs!)?.[1] ?? null }));
}

/** The group each plugin's rail view names, or null. */
const declaredGroups = new Map(PAGE_REGISTRATIONS.flatMap(entry => (entry.manifest.ui?.views ?? [])
  .filter(view => view.slot === "navigator" || view.slot === "island")
  .map(view => [entry.manifest.plugin_uuid, view.group ?? null] as const)));

test("RAC-76 W5-06-PLACE-02 the rail lists each plugin in declared group order", () => {
  // Partition membership determines availability; the view declares its navigation group.
  const bare = railTiles(renderMolisWorkWeb(projectView([...BUILTIN_PLUGIN_IDS])));
  for (const { id, group } of bare) {
    if (BACKBONE.has(id)) continue;
    assert.equal(group, id === "artifacts" ? "make" : id === "memory" ? "personal" : declaredGroups.get(id), id);
  }
  // The declarations keep the groups the shell used to list by name. Within a group the views go by their `order`, then by plugin
  // id (UiViewRegistry): Workflows (25) before Schedule (35), and Images before the platform's Artifacts at 60 (`9be7b865-e8f0-45b5-9a69-56d79237ad94`
  // sorts before `system.artifacts`, 44B), since the old table's ids only chose the members.
  const members = (tiles: typeof bare, group: string | null) => tiles.filter(tile => tile.group === group && !BACKBONE.has(tile.id)).map(tile => tile.id);
  assert.deepEqual(members(bare, "advance"), ["workflows", "schedule"].map(builtinPluginUuid));
  assert.deepEqual(members(bare, "make"), [...["pages", "form", "dataset", "ppt", "images"].map(builtinPluginUuid), "artifacts"]);
  assert.deepEqual(members(bare, "code"), [builtinPluginUuid("coding")]);
  for (const id of ["lingguang", "todo", "jelly", "cognia"]) assert.ok(members(bare, "personal").includes(builtinPluginUuid(id)), `${id} declares the planning group in this project`);
  // Files, the former example, is retired (batch 06); Diff's view names no group either.
  assert.equal(declaredGroups.get(builtinPluginUuid("diff")), null, "Diff's rail view names no group");
  assert.ok(members(bare, null).includes(builtinPluginUuid("diff")), "a plugin whose view names no group is still offered");

  const hosted = railTiles(renderMolisWorkWeb({ ...projectView([...BUILTIN_PLUGIN_IDS]), plugin_directory: pluginDirectoryFor(pagePluginDirectory()) } as MolisWorkWebView));
  assert.deepEqual(hosted, bare, "the installed directory keeps each view in the same manifest group and order");
});

// ---- settings icons -----------------------------------------------------------------------------------------------------

test("RAC-77 W5-06-PLACE-03 a settings page's icon is its view's, also when found by its own URL", () => {
  const coding = builtinPluginUuid("coding"), goals = builtinPluginUuid("goals");
  const directory = pluginDirectoryFor(pagePluginDirectory());
  const icons = Object.fromEntries(directorySettingsNavItems([goals, coding], directory).map(item => [item.section_id, item.icon]));
  assert.deepEqual(icons, { [SHELF_PLUGIN_ID]: "library", [coding]: "code" });
  assert.deepEqual(directorySettingsNavItems([goals], directory).map(item => item.section_id), [SHELF_PLUGIN_ID]);
  assert.equal(findPluginSettingsNavItem(coding), null, "the shell does not register a package's settings");
  // The Host looks up an inactive plugin's own URL from installed declarations, independently of the project's navigation.
  const manifest = installedPluginDeclarations().find(entry => entry.plugin_id === coding)?.manifest;
  assert.ok(manifest);
  const target = manifestSettingsViews(manifest).find(item => item.section_id === coding);
  assert.ok(target);
  assert.equal(target.icon, "code");
  const { renderSettingsNavigation } = createWorkbenchSettingsNavigation({ readText: t.text, escapeHtml, icon });
  const nav = renderSettingsNavigation(coding, { project_id: PROJECT, display_name: "Placement" }, [], [goals], [target]);
  assert.ok(nav.includes(`<a href="/settings/${coding}?project=${PROJECT}" aria-current="page">${icon("code")}`),
    "a project that does not show Coding still finds its page with its icon");
  assert.equal(findPluginSettingsNavItem(SHELF_PLUGIN_ID)?.icon, "library");
  const page: UiContributionDeclaration = {
    contribution_id: "io.molis.work.native.example.settings.v1", kind: "settings-page",
    label: "Example", slots: [],
    surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }],
  };
  assert.equal(pluginSettingsNavItemsFrom([{ ...page, plugin_id: "example" }])[0]?.icon, "settings", "a page whose view names no icon the Host knows shows the settings icon");
});

// ---- making new and starting --------------------------------------------------------------------------------------------

test("RAC-78 W5-06-PLACE-04 what a project can make new comes from the stations whose create has words, directory views by order, then islands", () => {
  const all = [...BUILTIN_PLUGIN_IDS];
  assert.deepEqual(creatableKinds(all, pluginDirectoryFor(pagePluginDirectory())), [
    { plugin_id: builtinPluginUuid("pages"), station: "pages", title: "文档", label: "文档" },
    { plugin_id: builtinPluginUuid("form"), station: "form", title: "问卷", label: "问卷" },
    { plugin_id: builtinPluginUuid("dataset"), station: "dataset", title: "数据表", label: "数据表" },
    { plugin_id: builtinPluginUuid("ppt"), station: "ppt", title: "演示稿", label: "演示稿" },
  ]);
  assert.deepEqual(creatableKinds(["goals", "ppt"].map(builtinPluginUuid), pluginDirectoryFor(pagePluginDirectory())).map(kind => kind.plugin_id), [builtinPluginUuid("ppt")], "only the plugins the project shows");
  assert.deepEqual(creatableKinds([builtinPluginUuid("goals")], pluginDirectoryFor(pagePluginDirectory())), []);
});

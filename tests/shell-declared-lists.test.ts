import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { hostTextProblems, pagePluginDirectory, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid, BUILDER_PLUGIN_ID, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
// W5-02 PR-D (PG-073, PG-076): the shell's lists of rows, tab titles, rail order and settings data are what the plugins declare.
// The page scripts keep no row of their own for a plugin: the platform pages declare theirs in their one registration,
// and a record's tab title is read from the row its plugin declared.
import assert from "node:assert/strict";
import test from "node:test";
import { PLATFORM_SURFACES } from "@molis-ai/molis-work-ui-host";
import { AGENT_RUNTIME_CAPABILITIES, type AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SettingsPageModel } from "@molis-ai/molis-work-contracts/platform/ui";
import { HOST_FRAMED_SURFACES, manifestSettingsViews, pluginFrameDeclarations, sanitizePluginDirectory } from "@molis-ai/molis-work-app-workbench";
import { CLIENT_SCRIPT, clientPluginDirectory, extendPluginIds, findPluginSettingsNavItem, renderPlatformSettingsContribution } from "@molis-ai/molis-work-app-workbench/testing";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { pluginSettingsContext } from "../apps/local-host/dist/plugin-local-tools-service.js";
import { renderCodingSettings } from "../plugins/native/coding/dist/browser/settings/document.js";
import { SHELF_SETTINGS_UI_CONTRIBUTION_ID, renderShelfSettings, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { defaultShelfDeviceSettings } from "@molis-ai/molis-work-module-shelf";
import { drawPluginText, manifestWordResolver } from "../apps/local-host/dist/ui-text-provider.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

installHostUiText();
const packs = clientPluginDirectory(pagePluginDirectory()).map(entry => ({ id: entry.id, ...pluginFrameDeclarations(entry) }));
const pack = (id: string) => packs.find(item => item.id === id);

test("RAC-690 Pages finds its rows by its own attribute, not by a class that belongs to Feed's list", () => {
  assert.deepEqual(pack(builtinPluginUuid("pages"))?.searchRow, { selector: "button[data-page-id]", idDataset: "pageId" });
  for (const item of packs) {
    assert.doesNotMatch(item.searchRow?.selector ?? "", /feed-stage/u, `${item.id} declares a row by Feed's class`);
  }
});

test("RAC-691 the page scripts list no search row by plugin; Feed declares its own manifest ui.search_row while the platform's own pages declare theirs in their one registration", () => {
  assert.deepEqual(PLATFORM_SURFACES.flatMap(surface => "search_row" in surface ? [[surface.id, surface.search_row]] : []), [
    ["characters", { selector: "[data-character-id]", attribute: "characterId" }], ["sessions", { selector: "[data-session-key]", attribute: "sessionKey" }]]);
  assert.deepEqual(pack(builtinPluginUuid("feed"))?.searchRow, { selector: "[data-feed-task-toggle]", idDataset: "feedTaskToggle" });
  assert.ok(CLIENT_SCRIPT.includes("[data-character-id]"), "platform pages' search rows remain wired");
  assert.equal(CLIENT_SCRIPT.includes("[data-feed-task-toggle]"), false, "113-B1: plugin search rows are no longer statically baked into CLIENT_SCRIPT");
  const clientDir = clientPluginDirectory(pagePluginDirectory());
  assert.deepEqual(clientDir.find(entry => entry.id === builtinPluginUuid("feed"))?.search_row, { selector: "[data-feed-task-toggle]", id_dataset: "feedTaskToggle" }, "Feed's search_row flows dynamically through script[data-plugin-directory]");
});

test("RAC-692 a record's tab title is read dynamically from the plugin directory's manifest record_row, not from static Feed/Inbox lists", () => {
  assert.deepEqual(pack(builtinPluginUuid("feed"))?.recordRow, { selector: "[data-feed-entry-id]", idDataset: "feedEntryId" });
  assert.deepEqual(pack(builtinPluginUuid("inbox"))?.recordRow, { selector: "[data-inbox-row][data-inbox-entry-key]", idDataset: "inboxEntryKey" });
});

test("RAC-694 the rail and the Dock keep no table of plugin names; the Manifests' views carry the backbone and the extend entry", () => {
  const declared = (field: "rail" | "pinned_default") => PAGE_REGISTRATIONS.flatMap(entry => (entry.manifest.ui?.views ?? [])
    .filter(view => view[field] !== undefined).map(view => [entry.manifest.plugin_uuid, view[field], view.slot, view.order] as const))
    .sort((left, right) => (left[3] ?? 100) - (right[3] ?? 100));
  assert.deepEqual(declared("rail"), [[builtinPluginUuid("goals"), "core", "navigator", 10], [builtinPluginUuid("inbox"), "core", "navigator", 30], [builtinPluginUuid("feed"), "core", "navigator", 40]]);
  // 47-1 C: the studio's extend place is the platform's framed surface now, declared in its own Manifest beside the catalog.
  assert.deepEqual(HOST_FRAMED_SURFACES.flatMap(entry => (entry.manifest.ui?.views ?? []).filter(view => view.rail).map(view => [entry.manifest.plugin_uuid, view.rail])), [[BUILDER_PLUGIN_ID, "extend"]]);
  // The Manifests still declare `pinned_default` (a contract field), but the top strip keeps no plugins of its own (specs/screen-polish
  // §3 方案 C): the Dock script holds 项目主页 alone and keeps no list in the browser.
  assert.deepEqual(declared("pinned_default").map(([id]) => id), ["goals", "inbox", "feed"].map(builtinPluginUuid), "in the views' order");
  assert.deepEqual([...extendPluginIds(pagePluginDirectory())], [], "no catalog plugin is an extend entry");
  assert.doesNotMatch(CLIENT_SCRIPT, /DEFAULT_PINS|molis-work:dock-pins|data-dock-choice/, "the Dock script reads no pins");
});

const primitives = {
  escape: (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"),
  text: (value: string) => value,
};
const runtime = (id: string, off: readonly string[] = []): AgentRuntimeDescriptor => ({ runtime_id: id, display_name: `运行时 ${id}`, provider_version: "1",
  capabilities: Object.fromEntries(AGENT_RUNTIME_CAPABILITIES.map(name => [name, off.includes(name) ? "unsupported" : "supported"])) as AgentRuntimeDescriptor["capabilities"] });

test("RAC-697 the Host has one route for a plugin's settings page: no plugin is a branch of it, and it imports neither plugin for it", () => {
  const view = (id: string) => [...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES].find(entry => entry.manifest.plugin_uuid === id)?.manifest.ui?.views?.find(item => item.slot === "settings");
  assert.deepEqual(view(SHELF_PLUGIN_ID)?.settings_data, { action: "shelf.snapshot" });
  assert.equal(view(builtinPluginUuid("coding"))?.settings_data, undefined, "Coding's page needs only the platform's context");
  const declarations = HOST_FRAMED_SURFACES.flatMap(entry => manifestSettingsViews(entry.manifest));
  assert.equal(declarations.find(item => item.contribution_id === SHELF_SETTINGS_UI_CONTRIBUTION_ID)?.settings_data_action?.capability_id, "shelf.snapshot");
  assert.equal(manifestSettingsViews(codingManifest)[0]?.settings_data_action, undefined);
  assert.equal(view(builtinPluginUuid("coding"))?.settings_runtimes, true);
  assert.equal(manifestSettingsViews(codingManifest)[0]?.settings_mcp_connections, true);
  assert.equal(manifestSettingsViews(codingManifest)[0]?.settings_runtimes, true);
  assert.equal(view(SHELF_PLUGIN_ID)?.settings_runtimes, undefined);
  assert.equal(findPluginSettingsNavItem(SHELF_PLUGIN_ID)?.settings_runtimes, false);
});

test("RAC-698 the Shelf and Coding settings pages come out as before when drawn from the platform's context and the declared data", () => runWithLocale("zh", () => {
  const problemsBefore = new Set(hostTextProblems());
  const settings = defaultShelfDeviceSettings();
  const context = { projects: [{ project_id: "p1", name: "项目一" }, { project_id: "p2", name: "项目二" }],
    project: { project_id: "p1", name: "项目一", href: "/projects/p1/" }, runtimes: [runtime("r-write"), runtime("r-read", ["text-edit", "command"])] };
  const shelf = renderPlatformSettingsContribution(SHELF_SETTINGS_UI_CONTRIBUTION_ID, { context, primitives,
    data: { settings, ai: undefined, root: "/tmp/shelf-root" } } satisfies SettingsPageModel<{ settings: typeof settings; ai: undefined; root: string }>);
  assert.equal(shelf, drawPluginText(shelfManifest, () => renderShelfSettings({ settings, ai: undefined, storage_path: "/tmp/shelf-root", primitives })));
  const words = pluginPackageText(codingManifest);
  assert.ok(words);
  const [view] = manifestSettingsViews(codingManifest, { resolveText: manifestWordResolver(words) });
  const projects = context.projects.map(item => ({ project_id: item.project_id, display_name: item.name }));
  const display = pluginSettingsContext(codingManifest, view!, words, projects, projects[0]!, context.runtimes);
  const coding = drawPluginText(codingManifest, () => renderCodingSettings({ settings: display }));
  // The actual loading sentence ends with an ellipsis. Verify the whole sentence and the Host's lookup results.
  const loading = words.pack("zh")?.messages["coding.settings.mcp.loading"];
  assert.ok(typeof loading === "string" && coding.includes(loading));
  assert.deepEqual(hostTextProblems().filter(problem => !problemsBefore.has(problem)), [], "Shelf and Coding rendered all their words");
  assert.ok(coding.includes("运行时 r-read"));
  assert.match(coding, /data-coding-settings/);
  assert.ok(coding.includes("运行时 r-write") && coding.includes("/projects/p1/"));
}));

test("RAC-695 Ruling A5: the directory honors declared rail places equally for every plugin and drops pinned_default from all plugins", () => {
  const entry = (id: string, rail: "core" | "extend") => ({ plugin_id: testPluginUuid(`io.molis.work.probe.${id}`), name: id,
    ui: { views: [{ view_id: "directory", slot: "navigator" as const, title: id, order: 20, rail, pinned_default: true as const }] } });
  const cleaned = sanitizePluginDirectory([entry("ext-core", "core"), entry("ext-extend", "extend")]);
  const view = (id: string) => cleaned.find(item => item.plugin_id === testPluginUuid(`io.molis.work.probe.${id}`))!.ui.views[0]!;
  assert.equal(view("ext-core").rail, "core");
  assert.equal(view("ext-core").pinned_default, undefined);
  assert.equal(view("ext-extend").rail, "extend");
  // The top strip keeps no plugins of its own (specs/screen-polish §3 方案 C): the shell does not carry `pinned_default` at all.
  assert.equal(view("ext-extend").pinned_default, undefined);
  assert.ok(cleaned.every(item => !("chosen" in item)));
});

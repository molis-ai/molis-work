import { settingsEditor, settingsFrameInitial } from "./fixtures/plugin-settings-frame.js";
import { directorySettingsNavItems } from "../apps/workbench/dist/plugin-settings-catalog.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { renderSettingsOverview } from "@molis-ai/molis-work-plugin-sdk/ui";
import { browserExport } from "./fixtures/workbench-browser-module.js";
import { createSettingsAddressHarness } from "./fixtures/settings-address.js";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { AGENT_RUNTIME_CAPABILITIES, type AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiContributionDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  chordFromKeyboardEvent,
  chordLabel,
  defaultShelfDeviceSettings,
  defaultShelfHotKeys,
  parseSettingsWriteBody,
} from "@molis-ai/molis-work-module-shelf";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginInstallActions, pluginPagesFor, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText, WebSessions } from "@molis-ai/molis-work-host-base";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { handlePluginSettingsPage } from "../apps/local-host/dist/web-catalog-settings.js";
import { defineSettingsActions } from "@molis-ai/molis-work-plugin-sdk";
import {
  SHELF_CLIENT_FACTORY_SCRIPT,
  SHELF_SETTINGS_UI_CONTRIBUTION_ID,
  renderShelfSettings as renderShelfSettingsDocument,
  shelfManifest,
  shelfSettingsUiDescriptor,
} from "@molis-ai/molis-work-module-shelf/surface";
import { feedUiContribution } from "@molis-ai/molis-work-plugin-feed";
import { inboxUiContribution } from "@molis-ai/molis-work-plugin-inbox";

import { createWorkbenchUiHost } from "@molis-ai/molis-work-app-workbench";
import { WORKBENCH_UI_SLOTS, renderPlatformSettingsContribution } from "@molis-ai/molis-work-app-workbench/testing";
import { findPluginSettingsNavItem, isHostGlobalSettingsSection, listPluginSettingsNavItems, pluginSettingsNavItemsFrom } from "@molis-ai/molis-work-app-workbench/testing";
import { renderAppearanceSettingsDocument } from "../apps/workbench/dist/settings-appearance.js";
import { renderSettingsDirectorySection } from "../apps/workbench/dist/settings-navigation.js";

const PLUGIN_MEMBERSHIP_FACTORY_SCRIPT = browserExport("shell/plugin-membership", "createMembership");
const SETTINGS_DIRECTORY_FACTORY_SCRIPT = browserExport("shell/settings-directory", "createSettingsDirectory");

import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { PACKAGE_CODE, codeBundle, packageAuthor } from "./fixtures/code-package.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person as sandboxPerson, ref, sandboxTimeout } from "./fixtures/home-sandbox.js";
import { renderMolisWorkSettings } from "./workbench-renderer-fixture.js";
import { openTestShelfStore, saveShelfSettings } from "./shelf-direct-actions.js";
import { pageText } from "./fixtures/page-text.js";

const shelfWords = pluginPackageText(shelfManifest);
assert.ok(shelfWords);
const renderShelfSettings = (model: Parameters<typeof renderShelfSettingsDocument>[0]) =>
  runWithLocale("zh", () => runWithRegisteredText(shelfWords, () => renderShelfSettingsDocument(model)));

/** Decodes the inert JSON payload of an opaque srcdoc plugin settings frame (C-05/C-10). */
function framedSettingsDocument(page: string): string {
  assert.match(page, /data-plugin-slot="workbench\.settings"/, "plugin settings render inside an opaque srcdoc settings slot");
  const match = /<script type="application\/json" data-platform-content>([\s\S]*?)<\/script>/u.exec(page);
  assert.ok(match?.[1], "settings frame carries inert JSON document payload");
  return JSON.parse(match[1]).markup as string;
}

const primitives = {
  escape: (value: unknown) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  text: (value: string) => value,
};

function shelfSettings(
  overrides: Partial<ReturnType<typeof defaultShelfDeviceSettings>> = {},
) {
  return { ...defaultShelfDeviceSettings(), ...overrides };
}

const directoryPrimitives = {
  readText: (text: string) => text,
  escapeHtml: (value: unknown) => String(value ?? ""),
  icon: () => "",
  htmlLang: () => "zh-CN",
};

function settingsDocument(html: string): string {
  const start = html.indexOf('class="settings-content"');
  const end = html.indexOf("</main>");
  return start >= 0 && end > start ? html.slice(start, end) : "";
}

const webService = {
  provider: "macos-launchagent" as const,
  state: "absent" as const,
  supported: true,
  owned: false,
  running: false,
  label: "Web",
  plist_path: "",
  command: [] as string[],
  stdout_log: "",
  stderr_log: "",
  message: "",
};

const diagnostics = {
  home_directory: "/tmp",
  installation_state: "ready" as const,
  version: "0.2.0",
  release_directory: "/tmp",
  project_count: 0,
  launchers: [],
};

const settingsRuntime: AgentRuntimeDescriptor = {
  runtime_id: "settings-runtime-probe", display_name: "Controlled settings runtime", provider_version: "1",
  capabilities: Object.fromEntries(AGENT_RUNTIME_CAPABILITIES.map(name => [name, "supported"])) as AgentRuntimeDescriptor["capabilities"],
};

/** The real Web route, with only the Agent service's existing lazy-ready port controlled; Shelf still reads its real Home action. */
async function runtimeSettingsServer(t: TestContext, ready: () => Promise<void>) {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-settings-runtime-"));
  const host = new MolisWorkLocalHost({ homeDirectory, completeText: null });
  const server = createMolisWorkWebServer({ homeDirectory, localHost: host });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close();
    await rm(homeDirectory, { recursive: true, force: true });
  });
  const agents = host.ensureAgentService(homeDirectory, () => { throw new Error("the served Host already owns its Agent service"); });
  const readyQuery = t.mock.getter(agents, "ready", ready);
  const runtimeQuery = t.mock.method(agents.agentHost, "descriptors", () => [settingsRuntime]);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { host, readyQuery, runtimeQuery, get: (section: string) => fetch(`http://127.0.0.1:${address.port}/settings/${section}`, { signal: t.signal }) };
}

for (const [name, ready] of [
  ["rejects", async () => { throw new ActionError("actions.execution_failed", "runtime directory unavailable", { text_key: "" }); }],
  ["never settles", () => new Promise<void>(() => {})],
] as const) {
  test(`FIX-4 Shelf's real data page returns without calling a runtime provider that ${name}`, { timeout: 20_000 }, async t => {
    const fixture = await runtimeSettingsServer(t, ready);
    const response = await fixture.get(SHELF_PLUGIN_ID);
    assert.equal(response.status, 200);
    const html = await response.text();
    const doc = framedSettingsDocument(html);
    assert.match(doc, /data-shelf-settings/);
    assert.match(doc, /name="drop_wheel_enabled"[^>]*checked/);
    assert.equal(fixture.readyQuery.mock.callCount(), 0);
    assert.equal(fixture.runtimeQuery.mock.callCount(), 0);
  });
}

test("FIX-4 a page that declares runtimes queries once and renders the returned runtime", { timeout: 20_000 }, async t => {
  const fixture = await runtimeSettingsServer(t, async () => {});
  const response = await fixture.get(builtinPluginUuid("coding"));
  assert.equal(response.status, 200);
  const html = await response.text();
  const initial = settingsFrameInitial(html);
  assert.equal(initial.settings!.project, null);
  assert.equal(initial.data, undefined);
  const doc = renderSettingsOverview(initial.settings!);
  assert.ok(doc.includes("Coding"));
  assert.ok(doc.includes(settingsRuntime.display_name));
  assert.equal(fixture.readyQuery.mock.callCount(), 1);
  assert.equal(fixture.runtimeQuery.mock.callCount(), 1);
});

// A Host refusal without words of its own reads the shared sentence for its kind, never its message; its diagnostic is logged under the answered id.
async function assertSettingsFailure(t: TestContext, get: () => Promise<Response>, message: string) {
  const entries: HostLogEntry[] = [];
  t.after(captureHostLog(entries));
  const response = await get();
  assert.equal(response.status, 500);
  const body = await response.json() as { error: string; code: string; diagnostic_id: string };
  assert.deepEqual({ error: body.error, code: body.code }, { error: pageText("zh")("common.error.internal"), code: "actions.execution_failed" });
  assert.ok(!body.error.includes(message), "the message stays a diagnostic");
  assert.ok(body.diagnostic_id, "the existing HTTP error chain supplies a diagnostic id");
  const diagnostic = entries.find(item => item.call_id === body.diagnostic_id && item.area === "web" && item.event === "request_failed");
  assert.deepEqual(diagnostic?.error, { name: "ActionError", code: body.code });
}

test("FIX-4 runtime failure on a dependent page remains a visible HTTP action error", { timeout: 20_000 }, async t => {
  const fixture = await runtimeSettingsServer(t, async () => { throw new ActionError("actions.execution_failed", "runtime directory unavailable", { text_key: "" }); });
  await assertSettingsFailure(t, () => fixture.get(builtinPluginUuid("coding")), "runtime directory unavailable");
  assert.equal(fixture.readyQuery.mock.callCount(), 1);
  assert.equal(fixture.runtimeQuery.mock.callCount(), 0);
});

test("FIX-4 a settings data action's own failure is still visible without a runtime dependency", { timeout: 20_000 }, async t => {
  const fixture = await runtimeSettingsServer(t, async () => { throw new Error("unrequested runtime provider"); });
  const client = fixture.host.homeActionClient();
  t.mock.method(client, "invoke", async () => { throw new ActionError("actions.execution_failed", "settings data unavailable", { text_key: "" }); });
  t.mock.method(fixture.host, "homeActionClient", () => client);
  await assertSettingsFailure(t, () => fixture.get(SHELF_PLUGIN_ID), "settings data unavailable");
  assert.equal(fixture.readyQuery.mock.callCount(), 0);
  assert.equal(fixture.runtimeQuery.mock.callCount(), 0);
});

function settingsPage(overrides: Partial<UiContributionDescriptor> = {}): UiContributionDescriptor {
  return {
    plugin_id: "5e08d574-ba8b-4fc7-9650-27eda74735c5",
    contribution_id: "io.molis.work.native.example.settings.v1",
    kind: "settings-page",
    label: "Example",
    surfaces: [
      { surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" },
    ],
    slots: [],
    ...overrides,
  };
}

test("INTEGRATION-FIX72-02: Shelf refuses old missing settings without rewriting; current catalogs keep their defaults", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-plugin-settings-legacy-"));
  try {
    const root = join(homeDirectory, "plugin-files", SHELF_PLUGIN_ID);
    await mkdir(root, { recursive: true });
    const filename = join(root, "catalog.json");
    const original = JSON.stringify({
      version: 1,
      seeded_sample: false,
      items: [],
      jobs: [],
      clipboard: [],
      current_clip_id: null,
    });
    await writeFile(filename, original);
    assert.throws(() => openTestShelfStore(homeDirectory).settings(), { code: "shelf.invalid_file", kind: "invalid" });
    assert.equal(await readFile(filename, "utf8"), original);
    const current = openTestShelfStore(join(homeDirectory, "current"));
    assert.equal(current.settings().drop_wheel_enabled, true);
    assert.deepEqual(current.settings().hotkeys, defaultShelfHotKeys());
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});

test("settings catalog lists registered settings-pages and ignores Feed, Inbox, and host slugs", () => {
  assert.equal(isHostGlobalSettingsSection("judgment-rules"), true);
  assert.equal(isHostGlobalSettingsSection("connectors"), true);
  assert.equal(isHostGlobalSettingsSection("runtimes"), true);
  assert.equal(isHostGlobalSettingsSection("functions"), false);
  assert.equal(isHostGlobalSettingsSection("planning"), false);
  assert.deepEqual(pluginSettingsNavItemsFrom([]), []);
  assert.deepEqual(
    pluginSettingsNavItemsFrom([
      { ...feedUiContribution.descriptor, plugin_id: builtinPluginUuid("feed") },
      { ...inboxUiContribution.descriptor, plugin_id: builtinPluginUuid("inbox") },
    ]),
    [],
  );
  assert.deepEqual(
    pluginSettingsNavItemsFrom([
      settingsPage({ plugin_id: "runtimes", label: "Should not steal external AI tools" }),
    ]),
    [],
  );
  assert.deepEqual(
    pluginSettingsNavItemsFrom([
      settingsPage({ plugin_id: "connectors", label: "Should not steal Connectors" }),
    ]),
    [],
  );
  assert.deepEqual(
    pluginSettingsNavItemsFrom([
      settingsPage({ plugin_id: "appearance", label: "Should not steal appearance" }),
    ]),
    [],
  );
  assert.deepEqual(
    pluginSettingsNavItemsFrom([
      settingsPage({
        kind: "primary-page",
        surfaces: [{ surface_id: "settings", target_slot_id: "workbench.main", format: "declarative-html" }],
      }),
    ]),
    [],
  );
  const listed = pluginSettingsNavItemsFrom([
    { ...feedUiContribution.descriptor, plugin_id: builtinPluginUuid("feed") },
    { ...inboxUiContribution.descriptor, plugin_id: builtinPluginUuid("inbox") },
    { ...shelfSettingsUiDescriptor, plugin_id: SHELF_PLUGIN_ID },
    settingsPage(),
  ]);
  assert.deepEqual(listed.map((item) => item.section_id), [SHELF_PLUGIN_ID, settingsPage().plugin_id]);
  // The plugins a page shows are the Host's to work out (W5-02 B1); a new project shows its personal plugins.
  const live = listPluginSettingsNavItems([]);
  const coding = builtinPluginUuid("coding");
  assert.equal(findPluginSettingsNavItem(coding), null, "a package cannot add a permanent shell entry");
  assert.equal(findPluginSettingsNavItem("unregistered-settings"), null);
  installHostUiText();
  const directory = pagePluginDirectory();
  assert.equal(directorySettingsNavItems([coding], directory).find(item => item.section_id === coding)?.plugin_id, coding);
  assert.equal(directorySettingsNavItems([], directory).some(item => item.plugin_id === coding), false);
  // The judgment service connection lives under Capabilities → Connections, not a plugin settings page.
  // RAC-73: Characters' page, Settings › 角色 (specs/archive/page-interaction-flow), is the Host's own section since CHR-1, not a plugin's.
  assert.deepEqual(live.map((item) => item.section_id), [SHELF_PLUGIN_ID]);
  assert.equal(isHostGlobalSettingsSection("characters"), true);
  const shelf = live.find((item) => item.section_id === SHELF_PLUGIN_ID);
  assert.equal(shelf?.plugin_id, SHELF_PLUGIN_ID);
  assert.equal(shelf?.contribution_id, SHELF_SETTINGS_UI_CONTRIBUTION_ID);
  assert.equal(shelf?.label, "Shelf");
  assert.deepEqual(listPluginSettingsNavItems([builtinPluginUuid("goals")]).map((item) => item.section_id), [SHELF_PLUGIN_ID]);
  assert.equal(live.some((item) => item.section_id === "mcp"), false);
  assert.equal(live.some((item) => item.section_id === "functions"), false);
});

test("Shelf settings page has the drop wheel and Molis appearance does not", () => {
  const shelfPrimitives = { ...primitives, text: pageText("zh", "shelf") };
  const on = renderShelfSettings({
    settings: shelfSettings(),
    primitives: shelfPrimitives,
  });
  const off = renderShelfSettings({
    settings: shelfSettings({ drop_wheel_enabled: false }),
    primitives: shelfPrimitives,
  });
  assert.match(on, /data-shelf-settings/);
  assert.match(on, new RegExp(String.raw`data-settings-panel="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(on, /name="drop_wheel_enabled"[^>]*checked/);
  assert.match(on, /屏幕边缘轮盘/);
  assert.match(on, /快捷键/);
  assert.doesNotMatch(on, /data-shelf-settings-tab|shelf-settings-nav|shelf-settings-pane\[hidden\]/);
  assert.equal((on.match(/data-shelf-settings-pane="/g) || []).length, 6);
  assert.doesNotMatch(on, /data-shelf-settings-pane="[^"]+" hidden/);
  const setup = on.slice(on.indexOf('data-shelf-settings-pane="setup"'), on.indexOf('data-shelf-settings-pane="shortcuts"'));
  const machine = on.slice(on.indexOf('data-shelf-settings-pane="machine"'), on.indexOf('data-shelf-settings-pane="appearance"'));
  assert.match(setup, /data-shelf-permission="accessibility"/);
  assert.ok(on.indexOf('data-shelf-settings-pane="actions"') < on.indexOf('data-shelf-settings-pane="setup"'), "the recipes come first: the Shelf's 改这些做法 leads to this page");
  // Shelf runs no terminal Agent: automatic actions use the selected AI model, so neither pane lists local tools.
  assert.doesNotMatch(on, /data-shelf-engine|data-shelf-agent-line|shelf-runtime-list/);
  assert.match(machine, /data-shelf-model/);
  assert.match(on, /⌃⌥D/);
  assert.match(on, /⌃⌥W/);
  assert.match(on, /⌃⌥A/);
  assert.match(on, /data-shelf-hotkey-slot="toggle"/);
  assert.match(on, /data-shelf-hotkey-record/);
  assert.match(on, /data-shelf-hotkey-reset hidden/);
  assert.match(on, /点击右侧快捷键框，然后按下新组合键。全局快捷键必须包含 ⌃、⌥、⇧ 或 ⌘。/u);
  assert.match(on, /面板内快捷键可不带修饰键。/u);
  assert.doesNotMatch(on, /Gmail|Inbox/);
  assert.doesNotMatch(off, /name="drop_wheel_enabled"[^>]*checked/);
  const appearance = renderAppearanceSettingsDocument({
    readText: (text: string) => text,
    currentLocale: () => "zh",
    localeSwitchHref: (locale, nextPath) => `/locale?lang=${locale}&next=${encodeURIComponent(nextPath)}`,
  }, "/settings/appearance");
  assert.doesNotMatch(appearance, /轮盘|drop_wheel|data-shelf-drop-wheel/);
  // The page is drawn from the answer of the read action its Manifest view declares (`settings_data`) and the platform's context.
  const mounted = renderPlatformSettingsContribution(SHELF_SETTINGS_UI_CONTRIBUTION_ID, {
    context: { projects: [], project: null, runtimes: [] },
    data: { settings: shelfSettings() },
    primitives,
  });
  assert.match(mounted, /data-shelf-settings/);
  assert.throws(() => renderPlatformSettingsContribution(SHELF_SETTINGS_UI_CONTRIBUTION_ID, {}), { name: "Error", message: /settings_data.*missing/ });
  const host = createWorkbenchUiHost();
  assert.throws(
    () => host.mount({
      slot: WORKBENCH_UI_SLOTS.main,
      contribution: {
        contribution_id: SHELF_SETTINGS_UI_CONTRIBUTION_ID,
        surface: "settings",
        model: { settings: shelfSettings(), primitives },
      },
    }),
    (error: unknown) => error instanceof ActionError && error.code === "ui_host.slot_incompatible",
  );
});

// RAC-2743/2744: each child injects a parsed Manifest before the first catalog consumer, then follows the real rendering path.
for (const declared of [true, false]) {
  test(`T-362 RAC-2743 RAC-2744 a ${declared ? "declared" : "plain"} Shelf Manifest reaches the catalog, settings rows and address filter`, () => {
    execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", String.raw`
      import assert from "node:assert/strict";
      import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
      import { shelfSurface as registration } from "@molis-ai/molis-work-module-shelf/surface";
      const manifest = structuredClone(registration.manifest);
      const SHELF_PLUGIN_ID = manifest.plugin_uuid;
      const view = manifest.ui.views.find(item => item.slot === "settings");
      assert.ok(view, "the existing Shelf settings view is the input");
      if (${declared}) view.settings_address = { query: ["tab", "filter"], hash: ["#section"] };
      else delete view.settings_address;
      const parsed = parsePluginManifest(manifest);
      registration.manifest = parsed;
      const { installHostUiText } = await import("@molis-ai/molis-work-app-local-host");
      installHostUiText();
      const { HOST_FRAMED_SURFACES } = await import("@molis-ai/molis-work-app-workbench");
      const { listPluginSettingsNavItems } = await import("@molis-ai/molis-work-app-workbench/testing");
      const entry = HOST_FRAMED_SURFACES.find(item => item.manifest.plugin_uuid === SHELF_PLUGIN_ID);
      assert.equal(entry, registration, "the shell consumes the platform part's original registration object");
      assert.equal(entry.manifest, parsed, "the catalog consumes the parsed Manifest");
      const nav = listPluginSettingsNavItems([SHELF_PLUGIN_ID]).find(item => item.section_id === SHELF_PLUGIN_ID);
      assert.ok(nav);
      assert.deepEqual(nav.address, ${declared} ? { query: "tab filter", hash: "#section" } : { query: "", hash: "" },
        "Manifest declaration reaches the real nav item");
      const { renderMolisWorkWeb } = await import("./tests/workbench-renderer-fixture.ts");
      const html = renderMolisWorkWeb({
        snapshot: { board: { project_id: "p1", title: "Settings", active_goal_id: null,
          created_at: "2026-10-31T00:00:00.000Z", updated_at: "2026-10-31T00:00:00.000Z" },
          cursor: 0, goals: [], relations: [], goal_tree_proposals: [] },
        project: { project_id: "p1", display_name: "Settings" }, projects: [{ project_id: "p1", display_name: "Settings" }],
        route_prefix: "/projects/p1", demo: false, active_goal_id: null, goals: [], archived_goals: [], trashed_goals: [], counts: {},
        input_bindings: [], policy_bindings: [], events: [], feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
        enabled_plugins: [SHELF_PLUGIN_ID],
      });
      const tags = html.match(/<[^>]*data-settings-section="[^"]+"[^>]*>/g) ?? [];
      const row = tags.find(tag => tag.includes('data-settings-section="' + SHELF_PLUGIN_ID + '"'));
      assert.ok(row, "the real workbench renders the Shelf settings row");
      if (${declared}) {
        assert.match(row, /data-settings-address-query="tab filter"/, "sections forwards query to the real row");
        assert.match(row, /data-settings-address-hash="#section"/, "sections forwards hash to the real row");
      } else assert.doesNotMatch(row, /data-settings-address-(?:query|hash)=/, "plain Manifest renders no address attributes");
      const rows = tags.map(tag => ({
        id: /data-settings-section="([^"]+)"/.exec(tag)[1],
        query: /data-settings-address-query="([^"]*)"/.exec(tag)?.[1],
        hash: /data-settings-address-hash="([^"]*)"/.exec(tag)?.[1],
      }));
      const { createSettingsAddressHarness } = await import("./tests/fixtures/settings-address.ts");
      const shell = createSettingsAddressHarness(rows);
      assert.equal(shell.open("/settings/${SHELF_PLUGIN_ID}?project=p1&tab=members&filter=active&evil=1#section"),
        ${declared} ? "/settings/${SHELF_PLUGIN_ID}?project=p1&tab=members&filter=active#section" : "/settings/${SHELF_PLUGIN_ID}?project=p1",
        "real rendered declarations govern the complete forwarded address");
      assert.equal(shell.open("/settings/${SHELF_PLUGIN_ID}?tab=members&evil=1#other"),
        ${declared} ? "/settings/${SHELF_PLUGIN_ID}?tab=members" : "/settings/${SHELF_PLUGIN_ID}", "undeclared query and hash are dropped");
    `], { cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 60_000, stdio: "pipe" });
  });
}

test("workbench settings directory and standalone settings list the same grouped categories", () => {
  const directory = renderSettingsDirectorySection(directoryPrimitives, []);
  assert.match(directory, /data-settings-section="appearance"/);
  assert.match(directory, /data-settings-section="runtimes"/);
  assert.doesNotMatch(directory, /data-settings-section="mcp"/);
  assert.doesNotMatch(directory, /data-settings-section="connectors"/);
  assert.doesNotMatch(directory, /data-settings-section="planning"/);
  assert.doesNotMatch(directory, /data-settings-section="diagnostics"/);
  assert.match(directory, new RegExp(`data-settings-section="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.doesNotMatch(directory, /data-settings-section="functions"/);
  const withGoals = renderSettingsDirectorySection(directoryPrimitives, [builtinPluginUuid("goals")]);
  const sectionOrder = [...withGoals.matchAll(/data-settings-section="([^"]+)"/g)].map((match) => match[1]);
  // One list for the cover and the independent page: what the person comes for most first, and what is for looking into problems last (decision 126 ④).
  assert.deepEqual(sectionOrder, ["models", "subscription", "notifications", "appearance", "assistant", "characters", "kit", "memory", "connections", "runtimes", "authorizations", "update", SHELF_PLUGIN_ID, "developer"]);
  assert.doesNotMatch(withGoals, /data-settings-cover/);
  assert.deepEqual([...withGoals.matchAll(/class="settings-directory-group"[^>]*>([^<]+)</g)].map((match) => match[1]), ["个人", "AI", "连接与权限", "本机", "插件", "平时用不到"]);
  assert.doesNotMatch(directory, /Gmail|Inbox/);
  const html = renderMolisWorkSettings({
    section: SHELF_PLUGIN_ID,
    settings_frame: {
      surface: { id: SHELF_PLUGIN_ID, title: "Shelf", pluginId: SHELF_PLUGIN_ID, hidden: false, settings: { routePrefix: "" },
        mount: { contribution_id: SHELF_SETTINGS_UI_CONTRIBUTION_ID, surface: "settings", target_slot_id: "workbench.settings" } },
      platform: { context: { projects: [], project: null, runtimes: [] }, data: { settings: shelfSettings() } },
    },
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
    shown_plugins: [],
  });
  assert.match(html, new RegExp(`data-settings-section="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(html, new RegExp(String.raw`href="\/settings\/${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(html, /data-shelf-settings/);
  assert.match(html, /屏幕边缘轮盘/);
  assert.doesNotMatch(settingsDocument(html), /Gmail|Inbox/);
  const appearance = renderMolisWorkSettings({
    section: "appearance",
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
    shown_plugins: [],
  });
  assert.match(appearance, new RegExp(String.raw`href="\/settings\/${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.doesNotMatch(appearance, /href="\/capabilities/, "every platform page lives under /settings");
  const standaloneOrder = [...appearance.matchAll(/href="\/settings\/([a-z0-9.~-]+)"/g)].map((match) => match[1]);
  assert.deepEqual(standaloneOrder, ["models", "subscription", "notifications", "appearance", "assistant", "characters", "kit", "memory", "connections", "runtimes", "authorizations", "update", SHELF_PLUGIN_ID, "developer"]);
  assert.doesNotMatch(appearance, /href="\/settings\/connectors"/);
  assert.match(appearance, /class="settings-document appearance-document"/);
  assert.doesNotMatch(appearance, new RegExp(String.raw`data-settings-panel="${SHELF_PLUGIN_ID.replace(".", "\\.")}"|name="drop_wheel_enabled"|class="shelf-settings-document"`));
});

test("外部 AI 工具 holds the MCP access part as a Host global section, not a Functions settings-page", () => {
  const html = renderMolisWorkSettings({
    section: "runtimes",
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  });
  assert.match(html, /data-settings-section="runtimes"/);
  assert.match(html, /data-mcp-settings/);
  // Every capability reaches a client as an action tool granted in 外部 AI 工具 › 让它们用 Molis Work; no per-tool switch list.
  assert.doesNotMatch(html, /data-mcp-group|data-mcp-tool=/);
  assert.doesNotMatch(html, /href="\/settings\/connectors"/);
  assert.doesNotMatch(html, /href="\/settings\/functions"/);
  assert.doesNotMatch(html, /data-settings-panel="functions"/);
  assert.doesNotMatch(settingsDocument(html), /data-connectors-settings|data-connector-token/);
});

test("Connectors settings page is a Host global section, not a plugin settings-page", () => {
  const html = renderMolisWorkSettings({
    section: "connectors",
    connectors: [{
      connector_id: "github",
      title: "GitHub",
      availability: "live",
      auth_kind: "oauth",
      group_id: "code",
      summary: "本机账号。Feed 拉未读通知，Functions 可勾已兑现动作。",
      outbound_note: "已兑现动作：查看当前 GitHub 账号（github.whoami）。判断只挑，不会自动调用。",
    }],
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  });
  assert.match(html, /data-settings-section="connectors"/);
  assert.match(html, /data-connectors-settings/);
  assert.doesNotMatch(html, /href="\/settings\/connectors"/);
  assert.match(settingsDocument(html), /data-web-search-settings/, "网页搜索 is one section of 服务连接");
  assert.doesNotMatch(settingsDocument(html), /data-mcp-settings|data-mcp-tool=/);
});

test("Shelf drop-wheel preference persists through the store and HTTP settings page", async (t) => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-plugin-settings-http-"));
  await new MolisWorkLocalHost({ homeDirectory, completeText: null }).close();
  const store = openTestShelfStore(homeDirectory);
  assert.equal(store.settings().drop_wheel_enabled, true);
  assert.equal((await saveShelfSettings(store, { drop_wheel_enabled: false })).drop_wheel_enabled, false);
  assert.equal(openTestShelfStore(homeDirectory).settings().drop_wheel_enabled, false);
  await saveShelfSettings(store, { drop_wheel_enabled: true });

  const token = "plugin-settings-http-token-012345678901";
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: token });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(homeDirectory, { recursive: true, force: true });
  });
  const headers = () => ({
    origin,
    "content-type": "application/json",
    "x-molis-work-control-token": token,
    "x-molis-work-idempotency-key": `shelf-settings-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });

  const missing = await fetch(`${origin}/settings/inbox`);
  assert.equal(missing.status, 404);
  const page = await (await fetch(`${origin}/settings/${SHELF_PLUGIN_ID}`)).text();
  const doc = framedSettingsDocument(page);
  assert.match(doc, /data-shelf-settings/);
  assert.match(doc, new RegExp(String.raw`data-settings-panel="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(page, new RegExp(String.raw`href="\/settings\/${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(doc, /name="drop_wheel_enabled"[^>]*checked/);
  assert.doesNotMatch(doc, /Gmail|Inbox/);

  const appearancePage = await (await fetch(`${origin}/settings/appearance`)).text();
  assert.match(appearancePage, new RegExp(String.raw`href="\/settings\/${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(appearancePage, /class="settings-document appearance-document"/);
  assert.doesNotMatch(appearancePage, new RegExp(String.raw`data-settings-panel="${SHELF_PLUGIN_ID.replace(".", "\\.")}"|name="drop_wheel_enabled"|class="shelf-settings-document"`));

  const read = await (await fetch(`${origin}/api/platform/shelf/settings`)).json() as { drop_wheel_enabled: boolean };
  assert.equal(read.drop_wheel_enabled, true);

  const postPref = async (operation: "read" | "write", body: unknown) => fetch(`${origin}/api/platform/shelf/preferences/${operation}`, {
    method: "POST", headers: headers(), body: JSON.stringify(body),
  });
  const wheel = "shelf.drop_wheel";
  const observed = await (await postPref("read", { keys: [wheel] })).json() as {values: {revision: string}[]};
  const write = { key: wheel, layer: "personal", expected_revision: observed.values[0]!.revision, change: { set: false }, request_id: "wheel-off" };
  const written = await postPref("write", write);
  assert.equal(written.status, 200);
  const saved = await written.json() as { values: { value: boolean }[]; previous?: { set?: boolean; inherit?: true } };
  assert.equal(saved.values[0]!.value, false);
  assert.deepEqual(saved.previous, { set: true });
  assert.deepEqual(await (await postPref("write", write)).json(), saved);
  assert.equal((await postPref("write", { ...write, change: { set: true } })).status, 409, "reusing request_id with a different payload still conflicts");
  // P1-06 / D6: a new save carrying a stale expected_revision succeeds LWW and returns previous for one-click undo.
  const staleWrite = await postPref("write", { ...write, request_id: "stale", change: { set: true } });
  assert.equal(staleWrite.status, 200);
  const overwritten = await staleWrite.json() as { values: { value: boolean }[]; previous?: { set?: boolean; inherit?: true } };
  assert.equal(overwritten.values[0]!.value, true);
  assert.deepEqual(overwritten.previous, { set: false });
  const undone = await postPref("write", { key: wheel, layer: "personal", request_id: "undo-stale", change: overwritten.previous! });
  assert.equal(undone.status, 200);
  assert.equal(((await undone.json()) as { values: { value: boolean }[] }).values[0]!.value, false);
  assert.equal(openTestShelfStore(homeDirectory).settings().drop_wheel_enabled, false);
  const reread = await (await fetch(`${origin}/api/platform/shelf/settings`)).json() as { drop_wheel_enabled: boolean };
  assert.equal(reread.drop_wheel_enabled, false);
  const after = await (await fetch(`${origin}/settings/${SHELF_PLUGIN_ID}`)).text();
  assert.doesNotMatch(framedSettingsDocument(after), /name="drop_wheel_enabled"[^>]*checked/);

  const remappedChord = { key_code: 14, carbon_modifiers: 6144 };
  const key = "shelf.hotkeys";
  const hotkeys = (await (await postPref("read", { keys: [key] })).json() as {values: {revision: string; value: ReturnType<typeof defaultShelfHotKeys>}[]}).values[0]!;
  const remap = (toggle: typeof remappedChord) => postPref("write", { key, layer: "personal", expected_revision: hotkeys.revision, request_id: crypto.randomUUID(),
    change: { set: { ...hotkeys.value, toggle } } });
  const bare = await remap({ key_code: 2, carbon_modifiers: 0 });
  assert.equal(bare.status, 400);
  const bareBody = await bare.json() as { error: string; code: string };
  assert.equal(bareBody.code, "shelf.invalid", "a value outside the setting's schema is refused by the setting's owner");
  assert.ok(!bareBody.error.includes("$.toggle"), "the schema path stays a diagnostic");
  assert.equal(openTestShelfStore(homeDirectory).settings().hotkeys.toggle.key_code, 2);
  const unknown = await remap({ key_code: 14, carbon_modifiers: 1 });
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json() as { code: string }).code, "shelf.invalid");
  assert.deepEqual(openTestShelfStore(homeDirectory).settings().hotkeys, hotkeys.value);
  const remapped = await remap(remappedChord);
  assert.equal(remapped.status, 200);
  const remappedBody = await remapped.json() as {values: {value: ReturnType<typeof defaultShelfHotKeys>}[]};
  assert.equal(openTestShelfStore(homeDirectory).settings().drop_wheel_enabled, false);
  assert.equal(remappedBody.values[0]!.value.toggle.key_code, 14);
  assert.equal(openTestShelfStore(homeDirectory).settings().hotkeys.toggle.key_code, 14);
  assert.equal(openTestShelfStore(homeDirectory).settings().hotkeys.capture.key_code, 13);
  const remappedPage = await (await fetch(`${origin}/settings/${SHELF_PLUGIN_ID}`)).text();
  const remappedDoc = framedSettingsDocument(remappedPage);
  assert.match(remappedDoc, /data-key-code="14"[^>]*>[^<]*<\/button>\s*<button[^>]*data-shelf-hotkey-reset>/);
  assert.doesNotMatch(remappedDoc, /data-key-code="14"[^>]*>[^<]*<\/button>\s*<button[^>]*data-shelf-hotkey-reset hidden/);
});

test("Shelf hotkey recording maps KeyboardEvent.code to Carbon and rejects bare global chords", () => {
  const chord = chordFromKeyboardEvent({
    code: "KeyD",
    ctrlKey: true,
    altKey: true,
    shiftKey: false,
    metaKey: false,
  });
  assert.deepEqual(chord, { key_code: 2, carbon_modifiers: 6144 });
  assert.equal(chordLabel(chord!), "⌃⌥D");
  assert.equal(chordLabel({ key_code: 14, carbon_modifiers: 6144 }), "⌃⌥E");
  assert.equal(
    chordLabel({ key_code: 2, carbon_modifiers: 4096 + 2048 + 512 + 256 }),
    "⌃⌥⇧⌘D",
  );
  assert.equal(
    chordFromKeyboardEvent({
      code: "ControlLeft",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    }),
    null,
  );
  const bare = chordFromKeyboardEvent({
    code: "KeyD",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  });
  assert.deepEqual(bare, { key_code: 2, carbon_modifiers: 0 });
  const emptyWrite = parseSettingsWriteBody({});
  assert.ok("error" in emptyWrite);
  assert.deepEqual([emptyWrite.error.code, emptyWrite.error.text_key], ["shelf.invalid", "shelf.error.settings-empty"]);
  const bareWrite = parseSettingsWriteBody({ hotkeys: { toggle: { key_code: 2, carbon_modifiers: 0 } } });
  assert.ok("error" in bareWrite);
  assert.deepEqual([bareWrite.error.code, bareWrite.error.text_key], ["shelf.invalid", "shelf.settings-ui.global-shortcut-guide"]);
  const parsed = parseSettingsWriteBody({ hotkeys: { toggle: { key_code: 14, carbon_modifiers: 6144 } } });
  assert.equal("ok" in parsed ? parsed.ok.hotkeys?.toggle?.key_code : null, 14);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /molisShelfSettingsBridge/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /shelf\.settings\.hotkey-recording/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /shelf\.settings\.hotkey-occupied/);
  assert.doesNotMatch(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-settings-tab/);
  const remapped = renderShelfSettings({
    settings: shelfSettings({
      hotkeys: {
        ...defaultShelfHotKeys(),
        toggle: { key_code: 14, carbon_modifiers: 6144 },
      },
    }),
    primitives,
  });
  assert.match(remapped, /⌃⌥E/);
  assert.match(remapped, /data-key-code="14"[^>]*>[^<]*<\/button>\s*<button[^>]*data-shelf-hotkey-reset>/);
  assert.doesNotMatch(remapped, /data-key-code="14"[^>]*>[^<]*<\/button>\s*<button[^>]*data-shelf-hotkey-reset hidden/);
});

test("Shelf store keeps the wheel when only a hotkey is patched and repairs a bare chord", async () => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-plugin-settings-hotkeys-"));
  try {
    const store = openTestShelfStore(homeDirectory);
    await saveShelfSettings(store, { drop_wheel_enabled: false });
    const saved = await saveShelfSettings(store, {
      hotkeys: { toggle: { key_code: 14, carbon_modifiers: 6144 } },
    });
    assert.equal(saved.drop_wheel_enabled, false);
    assert.equal(saved.hotkeys.toggle.key_code, 14);
    assert.equal(saved.hotkeys.capture.key_code, 13);
    const repaired = await saveShelfSettings(store, {
      hotkeys: { toggle: { key_code: 2, carbon_modifiers: 0 } },
    });
    assert.equal(repaired.hotkeys.toggle.key_code, 2);
    assert.equal(repaired.hotkeys.toggle.carbon_modifiers, 6144);
  } finally {
    await rm(homeDirectory, { recursive: true, force: true });
  }
});

function homeScopedSettingsBundle(pluginId: string, initialValue = "Personal Hello") {
  const key = "greeting";
  const example = { values: [{ key, value: initialValue, state: "ok", source: "personal", revision: "1", layers: { personal: initialValue } }] };
  const settings = defineSettingsActions({
    scope: "home",
    read: { capability_id: "homeext.settings.read", title: "Read personal setting", description: "Read the personal greeting", permissions: ["storage:private"] },
    write: { capability_id: "homeext.settings.write", title: "Write personal setting", description: "Save the personal greeting", permissions: ["storage:private"], effect: "local_write" },
  });
  return codeBundle(packageAuthor("home-settings"), (files, manifest) => {
    files["locales/en.json"] = JSON.stringify({ format_version: 1, owner: pluginId, locale: "en", messages: { "homeext.title": "Personal Greeting" } });
    files[PLUGIN_PACKAGE_FILES.entry] = PACKAGE_CODE.replace("return { views: [], actions: [", `const initial = ${JSON.stringify(example)};
    const get = () => JSON.parse(storage.get("home-setting") ?? JSON.stringify(initial));
    return { views: [], actions: [
      { capability_id: "homeext.settings.read", version: 1, handle: () => get() },
      { capability_id: "homeext.settings.write", version: 1, handle: (_caller, input) => {
        const state = get(), row = state.values[0];
        if (input.expected_revision !== row.revision || input.key !== row.key) throw Error("stale setting");
        row.value = input.change.set; row.layers.personal = row.value; row.revision = String(Number(row.revision) + 1);
        storage.set("home-setting", JSON.stringify(state)); return state;
      } },`);
    Object.assign(manifest, {
      name: "Home Ext",
      actions: [...(manifest.actions ?? []), settings.read, settings.write],
      ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: "homeext" } },
      settings_entries: {
        entries: [{ key, title: { key: "homeext.title" }, layers: ["personal"], schema: { type: "string", maxLength: 80 } }],
        read: { capability_id: settings.read.capability_id },
        write: { capability_id: settings.write.capability_id },
      },
    });
  }, { pluginId, scope: "home" });
}

test("P1-09: running runtime.scope=home external plugin settings_entries appear in settings directory, open without disabled fallback, and persist via POST without project_id", sandboxTimeout, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Home Settings Project");
  const other = await f.project("Second Project");
  const pluginId = "77c64d8f-1d5a-4d1c-9a0b-515bc1b2e401";
  const client = f.host.actionClient(project.reference);
  const caller = sandboxPerson(project.project_id);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: homeScopedSettingsBundle(pluginId) }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  // 1. Discovered in global settings directory without ?project=, with ?project=, and in another project's workbench sidebar.
  const globalNav = await (await f.request("/settings/appearance")).text();
  assert.ok(globalNav.includes(`/settings/${pluginId}~home~${pluginId}`), "global /settings/appearance lists home-scoped external settings_entries");
  const projectNav = await (await f.request(`/settings/appearance?project=${encodeURIComponent(project.project_id)}`)).text();
  assert.ok(projectNav.includes(`/settings/${pluginId}~home~${pluginId}`), "project-scoped /settings/appearance lists home-scoped external settings_entries");
  const workbenchHtml = await (await f.request(`/projects/${encodeURIComponent(other.project_id)}/`)).text();
  assert.match(workbenchHtml, new RegExp(`data-settings-section="${pluginId}~home~${pluginId}"`, "u"), "workbench sidebar lists home-scoped external settings_entries across projects");
  assert.match(workbenchHtml, new RegExp(`data-settings-section="${pluginId}~home~${pluginId}"[^>]*data-settings-generation="[^"]+"`, "u"), "workbench settings nav row carries installation generation");
  assert.match(workbenchHtml, new RegExp(`data-settings-section="${pluginId}~home~${pluginId}"[^>]*data-settings-digest="[^"]+"`, "u"), "workbench settings nav row carries manifest digest");

  // 2. Opens cleanly without ?project= (not misclassified as disabled/unavailable).
  const pageRes = await f.request(`/settings/${pluginId}`);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.doesNotMatch(pageHtml, /data-settings-plugin-status=/u, "running home-scoped plugin must not fall back to inactive/disabled card");
  const { identity, form } = settingsEditor(pageHtml);
  assert.equal(form.rows[0]?.field?.value, "Personal Hello");
  assert.equal(identity.scope, "home");

  // 3. Writes via POST /api/settings/plugin-entries/write WITHOUT project_id and persists across subsequent GET.
  const writeRes = await f.request("/api/settings/plugin-entries/write", {
    method: "POST",
    body: {
      ...identity,
      plugin_id: pluginId,
      key: "greeting",
      layer: "personal",
      change: { set: "Saved Without Project" },
      expected_revision: "1",
      request_id: "home-settings-write-1",
    },
  });
  assert.equal(writeRes.status, 200, await writeRes.clone().text());
  const writeBody = await writeRes.json() as { values: Array<{ key: string; value: unknown; revision: string }> };
  assert.equal(writeBody.values[0]?.value, "Saved Without Project");

  const rereadHtml = await (await f.request(`/settings/${pluginId}~home~${pluginId}`)).text();
  assert.equal(settingsEditor(rereadHtml).form.rows[0]?.field?.value, "Saved Without Project", "persisted home setting on reopen");
});

const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
const modelPage = "<section data-model-settings></section>";
const subscriptionPage = "<section data-subscription-settings></section>";

test("settings prepares each module before HTML resolves and notifies the same root once per visit", async () => {
  const models = Promise.withResolvers<string>(), subscription = Promise.withResolvers<string>();
  const shell = createSettingsAddressHarness([], {
    read: path => path.startsWith("/settings/models") ? models.promise : subscription.promise,
  });
  const first = shell.loadSection("models");
  await nextTurn();
  assert.deepEqual(shell.requests, ["/settings/models?project=p1&embed=1"]);
  assert.deepEqual(shell.downloads, ["/assets/molis-work-settings-models.js"]);
  assert.equal(shell.bindings.length, 0);
  models.resolve(modelPage);
  await first;
  const model = shell.mounts[0]!;
  assert.equal(model.dataset.settingsSource, "/settings/models?project=p1");

  assert.equal(shell.open("/settings/subscription?embed=0&extra=x", "link"), "/settings/subscription");
  await nextTurn();
  assert.deepEqual(shell.requests, ["/settings/models?project=p1&embed=1", "/settings/subscription?embed=1"]);
  assert.equal(shell.downloads[1], "/assets/molis-work-settings-subscription.js");
  assert.equal(shell.bindings.length, 1);
  subscription.resolve(subscriptionPage);
  await nextTurn();
  const sub = shell.mounts[1]!;
  assert.equal(sub.dataset.settingsAddress, "/settings/subscription");
  assert.equal(sub.dataset.settingsSearch, "");
  assert.equal(model.isConnected, false);
  assert.equal(shell.open("/settings/models?embed=1&unknown=x#ignored"), "/settings/models");
  assert.equal(model.dataset.settingsSource, "/settings/models");
  assert.equal(model.isConnected, true);
  await shell.loadSection("subscription");
  assert.equal(shell.opened.at(-1), "settings subscription");
  assert.equal(sub.dataset.settingsAddress, undefined);
  assert.equal(shell.open("/settings/models?project=p1"), "/settings/models?project=p1");
  assert.equal(shell.open("/settings/subscription"), "/settings/subscription");
  assert.equal(shell.requests.length, 2);
  assert.equal(shell.downloads.length, 2);
  assert.equal(shell.mounts.length, 6);
  for (const [i, node] of shell.mounts.entries()) {
    assert.equal(node, i % 2 ? sub : model);
    assert.equal(node, shell.bindings[i]);
  }
});

test("a plugin project picker and the current project form never reuse each other's panel", async () => {
  const plugins = createIsolatedPluginHarness({
    plugins: [{ id: "picker", actions: [], invoke: () => assert.fail("navigation needs no plugin action") }],
  });
  const shell = createSettingsAddressHarness(plugins.mountedPluginIds.map(id => ({ id, pluginPage: true })), {
    read: async () => "<section></section>",
  });
  await shell.loadSection("picker");
  assert.equal(shell.open("/settings/picker"), "/settings/picker");
  await nextTurn();
  assert.equal(shell.requests.length, 2);
  assert.equal(shell.bindings.at(-1)!.dataset.settingsSource, "/settings/picker");
  await shell.loadSection("picker");
  assert.equal(shell.requests.length, 3);
  assert.equal(shell.bindings.at(-1)!.dataset.settingsSource, "/settings/picker?project=p1");
  assert.equal(shell.open("/settings/picker?project=p1"), "/settings/picker?project=p1");
  assert.equal(shell.requests.length, 3);
});

test("settings reuses the direct page after reread and isolates nested, project and fragment destinations", async () => {
  const plugins = createIsolatedPluginHarness({
    plugins: [{ id: "plain", actions: [], invoke: () => assert.fail("navigation needs no plugin action") }],
  });
  const shell = createSettingsAddressHarness(plugins.mountedPluginIds, { read: async () => "<section></section>" });
  assert.equal(shell.open("https://elsewhere.invalid/settings/plain"), null);
  await shell.loadSection("plain");
  assert.equal(shell.open("/settings/plain?tab=ignored&embed=1#other"), "/settings/plain");
  assert.equal(shell.requests.length, 1);
  assert.equal(shell.bindings[0], shell.bindings[1]);

  await shell.loadSection("connections");
  const count = shell.requests.length;
  for (const retired of ["/settings/connectors", "/settings/functions"]) {
    assert.equal(shell.open(retired), null);
    assert.equal(shell.open(retired, "link"), null);
  }
  assert.equal(shell.open("/settings/connections"), "/settings/connections");
  assert.equal(shell.requests.length, count, "a direct link reuses the connections page");
  await shell.reread(shell.bindings.at(-1)!);
  assert.equal(shell.open("/settings/connections"), "/settings/connections");
  await nextTurn();
  assert.equal(shell.requests.length, count + 1, "only the requested reread fetches a new page");
  assert.equal(shell.open("/settings/models?project=p1"), "/settings/models?project=p1");
  assert.equal(shell.requests.at(-1), "/settings/models?project=p1&embed=1");
  assert.equal(shell.open("/settings/connections?setup=grant"), "/settings/connections?setup=grant");
  await nextTurn();

  for (const [section, address] of [
    ["models", "/settings/models?project=p2"],
    ["models", "/settings/models?project=p1&project=p2"],
    ["models", "/settings/models?template=balanced&new=1"],
    ["models", "/settings/models?provider=other"],
    ["models", "/settings/models/detail"],
    ["assistant", "/settings/assistant#contributions"],
    ["developer", "/settings/diagnostics?call=123#agent-diagnostics"],
  ] as const) {
    await shell.loadSection(section);
    const before: number = shell.requests.length;
    assert.equal(shell.open(address), address);
    await nextTurn();
    assert.equal(shell.requests.length, before + 1, address);
    assert.equal(shell.bindings.at(-1)!.dataset.settingsSource, address);
    await shell.loadSection(section);
    assert.equal(shell.requests.length, before + 2, "a deep link cannot supply the default panel");
  }
});

test("embedded rereads preserve deep link, hash and project without leaking layout into navigation", async () => {
  const shell = createSettingsAddressHarness([], { read: async () => "<section></section>" });
  const address = "/settings/diagnostics?project=p2&call=c-1#agent-diagnostics";
  assert.equal(shell.open(address), address);
  await nextTurn();
  await shell.reread(shell.bindings[0]!);
  const network = "/settings/diagnostics?project=p2&call=c-1&embed=1#agent-diagnostics";
  assert.deepEqual(shell.requests, [network, network]);
  const { settingsSource, settingsAddress, settingsSearch, settingsHash } = shell.bindings[1]!.dataset;
  assert.deepEqual([settingsSource, settingsAddress, settingsSearch, settingsHash],
    [address, address, "?project=p2&call=c-1", "#agent-diagnostics"]);
  await shell.loadProjectSection("general");
  await shell.loadProjectSection("guidance", "/projects/p1/settings/guidance?embed=0&draft_ref=d&embed=1");
  assert.deepEqual(shell.requests.slice(-2), [
    "/projects/p1/settings?embed=1", "/projects/p1/settings/guidance?embed=1&draft_ref=d",
  ]);
});

test("a diagnostic service reread preserves the open form, its query and its scope even on read failure", async () => {
  const address = "/settings/diagnostics?project=p2&call=old";
  let response = "stopped";
  const shell = createSettingsAddressHarness([], {
    read: async () => {
      if (!response) throw new Error("offline");
      return response;
    },
  });
  assert.equal(shell.open(address), address);
  await nextTurn();
  const page = shell.bindings[0]!;

  response = "running";
  const results: string[] = [];
  await shell.reread(page, fresh => results.push(fresh.html));
  response = "";
  await assert.rejects(shell.reread(page, fresh => results.push(fresh.html)), /offline/u);
  assert.deepEqual(results, ["running"]);
  assert.equal(page.isConnected, true);
  assert.equal(shell.bindings[0], page);
  assert.equal(shell.bindings.length, 1);
  assert.deepEqual(shell.requests, Array(3).fill(address + "&embed=1"));
});

test("HTML-detected subscription waits for its code and a stale reread failure cannot reopen the previous page", async () => {
  const ready = Promise.withResolvers<void>(), late = Promise.withResolvers<string>();
  let reads = 0;
  const shell = createSettingsAddressHarness([], {
    read: async () => ++reads === 1 ? subscriptionPage : reads === 2 ? late.promise : modelPage,
    subscriptionReady: ready.promise,
  });
  const first = shell.loadSection("assistant");
  await nextTurn();
  assert.deepEqual(shell.downloads, ["/assets/molis-work-settings-subscription.js"]);
  assert.equal(shell.bindings.length, 0);
  ready.resolve();
  await first;
  const reread = shell.reread(shell.bindings[0]!);
  await shell.loadSection("models");
  late.reject(new Error("offline"));
  await reread;
  assert.equal(reads, 3);
  assert.equal(shell.bindings.at(-1)!.dataset.settingsPanel, "models");
});

test("failed preparation retries the module and HTML, ignoring late HTML from the failed attempt", async () => {
  const late = Promise.withResolvers<string>();
  let attempts = 0;
  const shell = createSettingsAddressHarness([], {
    read: () => attempts ? Promise.resolve(subscriptionPage) : late.promise,
    download() { if (++attempts === 1) throw new Error("offline"); },
  });
  await shell.loadSection("subscription", "/settings/subscription");
  assert.equal(shell.bindings.length, 0);
  shell.retry();
  await nextTurn();
  late.resolve(subscriptionPage);
  await nextTurn();
  assert.equal(attempts, 2);
  assert.deepEqual(shell.requests, ["/settings/subscription?embed=1", "/settings/subscription?embed=1"]);
  assert.equal(shell.mounts.length, 1);
  assert.equal(shell.bindings[0], shell.mounts[0]);
});

test("settings ignores a superseded response, retries a failed read and rechecks language before binding", async () => {
  const late = Promise.withResolvers<string>(), first = Promise.withResolvers<string>();
  let reads = 0;
  const shell = createSettingsAddressHarness([], {
    read: async path => {
      if (path.startsWith("/settings/models")) return late.promise;
      if (++reads === 1) throw new Error("offline");
      return reads === 2 ? first.promise : subscriptionPage;
    },
  });
  const old = shell.loadSection("models");
  await shell.loadSection("subscription");
  shell.retry();
  shell.language.uiLanguageTag = "ja";
  first.resolve("<section>obsolete</section>");
  await nextTurn();
  late.resolve(modelPage);
  await old;
  assert.equal(reads, 3);
  assert.equal(shell.mounts.length, 1);
  assert.equal(shell.bindings[0]!.html, subscriptionPage);
  assert.equal(shell.downloads.length, 2);
});

test("P2-10: settings nav rows stamp generation/digest and patchRows invalidates cached settings panel on in-place upgrade", async () => {
  const sectionId = "9d49d27c-0ef7-4926-9d31-65bf24851990~project~9d49d27c-0ef7-4926-9d31-65bf24851990";
  const pluginId = "9d49d27c-0ef7-4926-9d31-65bf24851990";
  const rendered = renderSettingsDirectorySection(directoryPrimitives, [], [
    { kind: "entries", section_id: sectionId, plugin_id: pluginId, label: "Ext · v1", installation_generation: "1", manifest_digest: "digest-v1" },
  ]);
  const tag = rendered.match(new RegExp(`<button[^>]*data-settings-section="${sectionId}"[^>]*>`, "u"))?.[0];
  assert.ok(tag, "dynamic settings nav row rendered");
  assert.match(tag, /data-settings-generation="1"/u);
  assert.match(tag, /data-settings-digest="digest-v1"/u);

  const toCamel = (name: string) => name.slice(5).replace(/-([a-z])/gu, (_, ch: string) => ch.toUpperCase());
  const toAttr = (prop: string) => "data-" + prop.replace(/[A-Z]/gu, ch => "-" + ch.toLowerCase());

  class MockElement {
    tagName: string;
    ownerDocument: unknown = null;
    parentElement: MockElement | null = null;
    hidden = false;
    scrollTop = 0;
    scrollLeft = 0;
    private attrsMap = new Map<string, string>();
    children: MockElement[] = [];
    private text = "";
    dataset: Record<string, string>;
    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
      this.dataset = new Proxy({} as Record<string, string>, {
        get: (_, prop) => (typeof prop === "string" ? this.attrsMap.get(toAttr(prop)) : undefined),
        set: (_, prop, value) => {
          if (typeof prop === "string") this.attrsMap.set(toAttr(prop), String(value));
          return true;
        },
        deleteProperty: (_, prop) => {
          if (typeof prop === "string") this.attrsMap.delete(toAttr(prop));
          return true;
        },
        ownKeys: () => [...this.attrsMap.keys()].filter(k => k.startsWith("data-")).map(toCamel),
        getOwnPropertyDescriptor: (_, prop) => (typeof prop === "string" && this.attrsMap.has(toAttr(prop))
          ? { configurable: true, enumerable: true, value: this.attrsMap.get(toAttr(prop)) } : undefined),
      });
    }
    get attributes() {
      return [...this.attrsMap.entries()].map(([name, value]) => ({ name, value }));
    }
    get className() { return this.attrsMap.get("class") ?? ""; }
    set className(value: string) { this.attrsMap.set("class", value); }
    get classList() {
      const list = () => new Set((this.attrsMap.get("class") ?? "").split(/\s+/u).filter(Boolean));
      const write = (set: Set<string>) => { this.attrsMap.set("class", [...set].join(" ")); };
      return {
        [Symbol.iterator]: () => list()[Symbol.iterator](),
        contains: (name: string) => list().has(name),
        add: (...names: string[]) => { const s = list(); names.forEach(n => s.add(n)); write(s); },
        remove: (...names: string[]) => { const s = list(); names.forEach(n => s.delete(n)); write(s); },
        toggle: (name: string, force?: boolean) => { const s = list(); const on = force ?? !s.has(name); if (on) s.add(name); else s.delete(name); write(s); return on; },
      };
    }
    get textContent(): string {
      return this.children.length ? this.children.map(child => child.textContent).join("") : this.text;
    }
    set textContent(value: string) { this.children = []; this.text = value; }
    get childNodes() { return [...this.children]; }
    get isConnected() { return this.parentElement !== null; }
    hasAttribute(name: string) { return this.attrsMap.has(name); }
    getAttribute(name: string) { return this.attrsMap.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrsMap.set(name, String(value)); }
    removeAttribute(name: string) { this.attrsMap.delete(name); }
    append(...nodes: MockElement[]) {
      for (const node of nodes) {
        node.remove();
        node.parentElement = this;
        this.children.push(node);
      }
    }
    replaceChildren(...nodes: MockElement[]) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this.text = "";
      this.append(...nodes);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    before(node: MockElement) {
      if (!this.parentElement) return;
      node.remove();
      const idx = this.parentElement.children.indexOf(this);
      node.parentElement = this.parentElement;
      this.parentElement.children.splice(idx, 0, node);
    }
    after(node: MockElement) {
      if (!this.parentElement) return;
      node.remove();
      const idx = this.parentElement.children.indexOf(this);
      node.parentElement = this.parentElement;
      this.parentElement.children.splice(idx + 1, 0, node);
    }
    cloneNode(deep = false): MockElement {
      const copy = new MockElement(this.tagName);
      for (const [k, v] of this.attrsMap) copy.attrsMap.set(k, v);
      copy.text = this.text;
      if (deep) copy.append(...this.children.map(child => child.cloneNode(true)));
      return copy;
    }
    matches(selector: string): boolean {
      if (selector === "[data-settings-section]") return this.hasAttribute("data-settings-section");
      if (selector === "[data-settings-panel]") return this.hasAttribute("data-settings-panel");
      if (selector === ".settings-content") return this.classList.contains("settings-content");
      return false;
    }
    querySelector(selector: string): MockElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    querySelectorAll(selector: string): MockElement[] {
      const out: MockElement[] = [];
      const visit = (node: MockElement) => {
        for (const child of node.children) {
          if (
            (selector === "[data-settings-section]" && child.hasAttribute("data-settings-section"))
            || (selector === ".mw-dir-row__headline strong" && child.tagName === "STRONG")
            || (selector === "[data-settings-directory-nav]" && child.hasAttribute("data-settings-directory-nav"))
            || (selector === "[data-settings-stage-body]" && child.hasAttribute("data-settings-stage-body"))
            || (selector === ".settings-content" && child.classList.contains("settings-content"))
            || (selector === "[data-settings-panel='appearance']" && child.dataset.settingsPanel === "appearance")
          ) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    }
    addEventListener() {}
    closest() { return null; }
    contains(target: unknown) { return target === this; }
  }

  const makeRow = (id: string, title: string, generation?: string, digest?: string) => {
    const row = new MockElement("button");
    row.className = "mw-dir-row directory-list-row";
    row.setAttribute("title", title);
    row.dataset.settingsSection = id;
    if (generation) row.dataset.settingsGeneration = generation;
    if (digest) row.dataset.settingsDigest = digest;
    const strong = new MockElement("strong");
    strong.textContent = title;
    row.append(strong);
    return row;
  };

  const navRoot = new MockElement("div");
  navRoot.dataset.directoryPanel = "settings";
  const nav = new MockElement("div");
  nav.setAttribute("data-settings-directory-nav", "");
  const appearanceRow = makeRow("appearance", "外观");
  const pluginRow = makeRow(sectionId, "Ext · v1", "1", "digest-v1");
  nav.append(appearanceRow, pluginRow);
  navRoot.append(nav);

  const bodyRoot = new MockElement("section");
  bodyRoot.dataset.workSurface = "settings";
  const body = new MockElement("div");
  body.setAttribute("data-settings-stage-body", "");
  const preset = new MockElement("section");
  preset.dataset.settingsPanel = "appearance";
  body.append(preset);
  bodyRoot.append(body);

  const docBody = new MockElement("body");
  docBody.dataset.projectId = "p1";
  docBody.dataset.projectPluginRevision = "rev-1";
  docBody.append(navRoot, bodyRoot);

  let serverVersion = 1;
  let nextShellRows = [makeRow("appearance", "外观"), makeRow(sectionId, "Ext · v1", "1", "digest-v1")];
  const fetchedPaths: string[] = [];
  const leftSections: string[] = [];
  let activeCover: string | null = "settings";

  const readers = new Set<{ frame: (event: { seq: number; kind: string; partition_id: string | null }) => void }>();
  const streamKey = JSON.stringify(["molis-work-events", undefined, "/api/events"]);
  const streams = new Map([[streamKey, { readers, rendered: new Set(), catchUp() {}, start() {}, stop() {}, reconnect() {} }]]);

  const doc = {
    body: docBody,
    documentElement: { dataset: { uiLanguageTag: "zh" } },
    querySelector: (selector: string) => {
      if (selector === "[data-directory-panel=settings]") return navRoot;
      if (selector === "[data-work-surface=settings]") return bodyRoot;
      if (selector === 'meta[name="molis-work-event-cursor"]') return { content: "00000000-0000-0000-0000-000000000001:1" };
      return null;
    },
    querySelectorAll: (selector: string) => {
      if (selector === '[data-directory-panel="settings"] [data-settings-section]' || selector === "[data-directory-panel=settings] [data-settings-section]") {
        return nav.querySelectorAll("[data-settings-section]");
      }
      return [];
    },
    createElement: (tag: string) => { const el = new MockElement(tag); el.ownerDocument = doc; return el; },
    adoptNode: (node: MockElement) => { node.ownerDocument = doc; return node; },
    importNode: (node: MockElement, deep: boolean) => { const copy = node.cloneNode(deep); copy.ownerDocument = doc; return copy; },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };

  class MockDOMParser {
    parseFromString(html: string) {
      if (html === "__SHELL__") {
        return {
          body: docBody,
          querySelector: () => null,
          querySelectorAll: (selector: string) => selector === '[data-directory-panel="settings"] [data-settings-section]' ? nextShellRows : [],
        };
      }
      const wrapper = new MockElement("div");
      wrapper.className = "settings-content";
      const section = new MockElement("section");
      section.dataset.renderedVersion = html;
      wrapper.append(section);
      return {
        body: wrapper,
        createElement: (tag: string) => new MockElement(tag),
        querySelector: (selector: string) => selector === ".settings-content" ? wrapper : null,
      };
    }
  }

  const ctx: Record<string, unknown> = {
    document: doc,
    window: { molisShellStreams: streams, addEventListener() {}, removeEventListener() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CustomEvent: class { constructor(public type: string, public detail?: unknown) {} },
    DOMParser: MockDOMParser,
    URL,
    URLSearchParams,
    location: { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/projects/p1/", search: "" },
    navigator: { platform: "MacIntel" },
    CSS: { escape: (text: string) => text },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => {},
    setTimeout,
    t: { text: pageText("zh") },
    molisWorkBindSettingsPage: () => {},
    molisWorkRequest: async (path: string) => {
      if (path === "/") return "__SHELL__";
      fetchedPaths.push(path);
      return `v${serverVersion}`;
    },
  };
  ctx.globalThis = ctx;

  const settingsDirectory = runInNewContext(`(${SETTINGS_DIRECTORY_FACTORY_SCRIPT})(host)`, {
    ...ctx,
    host: {
      translate: (key: string) => key,
      projectId: "p1",
      coverKind: () => activeCover,
      setDirectory: () => {},
      setExclusive: () => {},
      hideDirectory: () => {},
      registerCover: () => {},
      noteCover: () => {},
    },
  }) as { loadSection(section: string): Promise<void>; leave(section: string): void; getActive(): string };

  runInNewContext(`(${PLUGIN_MEMBERSHIP_FACTORY_SCRIPT})(host)`, {
    ...ctx,
    host: {
      projectId: "p1",
      route: (path: string) => path,
      translate: (key: string) => key,
      leaveSettingsSection: (section: string) => {
        leftSections.push(section);
        settingsDirectory.leave(section);
      },
    },
  });

  const sseFrame = [...readers][0]?.frame;
  assert.ok(sseFrame, "membership script subscribed to shell SSE events");

  // Open v1 and confirm caching works before upgrade.
  await settingsDirectory.loadSection(sectionId);
  assert.equal(fetchedPaths.length, 1);
  assert.equal(body.children[0]?.dataset.renderedVersion, "v1");
  await settingsDirectory.loadSection(sectionId);
  assert.equal(fetchedPaths.length, 1, "unchanged generation/digest stays cached");

  // In-place upgrade to v2 while section is open: nav row updates in place, cache is evicted, and open panel reloads v2.
  serverVersion = 2;
  nextShellRows = [makeRow("appearance", "外观"), makeRow(sectionId, "Ext · v2", "2", "digest-v2")];
  sseFrame!({ seq: 2, kind: "directory", partition_id: "p1" });
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.deepEqual(leftSections, [sectionId], "patchRows notified leaveSettingsSection on stamp/title change");
  assert.equal(pluginRow.dataset.settingsGeneration, "2");
  assert.equal(pluginRow.dataset.settingsDigest, "digest-v2");
  assert.equal(pluginRow.textContent, "Ext · v2");
  assert.equal(pluginRow.classList.contains("is-selected"), true, "live selection class preserved on in-place nav update");
  assert.equal(pluginRow.getAttribute("aria-current"), "page");
  assert.equal(fetchedPaths.length, 2, "currently open settings section immediately reloaded fresh v2 HTML");
  assert.equal(body.children[0]?.dataset.renderedVersion, "v2");

  // In-place upgrade to v3 while drawer is closed: cache drops without eager fetch, and next open loads fresh v3.
  activeCover = null;
  serverVersion = 3;
  nextShellRows = [makeRow("appearance", "外观"), makeRow(sectionId, "Ext · v3", "3", "digest-v3")];
  sseFrame!({ seq: 3, kind: "directory", partition_id: "p1" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(leftSections, [sectionId, sectionId]);
  assert.equal(fetchedPaths.length, 2, "closed settings drawer does not fetch eagerly while closed");
  activeCover = "settings";
  await settingsDirectory.loadSection(sectionId);
  assert.equal(fetchedPaths.length, 3, "reopening after in-place upgrade fetches fresh v3 HTML instead of serving stale v2 cache");
  assert.equal(body.children[0]?.dataset.renderedVersion, "v3");
});

test("P2-13: settings plugin-entries refusal (L549) and ambiguous settings slug (L605) return structured error codes localized across zh/en/ja", sandboxTimeout, async t => {
  const webSessions = new WebSessions("p2-13-settings-errors");
  t.after(() => webSessions.close());
  const f = await serveHomeRuntime(t, {}, { webSessions });
  const project = await f.project("Settings Errors");
  const pluginId = "6e30a452-24f4-4c60-b01f-5bc16301b980";
  const viewOne = `${pluginId}.general`;
  const viewTwo = `${pluginId}.advanced`;
  const bundle = codeBundle(packageAuthor("multi-settings"), (files, manifest) => {
    manifest.ui = {
      ...manifest.ui,
      contributions: [viewOne, viewTwo],
      views: [
        { view_id: "general", slot: "settings", title: "General Settings" },
        { view_id: "advanced", slot: "settings", title: "Advanced Settings" },
      ],
    };
    const viewsCode = [
      { contribution_id: viewOne, kind: "settings-page", label: "General Settings", surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }], slots: [] },
      { contribution_id: viewTwo, kind: "settings-page", label: "Advanced Settings", surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }], slots: [] },
    ];
    files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!.replace(
      "views: []",
      `views: [${viewsCode.map(descriptor => `{ descriptor: ${JSON.stringify(descriptor)} }`).join(", ")}]`,
    );
  }, { pluginId, name: "Multi Settings" });

  const client = f.host.actionClient(project.reference);
  const caller = sandboxPerson(project.project_id);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  const pageGrantRes = await f.request(`/projects/${encodeURIComponent(project.project_id)}/api/host/plugin-pages`, {
    method: "POST",
    body: {
      plugin_id: pluginId,
      mount: { contribution_id: viewOne, surface: "settings", target_slot_id: "workbench.settings" },
    },
  });
  assert.equal(pageGrantRes.status, 200, await pageGrantRes.clone().text());
  const { page_id } = await pageGrantRes.json() as { page_id: string };

  for (const locale of ["zh", "en", "ja"] as const) {
    const { messages } = JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> };
    const headers = { cookie: `molis_work_locale=${locale}` };

    // HTTP transport boundary: plugin page attempting to write plugin settings entries receives structured actions.forbidden (403) with no Chinese leak in en/ja.
    const writeRefusal = await f.request("/api/settings/plugin-entries/write", {
      method: "POST",
      headers: { ...headers, "x-molis-plugin-page": page_id },
      body: { plugin_id: pluginId, project_id: project.project_id, scope: "project", key: "k", layer: "project", change: { set: "x" }, expected_revision: "1", request_id: `refuse-${locale}` },
    });
    assert.equal(writeRefusal.status, 403);
    const writeBody = await writeRefusal.json() as { code?: string; error?: string; text_key?: string };
    assert.equal(writeBody.code, "actions.forbidden", `${locale}: plugin-page transport refusal returns structured error code`);
    assert.equal(writeBody.text_key, "workbench.plugin-page.error.access", `${locale}: the refusal names the plugin page's own words`);
    assert.equal(writeBody.error, messages["workbench.plugin-page.error.access"], `${locale}: transport refusal localized from dictionary`);

    // L549 defense-in-depth route guard: a request already bound as a plugin page reaches refuseLocalWebRequest -> 403 host.request_refused localized across zh/en/ja.
    const req = new IncomingMessage(new Socket());
    req.method = "POST";
    req.url = "/api/settings/plugin-entries/write";
    req.headers = { host: "127.0.0.1", "x-molis-work-control-token": f.token, "x-molis-plugin-page": page_id };
    webSessions.bind(req, f.token);
    const chunks: Buffer[] = [];
    let status = 0;
    const res = new ServerResponse(req);
    res.writeHead = ((code: number) => { status = code; return res; }) as ServerResponse["writeHead"];
    res.end = ((chunk?: string | Buffer) => {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      res.emit("finish");
      return res;
    }) as ServerResponse["end"];
    const release = await pluginPagesFor(f.home).bind(
      req,
      new URL(`http://127.0.0.1/projects/${encodeURIComponent(project.project_id)}/api/host/plugin-page-check`),
      res,
    );
    try {
      const handled = await runWithLocale(locale, () => handlePluginSettingsPage({
        request: req,
        response: res,
        url: new URL("http://127.0.0.1/api/settings/plugin-entries/write"),
        serverOptions: { homeDirectory: f.home },
        webService: {} as never,
        controlToken: f.token,
        localHost: f.host,
        composition: { PAGE_CSP: "", projectSettings: {}, workbenchRenderer: { renderMolisWorkSettings: () => "" } } as never,
        agentRuntimes: async () => [],
        projects: [],
        projectCount: 0,
        runtimeIntegrations: {} as never,
        deletionPorts: {} as never,
      }));
      assert.equal(handled, true);
      assert.equal(status, 403);
      const innerBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { code?: string; error?: string };
      assert.equal(innerBody.code, "host.request_refused", `${locale}: L549 returns structured host.request_refused code`);
      assert.equal(innerBody.error, messages["workbench.http.local-control-request-was-rejected"], `${locale}: L549 localized from dictionary`);
    } finally {
      release?.();
    }

    // L605: bare plugin UUID matching multiple settings views returns structured actions.conflict (409) with shared text_key.
    const ambiguous = await f.request(`/settings/${pluginId}?project=${encodeURIComponent(project.project_id)}`, { headers });
    assert.equal(ambiguous.status, 409);
    const ambiguousBody = await ambiguous.json() as { code?: string; text_key?: string; error?: string };
    assert.equal(ambiguousBody.code, "actions.conflict", `${locale}: L605 returns structured conflict code`);
    assert.equal(ambiguousBody.text_key, "common.error.same-name-choice", `${locale}: L605 carries shared text_key`);
    assert.equal(ambiguousBody.error, messages["common.error.same-name-choice"], `${locale}: L605 localized from dictionary`);
  }
});

// RB-P1-06: a projects store that cannot be read refuses a plugin settings write as it is, never as an empty list that reads as
// "plugin settings changed" (409 `actions.provider_changed`).
test("RB-P1-06 a plugin settings write keeps the projects store's own refusal", async () => {
  installHostUiText();
  const refusal = new ActionError("storage.owner.busy", "Projects store busy", { kind: "unavailable", text_key: "common.error.storage-busy" });
  const req = new IncomingMessage(new Socket());
  req.method = "POST";
  req.url = "/api/settings/plugin-entries/write";
  // No HTTP parser drives this fixture. End-of-body on an incomplete IncomingMessage signals an aborted request.
  req.complete = true;
  req.headers = { host: "127.0.0.1", "content-type": "application/json" };
  req.push(JSON.stringify({ plugin_id: "5e08d574-ba8b-4fc7-9650-27eda74735c5", scope: "home", key: "k", layer: "home", change: { set: "x" }, expected_revision: "1", request_id: "r" }));
  req.push(null);
  const chunks: Buffer[] = [];
  let status = 0;
  const res = new ServerResponse(req);
  res.writeHead = ((code: number) => { status = code; return res; }) as ServerResponse["writeHead"];
  res.end = ((chunk?: string | Buffer) => {
    if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    res.emit("finish");
    return res;
  }) as ServerResponse["end"];
  let reads = 0;
  const handled = await handlePluginSettingsPage({
    request: req,
    response: res,
    url: new URL("http://127.0.0.1/api/settings/plugin-entries/write"),
    serverOptions: { homeDirectory: "/molis-work-test-home-unused" },
    webService: {} as never,
    controlToken: "synthetic-control-token",
    localHost: { lifecycle: () => "running" } as never,
    composition: { PAGE_CSP: "", projectSettings: { settingsProjects: async () => { reads++; throw refusal; } }, workbenchRenderer: { renderMolisWorkSettings: () => "" } } as never,
    agentRuntimes: async () => [],
    projects: [],
    projectCount: 0,
    runtimeIntegrations: {} as never,
    deletionPorts: {} as never,
  });
  assert.equal(handled, true);
  assert.equal(reads, 1);
  assert.equal(status, 503, "the store's own status, not 409");
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { code?: string; text_key?: string };
  assert.equal(body.code, "storage.owner.busy");
  assert.notEqual(body.code, "actions.provider_changed");
  assert.equal(body.text_key, "common.error.storage-busy");
});

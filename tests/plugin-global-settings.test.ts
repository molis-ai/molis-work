import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AGENT_RUNTIME_CAPABILITIES, type AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiContributionDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  HOTKEY_MODIFIER_REQUIRED,
  chordFromKeyboardEvent,
  chordLabel,
  defaultShelfDeviceSettings,
  defaultShelfHotKeys,
  parseSettingsWriteBody,
} from "@molis-ai/molis-work-module-shelf";
import { captureHostLog, type HostLogEntry, MolisWorkLocalHost, registeredBuiltinText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-app-local-host";
import {
  SHELF_CLIENT_FACTORY_SCRIPT,
  SHELF_SETTINGS_UI_CONTRIBUTION_ID,
  renderShelfSettings as renderShelfSettingsDocument,
  shelfManifest,
  shelfSettingsUiDescriptor,
} from "@molis-ai/molis-work-module-shelf/surface";
import { feedUiContribution } from "@molis-ai/molis-work-plugin-feed";
import { inboxUiContribution } from "@molis-ai/molis-work-plugin-inbox";

import {
  WORKBENCH_UI_SLOTS,
  createWorkbenchUiHost,
  renderPluginSettingsContribution,
} from "@molis-ai/molis-work-app-workbench";
import { findPluginSettingsNavItem, isHostGlobalSettingsSection, listPluginSettingsNavItems, pluginSettingsNavItemsFrom } from "@molis-ai/molis-work-app-workbench";
import { renderAppearanceSettingsDocument } from "../apps/workbench/dist/settings-appearance.js";
import { renderSettingsDirectorySection } from "../apps/workbench/dist/settings-directory.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { renderMolisWorkSettings } from "./workbench-renderer-fixture.js";
import { openTestShelfStore, saveShelfSettings } from "./shelf-direct-actions.js";
import { pageText } from "./fixtures/page-text.js";

const shelfWords = registeredBuiltinText(shelfManifest);
assert.ok(shelfWords);
const renderShelfSettings = (model: Parameters<typeof renderShelfSettingsDocument>[0]) =>
  runWithLocale("zh", () => runWithRegisteredText(shelfWords, () => renderShelfSettingsDocument(model)));

/** Decodes the inert JSON payload of an opaque srcdoc plugin settings frame (C-05/C-10). */
function framedSettingsDocument(page: string): string {
  assert.match(page, /data-plugin-slot="workbench\.settings"/, "plugin settings render inside an opaque srcdoc settings slot");
  const match = /<script type="application\/json" data-plugin-document>([\s\S]*?)<\/script>/u.exec(page);
  assert.ok(match?.[1], "settings frame carries inert JSON document payload");
  return JSON.parse(match[1]) as string;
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
  ["rejects", async () => { throw new ActionError("actions.execution_failed", "runtime directory unavailable"); }],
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
  const doc = framedSettingsDocument(html);
  assert.match(doc, /data-coding-settings/);
  assert.ok(doc.includes(settingsRuntime.display_name));
  assert.equal(fixture.readyQuery.mock.callCount(), 1);
  assert.equal(fixture.runtimeQuery.mock.callCount(), 1);
});

// A Host refusal without words keeps its sentence until batch 104-2 gives it a key; its diagnostic is logged under the answered id.
async function assertSettingsFailure(t: TestContext, get: () => Promise<Response>, message: string) {
  const entries: HostLogEntry[] = [];
  t.after(captureHostLog(entries));
  const response = await get();
  assert.equal(response.status, 500);
  const body = await response.json() as { error: string; code: string; diagnostic_id: string };
  assert.deepEqual({ error: body.error, code: body.code }, { error: message, code: "actions.execution_failed" });
  assert.ok(body.diagnostic_id, "the existing HTTP error chain supplies a diagnostic id");
  const diagnostic = entries.find(item => item.call_id === body.diagnostic_id && item.area === "web" && item.event === "request_failed");
  assert.deepEqual(diagnostic?.error, { name: "ActionError", code: body.code });
}

test("FIX-4 runtime failure on a dependent page remains a visible HTTP action error", { timeout: 20_000 }, async t => {
  const fixture = await runtimeSettingsServer(t, async () => { throw new ActionError("actions.execution_failed", "runtime directory unavailable"); });
  await assertSettingsFailure(t, () => fixture.get(builtinPluginUuid("coding")), "runtime directory unavailable");
  assert.equal(fixture.readyQuery.mock.callCount(), 1);
  assert.equal(fixture.runtimeQuery.mock.callCount(), 0);
});

test("FIX-4 a settings data action's own failure is still visible without a runtime dependency", { timeout: 20_000 }, async t => {
  const fixture = await runtimeSettingsServer(t, async () => { throw new Error("unrequested runtime provider"); });
  const client = fixture.host.homeActionClient();
  t.mock.method(client, "invoke", async () => { throw new ActionError("actions.execution_failed", "settings data unavailable"); });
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
  assert.equal(findPluginSettingsNavItem(builtinPluginUuid("coding"))?.plugin_id, builtinPluginUuid("coding"));
  assert.equal(findPluginSettingsNavItem("unregistered-settings"), null);
  assert.ok(listPluginSettingsNavItems([builtinPluginUuid("coding")]).some(item => item.section_id === builtinPluginUuid("coding")));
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
  assert.match(on, /拖放轮盘/);
  assert.match(on, /快捷键/);
  assert.doesNotMatch(on, /data-shelf-settings-tab|shelf-settings-nav|shelf-settings-pane\[hidden\]/);
  assert.equal((on.match(/data-shelf-settings-pane="/g) || []).length, 6);
  assert.doesNotMatch(on, /data-shelf-settings-pane="[^"]+" hidden/);
  const setup = on.slice(on.indexOf('data-shelf-settings-pane="setup"'), on.indexOf('data-shelf-settings-pane="actions"'));
  const machine = on.slice(on.indexOf('data-shelf-settings-pane="machine"'), on.indexOf('data-shelf-settings-pane="appearance"'));
  assert.match(setup, /data-shelf-permission="accessibility"/);
  // Shelf runs no terminal Agent: automatic actions use the selected AI model, so neither pane lists local tools.
  assert.doesNotMatch(on, /data-shelf-engine|data-shelf-agent-line|shelf-runtime-list/);
  assert.match(machine, /data-shelf-model/);
  assert.match(on, /⌃⌥D/);
  assert.match(on, /⌃⌥W/);
  assert.match(on, /⌃⌥A/);
  assert.match(on, /data-shelf-hotkey-slot="toggle"/);
  assert.match(on, /data-shelf-hotkey-record/);
  assert.match(on, /data-shelf-hotkey-reset hidden/);
  assert.match(on, /点右边的键再按下新组合/);
  assert.match(on, /必须带 ⌃ ⌥ ⇧ 或 ⌘/);
  assert.doesNotMatch(on, /Gmail|Inbox/);
  assert.doesNotMatch(off, /name="drop_wheel_enabled"[^>]*checked/);
  const appearance = renderAppearanceSettingsDocument({
    readText: (text: string) => text,
    currentLocale: () => "zh",
    localeSwitchHref: (locale, nextPath) => `/locale?lang=${locale}&next=${encodeURIComponent(nextPath)}`,
  }, "/settings/appearance");
  assert.doesNotMatch(appearance, /拖放轮盘|drop_wheel|data-shelf-drop-wheel/);
  // The page is drawn from the answer of the read action its Manifest view declares (`settings_data`) and the platform's context.
  const mounted = renderPluginSettingsContribution(SHELF_SETTINGS_UI_CONTRIBUTION_ID, {
    context: { projects: [], project: null, runtimes: [] },
    data: { settings: shelfSettings() },
    primitives,
  });
  assert.match(mounted, /data-shelf-settings/);
  assert.throws(() => renderPluginSettingsContribution(SHELF_SETTINGS_UI_CONTRIBUTION_ID, {}), { message: /缺少 settings_data/ });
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
      const { HOST_FRAMED_SURFACES, listPluginSettingsNavItems } = await import("@molis-ai/molis-work-app-workbench");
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
  assert.match(directory, /data-settings-section="diagnostics"/);
  assert.match(directory, new RegExp(`data-settings-section="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.doesNotMatch(directory, /data-settings-section="functions"/);
  const withGoals = renderSettingsDirectorySection(directoryPrimitives, [builtinPluginUuid("goals")]);
  const sectionOrder = [...withGoals.matchAll(/data-settings-section="([^"]+)"/g)].map((match) => match[1]);
  // One list for the cover and the independent page (specs/archive/page-interaction-flow), in the six groups of the batch 113 settings
  // directory: 本机 (运行与更新 holds the desktop's 运行 switches; 诊断 links 调用记录), 个人, AI (能力包 opens 提示词, 全部能力 and the
  // judgment rules), 工具与接入 (服务连接 holds 网页搜索; 外部 AI 工具 holds what clients may use), 权限 (权限与放行 holds 本机目录), plugin pages last.
  assert.deepEqual(sectionOrder, ["appearance", "update", "diagnostics", "sync", "memory", "work-records", "models", "assistant", "characters", "kit", "connections", "runtimes", "authorizations", SHELF_PLUGIN_ID]);
  assert.doesNotMatch(withGoals, /data-settings-cover/);
  assert.deepEqual([...withGoals.matchAll(/class="settings-directory-group"[^>]*>([^<]+)</g)].map((match) => match[1]), ["本机", "个人", "AI", "工具与接入", "权限", "插件"]);
  assert.doesNotMatch(directory, /Gmail|Inbox/);
  const html = renderMolisWorkSettings({
    section: SHELF_PLUGIN_ID,
    plugin_settings_html: renderShelfSettings({
      settings: shelfSettings(),
      primitives,
    }),
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
    shown_plugins: [],
  });
  assert.match(html, new RegExp(`data-settings-section="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(html, new RegExp(String.raw`href="\/settings\/${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(html, /data-shelf-settings/);
  assert.match(html, /拖放轮盘/);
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
  assert.deepEqual(standaloneOrder, ["appearance", "update", "diagnostics", "sync", "memory", "work-records", "models", "assistant", "characters", "kit", "connections", "runtimes", "authorizations", SHELF_PLUGIN_ID]);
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
  // /settings/functions is only a redirect to 服务连接 now.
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
  assert.equal(((await bare.json()) as { error: string }).error, "$.toggle.carbon_modifiers: below minimum");
  assert.equal(openTestShelfStore(homeDirectory).settings().hotkeys.toggle.key_code, 2);
  const remapped = await remap(remappedChord);
  assert.equal(remapped.status, 200);
  const remappedBody = await remapped.json() as {values: {value: ReturnType<typeof defaultShelfHotKeys>}[]};
  assert.equal(openTestShelfStore(homeDirectory).settings().drop_wheel_enabled, false);
  assert.equal(remappedBody.values[0]!.value.toggle.key_code, 14);
  assert.equal(openTestShelfStore(homeDirectory).settings().hotkeys.toggle.key_code, 14);
  assert.equal(openTestShelfStore(homeDirectory).settings().hotkeys.capture.key_code, 13);
  const remappedPage = await (await fetch(`${origin}/settings/${SHELF_PLUGIN_ID}`)).text();
  const remappedDoc = framedSettingsDocument(remappedPage);
  assert.match(remappedDoc, /data-key-code="14"[^>]*>[^<]*<\/span>\s*<span[^>]*data-shelf-hotkey-reset>/);
  assert.doesNotMatch(remappedDoc, /data-key-code="14"[^>]*>[^<]*<\/span>\s*<span[^>]*data-shelf-hotkey-reset hidden/);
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
  assert.equal("error" in emptyWrite ? emptyWrite.error : null, "请提供要保存的设置");
  const bareWrite = parseSettingsWriteBody({ hotkeys: { toggle: { key_code: 2, carbon_modifiers: 0 } } });
  assert.equal("error" in bareWrite ? bareWrite.error : null, HOTKEY_MODIFIER_REQUIRED);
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
  assert.match(remapped, /data-key-code="14"[^>]*>[^<]*<\/span>\s*<span[^>]*data-shelf-hotkey-reset>/);
  assert.doesNotMatch(remapped, /data-key-code="14"[^>]*>[^<]*<\/span>\s*<span[^>]*data-shelf-hotkey-reset hidden/);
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

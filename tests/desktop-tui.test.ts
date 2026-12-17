import { builtinPluginUuid, SHELF_PLUGIN_ID, BUILDER_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { pageText } from "./fixtures/page-text.js";
import { buildMolisWorkWebView } from "./fixtures/web-view.js";

import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { WebSocket, type RawData } from "ws";


import { createServer } from "node:http";
import { attachMolisWorkPtySocket, DEMO_PROJECT_ID, recordProjectEnabledConsentAtHome, terminalRuntimeRecipe } from "@molis-ai/molis-work-app-local-host";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { resolveWebControlToken, WEB_CONTROL_TOKEN_RELATIVE_PATH } from "@molis-ai/molis-work-app-local-host";
import { NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } from "@molis-ai/molis-work-app-desktop";
import {
  MolisWorkPtyHost,
  buildPtyEnvironment,
  resolveLocalExecutable,
  resolveNvmBinDirectory,
} from "@molis-ai/molis-work-service-runtime-host";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import {
  renderMolisWorkWeb,
  renderMolisWorkWorkbenchClientScript,
  renderMolisWorkWorkbenchStylesheet,
} from "./workbench-renderer-fixture.js";
import { createSingleHomeTestWebServer as createBaseMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { createLocalFeedApplication, feedDatabaseOf } from "./fixtures/feed-library.js";
import { pluginDocument, pluginDocuments } from "./fixtures/plugin-documents.js";

const WEB_TEST_CONTROL_TOKEN = "molis-work-web-test-control-token-0123456789abcdef";
const ownerDocument = (html: string, marker: string) => {
  const documents = pluginDocuments(html).filter(document => document.includes(marker));
  assert.equal(documents.length, 1, `one actual owner document carries ${marker}`);
  return documents[0]!;
};
const DESKTOP_CAPABILITIES = JSON.parse(
  readFileSync(new URL("../apps/desktop/src-tauri/runtime-capabilities/default.json", import.meta.url), "utf8"),
) as { permissions?: string[] };
const TAURI_CONFIG = JSON.parse(
  readFileSync(new URL("../apps/desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8"),
) as { app?: { windows?: Array<{ label?: string; titleBarStyle?: string; hiddenTitle?: boolean; trafficLightPosition?: { x?: number; y?: number } }> } };
let webRequestSequence = 0;

test("desktop capability permits the custom title bar to drag its window", () => {
  assert.ok(DESKTOP_CAPABILITIES.permissions?.includes("core:window:allow-start-dragging"));
  assert.ok(DESKTOP_CAPABILITIES.permissions?.includes("allow-shelf-desktop"));
  const mainWindow = TAURI_CONFIG.app?.windows?.find((window) => window.label === "main");
  assert.equal(mainWindow?.titleBarStyle, "Overlay");
  assert.equal(mainWindow?.hiddenTitle, true);
  assert.deepEqual(mainWindow?.trafficLightPosition, { x: 16, y: 10 });
});

test("release version sources agree before packaging", () => {
  const output = execFileSync(process.execPath, [
    new URL("../scripts/verify-release-versions.mjs", import.meta.url).pathname,
  ], { encoding: "utf8" });
  const packageVersion = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ).version as string;
  assert.equal(output.split("\n")[0], `Molis Work release version sources agree: ${packageVersion}`);
});

test("native Desktop identity comes from the window mark, never from the address (D6-01)", () => {
  assert.match(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, /if\(globalThis\.molisWorkNativeDesktop!==true\)return;/);
  assert.match(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, /root\.dataset\.nativeDesktop="true"/);
  assert.match(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, /--desktop-window-safe-inline-start","88px"/);
  assert.doesNotMatch(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, /searchParams\.set\("desktop"|location\.replace/);
  // W2'-3: Shelf's hotkey and menu name the plugin; the page decides where it opens (desktop-shelf-side.e2e).
  assert.match(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, new RegExp(String.raw`molisWorkOpenShelf=\(\)=>globalThis\.molisWorkOpenPlugin\?\.\("${SHELF_PLUGIN_ID.replace(".", "\\.")}"\)`));
  assert.doesNotMatch(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, /data-plugin-strip|desktopSurface/);
  assert.match(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, /molisWorkShelfNotice/);
});

function createMolisWorkWebServer(
  options: Parameters<typeof createBaseMolisWorkWebServer>[0] = {},
) {
  return createBaseMolisWorkWebServer({ ...options, controlToken: WEB_TEST_CONTROL_TOKEN });
}

/**
 * The retired object work-terminal routes (decision 77): no project route answers them any more, whatever the method.
 * `paths` are under the project's `/api/work-terminals/<Goals uuid>/goal/<goal id>`.
 */
async function assertWorkTerminalRoutesGone(origin: string, projectId: string, goalId: string): Promise<void> {
  const base = `${origin}/projects/${encodeURIComponent(projectId)}/api/work-terminals/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goal/${encodeURIComponent(goalId)}`;
  const json = { "content-type": "application/json" };
  for (const [path, init] of [
    ["", {}],
    ["", { method: "POST", headers: json, body: JSON.stringify({ command: "cat" }) }],
    ["/prompt", { method: "POST", headers: json, body: "{}" }],
    ["/prompt?feed_item_id=another-item", { method: "POST", headers: json, body: "{}" }],
    ["/main", { method: "DELETE" }],
  ] as const) {
    const response = await webFetch(base + path, init);
    assert.equal(response.status, 404, `${init.method ?? "GET"} ${path || "/"}: ${await response.clone().text()}`);
  }
}

function webFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method === "GET" || method === "HEAD") return globalThis.fetch(input, init);
  const target = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(init.headers);
  if (!headers.has("origin")) headers.set("origin", target.origin);
  if (!headers.has("x-molis-work-control-token")) {
    headers.set("x-molis-work-control-token", WEB_TEST_CONTROL_TOKEN);
  }
  if (!headers.has("x-molis-work-idempotency-key")) {
    webRequestSequence += 1;
    headers.set("x-molis-work-idempotency-key", `desktop-tui-request-${webRequestSequence}`);
  }
  return globalThis.fetch(input, { ...init, headers });
}

function waitForPtyMessage(
  socket: WebSocket,
  match: (value: Record<string, unknown>) => boolean,
  label: string,
  timeoutMs = 8_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const seen: unknown[] = [];
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error(`pty message timeout (${label}): ${JSON.stringify(seen)}`));
    }, timeoutMs);
    const onMessage = (raw: RawData) => {
      let value: Record<string, unknown>;
      try {
        value = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw)) as Record<string, unknown>;
      } catch {
        seen.push(String(raw));
        return;
      }
      seen.push(value);
      if (!match(value)) return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(value);
    };
    socket.on("message", onMessage);
  });
}

async function openAuthedPty(port: number): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/pty`);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", (error) => reject(error));
  });
  const ready = waitForPtyMessage(socket, (value) => value.type === "ready", "auth-ready");
  socket.send(JSON.stringify({ type: "auth", token: WEB_TEST_CONTROL_TOKEN }));
  await ready;
  return socket;
}

/** A loopback server carrying only the `/pty` channel. The Host starts terminals on `pty`; a socket only attaches (S-103 ⑦). */
async function servePty() {
  const home = mkdtempSync(join(tmpdir(), "molis-work-desktop-pty-"));
  const server = createServer();
  const pty = attachMolisWorkPtySocket(server, WEB_TEST_CONTROL_TOKEN, home);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const sockets: WebSocket[] = [];
  return {
    pty,
    home,
    url: `ws://127.0.0.1:${address.port}/pty`,
    track: (socket: WebSocket) => { sockets.push(socket); return socket; },
    open: async () => { const socket = await openAuthedPty(address.port); sockets.push(socket); return socket; },
    close: async () => {
      for (const socket of sockets) socket.terminate();
      pty.killAll();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** Starts a terminal as the Host does and attaches to it on an authenticated `/pty` socket. */
async function startAndAttach(
  served: Awaited<ReturnType<typeof servePty>>,
  socket: WebSocket,
  request: { panelId: string; command: string; args?: string[]; cwd?: string },
) {
  const attached = waitForPtyMessage(socket, value => value.type === "spawned" && value.panelId === request.panelId, `attach ${request.panelId}`);
  served.pty.spawn({ cwd: served.home, ...request });
  socket.send(JSON.stringify({ type: "spawn", panelId: request.panelId, attachOnly: true }));
  return attached;
}

function addProjectGoal(
  project: { database_path: string; project_id: string },
  goalId: string,
  title: string,
): void {
  const store = new LocalProjectDatabase(project.database_path);
  try {
    const application = new GoalProjectApplication(store);
    application.projectOpened(project.project_id); // S8b: a new project's board is made by Goals when the project is first opened, as the Host does
    application.goals.commands.createGoal(
      project.project_id,
      {
        goal_id: goalId,
        title,
        outcome: "",
        why: "",
        business_logic: "",
        definition_state: "draft",
        decomposition_state: "abstract",
        acceptance_criteria: [],
      },
      { actor_id: "test-user", idempotency_key: `desktop-tui-goal-${goalId}` },
    );
  } finally {
    store.close();
  }
}

function addProjectFeedItem(
  project: { database_path: string; project_id: string },
  itemId: string,
  options: { openInbox?: boolean } = {},
): void {
  const store = new LocalProjectDatabase(project.database_path);
  const now = "2026-08-29T10:00:00.000Z";
  const inbox = Boolean(options.openInbox);
  try {
    const feedDb = feedDatabaseOf(store.db, project.project_id);
    feedDb.prepare(`
      INSERT INTO feed_sources (
        source_id, kind, name, description, status, enabled, item_count,
        origin, last_sync_at, last_outcome, last_error_code, imported_at, updated_at
      ) VALUES (?2, ?3, ?4, '测试来源', 'active', 1, 1,
        'molis_work', ?5, 'completed', NULL, ?5, ?5)
    `).run(project.project_id, inbox ? "source-test-inbox" : "source-test", inbox ? "github" : "rss", inbox ? "GitHub" : "测试 RSS", now);
    feedDb.prepare(`
      INSERT INTO feed_items (
        item_id, source_id, kind, title, summary, body,
        source_kind, source_label, provider, external_id, url, origin_status, priority,
        tags_json, author, disposition, revision, source_created_at,
        source_updated_at, imported_at, updated_at
      ) VALUES (
        ?2, ?3, ?4, ?5,
        '验证升格、绑定和终端上下文', '正文里包含需要核对的事实\nAuthorization: Bearer runtime-secret-token', ?6, ?7, ?10,
        ?8, 'https://example.com/feed-item?access_token=url-secret-value', 'inbox', 'high', '["rss"]',
        '测试作者', 'inbox', 1, ?9, ?9, ?9, ?9
      )
    `).run(
      project.project_id,
      itemId,
      inbox ? "source-test-inbox" : "source-test",
      inbox ? "github_issue" : "article",
      inbox ? "需要处理的 Inbox Message" : "用 Item 启动真实工作",
      inbox ? "github" : "rss",
      inbox ? "GitHub" : "测试 RSS",
      inbox ? "external-inbox-test" : "external-test",
      now,
      inbox ? "github" : "subscription",
    );
    if (inbox) {
      createLocalFeedApplication(store.db, undefined, project.project_id).ensureInboxEntryForFeedItem(
        project.project_id,
        itemId,
        "source_rule",
        { rule_id: "desktop-tui-fixture" },
      );
    }
    feedDb.prepare(`
      INSERT INTO feed_materials (
        material_id, item_id, canonical_url, title, source_name,
        published_at, preview, content_hash, provenance_json,
        imported_at, updated_at
      ) VALUES (
        'material-test', ?2, 'https://example.com/material',
        ?3, ?4, ?5, '资料预览会进入上下文\nclient_secret=material-secret-value', 'sha256:test',
        '{"provider":"rss"}', ?5, ?5
      )
    `).run(project.project_id, itemId, inbox ? "Inbox 来源资料" : "测试来源资料", inbox ? "GitHub" : "测试 RSS", now);
  } finally {
    store.close();
  }
}

function addProjectAcceptedGoal(
  project: { database_path: string; project_id: string },
  goalId: string,
  title: string,
  decompositionState: "closed_leaf" | "closed_compound",
): void {
  const store = new LocalProjectDatabase(project.database_path);
  try {
    const application = new GoalProjectApplication(store);
    application.projectOpened(project.project_id); // S8b: a new project's board is made by Goals when the project is first opened, as the Host does
    application.goals.commands.createGoal(
      project.project_id,
      {
        goal_id: goalId,
        title,
        outcome: `${title} 有明确结果`,
        why: "验证终端始终归属于一条具体 Goal",
        business_logic: decompositionState === "closed_compound"
          ? "上层 Goal 只汇总子 Goal；具体工作在子 Goal 中完成。"
          : "这条 Goal 可以独立推进和交付。",
        definition_state: "accepted",
        decomposition_state: decompositionState,
        acceptance_criteria: [
          {
            criterion_id: `${goalId}-done`,
            statement: `${title} 可以验收`,
            decision_method: "inspection",
            pass_condition: "能明确判断结果是否完成",
          },
        ],
      },
      { actor_id: "test-user", idempotency_key: `desktop-tui-accepted-${goalId}` },
    );
  } finally {
    store.close();
  }
}

function addProjectChildRelation(
  project: { database_path: string; project_id: string },
  childGoalId: string,
  parentGoalId: string,
): void {
  const store = new LocalProjectDatabase(project.database_path);
  try {
    new GoalProjectApplication(store).goals.commands.addRelation(
      project.project_id,
      {
        from_goal_id: childGoalId,
        to_goal_id: parentGoalId,
        type: "part_of",
        reason: "具体工作在子 Goal 中完成，上层 Goal 只汇总结果",
      },
      { actor_id: "test-user", idempotency_key: `desktop-tui-child-${childGoalId}-${parentGoalId}` },
    );
  } finally {
    store.close();
  }
}

async function catalogFixture() {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-work-desktop-tui-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  try {
    const created = await catalog.createProject({
      display_name: "桌面 TUI 项目",
      actor_id: "test-user",
    });
    catalog.bindRuntimeContext({
      context: {
        runtime_id: "generic",
        stable_work_context_id: `desktop-tui-workspace-${created.project_id}`,
        host_declares_stable: true,
        workspace: { canonical_path: homeDirectory, realpath_verified: false },
      },
      project_id: created.project_id,
      actor_id: "test-user",
      binding_scope: "session",
    });
    // Goals, Feed and Inbox actions honor the project's enabled plugins; these journeys use them, so the project enables and consents to them.
    for (const plugin_id of ["goals", "feed", "inbox"].map(builtinPluginUuid)) if (!catalog.listProjectPlugins(created.project_id).includes(plugin_id)) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "test-user" });
    await recordProjectEnabledConsentAtHome(homeDirectory, created.project_id, catalog.listProjectPlugins(created.project_id));
    const project = catalog.getProject(created.project_id);
    return { homeDirectory, project };
  } finally {
    catalog.close();
  }
}

test("launch recipes resume Codex, Claude, OpenCode, Pi Agent, and Grok Build", () => {
  // The platform's one recipe list (S-103 ⑤): a Goal's terminal names a runtime, the platform knows its command and resume arguments.
  const expected = { codex: ["codex", ["resume", "s-1"]], "claude-code": ["claude", ["--resume", "s-1"]], opencode: ["opencode", ["--session", "s-1"]],
    "pi-agent": ["pi", ["--session", "s-1"]], "grok-build": ["grok", ["--resume", "s-1"]] } as const;
  for (const [runtime, [command, args]] of Object.entries(expected)) {
    const recipe = terminalRuntimeRecipe(runtime as keyof typeof expected);
    assert.deepEqual([runtime, recipe.command, recipe.resumeArgs("s-1")], [runtime, command, args]);
  }
});

test("PTY environment keeps Molis Work identity and drops host Node/editor flags", () => {
  const previousNodeOptions = process.env.NODE_OPTIONS;
  const previousNodePath = process.env.NODE_PATH;
  const previousPath = process.env.PATH;
  process.env.NODE_OPTIONS = "--require /tmp/does-not-exist.js";
  process.env.NODE_PATH = "/tmp/tsx-host-modules";
  process.env.PATH = `./node_modules/.bin:/tmp/cursor-host-bin:${previousPath ?? ""}`;
  process.env.CURSOR_TRACE_ID = "editor-session";
  try {
    const env = buildPtyEnvironment({
      NODE_OPTIONS: "--still-blocked",
      NODE_PATH: "/tmp/overlay-blocked",
      MOLIS_WORK_PANEL_ID: "panel-1",
    });
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.NODE_PATH, undefined);
    assert.equal(env.CURSOR_TRACE_ID, undefined);
    assert.equal(env.__CFBundleIdentifier, undefined);
    assert.equal(env.MOLIS_WORK_PANEL_ID, "panel-1");
    assert.equal(env.TERM, "xterm-256color");
    assert.match(env.PATH ?? "", /\/bin/);
    assert.doesNotMatch(env.PATH ?? "", /(^|:)(\.\/node_modules\/\.bin|\/tmp\/cursor-host-bin)(:|$)/);
    const hostNodeDir = dirname(process.execPath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(env.PATH ?? "", new RegExp(`(^|:)${hostNodeDir}(:|$)`));
    assert.match(resolveLocalExecutable("node", env.PATH) ?? "", /^\/.*\/node$/);
  } finally {
    if (previousNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousNodeOptions;
    if (previousNodePath === undefined) delete process.env.NODE_PATH;
    else process.env.NODE_PATH = previousNodePath;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    delete process.env.CURSOR_TRACE_ID;
  }
});

test("nvm major-version aliases resolve to an installed Node bin", () => {
  const nvmDir = mkdtempSync(join(tmpdir(), "molis-work-nvm-alias-"));
  mkdirSync(join(nvmDir, "alias", "lts"), { recursive: true });
  mkdirSync(join(nvmDir, "versions", "node", "v24.9.0", "bin"), { recursive: true });
  mkdirSync(join(nvmDir, "versions", "node", "v24.14.0", "bin"), { recursive: true });
  writeFileSync(join(nvmDir, "alias", "default"), "24\n");
  writeFileSync(join(nvmDir, "alias", "lts", "krypton"), "v24.9.0\n");
  const latest = join(nvmDir, "versions", "node", "v24.14.0", "bin", "node");
  const lts = join(nvmDir, "versions", "node", "v24.9.0", "bin", "node");
  writeFileSync(latest, "#!/bin/sh\nexit 0\n");
  writeFileSync(lts, "#!/bin/sh\nexit 0\n");
  chmodSync(latest, 0o755);
  chmodSync(lts, 0o755);

  assert.equal(resolveNvmBinDirectory(nvmDir), join(nvmDir, "versions", "node", "v24.14.0", "bin"));

  writeFileSync(join(nvmDir, "alias", "default"), "hop0");
  for (let i = 0; i < 10; i++) writeFileSync(join(nvmDir, "alias", "hop" + i), i === 9 ? "lts/krypton" : "hop" + (i + 1));
  assert.equal(resolveNvmBinDirectory(nvmDir), join(nvmDir, "versions", "node", "v24.9.0", "bin"));
  writeFileSync(join(nvmDir, "alias", "default"), "lts/krypton\n");
  assert.equal(resolveNvmBinDirectory(nvmDir), join(nvmDir, "versions", "node", "v24.9.0", "bin"));
});

test("PTY PATH still finds node when NVM_BIN is absent", () => {
  const previousNvmBin = process.env.NVM_BIN;
  delete process.env.NVM_BIN;
  try {
    const env = buildPtyEnvironment();
    assert.match(resolveLocalExecutable("node", env.PATH) ?? "", /^\/.*\/node$/);
  } finally {
    if (previousNvmBin === undefined) delete process.env.NVM_BIN;
    else process.env.NVM_BIN = previousNvmBin;
  }
});

test("Web and Desktop share one project workbench; Desktop only adds native chrome hooks", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-desktop-render-"));
  const databasePath = join(directory, "demo.db");
  await seedDemoGoals(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const coordinator = new GoalProjectApplication(store);
  try {
    const view = buildMolisWorkWebView(store, coordinator, {
      databasePath,
      projectId: DEMO_PROJECT_ID,
      demo: true,
    });
    const workbenchAssets = `<style>${renderMolisWorkWorkbenchStylesheet()}</style><script>${renderMolisWorkWorkbenchClientScript()}</script>`;
    const browser = `${renderMolisWorkWeb(view)}${workbenchAssets}`;
    // D6-01: the server draws one page for desktop and browser; the desktop window marks <html> itself.
    const desktop = `${renderMolisWorkWeb(view)}${workbenchAssets}`;
    const feedDocument = ownerDocument(desktop, "data-feed-workbench");
    const directGoal = renderMolisWorkWeb(view, view.goals[0]!.goal.goal_id);
    const browserMarkup = browser.slice(0, browser.indexOf("<style>"));
    assert.match(browser, /class="immersive-workspace is-plugin-directory-empty"/);
    // The object work-terminal pane is gone (decision 77): neither page carries it nor its client.
    assert.doesNotMatch(browserMarkup, /data-tui-|class="tui-pane"|pty-client\.js/);
    assert.match(browser, /data-desktop-shell="true"/);
    assert.doesNotMatch(browserMarkup, /data-native-desktop/);
    assert.match(browserMarkup, /data-tauri-drag-region/);
    assert.match(browser, /class="desktop-project-switcher navigator-project-menu"/);
    assert.match(browser, /data-global-search-open/);
    assert.match(browser, /data-global-search-dialog/);
    const goalsDirectory = browser.match(/<section class="desktop-directory-panel desktop-goal-directory"[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.equal(goalsDirectory, "");
    assert.doesNotMatch(browserMarkup, new RegExp(String.raw`data-directory-panel="${GOALS_PLUGIN_ID}"`));
    assert.doesNotMatch(browserMarkup, /data-directory-panel="sessions"/);
    assert.doesNotMatch(browserMarkup, /data-directory-open="sessions"/);
    assert.doesNotMatch(browserMarkup, /data-plugin-section="sessions"/);
    const goalsDoc = pluginDocument(browserMarkup, builtinPluginUuid("goals"));
    assert.match(goalsDoc, /data-goal-stage-chrome[\s\S]*data-open-create[\s\S]*data-tree-filter-trigger[\s\S]*data-board-switch/);
    assert.match(goalsDoc, /data-tree-depth="4"/);
    assert.match(goalsDoc, /data-goal-id="WEB-SCAN-ROW"/);
    assert.match(goalsDoc, /data-tree-depth="5"/);
    assert.match(goalsDoc, /data-goal-id="WEB-SCAN-NEST"/);
    assert.match(goalsDoc, /class="tree-avatar/);
    assert.match(goalsDoc, /class="tree-created/);
    assert.doesNotMatch(goalsDoc, /class="tree-ref"/);
    assert.match(goalsDoc, /data-tree-depth="4"/);
    assert.match(goalsDoc, /data-goal-id="WEB-SCAN-ROW"/);
    assert.match(goalsDoc, /class="tree-avatar/);
    assert.match(goalsDoc, /class="tree-created/);
    assert.match(browser, /data-desktop-directory="root"/);
    assert.doesNotMatch(browserMarkup, /desktop-directory-root|directory-list-region|data-directory-list-title/);
    assert.doesNotMatch(browser, /directory-home-empty|首页没有条目|点上面的插件/);
    assert.doesNotMatch(browser, /data-directory-open="workspaces"/);
    const pluginStrip = browser.match(/<nav class="[^"]*plugin-rail immersive-plugin-strip"[^>]*>[\s\S]*?<\/nav>/)?.[0];
    assert.ok(pluginStrip);
    assert.match(pluginStrip, /data-plugin-id="home"[^>]*data-work-surface-open="home"/);
    for (const plugin of [GOALS_PLUGIN_ID, builtinPluginUuid("inbox"), builtinPluginUuid("feed"), "artifacts"]) {
      assert.match(pluginStrip, new RegExp(`data-work-surface-open="${plugin}"`));
    }
    assert.doesNotMatch(pluginStrip, new RegExp(String.raw`data-plugin-id="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`), "Shelf is a platform part, a tab of the side panel, not an entry of the switcher");
    assert.match(pluginStrip, new RegExp(String.raw`data-work-surface-open="${GOALS_PLUGIN_ID}"[\s\S]*data-work-surface-open="${builtinPluginUuid("inbox")}"`));
    // No rail (WLN-16, 第 32 批): the top strip carries the Dock, the open tabs and the ＋ that opens the start page (search,
    // the two buttons that get more plugins, every plugin with its own Dock button), then the person's own tray, the side's
    // glyphs and the project, whose menu holds the person. The foot is the work line alone, with the Assistant's input in
    // its slot and the side panel beside it.
    // §4「底栏第十三版」第 1 条: the Dock is the first place, ⌂ inside it.
    // specs/screen-polish §3 方案 C (POLISH-05): no tray of the person's own; the side's view name, its list, then the side's switch, the layout button and the project.
    assert.doesNotMatch(browser, /class="bar-side bar-own"/);
    assert.match(browser, /<header class="workbench-header immersive-titlebar" data-dock[^>]*>[\s\S]*data-dock-pins>\s*<div class="top-corner" data-top-corner>[\s\S]*data-top-corner-toggle[\s\S]*data-titlebar-tabs[\s\S]*data-plugin-picker-toggle[\s\S]*data-global-menu[\s\S]*class="plugin-rail-items"[\s\S]*data-side-ear[\s\S]*data-side-tabs data-side-menu hidden[\s\S]*data-side-toggle[\s\S]*data-layout-open[\s\S]*<div class="titlebar-end">[\s\S]*data-project-menu[\s\S]*<\/header>/);
    assert.match(browser, /class="workbench-bar" data-work-bar[^>]*>\s*<div class="work-line"[\s\S]*data-bar-account[\s\S]*data-assistant-island[\s\S]*data-assistant-composer[\s\S]*class="mw-composer__input"[\s\S]*data-work-counts[\s\S]*data-work-stack[\s\S]*id="side-panel"/, "the foot: the account bar, the input with its counts, the card stack");
    assert.doesNotMatch(browser.slice(browser.indexOf('class="workbench-bar"'), browser.indexOf('id="side-panel"')), /data-plugin-picker|data-dock-pins|data-project-menu/, "the foot holds the line, not the plugins or the project");
    // The side's one switch is the top strip's (specs/screen-polish §3 方案 C, POLISH-05; matched in the header above): the foot has none (07-1 S4b).
    assert.doesNotMatch(browser.slice(browser.indexOf('class="workbench-bar"'), browser.indexOf('id="side-panel"')), /data-side-toggle/, "the bar has no side button (07-1 S4b)");
    assert.equal(browser.match(/<button[^>]*\bdata-side-toggle\b/g)?.length, 1, "the page has one side switch");
    assert.doesNotMatch(browser, /data-bar-resident|data-dock-toggle|data-dock-window|dock-window-im/, "the side panel has one button and no group-chat names (side-shelf §7)");
    assert.doesNotMatch(browser, /class="plugin-stack"|class="workbench-dock"|data-navigation-labels-toggle/);
    assert.doesNotMatch(pluginStrip, /返回项目目录/);
    assert.doesNotMatch(pluginStrip, /data-plugin-section=|data-plugin-expand=/);
    assert.doesNotMatch(browserMarkup, new RegExp(String.raw`data-plugin-section="${GOALS_PLUGIN_ID}"`));
    assert.match(browser, /class="[^"]*plugin-rail immersive-plugin-strip"/);
    assert.match(browser, /data-titlebar-chrome/);
    assert.match(browser, /data-titlebar-tabs/);
    const extend = browser.match(/<div class="plugin-picker-extend"[\s\S]*?<\/div>/)?.[0];
    assert.ok(extend, "the market and the studio are two buttons at the head of the switcher");
    assert.doesNotMatch(pluginStrip, /class="personal-sidebar-footer"/);
    assert.doesNotMatch(browser, /class="account-global-popover dock-settings"/, "no second list at the foot of the switcher");
    assert.doesNotMatch(extend, /data-plugin-id="(characters|settings)"|personal-account|capabilities/, "the person, settings and capabilities live under the project button");
    const projectMenu = browser.slice(browser.indexOf('<div class="titlebar-end">')).match(/<details[^>]*data-project-menu>[\s\S]*?<\/details>/)?.[0] ?? "";
    // The menu is the project and the person; the discussion is a side tab, opened from its glyph in the titlebar.
    assert.doesNotMatch(projectMenu, /data-side-toggle/);
    assert.match(projectMenu, /navigator-project-manage[\s\S]*data-personal-menu[\s\S]*class="personal-account"[\s\S]*href="\/settings\/kit[^"]*"[^>]*data-capabilities-open[\s\S]*data-plugin-id="settings"/);
    const railItems = pluginStrip?.slice(pluginStrip.indexOf('<div class="plugin-rail-items"'), pluginStrip.indexOf("data-rail-tools-toggle") + "data-rail-tools-toggle".length) ?? "";
    assert.match(railItems, /^<div class="plugin-rail-items"[^>]*><button[^>]*data-plugin-id="home"/);
    // The backbone sits under the first purpose heading, 推进 (plugin-e2e-review §3.1).
    assert.match(railItems, new RegExp(String.raw`data-plugin-id="home"[\s\S]*class="plugin-rail-group" data-rail-zone="tools">推进<\/p>[\s\S]*data-work-surface-open="${GOALS_PLUGIN_ID}"[\s\S]*data-work-surface-open="${builtinPluginUuid("inbox")}"[\s\S]*data-work-surface-open="${builtinPluginUuid("feed")}"[\s\S]*data-rail-tools-toggle`));
    assert.doesNotMatch(railItems, new RegExp(`data-plugin-id="(market|${BUILDER_PLUGIN_ID}|settings)"`), "the market and the studio are buttons at the head of the switcher, settings under the project");
    assert.match(extend, new RegExp(String.raw`data-global-menu[\s\S]*data-work-surface-open="market"[\s\S]*data-work-surface-open="${BUILDER_PLUGIN_ID}"`));
    assert.ok(browser.indexOf('class="plugin-picker-extend"') < browser.indexOf('class="plugin-rail-items"'), "the two buttons are above the project's own entry");
    assert.doesNotMatch(browser, /data-dock-choices|class="dock-choices"|account-global-heading">常驻在 Dock/, "the Dock's list is the buttons on the tiles, not a second list");
    assert.doesNotMatch(railItems, /plugin-rail-rule/);
    assert.doesNotMatch(browser, /data-directory-shortcuts|directory-shortcuts-title/);
    const homeStart = browser.indexOf('data-work-surface="home"');
    assert.ok(homeStart >= 0);
    assert.match(browser.slice(homeStart), /class="home-scroll mw-first-page"[\s\S]*class="mw-first-page__meta"[\s\S]*<h1>[\s\S]*data-home-status[\s\S]*data-home-groups[\s\S]*data-home-margin[\s\S]*data-home-peek/);
    assert.doesNotMatch(browser.slice(homeStart, homeStart + 8000), /home-composer|home-calendar|data-home-agent-input|data-home-dates|data-home-shortcut-add/);
    assert.doesNotMatch(browser.slice(homeStart, homeStart + 8000), /home-note|data-home-note/, "Home keeps no scratch note");
    assert.match(browser, /\*\{scrollbar-width:none\}/);
    assert.match(renderMolisWorkWorkbenchStylesheet(), /tree-footer[\s\S]*display: none !important/);
    assert.match(directGoal, /data-desktop-directory="root"/);
    assert.match(directGoal, new RegExp(String.raw`data-desktop-surface="${GOALS_PLUGIN_ID}"`));
    assert.doesNotMatch(directGoal, new RegExp(String.raw`data-directory-panel="${GOALS_PLUGIN_ID}"`));
    assert.match(directGoal, /data-goal-stage-chrome/);
    assert.match(browser, /class="navigator-project-primary"/);
    assert.doesNotMatch(browser, /class="navigator-project-meta"|class="web-project-switcher"/);
    assert.doesNotMatch(browser, /class="personal-sidebar"|class="desktop-project-context"/);
    assert.match(desktop, /data-document-pane/);
    assert.match(desktop, /data-desktop-directory="root"/);
    assert.match(ownerDocument(desktop, "data-inbox-workbench"), /data-inbox-directory/);
    assert.match(ownerDocument(desktop, "data-inbox-workbench"), /data-inbox-workbench/);
    assert.doesNotMatch(pluginDocuments(desktop).join("\n"), /data-feed-entry-id="decision:/);
    assert.doesNotMatch(pluginDocuments(desktop).join("\n"), /data-feed-detail="decision:/);
    assert.match(browser, /data-directory-show/);
    assert.doesNotMatch(desktop, /data-navigator-heading>目标导航/);
    assert.match(desktop, /class="workbench-header immersive-titlebar"/);
    assert.match(desktop, /data-workspace-mode="graph"/);
    assert.doesNotMatch(desktop, /data-workbench-view="graph"/);
    assert.match(desktop, /data-navigator-view="graph"/);
    // The phone's tab switch has had no markup since bc79f8a49; narrow layouts move between panes from the places that open them.
    assert.doesNotMatch(desktop, /data-mobile-target/);
    assert.doesNotThrow(() => new Function(renderMolisWorkWorkbenchClientScript()));
    assert.match(desktop, /data-tauri-drag-region/);
    assert.ok(desktop.includes(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT), "the served page carries the native Desktop bootstrap after the theme bootstrap");
    assert.match(desktop, /\*::-webkit-scrollbar\{display:none/);
    assert.match(desktop, /data-tree-resizer/);
    assert.match(desktop, /class="immersive-workspace is-plugin-directory-empty"/);
    assert.match(desktop, /data-desktop-shell="true"/);
    assert.match(desktop, /data-native-desktop="true"/);
    const desktopMarkup = desktop.slice(0, desktop.indexOf("<style>"));
    assert.doesNotMatch(desktopMarkup, /data-tui-|class="tui-pane"|pty-client\.js/);
    assert.doesNotMatch(desktop, /class="personal-sidebar"|class="personal-space-context"/);
    assert.match(desktop, /data-desktop-directory="root"/);
    assert.doesNotMatch(desktopMarkup, /data-directory-panel="root"|directory-list-region|data-directory-list-title/);
    assert.doesNotMatch(desktop, /data-directory-panel="workspaces"/);
    assert.doesNotMatch(desktopMarkup, new RegExp(String.raw`data-directory-panel="${builtinPluginUuid("inbox")}"`));
    assert.doesNotMatch(desktopMarkup, /data-directory-panel="artifacts"/);
    assert.doesNotMatch(desktopMarkup, new RegExp(String.raw`data-directory-panel="${builtinPluginUuid("feed")}"`));
    assert.doesNotMatch(desktopMarkup, new RegExp(String.raw`data-directory-panel="${GOALS_PLUGIN_ID}"`));
    assert.doesNotMatch(desktopMarkup, /data-directory-panel="sessions"/);
    assert.doesNotMatch(desktopMarkup, new RegExp(String.raw`data-directory-panel="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
    assert.doesNotMatch(desktopMarkup, /data-plugin-section="sessions"/);
    assert.doesNotMatch(desktopMarkup, new RegExp(String.raw`data-plugin-section="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
    assert.doesNotMatch(desktopMarkup, /data-shelf-stage-shell/, "Shelf has no stage in the work area; it opens in its side tab");
    assert.match(desktop, new RegExp(String.raw`data-plugin-section="${builtinPluginUuid("feed")}"`));
    assert.match(ownerDocument(desktop, "data-source-directory"), /data-directory-panel="sources"[^>]*data-source-directory hidden/);
    assert.doesNotMatch(desktop, new RegExp(`data-directory-open="${builtinPluginUuid("inbox")}"`));
    assert.match(desktop, new RegExp(String.raw`data-work-surface-open="${GOALS_PLUGIN_ID}"`));
    assert.match(desktop, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("feed")}"`));
    assert.match(feedDocument, /data-feed-preset="feed"/);
    assert.doesNotMatch(desktop, new RegExp(`data-directory-open="${GOALS_PLUGIN_ID}"|data-directory-open="${builtinPluginUuid("feed")}"|data-directory-open="sources"|data-directory-open="sessions"|data-directory-open="${builtinPluginUuid("inbox")}"|data-directory-open="artifacts"|data-directory-open="${SHELF_PLUGIN_ID.replace(".", "\\.")}"|data-feed-views`));
    assert.doesNotMatch(feedDocument, /data-feed-views/);
    assert.doesNotMatch(desktop, /data-work-surface-open="promotion"|data-work-surface-open="visual"/);
    assert.match(desktop, new RegExp(String.raw`data-work-surface="${GOALS_PLUGIN_ID}" data-work-surface-label="Goals"`));
    assert.match(desktop, new RegExp(String.raw`data-work-surface="${builtinPluginUuid("inbox")}" data-work-surface-label="Inbox"[^>]*hidden`));
    assert.match(ownerDocument(desktop, "data-source-workbench"), /data-work-surface="sources" data-work-surface-label="来源"[^>]*data-source-workbench hidden/);
    assert.doesNotMatch(desktop, /data-directory-panel="promotion"|data-directory-panel="visual"/);
    assert.match(desktop, /class="desktop-project-switcher navigator-project-menu" data-project-menu/);
    assert.match(desktop, /<summary class="navigator-project-selector"[^>]*aria-label="切换项目"/);
    assert.match(desktop, /class="navigator-project-menu-popover"/);
    assert.match(desktop, /class="desktop-titlebar-drag desktop-titlebar-drag--left" data-tauri-drag-region/);
    assert.doesNotMatch(desktop, /class="desktop-titlebar-safe"/);
    assert.match(desktop, /navigator-project-search[\s\S]*?navigator-directory-toggle[^>]*data-directory-toggle/);
    assert.match(desktop, /data-titlebar-chrome[\s\S]*data-directory-toggle[\s\S]*data-directory-show/);
    assert.doesNotMatch(desktop, /plugin-section-toggle/);
    assert.doesNotMatch(desktop, /class="desktop-workbench-actions"/);
    assert.doesNotMatch(desktop, /class="desktop-workbench-bar" data-tauri-drag-region/);
    assert.match(desktop, /data-plugin-id="settings"[^>]*data-directory-open="settings"[^>]*aria-label="打开全局设置"/);
    // WUA-10/WUA-13: the personal workspace and unified account use distinct enabled entries.
    assert.match(desktop, /<button class="personal-account" type="button" data-account-link aria-label="账号管理">/);
    assert.match(desktop, /<button class="immersive-plugin-link account-global-item" type="button" data-unified-account-link aria-label="Molis 账号" title="Molis 账号">/);
    // 能力 is part of settings (specs/artifact-positioning S6b): its entry opens the settings at 能力包, not a framed page.
    assert.doesNotMatch(desktop, /data-capabilities-frame|data-work-surface="capabilities"/);
    assert.match(desktop, /href="\/settings\/kit(?:\?[^"]*)?"[^>]*data-capabilities-open/);
    assert.match(desktop, /data-settings-section="kit"/, "全部能力 opens under 能力包");
    assert.doesNotMatch(desktop, /data-settings-link/);
    assert.match(desktop, /class="personal-account-avatar"/);
    assert.match(desktop, /data-directory-panel="settings"/);
    assert.match(desktop, /data-work-surface="settings"/);
    assert.match(desktop, /data-settings-section="appearance"/);
    assert.match(desktop, /data-work-surface="settings"[^>]*>[\s\S]*data-theme-option="dark"/);
    const settingsDirectory = desktop.match(/data-directory-panel="settings"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
    assert.match(settingsDirectory, /data-settings-section="appearance"/);
    assert.match(settingsDirectory, new RegExp(`data-settings-section="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
    assert.doesNotMatch(settingsDirectory, /Gmail|Inbox/);
    assert.match(settingsDirectory, /mw-dir-row--compact/);
    assert.match(settingsDirectory, /mw-dir-row__icon/);
    assert.doesNotMatch(settingsDirectory, /data-theme-option/);
    assert.match(desktop, /<strong data-personal-name>未登录<\/strong><small data-personal-status>本地空间<\/small>/);
    assert.match(desktop, /class="container-tabs" data-container-tabs/);
    assert.match(desktop, /data-titlebar-chrome/);
    assert.match(desktop, /data-titlebar-tabs/);
    assert.match(desktop, /data-workspace-chrome/);
    assert.match(desktop, /data-workspace-history="back"/);
    assert.match(desktop, /data-workspace-history="forward"/);
    const titlebarMarkup = desktop.match(/<header class="workbench-header immersive-titlebar"[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
    assert.match(titlebarMarkup, /data-tauri-drag-region="deep"/);
    assert.match(titlebarMarkup, /data-workspace-history="back"/);
    assert.match(titlebarMarkup, /data-titlebar-tabs/);
    // WLN-16: the project button and the start page's search are in the top strip; the foot is the work line.
    assert.match(titlebarMarkup, /data-global-search-open[\s\S]*data-project-island[\s\S]*navigator-project-selector/);
    assert.match(renderMolisWorkWorkbenchStylesheet(), /\.workspace-chrome \{/);
    assert.match(renderMolisWorkWorkbenchStylesheet(), /\.workspace-chrome\.project-island \{/);
    assert.doesNotMatch(renderMolisWorkWorkbenchStylesheet(), /\.immersive-titlebar > \.workspace-chrome \{/);
    assert.match(renderMolisWorkWorkbenchStylesheet(), /html\[data-native-desktop="true"\] body\.immersive-workbench \[data-titlebar-tabs\] \.tab-scroll/);
    assert.match(renderMolisWorkWorkbenchStylesheet(), /html\[data-native-desktop="true"\] body\.immersive-workbench \[data-titlebar-tabs\] \.tab-scroll \{ flex: 0 1 auto; width: max-content; min-width: 0; \}/);
    assert.match(renderMolisWorkWorkbenchStylesheet(), /grid-template-columns: var\(--plugin-rail-width\) var\(--tree-width/);
    assert.doesNotMatch(renderMolisWorkWorkbenchStylesheet(), /data-native-desktop="true"\] \.titlebar-chrome \{ order: 4;/);
    assert.match(desktop, /class="[^"]*plugin-rail immersive-plugin-strip"/);
    assert.match(desktop, /data-tab-workspace/);
    assert.match(desktop, /data-tab-panes/);
    assert.match(goalsDoc, /data-goal-canvas-shell[\s\S]*data-goal-frame-surface/);
    assert.match(goalsDoc, /data-goal-canvas-shell[^>]*data-board-view="list"/);
    assert.match(goalsDoc, /data-goal-stage-chrome[\s\S]*data-tree-filter-trigger[\s\S]*data-board-switch/);
    assert.match(goalsDoc, /data-board-view-tab="list"[^>]*aria-label="列表"[^>]*>\s*<svg/);
    assert.match(goalsDoc, /data-board-view-tab="canvas"[^>]*aria-label="画布"[^>]*>\s*<svg/);
    assert.match(goalsDoc, /data-board-view-tab="kanban"[^>]*aria-label="看板"[^>]*>\s*<svg/);
    assert.match(goalsDoc, /href="#icon-rows"/);
    assert.match(goalsDoc, /href="#icon-network"/);
    assert.match(goalsDoc, /href="#icon-columns"/);
    // Each view also carries its name; CSS shows it only for the view you are in (plugin-e2e-review §5.1), the icon stays first.
    assert.match(goalsDoc, /data-board-view-tab="list"[^>]*>\s*<svg[\s\S]*?<span class="goal-board-switch-label">列表<\/span><\/button>/);
    assert.doesNotMatch(renderMolisWorkWorkbenchStylesheet(), /\.goal-board-switch \{[^}]*right: 20px/);
    assert.match(goalsDoc, /data-goal-stage-list/);
    assert.doesNotMatch(desktop.slice(0, desktop.indexOf("<style>")), /class="navigator-view-switch"/);
    assert.match(goalsDoc, /data-goal-frame-surface/);
    assert.doesNotMatch(desktop, /data-task-frame-surface|data-plugin-id="task"|openTaskForGoal/);
    assert.match(desktop, /data-container-tabs/);
    assert.match(desktop, /molis-work-tab-workspace:/);
    assert.doesNotMatch(desktop, /molis-work-work-tabs:|goalboard-work-tabs:/);
    assert.doesNotMatch(desktop, /goalUiStorageKey \+ ":inbox"/, "the Goal-era decisions page, which had its own saved state, is gone");
    assert.doesNotMatch(desktop, /pluginForSurface/, "a surface is its plugin's id; nothing turns one into the other (T-114)");
    assert.match(desktop, /data-directory-back/);
    assert.doesNotMatch(desktop, /class="desktop-project-context"/);
    assert.doesNotMatch(desktop, /class="project-decisions/);
    assert.match(goalsDoc, /data-goal-event-document/);
    assert.match(goalsDoc, /data-current-summary/);
    assert.match(goalsDoc, /data-event-timeline/);
    assert.match(desktop, /data-global-search-dialog/);
  } finally {
    store.close();
  }
});

test("the project page works without a desktop shell marker, and the object work-terminal routes are gone", async () => {
  const fixture = await catalogFixture();
  addProjectGoal(fixture.project, "TUI-GOAL", "桌面关联 Goal");
  const server = createMolisWorkWebServer({ homeDirectory: fixture.homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const prefix = `/projects/${encodeURIComponent(fixture.project.project_id)}`;
    const panelsUrl = `${origin}${prefix}/api/goals/TUI-GOAL/panels`;
    // Decision 77: a Goal's page carries no object work-terminal pane, in a browser or a desktop shell.
    const noTerminalPane = /data-tui-|class="tui-pane"|pty-client\.js/;

    const browserPage = await (await webFetch(`${origin}${prefix}/goals/TUI-GOAL`)).text();
    assert.match(pluginDocument(browserPage, builtinPluginUuid("goals")), /data-goal-id="TUI-GOAL"/);
    assert.doesNotMatch(browserPage, noTerminalPane);

    const index = await webFetch(`${origin}/`);
    const indexHtml = await index.text();
    assert.match(indexHtml, /class="arrival-page immersive-workbench"/);
    assert.match(indexHtml, new RegExp(`href="${prefix}/"`));
    assert.doesNotMatch(indexHtml, noTerminalPane);

    // D6-01: a leftover desktop=1 changes nothing; WAS-01/WAS-06: the only new cookie is the ordinary HttpOnly transport session.
    const desktopIndex = await webFetch(`${origin}/?desktop=1`);
    assert.match(desktopIndex.headers.get("set-cookie") ?? "", /^molis-work-web-[a-f0-9]+-[a-f0-9]+-[A-Za-z0-9_-]{43}=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict(?:;|$)/);
    // The page session lasts the browser's session; the Host's idle limit is its only end (#2499).
    assert.doesNotMatch(desktopIndex.headers.get("set-cookie") ?? "", /Max-Age|Expires/iu);
    assert.doesNotMatch(desktopIndex.headers.get("set-cookie") ?? "", /native|desktop/);
    const desktopIndexHtml = await desktopIndex.text();
    assert.match(desktopIndexHtml, /class="arrival-page immersive-workbench"/);
    assert.match(desktopIndexHtml, new RegExp(`href="${prefix}/"`));
    assert.doesNotMatch(desktopIndexHtml, /desktop=1|data-native-desktop/);

    const cookieResponse = await webFetch(`${origin}${prefix}/goals/TUI-GOAL`, {
      headers: { cookie: "molis_work_desktop=1" },
    });
    const cookiePage = await cookieResponse.text();
    assert.doesNotMatch(cookiePage, noTerminalPane);
    assert.match(cookiePage, /data-desktop-shell="true"/);
    assert.doesNotMatch(cookiePage, /data-native-desktop="true"|class="navigator-project-meta"/);
    assert.match(cookieResponse.headers.get("set-cookie") ?? "", /^molis-work-web-[a-f0-9]+-[a-f0-9]+-[A-Za-z0-9_-]{43}=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict(?:;|$)/);
    assert.doesNotMatch(cookieResponse.headers.get("set-cookie") ?? "", /Max-Age|Expires/iu);
    assert.doesNotMatch(cookieResponse.headers.get("set-cookie") ?? "", /native|desktop/);

    const queryPage = await (await webFetch(`${origin}${prefix}/goals/TUI-GOAL?desktop=1`)).text();
    assert.doesNotMatch(queryPage, noTerminalPane);
    assert.doesNotMatch(queryPage, /data-native-desktop="true"/);

    const runtimeAvailability = await (
      await webFetch(`${origin}${prefix}/api/runtime-availability`)
    ).json() as Record<string, boolean>;
    assert.deepEqual(Object.keys(runtimeAvailability).sort(), ["claude-code", "codex", "grok-build", "opencode", "pi-agent"]);
    assert.ok(Object.values(runtimeAvailability).every((available) => typeof available === "boolean"));

    const desktopPage = await (
      await webFetch(`${origin}${prefix}/goals/TUI-GOAL`, { headers: { "x-molis-work-desktop": "1" } })
    ).text();
    assert.doesNotMatch(desktopPage, noTerminalPane);
    assert.doesNotMatch(desktopPage, /data-native-desktop="true"/, "D6-01: no request header makes a desktop page");

    // The legacy Host/Goals panel route stays 404, and so does every object work-terminal route: start (with or without a
    // command), the advance prompt and closing a terminal by key are no longer anything a project answers.
    const oldRoute = await webFetch(panelsUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runtime_kind: "generic", command: "cat" }) });
    assert.equal(oldRoute.status, 404, await oldRoute.clone().text());
    await assertWorkTerminalRoutesGone(origin, fixture.project.project_id, "TUI-GOAL");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("a compound parent Goal offers no terminal, and the work-terminal routes stay gone for it before and after completion", async () => {
  const fixture = await catalogFixture();
  addProjectAcceptedGoal(fixture.project, "TUI-PARENT", "交付完整终端体验", "closed_compound");
  addProjectAcceptedGoal(fixture.project, "TUI-CHILD", "实现具体终端交互", "closed_leaf");
  addProjectChildRelation(fixture.project, "TUI-CHILD", "TUI-PARENT");
  const server = createMolisWorkWebServer({ homeDirectory: fixture.homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const prefix = `/projects/${encodeURIComponent(fixture.project.project_id)}`;
    const projectId = fixture.project.project_id;

    const parentPage = await webFetch(`${origin}${prefix}/goals/TUI-PARENT`);
    assert.equal(parentPage.status, 200);
    assert.doesNotMatch(await parentPage.text(), /data-tui-|class="tui-pane"/);
    // The former 409s on a parent (start, advance prompt, reopening a historical key) are now 404s: no route takes them.
    await assertWorkTerminalRoutesGone(origin, projectId, "TUI-PARENT");
    await assertWorkTerminalRoutesGone(origin, projectId, "TUI-CHILD");

    const completionStore = new LocalProjectDatabase(fixture.project.database_path);
    try {
      new GoalProjectApplication(completionStore).goalsStore.db
        .prepare("UPDATE goals SET fulfillment_state = 'satisfied' WHERE goal_id IN (?, ?)")
        .run("TUI-CHILD", "TUI-PARENT");
      // This test-only fixture mutation bypasses the coordinator, so publish a
      // matching cursor event just as every supported product write does: under
      // Goals' own names, the events its cursor counts.
      completionStore.appendEvent({
        eventId: "desktop-tui-compound-completed",
        projectId: fixture.project.project_id,
        actorId: "test-user",
        type: `${GOALS_PLUGIN_ID}:test.fixture.updated`,
        objectType: `${GOALS_PLUGIN_ID}:goal`,
        objectId: "TUI-PARENT",
        reason: "测试复合 Goal 完成后仍没有终端",
        payload: { child_goal_id: "TUI-CHILD" },
        at: new Date().toISOString(),
      });
    } finally {
      completionStore.close();
    }

    const completedParentPage = await webFetch(`${origin}${prefix}/goals/TUI-PARENT`);
    assert.equal(completedParentPage.status, 200);
    assert.doesNotMatch(await completedParentPage.text(), /data-tui-|class="tui-pane"/);
    await assertWorkTerminalRoutesGone(origin, projectId, "TUI-PARENT");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

function desktopState() {
  const saved = new Map<string, string>();
  const widths = new Map<string, string>();
  const resizer = new Map<string, string>();
  const calls: unknown[][] = [];
  const document = { querySelectorAll: () => [], addEventListener() {}, body: { classList: { contains: () => true } } };
  const { createDocuments } = browserModule("shell/documents-state", {
    document, innerWidth: 1440, matchMedia: () => ({ matches: false }),
    sessionStorage: { setItem: (key: string, value: string) => saved.set(key, value) },
  });
  const { createNavigation } = browserModule("shell/navigation-surfaces");
  const page = {
    treeResizer: { setAttribute: (key: string, value: string) => resizer.set(key, value) },
    treePane: { dataset: { desktopDirectory: "projects" }, getBoundingClientRect: () => ({ width: 44 }) },
    workspace: { dataset: {}, classList: { contains: () => false, toggle() {} },
      style: { getPropertyValue: (key: string) => widths.get(key), setProperty: (key: string, value: string) => widths.set(key, value) } },
    desktopDirectoryPanels: [{ dataset: { directoryPanel: "projects" } }, { dataset: { directoryPanel: "root" } }],
    desktopWorkSurfaces: [{ dataset: { workSurface: "goals" }, scrollTop: 93 }],
    activeDesktopSurface: "goals", desktopSurfaceScroll: { other: 21 }, storageKey: "desktop",
    editing: { setWorkspaceMode: (...args: unknown[]) => calls.push(["mode", ...args]), setMobileView() {} },
    queueSave() {},
  };
  const navigation = createNavigation(page);
  assert.equal(typeof navigation.openWorkbenchSurface, "function");
  assert.equal(typeof navigation.setDesktopWorkSurface, "function");
  const documents = createDocuments({ ...page, navigation: { ...navigation,
    canonicalSurface: (surface: string) => surface,
    setDesktopDirectory: (...args: unknown[]) => calls.push(["directory", ...args]),
    setDesktopWorkSurface: (...args: unknown[]) => calls.push(["surface", ...args]),
  } });
  return { documents, saved, resizer, calls };
}

test("desktop restores pane width, scroll and only a directory saved by this navigation version", () => {
  const { documents, saved, resizer, calls } = desktopState();
  documents.setTreeWidth(280);
  assert.equal(resizer.get("aria-valuenow"), "280");
  documents.saveUiState();
  const current = JSON.parse(saved.get("desktop")!);
  assert.equal(current.treeWidth, 280);
  assert.equal(current.navigationVersion, 1);
  assert.deepEqual(current.surfaceScroll, { other: 21, goals: 93 });
  documents.setTreeWidth(300);
  documents.applyUiState(current);
  assert.equal(resizer.get("aria-valuenow"), "280");
  assert.deepEqual(calls[0], ["directory", "projects", false, false]);
  assert.deepEqual(calls.at(-1), ["surface", "goals", false, false, "restore"]);
  calls.length = 0;
  documents.applyUiState({ ...current, navigationVersion: 0 });
  assert.deepEqual(calls[0], ["directory", "root", false, false]);
});

test("Goals plugin starts on the board instead of opening a Goal", () => {
  const { documents, calls } = desktopState();
  documents.openDefaultView();
  assert.deepEqual(calls, [
    ["mode", "graph", false],
    ["directory", "projects", false, false],
    ["surface", "goals", false, false],
  ]);
});

test("Feed Item actions create one bound Goal and expose its source context to the person's page", async () => {
  const fixture = await catalogFixture();
  addProjectFeedItem(fixture.project, "feed-item-test");
  addProjectGoal(fixture.project, "PLAIN-GOAL", "没有原文的 Goal");
  const server = createMolisWorkWebServer({ homeDirectory: fixture.homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const prefix = `/projects/${encodeURIComponent(fixture.project.project_id)}`;
    const page = ownerDocument(await (await webFetch(`${origin}${prefix}`)).text(), "data-feed-workbench");
    assert.match(page, /data-feed-entry-id="feed-item-test"/);
    assert.match(page, /用 Item 启动真实工作/);
    assert.doesNotMatch(page, /测试来源资料/);
    const detailResponse = await webFetch(`${origin}${prefix}/api/stage/${builtinPluginUuid("feed")}/objects/feed-item-test?surface=persisted-detail`);
    assert.equal(detailResponse.status, 200);
    const detail = await detailResponse.text();
    assert.match(detail, /测试来源资料/);
    assert.match(detail, /data-feed-action="inbox"[^>]*data-feed-revision="1"/);
    assert.match(detail, /data-feed-action="promote"[^>]*data-feed-revision="1"/);
    assert.match(detail, /data-feed-action="save"/);
    assert.match(detail, /data-feed-action="archive"/);
    assert.doesNotMatch(detail, /data-feed-action="start"/);
    assert.match(page, /data-feed-entry-id="feed-item-test"[^>]*data-feed-entry-read="unread"/);
    assert.match(page, /data-feed-type-filter/);
    assert.match(page, /data-feed-time-filter/);
    // The visible status filter offers the current dispositions only: the removed processing one is gone from the rendered page.
    assert.doesNotMatch(page, /data-feed-filter-value="processing"/u, "the status filter no longer offers the removed processing disposition");

    const read = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/feed-item-test/read`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(read.status, 200);
    const readBody = await read.json() as { item: { read_at: string | null; revision: number } };
    assert.ok(readBody.item.read_at);
    assert.equal(readBody.item.revision, 1);

    const addInbox = async () => webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/feed-item-test/inbox`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const added = await addInbox();
    assert.equal(added.status, 200);
    const addedAgain = await addInbox();
    assert.equal(addedAgain.status, 200);
    const htmlAfterInbox = await (await webFetch(`${origin}${prefix}`)).text();
    const pageAfterInbox = ownerDocument(htmlAfterInbox, "data-feed-workbench");
    assert.match(pageAfterInbox, /data-feed-entry-id="feed-item-test"[^>]*data-feed-entry-type="feed"/);
    assert.doesNotMatch(pageAfterInbox, /data-feed-entry-id="inbox:/);
    assert.match(ownerDocument(htmlAfterInbox, "data-inbox-workbench"), /data-inbox-detail="/);

    const promoted = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/feed-item-test/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(promoted.status, 200);
    const promotedBody = await promoted.json() as {
      goal_id: string;
      created: boolean;
      item: { revision: number };
    };
    assert.equal(promotedBody.created, true);
    assert.equal(promotedBody.item.revision, 2);
    // The page builds the Goal's address from its id: Feed's route answers with the Goal, not with a path of the shell (FI-7).
    assert.match(promotedBody.goal_id, /\S/);

    const promotedAgain = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/feed-item-test/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(promotedAgain.status, 200);
    const promotedAgainBody = await promotedAgain.json() as { goal_id: string; created: boolean };
    assert.equal(promotedAgainBody.goal_id, promotedBody.goal_id);
    assert.equal(promotedAgainBody.created, false);

    // GAS-01: the person's page reads the text Feed keeps for this Goal as the person; no secret of the item is in that text.
    const sourceResponse = await webFetch(`${origin}${prefix}/api/host/subject-context?kind=goal&id=${encodeURIComponent(promotedBody.goal_id)}`);
    assert.equal(sourceResponse.status, 200, await sourceResponse.clone().text());
    const source = await sourceResponse.json() as { contexts: Array<{ plugin_id: string; source_context: string }> };
    assert.deepEqual(source.contexts.map(item => item.plugin_id), ["04e96c4f-993a-405f-8b01-d65d1b47ef51"]);
    assert.match(source.contexts[0]!.source_context, /测试来源资料/);
    assert.doesNotMatch(source.contexts[0]!.source_context, /runtime-secret-token|url-secret-value|material-secret-value/);
    // GAS-03: each read names one object, so another Goal gets none of this one's text; the route takes exactly one valid kind and one id.
    const subjectContext = (query: string) => webFetch(`${origin}${prefix}/api/host/subject-context?${query}`);
    const other = await subjectContext("kind=goal&id=PLAIN-GOAL");
    assert.equal(other.status, 200, await other.clone().text());
    assert.deepEqual(await other.json(), { contexts: [] });
    for (const query of ["kind=goal", `kind=goal&id=${promotedBody.goal_id}&id=PLAIN-GOAL`, `kind=goal&id=${promotedBody.goal_id}&item_id=feed-item-test`,
      `kind=Bad!&id=${promotedBody.goal_id}`, `kind=goal&id=${"G".repeat(257)}`, "kind=goal&id="]) {
      assert.equal((await subjectContext(query)).status, 400, query);
    }

    // The Feed item chain is gone (BL-121 ②) and so is the work-terminal prompt route (decision 77): naming an item there finds nothing.
    await assertWorkTerminalRoutesGone(origin, fixture.project.project_id, promotedBody.goal_id);

    const store = new LocalProjectDatabase(fixture.project.database_path);
    try {
      const goalsApp = new GoalProjectApplication(store);
      const feedDb = feedDatabaseOf(store.db, fixture.project.project_id);
      const binding = goalsApp.goalsStore.db.prepare(`
        SELECT source_type, source_ref, state FROM input_bindings
        WHERE goal_id = ?
      `).get(promotedBody.goal_id) as {
        source_type: string;
        source_ref: string;
        state: string;
      } | undefined;
      assert.deepEqual(binding, {
        source_type: "feed_item",
        source_ref: "",
        state: "confirmed",
      });
      const receipt = goalsApp.goalInputs.list()
        .find((input) => input.goal_id === promotedBody.goal_id);
      assert.equal(receipt?.source_ref, "feed-item:feed-item-test");
      assert.equal(receipt?.state, "confirmed");
      const item = feedDb.prepare(`
        SELECT disposition, read_at FROM feed_items WHERE item_id = ?
      `).get("feed-item-test") as {
        disposition: string;
        read_at: string | null;
      };
      assert.equal(item.disposition, "promoted");
      assert.equal((feedDb.prepare("SELECT name FROM pragma_table_info('feed_items')").all() as Array<{ name: string }>)
        .some((column) => column.name === "linked_goal_id"), false, "Feed 不再保存第二份关联事实");
      assert.equal(createLocalFeedApplication(store.db, undefined, fixture.project.project_id).findLinkedGoalItem(fixture.project.project_id, promotedBody.goal_id)?.item_id, "feed-item-test");
      assert.equal(item.read_at, readBody.item.read_at);
    } finally {
      store.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("local executables resolve only to absolute executable files, never through a relative path or PATH entry (C-06)", () => {
  assert.equal(resolveLocalExecutable("/bin/sh", ""), "/bin/sh");
  assert.equal(resolveLocalExecutable("molis-work-no-such-command-xyz", "/bin:/usr/bin"), null);
  assert.equal(resolveLocalExecutable("", "/bin"), null);
  assert.equal(resolveLocalExecutable("/etc/hosts", ""), null);
  assert.equal(resolveLocalExecutable("./sh", "/bin"), null);
  assert.equal(resolveLocalExecutable("bin/sh", "/"), null);
  assert.equal(resolveLocalExecutable("sh\0", "/bin"), null);
  const cwdBin = mkdtempSync(join(tmpdir(), "molis-work-relative-path-"));
  writeFileSync(join(cwdBin, "molis-work-planted"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(cwdBin, "molis-work-planted"), 0o755);
  const previousCwd = process.cwd();
  process.chdir(cwdBin);
  try {
    // `.`, an empty entry and a relative entry all mean the working directory to a shell; none of them is searched.
    assert.equal(resolveLocalExecutable("molis-work-planted", ".::./"), null);
    assert.equal(resolveLocalExecutable("molis-work-planted", `.:${cwdBin}`), join(cwdBin, "molis-work-planted"));
  } finally {
    process.chdir(previousCwd);
  }
});

test("PTY host attaches live sessions and refuses to spawn without a working directory", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "molis-work-pty-host-"));
  let resolveHello: (() => void) | undefined;
  const hello = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("PTY host did not emit hello")), 8_000);
    resolveHello = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  const host = new MolisWorkPtyHost({
    onData: (_panelId, data) => {
      if (data.includes("hello")) resolveHello?.();
    },
    onExit: () => undefined,
  });
  try {
    assert.equal(host.alive("p1"), false);
    assert.deepEqual(
      host.spawn({ panelId: "p1", attachOnly: true }),
      { attached: false, started: false, replay: "" },
    );
    assert.throws(
      () => host.spawn({ panelId: "p1", command: "/bin/sh" }),
      { code: "actions.unavailable", text_key: "workbench.runtime-host.error.directory-required" },
    );
    const started = host.spawn({
      panelId: "p1",
      command: "/bin/sh",
      args: ["-c", "printf hello; exec cat"],
      cwd,
      cols: 80,
      rows: 24,
    });
    assert.equal(started.started, true);
    assert.equal(started.attached, false);
    await hello;
    const attached = host.spawn({ panelId: "p1", attachOnly: true, cols: 80, rows: 24 });
    assert.equal(attached.attached, true);
    assert.equal(attached.started, false);
    assert.match(attached.replay, /hello/);
    assert.equal(host.alive("p1"), true);
    host.kill("p1");
    assert.equal(host.alive("p1"), false);
    assert.deepEqual(
      host.spawn({ panelId: "p1", attachOnly: true }),
      { attached: false, started: false, replay: "" },
    );
  } finally {
    host.killAll();
  }
});

test("local PTY socket auths with the page token and attaches to a terminal the Host started", async () => {
  const served = await servePty();
  try {
    const foreign = served.track(new WebSocket(served.url, { origin: "http://example.com" }));
    await new Promise<void>((resolve, reject) => {
      foreign.once("error", () => resolve());
      foreign.once("open", () => reject(new Error("cross-origin pty upgrade should fail")));
    });

    const unauthed = served.track(new WebSocket(served.url));
    await new Promise<void>((resolve, reject) => {
      unauthed.once("open", () => resolve());
      unauthed.once("error", (error) => reject(error));
    });
    const denied = waitForPtyMessage(unauthed, (value) => value.type === "error", "unauthed-error");
    unauthed.send(JSON.stringify({ type: "spawn", panelId: "denied", attachOnly: true }));
    assert.equal((await denied).message, pageText("zh")("common.error.forbidden"), "the refusal shows the dictionary words for a forbidden request, not the diagnostic");

    const socket = await served.open();
    // The output reaches the channel live, or as the replay of the attach when it came first.
    const echoed = waitForPtyMessage(socket, (value) => (value.type === "data" && String(value.data).includes("hello"))
      || (value.type === "spawned" && String(value.replay ?? "").includes("hello")), "echo");
    await startAndAttach(served, socket, { panelId: "smoke", command: "/bin/sh", args: ["-c", "printf hello; exec cat"] });
    await echoed;
    const attached = waitForPtyMessage(socket, (value) => value.type === "spawned" && value.panelId === "smoke" && value.attached === true, "attached");
    socket.send(JSON.stringify({ type: "spawn", panelId: "smoke", attachOnly: true, cols: 80, rows: 24 }));
    assert.match(String((await attached).replay), /hello/);
    socket.send(JSON.stringify({ type: "kill", panelId: "smoke" }));
  } finally {
    await served.close();
  }
});

test("a spawn without a panel or without attachOnly is refused, and a command not on the PATH starts nothing", async () => {
  const served = await servePty();
  try {
    const socket = await served.open();

    const missingPanel = waitForPtyMessage(socket, (value) => value.type === "error" && value.message === pageText("zh")("common.error.invalid"), "missing-panel");
    socket.send(JSON.stringify({ type: "spawn", attachOnly: true }));
    await missingPanel;

    // The socket only attaches (S-103 ⑦): a page that names a command starts nothing.
    const startRefused = waitForPtyMessage(socket, (value) => value.type === "error" && value.panelId === "page-start", "page-start");
    socket.send(JSON.stringify({ type: "spawn", panelId: "page-start", command: "/bin/sh" }));
    assert.equal((await startRefused).message, pageText("zh")("common.error.invalid"), "a page that names a command is refused in the invalid-request words");
    assert.equal(served.pty.alive("page-start"), false);

    // The Host looks a name up on its PATH before anything is started (S-103 ⑤).
    assert.throws(() => served.pty.spawn({ panelId: "missing", command: "molis-work-no-such-command", cwd: served.home }), {
      code: "actions.unavailable", text_key: "workbench.runtime-host.error.command-missing", text_args: { command: "molis-work-no-such-command" },
    });
    assert.equal(served.pty.alive("missing"), false);
  } finally {
    await served.close();
  }
});

// The login environment is read in the background; a lookup made right after a cold start waits for it, so a program only the login
// shell's PATH reaches (`~/.bun/bin/claude`) is found by external sessions and terminals alike (#2535 review). A fresh process stands for
// the cold start: its login environment has not been read yet. Without a login shell there is no login PATH to find.
test("external sessions and terminals look programs up on the login shell's PATH right after a cold start", { skip: !existsSync("/bin/zsh") && "no login shell" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "molis-login-path-")));
  try {
    const loginBin = join(root, "login-bin");
    mkdirSync(loginBin);
    writeFileSync(join(root, ".zprofile"), `export PATH=${JSON.stringify(loginBin)}:"$PATH"\n`);
    writeFileSync(join(loginBin, "qwen"), [
      `#!${process.execPath}`,
      `if (process.argv.includes("--version")) { console.log("qwen-code 0.14.0"); process.exit(0); }`,
      `console.log(JSON.stringify({ path: process.env.PATH }));`,
    ].join("\n"));
    chmodSync(join(loginBin, "qwen"), 0o755);
    const child = [
      `const { localSearchPath, buildPtyEnvironment } = await import(${JSON.stringify(import.meta.resolve("@molis-ai/molis-work-service-runtime-host"))});`,
      `const { createHostSessionsPorts } = await import(${JSON.stringify(import.meta.resolve("@molis-ai/molis-work-app-local-host"))});`,
      `const ports = createHostSessionsPorts(${JSON.stringify(join(root, "molis-home"))}, () => undefined, () => {}, { homeRoot: ${JSON.stringify(root)} });`,
      `const session = await ports.commands.run("qwen-code", ["sessions", "list", "--json"], AbortSignal.any([]));`,
      `const searchPath = await localSearchPath();`,
      `console.log(JSON.stringify({ session, searchPath, terminalPath: buildPtyEnvironment().PATH }));`,
    ].join("\n");
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", child], {
      cwd: root, encoding: "utf8", env: { HOME: root, PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }, timeout: 60_000,
    });
    const result = JSON.parse(output.trim().split("\n").at(-1) ?? "") as { session: { exit_code: number; stdout: string }; searchPath: string; terminalPath: string };
    assert.equal(result.session.exit_code, 0, "the session lookup found the program only the login PATH reaches");
    assert.ok((JSON.parse(result.session.stdout) as { path: string }).path.split(":").includes(loginBin));
    assert.ok(result.searchPath.split(":").includes(loginBin));
    assert.ok(result.terminalPath.split(":").includes(loginBin));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isolated PTY PATH can start Grok Build help", async (t) => {
  const env = buildPtyEnvironment();
  const grok = resolveLocalExecutable("grok", env.PATH ?? "");
  if (!grok) {
    t.skip("grok CLI 未安装，跳过 Grok Build 启动验证");
    return;
  }
  assert.match(grok, /^\/.*grok$/);

  const served = await servePty();
  try {
    const socket = await served.open();
    const usage = /(--resume|-r\b|Usage|usage)/i;
    const help = waitForPtyMessage(socket, (value) => (value.type === "data" && usage.test(String(value.data)))
      || (value.type === "spawned" && usage.test(String(value.replay ?? ""))), "grok-help", 12_000);
    await startAndAttach(served, socket, { panelId: "grok-help", command: "grok", args: ["--help"] });
    await help;
    socket.send(JSON.stringify({ type: "kill", panelId: "grok-help" }));
  } finally {
    await served.close();
  }
});

// SSC-24: every project has an output directory; it is not made with the project, and preparing it for writing makes it.
// SSC-21: with `outputs` a symbolic link out of the Home, preparing it is refused and nothing is made outside the Home.
test("a new project's default output directory is made when first prepared for writing; a symbolic-linked outputs is refused", async () => {
  const root = mkdtempSync(join(tmpdir(), "molis-work-desktop-nows-"));
  const homeDirectory = join(root, "home"), outside = join(root, "outside");
  mkdirSync(homeDirectory);
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  try {
    const projectId = (await catalog.createProject({ display_name: "无目录项目", actor_id: "test-user" })).project_id;
    const linkedId = (await catalog.createProject({ display_name: "默认位置是链接", actor_id: "test-user" })).project_id;
    const output = catalog.defaultDirectory(projectId).canonical_path;
    const linkedOutput = catalog.defaultDirectory(linkedId).canonical_path;
    assert.equal(existsSync(output), false, "the default output directory is not made with the project");

    catalog.prepareWorkspaceDirectory(projectId, catalog.defaultOutputDirectoryId(projectId), "write");
    assert.equal(statSync(output).isDirectory(), true, "preparing it for writing made the default output directory");

    // The Home's `outputs` replaced by a link out of the Home: the folder it would make is refused, and nothing is made there.
    const outputs = dirname(linkedOutput);
    rmSync(outputs, { recursive: true, force: true });
    mkdirSync(outside);
    symlinkSync(outside, outputs);
    assert.throws(
      () => catalog.prepareWorkspaceDirectory(linkedId, catalog.defaultOutputDirectoryId(linkedId), "write"),
      { code: "catalog.project_storage_invalid" },
    );
    assert.deepEqual(readdirSync(outside), [], "nothing is made outside the Home");
  } finally {
    catalog.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a terminal starts with PWD at its working directory, and an attach starts nothing", async () => {
  const served = await servePty();
  const cwd = mkdtempSync(join(tmpdir(), "molis-work-pty-pwd-"));
  try {
    const socket = await served.open();

    const attachedMiss = waitForPtyMessage(
      socket,
      (value) => value.type === "spawned" && value.panelId === "pty-attach" && value.attached === false && value.started === false,
      "attach-miss",
    );
    socket.send(JSON.stringify({ type: "spawn", panelId: "pty-attach", attachOnly: true, cols: 80, rows: 24 }));
    await attachedMiss;
    assert.equal(served.pty.alive("pty-attach"), false);

    const workspace = realpathSync.native(cwd);
    const cwdPrinted = waitForPtyMessage(socket, (value) => (value.type === "data" && String(value.data).includes(workspace))
      || (value.type === "spawned" && String(value.replay ?? "").includes(workspace)), "pwd");
    await startAndAttach(served, socket, { panelId: "pwd", command: "/bin/sh", args: ["-c", 'printf "%s" "$PWD"; exec cat'], cwd });
    await cwdPrinted;
  } finally {
    await served.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("killing a terminal on the PTY channel stops its process on the server", async () => {
  const served = await servePty();
  try {
    const socket = await served.open();
    const attached = await startAndAttach(served, socket, { panelId: "kill", command: "/bin/cat" });
    assert.equal(attached.attached, true);
    socket.send(JSON.stringify({ type: "kill", panelId: "kill" }));
    const closed = shippedPagePack("workbench", "zh").messages["workbench.runtime-host.error.terminal-gone"];
    const writeError = waitForPtyMessage(
      socket,
      (value) => value.type === "error" && value.panelId === "kill" && value.message === closed,
      "write-after-kill",
    );
    socket.send(JSON.stringify({ type: "write", panelId: "kill", data: "x" }));
    await writeError;
  } finally {
    await served.close();
  }
});

test("control token persists in the Molis Work home across server restarts", () => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-work-web-token-"));
  const first = resolveWebControlToken({ homeDirectory });
  const second = resolveWebControlToken({ homeDirectory });
  assert.equal(first, second);
  assert.match(first, /^[A-Za-z0-9_-]{32,}$/);
  const stored = readFileSync(join(homeDirectory, WEB_CONTROL_TOKEN_RELATIVE_PATH), "utf8").trim();
  assert.equal(stored, first);
});

// T-114 (PG-094 ②): a plugin's work surface is its id. Goals had the one alias (`goals` → `goal`) and the four
// functions that turned one into the other; with them gone, Goals is no different from any other plugin here.
const surfacePages = async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-surface-id-"));
  const databasePath = join(directory, "demo.db");
  await seedDemoGoals(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  try {
    const view = buildMolisWorkWebView(store, new GoalProjectApplication(store), { databasePath, projectId: DEMO_PROJECT_ID, demo: true });
    return { desktop: renderMolisWorkWeb(view), directGoal: renderMolisWorkWeb(view, view.goals[0]!.goal.goal_id) };
  } finally {
    store.close();
  }
};

test("RAC-1930 each plugin button opens its own surface and Goals displays its name", async () => {
  const { desktop } = await surfacePages();
  const buttons = [...desktop.matchAll(/<button[^>]*\bdata-plugin-id="([^"]+)"[^>]*\bdata-work-surface-open="([^"]+)"/g)];
  assert.ok(buttons.some(([, id, surface]) => id === builtinPluginUuid("goals") && surface === GOALS_PLUGIN_ID), "Goals owns its link");
  for (const [, id, surface] of buttons) assert.equal(surface, id, `the button opens ${id}`);
  assert.match(desktop, new RegExp(String.raw`data-work-surface="${GOALS_PLUGIN_ID}" data-work-surface-label="Goals"`));
  assert.doesNotMatch(desktop, /data-work-surface(?:-open)?="goal"/);
});

test("RAC-1931 the workbench's scripts and styles, Goals' own client parts included, say `goal` only as an object kind, never as a surface", () => {
  const scripts = [renderMolisWorkWorkbenchClientScript(), renderMolisWorkWorkbenchStylesheet()].join("\n");
  const surfaceGoal = /(?:Surface|surface|SURFACE)\b[^;\n]{0,40}"goal"(?!s)|"goal"(?!s)[^;\n]{0,25}(?:Surface|surface)|surface(?:-open)?=\\?"goal\\?"/g;
  assert.deepEqual([...scripts.matchAll(surfaceGoal)].map(([hit]) => hit), []);
  assert.doesNotMatch(scripts, /SURFACE_OVERRIDES|pluginForSurface|(?<!\.)\bpluginSurface\s*(?:\(|=)/);
  assert.match(scripts, /dataset\.pluginSurface/, "registered surface metadata is distinct from a surface-name mapper");
});

test("RAC-1933 a page opened on a Goal starts on the Goals surface", async () => {
  const { directGoal } = await surfacePages();
  assert.match(directGoal, new RegExp(String.raw`data-desktop-surface="${GOALS_PLUGIN_ID}"`));
});

// RAC-2707/RAC-2709 (BL-121 ②), T-137 and decision 77: the Feed start route, the old Host and Goals prompt routes and the
// platform work-terminal prompt route are all gone; none of them answers, with or without the removed feed_item_id query.
test("RAC-2707/RAC-2709 the Feed start route is gone and no advance-prompt route answers, with or without feed_item_id", async () => {
  const fixture = await catalogFixture();
  addProjectFeedItem(fixture.project, "feed-item-chain");
  const server = createMolisWorkWebServer({ homeDirectory: fixture.homeDirectory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const prefix = `/projects/${encodeURIComponent(fixture.project.project_id)}`;
    const start = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/feed-item-chain/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(start.status, 400, "the start route is not an item action any more");
    assert.deepEqual(await start.json(), { error: pageText("zh")("common.error.invalid"), code: "feed.request_invalid", text_key: "common.error.invalid" }, "an unknown item action is refused as an invalid request");

    const promoted = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/feed-item-chain/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(promoted.status, 200);
    const { goal_id: goalId } = await promoted.json() as { goal_id: string };
    const retired = await webFetch(`${origin}${prefix}/api/goals/${encodeURIComponent(goalId)}/advance-prompt`);
    assert.equal(retired.status, 404, "the Host prompt route was removed by T-137");
    const retiredGoalsRoute = await webFetch(`${origin}${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/advance-prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(retiredGoalsRoute.status, 404, "Goals' own advance-prompt route was retired by PEQ-17");
    // The platform work-terminal prompt route (with and without `?feed_item_id`) went with the object work terminal.
    await assertWorkTerminalRoutesGone(origin, fixture.project.project_id, goalId);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

// RAC-2707/RAC-2709 follow-up (BL-121 ②): the removed client chain leaves no marker behind; a re-added branch would be a
// regression on the same promise, so the rendered workbench script must stay free of it.
test("the workbench client no longer carries the removed Feed start chain", () => {
  const client = renderMolisWorkWorkbenchClientScript();
  assert.doesNotMatch(client, /feed-start|feedStartRequested|molis-work-feed-runtime-autofill:/u);
});

test("Inbox Message save and promote survives a Web restart without duplicating its Goal", async () => {
  const fixture = await catalogFixture();
  const inboxCatalog = await openMolisWorkProjectCatalog({ homeDirectory: fixture.homeDirectory });
  try {
    if (!inboxCatalog.listProjectPlugins(fixture.project.project_id).includes(builtinPluginUuid("inbox"))) {
      inboxCatalog.addProjectPlugin({ project_id: fixture.project.project_id, plugin_id: builtinPluginUuid("inbox"), actor_id: "test-user" });
    }
    await recordProjectEnabledConsentAtHome(fixture.homeDirectory, fixture.project.project_id, inboxCatalog.listProjectPlugins(fixture.project.project_id));
  }
  finally { inboxCatalog.close(); }
  const itemId = "inbox-restart-test";
  addProjectFeedItem(fixture.project, itemId, { openInbox: true });
  const prefix = `/projects/${encodeURIComponent(fixture.project.project_id)}`;
  let goalId = "";
  let revision = 1;

  const firstServer = createMolisWorkWebServer({ homeDirectory: fixture.homeDirectory });
  await new Promise<void>((resolve) => firstServer.listen(0, "127.0.0.1", resolve));
  try {
    const address = firstServer.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const page = ownerDocument(await (await webFetch(`${origin}${prefix}`)).text(), "data-feed-workbench");
    assert.match(page, new RegExp(`data-feed-entry-id="${itemId}"[^>]*data-feed-entry-type="feed"`));
    assert.doesNotMatch(page, /data-feed-entry-id="inbox:/);
    const listed = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries`);
    assert.equal(listed.status, 200);
    const listedBody = await listed.json() as { items: Array<{ entry_key: string; subject_id: string }> };
    const inboxEntryKey = listedBody.items.find((entry) => entry.subject_id === itemId)?.entry_key;
    assert.ok(inboxEntryKey);

    const completed = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${inboxEntryKey}/status`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    assert.equal(completed.status, 200);
    const completedBody = await completed.json() as { entry: { status: string; revision: number; handling: { status: string; at: string; by: string } | null } };
    assert.equal(completedBody.entry.status, "done");
    assert.equal(completedBody.entry.handling?.status, "done", "the person's handling is recorded");
    // The person's handling is kept apart from the owner's row (S3): the entry keeps the owner's revision.
    assert.equal(completedBody.entry.revision, 1);

    const completedAgain = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${inboxEntryKey}/status`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    assert.equal(completedAgain.status, 200);
    const completedAgainBody = await completedAgain.json() as { entry: { status: string; revision: number; handling: { status: string; at: string; by: string } | null } };
    assert.equal(completedAgainBody.entry.revision, 1);
    assert.deepEqual(completedAgainBody.entry.handling, completedBody.entry.handling, "repeating the same Inbox result records nothing new: the handling, its time and its author, is the first one");

    const reopened = await webFetch(`${origin}${prefix}/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${inboxEntryKey}/status`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "open" }),
    });
    assert.equal(reopened.status, 200);
    const reopenedBody = await reopened.json() as { entry: { status: string; revision: number } };
    assert.equal(reopenedBody.entry.status, "open");
    assert.equal(reopenedBody.entry.revision, 1);

    const saved = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/${itemId}/save`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as { item: { disposition: string; revision: number } };
    assert.equal(savedBody.item.disposition, "saved");
    revision = savedBody.item.revision;

    const promoted = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/${itemId}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(promoted.status, 200);
    const promotedBody = await promoted.json() as {
      goal_id: string;
      created: boolean;
      item: { disposition: string; revision: number };
    };
    goalId = promotedBody.goal_id;
    revision = promotedBody.item.revision;
    assert.equal(promotedBody.created, true);
    assert.equal(promotedBody.item.disposition, "promoted");
  } finally {
    await new Promise<void>((resolve, reject) =>
      firstServer.close((error) => error ? reject(error) : resolve()),
    );
  }

  const restartedServer = createMolisWorkWebServer({ homeDirectory: fixture.homeDirectory });
  await new Promise<void>((resolve) => restartedServer.listen(0, "127.0.0.1", resolve));
  try {
    const address = restartedServer.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const repeated = await webFetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/${itemId}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(repeated.status, 200);
    const repeatedBody = await repeated.json() as {
      goal_id: string;
      created: boolean;
      item: { disposition: string; revision: number };
    };
    assert.equal(repeatedBody.goal_id, goalId, "the restart reuses the Goal the first promotion made");
    assert.equal(repeatedBody.created, false);
    assert.equal(repeatedBody.item.disposition, "promoted");
    assert.equal(repeatedBody.item.revision, revision);
  } finally {
    await new Promise<void>((resolve, reject) =>
      restartedServer.close((error) => error ? reject(error) : resolve()),
    );
  }

  const store = new LocalProjectDatabase(fixture.project.database_path);
  try {
    const goalsApp = new GoalProjectApplication(store);
    const feedDb = feedDatabaseOf(store.db, fixture.project.project_id);
    const item = feedDb.prepare(`
      SELECT title, disposition, read_at FROM feed_items
      WHERE item_id = ?
    `).get(itemId) as {
      title: string;
      disposition: string;
      read_at: string | null;
    };
    const goal = goalsApp.goalsStore.db.prepare(`
      SELECT title FROM goals WHERE goal_id = ?
    `).get(goalId) as { title: string };
    const bindings = goalsApp.goalInputs.list()
      .filter((input) => input.goal_id === goalId && input.source_type === "feed_item" && input.source_ref === `feed-item:${itemId}`);
    const materialCount = feedDb.prepare(`
      SELECT COUNT(*) AS count FROM feed_materials WHERE item_id = ?
    `).get(itemId) as { count: number };
    assert.equal(item.disposition, "promoted");
    assert.equal(item.read_at, null);
    assert.equal(createLocalFeedApplication(store.db, undefined, fixture.project.project_id).findLinkedGoalItem(fixture.project.project_id, goalId, itemId)?.linked_goal_id, goalId);
    assert.ok(goal.title.includes(item.title));
    assert.equal(bindings.length, 1);
    assert.equal(materialCount.count, 1);
  } finally {
    store.close();
  }
});

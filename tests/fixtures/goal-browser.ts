import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { observePluginFrames, pluginFrameBrowser } from "./plugin-frame-browser.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Socket } from "node:net";
import { after, type TestContext } from "node:test";
import type { CleanupScope } from "./ordered-cleanup.js";
import { armPress, ChromeHarness, locateTestChrome, PRESS_ATTEMPTS, pressLanding, pressReadLost, registerChromeCleanup, type CdpListener, type ChromeContext, type PressBox } from "@molis-ai/molis-work-test-kit/browser";
import { addProjectPlugin, createProject, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { MolisWorkLocalHost, type WebServerOptions, BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, projectActionAvailability, recordProjectEnabledConsentAtHome, type LocalWebCatalogRunner } from "@molis-ai/molis-work-app-local-host/testing";
import { catalogFixtureBoard, openFixtureBoard, seedDemoGoals } from "./demo-seed.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer } from "./local-web-core.js";
import { boardSnapshot } from "./goal-application.js";

/** The control token every Goals browser fixture serves with; e2e files that call the server by hand use this one (`controlToken` in the return). */
const CONTROL_TOKEN = "goals-risk-test-control-token-0123456789";
/** The limits stop a hang; they are not speed checks. They are sized for the Linux CI runner, which runs these pages about
 * 2.5 times slower than a development Mac (one command or wait that takes 4 s there takes 10 s here). */
const COMMAND_TIMEOUT_MS = 15_000;
/** How long one cleanup step may take before the fixture reports it and goes on. */
const CLEANUP_LIMIT_MS = 5_000;
/** A shared Home closes every project its cases opened, where a case's own Home closes one. */
const SHARED_CLEANUP_LIMIT_MS = 30_000;
/** Browser-level commands that take a `browserContextId` and otherwise act on Chrome's default context. */
const CONTEXT_COMMANDS = new Set(["Target.createTarget", "Browser.setDownloadBehavior", "Browser.grantPermissions", "Browser.resetPermissions"]);

/** One Chrome that every `openGoalBrowser` call of a test file can share (`webOptions.chrome`); see `sharedGoalChrome`. */
export interface SharedGoalChrome {
  /** Starts Chrome on first use and returns it; `null` when the machine has no Chrome. */
  harness(): Promise<ChromeHarness | null>;
  /** Ends Chrome and removes its profile directory. The file-level `after` hook calls it; calling it again is harmless. */
  close(): Promise<void>;
  /** The temporary directory holding Chrome's profile, once Chrome has started. */
  readonly directory: string | undefined;
  /** Whether a timed-out command reports what kept Node busy (`ChromeConnectOptions.profileTimeouts`). */
  readonly profileTimeouts: boolean;
}

/**
 * One Chrome for a whole test file, so the file starts Chrome once instead of once per test. Each `openGoalBrowser` given it
 * still gets its own Home and its own browser context (cookies, HTTP cache, localStorage and IndexedDB of its own), which
 * the fixture disposes when its test ends. Chrome's profile lives in a temporary directory of the file, not of any Home;
 * the `after` hook this registers ends Chrome and removes that directory when the file ends, whether its tests passed or not.
 * Call it at the top level of the test file. `chromeArgs` and `profileTimeouts` are launch options, so they are given here.
 * The tests of the file must run one at a time (node:test's default): the contexts keep their state apart, but a listener a
 * test adds with `on` hears every page of the Chrome.
 */
export function sharedGoalChrome(options: { readonly executable?: () => string; readonly commandTimeoutMs?: number; readonly chromeArgs?: readonly string[]; readonly profileTimeouts?: boolean } = {}): SharedGoalChrome {
  type Launched = { readonly directory: string; readonly harness: ChromeHarness | null; readonly remove?: () => Promise<void> };
  let started: Promise<Launched> | undefined;
  let closing: Promise<void> | undefined;
  let directory: string | undefined;
  const failures: unknown[] = [];
  const launch = async (): Promise<Launched> => {
    const executable = (options.executable ?? locateTestChrome)();
    if (!executable) return { directory: "", harness: null };
    const profileHome = directory = await realpath(await mkdtemp(join(tmpdir(), "molis-work-goals-chrome-")));
    // The file owns this directory. Register before launch so an interrupted run stops Chrome first.
    const unregister = registerChromeCleanup(() => rmSync(profileHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
    const remove = () => rm(profileHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).then(unregister);
    try {
      return { directory: profileHome, remove, harness: await ChromeHarness.start(profileHome, { executable, profileDirectory: join(profileHome, "chrome-profile"),
        commandTimeoutMs: options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS, profileTimeouts: options.profileTimeouts ?? false, ...(options.chromeArgs ? { extraArgs: options.chromeArgs } : {}) }) };
    } catch (error) {
      // ChromeHarness.start has already ended a Chrome it could not connect to; the start error is the one to report.
      await remove().catch(cleanupError => { failures.push(cleanupError); });
      throw error;
    }
  };
  const retire = async ({ directory: profile, harness, remove }: Launched): Promise<void> => {
    if (!harness) return;
    await boundedCleanup(failures, "shared Chrome exit", profile, () => harness.close());
    if (remove) await boundedCleanup(failures, "shared Chrome profile", profile, remove);
  };
  const shared: SharedGoalChrome = {
    get directory() { return directory; },
    profileTimeouts: options.profileTimeouts ?? false,
    harness() {
      assert.equal(closing, undefined, "the file's shared Chrome has already been closed");
      const current = started ??= launch();
      return current.then(async (launched) => {
        if (!launched.harness?.ended) return launched.harness;
        // Chrome went away during an earlier test (a crash, or a test that closed it): the next test gets a new one
        // instead of failing on the old connection, as it would have with a Chrome of its own.
        const replacement = started === current ? retire(launched).then(launch) : started ?? launch();
        started = replacement;
        return (await replacement).harness;
      });
    },
    close() {
      closing ??= (async () => {
        const launched = await started?.catch(() => undefined);
        if (launched) await retire(launched);
        if (failures.length) throw new AggregateError(failures, "Shared Chrome cleanup failed");
      })();
      return closing;
    },
  };
  after(() => shared.close());
  return shared;
}

/**
 * One Home, Host and web server for several cases of a file in a row, for cases whose time goes into starting them (about six seconds each on CI).
 * Each `openGoalBrowser` given it (`webOptions.home`) still gets a project of its own and, in the file's shared Chrome, a browser context
 * of its own, so no case sees another's page storage, drafts or project. What is the Home's stays from case to case: the personal space, the
 * models, and the list of every project's conversations, so a case that counts conversations counts its own project's. Only the first
 * call's `prepareHome` and server options are used. A case that changes the Home, the Host or the server takes a Home of its own.
 * Call it at the top level of the test file; its `after` hook ends the Home first and Chrome last.
 */
export interface SharedGoalHome {
  readonly chrome: SharedGoalChrome;
  /** Set once the first case has started them. */
  served?: { readonly directory: string; readonly localHost: MolisWorkLocalHost | undefined; readonly server: ReturnType<typeof createSingleHomeTestWebServer>;
    readonly origin: string; readonly frames: ReturnType<typeof observePluginFrames> };
  /** Cleanup of what was started, run when the file ends; `also` runs after the Home's (a model the Home talks to). */
  close?: (failures: unknown[]) => Promise<void>;
  readonly also: Array<() => unknown>;
  /** How many cases the present one has served. */
  cases: number;
}

/** A Home slows down with the projects it has opened: on CI a case took twice as long from about the fifteenth on, and the Home twenty
 * seconds to close. After this many cases the next one starts a new Home. */
const CASES_PER_HOME = 8;

async function closeServices(services: SharedGoalHome["also"], failures: unknown[]) {
  for (const end of services.splice(0)) try { await end(); } catch (error) { failures.push(error); }
}

/** Ends the Home, then what it talked to; what goes wrong is added to `failures`. */
async function retireHome(home: SharedGoalHome, failures: unknown[]): Promise<void> {
  await home.close?.(failures);
  await closeServices(home.also, failures);
  home.close = home.served = undefined;
  home.cases = 0;
}

export function sharedGoalHome(): SharedGoalHome {
  // One hook ends the Home, then what it talked to, then Chrome, and reports at the end: a hook that threw could keep the next from running.
  after(async () => {
    const failures: unknown[] = [];
    await retireHome(home, failures);
    try { await home.chrome.close(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, "Shared Home cleanup failed");
  });
  const home: SharedGoalHome = { chrome: sharedGoalChrome(), also: [], cases: 0 };
  return home;
}

/** Runs one cleanup step, recording a failure or a step that takes longer than its limit instead of throwing. */
async function boundedCleanup(failures: unknown[], name: string, directory: string, action: () => Promise<unknown>, limitMs = CLEANUP_LIMIT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([action(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Browser fixture cleanup timed out: ${name}; ${directory}`)), limitMs);
    })]);
  } catch (error) { failures.push(error); }
  finally { clearTimeout(timer); }
}

/** One isolated project and Chrome profile; no user services or Runtime bindings. */
/** A new Home's personal space starts with Schedule only (batch 108, decision 66): a journey that works there adds the plugin first, as the person does. */
export async function enablePersonalPlugin(web: LocalHostHttpClient, pluginId: string): Promise<void> {
  const { projects } = await web.get<{ projects: Array<{ project_id: string; plugins?: string[] }> }>("/api/settings/project-plugins");
  if (projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID)?.plugins?.includes(pluginId)) return;
  await addProjectPlugin(web, PERSONAL_SPACE_PROJECT_ID, pluginId);
}

export async function openGoalBrowser(t: TestContext, catalogMode: boolean | "empty" | "seeded" | "user" = false, seed: (databasePath: string, projectId?: string) => void | Promise<void> = seedDemoGoals, completion?: HostCompleteText | null,
  functions?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["functions"], workspaceFor?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["workspaceFor"],
  webOptions: Pick<WebServerOptions, "chooseDirectory" | "cloudImLease"> & { prepareHome?: (homeDirectory: string, scope: CleanupScope) => void | Promise<void>; projectPlugins?: readonly string[];
    /** The file's shared Chrome: this call then opens its page in a browser context of its own instead of starting Chrome. */
    chrome?: SharedGoalChrome;
    /** The file's shared Home, with its Chrome: this call then adds a project to it instead of starting a Home. Only with `"user"`. */
    home?: SharedGoalHome;
    /** Fail closed instead of skipping when Chrome is unavailable. Defaults to `true` when `process.env.CI` is set. */
    requireChrome?: boolean } = {},
  pluginFixtures?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["pluginFixtures"], chromeArgs?: readonly string[], profileTimeouts = false) {
  const sharedHome = webOptions.home, services = sharedHome?.also ?? [];
  if (sharedHome && sharedHome.cases >= CASES_PER_HOME) {
    const failures: unknown[] = [];
    await retireHome(sharedHome, failures);
    if (failures.length) throw new AggregateError(failures, "Shared Home cleanup failed");
  }
  const served = sharedHome?.served;
  if (sharedHome) {
    sharedHome.cases += 1;
    assert.ok(catalogMode === "user" && completion === undefined && !functions && !workspaceFor && !pluginFixtures, "a shared Home serves plain project cases");
    webOptions = { ...webOptions, chrome: sharedHome.chrome };
  }
  const requested = process.env.MOLIS_WORK_TEST_CHROME;
  const chrome = locateTestChrome();
  const requireChrome = webOptions.requireChrome ?? Boolean(process.env.CI);
  if (requireChrome && requested && chrome !== requested) {
    assert.fail(`The configured MOLIS_WORK_TEST_CHROME (${requested}) must exist; no system-browser fallback`);
  }
  if (!chrome) {
    if (requireChrome) assert.fail("Chrome is required for Goals UI E2E (set MOLIS_WORK_TEST_CHROME to a dedicated test browser)");
    t.skip("Chrome is required for Goals UI E2E");
    return null;
  }
  // The Host keys its in-process registries by the real Home path. On macOS tmpdir() can contain a symlink.
  const directory = served?.directory ?? await realpath(await mkdtemp(join(tmpdir(), "molis-work-goals-browser-")));
  let store: LocalProjectDatabase | undefined;
  let localHost = served?.localHost;
  let harness: ChromeHarness | undefined;
  let context: ChromeContext | undefined;
  const sharedListeners: (() => void)[] = [];
  let server = served?.server;
  const connections = new Set<Socket>();
  const closeHome = async (failures: unknown[]) => {
    const cleanup = (name: string, action: () => Promise<unknown>) => boundedCleanup(failures, name, directory, action, sharedHome ? SHARED_CLEANUP_LIMIT_MS : CLEANUP_LIMIT_MS);
    await cleanup("HTTP server", async () => {
      // The factory owns resources before listen(), including when Chrome startup fails.
      if (!server) return;
      const closed = new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      // Upgraded sockets are not covered by closeAllConnections.
      for (const connection of connections) connection.destroy();
      await closed;
    });
    await cleanup("Local Host", async () => { await localHost?.close(); });
    await cleanup("project database", async () => { store?.close(); });
    // BROWSER-CLEAN-01: retry only this fixture's temporary Home; the 5s bound and final AggregateError still apply.
    await cleanup("temporary Home", () => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  };
  if (sharedHome && !served) {
    // A start that failed is cleaned up too, after a later case has started again.
    const earlier = sharedHome.close;
    sharedHome.close = async failures => { await earlier?.(failures); await closeHome(failures); };
  }
  t.after(async () => {
    const failures: unknown[] = [];
    const cleanup = (name: string, action: () => Promise<unknown>) => boundedCleanup(failures, name, directory, action);
    if (webOptions.chrome) {
      // The file's Chrome stays for the next test: this test's listeners stop and its context (pages, cookies, cache,
      // storage) is disposed. The file's `after` hook ends Chrome.
      for (const stop of sharedListeners) stop();
      await cleanup("browser context", async () => { await context?.close(); });
    } else {
      // The harness waits for Chrome's `exit` (never `close`: helpers can inherit stderr), forces it after a second
      // and releases the pipe.
      await cleanup("Chrome exit", async () => { await harness?.close(); });
    }
    if (!sharedHome) {
      await closeHome(failures);
      await closeServices(services, failures);
    }
    if (failures.length) throw new AggregateError(failures, "Browser fixture cleanup failed");
  });
  let databasePath = join(directory, "fixture.db");
  let projectId: string | null = null;
  if (served) {
    const web = new LocalHostHttpClient({ origin: served.origin, controlToken: CONTROL_TOKEN });
    const project = await createProject(web, "目录交互验证");
    for (const plugin of webOptions.projectPlugins ?? []) await addProjectPlugin(web, project.project_id, builtinPluginUuid(plugin));
    databasePath = project.database_path;
    projectId = project.project_id;
    // The project list starts on the project opened last, so this one is opened once, as a person who made it would.
    const opened = await fetch(`${served.origin}/projects/${encodeURIComponent(projectId)}/`);
    assert.equal(opened.status, 200, "the new project opens");
    await opened.text();
  } else if (catalogMode === true || catalogMode === "seeded" || catalogMode === "user") {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
    try {
      if (catalogMode === "seeded" || catalogMode === "user") {
        const project = await catalog.createProject({ display_name: "目录交互验证", actor_id: "browser-test" });
        // What the person added to the project themselves (a new project enables no plugin of its own, batch 107).
        for (const plugin_id of (webOptions.projectPlugins ?? []).map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "browser-test" });
        if (catalogMode === "seeded") {
          // Work Brief fills the project's home with its brief (WBR-22), so the seeded project keeps the basic home the journeys
          // here walk; the tests of Work Brief add it themselves (tests/work-brief-page.e2e.test.ts), as the demo project does.
          for (const plugin_id of BUILTIN_PLUGIN_IDS.filter(id => id !== builtinPluginUuid("work-brief"))) {
            catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "browser-test" });
          }
        }
        databasePath = project.database_path;
        projectId = project.project_id;
      } else {
        const project = await catalog.createProject({ display_name: "Molis Work 示例项目", actor_id: "browser-test" });
        for (const plugin_id of BUILTIN_PLUGIN_IDS.filter(id => id !== builtinPluginUuid("diff") && id !== builtinPluginUuid("git") && id !== builtinPluginUuid("work-brief"))) {
          catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "browser-test" });
        }
        databasePath = project.database_path;
        projectId = project.project_id;
      }
      // The person turned these plugins on, as the product's own entries record it (决定 70 行为即授权; batch 113 P3): their agreement to the services those plugins use only on a stored allow.
      await recordProjectEnabledConsentAtHome(directory, projectId!, catalog.listProjectPlugins(projectId!));
    } finally { catalog.close(); }
    // A created project's database is replaced by the seed, under the project's own id.
    if (projectId) {
      await rm(databasePath, { force: true });
      await rm(`${databasePath}-wal`, { force: true });
      await rm(`${databasePath}-shm`, { force: true });
      await rm(join(dirname(databasePath), "libraries"), { recursive: true, force: true });
      await seed(databasePath, projectId);
    }
  } else if (catalogMode === "empty") {
    await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
    await seed(databasePath);
  } else databasePath = await catalogFixtureBoard(directory, seed);
  // T405-FULL-01: initial setup owns the Home only before the serving Host is created.
  const { prepareHome, projectPlugins: _projectPlugins, chrome: _sharedChrome, home: _sharedHome, ...serverOptions } = webOptions;
  if (!served) await prepareHome?.(directory, { after: done => { services.push(done); } });
  // The observer of a project the catalog lists (the fixture board is one too) must use the managed mode before it can hold a SQLite connection open.
  // A running Host owns its Home's storage, so a case that joins it cannot look into its project's database beside it.
  if (served) store = new Proxy({} as LocalProjectDatabase, { get() { throw new Error("A case in a shared Home reads through the product: its project's database is not open here"); } });
  else if (catalogMode !== "empty") store = openFixtureBoard(directory, databasePath);
  else store = new LocalProjectDatabase(databasePath);
  if (completion !== undefined || functions || workspaceFor || pluginFixtures) {
    localHost = new MolisWorkLocalHost({ homeDirectory: directory, completeText: completion, functions, workspaceFor, pluginFixtures,
      ...(projectId ? { actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), directory) } : {}) });
    const withCatalog: LocalWebCatalogRunner = localHost.configurePersonalPlanning(directory,
      localHost.ensureWebCatalog(directory, openMolisWorkProjectCatalog).withCatalog);
  }
  server ??= createSingleHomeTestWebServer({ ...(catalogMode ? {} : { databasePath, projectId: DEMO_PROJECT_ID }), homeDirectory: directory, ...(localHost ? { localHost } : {}),
    controlToken: CONTROL_TOKEN, ...serverOptions });
  const frames = served?.frames ?? observePluginFrames(server), { setFrameInitScript, observePageClient } = frames;
  if (!served) server.on("connection", connection => {
    connections.add(connection);
    connection.once("close", () => connections.delete(connection));
  });
  if (webOptions.chrome) assert.ok(!chromeArgs && !profileTimeouts, "with a shared Chrome, give chromeArgs and profileTimeouts to sharedGoalChrome");
  const browser = webOptions.chrome ? await webOptions.chrome.harness() ?? assert.fail("the shared Chrome found no Chrome after the fixture did")
    : await ChromeHarness.start(directory, { executable: chrome, commandTimeoutMs: COMMAND_TIMEOUT_MS, profileTimeouts, ...(chromeArgs ? { extraArgs: chromeArgs } : {}) });
  if (webOptions.chrome) context = await browser.context();
  else harness = browser;
  /** A page load may take far longer than any other command: the first workbench view draws every plugin frame at once. */
  async function command<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = method === "Page.navigate" || method === "Page.reload" ? 60_000 : undefined): Promise<T> {
    // With a shared Chrome, the browser-level calls that act on a context (new tabs, downloads, permissions) act on this
    // test's context unless the caller names one, so they stay inside it and end with it.
    if (context && !sessionId && CONTEXT_COMMANDS.has(method) && params.browserContextId === undefined) params = { ...params, browserContextId: context.browserContextId };
    try { return await browser.command<T>(method, params, sessionId, timeoutMs); }
    catch (error) {
      if ((profileTimeouts || webOptions.chrome?.profileTimeouts) && error instanceof Error && "diagnostics" in error) {
        t.diagnostic(JSON.stringify({ method, error: error.message, cause: error.cause, diagnostics: error.diagnostics }));
      }
      throw error;
    }
  }
  if (!served) await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  await (await fetch(origin + "/health")).text();
  if (sharedHome && !served) sharedHome.served = { directory, localHost, server, origin, frames };
  const before = served ? {} as ReturnType<typeof boardSnapshot> : boardSnapshot(store, projectId ?? DEMO_PROJECT_ID);
  const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  await command("Target.activateTarget", { targetId });
  await command("Page.enable", {}, sessionId);
  // Reproducing the slower Linux CI runner on a development machine: MOLIS_WORK_TEST_CPU_THROTTLE=3 runs the page three times slower.
  const throttle = Number(process.env.MOLIS_WORK_TEST_CPU_THROTTLE ?? "");
  if (throttle > 1) await command("Emulation.setCPUThrottlingRate", { rate: throttle }, sessionId);
  const { result: { value: windowInsets } } = await command<{ result: { value: { width: number; height: number } } }>("Runtime.evaluate", {
    expression: "({width:Math.max(0,outerWidth-innerWidth),height:Math.max(0,outerHeight-innerHeight)})", returnByValue: true,
  }, sessionId);
  async function setViewport(width: number, height: number, mobile = false): Promise<void> {
    // Emulation alone leaves the native window small: pointer events outside it can miss plugin frames.
    // Size this window for the current scenario before applying its layout and mobile emulation.
    const { windowId } = await command<{ windowId: number }>("Browser.getWindowForTarget", { targetId });
    // Bounds include Chrome's native frame; emulation describes only its content viewport.
    await command("Browser.setWindowBounds", { windowId, bounds: { width: width + windowInsets.width, height: height + windowInsets.height } });
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile }, sessionId);
  }
  // The product shows tool names by default; these journeys measure content at a given width, so they
  // start from the icon rail unless a test chooses otherwise.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "try { if (localStorage.getItem('molis-work-navigation-labels') === null) localStorage.setItem('molis-work-navigation-labels', 'false'); } catch {}" }, sessionId);
  // This fixture selects one business Home, without an installation account owner. Supply its explicit unconfigured
  // account/sync facts instead of mistaking absent installation routes for a production account failure.
  // Real Auth tests navigate to a different installation origin; those requests keep their actual transport and authority.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const original = window.fetch.bind(window), fixtureOrigin = ${JSON.stringify(origin)};
    window.fetch = (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request ? request.url : String(input), location.href);
      const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase();
      if (url.origin === fixtureOrigin && method === 'GET') {
        if (url.pathname === '/api/personal/status') return Promise.resolve(Response.json({ configured: false, identity: null, ready: true, space: 'local' }));
        if (url.pathname === '/api/sync') return Promise.resolve(Response.json({ available: false, reason: '本地工作空间不参与同步，请先切换到个人云空间。' }));
      }
      return original(input, init);
    };
  }` }, sessionId);
  async function evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function waitFor(expression: string, timeoutMs = 10_000): Promise<void> {
    const result = await command<{ result: { value: unknown }; exceptionDetails?: unknown }>("Runtime.evaluate", { expression: `new Promise((resolve, reject) => {
      const deadline = Date.now() + ${timeoutMs};
      const check = () => { if (${expression}) resolve(true); else if (Date.now() >= deadline) reject(new Error('DOM condition timeout: ' + ${JSON.stringify(expression.slice(0, 200))} + '; toast=' + document.querySelector('[data-toast]')?.textContent + '; focused=' + document.activeElement?.outerHTML.slice(0,300))); else setTimeout(check, 16); }; check();
    })`, awaitPromise: true, returnByValue: true }, sessionId, timeoutMs + 2_000);
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
  }
  /** No shown plugin surface is still loading its client; one whose client failed to load shows its own retry. */
  const SURFACES_SETTLED = `!document.querySelector('[data-ui-client-state="loading"]')
    && ![...document.querySelectorAll('[data-deferred-surface]')].some(surface => !surface.closest('[hidden]') && surface.dataset.uiClientState !== 'failed')`;
  async function click(selector: string, options: { allowDisabled?: boolean } = {}): Promise<void> {
    // Negative interaction tests may deliberately press a disabled control; visibility and hit checks still apply.
    // A person waits while a plugin surface they opened is still loading its client (#150): it is inert until then.
    await waitFor(SURFACES_SETTLED, 10_000);
    // Open the owning panel with the same hit-tested press as its entries.
    const opener = await evaluate<string | null>(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      const panel = node?.closest('[data-bar-panel]');
      if (node?.closest('[data-project-actions][hidden]')) return '[data-project-more]';
      if (panel?.hidden) return '[data-bar-menu="' + panel.dataset.barPanel + '"]';
      if (node?.closest('#mw-account-menu[hidden]')) return '[data-bar-you]';
      if (node?.closest('[data-work-pop][hidden]')) return '[data-work-state]';
      return null;
    })()`);
    if (opener) await click(opener);
    // The page may still move between measuring and pressing (a line that shows and hides above the target, a row sliding in): right
    // before pressing, the target must still be where it was measured and what is under the point (`armPress`); otherwise measure again.
    let box: PressBox & { covered: boolean };
    for (let attempt = 1; ; attempt++) {
      box = await evaluate<PressBox & { covered: boolean }>(`(async () => { let element = document.querySelector(${JSON.stringify(selector)});
        if (!element) throw new Error('Missing click target: ' + ${JSON.stringify(selector)});
        // Reach an entry the way a person would: the side panel, the full plugin list, a collapsed source drawer, or the menu it sits in.
        // Each step looks at the current state, so it is safe to repeat (a list closing from the previous choice, say).
        const reveal = (element) => {
          // An entry of the conversation's 「…」 is reached by opening that menu (36A-3: 另起一件、全部工作、详情 moved into it).
          const moreMenu = element.closest('[data-assistant-more-menu]');
          if (moreMenu && moreMenu.hidden) document.querySelector('[data-assistant-more]')?.click();
          const sourceRail = element.closest('[data-feed-source-rail]');
          if (sourceRail && !sourceRail.getClientRects().length) sourceRail.parentElement?.querySelector('[data-feed-rail-toggle]')?.click();
          const menu = element.closest('details:not([open])');
          if (menu && !menu.querySelector(':scope > summary')?.contains(element)) menu.querySelector(':scope > summary')?.click();
        };
        reveal(element);
        await new Promise(resolve => requestAnimationFrame(resolve));
        // A background refresh can disable and replace a button after the caller's ready check. Wait at most 5 s,
        // reacquiring the current node after layout, before sending any pointer event (ASC-83, ASC-84; renumbered from duplicate ASC-38, ASC-39).
        const deadline = performance.now() + 5_000;
        while (true) {
          element = document.querySelector(${JSON.stringify(selector)});
          if (!element) throw new Error('Click target disappeared: ' + ${JSON.stringify(selector)});
          reveal(element);
          if (element.getClientRects().length) {
            element.scrollIntoView({block:'nearest',behavior:'instant'});
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            element = document.querySelector(${JSON.stringify(selector)});
            if (!element) throw new Error('Click target disappeared: ' + ${JSON.stringify(selector)});
            const rect = element.getBoundingClientRect();
            if (rect.width && rect.height && (${options.allowDisabled === true} || !element.matches(':disabled'))) {
              const hit = document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
              return {x:rect.x,y:rect.y,width:rect.width,height:rect.height,covered:!element.contains(hit)};
            }
          }
          if (performance.now() >= deadline) throw new Error((element.matches(':disabled') ? 'Disabled' : 'Hidden') + ' click target: ' + ${JSON.stringify(selector)});
          await new Promise(resolve => setTimeout(resolve, 33));
        } })()`);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      if (box.covered) {
        // What shows only while the pointer is on its row (a row's own buttons) shows once the pointer is there, as for a person;
        // what is still covered then really is.
        await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
        const hit = await evaluate<string | null>(`(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const element = document.querySelector(${JSON.stringify(selector)}); const hit = document.elementFromPoint(${point.x}, ${point.y});
          if (!element || element.contains(hit)) return null;
          const style = getComputedStyle(element), rect = element.getBoundingClientRect();
          return (hit?.outerHTML.slice(0, 400) ?? 'nothing') + ' (target: pointer-events ' + style.pointerEvents + ', visibility ' + style.visibility
            + ', rect ' + [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(',') + ', viewport ' + innerWidth + 'x' + innerHeight
            // Where the target sits in its scroll boxes: a click that scrolled nothing says which ancestor could not.
            + ', ancestors ' + (() => { const boxes = []; for (let box = element.parentElement; box && boxes.length < 12; box = box.parentElement) {
                const box_style = getComputedStyle(box); boxes.push(String(box.className || box.tagName).split(' ')[0] + '[overflow-y ' + box_style.overflowY + ', client ' + box.clientHeight + ', scroll ' + box.scrollHeight + ', top ' + Math.round(box.scrollTop) + ']'); }
              return boxes.join(' > '); })() + ')'; })()`);
        // Something sliding in can cover the target for a moment: measure again, and only a target still covered at the last try is.
        if (hit !== null) { if (attempt === PRESS_ATTEMPTS) throw new Error("Click target " + selector + " is covered by " + hit); continue; }
      }
      // Null when the target has not moved and is under the point; otherwise what is there now, so a target that keeps moving says
      // what it was mistaken for.
      const elsewhere = await evaluate<string | null>(armPress(selector, box));
      if (elsewhere === null) {
        await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, sessionId);
        await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
        // A press that reached another element was held back there (`armPress`): measure again; the last try names what it reached.
        const landed = await evaluate<string | null>(pressLanding).catch((error: unknown) => { if (pressReadLost(error)) return null; throw error; });
        if (landed === null) return;
        if (attempt === PRESS_ATTEMPTS) throw new Error(`Click on ${selector} at (${Math.round(point.x)}, ${Math.round(point.y)}) landed on ${landed}`);
        continue;
      }
      if (attempt === PRESS_ATTEMPTS) throw new Error(`Click target ${selector} kept moving away from where it was measured: ${elsewhere}`);
    }
  }
  async function navigate(action: () => Promise<unknown>, targetSessionId = sessionId) {
    const timeoutError = new Error("Navigation did not finish");
    let timer: ReturnType<typeof setTimeout>;
    let stopListening = () => {};
    // While the page asks whether to leave it, nothing loads and nothing in it can be read: only the event says so.
    let asked: string | undefined;
    const stopAsking = browser.on("Page.javascriptDialogOpening", (event, eventSession) => { if (eventSession === targetSessionId) asked = String(event.type); });
    const stopAnswered = browser.on("Page.javascriptDialogClosed", (_event, eventSession) => { if (eventSession === targetSessionId) asked = undefined; });
    // Hidden plugin frames and optional external assets must not block interaction with an initialized page.
    // Feature tests below still wait for the state they operate on (loaded rows, saved results, etc.).
    const loaded = new Promise<void>((resolve, reject) => {
      // A full workbench page can take over 30s to reach DOMContentLoaded on a slow machine; this still stops a real hang.
      timer = setTimeout(() => reject(timeoutError), 60_000);
      stopListening = browser.on("Page.domContentEventFired", (_event, eventSession) => { if (eventSession === targetSessionId) resolve(); });
    });
    try {
      await Promise.all([loaded, action()]);
    } catch (error) {
      if (error === timeoutError && asked) timeoutError.message += `; the page is waiting on its ${asked} prompt`;
      else if (error === timeoutError) {
        try {
          timeoutError.message += "; " + await evaluate("JSON.stringify({url:location.pathname,error:document.querySelector('[role=alert]:not([hidden])')?.textContent,invalid:Array.from(document.querySelectorAll(':invalid')).map(x=>x.name)})");
        } catch (diagnosticError) {
          timeoutError.message += "; page diagnostics unavailable: " + String(diagnosticError);
        }
      }
      throw error;
    } finally {
      clearTimeout(timer!);
      for (const stop of [stopListening, stopAsking, stopAnswered]) stop();
    }
  }
  const reloadPage = () => navigate(() => command("Page.reload", { ignoreCache: true }, sessionId));
  const onEvent = context
    ? (method: string, listener: CdpListener) => { const stop = browser.on(method, listener); sharedListeners.push(stop); return stop; }
    : browser.on.bind(browser);
  const goals = await pluginFrameBrowser(t, { command, on: onEvent, evaluate, sessionId }, builtinPluginUuid("goals"));
  async function openGoalFrame(selector: string) {
    await goals.clientReady();
    await goals.evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) throw new Error("Missing Goal for Frame: " + ${JSON.stringify(selector)});
      node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, detail: 1 }));
      node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, detail: 2 }));
    })()`);
  }
  /** Open a Goal's work view (its directory, records and timeline): a Goal tab opens on its Frame, and the work view is that tab's
   * `work` view, reached by a link that names it (`openView=work`) as placement's and the Feed's links do. Without an id it is the
   * Goal shown now (its Frame, its document, or the `/goals/<id>` page); a Goal already showing its work view stays as it is. */
  async function openGoalWork(goalId?: string) {
    let frameState: { frameGoal: string; docGoal: string; expandedGoal: string; workVisible: boolean } | null = null;
    if (await evaluate<boolean>(`location.protocol.startsWith("http") && Boolean(document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("goals")}"]'))`)) {
      await goals.clientReady();
      frameState = await goals.evaluate<{ frameGoal: string; docGoal: string; expandedGoal: string; workVisible: boolean }>(`(() => {
        const shown = [...document.querySelectorAll('[data-goal-frame-surface]')].find(surface => !surface.hidden && surface.dataset.frameGoal);
        const workspace = document.querySelector('[data-goal-node-workspace]');
        return {
          frameGoal: shown?.dataset.frameGoal || '',
          docGoal: document.querySelector('[data-goal-event-document]')?.dataset.goalView || '',
          expandedGoal: workspace?.dataset.expandedGoal || '',
          workVisible: Boolean(workspace?.getClientRects().length),
        };
      })()`);
    }
    const target = await evaluate<string | null>(`(() => {
      const state = ${JSON.stringify(frameState)};
      const id = ${JSON.stringify(goalId ?? "")} || state?.frameGoal || state?.docGoal
        || decodeURIComponent(location.pathname.match(/\\/goals\\/([^/]+)/)?.[1] ?? '');
      if (!id) throw new Error('No Goal is shown to open the work view of');
      if (state?.workVisible && state.expandedGoal === id) return null;
      const http = location.protocol.startsWith('http');
      const own = http && location.pathname.match(/\\/goals\\/([^/]+)$/) && decodeURIComponent(location.pathname.match(/\\/goals\\/([^/]+)$/)[1]) === id;
      const path = own ? location.pathname : http ? (location.pathname.match(/^\\/projects\\/[^/]+\\//)?.[0] ?? '/') + 'goals/' + encodeURIComponent(id) : '/';
      const params = new URLSearchParams(http ? location.search : '');
      Object.entries({ openPlugin: '${builtinPluginUuid("goals")}', openItem: id, openView: 'work' }).forEach(([name, value]) => params.set(name, value));
      return path + '?' + params.toString() + (own ? location.hash : ''); })()`);
    if (target) await navigate(() => command("Page.navigate", { url: origin + target }, sessionId));
    await goals.clientReady();
    await goals.waitFor("Boolean(document.querySelector('[data-goal-node-workspace]')?.getClientRects().length) && Boolean(document.querySelector('[data-goal-node-workspace]').dataset.expandedGoal)");
  }
  async function showGoalStageList() {
    await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
    await goals.clientReady();
    await goals.evaluate(`document.querySelector("[data-board-view-tab=list]")?.click()`);
    await goals.waitFor("document.querySelector('[data-goal-canvas-shell]') && !document.querySelector('[data-goal-canvas-shell]').hidden && document.querySelector('[data-goal-stage-chrome] [data-open-create]')?.getBoundingClientRect().width > 0");
  }
  /** A plugin surface whose client loads when it first opens (#150) is ready for a person to use. */
  async function surfaceReady(id: string, timeoutMs = 10_000): Promise<void> {
    await waitFor(`(() => { const surface = document.querySelector('[data-work-surface=${JSON.stringify(id)}]');
      return Boolean(surface) && !surface.hasAttribute('data-deferred-surface') && surface.dataset.uiClientState !== 'loading'; })()`, timeoutMs);
  }
  /** The person's side of the Host's local HTTP interface, for settings the page does not need to show (grants, projects). */
  const web = new LocalHostHttpClient({ origin, controlToken: CONTROL_TOKEN });
  return { store, localHost, server, databasePath, origin, controlToken: CONTROL_TOKEN, web, before, sessionId, command, setViewport, setFrameInitScript, observePageClient, on: onEvent,
    openPage: context ? context.page.bind(context) : browser.page.bind(browser), evaluate, waitFor, click, surfaceReady, goals, openGoalFrame, openGoalWork, reloadPage, navigate, showGoalStageList, projectId, homeDirectory: directory };
}

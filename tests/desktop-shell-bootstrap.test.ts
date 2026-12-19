import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } from "@molis-ai/molis-work-app-desktop";

function bootstrap(native: boolean, initialFullscreen = false) {
  let fullscreen = initialFullscreen;
  let resized: () => Promise<void> = async () => {};
  const dataset: Record<string, string> = {};
  const properties = new Map<string, string>();
  const warnings: unknown[] = [];
  const navigations: string[] = [];
  const invocations: { command: string; url: string }[] = [];
  const accountCalls: unknown[] = [];
  const context = {
    URL,
    Response,
    console: { warn: (...args: unknown[]) => warnings.push(args) },
    document: {
      querySelector: (selector: string) => selector === "header[data-tauri-drag-region]"
        ? { getBoundingClientRect: () => ({ height: 48 }) } : null,
      documentElement: { dataset, style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
      } },
    },
    location: { href: "http://localhost:4173/projects/test", origin: "http://localhost:4173",
      replace: (url: string) => navigations.push(url) },
    ...(native ? { molisWorkNativeDesktop: true, __TAURI__: { core: { invoke: async (command: string, args: { url: string }) => {
      if(command === 'personal_account_request'){accountCalls.push(args);return {status:200,body:{identity:null}};}
      invocations.push({ command, url: args.url });
    } }, window: { getCurrentWindow: () => ({
      isFullscreen: async () => fullscreen,
      onResized: async (handler: () => Promise<void>) => { resized = handler; return () => {}; },
    }) } } } : {}),
  };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, context);
  return { dataset, properties, warnings, navigations, invocations, accountCalls,
    measureTitlebar: (context as typeof context & { molisWorkMeasureTitlebar?: (zoom?: number) => [number, number] }).molisWorkMeasureTitlebar,
    accountFetch: (context as typeof context & { molisWorkPersonalAccountFetch?: (path: string, options?: unknown) => Promise<Response> }).molisWorkPersonalAccountFetch,
    openExternal: (context as typeof context & { molisWorkOpenExternalUrl?: (url: string) => Promise<void> }).molisWorkOpenExternalUrl,
    resize: async (value: boolean) => { fullscreen = value; await resized(); } };
}

test("native navigation and resize use real fullscreen state for both titlebar safe areas", async () => {
  const page = bootstrap(true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(page.dataset.nativeFullscreen, "false");
  assert.equal(page.properties.get("--desktop-window-safe-inline-start"), "88px");
  assert.deepEqual(page.navigations, [], "D6-01: the desktop window keeps its address; nothing is appended");
  await page.resize(true);
  assert.equal(page.dataset.nativeFullscreen, "true");
  assert.equal(page.properties.get("--desktop-window-safe-inline-start"), "2px");
  const nextPage = bootstrap(true, true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(nextPage.properties.get("--desktop-window-safe-inline-start"), "2px");
  await page.resize(false);
  assert.equal(page.dataset.nativeFullscreen, "false");
  assert.equal(page.properties.get("--desktop-window-safe-inline-start"), "88px");
  assert.deepEqual(page.warnings, []);
});

test("page zoom changes the titlebar measurement without shrinking the window buttons' safe area", async () => {
  const page = bootstrap(true);
  const inset = () => Number.parseFloat(page.properties.get("--desktop-window-safe-inline-start")!);
  await page.resize(false);
  for (const zoom of [0.75, 1.25, 1]) {
    const [height, scale] = page.measureTitlebar!(zoom);
    assert.equal(height * scale, 48 * zoom);
    assert.equal(inset() * zoom, 88);
    await page.resize(true);
    assert.equal(inset(), 2);
    await page.resize(false);
    assert.equal(inset() * zoom, 88);
    assert.equal(page.measureTitlebar!()[1], zoom, "resizing keeps the current zoom");
  }
});

test("ordinary Web does not activate native layout or rewrite navigation", () => {
  // D6-01: without the window mark the script does nothing, even if a page script defines a Tauri-like global.
  const spoofed: Record<string, unknown> = { URL, Response, console: { warn: () => {} }, document: { documentElement: { dataset: {}, style: { setProperty: () => { throw Error("must not run"); } } } },
    location: { href: "http://localhost:4173/", origin: "http://localhost:4173", replace: () => { throw Error("must not run"); } },
    __TAURI__: { core: { invoke: async () => { throw Error("must not run"); } } } };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, spoofed);
  assert.equal(spoofed.molisWorkPersonalAccountFetch, undefined);
  const page = bootstrap(false);
  assert.deepEqual(page.dataset, {});
  assert.equal(page.properties.size, 0);
  assert.deepEqual(page.navigations, []);
  assert.equal(page.openExternal, undefined);
  assert.equal(page.measureTitlebar, undefined);
  assert.equal(page.accountFetch, undefined);
});

test('native account UI calls the fixed host bridge without forwarding browser headers or credentials', async () => {
  const page=bootstrap(true);
  const response=await page.accountFetch!('/api/personal/status',{headers:{authorization:'must-not-forward'}});
  assert.deepEqual(await response.json(),{identity:null});
  assert.equal(JSON.stringify(page.accountCalls),JSON.stringify([{path:'/api/personal/status',method:'GET'}]));
  await page.accountFetch!('/api/personal/login',{method:'POST',body:'must-not-forward'});
  assert.equal(JSON.stringify(page.accountCalls[1]),JSON.stringify({path:'/api/personal/login',method:'POST'}));
});

test("native external links invoke the scoped host command with the complete URL", async () => {
  const page = bootstrap(true);
  await page.openExternal!("https://example.com/docs?q=1#section");
  assert.deepEqual(page.invocations, [{ command: "open_external_url", url: "https://example.com/docs?q=1#section" }]);
});

test("102-2 soft host reconnect refreshes attention and shelf state without reloading the page", () => {
  const dispatched: Array<{ type: string; detail?: unknown }> = [];
  const navigations: string[] = [];
  let shelfRefreshed = 0;
  let listener: (() => void) | undefined;
  const context: Record<string, unknown> = {
    URL,
    Response,
    CustomEvent: class MockCustomEvent {
      type: string;
      detail?: unknown;
      constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; }
    },
    console: { warn: () => {} },
    document: {
      documentElement: { dataset: {}, style: { setProperty: () => {} } },
      dispatchEvent: (event: { type: string; detail?: unknown }) => { dispatched.push({ type: event.type, detail: event.detail }); },
    },
    location: {
      href: "http://127.0.0.1:4173/projects/test",
      origin: "http://127.0.0.1:4173",
      replace: (url: string) => navigations.push(url),
    },
    molisWorkNativeDesktop: true,
    __TAURI__: {
      core: { invoke: async () => ({}) },
      event: { listen: async (name: string, fn: () => void) => { if (name === "molis:host-reconnected") listener = fn; return () => {}; } },
      window: { getCurrentWindow: () => ({ isFullscreen: async () => false, onResized: async () => () => {} }) },
    },
  };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, context);
  context.molisWorkRefreshShelfPreferences = () => { shelfRefreshed += 1; };
  assert.ok(typeof listener === "function", "listens for molis:host-reconnected");
  listener!();
  assert.deepEqual(navigations, [], "soft reconnect never reloads or replaces location");
  assert.equal(shelfRefreshed, 1);
  assert.equal(JSON.stringify(dispatched), JSON.stringify([{ type: "molis-work:attention-refresh", detail: { reconnected: true } }]));
});

test("F-host-subsystems-w3-05 desktop shelf bridge relays refresh and notice to the Shelf side iframe", () => {
  const topEvents: Array<{ type: string; detail?: unknown }> = [];
  const posted: Array<{ message: unknown; targetOrigin: string }> = [];
  const shelfFrame = {
    contentWindow: {
      postMessage: (message: unknown, targetOrigin: string) => {
        posted.push({ message, targetOrigin });
      },
    },
  };
  const context: Record<string, unknown> = {
    URL,
    Response,
    CustomEvent: class MockCustomEvent {
      type: string;
      detail?: unknown;
      constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; }
    },
    console: { warn: () => {} },
    window: {
      dispatchEvent: (event: { type: string; detail?: unknown }) => { topEvents.push({ type: event.type, detail: event.detail }); },
    },
    document: {
      documentElement: { dataset: {}, style: { setProperty: () => {} } },
      querySelector: (selector: string) => selector === `[data-side-body^="plugin:${PLATFORM_RECEIVE_STATION}/"] > iframe[data-side-frame]` ? shelfFrame : null,
    },
    location: {
      href: "http://127.0.0.1:4173/projects/test",
      origin: "http://127.0.0.1:4173",
      replace: () => {},
    },
    molisWorkNativeDesktop: true,
    __TAURI__: {
      core: { invoke: async () => ({}) },
      window: { getCurrentWindow: () => ({ isFullscreen: async () => false, onResized: async () => () => {} }) },
    },
  };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, context);
  (context.molisWorkShelfRefresh as (detail?: unknown) => void)({ item_ids: ["item-1"] });
  (context.molisWorkShelfNotice as (message: string) => void)("saved");
  assert.equal(JSON.stringify(topEvents), JSON.stringify([
    { type: "molis:shelf-refresh", detail: { item_ids: ["item-1"] } },
    { type: "molis:shelf-notice", detail: { message: "saved" } },
  ]));
  assert.equal(JSON.stringify(posted), JSON.stringify([
    { message: { type: "molis:shelf-desktop-event", name: "molis:shelf-refresh", detail: { item_ids: ["item-1"] } }, targetOrigin: "http://127.0.0.1:4173" },
    { message: { type: "molis:shelf-desktop-event", name: "molis:shelf-notice", detail: { message: "saved" } }, targetOrigin: "http://127.0.0.1:4173" },
  ]));
});

test("decision 63 ① native desktop bootstrap forwards Tauri molis:window-focus and initial isFocused without stale overwrite", async () => {
  let focusListener: ((event: { payload: unknown }) => void) | undefined;
  let resolveInitialFocus!: (focused: boolean) => void;
  const initialFocus = new Promise<boolean>((resolve) => { resolveInitialFocus = resolve; });
  const dataset: Record<string, string> = {};
  const forwarded: boolean[] = [];
  const win: Record<string, unknown> = {
    addEventListener: () => {},
  };
  win.top = win;
  const context: Record<string, unknown> = {
    URL,
    Response,
    console: { warn: () => {} },
    window: win,
    document: {
      readyState: "loading",
      visibilityState: "visible",
      documentElement: { dataset, style: { setProperty: () => {} } },
      addEventListener: () => {},
    },
    location: {
      href: "http://127.0.0.1:4173/projects/test",
      origin: "http://127.0.0.1:4173",
      replace: () => {},
    },
    molisWorkNativeDesktop: true,
    __TAURI__: {
      core: { invoke: async () => ({}) },
      event: {
        listen: async (name: string, fn: (event: { payload: unknown }) => void) => {
          if (name === "molis:window-focus") focusListener = fn;
          return () => {};
        },
      },
      window: {
        getCurrentWindow: () => ({
          label: "main",
          isFullscreen: async () => false,
          onResized: async () => () => {},
          isFocused: () => initialFocus,
        }),
      },
    },
  };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, context);
  assert.equal(context.molisWorkNativeFocusBridged, true);
  assert.ok(typeof focusListener === "function", "listens for molis:window-focus");

  // Event arriving before trackWindowActive() sets dataset directly and records state.
  focusListener!({ payload: { focused: false } });
  assert.equal(context.molisWorkNativeWindowFocused, false);
  assert.equal(dataset.windowActive, "false");

  // A slower initial isFocused() resolution must not overwrite the newer event.
  resolveInitialFocus(true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(context.molisWorkNativeWindowFocused, false);
  assert.equal(dataset.windowActive, "false");

  // Once trackWindowActive() registers molisWorkWindowFocusChanged, focus updates forward to it.
  context.molisWorkWindowFocusChanged = (focused: boolean) => { forwarded.push(focused); };
  focusListener!({ payload: { focused: true } });
  focusListener!({ payload: { focused: false } });
  assert.deepEqual(forwarded, [true, false]);
});

function loadColdStartBootstrapCatalog() {
  const languagesJson = JSON.parse(
    readFileSync(new URL("../apps/workbench/resources/languages.json", import.meta.url), "utf8"),
  ) as {
    default: string;
    languages: Array<{ tag: string; html_lang: string; intl: string; direction: string }>;
  };
  const locales = languagesJson.languages.map((descriptor) => {
    const pack = JSON.parse(
      readFileSync(new URL(`../apps/workbench/resources/locales/${descriptor.tag}.json`, import.meta.url), "utf8"),
    ) as { messages: Record<string, string> };
    return {
      tag: descriptor.tag,
      html_lang: descriptor.html_lang,
      direction: descriptor.direction,
      intl: descriptor.intl,
      loading: pack.messages["workbench.native-tray.boot-loading"],
      failed: pack.messages["workbench.native-tray.boot-failed"],
      log_file: pack.messages["workbench.native-tray.boot-log-file"],
      open_logs: pack.messages["workbench.native-tray.open-logs"],
    };
  });
  return { default: languagesJson.default, locales };
}

function runColdStartBootstrapView(options: {
  failure: string | null;
  logPath?: string;
  preferredLocale: string | null;
  navigatorLanguages: string[];
}) {
  const mainRs = readFileSync(new URL("../apps/desktop/adapters/tauri/src/main.rs", import.meta.url), "utf8");
  const fnStart = mainRs.indexOf("fn bootstrap_view_for_home(");
  assert.ok(fnStart >= 0, "bootstrap_view_for_home must exist in main.rs");
  const rawStart = mainRs.indexOf('r#"((data) => {{', fnStart);
  assert.ok(rawStart >= 0, "bootstrap_view_for_home JS template must exist");
  const rawEnd = mainRs.indexOf('"#', rawStart + 3);
  assert.ok(rawEnd > rawStart, "bootstrap_view_for_home JS template terminator must exist");
  const rustPrelude = mainRs.slice(fnStart, rawStart);
  assert.equal(rustPrelude.includes("open_logs_label"), false, "bootstrap_view_for_home must not bake tray open_logs_label into cold-start payload");
  assert.equal(rustPrelude.includes('"log_label"'), false, "bootstrap_view_for_home must not emit pre-baked log_label");

  const rustFormatTemplate = mainRs.slice(rawStart + 3, rawEnd);
  assert.ok(rustFormatTemplate.includes("{values}"), "bootstrap_view_for_home template must interpolate {values}");

  const catalog = loadColdStartBootstrapCatalog();
  const values: Record<string, unknown> = {
    catalog: {
      default: catalog.default,
      locales: catalog.locales.map(({ open_logs: _trayVerb, ...row }) => row),
    },
    token_rules: [],
    preferred_locale: options.preferredLocale,
    failure: options.failure,
  };
  if (options.failure !== null && options.logPath !== undefined) {
    values.log_path = options.logPath;
  }

  const script = rustFormatTemplate.replace(/\{\{|\}\}|\{values\}|[{}]/g, (token) => {
    if (token === "{{") return "{";
    if (token === "}}") return "}";
    if (token === "{values}") return JSON.stringify(values);
    throw new Error(`Unescaped brace in Rust format! template: ${token}`);
  });

  const created = new Map<string, { id: string; textContent: string; innerHTML: string; hidden: boolean }>();
  const h1 = { textContent: "" };
  const detail = {
    textContent: "",
    hidden: true,
    parentElement: {
      appendChild: (node: { id: string; textContent: string; innerHTML: string; hidden: boolean }) => {
        created.set(node.id, node);
      },
    },
  };
  const host = {
    dataset: {} as Record<string, string>,
    hidden: true,
    querySelector: (selector: string) => (selector === "h1" ? h1 : selector === "p" ? detail : null),
    appendChild: (node: { id: string; textContent: string; innerHTML: string; hidden: boolean }) => {
      created.set(node.id, node);
    },
  };
  const documentElement = { lang: "", dir: "" };
  const context = {
    location: { protocol: "tauri:", hostname: "localhost", origin: "tauri://localhost" },
    navigator: { languages: options.navigatorLanguages },
    document: {
      readyState: "complete",
      documentElement,
      styleSheets: [],
      getElementById: (id: string) => (id === "molis-native-bootstrap" ? host : created.get(id) ?? null),
      createElement: () => ({ id: "", textContent: "", innerHTML: "", hidden: false }),
      addEventListener: () => {},
    },
  };

  runInNewContext(script, context);
  return {
    catalog,
    documentElement,
    host,
    h1,
    detail,
    logLine: created.get("molis-work-bootstrap-log") ?? null,
  };
}

test("P2-12 cold-start failure log line matches selected language without mixing locales or tray action verbs", () => {
  const en = runColdStartBootstrapView({
    failure: "spawn failed",
    logPath: "/Users/alice/.molis-work/logs/desktop-host.log",
    preferredLocale: null,
    navigatorLanguages: ["en-US"],
  });
  assert.equal(en.documentElement.lang, "en");
  assert.equal(en.h1.textContent, "Molis Work could not start");
  assert.equal(en.detail.textContent, "spawn failed");
  assert.equal(en.detail.hidden, false);
  assert.equal(en.logLine?.textContent, "Log file: /Users/alice/.molis-work/logs/desktop-host.log");
  assert.equal(en.logLine?.hidden, false);
  assert.equal(en.logLine?.innerHTML, "");

  const ja = runColdStartBootstrapView({
    failure: "spawn failed",
    logPath: "/Users/alice/.molis-work/logs/desktop-host.log",
    preferredLocale: null,
    navigatorLanguages: ["ja-JP"],
  });
  assert.equal(ja.documentElement.lang, "ja");
  assert.equal(ja.h1.textContent, "Molis Workを起動できませんでした");
  assert.equal(ja.logLine?.textContent, "ログファイル：/Users/alice/.molis-work/logs/desktop-host.log");
  assert.equal(ja.logLine?.hidden, false);

  const zh = runColdStartBootstrapView({
    failure: "spawn failed",
    logPath: "/Users/alice/.molis-work/logs/desktop-host.log",
    preferredLocale: "zh",
    navigatorLanguages: ["en-US"],
  });
  assert.equal(zh.documentElement.lang, "zh-CN");
  assert.equal(zh.h1.textContent, "Molis Work 无法启动");
  assert.equal(zh.logLine?.textContent, "日志文件：/Users/alice/.molis-work/logs/desktop-host.log");
  assert.equal(zh.logLine?.hidden, false);

  // Path containing JS replacement patterns ($&, $$) and HTML markup stays literal via textContent.
  const trickyPath = "/Users/a$&$$b/<img src=x onerror=alert(1)>/desktop-host.log";
  const safe = runColdStartBootstrapView({
    failure: "spawn failed",
    logPath: trickyPath,
    preferredLocale: null,
    navigatorLanguages: ["en-US"],
  });
  assert.equal(safe.logLine?.textContent, `Log file: ${trickyPath}`);
  assert.equal(safe.logLine?.innerHTML, "");

  // Loading state hides details and does not render a log line.
  const loading = runColdStartBootstrapView({
    failure: null,
    preferredLocale: null,
    navigatorLanguages: ["en-US"],
  });
  assert.equal(loading.h1.textContent, "Connecting to Molis Work…");
  assert.equal(loading.detail.hidden, true);
  assert.equal(loading.logLine, null);

  // Tray open-logs verbs remain untouched for the system tray menu in every compiled locale.
  assert.deepEqual(
    Object.fromEntries(en.catalog.locales.map((row) => [row.tag, row.open_logs])),
    {
      zh: "打开日志文件夹",
      en: "Open log folder",
      ja: "ログフォルダーを開く",
    },
  );
});

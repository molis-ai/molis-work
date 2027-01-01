import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } from "@molis-ai/molis-work-app-desktop";

function bootstrap(native: boolean, initialFullscreen = false, windowSession = new Map<string, string>()) {
  let fullscreen = initialFullscreen;
  let resized: () => Promise<void> = async () => {};
  const dataset: Record<string, string> = {};
  const properties = new Map<string, string>();
  const warnings: unknown[] = [];
  const navigations: string[] = [];
  const invocations: { command: string; url: string | undefined }[] = [];
  const accountCalls: unknown[] = [];
  const context = {
    URL,
    Response,
    sessionStorage: {
      getItem: (key: string) => windowSession.get(key) ?? null,
      setItem: (key: string, value: string) => windowSession.set(key, value),
    },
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
    ...(native ? { molisWorkNativeDesktop: true, __TAURI__: { core: { invoke: async (command: string, args?: { url: string }) => {
      if(command === 'personal_account_request'){accountCalls.push(args);return {status:200,body:{identity:null}};}
      invocations.push({ command, url: args?.url });
    } }, window: { getCurrentWindow: () => ({
      isFullscreen: async () => fullscreen,
      onResized: async (handler: () => Promise<void>) => { resized = handler; return () => {}; },
    }) } } } : {}),
  };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, context);
  return { dataset, properties, warnings, navigations, invocations, accountCalls,
    measureTitlebar: (context as typeof context & { molisWorkMeasureTitlebar?: (zoom?: number) => [number, number] }).molisWorkMeasureTitlebar,
    accountFetch: (context as typeof context & { molisWorkPersonalAccountFetch?: (path: string, options?: unknown) => Promise<Response> }).molisWorkPersonalAccountFetch,
    systemNotices: (context as typeof context & { molisWorkSystemNotices?: Record<"state" | "sample" | "openSettings" | "pressed" | "onPressed", () => Promise<unknown>> }).molisWorkSystemNotices,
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

test("the first layout after navigation keeps the window inset before the native load callback", () => {
  const session = new Map<string, string>();
  let page = bootstrap(true, false, session);
  for (const zoom of [1.25, 0.75, 1]) {
    page.measureTitlebar!(zoom);
    page = bootstrap(true, false, session);
    const inset = Number.parseFloat(page.properties.get("--desktop-window-safe-inline-start")!);
    assert.equal(inset * zoom, 88);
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
  const path='/api/personal/login?entry=1', loginNonce='a'.repeat(43);
  const headers={'X-Molis-Account-Login':loginNonce,authorization:'must-not-forward'};
  await page.accountFetch!(path,{headers});
  await page.accountFetch!(path,{method:'POST',headers,body:'must-not-forward'});
  await page.accountFetch!('/api/personal/logout',{method:'POST',headers});
  assert.deepEqual(JSON.parse(JSON.stringify(page.accountCalls.slice(2))),[
    {path,method:'GET'},{path,method:'POST',loginNonce},{path:'/api/personal/logout',method:'POST'},
  ]);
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

test("Shelf desktop refresh reports whether a saved preference took effect, and background reads recover", async () => {
  const applied: unknown[] = [];
  let mode = "ok", reset!: () => void, release!: () => Promise<void>;
  const win: Record<string, unknown> = {};
  win.top = win;
  const context: Record<string, unknown> = {
    URL, Response, AbortController, window: win, molisWorkNativeDesktop: true,
    MutationObserver: class { observe() {} },
    addEventListener() {}, requestAnimationFrame() { return 1; },
    document: {
      documentElement: { dataset: {}, style: { setProperty() {} } }, body: { hasAttribute: () => false },
      getElementById: () => null,
    },
    __TAURI__: {
      core: { invoke: async (name: string, { settings }: { settings: unknown }) => {
        assert.equal(name, "shelf_sync_device_preferences");
        if (mode === "unavailable") throw new Error("native unavailable");
        applied.push(settings);
      } },
      window: { getCurrentWindow: () => ({ label: "main", isFullscreen: async () => false, onResized: async () => () => {} }) },
    },
    molisWorkRequest: async () => {
      if (mode === "denied") throw { status: 403 };
      if (mode === "offline") throw new Error("read unavailable");
      const hotkeys = { key: "shelf.hotkeys", state: "ok", value: {} };
      const wheel = { key: "shelf.drop_wheel", state: "ok", value: false };
      return { values: mode === "incomplete" ? [hotkeys] : [hotkeys, wheel] };
    },
    molisWorkSubscribeShellEvents: ({ frame }: { frame(event: { kind: string }): void }) => { reset = () => frame({ kind: "reset" }); return { close() {} }; },
    molisWorkAccountTransition: { page(_body: unknown, _stop: unknown, leave: () => Promise<void>) { release = leave; } },
  };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, context);
  const refresh = context.molisWorkRefreshShelfPreferences as () => Promise<boolean>;
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  await flush();
  assert.equal(applied.length, 1);
  for (const failure of ["unavailable", "incomplete", "offline"]) {
    mode = failure;
    assert.equal(await refresh(), false);
  }
  mode = "denied";
  reset();
  await flush();
  assert.equal(applied.at(-1), null);
  mode = "ok";
  const pending = refresh();
  reset();
  assert.equal(await pending, true, "a newer invalidation applied the same saved preferences");
  assert.equal((applied.at(-1) as { drop_wheel_enabled: boolean }).drop_wheel_enabled, false);
  await release();
  assert.equal(applied.at(-1), null);
  assert.equal(await refresh(), false, "closed page cannot reinstall preferences");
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

/** The desktop page over a Shelf holding `items`, with an Assistant that takes what it is given (`takes`) or a page without one. */
function wheelPage(options: { takes: boolean; fail?: "save" | "delete"; items?: Array<{ item_id: string; name: string; sensitive?: boolean; refused?: string; mime?: string; words?: true }> }) {
  const events: Array<{ type: string; detail: Record<string, unknown> }> = [], requests: string[] = [], toasts: string[] = [], items = options.items ?? [];
  const intake: unknown[] = [];
  class PageEvent {
    constructor(readonly type: string, readonly init: { detail?: unknown; cancelable?: boolean } = {}) {}
    get detail() { return this.init.detail as Record<string, unknown>; }
  }
  const dispatchEvent = (event: PageEvent) => {
    events.push({ type: event.type, detail: event.detail });
    return !(event.type === "molis:assistant-open" && event.init.cancelable && options.takes);
  };
  const context: Record<string, unknown> = {
    URL, Response, File, CustomEvent: PageEvent, innerWidth: 1000, innerHeight: 700, console: { warn: () => {} },
    window: { dispatchEvent },
    document: { documentElement: { dataset: {}, style: { setProperty: () => {} } }, querySelector: () => null, dispatchEvent },
    location: { href: "http://127.0.0.1:4173/", origin: "http://127.0.0.1:4173" },
    molisWorkNativeDesktop: true,
    t: { text: (key: string, args?: { reason: string }) => key.replace("workbench.", "") + (args ? `(${args.reason})` : "") },
    molisWorkRequest: Object.assign(async (path: string, init?: { body?: { text?: string } }) => {
      const route = path.replace("/api/platform/shelf/", "");
      requests.push(route + (init?.body?.text ? "=" + init.body.text : ""));
      if (route === "items") {
        intake.push(init?.body);
        if (options.fail === "save") throw new Error("offline");
      }
      if (route.endsWith("/delete") && options.fail === "delete") throw new Error("busy");
      if (!route) return { materials: items, results: [] };
      const item = items.find(one => route === `items/${one.item_id}/file`);
      if (item?.refused) return Response.json({ error: item.refused }, { status: 409 });
      return new Response("bytes", { headers: { "content-type": item?.mime ?? "image/png", "content-disposition": "inline; filename*=UTF-8''" + encodeURIComponent(item?.name ?? "") } });
    }, { text: (error: Error) => error.message, toast: (_target: unknown, _error: unknown, said: string) => toasts.push(said) }),
    __TAURI__: { core: { invoke: async () => ({}) }, window: { getCurrentWindow: () => ({ isFullscreen: async () => false, onResized: async () => () => {} }) } },
  };
  runInNewContext(NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, context);
  const files = () => events.flatMap(event => event.type === "molis:assistant-open" ? event.detail.files as File[] ?? [] : []);
  return { events, requests, toasts, intake, files, tell: context.molisWorkTellAssistant as (drop: unknown) => Promise<void>, landed: context.molisWorkShelfRefresh as (detail: unknown) => void };
}

test("119-3 words dropped on 说给助理 go into the message box as they are, and onto the Shelf where there is none", async () => {
  const text = "周六 18:00 起供电。\n请自备延长线";
  const page = wheelPage({ takes: true });
  await page.tell({ text });
  assert.equal(JSON.stringify(page.events), JSON.stringify([{ type: "molis:assistant-open", detail: { ask: true, materials: [{ title: "周六 18:00 起供电。", text }] } }]));
  assert.deepEqual([page.requests, page.toasts], [[], []]);

  const without = wheelPage({ takes: false });
  await without.tell({ text });
  assert.deepEqual(without.requests, ["items=" + text]);
  assert.deepEqual(without.toasts, ["desktop-shelf.left-on-shelf(desktop-shelf.no-message-box)"]);
});

test("119-3 a missing message box keeps links local and does not claim to have saved a failed drop", async () => {
  const text = "https://example.test/private";
  const kept = wheelPage({ takes: false });
  await kept.tell({ text });
  assert.deepEqual(JSON.parse(JSON.stringify(kept.intake)), [{ text, capture: false }]);
  const refused = wheelPage({ takes: false, fail: "save" });
  await refused.tell({ text });
  assert.deepEqual(refused.toasts, ["desktop-shelf.add-failed"]);
});

test("119-3 a failed cleanup reports the transit copy without repeating delivery", async () => {
  const page = wheelPage({ takes: true, fail: "delete", items: [{ item_id: "a", name: "picture.png" }] });
  await page.tell({ item_ids: ["a"], transit: true });
  assert.equal(page.files().length, 1);
  assert.deepEqual(page.requests, ["", "items/a/file", "items/a/delete"]);
  assert.deepEqual(page.toasts, ["desktop-shelf.transit-not-removed"]);
});

test("119-3 a file dropped on 说给助理 leaves the Shelf only when the message box has it", async () => {
  const plan = { item_id: "a", name: "平面图 1.png" };
  const taken = wheelPage({ takes: true, items: [plan] });
  await taken.tell({ item_ids: ["a"], transit: true });
  const [file] = taken.files();
  assert.equal(taken.events.find(event => event.type === "molis:assistant-open")?.detail.ask, true);
  assert.deepEqual([file!.name, file!.type, await file!.text()], ["平面图 1.png", "image/png", "bytes"]);
  assert.deepEqual(taken.requests, ["", "items/a/file", "items/a/delete"]);
  assert.deepEqual(taken.toasts, []);

  const without = wheelPage({ takes: false, items: [plan] });
  await without.tell({ item_ids: ["a"], transit: true });
  assert.deepEqual(without.requests, ["", "items/a/file"], "nothing took it: the copy stays");
  assert.deepEqual(without.toasts, ["desktop-shelf.left-on-shelf(desktop-shelf.no-message-box)"]);

  const row = wheelPage({ takes: true, items: [plan] });
  await row.tell({ item_ids: ["a"], transit: false });
  assert.deepEqual(row.requests, ["", "items/a/file"], "a row dragged off the Shelf stays on it");

  // The Host names no type for what it does not show in a page; the message box then goes by the name.
  const gif = wheelPage({ takes: true, items: [{ item_id: "g", name: "动图.gif", mime: "application/octet-stream" }] });
  await gif.tell({ item_ids: ["g"], transit: true });
  assert.deepEqual([gif.files()[0]!.name, gif.files()[0]!.type], ["动图.gif", ""]);
  // Unless the Shelf knows it to be text.
  const license = wheelPage({ takes: true, items: [{ item_id: "l", name: "LICENSE", mime: "application/octet-stream", words: true }] });
  await license.tell({ item_ids: ["l"], transit: true });
  assert.deepEqual([license.files()[0]!.name, license.files()[0]!.type], ["LICENSE", "text/plain"]);
});

test("119-3 what cannot be read stays on the Shelf, and the person reads the Shelf's own reason", async () => {
  const page = wheelPage({ takes: true, items: [{ item_id: "a", name: "a.png" }, { item_id: "big", name: "big.mov", refused: "这份文件太大，只记了位置。" }] });
  await page.tell({ item_ids: ["a", "big"], transit: true });
  assert.deepEqual(page.requests, ["", "items/a/file", "items/big/file", "items/a/delete"]);
  assert.deepEqual(page.toasts, ["desktop-shelf.left-on-shelf(这份文件太大，只记了位置。)"]);
});

test("C-03 a sensitive file never reaches the message box from the wheel, dropped or dragged off the Shelf", async () => {
  for (const transit of [true, false]) {
    const page = wheelPage({ takes: true, items: [{ item_id: "key", name: "application_default_credentials.json", sensitive: true }] });
    await page.tell({ item_ids: ["key"], transit });
    assert.deepEqual(page.requests, [""], "its bytes are not even read");
    assert.deepEqual(page.files(), []);
    assert.deepEqual(page.toasts, ["desktop-shelf.left-on-shelf(shelf.error.sensitive-processing)"]);
  }
  const unknown = wheelPage({ takes: true });
  await unknown.tell({ item_ids: ["gone"], transit: true });
  assert.deepEqual(unknown.requests, [""], "what the Shelf does not list is not handed on");
});

test("T-05 a drop from another app arrives on the Shelf from where it was let go, held to the window", () => {
  const page = wheelPage({ takes: true });
  page.landed({ item_ids: ["a", "b"], from: { x: 1600, y: 300, title: "平面图.png" } });
  assert.equal(JSON.stringify(page.events), JSON.stringify([
    { type: "molis-work:transfer-animate", detail: { to: { kind: "shelf" }, count: 2, from: { layout: "chip", title: "平面图.png", rect: { x: 840, y: 283, width: 160, height: 34 } } } },
    { type: "molis:shelf-refresh", detail: { item_ids: ["a", "b"] } },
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
  assert.equal(ja.h1.textContent, "Molis Work を起動できませんでした");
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

test("the system's banners are asked about only in the desktop's own window, and never with words of the page's", async () => {
  const notices = (page: ReturnType<typeof bootstrap>) => page.systemNotices;
  assert.equal(notices(bootstrap(false)), undefined, "a browser shows its own");
  const page = bootstrap(true), calls = notices(page)!;
  await calls.state(); await calls.sample(); await calls.openSettings(); await calls.pressed();
  assert.deepEqual(page.invocations, ["system_notices", "system_notices_try", "system_notices_open_settings", "system_notice_pressed"].map(command => ({ command, url: undefined })));
  // This bridge has no events: that is refused, and does not throw at the page that asks.
  await assert.rejects(calls.onPressed(), { name: "TypeError" });
});

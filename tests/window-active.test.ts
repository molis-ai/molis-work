import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// Decision 63 ①: the shell says whether its window is the one in front (`html[data-window-active]`), and focus going into one of
// its own frames does not count as the window losing it. Switching to another desktop app while focus is inside an opaque or
// same-origin plugin iframe, or receiving Tauri's `WindowEvent::Focused`, updates `data-window-active` cleanly.

interface MockIframe {
  tagName: "IFRAME";
  sandbox: string | null;
  getAttribute: (name: string) => string | null;
  contentWindow: {
    addEventListener: (type: string, run: () => void) => void;
    removeEventListener: (type: string, run: () => void) => void;
  };
  fire: (type: string) => void;
  contentWindowReads: number;
}

function makeIframe(sandbox: string | null): MockIframe {
  const frameListeners = new Map<string, Set<() => void>>();
  const cw = {
    addEventListener: (type: string, run: () => void) => {
      let set = frameListeners.get(type);
      if (!set) { set = new Set(); frameListeners.set(type, set); }
      set.add(run);
    },
    removeEventListener: (type: string, run: () => void) => {
      frameListeners.get(type)?.delete(run);
    },
  };
  const iframe: MockIframe = {
    tagName: "IFRAME",
    sandbox,
    contentWindowReads: 0,
    getAttribute: (name: string) => (name === "sandbox" ? sandbox : null),
    get contentWindow() {
      iframe.contentWindowReads += 1;
      if (sandbox !== null && !sandbox.split(/\s+/u).includes("allow-same-origin")) {
        throw new Error("SecurityError: opaque frame contentWindow must not be probed");
      }
      return cw;
    },
    fire: (type: string) => {
      for (const run of [...(frameListeners.get(type) ?? [])]) run();
    },
  };
  return iframe;
}

function page(options: {
  withIntervals?: boolean;
  nativeDesktop?: boolean;
  nativeFocusBridged?: boolean;
  initialNativeFocused?: boolean;
  tauriIsFocused?: Promise<boolean>;
} = {}) {
  const winListeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<() => void>>();
  const timeouts = new Map<number, () => void>();
  const intervals = new Map<number, () => void>();
  let nextTimerId = 1;
  let focused = true;
  let visibility = "visible";
  let activeElement: unknown = null;
  let tauriHandler: ((event: { payload?: unknown }) => void) | null = null;
  let tauriUnlistened = 0;

  const add = (map: Map<string, Set<() => void>>) => (type: string, run: () => void) => {
    let set = map.get(type);
    if (!set) { set = new Set(); map.set(type, set); }
    set.add(run);
  };
  const remove = (map: Map<string, Set<() => void>>) => (type: string, run: () => void) => {
    map.get(type)?.delete(run);
  };
  const fire = (map: Map<string, Set<() => void>>, type: string) => {
    for (const run of [...(map.get(type) ?? [])]) run();
  };

  const documentElement = { dataset: {} as Record<string, string> };
  const document = {
    documentElement,
    get visibilityState() { return visibility; },
    get activeElement() { return activeElement; },
    hasFocus: () => focused,
    addEventListener: add(docListeners),
    removeEventListener: remove(docListeners),
  };

  const realm: Record<string, unknown> = {
    document,
    addEventListener: add(winListeners),
    removeEventListener: remove(winListeners),
    setTimeout: (run: () => void) => {
      const id = nextTimerId++;
      timeouts.set(id, run);
      return id;
    },
    clearTimeout: (id: number) => { timeouts.delete(id); },
  };
  if (options.withIntervals) {
    realm.setInterval = (run: () => void) => {
      const id = nextTimerId++;
      intervals.set(id, run);
      return id;
    };
    realm.clearInterval = (id: number) => { intervals.delete(id); };
  }
  if (options.nativeDesktop) {
    realm.molisWorkNativeDesktop = true;
    if (options.nativeFocusBridged) realm.molisWorkNativeFocusBridged = true;
    if (typeof options.initialNativeFocused === "boolean") {
      realm.molisWorkNativeWindowFocused = options.initialNativeFocused;
    }
    realm.__TAURI__ = {
      event: {
        listen: async (name: string, fn: (event: { payload?: unknown }) => void) => {
          if (name === "molis:window-focus") tauriHandler = fn;
          return () => { tauriUnlistened += 1; };
        },
      },
      window: {
        getCurrentWindow: () => ({
          isFocused: () => options.tauriIsFocused ?? Promise.resolve(true),
        }),
      },
    };
  }

  const module = browserModule("shell/window-active", realm) as { trackWindowActive(): () => void };
  const dispose = module.trackWindowActive();
  const flushTimeouts = () => {
    for (const [id, run] of [...timeouts.entries()]) {
      timeouts.delete(id);
      run();
    }
  };
  return {
    state: () => documentElement.dataset.windowActive,
    setActiveElement: (el: unknown) => { activeElement = el; },
    setFocused: (next: boolean) => { focused = next; },
    blur: (stillHere: boolean) => { focused = stillHere; fire(winListeners, "blur"); flushTimeouts(); },
    focus: () => { focused = true; fire(winListeners, "focus"); },
    focusIn: (el: unknown) => { activeElement = el; focused = true; fire(docListeners, "focusin"); },
    hide: () => { visibility = "hidden"; fire(docListeners, "visibilitychange"); },
    show: () => { visibility = "visible"; fire(docListeners, "visibilitychange"); },
    tickIntervals: () => { for (const run of [...intervals.values()]) run(); },
    flushTimeouts,
    intervalCount: () => intervals.size,
    emitTauriFocus: (payload: unknown) => { tauriHandler?.({ payload }); },
    invokeBridgeHook: (next: boolean) => {
      (realm.molisWorkWindowFocusChanged as ((focused: boolean) => void) | undefined)?.(next);
    },
    tauriUnlistened: () => tauriUnlistened,
    dispose,
  };
}

test("decision 63: the window is in front while it or one of its frames has the focus, and steps back when another window takes it", () => {
  const p = page();
  assert.equal(p.state(), "true");
  p.blur(true);
  assert.equal(p.state(), "true", "focus that went into a plugin frame of this page keeps the window in front");
  p.blur(false);
  assert.equal(p.state(), "false");
  p.focus();
  assert.equal(p.state(), "true");
  p.hide();
  assert.equal(p.state(), "false", "a hidden page is not in front");
});

test("decision 63 ①: opaque sandboxed plugin iframe blur updates data-window-active when switching desktop apps without a second top-level blur", () => {
  const p = page({ withIntervals: true });
  const opaqueFrame = makeIframe("allow-scripts allow-forms");
  assert.equal(p.state(), "true");
  assert.equal(p.intervalCount(), 0, "no frame-focus watcher runs while focus is on the shell itself");

  // User clicks inside an opaque sandboxed plugin srcdoc iframe: top window blurs once while document.hasFocus() remains true.
  p.setActiveElement(opaqueFrame);
  p.blur(true);
  assert.equal(p.state(), "true");
  assert.equal(opaqueFrame.contentWindowReads, 0, "opaque sandboxed iframes are never probed via contentWindow");
  assert.equal(p.intervalCount(), 1, "frame-focus watcher activates while focus lives inside an iframe");

  // User switches to another desktop app while workbench stays visible behind: no second top-level blur and no visibilitychange.
  p.setFocused(false);
  p.tickIntervals();
  assert.equal(p.state(), "false", "data-window-active steps back to false once document.hasFocus() turns false");

  // User clicks directly back into the same plugin iframe: no top-level focus event, only document.hasFocus() turns true again.
  p.setFocused(true);
  p.tickIntervals();
  assert.equal(p.state(), "true", "returning directly to the plugin iframe restores data-window-active=true");

  // Switching focus back to shell chrome stops the iframe watcher completely.
  p.focusIn({ tagName: "BUTTON" });
  assert.equal(p.intervalCount(), 0, "returning focus to shell chrome clears the frame-focus watcher");

  p.dispose();
});

test("decision 63 ①: same-origin iframe blur and focus update data-window-active immediately via child window listeners", () => {
  const p = page({ withIntervals: true });
  const sameOriginFrame = makeIframe(null);
  p.setActiveElement(sameOriginFrame);
  p.blur(true);
  assert.equal(p.state(), "true");
  assert.equal(sameOriginFrame.contentWindowReads, 1);

  // Child iframe blurs when the user switches to another app; no poll tick needed.
  p.setFocused(false);
  sameOriginFrame.fire("blur");
  p.flushTimeouts();
  assert.equal(p.state(), "false");

  // Clicking back into the same-origin iframe restores active state immediately.
  p.setFocused(true);
  sameOriginFrame.fire("focus");
  assert.equal(p.state(), "true");

  // Hiding the tab stops the watcher; showing resumes it while still in frame.
  p.hide();
  assert.equal(p.state(), "false");
  assert.equal(p.intervalCount(), 0);
  p.dispose();
});

test("decision 63 ①: Tauri native WindowEvent::Focused drives data-window-active authoritatively with zero browser polling", async () => {
  const p = page({ withIntervals: true, nativeDesktop: true, tauriIsFocused: Promise.resolve(true) });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(p.state(), "true");
  assert.equal(p.intervalCount(), 0);

  // Even if focus is inside an opaque iframe and document.hasFocus() stays true, Tauri Focused(false) immediately steps back.
  p.setActiveElement(makeIframe("allow-scripts allow-forms"));
  p.emitTauriFocus({ focused: false });
  assert.equal(p.state(), "false");
  assert.equal(p.intervalCount(), 0, "native focus never starts browser polling");

  // Tauri Focused(true) restores active state, unless the document is hidden.
  p.emitTauriFocus({ focused: true });
  assert.equal(p.state(), "true");
  p.hide();
  assert.equal(p.state(), "false");
  p.show();
  assert.equal(p.state(), "true");

  p.dispose();
  assert.equal(p.tauriUnlistened(), 1, "disposing tears down the Tauri focus listener");

  // Bridged mode (when apps/desktop/src/shell.ts already subscribed): consumes initial focus and hook updates cleanly.
  const bridged = page({ withIntervals: true, nativeDesktop: true, nativeFocusBridged: true, initialNativeFocused: false });
  assert.equal(bridged.state(), "false");
  bridged.invokeBridgeHook(true);
  assert.equal(bridged.state(), "true");
  bridged.invokeBridgeHook(false);
  assert.equal(bridged.state(), "false");
  bridged.dispose();
});

test("decision 63 ①: plugin-frame appearance forwards data-window-active mutations to mounted plugin frames over MessagePort", () => {
  const posted: unknown[] = [];
  const observed: Array<{ target: unknown; filter: string[] }> = [];
  let mutationCb: (() => void) | null = null;
  const dataset: Record<string, string> = {
    theme: "light",
    resolvedTheme: "light",
    density: "standard",
    terminalTheme: "auto",
    resolvedTerminalTheme: "light",
    windowActive: "true",
  };
  const docEl = { dataset };
  class MockMutationObserver {
    constructor(cb: () => void) { mutationCb = cb; }
    observe(target: unknown, opts?: { attributeFilter?: string[] }) {
      observed.push({ target, filter: opts?.attributeFilter ?? [] });
    }
    disconnect() {}
  }
  const realm: Record<string, unknown> = {
    document: {
      documentElement: docEl,
      getElementById: () => null,
      querySelector: () => null,
    },
    window: { addEventListener: () => {}, removeEventListener: () => {} },
    MutationObserver: MockMutationObserver,
  };
  realm.globalThis = realm;
  const mod = browserModule("plugin-frame/appearance", realm) as {
    frameEnvironment(
      port: { postMessage(msg: unknown): void },
      scope: { visible: boolean; listen(): () => void; observe<T>(obs: T, target: unknown, opts: unknown): T },
      root: { checkVisibility(): boolean },
      frame: { hidden: boolean },
    ): { publishState(shown: boolean): void; observeState(cb: () => void): unknown };
  };
  const env = mod.frameEnvironment(
    { postMessage: (msg) => { posted.push(msg); } },
    {
      visible: true,
      listen: () => () => {},
      observe: (obs, target, opts) => {
        (obs as MockMutationObserver).observe(target, opts as { attributeFilter?: string[] });
        return obs;
      },
    },
    { checkVisibility: () => true },
    { hidden: false },
  );
  env.observeState(() => env.publishState(true));

  const rootWatch = observed.find((entry) => entry.target === docEl);
  assert.ok(rootWatch?.filter.includes("data-window-active"), "frameEnvironment observes data-window-active on documentElement");

  dataset.windowActive = "false";
  mutationCb!();
  assert.equal(posted.length, 1);
  assert.equal((posted[0] as { type: string; theme: { windowActive: string } }).type, "state");
  assert.equal((posted[0] as { type: string; theme: { windowActive: string } }).theme.windowActive, "false");

  dataset.windowActive = "true";
  mutationCb!();
  assert.equal((posted[1] as { type: string; theme: { windowActive: string } }).theme.windowActive, "true");
});

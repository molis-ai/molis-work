import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextScript } from "./fixtures/page-text.js";

test("C5-2: runtime-panel uses molisWorkSubscribeShellEvents and never constructs a raw EventSource fallback", async () => {
  const createPanelEnv = (withBus: boolean) => {
    let eventSourceCalls = 0;
    let requests = 0;
    let closed = 0;
    const frames: Array<(frame: { kind?: string; topic?: string }) => void> = [];
    const body = { innerHTML: "", addEventListener() {}, append() {} };
    const root = { hidden: true, querySelector: (sel: string) => sel === "[data-runtime-body]" ? body : null };
    const winTarget = new EventTarget();
    const request = Object.assign(
      async () => {
        requests += 1;
        return {
          updating: requests === 1,
          state: "running",
          waiting: { network: false, model: false },
          gaps: [],
          upcoming: [],
          missed: [],
          expired: { count: 0, through: "", sources: [] },
          unavailable_sources: [],
        };
      },
      { show() {} },
    );
    const realm = createContext({
      document: { documentElement: { lang: "zh" }, querySelector: (sel: string) => sel === "[data-runtime-panel]" ? root : null, createElement: () => ({ setAttribute() {}, textContent: "" }) },
      window: winTarget,
      EventSource: class { constructor() { eventSourceCalls += 1; } },
      molisWorkRequest: request,
      ...(withBus ? {
        molisWorkSubscribeShellEvents: (reader: { frame(frame: { kind?: string; topic?: string }): void }) => {
          frames.push(reader.frame);
          return { close() { closed += 1; } };
        },
      } : {}),
      Intl, Date, Object, Array, JSON, Boolean, String, Number, Promise,
    });
    runInContext(pageTextScript("zh"), realm);
    browserModule("runtime-panel", realm);
    return { get eventSourceCalls() { return eventSourceCalls; }, get requests() { return requests; }, get closed() { return closed; }, frames };
  };

  // Without bus: never falls back to raw EventSource("/api/events").
  const withoutBus = createPanelEnv(false);
  await settle();
  assert.equal(withoutBus.requests, 1);
  assert.equal(withoutBus.eventSourceCalls, 0, "runtime-panel must never open a raw EventSource bypassing leader election");

  // With bus: subscribes, reloads on platform('overview'), and closes stream once updating=false.
  const withBus = createPanelEnv(true);
  await settle();
  assert.equal(withBus.frames.length, 1);
  withBus.frames[0]!({ kind: "platform", topic: "sync" });
  await settle();
  assert.equal(withBus.requests, 1, "unrelated topic is ignored");
  withBus.frames[0]!({ kind: "platform", topic: "overview" });
  await settle();
  assert.equal(withBus.requests, 2, "platform('overview') triggers overview reload");
  assert.equal(withBus.closed, 1, "stream closes once updating becomes false");
});

test("C5-3: arrival chooser readListAgain updates DOM in place without location.reload()", async () => {
  type Listener = (event: { type: string; target?: unknown; defaultPrevented?: boolean; button?: number; preventDefault(): void }) => void;
  class MiniEl {
    dataset: Record<string, string> = {};
    style = { setProperty() {}, getPropertyValue: () => "0" };
    attributes = new Map<string, string>();
    children: MiniEl[] = [];
    parentNode: MiniEl | null = null;
    hidden = false;
    disabled = false;
    tabIndex = 0;
    scrollTop = 0;
    scrollHeight = 100;
    clientHeight = 100;
    textContent = "";
    innerHTML = "";
    className = "";
    isConnected = true;
    listeners = new Map<string, Listener[]>();
    constructor(public tag = "div", public id = "", attrs: Record<string, string> = {}) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
          this.dataset[camel] = v;
        } else if (k === "class") {
          this.className = v;
        } else {
          this.attributes.set(k, v);
        }
      }
    }
    addEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(event: { type: string; target?: unknown }) {
      const full = { defaultPrevented: false, button: 0, preventDefault() { this.defaultPrevented = true; }, target: this, ...event };
      for (const fn of this.listeners.get(event.type) ?? []) fn(full);
    }
    append(...nodes: (MiniEl | string)[]) {
      for (const n of nodes) {
        if (typeof n === "string") continue;
        n.parentNode = this;
        this.children.push(n);
      }
    }
    replaceChildren(...nodes: (MiniEl | string)[]) { this.children = []; this.append(...nodes); }
    setAttribute(k: string, v: string) { this.attributes.set(k, v); }
    removeAttribute(k: string) { this.attributes.delete(k); }
    getAttribute(k: string) { return this.attributes.get(k) ?? null; }
    matches(sel: string): boolean {
      if (sel.includes(",")) return sel.split(",").some(part => this.matches(part.trim()));
      if (sel.startsWith("#")) return this.id === sel.slice(1);
      if (sel === ".credit") return this.className.split(" ").includes("credit");
      if (sel === ".chooser") return this.className.split(" ").includes("chooser");
      if (sel === ".arrival-tools") return this.className.split(" ").includes("arrival-tools");
      if (sel === ".credit-words") return this.className.split(" ").includes("credit-words");
      if (sel === ".credit-tail") return this.className.split(" ").includes("credit-tail");
      if (sel === ".credit-when") return this.className.split(" ").includes("credit-when");
      if (sel === ".credit-letter") return this.className.split(" ").includes("credit-letter");
      if (sel === ".arrival-titlebar .mw-wordmark") return this.className.includes("mw-wordmark");
      if (sel === '.arrival[data-screen="chooser"]') return this.className.includes("arrival") && this.dataset.screen === "chooser";
      if (sel === "[data-act]") return this.dataset.act !== undefined;
      if (sel === '[data-act="reload-list"]') return this.dataset.act === "reload-list";
      if (sel === "[data-waiting]") return this.dataset.waiting !== undefined;
      if (sel === ".credits-say") return this.className.split(" ").includes("credits-say");
      if (sel === "span") return this.tag === "span";
      if (sel.startsWith('template[data-tpl="')) return this.tag === "template" && this.dataset.tpl === sel.slice('template[data-tpl="'.length, -2);
      return false;
    }
    closest(sel: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentNode; }
      return null;
    }
    querySelectorAll(sel: string): MiniEl[] {
      const out: MiniEl[] = [];
      const walk = (n: MiniEl) => {
        for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); }
      };
      walk(this);
      return out;
    }
    querySelector(sel: string): MiniEl | null { return this.querySelectorAll(sel)[0] ?? null; }
    contains(other: MiniEl | null): boolean {
      let cur = other;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    }
    cloneNode(): MiniEl {
      const copy = new MiniEl(this.tag, this.id);
      copy.dataset = { ...this.dataset };
      copy.className = this.className;
      copy.textContent = this.textContent;
      copy.innerHTML = this.innerHTML;
      for (const [k, v] of this.attributes) copy.attributes.set(k, v);
      for (const c of this.children) copy.append(c.cloneNode());
      return copy;
    }
    focus() {}
  }

  const makeCredit = (id: string, name: string) => {
    const a = new MiniEl("a", `row-${id}`, { class: "credit", "data-id": id, "data-name": name });
    const when = new MiniEl("span", "", { class: "credit-when" });
    const words = new MiniEl("span", "", { class: "credit-words" }); words.textContent = name;
    const tail = new MiniEl("span", "", { class: "credit-tail" });
    const waiting = new MiniEl("span", "", { class: "credit-count", "data-waiting": "" });
    tail.append(waiting);
    a.append(when, words, tail);
    return a;
  };

  const root = new MiniEl("div", "", { class: "arrival", "data-screen": "chooser" });
  const tools = new MiniEl("nav", "", { class: "arrival-tools" });
  const wordmark = new MiniEl("span", "", { class: "mw-wordmark" });
  const stage = new MiniEl("div", "", { class: "chooser", "data-selected": "personal", "data-projects": "0" });
  const list = new MiniEl("nav", "chooser-dir");
  list.append(makeCredit("personal", "个人空间"));
  const line = new MiniEl("div", "chooser-line");
  const retryBtn = new MiniEl("button", "", { "data-act": "reload-list" });
  line.append(retryBtn);
  const dataNode = new MiniEl("script", "arrival-data");
  dataNode.textContent = JSON.stringify({ loadError: true });
  const makeTpl = (name: string) => {
    const frag = new MiniEl("div");
    const say = new MiniEl("p", "", { class: "credits-say" });
    say.append(new MiniEl("span"));
    frag.append(say);
    return Object.assign(new MiniEl("template", "", { "data-tpl": name }), { content: frag });
  };
  const loadingTpl = makeTpl("loading");
  const errorTpl = makeTpl("error");
  stage.append(list, line);
  root.append(wordmark, tools, stage, dataNode, loadingTpl, errorTpl);

  let reloadCalls = 0;
  const fetchedPaths: string[] = [];
  let retryStillBroken = true;

  class FakeDOMParser {
    parseFromString(html: string) {
      const freshDoc = new MiniEl("doc");
      const freshStage = new MiniEl("div", "", { class: "chooser", "data-selected": "proj-alpha", "data-projects": "1" });
      const freshList = new MiniEl("nav", "chooser-dir");
      freshList.append(makeCredit("proj-alpha", "Alpha 项目"), makeCredit("personal", "个人空间"));
      const freshLine = new MiniEl("div", "chooser-line");
      freshLine.append(new MiniEl("p", "", { class: "credits-say" }));
      const freshTools = new MiniEl("nav", "", { class: "arrival-tools" });
      freshTools.append(new MiniEl("a", "", { "data-act": "new" }));
      const freshData = new MiniEl("script", "arrival-data");
      freshData.textContent = JSON.stringify({ loadError: html.includes("STILL_BROKEN") });
      freshStage.append(freshList, freshLine);
      freshDoc.append(freshTools, freshStage, freshData);
      return {
        getElementById: (id: string) => freshDoc.querySelector(`#${id}`),
        querySelector: (sel: string) => freshDoc.querySelector(sel),
      };
    }
  }

  const docTarget = new EventTarget();
  const winTarget = new EventTarget();
  const body = new MiniEl("body");
  const unrefTimeout = (fn: () => void, ms?: number) => { const timer = setTimeout(fn, ms); timer.unref(); return timer; };
  const realm = createContext({
    document: Object.assign(docTarget, {
      documentElement: { lang: "zh", dataset: {} },
      body,
      activeElement: body,
      hidden: false,
      querySelector: (sel: string) => sel === '.arrival[data-screen="chooser"]' ? root : root.querySelector(sel),
      querySelectorAll: (sel: string) => root.querySelectorAll(sel),
      getElementById: (id: string) => root.querySelector(`#${id}`),
      createElement: (tag: string) => new MiniEl(tag),
      importNode: (node: MiniEl) => node.cloneNode(),
    }),
    window: Object.assign(winTarget, {
      molisArrival: { still: () => true, arrive: () => null, cascade() {}, mountCaption() {}, typeWordmark: () => null, settleWordmark() {}, flyTo: async () => {} },
    }),
    location: { origin: "http://127.0.0.1", href: "http://127.0.0.1/", pathname: "/", search: "", hash: "", reload() { reloadCalls += 1; } },
    history: { state: null, replaceState() {} },
    DOMParser: FakeDOMParser,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    Element: MiniEl,
    HTMLElement: MiniEl,
    sessionStorage: { getItem: () => "1", setItem() {} },
    localStorage: { getItem: () => null, setItem() {} },
    molisWorkControlHeaders: () => ({}),
    molisWorkSubscribeShellEvents: () => ({ close() {} }),
    molisWorkRequest: Object.assign(
      async (url: string) => {
        fetchedPaths.push(url);
        if (url === "/") return retryStillBroken ? "STILL_BROKEN" : "FRESH_OK";
        return { html: "<p>brief</p>", summary: { project_id: "proj-alpha", waiting: 0 } };
      },
      { show() {} },
    ),
    AbortController, AbortSignal, Event, CustomEvent, Intl, Date, JSON, Object, Array, Map, Set, Math, String, Number, Boolean, Promise,
    setTimeout: unrefTimeout, clearTimeout, encodeURIComponent, performance: { now: () => 0 },
  });
  runInContext(pageTextScript("zh"), realm);
  const { startChooser } = browserModule("arrival/chooser", realm) as { startChooser(ui: unknown): void };
  startChooser({ interaction: () => {}, receipts: () => () => {} });
  await settle();

  // 1. When catalog is still broken, retry re-enables button and never reloads.
  root.dispatch({ type: "click", target: retryBtn });
  await settle();
  await settle();
  assert.equal(reloadCalls, 0);
  assert.equal(retryBtn.disabled, false);
  assert.deepEqual(list.querySelectorAll(".credit").map(el => el.dataset.id), ["personal"]);

  // 2. When catalog recovers, list/line/stage/tools update in place in a single fetch with ZERO location.reload().
  retryStillBroken = false;
  root.dispatch({ type: "click", target: retryBtn });
  await settle();
  await settle();
  assert.equal(reloadCalls, 0, "readListAgain must update DOM in place instead of calling location.reload()");
  assert.deepEqual(list.querySelectorAll(".credit").map(el => el.dataset.id), ["proj-alpha", "personal"]);
  assert.equal(stage.dataset.selected, "proj-alpha");
  assert.equal(stage.dataset.projects, "1");
  assert.equal(JSON.parse(dataNode.textContent).loadError, false);
  assert.equal(fetchedPaths.filter(p => p === "/").length, 2, "exactly one HTML fetch per retry click");
});

test("C5-4: personal-account only runs the 3s status setInterval while a login attempt is in flight", async () => {
  const activeTimers = new Set<number>();
  let nextTimerId = 1;
  let totalIntervalsCreated = 0;
  const docListeners = new Map<string, Array<(event: unknown) => void>>();
  const docTarget = {
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      const list = docListeners.get(type);
      if (list) docListeners.set(type, list.filter(item => item !== fn));
    },
    dispatchEvent(event: { type: string; target?: unknown }) {
      for (const fn of docListeners.get(event.type) ?? []) fn(event);
      return true;
    },
  };
  const winTarget = new EventTarget();
  let visibilityState: "visible" | "hidden" = "visible";

  const makeEl = () => {
    const nodes = new Map<string, ReturnType<typeof makeEl>>();
    const el = Object.assign(new EventTarget(), {
      id: "", hidden: false, disabled: false, inert: false, textContent: "", innerHTML: "", className: "", title: "", translate: true,
      dataset: {} as Record<string, string>,
      style: { cssText: "" } as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {} },
      attributes: new Map<string, string>(),
      children: [] as unknown[],
      setAttribute(k: string, v: string) { this.attributes.set(k, v); },
      removeAttribute(k: string) { this.attributes.delete(k); },
      hasAttribute(k: string) { return this.attributes.has(k); },
      toggleAttribute(k: string, force?: boolean) { if (force ?? !this.attributes.has(k)) this.attributes.set(k, ""); else this.attributes.delete(k); },
      getAttribute(k: string) { return this.attributes.get(k) ?? null; },
      querySelector(sel: string) {
        let child = nodes.get(sel);
        if (!child) { child = makeEl(); nodes.set(sel, child); }
        return child;
      },
      querySelectorAll: () => [],
      append() {},
      remove() {},
      focus() {},
      closest(sel: string) { return sel === "[data-personal-action]" && this.dataset.personalAction ? this : null; },
    });
    return el;
  };
  const body = makeEl();
  const head = makeEl();
  const menu = makeEl();
  menu.hidden = true;
  const notice = makeEl();
  notice.hidden = true;
  const unexpectedErrors: unknown[] = [];

  class FakeStorage {
    private readonly entries = new Map<string, string>();
    get length() { return this.entries.size; }
    key(index: number) { return [...this.entries.keys()][index] ?? null; }
    getItem(k: string) { return this.entries.get(k) ?? null; }
    setItem(k: string, v: string) { this.entries.set(k, String(v)); }
    removeItem(k: string) { this.entries.delete(k); }
    clear() { this.entries.clear(); }
  }
  const pageSessionMeta = { content: "local.1.session-token" };
  const doc = {
    ...docTarget,
    readyState: "complete",
    get visibilityState() { return visibilityState; },
    get hidden() { return visibilityState !== "visible"; },
    documentElement: { dataset: {} },
    body,
    head,
    querySelector: (sel: string) => sel === "[data-account-transition-notice]" ? notice
      : sel === "[data-account-menu]" ? menu
      : sel === 'meta[name="molis-work-page-session"]' ? pageSessionMeta
      : null,
    querySelectorAll: () => [],
    createElement: () => makeEl(),
  };
  const realm = createContext({
    document: doc,
    window: Object.assign(winTarget, { parent: null as unknown }),
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    location: { origin: "http://127.0.0.1", href: "http://127.0.0.1/", pathname: "/", search: "", hash: "", assign() {}, replace() {} },
    navigator: { onLine: true },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    Element: EventTarget,
    HTMLElement: EventTarget,
    Storage: FakeStorage,
    sessionStorage: new FakeStorage(),
    localStorage: new FakeStorage(),
    setInterval: (_fn: () => void, ms: number) => {
      assert.equal(ms, 3000);
      totalIntervalsCreated += 1;
      const id = nextTimerId++;
      activeTimers.add(id);
      return id;
    },
    clearInterval: (id: number) => { activeTimers.delete(id); },
    setTimeout: (fn: () => void, ms?: number) => { const timer = setTimeout(fn, ms); timer.unref(); return timer; },
    clearTimeout,
    URL, URLSearchParams, Event, CustomEvent, Map, Set, Array, Object, JSON, Date, Boolean, String, Number, Promise, Error,
    crypto: globalThis.crypto,
    molisWorkOpenExternalUrl: async () => {},
    molisWorkRequest: Object.assign(
      async (url: string) => {
        if (url.startsWith("/api/personal/status")) return { identity: null, space: "local", configured: true, ready: true };
        if (url.startsWith("/api/personal/login?")) return { loginUrl: "https://auth.example.com/start?accountLogin=nonce-1", loginAttempt: "attempt-1" };
        if (url.startsWith("/api/personal/login-cancel")) return { ok: true };
        return {};
      },
      { show(_el: unknown, error: unknown) { if (error) unexpectedErrors.push(error); } },
    ),
  });
  (realm.window as { parent: unknown }).parent = realm.window;
  runInContext(pageTextScript("zh"), realm);
  browserModule("personal-account", realm);
  await settle();
  await settle();

  // 1. Idle visible page has ZERO active 3s intervals.
  assert.equal(totalIntervalsCreated, 0, "idle visible page must not start a 3s polling interval");
  assert.equal(activeTimers.size, 0);

  // 2. Starting a login attempt starts the 3s interval.
  const loginBtn = makeEl();
  loginBtn.dataset.personalAction = "login";
  docTarget.dispatchEvent({ type: "click", target: loginBtn });
  for (let i = 0; i < 8; i++) await settle();
  assert.deepEqual(unexpectedErrors, []);
  assert.equal(totalIntervalsCreated, 1, "active login attempt starts 3s polling interval");
  assert.equal(activeTimers.size, 1);

  // 3. Hiding tab clears the interval; returning while attempt is still in flight resumes it.
  visibilityState = "hidden";
  docTarget.dispatchEvent({ type: "visibilitychange" });
  assert.equal(activeTimers.size, 0, "hidden tab pauses active login polling");
  visibilityState = "visible";
  docTarget.dispatchEvent({ type: "visibilitychange" });
  assert.equal(activeTimers.size, 1, "returning visible resumes active login polling");

  // 4. Cancelling the login attempt clears the interval immediately.
  const cancelBtn = makeEl();
  cancelBtn.dataset.personalAction = "cancel";
  docTarget.dispatchEvent({ type: "click", target: cancelBtn });
  for (let i = 0; i < 8; i++) await settle();
  assert.equal(activeTimers.size, 0, "cancelling login attempt clears polling interval immediately");
});

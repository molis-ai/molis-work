import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT, UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { IMAGES_CLIENT_FACTORY_SCRIPT, imagesManifest, imagesUiContribution } from "@molis-ai/molis-work-plugin-images";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageText, pageTextScript, withPageText } from "./fixtures/page-text.js";

/**
 * Lightweight zero-Chrome DOM harness for UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT and IMAGES_CLIENT_FACTORY_SCRIPT.
 * Supports real AbortSignal listener cleanup,MutationObserver notifications for `hidden` attributes & childList
 * mutations, cross-realm parent/iframe prototype checks, and deterministic short timers (zero >=500ms sleeps).
 */

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const toKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
const decode = (raw: string) => raw.replaceAll("&quot;", "\"").replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

interface ObservedEntry {
  observer: FakeMutationObserver;
  target: FakeElement;
  options: { childList?: boolean; subtree?: boolean; attributes?: boolean; attributeFilter?: string[] };
}

class FakeMutationObserver {
  private readonly callback: (records: Array<{ type: string; target: FakeElement; addedNodes: FakeElement[] }>) => void;
  readonly observed: Array<{ target: FakeElement; options: ObservedEntry["options"] }> = [];
  private active: ObservedEntry[] = [];
  private queued: Array<{ type: string; target: FakeElement; addedNodes: FakeElement[] }> = [];
  private scheduled = false;
  constructor(callback: (records: Array<{ type: string; target: FakeElement; addedNodes: FakeElement[] }>) => void) {
    this.callback = callback;
  }
  observe(target: FakeElement, options: ObservedEntry["options"] = {}): void {
    const entry: ObservedEntry = { observer: this, target, options };
    this.observed.push({ target, options });
    this.active.push(entry);
    target.ownerDocument._observers.add(entry);
  }
  disconnect(): void {
    for (const entry of this.active) entry.target.ownerDocument._observers.delete(entry);
    this.active = [];
    this.queued = [];
  }
  _enqueue(record: { type: string; target: FakeElement; addedNodes: FakeElement[] }): void {
    this.queued.push(record);
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.queued.length || !this.active.length) { this.queued = []; return; }
      const batch = this.queued;
      this.queued = [];
      this.callback(batch);
    });
  }
}

class FakeDocument extends EventTarget {
  hidden = false;
  readonly _observers = new Set<ObservedEntry>();
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  constructor() {
    super();
    this.documentElement = new FakeElement("html", this);
    this.documentElement._connected = true;
    this.body = new FakeElement("body", this);
    this.documentElement.append(this.body);
  }
  createElement(tag: string): FakeElement { return new FakeElement(tag, this); }
  querySelector(selector: string): FakeElement | null { return this.documentElement.querySelector(selector); }
  querySelectorAll(selector: string): FakeElement[] { return this.documentElement.querySelectorAll(selector); }
  _notify(target: FakeElement, kind: "attributes" | "childList", attributeName?: string, addedNodes: FakeElement[] = []): void {
    for (const entry of this._observers) {
      const matchTarget = entry.target === target || (entry.options.subtree && entry.target.contains(target));
      if (!matchTarget) continue;
      if (kind === "attributes") {
        if (!entry.options.attributes) continue;
        if (entry.options.attributeFilter && !entry.options.attributeFilter.includes(attributeName ?? "")) continue;
        entry.observer._enqueue({ type: "attributes", target, addedNodes: [] });
      } else if (kind === "childList" && entry.options.childList) {
        entry.observer._enqueue({ type: "childList", target, addedNodes });
      }
    }
  }
}

class FakeElement extends EventTarget {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  readonly attrs = new Map<string, string>();
  readonly childNodes: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  _connected = false;
  value = "";
  disabled = false;
  open = false;
  scrollTop = 0;
  src = "";
  alt = "";
  loading = "";
  type = "";
  title = "";
  private _text = "";
  readonly dataset: Record<string, string | undefined>;
  readonly classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): boolean; contains(c: string): boolean };
  constructor(tag: string, ownerDocument: FakeDocument) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_, prop) => typeof prop === "string" ? this.attrs.get("data-" + toKebab(prop)) : undefined,
      set: (_, prop, val) => { if (typeof prop === "string") { if (val === undefined) this.removeAttribute("data-" + toKebab(prop)); else this.setAttribute("data-" + toKebab(prop), String(val)); } return true; },
      deleteProperty: (_, prop) => typeof prop === "string" ? (this.removeAttribute("data-" + toKebab(prop)), true) : true,
      has: (_, prop) => typeof prop === "string" && this.attrs.has("data-" + toKebab(prop)),
    });
    const classes = () => new Set((this.attrs.get("class") ?? "").split(/\s+/u).filter(Boolean));
    const writeClasses = (set: Set<string>) => { if (set.size) this.attrs.set("class", [...set].join(" ")); else this.attrs.delete("class"); };
    this.classList = {
      add: (...names) => { const s = classes(); for (const n of names) if (n) s.add(n); writeClasses(s); },
      remove: (...names) => { const s = classes(); for (const n of names) s.delete(n); writeClasses(s); },
      toggle: (name, force) => { const s = classes(); const next = force ?? !s.has(name); if (next) s.add(name); else s.delete(name); writeClasses(s); return next; },
      contains: name => classes().has(name),
    };
  }
  get isConnected(): boolean { return this._connected; }
  _setConnected(value: boolean): void {
    this._connected = value;
    for (const child of this.childNodes) child._setConnected(value);
  }
  get id(): string { return this.attrs.get("id") ?? ""; }
  set id(v: string) { this.setAttribute("id", v); }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(v: boolean) { if (v) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(v: string) { if (v) this.setAttribute("class", v); else this.removeAttribute("class"); }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text; }
  set textContent(v: string) { this.childNodes.length = 0; this._text = String(v ?? ""); }
  get innerHTML(): string { return this._text; }
  set innerHTML(markup: string) {
    for (const c of this.childNodes) { c.parentNode = null; c._setConnected(false); }
    this.childNodes.length = 0;
    this._text = "";
    const parsed = parseHtmlInto(markup, this.ownerDocument);
    for (const node of parsed) { node.parentNode = this; node._setConnected(this._connected); this.childNodes.push(node); }
    this.ownerDocument._notify(this, "childList", undefined, parsed);
  }
  get children() { return Object.assign([...this.childNodes], { item: (i: number) => this.childNodes[i] ?? null }); }
  contains(other: FakeElement | null): boolean {
    let cur = other;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === "value") this.value = String(value);
    this.ownerDocument._notify(this, "attributes", name);
  }
  removeAttribute(name: string): void {
    if (!this.attrs.delete(name)) return;
    this.ownerDocument._notify(this, "attributes", name);
  }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  append(...nodes: Array<FakeElement | string>): void {
    const added: FakeElement[] = [];
    for (const node of nodes) {
      if (typeof node === "string") { this._text += node; continue; }
      if (node.parentNode) node.remove();
      node.parentNode = this;
      node._setConnected(this._connected);
      this.childNodes.push(node);
      added.push(node);
    }
    if (added.length) this.ownerDocument._notify(this, "childList", undefined, added);
  }
  insertBefore(node: FakeElement, ref: FakeElement | null): FakeElement {
    if (node.parentNode) node.remove();
    node.parentNode = this;
    node._setConnected(this._connected);
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, node);
    else this.childNodes.push(node);
    this.ownerDocument._notify(this, "childList", undefined, [node]);
    return node;
  }
  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const c of this.childNodes) { c.parentNode = null; c._setConnected(false); }
    this.childNodes.length = 0;
    this._text = "";
    this.append(...nodes);
  }
  replaceWith(replacement: FakeElement): void {
    const parent = this.parentNode;
    if (!parent) return;
    const idx = parent.childNodes.indexOf(this);
    this.parentNode = null;
    this._setConnected(false);
    replacement.parentNode = parent;
    replacement._setConnected(parent._connected);
    parent.childNodes.splice(idx, 1, replacement);
    parent.ownerDocument._notify(parent, "childList", undefined, [replacement]);
  }
  remove(): void {
    const parent = this.parentNode;
    if (!parent) return;
    const idx = parent.childNodes.indexOf(this);
    if (idx >= 0) parent.childNodes.splice(idx, 1);
    this.parentNode = null;
    this._setConnected(false);
    parent.ownerDocument._notify(parent, "childList");
  }
  focus(): void {}
  close(): void { this.open = false; }
  showModal(): void { this.open = true; }
  matches(selector: string): boolean {
    return selector.split(",").map(s => s.trim()).filter(Boolean).some(part => {
      const tokens = part.split(/\s+/u);
      if (!matchAtom(this, tokens.at(-1)!)) return false;
      let cur = this.parentNode;
      for (let i = tokens.length - 2; i >= 0; i--) {
        while (cur && !matchAtom(cur, tokens[i]!)) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    });
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) { if (cur.matches(selector)) return cur; cur = cur.parentNode; }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement) => { for (const child of el.childNodes) { if (child.matches(selector)) out.push(child); walk(child); } };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  override dispatchEvent(event: Event): boolean {
    let cur: FakeElement | null = this;
    Object.defineProperty(event, "target", { value: this, configurable: true });
    while (cur) { EventTarget.prototype.dispatchEvent.call(cur, event); if (!event.bubbles) break; cur = cur.parentNode; }
    return !event.defaultPrevented;
  }
}

function matchAtom(el: FakeElement, sel: string): boolean {
  let rest = sel;
  const tag = /^[a-zA-Z0-9-]+/u.exec(rest);
  if (tag) { if (el.tagName !== tag[0].toUpperCase()) return false; rest = rest.slice(tag[0].length); }
  while (rest.length) {
    if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (!el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = /^\[([a-zA-Z0-9_-]+)(?:(\^?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/u.exec(rest)!;
      const val = el.attrs.get(m[1]!);
      const op = m[2];
      const expected = m[3] ?? m[4] ?? m[5];
      if (val === undefined) return false;
      if (op === "=" && val !== expected) return false;
      if (op === "^=" && !val.startsWith(expected ?? "")) return false;
      rest = rest.slice(m[0].length);
    } else break;
  }
  return true;
}

function parseHtmlInto(markup: string, doc: FakeDocument): FakeElement[] {
  const roots: FakeElement[] = [], stack: FakeElement[] = [];
  for (const match of markup.matchAll(/<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/gu)) {
    if (match[4] !== undefined) {
      const top = stack.at(-1);
      if (top && !top.childNodes.length && match[4]) top.textContent = decode(match[4]);
      continue;
    }
    const closing = match[1] === "/", tag = match[2]!.toLowerCase(), attrStr = match[3] ?? "";
    if (closing) { while (stack.length && stack.at(-1)!.tagName !== tag.toUpperCase()) stack.pop(); stack.pop(); continue; }
    const el = new FakeElement(tag, doc);
    for (const a of attrStr.matchAll(/([a-zA-Z0-9:_-]+)(?:="([^"]*)"|='([^']*)')?/gu)) {
      const val = a[2] !== undefined ? decode(a[2]) : a[3] !== undefined ? decode(a[3]) : "";
      el.attrs.set(a[1]!, val);
      if (a[1] === "value") el.value = val;
      if (a[1] === "disabled") el.disabled = true;
    }
    const parent = stack.at(-1);
    if (parent) { el.parentNode = parent; parent.childNodes.push(el); } else roots.push(el);
    if (!VOID_TAGS.has(tag) && !attrStr.trimEnd().endsWith("/")) stack.push(el);
  }
  return roots;
}

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
const tick = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean, limit = 80) {
  for (let n = 0; n < limit; n++) { if (predicate()) return; await tick(5); }
  assert.ok(predicate(), "expected lifecycle observation");
}

test("UI Host owns requests, timers, observers and visible SSE across hide, detach and remount", async t => {
  const doc = new FakeDocument();
  doc.body.innerHTML = '<section id="parent"><div id="root">current</div></section>';
  const parentView = doc.querySelector("#parent")!;
  const root = doc.querySelector("#root")!;
  const win = Object.assign(new EventTarget(), { parent: null as unknown, frameElement: null as FakeElement | null });
  win.parent = win;

  let streams = 0, streamCloses = 0, slowStarted = 0, slowClosed = 0;
  class FakeEventSource {
    closed = false;
    constructor(readonly url: string) { streams++; }
    close() { if (!this.closed) { this.closed = true; streamCloses++; } }
  }
  const fakeFetch = (_url: string, init?: { signal?: AbortSignal }) => {
    slowStarted++;
    return new Promise<Response>((_resolve, reject) => {
      const onAbort = () => { slowClosed++; reject(new DOMException("Aborted", "AbortError")); };
      if (init?.signal?.aborted) onAbort();
      else init?.signal?.addEventListener("abort", onAbort, { once: true });
    });
  };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    location: { origin: "http://127.0.0.1" },
    MutationObserver: FakeMutationObserver,
    EventSource: FakeEventSource,
    fetch: fakeFetch,
    AbortController,
    AbortSignal,
    DOMException,
    Event,
    CustomEvent,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: (ts: number) => void) => setTimeout(() => cb(Date.now()), 5),
    cancelAnimationFrame: clearTimeout,
    console,
  });
  const mount = (vm.runInContext(`(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})`, ctx) as () => (node: FakeElement) => Record<string, unknown>)();
  const scope = mount(root) as {
    alive: boolean;
    visible: boolean;
    signal: AbortSignal;
    assertCurrent(signal?: AbortSignal): void;
    listen(target: EventTarget, name: string, cb: () => void): () => void;
    observe(obs: FakeMutationObserver, target: FakeElement, opts: ObservedEntry["options"]): FakeMutationObserver;
    poll(fn: (signal: AbortSignal) => Promise<void>, ms: number): () => void;
    whenVisible(start: (signal: AbortSignal) => (() => void) | void): () => void;
    fetch(url: string): Promise<Response>;
    dispose(): void;
  };
  t.after(() => scope.dispose());
  assert.ok(scope);
  assert.equal(mount(root), null, "same mounted root cannot attach a second client");

  let clicks = 0, changes = 0, ticks = 0;
  const errors: string[] = [];
  scope.listen(win, "lifetime-test", () => { clicks++; });
  scope.observe(new FakeMutationObserver(() => { changes++; }), root, { attributes: true });
  scope.poll(async signal => { scope.assertCurrent(signal); ticks++; }, 10);
  scope.whenVisible(() => { const source = new FakeEventSource("/events"); return () => source.close(); });
  void scope.fetch("/slow").then(() => errors.push("stale request succeeded"), (error: Error) => errors.push(error.name));

  await until(() => streams === 1 && slowStarted === 1 && ticks >= 2);
  parentView.hidden = true;
  await until(() => streamCloses === 1);
  const hiddenTicks = ticks;
  await tick(40);
  assert.equal(ticks, hiddenTicks, "hidden ancestor pauses polling ticks");

  parentView.hidden = false;
  await until(() => streams === 2 && ticks > hiddenTicks);

  root.remove();
  await until(() => streamCloses === 2 && slowClosed === 1 && errors.includes("AbortError"));
  const frozen = { ticks, changes };
  root.setAttribute("data-after", "dispose");
  win.dispatchEvent(new Event("lifetime-test"));
  await tick(30);
  assert.deepEqual({ ticks, changes }, frozen, "disposed scope receives no further ticks or mutations");
  assert.equal(clicks, 0);
  assert.deepEqual(errors, ["AbortError"]);
  assert.equal(scope.alive, false);

  parentView.append(root);
  const next = mount(root) as typeof scope;
  t.after(() => next.dispose());
  assert.ok(next, "remounting after dispose succeeds");
  next.listen(win, "lifetime-test", () => { clicks++; });
  win.dispatchEvent(new Event("lifetime-test"));
  assert.equal(clicks, 1, "only the current mount handles global events");
  next.dispose();

  // Same-origin embedded iframe inherits parent ancestor visibility and disposal.
  const embed = doc.createElement("iframe");
  parentView.append(embed);
  const childDoc = new FakeDocument();
  childDoc.body.innerHTML = '<div id="root">child</div>';
  const childWin = Object.assign(new EventTarget(), { parent: win, frameElement: embed });
  const childCtx = vm.createContext({
    window: childWin,
    document: childDoc,
    MutationObserver: FakeMutationObserver,
    EventSource: FakeEventSource,
    fetch: fakeFetch,
    AbortController,
    AbortSignal,
    DOMException,
    Event,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: (ts: number) => void) => setTimeout(() => cb(Date.now()), 5),
    cancelAnimationFrame: clearTimeout,
    console,
  });
  const childMount = (vm.runInContext(`(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})`, childCtx) as () => (node: FakeElement) => typeof scope)();
  const childScope = childMount(childDoc.querySelector("#root")!);
  t.after(() => childScope.dispose());
  childScope.whenVisible(() => { const source = new FakeEventSource("/events"); return () => source.close(); });
  await until(() => streams === 3);
  parentView.hidden = true;
  await until(() => streamCloses === 3);
  parentView.hidden = false;
  await until(() => streams === 4);
  embed.remove();
  // Removing an iframe unloads its document and fires a non-persisted `pagehide` on the child window.
  childWin.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: false }));
  await until(() => streamCloses === 4);
  assert.equal(childScope.alive, false);
});

test("An embedded view watches parent documents only for hidden attributes and never leaks child prototypes into the host realm", async t => {
  // Host realm and embedded child realm are separate VM contexts (distinct Element/Object prototypes).
  const hostDoc = new FakeDocument();
  hostDoc.body.innerHTML = '<section id="surface"><iframe id="studio"></iframe></section><main id="host"></main>';
  const surface = hostDoc.querySelector("#surface")!;
  const iframe = hostDoc.querySelector("#studio")!;
  const hostWin = Object.assign(new EventTarget(), { parent: null as unknown, frameElement: null });
  hostWin.parent = hostWin;

  const childDoc = new FakeDocument();
  childDoc.body.innerHTML = '<main id="root"><p>studio</p></main>';
  const childRoot = childDoc.querySelector("#root")!;
  const childWin = Object.assign(new EventTarget(), { parent: hostWin, frameElement: iframe });

  const createdObservers: FakeMutationObserver[] = [];
  class RecordingMutationObserver extends FakeMutationObserver {
    constructor(cb: ConstructorParameters<typeof FakeMutationObserver>[0]) {
      super(cb);
      createdObservers.push(this);
    }
  }
  const childCtx = vm.createContext({
    window: childWin,
    document: childDoc,
    MutationObserver: RecordingMutationObserver,
    AbortController,
    AbortSignal,
    DOMException,
    Event,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: (ts: number) => void) => setTimeout(() => cb(Date.now()), 5),
    cancelAnimationFrame: clearTimeout,
    console,
  });
  const childMount = (vm.runInContext(`(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})`, childCtx) as () => (node: FakeElement) => {
    visible: boolean; signal: AbortSignal; whenVisible(fn: () => () => void): void; dispose(): void;
  })();
  const studioScope = childMount(childRoot);
  t.after(() => studioScope.dispose());
  let running = 0;
  studioScope.whenVisible(() => { running++; return () => { running--; }; });
  assert.equal(studioScope.visible, true);
  assert.equal(running, 1);

  // Critical realm-safety invariant: parent document is watched ONLY for `hidden` attributes, NEVER `childList`.
  const parentObservations = createdObservers.flatMap(obs => obs.observed).filter(entry => entry.target === hostDoc.documentElement);
  assert.equal(parentObservations.length, 1, "embedded view observes its parent documentElement once");
  assert.deepEqual(JSON.parse(JSON.stringify(parentObservations[0]!.options)), { subtree: true, attributes: true, attributeFilter: ["hidden"] },
    "parent document must be observed only for hidden attributes, never childList (prevents cross-realm MutationRecord prototype capture)");

  // Host nodes rendered later keep host realm prototypes and delegated click handlers fire cleanly.
  const hostCtx = vm.createContext({ FakeElement });
  const HostButton = vm.runInContext("class HostButton extends FakeElement { constructor(doc) { super('button', doc); } }; HostButton", hostCtx) as new (doc: FakeDocument) => FakeElement;
  const clicks: string[] = [];
  hostDoc.body.addEventListener("click", event => {
    const target = event.target;
    const action = target instanceof FakeElement && target.closest("[data-action]");
    if (action) clicks.push(action.dataset.action!);
  });
  const btn1 = new HostButton(hostDoc); btn1.dataset.action = "handback";
  const btn2 = new HostButton(hostDoc); btn2.dataset.action = "body";
  hostDoc.querySelector("#host")!.append(btn1);
  hostDoc.body.append(btn2);
  await flush();
  assert.deepEqual([Object.getPrototypeOf(btn1) === HostButton.prototype, Object.getPrototypeOf(btn2) === HostButton.prototype], [true, true]);
  btn1.dispatchEvent(new Event("click", { bubbles: true }));
  btn2.dispatchEvent(new Event("click", { bubbles: true }));
  assert.deepEqual(clicks, ["handback", "body"]);

  // Parent visibility and frame removal / pagehide still drive child lifecycle.
  surface.hidden = true;
  await until(() => running === 0);
  surface.hidden = false;
  await until(() => running === 1);

  // BFCache pagehide (persisted: true) pauses visible effects without aborting; pageshow resumes.
  childWin.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
  assert.equal(running, 0);
  assert.equal(studioScope.signal.aborted, false);
  childWin.dispatchEvent(new Event("pageshow"));
  assert.equal(running, 1);

  // Removing the iframe or non-persisted unload disposes the child scope.
  iframe.remove();
  childWin.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: false }));
  assert.equal(studioScope.signal.aborted, true, "removing the frame disposes its client");
  assert.equal(running, 0);
});

test("Images uses Host lifetime: hidden views stop polling, reopening refreshes, and late detached responses cannot replace current rows", async t => {
  const doc = new FakeDocument();
  const body = withPageText("zh", ["images"], () => imagesUiContribution.render({
    contribution_id: imagesUiContribution.descriptor.contribution_id,
    surface: "workbench",
    model: { primitives: { escape: escapeHtml, text: pageText("zh", "images") } },
  }));
  doc.body.innerHTML = `<section id="parent" hidden>${body}</section>`;
  const parent = doc.querySelector("#parent")!;
  const root = doc.querySelector("[data-images=workbench]")!;
  root.hidden = false;
  const win = Object.assign(new EventTarget(), { parent: null as unknown, frameElement: null });
  win.parent = win;

  const job = { id: "current", status: "running", prompt: "服务器上的当前记录", created_at: "2026-09-28T00:00:00Z", images: [], connection_name: "fixture", model: "fixture" };
  let reads = 0, block = false, aborted = 0;
  let resolveBlocked: ((res: Response) => void) | undefined;
  const fakeFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/connections")) {
      return new Response(JSON.stringify({ connections: [], next_cursor: null }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/jobs")) {
      reads++;
      if (block) {
        return new Promise<Response>((resolve, reject) => {
          resolveBlocked = resolve;
          const onAbort = () => { aborted++; reject(new DOMException("Aborted", "AbortError")); };
          if (init?.signal?.aborted) onAbort();
          else init?.signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
      return new Response(JSON.stringify({ items: [job], next_cursor: null }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  };

  const sessionMap = new Map<string, string>();
  const sessionStorage = {
    getItem: (k: string) => sessionMap.get(k) ?? null,
    setItem: (k: string, v: string) => { sessionMap.set(k, v); },
    removeItem: (k: string) => { sessionMap.delete(k); },
  };
  const declaredRefresh = imagesManifest.ui!.views!.find(view => view.view_id === "directory")!.refresh;
  assert.ok(declaredRefresh, "Images directory view declares its refresh policy");
  // Exercise the exact refresh policy with a fast interval (20ms) instead of multi-second blind waits.
  const refreshPolicy = { ...declaredRefresh, ...(declaredRefresh.interval_ms !== undefined ? { interval_ms: 20 } : {}) };

  const activeTimers = new Set<ReturnType<typeof setInterval>>();
  t.after(() => { for (const id of activeTimers) clearInterval(id); });
  const ctx = vm.createContext({
    window: win,
    document: doc,
    location: { origin: "http://127.0.0.1" },
    MutationObserver: FakeMutationObserver,
    fetch: fakeFetch,
    Response,
    Headers,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    DOMException,
    Event,
    CustomEvent,
    Option: class { constructor(public text: string) {} },
    sessionStorage,
    setTimeout,
    clearTimeout,
    setInterval: (fn: () => void, ms: number) => { const id = setInterval(fn, ms); activeTimers.add(id); return id; },
    clearInterval: (id: ReturnType<typeof setInterval>) => { activeTimers.delete(id); clearInterval(id); },
    requestAnimationFrame: (cb: (ts: number) => void) => setTimeout(() => cb(Date.now()), 5),
    cancelAnimationFrame: clearTimeout,
    molisWorkControlHeaders: () => ({}),
    console,
  });
  vm.runInContext(pageTextScript("zh", "images"), ctx);
  vm.runInContext(UI_REQUEST_CLIENT_SCRIPT, ctx);
  const mount = (vm.runInContext(`(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})`, ctx) as () => (node: FakeElement) => {
    alive: boolean; signal: AbortSignal; whenVisible(fn: (s: AbortSignal) => (() => void) | void): () => void; dispose(): void;
  } | null)();
  const imagesFactory = vm.runInContext(`(${IMAGES_CLIENT_FACTORY_SCRIPT})`, ctx) as (host: Record<string, unknown>) => void;

  const boot = () => {
    let scope: ReturnType<typeof mount> = null;
    imagesFactory({
      root,
      mountPluginClient: (node: FakeElement) => (scope = mount(node)),
      onRefresh(handler: (event: { trigger: string; signal: AbortSignal }) => void) {
        let first = true;
        return scope!.whenVisible(signal => {
          if (!first && refreshPolicy.revalidate_on_visible) handler({ trigger: "visible", signal });
          first = false;
          if (refreshPolicy.interval_ms === undefined) return;
          const timer = setInterval(() => handler({ trigger: "interval", signal }), refreshPolicy.interval_ms);
          activeTimers.add(timer);
          return () => { activeTimers.delete(timer); clearInterval(timer); };
        });
      },
      invalidate() {},
      translate: (vm.runInContext("t.text", ctx) as (k: string) => string),
      route: (x: string) => x,
      pluginRoute: (path: string) => "/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94" + path,
      pluginId: "9be7b865-e8f0-45b5-9a69-56d79237ad94",
      projectId: () => "project",
      loadMedia: (image: FakeElement, path: string) => { image.src = path; },
      confirm: async () => true,
    });
  };

  boot();
  await flush();
  assert.equal(reads, 0, "hidden initial mount does not fetch progress");

  parent.hidden = false;
  await until(() => reads === 1 && doc.querySelector("[data-images-rows]")!.textContent.includes("服务器上的当前记录"));

  // Duplicate boot() calls on an already-mounted root are ignored, and hiding pauses polling.
  boot();
  boot();
  parent.hidden = true;
  await flush();
  const afterHideReads = reads;
  await tick(60);
  assert.equal(reads, afterHideReads, "hidden ancestor stops any polling timer");

  // Reopening refreshes via revalidate_on_visible.
  parent.hidden = false;
  await until(() => reads === afterHideReads + 1);

  // An in-flight refresh request is aborted on detach; late stale responses cannot overwrite the remounted view.
  block = true;
  const refreshBtn = doc.querySelector("[data-images-refresh]")!;
  refreshBtn.dispatchEvent(new Event("click", { bubbles: true }));
  await until(() => resolveBlocked !== undefined);
  const readsAtBlock = reads;
  root.remove();
  await until(() => aborted === 1);
  block = false;
  parent.append(root);
  boot();
  await until(() => reads === readsAtBlock + 1);
  // Even if the stale promise resolves afterwards, the detached mount ignores it.
  resolveBlocked!(new Response(JSON.stringify({ items: [{ ...job, id: "stale", prompt: "过期响应" }], next_cursor: null }), { status: 200, headers: { "content-type": "application/json" } }));
  await tick(30);
  assert.equal(doc.querySelector("[data-images-rows]")!.textContent.includes("过期响应"), false, "late stale response cannot replace current rows");

  // Clicking refresh after remount dispatches exactly one read (reused DOM keeps a single click listener).
  const beforeClick = reads;
  doc.querySelector("[data-images-refresh]")!.dispatchEvent(new Event("click", { bubbles: true }));
  await until(() => reads === beforeClick + 1);
  await tick(30);
  assert.equal(reads, beforeClick + 1, "reused DOM has exactly one current click listener");

  // Detaching permanently stops further refreshes/polling.
  root.remove();
  await flush();
  const finalReads = reads;
  await tick(60);
  assert.equal(reads, finalReads);
});

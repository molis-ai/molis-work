// PR-35 audit regressions: P1-41 (C-08 confirms, kit draft/undo/restore)
// and P1-43 (side-enable accountRegistration barrier, project-home custom block release_text).
import assert from "node:assert/strict";
import test from "node:test";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { subscribeShellEvents } from "../apps/workbench/src/browser/shell-event-stream.js";
import { mountHome } from "../apps/workbench/src/browser/project-home.js";
import { bindAccounts } from "../apps/workbench/src/browser/settings/connectors/accounts.js";
import type { PromptRecordResponse, PromptUndoState } from "../apps/workbench/src/browser/kit/page.js";

type Listener = (event: FakeEvent) => void;

class FakeEvent {
  type: string;
  target: unknown;
  currentTarget: unknown;
  detail: unknown;
  cancelable: boolean;
  defaultPrevented = false;
  key = "";
  newState = "";
  isComposing = false;
  constructor(type: string, init: { detail?: unknown; cancelable?: boolean; key?: string; newState?: string } = {}) {
    this.type = type;
    this.detail = init.detail;
    this.cancelable = Boolean(init.cancelable);
    this.key = init.key ?? "";
    this.newState = init.newState ?? "";
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
}

class FakeClassList {
  private set = new Set<string>();
  add(...names: string[]) { for (const n of names) if (n) this.set.add(n); }
  remove(...names: string[]) { for (const n of names) this.set.delete(n); }
  toggle(name: string, force?: boolean) {
    const on = force ?? !this.set.has(name);
    if (on) this.set.add(name); else this.set.delete(name);
    return on;
  }
  contains(name: string) { return this.set.has(name); }
  toString() { return [...this.set].join(" "); }
}

function toKebab(key: string) {
  return "data-" + key.replace(/[A-Z]/g, ch => "-" + ch.toLowerCase());
}

class FakeElement {
  tagName: string;
  nodeType = 1;
  ownerDocument: FakeDocument;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  dataset: Record<string, string | undefined>;
  classList = new FakeClassList();
  style: Record<string, string> = {};
  hidden = false;
  disabled = false;
  open = false;
  value = "";
  selectionStart?: number;
  selectionEnd?: number;
  checked = false;
  type = "";
  rows = 0;
  files: unknown[] = [];
  isConnected = true;
  focused = false;
  private rawText = "";
  private rawHtml = "";
  private listeners = new Map<string, Listener[]>();
  elements = { namedItem: (name: string) => this.querySelector(`[name="${name}"]`) };

  constructor(tag: string, ownerDocument: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.dataset = new Proxy({}, {
      get: (_, key) => typeof key === "string" ? this.attributes.get(toKebab(key)) : undefined,
      set: (_, key, val) => {
        if (typeof key === "string") {
          if (val === undefined) this.attributes.delete(toKebab(key));
          else this.attributes.set(toKebab(key), String(val));
        }
        return true;
      },
      deleteProperty: (_, key) => {
        if (typeof key === "string") this.attributes.delete(toKebab(key));
        return true;
      },
    });
  }

  get className() { return this.classList.toString(); }
  set className(val: string) {
    this.classList = new FakeClassList();
    for (const part of val.split(/\s+/)) if (part) this.classList.add(part);
  }
  get textContent(): string {
    return this.rawText + this.children.map(c => c.textContent).join("");
  }
  set textContent(val: string) {
    this.children = [];
    this.rawText = String(val ?? "");
    this.rawHtml = "";
  }
  get innerHTML() { return this.rawHtml || this.textContent; }
  set innerHTML(val: string) {
    this.children = [];
    this.rawText = "";
    this.rawHtml = val;
  }
  get offsetWidth() { return 240; }
  get offsetHeight() { return 160; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild(): FakeElement | null { return this.children.at(-1) ?? null; }
  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }
  get outerHTML() { return this.rawHtml || `<${this.tagName.toLowerCase()}></${this.tagName.toLowerCase()}>`; }
  insertBefore(node: FakeElement, ref: FakeElement | null) {
    if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(c => c !== node);
    node.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, node);
    else this.children.push(node);
    return node;
  }
  isEqualNode() { return false; }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name === "class") this.className = value;
  }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string) {
    if (name === "hidden") return this.hidden;
    if (name === "disabled") return this.disabled;
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "hidden") this.hidden = false;
    if (name === "disabled") this.disabled = false;
  }
  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) {
      if (typeof node === "string") this.rawText += node;
      else {
        node.parentElement = this;
        this.children.push(node);
      }
    }
  }
  prepend(...nodes: FakeElement[]) {
    for (const node of [...nodes].reverse()) {
      node.parentElement = this;
      this.children.unshift(node);
    }
  }
  replaceChildren(...nodes: (FakeElement | string)[]) {
    this.children = [];
    this.rawText = "";
    this.rawHtml = "";
    this.append(...nodes);
  }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(c => c !== this);
      this.parentElement = null;
    }
    this.isConnected = false;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some(child => child.contains(node));
  }
  addEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter(f => f !== fn));
  }
  dispatchEvent(event: FakeEvent) {
    event.target ??= this;
    event.currentTarget = this;
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return !event.defaultPrevented;
  }
  click() { this.dispatchEvent(new FakeEvent("click")); }
  setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
  focus() { this.focused = true; this.ownerDocument.activeElement = this; }
  showPopover() { this.open = true; }
  hidePopover() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new FakeEvent("toggle", { newState: "closed" }));
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  reset() { /* noop */ }
  scrollIntoView() { /* noop */ }
  insertAdjacentHTML() { /* noop */ }
  matches(selector: string): boolean {
    const matchesSimple = (node: FakeElement, part: string): boolean => {
      let rest = part;
      const attrMatches: Array<[string, string | undefined]> = [];
      rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)"|=([^\]]+))?\]/g, (_, name: string, q?: string, u?: string) => {
        attrMatches.push([name, q ?? u]);
        return "";
      });
      const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(m => m[1]!);
      rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, "");
      const idMatch = /#([a-zA-Z0-9_-]+)/.exec(rest);
      rest = rest.replace(/#[a-zA-Z0-9_-]+/g, "").trim();
      if (rest && rest !== "*" && rest.toUpperCase() !== node.tagName) return false;
      if (idMatch && node.attributes.get("id") !== idMatch[1]) return false;
      for (const cls of classMatches) if (!node.classList.contains(cls)) return false;
      for (const [name, expected] of attrMatches) {
        if (name === "hidden") {
          if (!node.hidden && !node.attributes.has("hidden")) return false;
          continue;
        }
        const actual = node.attributes.get(name);
        if (actual === undefined) return false;
        if (expected !== undefined && actual !== expected) return false;
      }
      return true;
    };
    return selector.split(",").map(s => s.trim()).filter(Boolean).some(chain => {
      const parts = chain.split(/\s+/).filter(Boolean);
      if (!matchesSimple(this, parts.at(-1)!)) return false;
      let cursor: FakeElement | null = this.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cursor && !matchesSimple(cursor, parts[i]!)) cursor = cursor.parentElement;
        if (!cursor) return false;
        cursor = cursor.parentElement;
      }
      return true;
    });
  }
  closest(selector: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDocument {
  documentElement: FakeElement;
  body: FakeElement;
  activeElement: FakeElement | null = null;
  get location() { return (globalThis as Record<string, unknown>).location; }
  private listeners = new Map<string, Listener[]>();
  constructor() {
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.append(this.body);
  }
  createElement(tag: string) { return new FakeElement(tag, this); }
  querySelector(selector: string) { return this.body.querySelector(selector); }
  querySelectorAll(selector: string) { return this.body.querySelectorAll(selector); }
  addEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter(f => f !== fn));
  }
  dispatchEvent(event: FakeEvent) {
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return !event.defaultPrevented;
  }
}

function installFakeDom(t: test.TestContext) {
  const doc = new FakeDocument();
  const assigned: string[] = [];
  const saved: Record<string, PropertyDescriptor | undefined> = {};
  const setGlobal = (key: string, value: unknown) => {
    if (!(key in saved)) saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  setGlobal("document", doc);
  setGlobal("Element", FakeElement);
  setGlobal("HTMLElement", FakeElement);
  setGlobal("HTMLInputElement", FakeElement);
  setGlobal("HTMLTextAreaElement", FakeElement);
  setGlobal("HTMLSelectElement", FakeElement);
  setGlobal("CustomEvent", FakeEvent);
  setGlobal("Event", FakeEvent);
  setGlobal("MutationObserver", class { observe() {} disconnect() {} });
  setGlobal("location", { origin: "http://127.0.0.1:4321", pathname: "/projects/p1/settings/guidance", search: "", href: "http://127.0.0.1:4321/projects/p1/settings/guidance", assign: (url: string) => assigned.push(url) });
  setGlobal("history", { replaceState() {} });
  setGlobal("innerWidth", 1280);
  setGlobal("innerHeight", 800);
  setGlobal("matchMedia", () => ({ matches: true }));
  setGlobal("t", { text: (key: string, params?: Record<string, unknown>) => key + (params ? ":" + JSON.stringify(params) : "") });
  setGlobal("window", globalThis);
  setGlobal("molisWorkSubscribeShellEvents", subscribeShellEvents);
  setGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  setGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  setGlobal("molisWorkRequest", Object.assign(async () => ({}), { show() {}, text: (e: unknown) => String(e) }));
  setGlobal("molisWorkPageConfirm", async () => true);
  t.after(() => {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[k];
      else Object.defineProperty(globalThis, k, desc);
    }
  });
  return { doc, assigned, setGlobal };
}

test("PR-35 P1-43 S3-3-P1-14 a drawn block reads what the page holds and takes no surface_text grant of its own", async t => {
  const { doc, setGlobal } = installFakeDom(t);
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const surface = doc.createElement("div");
  surface.setAttribute("data-work-surface", "home");
  const groups = doc.createElement("div");
  groups.setAttribute("data-home-groups", "");
  const status = doc.createElement("div");
  status.setAttribute("data-home-status", "");
  const margin = doc.createElement("div");
  margin.setAttribute("data-home-margin", "");
  const peek = doc.createElement("dialog");
  peek.setAttribute("data-home-peek", "");
  const peekContent = doc.createElement("div");
  peekContent.setAttribute("data-home-peek-content", "");
  peek.append(peekContent);
  surface.append(groups, status, margin, peek);
  doc.body.append(surface);

  const releasedLocal: string[][] = [];
  setGlobal("molisWorkSurfaceText", { release: (ids: string[]) => releasedLocal.push(ids) });
  setGlobal("IntersectionObserver", undefined);
  setGlobal("navigator", { language: "en" });
  setGlobal("molisWorkMainline", undefined);
  setGlobal("getComputedStyle", () => ({ getPropertyValue: () => "", fontFamily: "sans-serif", colorScheme: "light" }));

  const piece = { piece_id: "asset-1", created_at: "2026-12-08T00:00:00.000Z", content: { kind: "page", html: "<p>hi</p>", css: "", js: "", asked: "" } };
  const initialDisplay = {
    groups: [],
    display: { rows: [], owners: {} },
    layout: {
      can_undo: false,
      layout: { blocks: [{ id: "b1", name: "Widget", kind: "piece", piece_id: "asset-1" }] },
    },
    pieces: { "asset-1": piece },
    surface_text: [{ ref: "grant-initial", owner: "p", key: "k" }],
  } as unknown as SurfaceHomeDisplay;

  // Materialize the custom block slot when reconcileSurfaceRows populates its <template>.
  const section = doc.createElement("section");
  section.dataset.homeCustomBlock = "b1";
  section.dataset.homeCustomAsset = "asset-1";
  const slot = doc.createElement("div");
  slot.dataset.homeCustomSlot = "asset-1";
  section.append(slot);
  const origInnerDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, "innerHTML")!;

  const windowListeners: Array<(e: unknown) => void> = [];
  setGlobal("addEventListener", (type: string, fn: (e: unknown) => void) => {
    if (type === "message") windowListeners.push(fn);
  });
  setGlobal("removeEventListener", (type: string, fn: (e: unknown) => void) => {
    if (type === "message") {
      const idx = windowListeners.indexOf(fn);
      if (idx >= 0) windowListeners.splice(idx, 1);
    }
  });

  let refreshReply: Record<string, unknown> | undefined;
  let handshakeDone: (() => void) | undefined;
  const refreshed = new Promise<void>(resolve => { handshakeDone = resolve; });
  const fakeFrameWindow = {};
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const el = origCreate(tag);
    if (tag === "template") {
      const content = origCreate("fragment");
      Object.assign(el, { content });
      Object.defineProperty(el, "innerHTML", {
        get: () => origInnerDesc.get!.call(el),
        set(val: string) {
          origInnerDesc.set!.call(el, val);
          if (val.includes("data-home-custom-block")) content.append(section);
        },
      });
    }
    if (tag === "iframe") {
      Object.assign(el, { contentWindow: fakeFrameWindow, srcdoc: "" });
      Object.defineProperty(el, "srcdoc", {
        set(html: string) {
          const match = /"challenge":"([^"]+)"/u.exec(html);
          if (!match) return;
          const handshake = new MessageChannel();
          handshake.port1.onmessage = ev => {
            const port = ev.ports[0];
            if (!port) return;
            port.onmessage = replyEvent => {
              const msg = replyEvent.data as Record<string, unknown>;
              // The host also sends the current theme as soon as it connects.
              if (msg.type !== "reply" || msg.id !== 1) return;
              refreshReply = msg;
              handshake.port1.close();
              port.close();
              handshakeDone?.();
            };
            port.postMessage({ type: "readData", id: 1, query: { refresh: true } });
          };
          handshake.port1.start();
          queueMicrotask(() => {
            for (const fn of [...windowListeners]) {
              fn({ isTrusted: true, source: fakeFrameWindow, origin: "null", data: { type: "molis-custom-block-hello", challenge: match[1] }, ports: [handshake.port2] });
            }
          });
        },
      });
    }
    return el;
  };

  const sentBodies: unknown[] = [];
  let reads = 0;
  const mounted = mountHome({
    root: surface as unknown as HTMLElement,
    shown: () => true,
    objects: async () => [], openTask() {}, positions: () => null, keepPicture: () => Promise.reject(new Error("no pictures here")),
    projectKey: "p1",
    translate: k => k,
    changed() {},
    receipt() {},
    navigationFrom: () => () => true,
    market() {},
    async offerApi() { return {}; },
    offers: () => ({ refresh() {}, clear() {} }),
    async words() {},
    async keepWords() {},
    async read(_suffix, body) {
      sentBodies.push(body);
      if (body && typeof body === "object" && "release_text" in (body as Record<string, unknown>)) return {} as never;
      reads += 1;
      if (reads === 1) return initialDisplay as never;
      throw new Error("the home is read once");
    },
  });
  assert.ok(mounted);
  try {
    await Promise.race([refreshed, new Promise((_, reject) => setTimeout(() => reject(new Error("custom block handshake timed out")), 400))]);
    assert.equal(refreshReply?.ok, true, "custom block refresh readData succeeds");
    assert.deepEqual(refreshReply?.result, { items: [] });
    assert.equal(reads, 1, "asking for a refresh reads the page's own copy: no second home read, so no grant that somebody has to release");
    assert.deepEqual(releasedLocal, []);
  } finally {
    mounted!.dispose();
  }
  assert.ok(sentBodies.some(b => b && typeof b === "object" && Array.isArray((b as { release_text?: unknown }).release_text) && (b as { release_text: string[] }).release_text.includes("grant-initial")),
    "initial surface_text grant released on dispose");
});

test("PR-35 P1-41 connector disconnect/remove require C-08 confirmation", async t => {
  const { doc, setGlobal } = installFakeDom(t);
  const confirms: Array<{ title: string; body?: string; confirmLabel?: string; tone?: string }> = [];
  let allowConfirm = false;
  setGlobal("molisWorkPageConfirm", async (opts: { title: string; body?: string; confirmLabel?: string; tone?: string }) => {
    confirms.push(opts);
    return allowConfirm;
  });

  // Connector disconnect / remove confirmation (while disable stays direct)
  const box = doc.createElement("div");
  const scope = doc.createElement("section");
  scope.dataset.connectionScope = "conn-1";
  scope.dataset.connectionService = "github";
  scope.dataset.connectionRevision = "rev-1";
  scope.dataset.connectionAccount = "octocat";
  const facts = doc.createElement("div");
  facts.className = "connection-facts";
  const acct = doc.createElement("strong");
  acct.textContent = "Last check"; // The first fact is not the identity the person is disconnecting.
  facts.append(acct);
  const disconnectBtn = doc.createElement("button");
  disconnectBtn.setAttribute("data-connection-disconnect", "conn-1");
  const removeBtn = doc.createElement("button");
  removeBtn.setAttribute("data-connection-manage", "remove");
  const disableBtn = doc.createElement("button");
  disableBtn.setAttribute("data-connection-manage", "disable");
  const resultEl = doc.createElement("div");
  resultEl.setAttribute("data-connection-result", "");
  scope.append(facts, disconnectBtn, removeBtn, disableBtn, resultEl);
  box.append(scope);

  const calls: Array<{ path: string; method: string }> = [];
  bindAccounts({
    box,
    click: (selector: string, handler: (btn: FakeElement) => void) => {
      box.querySelectorAll(selector).forEach(node => node.addEventListener("click", () => handler(node)));
    },
    api: async (path: string, _body: unknown, method = "POST") => { calls.push({ path, method }); return {}; },
    busy() {},
    resultFor: () => resultEl,
    perform: async (_btn: unknown, _res: unknown, run: () => Promise<void>) => run(),
    completed: async () => {},
    fail() {},
    connectionPath: (id: string) => "connections/" + id,
    output() {},
    make: (tag: string) => doc.createElement(tag),
    reach() {},
    glue: (...parts: string[]) => parts.join(" "),
    itemOf: () => box,
    detailOf: () => box,
    nameFor: () => "GitHub",
    step() {},
    showState() {},
    restoreState() {},
    reload: async () => {},
    settled() {},
    connectionAction(selector: string, run: (s: FakeElement, b: FakeElement) => Promise<void>) {
      box.querySelectorAll(selector).forEach(node => node.addEventListener("click", () => void run(node.closest("[data-connection-scope]")!, node)));
    },
  } as unknown as Parameters<typeof bindAccounts>[0]);

  confirms.length = 0;
  allowConfirm = false;
  disconnectBtn.click();
  removeBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(confirms.length, 2);
  assert.match(confirms[0]!.title, /octocat/u, "disconnect confirm names the account");
  assert.match(confirms[1]!.title, /octocat/u, "remove confirm names the account");
  assert.equal(calls.length, 0, "cancelling disconnect/remove issues zero API calls");

  disableBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(confirms.length, 2, "reversible disable does not prompt");
  assert.deepEqual(calls, [{ path: "connections/conn-1/manage", method: "POST" }]);

  allowConfirm = true;
  disconnectBtn.click();
  removeBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(1), [
    { path: "connections/conn-1", method: "DELETE" },
    { path: "connections/conn-1/manage", method: "POST" },
  ]);
});

test("PR-35 P1-41 S3-2-P1-12 kit prompt-editor preserves undo across remount and writing confirms dirty discard", async t => {
  const { doc, setGlobal } = installFakeDom(t);

  // Ensure globalThis.t is installed before evaluating kit/common.ts (top-level `globalThis.t.text`).
  const [
    { mountKitPromptEditor: mountPrompt },
    { skillWriting, skillActions, writingContext, editorTyping },
    { blank },
  ] = await Promise.all([
    import("../apps/workbench/src/browser/kit/page.js"),
    import("../apps/workbench/src/browser/kit/writing.js"),
    import("../apps/workbench/src/browser/kit/editor.js"),
  ]);

  // 1) Prompt editor undo survives remount via onSaved(next, undo) -> initialUndo.
  const container = doc.createElement("div");
  doc.body.append(container);
  let cached: { data: PromptRecordResponse; undo?: PromptUndoState } | undefined;
  setGlobal("molisWorkRequest", Object.assign(async (url: string, init?: { body?: { body?: string } }) => {
    if (url.includes("/prompt/reset")) {
      return { prompt: { key: "sys.main", title: "Main", body: "Default text", effective: "default" } };
    }
    return { prompt: { key: "sys.main", title: "Main", body: init?.body?.body ?? "Default text", effective: "user", user: { revision: 2 } } };
  }, { show() {}, text: (e: unknown) => String(e) }));

  const initial: PromptRecordResponse = { prompt: { key: "sys.main", title: "Main", body: "Default text", effective: "default" } };
  const hooks: Parameters<typeof mountPrompt>[2] = {
    current: () => container.isConnected,
    onSaved: (next, undo) => { cached = { data: next, undo }; },
    say() {},
  };
  mountPrompt(container as unknown as HTMLElement, "sys.main", hooks, initial);
  const textarea = container.querySelector("textarea")!;
  assert.ok(textarea.hidden, "open the prompt in reading mode");
  container.querySelector("[data-markdown-toggle]")!.click();
  assert.equal(textarea.hidden, false);
  assert.deepEqual([textarea.selectionStart, textarea.selectionEnd], [0, 0], "start editing at the top of the prompt");
  textarea.value = "Edited prompt";
  container.querySelector(".mw-btn--primary")!.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cached?.undo, { effective: "default", body: "Default text" });

  // Simulate load() -> draw() remounting the editor with cached data and cached undo.
  mountPrompt(container as unknown as HTMLElement, "sys.main", hooks, cached!.data, cached!.undo);
  const undoBtn = container.querySelector("[data-kit-prompt-undo]");
  assert.ok(undoBtn, "undo button must survive remount after save");
  undoBtn!.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cached?.data.prompt.effective, "default");
  assert.equal(cached?.undo, undefined, "undo state clears after applying undo");

  // 2) Dirty skill workshop & asking intent confirm before leaving/closing; clean exits immediately.
  let confirmAnswer = false;
  let confirmCalls = 0;
  setGlobal("molisWorkPageConfirm", async () => { confirmCalls += 1; return confirmAnswer; });
  const root = doc.createElement("div");
  const view: import("../apps/workbench/src/browser/kit/view.js").View = { query: "", kind: "all", group: "all" };
  const writing = skillWriting({
    root: root as unknown as HTMLElement,
    project: "p1",
    view,
    kit: () => ({ catalog: { packs: [], entries: [] }, byKey: new Map() }) as unknown as import("../apps/workbench/src/browser/kit/common.js").Kit,
    load: async () => {},
    draw() {},
    fail() {},
    say() {},
    show() {},
  });

  // Clean asking exits synchronously with no confirm.
  view.asking = { scope: "project", intent: "   " };
  assert.equal(writing.leaving("pack"), true);
  assert.equal(view.asking, undefined);
  assert.equal(confirmCalls, 0);

  // Dirty asking cancels -> preserved, confirms -> cleared.
  view.asking = { scope: "project", intent: "Summarize weekly notes" };
  const cancelledLeave = writing.leaving("pack");
  assert.equal(await cancelledLeave, false);
  assert.equal(view.asking?.intent, "Summarize weekly notes", "cancelled leave preserves draft intent");
  confirmAnswer = true;
  assert.equal(await writing.leaving("pack"), true);
  assert.equal(view.asking, undefined, "confirmed leave clears draft intent");

  // Dirty workshop sk-close cancels -> preserved, confirms -> cleared.
  view.workshop = {
    scope: "project", kind: "new", opened: blank(), fields: { ...blank(), name: "Draft Skill" },
    replacements: {}, name: "", tab: "edit", side: "try", compare: "how", ask: "", cases: [], caseErrors: {}, errors: {},
  };
  confirmAnswer = false;
  await writing.run("sk-close", undefined, root as unknown as HTMLElement);
  assert.ok(view.workshop, "cancelled sk-close preserves dirty workshop draft");
  confirmAnswer = true;
  await writing.run("sk-close", undefined, root as unknown as HTMLElement);
  assert.equal(view.workshop, undefined, "confirmed sk-close clears workshop draft");

  // 3) skill-delete confirms before removing and re-enables button on cancel.
  const skillEntry = {
    key: "s1",
    kind: "skill",
    name: "My Authored Skill",
    skill: {
      ref: { install_id: "inst-1", skill_id: "skill-1" },
      state: "auto",
      pack: { scope: "project", authored_here: true },
    },
  };
  const requests: string[] = [];
  setGlobal("molisWorkRequest", Object.assign(async (url: string) => {
    requests.push(url);
    if (url.endsWith("/source")) return { scope: "project", name: "My Authored Skill", description: "d", applies_to: "assistant", body: "b" };
    return { remaining: 0 };
  }, { show() {}, text: (e: unknown) => String(e) }));
  const notices: Array<{ text: string; next?: { label: string; attrs: Record<string, unknown> } }> = [];
  const ctx = writingContext({
    root: root as unknown as HTMLElement,
    project: "p1",
    view: { query: "", kind: "all", group: "all", item: "s1" },
    kit: () => ({ catalog: { packs: [], entries: [skillEntry] }, byKey: new Map([["s1", skillEntry]]) }) as unknown as import("../apps/workbench/src/browser/kit/common.js").Kit,
    load: async () => {},
    draw() {},
    fail() {},
    say: (text, _tone, next) => notices.push({ text, next }),
    show() {},
  });
  const actions = skillActions(ctx, editorTyping(ctx));
  const deleteBtn = doc.createElement("button");
  confirmAnswer = false;
  await actions.start("skill-delete", "s1", deleteBtn as unknown as HTMLElement);
  assert.equal(requests.length, 0, "cancelling skill-delete issues zero requests");
  assert.equal(deleteBtn.disabled, false, "delete button re-enabled after cancel");
  confirmAnswer = true;
  await actions.start("skill-delete", "s1", deleteBtn as unknown as HTMLElement);
  assert.ok(requests.some(u => u.endsWith("/remove")), "confirming skill-delete removes the skill");
  assert.equal(notices.at(-1)?.next?.attrs["data-kit-act"], "au-undelete", "emits au-undelete restore action");
});

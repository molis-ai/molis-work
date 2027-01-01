import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { buildSync, transformSync } from "esbuild";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

// Behavioral regression tests for native plugin Group A + examples/probe-plugin browser fixes (2026-12-16 review).

type ListenerEntry = {
  type: string;
  callback: (event: unknown) => void;
  capture: boolean;
  signal?: AbortSignal;
  abortHandler?: () => void;
};

class FakeClassList {
  private readonly items = new Set<string>();
  constructor(private readonly attrs: Map<string, string>) {}
  // Work Brief uses the first class as part of a control's identity.
  get 0() { return this.items.values().next().value; }
  setFrom(value: string) {
    this.items.clear();
    for (const part of value.split(/\s+/u)) if (part) this.items.add(part);
  }
  toString() { return [...this.items].join(" "); }
  add(...names: string[]) {
    for (const name of names) if (name) this.items.add(name);
    this.attrs.set("class", this.toString());
  }
  remove(...names: string[]) {
    for (const name of names) this.items.delete(name);
    if (this.attrs.has("class")) this.attrs.set("class", this.toString());
  }
  contains(name: string) { return this.items.has(name); }
  toggle(name: string, force?: boolean) {
    const on = force === undefined ? !this.items.has(name) : force;
    if (on) this.add(name);
    else this.remove(name);
    return on;
  }
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

function toCamel(name: string): string {
  return name.replace(/-([a-z0-9])/gu, (_, c: string) => c.toUpperCase());
}
function toKebab(name: string): string {
  return name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
}

type FakeChild = FakeElement | FakeText;

class FakeText {
  readonly nodeName = "#text";
  parentNode: FakeParentNode | null = null;
  get parentElement(): FakeElement | null { return this.parentNode instanceof FakeElement ? this.parentNode : null; }
  constructor(public textContent: string) {}
  isEqualNode(other: FakeChild | null) { return other instanceof FakeText && this.textContent === other.textContent; }
  remove() { this.parentNode?.removeChild(this); }
}

// Each element or template fragment keeps text and elements in DOM order, even when nodes move between parents.
class FakeParentNode {
  readonly childNodes: FakeChild[] = [];
  get children(): FakeElement[] { return this.childNodes.filter(node => node instanceof FakeElement); }
  get textContent(): string { return this.childNodes.map(node => node.textContent).join(""); }
  set textContent(value: string) {
    this.replaceChildren();
    if (value) this.append(value);
  }
  insertBefore(node: FakeChild, before: FakeChild | null) {
    if (before && before.parentNode !== this) throw new DOMException("Not a child", "NotFoundError");
    if (node instanceof FakeElement && node.contains(this)) throw new DOMException("Cycle", "HierarchyRequestError");
    if (node === before) return node;
    node.remove();
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: FakeChild) {
    if (node.parentNode !== this) throw new DOMException("Not a child", "NotFoundError");
    this.childNodes.splice(this.childNodes.indexOf(node), 1);
    node.parentNode = null;
    return node;
  }
  append(...items: Array<FakeChild | string>) {
    for (const item of items) this.insertBefore(typeof item === "string" ? new FakeText(item) : item, null);
  }
  appendChild(item: FakeChild) { return this.insertBefore(item, null); }
  replaceChildren(...items: Array<FakeChild | string>) {
    for (const node of this.childNodes) node.parentNode = null;
    this.childNodes.length = 0;
    this.append(...items);
  }
}

class FakeElement extends FakeParentNode {
  /** A <dialog>'s two methods; only the fill page's element is asked for them. */
  open = false;
  showModal() { this.open = true; }
  close() { this.open = false; }
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly classList: FakeClassList;
  readonly dataset: Record<string, string>;
  readonly style: Record<string, string> = {};
  readonly content?: FakeParentNode;
  readonly listeners: ListenerEntry[] = [];
  parentNode: FakeParentNode | null = null;
  get parentElement(): FakeElement | null { return this.parentNode instanceof FakeElement ? this.parentNode : null; }
  get disabled(): boolean { return this.hasAttribute("disabled"); }
  set disabled(value: boolean) { if (value) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  inert = false;
  scrollTop = 0;
  value = "";
  type = "";
  ariaBusy: string | null = null;
  onclick: ((event?: unknown) => unknown) | null = null;
  onsubmit: ((event: unknown) => unknown) | null = null;
  private _ownerDoc: FakeDocument;

  constructor(tag: string, ownerDoc: FakeDocument) {
    super();
    this.tagName = tag.toUpperCase();
    if (this.tagName === "TEMPLATE") this.content = new FakeParentNode();
    this._ownerDoc = ownerDoc;
    this.classList = new FakeClassList(this.attrs);
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, prop) => typeof prop === "string" ? this.attrs.get("data-" + toKebab(prop)) : undefined,
      set: (_target, prop, value) => {
        if (typeof prop === "string") this.attrs.set("data-" + toKebab(prop), String(value));
        return true;
      },
      deleteProperty: (_target, prop) => {
        if (typeof prop === "string") this.attrs.delete("data-" + toKebab(prop));
        return true;
      },
      has: (_target, prop) => typeof prop === "string" && this.attrs.has("data-" + toKebab(prop)),
      ownKeys: () => [...this.attrs.keys()].filter(k => k.startsWith("data-")).map(k => toCamel(k.slice(5))),
      getOwnPropertyDescriptor: (_target, prop) => typeof prop === "string" && this.attrs.has("data-" + toKebab(prop))
        ? { enumerable: true, configurable: true, value: this.attrs.get("data-" + toKebab(prop)) }
        : undefined,
    });
  }

  get ownerDocument() { return this._ownerDoc; }
  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur === this._ownerDoc.body || cur === this._ownerDoc.documentElement) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(value: string) { this.setAttribute("class", value); }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(value: boolean) { if (value) this.attrs.set("hidden", ""); else this.attrs.delete("hidden"); }
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null; }
  get innerHTML(): string {
    return (this.content ?? this).childNodes.map(n => n instanceof FakeText ? n.textContent : `<${n.tagName.toLowerCase()}>${n.innerHTML}</${n.tagName.toLowerCase()}>`).join("");
  }
  set innerHTML(markup: string) {
    const target = this.content ?? this;
    target.replaceChildren();
    parseHtmlInto(markup, target, this._ownerDoc);
  }
  get attributes() { return Array.from(this.attrs, ([name, value]) => ({ name, value })); }
  getAttributeNames() { return [...this.attrs.keys()]; }
  hasAttribute(name: string) { return this.attrs.has(name.toLowerCase()); }
  isEqualNode(other: FakeChild | null): boolean {
    return other instanceof FakeElement && this.tagName === other.tagName
      && this.attrs.size === other.attrs.size && this.attributes.every(({ name, value }) => other.attrs.get(name) === value)
      && this.childNodes.length === other.childNodes.length && this.childNodes.every((node, i) => node.isEqualNode(other.childNodes[i]!));
  }
  setAttribute(name: string, value: string) {
    const key = name.toLowerCase();
    if (key === "class") this.classList.setFrom(value);
    else if (key === "type") this.type = value;
    this.attrs.set(key, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }
  toggleAttribute(name: string, force = !this.hasAttribute(name)) {
    if (force) this.setAttribute(name, ""); else this.removeAttribute(name);
    return force;
  }
  removeAttribute(name: string) {
    const key = name.toLowerCase();
    if (key === "class") this.classList.setFrom("");
    this.attrs.delete(key);
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const child of this.childNodes) if (child === node || (child instanceof FakeElement && child.contains(node))) return true;
    return false;
  }
  matches(selector: string): boolean {
    return selector.split(",").some(part => matchesSimple(this, part.trim()));
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const results: FakeElement[] = [];
    const parts = selector.split(",").map(s => s.trim()).filter(Boolean);
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (parts.some(p => matchesSelectorChain(child, p, this))) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }
  addEventListener(type: string, callback: (event: unknown) => void, options?: boolean | { capture?: boolean; once?: boolean; signal?: AbortSignal }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const signal = typeof options === "object" ? options?.signal : undefined;
    if (signal?.aborted) return;
    const entry: ListenerEntry = { type, callback, capture, signal };
    if (signal) {
      entry.abortHandler = () => this.removeEventListener(type, callback, capture);
      signal.addEventListener("abort", entry.abortHandler, { once: true });
    }
    this.listeners.push(entry);
  }
  removeEventListener(type: string, callback: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const index = this.listeners.findIndex(e => e.type === type && e.callback === callback && e.capture === capture);
    if (index >= 0) {
      const [removed] = this.listeners.splice(index, 1);
      if (removed?.signal && removed.abortHandler) removed.signal.removeEventListener("abort", removed.abortHandler);
    }
  }
  dispatchEvent(event: { type: string; target?: unknown; preventDefault?: () => void }): boolean {
    if (!event.target) event.target = this;
    for (const entry of [...this.listeners]) {
      if (entry.type === event.type) entry.callback(event);
    }
    return true;
  }
  focus() {}
  select() {}
  setSelectionRange() {}
  scrollIntoView() {}
}

function unescapeCssAttr(raw: string): string {
  return raw.replace(/\\(.)/gu, "$1");
}

function matchesSimple(el: FakeElement, selector: string): boolean {
  let rest = selector.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/u);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith(".")) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/u);
      if (!m || !el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:=(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|([^\]]*)))?\]/u);
      if (!m) return false;
      const attr = m[1]!.toLowerCase();
      const rawVal = m[2] ?? m[3] ?? m[4];
      if (!el.attrs.has(attr)) return false;
      if (rawVal !== undefined && el.attrs.get(attr) !== unescapeCssAttr(rawVal)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(":focus") || rest.startsWith(":hover") || rest.startsWith(":focus-within")) {
      return false;
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelectorChain(el: FakeElement, selector: string, boundary: FakeElement): boolean {
  const parts = selector.split(/\s+>\s+|\s+/u).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchesSimple(el, parts[parts.length - 1]!)) return false;
  let cur = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let found = false;
    while (cur && cur !== boundary.parentElement) {
      if (matchesSimple(cur, parts[i]!)) { found = true; cur = cur.parentElement; break; }
      cur = cur.parentElement;
    }
    if (!found) return false;
  }
  return true;
}

function parseHtmlInto(html: string, root: FakeParentNode, doc: FakeDocument) {
  const stack: FakeElement[] = [];
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/gu;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(html)) !== null) {
    const [, closing, tag, attrText, selfClosing, text] = match;
    const parent = stack.at(-1) ?? root;
    if (text !== undefined) {
      if (text) parent.append(text);
      continue;
    }
    const lower = tag!.toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]!.tagName === lower.toUpperCase()) { stack.length = i; break; }
      }
      continue;
    }
    const el = doc.createElement(lower);
    if (attrText) {
      const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrText)) !== null) {
        const name = am[1]!;
        const val = am[2] ?? am[3] ?? am[4] ?? "";
        el.setAttribute(name, val);
      }
    }
    parent.append(el);
    if (!selfClosing && !VOID_TAGS.has(lower)) stack.push(el);
  }
}

class FakeDocument {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  readonly listeners: ListenerEntry[] = [];
  activeElement: FakeElement | null = null;
  hidden = false;
  constructor(lang = "en") {
    this.documentElement = new FakeElement("html", this);
    this.documentElement.setAttribute("lang", lang);
    this.body = new FakeElement("body", this);
    this.documentElement.append(this.body);
  }
  createElement(tag: string) { return new FakeElement(tag, this); }
  createTextNode(text: string) { return new FakeText(text); }
  addEventListener(type: string, callback: (event: unknown) => void, options?: boolean | { capture?: boolean; signal?: AbortSignal }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const signal = typeof options === "object" ? options?.signal : undefined;
    if (signal?.aborted) return;
    const entry: ListenerEntry = { type, callback, capture, signal };
    if (signal) {
      entry.abortHandler = () => this.removeEventListener(type, callback, capture);
      signal.addEventListener("abort", entry.abortHandler, { once: true });
    }
    this.listeners.push(entry);
  }
  removeEventListener(type: string, callback: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const index = this.listeners.findIndex(e => e.type === type && e.callback === callback && e.capture === capture);
    if (index >= 0) {
      const [removed] = this.listeners.splice(index, 1);
      if (removed?.signal && removed.abortHandler) removed.signal.removeEventListener("abort", removed.abortHandler);
    }
  }
  dispatchEvent(event: { type: string; key?: string; preventDefault?: () => void }) {
    for (const entry of [...this.listeners]) {
      if (entry.type === event.type) entry.callback(event);
    }
    return true;
  }
}

function makeScope() {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  let alive = true;
  const scope = {
    get alive() { return alive; },
    visible: true,
    signal: controller.signal,
    assertCurrent(signal?: AbortSignal) {
      if (!alive) throw Object.assign(new Error("Disposed"), { name: "AbortError" });
      signal?.throwIfAborted();
      controller.signal.throwIfAborted();
    },
    own(cleanup: () => void) {
      cleanups.push(cleanup);
      return () => {
        const index = cleanups.indexOf(cleanup);
        if (index >= 0) cleanups.splice(index, 1);
      };
    },
    listen(target: FakeElement, name: string, callback: (event: unknown) => void, capture = false) {
      target.addEventListener(name, callback, capture);
      const off = () => target.removeEventListener(name, callback, capture);
      return scope.own(off);
    },
    whenVisible(start: (signal: AbortSignal) => (() => void) | void) {
      const stop = start(controller.signal);
      return stop ? scope.own(stop) : () => {};
    },
    dispose() {
      if (!alive) return;
      alive = false;
      controller.abort();
      for (const fn of cleanups.splice(0).reverse()) fn();
    },
  };
  return scope;
}

const cssEscape = (value: string) => value.replace(/([^a-zA-Z0-9_-])/gu, "\\$1");

function bundleModule(entryPath: string): string {
  const result = buildSync({
    entryPoints: [entryPath],
    bundle: true,
    format: "cjs",
    platform: "browser",
    target: "es2022",
    write: false,
  });
  return `(() => { const module = { exports: {} }; const exports = module.exports;\n${result.outputFiles[0]!.text}\nreturn module.exports; })()`;
}

function flush(): Promise<void> {
  return new Promise(resolve => setImmediate(() => setImmediate(resolve)));
}

function createBaseVm(locale: "en" | "zh" | "ja", plugin: string | null, extras: Record<string, unknown> = {}) {
  const doc = new FakeDocument(locale);
  const win = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
  };
  const showCalls: Array<{ target: FakeElement; error: unknown; fallback?: string; steps?: UiFailureSteps }> = [];
  const toastCalls: Array<{ target: FakeElement; error: unknown; fallback?: string; options?: { steps?: UiFailureSteps } }> = [];
  const cssEscaped: string[] = [];
  const context = createContext({
    window: win,
    document: doc,
    navigator: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" },
    HTMLElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLFormElement: FakeElement,
    HTMLSelectElement: FakeElement,
    Element: FakeElement,
    CustomEvent: class { constructor(public type: string, public init?: { detail?: unknown }) {} get detail() { return this.init?.detail; } },
    AbortController,
    AbortSignal,
    URLSearchParams,
    crypto: globalThis.crypto,
    structuredClone,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: () => void) => cb(),
    CSS: { escape: (value: string) => { cssEscaped.push(value); return cssEscape(value); } },
    format: { date: (iso: string) => iso },
    say: { text: (ref: { key?: string } | string) => typeof ref === "string" ? ref : ref.key ?? "" },
    molisWorkRequest: Object.assign(
      async () => { throw new Error("unexpected default molisWorkRequest"); },
      {
        text: (error: unknown, fallback?: string) => (error as { message?: string } | null)?.message || fallback || "fallback",
        show: (target: FakeElement, error: unknown, fallback?: string, steps?: UiFailureSteps) => {
          showCalls.push({ target, error, fallback, steps });
          target.textContent = (error as { message?: string } | null)?.message || fallback || "";
          if (steps?.retry) {
            const btn = doc.createElement("button");
            btn.setAttribute("data-molis-failure-step", "retry");
            target.append(btn);
          }
        },
        toast: (target: FakeElement, error: unknown, fallback?: string, options?: { steps?: UiFailureSteps }) => {
          toastCalls.push({ target, error, fallback, options });
          target.textContent = (error as { message?: string } | null)?.message || fallback || "";
        },
      },
    ),
    ...extras,
  });
  if (plugin) {
    const packs = ["workbench", plugin].flatMap(owner => [
      shippedPagePack(owner, "zh"),
      ...(locale === "zh" ? [] : [shippedPagePack(owner, locale)]),
    ]);
    runInContext(pageTextScriptForPacks(locale, packs), context);
  }
  return { doc, win, context, showCalls, toastCalls, cssEscaped };
}

test("work-brief: preserves structured read failure with retry, keeps ui_host.outcome_unknown intact, and uses SDK createFailureToast", async () => {
  const { doc, context, showCalls, toastCalls } = createBaseVm("en", "work-brief");
  const mount = runInContext(pageClientScript("work-brief"), context) as (host: unknown) => void;
  const root = doc.createElement("div");
  doc.body.append(root);
  const scope = makeScope();
  let lists = 0, reads = 0, refreshes = 0;
  const structuredReadError = Object.assign(new Error("Service unavailable"), {
    code: "actions.unavailable", status: 503, callId: "wb-call-12345678", recovery: "retry",
  });
  const outcomeUnknown = Object.assign(new Error("Outcome not confirmed"), {
    code: "ui_host.outcome_unknown", status: 0, callId: "wb-write-87654321", recovery: "check_result",
  });
  const unreachable = Object.assign(new Error("Failed to fetch"), {
    code: "ui_host.unreachable", status: 0, callId: null, recovery: "retry",
  });
  let mode: "fail-read" | "ok-read" | "fail-refresh-unknown" | "fail-read-unreachable" = "fail-read";
  const host = {
    root,
    projectTitle: () => "Winter",
    projectId: () => "p1",
    readRefusal: () => null,
    mountPluginClient: () => scope,
    onRefresh: () => () => {},
    view: { surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }) },
    invokeAction: async ({ capability_id }: { capability_id: string }) => {
      if (capability_id === "work-brief.issues.list") {
        lists += 1;
        if (lists === 1) throw structuredReadError;
        return { rhythms: [], reads: [], runs: [], missed: [], latest: [], issues: { items: [], next_cursor: null } };
      }
      if (capability_id === "work-brief.briefs.get") {
        reads += 1;
        if (mode === "fail-read") throw structuredReadError;
        if (mode === "fail-read-unreachable") throw unreachable;
        return { brief: null, version: null, proposal: null, edits: [], marks: [] };
      }
      if (capability_id === "work-brief.briefs.refresh") {
        refreshes += 1;
        if (mode === "fail-refresh-unknown") throw outcomeUnknown;
      }
      throw new Error(`unexpected ${capability_id}`);
    },
  };

  mount(host);
  await flush();

  // A failed read of the current page offers an inline retry.
  const failedRead = (index: number) => {
    assert.equal(showCalls.length, index + 1, "a read failure renders through molisWorkRequest.show");
    assert.equal(showCalls[index]!.error, structuredReadError, "exact structured error object with callId/recovery is preserved");
    assert.equal(typeof showCalls[index]!.steps?.retry, "function", "retry step is passed to molisWorkRequest.show");
    assert.ok(root.querySelector("[data-wb-failure]")?.contains(showCalls[index]!.target), "the read failure is on the page before retry");
  };
  failedRead(0);
  showCalls[0]!.steps!.retry!();
  await flush();
  assert.deepEqual([lists, reads], [2, 0]);
  assert.equal(root.querySelector("[data-wb-failure]"), null, "retry recovers the page");
  const openMain = async () => {
    const button = root.querySelector('[data-wb-act="main"]');
    assert.ok(button && !button.disabled);
    root.querySelector("[data-work-brief-body]")!.dispatchEvent({ type: "click", target: button, preventDefault() {} });
    await flush();
  };
  // A brief that cannot be read is not opened: the page stays where it was and says why.
  await openMain();
  assert.equal(reads, 1);
  assert.equal(showCalls.length, 1);
  assert.equal(toastCalls.length, 1);
  assert.equal(toastCalls[0]!.error, structuredReadError, "exact structured error object with callId/recovery is preserved");
  assert.equal(root.querySelector('[data-wb-act="refresh"]'), null, "the brief view is not opened");
  assert.equal(root.querySelector("[data-wb-failure]"), null, "a failed switch must not replace the current page");

  // Asked again, it opens.
  mode = "ok-read";
  await openMain();
  assert.equal(reads, 2);
  assert.equal(root.querySelector("[data-wb-failure]"), null);

  // Trigger a refresh that loses its write receipt (status 0 + ui_host.outcome_unknown / check_result).
  mode = "fail-refresh-unknown";
  const refreshBtn = root.querySelector('[data-wb-act="refresh"]')!;
  assert.ok(refreshBtn);
  root.querySelector("[data-work-brief-body]")!.dispatchEvent({ type: "click", target: refreshBtn, preventDefault() {} });
  await flush();

  assert.equal(toastCalls.length, 2, "failed write routes through SDK createFailureToast -> molisWorkRequest.toast");
  assert.ok(refreshBtn.isConnected && !refreshBtn.disabled, "the same refresh button is available again after the failure");
  assert.equal(toastCalls[1]!.error, outcomeUnknown);
  assert.equal((toastCalls[1]!.error as Error).message, "Outcome not confirmed", "ui_host.outcome_unknown message is said as the platform says it");
  assert.equal((toastCalls[1]!.error as { recovery?: string }).recovery, "check_result");
  assert.equal(typeof toastCalls[1]!.options?.steps?.check_result, "function", "check_result recovery step is wired");

  // A read that got no answer is said in the platform's own words too.
  mode = "fail-read-unreachable";
  toastCalls[1]!.options!.steps!.check_result!();
  await flush();
  assert.equal(reads, 3, "check_result reads the brief again");
  assert.equal(refreshes, 1, "check_result must not repeat the write");
  assert.equal(showCalls.length, 2);
  assert.equal((showCalls[1]!.error as Error).message, "Failed to fetch");
  assert.equal(showCalls[1]!.error, unreachable);
  assert.equal(unreachable.recovery, "retry");
  mode = "fail-read";
  showCalls[1]!.steps!.retry!();
  await flush();
  failedRead(2);
  mode = "ok-read";
  showCalls[2]!.steps!.retry!();
  await flush();
  assert.deepEqual([reads, refreshes], [5, 1], "both retries read without repeating the write");
  assert.equal(root.querySelector("[data-wb-failure]"), null);
  assert.ok(root.querySelector('[data-wb-act="refresh"]'), "the main brief is available again");
  scope.dispose();
});

test("dataset: listFailed uses molisWorkRequest.show with retry and both listFailed and showFailure ignore AbortError", async () => {
  const { doc, context, showCalls } = createBaseVm("en", "dataset", {
    // The sheet is mounted but hidden while the list loads. No grid measurements or mutations in this test.
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  const listError = Object.assign(new Error("Tables temporarily unavailable"), {
    code: "actions.unavailable", status: 503, callId: "ds-call-11112222", recovery: "retry",
  });
  const abortError = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
  let phase: "abort" | "fail" | "ok" = "fail";
  let listCalls = 0;

  context.molisWorkRequest = Object.assign(
    async () => {
      listCalls += 1;
      if (phase === "abort") throw abortError;
      if (phase === "fail") throw listError;
      return { items: [], next_cursor: null, ai_available: true, ai_unavailable_reason: null };
    },
    {
      text: context.molisWorkRequest.text,
      show: context.molisWorkRequest.show,
      toast: context.molisWorkRequest.toast,
    },
  );

  const mount = runInContext(pageClientScript("dataset"), context) as (host: unknown) => void;
  const root = doc.createElement("div");
  doc.body.append(root);
  const scope = makeScope();
  mount({
    root,
    pluginId: "dataset-id",
    projectId: () => "p1",
    pluginRoute: (path: string) => `/plugins/dataset${path}`,
    route: (path: string) => path,
    readRefusal: () => null,
    mountPluginClient: () => scope,
    onRefresh: () => () => {},
  });
  await flush();

  assert.equal(listCalls, 1);
  assert.equal(showCalls.length, 1, "listFailed delegates to molisWorkRequest.show");
  assert.equal(showCalls[0]!.error, listError, "listFailed preserves structured error object");
  assert.equal(typeof showCalls[0]!.steps?.retry, "function");

  // Retry succeeds and clears error box.
  phase = "ok";
  showCalls[0]!.steps!.retry!();
  await flush();
  assert.equal(listCalls, 2);
  assert.equal(root.querySelector(".mw-empty--error"), null);
  scope.dispose();

  // Direct abort check on createPage().showFailure and installList().listFailed.
  const pageMod = runInContext(bundleModule("plugins/native/dataset/src/browser/page.ts"), context) as {
    createPage: (host: unknown, scope: unknown, bench: FakeElement) => { showFailure: (err: unknown) => void };
  };
  const listMod = runInContext(bundleModule("plugins/native/dataset/src/browser/list.ts"), context) as {
    installList: (page: unknown) => void;
  };
  const bench = doc.createElement("div");
  doc.body.append(bench);
  // Build minimal required elements for createPage.
  for (const attr of [
    "data-dataset=directory", "data-dataset-rows", "data-dataset-open-error", "data-dataset-empty",
    "data-dataset-stage-workspace", "data-dataset-editor-title", "data-dataset-editor-status",
    "data-dataset-title", "data-dataset-description", "data-dataset-table", "data-dataset-filter",
    "data-dataset-ai-prompt", "data-dataset-csv", "data-dataset-note", "data-dataset-versions",
    "data-dataset-version-note", "data-dataset-generate-ai", "data-dataset-ai-reason",
    "data-dataset-views", "data-dataset-group-by", "data-dataset-groups", "data-dataset-pager", "data-dataset-rows-empty",
  ]) {
    const [k, v = ""] = attr.split("=");
    const el = doc.createElement("div");
    el.setAttribute(k!, v);
    if (k === "data-dataset-note" || k === "data-dataset-open-error") el.hidden = true;
    bench.append(el);
  }
  const scope2 = makeScope();
  const dsPage = pageMod.createPage({ pluginRoute: (p: string) => p, route: (p: string) => p }, scope2, bench);
  listMod.installList(dsPage);
  const beforeCalls = showCalls.length;
  dsPage.showFailure(abortError);
  (dsPage as unknown as { listFailed: (e: unknown) => void }).listFailed(abortError);
  assert.equal(showCalls.length, beforeCalls, "AbortError must not trigger molisWorkRequest.show");
  assert.equal(bench.querySelector("[data-dataset-note]")!.hidden, true, "AbortError leaves note hidden");
  assert.equal(bench.querySelector("[data-dataset-note]")!.classList.contains("is-error"), false);
  scope2.dispose();
});

test("lingguang: startup list failure does not double-report, showFailure ignores AbortError, and patchPreview escapes dynamic ids", async () => {
  const { doc, context, showCalls, cssEscaped } = createBaseVm("en", "lingguang");
  const listError = Object.assign(new Error("Sparks unreadable"), {
    code: "actions.unavailable", status: 503, callId: "lg-call-99990000", recovery: "retry",
  });
  context.molisWorkRequest = Object.assign(
    async () => { throw listError; },
    {
      text: context.molisWorkRequest.text,
      show: context.molisWorkRequest.show,
      toast: context.molisWorkRequest.toast,
    },
  );
  const mount = runInContext(pageClientScript("lingguang"), context) as (host: unknown) => void;
  const root = doc.createElement("div");
  doc.body.append(root);
  const scope = makeScope();
  mount({
    root,
    pluginId: "lg-id",
    placeKey: "place-1",
    pluginRoute: (path: string) => `/plugins/lg${path}`,
    route: (path: string) => path,
    readRefusal: () => null,
    mountPluginClient: () => scope,
    onRefresh: () => () => {},
  });
  await flush();

  assert.equal(showCalls.length, 1, "initial list failure renders once via listFailed and does not re-throw into showFailure");
  const note = root.querySelector("[data-lingguang-note]")!;
  assert.equal(note.hidden, true, "editor note must stay hidden on startup list failure");
  assert.equal(note.classList.contains("is-error"), false);

  // Verify showFailure ignores AbortError and list.ts escapes record.id with CSS.escape.
  const pageMod = runInContext(bundleModule("plugins/native/lingguang/src/browser/page.ts"), context) as {
    createPage: (host: unknown, life: unknown, bench: FakeElement) => {
      showFailure: (err: unknown) => void;
      remember: (record: Record<string, unknown>, base: unknown) => void;
      el: { note: FakeElement; rowsEl: FakeElement };
      s: { records: unknown[]; picks: Set<string>; fates: Map<string, string>; selected: null; editorBase: null };
    };
  };
  const listMod = runInContext(bundleModule("plugins/native/lingguang/src/browser/list.ts"), context) as {
    installList: (page: unknown) => void;
  };
  const lgPage = pageMod.createPage({ pluginRoute: (p: string) => p, route: (p: string) => p }, scope, root);
  listMod.installList(lgPage);
  const before = showCalls.length;
  lgPage.showFailure(Object.assign(new Error("aborted"), { name: "AbortError" }));
  assert.equal(showCalls.length, before, "AbortError ignored by lingguang showFailure");
  assert.equal(lgPage.el.note.hidden, true);
  assert.equal(lgPage.el.note.classList.contains("is-error"), false);

  const trickyId = 'spark"quoted\\id[1]';
  lgPage.remember({ id: trickyId, title: "Escaped Spark", body: "Body line", created_at: "2026-12-16T00:00:00Z", updated_at: "2026-12-16T00:00:00Z", project_id: "p1", status: "inbox" }, null);
  assert.ok(cssEscaped.includes(trickyId), "patchPreview escapes dynamic record.id through CSS.escape");
  scope.dispose();
});

test("form: startup list failure reports once, showFailure ignores AbortError/dead scope, and the fill page closes on scope dispose", async () => {
  const { doc, context, showCalls } = createBaseVm("en", "form");
  const listError = Object.assign(new Error("Forms unavailable"), {
    code: "actions.unavailable", status: 503, callId: "fm-call-12341234", recovery: "retry",
  });
  context.molisWorkRequest = Object.assign(
    async () => { throw listError; },
    {
      text: context.molisWorkRequest.text,
      show: context.molisWorkRequest.show,
      toast: context.molisWorkRequest.toast,
    },
  );
  const mount = runInContext(pageClientScript("form"), context) as (host: unknown) => void;
  const root = doc.createElement("div");
  doc.body.append(root);
  const scope = makeScope();
  mount({
    root,
    scope,
    pluginId: "form-id",
    projectId: () => "p1",
    pluginRoute: (path: string) => `/plugins/form${path}`,
    route: (path: string) => path,
    onRefresh: () => () => {},
    actionAvailability: async () => ({ available: true }),
    download: async () => true,
    interaction: {},
    confirmBox: async () => false,
  });
  await flush();

  assert.equal(showCalls.length, 1, "startup list failure invokes listFailed only, not both showFailure and listFailed");
  const note = root.querySelector("[data-form-note]")!;
  assert.equal(note.hidden, true, "form editor note stays hidden when listFailed handles startup error");

  // Direct behavioral check on status.ts showFailure + fill-page.ts scope cleanup.
  const statusMod = runInContext(bundleModule("plugins/native/form/src/browser/status.ts"), context) as {
    showFailure: (page: unknown, err: unknown) => void;
  };
  const fillMod = runInContext(bundleModule("plugins/native/form/src/browser/fill-page.ts"), context) as {
    openFillPage: (page: unknown, record: unknown) => void;
  };
  const scope2 = makeScope();
  const note2 = doc.createElement("p");
  note2.hidden = true;
  const fakeFormPage = { host: { scope: scope2 }, note: note2, noteScope: "", tab: "editor", request: async () => ({}) };
  const before = showCalls.length;
  statusMod.showFailure(fakeFormPage, Object.assign(new Error("aborted"), { name: "AbortError" }));
  assert.equal(showCalls.length, before, "form showFailure ignores AbortError");
  assert.equal(note2.hidden, true);
  assert.equal(note2.classList.contains("is-error"), false);

  fillMod.openFillPage(fakeFormPage, { id: "f1", title: "Survey", description: "", questions: [] });
  const fillPage = doc.body.querySelector(".form-fill-page");
  assert.equal(fillPage?.open, true, "the fill page opens as a modal dialog, so Esc and the focus stay with it");

  scope2.dispose();
  assert.equal(fillPage?.open, false, "disposing host.scope closes the dialog");
  assert.equal(doc.body.querySelector(".form-fill-page"), null, "disposing host.scope removes it");

  // Dead scope also blocks showFailure.
  statusMod.showFailure(fakeFormPage, new Error("after dispose"));
  assert.equal(showCalls.length, before, "dead scope blocks showFailure");
  scope.dispose();
});

test("diff: page failure passes steps.retry to molisWorkRequest.show without raw text append and ignores AbortError", async () => {
  const { doc, context, showCalls } = createBaseVm("en", "diff");
  const readError = Object.assign(new Error("Diff service unavailable"), {
    code: "actions.unavailable", status: 503, callId: "df-call-55556666", recovery: "retry",
  });
  let attempts = 0;
  let mode: "fail" | "ok" | "abort" = "fail";
  context.molisWorkRequest = Object.assign(
    async () => {
      attempts += 1;
      if (mode === "abort") throw Object.assign(new Error("aborted"), { name: "AbortError" });
      if (mode === "fail") throw readError;
      return { view: { phase: "ready", group: "snapshots", mode: "unified", rows: [{ kind: "insert", after_number: 1, text: "recovered line" }], message: "", files: [] } };
    },
    {
      text: context.molisWorkRequest.text,
      show: context.molisWorkRequest.show,
      toast: context.molisWorkRequest.toast,
    },
  );
  const mount = runInContext(pageClientScript("diff"), context) as (host: unknown) => void;
  const root = doc.createElement("div");
  doc.body.append(root);
  const scope = makeScope();
  mount({
    root,
    pluginId: "diff-id",
    pluginRoute: (path: string) => path,
    messages: { send() {} },
    mountPluginClient: () => scope,
  });
  await flush();

  assert.equal(attempts, 1);
  assert.equal(showCalls.length, 1);
  assert.equal(showCalls[0]!.error, readError);
  assert.equal(typeof showCalls[0]!.steps?.retry, "function", "diff passes { retry } step to molisWorkRequest.show");
  const note = root.querySelector("[data-companion-status]")!;
  assert.equal(note.textContent, "Diff service unavailable", "no raw diff.stage.retry sentence appended after molisWorkRequest.show");

  // Retry succeeds and renders comparison.
  mode = "ok";
  showCalls[0]!.steps!.retry!();
  await flush();
  assert.equal(attempts, 2);
  assert.ok(root.querySelector("[data-companion-content]")!.innerHTML.includes("recovered line"));

  // AbortError on refresh does not call molisWorkRequest.show.
  mode = "abort";
  const refreshBtn = root.querySelector("[data-companion-refresh]")!;
  root.dispatchEvent({ type: "click", target: refreshBtn, preventDefault() {} });
  await flush();
  assert.equal(showCalls.length, 1, "AbortError does not render a diff failure");
  scope.dispose();
});

test("coding: composer-mount includes recovery: stepOf(error) when submit fails after switching sessions", async () => {
  const { doc, context } = createBaseVm("en", "coding");
  let capturedSubmit: ((input: unknown, signal: AbortSignal, ack: () => void) => Promise<Record<string, unknown>>) | undefined;
  (context.window as Record<string, unknown>).molisComposer = (_el: unknown, opts: { submit: typeof capturedSubmit }) => {
    capturedSubmit = opts.submit;
    return { refresh() {}, hold() {}, setRunning() {} };
  };
  const mod = runInContext(bundleModule("plugins/native/coding/src/browser/main/composer-mount.ts"), context) as {
    mountCodingComposer: (page: unknown, id: string) => void;
  };
  const nextError = { current: Object.assign(new Error("Model required"), { code: "actions.model_required", recovery: "open_model_settings" }) as Error };
  const root = doc.createElement("div");
  const page = {
    root,
    input: doc.createElement("textarea"),
    readText: (k: string) => k,
    q: () => root,
    host: { openItem() {} },
    lifetime: makeScope(),
    s: {
      current: "session-a",
      sessionOnShow: true,
      composerDrawn: "",
      intent: "execute",
      writes: true,
      allRuns: [],
      lastRun: { ref: { run_id: "run-1" }, phase: "running", frozen: { instructions: { trusted: true, files: [] } } },
      state: { sessions: [], models: [], workspaces: [] },
      materialSelections: new Map(), brought: new Map(),
      characterSelections: new Map(),
      mcpSourceSelections: new Map(),
      methodSelections: new Map(),
      configurations: new Map(),
      statuses: new Map(),
    },
    refs: {
      composerModels: { value: () => "m", current: () => null, sighted: () => "", summary: () => "", controls() {} },
      draft: { flush: async () => {}, adapter: () => ({}), owns: () => false, sending: () => {} },
      inputReceipts: {
        steer: async () => {
          // Simulate switching to session-b while send is in flight, then failing.
          page.s.current = "session-b";
          throw nextError.current;
        },
        settled: () => "not-sent",
        inDoubt: () => false,
      },
      commandsUi: { run: async () => {} },
      mentions: async () => [],
      controls: () => {},
      composer: { refresh() {}, hold() {}, setRunning() {} },
      nextRound: () => {},
    },
  };
  mod.mountCodingComposer(page, "session-a");
  assert.ok(capturedSubmit);

  const withRecovery = await capturedSubmit!({ text: "hello", materials: [], delivery: "next-boundary" }, new AbortController().signal, () => {});
  assert.equal(withRecovery.state, "failed");
  assert.equal(withRecovery.recovery, "open_model_settings", "composer outcome carries recovery: stepOf(error) when s.current !== id");

  // Without recovery on error, recovery property is omitted (not null).
  page.s.current = "session-a";
  nextError.current = new Error("Generic failure");
  const withoutRecovery = await capturedSubmit!({ text: "hello", materials: [], delivery: "next-boundary" }, new AbortController().signal, () => {});
  assert.equal(withoutRecovery.state, "failed");
  assert.equal("recovery" in withoutRecovery, false, "recovery omitted when stepOf(error) is null");
});

for (const [now, pictures, chosen, went] of [["running", 0, {}, true], ["completed", 0, {}, false], ["running", 1, {}, false], ["running", 0, { intent: "discuss" }, false], ["running", 0, { model: "[\"p\",\"other\"]" }, false],
  ["running", 0, { effort: "high" }, false], ["running", 0, { skill: true }, false], ["running", 0, { character: true }, false]] as const) test(`coding: words sent as the conversation went on by itself go into the round that began ${went ? "just now" : pictures ? "but for those with a picture, which stay in the box" : Object.keys(chosen).length ? `but for those another ${Object.keys(chosen)[0]} was chosen for, which stay in the box` : "only while there is one"}`, async () => {
  const pick: { intent?: string; model?: string; effort?: string; skill?: true; character?: true } = chosen;
  const { doc, context } = createBaseVm("en", "coding"), steered: unknown[][] = [];
  let submit: ((input: unknown, signal: AbortSignal, ack: () => void) => Promise<{ state: string; message?: string }>) | undefined, acknowledged = 0;
  (context.window as Record<string, unknown>).molisComposer = (_el: unknown, opts: { submit: typeof submit }) => { submit = opts.submit; return { refresh() {}, hold() {}, setRunning() {} }; };
  const mod = runInContext(bundleModule("plugins/native/coding/src/browser/main/composer-mount.ts"), context) as { mountCodingComposer: (page: unknown, id: string) => void };
  const run = (run_id: string, phase: string) => ({ ref: { run_id }, phase, frozen: { role_id: "builder", provider_id: "p", model_id: "m" } }), root = doc.createElement("div"), box = { refresh() {}, hold() {}, setRunning() {} };
  const s = { current: "a", sessionOnShow: true, composerDrawn: "", intent: pick.intent ?? "execute", writes: true, allRuns: [], lastRun: run("before", "completed"), state: { sessions: [], models: [], workspaces: [] }, follow: { resume() {} }, generation: 1,
    materialSelections: new Map(), brought: new Map(), characterSelections: new Map(pick.character ? [["a", {}]] : []), characterTitles: new Map(), mcpSourceSelections: new Map(), methodSelections: new Map(pick.skill ? [["a", [{}]]] : []), configurations: new Map(), statuses: new Map(),
    // The page reads the conversation again and finds what goes on there.
    loading: true, get reading() { s.lastRun = run("after", now); return Promise.resolve("read"); } };
  const page = { root, input: doc.createElement("textarea"), readText: (key: string) => key, q: () => root, host: { openItem() {} }, lifetime: makeScope(), s,
    refs: { composerModels: { value: () => pick.model ?? "[\"p\",\"m\"]", effort: () => pick.effort ? { reasoning_effort: pick.effort } : {}, current: () => null, sighted: () => "", summary: () => "", controls() {} }, draft: { flush: async () => {}, adapter: () => ({}), owns: () => false, sending() {}, took: async () => {} },
      inputReceipts: { open: async () => { throw Object.assign(new Error("busy"), { code: "agent.session_busy" }); }, inDoubt: () => false, settled: () => "not-sent",
        // The page runs in a realm of its own: what it hands over is compared by value.
        steer: async (...given: unknown[]) => { steered.push(JSON.parse(JSON.stringify(given.slice(0, 5))) as unknown[]); (given[5] as () => void)(); return "sent"; } },
      commandsUi: { run: async () => {} }, mentions: async () => [], controls() {}, composer: box, nextRound() {} } };
  mod.mountCodingComposer(page, "a");
  Object.assign(page.refs, { images: { take: () => Array.from({ length: pictures }, () => ({})), waiting: () => "", notice: () => null } });
  const outcome = await submit!({ text: "use the blue one", materials: [] }, new AbortController().signal, () => { acknowledged++; });
  assert.deepEqual([outcome.state, acknowledged, steered], went ? ["sent", 1, [["a", "after", "use the blue one", "next-boundary", []]]] : ["failed", 0, []]);
  assert.equal(outcome.message === "coding.images.next-round", pictures > 0, "a picture kept back says why");
});

test("pages: noteFailure ignores AbortError/aborted lifetime and forwards optional UiFailureSteps", () => {
  const { doc, context, showCalls } = createBaseVm("en", "pages");
  const mod = runInContext(bundleModule("plugins/native/pages/src/browser/notes.ts"), context) as {
    noteFailure: (page: unknown, error: unknown, fallback: string, steps?: UiFailureSteps) => void;
  };
  const note = doc.createElement("p"), listNote = doc.createElement("p"), workspace = { hidden: false };
  note.hidden = listNote.hidden = true;
  const controller = new AbortController();
  const page = { note, listNote, workspace, unshowable: false, lifetime: { signal: controller.signal, own() {} } };

  mod.noteFailure(page, Object.assign(new Error("aborted"), { name: "AbortError" }), "Save failed");
  assert.equal(showCalls.length, 0, "AbortError does not call molisWorkRequest.show");
  assert.equal(note.hidden, true, "AbortError leaves note hidden");
  assert.equal(note.classList.contains("is-error"), false);

  const err = Object.assign(new Error("Try again"), { callId: "pg-12345678", recovery: "retry" });
  const retry = () => {};
  mod.noteFailure(page, err, "Save failed", { retry });
  assert.equal(showCalls.length, 1);
  assert.equal(showCalls[0]!.error, err);
  assert.equal(showCalls[0]!.steps?.retry, retry, "optional UiFailureSteps forwarded to molisWorkRequest.show");
  assert.deepEqual([note.hidden, listNote.hidden], [false, true]);

  workspace.hidden = true;
  mod.noteFailure(page, err, "Save failed", { retry });
  assert.equal(showCalls.length, 2);
  assert.equal(listNote.hidden, false, "with no document open the list says it");

  controller.abort();
  mod.noteFailure(page, err, "Save failed", { retry });
  assert.equal(showCalls.length, 2, "aborted lifetime blocks noteFailure");
});

test("images: showFailure ignores AbortError and dead scope", () => {
  const { doc, context, showCalls } = createBaseVm("en", "images");
  const mod = runInContext(bundleModule("plugins/native/images/src/browser/page.ts"), context) as {
    createPage: (host: unknown, life: unknown, root: FakeElement) => {
      showFailure: (err: unknown, fallback?: string, selector?: string, steps?: UiFailureSteps) => void;
    };
  };
  const root = doc.createElement("div");
  for (const name of ["compose", "prompt", "size", "ratio", "generate", "result", "dialog", "model", "note"]) {
    const el = doc.createElement("div");
    el.setAttribute(`data-images-${name}`, "");
    if (name === "note") el.hidden = true;
    root.append(el);
  }
  const scope = makeScope();
  const page = mod.createPage({ projectId: () => "p1", pluginId: "img", pluginRoute: (p: string) => p, route: (p: string) => p, readRefusal: () => null }, scope, root);
  const note = root.querySelector("[data-images-note]")!;

  page.showFailure(Object.assign(new Error("aborted"), { name: "AbortError" }));
  assert.equal(showCalls.length, 0, "AbortError does not call molisWorkRequest.show");
  assert.equal(note.hidden, true, "AbortError leaves images note hidden");
  assert.equal(note.classList.contains("is-error"), false);

  const err = Object.assign(new Error("Service unavailable"), { callId: "img-call-1", recovery: "retry" });
  const retry = () => {};
  page.showFailure(err, undefined, undefined, { retry });
  assert.equal(showCalls.length, 1);
  assert.equal(showCalls[0]!.error, err);
  assert.equal(showCalls[0]!.steps?.retry, retry);
  assert.equal(note.hidden, false);
  assert.equal(note.classList.contains("is-error"), true);
  scope.dispose();
});

function probeClient(context: ReturnType<typeof createContext>) {
  const source = readFileSync("examples/probe-plugin/src/client.ts", "utf8");
  const { code } = transformSync(source, { loader: "ts", format: "cjs", platform: "browser" });
  return runInContext(`(() => { const module = { exports: {} };\n${code}\nreturn module.exports.default; })()`, context) as (host: unknown) => Promise<void>;
}

test("probe-plugin: client uses t.text for textContent (no double-escaping) and catches click load() rejection cleanly", async () => {
  const { doc, context, showCalls } = createBaseVm("en", null);
  const rawMessages: Record<string, string> = {
    "probe.name": "Probe & Notes <1>",
    "probe.refresh": "Refresh & List 'Now'",
    "probe.open-side": "Open <Side>",
  };
  const escapeHtml = (s: string) => s.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/'/gu, "&#39;");
  const translate = Object.assign(
    (key: string) => escapeHtml(rawMessages[key] ?? key),
    { text: (key: string) => rawMessages[key] ?? key },
  );
  context.t = translate;

  const showNotes = probeClient(context);

  const root = doc.createElement("div");
  doc.body.append(root);
  const scope = makeScope();
  const readError = Object.assign(new Error("Read refused"), { code: "actions.unavailable", callId: "probe-call-1", recovery: "retry" });
  let reads = 0;
  let mode: "fail" | "ok" | "abort" = "fail";

  await showNotes({
    root,
    scope,
    pluginId: "probe-id",
    messages: { send() {} },
    view: {
      initial: { data: { notes: [{ title: "First" }] } },
      readData: async () => {
        reads += 1;
        if (mode === "abort") throw Object.assign(new Error("aborted"), { name: "AbortError" });
        if (mode === "fail") throw readError;
        return { data: { notes: [{ title: "First" }, { title: "Second" }] } };
      },
    },
  });

  const heading = root.querySelector("h2")!;
  const buttons = root.querySelectorAll("button");
  const readBtn = buttons[0]!;
  const openBtn = buttons[1]!;
  assert.equal(heading.textContent, "Probe & Notes <1>", "heading textContent uses t.text without HTML entity escaping");
  assert.equal(readBtn.textContent, "Refresh & List 'Now'", "refresh button textContent uses t.text without HTML entity escaping");
  assert.equal(openBtn.textContent, "Open <Side>", "open-side button textContent uses t.text without HTML entity escaping");
  assert.equal(root.children[root.children.length - 1], openBtn, "open button remains button:last-child for probe e2e selector");

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    readBtn.dispatchEvent({ type: "click", target: readBtn });
    await flush();
    assert.deepEqual(unhandled, [], "rejected refresh click must not cause an unhandledRejection");
    assert.equal(reads, 1);
    assert.equal(readBtn.ariaBusy, null, "ariaBusy is reset in finally after failure");
    assert.equal(showCalls.length, 1);
    assert.equal(showCalls[0]!.error, readError);
    assert.equal(typeof showCalls[0]!.steps?.retry, "function");

    // Retry recovers and clears the alert.
    mode = "ok";
    showCalls[0]!.steps!.retry!();
    await flush();
    assert.equal(reads, 2);
    assert.equal(root.querySelectorAll("li").map(li => li.textContent).join(","), "First,Second");
    assert.equal(root.querySelector('[role="alert"]')!.hidden, true);

    // AbortError on click is ignored cleanly.
    mode = "abort";
    readBtn.dispatchEvent({ type: "click", target: readBtn });
    await flush();
    assert.deepEqual(unhandled, []);
    assert.equal(showCalls.length, 1, "AbortError does not trigger molisWorkRequest.show");
  } finally {
    process.off("unhandledRejection", onUnhandled);
    scope.dispose();
  }
});

test("probe-plugin: the side panel shares its first read with a refresh still in flight", async () => {
  const { doc, context } = createBaseVm("en", null);
  context.t = { text: (key: string) => key };
  const show = probeClient(context);
  const root = doc.createElement("div"), scope = makeScope();
  const first = Promise.withResolvers<{ notes: { title: string }[] }>();
  let calls = 0;
  const opening = show({
    root, scope, pluginId: "probe-id", mount: { surface: "aside" },
    invokeAction: async () => ++calls === 1 ? first.promise : { notes: [{ title: "Second" }] },
  });
  try {
    const button = root.querySelector("button")!;
    button.dispatchEvent({ type: "click", target: button });
    await flush();
    assert.equal(calls, 1);
    assert.equal(button.ariaBusy, "true");
    first.resolve({ notes: [{ title: "First" }] });
    await opening;
    assert.equal(root.querySelector("li")!.textContent, "First");
    assert.equal(button.ariaBusy, null);
    button.dispatchEvent({ type: "click", target: button });
    await flush();
    assert.equal(calls, 2);
    assert.equal(root.querySelector("li")!.textContent, "Second");
  } finally {
    first.resolve({ notes: [] });
    scope.dispose();
    await opening;
  }
});

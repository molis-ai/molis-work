import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import vm from "node:vm";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { gitManifest } from "@molis-ai/molis-work-plugin-git";
import { pageClientScript } from "./page-client-script.js";
import { pageRequest } from "./page-request.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./page-text-packs.js";

// Run the shipped Git module in an empty frame and let it draw both panels.

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const toCamel = (name: string) => name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
const toKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
const unescapeHtml = (text: string) => text.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, "&");

function splitTop(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && ch === sep) { parts.push(input.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

function matchSimple(el: MiniElement, simple: string): boolean {
  let rest = simple.trim();
  while (rest) {
    if (rest.startsWith(":not(")) {
      let depth = 0, end = -1;
      for (let i = 4; i < rest.length; i++) {
        if (rest[i] === "(") depth++;
        else if (rest[i] === ")") { depth--; if (depth === 0) { end = i; break; } }
      }
      const inner = rest.slice(5, end);
      if (matchSelector(el, inner)) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(":disabled")) { if (!el.disabled) return false; rest = rest.slice(9); }
    else if (rest.startsWith(":enabled")) { if (el.disabled) return false; rest = rest.slice(8); }
    else if (rest.startsWith(":checked")) { if (!el.checked) return false; rest = rest.slice(8); }
    else if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      const expr = rest.slice(1, end);
      const eq = expr.indexOf("=");
      if (eq < 0) { if (!el.hasAttribute(expr.trim())) return false; }
      else {
        const key = expr.slice(0, eq).trim();
        let val = expr.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
        if (el.getAttribute(key) !== val) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (!el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("*")) {
      rest = rest.slice(1);
    } else {
      const m = /^([a-zA-Z0-9_-]+)/u.exec(rest);
      if (!m) return false;
      if (el.tagName !== m[1]!.toUpperCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

function matchSelector(el: MiniElement, selector: string): boolean {
  for (const branch of splitTop(selector, ",")) {
    const tokens: Array<{ rel: " " | ">"; part: string }> = [];
    let cur = "", rel: " " | ">" = " ", depth = 0, quote = "";
    for (let i = 0; i < branch.length; i++) {
      const ch = branch[i]!;
      if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === "(" || ch === "[") { depth++; cur += ch; continue; }
      if (ch === ")" || ch === "]") { depth--; cur += ch; continue; }
      if (depth === 0 && (ch === " " || ch === ">")) {
        if (cur) { tokens.push({ rel, part: cur }); cur = ""; rel = " "; }
        if (ch === ">") rel = ">";
        continue;
      }
      cur += ch;
    }
    if (cur) tokens.push({ rel, part: cur });
    const check = (node: MiniElement, idx: number): boolean => {
      if (!matchSimple(node, tokens[idx]!.part)) return false;
      if (idx === 0) return true;
      const needed = tokens[idx]!.rel;
      if (needed === ">") return node.parentElement ? check(node.parentElement, idx - 1) : false;
      for (let up = node.parentElement; up; up = up.parentElement) if (check(up, idx - 1)) return true;
      return false;
    };
    if (tokens.length && check(el, tokens.length - 1)) return true;
  }
  return false;
}

class MiniElement {
  readonly tagName: string;
  parentNode: MiniElement | null = null;
  readonly childNodes: MiniElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  value = "";
  checked = false;
  translate = true;
  type = "";
  href = "";
  target = "";
  rel = "";
  title = "";
  tabIndex = 0;
  readOnly = false;
  scrollTop = 0;
  // Nothing is laid out here: the page reads itself as narrow and starts at its list.
  readonly clientWidth = 0;
  readonly scrollHeight = 0;
  readonly style: Record<string, string> = {};
  private _text = "";
  private readonly onMutate?: () => void;
  readonly classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) if (n) set.add(n);
      this.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = [...set].join(" ");
    },
    toggle: (name: string, force?: boolean) => {
      const has = this.classList.contains(name);
      const next = force ?? !has;
      if (next) this.classList.add(name); else this.classList.remove(name);
      return next;
    },
    contains: (name: string) => this.className.split(/\s+/u).includes(name),
  };
  readonly dataset: Record<string, string>;

  constructor(tag: string, onMutate?: () => void) {
    this.tagName = tag.toUpperCase();
    this.onMutate = onMutate;
    this.dataset = new Proxy<Record<string, string>>({}, {
      get: (_t, prop) => typeof prop === "string" ? this.attrs.get("data-" + toKebab(prop)) : undefined,
      set: (_t, prop, val) => { if (typeof prop === "string") this.setAttribute("data-" + toKebab(prop), String(val)); return true; },
      deleteProperty: (_t, prop) => { if (typeof prop === "string") this.removeAttribute("data-" + toKebab(prop)); return true; },
      ownKeys: () => [...this.attrs.keys()].filter(k => k.startsWith("data-")).map(k => toCamel(k.slice(5))),
      getOwnPropertyDescriptor: (_t, prop) => typeof prop === "string" && this.attrs.has("data-" + toKebab(prop))
        ? { configurable: true, enumerable: true, value: this.attrs.get("data-" + toKebab(prop)) } : undefined,
    });
  }

  get parentElement(): MiniElement | null { return this.parentNode && this.parentNode.tagName !== "#FRAGMENT" ? this.parentNode : null; }
  get children(): MiniElement[] { return this.childNodes.filter(c => !c.tagName.startsWith("#")); }
  get childElementCount(): number { return this.children.length; }
  set innerHTML(html: string) { this.replaceChildren(...parseMiniHtml(html, this.onMutate)); }
  get innerHTML(): string {
    if (!this.childNodes.length) return escapeHtml(this._text);
    return this.childNodes.map(child => {
      const tag = child.localName;
      if (tag === "#text") return escapeHtml(child.textContent);
      const attrs = [...child.attrs].map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join("");
      return `<${tag}${attrs}>` + (VOID_TAGS.has(tag) ? "" : `${child.innerHTML}</${tag}>`);
    }).join("");
  }
  // The SDK's content renderer walks the comparison's elements and attributes before displaying it.
  get localName() { return this.tagName.toLowerCase(); }
  readonly namespaceURI = "http://www.w3.org/1999/xhtml";
  get attributes() { return Array.from(this.attrs, ([name, value]) => ({ name, value, namespaceURI: null })); }
  removeAttributeNode(attribute: { name: string }) { this.removeAttribute(attribute.name); }
  get nextElementSibling(): MiniElement | null {
    const siblings = this.parentNode?.children ?? [];
    const index = siblings.indexOf(this);
    return index >= 0 ? siblings[index + 1] ?? null : null;
  }
  get isConnected(): boolean { return this.tagName === "BODY" || Boolean(this.parentNode?.isConnected); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(v: string) { this.attrs.set("class", v); }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(v: boolean) { if (v) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get disabled(): boolean { return this.attrs.has("disabled"); }
  set disabled(v: boolean) { if (v) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text;
  }
  set textContent(v: string) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes.length = 0;
    this._text = String(v ?? "");
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name.toLowerCase(), String(value));
    if (name === "value") this.value = String(value);
    if (name === "checked") this.checked = true;
    this.onMutate?.();
  }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); this.onMutate?.(); }
  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force ?? !this.hasAttribute(name);
    if (next) this.setAttribute(name, ""); else this.removeAttribute(name);
    return next;
  }
  append(...nodes: Array<MiniElement | string>) {
    for (const raw of nodes) {
      if (typeof raw === "string") {
        const text = new MiniElement("#TEXT", this.onMutate);
        text._text = raw;
        text.parentNode = this;
        this.childNodes.push(text);
      } else if (raw.tagName === "#FRAGMENT") {
        this.append(...raw.childNodes.splice(0));
      } else {
        raw.remove();
        raw.parentNode = this;
        this.childNodes.push(raw);
      }
    }
  }
  insertBefore(node: MiniElement, ref: MiniElement | null) {
    if (node.tagName === "#FRAGMENT") {
      for (const child of node.childNodes.splice(0)) this.insertBefore(child, ref);
      return node;
    }
    node.remove();
    node.parentNode = this;
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (index < 0) this.childNodes.push(node); else this.childNodes.splice(index, 0, node);
    return node;
  }
  replaceChildren(...nodes: Array<MiniElement | string>) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes.length = 0;
    this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  focus() {}
  scrollBy({ top }: { top: number }) { this.scrollTop = Math.max(0, this.scrollTop + top); }
  contains(node: MiniElement | null): boolean { for (let cur = node; cur; cur = cur.parentElement) if (cur === this) return true; return false; }
  checkVisibility(): boolean { return this.isConnected && !this.closest("[hidden]"); }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  matches(selector: string): boolean { return matchSelector(this, selector); }
  closest(selector: string): MiniElement | null {
    for (let cur: MiniElement | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const found: MiniElement[] = [];
    const walk = (node: MiniElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, listener: (event: Record<string, unknown>) => void, options?: { signal?: AbortSignal; once?: boolean }) {
    if (options?.signal?.aborted) return;
    const wrapped = options?.once ? (e: Record<string, unknown>) => { this.removeEventListener(type, wrapped); listener(e); } : listener;
    this.listeners.set(type, [...this.listeners.get(type) ?? [], wrapped]);
    options?.signal?.addEventListener("abort", () => this.removeEventListener(type, wrapped), { once: true });
  }
  removeEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== listener));
  }
  dispatchEvent(event: { type: string; detail?: unknown; target?: MiniElement; currentTarget?: MiniElement; preventDefault?: () => void }) {
    const target = event.target ?? this;
    for (let cur: MiniElement | null = this; cur; cur = cur.parentElement) {
      for (const listener of [...cur.listeners.get(event.type) ?? []]) {
        listener({ preventDefault() {}, ...event, target, currentTarget: cur });
      }
    }
    return true;
  }
  click() { if (!this.disabled) this.dispatchEvent({ type: "click", target: this, button: 0 } as never); }
}

function parseMiniHtml(html: string, onMutate?: () => void): MiniElement[] {
  const root = new MiniElement("#FRAGMENT", onMutate);
  const stack: MiniElement[] = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?)*)\s*(\/?)>|([^<]+)/gu;
  for (const match of html.matchAll(token)) {
    const parent = stack.at(-1)!;
    if (match[1]) {
      const closing = match[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tagName === closing) { stack.length = i; break; }
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const el = new MiniElement(tag, onMutate);
      for (const attr of (match[3] ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/gu)) {
        const name = attr[1]!;
        const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
        el.setAttribute(name, unescapeHtml(value));
      }
      parent.append(el);
      if (!match[4] && !VOID_TAGS.has(tag)) stack.push(el);
    } else if (match[5]) {
      parent.append(unescapeHtml(match[5]));
    }
  }
  return root.childNodes;
}

export async function waitUntil(predicate: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(predicate(), `condition not reached: ${what}`);
}

export function mountGitClientHarness(
  t: TestContext,
  reply: (path: string, method: string, body: Record<string, unknown> | undefined, query: URLSearchParams) => unknown | Promise<unknown>,
  options: { locale?: "zh" | "en" | "ja"; sendCard?: UiPluginClientHost["sendCard"]; holdNextShow?: () => boolean; onShowBlocked?: () => Promise<void> } = {},
) {
  const locale = options.locale ?? "zh";
  const packs = ["workbench", "git"].map(owner => shippedPagePack(owner, locale));
  const observers = new Set<() => void>();
  let mutationQueued = false;
  const notifyMutated = () => {
    if (mutationQueued) return;
    mutationQueued = true;
    queueMicrotask(() => { mutationQueued = false; for (const cb of observers) cb(); });
  };

  const body = new MiniElement("body", notifyMutated);
  const root = new MiniElement("section", notifyMutated);
  root.setAttribute("data-work-surface", gitManifest.plugin_uuid);
  body.append(root);

  const requests: string[] = [], aborted: string[] = [];
  const bodies = new Map<string, Record<string, unknown>[]>();
  const blocked = new Set<string>();
  const pending = new Map<string, Array<{ resolve(v: unknown): void; reject(e: unknown): void }>>();
  const drafts = new Map<string, string>();
  const refreshHandlers = new Set<() => unknown>();

  let visible = false, alive = true, viewController = new AbortController();
  const lifeController = new AbortController();
  const visibleEffects: Array<{ start: (signal: AbortSignal) => (() => void) | void; stop?: (() => void) | void }> = [];
  const mountPluginClient = () => ({
    get alive() { return alive; },
    get visible() { return visible; },
    signal: lifeController.signal,
    assertCurrent(signal?: AbortSignal) {
      if (!alive || signal?.aborted) throw new DOMException("Aborted", "AbortError");
    },
    listen(target: MiniElement, type: string, listener: (e: Record<string, unknown>) => void) {
      target.addEventListener(type, listener, { signal: lifeController.signal });
    },
    whenVisible(start: (signal: AbortSignal) => (() => void) | void) {
      const effect: { start: typeof start; stop?: (() => void) | void } = { start };
      visibleEffects.push(effect);
      if (visible) effect.stop = start(viewController.signal);
    },
  });

  const setVisible = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    if (visible) {
      viewController = new AbortController();
      for (const effect of visibleEffects) effect.stop = effect.start(viewController.signal);
    } else {
      viewController.abort(new DOMException("View hidden", "AbortError"));
      for (const effect of visibleEffects) { const stop = effect.stop; effect.stop = undefined; stop?.(); }
    }
  };
  t.after(() => { alive = false; setVisible(false); lifeController.abort(); });

  const route = async (url: string, init: { method?: string; body?: Record<string, unknown>; signal?: AbortSignal } = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const parsed = new URL(url, "http://127.0.0.1");
    const key = `${method} ${parsed.pathname}`;
    if (init.body && method === "POST") bodies.set(key, [...bodies.get(key) ?? [], init.body]);
    requests.push(key);
    if (blocked.has(key)) {
      return await new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        pending.set(key, [...pending.get(key) ?? [], entry]);
        init.signal?.addEventListener("abort", () => {
          aborted.push(key);
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }
    const result = await reply(parsed.pathname, method, init.body, parsed.searchParams);
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return result;
  };

  let decide: ((state: string) => unknown) | undefined;
  let shows = 0;

  class FakeMutationObserver {
    constructor(private readonly callback: () => void) {}
    observe() { observers.add(this.callback); }
    disconnect() { observers.delete(this.callback); }
  }
  const fakeDocument = {
    body,
    documentElement: Object.assign(new MiniElement("html"), { lang: locale }),
    hasFocus: () => visible,
    createElement: (tag: string) => {
      if (tag !== "template") return new MiniElement(tag, notifyMutated);
      const content = new MiniElement("#FRAGMENT");
      return { content, set innerHTML(html: string) { content.replaceChildren(...parseMiniHtml(html)); } };
    },
    createTextNode: (text: string) => Object.assign(new MiniElement("#TEXT", notifyMutated), { textContent: text }),
    createDocumentFragment: () => new MiniElement("#FRAGMENT", notifyMutated),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };

  const sandbox: Record<string, unknown> = {
    document: fakeDocument,
    window: {},
    HTMLElement: MiniElement,
    Element: MiniElement,
    MutationObserver: FakeMutationObserver,
    molisWorkRequest: pageRequest({
      origin: "http://127.0.0.1", token: () => "page", newKey: randomUUID, readText: pageTextForPacks(locale, packs),
      fetch: async (url, init) => Response.json(await route(url, {
        method: init.method, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined, signal: init.signal,
      })),
    }, fakeDocument.createElement),
    crypto: { randomUUID, subtle: globalThis.crypto.subtle },
    URL, URLSearchParams, AbortController, AbortSignal, DOMException, TextEncoder,
    Uint8Array, Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math, Date,
    setTimeout, clearTimeout, queueMicrotask, addEventListener() {}, removeEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const factory = vm.runInContext(pageClientScript("git"), ctx) as (host: unknown) => unknown;

  const host = {
    root,
    pluginId: gitManifest.plugin_uuid,
    route: (path: string) => path,
    pluginRoute: (path: string) => "/git" + path,
    headers: () => ({}),
    mountPluginClient,
    sendCard: options.sendCard,
    onRefresh: (handler: () => unknown) => { refreshHandlers.add(handler); return () => refreshHandlers.delete(handler); },
    drafts: {
      read: async (key: string) => drafts.get(key) ?? null,
      write: async (key: string, value: string | null) => { if (value === null) drafts.delete(key); else drafts.set(key, value); },
      compareAndSwap: async (key: string, expected: string | null, value: string | null) => {
        if ((drafts.get(key) ?? null) !== expected) return false;
        if (value === null) drafts.delete(key); else drafts.set(key, value);
        return true;
      },
    },
    reviews: {
      show: async (_el: unknown, _query: unknown, opts: { onDecision: (state: string) => unknown }) => {
        decide = opts.onDecision;
        shows++;
        if (options.holdNextShow?.()) await options.onShowBlocked?.();
      },
    },
  };
  factory(host);
  Object.assign(root.querySelector("[data-git-diff]")!, { ownerDocument: fakeDocument });

  const q = (selector: string) => {
    const found = root.querySelector(selector);
    assert.ok(found, `missing ${selector}`);
    return found;
  };
  const count = (key: string) => requests.filter(r => r === key).length;
  const fireRefresh = async () => { await Promise.all([...refreshHandlers].map(h => h())); };
  return { root, q, setVisible, count, requests, bodies, aborted, blocked, pending, fireRefresh,
    get shows() { return shows; },
    decide: (state: string) => { assert.ok(decide, "review onDecision registered"); return decide(state); } };
}

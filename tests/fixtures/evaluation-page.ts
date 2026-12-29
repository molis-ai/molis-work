import { installPageClientText, pageTextForPacks, shippedPagePack } from "./page-text-packs.js";

const unescapeAttr = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

const kebabToCamel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

type Listener = (event: FakeEvent) => void;

export class FakeEvent {
  type: string;
  target: FakeElement | null;
  bubbles: boolean;
  defaultPrevented = false;
  key?: string;
  newState?: "open" | "closed";
  private stopped = false;

  constructor(type: string, init: { target?: FakeElement | null; bubbles?: boolean; key?: string; newState?: "open" | "closed" } = {}) {
    this.type = type;
    this.target = init.target ?? null;
    this.bubbles = init.bubbles ?? false;
    this.key = init.key;
    this.newState = init.newState;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  get propagationStopped() { return this.stopped; }
}

const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

class FakeElement {
  tagName: string;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  files: Array<{ name: string; text(): Promise<string> }> | null = null;
  text = "";
  private listeners = new Map<string, Array<{ fn: Listener; capture: boolean }>>();
  private popoverOpen = false;
  private doc: FakeDocument;

  constructor(tagName: string, doc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.doc = doc;
  }
  get id() { return this.attrs.get("id") ?? ""; }
  set id(v: string) { this.attrs.set("id", v); }
  get className() { return this.attrs.get("class") ?? ""; }
  set className(v: string) { this.attrs.set("class", v); }
  get classList() {
    const tokens = () => new Set((this.attrs.get("class") ?? "").split(/\s+/).filter(Boolean));
    return {
      contains: (name: string) => tokens().has(name),
      add: (name: string) => { const next = tokens(); next.add(name); this.attrs.set("class", [...next].join(" ")); },
      remove: (name: string) => { const next = tokens(); next.delete(name); this.attrs.set("class", [...next].join(" ")); },
    };
  }
  get dataset(): Record<string, string | undefined> {
    return new Proxy({}, {
      get: (_, prop: string) => this.attrs.get("data-" + prop.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())),
      set: (_, prop: string, value: string) => {
        this.attrs.set("data-" + prop.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), String(value));
        return true;
      },
      deleteProperty: (_, prop: string) => {
        this.attrs.delete("data-" + prop.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()));
        return true;
      },
      ownKeys: () => [...this.attrs.keys()].filter((k) => k.startsWith("data-")).map((k) => kebabToCamel(k.slice(5))),
      getOwnPropertyDescriptor: (_, prop: string) => {
        const key = "data-" + prop.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        return this.attrs.has(key) ? { enumerable: true, configurable: true, value: this.attrs.get(key) } : undefined;
      },
    });
  }
  get attributes() {
    return [...this.attrs.entries()].map(([name, value]) => ({ name, value }));
  }
  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur === this.doc.documentElement) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  get innerHTML() {
    return this.children.map((c) => c.outerHTML).join("") || this.text;
  }
  set innerHTML(html: string) {
    const parsed = parseHtml(html, this.doc);
    this.textContent = parsed.text;
    for (const child of parsed.children) this.append(child);
  }
  get textContent(): string {
    return this.children.length ? this.children.map((c) => c.textContent).join("") : this.text;
  }
  set textContent(value: string) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.text = value;
  }
  get outerHTML(): string {
    const tag = this.tagName.toLowerCase();
    const attrStr = [...this.attrs.entries()].map(([k, v]) => (v === "" ? ` ${k}` : ` ${k}="${v}"`)).join("");
    return `<${tag}${attrStr}>${this.innerHTML}</${tag}>`;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
    if (name === "value") this.value = String(value);
  }
  getAttribute(name: string) { return this.attrs.has(name) ? this.attrs.get(name)! : null; }
  hasAttribute(name: string) { return this.attrs.has(name); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  contains(node: FakeElement | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  checkVisibility() { return this.isConnected && !this.closest("[hidden]"); }
  getBoundingClientRect() { return { left: 24, top: 80, right: 140, bottom: 112, width: 116, height: 32 }; }
  get offsetHeight() { return 120; }
  get offsetWidth() { return 240; }
  focus() { this.doc.activeElement = this; }
  click() {
    this.doc.dispatch(this, new FakeEvent("click", { target: this, bubbles: true }));
    if (this.tagName === "INPUT" && this.files?.length) {
      this.doc.dispatch(this, new FakeEvent("change", { target: this, bubbles: true }));
    }
  }
  showPopover() {
    if (this.popoverOpen) return;
    this.popoverOpen = true;
    queueMicrotask(() => this.doc.dispatch(this, new FakeEvent("toggle", { target: this, bubbles: false, newState: "open" })));
  }
  hidePopover() {
    if (!this.popoverOpen) return;
    this.popoverOpen = false;
    queueMicrotask(() => this.doc.dispatch(this, new FakeEvent("toggle", { target: this, bubbles: false, newState: "closed" })));
  }
  addEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  invokeListeners(event: FakeEvent, capturePhase: boolean) {
    for (const entry of this.listeners.get(event.type) ?? []) {
      if (entry.capture === capturePhase) entry.fn(event);
    }
  }
  matches(selector: string): boolean {
    return selector.split(",").some((part) => this.matchesSingle(part.trim()));
  }
  private matchesSingle(sel: string): boolean {
    if (!sel) return false;
    if (sel.includes(":popover-open")) {
      if (!this.popoverOpen) return false;
      sel = sel.replace(":popover-open", "");
      if (!sel) return true;
    }
    if (sel.includes(":not(:disabled)")) {
      if (this.hasAttribute("disabled")) return false;
      sel = sel.replace(":not(:disabled)", "");
    }
    const tagMatch = sel.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch && this.tagName !== tagMatch[0].toUpperCase()) return false;
    for (const m of sel.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
      if (this.id !== m[1]) return false;
    }
    for (const m of sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!this.classList.contains(m[1]!)) return false;
    }
    for (const m of sel.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)) {
      const name = m[1]!;
      const expected = m[2];
      if (!this.attrs.has(name)) return false;
      if (expected !== undefined && this.attrs.get(name) !== expected) return false;
    }
    return true;
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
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

function parseHtml(html: string, doc: FakeDocument): { children: FakeElement[]; text: string } {
  const root = new FakeElement("template", doc);
  const stack: FakeElement[] = [root];
  const token = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/g;
  for (const match of html.matchAll(token)) {
    const raw = match[0];
    const tag = match[1];
    const rest = match[2] ?? "";
    const textChunk = match[3];
    if (textChunk !== undefined) {
      const current = stack.at(-1)!;
      if (textChunk.trim() || current.children.length === 0) {
        const decoded = unescapeAttr(textChunk);
        if (current.tagName === "TEXTAREA") current.value += decoded;
        current.text += decoded;
      }
      continue;
    }
    if (raw.startsWith("</")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = new FakeElement(tag!, doc);
    for (const attr of rest.matchAll(/([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:="([^"]*)")?/g)) {
      el.setAttribute(attr[1]!, attr[2] !== undefined ? unescapeAttr(attr[2]) : "");
    }
    stack.at(-1)!.append(el);
    if (!VOID_TAGS.has(tag!.toLowerCase()) && !rest.trim().endsWith("/")) stack.push(el);
  }
  return { children: root.children, text: root.text };
}

export class FakeDocument {
  documentElement: FakeElement;
  body: FakeElement;
  activeElement: FakeElement | null = null;
  listeners: Array<{ type: string; fn: Listener; capture: boolean }> = [];
  onCreateElement?: (tag: string, el: FakeElement) => void;

  constructor() {
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.append(this.body);
  }
  createElement(tag: string) {
    const el = new FakeElement(tag, this);
    if (!(el instanceof HTMLElement)) throw new Error("Install the evaluation page before creating elements");
    this.onCreateElement?.(tag.toLowerCase(), el);
    return el;
  }
  getElementById(id: string) { return this.documentElement.querySelector(`#${id}`); }
  querySelector(selector: string) { return this.documentElement.querySelector(selector); }
  querySelectorAll(selector: string) { return this.documentElement.querySelectorAll(selector); }
  addEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.listeners.push({ type, fn, capture });
  }
  removeEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.listeners = this.listeners.filter((entry) => !(entry.type === type && entry.fn === fn && entry.capture === capture));
  }
  dispatch(target: FakeElement, event: FakeEvent) {
    event.target = target;
    const chain: FakeElement[] = [];
    for (let cur: FakeElement | null = target; cur; cur = cur.parentElement) chain.unshift(cur);
    for (const entry of [...this.listeners]) {
      if (entry.type === event.type && entry.capture) entry.fn(event);
    }
    for (const node of chain) {
      if (event.propagationStopped) return event;
      node.invokeListeners(event, true);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      if (event.propagationStopped) return event;
      chain[i]!.invokeListeners(event, false);
      if (!event.bubbles) break;
    }
    if (event.bubbles && !event.propagationStopped) {
      for (const entry of [...this.listeners]) {
        if (entry.type === event.type && !entry.capture) entry.fn(event);
      }
    }
    return event;
  }
}

export function installDom(locale: "en" | "zh" | "ja" = "en") {
  const doc = new FakeDocument();
  const packs = [shippedPagePack("workbench", locale)];
  installPageClientText(locale, packs);
  const translate = pageTextForPacks(locale, packs);
  const g = globalThis as Record<string, unknown>;
  g.document = doc;
  g.HTMLElement = FakeElement;
  g.CSS = { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&") };
  g.innerWidth = 1280;
  g.innerHeight = 800;
  g.addEventListener = () => {};
  g.getComputedStyle = () => ({ overflowY: "visible" });
  g.location = { pathname: "/settings/evaluation", search: "" };
  g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.molisWorkSubscribeShellEvents = () => ({ close() {} });
  g.molisAnchoredMenu = false;
  const toast = doc.createElement("div");
  toast.setAttribute("data-settings-toast", "");
  doc.body.append(toast);
  return { doc, translate };
}

export function makeRoot(doc: FakeDocument) {
  const root = doc.createElement("section");
  root.setAttribute("data-ev-models", "[]");
  const body = doc.createElement("div");
  body.setAttribute("data-ev-body", "");
  root.append(body);
  doc.body.append(root);
  return { root, body };
}

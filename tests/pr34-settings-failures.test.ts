import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { DecideProjectGuidanceProposalInput, UpdateProjectGuidanceInput } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// Minimal in-memory DOM + globalThis stubs installed before importing browser modules
// (several modules capture `globalThis.t` at module-evaluation time).

type EventListenerFn = (event: FakeEvent) => void;

class FakeEvent {
  readonly type: string;
  target: FakeElement | null = null;
  defaultPrevented = false;
  stopped = false;
  readonly detail?: unknown;
  constructor(type: string, init?: { detail?: unknown; bubbles?: boolean }) {
    this.type = type;
    this.detail = init?.detail;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

class FakeClassList {
  private readonly items = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  syncFromString(value: string) {
    this.items.clear();
    for (const part of value.split(/\s+/u).filter(Boolean)) this.items.add(part);
  }
  toString() { return [...this.items].join(" "); }
  add(...names: string[]) { for (const n of names) if (n) this.items.add(n); this.owner._className = this.toString(); }
  remove(...names: string[]) { for (const n of names) this.items.delete(n); this.owner._className = this.toString(); }
  contains(name: string) { return this.items.has(name); }
  toggle(name: string, force?: boolean) {
    const on = force === undefined ? !this.items.has(name) : Boolean(force);
    if (on) this.items.add(name); else this.items.delete(name);
    this.owner._className = this.toString();
    return on;
  }
}

const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link", "source"]);

function decodeEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function kebabToCamel(kebab: string): string {
  return kebab.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function camelToKebab(camel: string): string {
  return camel.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function parseSimpleHtml(doc: FakeDocument, html: string): FakeElement[] {
  const roots: FakeElement[] = [];
  const stack: FakeElement[] = [];
  const tokenRe = /<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/gu;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(html)) !== null) {
    const [, closeTag, openTag, attrText, selfClose, text] = match;
    if (closeTag) {
      const lowered = closeTag.toLowerCase();
      while (stack.length && stack.at(-1)!.tagName.toLowerCase() !== lowered) stack.pop();
      stack.pop();
      continue;
    }
    if (openTag) {
      const el = doc.createElement(openTag);
      const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrText || "")) !== null) {
        const name = am[1]!;
        const val = am[2] !== undefined ? decodeEntities(am[2]) : am[3] !== undefined ? decodeEntities(am[3]) : am[4] !== undefined ? decodeEntities(am[4]) : "";
        el.setAttribute(name, val);
      }
      if (stack.length) stack.at(-1)!.append(el);
      else roots.push(el);
      if (!selfClose && !VOID_TAGS.has(openTag.toLowerCase())) stack.push(el);
      continue;
    }
    if (text && stack.length) {
      const parent = stack.at(-1)!;
      parent._text += decodeEntities(text);
    }
  }
  return roots;
}

function matchSingleSelector(el: FakeElement, sel: string): boolean {
  let rest = sel.trim();
  if (!rest) return false;
  const tagMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/u.exec(rest);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[1]!.toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length) {
    if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (!el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = /^\[([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/u.exec(rest);
      if (!m) return false;
      const attrName = m[1]!;
      const expected = m[2] ?? m[3] ?? m[4];
      const actual = el.getAttribute(attrName);
      if (expected === undefined) {
        if (actual === null) return false;
      } else if (actual !== expected) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(":not(")) {
      const end = rest.indexOf(")");
      const inner = rest.slice(5, end);
      if (matchSingleSelector(el, inner)) return false;
      rest = rest.slice(end + 1);
    } else {
      return false;
    }
  }
  return true;
}

function matchCompound(el: FakeElement, selector: string): boolean {
  const parts = selector.trim().split(/\s+/u).filter(Boolean);
  if (!parts.length) return false;
  if (!matchSingleSelector(el, parts.at(-1)!)) return false;
  let curr = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i--) {
    const needed = parts[i]!;
    while (curr && !matchSingleSelector(curr, needed)) curr = curr.parentElement;
    if (!curr) return false;
    curr = curr.parentElement;
  }
  return true;
}

function matchesSelectorList(el: FakeElement, selectorList: string): boolean {
  return selectorList.split(",").some((part) => matchCompound(el, part));
}

class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly classList: FakeClassList;
  readonly listeners = new Map<string, EventListenerFn[]>();
  parentElement: FakeElement | null = null;
  _className = "";
  _text = "";
  _value = "";
  _defaultValue = "";
  _checked = false;
  _defaultChecked = false;
  _selected = false;
  _defaultSelected = false;
  _open = false;
  tabIndex = 0;
  type = "";
  style: Record<string, string> = {};
  scrollTop = 0;
  onclick: ((ev: unknown) => unknown) | null = null;
  readonly options: FakeElement[] = [];

  readonly dataset: Record<string, string>;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new FakeClassList(this);
    const self = this;
    this.dataset = new Proxy({} as Record<string, string>, {
      has(_, prop) { return typeof prop === "string" && self.attributes.has(`data-${camelToKebab(prop)}`); },
      get(_, prop) {
        if (typeof prop !== "string") return undefined;
        return self.attributes.get(`data-${camelToKebab(prop)}`);
      },
      set(_, prop, val) {
        if (typeof prop === "string") self.setAttribute(`data-${camelToKebab(prop)}`, String(val));
        return true;
      },
      deleteProperty(_, prop) {
        if (typeof prop === "string") self.removeAttribute(`data-${camelToKebab(prop)}`);
        return true;
      },
    });
  }

  get className() { return this._className; }
  set className(val: string) { this._className = val; this.classList.syncFromString(val); this.attributes.set("class", val); }

  get id() { return this.getAttribute("id") ?? ""; }
  set id(val: string) { this.setAttribute("id", val); }

  get name() { return this.getAttribute("name") ?? ""; }
  set name(val: string) { this.setAttribute("name", val); }

  get role() { return this.getAttribute("role") ?? ""; }
  set role(val: string) { this.setAttribute("role", val); }

  get title() { return this.getAttribute("title") ?? ""; }
  set title(val: string) { this.setAttribute("title", val); }

  get ariaLabel() { return this.getAttribute("aria-label") ?? ""; }
  set ariaLabel(val: string) { this.setAttribute("aria-label", val); }

  get hidden() { return this.attributes.has("hidden"); }
  set hidden(val: boolean) { if (val) this.attributes.set("hidden", ""); else this.attributes.delete("hidden"); }

  get disabled() { return this.attributes.has("disabled"); }
  set disabled(val: boolean) { if (val) this.attributes.set("disabled", ""); else this.attributes.delete("disabled"); }

  get required() { return this.attributes.has("required"); }
  set required(val: boolean) { if (val) this.attributes.set("required", ""); else this.attributes.delete("required"); }

  get checked() { return this._checked; }
  set checked(val: boolean) { this._checked = Boolean(val); }

  get defaultChecked() { return this._defaultChecked; }
  set defaultChecked(val: boolean) { this._defaultChecked = Boolean(val); }

  get value() {
    if (this.tagName === "SELECT") {
      const sel = this.options.find((o) => o._selected) ?? this.options[0];
      return sel ? sel.value : this._value;
    }
    return this._value;
  }
  set value(val: string) {
    this._value = String(val);
    if (this.tagName === "SELECT") {
      for (const o of this.options) o._selected = o.value === this._value;
    }
  }

  get valueAsNumber() { return Number(this.value); }

  get defaultValue() { return this._defaultValue; }
  set defaultValue(val: string) { this._defaultValue = String(val); }

  get selected() { return this._selected; }
  set selected(val: boolean) { this._selected = Boolean(val); }

  get defaultSelected() { return this._defaultSelected; }
  set defaultSelected(val: boolean) { this._defaultSelected = Boolean(val); }

  get open() { return this._open; }
  set open(val: boolean) { this._open = Boolean(val); }

  get isConnected() {
    let curr: FakeElement | null = this;
    while (curr.parentElement) curr = curr.parentElement;
    return curr === this.ownerDocument.documentElement;
  }

  get firstElementChild() { return this.children[0] ?? null; }
  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }
  get childElementCount() { return this.children.length; }

  get textContent(): string {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    this._text = String(val ?? "");
  }

  get innerHTML(): string { return this.textContent; }
  set innerHTML(html: string) {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    this.options.length = 0;
    this._text = "";
    const nodes = parseSimpleHtml(this.ownerDocument, String(html ?? ""));
    for (const node of nodes) this.append(node);
  }

  get outerHTML(): string {
    const attrs = [...this.attributes.entries()].map(([k, v]) => v === "" ? ` ${k}` : ` ${k}="${v}"`).join("");
    return `<${this.tagName.toLowerCase()}${attrs}>${this.textContent}</${this.tagName.toLowerCase()}>`;
  }

  get content() {
    const frag = this.ownerDocument.createElement("#fragment");
    for (const c of this.children) frag.children.push(c);
    return frag;
  }

  get elements() {
    const byName = new Map<string, FakeElement>();
    for (const node of this.querySelectorAll("input, select, textarea")) {
      const name = node.getAttribute("name");
      if (name) byName.set(name, node);
    }
    return new Proxy({ namedItem: (name: string) => byName.get(name) ?? null } as Record<string, unknown>, {
      get(target, prop) {
        if (prop === "namedItem") return target.namedItem;
        if (typeof prop === "string" && byName.has(prop)) return byName.get(prop);
        return undefined;
      },
    });
  }

  add(option: FakeElement) {
    this.append(option);
  }

  setAttribute(name: string, value: string) {
    const lowered = name.toLowerCase();
    this.attributes.set(lowered, String(value));
    if (lowered === "class") { this._className = String(value); this.classList.syncFromString(this._className); }
    if (lowered === "type") this.type = String(value);
    if (lowered === "value") { this._value = String(value); this._defaultValue = String(value); }
    if (lowered === "checked") { this._checked = true; this._defaultChecked = true; }
    if (lowered === "selected") { this._selected = true; this._defaultSelected = true; }
    if (lowered.startsWith("data-")) {
      // Proxy reads attributes directly.
      void kebabToCamel(lowered.slice(5));
    }
  }
  getAttribute(name: string): string | null {
    const lowered = name.toLowerCase();
    return this.attributes.has(lowered) ? this.attributes.get(lowered)! : null;
  }
  hasAttribute(name: string) { return this.attributes.has(name.toLowerCase()); }
  removeAttribute(name: string) {
    const lowered = name.toLowerCase();
    this.attributes.delete(lowered);
    if (lowered === "class") { this._className = ""; this.classList.syncFromString(""); }
  }
  toggleAttribute(name: string, force?: boolean) {
    const on = force === undefined ? !this.hasAttribute(name) : Boolean(force);
    if (on) this.setAttribute(name, ""); else this.removeAttribute(name);
    return on;
  }

  append(...nodes: Array<FakeElement | string>) {
    for (const node of nodes) {
      if (typeof node === "string") { this._text += node; continue; }
      node.remove();
      node.parentElement = this;
      this.children.push(node);
      if (this.tagName === "SELECT" && node.tagName === "OPTION") {
        if (node._selected && !this.hasAttribute("multiple")) for (const prior of this.options) prior._selected = false;
        this.options.push(node);
        if (this.options.length === 1 && !node._selected) { node._selected = true; node._defaultSelected = true; }
      }
    }
  }
  prepend(...nodes: Array<FakeElement | string>) {
    for (const node of nodes.reverse()) {
      if (typeof node === "string") { this._text = node + this._text; continue; }
      node.remove();
      node.parentElement = this;
      this.children.unshift(node);
    }
  }
  before(node: FakeElement) {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) {
      node.remove();
      node.parentElement = this.parentElement;
      this.parentElement.children.splice(idx, 0, node);
    }
  }
  after(node: FakeElement) {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) {
      node.remove();
      node.parentElement = this.parentElement;
      this.parentElement.children.splice(idx + 1, 0, node);
    }
  }
  insertBefore(node: FakeElement, ref: FakeElement | null) {
    node.remove();
    node.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, node);
    else this.children.push(node);
    return node;
  }
  insertAdjacentHTML(_pos: string, html: string) {
    for (const node of parseSimpleHtml(this.ownerDocument, html)) this.append(node);
  }
  replaceChildren(...nodes: Array<FakeElement | string>) {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    this.options.length = 0;
    this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  contains(other: FakeElement | null): boolean {
    let curr: FakeElement | null = other;
    while (curr) {
      if (curr === this) return true;
      curr = curr.parentElement;
    }
    return false;
  }
  matches(selector: string) { return matchesSelectorList(this, selector); }
  closest(selector: string): FakeElement | null {
    let curr: FakeElement | null = this;
    while (curr) {
      if (matchesSelectorList(curr, selector)) return curr;
      curr = curr.parentElement;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    if (selector.startsWith(":scope > ")) return this.children.filter(child => child.matches(selector.slice(9)));
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (matchesSelectorList(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: string, fn: EventListenerFn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: EventListenerFn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(event: FakeEvent) {
    if (!event.target) event.target = this;
    let curr: FakeElement | null = this;
    while (curr && !event.stopped) {
      for (const fn of [...(curr.listeners.get(event.type) ?? [])]) fn(event);
      curr = curr.parentElement;
    }
    return !event.defaultPrevented;
  }
  click() {
    const ev = new FakeEvent("click");
    this.dispatchEvent(ev);
    if (this.onclick) this.onclick(ev);
  }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() { /* Geometry is exercised in the browser. */ }
  showModal() { this._open = true; }
  close() { this._open = false; this.dispatchEvent(new FakeEvent("close")); }
  checkVisibility() { return !this.hidden; }
  getBoundingClientRect() { return { top: 10, bottom: 50, left: 0, right: 100, width: 100, height: 40 }; }
  isEqualNode(other: FakeElement) { return this.outerHTML === other.outerHTML; }
  cloneNode() { return this; }
}

class FakeDocument {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  readonly location = { pathname: "/projects/p-1", search: "" };
  activeElement: FakeElement;
  readonly listeners = new Map<string, EventListenerFn[]>();
  constructor() {
    this.documentElement = new FakeElement("html", this);
    this.documentElement.setAttribute("lang", "en");
    this.body = new FakeElement("body", this);
    this.documentElement.append(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string) { return new FakeElement(tag, this); }
  createTextNode(text: string) { const el = new FakeElement("#text", this); el._text = text; return el; }
  querySelector(sel: string) { return this.documentElement.querySelector(sel); }
  querySelectorAll(sel: string) { return this.documentElement.querySelectorAll(sel); }
  getElementById(id: string) { return this.querySelector(`#${id}`); }
  addEventListener(type: string, fn: EventListenerFn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: EventListenerFn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(event: FakeEvent) {
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return !event.defaultPrevented;
  }
}

class FakeOption extends FakeElement {
  constructor(text: string, value?: string) {
    super("option", doc);
    this._text = text;
    this._value = value ?? text;
    this._defaultValue = this._value;
  }
}

const doc = new FakeDocument();
const winListeners = new Map<string, EventListenerFn[]>();

interface ShownCall { target: FakeElement; error: unknown; fallback?: string; steps?: Record<string, unknown> }
const shownCalls: ShownCall[] = [];
let requestHandler: (url: string, init?: { method?: string; body?: unknown }) => Promise<unknown> = async () => ({});

const tFn = Object.assign(
  (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${JSON.stringify(values)})` : key,
  {
    text: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${JSON.stringify(values)})` : key,
  },
);

const molisWorkRequestMock = Object.assign(
  (url: string, init?: { method?: string; body?: unknown }) => requestHandler(url, init),
  {
    text: (err: unknown, fallback?: string) => (err instanceof Error && err.message ? err.message : fallback ?? "common.request-client.can-t-do-that-right-now-try-again"),
    show: (target: FakeElement, error: unknown, fallback?: string, steps?: Record<string, unknown>) => {
      shownCalls.push({ target, error, fallback, steps });
      const msg = error instanceof Error && error.message ? error.message : fallback ?? "common.request-client.can-t-do-that-right-now-try-again";
      const callId = error && typeof error === "object" && "callId" in error ? String((error as { callId: unknown }).callId) : "";
      target.textContent = callId ? `${msg} [${callId}]` : msg;
    },
    toast: () => {},
  },
);

Object.assign(globalThis, {
  document: doc,
  getComputedStyle: (node: FakeElement) => ({ getPropertyValue: (name: string) => node.style[name] ?? "" }),
  window: {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    dispatchEvent: (ev: FakeEvent) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
    },
    addEventListener: (type: string, fn: EventListenerFn) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    molisToast: () => {},
    molisCopy: async () => {},
  },
  ResizeObserver: class { observe() {} disconnect() {} },
  Option: FakeOption,
  Element: FakeElement,
  HTMLElement: FakeElement,
  HTMLIFrameElement: class FakeIframe extends FakeElement {},
  Node: FakeElement,
  CustomEvent: FakeEvent,
  CSS: { escape: (v: string) => v },
  // Later, as a browser does: called at once, its own number would come back after what it cleared.
  requestAnimationFrame: (cb: () => void) => { queueMicrotask(cb); return 1; },
  cancelAnimationFrame: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
  location: { pathname: "/projects/p-1" },
  t: tFn,
  molisWorkRequest: molisWorkRequestMock,
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function resetEnv() {
  doc.body.replaceChildren();
  doc.listeners.clear();
  winListeners.clear();
  delete doc.documentElement.dataset.knowledgePicker;
  shownCalls.length = 0;
  requestHandler = async () => ({});
}

function makeError(message: string, extra?: Record<string, unknown>) {
  return Object.assign(new Error(message), extra);
}

// Dynamic imports after globals are installed.
const sdkUi = await import("@molis-ai/molis-work-plugin-sdk/ui");
const enPack = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8"));
sdkUi.installTextForTest({ locale: "en", packs: [enPack] });
const { installRenderers } = await import("../apps/workbench/src/browser/mainline-ui.js");
installRenderers({
  escapeHtml: sdkUi.escapeHtml,
  icon: sdkUi.icon,
  renderAlert: sdkUi.renderAlert,
  renderBadge: sdkUi.renderBadge,
  renderButton: sdkUi.renderButton,
  renderPopover: sdkUi.renderPopover,
  renderStatusMark: sdkUi.renderStatusMark,
  t: sdkUi.t,
});
const { createSurroundings } = await import("../apps/workbench/src/browser/assistant/surroundings.js");
const { createSessionsScopeSheet } = await import("../apps/workbench/src/browser/sessions/scope-sheet.js");
const { materialsReader } = await import("../apps/workbench/src/browser/materials/reader.js");
const { bindPreferences, readMemorySummary } = await import("../apps/workbench/src/browser/settings/assistant/sections.js");
const { mount: mountCrossSpace } = await import("../apps/workbench/src/browser/settings/cross-space.js");
const { bindKnowledgePicker } = await import("../apps/workbench/src/browser/knowledge/picker.js");
const { mountMainlineSwitcher } = await import("../apps/workbench/src/browser/mainline-switcher.js");
const { mountSwitcherCreate } = await import("../apps/workbench/src/browser/mainline-create.js");
const { mountWorkItemContents } = await import("../apps/workbench/src/browser/work-item-contents.js");
const { createPositionViews } = await import("../apps/workbench/src/browser/project-position.js");
const { mountDiscussionObjects } = await import("../apps/workbench/src/browser/project-position.js");

const placementSpaces = ["one", "two", "three"].map(project_id => ({ project_id, kind: "project", title: project_id }));
const placementObject = { project_id: "home", kind: "page", id: "meeting" };

function mockPlacementForm(t: import("node:test").TestContext) {
  resetEnv();
  const original = globalThis.FormData;
  t.after(() => { globalThis.FormData = original; });
  Object.assign(globalThis, { FormData: class {
    constructor(private form: FakeElement) {}
    get(name: string) {
      return this.form.querySelectorAll('input[name="' + name + '"]').find(input => input.checked)?.value ?? null;
    }
  } });
  const form = () => doc.querySelector("dialog form")!;
  const options = () => form().querySelectorAll("input");
  const select = (value: string) => {
    const input = options().find(input => input.value === value);
    assert.ok(input, "the requested option is still available");
    for (const other of options().filter(other => other.name === input.name)) other.checked = other === input;
    input.dispatchEvent(new FakeEvent("change"));
  };
  const submit = async () => { form().dispatchEvent(new FakeEvent("submit")); await flush(); };
  return { form, options, select, submit };
}

async function openPlacementProject(t: import("node:test").TestContext, action: "use-in-project" | "move" | "copy") {
  const controls = mockPlacementForm(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "MutationObserver", previous);
    else Reflect.deleteProperty(globalThis, "MutationObserver");
    for (const button of doc.querySelectorAll(".placement-toast-close")) button.dispatchEvent(new FakeEvent("pointerenter"));
  });
  Object.assign(globalThis, { MutationObserver: class { observe() {} } });
  const { createPlacement } = await import("../apps/workbench/src/browser/shell/placement.js");
  const refreshed = Promise.withResolvers<unknown>();
  let lists = 0;
  const calls: { path: string; object: unknown; destination: string }[] = [];
  requestHandler = async (path, init) => {
    if (path === "/api/placement/describe") return {
      state: "ok", title: "Meeting #2 | 原文 🔵", object: placementObject, associations: [],
    };
    if (path === "/api/placement/spaces") return ++lists === 2 ? refreshed.promise : { spaces: placementSpaces };
    const body = init?.body as { object: unknown; project_id: string; to_project_id: string };
    calls.push({ path, object: body.object, destination: body.project_id ?? body.to_project_id });
    throw makeError("The project has closed");
  };
  createPlacement({ translate: sdkUi.t, route: (path: string) => path } as never);
  const open = async () => {
    window.dispatchEvent(new CustomEvent("molis:placement-request", { detail: { action, object: placementObject } }));
    await flush();
    assert.ok(controls.form());
  };
  await open();
  return { ...controls, calls, refreshed, open };
}

for (const action of ["use-in-project", "move", "copy"] as const) {
  test(`UXP-13 placement ${action}: a closed dialog's late project list cannot redirect another write`, async t => {
    const { open, calls, refreshed, select, submit, options } = await openPlacementProject(t, action);
    select("three");
    await submit();
    doc.querySelector("dialog")!.close();
    await open();
    select("two");
    refreshed.resolve({ spaces: placementSpaces.slice(0, 1) });
    await flush();
    assert.deepEqual(options().filter(input => input.checked).map(input => input.value), ["two"]);
    await submit();
    assert.deepEqual(calls, ["three", "two"].map(destination => ({
      path: "/api/placement/" + (action === "use-in-project" ? "link" : action), object: placementObject, destination,
    })));
  });
}

test("UXP-13 placement keeps the newest project list for the next dialog", async t => {
  const { open, refreshed, submit, options } = await openPlacementProject(t, "copy");
  await submit();
  doc.querySelector("dialog")!.close();
  await open();
  doc.querySelector("dialog")!.close();
  refreshed.resolve({ spaces: placementSpaces.slice(0, 1) });
  await flush();
  await open();
  assert.deepEqual(options().map(input => input.value), ["one", "two", "three"]);
});

test("UXP-13 placement removes an unavailable destination and waits for a fresh choice", async t => {
  const { calls, refreshed, select, submit, options, form } = await openPlacementProject(t, "move");
  select("two");
  await submit();
  refreshed.resolve({ spaces: placementSpaces.filter(space => space.project_id !== "two") });
  await flush();
  assert.deepEqual(options().map(input => input.value), ["one", "three"]);
  assert.ok(!options().some(input => input.checked));
  assert.ok(form().querySelector('[role="alert"]')!.textContent.includes("The project has closed"));
  await submit();
  assert.equal(calls.length, 1);
  select("three");
  await submit();
  assert.deepEqual(calls.map(call => call.destination), ["two", "three"]);
});

const attachPage = (ids: string[], next_cursor: string | null = null) => ({
  kinds: [{ kind: "goal", noun: "Goal", targets: ids.map(id => ({ id, title: id + "  # | 🔵", current: false })), next_cursor }],
});

async function openAttachForm(
  t: import("node:test").TestContext,
  locale: string,
  read: (project: string, cursor?: string) => Promise<unknown>,
  names?: () => Promise<unknown>,
) {
  const controls = mockPlacementForm(t);
  const { bindToTarget } = await import("../apps/workbench/src/browser/shell/placement-attach-dialogs.js");
  const { pageTextForPacks, shippedPagePack } = await import("./fixtures/page-text-packs.js");
  const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  type Action = { label: string; run(): void };
  const cards: { title: string; actions: Action[] }[] = [], writes: unknown[] = [];
  await bindToTarget({
    t: text, here: () => "home", panel: () => ({}), dirty() {}, draw() {},
    card(title: string, _detail: unknown, actions: Action[]) { cards.push({ title, actions }); },
    async api(path: string, body: { project_id: string; cursor?: string }) {
      if (path === "spaces") return names ? names() : { spaces: [...placementSpaces, { kind: "project", project_id: "home", title: "Home" }] };
      if (path === "attach-targets") return read(body.project_id, body.cursor);
      writes.push({ path, body });
    },
  } as never, {
    title: "Meeting notes", object: placementObject, associations: [
      { type: "used_in", target: { kind: "project", project_id: "two" } },
      { type: "attached", target: { kind: "attached", project_id: "home", object: { kind: "goal", id: "old" } } },
    ],
  } as never);
  const button = (key: string) => controls.form().querySelectorAll("button").find(button => button.textContent === text(key));
  return { ...controls, text, cards, writes, button };
}

for (const locale of ["zh", "en", "ja"]) {
  test("UXP-13 attachment: a failed linked project does not imply no targets in " + locale, async t => {
    let offline = true;
    const page = await openAttachForm(t, locale, async project => {
      if (project === "two" && offline) throw makeError("offline");
      return attachPage([]);
    });
    assert.equal(page.cards[0]?.title, page.text("workbench.placement.couldn-t-read-targets"));
    const retry = page.cards[0]?.actions.find(action => action.label === page.text("common.control.retry"));
    assert.ok(retry);
    offline = false;
    retry.run();
    await flush();
    assert.equal(page.cards[1]?.title, page.text("workbench.placement.nothing-to-attach-yet"));
    assert.deepEqual(page.writes, []);
  });

  test("UXP-13 attachment: retry only missing targets, keep the chosen item and version in " + locale, async t => {
    const loaded = Promise.withResolvers<unknown>();
    const reads: string[] = [];
    const page = await openAttachForm(t, locale, async (project, cursor) => {
      reads.push(project);
      if (project === "home") return attachPage(["a", "b"]);
      if (cursor) { assert.equal(cursor, "p2"); return attachPage(["c"]); }
      if (reads.length < 4) throw makeError("offline");
      return loaded.promise;
    });
    const retry = () => page.button("common.control.retry");
    assert.ok(retry());
    assert.ok(page.form().textContent.includes(page.text("workbench.placement.targets-unread")));
    retry()!.click();
    await flush();
    assert.ok(retry());
    retry()!.click();
    page.select("home|goal|b");
    page.select("fixed");
    loaded.resolve(attachPage(["b"], "p2"));
    await flush();
    assert.deepEqual(reads, ["home", "two", "two", "two"]);
    assert.equal(retry(), undefined);
    assert.ok(!page.form().textContent.includes(page.text("workbench.placement.targets-unread")));
    page.button("workbench.placement.load-more")!.click();
    await flush();
    assert.ok(page.form().textContent.includes("c  # | 🔵"));
    assert.deepEqual(page.writes, []);
    await page.submit();
    assert.deepEqual(page.writes, [{ path: "attach", body: {
      object: placementObject, project_id: "home", target: { kind: "goal", id: "b" }, mode: "fixed",
    } }]);
  });
}

test("UXP-13 attachment: the target owner reports links added or removed since the detail was opened", async t => {
  const page = await openAttachForm(t, "zh", async project => {
    const response = attachPage([project === "home" ? "old" : "new"]);
    response.kinds[0]!.targets[0]!.current = project === "two";
    return response;
  });
  const linked = page.text("workbench.placement.already-linked");
  const rows = page.form().querySelectorAll('input[name="target"]').map(input => input.closest("label")!.textContent);
  assert.deepEqual(rows.filter(row => row.includes(linked)).map(row => row.includes("new  # | 🔵")), [true]);
  assert.deepEqual(page.writes, []);
});

test("UXP-13 attachment: recovering missing locations keeps an explicit choice between same-name targets", async t => {
  const loaded = Promise.withResolvers<unknown>();
  let attempts = 0;
  const reads: string[] = [];
  const page = await openAttachForm(t, "ja", async project => {
    reads.push(project);
    return attachPage(["same"]);
  }, async () => {
    if (!attempts++) throw makeError("offline");
    return loaded.promise;
  });
  assert.ok(page.form().textContent.includes(page.text("workbench.placement.location-unavailable")));
  assert.ok(!page.form().querySelectorAll('input[name="target"]').some(input => input.checked));
  await page.submit();
  assert.deepEqual(page.writes, []);
  page.button("common.control.retry")!.click();
  page.select("two|goal|same");
  page.select("fixed");
  loaded.resolve({ spaces: [...placementSpaces, { kind: "project", project_id: "home", title: "Home" }] });
  await flush();
  assert.deepEqual(reads, ["home", "two"]);
  assert.ok(!page.form().textContent.includes(page.text("workbench.placement.location-unavailable")));
  const selected = page.form().querySelectorAll('input[name="target"]').filter(input => input.checked);
  assert.equal(selected.length, 1);
  assert.ok(selected[0]!.closest("label")!.textContent.includes(page.text("workbench.placement.project-name", { name: "two" })));
  await page.submit();
  assert.deepEqual(page.writes, [{ path: "attach", body: {
    object: placementObject, project_id: "two", target: { kind: "goal", id: "same" }, mode: "fixed",
  } }]);
});

for (const explicit of [false, true]) {
  test("UXP-13 attachment: a second identical label clears only the untouched default, explicit=" + explicit, async t => {
    const page = await openAttachForm(t, "en", async (project, cursor) => {
      if (project !== "home") return attachPage([]);
      const response = attachPage([cursor ? "second" : "first"], cursor ? null : "p2");
      response.kinds[0]!.targets[0]!.title = "Roadmap";
      return response;
    });
    if (explicit) page.select("home|goal|first");
    page.button("workbench.placement.load-more")!.click();
    await flush();
    assert.equal(page.form().querySelectorAll('input[name="target"]').length, 2);
    await page.submit();
    assert.deepEqual(page.writes, explicit ? [{ path: "attach", body: {
      object: placementObject, project_id: "home", target: { kind: "goal", id: "first" },
    } }] : []);
  });
}

test("UXP-13 attachment: wait for the source project before reading other targets", async t => {
  const reads: string[] = [];
  const page = await openAttachForm(t, "en", async project => {
    reads.push(project);
    if (reads.length === 1) throw makeError("offline");
    return attachPage(["a"]);
  });
  assert.deepEqual(reads, ["home"]);
  page.cards[0]?.actions[0]?.run();
  await flush();
  assert.deepEqual(reads, ["home", "home", "two"]);
  page.select("two|goal|a");
  await page.submit();
  assert.deepEqual(page.writes, [{ path: "attach", body: {
    object: placementObject, project_id: "two", target: { kind: "goal", id: "a" },
  } }]);
});

test("UXP-13 attachment: late partial-read failure after confirmation leaves only the result", async t => {
  const late = Promise.withResolvers<unknown>();
  let retries = 0;
  const page = await openAttachForm(t, "en", async project => {
    if (project === "home") return attachPage(["a"]);
    if (!retries++) throw makeError("offline");
    return late.promise;
  });
  page.button("common.control.retry")!.click();
  await page.submit();
  assert.equal(page.form(), null);
  late.reject(makeError("offline"));
  await flush();
  assert.deepEqual(page.writes, [{ path: "attach", body: {
    object: placementObject, project_id: "home", target: { kind: "goal", id: "a" },
  } }]);
  assert.equal(page.cards.length, 1);
  assert.equal(page.cards[0]?.title, page.text("workbench.placement.linked-to-target", { noun: "Goal", target: "a  # | 🔵" }));
});

function mockMatterDom(t: import("node:test").TestContext) {
  resetEnv();
  const noop = () => {};
  const provide = (target: object, properties: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(properties)) {
      const old = Object.getOwnPropertyDescriptor(target, key);
      t.after(() => {
        if (old) Object.defineProperty(target, key, old);
        else Reflect.deleteProperty(target, key);
      });
      Object.defineProperty(target, key, { value, configurable: true });
    }
  };
  provide(globalThis, {
    requestAnimationFrame: () => 0, HTMLInputElement: class {}, HTMLTextAreaElement: class {},
    matchMedia: () => ({ matches: true }), innerHeight: 700, innerWidth: 1000, addEventListener: window.addEventListener,
    sessionStorage: { getItem: () => null, setItem: noop }, MutationObserver: class { observe() {} disconnect() {} },
  });
  provide(doc, { head: doc.createElement("head"), createElementNS: (_ns: string, tag: string) => doc.createElement(tag) });
  provide(FakeElement.prototype, { getAnimations: () => [], showPopover: noop, hidePopover: noop });
  return { noop, provide };
}

async function recordsSettings(t: import("node:test").TestContext, tab: "clean" | "space" | "gaps") {
  const { provide } = mockMatterDom(t);
  provide(globalThis, { HTMLInputElement: FakeElement, HTMLSelectElement: FakeElement, BroadcastChannel: undefined });
  const { mountWorkRecords } = await import("../apps/workbench/src/browser/work-records/entry.js");
  const root = doc.createElement("div");
  root.dataset.wrInitialTab = tab;
  root.innerHTML = '<div data-wr-error hidden></div><div data-wr-panel></div>';
  doc.body.append(root);
  return { root, mountWorkRecords, provide };
}

test("a confirmed retention change survives a failed refresh and ignores an earlier settings read", async t => {
  const { root, mountWorkRecords } = await recordsSettings(t, "clean");
  const panel = root.querySelector("[data-wr-panel]")!;
  const mode = () => panel.querySelector("[data-wr-period]")!.value;
  const error = root.querySelector("[data-wr-error]")!;
  const writes: unknown[] = [];
  let period = "90", reads = 0;
  const slow = Promise.withResolvers<void>();
  requestHandler = async (url, init) => {
    if (url.endsWith("/settings")) {
      const retention = { mode: period, requirements: [] };
      const request = ++reads;
      if (request === 2) await slow.promise;
      if (request === 3) throw makeError("Could not reload settings");
      return { retention, evaluation_holds: { count: 0, retention_days: 30 } };
    }
    if (url.endsWith("/preferences/write")) {
      const { change } = init!.body as { change: { set: string } };
      writes.push(change);
      period = change.set;
    }
    if (url.includes("/preferences/")) return { values: [{ key: "observation.retention", state: "ok", value: period, revision: String(writes.length) }] };
    if (url.endsWith("/space") || url.endsWith("/coverage")) return {};
    assert.fail(url);
  };
  const refresh = mountWorkRecords(root as unknown as HTMLElement);
  await flush();
  assert.equal(mode(), "90");
  refresh();
  const field = panel.querySelector("[data-wr-period]")!;
  field.value = "30";
  field.dispatchEvent(new FakeEvent("change"));
  assert.equal(writes.length, 0);
  panel.querySelector("[data-wr-act=applyPeriod]")!.click();
  await flush();
  assert.deepEqual(writes, [{ set: "30" }]);
  assert.equal(error.hidden, false);
  assert.equal(mode(), "30");
  assert.equal(panel.querySelector("[data-wr-act=applyPeriod]"), null);
  error.querySelector("[data-wr-act=reload]")!.click();
  await flush();
  assert.equal(error.hidden, true);
  assert.equal(mode(), "30");
  slow.resolve();
  await flush();
  assert.equal(mode(), "30", "an earlier read cannot restore the 90-day setting");
  assert.equal(writes.length, 1, "retrying after the receipt only reloads the page");
});

test("the saved space reminder stays on screen if the follow-up request fails", async t => {
  const { root, mountWorkRecords, provide } = await recordsSettings(t, "space");
  const writes: unknown[] = [];
  const value = { key: "observation.space_reminder", state: "ok", value: {}, revision: "1" };
  requestHandler = async (url, init) => {
    if (url.endsWith("/settings")) {
      if (writes.length) throw makeError("Could not reload settings");
      return { retention: { mode: "90" }, recording: {}, space_reminder_bytes: null };
    }
    if (url.endsWith("/preferences/write")) {
      const { change } = init!.body as { change: { set: { bytes: number } } };
      writes.push(change);
      return { values: [{ ...value, value: change.set, revision: "2" }] };
    }
    if (url.endsWith("/preferences/read")) return { values: [value] };
    if (url.endsWith("/space")) return { by_kind: [], by_project: [], total_bytes: 1000 };
    if (url.endsWith("/coverage")) return {};
    assert.fail(url);
  };
  mountWorkRecords(root as unknown as HTMLElement);
  await flush();
  const toggle = root.querySelector("[data-wr-act=remToggle]")!;
  toggle.checked = true;
  toggle.dispatchEvent(new FakeEvent("change"));
  const field = root.querySelector("[data-wr-rem-input]")!;
  field.value = "3.5";
  provide(field, { reportValidity: () => true });
  root.querySelector("[data-wr-act=remSave]")!.click();
  await flush();
  assert.deepEqual(writes, [{ set: { bytes: 3_500_000_000 } }]);
  assert.equal(root.querySelector("[data-wr-error]")!.hidden, false);
  assert.equal(root.querySelector("[data-wr-act=remSave]"), null);
  assert.equal(root.querySelector("[data-wr-rem-input]")!.value, "3.5");
  assert.equal(root.querySelector("meter")!.getAttribute("max"), "3500000000");
});

for (const change of ["filter", "version"]) {
  test("work record gaps show only a matching response after a failed " + change + " read", async t => {
    const { root, mountWorkRecords } = await recordsSettings(t, "gaps");
    const gate = Promise.withResolvers<void>();
    const late = Promise.withResolvers<void>();
    const calls: { scope_filter: string; platform_version?: string }[] = [];
    requestHandler = async (url, init) => {
      if (url.endsWith("/settings")) return { retention: { mode: "90" }, recording: {}, space_reminder_bytes: null };
      if (url.endsWith("/preferences/read")) return { values: [] };
      if (url.endsWith("/space")) return { by_kind: [], by_project: [], total_bytes: 1000 };
      if (url.endsWith("/coverage")) {
        const query = init!.body as typeof calls[number];
        calls.push(query);
        if (calls.length === 2) await gate.promise;
        if (calls.length === 3) throw makeError("Cannot load coverage");
        if (calls.length === 5) await late.promise;
        const owner = "rows-" + query.scope_filter + "-" + (query.platform_version ?? "all");
        return { recording: {}, versions: ["A", "B"], gaps: [], entries: [{ kind: "user", state: "not_connected", owner }] };
      }
      assert.fail(url);
    };
    assert.ok(root instanceof HTMLElement);
    mountWorkRecords(root);
    await flush();
    const panel = root.querySelector("[data-wr-panel]")!;
    const selected = () => [panel.querySelector('[data-wr-filter][aria-pressed=true]')?.dataset.wrFilter, panel.querySelector("[data-wr-ver]")?.value];
    const filter = (group: string) => panel.querySelector('[data-wr-filter="' + group + '"]')!.click();
    const version = (value: string) => {
      const input = panel.querySelector("[data-wr-ver]")!;
      input.value = value;
      input.dispatchEvent(new FakeEvent("change"));
    };
    const choose = change === "filter" ? filter : version;
    const [older, latest, expected]: [string, string, string] = change === "filter" ? ["entry", "plugin", "rows-plugin-all"] : ["A", "B", "rows-all-B"];
    assert.match(panel.textContent, /rows-all-all/);
    choose(older);
    assert.doesNotMatch(panel.textContent, /rows-/);
    choose(latest);
    await flush();
    gate.resolve();
    await flush();
    const tab = (value: string) => {
      const button = doc.createElement("button");
      button.dataset.wrTab = value;
      root.append(button);
      button.click();
    };
    tab("space");
    tab("gaps");
    assert.deepEqual(selected(), change === "filter" ? ["plugin", "all"] : ["all", "B"]);
    assert.doesNotMatch(panel.textContent, /rows-/);
    assert.match(panel.textContent, /Cannot load coverage/);
    panel.querySelector("[data-wr-act=retryCoverage]")!.click();
    await flush();
    assert.equal(calls.length, 4);
    assert.deepEqual(calls[3], calls[2]);
    assert.ok(panel.textContent.includes(expected));
    assert.doesNotMatch(root.textContent, /Cannot load coverage/);
    choose(older);
    choose(latest);
    await flush();
    late.reject(makeError("Late failure"));
    await flush();
    assert.ok(panel.textContent.includes(expected));
    assert.doesNotMatch(root.textContent, /Late failure/);
  });
}

for (const timing of ["during write", "during refresh", "after a failed refresh", "after a refused write"]) {
  test("space reminder keeps later input " + timing + " until the person saves it", async t => {
    const { root, mountWorkRecords, provide } = await recordsSettings(t, "space");
    const key = "observation.space_reminder";
    const gate = Promise.withResolvers<void>();
    let stored = 2e9, reads = 0;
    const writes: { change: { set: { bytes: number } }; expected_revision: string }[] = [];
    requestHandler = async (url, init) => {
      if (url.endsWith("/settings")) {
        if (++reads === 2 && timing === "during refresh") await gate.promise;
        if (reads === 2 && timing === "after a failed refresh") throw makeError("Reload failed");
        return { retention: { mode: "90" }, recording: {}, space_reminder_bytes: stored };
      }
      if (url.endsWith("/preferences/write")) {
        writes.push(init!.body as typeof writes[number]);
        if (timing !== "during refresh") await gate.promise;
        if (writes.length === 1 && timing === "after a refused write") throw makeError("Not saved");
        stored = writes.at(-1)!.change.set.bytes;
      }
      if (url.includes("/preferences/")) return { values: [{ key, state: "ok", value: { bytes: stored }, revision: String(stored) }] };
      if (url.endsWith("/space")) return { by_kind: [], by_project: [], total_bytes: 1000 };
      if (url.endsWith("/coverage")) return {};
      assert.fail(url);
    };
    provide(FakeElement.prototype, { reportValidity: () => true });
    assert.ok(root instanceof HTMLElement);
    mountWorkRecords(root);
    await flush();
    const field = () => root.querySelector("[data-wr-rem-input]")!;
    const save = () => root.querySelector("[data-wr-act=remSave]");
    field().value = "3";
    field().dispatchEvent(new FakeEvent("change"));
    save()!.click();
    await flush();
    assert.equal(field().disabled, false);
    field().value = "5.0";
    field().dispatchEvent(new FakeEvent("input"));
    const step = timing === "during write", same = timing === "during refresh";
    if (step) root.querySelector('[data-wr-step="0.5"]')!.click();
    if (same) { field().value = "3"; field().dispatchEvent(new FakeEvent("input")); }
    gate.resolve();
    await flush();
    const before = timing === "after a refused write" ? 2e9 : 3e9;
    assert.equal(stored, before);
    const expected = step ? "5.5" : same ? "3" : "5.0";
    assert.equal(field().value, expected);
    assert.equal(save()?.disabled, false);
    if (timing.startsWith("after")) {
      root.querySelector("[data-wr-act=reload]")!.click();
      await flush();
      assert.equal(field().value, expected);
      assert.equal(save()?.disabled, false);
    }
    assert.deepEqual(writes.map(w => w.change.set.bytes), [3e9]);
    save()!.click();
    await flush();
    assert.equal(writes[1]?.expected_revision, String(before));
    assert.equal(stored, Number(expected) * 1e9);
    assert.equal(writes.length, 2);
    assert.equal(save(), null);
  });
}

const linkedDirectory = (name: string) => ({
  workspace_id: name, canonical_path: "/folders/" + name, display_name: name,
  access: "read_write", default: name === "output", state: "ok", realpath_verified: true,
});
const directoryList = (...names: string[]) => ({
  project_id: "p", directories: ["output", ...names].map(linkedDirectory),
  source_links: [], instructions: { off: false, trusted: false, why_not: "default_output" },
  revision: "v" + names.length, page: { default_output_id: "output", default_output_made: true },
});

async function directoryPanel(t: import("node:test").TestContext) {
  const { provide } = mockMatterDom(t);
  const { renderProjectDirectoriesSection } = await import("../apps/workbench/src/project-settings-folds.js");
  const { bindProjectDirectories } = await import("../apps/workbench/src/browser/project-directories.js");
  const html = renderProjectDirectoriesSection(sdkUi.t.text, "/projects/p");
  doc.body.innerHTML = html;
  const root = doc.querySelector("[data-project-directories]")!;
  for (const template of root.querySelectorAll("template[data-pd]")) {
    const selector = "template[data-pd=" + template.dataset.pd + "]";
    provide(template.content.firstElementChild!, {
      cloneNode: () => parseSimpleHtml(doc, html)[0]!.querySelector(selector)!.content.firstElementChild,
    });
  }
  const field = root.querySelector("[name=path]")!;
  const form = root.querySelector("[data-directories-add]")!;
  const status = root.querySelector("[data-directories-status]")!;
  const submit = () => form.dispatchEvent(new FakeEvent("submit"));
  const edit = (value: string) => {
    if (field.disabled || Reflect.get(field, "readOnly")) return;
    field.focus();
    field.value = value;
    field.dispatchEvent(new FakeEvent("input"));
  };
  provide(form, { reset: () => { field.value = ""; }, requestSubmit: submit });
  const calls: { url: string; body: unknown; reply: PromiseWithResolvers<unknown> }[] = [];
  requestHandler = async (url, init) => {
    const reply = Promise.withResolvers<unknown>();
    calls.push({ url, body: init?.body, reply });
    return reply.promise;
  };
  bindProjectDirectories(document.querySelector<HTMLElement>("[data-project-directories]")!);
  const notices: string[] = [];
  provide(window, { molisToast: (message: string) => notices.push(message) });
  const pick = () => root.querySelector("[data-act=pick]")!.click();
  return { root, field, form, status, edit, submit, calls, pick, notices, provide };
}

test("project directories undo removes only this addition when the earlier window's folder sorts first", async t => {
  const page = await directoryPanel(t);
  page.calls[0]!.reply.resolve(directoryList());
  await flush();
  page.edit("/folders/B");
  page.submit();
  page.calls[1]!.reply.resolve({ ...directoryList("A", "B"), added_workspace_id: "B" });
  await flush();
  assert.equal(page.field.value, "");
  assert.equal(page.status.textContent, "Linked “B”. Undo");
  page.status.querySelector("button")!.click();
  assert.deepEqual(page.calls[2]!.body, { change: "remove", input: { workspace_id: "B", expected_revision: "v2" } });
  page.calls[2]!.reply.resolve(directoryList("A"));
  await flush();
  assert.ok(page.root.querySelector("[data-directories-list] [data-directory-row=A]"));
  assert.ok(!page.root.querySelector("[data-directories-list] [data-directory-row=B]"));
  assert.ok(!page.status.querySelector("button"));
});

test("project directories do not offer undo when another window already linked the same folder", async t => {
  const page = await directoryPanel(t);
  page.calls[0]!.reply.resolve(directoryList());
  await flush();
  page.edit("/folders/B");
  page.submit();
  page.calls[1]!.reply.resolve(directoryList("B"));
  await flush();
  assert.ok(!page.status.querySelector("button"));
  assert.ok(page.root.querySelector("[data-directories-list] [data-directory-row=B]"));
  assert.equal(page.calls.length, 2);
});

for (const next of ["/folders/Next  draft", "/folders/B", ""]) {
  test("project directories preserve the next input while adding or picking, including " + JSON.stringify(next), async t => {
    const page = await directoryPanel(t);
    page.calls[0]!.reply.resolve(directoryList());
    await flush();
    page.edit("/folders/B");
    page.submit();
    page.edit("/folders/Other");
    page.edit(next);
    page.calls[1]!.reply.resolve({ ...directoryList("B"), added_workspace_id: "B" });
    await flush();
    assert.equal(page.field.value, next);
    assert.equal(doc.activeElement, page.field);
    page.pick();
    assert.equal(page.calls[2]!.url, "/projects/p/api/workspaces/pick");
    page.edit("/folders/Later");
    page.edit(next);
    page.calls[2]!.reply.resolve({ path: "/folders/From picker" });
    await flush();
    assert.equal(page.field.value, next);
    assert.equal(page.calls.length, 3);
    assert.deepEqual(page.notices, ["The path changed. The selected folder wasn’t added."]);
    page.status.querySelector("button")!.click();
    assert.deepEqual(page.calls[3]!.body, { change: "remove", input: { workspace_id: "B", expected_revision: "v1" } });
    page.calls[3]!.reply.resolve(directoryList());
    await flush();
    assert.equal(page.field.value, next);
  });
}

test("project directories ignore an earlier picker after a later choice or an explicit add", async t => {
  const page = await directoryPanel(t);
  page.calls[0]!.reply.resolve(directoryList());
  await flush();
  page.edit("/folders/B");
  page.pick();
  page.pick();
  page.calls[2]!.reply.resolve({ cancelled: true });
  page.calls[1]!.reply.resolve({ path: "/folders/A" });
  await flush();
  assert.equal(page.field.value, "/folders/B");
  assert.equal(page.calls.length, 3);
  page.pick();
  page.submit();
  page.calls[4]!.reply.resolve({ ...directoryList("B"), added_workspace_id: "B" });
  await flush();
  page.calls[3]!.reply.resolve({ path: "/folders/A" });
  await flush();
  assert.equal(page.field.value, "");
  assert.deepEqual(page.calls[4]!.body, { change: "add", input: { workspace_path: "/folders/B", expected_revision: "v0" } });
  assert.equal(page.calls.length, 5);
  assert.ok(page.status.querySelector("button"));
});

test("project directories add the chosen path once and retain it on refusal for correction", async t => {
  const page = await directoryPanel(t);
  page.calls[0]!.reply.resolve(directoryList());
  await flush();
  page.pick();
  page.calls[1]!.reply.resolve({ path: "/folders/A" });
  await flush();
  assert.equal(page.calls.length, 3);
  assert.deepEqual(page.calls[2]!.body, { change: "add", input: { workspace_path: "/folders/A", expected_revision: "v0" } });
  page.calls[2]!.reply.reject(new Error("Folder missing"));
  await flush();
  assert.equal(page.status.textContent, "Folder missing");
  assert.equal(page.field.value, "/folders/A");
  page.edit("/folders/B");
  page.submit();
  assert.deepEqual(page.calls[3]!.body, { change: "add", input: { workspace_path: "/folders/B", expected_revision: "v0" } });
  page.calls[3]!.reply.resolve({ ...directoryList("B"), added_workspace_id: "B" });
  await flush();
  assert.equal(page.field.value, "");
  assert.equal(page.status.textContent, "Linked “B”. Undo");
});

test("project directories retry a failed read without submitting a draft and keep the server's retry action", async t => {
  const page = await directoryPanel(t);
  const { createUiFailureView } = await import("@molis-ai/molis-work-ui-host");
  const view = createUiFailureView({
    createElement: tag => document.createElement(tag), readText: sdkUi.t.text,
    copy: async () => {}, setTimeout, clearTimeout: () => {},
  });
  view.install({ documentElement: { dataset: {} }, addEventListener: (type, run) => page.root.addEventListener(type, run) });
  page.provide(molisWorkRequestMock, { show: view.show });
  const add = page.form.querySelector("[type=submit]")!;
  page.edit("/folders/Draft");
  page.calls[0]!.reply.reject({});
  await flush();
  assert.equal(page.status.textContent, "Couldn’t read the project’s folders Retry");
  assert.equal(add.disabled, true);
  assert.equal(page.root.querySelector("[data-act=pick]")!.disabled, true);
  page.status.querySelector("button")!.click();
  page.edit("/folders/Editing");
  page.calls[1]!.reply.reject(makeError("Still offline", { recovery: "retry" }));
  await flush();
  assert.equal(page.status.textContent.trim(), "Still offline Try again");
  assert.equal(page.status.querySelectorAll("button").length, 1);
  page.status.querySelector("button")!.click();
  page.calls[2]!.reply.resolve(directoryList("A"));
  await flush();
  assert.equal(page.field.value, "/folders/Editing");
  assert.equal(page.status.textContent, "");
  assert.equal(add.disabled, false);
  assert.equal(page.root.querySelector("[data-act=pick]")!.disabled, false);
  assert.deepEqual(page.calls.map(({ body }) => body), [undefined, undefined, undefined]);
  page.submit();
  assert.deepEqual(page.calls[3]!.body, { change: "add", input: { workspace_path: "/folders/Editing", expected_revision: "v1" } });
  page.calls[3]!.reply.resolve({ ...directoryList("A", "Editing"), added_workspace_id: "Editing" });
  await flush();
  assert.equal(page.status.textContent, "Linked “Editing”. Undo");
});

test("project directories do not report a refresh or repeat an add when the conflict read fails", async t => {
  const page = await directoryPanel(t);
  page.calls[0]!.reply.resolve(directoryList("A"));
  await flush();
  page.edit("/folders/B");
  page.submit();
  page.calls[1]!.reply.reject(makeError("Conflict", { code: "actions.conflict" }));
  await flush();
  page.calls[2]!.reply.reject(new Error("List unavailable"));
  await flush();
  assert.equal(page.status.textContent, "List unavailable Retry");
  assert.equal(page.form.querySelector("[type=submit]")!.disabled, true);
  page.status.querySelector("button")!.click();
  page.calls[3]!.reply.resolve(directoryList("A", "C"));
  await flush();
  assert.deepEqual(page.calls.slice(2).map(({ body }) => body), [undefined, undefined]);
  assert.equal(page.field.value, "/folders/B");
  assert.equal(page.form.querySelector("[type=submit]")!.disabled, false);
  assert.ok(page.root.querySelector("[data-directories-list] [data-directory-row=C]"));
  assert.equal(page.status.textContent, "The folders were just changed elsewhere and have been read again. Please make the change once more.");
});

async function projectNames(t: import("node:test").TestContext) {
  const { provide } = mockMatterDom(t);
  const { renderProjectSettings } = await import("../apps/workbench/src/project-settings-pages.js");
  const render = (a: string) => renderProjectSettings({
    section: "projects", runtimes: [],
    diagnostics: { home_directory: "", installation_state: "ready", launchers: [], project_count: 2, version: null, release_directory: null },
    projects: [a, "B"].map((display_name, i) => ({ project_id: i ? "b" : "a", display_name, database_path: "", created_at: "" })),
  }, { readText: sdkUi.t.text, escapeHtml: sdkUi.escapeHtml, icon: sdkUi.icon });
  const panel = (name: string) => `<aside data-project-panel><div class="project-panel-list"><span>${name}</span></div></aside>`;
  doc.body.innerHTML = `<main>${render("A")}</main>${panel("A")}`;
  const main = doc.querySelector("main")!;
  const saves: PromiseWithResolvers<string>[] = [];
  const reads: PromiseWithResolvers<string>[] = [];
  const writes: unknown[] = [];
  requestHandler = async (url, init) => {
    if (init?.body) {
      writes.push([url, init.body]);
      const save = Promise.withResolvers<string>();
      saves.push(save);
      if (url === "/api/settings/projects") {
        return { project: { project_id: "new", display_name: await save.promise }, project_path: "/projects/new/" };
      }
      return { project: { project_id: "a", display_name: await save.promise } };
    }
    const read = Promise.withResolvers<string>();
    reads.push(read);
    return panel(await read.promise);
  };
  provide(doc, { importNode: (node: FakeElement) => node });
  provide(globalThis, {
    FormData: class {
      constructor(private form: FakeElement) {}
      get(name: string) { return this.form.querySelector(`[name="${name}"]`)!.value; }
    },
    molisWorkRereadSettings: async () => { main.innerHTML = render(await saves.at(-1)!.promise); },
    DOMParser: class {
      parseFromString(source: string) {
        const page = new FakeDocument();
        page.body.innerHTML = source;
        const list = page.querySelector(".project-panel-list")!;
        Object.assign(list, { childNodes: list.children });
        return page;
      }
    },
  });
  const { bindIdentity, bindManager } = await import("../apps/workbench/src/browser/settings/project/entry.js");
  bindIdentity(document);
  bindManager(document.querySelector("main")!);
  const form = (id: string) => main.querySelector('[data-project-rename="' + id + '"]')!;
  const field = (id: string) => form(id).querySelector("input")!;
  const type = (id: string, name: string) => {
    const input = field(id);
    if (input.disabled || Reflect.get(input, "readOnly")) return;
    input.focus();
    input.value = name;
    input.dispatchEvent(new FakeEvent("input"));
  };
  const submit = () => form("a").dispatchEvent(new FakeEvent("submit"));
  return { main, form, field, submit, type, saves, reads, writes, provide };
}

async function createProject(t: import("node:test").TestContext, locale = "en") {
  const page = await projectNames(t);
  const { pageTextForPacks, shippedPagePack } = await import("./fixtures/page-text-packs.js");
  const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const opened: string[] = [];
  const receipts: { message: string; action?: { label: string; onClick(): void } }[] = [];
  page.provide(globalThis, { t: { text } });
  page.provide(location, { assign: (url: string) => opened.push(url) });
  page.provide(window, { molisToast: (message: string, options: { action?: { label: string; onClick(): void } }) =>
    receipts.push({ message, action: options.action }) });
  const form = page.main.querySelector("[data-project-create]")!;
  const input = form.querySelector("input")!;
  page.provide(input, { checkVisibility: () => input.isConnected && !input.closest("[hidden]") });
  const select = (id: string) => {
    const radio = page.main.querySelector("[name=project-focus][value=" + id + "]")!;
    radio.checked = true;
    radio.dispatchEvent(new FakeEvent("change"));
  };
  const edit = (name: string) => {
    if (input.disabled || Reflect.get(input, "readOnly")) return;
    input.focus();
    input.value = name;
    input.dispatchEvent(new FakeEvent("input"));
  };
  const submit = () => form.dispatchEvent(new FakeEvent("submit"));
  select("create");
  edit(" A  計画 ");
  submit();
  return { ...page, select, input, edit, submit, opened, receipts, error: form.querySelector(".settings-form-error")! };
}

for (const [locale, message, label] of [
  ["zh", "已创建项目「A  計画」", "打开"],
  ["en", "Created project “A  計画”", "Open"],
  ["ja", "プロジェクト「A  計画」を作成しました", "開く"],
] as const) {
  test("project creation keeps the next draft and offers to open only the created project " + locale, async t => {
    const page = await createProject(t, locale);
    page.edit("Second  draft");
    page.submit();
    page.saves[0]!.resolve("A  計画");
    await flush();
    assert.deepEqual(page.opened, []);
    assert.equal(page.input.value, "Second  draft");
    assert.equal(doc.activeElement, page.input);
    assert.equal(page.receipts[0]?.message, message);
    assert.equal(page.receipts[0]?.action?.label, label);
    page.reads[0]!.reject(new Error("menu unavailable"));
    await flush();
    assert.equal(page.error.hidden, true);
    assert.deepEqual(page.writes, [["/api/settings/projects", { display_name: "A  計画" }]]);
    page.receipts[0]!.action!.onClick();
    assert.deepEqual(page.opened, ["/projects/new/"]);
  });
}

test("project creation refreshes the menu without replacing an existing project's draft or taking focus", async t => {
  const page = await createProject(t);
  page.select("b");
  page.type("b", "B  unsaved");
  page.saves[0]!.resolve("A  計画");
  await flush();
  assert.deepEqual(page.opened, []);
  assert.equal(page.input.value, "");
  page.type("b", "B  still editing");
  page.reads[0]!.resolve("A  計画");
  await flush();
  assert.equal(doc.querySelector(".project-panel-list")!.textContent, "A  計画");
  assert.equal(page.field("b").value, "B  still editing");
  assert.equal(doc.activeElement, page.field("b"));
  assert.equal(page.main.querySelector("[data-project-pane=b]")!.hidden, false);
  assert.equal(page.writes.length, 1);
});

for (const move of ["edit-back", "switch-back", "leave"]) {
  test("project creation does not navigate after " + move, async t => {
    const page = await createProject(t);
    if (move === "edit-back") {
      page.edit("Next");
      page.edit(" A  計画 ");
    } else if (move === "switch-back") {
      page.select("b");
      page.select("create");
    } else page.main.hidden = true;
    page.saves[0]!.resolve("A  計画");
    await flush();
    assert.deepEqual(page.opened, []);
    assert.equal(page.input.value, move === "edit-back" ? " A  計画 " : "");
    assert.equal(page.receipts.length, 1);
    page.reads[0]!.resolve("A  計画");
    await flush();
  });
}

test("project creation keeps the current name on refusal and opens directly after an explicit retry", async t => {
  const page = await createProject(t);
  page.edit("Second");
  page.saves[0]!.reject(new Error("creation denied"));
  await flush();
  assert.equal(page.input.value, "Second");
  assert.equal(page.error.hidden, false);
  assert.equal(page.error.textContent, "creation denied");
  assert.equal(page.reads.length, 0);
  assert.deepEqual(page.opened, []);
  page.submit();
  page.saves[1]!.resolve("Second");
  await flush();
  assert.equal(page.error.hidden, true);
  assert.deepEqual(page.writes, [
    ["/api/settings/projects", { display_name: "A  計画" }],
    ["/api/settings/projects", { display_name: "Second" }],
  ]);
  assert.deepEqual(page.opened, ["/projects/new/"]);
  assert.deepEqual(page.receipts, []);
});

test("project creation refusal after switching leaves both drafts and tells the person without navigating", async t => {
  const page = await createProject(t);
  page.select("b");
  page.type("b", "B revised");
  page.saves[0]!.reject(new Error("creation denied"));
  await flush();
  assert.equal(page.receipts[0]?.message, "creation denied");
  assert.equal(page.receipts[0]?.action, undefined);
  assert.equal(page.field("b").value, "B revised");
  assert.equal(doc.activeElement, page.field("b"));
  page.select("create");
  assert.equal(page.input.value, " A  計画 ");
  assert.equal(page.error.hidden, false);
  assert.equal(page.reads.length, 0);
  assert.equal(page.writes.length, 1);
  assert.deepEqual(page.opened, []);
});

test("project rename keeps later edits during saving and menu refresh, including a switch to another project", async t => {
  const { main, field, submit, type, saves, reads, writes } = await projectNames(t);
  type("a", "A committed");
  submit();
  type("a", "A");
  submit();
  saves[0]!.resolve("A committed");
  await flush();
  assert.equal(field("a").value, "A");
  assert.equal(main.querySelector("[data-project-row=a] strong")!.textContent, "A committed");
  assert.equal(main.querySelector("[data-project-pane=a] h2")!.textContent, "A committed");
  assert.equal(main.querySelector("[data-project-pane=a] dialog header p")!.textContent, "A committed");
  type("a", "A draft  未提交");
  const next = main.querySelector("[name=project-focus][value=b]")!;
  next.checked = true;
  next.dispatchEvent(new FakeEvent("change"));
  type("b", "B draft");
  reads[0]!.resolve("A committed");
  await flush();
  assert.equal(doc.querySelector(".project-panel-list")!.textContent, "A committed");
  assert.equal(field("a").value, "A draft  未提交");
  assert.equal(field("b").value, "B draft");
  assert.equal(main.querySelector("[data-project-pane=b]")!.hidden, false);
  assert.equal(doc.activeElement, field("b"));
  assert.deepEqual(writes, [["/api/settings/projects/a/rename", { display_name: "A committed", expected_display_name: "A" }]]);
  const first = main.querySelector("[name=project-focus][value=a]")!;
  first.checked = true;
  first.dispatchEvent(new FakeEvent("change"));
  submit();
  assert.deepEqual(writes[1], ["/api/settings/projects/a/rename", { display_name: "A draft  未提交", expected_display_name: "A committed" }]);
  saves[1]!.resolve("A draft  未提交");
  await flush();
  reads[1]!.resolve("A draft  未提交");
  await flush();
  assert.equal(main.querySelector("[data-project-row=a] strong")!.textContent, "A draft  未提交");
  assert.equal(field("b").value, "B draft");
});

test("project rename retries only the latest input and ignores an older project menu response", async t => {
  const { main, form, field, type, submit, saves, reads, writes } = await projectNames(t);
  type("a", "Attempt");
  submit();
  type("a", "Retry");
  saves[0]!.reject(new Error("write failed"));
  await flush();
  assert.equal(form("a").querySelector(".settings-form-error")!.hidden, false);
  assert.equal(field("a").value, "Retry");
  assert.equal(main.querySelector("[data-project-row=a] strong")!.textContent, "A");
  assert.equal(reads.length, 0);
  submit();
  saves[1]!.resolve("Retry");
  await flush();
  assert.equal(form("a").querySelector(".settings-form-error")!.hidden, true);
  type("a", "Latest");
  submit();
  saves[2]!.resolve("Latest");
  await flush();
  reads[1]!.resolve("Latest");
  await flush();
  reads[0]!.resolve("Retry");
  await flush();
  assert.equal(doc.querySelector(".project-panel-list")!.textContent, "Latest");
  assert.deepEqual(writes, [
    ["/api/settings/projects/a/rename", { display_name: "Attempt", expected_display_name: "A" }],
    ["/api/settings/projects/a/rename", { display_name: "Retry", expected_display_name: "A" }],
    ["/api/settings/projects/a/rename", { display_name: "Latest", expected_display_name: "Retry" }],
  ]);
});

test("project rename keeps the saved name and the next draft when the menu cannot refresh", async t => {
  const { main, field, type, submit, saves, reads, writes } = await projectNames(t);
  type("a", "New  name");
  submit();
  saves[0]!.resolve("New  name");
  await flush();
  type("a", "Next draft");
  reads[0]!.reject(new Error("menu unavailable"));
  await flush();
  assert.equal(main.querySelector("[data-project-pane=a] h2")!.textContent, "New  name");
  assert.equal(field("a").value, "Next draft");
  assert.equal(writes.length, 1);
  assert.equal(shownCalls.length, 0);
});

const guidanceForm = `<section class="guidance-document" data-route-prefix="/projects/p1">
    <script data-project-guidance-json></script><button data-guidance-edit="g1"></button>
    <button data-guidance-new></button><p data-current></p>
    <div data-guidance-receipt hidden><span data-guidance-receipt-text></span><button data-guidance-undo hidden></button></div>
    <div data-guidance-editor hidden>
      <h2 data-guidance-editor-title></h2><p data-guidance-editor-description></p>
      <form data-guidance-form>
        <input name="action"><input name="guidance_id"><select name="kind"></select>
        <textarea name="content"></textarea><input name="reason"><p data-guidance-editor-error></p>
        <button type="submit"></button><button data-guidance-editor-close></button>
      </form>
    </div></section>`;

async function guidanceEditor(t: import("node:test").TestContext) {
  const { provide } = mockMatterDom(t);
  const address = new URL("http://localhost/projects/p1/settings/guidance?extra=1&draft_ref=example#editor");
  provide(globalThis, {
    location: address,
    history: { replaceState: (_state: unknown, _title: string, next: URL) => { address.href = new URL(next, address).href; } },
  });
  doc.body.innerHTML = guidanceForm;
  const scope = doc.body.firstElementChild!;
  scope.querySelector("[data-project-guidance-json]")!.textContent = JSON.stringify({
    entries: [{ guidance_id: "g1", kind: "context", content: "Before", active: true }],
  });
  const form = scope.querySelector("form")!;
  provide(form, { reset: () => { for (const field of form.querySelectorAll("[name]")) field.value = ""; } });
  const page = Promise.withResolvers<unknown>();
  const writes: unknown[] = [];
  let reads = 0;
  requestHandler = async (url, init) => {
    if (url.endsWith("/draft-reference/take")) return { text: JSON.stringify(["memory", 5]) };
    if (url.includes("/memory/page?")) return ++reads === 1 ? { items: [], cursor: "next" } : page.promise;
    writes.push([url, init?.body]);
    return { changed: false };
  };
  const { mount } = await import("../apps/workbench/src/browser/settings/project/guidance.js");
  mount(document.body.firstElementChild as HTMLElement);
  await flush();
  assert.equal(reads, 2);
  const finish = async (version = 5) => {
    page.resolve({ items: [{ memory_id: "memory", version, spaces: ["p1"], text: "Earlier  memory" }], exhausted: true });
    await flush();
  };
  return {
    finish, writes, form, address, edit: scope.querySelector("[data-guidance-edit]")!, editor: scope.querySelector("[data-guidance-editor]")!,
    content: form.querySelector("[name=content]")!, reason: form.querySelector("[name=reason]")!,
  };
}

test("project guidance retains the chosen entry, content and reason across a late memory page", async t => {
  const { edit, content, reason, finish, writes, form } = await guidanceEditor(t);
  edit.click();
  content.value = "My own draft  +  相談";
  reason.value = "My reason";
  content.dispatchEvent(new FakeEvent("input"));
  await finish();
  assert.equal(content.value, "My own draft  +  相談");
  assert.equal(reason.value, "My reason");
  form.dispatchEvent(new FakeEvent("submit"));
  await flush();
  assert.deepEqual(writes, [["/projects/p1/api/project-guidance/g1", {
    action: "edit", kind: "context", content: "My own draft  +  相談", reason: "My reason",
  }]]);
});

test("project guidance does not reopen a cancelled edit when the memory page arrives", async t => {
  const { edit, editor, finish } = await guidanceEditor(t);
  edit.click();
  editor.querySelector("[data-guidance-editor-close]")!.click();
  await finish();
  assert.equal(editor.hidden, true);
});

test("project guidance can still start from the selected memory", async t => {
  const draft = await guidanceEditor(t);
  assert.equal(draft.address.href, "http://localhost/projects/p1/settings/guidance?extra=1#editor");
  await draft.finish();
  assert.equal(draft.editor.hidden, false);
  assert.equal(draft.content.value, "Earlier  memory");
  assert.deepEqual(draft.writes, []);
});

test("project guidance reports a changed memory version", async t => {
  const changed = await guidanceEditor(t);
  await changed.finish(6);
  assert.equal(changed.editor.hidden, true);
  assert.equal(doc.querySelector("[data-guidance-receipt]")!.hidden, false);
  assert.equal(shownCalls.length, 1);
});

test("project guidance leaves Escape to the input method until composition ends", async t => {
  const { edit, editor, finish, content, reason, writes } = await guidanceEditor(t);
  await finish();
  Object.assign(edit, { nodeType: 1 });
  edit.click();
  content.value = "文字";
  reason.value = "選択中";
  const escape = (fields: object) => Object.assign(new FakeEvent("keydown"), { key: "Escape" }, fields);
  const outer: FakeEvent[] = [];
  editor.parentElement!.addEventListener("keydown", event => outer.push(event));
  for (const [field, key] of [[content, escape({ isComposing: true })], [reason, escape({ keyCode: 229 })]] as const) {
    field.focus();
    field.dispatchEvent(key);
    assert.equal(key.defaultPrevented, false);
    assert.equal(doc.activeElement, field);
    assert.equal(editor.hidden, false);
    assert.equal(content.value, "文字");
    assert.equal(reason.value, "選択中");
  }
  assert.equal(outer.length, 0);
  reason.dispatchEvent(escape({}));
  assert.equal(editor.hidden, true);
  assert.equal(doc.activeElement, edit);
  assert.deepEqual(writes, []);
});

async function guidanceDirectory(fromMemory = false) {
  const page = new FakeDocument();
  page.body.innerHTML = `<section data-directory-panel="project-settings"><nav data-settings-directory-nav></nav></section>
    <main data-work-surface="project-settings"><section data-settings-panel="general"><input value="Other"></section></main>`;
  const root = page.querySelector("main")!;
  const storage = new Map<string, string>();
  const writes: string[] = [];
  const reads: PromiseWithResolvers<string>[] = [];
  const takes: unknown[] = [];
  let attempts = 0;
  const save = Promise.withResolvers<void>();
  const realm = {
    document: page, HTMLElement: FakeElement, CustomEvent: FakeEvent, navigator: { platform: "" },
    location: { origin: "http://localhost", pathname: "/projects/p1/", hash: "", search: "" },
    window, CSS, URL, URLSearchParams, queueMicrotask, setTimeout, clearTimeout, requestAnimationFrame, t: sdkUi.t,
    matchMedia: () => ({ matches: true }),
    sessionStorage: { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) },
    DOMParser: class {
      parseFromString(current: string) {
        const temp = page.createElement("div");
        temp.innerHTML = guidanceForm;
        temp.querySelector("[data-project-guidance-json]")!.textContent = JSON.stringify({
          entries: [{ guidance_id: "fresh", revision: 1, content: current }],
          revisions: [{ guidance_id: "fresh", revision: 1, revision_id: "first" }],
        });
        temp.querySelector("[data-current]")!.textContent = current;
        Object.assign(temp.querySelector("form")!, { reset: () => {} });
        return temp;
      }
    },
    molisWorkRequest: Object.assign(async (url: string, init: { body?: { content: string } }) => {
      if (url === "/projects/p1/settings/guidance?draft_ref=example&embed=1") {
        if (++attempts === 1) throw new Error("Page unavailable");
        return "Before";
      }
      if (url === "/projects/p1/api/contextual/draft-reference/take") {
        takes.push({ ...init.body });
        return { text: JSON.stringify(["memory", 5]) };
      }
      if (url.startsWith("/projects/p1/api/memory/page?")) {
        return { items: [{ memory_id: "memory", version: 5, spaces: ["p1"], text: "Earlier  memory" }], exhausted: true };
      }
      if (url === "/projects/p1/settings/guidance?embed=1") {
        const read = Promise.withResolvers<string>();
        reads.push(read);
        if (reads.length === 1) read.resolve(writes.at(-1) ?? "Before");
        return read.promise;
      }
      if (url !== "/projects/p1/api/project-guidance" || !init.body) throw new Error("Unexpected request " + url);
      writes.push(init.body.content);
      await save.promise;
      return { changed: true, entry: { guidance_id: "fresh", content: init.body.content }, revision_id: "first" };
    }, { show: (target: FakeElement, error: Error) => { target.textContent = error.message; } }),
  };
  browserModule("settings/reread", realm);
  Object.assign(realm, { molisWorkBindProjectGuidance: browserModule("settings/project/guidance", realm).mount });
  const directory = browserModule("shell/settings-directory", realm).createSettingsDirectory({ projectId: "p1" });
  const open = (section: "general" | "guidance") => directory.loadProjectSection(section);
  if (fromMemory) {
    await directory.loadProjectSection("guidance", "/projects/p1/settings/guidance?draft_ref=example");
    assert.deepEqual(takes, []);
    root.querySelector("[role=alert] button")!.click();
    await flush();
  } else {
    await open("guidance");
    root.querySelector("[data-guidance-new]")!.click();
  }
  const form = root.querySelector("form")!;
  const content = form.querySelector("textarea")!;
  if (!fromMemory) content.value = "My  draft";
  return { open, form, content, root, save, writes, reads, takes, submit: () => form.dispatchEvent(new FakeEvent("submit")) };
}

async function guidanceProposal(t: import("node:test").TestContext, locale: string, when: "before-read" | "in-flight" | "damaged" | "none") {
  const { shippedPagePack, pageTextForPacks } = await import("./fixtures/page-text-packs.js");
  const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const { createProjectGuidanceDocumentRenderer } = await import("../apps/workbench/src/project-settings-pages.js");
  const { createProjectGuidance, PROJECT_GUIDANCE_SCHEMA_SQL, PROJECT_ROOT_SCHEMA_SQL, writeProjectRoot } = await import("@molis-ai/molis-work-module-projects");
  const { LOCAL_JOURNAL_SCHEMA_SQL, LocalSqliteJournal, LocalSqliteStorage } = await import("@molis-ai/molis-work-storage");
  const library = new LocalSqliteStorage(":memory:");
  t.after(() => library.close());
  const { db } = library;
  db.exec(PROJECT_ROOT_SCHEMA_SQL + LOCAL_JOURNAL_SCHEMA_SQL + PROJECT_GUIDANCE_SCHEMA_SQL);
  writeProjectRoot(db, "p1", "2026-11-18T00:00:00.000Z");
  const guidance = createProjectGuidance({ db, journal: new LocalSqliteJournal(db), requestHash: JSON.stringify });
  const added = guidance.add("p1", "me", { kind: "context", content: "Original", source_refs: ["source:1"], idempotency_key: "add" });
  const { guidance_id } = added.entry;
  const { proposal } = guidance.propose("p1", "assistant", {
    action: "edit", guidance_id, kind: "constraint", content: "Proposed", source_refs: ["source:2"], idempotency_key: "proposal",
  });
  const later = () => guidance.update("p1", "other", {
    action: "edit", guidance_id, kind: "workflow", content: "Newer", source_refs: ["source:3"], idempotency_key: "other",
  });
  const render = createProjectGuidanceDocumentRenderer({ escapeHtml: sdkUi.escapeHtml, formatDate: String, icon: sdkUi.icon });
  const page = new FakeDocument(), storage = new Map<string, string>(), requests: string[] = [];
  const gate = Promise.withResolvers<void>();
  const path = "/projects/p1/api/project-guidance/";
  const client = browserModule("settings/project/guidance", {
    document: page, HTMLElement: FakeElement, location: { search: "" }, t: { text }, queueMicrotask, URLSearchParams,
    sessionStorage: { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) },
    molisWorkRereadSettings: async () => load(),
    molisWorkRequest: Object.assign(async (url: string, { body }: { body: DecideProjectGuidanceProposalInput | UpdateProjectGuidanceInput }) => {
      requests.push(url);
      if ("decision" in body) {
        const result = guidance.decide("p1", "me", { proposal_id: proposal.proposal_id, decision: body.decision });
        if (when === "before-read") later();
        return result;
      }
      await gate.promise;
      return guidance.update("p1", "me", { ...body, guidance_id });
    }, molisWorkRequestMock),
  });
  function load() {
    page.body.dataset.routePrefix = "/projects/p1";
    page.body.innerHTML = render(guidance.read("p1"));
    client.mount(page.body);
  }
  load();
  page.querySelector('[data-guidance-proposal-decide="accept"]')!.click();
  await flush();
  const undo = () => page.querySelector("[data-guidance-undo]")!;
  const notice = () => page.querySelector("[data-guidance-receipt-text]")!.textContent;
  if (when !== "before-read") {
    assert.equal(undo().hidden, false);
    assert.equal(page.querySelector("[data-guidance-entry] p")!.textContent, "Proposed");
    undo().click();
    assert.deepEqual(requests, [path + "proposals/" + proposal.proposal_id, path + guidance_id]);
    if (when === "in-flight") later();
    if (when === "damaged") db.prepare("UPDATE guidance_revisions SET source_refs_json = '{' WHERE revision_id = ?").run(added.revision_id!);
    gate.resolve();
    await flush();
  } else assert.deepEqual(requests, [path + "proposals/" + proposal.proposal_id]);
  assert.equal(undo().hidden, true);
  const current = guidance.read("p1").entries.map(e => [e.kind, e.content, e.source_refs, e.revision]);
  const history = page.querySelectorAll(".guidance-history-full").map(e => e.querySelector("dd")!.textContent);
  if (when === "damaged") {
    assert.deepEqual(history, ["Proposed", "Original"]);
    assert.deepEqual(current, [["constraint", "Proposed", ["source:2"], 2]]);
    return notice();
  }
  const expected = when === "none" ? "Original" : "Newer";
  assert.equal(page.querySelector("[data-guidance-entry] p")!.textContent, expected);
  assert.deepEqual(history, [expected, "Proposed", "Original"]);
  assert.deepEqual(current, when === "none" ? [["context", "Original", ["source:1"], 3]] : [["workflow", "Newer", ["source:3"], 3]]);
  return notice();
}

test("project guidance undo restores the proposal's preceding text, kind and sources in one write", async t => {
  assert.equal(await guidanceProposal(t, "en", "none"), "Undone.");
});

test("project guidance undo reports an unreadable previous source without clearing it", async t => {
  assert.equal(await guidanceProposal(t, "zh", "damaged"), "无法完整读取原版本，未撤销。可在「版本记录」查看已有内容。");
});

for (const [locale, expected] of [
  ["zh", "这条项目说明已有新版本，未撤销。可在「版本记录」查看旧版。"],
  ["en", "This guidance has changed. Nothing was undone. See Revision history for earlier versions."],
  ["ja", "このガイドは更新されたため、元に戻しませんでした。以前の版は「改訂履歴」で確認できます。"],
] as const) {
  for (const when of ["before-read", "in-flight"] as const) {
    test("project guidance undo keeps later edits and shows the earlier versions " + locale + " " + when, async t => {
      assert.equal(await guidanceProposal(t, locale, when), expected);
    });
  }
}

test("project guidance keeps edits to a draft brought from memory after retrying and changing sections", async () => {
  const { open, form, content, root, writes, takes, save, submit } = await guidanceDirectory(true);
  assert.equal(content.value, "Earlier  memory");
  content.value = "Personally revised  追記";
  form.querySelector("[name=reason]")!.value = "New reason";
  await open("general");
  await open("guidance");
  assert.equal(root.querySelector("[data-guidance-editor]")!.hidden, false);
  assert.equal(root.querySelector("textarea")!.value, "Personally revised  追記");
  assert.equal(root.querySelector("[name=reason]")!.value, "New reason");
  assert.deepEqual(writes, []);
  submit();
  save.resolve();
  await flush();
  assert.deepEqual(writes, ["Personally revised  追記"]);
  assert.equal(root.querySelector("[data-current]")!.textContent, "Personally revised  追記");
  assert.deepEqual(takes, [{ purpose: "project-guidance", reference: "example" }]);
});

test("project guidance saved while away reopens the saved version and undo after a read-only retry", async () => {
  const { open, root, save, reads, writes, submit } = await guidanceDirectory();
  submit();
  await open("general");
  const other = root.querySelector("input")!;
  other.value = "Other draft";
  save.resolve();
  await flush();
  assert.equal(root.querySelector("input"), other);
  const returning = open("guidance");
  assert.equal(reads.length, 2);
  reads[1]!.reject(new Error("Read failed"));
  await returning;
  const error = root.querySelector("[role=alert]")!;
  assert.equal(error.querySelector("p")!.textContent, "Read failed");
  error.querySelector("button")!.click();
  reads[2]!.resolve("My  draft");
  await flush();
  assert.equal(root.querySelector("[data-current]")!.textContent, "My  draft");
  assert.equal(root.querySelector("[data-guidance-editor]")!.hidden, true);
  assert.equal(root.querySelector("[data-guidance-receipt]")!.hidden, false);
  assert.equal(root.querySelector("[data-guidance-undo]")!.hidden, false);
  assert.deepEqual(writes, ["My  draft"]);
  await open("general");
  assert.equal(root.querySelector("input")!.value, "Other draft");
});

test("project guidance keeps unsent and failed edits through switches, ready for further input", async () => {
  const { open, root, form, content, save, reads, writes, submit } = await guidanceDirectory();
  const reason = form.querySelector("[name=reason]")!;
  reason.value = "Why";
  await open("general");
  await open("guidance");
  assert.equal(root.querySelector("textarea")!.value, "My  draft");
  content.value += " continued";
  submit();
  await open("general");
  save.reject(new Error("Not saved"));
  await flush();
  await open("guidance");
  assert.equal(root.querySelector("[data-guidance-editor-error]")!.textContent, "Not saved");
  assert.equal(root.querySelector("textarea")!.value, "My  draft continued");
  assert.equal(root.querySelector("[name=reason]")!.value, "Why");
  assert.equal(content.disabled, false);
  assert.equal(form.querySelector("button")!.disabled, false);
  assert.deepEqual(writes, ["My  draft continued"]);
  assert.equal(reads.length, 1);
});

test("project guidance ignores a read returning after the person switched, reopened and started another draft", async () => {
  const { open, root, save, reads, writes, submit } = await guidanceDirectory();
  submit();
  save.resolve();
  await flush();
  assert.equal(reads.length, 2);
  await open("general");
  const returning = open("guidance");
  assert.equal(reads.length, 3);
  reads[2]!.resolve("New version");
  await returning;
  root.querySelector("[data-guidance-new]")!.click();
  root.querySelector("textarea")!.value = "Another draft";
  reads[1]!.resolve("Earlier version");
  await flush();
  assert.equal(root.querySelector("[data-current]")!.textContent, "New version");
  assert.equal(root.querySelector("textarea")!.value, "Another draft");
  assert.deepEqual(writes, ["My  draft"]);
});

test("MLC-06 an open project chooser updates a renamed suffix and keeps the project selected", async t => {
  const { noop, provide } = mockMatterDom(t);
  const make = doc.createElement.bind(doc);
  provide(doc, { createElement: (tag: string) => {
    const node = make(tag);
    Object.assign(node.style, { setProperty: noop });
    return Object.defineProperty(node, "firstChild", { get: () => node.firstElementChild });
  } });
  provide(globalThis, {
    DOMRect: class {
      constructor(readonly left: number, readonly top: number, readonly width: number, readonly height: number) {}
      get bottom() { return this.top + this.height; }
      get right() { return this.left + this.width; }
    },
    getComputedStyle: () => ({ paddingLeft: "12px", paddingRight: "12px" }),
  });
  const { createAwayScene } = await import("../apps/workbench/src/browser/matters/away-scene.js");
  const root = Object.assign(doc.createElement("main"), { clientWidth: 600, clientHeight: 900 });
  root.innerHTML = '<div class="mt-canvas"><div class="mt-head"></div><div class="mt-face"></div></div>';
  doc.body.append(root);
  let name = "Launch · Draft 🟢";
  const chooser = createAwayScene({
    view: on => ({ names: [{ id: "proj", name, mark: "Saved", joined: false, on: on === "proj" }], says: [], actions: "" }),
    join: async () => assert.fail("a rename never joins a project"), settings: noop,
  });
  chooser.painted(root as never);
  chooser.open();
  assert.equal(root.querySelector(".mt-scene-word")!.textContent, name);
  name = "Launch · Release 🟢";
  chooser.painted(root as never);
  const row = root.querySelector('[data-mt-scene-of="proj"]')!;
  assert.equal(row.querySelector(".mt-scene-word")!.textContent, name);
  assert.equal(row.getAttribute("aria-label"), name + " · Saved");
  assert.equal(row.getAttribute("aria-pressed"), "true");
  assert.equal(doc.activeElement, row);
  chooser.left();
});

async function matterPage(t: import("node:test").TestContext, answer?: (path: string, body: Record<string, unknown>) => Promise<unknown>) {
  const { noop } = mockMatterDom(t);
  const { createMatters } = await import("../apps/workbench/src/browser/matters/entry.js");
  const subject = { kind: "document", id: "same" };
  const source = { surface: "pages", id: "same", title: "Source" };
  const item = { item_id: "one", name: "Agenda", source: subject };
  const view = {
    mainline: { revision: "r1", current: null, items: [item], groups: [{ group_id: "g", name: "Now", items: [{ item_id: "one", pinned: false }] }],
      completed: [], completed_total: 0, first: null, orders: [] },
    resolved: { one: { item_id: "one", source: subject, open: source, light: false, state: "ok", title: item.name, plugin_title: "Pages" } },
    subject_items: { "document:same": "one" }, task_items: {}, sources: [], makes: [], counts: { groups: {}, items: {} },
  };
  let lineChanged = noop;
  const line = {
    state: "ready", tasks: [], putOffs: [],
    events: [{ id: "evt", subject, title: source.title, summary: "Check", wing: "now", placement: "active", rank: 0,
      occurred_at: "2026-12-25T10:00:00.000Z", needs_attention: true, waiting: true,
      origin: { icon: "file-text", title: "Pages" }, open: { kind: "item", ...source }, tasks: { running: 0, waiting: 0, refs: [] } }],
  };
  const opened: unknown[] = [], errors: unknown[] = [], undo: { message: string; run(): void }[] = [];
  const entry = (kind: string, surface: string) => ({ state: "ok", title: kind, subject: { kind, id: "same" },
    kind_label: "", origin: "held", removable: true, open: { surface, id: "same", title: kind } });
  const matters = createMatters({
    projectId: "proj", view: { read: () => view, state: () => "ready", refresh: async () => null, changed: noop },
    line: { read: () => line, whole: noop, changed: (notify: () => void) => { lineChanged = notify; }, questions: () => "" },
    column: { list: null, isOpen: () => false, lend: noop, changed: noop },
    front: () => null, pluginTitle: (surface: string) => surface,
    call: async (path: string, body: Record<string, unknown>) => {
      if (path === "/api/mainline/items/contents/view") return { entries: [entry("note", "notes"), entry("chapter", "pages")] };
      return answer?.(path, body);
    },
    openPlace: (place: unknown) => opened.push(place), openObject: async (subject: unknown) => opened.push(subject),
    openPage: noop, putIn: noop, heard: noop, ask: noop, toast: (error: unknown) => errors.push(error),
    undoable: (message: string, run: () => void) => undo.push({ message, run }),
  } as never);
  const show = async () => {
    const root = doc.createElement("main");
    doc.body.append(root);
    matters.show(root as never, true);
    doc.body.focus();
    matters.openItem("one", "all");
    doc.body.focus();
    await flush();
    return root;
  };
  const timeline = (state: "loading" | "error" | "ready") => { line.state = state; lineChanged(); };
  return { matters, show, opened, errors, undo, timeline };
}

for (const calendar of [true, false]) {
  test("JPRV-10 previewing an upcoming " + (calendar ? "event" : "to-do") + " in the project menu opens the chosen item only on request", async t => {
    const { noop } = mockMatterDom(t);
    const { createMatters } = await import("../apps/workbench/src/browser/matters/entry.js");
    const opened: unknown[][] = [];
    let ports!: Pick<Parameters<typeof createMatters>[0], "openPlace" | "line" | "column" | "pluginTitle">;
    const { mountMainlineWidgets } = browserModule("shell/initialization", {
      TextEncoder, TextDecoder, MutationObserver, document: doc,
      molisWorkMainline: { mountMainlineSwitcher(owner: { matters: typeof ports }) { ports = owner.matters; } },
    });
    const surface = calendar ? "schedule" : "tasks", title = "Plan  #2 🟢";
    const subject = { kind: calendar ? "jelly_item" : "todo_item", id: calendar ? "series" : "one" };
    const open = { kind: "item", surface, id: "one", title, ...(calendar && { view: "calendar" }) };
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const event = { id: "evt", subject, title, summary: "", wing: "now", placement: "today", occurred_at: at, scheduled_at: at,
      needs_attention: false, waiting: false, origin: { surface, icon: "file-text", title: surface }, open, tasks: { running: 0, waiting: 0, refs: [] } };
    const line = { read: () => ({ state: "ready", events: [event], tasks: [], putOffs: [] }), whole: noop, changed: noop, questions: () => "" };
    mountMainlineWidgets({ project: { project_id: "proj" }, editing: { showToast: noop },
      tabWorkspace: { openItem: (...args: unknown[]) => opened.push(args), pluginTitle: () => surface } }, {}, {}, noop, { matters: line });
    const view = { mainline: { revision: "r1", current: null, items: [], groups: [], completed: [], completed_total: 0, first: null, orders: [] },
      resolved: {}, subject_items: {}, task_items: {}, sources: [{ kind: subject.kind, complete: !calendar }], makes: [], counts: { groups: {}, items: {} } };
    const matters = createMatters({ ...ports, projectId: "proj", front: () => null, heard: noop, call: async () => ({}),
      view: { read: () => view, state: () => "ready", changed: noop, refresh: noop } } as never);
    const menu = doc.createElement("div");
    doc.body.append(menu);
    matters.menu(menu as never);
    await flush();
    menu.querySelector("[data-mt-ahead]")!.click();
    await flush();
    assert.equal(opened.length, 0);
    menu.querySelector("[data-mt-revisit]")!.click();
    await flush();
    assert.equal(opened.length, 1);
    assert.deepEqual(opened[0]!.slice(0, 3), [surface, "one", title]);
    assert.equal(opened[0]![3], calendar ? "calendar" : undefined);
    matters.menu(null);
  });
}

test("MLC-06 a failed first timeline read offers retry and reveals the same matter when it recovers", async t => {
  const { show, timeline, errors } = await matterPage(t);
  timeline("loading");
  const root = await show();
  assert.ok(root.querySelector(".mt-wait"));
  timeline("error");
  await flush();
  const retry = root.querySelector("[data-mt-retry]")!;
  assert.equal(retry.textContent, sdkUi.t.text("common.control.retry"));
  let reads = 0;
  const refresh = () => { reads++; };
  doc.addEventListener("molis-work:attention-refresh", refresh);
  t.after(() => doc.removeEventListener("molis-work:attention-refresh", refresh));
  retry.click();
  await flush();
  assert.equal(reads, 1);
  timeline("ready");
  await flush();
  assert.ok(!root.querySelector("[data-mt-retry]"));
  assert.ok(root.querySelector('[data-mt-thing="document:same"]'));
  assert.deepEqual(errors, []);
});

test("MLC-06 opening two linked objects with the same id stays with each selected source", async t => {
  const { show, opened } = await matterPage(t);
  const root = await show();
  for (const kind of ["note", "chapter", "document"]) root.querySelector('[data-mt-thing="' + kind + ':same"]')!.click();
  assert.deepEqual(opened, [
    { kind: "item", surface: "notes", id: "same", title: "note" },
    { kind: "item", surface: "pages", id: "same", title: "chapter" },
    { kind: "item", surface: "pages", id: "same", title: "Source" },
  ]);
});

for (const renamed of [false, true]) {
  test("MLC-06 adding a message to a new matter keeps the name through a failed write, renamed=" + renamed, async t => {
    const subject = { kind: "discussion_message", id: "message" };
    const pending = Promise.withResolvers<unknown>();
    const writes: { path: string; body: Record<string, unknown> }[] = [];
    const { matters, errors, undo } = await matterPage(t, async (path, body) => {
      writes.push({ path, body });
      if (writes.length === 1) return pending.promise;
      return { targets: [{ kind: "work_item", id: "made" }] };
    });
    const from = doc.createElement("button");
    doc.body.append(from);
    await matters.choose(subject, from as never);
    doc.querySelectorAll("[data-choice]").at(-1)!.click();
    const form = doc.querySelector('[data-mt-name="jot"]')!;
    const input = form.querySelector("input")!;
    const value = "  Prepare #2  + 🟢  ";
    input.value = value;
    form.dispatchEvent(new FakeEvent("submit"));
    assert.ok(form.isConnected);
    assert.equal(Reflect.get(input, "readOnly"), true);
    form.dispatchEvent(new FakeEvent("submit"));
    assert.equal(writes.length, 1);
    pending.reject(makeError("Lost reply"));
    await flush();
    assert.equal(errors.length, 1);
    assert.equal(undo.length, 0);
    assert.ok(form.isConnected && !input.disabled);
    assert.equal(Reflect.get(input, "readOnly"), false);
    assert.equal(input.value, value);
    if (renamed) input.value = value + "New";
    const name = input.value.trim();
    form.dispatchEvent(new FakeEvent("submit"));
    await flush();
    assert.ok(!form.isConnected);
    const request = writes[0]!.body.request_id, next = writes[1]!.body.request_id;
    assert.ok(typeof request === "string" && request && typeof next === "string" && next);
    assert.equal(request !== next, renamed);
    assert.deepEqual(writes, [
      { path: "/api/mainline/holds/create", body: { subject, name: value.trim(), request_id: request } },
      { path: "/api/mainline/holds/create", body: { subject, name, request_id: next } },
    ]);
    assert.equal(undo[0]?.message, sdkUi.t.text("workbench.discussion.put-in-named", { name }));
    undo[0]!.run();
    await flush();
    assert.deepEqual(writes[2], { path: "/api/mainline/items/remove", body: { item_id: "made" } });
  });
}

for (const missing of [true, false]) {
  test("MLC-06 the matters page confirms completion from the write, missing=" + missing, async t => {
    const writes: Record<string, unknown>[] = [];
    const { show, undo, errors } = await matterPage(t, async (path, body) => {
      assert.equal(path, "/api/mainline/items/complete");
      writes.push(body);
      return { mainline: { items: missing ? [] : [{ item_id: "one" }] } };
    });
    const root = await show();
    root.querySelector("[data-mt-done]")!.click();
    await flush();
    assert.deepEqual(writes, [{ item_id: "one", completed: true }]);
    if (missing) {
      assert.deepEqual(errors, [sdkUi.t.text("workbench.mainline.error.item-missing")]);
      assert.equal(undo.length, 0);
    } else {
      assert.deepEqual(errors, []);
      assert.equal(undo[0]?.message, sdkUi.t.text("workbench.mainline.completed-toast", { name: "Agenda" }));
      undo[0]!.run();
      await flush();
      assert.deepEqual(writes[1], { item_id: "one", completed: false });
    }
  });
}

const SAMPLE_WORK = {
  work_id: "w-1",
  revision: 1,
  state: "open",
  executor: { kind: "assistant" },
} as unknown as Parameters<ReturnType<typeof createSurroundings>["paint"]>[0];

const SAMPLE_SURROUNDINGS = {
  read_at: "2026-12-19T00:00:00Z",
  environment: { scope: { kind: "project", project_id: "p-1", title: "Demo" } },
  connections: [{ title: "GitHub", state: "connected", tools: "callable", account: "octo" }],
  connections_problem: null,
  tools: { executor: "assistant", callable: [{ provider: "Pages", count: 2 }], unavailable: { items: [], total: 0, next_cursor: null }, problem: null },
};

test("surroundings shows loading/error blocks instead of hiding them, preserves last good data on refresh failure, and retries cleanly", async () => {
  resetEnv();
  const side = doc.createElement("div");
  const envBlock = doc.createElement("div");
  envBlock.dataset.assistantBlock = "environment";
  const toolsBlock = doc.createElement("div");
  toolsBlock.dataset.assistantBlock = "tools";
  side.append(envBlock, toolsBlock);
  doc.body.append(side);

  let mode: "fail" | "ok" = "fail";
  const surroundings = createSurroundings({
    signal: new AbortController().signal,
    el: ((tag: string, cls?: string, text?: string) => {
      const node = doc.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node as unknown as HTMLElement;
    }) as never,
    card: (({ title, sub }: { title: string; sub?: string }) => {
      const node = doc.createElement("div");
      node.textContent = `${title}:${sub ?? ""}`;
      return node as unknown as HTMLElement;
    }) as never,
    group: ((label: string, ...children: Node[]) => {
      const box = doc.createElement("div");
      box.textContent = label;
      box.append(...(children as unknown as FakeElement[]));
      return box as unknown as HTMLElement;
    }) as never,
    stack: ((cards: Node[]) => {
      const box = doc.createElement("div");
      box.append(...(cards as unknown as FakeElement[]));
      return box as unknown as HTMLElement;
    }) as never,
    paintBlock: (node, title, _icon, content) => {
      const target = node as unknown as FakeElement;
      target.hidden = !content;
      target.replaceChildren();
      if (content) {
        const heading = doc.createElement("h4");
        heading.textContent = title;
        target.append(heading, content as unknown as FakeElement);
      }
    },
    keepFocus: (_node, build) => build(),
    api: (async () => {
      if (mode === "fail") throw makeError("surroundings offline", { callId: "call-sur-1" });
      return SAMPLE_SURROUNDINGS;
    }) as never,
    environmentBlock: () => envBlock as unknown as HTMLElement,
    toolsBlock: () => toolsBlock as unknown as HTMLElement,
  });

  surroundings.paint(SAMPLE_WORK);
  assert.equal(envBlock.hidden, false, "loading state keeps environment block visible");
  assert.equal(toolsBlock.hidden, false, "loading state keeps tools block visible");
  await flush();
  assert.equal(envBlock.hidden, false, "error state keeps environment block visible");
  assert.equal(toolsBlock.hidden, false, "error state keeps tools block visible");
  assert.ok(toolsBlock.querySelector('[role="alert"]'), "tools block displays alert on failure");
  assert.ok(shownCalls.some((c) => c.error instanceof Error && c.error.message === "surroundings offline"));

  // Retry succeeds -> shows data.
  mode = "ok";
  toolsBlock.querySelector("button")!.click();
  await flush();
  assert.equal(toolsBlock.querySelector('[role="alert"]'), null);
  assert.ok(toolsBlock.textContent.includes("GitHub"));

  // Revision bump refresh failure keeps last good data and surfaces alert.
  mode = "fail";
  surroundings.paint({ ...SAMPLE_WORK!, revision: 2 });
  await flush();
  assert.ok(toolsBlock.textContent.includes("GitHub"), "last good connections stay visible");
  assert.ok(toolsBlock.querySelector('[role="alert"]'), "refresh failure alert is displayed");
});

test("sessions scope sheet handles initial read failure and conflict-reload failure inline without throwing", async () => {
  resetEnv();
  doc.body.dataset.projectId = "p-1";
  doc.body.dataset.routePrefix = "/projects/p-1";
  const dlg = doc.createElement("dialog");
  dlg.dataset.sessionsScopeSheet = "";
  dlg.innerHTML = [
    '<button data-sessions-scope-tab="tools">Tools</button>',
    '<button data-sessions-scope-tab="project_ai_read">AI</button>',
    '<div data-sessions-scope-panel="tools"></div>',
    '<div data-sessions-scope-panel="project_ai_read" hidden></div>',
    '<p data-sessions-scope-notice role="status"></p>',
    '<button data-sessions-scope-return hidden>Return</button>',
    '<button data-sessions-scope-save>Save</button>',
  ].join("");
  doc.body.append(dlg);

  const sampleScope = {
    sources: [{ entry_id: "claude", adapter: "available", allowed: true, connections: [], directories: { mode: "linked_projects" } }],
    tool_meta: [{ id: "claude", display_name: "Claude", vendor: "Anthropic", surface: "cli", group: "connected", unsupported_kind: null, gap: null, can_tool_search: false, export_command: null }],
    project_ai_reads: [{ project: { project_id: "p-1", display_name: "Demo" }, current: true, allowed: false, counts: null }],
  };
  let readFails = true;
  let saveConflict = false;
  let postCount = 0;
  requestHandler = async (_url, init) => {
    if (init?.method === "POST") {
      postCount++;
      if (saveConflict) throw makeError("scope conflict", { code: "sessions.scope_conflict" });
      return sampleScope;
    }
    if (readFails) throw makeError("scope read failed", { callId: "call-scope-1" });
    return sampleScope;
  };

  const sheet = createSessionsScopeSheet();
  await sheet.open("tools");
  const notice = dlg.querySelector("[data-sessions-scope-notice]")!;
  const saveBtn = dlg.querySelector("[data-sessions-scope-save]")!;
  assert.equal(dlg.open, true, "dialog opens so failure is visible");
  assert.equal(saveBtn.disabled, true, "save stays disabled when scope failed to load");
  assert.equal(notice.getAttribute("role"), "alert");
  assert.ok(notice.textContent.includes("scope read failed"));

  // Retry succeeds -> loads scope and enables Save.
  readFails = false;
  notice.querySelector("button")!.click();
  await flush();
  assert.equal(saveBtn.disabled, false);
  assert.equal(dlg.querySelector('[data-sessions-scope-panel="tools"]')!.textContent.includes("Claude"), true);

  // Conflict reload failure disables Save and retries reload (not stale POST).
  saveConflict = true;
  readFails = true;
  saveBtn.click();
  await flush();
  assert.equal(postCount, 1);
  assert.equal(saveBtn.disabled, true);
  assert.equal(notice.getAttribute("role"), "alert");

  readFails = false;
  notice.querySelector("button")!.click();
  await flush();
  assert.equal(postCount, 1, "retry button reloads scope instead of re-posting stale conflict");
  assert.equal(saveBtn.disabled, false);
});

test("materials reader shows error with retry on first-window failure and returns true so callers do not paint placeholder", async () => {
  resetEnv();
  const body = doc.createElement("div");
  const tools = doc.createElement("div");
  const held = doc.createElement("div");
  const problem = doc.createElement("p");
  doc.body.append(body, tools, held, problem);

  let fails = true;
  const reader = materialsReader({
    name: "stage-materials",
    esc: (v) => v,
    body: body as unknown as HTMLElement,
    tools: tools as unknown as HTMLElement,
    held: held as unknown as HTMLElement,
    problem: problem as unknown as HTMLElement,
    post: async () => {
      if (fails) throw makeError("window read boom", { callId: "call-mat-1" });
      return { text: "real file body", read_revision: "rev-2", window: { start: 0, cursor: "c1", next_cursor: null } } as never;
    },
    renderFile: () => { assert.fail("placeholder renderFile must not be used on window failure"); },
  });

  const handled = await reader.open({
    item: { subject: { kind: "workspace_file", id: "ws:notes.md" }, title: "notes.md" },
    file: { subject: { kind: "workspace_file", id: "ws:notes.md" }, title: "notes.md", media_type: "text/plain", encoding: "utf8", revision: "size:5000", data: "placeholder sentence", truncated: true } as never,
    isCurrent: () => true,
  });
  assert.equal(handled, true, "open returns true on failure so caller does not show placeholder");
  assert.equal(tools.hidden, true);
  assert.ok(body.querySelector('[role="alert"]'));
  assert.ok(body.textContent.includes("window read boom"));
  assert.equal(body.textContent.includes("placeholder sentence"), false);

  fails = false;
  body.querySelector("button")!.click();
  await flush();
  assert.equal(tools.hidden, false);
  assert.ok(body.textContent.includes("real file body"));
});

test("the Assistant's page says how many memories there are", async () => {
  resetEnv();
  const root = doc.createElement("div");
  root.innerHTML = "<p data-assistant-memory-summary></p>";
  requestHandler = async url => {
    assert.match(url, /[?&]counts=1/, "the overview counts only when asked to");
    return { counts: { total: url.startsWith("/projects/") ? 57 : 12 }, candidates: [{}], readers: { assistant: true } };
  };
  readMemorySummary(root as unknown as HTMLElement, "project-a");
  await flush();
  const summary = root.querySelector("[data-assistant-memory-summary]")!.textContent;
  assert.deepEqual(summary.match(/\d+/g), ["12", "57", "1"], summary);
});

test("the Assistant's page says when memory suggestions could not be read", async () => {
  resetEnv();
  const root = doc.createElement("div");
  root.innerHTML = "<p data-assistant-memory-summary></p>";
  let candidates: unknown[] | null = null;
  requestHandler = async () => ({ counts: { total: 12 }, candidates, readers: { assistant: true } });
  const summary = async () => {
    readMemorySummary(root as unknown as HTMLElement, "");
    await flush();
    return root.querySelector("[data-assistant-memory-summary]")!.textContent;
  };
  const unread = "workbench.settings-assistant.personal-candidates-unavailable"; // This page's reader gives back the key.
  assert.ok((await summary()).includes(unread));
  candidates = [];
  assert.equal((await summary()).includes(unread), false);
});

for (const blocked of ["personal", "project", "suggestions"]) test("the Assistant's memory summary retries only the unfinished scope: " + blocked, async () => {
  resetEnv();
  const root = doc.createElement("div");
  root.innerHTML = "<p data-assistant-memory-summary></p>";
  const summary = root.querySelector("[data-assistant-memory-summary]")!;
  const personal = "/api/memory/overview?scope=personal&counts=1", project = "/projects/a/api/memory/overview?scope=project&counts=1";
  const calls: string[] = [], answer = Promise.withResolvers<void>();
  let failed = true;
  requestHandler = async (url, init) => {
    calls.push(init?.body ? "write" : url);
    if (!failed) await answer.promise;
    if (failed && blocked === (url === project ? "project" : "personal")) throw makeError("offline");
    return { counts: { total: url === project ? 57 : 12 }, candidates: failed && blocked === "suggestions" ? null : url === project ? [{}, {}] : [{}], readers: { assistant: false } };
  };
  readMemorySummary(root as unknown as HTMLElement, "a");
  await flush();
  assert.equal(summary.getAttribute("role"), "alert");
  assert.deepEqual(summary.textContent.match(/\d+/g), blocked === "personal" ? ["57"] : blocked === "project" ? ["12", "1"] : ["12", "57"]);
  assert.equal(summary.textContent.includes("workbench.settings-assistant.turned-off-assistant-s-use-personal-memories"), blocked !== "personal");
  const retry = summary.querySelector("button")!;
  calls.length = 0; failed = false; retry.click(); retry.click();
  await flush();
  assert.deepEqual(calls, [blocked === "project" ? project : personal]);
  answer.resolve(); await flush();
  assert.deepEqual(summary.textContent.match(/\d+/g), ["12", "57", "1"]);
  assert.equal(summary.getAttribute("role"), null);
  assert.equal(summary.querySelector("button"), null);
});

test("the Assistant's memory summary ignores a late result for a previous project", async () => {
  resetEnv();
  const root = doc.createElement("div");
  root.innerHTML = "<p data-assistant-memory-summary></p>";
  const summary = root.querySelector("[data-assistant-memory-summary]")!;
  const older = Promise.withResolvers<void>();
  requestHandler = async url => {
    if (url.startsWith("/projects/a/")) { await older.promise; throw makeError("earlier project"); }
    return { counts: { total: url.startsWith("/projects/b/") ? 34 : 12 }, candidates: [], readers: { assistant: true } };
  };
  readMemorySummary(root as unknown as HTMLElement, "a"); await flush();
  readMemorySummary(root as unknown as HTMLElement, "b"); await flush();
  older.resolve(); await flush();
  assert.deepEqual(summary.textContent.match(/\d+/g), ["12", "34"]);
  assert.equal(summary.getAttribute("role"), null);
  assert.equal(summary.querySelector("button"), null);
});

test("settings assistant preferences preserves user draft on save failure and conflict reload", async () => {
  resetEnv();
  const root = doc.createElement("div");
  root.innerHTML = [
    '<p data-assistant-memory-summary></p>',
    '<form data-assistant-lookback><input name="count" data-lookback-count value="1" /><select data-lookback-unit><option value="days">days</option><option value="weeks">weeks</option></select><button type="submit">Save</button><button type="button" data-inherit>Reset</button></form>',
    '<span data-lookback-source></span><p data-lookback-error hidden></p>',
    '<form data-assistant-model-idle><input name="minutes" value="10" /><span data-model-idle-source></span><p data-model-idle-error hidden></p><button type="submit">Save</button><button type="button" data-inherit>Reset</button></form>',
    '<form data-assistant-budgets><input name="max_rounds" value="10" /><input name="max_tokens" value="1000" /><input name="max_cost_usd" value="1" /><input name="max_runtime_seconds" value="60" /><span data-budgets-source></span><p data-budgets-error hidden></p><button type="submit">Save</button><button type="button" data-inherit>Reset</button></form>',
  ].join("");
  doc.body.append(root);

  let serverRev = "rev-1";
  let saveError: Error | null = makeError("network down", { callId: "call-pref-1" });
  const sentRevs: string[] = [];
  requestHandler = async (url, init) => {
    if (url.includes("/api/memory/overview")) throw makeError("memory down", { callId: "call-mem-1" });
    if (init?.body) {
      const body = init.body as { expected_revision: string; change: { set?: { count: number; unit: string } } };
      sentRevs.push(body.expected_revision);
      if (saveError) throw saveError;
      serverRev = "rev-3";
      return { values: [{ key: "assistant.lookback", revision: serverRev, state: "ok", source: "personal", value: body.change.set }] };
    }
    return {
      values: [
        { key: "assistant.lookback", revision: serverRev, state: "ok", source: "provider_default", value: { count: 7, unit: "days" } },
      ],
    };
  };

  readMemorySummary(root as unknown as HTMLElement, "");
  bindPreferences(root as unknown as HTMLElement);
  await flush();

  const mem = root.querySelector("[data-assistant-memory-summary]")!;
  assert.equal(mem.getAttribute("role"), "alert");
  assert.ok(mem.textContent.includes("memory down"));

  const countInput = root.querySelector("[data-lookback-count]")!;
  const lookbackForm = root.querySelector("[data-assistant-lookback]")!;
  const lookbackErr = root.querySelector("[data-lookback-error]")!;
  assert.equal(countInput.value, "7");

  // User edits draft -> save fails -> draft MUST stay "42".
  countInput.value = "42";
  lookbackForm.dispatchEvent(new FakeEvent("submit"));
  await flush();
  assert.equal(countInput.value, "42", "save failure must not overwrite draft with latest server value");
  assert.equal(lookbackErr.hidden, false);
  assert.equal(lookbackErr.getAttribute("role"), "alert");

  // Conflict reload updates latest revision while keeping draft "42".
  saveError = makeError("setting conflict", { code: "assistant.setting_conflict" });
  serverRev = "rev-2";
  lookbackForm.dispatchEvent(new FakeEvent("submit"));
  await flush();
  assert.equal(countInput.value, "42", "conflict reload must keep dirty user draft");

  // Next submit uses fresh rev-2 and saves draft "42".
  saveError = null;
  lookbackForm.dispatchEvent(new FakeEvent("submit"));
  await flush();
  assert.deepEqual(sentRevs, ["rev-1", "rev-1", "rev-2"]);
  assert.equal(countInput.value, "42");
});

test("cross-space keeps master locked and hides empty state on load failure, unlocks after retry", async () => {
  resetEnv();
  const root = doc.createElement("section");
  root.innerHTML = [
    '<p data-cross-space-error role="alert" hidden></p>',
    '<input type="checkbox" data-cross-space-master />',
    '<span data-cross-space-switch-hint></span>',
    '<div data-cross-space-ways data-off></div>',
    '<div data-cross-space-toolbar></div>',
    '<input type="search" data-cross-space-search />',
    '<button data-cross-space-select-all></button>',
    '<span data-cross-space-count></span>',
    '<div data-cross-space-projects></div>',
    '<div data-cross-space-empty hidden></div>',
    '<div data-cross-space-auto-wrap></div>',
    '<input type="checkbox" data-cross-space-all-projects />',
  ].join("");
  doc.body.append(root);

  let failLoad = true;
  let postCount = 0;
  let authorizationsChanged = 0;
  window.addEventListener("molis:authorization-changed", () => { authorizationsChanged++; });
  requestHandler = async (_url, init) => {
    if (init?.method === "POST") { postCount++; throw makeError("save failed"); }
    if (failLoad) throw makeError("cross space unavailable", { callId: "call-cs-1" });
    return { enabled: postCount > 0, all_projects: false, project_ids: [], projects: [] };
  };

  mountCrossSpace(root as unknown as HTMLElement);
  await flush();

  const master = root.querySelector("[data-cross-space-master]")!;
  const emptyEl = root.querySelector("[data-cross-space-empty]")!;
  const errorEl = root.querySelector("[data-cross-space-error]")!;
  assert.equal(master.disabled, true, "master switch stays locked when initial load failed");
  assert.equal(emptyEl.hidden, true, "empty state is not faked on load failure");
  assert.equal(errorEl.hidden, false);
  assert.ok(errorEl.textContent.includes("cross space unavailable"));

  // Programmatic change while in error state must not POST.
  master.checked = true;
  master.dispatchEvent(new FakeEvent("change"));
  await flush();
  assert.equal(postCount, 0);

  // A successful response without a usable decision is still an unknown setting.
  const send = requestHandler;
  for (const data of [{ projects: [], project_ids: [] }, { enabled: true, all_projects: false, project_ids: [], projects: [{ project_id: "p", display_name: "P", enabled: "false" }] }]) {
    requestHandler = async () => data;
    errorEl.querySelector("button")!.click();
    await flush();
    assert.equal(master.disabled, true);
    assert.equal(emptyEl.hidden, true);
    assert.equal(errorEl.hidden, false);
  }
  requestHandler = send;
  // Retry succeeds with genuine empty projects list -> unlocks master and shows empty state.
  failLoad = false;
  errorEl.querySelector("button")!.click();
  await flush();
  assert.equal(master.disabled, false);
  assert.equal(emptyEl.hidden, false);
  assert.equal(errorEl.hidden, true);
  assert.equal(authorizationsChanged, 0, "a retry of the initial GET does not report a change");

  // The write committed but its response and the first read-back both failed.
  failLoad = true;
  master.checked = true;
  master.dispatchEvent(new FakeEvent("change"));
  await flush();
  assert.equal(master.disabled, true);
  assert.equal(errorEl.hidden, false);
  assert.equal(authorizationsChanged, 0);
  failLoad = false;
  errorEl.querySelector("button")!.click();
  await flush();
  assert.equal(master.disabled, false);
  assert.equal(master.checked, true);
  assert.equal(postCount, 1, "retry only reads");
  assert.equal(authorizationsChanged, 1, "consumers refresh when the actual scope is known");
  assert.equal(errorEl.hidden, false, "the request to check the current scope remains visible");
});

test("knowledge picker does not fake 'nothing found' on load failure and preserves last good rows on same-query refresh error", async () => {
  resetEnv();
  doc.body.dataset.routePrefix = "/projects/p-1";
  let mode: "fail" | "empty" | "items" = "fail";
  requestHandler = async () => {
    if (mode === "fail") throw makeError("search failed", { callId: "call-kp-1" });
    if (mode === "empty") return { cards: [] };
    return { cards: [{ subject: { kind: "doc", id: "d1" }, title: "Spec", plugin_title: "Pages", revision: "r1", brief: "b", excluded: false, state: "ready" }] };
  };

  bindKnowledgePicker();
  doc.dispatchEvent(new FakeEvent("molis-work:knowledge-pick", { detail: { request_id: "req-1" } }));
  await flush();

  const status = doc.querySelector("[data-knowledge-picker-status]")!;
  const list = doc.querySelector("[data-knowledge-picker-list]")!;
  const source = doc.querySelector("[data-knowledge-picker-source]")!;
  assert.equal(status.getAttribute("role"), "alert");
  assert.equal(list.querySelector(".knowledge-picker-empty"), null, "load failure must not render 'nothing found'");

  // Changing source filter while in error state must still not render 'nothing found'.
  source.dispatchEvent(new FakeEvent("change"));
  assert.equal(list.querySelector(".knowledge-picker-empty"), null);

  // Retry succeeds with genuine items.
  mode = "items";
  status.querySelector("button")!.click();
  await flush();
  assert.ok(list.textContent.includes("Spec"));

  // Refresh failure for same query keeps last good rows.
  mode = "fail";
  doc.querySelector("[data-knowledge-picker-kind]")!.dispatchEvent(new FakeEvent("change"));
  await flush();
  assert.ok(list.textContent.includes("Spec"), "last good rows stay visible on refresh failure");
  assert.equal(status.getAttribute("role"), "alert");

  // Genuine empty result DOES show 'nothing found'.
  mode = "empty";
  status.querySelector("button")!.click();
  await flush();
  assert.ok(list.querySelector(".knowledge-picker-empty"));
});

test("mainline switcher surfaces refresh error without wiping hydrated items", async () => {
  resetEnv();
  const panel = doc.createElement("div");
  panel.dataset.projectPanel = "";
  const slot = doc.createElement("div");
  slot.dataset.projectMatters = "";
  panel.append(slot);
  doc.body.append(panel);

  let mode: "fail" | "ok" = "fail";
  requestHandler = async () => {
    if (mode === "fail") throw makeError("mainline offline", { callId: "call-ml-1" });
    return {
      mainline: { revision: "1", current: null, items: [{ item_id: "i1", name: "Launch", source: null }], groups: [{ group_id: "g1", name: "Now", items: [{ item_id: "i1", pinned: false }] }], recent: [], completed: [], completed_total: 0, orders: [] },
      resolved: { i1: { state: "ok", title: "Launch" } },
      counts: { items: {}, groups: {} },
      sources: [],
      task_items: {}, subject_items: {},
    };
  };

  const switcher = mountMainlineSwitcher({
    projectId: "p-1",
    route: (p) => p,
    showToast: () => {},
    openHome: () => {},
    menus: { close: () => {}, open: () => {}, on: () => {} } as never,
    openObject: async () => true,
  })!;

  const first = await switcher.refresh(false);
  assert.equal(first, null, "failed refresh returns null instead of faking success");
  const loadEl = slot.querySelector("[data-ml-load-state]")!;
  assert.equal(loadEl.hidden, false);
  assert.equal(loadEl.getAttribute("role"), "alert");
  assert.ok(loadEl.textContent.includes("mainline offline"));

  mode = "ok";
  loadEl.querySelector("[data-ml-retry]")!.click();
  await flush();
  assert.equal(loadEl.hidden, true);
  assert.ok(slot.textContent.includes("Launch"));

  mode = "fail";
  const second = await switcher.refresh(false);
  assert.equal(second, null);
  assert.equal(loadEl.hidden, false);
  assert.ok(slot.textContent.includes("Launch"), "hydrated items remain visible when refresh fails");
});

for (const command of ["complete", "remove"] as const) {
  test("mainline keeps " + command + " undo when the list refresh fails", async (t) => {
    resetEnv();
    const panel = doc.createElement("div"), slot = doc.createElement("div");
    panel.dataset.projectPanel = ""; slot.dataset.projectMatters = "";
    panel.append(slot); doc.body.append(panel);
    type Undo = { run(): void };
    const cards: Undo[] = [], written: unknown[] = [], warnings: unknown[] = [];
    const env = globalThis as unknown as { molisPlacement?: unknown }, previous = env.molisPlacement;
    env.molisPlacement = { card(_title: string, _detail: string, actions: Undo[]) { cards.push(...actions); } };
    t.after(() => { if (previous === undefined) delete env.molisPlacement; else env.molisPlacement = previous; });
    let completed = command === "remove", removed = false, offline = false, reject = true;
    const item = { item_id: "i1", name: "Launch", source: null };
    function mainline() {
      const placed = { item_id: item.item_id, pinned: false };
      return { revision: String(written.length), current: null, items: removed ? [] : [item],
        groups: [{ group_id: "g1", name: "Now", items: removed || completed ? [] : [placed] }],
        recent: [], completed: !removed && completed ? [item.item_id] : [], completed_total: Number(!removed && completed), orders: [] };
    }
    requestHandler = async (path, init) => {
      if (path === "/api/mainline/items/view") {
        if (offline) throw makeError("read failed");
        return { mainline: mainline(), resolved: removed ? {} : { i1: { state: "ok", title: item.name } },
          counts: { items: {}, groups: {} }, sources: [], task_items: {}, subject_items: {} };
      }
      if (reject) throw makeError("write failed");
      written.push([path, init?.body]);
      if (path.endsWith("/complete")) completed = (init?.body as { completed: boolean }).completed;
      else removed = path.endsWith("/remove");
      return { mainline: mainline(), ...(removed ? { removed_item_id: item.item_id } : {}) };
    };
    const switcher = mountMainlineSwitcher({ projectId: "p-1", route: p => p, showToast: message => warnings.push(message),
      openHome: () => {}, menus: { close() {}, open() {}, on() {} } as never, openObject: async () => true })!;
    await switcher.refresh(false);
    const action = command === "complete" ? "[data-ml-done]" : "[data-ml-remove]";
    slot.querySelector(action)!.click();
    await flush();
    assert.equal(warnings.length, 1);
    assert.equal(cards.length, 0);
    reject = false; offline = true;
    slot.querySelector(action)!.click();
    await flush();
    const alert = slot.querySelector("[data-ml-load-state]")!;
    assert.ok(alert.textContent.includes("read failed"));
    assert.equal(cards.length, 1);
    assert.deepEqual(written, [["/api/mainline/items/" + command, { item_id: item.item_id, ...command === "complete" ? { completed: true } : {} }]]);
    alert.querySelector("[data-ml-retry]")!.click();
    await flush();
    assert.equal(written.length, 1);
    cards[0]!.run();
    await flush();
    assert.deepEqual(written[1], command === "complete"
      ? ["/api/mainline/items/complete", { item_id: item.item_id, completed: false }]
      : ["/api/mainline/items/restore", { item_id: item.item_id }]);
    assert.ok(alert.textContent.includes("read failed"));
    offline = false;
    alert.querySelector("[data-ml-retry]")!.click();
    await flush();
    assert.equal(written.length, 2);
    assert.ok(alert.hidden);
    assert.ok(slot.querySelector(action));
    assert.equal(cards.length, 1);
    if (command === "complete") {
      removed = true;
      slot.querySelector(action)!.click();
      await flush();
      assert.equal(cards.length, 1, "another window already removed this item");
      assert.equal(warnings.length, 2);
    }
  });
}

test("inline matter materials ignore stale replies, distinguish errors from empty, and retry the same matter", async () => {
  const { createDetailReader } = await import("../apps/workbench/src/browser/matters/details.js");
  const state = { things: new Map(), failed: new Set<string>() };
  const calls: string[] = [], warnings: unknown[] = [];
  type Contents = { entries: import("../apps/workbench/src/browser/mainline-ui.js").MainlineContentEntryView[] };
  let reply!: (value: Contents) => void;
  const delayed = new Promise<Contents>(resolve => { reply = resolve; });
  const reader = createDetailReader({
    async read(id) {
      calls.push(id);
      if (calls.length === 1) return delayed;
      if (calls.length === 2) throw makeError("temporarily unavailable");
      return { entries: [] };
    },
    toast: error => warnings.push(error),
  }, state, () => {});
  const older = reader.load("guide");
  await reader.load("guide");
  reply({ entries: [{
    title: "No longer shared", subject: { kind: "work_item", id: "old" }, state: "ok", origin: "held",
    removable: true, kind_label: "Item", plugin_title: null, open: null,
  }] });
  await older;
  assert.equal(state.things.has("guide"), false, "the older list must not reappear after the newer read failed");
  assert.equal(state.failed.has("guide"), true);
  assert.equal(warnings.length, 1);
  await reader.load("guide");
  assert.deepEqual(calls, ["guide", "guide", "guide"]);
  assert.deepEqual(state.things.get("guide"), []);
  assert.equal(state.failed.has("guide"), false);
});

test("the menu keeps the draft after a failed create and retries the same plugin request only for unchanged input", async () => {
  resetEnv();
  const box = doc.createElement("div");
  const calls: import("@molis-ai/molis-work-contracts/services/mainline").MainlineItemCreateRequest[] = [];
  const errors: unknown[] = [];
  const failure = makeError("reply lost");
  const sources = mountSwitcherCreate(box as unknown as HTMLElement, {
    create: async body => { calls.push(body); throw failure; },
    created: async () => assert.fail("a failed create must not run the success callback"),
    showToast: (message, error) => { if (error) errors.push(message); },
  });
  const source = { kind: "note", label: "Note", owner: "notes", create: true, next: false, complete: false };
  sources([source]);
  box.querySelector("[data-ml-create-open]")!.click();
  const form = box.querySelector("[data-ml-create-form]")!;
  const input = form.querySelector("[data-mainline-create-input]")!;
  const submit = () => form.dispatchEvent(new FakeEvent("submit"));
  input.value = "  ";
  submit();
  const title = "Book  the venue";
  input.value = title;
  input.dispatchEvent(new FakeEvent("input"));
  form.querySelector('[data-ml-create-kind="note"]')!.click();
  input.dispatchEvent(new FakeEvent("compositionstart"));
  submit();
  assert.equal(calls.length, 0, "neither whitespace nor confirming a candidate submits");
  input.dispatchEvent(new FakeEvent("compositionend"));
  submit();
  submit();
  await flush();
  assert.deepEqual(errors, [failure], "only the first submission ran");
  assert.equal(input.value, title);
  assert.equal(form.hidden, false);
  assert.deepEqual(calls[0]?.create_as, { kind: "note", name: title });
  assert.ok(calls[0]?.request_id);
  sources([{ ...source, label: "Notes" }]);
  submit();
  await flush();
  assert.deepEqual(calls[1], calls[0]);
  input.value = "Invite speakers";
  input.dispatchEvent(new FakeEvent("input"));
  submit();
  await flush();
  assert.notEqual(calls[2]?.request_id, calls[0]?.request_id);
  sources([{ ...source, create: false }]);
  assert.ok(form.querySelector("[data-ml-create-types]")!.hidden);
  const notice = form.querySelector("[data-ml-create-notice]")!;
  assert.equal(notice.hidden, false);
  assert.ok(notice.textContent.includes("Notes"), "the person sees which type changed");
  assert.equal(input.value, "Invite speakers");
  assert.equal(doc.activeElement, input);
  assert.equal(calls.length, 3);
  form.querySelector("[data-ml-create-close]")!.click();
  sources([source]);
  box.querySelector("[data-ml-create-open]")!.click();
  assert.equal(notice.hidden, false);
  assert.equal(form.querySelector('[data-ml-create-kind=""]')!.getAttribute("aria-pressed"), "true");
  submit();
  await flush();
  assert.deepEqual(calls[3], { name: "Invite speakers" });
  form.querySelector('[data-ml-create-kind="note"]')!.click();
  assert.equal(notice.hidden, true);
  submit();
  await flush();
  assert.deepEqual(calls[4], calls[2], "explicitly reselecting the same type retries its own request");
});

test("the matters asked for by a page opened with the window are not read a second time when the first attention arrives", async () => {
  resetEnv();
  const panel = doc.createElement("div"), slot = doc.createElement("div");
  panel.dataset.projectPanel = ""; slot.dataset.projectMatters = "";
  panel.append(slot); doc.body.append(panel);
  let asked = 0, answer!: (value: unknown) => void;
  requestHandler = () => { asked++; return new Promise(resolve => { answer = resolve; }); };
  const read = (revision: string) => ({
    mainline: { revision, current: null, recent: [], completed: [], completed_total: 0, orders: [], items: [], groups: [{ group_id: "g1", name: "Default", items: [] }] },
    counts: { items: {}, groups: {} }, resolved: {}, sources: [], task_items: {}, subject_items: {}, makes: [],
  });
  const attention = (revision: string) => doc.dispatchEvent(new (globalThis as unknown as { CustomEvent: typeof CustomEvent }).CustomEvent("molis-work:attention",
    { detail: { mainline_summary: { revision, has_items: true, current: null } } }) as never);
  let openMenu!: () => void;
  const switcher = mountMainlineSwitcher({ projectId: "p-1", route: p => p, showToast: () => {}, openHome: () => {},
    menus: { close: () => {}, open: () => {}, on: (_name: string, handlers: { opened: () => void }) => { openMenu = handlers.opened; } } as never, openObject: async () => true })!;

  const first = switcher.refresh(true);
  attention("r1");
  await flush();
  assert.equal(asked, 1, "the read under way answers for both");
  openMenu();
  await flush();
  assert.equal(asked, 1, "opening the project menu shares the pending read with the page");
  answer(read("r1"));
  assert.equal((await first)?.mainline.revision, "r1", "and its answer is the one shown");
  await flush();
  assert.equal(asked, 1);
  attention("r2");
  await flush();
  assert.equal(asked, 2, "a change after that is read");
  answer(read("r2"));
  await flush();
});

test("closing a pending matter picker keeps its late results out of the next matter", async () => {
  resetEnv();
  const root = doc.createElement("div");
  root.dataset.sideItemContents = "";
  doc.body.append(root);
  const slow = Promise.withResolvers<unknown>(), writes: unknown[] = [], errors: unknown[] = [];
  const sources = (id: string) => ({ sources: [{ id: "notes", title: "Notes", state: "ready",
    page: { entries: [{ title: id, subject: { kind: "note", id } }] } }] });
  let first = true;
  requestHandler = async (url, init) => {
    if (url === "/api/side/files/sources?first_pages=1") {
      if (first) { first = false; return slow.promise; }
      return sources("Fresh");
    }
    writes.push({ url, body: init?.body });
    return {};
  };
  const contents = mountWorkItemContents({
    route: p => p, showToast: (message, error) => { if (error) errors.push(message); },
    openItem() {}, openBeside() {}, openObject: async () => true, refreshMainline: async () => {},
  })!;
  const dialog = "[data-mainline-pick-object-dialog]";
  const pending = contents.openPickObject("a", []);
  assert.ok(doc.querySelector(dialog)?.open);
  doc.querySelector("[data-pick-close]")!.click();
  await contents.openPickObject("b", []);
  slow.resolve(sources("Old"));
  await pending;
  assert.equal(doc.querySelectorAll(dialog).length, 1);
  assert.ok(doc.querySelector(dialog)?.textContent.includes("Fresh"));
  assert.ok(!doc.querySelector(dialog)?.textContent.includes("Old"));
  doc.querySelector("[data-pick-obj]")!.click();
  await flush();
  assert.deepEqual(writes, [{ url: "/api/mainline/holds/bind",
    body: { subject: { kind: "note", id: "Fresh" }, target: { kind: "work_item", id: "b" } } }]);
  assert.deepEqual(errors, []);
  assert.equal(doc.querySelector(dialog), null);
});

test("work-item contents keeps last good list on refresh failure and never fakes empty on initial failure", async () => {
  resetEnv();
  const root = doc.createElement("div");
  root.dataset.sideItemContents = "";
  doc.body.append(root);

  let mode: "fail" | "ok" = "fail";
  requestHandler = async () => {
    if (mode === "fail") throw makeError("contents offline", { callId: "call-ic-1" });
    return {
      entries: [{ state: "ok", origin: "held", kind_label: "Docs", title: "Roadmap", removable: false, subject: { kind: "doc", id: "d1" } }],
    };
  };

  mountWorkItemContents({
    route: (p) => p,
    showToast: () => {},
    openItem: () => {},
    openBeside: () => {},
    openObject: async () => true,
    refreshMainline: async () => {},
  });

  doc.dispatchEvent(new FakeEvent("molis-work:work-item-changed", { detail: { item_id: "i1", item_name: "Launch", items: [] } }));
  await flush();
  assert.equal(root.querySelector("[data-side-ic-empty]"), null, "initial failure must not render empty copy");
  assert.ok(root.querySelector("[data-ic-error]"));

  mode = "ok";
  root.querySelector("[data-ic-retry]")!.click();
  await flush();
  assert.ok(root.textContent.includes("Roadmap"));

  mode = "fail";
  doc.dispatchEvent(new FakeEvent("molis:side-shown", { detail: { tab: "item-contents", open: true } }));
  await flush();
  assert.ok(root.textContent.includes("Roadmap"), "refresh failure must preserve existing entries");
  assert.equal(root.querySelector("[data-side-ic-empty]"), null);
  assert.ok(root.querySelector("[data-ic-error]"));
});

test("matter preview isolates slow reads and errors by item, and only accepting a suggestion binds it", async () => {
  resetEnv();
  const { createMatterContents } = await import("../apps/workbench/src/browser/matters/related.js");
  const page = Object.assign(doc.createElement("main"), { clientWidth: 1100 });
  page.style["--side-panel-width"] = "209px";
  doc.body.append(page);
  const trigger = (id: string) => {
    const button = doc.createElement("button");
    button.setAttribute("data-mt-refs", id);
    page.append(button);
    return button;
  };
  const first = trigger("a"), second = trigger("b"), requests: { path: string; body: unknown }[] = [];
  const material = (id: string, title: string) => ({ subject: { kind: "note", id }, title, state: "ok", origin: "held", removable: true });
  let resolveFirst!: (response: unknown) => void;
  const pending = new Promise(resolve => { resolveFirst = resolve; });
  let offline = true;
  const contents = createMatterContents({
    view: {
      read: () => ({ mainline: { items: [] }, resolved: { a: { title: "Venue", state: "ok" }, b: { title: "Tickets", state: "ok" } } }),
      refresh: async () => null,
    },
    call: async (path: string, body: { item_id?: string }) => {
      requests.push({ path, body });
      if (!body.item_id) return {};
      if (body.item_id === "a") return pending;
      if (offline) throw new Error("offline");
      return {
        entries: [material("list", "Guest list"), { ...material("private", "Hidden title"), state: "denied" }],
        suggestions: [{ ...material("invite", "Invitation"), removable: false, reason: "updated" }],
      };
    },
    undoable() {},
  } as unknown as Parameters<typeof createMatterContents>[0]);
  contents.mount(page as unknown as HTMLElement);
  first.click(); second.click();
  await flush();
  const panel = page.querySelector("#mt-contents")!;
  assert.ok(panel.open && panel.hasAttribute("data-pinned"));
  assert.ok(panel.querySelector("[data-ref-retry]"));
  offline = false;
  panel.querySelector("[data-ref-retry]")!.click();
  await flush();
  resolveFirst({ entries: [material("stale", "Venue address")] });
  await flush();
  assert.equal(panel.querySelector("#mt-owner")?.textContent, "Tickets");
  assert.ok(panel.textContent.includes("Guest list") && panel.textContent.includes("Invitation"));
  assert.ok(!panel.textContent.includes("Hidden title") && !panel.textContent.includes("Venue address"));
  assert.ok(requests.every(one => one.path === "/api/mainline/items/contents/view"));
  panel.querySelector("[data-ref-link]")!.click();
  await flush();
  assert.deepEqual(requests.at(-1), { path: "/api/mainline/holds/bind", body: { subject: { kind: "note", id: "invite" }, target: { kind: "work_item", id: "b" } } });
  panel.querySelector("[data-ref-close]")!.click();
  assert.equal(panel.open, false);
  assert.equal(doc.activeElement, second);
  first.click(); contents.mount(null);
  await flush();
  assert.equal(panel.isConnected, false);
  assert.equal(panel.open, false);
});

test("project-position shows error with retry on failure and keeps last good rows on refresh failure", async () => {
  resetEnv();
  const root = doc.createElement("div");
  doc.body.append(root);

  let mode: "fail" | "ok" = "fail";
  const sampleDisplay = {
    groups: [{
      kind: "plugin",
      owner_plugin_id: "pages",
      items: [{
        owner_plugin_id: "pages",
        subject: { kind: "doc", id: "r1" },
        form: "row",
        actions: [],
      }],
    }],
    display: {
      owners: [{ plugin_id: "pages", name: "Pages" }],
      rows: [{
        owner: "pages",
        subject: { kind: "doc", id: "r1" },
        declaration: {
          version: 1,
          fields: [{ key: "title", role: "title", label: "Title" }],
          forms: { row: { fields: ["title"] } },
        },
        read: { state: "ok", values: { title: "Ship PR" } },
      }],
    },
  };
  const positions = createPositionViews({
    shown: () => true,
    navigationFrom: () => () => true,
    changed: () => {},
    receipt: () => {},
    words: async () => {},
  });
  const view = positions.mount(
    root as unknown as HTMLElement,
    async () => {
      if (mode === "fail") throw makeError("position read error", { callId: "call-pos-1" });
      return sampleDisplay as never;
    },
    { source: () => ({ id: "p1" }) },
  );

  await view.update();
  assert.ok(root.querySelector("[data-home-position-error]"), "initial error is shown instead of blank");
  assert.ok(root.textContent.includes("position read error"));

  mode = "ok";
  root.querySelector("[data-home-position-retry]")!.click();
  await flush();
  assert.equal(root.querySelector("[data-home-position-error]"), null);
  assert.ok(root.textContent.includes("Ship PR"));

  mode = "fail";
  await view.update();
  assert.ok(root.textContent.includes("Ship PR"), "refresh failure keeps previously painted rows");
  assert.ok(root.querySelector("[data-home-position-error]"));
});

/** A stream of messages in sight, and what the server says to each request about them. */
function discussionObjects(ids: string[], answer: (views: { message_id: string }[], signal: AbortSignal) => unknown, shown = () => true, drawing: (id: string | undefined) => void = () => {}) {
  const container = doc.createElement("div"), stream = doc.createElement("div");
  const rows = ids.map(id => {
    const row = doc.createElement("div"), body = doc.createElement("p");
    row.dataset.message = id; body.className = "mw-disc-msg-body"; row.append(body);
    return row;
  });
  stream.append(...rows); container.append(stream); doc.body.append(container);
  const asked: string[][] = [], cleared: FakeElement[] = [];
  const mounted = mountDiscussionObjects(container as unknown as HTMLElement,
    (async (_path: string, body: { views: { message_id: string }[] }, signal: AbortSignal) => { asked.push(body.views.map(view => view.message_id)); return answer(body.views, signal); }) as never,
    ((root: FakeElement) => ({ paint: (data: { groups: { items: unknown[] }[] }, index: number) => { drawing(root.parentElement?.dataset.message); root.textContent = `CHIP_OK ${data.groups[index]!.items.length}`; }, clear: () => { cleared.push(root); root.replaceChildren(); }, destroy: () => {}, expanded: () => false, suspend: () => {}, recovery: () => undefined, update: async () => {} })) as never,
    shown);
  mounted.bridge.update("r1", stream as unknown as HTMLElement, true);
  return { mounted, rows, stream, asked, cleared, said: () => container.querySelectorAll("[data-im-object-error]") };
}
const allRead = (views: unknown[]) => ({ groups: views.map(() => ({ state: "ok", items: [] })) });

test("project-position-discussion says once that objects were not read, above the messages, and keeps what was drawn before", async () => {
  resetEnv();
  let fails = true;
  const f = discussionObjects(["m1", "m2", "m3"], views => { if (fails) throw makeError("surfaces down", { callId: "call-disc-1" }); return allRead(views); });
  await flush();
  assert.equal(f.said().length, 1, "one word for all of them");
  assert.ok(f.said()[0]!.textContent.includes("surfaces down"));
  assert.ok(f.rows.every(row => !row.textContent.includes("surfaces down")), "nothing under a message that may bring nothing along");
  assert.equal(f.cleared.length, 0, "a failed read clears nothing");

  fails = false;
  f.said()[0]!.querySelector("[data-im-object-retry]")!.click();
  await flush();
  assert.ok(f.rows.every(row => row.textContent.includes("CHIP_OK")));
  assert.equal(f.said().length, 0);

  fails = true;
  f.mounted.invalidate();
  await flush();
  assert.ok(f.rows.every(row => row.textContent.includes("CHIP_OK")), "what was drawn stays when reading it again fails");
  assert.equal(f.said().length, 1);
  assert.equal(f.cleared.length, 0);
});

test("project-position-discussion a message whose objects were not read in time can be asked for again, and the others are not asked for twice", async () => {
  resetEnv();
  let late = ["m2"];
  const f = discussionObjects(["m1", "m2"], views => ({ groups: (views as { message_id: string }[]).map(({ message_id }) => ({ state: late.includes(message_id) ? "unreadable" : "ok", items: [] })) }));
  await flush();
  assert.equal(f.said().length, 1);
  late = [];
  f.said()[0]!.querySelector("[data-im-object-retry]")!.click();
  await flush();
  assert.equal(f.said().length, 0);
  assert.deepEqual(f.asked, [["m1", "m2"], ["m2"]]);
});

test("project-position-discussion an object that is always slow keeps the others from being read only once", async () => {
  resetEnv();
  const f = discussionObjects(["m1", "m2", "m3"], views => { const late = (views as { message_id: string }[]).some(({ message_id }) => message_id === "m2"); return { groups: views.map(() => late ? { state: "unreadable", items: [] } : { state: "ok", items: [1] }) }; });
  await flush();
  assert.ok(f.rows.every(row => !row.textContent.includes("CHIP_OK 1")));
  f.said()[0]!.querySelector("[data-im-object-retry]")!.click();
  await flush();
  assert.deepEqual(f.asked, [["m1", "m2", "m3"], ["m1"], ["m2"], ["m3"]]);
  assert.deepEqual(f.rows.map(row => row.textContent.includes("CHIP_OK 1")), [true, false, true]);
  assert.equal(f.said().length, 1);
});

test("project-position-discussion what was read in time is drawn, and stays when less is read the next time", async () => {
  resetEnv();
  let items = [1];
  const f = discussionObjects(["m1"], () => ({ groups: [{ state: "unreadable", items }] })), again = async () => { f.said()[0]!.querySelector("[data-im-object-retry]")!.click(); await flush(); };
  await flush();
  assert.ok(f.rows[0]!.textContent.includes("CHIP_OK 1"));
  items = []; await again();
  assert.ok(f.rows[0]!.textContent.includes("CHIP_OK 1"));
  items = [1, 2]; await again();
  assert.ok(f.rows[0]!.textContent.includes("CHIP_OK 2"));
});

test("project-position-discussion a card that cannot be drawn is said to be unread, can be asked for again, and keeps no other back", async () => {
  resetEnv();
  let broken = true;
  const f = discussionObjects(["m1", "m2", "m3"], allRead, () => true, id => { if (broken && id === "m2") throw new TypeError("not a card"); });
  const again = async () => { f.said()[0]!.querySelector("[data-im-object-retry]")!.click(); await flush(); }, drawn = () => f.rows.map(row => row.textContent.includes("CHIP_OK"));
  await flush();
  assert.equal(f.said().length, 1);
  await again();
  assert.deepEqual(drawn(), [true, false, true]);
  assert.equal(f.said().length, 1);
  broken = false;
  await again();
  assert.deepEqual(drawn(), [true, true, true]);
  assert.equal(f.said().length, 0);
});

test("project-position-discussion reading everything again takes the word about it away only once it was read", async () => {
  resetEnv();
  let fails = true;
  const f = discussionObjects(["m1"], views => { if (fails) throw makeError("surfaces down"); return allRead(views); });
  await flush();
  const [said] = f.said();
  f.mounted.invalidate();
  assert.equal(f.said()[0], said, "still there while it is read again");
  await flush();
  assert.equal(f.said()[0], said, "the same word is not said anew");
  fails = false;
  f.mounted.invalidate();
  await flush();
  assert.equal(f.said().length, 0);
});

test("project-position-discussion what is asked for before the page counts as shown is drawn once it does, and not asked for over and over while it does not", async () => {
  resetEnv();
  let shown = false;
  const f = discussionObjects(["m1"], views => { shown = f.asked.length > 1; return allRead(views); }, () => shown);
  await flush();
  assert.deepEqual(f.asked, [["m1"]]);
  assert.ok(!f.rows[0]!.textContent.includes("CHIP_OK"));
  f.mounted.bridge.update("r1", f.stream as unknown as HTMLElement, true);
  await flush();
  assert.deepEqual(f.asked, [["m1"], ["m1"]]);
  assert.ok(f.rows[0]!.textContent.includes("CHIP_OK"));
});

test("project-position-discussion scrolling takes back no request on its way and asks for nothing twice", async () => {
  resetEnv();
  const signals: AbortSignal[] = [], answers: (() => void)[] = [];
  const f = discussionObjects(["m1"], (views, signal) => { signals.push(signal); return new Promise(resolve => answers.push(() => resolve(allRead(views)))); });
  await flush();
  for (let turn = 0; turn < 3; turn++) { f.mounted.bridge.update("r1", f.stream as unknown as HTMLElement, true); await flush(); }
  assert.deepEqual(f.asked, [["m1"]]);
  assert.equal(signals[0]!.aborted, false);
  answers[0]!();
  await flush();
  assert.ok(f.rows[0]!.textContent.includes("CHIP_OK"));
  assert.deepEqual(f.asked, [["m1"]]);
  // What changed meanwhile is another matter: the answer on its way is about what was there before.
  f.mounted.invalidate();
  await flush();
  f.mounted.invalidate();
  await flush();
  assert.equal(signals[1]!.aborted, true);
  assert.deepEqual(f.asked, [["m1"], ["m1"], ["m1"]]);
});

async function projectRoleRoster(t: import("node:test").TestContext, initial: "active" | "absent") {
  const { noop } = mockMatterDom(t);
  const { renderCharacters } = await import("../apps/workbench/src/characters/ui.js");
  doc.body.innerHTML = renderCharacters({ route_prefix: "/projects/p", scope: "project", primitives: { escape: sdkUi.escapeHtml } });
  const api = "/projects/p/api/platform/characters";
  const original = { ref: { kind: "personal", character_id: "orig" }, title: "Reader", state: "active",
    use: { projects: 0, changed: 0 }, availability: { available: true }, origin: null, host_tools: null };
  let state: string = initial;
  let offline = false;
  const writes: Array<{ url: string; body: unknown }> = [];
  const reads: string[] = [];
  requestHandler = async (url, init) => {
    if (url === api + "/actions") return { actions: [] };
    if (url.endsWith("/api/skills/list")) return { skills: [] };
    const role = { layer: "project", state, current: { kind: "project", member_id: "new-id", original: original.ref },
      sections: { work_style: { mode: "follow" }, capabilities: { mode: "follow" } } };
    if (url === api + "/roles") {
      reads.push(url);
      if (offline) throw new Error("Offline");
      return { originals: [original], members: ["active", "disabled"].includes(state)
        ? [{ title: original.title, role, availability: { available: state === "active" } }] : [],
        plugin_roles: [], defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" } };
    }
    writes.push({ url, body: structuredClone(init?.body) });
    if (url === api + "/members") state = "active";
    else if (url === api + "/members/new-id/state") state = (init?.body as { state: string }).state;
    else throw new Error("Unexpected request " + url);
    return { role: { ...role, state } };
  };
  const { mountCharacters } = browserModule("characters/client", {
    document: doc, window: { addEventListener: noop, dispatchEvent: noop }, Element: FakeElement, HTMLElement: FakeElement, CSS, crypto, AbortController,
    structuredClone, requestAnimationFrame, sessionStorage, matchMedia, getComputedStyle, HTMLInputElement, CustomEvent,
    setTimeout, clearTimeout, t: sdkUi.t, format: sdkUi.format, molisWorkRequest: molisWorkRequestMock,
  });
  mountCharacters();
  await flush();
  const click = async (selector: string) => {
    const button = doc.querySelector(selector);
    assert.ok(button, "missing control " + selector);
    assert.equal(button.disabled, false);
    button.click();
    await flush();
  };
  const act = (action: string) => click("[data-roles-act=" + action + "]");
  const notice = doc.querySelector("[data-character-notice]")!;
  const body = doc.querySelector("[data-character-body]")!;
  return { notice, body, writes, reads, act, click, state: () => state, offline: (value: boolean) => { offline = value; },
    retry: () => click("[data-character-body] button"), undo: () => click("[data-roles-undo]") };
}

test("A disabled role keeps its undo on a failed roster refresh and reloads without another write", async t => {
  const ui = await projectRoleRoster(t, "active");
  await ui.act("more");
  await ui.act("stop");
  assert.equal(ui.writes.length, 0);
  ui.offline(true);
  await ui.act("stop-do");
  assert.equal(ui.state(), "disabled");
  assert.ok(ui.notice.textContent.includes("Disabled “Reader”"));
  assert.equal(ui.body.querySelector("[data-roles-act=more]"), null);
  await ui.retry();
  assert.equal(ui.reads.length, 3);
  assert.equal(ui.writes.length, 1);
  ui.offline(false);
  await ui.retry();
  assert.ok(ui.body.querySelector("[data-roles-act=member-on]"));
  await ui.undo();
  assert.deepEqual(ui.writes.map(r => r.body), [{ state: "disabled" }, { state: "active" }]);
  assert.equal(ui.state(), "active");
  assert.equal(ui.body.querySelector("[data-roles-act=member-on]"), null);
});

test("Undo can remove the exact role just added before a successful roster refresh", async t => {
  const ui = await projectRoleRoster(t, "absent");
  await ui.act("add");
  ui.offline(true);
  await ui.act("member-add");
  assert.equal(ui.state(), "active");
  assert.ok(ui.notice.textContent.includes("Added “Reader”"));
  await ui.undo();
  assert.equal(ui.state(), "removed");
  assert.deepEqual(ui.writes, [
    { url: "/projects/p/api/platform/characters/members", body: { character_id: "orig" } },
    { url: "/projects/p/api/platform/characters/members/new-id/state", body: { state: "removed" } },
  ]);
  assert.equal(ui.notice.querySelector("[data-roles-undo]"), null);
  ui.offline(false);
  await ui.retry();
  assert.equal(ui.writes.length, 2);
  assert.equal(ui.body.querySelector("[data-roles-act=more]"), null);
  assert.ok(ui.body.querySelector("[data-roles-act=add]"));
});

test("Undo restores a removed role once even when neither updated roster can load", async t => {
  const ui = await projectRoleRoster(t, "active");
  await ui.act("more");
  ui.offline(true);
  await ui.act("member-remove");
  assert.equal(ui.state(), "removed");
  await ui.undo();
  assert.equal(ui.state(), "active");
  assert.ok(ui.notice.textContent.includes("Restored “Reader” to this project"));
  assert.equal(ui.notice.querySelector("[data-roles-undo]"), null);
  ui.offline(false);
  await ui.retry();
  assert.deepEqual(ui.writes.map(r => r.body), [{ state: "removed" }, { state: "active", restore: true }]);
  assert.ok(ui.body.querySelector("[data-roles-act=more]"));
});

const personalReview = { source: { kind: "plugin", plugin_id: "39118601-276f-43fe-84ee-2dbb379fd92b" }, skill_id: "review" };
const projectReview = { source: { kind: "plugin", plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4" }, skill_id: "review" };
const roleSkills = (project: boolean) => ({
  skills: [
    { ref: personalReview, name: "Review", pack: { title: "Shared", scope: "home" }, state: project ? "off" : "auto",
      settings_revision: 1, description: "Check a draft", availability: { available: true } },
    ...(project ? [{ ref: projectReview, name: "Review", pack: { title: "Team", scope: "project" }, state: "auto",
      settings_revision: 1, description: "Read a handover", availability: { available: true } }] : []),
  ],
});

async function roleSkillPage(t: import("node:test").TestContext, existing: typeof projectReview[] = [], original: typeof projectReview[] = []) {
  const ui = await projectRoleRoster(t, "active");
  const previous = requestHandler, read: string[] = [], puts: unknown[] = [];
  const get = (selector: string) => {
    const node = doc.querySelector(selector);
    assert.ok(node, selector);
    return node;
  };
  let memberSkills = existing;
  let list = async (project: boolean) => roleSkills(project);
  requestHandler = async (url, init) => {
    if (url.endsWith("/api/skills/list")) {
      read.push(url);
      return list(url === "/projects/p/api/skills/list");
    }
    if (url.endsWith("/roles/content")) {
      const { role } = init!.body as { role: { kind: string } };
      return { title: "Reader", instructions: "Carefully", host_tools: null, skills: role.kind === "project" ? memberSkills : original };
    }
    if (url === "/projects/p/api/platform/characters/members/new-id" && init?.method === "PUT") {
      puts.push(structuredClone(init.body));
      const { capabilities } = init.body as { capabilities?: { skills: typeof projectReview[] } };
      if (capabilities) memberSkills = capabilities.skills;
      return {};
    }
    if (url.endsWith("/originals")) {
      ui.writes.push({ url, body: structuredClone(init?.body) });
      return { character: { character_id: "created" } };
    }
    return previous(url, init);
  };
  const checks = () => get("[data-character-skills-list]").querySelectorAll("input");
  const toggle = (index: number) => {
    const box = checks()[index]!;
    assert.ok(box);
    assert.equal(box.disabled, false);
    box.checked = !box.checked;
    assert.ok("onchange" in box && typeof box.onchange === "function");
    box.onchange();
  };
  const fill = (field: string, value: string) => {
    const node = get("[data-character-" + field + "]");
    node.value = value;
    node.dispatchEvent(new FakeEvent("input"));
  };
  const open = async () => { await ui.act("open"); await ui.click("[data-roles-drawer=skills]"); };
  const save = () => ui.click("[data-roles-drawer=save]");
  const where = (target: string) => ui.click("[data-roles-where=" + target + "]");
  return { ...ui, get, list: (readList: typeof list) => { list = readList; }, checks, toggle, fill, open, save, where, read, puts };
}

test("Role skills use the member's project and keep its selections when the person changes where to save", async t => {
  const page = await roleSkillPage(t);
  await page.open();
  assert.deepEqual(page.read, ["/projects/p/api/skills/list"]);
  const rows = page.get("[data-character-skills-list]").querySelectorAll("label");
  assert.equal(rows.length, 2);
  assert.ok(rows[0]!.textContent.includes("Turned off in Skill settings"));
  assert.ok(rows[1]!.textContent.includes("Read a handover"));
  page.toggle(1);
  await page.where("mine");
  assert.ok(page.get("[data-character-drawer-foot]").textContent.includes("Team"));
  assert.equal(page.get("[data-roles-drawer=save]").disabled, true);
  page.get("[data-character-skill-search]").dispatchEvent(Object.assign(new FakeEvent("keydown"), { ctrlKey: true, key: "Enter" }));
  await flush();
  assert.deepEqual(page.puts, []);
  assert.deepEqual(page.checks().map(input => input.checked), [false, true]);
  await page.where("project");
  await page.save();
  assert.deepEqual(page.puts, [{ capabilities: { host_tools: null, action_tools: null, skills: [projectReview] } }]);
  assert.deepEqual(page.checks().map(input => input.checked), [false, true]);
});

test("Role skills distinguish a personal source with the same name and ID from a project pack", async t => {
  const page = await roleSkillPage(t);
  await page.open();
  page.toggle(0);
  page.toggle(1);
  await page.where("mine");
  assert.equal(page.get("[data-roles-drawer=save]").disabled, true);
  page.toggle(1);
  await page.save();
  assert.deepEqual(page.puts, [{ original: { capabilities: { host_tools: null, action_tools: null, skills: [personalReview] } }, follow: ["capabilities"] }]);
});

test("Role skills keep existing selections through a failed check and a retry without blocking edits to instructions", async t => {
  const page = await roleSkillPage(t, [projectReview]);
  page.list(async () => { throw new Error("Offline"); });
  await page.open();
  assert.equal(page.checks()[0]!.checked, true);
  assert.ok(!page.get("[data-character-skills-list]").textContent.includes("no longer in the library"));
  await page.click("[data-roles-drawer=back]");
  page.fill("instructions", "Look carefully");
  await page.where("mine");
  await page.save();
  assert.deepEqual(page.puts, [{ original: { work_style: { instructions: "Look carefully" } }, follow: ["work_style"] }]);
  const inherit = page.get("[data-character-inherit]");
  inherit.checked = false;
  inherit.dispatchEvent(new FakeEvent("change"));
  page.fill("tools", "search");
  await page.where("mine");
  assert.equal(page.get("[data-roles-drawer=save]").disabled, true);
  assert.ok(!page.get("[data-character-drawer-foot]").textContent.includes("Team"));
  await page.click("[data-roles-drawer=skills]");
  page.list(async project => roleSkills(project));
  await page.click("[data-character-skills-status] button");
  assert.deepEqual(page.checks().map(input => input.checked), [false, true]);
  assert.ok(page.get("[data-character-drawer-foot]").textContent.includes("Team"));
  assert.equal(page.get("[data-character-tools]").value, "search");
  await page.where("project");
  await page.save();
  assert.deepEqual(page.puts[1], { capabilities: { host_tools: ["search"], action_tools: null, skills: [projectReview] } });
});

test("Role skills for a new personal original ignore a late project directory", async t => {
  const page = await roleSkillPage(t);
  const pending = Promise.withResolvers<ReturnType<typeof roleSkills>>();
  page.list(async project => project ? pending.promise : roleSkills(false));
  await page.open();
  await page.click("[data-roles-drawer=back]");
  await page.click("[data-roles-drawer=back]");
  await page.act("add");
  await page.click('[data-roles-act=open][data-roles-arg=new]');
  await page.click("[data-roles-drawer=skills]");
  assert.deepEqual(page.read, ["/projects/p/api/skills/list", "/api/skills/list"]);
  page.toggle(0);
  pending.resolve(roleSkills(true));
  await flush();
  assert.deepEqual(page.checks().map(input => input.checked), [true]);
  assert.ok(page.get("[data-character-skills-list]").textContent.includes("Check a draft"));
  await page.click("[data-roles-drawer=back]");
  page.fill("title", "Note reader");
  await page.save();
  assert.deepEqual(page.writes, [
    { url: "/projects/p/api/platform/characters/originals", body: { title: "Note reader", instructions: "", host_tools: null, action_tools: null, skills: [personalReview] } },
    { url: "/projects/p/api/platform/characters/members", body: { character_id: "created" } },
  ]);
});

for (const present of [false, true]) test("Role skills missing from this project require verification only when new to the original " + present, async t => {
  const missing = { ...projectReview, source: { kind: "plugin", plugin_id: "494ae48b-ae33-4c41-92a5-519d6251f06e" } };
  const page = await roleSkillPage(t, [missing], present ? [missing] : []);
  await page.open();
  page.toggle(0);
  await page.where("mine");
  assert.deepEqual(page.checks().map(input => input.checked), [true, false, true]);
  assert.equal(page.get("[data-roles-drawer=save]").disabled, !present);
  if (!present) {
    const feedback = page.get("[data-character-drawer-foot]").textContent;
    assert.ok(!feedback.includes("Team"));
    assert.ok(feedback.includes("verify"));
    page.toggle(2);
  }
  await page.save();
  assert.deepEqual(page.puts, [{ original: { capabilities: { host_tools: null, action_tools: null, skills: present ? [missing, personalReview] : [personalReview] } }, follow: ["capabilities"] }]);
});

test("Role skills leave no changes after cancelling a draft with a project-only selection", async t => {
  const page = await roleSkillPage(t);
  await page.open();
  page.toggle(1);
  await page.where("mine");
  await page.click("[data-roles-drawer=back]");
  await page.click("[data-roles-drawer=back]");
  await page.click("[data-roles-drawer=ask-keep]");
  assert.deepEqual(page.checks().map(input => input.checked), [false, true]);
  await page.click("[data-roles-drawer=back]");
  await page.click("[data-roles-drawer=ask-drop]");
  await page.open();
  assert.deepEqual(page.checks().map(input => input.checked), [false, false]);
  assert.deepEqual([...page.puts, ...page.writes], []);
});

async function inlineKitPrompt(t: import("node:test").TestContext) {
  const { provide } = mockMatterDom(t);
  const { renderKitSettings } = await import("../apps/workbench/src/settings-capability-tabs.js");
  doc.body.innerHTML = renderKitSettings({ projectId: "p" });
  const root = doc.querySelector("[data-kit-settings]")!;
  const common = { source: { kind: "runtime" }, pack: "system:builtin", where: [], availability: { available: true }, usage: { kind: "none" }, scope: "home", description: "Sample" };
  const prompt = (key: string) => ({ ...common, kind: "prompt", name: "Message " + key, key, ref: { owner_id: "builtin", prompt_id: key }, prompt: { edited: false, use: "agent", roles: [] } });
  const entries = [{ ...common, kind: "role", name: "Demo", key: "role", ref: { kind: "assistant" }, role: { host_tools: [] } }, prompt("a"), prompt("b")];
  const packs = [{ pack_id: common.pack, kind: "builtin", name: "Methods", state: { kind: "active" }, description: "Examples",
    roles: [{ role: "role", prompts: ["a", "b"] }], skills: [], tools: [], mcp: [], export: { package: false, prompt_overrides: true, references: true } }];
  const catalog = { packs, entries, issues: [] };
  const response = (key: string, body?: string) => ({ prompt: { key: "builtin/" + key, title: key, body: body ?? "Default " + key, effective: body ? "user" : "default" } });
  const writes: Array<{ path: string; body: unknown; pending: PromiseWithResolvers<unknown> }> = [];
  const lists: PromiseWithResolvers<unknown>[] = [];
  const opened: string[] = [];
  requestHandler = async (path, init) => {
    if (path === "/projects/p/api/kit/list") {
      if (!writes.length) return catalog;
      const pending = Promise.withResolvers<unknown>();
      lists.push(pending);
      return pending.promise;
    }
    if (!init?.body) {
      opened.push(path);
      return response(path.endsWith("%2Fa") ? "a" : "b");
    }
    const pending = Promise.withResolvers<unknown>();
    writes.push({ path, body: structuredClone(init.body), pending });
    return pending.promise;
  };
  provide(FakeElement.prototype, {
    getClientRects: () => [],
    replaceWith(this: FakeElement, node: FakeElement) { this.parentElement!.insertBefore(node, this); this.remove(); },
  });
  const { mountKit } = browserModule("kit/page", {
    document: doc, URL, location: { href: "http://example.invalid/" }, Element: FakeElement, HTMLElement: FakeElement, CSS, crypto, AbortController,
    setTimeout, clearTimeout, t: sdkUi.t, format: sdkUi.format, molisWorkRequest: molisWorkRequestMock,
  });
  mountKit(root);
  await flush();
  const get = (selector: string) => {
    const node = root.querySelector(selector);
    assert.ok(node, selector);
    return node;
  };
  const click = async (selector: string) => {
    const button = get(selector);
    assert.equal(button.disabled, false);
    button.click();
    await flush();
  };
  const field = () => get(".kit-prompt-form textarea");
  const type = (value: string) => {
    const area = field();
    area.focus();
    area.value = value;
    Object.assign(area, { selectionStart: 1, selectionEnd: 3 });
    area.dispatchEvent(new FakeEvent("input"));
  };
  const expectText = (value: string) => {
    const area = field();
    assert.equal(area.value, value);
    assert.equal(doc.activeElement, area);
    assert.equal(Reflect.get(area, "selectionStart"), 1);
    assert.equal(Reflect.get(area, "selectionEnd"), 3);
  };
  const open = (key: string) => click("[data-kit-act=item][data-kit-v=" + key + "]");
  const save = () => click(".kit-prompt-form .mw-btn--primary");
  const undo = () => click("[data-kit-prompt-undo]");
  await open("a");
  assert.equal(field().value, "Default a");
  return { get, field, type, expectText, click, open, writes, lists, opened, save, undo, response, catalog };
}

test("Inline kit prompt keeps edits and selection across the save reply and the later catalog refresh", async t => {
  const ui = await inlineKitPrompt(t);
  ui.type("First");
  await ui.save();
  assert.equal(ui.writes[0]!.path, "/api/agent-definitions/prompt?key=builtin%2Fa");
  assert.deepEqual(ui.writes[0]!.body, { body: "First" });
  ui.type("First  and second");
  ui.writes[0]!.pending.resolve(ui.response("a", "First"));
  await flush();
  ui.expectText("First  and second");
  ui.type("First  and second\n\nThird");
  ui.lists[0]!.resolve(ui.catalog);
  await flush();
  ui.expectText("First  and second\n\nThird");
  await ui.save();
  assert.deepEqual(ui.writes[1]!.body, { body: "First  and second\n\nThird" });
  ui.writes[1]!.pending.resolve(ui.response("a", "First  and second\n\nThird"));
  await flush();
  await ui.undo();
  assert.deepEqual(ui.writes[2]!.body, { body: "First" });
  ui.type("New  after undo");
  ui.writes[2]!.pending.resolve(ui.response("a", "First"));
  await flush();
  ui.expectText("New  after undo");
  ui.lists[2]!.resolve(ui.catalog);
  ui.lists[1]!.resolve(ui.catalog);
  await flush();
  ui.expectText("New  after undo");
  assert.equal(ui.opened.length, 1);
});

for (const afterWrite of [false, true]) test("Inline kit prompt leaves another prompt alone after switching during " + (afterWrite ? "refresh" : "save"), async t => {
  const ui = await inlineKitPrompt(t);
  ui.type("First");
  await ui.save();
  if (afterWrite) { ui.writes[0]!.pending.resolve(ui.response("a", "First")); await flush(); }
  await ui.click("[data-kit-act=up]");
  await ui.open("b");
  ui.type("Second  only");
  if (!afterWrite) { ui.writes[0]!.pending.resolve(ui.response("a", "First")); await flush(); }
  ui.lists[0]?.resolve(ui.catalog);
  await flush();
  ui.expectText("Second  only");
  assert.equal(ui.opened.length, 2);
  await ui.save();
  assert.equal(ui.writes[1]!.path, "/api/agent-definitions/prompt?key=builtin%2Fb");
  assert.deepEqual(ui.writes[1]!.body, { body: "Second  only" });
});

test("Inline kit prompt keeps a successful save and its undo when reloading the catalog fails", async t => {
  const ui = await inlineKitPrompt(t);
  ui.type("First");
  await ui.save();
  ui.writes[0]!.pending.resolve(ui.response("a", "First"));
  await flush();
  ui.type("Second");
  ui.lists[0]!.reject(new Error("Offline"));
  await flush();
  ui.expectText("Second");
  const retry = shownCalls.at(-1)?.steps?.retry;
  assert.equal(typeof retry, "function");
  if (typeof retry === "function") retry();
  await flush();
  assert.equal(ui.writes.length, 1);
  ui.lists[1]!.resolve(ui.catalog);
  await flush();
  ui.expectText("Second");
  await ui.undo();
  assert.equal(ui.writes[1]!.path, "/api/agent-definitions/prompt/reset?key=builtin%2Fa");
  ui.writes[1]!.pending.resolve(ui.response("a"));
  await flush();
  assert.equal(ui.field().value, "Default a");
});

test("Inline kit prompt serializes restore and save, preserves later typing on rejection and retries only by request", async t => {
  const ui = await inlineKitPrompt(t);
  ui.type("Prior");
  await ui.save();
  ui.writes[0]!.pending.resolve(ui.response("a", "Prior"));
  await flush();
  ui.lists[0]!.resolve(ui.catalog);
  await flush();
  await ui.click(".kit-prompt-form .mw-btn--ghost");
  assert.equal(ui.writes[1]!.path, "/api/agent-definitions/prompt/reset?key=builtin%2Fa");
  assert.equal(ui.get(".kit-prompt-form .mw-btn--primary").disabled, true);
  ui.type("Typing during restore");
  ui.writes[1]!.pending.resolve(ui.response("a"));
  await flush();
  ui.expectText("Typing during restore");
  ui.lists[1]!.resolve(ui.catalog);
  await flush();
  await ui.save();
  assert.deepEqual(ui.writes[2]!.body, { body: "Typing during restore" });
  ui.type("After  save");
  ui.writes[2]!.pending.reject(new Error("Offline"));
  await flush();
  assert.equal(ui.get(".kit-prompt-form [role=alert]").hidden, false);
  ui.expectText("After  save");
  assert.equal(ui.writes.length, 3);
  await ui.save();
  assert.deepEqual(ui.writes[3]!.body, { body: "After  save" });
  const other = ui.get("[data-kit-search]");
  other.focus();
  ui.writes[3]!.pending.resolve(ui.response("a", "After  save"));
  await flush();
  ui.lists[2]!.resolve(ui.catalog);
  await flush();
  assert.equal(doc.activeElement, other);
});

async function skillPickPanel(t: import("node:test").TestContext, project: string, current: "local" | "inherited" | "default") {
  mockMatterDom(t);
  const { mountSkillPicks } = await import("../apps/workbench/src/browser/skill-picks.js");
  const ref = { ...personalReview, install_id: "shared" };
  const entry = { ref, name: "Review", description: "Check a draft", pack: { title: "Notes", scope: "home" },
    state: "auto", availability: { available: true },
    ...(current === "local" ? { local_state: "auto" } : {}),
    ...(current === "default" ? {} : { enabled: { scope: current === "local" ? "project" : "home" } }) };
  const writes: Array<{ path: string; body: unknown }> = [];
  const cards: Array<{ title: string; detail: unknown; undo?: () => void }> = [];
  requestHandler = async (path, init) => {
    if (path === "/projects/" + project + "/api/skills/list") return { skills: [entry,
      { ...entry, name: "Compare", state: "manual", ref: { ...ref, skill_id: "compare" } },
      { ...entry, name: "Draft", state: "off", ref: { ...ref, skill_id: "draft" } }] };
    writes.push({ path, body: structuredClone(init?.body) });
    return { ...entry, state: (init?.body as { state: string }).state, enabled: undefined };
  };
  mountSkillPicks({ project, card: (title, detail, actions) => { cards.push({ title, detail, undo: actions[0]?.run }); } });
  doc.dispatchEvent(new FakeEvent("molis:skill-pick-open", { detail: {
    reply: "assistant:round", consumer: "assistant", picks: [{ ref, name: entry.name, picked: "auto" }], index: 0, box: { x: 0, y: 0, width: 0, height: 0 },
  } }));
  await flush();
  const pop = doc.querySelector("[data-skill-why]")!;
  const click = async (label: string) => {
    const button = pop.querySelectorAll("[data-skill-why-action]").find(item => item.textContent.includes(label));
    assert.ok(button, label);
    button.click();
    await flush();
  };
  return { pop, click, writes, cards };
}

for (const prior of ["inherited", "default", "local"] as const) test("Skill picks change just the current project and undo the " + prior + " choice", async t => {
  const page = await skillPickPanel(t, "p", prior);
  await page.click("Turn off");
  const request = (state: string) => ({ path: "/projects/p/api/skills/set", body: { scope: "project", install_id: "shared", skill_id: "review", state } });
  assert.deepEqual(page.writes, [request("off")]);
  page.cards[0]!.undo!();
  await flush();
  assert.deepEqual(page.writes, [request("off"), request(prior === "local" ? "auto" : "inherit")]);
  assert.equal(page.cards[1]!.undo, undefined);
  assert.ok(page.pop.textContent.includes("this project"));
});

test("Skill picks in personal space keep the global choice for every other project", async t => {
  const page = await skillPickPanel(t, "personal", "inherited");
  await page.click("Set to manual only");
  assert.deepEqual(page.writes, [{ path: "/projects/personal/api/skills/set",
    body: { scope: "project", install_id: "shared", skill_id: "review", state: "manual" } }]);
  assert.ok(page.pop.textContent.includes("personal space"));
});

for (const swap of [true, false]) test("Skill picks redo just this turn without changing settings, swap " + swap, async t => {
  const page = await skillPickPanel(t, "p", "inherited");
  const turns: unknown[] = [];
  doc.addEventListener("molis:skill-redo", event => { turns.push(event.detail); });
  if (swap) {
    await page.click("Redo with another Skill");
    assert.ok(!page.pop.textContent.includes("Draft"));
    await page.click("Compare");
  } else await page.click("Redo without Skills");
  assert.deepEqual(turns, [{ reply: "assistant:round", named: swap ?
    [{ ref: { ...personalReview, install_id: "shared", skill_id: "compare" }, name: "Compare" }] : [] }]);
  assert.deepEqual(page.writes, []);
});

async function linkedSkillDirectory(t: import("node:test").TestContext, project = "p", issue?: string) {
  const { provide } = mockMatterDom(t);
  const { renderKitSettings } = await import("../apps/workbench/src/settings-capability-tabs.js");
  const origin = "http://localhost";
  const base = "/projects/" + project;
  const kit = base + "/settings/kit";
  const address = kit + "?install=shared&skill=review";
  const receipts: string[] = [], pages: string[] = [], selected: unknown[] = [];
  const here = { origin, href: origin + base, pathname: base, search: "", hash: "", assign: (url: string) => assert.fail(url) };
  provide(globalThis, { location: here });
  provide(FakeElement.prototype, {
    getClientRects: () => [],
    replaceWith(this: FakeElement, node: FakeElement) { this.parentElement!.insertBefore(node, this); this.remove(); },
  });
  doc.body.innerHTML = '<section data-directory-panel="project-settings"><nav data-settings-directory-nav><button data-settings-section="kit">AI kit</button></nav></section>' +
    '<main data-work-surface="project-settings"><section data-settings-panel="general"></section></main>';
  const common = { where: [], availability: { available: true }, usage: { kind: "none" }, scope: "home", description: "Sample" };
  const ref = { ...personalReview, install_id: "shared" }, plugin_id = ref.source.plugin_id;
  const source = { kind: "plugin", title: "Notes", install_id: ref.install_id, plugin_id, publisher_label: "Tests" };
  const builtin = { kind: "system", title: "System", module: "team" };
  const hostRef = { source: { kind: "plugin", plugin_id: "team" }, skill_id: "review", install_id: "host:team" };
  const skill = (ref: typeof hostRef) => ({ ref, name: "Review", description: "Read", pack: { title: "Notes", plugin_id: ref.source.plugin_id, scope: "home" },
    state: "auto", availability: { available: true }, applies_to: "both", tools: [], resources: [] });
  const shared = { ...common, source, key: "review", pack: "plugin:shared", kind: "skill", name: "Review", skill: skill(ref) };
  const duplicate = issue === "ambiguous";
  if (issue === "scope") shared.scope = "project";
  if (issue === "source") shared.skill.pack.plugin_id = "other";
  const entries = [
    { ...common, source: builtin, pack: "system:builtin", kind: "role", name: "Assistant", key: "role", ref: { kind: "assistant" }, role: { host_tools: [] } },
    { ...common, source: builtin, pack: "system:builtin", kind: "prompt", name: "Instructions", key: "instructions", ref: { owner_id: "builtin", prompt_id: "instructions" }, prompt: { edited: false, use: "agent", roles: [] } },
    { ...shared, source: builtin, pack: "system:builtin", key: "builtin", skill: skill(hostRef) },
    shared, ...(duplicate ? [{ ...shared, key: "again" }] : []),
  ];
  const pack = { state: { kind: "active" }, description: "Methods", tools: [], mcp: [], export: { package: false, prompt_overrides: true, references: true } };
  const packs = [
    { ...pack, pack_id: "system:builtin", kind: "builtin", name: "Built in", skills: ["builtin"], roles: [{ role: "role", prompts: ["instructions"] }] },
    { ...pack, pack_id: shared.pack, kind: "plugin", name: "Notes", skills: duplicate ? ["review", "again"] : ["review"], roles: [], source },
  ];
  const save = Promise.withResolvers<unknown>();
  const settings: unknown[] = [];
  let fail = false, reads = 0;
  const realm = {
    document: doc, HTMLElement: FakeElement, Element: FakeElement, CustomEvent: FakeEvent, navigator: { platform: "" }, location: here,
    window, CSS, URL, URLSearchParams, crypto, AbortController, queueMicrotask, setTimeout, clearTimeout, requestAnimationFrame,
    t: sdkUi.t, format: sdkUi.format, matchMedia: () => ({ matches: true }), sessionStorage, molisWorkLoadKit: async () => {},
    DOMParser: class {
      parseFromString(html: string) {
        const temp = doc.createElement("div");
        temp.innerHTML = html;
        return temp;
      }
    },
    molisWorkRequest: Object.assign(async (path: string, init: { body?: unknown }) => {
      if (path.startsWith(kit + "?")) {
        pages.push(path);
        return renderKitSettings({ projectId: project });
      }
      if (path === base + "/api/kit/list") {
        reads++;
        if (fail) { fail = false; throw new Error("offline"); }
        if (issue === "undo" && reads > 1) shared.skill.state = "off";
        return structuredClone({ entries, packs, issues: [] });
      }
      if (path === base + "/api/skills/set") {
        settings.push(structuredClone(init?.body));
        const { state } = init.body as { state: string };
        if (state === "inherit") return save.promise;
        return { ...shared.skill, state, local_state: state };
      }
      if (path === "/api/agent-definitions/prompt?key=builtin%2Finstructions") return init?.body ? save.promise :
        { prompt: { key: "builtin/instructions", title: "Instructions", body: "Original", effective: "default" } };
      throw new Error(path);
    }, { show: (target: FakeElement, e: Error) => { target.textContent = e.message; } }),
    molisSkillUI: { detail: (box: FakeElement, value: { ref: unknown }, scope: string) => {
      selected.push({ ref: value.ref, project: scope });
      box.append(doc.createTextNode("Showing Review"));
    } },
  };
  if (issue === "undo") Object.assign(realm, { molisSkillUI: browserModule("settings/skills", realm) });
  browserModule("settings/reread", realm);
  browserModule("kit/entry", realm);
  const directory = browserModule("shell/settings-directory", realm).createSettingsDirectory({ projectId: project,
    noteCover: (_kind: string, place: string) => receipts.push(place) });
  const open = async (href = address) => {
    const event = new FakeEvent("molis-work:open-settings-path", { detail: { href } });
    doc.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    await flush();
  };
  const root = () => doc.querySelector("[data-kit-settings]")!;
  return { open, directory, root, selected, receipts, pages, ref, hostRef, kit, address, save, settings, reads: () => reads,
    fail: () => { fail = true; } };
}

test("Project kit links leave an unfinished Skill in its original panel until the person finishes editing", async t => {
  const ui = await linkedSkillDirectory(t);
  await ui.open();
  const original = ui.root();
  const heading = original.querySelector("h1")!.textContent;
  original.querySelector("[data-kit-act=skill-new]")!.click();
  await flush();
  const field = original.querySelector("[data-au-field=intent]")!;
  field.value = "Two  spaces\nand another line";
  field.dispatchEvent(new FakeEvent("input"));
  await ui.directory.loadProjectSection("general");
  await ui.open(ui.kit + "?install=host%3Ateam&skill=review");
  assert.equal(ui.pages.length, 1);
  assert.equal(ui.root(), original);
  assert.equal(ui.root().querySelector("h1")!.textContent, heading);
  assert.equal(doc.querySelector("[data-settings-section=kit]")!.getAttribute("aria-current"), "page");
  assert.equal(ui.root().dataset.settingsSource, ui.address);
  assert.equal(ui.receipts.at(-1), "kit " + ui.address);
  assert.equal(ui.root().querySelector("[data-au-field=intent]")!.value, "Two  spaces\nand another line");
  assert.equal(ui.root().querySelector("[data-kit-kept]")!.textContent, "Your edits are still here. Finish editing before opening the link.");
  await ui.open(ui.kit);
  assert.equal(ui.pages.length, 1);
  assert.equal(ui.receipts.at(-1), "kit " + ui.address);
  assert.equal(ui.root().querySelectorAll("[data-kit-kept]").length, 1);
  field.value = "";
  field.dispatchEvent(new FakeEvent("input"));
  await ui.open(ui.kit + "?install=host%3Ateam&skill=review");
  assert.equal(ui.pages.length, 2);
  assert.equal(ui.root().dataset.settingsSource, ui.kit + "?install=host%3Ateam&skill=review");
});

test("Project kit links preserve an unsaved prompt, its pending save and later typing", async t => {
  const ui = await linkedSkillDirectory(t);
  await ui.open(ui.kit);
  ui.root().querySelector("[data-kit-act=item][data-kit-v=instructions]")!.click();
  await flush();
  const area = ui.root().querySelector(".kit-prompt-form textarea")!;
  const edit = (value: string) => { area.value = value; area.dispatchEvent(new FakeEvent("input")); };
  edit("Mine");
  await ui.open();
  assert.equal(ui.pages.length, 1);
  ui.root().querySelector(".kit-prompt-form .mw-btn--primary")!.click();
  edit("Original");
  await ui.open();
  assert.equal(ui.pages.length, 1);
  ui.save.resolve({ prompt: { key: "builtin/instructions", title: "Instructions", body: "Mine", effective: "user" } });
  await flush();
  await ui.open();
  assert.equal(ui.pages.length, 1);
  assert.equal(ui.receipts.at(-1), "kit");
  assert.equal(ui.root().querySelector(".kit-prompt-form textarea")!.value, "Original");
  edit("Mine");
  await ui.open();
  assert.equal(ui.pages.length, 2);
  assert.deepEqual(ui.selected, [{ ref: ui.ref, project: "p" }]);
});

for (const project of ["p", "personal"]) test("Skill picks open the exact Skill in the settings directory of " + project, async t => {
  const ui = await linkedSkillDirectory(t, project);
  const { mountSkillPicks } = await import("../apps/workbench/src/browser/skill-picks.js");
  const ref = project === "p" ? ui.ref : ui.hostRef;
  const paths: string[] = [];
  requestHandler = async path => {
    paths.push(path);
    return { skills: [ui.ref, ui.hostRef].map(ref => ({ ref, name: "Review", state: "auto", availability: { available: true }, pack: { title: "Tools" } })) };
  };
  mountSkillPicks({ project, card: () => assert.fail("The link does not change usage") });
  doc.dispatchEvent(new FakeEvent("molis:skill-pick-open", { detail: { reply: "r", consumer: "assistant",
    picks: [{ ref, name: "Review", picked: "auto" }], index: 0, box: { x: 0, y: 0, width: 0, height: 0 } } }));
  await flush();
  const view = doc.querySelectorAll("[data-skill-why-action]").find(item => item.textContent.includes("View this Skill in Settings"));
  assert.ok(view);
  view.click();
  await flush();
  assert.deepEqual(paths, ["/projects/" + project + "/api/skills/list"]);
  assert.deepEqual(ui.selected, [{ ref, project }]);
  assert.deepEqual(ui.pages, [(project === "p" ? ui.address : ui.kit + "?install=host%3Ateam&skill=review") + "&embed=1"]);
  assert.equal(ui.root().querySelector("[data-kit-act=pack][aria-current=true]")!.dataset.kitV,
    project === "p" ? "plugin:shared" : "system:builtin");
});

for (const issue of ["missing", "repeated", "ambiguous", "mixed", "source", "scope"]) test("Kit links leave the choice to the person when " + issue, async t => {
  const ui = await linkedSkillDirectory(t, "p", issue);
  await ui.open(issue === "missing" ? ui.kit + "?install=removed&skill=review" : ui.address +
    (issue === "repeated" ? "&skill=missing" : issue === "mixed" ? "&role=user&owner=id" : ""));
  assert.deepEqual(ui.selected, []);
  assert.equal(ui.root().querySelectorAll("[data-kit-act=pack][aria-current=true]").length, 0);
  assert.ok(ui.root().querySelector("[data-kit-notice]")!.textContent.includes("Choose a Skill from the list"));
  ui.root().querySelector("[data-kit-act=pack]")!.click();
  await flush();
  ui.root().querySelector("[data-kit-act=item][data-kit-v=builtin]")!.click();
  await flush();
  assert.deepEqual(ui.selected, [{ ref: ui.hostRef, project: "p" }]);
});

test("Kit links still open the requested Skill after the first catalog read fails", async t => {
  const ui = await linkedSkillDirectory(t);
  ui.fail();
  await ui.open(ui.kit + "?install=host%3Ateam&skill=review");
  assert.deepEqual(ui.selected, []);
  ui.root().querySelector("[data-kit-act=retry]")!.click();
  await flush();
  assert.deepEqual(ui.selected, [{ ref: ui.hostRef, project: "p" }]);
});

for (const changed of [false, true]) test("Kit verifies an uncertain undo without overwriting a later choice, changed " + changed, async t => {
  const ui = await linkedSkillDirectory(t, "p", "undo");
  await ui.open();
  const set = async (state: string) => {
    const radio = ui.root().querySelectorAll("[data-kit-skill] input").find(el => el.value === state);
    assert.ok(radio);
    radio.dispatchEvent(new FakeEvent("change"));
    await flush();
  };
  const notice = ui.root().querySelector("[data-kit-notice]")!;
  await set("manual");
  notice.querySelector("button")!.click();
  await flush();
  if (changed) await set("off");
  ui.save.reject(Object.assign(new Error("Undo status unknown"), { recovery: "check_result" }));
  await flush();
  if (changed) {
    assert.equal(notice.querySelector("button")!.textContent, "Undo");
    assert.equal(ui.reads(), 1);
  } else {
    assert.ok(notice.textContent.includes("Undo status unknown"));
    ui.fail();
    notice.querySelector("button")!.click();
    await flush();
    assert.equal(ui.reads(), 2);
    ui.root().querySelector("[data-kit-act=retry]")!.click();
    await flush();
    assert.equal(ui.reads(), 3);
  }
  assert.equal(ui.root().querySelectorAll("[data-kit-skill] input").find(el => el.checked)?.value, "off");
  assert.deepEqual(ui.settings, (changed ? ["manual", "inherit", "off"] : ["manual", "inherit"])
    .map(state => ({ install_id: "shared", skill_id: "review", scope: "project", state })));
});

async function sceneDraftPage(t: import("node:test").TestContext, locale = "en", value: unknown = "Before a", fromDraft = false) {
  const { provide } = mockMatterDom(t);
  provide(FakeElement.prototype, { setSelectionRange(this: FakeElement, start: number, end: number) {
    Object.assign(this, { selectionStart: start, selectionEnd: end });
  } });
  const { pageTextForPacks, shippedPagePack } = await import("./fixtures/page-text-packs.js");
  const words = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  doc.body.innerHTML = '<main data-scene-workspace data-project="p"><p data-scene-context></p><p data-scene-purpose></p><div data-scene-main></div><div data-scene-aside></div><p data-scene-error hidden></p></main><div class="arrival-bar"><div class="bar-end"></div></div>';
  const source = { kind: "draft", draft_id: "draft1", revision: 2 };
  const parts = ["a", "b"].map(id => ({ part_id: id, title: { literal: "Title " + id }, layer: "project", decision: "update", candidates: [], consequences: [],
    proposal: { kind: "setting", key: "example." + id, value: id === "a" ? value : "Before b" } }));
  const initial = { preview_id: "preview1", source, target: { kind: "current_project" }, parts };
  const previews: Array<{ body: unknown; pending: PromiseWithResolvers<unknown> }> = [];
  const applies: Array<{ preview_id: string; part_ids: string[]; request_id: string }> = [];
  const events: string[] = [];
  const api = "/projects/p/api/blueprints/";
  const applied = Promise.withResolvers<unknown>();
  let event: (raw: string, kind: string) => void;
  requestHandler = async (path, init) => {
    if (path === api + "draft?id=draft1") return { draft: { source, blueprint: { title: { literal: "Notes" }, parts } } };
    if (path.startsWith(api + "events")) { events.push(path); return { ok: true, body: {} }; }
    if (path === api + "preview") {
      const pending = Promise.withResolvers<unknown>();
      previews.push({ body: structuredClone(init?.body), pending });
      return pending.promise;
    }
    if (path === api + "apply") {
      applies.push(structuredClone(init?.body) as (typeof applies)[number]);
      return applied.promise;
    }
    throw new Error(path);
  };
  const history = { state: null, replaceState(state: unknown) { Object.assign(this, { state }); } };
  const { sceneOnboarding, sceneReviewPage, renderSceneReview, sceneSettingValues } = browserModule("scene-onboarding", {
    document: doc, HTMLElement: FakeElement, URLSearchParams, crypto, AbortController, Error, addEventListener: window.addEventListener,
    location: { search: fromDraft ? "?scene=&draft=draft1" : "?scene=&preview=preview1" }, history,
  });
  const snapshot = () => event(JSON.stringify({ preview: initial, draft: { source, blueprint: { title: { literal: "Notes" }, parts } } }), "snapshot");
  const stream = (_: unknown, controls: { message(raw: string, kind: string): void }) => {
    event = controls.message;
    if (!previews.length) snapshot();
    return new Promise(() => {});
  };
  const values = () => ({ ...sceneSettingValues(words), options(_label: string, name: string, rows: Array<{ value: string }>, selected: string) {
    const field = doc.createElement("fieldset");
    const items = rows.map(row => Object.assign(doc.createElement("input"), { type: "radio", name, value: row.value, checked: row.value === selected }));
    field.append(...items);
    return { field, value: () => items.find(el => el.checked)?.value ?? "" };
  } });
  sceneOnboarding(molisWorkRequestMock, stream, words, (ref: { literal: string }) => ref.literal, sceneReviewPage, renderSceneReview, values);
  await flush();
  const field = () => doc.querySelector("[data-scene-main] textarea")!;
  const type = (text: string) => {
    const area = field();
    area.closest("details")!.open = true;
    area.value = text;
    area.dispatchEvent(new FakeEvent("input"));
  };
  const click = async (label: string) => {
    const item = doc.querySelectorAll("button").find(el => el.textContent === label);
    assert.ok(item, label);
    assert.ok(!item.disabled);
    item.click();
    await flush();
  };
  const resolve = async (value: unknown) => {
    const target = (previews.at(-1)!.body as { target: unknown }).target;
    previews.at(-1)!.pending.resolve({ ...initial, target, preview_id: "preview" + (previews.length + 1),
      parts: parts.map(p => p.part_id !== "a" ? p : { ...p, proposal: { ...p.proposal, value } }) });
    await flush();
  };
  const choices = () => doc.querySelectorAll("[data-scene-aside] input");
  const choose = (i: number, checked: boolean) => {
    const input = choices()[i]!;
    input.checked = checked;
    input.dispatchEvent(new FakeEvent("change"));
  };
  const accepted = (request: unknown) => event(JSON.stringify({
    preview: initial, record: { title: { literal: "Adopted" }, target: { kind: "project", project_id: "p" }, request, adoption_id: "already" },
    status: { apply_steps: [{ part_id: "a", state: "not_started" }, { part_id: "b", state: "skipped", reason: "not_selected" }] },
  }), "snapshot");
  return { words, field, type, click, applies, previews, resolve, choose, choices, snapshot, applied, accepted, events,
    error: () => doc.querySelector("[data-scene-error]")! };
}

for (const locale of ["zh", "en", "ja"]) test("Scene review returns to a selected edit before applying, " + locale, async t => {
  const ui = await sceneDraftPage(t, locale);
  ui.type("Keep  this\nline");
  ui.choose(1, false);
  assert.equal(ui.field().value, "Keep  this\nline");
  ui.choose(1, true);
  await ui.click(ui.words("workbench.scene.next"));
  assert.equal(ui.field().value, "Before b");
  await ui.click(ui.words("workbench.scene.apply", { n: 2 }));
  assert.equal(ui.applies.length, 0);
  assert.equal(ui.previews.length, 0);
  assert.equal(ui.error().textContent, ui.words("workbench.scene.preview-edit-first"));
  const refresh = doc.querySelectorAll("details button").find(button => button.textContent === ui.words("workbench.scene.refresh"));
  assert.ok(refresh && !refresh.disabled && ui.error().textContent.includes(refresh.textContent));
  assert.equal(ui.field().value, "Keep  this\nline");
  assert.equal(ui.field().closest("details")!.open, true);
  assert.ok(doc.activeElement === ui.field());
  assert.deepEqual(ui.choices().map(i => i.checked), [true, true]);
});

test("Scene review keeps later edits through an update, a rejection and a second preview", async t => {
  const ui = await sceneDraftPage(t);
  ui.type("A  + B");
  await ui.click("Update preview");
  ui.type("Before a");
  ui.field().focus();
  Object.assign(ui.field(), { selectionStart: 1, selectionEnd: 4 });
  await ui.resolve("A  + B");
  assert.equal(ui.field().value, "Before a");
  assert.ok(doc.activeElement === ui.field());
  assert.equal(Reflect.get(ui.field(), "selectionStart"), 1);
  assert.equal(Reflect.get(ui.field(), "selectionEnd"), 4);
  await ui.click("Apply 2 selected");
  assert.equal(ui.applies.length, 0);
  ui.type("A  + B and C");
  await ui.click("Update preview");
  ui.previews[1]!.pending.reject(new Error("offline"));
  await flush();
  assert.equal(ui.error().textContent, "offline");
  assert.equal(ui.field().value, "A  + B and C");
  await ui.click("Update preview");
  await ui.resolve("A  + B and C");
  assert.equal(ui.field().value, "A  + B and C");
  await ui.click("Apply 2 selected");
  assert.equal(ui.applies.length, 1);
  assert.equal(ui.applies[0]!.preview_id, "preview4");
  assert.deepEqual(ui.applies[0]!.part_ids, ["a", "b"]);
  assert.deepEqual(ui.previews.map(p => (p.body as { changes: Array<{ proposal: { value: string } }> }).changes.at(-1)!.proposal.value),
    ["A  + B", "A  + B and C", "A  + B and C"]);
});

for (const skip of [true, false]) test("Scene review applies the confirmed preview after skipping an edit or returning to the old value, skip " + skip, async t => {
  const ui = await sceneDraftPage(t);
  ui.type("After");
  await ui.click("Next");
  await ui.click("Previous");
  assert.equal(ui.field().value, "After");
  if (skip) ui.choose(0, false); else ui.type("Before a");
  ui.snapshot();
  assert.equal(ui.field().value, skip ? "After" : "Before a");
  await ui.click(skip ? "Apply 1 selected" : "Apply 2 selected");
  assert.equal(ui.applies.length, 1);
  assert.equal(ui.applies[0]!.preview_id, "preview1");
  assert.deepEqual(ui.applies[0]!.part_ids, skip ? ["b"] : ["a", "b"]);
  assert.equal(ui.previews.length, 0);
  assert.ok(ui.choices().every(i => i.disabled));
  ui.applied.resolve({ adoption_id: "adopted", target: { kind: "project", project_id: "p" }, steps: [{ part_id: "b", state: "applied" }] });
  await flush();
  assert.equal(doc.querySelector("[data-scene-main] h2")!.textContent, "Results");
  assert.equal(ui.applies.length, 1);
});

test("Scene review restores the chosen radio but does not select the item on preview refresh", async t => {
  const ui = await sceneDraftPage(t, "en", true);
  const radios = () => doc.querySelectorAll("[data-scene-main] fieldset input");
  const [on, off] = radios();
  on!.checked = false;
  off!.checked = true;
  off!.dispatchEvent(new FakeEvent("change"));
  ui.choose(0, false);
  assert.deepEqual(radios().map(el => el.checked), [false, true]);
  await ui.click("Update preview");
  await ui.resolve(false);
  await ui.click("Apply 1 selected");
  assert.deepEqual(ui.applies[0]!.part_ids, ["b"]);
  assert.equal(ui.applies[0]!.preview_id, "preview2");
});

test("Scene review keeps the original request when adoption is confirmed during a preview update", async t => {
  const ui = await sceneDraftPage(t);
  ui.type("Later");
  await ui.click("Update preview");
  const accepted = { request_id: "original", preview_id: "preview1", part_ids: ["a"] };
  ui.accepted(accepted);
  await ui.resolve("Later");
  assert.equal(ui.events.length, 1);
  assert.equal(doc.querySelector("[data-scene-main] h2")!.textContent, "Results");
  await ui.click("Continue unfinished steps");
  assert.deepEqual(ui.applies, [accepted]);
});

test("Scene review accepts an updated preview after receiving the same draft snapshot", async t => {
  const ui = await sceneDraftPage(t);
  ui.type("New  value");
  await ui.click("Update preview");
  ui.snapshot();
  await ui.resolve("New  value");
  assert.equal(ui.field().value, "New  value");
  await ui.click("Apply 2 selected");
  assert.equal(ui.applies[0]!.preview_id, "preview2");
});

test("Scene review leaves a malformed value in the editor until it can be previewed", async t => {
  const ui = await sceneDraftPage(t, "en", { count: 1 });
  ui.type('{"count":');
  await ui.click("Update preview");
  assert.equal(ui.field().value, '{"count":');
  assert.equal(ui.error().textContent, ui.words("workbench.scene.invalid_proposal"));
  assert.equal(ui.previews.length, 0);
  ui.type('{"count":2}');
  await ui.click("Update preview");
  await ui.resolve({ count: 2 });
  await ui.click("Apply 2 selected");
  assert.equal(ui.applies[0]!.preview_id, "preview2");
});

async function startSceneTarget(t: import("node:test").TestContext, locale: string) {
  const ui = await sceneDraftPage(t, locale, "Before a", true);
  const radios = doc.querySelectorAll("[data-scene-main] fieldset input");
  const choose = (kind: string) => {
    for (const el of radios) el.checked = el.value === kind;
    radios.find(el => el.checked)!.dispatchEvent(new FakeEvent("change"));
  };
  const title = doc.querySelectorAll("[data-scene-main] input").at(-1)!;
  const type = (text: string) => { title.value = text; title.dispatchEvent(new FakeEvent("input")); };
  choose("new_project");
  type("A");
  await ui.click(ui.words("workbench.scene.preview"));
  return { ...ui, title, type, choose };
}

for (const [locale, kind] of [["zh", "new_project"], ["en", "current_project"], ["ja", "personal"]] as const) test("Scene target uses the latest destination after a late reply, " + locale, async t => {
  const ui = await startSceneTarget(t, locale);
  if (kind === "new_project") ui.type(" B  Team ");
  else ui.choose(kind);
  await ui.resolve("Before a");
  assert.equal(ui.title.isConnected, true);
  assert.equal(ui.title.value, kind === "new_project" ? " B  Team " : "A");
  assert.equal(ui.title.hidden, kind !== "new_project");
  assert.equal(ui.error().textContent, ui.words("workbench.scene.target-changed"));
  assert.ok(ui.error().textContent.includes(ui.words("workbench.scene.preview")));
  assert.equal(ui.events.length, 0);
  assert.equal(ui.applies.length, 0);
  await ui.click(ui.words("workbench.scene.preview"));
  await ui.resolve("Before a");
  assert.deepEqual(ui.previews.map(p => (p.body as { target: unknown }).target), [
    { kind: "new_project", display_name: "A" }, kind === "new_project" ? { kind, display_name: "B  Team" } : { kind },
  ]);
  assert.deepEqual(ui.events, ["/projects/p/api/blueprints/events?id=preview3"]);
  await ui.click(ui.words("workbench.scene.apply", { n: 2 }));
  assert.deepEqual(ui.applies.map(a => a.preview_id), ["preview3"]);
});

test("Scene target can retry a failed preview and return to the submitted choice", async t => {
  const ui = await startSceneTarget(t, "en");
  ui.type("B");
  ui.previews[0]!.pending.reject(new Error("offline"));
  await flush();
  assert.equal(ui.title.value, "B");
  assert.equal(ui.error().textContent, "offline");
  await ui.click("Review settings");
  ui.choose("current_project");
  ui.choose("new_project");
  ui.type("C");
  ui.type(" B ");
  await ui.resolve("Before a");
  assert.equal(ui.error().hidden, true);
  assert.deepEqual((ui.previews[1]!.body as { target: unknown }).target, { kind: "new_project", display_name: "B" });
  await ui.click("Apply 2 selected");
  assert.deepEqual(ui.applies.map(a => a.preview_id), ["preview3"]);
});

test("The New Skill toolbar preserves an in-flight save, a rejection and the edited retry", async t => {
  const ui = await inlineKitPrompt(t);
  const create = "[data-kit-act=skill-new]";
  await ui.click(create);
  await ui.click("[data-kit-act=au-self]");
  const type = (name: string, text: string) => {
    const input = ui.get("[data-au-field=" + name + "]");
    input.value = text;
    input.dispatchEvent(new FakeEvent("input"));
  };
  const body = "Notes\n\nFrom  me";
  type("name", "Notes");
  type("description", "Summarize");
  type("body", body);
  await ui.click("[data-kit-act=sk-save]");
  assert.equal(ui.writes[0]!.path, "/projects/p/api/plugin-trust/skills/authored/save");
  assert.equal((ui.writes[0]!.body as { fields: { body: string } }).fields.body, body);
  assert.equal(ui.get(create).disabled, true);
  ui.get(create).click();
  ui.writes[0]!.pending.reject(new Error("Offline"));
  await flush();
  assert.equal(ui.get(create).disabled, false);
  assert.equal(ui.get("[data-au-field=body]").textContent, body);
  assert.ok(ui.get(".au-failure").textContent.includes("Offline"));
  type("body", body + " and more");
  await ui.click("[data-kit-act=sk-save]");
  assert.equal(ui.get(create).disabled, true);
  assert.equal((ui.writes[1]!.body as { fields: { body: string } }).fields.body, body + " and more");
  ui.writes[1]!.pending.resolve({ skill_id: "notes" });
  await flush();
  ui.lists[0]!.resolve(ui.catalog);
  await flush();
  assert.equal(ui.get(create).disabled, false);
  await ui.click(create);
  assert.equal(ui.get("[data-au-field=intent]").value, "");
  assert.equal(ui.writes.length, 2);
});

for (const via of ["up", "new", "search", "filter"]) test("Inline kit prompt resumes drafts after " + via, async t => {
  const ui = await inlineKitPrompt(t);
  const draft = "Edited  A\nand B";
  ui.type(draft);
  if (via === "up") {
    await ui.click("[data-kit-act=up]");
    await ui.open("b");
    assert.equal(ui.field().value, "Default b");
    ui.type("Only B");
    await ui.click("[data-kit-act=up]");
  } else if (via === "new") {
    await ui.click("[data-kit-act=skill-new]");
    await ui.click("[data-kit-act=au-drop]");
  } else {
    const filter = via === "search" ? ui.get("[data-kit-search]") : ui.get("[data-kit-kind]");
    filter.value = via === "search" ? "unmatched" : "skill";
    filter.dispatchEvent(new FakeEvent(via === "search" ? "input" : "change"));
    await flush();
    assert.equal(doc.querySelector(".kit-prompt-form"), null);
    filter.value = via === "search" ? "" : "all";
    filter.dispatchEvent(new FakeEvent(via === "search" ? "input" : "change"));
    await flush();
  }
  if (!doc.querySelector(".kit-prompt-form")) await ui.open("a");
  assert.equal(ui.field().value, draft);
  assert.equal(Reflect.get(ui.field(), "selectionStart"), 1);
  assert.equal(Reflect.get(ui.field(), "selectionEnd"), 3);
  assert.equal(ui.writes.length, 0);
  if (via === "up") {
    await ui.click("[data-kit-act=up]");
    await ui.open("b");
    assert.equal(ui.field().value, "Only B");
    await ui.save();
    assert.equal(ui.writes[0]!.path, "/api/agent-definitions/prompt?key=builtin%2Fb");
    assert.deepEqual(ui.writes[0]!.body, { body: "Only B" });
  }
});

for (const failure of [false, true]) test("Inline kit prompt returns during a pending write, failure " + failure, async t => {
  const ui = await inlineKitPrompt(t);
  ui.type("Submitted");
  await ui.save();
  ui.type("My later edit");
  await ui.click("[data-kit-act=up]");
  await ui.open("a");
  assert.equal(ui.writes.length, 1);
  assert.equal(ui.opened.length, 1);
  if (failure) ui.writes[0]!.pending.reject(new Error("Offline"));
  else ui.writes[0]!.pending.resolve(ui.response("a", "Submitted"));
  await flush();
  assert.equal(ui.opened.length, 2);
  assert.equal(ui.field().value, "My later edit");
  assert.equal(ui.get(".kit-prompt-form .settings-form-error").hidden, !failure);
  assert.equal(Reflect.get(ui.field(), "selectionStart"), 1);
  assert.equal(Reflect.get(ui.field(), "selectionEnd"), 3);
  assert.equal(ui.writes.length, 1);
  ui.type("Next  try");
  await ui.save();
  assert.equal(ui.writes.length, 2);
  assert.deepEqual(ui.writes[1]!.body, { body: "Next  try" });
});

test("Project kit links can return to a filtered prompt and proceed after its edits are resolved", async t => {
  const ui = await linkedSkillDirectory(t);
  await ui.open(ui.kit);
  ui.root().querySelector("[data-kit-act=item][data-kit-v=instructions]")!.click();
  await flush();
  const area = ui.root().querySelector(".kit-prompt-form textarea")!;
  area.value = "Personal  edit";
  area.dispatchEvent(new FakeEvent("input"));
  const search = ui.root().querySelector("[data-kit-search]")!;
  search.value = "Absent entry";
  search.dispatchEvent(new FakeEvent("input"));
  await flush();
  await ui.open();
  await ui.open();
  assert.equal(ui.pages.length, 1);
  const resume = ui.root().querySelectorAll("[data-kit-act=resume-prompt]");
  assert.equal(resume.length, 1);
  assert.equal(resume[0]!.textContent, "Edit Instructions");
  resume[0]!.click();
  await flush();
  assert.equal(search.value, "");
  const returned = ui.root().querySelector(".kit-prompt-form textarea")!;
  assert.equal(returned.value, "Personal  edit");
  returned.value = "Original";
  returned.dispatchEvent(new FakeEvent("input"));
  await ui.open();
  assert.equal(ui.pages.length, 2);
  assert.deepEqual(ui.selected, [{ ref: ui.ref, project: "p" }]);
});

test("Inline kit prompt rechecks saved text on return and keeps the draft through a failed read and a late reply", async t => {
  const ui = await inlineKitPrompt(t);
  ui.type("Keep  this draft");
  await ui.click("[data-kit-act=up]");
  const read = requestHandler;
  const late = Promise.withResolvers<unknown>();
  let opens = 0;
  requestHandler = async (url, init) => {
    if (init?.body) return read(url, init);
    assert.equal(url, "/api/agent-definitions/prompt?key=builtin%2Fa");
    if (++opens === 1) return late.promise;
    if (opens === 2) throw new Error("Offline");
    return ui.response("a", "Currently saved");
  };
  await ui.open("a");
  await ui.click("[data-kit-act=up]");
  await ui.open("a");
  assert.equal(doc.querySelector(".kit-prompt-form"), null);
  const retry = shownCalls.at(-1)?.steps?.retry;
  assert.equal(typeof retry, "function");
  if (typeof retry === "function") retry();
  await flush();
  assert.equal(ui.field().value, "Keep  this draft");
  ui.type("One more edit");
  late.resolve(ui.response("a", "Old version"));
  await flush();
  ui.expectText("One more edit");
  assert.equal(ui.writes.length, 0);
  await ui.save();
  assert.deepEqual(ui.writes[0]!.body, { body: "One more edit" });
  ui.writes[0]!.pending.resolve(ui.response("a", "One more edit"));
  await flush();
  await ui.undo();
  assert.deepEqual(ui.writes[1]!.body, { body: "Currently saved" });
  assert.equal(opens, 3);
});

async function roleImportPage(t: import("node:test").TestContext) {
  const { noop } = mockMatterDom(t);
  const { renderCharacters } = await import("../apps/workbench/src/characters/ui.js");
  doc.body.innerHTML = renderCharacters({ route_prefix: "", scope: "personal", primitives: { escape: sdkUi.escapeHtml } });
  const api = "/api/platform/characters";
  const scans: Array<{ body: unknown; pending: PromiseWithResolvers<unknown> }> = [];
  const imports: Array<{ body: unknown; pending: PromiseWithResolvers<unknown> }> = [];
  const reads: string[] = [];
  const opened: unknown[] = [];
  let offline = false;
  requestHandler = async (url, init) => {
    if (url === api + "/actions") return { actions: [] };
    if (url === "/api/skills/list") return { skills: [] };
    if (url === "/api/agent-definitions/roles") return { roles: [] };
    if (url === api + "/roles/content") {
      opened.push(structuredClone(init?.body));
      return { title: "Reader", instructions: "Read  both lines", host_tools: null };
    }
    if (url === api + "/roles") {
      reads.push(url);
      if (offline) throw new Error("Offline");
      const role = { ref: { kind: "personal", character_id: "r" }, title: "Reader", state: "active",
        use: { projects: 0, changed: 0 }, availability: { available: true }, origin: null, host_tools: null };
      return { originals: imports.length ? [role] : [], members: [], plugin_roles: [], defaults: { personal: null, project: null },
        effective: { kind: "assistant", source: "assistant" } };
    }
    if (url !== api + "/imports/discover" && url !== api + "/imports") throw new Error("Unexpected request " + url);
    const pending = Promise.withResolvers<unknown>();
    (url === api + "/imports" ? imports : scans).push({ body: structuredClone(init?.body), pending });
    return pending.promise;
  };
  const { mountCharacters } = browserModule("characters/client", {
    document: doc, window: { addEventListener: noop, dispatchEvent: noop }, Element: FakeElement, HTMLElement: FakeElement, CSS, crypto, AbortController,
    structuredClone, requestAnimationFrame, sessionStorage, matchMedia, getComputedStyle, HTMLInputElement, CustomEvent,
    setTimeout, clearTimeout, t: sdkUi.t, format: sdkUi.format, molisWorkRequest: molisWorkRequestMock,
  });
  mountCharacters();
  await flush();
  const part = (name: string) => doc.querySelector("[data-character-" + name + "]")!;
  const change = (name: string, value: string) => {
    const input = part("import-" + name);
    input.value = value;
    input.dispatchEvent(new FakeEvent(name === "runtime" ? "change" : "input"));
  };
  const complete = async (id: string) => {
    const snapshot = { config_root: "/virtual/" + id, runtime_id: "codex",
      rules: [{ scope: "global", path: "guide.md", content: "Keep  both" }], skills: [] };
    scans.at(-1)!.pending.resolve({ candidates: [{ candidate_id: id, label: "Example " + id, executable: null, snapshot, warnings: [] }] });
    await flush();
  };
  doc.querySelector("[data-roles-act=import]")!.click();
  await flush();
  return { part, change, complete, scans, imports, reads, opened, offline: (value: boolean) => { offline = value; } };
}

for (const when of ["during", "after"]) test("Role import checks the source changed " + when + " scanning and sends only the new preview", async t => {
  const ui = await roleImportPage(t);
  if (when === "after") await ui.complete("A");
  ui.change("project", " /virtual/B ");
  if (when === "during") await ui.complete("A");
  assert.equal(ui.part("import-project").value, " /virtual/B ");
  assert.equal(ui.part("import-confirm").disabled, true);
  assert.equal(ui.part("import-preview").hidden, true);
  assert.equal(ui.part("sources").hidden, true);
  assert.equal(ui.part("import-changed").hidden, false);
  assert.equal(ui.part("import-changed").textContent, "The tool or folder changed. Scan again before importing.");
  ui.part("import-confirm").click();
  await flush();
  assert.equal(ui.imports.length, 0);
  assert.equal(ui.scans.length, 1);
  ui.change("project", "");
  assert.equal(ui.part("import-preview").hidden, false);
  assert.equal(ui.part("import-confirm").disabled, false);
  assert.equal(ui.part("import-changed").hidden, true);
  ui.change("runtime", "codex");
  assert.equal(ui.part("import-confirm").disabled, true);
  ui.change("config", "/virtual/config");
  ui.change("project", " /virtual/B ");
  ui.part("scan").click();
  await flush();
  assert.deepEqual(ui.scans.map(s => s.body), [{}, { runtime_id: "codex", config_root: "/virtual/config", project_root: "/virtual/B" }]);
  await ui.complete("B");
  assert.ok(ui.part("import-preview").textContent.includes("Example B"));
  assert.equal(ui.part("import-confirm").disabled, false);
  ui.change("config", "/virtual/other");
  assert.equal(ui.part("import-confirm").disabled, true);
  ui.change("config", "/virtual/config");
  ui.part("import-confirm").click();
  await flush();
  assert.deepEqual(ui.imports.map(i => i.body), [{ candidate_id: "B", selection: { rule_paths: ["guide.md"], skill_ids: [] } }]);
  ui.imports[0]!.pending.reject(new Error("Failed"));
  await flush();
  assert.equal(ui.part("import-dialog").open, true);
  assert.equal(ui.part("import-notice").textContent, "Failed");
  assert.equal(ui.part("import-confirm").disabled, false);
  ui.part("import-close").click();
  assert.equal(ui.part("import-dialog").open, false);
  assert.equal(ui.imports.length, 1);
});

test("Role import keeps a manually cleared rule if the source is changed and then restored", async t => {
  const ui = await roleImportPage(t);
  await ui.complete("A");
  const rule = ui.part("import-preview").querySelector("input")!;
  rule.checked = false;
  Reflect.get(rule, "onchange")();
  assert.equal(ui.part("import-confirm").disabled, true);
  ui.change("project", "/virtual/new");
  ui.change("project", "  ");
  assert.equal(ui.part("import-preview").hidden, false);
  assert.equal(rule.checked, false);
  assert.equal(ui.part("import-confirm").disabled, true);
  ui.part("import-confirm").click();
  assert.equal(ui.imports.length, 0);
  assert.equal(ui.scans.length, 1);
});

for (const replayed of [false, true]) test("Role import reports the receipt when the list cannot reload, replayed " + replayed, async t => {
  const ui = await roleImportPage(t);
  await ui.complete("A");
  ui.part("import-confirm").click();
  await flush();
  ui.offline(true);
  ui.imports[0]!.pending.resolve({ character: { character_id: "r", title: "Reader" }, replayed });
  await flush();
  assert.equal(ui.part("import-dialog").open, false);
  assert.equal(ui.reads.length, 2);
  const receipt = replayed ? "“Reader” was already imported. Your edits are unchanged." : "“Reader” was saved. Refresh the list to see the role.";
  assert.ok(ui.part("notice").textContent.includes(receipt));
  assert.ok(ui.part("body").textContent.includes("Offline"));
  assert.equal(ui.opened.length, 0);
  ui.part("body").querySelector("button")!.click();
  await flush();
  assert.equal(ui.reads.length, 3);
  assert.ok(ui.part("notice").textContent.includes(receipt));
  ui.offline(false);
  ui.part("body").querySelector("button")!.click();
  await flush();
  assert.equal(ui.reads.length, 4);
  assert.equal(ui.imports.length, 1);
  assert.equal(ui.scans.length, 1);
  assert.equal(ui.opened.length, 0);
  assert.equal(ui.part("body").querySelector("[data-character-id=r] [data-roles-act=open] span")!.textContent, "Reader");
});

test("Role import still opens the confirmed role when the roster was refreshed", async t => {
  const ui = await roleImportPage(t);
  await ui.complete("A");
  ui.part("import-confirm").click();
  await flush();
  ui.imports[0]!.pending.resolve({ character: { character_id: "r", title: "Reader" } });
  await flush();
  assert.equal(ui.part("import-dialog").open, false);
  assert.equal(ui.imports.length, 1);
  assert.deepEqual(ui.opened, [{ role: { kind: "personal", character_id: "r" } }]);
  assert.equal(ui.part("instructions").value, "Read  both lines");
});

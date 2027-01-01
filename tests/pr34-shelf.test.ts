import assert from "node:assert/strict";
import { SHELF_BUTTONS } from "@molis-ai/molis-work-module-shelf";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { randomUUID } from "node:crypto";
import { build, type Plugin } from "esbuild";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

const WORKTREE_ROOT = fileURLToPath(new URL("..", import.meta.url));

const workspaceSrcPlugin: Plugin = {
  name: "workspace-src",
  setup(build) {
    build.onResolve({ filter: /^@molis-ai\/molis-work-plugin-sdk\/(.+)$/ }, (args) => {
      const sub = args.path.slice("@molis-ai/molis-work-plugin-sdk/".length);
      return { path: join(WORKTREE_ROOT, "packages/plugin-sdk/src", `${sub}.ts`) };
    });
    build.onResolve({ filter: /^@molis-ai\/molis-work-contracts\/(.+)$/ }, (args) => {
      const sub = args.path.slice("@molis-ai/molis-work-contracts/".length);
      return { path: join(WORKTREE_ROOT, "packages/contracts/src", `${sub}.ts`) };
    });
  },
};

async function loadShelfModule<T>(relPath: string, realm: Record<string, unknown>): Promise<T> {
  const entry = join(WORKTREE_ROOT, "modules/shelf/src/surface/browser", `${relPath}.ts`);
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "shelfMod",
    write: false,
    plugins: [workspaceSrcPlugin],
  });
  return runInNewContext(`(() => {${result.outputFiles[0]!.text}\nreturn shelfMod;})()`, realm) as T;
}

type Listener = (event: FakeEvent) => unknown;

class FakeClassList {
  private readonly items = new Set<string>();
  add(...names: string[]) { for (const n of names) this.items.add(n); }
  remove(...names: string[]) { for (const n of names) this.items.delete(n); }
  contains(name: string) { return this.items.has(name); }
  toggle(name: string, force?: boolean) {
    if (force === true) { this.items.add(name); return true; }
    if (force === false) { this.items.delete(name); return false; }
    if (this.items.has(name)) { this.items.delete(name); return false; }
    this.items.add(name); return true;
  }
  get value() { return [...this.items].join(" "); }
  set value(raw: string) {
    this.items.clear();
    for (const part of raw.split(/\s+/u).filter(Boolean)) this.items.add(part);
  }
}

class FakeEvent {
  type: string;
  target: FakeElement | null = null;
  currentTarget: FakeElement | null = null;
  defaultPrevented = false;
  stopped = false;
  bubbles: boolean;
  isComposing = false;
  key = "";
  code = "";
  metaKey = false;
  ctrlKey = false;
  altKey = false;
  shiftKey = false;
  detail: unknown = undefined;
  dataTransfer: { effectAllowed: string; dropEffect: string; data: Map<string, string>; types: string[]; setData(k: string, v: string): void; getData(k: string): string } | undefined;

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = init.bubbles !== false;
    Object.assign(this, init);
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

function makeDataTransfer() {
  const data = new Map<string, string>();
  return {
    effectAllowed: "",
    dropEffect: "",
    data,
    get types() { return [...data.keys()]; },
    setData(k: string, v: string) { data.set(k, v); },
    getData(k: string) { return data.get(k) ?? ""; },
  };
}

function dataKeyToAttr(key: string): string {
  return "data-" + key.replace(/[A-Z]/gu, (ch) => `-${ch.toLowerCase()}`);
}

function matchSimple(el: FakeElement, part: string): boolean {
  let rest = part.trim();
  if (!rest || rest === ":scope") return false;
  const wantsLastChild = rest.includes(":last-child");
  rest = rest.replace(/:last-child/gu, "");
  if (wantsLastChild) {
    const parent = el.parentElement;
    if (!parent || parent.children[parent.children.length - 1] !== el) return false;
  }
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/u.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  for (const cls of rest.matchAll(/\.([a-zA-Z0-9_-]+)/gu)) {
    if (!el.classList.contains(cls[1]!)) return false;
  }
  rest = rest.replace(/\.[a-zA-Z0-9_-]+/gu, "");
  for (const attr of rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/gu)) {
    const name = attr[1]!;
    if (!el.hasAttribute(name)) return false;
    const expected = attr[2] ?? attr[3] ?? attr[4];
    if (expected !== undefined && el.getAttribute(name) !== expected) return false;
  }
  rest = rest.replace(/\[[^\]]+\]/gu, "");
  return rest.trim() === "";
}

function matchesSelector(el: FakeElement, selector: string, scopeRoot?: FakeElement): boolean {
  return selector.split(",").some((group) => {
    const trimmed = group.trim();
    if (trimmed.startsWith(":scope > ")) {
      if (el.parentElement !== scopeRoot) return false;
      return matchSimple(el, trimmed.slice(":scope > ".length));
    }
    const chain = trimmed.split(/\s*>\s*/u);
    if (chain.length === 2) {
      return el.parentElement !== null && matchSimple(el, chain[1]!) && matchSimple(el.parentElement, chain[0]!);
    }
    return matchSimple(el, trimmed);
  });
}

class FakeElement {
  tagName: string;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  attrs = new Map<string, string>();
  classList = new FakeClassList();
  hidden = false;
  disabled = false;
  checked = false;
  tabIndex = 0;
  draggable = false;
  offsetWidth = 60;
  offsetLeft = 0;
  clientLeft = 0;
  focused = false;
  value = "";
  private _text = "";
  private _html = "";
  private listeners = new Map<string, Listener[]>();
  private doc?: FakeDocument;
  dataset: Record<string, string | undefined>;
  style: Record<string, string> = {};

  constructor(tag: string, doc?: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.doc = doc;
    this.dataset = new Proxy({}, {
      get: (_t, prop: string) => this.attrs.get(dataKeyToAttr(prop)),
      set: (_t, prop: string, val: string | undefined) => {
        if (val === undefined) this.attrs.delete(dataKeyToAttr(prop));
        else this.attrs.set(dataKeyToAttr(prop), String(val));
        return true;
      },
      deleteProperty: (_t, prop: string) => {
        this.attrs.delete(dataKeyToAttr(prop));
        return true;
      },
    });
  }

  get className() { return this.classList.value; }
  set className(v: string) { this.classList.value = v; }
  get textContent() { return this._text; }
  set textContent(v: string) { this._text = v; }
  get isConnected() { return true; }
  get nextSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1]! : null;
  }

  get innerHTML() { return this._html; }
  set innerHTML(html: string) {
    this._html = html;
    this.children = [];
    const stack: FakeElement[] = [this];
    const tokenRe = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*)?)>/gu;
    let lastIndex = 0;
    for (const match of html.matchAll(tokenRe)) {
      const text = html.slice(lastIndex, match.index);
      if (text && stack.length > 1) stack[stack.length - 1]!._text += text;
      lastIndex = (match.index ?? 0) + match[0].length;
      if (match[1]) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const tag = match[2]!;
      const rawAttrs = match[3] ?? "";
      const node = new FakeElement(tag, this.doc);
      for (const a of rawAttrs.matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)"|='([^']*)'|=([^\s>]+))?/gu)) {
        const name = a[1]!;
        const value = a[2] ?? a[3] ?? a[4] ?? "";
        node.setAttribute(name, value);
      }
      stack[stack.length - 1]!.append(node);
      if (!["input", "br", "hr", "img"].includes(tag.toLowerCase())) stack.push(node);
    }
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
    if (name === "class") this.classList.value = value;
    if (name === "hidden") this.hidden = true;
    if (name === "tabindex") this.tabIndex = Number(value);
    if (name === "draggable") this.draggable = value === "true";
    if (name.startsWith("data-")) this.attrs.set(name, value);
  }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string) { return this.attrs.has(name); }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === "hidden") this.hidden = false;
  }
  toggleAttribute(name: string, force?: boolean) {
    if (force === true || (force === undefined && !this.hasAttribute(name))) { this.setAttribute(name, ""); return true; }
    this.removeAttribute(name); return false;
  }
  matches(selector: string) { return matchesSelector(this, selector, this); }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (matchesSelector(cur, selector, this)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  contains(node: FakeElement | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  append(...nodes: Array<FakeElement | string>) {
    for (const node of nodes) {
      if (typeof node === "string") { this._text += node; continue; }
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
      node.parentElement = this;
      this.children.push(node);
    }
  }
  prepend(...nodes: Array<FakeElement | string>) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]!;
      if (typeof node === "string") { this._text = node + this._text; continue; }
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
      node.parentElement = this;
      this.children.unshift(node);
    }
  }
  after(node: FakeElement) {
    if (!this.parentElement) return;
    if (node.parentElement) node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
    const idx = this.parentElement.children.indexOf(this);
    node.parentElement = this.parentElement;
    this.parentElement.children.splice(idx + 1, 0, node);
  }
  before(node: FakeElement) {
    if (!this.parentElement) return;
    if (node.parentElement) node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
    const idx = this.parentElement.children.indexOf(this);
    node.parentElement = this.parentElement;
    this.parentElement.children.splice(idx, 0, node);
  }
  insertBefore(node: FakeElement, ref: FakeElement | null) {
    if (node.parentElement) node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
    node.parentElement = this;
    if (!ref) { this.children.push(node); return node; }
    const idx = this.children.indexOf(ref);
    if (idx < 0) this.children.push(node);
    else this.children.splice(idx, 0, node);
    return node;
  }
  replaceChildren(...nodes: Array<FakeElement | string>) {
    this.children = [];
    this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (parent: FakeElement) => {
      for (const child of parent.children) {
        if (matchesSelector(child, selector, this)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  addEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((item) => item !== listener));
  }
  async dispatch(event: FakeEvent): Promise<FakeEvent> {
    if (!event.target) event.target = this;
    let cur: FakeElement | null = this;
    while (cur) {
      event.currentTarget = cur;
      const listeners = [...(cur.listeners.get(event.type) ?? [])];
      for (const fn of listeners) await fn(event);
      if (event.stopped || !event.bubbles) break;
      cur = cur.parentElement;
    }
    return event;
  }
  focus() {
    this.focused = true;
    if (this.doc) this.doc.activeElement = this;
  }
  scrollIntoView() {}
  setSelectionRange() {}
  reset() {}
  click() {}
}

class FakeDocument {
  body: FakeElement;
  activeElement: FakeElement | null = null;
  private listeners = new Map<string, Listener[]>();
  constructor() {
    this.body = new FakeElement("body", this);
  }
  createElement(tag: string) { return new FakeElement(tag, this); }
  querySelector(selector: string) { return this.body.querySelector(selector); }
  querySelectorAll(selector: string) { return this.body.querySelectorAll(selector); }
  addEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((item) => item !== listener));
  }
  async dispatch(event: FakeEvent) {
    if (!event.target) event.target = this.body;
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) await fn(event);
    return event;
  }
}

function makeRealm(doc: FakeDocument, requestImpl: (url: string, options?: Record<string, unknown>) => Promise<unknown>) {
  const shown: Array<{ target: FakeElement; error: unknown; fallback?: string; options?: { retry?: () => void } }> = [];
  const win = {
    document: doc,
    parent: null as unknown,
    location: { origin: "http://127.0.0.1:4173" },
    addEventListener() {},
    removeEventListener() {},
    molisDropZone() {},
    molisReflow(_list: unknown, move: () => void) { move(); },
  };
  win.parent = win;
  const molisWorkRequest = Object.assign(
    (url: string, options?: Record<string, unknown>) => requestImpl(url, options),
    {
      text(error: unknown, fallback = "fallback") {
        return `${fallback}:${error instanceof Error ? error.message : String(error)}`;
      },
      show(target: FakeElement, error: unknown, fallback?: string, options?: { retry?: () => void }) {
        shown.push({ target, error, fallback, options });
        target.textContent = `${fallback ?? "error"}:${error instanceof Error ? error.message : String(error)}`;
      },
    },
  );
  const realm = {
    globalThis: null as unknown,
    window: win,
    document: doc,
    location: win.location,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLImageElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLTextAreaElement: FakeElement,
    HTMLSelectElement: FakeElement,
    Event: FakeEvent,
    CustomEvent: FakeEvent,
    DOMException,
    URL,
    AbortController,
    AbortSignal,
    crypto: { randomUUID },
    t: Object.assign((key: string, args?: Record<string, unknown>) => args ? `${key}:${JSON.stringify(args)}` : key, {
      text: (key: string, args?: Record<string, unknown>) => args ? `${key}:${JSON.stringify(args)}` : key,
    }),
    molisWorkRequest,
    molisShelfSettingsBridge: undefined as unknown,
    Option: class { constructor(public text: string, public value: string) {} },
    Intl,
    navigator: { clipboard: { readText: async () => "" } },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
  };
  realm.globalThis = realm;
  return { realm, shown };
}

function makeShelfFixture() {
  const doc = new FakeDocument();
  const bench = doc.createElement("section");
  const directory = doc.createElement("div");
  const stageWorkspace = doc.createElement("div");
  stageWorkspace.setAttribute("data-shelf-stage-workspace", "");
  stageWorkspace.hidden = true;
  const extra = doc.createElement("div");
  extra.setAttribute("data-shelf-extra", "");
  const note = doc.createElement("dialog");
  note.setAttribute("data-shelf-note-dialog", "");
  const stage = doc.createElement("div");
  const preview = doc.createElement("div");
  const bar = doc.createElement("div");
  const hint = doc.createElement("p");
  hint.setAttribute("data-shelf-bar-hint", "");
  hint.hidden = true;
  const choiceWrap = doc.createElement("div");
  choiceWrap.setAttribute("data-shelf-choice", "");
  const seg = doc.createElement("span");
  seg.setAttribute("data-shelf-seg", "");
  seg.setAttribute("role", "radiogroup");
  const ocrSelect = doc.createElement("select");
  ocrSelect.setAttribute("data-shelf-ocr-language", "");
  choiceWrap.append(ocrSelect, seg);
  const readErr = doc.createElement("div");
  readErr.setAttribute("data-shelf-read-error", "");
  readErr.hidden = true;
  bench.append(directory, note);
  const list = doc.createElement("div");
  list.className = "shelf-side-scroll";
  directory.append(readErr, list, stageWorkspace);
  stageWorkspace.append(stage);
  stage.append(preview, bar, hint, choiceWrap, extra);
  doc.body.append(bench);

  const listeners: Array<{ target: EventTarget | FakeElement | FakeDocument; name: string; fn: Listener }> = [];
  const abort = new AbortController();
  const lifetime = {
    alive: true,
    signal: abort.signal,
    fetch: async () => { throw new Error("unused"); },
    assertCurrent() { if (!lifetime.alive) throw new DOMException("aborted", "AbortError"); },
    listen(target: FakeElement | FakeDocument | null | undefined, name: string, fn: Listener) {
      if (!target) return () => {};
      target.addEventListener(name, fn);
      listeners.push({ target, name, fn });
      return () => target.removeEventListener(name, fn);
    },
    whenVisible() { return () => {}; },
    poll() { return () => {}; },
    observe<T>(observer: T) { return observer; },
    timeout(cb: () => void, ms: number) { return setTimeout(cb, ms) as unknown as number; },
    clearTimeout(id: number) { clearTimeout(id); },
    frame(cb: () => void) { cb(); return 1; },
  };
  const page = {
    host: {
      root: bench,
      scope: lifetime,
      pluginId: "system.shelf",
      pluginRoute: (p: string) => `/api/plugins/system.shelf${p}`,
      pickMaterialText: undefined as undefined | (() => Promise<string>),
      confirm: async () => true,
      loadMedia: () => {},
      mountPluginClient: () => lifetime,
    },
    lifetime,
    directory,
    bench,
    stage,
    preview,
    bar,
    stageWorkspace,
    fileInput: null,
    search: null,
    projectPrefix: "",
    api: "/api/plugins/system.shelf",
    reading: { render: (_item: unknown, text: string) => text, markdown: (text: string) => text },
    snapshot: {
      materials: [],
      results: [],
      clipboard: [],
      recipes: [{
        recipe: "translate",
        short_title: { key: "shelf.recipe.translate.short" },
        label: { key: "shelf.recipe.translate.label" },
        blurb: { key: "shelf.recipe.translate.blurb" },
        choice_label: { key: "shelf.recipe.translate.choice_label" },
        tone: "slate",
        accepts: ["text"],
        output_file: "translated.md",
        needs_network: true,
        requires_agent: true,
        minimum_count: 1,
        available: true,
        choices: [
          { id: "en", title: { key: "shelf.choice.en" } },
          { id: "zh", title: { key: "shelf.choice.zh" } },
          { id: "ja", title: { key: "shelf.choice.ja" } },
        ],
        default_choice: "en",
      }],
      current_clip_id: null,
      settings: {
        drop_wheel_enabled: true,
        hotkeys: { toggle: { key_code: 1, carbon_modifiers: 256 }, capture: { key_code: 2, carbon_modifiers: 256 }, files: { key_code: 3, carbon_modifiers: 256 } },
        panel_keys: {
          hide: { code: "Escape", meta: false, ctrl: false, alt: false, shift: false },
          paste: { code: "KeyV", meta: false, ctrl: true, alt: false, shift: false },
          copy: { code: "KeyC", meta: true, ctrl: false, alt: false, shift: false },
          delete: { code: "Backspace", meta: false, ctrl: false, alt: false, shift: false },
        },
        shortcuts: [],
        action_order: ["translate"],
        hidden_actions: [],
        model_selection: null,
      },
    },
    selected: null as Record<string, unknown> | null,
    selection: new Set<string>(),
    pending: null as { recipe: string; option: string | null; shortcut: null } | null,
    choices: {} as Record<string, string>,
    runningJob: null,
    selectedChild: null,
    openFolders: new Set<string>(),
    runWatch: null,
    selClip: null,
    clipSelection: new Set<string>(),
    clipExpanded: false,
    compare: false,
    compareSourceId: null,
    editing: false,
    editLoading: false,
    editDraft: "",
    textCache: new Map<string, string>(),
    textVersion: 0,
    editTimer: 0,
    arranging: false,
    lastBarKind: "empty",
    stickyHint: "" as string | { error: unknown },
    zooms: [],
    materialPreview: null,
    materialTicket: 0,
    editWrites: Promise.resolve(),
    multiMode: false,
    loadVersion: 0,
    wantedId: null,
    findTimer: 0,
    dragSlot: "",
    dragOrder: null,
  };
  /** The reason stands over the list, and nothing was opened to say it. */
  const saidOverList = () => !hint.hidden && hint.parentElement === directory && stageWorkspace.hidden;
  return { doc, page, directory, bench, stageWorkspace, preview, bar, hint, seg, lifetime, abort, saidOverList };
}

test("P1-39 directory paste-clip and sample surface failures via molisWorkRequest.show instead of swallowing", async () => {
  const { page, directory, lifetime, saidOverList } = makeShelfFixture();
  const sampleError = Object.assign(new Error("sample boom"), { code: "shelf.failed" });
  const pasteError = Object.assign(new Error("clipboard denied"), { code: "shelf.denied" });
  const { realm, shown } = makeRealm(directory.closest("body") as unknown as FakeDocument ?? new FakeDocument(), async (url) => {
    if (url.endsWith("/sample")) throw sampleError;
    throw new Error(`unexpected ${url}`);
  });
  const doc = new FakeDocument();
  doc.body.append(page.bench);
  realm.document = doc;
  (realm.window as { document: FakeDocument }).document = doc;

  const { installDirectory } = await loadShelfModule<{ installDirectory(p: typeof page): void }>("directory", realm);
  installDirectory(page);

  const pasteBtn = doc.createElement("button");
  pasteBtn.setAttribute("data-shelf-paste-clip", "");
  directory.append(pasteBtn);
  page.host.pickMaterialText = async () => { throw pasteError; };
  await directory.dispatch(new FakeEvent("click", { target: pasteBtn }));
  assert.ok(saidOverList(), "the paste failure is visible while the stage is folded");
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.error, pasteError);

  shown.length = 0;
  const sampleBtn = doc.createElement("button");
  sampleBtn.setAttribute("data-shelf-sample", "");
  directory.append(sampleBtn);
  await directory.dispatch(new FakeEvent("click", { target: sampleBtn }));
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.error, sampleError);

  shown.length = 0;
  page.host.pickMaterialText = async () => { throw new DOMException("cancelled", "AbortError"); };
  await directory.dispatch(new FakeEvent("click", { target: pasteBtn }));
  assert.equal(shown.length, 0, "abort errors stay quiet");

  page.host.pickMaterialText = undefined;
  realm.navigator.clipboard.readText = async () => { throw pasteError; };
  await directory.dispatch(new FakeEvent("click", { target: pasteBtn }));
  assert.equal(shown[0]?.error, pasteError);
  shown.length = 0;
  lifetime.alive = false;
  page.host.pickMaterialText = async () => { throw pasteError; };
  await directory.dispatch(new FakeEvent("click", { target: pasteBtn }));
  assert.equal(shown.length, 0, "disposed view writes nothing");
});

test("Shelf ignores a file URL but accepts notes starting with File:", async () => {
  const { doc, page } = makeShelfFixture();
  const stopped = new Error("request received");
  const sent: unknown[] = [];
  const { realm } = makeRealm(doc, async (_, options) => {
    sent.push((options?.body as { text: string }).text);
    throw stopped;
  });
  const { shelveClipboard } = await loadShelfModule<{ shelveClipboard(p: typeof page): Promise<void> }>("admit", realm);
  page.host.pickMaterialText = async () => "file:///tmp/my%20notes.md";
  await shelveClipboard(page);
  assert.equal(sent.length, 0);
  const note = "File: meeting notes\n  keep the indentation";
  page.host.pickMaterialText = async () => note;
  await assert.rejects(shelveClipboard(page), error => error === stopped);
  assert.deepEqual(sent, [note]);
});

test("P1-39 document paste hotkey surfaces clipboard failures and ignores abort", async () => {
  const { doc, page, saidOverList } = makeShelfFixture();
  const pasteError = new Error("paste failed");
  const { realm, shown } = makeRealm(doc, async () => { throw pasteError; });
  const { installDocument } = await loadShelfModule<{ installDocument(p: typeof page): void }>("document", realm);
  installDocument(page);

  page.host.pickMaterialText = async () => { throw pasteError; };
  const event = new FakeEvent("keydown", { code: "KeyV", ctrlKey: true, key: "v" });
  await doc.dispatch(event);
  assert.equal(event.defaultPrevented, true);
  assert.ok(saidOverList());
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.error, pasteError);

  shown.length = 0;
  page.host.pickMaterialText = async () => { throw new DOMException("aborted", "AbortError"); };
  await doc.dispatch(new FakeEvent("keydown", { code: "KeyV", ctrlKey: true, key: "v" }));
  assert.equal(shown.length, 0);
});

test("P1-39 empty list sample and inline use-material actions surface failures via molisWorkRequest.show without unhandled rejections", async () => {
  const { doc, page, hint, saidOverList } = makeShelfFixture();
  const sampleError = new Error("sample write failed");
  const useError = new Error("use-material failed");
  const { realm, shown } = makeRealm(doc, async (url) => {
    if (url.endsWith("/sample")) throw sampleError;
    if (url.endsWith("/use-material")) throw useError;
    throw new Error(`unexpected ${url}`);
  });
  const { benchClick } = await loadShelfModule<{ benchClick(p: typeof page, e: FakeEvent): Promise<void> }>("bench", realm);

  const sampleBtn = doc.createElement("button");
  sampleBtn.setAttribute("data-shelf-sample", "");
  const { installDirectory } = await loadShelfModule<{ installDirectory(p: typeof page): void }>("directory", realm);
  installDirectory(page);
  page.directory.append(sampleBtn);
  await page.directory.dispatch(new FakeEvent("click", { target: sampleBtn }));
  assert.ok(saidOverList());
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.error, sampleError);

  shown.length = 0;
  page.selected = { item_id: "item-1", name: "a.md", kind: "markdown", group: "result", status: "ready", relative_path: "a.md" };
  const useBtn = doc.createElement("button");
  useBtn.setAttribute("data-shelf-act", "use");
  page.bar.append(useBtn);
  await benchClick(page, new FakeEvent("click", { target: useBtn }));
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.error, useError);
  assert.equal(hint.hidden, false);
});

test("the redaction confirmation updates the visible scope for the default and each keyboard choice", async () => {
  const button = SHELF_BUTTONS.find(row => row.recipe === "redact")!;
  for (const [locale, all, ids, contact] of [
    ["zh", "敏感姓名、电话、邮箱、密钥等机密信息和金额", "金额、证件号、账号", "电话、邮箱和通信地址"],
    ["en", "sensitive names, phone numbers, email addresses, secrets and amounts of money", "ID numbers, account numbers", "phone numbers, email addresses and postal addresses"],
    ["ja", "機密扱いの氏名、電話番号、メールアドレス、秘密情報、金額", "金額、身分証番号、口座番号", "電話番号、メールアドレス、住所"],
  ] as const) {
    const { doc, page, seg } = makeShelfFixture();
    const scope = doc.createElement("span");
    scope.setAttribute("data-shelf-choice-hint", "");
    page.bench.append(scope);
    Object.assign(page.snapshot.recipes[0]!, button);
    page.selected = { item_id: "item-1", name: "note.txt", kind: "text", group: "material", status: "ready", relative_path: "note.txt" };
    page.pending = { recipe: "redact", option: button.default_choice, shortcut: null };
    const { realm } = makeRealm(doc, async () => ({}));
    const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale), shippedPagePack("shelf", locale)]);
    Object.assign(realm, { t: Object.assign(text, { text }) });
    const { fillConfirm } = await loadShelfModule<{ fillConfirm(p: typeof page): void }>("confirm", realm);
    fillConfirm(page);
    const radios = seg.querySelectorAll('button[role="radio"][data-shelf-choice-id]');
    assert.equal(page.pending.option, "all");
    assert.ok(scope.textContent.includes(all), scope.textContent);
    await radios[2]!.dispatch(new FakeEvent("keydown", { key: "ArrowLeft" }));
    assert.equal(page.pending.option, "ids");
    assert.ok(scope.textContent.includes(ids), scope.textContent);
    await radios[1]!.dispatch(new FakeEvent("keydown", { key: "Home" }));
    assert.equal(page.pending.option, "contact");
    assert.ok(scope.textContent.includes(contact), scope.textContent);
  }
});

test("P1-39 confirm choices render keyboard-usable button[role=radio] with roving tabindex and arrow/Home/End navigation", async () => {
  const { doc, page, seg } = makeShelfFixture();
  page.selected = { item_id: "item-1", name: "note.txt", kind: "text", group: "material", status: "ready", relative_path: "note.txt" };
  page.pending = { recipe: "translate", option: "en", shortcut: null };
  const { realm } = makeRealm(doc, async () => ({}));
  const { fillConfirm } = await loadShelfModule<{ fillConfirm(p: typeof page): void }>("confirm", realm);

  fillConfirm(page);
  const radios = seg.querySelectorAll('button[role="radio"][data-shelf-choice-id]');
  assert.equal(radios.length, 3, "every choice is a real <button role=radio>");
  assert.deepEqual(radios.map((r) => [r.dataset.shelfChoiceId, r.getAttribute("aria-checked"), r.tabIndex]), [
    ["en", "true", 0],
    ["zh", "false", -1],
    ["ja", "false", -1],
  ]);

  const right = new FakeEvent("keydown", { key: "ArrowRight" });
  await radios[0]!.dispatch(right);
  assert.equal(right.defaultPrevented, true);
  assert.equal(page.pending.option, "zh");
  assert.equal(page.choices.translate, "zh");
  assert.equal(radios[1]!.getAttribute("aria-checked"), "true");
  assert.equal(radios[1]!.tabIndex, 0);
  assert.equal(radios[0]!.tabIndex, -1);
  assert.equal(doc.activeElement, radios[1]);

  const end = new FakeEvent("keydown", { key: "End" });
  await radios[1]!.dispatch(end);
  assert.equal(page.pending.option, "ja");
  assert.equal(doc.activeElement, radios[2]);

  const wrap = new FakeEvent("keydown", { key: "ArrowDown" });
  await radios[2]!.dispatch(wrap);
  assert.equal(page.pending.option, "en");
  assert.equal(doc.activeElement, radios[0]);

  const back = new FakeEvent("keydown", { key: "ArrowLeft" });
  await radios[0]!.dispatch(back);
  assert.equal(page.pending.option, "ja");

  const home = new FakeEvent("keydown", { key: "Home" });
  await radios[2]!.dispatch(home);
  assert.equal(page.pending.option, "en");
  page.pending = { recipe: "translate", option: null, shortcut: { id: "quick", name: "Review", kinds: ["text"] } } as never;
  fillConfirm(page);
  assert.equal(seg.querySelectorAll('[role="radio"]').length, 0);
  page.pending = { recipe: "translate", option: "zh", shortcut: null };
  fillConfirm(page);
  assert.equal(seg.querySelectorAll('[role="radio"]').length, 3);
  assert.equal(seg.querySelector('[aria-checked="true"]')?.dataset.shelfChoiceId, "zh");
});

test("Shelf JSON preview preserves large numbers, repeated keys and source formatting", async () => {
  const { realm } = makeRealm(new FakeDocument(), async () => ({}));
  const { reading } = await loadShelfModule<{ reading: { render(item: { name: string }, text: string): string } }>("preview", realm);
  const raw = '{ "id": 9007199254740993, "id": 12, "ratio": 1.200 }';
  const result = reading.render({ name: "sample.json" }, raw);
  assert.ok(result.includes("9007199254740993"));
  assert.ok(result.includes("1.200"));
  assert.equal(result.match(/id/gu)?.length, 2);
});

test("Shelf keeps the saved wheel setting and retries only the desktop refresh", async () => {
  const doc = new FakeDocument();
  const root = doc.createElement("section");
  const notice = doc.createElement("p");
  notice.hidden = true;
  notice.setAttribute("data-shelf-apply-error", "");
  const input = doc.createElement("input");
  input.setAttribute("data-shelf-drop-wheel", "");
  root.append(notice, input);
  doc.body.append(root);
  let writes = 0, refreshes = 0;
  const key = "shelf.drop_wheel";
  const { realm, shown } = makeRealm(doc, async (url, options) => {
    assert.ok(url.endsWith("/preferences/write"));
    const { change, expected_revision } = options!.body as { change: { set: boolean }; expected_revision: string };
    assert.equal(expected_revision, "rev-1");
    writes++;
    return { values: [{ key, state: "ok", revision: "rev-2", value: change.set }] };
  });
  realm.molisShelfSettingsBridge = {
    invoke: async () => null,
    refreshPreferences: async () => ++refreshes > 1,
  };
  const page = {
    api: "/api/platform/shelf", scope: { alive: true, assertCurrent() {} },
    settings: { drop_wheel_enabled: false },
    preferences: new Map([[key, { key, state: "ok", revision: "rev-1", value: false }]]),
  };
  const { bindDropWheel } = await loadShelfModule<{ bindDropWheel(p: typeof page, s: FakeElement): void }>("settings/save", realm);
  bindDropWheel(page, root);
  input.checked = true;
  await input.dispatch(new FakeEvent("change"));
  assert.equal(input.checked, true);
  assert.equal(page.settings.drop_wheel_enabled, true);
  assert.equal(page.preferences.get(key)?.revision, "rev-2");
  assert.equal(notice.hidden, false);
  const reported = shown.find(item => item.target === notice);
  assert.equal((reported?.error as { recovery?: string })?.recovery, "retry");
  const retry = reported?.options?.retry;
  assert.ok(retry);
  await retry();
  assert.equal(notice.hidden, true);
  assert.equal(writes, 1);
  assert.equal(refreshes, 2);
});

test("P1-39 settings passes host.scope to requests, surfaces initial load failure with retry, and ignores abort", async () => {
  const doc = new FakeDocument();
  const root = doc.createElement("section");
  root.setAttribute("data-shelf-settings", "");
  const heading = doc.createElement("header");
  heading.className = "settings-heading";
  const body = doc.createElement("div");
  body.className = "shelf-settings-body";
  const block = doc.createElement("div");
  block.className = "shelf-settings-block";
  const sampleBtn = doc.createElement("button");
  sampleBtn.setAttribute("data-shelf-try-sample", "");
  const sampleErr = doc.createElement("p");
  sampleErr.setAttribute("data-shelf-sample-error", "");
  sampleErr.hidden = true;
  block.append(sampleBtn, sampleErr);
  body.append(block);
  root.append(heading, body);
  doc.body.append(root);

  const calls: Array<{ url: string; scope: unknown }> = [];
  let failSettings = true;
  let settingsFailure: unknown = new Error("settings offline");
  const baseSettings = {
    drop_wheel_enabled: true,
    hotkeys: { toggle: { key_code: 1, carbon_modifiers: 256 }, capture: { key_code: 2, carbon_modifiers: 256 }, files: { key_code: 3, carbon_modifiers: 256 } },
    panel_keys: {
      hide: { code: "Escape", meta: false, ctrl: false, alt: false, shift: false },
      paste: { code: "KeyV", meta: true, ctrl: false, alt: false, shift: false },
      copy: { code: "KeyC", meta: true, ctrl: false, alt: false, shift: false },
      delete: { code: "Backspace", meta: false, ctrl: false, alt: false, shift: false },
    },
    shortcuts: [],
    action_order: ["summarize", "translate", "redact"],
    hidden_actions: [],
    model_selection: null,
  };
  const { realm, shown } = makeRealm(doc, async (url, options) => {
    calls.push({ url, scope: options?.scope });
    if (url.endsWith("/settings")) {
      if (failSettings) throw settingsFailure;
      return baseSettings;
    }
    if (url.endsWith("/preferences/read")) {
      if (failSettings) throw settingsFailure;
      return { values: [{ key: "shelf.action_bar", state: "ok", revision: "rev-1", source: "provider_default", value: { shortcuts: [], action_order: baseSettings.action_order, hidden_actions: [] } }] };
    }
    if (url.endsWith("/sample")) return { snapshot: {} };
    throw new Error(`unexpected ${url}`);
  });
  const scopeObj = {
    alive: true,
    signal: new AbortController().signal,
    fetch: async () => { throw new Error("unused"); },
    assertCurrent() { if (!scopeObj.alive) throw new DOMException("aborted", "AbortError"); },
    own() { return () => {}; },
  };
  const { shelfSettingsClient } = await loadShelfModule<{ shelfSettingsClient(host: { root: FakeElement; scope: typeof scopeObj; pluginRoute(p: string): string }): void }>("settings/factory", realm);

  shelfSettingsClient({ root, scope: scopeObj, pluginRoute: (p) => `/api/plugins/system.shelf${p}` });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.scope === scopeObj), "initial /settings and /preferences/read both receive host.scope");
  const errorNode = root.querySelector("[data-shelf-settings-error]");
  assert.ok(errorNode && !errorNode.hidden, "initial load failure is surfaced");
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.error, settingsFailure);
  assert.equal(typeof shown[0]!.options?.retry, "function");

  failSettings = false;
  shown[0]!.options!.retry!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(errorNode!.hidden, true, "successful retry clears the settings error banner");

  await sampleBtn.dispatch(new FakeEvent("click"));
  const sampleCall = calls.find((c) => c.url.endsWith("/sample"));
  assert.equal(sampleCall?.scope, scopeObj, "bindSample forwards host.scope");

  shown.length = 0;
  failSettings = true;
  settingsFailure = new DOMException("unmounted", "AbortError");
  const root2 = doc.createElement("section");
  root2.setAttribute("data-shelf-settings", "");
  const body2 = doc.createElement("div");
  body2.className = "shelf-settings-body";
  root2.append(body2);
  doc.body.append(root2);
  shelfSettingsClient({ root: root2, scope: scopeObj, pluginRoute: (p) => `/api/plugins/system.shelf${p}` });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 0, "abort on initial load does not render an error");
});

test("P1-40 settings action list supports drag reorder, cancel rollback, and failed-save rollback", async () => {
  const doc = new FakeDocument();
  const root = doc.createElement("section");
  const block = doc.createElement("div");
  block.className = "shelf-settings-block";
  const list = doc.createElement("ul");
  list.setAttribute("data-shelf-action-list", "");
  const makeRow = (slot: string) => {
    const li = doc.createElement("li");
    li.className = "shelf-action-row";
    li.setAttribute("data-shelf-action-slot", slot);
    li.draggable = true;
    return li;
  };
  const r0 = makeRow("summarize"), r1 = makeRow("translate"), r2 = makeRow("redact");
  list.append(r0, r1, r2);
  block.append(list);
  root.append(block);
  doc.body.append(root);

  const writes: Array<{ body: Record<string, unknown>; scope: unknown }> = [];
  let failWrite = false;
  const settings = {
    drop_wheel_enabled: true,
    hotkeys: { toggle: { key_code: 1, carbon_modifiers: 256 }, capture: { key_code: 2, carbon_modifiers: 256 }, files: { key_code: 3, carbon_modifiers: 256 } },
    panel_keys: {
      hide: { code: "Escape", meta: false, ctrl: false, alt: false, shift: false },
      paste: { code: "KeyV", meta: true, ctrl: false, alt: false, shift: false },
      copy: { code: "KeyC", meta: true, ctrl: false, alt: false, shift: false },
      delete: { code: "Backspace", meta: false, ctrl: false, alt: false, shift: false },
    },
    shortcuts: [],
    action_order: ["summarize", "translate", "redact"],
    hidden_actions: [],
    model_selection: null,
  };
  let kept = { shortcuts: [] as unknown[], action_order: [...settings.action_order], hidden_actions: [] as string[] };
  const { realm, shown } = makeRealm(doc, async (url, options) => {
    // A change is worked out from the bar as it is kept now, so it is read first.
    if (url.endsWith("/preferences/read")) return { values: [{ key: "shelf.action_bar", state: "ok", revision: "rev-1", source: "personal", value: kept }] };
    if (url.endsWith("/preferences/write")) {
      writes.push({ body: options?.body as Record<string, unknown>, scope: options?.scope });
      if (failWrite) throw new Error("write refused");
      const change = (options?.body as { change: { set: typeof kept } }).change;
      kept = change.set;
      return { values: [{ key: "shelf.action_bar", state: "ok", revision: "rev-2", source: "personal", value: change.set }] };
    }
    throw new Error(`unexpected ${url}`);
  });
  const scopeObj = {
    alive: true,
    signal: new AbortController().signal,
    fetch: async () => { throw new Error("unused"); },
    assertCurrent() { if (!scopeObj.alive) throw new DOMException("aborted", "AbortError"); },
    own() { return () => {}; },
  };
  const page = {
    api: "/api/plugins/system.shelf",
    scope: scopeObj,
    tables: {},
    settings,
    preferences: new Map([["shelf.action_bar", { key: "shelf.action_bar", state: "ok", revision: "rev-1", source: "personal", value: { shortcuts: [], action_order: [...settings.action_order], hidden_actions: [] } }]]),
    recording: null,
  };
  const { bindActionRows } = await loadShelfModule<{ bindActionRows(p: typeof page, s: FakeElement, reload: () => Promise<void>): void }>("settings/bind-actions", realm);
  let reloaded = 0;
  bindActionRows(page, root, async () => { reloaded += 1; });

  // Cancel drag restores order and does not save.
  const dt1 = makeDataTransfer();
  await r0.dispatch(new FakeEvent("dragstart", { dataTransfer: dt1 }));
  await r2.dispatch(new FakeEvent("dragover", { dataTransfer: dt1 }));
  assert.deepEqual(list.children.map((n) => n.dataset.shelfActionSlot), ["translate", "redact", "summarize"]);
  await r0.dispatch(new FakeEvent("dragend"));
  assert.deepEqual(list.children.map((n) => n.dataset.shelfActionSlot), ["summarize", "translate", "redact"]);
  assert.equal(writes.length, 0);

  // Drop persists reordered action_order with host.scope and triggers reload.
  const dt2 = makeDataTransfer();
  await list.children[0]!.dispatch(new FakeEvent("dragstart", { dataTransfer: dt2 }));
  await list.children[2]!.dispatch(new FakeEvent("dragover", { dataTransfer: dt2 }));
  await list.children[2]!.dispatch(new FakeEvent("drop", { dataTransfer: dt2 }));
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.scope, scopeObj);
  assert.deepEqual([...(writes[0]!.body.change as { set: { action_order: string[] } }).set.action_order], ["translate", "redact", "summarize"]);
  assert.equal(reloaded, 1);

  // Failed save restores previous row order and shows error in the block.
  failWrite = true;
  const before = list.children.map((n) => n.dataset.shelfActionSlot);
  const dt3 = makeDataTransfer();
  await list.children[0]!.dispatch(new FakeEvent("dragstart", { dataTransfer: dt3 }));
  await list.children[2]!.dispatch(new FakeEvent("dragover", { dataTransfer: dt3 }));
  await list.children[2]!.dispatch(new FakeEvent("drop", { dataTransfer: dt3 }));
  assert.deepEqual(list.children.map((n) => n.dataset.shelfActionSlot), before);
  assert.equal(shown.length, 1);
  assert.equal(reloaded, 1);
});

test("P1-40 S-34 renderHomePluginPage omits lifecycle buttons and formats unavailable heading with {plugin}", async () => {
  const { HOST_FRAMED_SURFACES, renderHomePluginPage } = await import("@molis-ai/molis-work-app-workbench");
  const { installHostUiText } = await import("@molis-ai/molis-work-app-local-host");
  const { htmlLang } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { readText, runWithLocale } = await import("@molis-ai/molis-work-host-base");
  const { SHELF_PLUGIN_ID } = await import("./fixtures/builtin-plugin-uuids.js");
  installHostUiText();
  const entry = HOST_FRAMED_SURFACES.find((item) => item.manifest.plugin_uuid === SHELF_PLUGIN_ID);
  assert.ok(entry);

  const liveHtml = runWithLocale("zh", () => renderHomePluginPage(entry, "<section data-work-surface></section>", null, randomUUID(), { readText, htmlLang, accountRegistration: false }, false));
  assert.equal(liveHtml.includes("data-home-lifecycle"), false, "S-34 platform part never renders disable/enable/retry buttons");

  const customEntry = {
    manifest: {
      plugin_uuid: "custom.example",
      name: "Example <Tool>",
      name_text: { key: "example.name" },
    },
  };
  const zhHtml = runWithLocale("zh", () => renderHomePluginPage(customEntry, null, "startup failed", randomUUID(), {
    readText: (key, args) => key === "example.name" ? "示例工具" : readText(key, args),
    htmlLang,
    accountRegistration: false,
  }, true));
  assert.equal(zhHtml.includes("data-home-lifecycle"), false);
  assert.match(zhHtml, /<h1 data-mw-state="unavailable">「示例工具」暂不可用<\/h1>/u);

  const enHtml = runWithLocale("en", () => renderHomePluginPage(entry, null, null, randomUUID(), { readText, htmlLang, accountRegistration: false }, true));
  assert.equal(enHtml.includes("data-home-lifecycle"), false);
  assert.match(enHtml, /<h1 data-mw-state="unavailable">Shelf is unavailable<\/h1>/u);

  const jaHtml = runWithLocale("ja", () => renderHomePluginPage(entry, null, null, randomUUID(), { readText, htmlLang, accountRegistration: false }, true));
  assert.equal(jaHtml.includes("data-home-lifecycle"), false);
  assert.match(jaHtml, /<h1 data-mw-state="unavailable">シェルフ は利用できません<\/h1>/u);
});

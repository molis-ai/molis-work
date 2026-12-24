import { CONTEXT_TOOLBAR_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { showFailureWords } from "./fixtures/page-request.js";
import { browserExport, settingsModule } from "./fixtures/workbench-browser-module.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { settingsClientAsset } from "@molis-ai/molis-work-app-workbench";
import { CHOOSER_CLIENT_SCRIPT } from "../apps/workbench/dist/arrival/shell.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageText } from "./fixtures/page-text.js";

const PLUGIN_MEMBERSHIP_FACTORY_SCRIPT = browserExport("shell/plugin-membership", "createMembership");
const CONTEXT_ACTIONS_FACTORY_SCRIPT = `(host) => ${browserExport("contextual/entry", "mount")}(host, (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), ${browserExport("shell/pane-messages", "sideFrameFrom")})`;

/** Lightweight DOM element shim for running real workbench browser scripts in Node without sleeps or a browser. */
class TestElement {
  readonly tagName: string;
  id = "";
  type = "";
  name = "";
  value = "";
  defaultValue = "";
  checked = false;
  defaultChecked = false;
  selected = false;
  defaultSelected = false;
  disabled = false;
  hidden = false;
  open = false;
  rows = 1;
  title = "";
  placeholder = "";
  tabIndex = 0;
  textContent = "";
  dataset: Record<string, string> = {};
  parentElement: TestElement | null = null;
  children: TestElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: any) => unknown>>();
  readonly style = {
    props: new Map<string, string>(),
    setProperty(key: string, value: string) { this.props.set(key, value); },
    removeProperty(key: string) { this.props.delete(key); },
  };
  focused = false;
  popoverOpen = false;
  clicked = 0;
  readonly options: TestElement[] = [];
  readonly classSet = new Set<string>();
  onclick: (() => void) | null = null;
  onsubmit: ((event: any) => void) | null = null;
  private _innerHTML = "";
  private _insertBeforeCount = 0;

  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
  }

  get className(): string { return [...this.classSet].join(" "); }
  set className(value: string) {
    this.classSet.clear();
    for (const name of value.split(/\s+/u).filter(Boolean)) this.classSet.add(name);
  }
  get classList() {
    const self = this;
    return {
      add: (...names: string[]) => names.forEach(name => self.classSet.add(name)),
      remove: (...names: string[]) => names.forEach(name => self.classSet.delete(name)),
      contains: (name: string) => self.classSet.has(name),
      toggle: (name: string, force?: boolean) => {
        const next = force === undefined ? !self.classSet.has(name) : force;
        if (next) self.classSet.add(name); else self.classSet.delete(name);
        return next;
      },
      forEach: (fn: (name: string) => void) => self.classSet.forEach(fn),
      [Symbol.iterator]: () => self.classSet[Symbol.iterator](),
    };
  }
  get attributes(): Array<{ name: string; value: string }> {
    const all = new Map(this.attrs);
    if (this.classSet.size) all.set("class", this.className);
    for (const [key, value] of Object.entries(this.dataset)) {
      all.set("data-" + key.replace(/[A-Z]/g, ch => "-" + ch.toLowerCase()), value);
    }
    return [...all.entries()].map(([name, value]) => ({ name, value }));
  }
  get childNodes(): TestElement[] { return this.children; }
  get isConnected(): boolean { return this.parentElement !== null; }
  get firstElementChild(): TestElement | null { return this.children[0] ?? null; }
  get lastChild(): TestElement | null { return this.children.at(-1) ?? null; }
  get nextElementSibling(): TestElement | null {
    if (!this.parentElement) return null;
    const at = this.parentElement.children.indexOf(this);
    return at >= 0 ? this.parentElement.children[at + 1] ?? null : null;
  }
  get innerHTML(): string { return this._innerHTML; }
  set innerHTML(value: string) {
    this._innerHTML = value;
    for (const match of value.matchAll(/<span\b[^>]*data-slot="([^"]+)"[^>]*>/g)) {
      const span = new TestElement("span");
      span.setAttribute("data-slot", match[1]!);
      this.append(span);
    }
  }
  get insertBeforeCalls(): number { return this._insertBeforeCount; }
  resetInsertBeforeCalls(): void { this._insertBeforeCount = 0; }

  setAttribute(name: string, value: string): void {
    const text = String(value);
    this.attrs.set(name, text);
    if (name === "class") this.className = text;
    if (name === "id") this.id = text;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = text;
    }
  }
  getAttribute(name: string): string | null {
    if (name === "class") return this.classSet.size ? this.className : null;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (Object.hasOwn(this.dataset, camel)) return this.dataset[camel]!;
    }
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean { return this.getAttribute(name) !== null; }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }
  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.hasAttribute(name) : force;
    if (next) this.setAttribute(name, ""); else this.removeAttribute(name);
    return next;
  }
  addEventListener(type: string, fn: (event: any) => unknown): void {
    (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn);
  }
  removeEventListener(type: string, fn: (event: any) => unknown): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  }
  dispatch(type: string, event: Record<string, unknown> = {}): Record<string, unknown> {
    const payload = {
      type, target: this, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...event,
    };
    if (type === "submit" && this.onsubmit) this.onsubmit(payload);
    if (type === "click" && this.onclick) this.onclick();
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(payload);
    return payload;
  }
  click(): void { this.clicked += 1; this.dispatch("click"); }
  focus(): void { this.focused = true; }
  reset(): void { this.value = this.defaultValue; this.checked = this.defaultChecked; }
  scrollIntoView(): void {}
  showPopover(): void { this.popoverOpen = true; }
  hidePopover(): void { this.popoverOpen = false; }
  showModal(): void { this.open = true; }
  close(): void { this.open = false; this.dispatch("close"); }
  getClientRects(): unknown[] { return this.hidden ? [] : [{}]; }
  getBoundingClientRect() { return { left: 10, right: 90, top: 10, bottom: 40, width: 80, height: 30 }; }
  checkVisibility(): boolean { return !this.hidden; }
  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some(child => child.contains(other));
  }
  private detach(child: TestElement): void {
    if (!child.parentElement) return;
    const at = child.parentElement.children.indexOf(child);
    if (at >= 0) child.parentElement.children.splice(at, 1);
    child.parentElement = null;
  }
  append(...nodes: Array<TestElement | string>): void {
    for (const item of nodes) {
      if (typeof item === "string") { this.textContent += item; continue; }
      this.detach(item);
      item.parentElement = this;
      this.children.push(item);
      if (this.tagName === "SELECT" && item.tagName === "OPTION") this.options.push(item);
    }
  }
  prepend(...nodes: TestElement[]): void {
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const item = nodes[index]!;
      this.detach(item);
      item.parentElement = this;
      this.children.unshift(item);
    }
  }
  insertBefore(node: TestElement, before: TestElement | null): TestElement {
    this._insertBeforeCount += 1;
    this.detach(node);
    node.parentElement = this;
    if (!before) { this.children.push(node); return node; }
    const at = this.children.indexOf(before);
    if (at < 0) this.children.push(node); else this.children.splice(at, 0, node);
    return node;
  }
  after(...nodes: TestElement[]): void {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    const next = this.nextElementSibling;
    for (const node of nodes) parent.insertBefore(node, next);
  }
  replaceChildren(...nodes: TestElement[]): void {
    for (const child of [...this.children]) child.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  remove(): void { this.detach(this); }
  cloneNode(deep = false): TestElement {
    const copy = new TestElement(this.tagName.toLowerCase());
    copy.id = this.id;
    copy.type = this.type;
    copy.name = this.name;
    copy.value = this.value;
    copy.defaultValue = this.defaultValue;
    copy.checked = this.checked;
    copy.defaultChecked = this.defaultChecked;
    copy.disabled = this.disabled;
    copy.hidden = this.hidden;
    copy.textContent = this.textContent;
    copy.className = this.className;
    copy.dataset = { ...this.dataset };
    for (const [k, v] of this.attrs) copy.attrs.set(k, v);
    if (deep) copy.append(...this.children.map(child => child.cloneNode(true)));
    return copy;
  }
  matches(selector: string): boolean {
    if (selector === ":popover-open") return this.popoverOpen;
    return matchesDescendant(this, selector, null);
  }
  closest(selector: string): TestElement | null {
    for (let cursor: TestElement | null = this; cursor; cursor = cursor.parentElement) {
      if (cursor.matches(selector)) return cursor;
    }
    return null;
  }
  querySelectorAll(selector: string): TestElement[] {
    const found: TestElement[] = [];
    const scopeOnly = selector.trim().startsWith(":scope >");
    if (scopeOnly) {
      const rest = selector.trim().slice(":scope >".length).trim();
      const parts = rest.split(">").map(segment => segment.trim());
      let level: TestElement[] = [...this.children];
      for (let i = 0; i < parts.length; i += 1) {
        level = level.filter(node => node.matches(parts[i]!));
        if (i < parts.length - 1) level = level.flatMap(node => node.children);
      }
      return level;
    }
    const visit = (parent: TestElement): void => {
      for (const child of parent.children) {
        if (matchesDescendant(child, selector, this)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector: string): TestElement | null { return this.querySelectorAll(selector)[0] ?? null; }
}

function matchesSingle(node: TestElement, selector: string): boolean {
  let rest = selector.trim();
  if (!rest) return false;
  const held: string[] = [];
  rest = rest.replace(/:has\(([^)]+)\)/g, (_, inner: string) => { held.push(inner.trim()); return ""; });
  if (held.some(inner => !node.querySelector(inner))) return false;
  const negations: string[] = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner: string) => { negations.push(inner.trim()); return ""; });
  if (negations.some(inner => matchesSingle(node, inner))) return false;
  const tagMatch = /^[A-Za-z][A-Za-z0-9-]*/.exec(rest);
  if (tagMatch) {
    if (node.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  for (const idMatch of rest.matchAll(/#([A-Za-z0-9_-]+)/g)) {
    if (node.id !== idMatch[1]) return false;
  }
  for (const classMatch of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!node.classSet.has(classMatch[1]!)) return false;
  }
  for (const attrMatch of rest.matchAll(/\[([^\]=^]+)(?:(\^?)=["']?([^"'\]]*)["']?)?\]/g)) {
    const name = attrMatch[1]!.trim();
    const op = attrMatch[2] ?? "";
    const expected = attrMatch[3];
    const actual = name === "type" ? node.type : name === "name" ? node.name : node.getAttribute(name);
    if (expected === undefined) {
      if (name === "hidden") { if (!node.hidden) return false; }
      else if (actual === null || actual === "") {
        if (name === "type" || name === "name") return false;
        if (!node.hasAttribute(name)) return false;
      }
    } else if (op === "^") {
      if (!actual || !actual.startsWith(expected)) return false;
    } else if (actual !== expected) return false;
  }
  return true;
}

function matchesDescendant(node: TestElement, selector: string, root: TestElement | null): boolean {
  const stop = root ? root.parentElement : null;
  return selector.split(",").map(part => part.trim()).some(part => {
    const tokens = part.split(/\s+/u).filter(Boolean);
    if (!tokens.length || !matchesSingle(node, tokens.at(-1)!)) return false;
    let cursor = node.parentElement;
    for (let i = tokens.length - 2; i >= 0; i -= 1) {
      const token = tokens[i]!;
      while (cursor && cursor !== stop && !matchesSingle(cursor, token)) cursor = cursor.parentElement;
      if (!cursor || cursor === stop) return false;
      cursor = cursor.parentElement;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// 1. Settings editor: sync defaultValue/defaultChecked/defaultSelected
//    and clear stale dataset.original after save
// ---------------------------------------------------------------------------
test("R3-1 the settings editor syncs defaultValue/defaultChecked/defaultSelected and clears stale data-original after save", async () => {
  const sent: Array<Record<string, unknown>> = [];
  let nextReply: { value: unknown; revision: string; source: string } = { value: "a\r\nb", revision: "rev-2", source: "project" };
  let holdSave: PromiseWithResolvers<void> | null = null;

  const scope = { alive: true };
  const { submitSetting } = browserModule("settings/editor");
  const { saveSetting } = browserModule("plugin-frame/parent-shell", {
    crypto: { randomUUID: () => "req-1" },
    molisWorkRequest: Object.assign(async (url: string, init: { body: Record<string, unknown>; scope: unknown }) => {
      assert.equal(url, "/api/settings/plugin-entries/write");
      assert.equal(init.scope, scope);
      assert.deepEqual(Object.keys(init).sort(), ["body", "scope"]);
      sent.push(init.body);
      if (holdSave) await holdSave.promise;
      return { values: [{ key: init.body.key, state: "ok", ...nextReply }] };
    }, { text: (error: Error) => error.message }),
  });
  const data = { sources: { project: "Project" }, rows: [{ key: "note", field: { layer: "project" } }], saved: "Saved" };
  const submit = ({ target }: { target: TestElement; defaultPrevented: boolean; preventDefault(): void }) =>
    submitSetting(target, data, (out: TestElement, error: Error) => { out.textContent = error.message; },
      (change: unknown) => saveSetting({ identity: { plugin_id: "plugin-1" }, form: data }, change, scope));

  const makeRow = (field: TestElement) => {
    const form = new TestElement("form");
    form.setAttribute("data-plugin-setting-editor", "");
    form.setAttribute("data-plugin-setting-key", "note");
    form.setAttribute("data-plugin-setting-revision", "rev-1");
    const source = new TestElement("span");
    source.setAttribute("data-plugin-setting-source", "");
    const output = new TestElement("output");
    const button = new TestElement("button");
    button.type = "submit";
    form.append(source, output, field, button);
    Object.assign(form, { elements: { namedItem: (n: string) => (n === "value" ? field : null) } });
    return { form, field, output, button };
  };

  // A concurrent write conflicts with the revision this form displayed. Do not advance the
  // revision, erase an in-flight edit, or dispatch a second request while the first is pending.
  const draft = new TestElement("textarea");
  draft.value = "sent";
  draft.defaultValue = "before";
  const stale = makeRow(draft);
  holdSave = Promise.withResolvers<void>();
  const submitStale = () => submit({ target: stale.form, defaultPrevented: false, preventDefault() {} });
  const saving = submitStale();
  draft.value = "still typing";
  await submitStale();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.plugin_id, "plugin-1");
  assert.equal(sent[0]!.layer, "project");
  assert.equal(sent[0]!.expected_revision, "rev-1");
  holdSave.reject(new Error("revision conflict"));
  await saving;
  holdSave = null;
  assert.equal(stale.output.textContent, "revision conflict");
  assert.equal(stale.form.dataset.pluginSettingRevision, "rev-1");
  assert.equal(draft.defaultValue, "before");
  assert.equal(draft.value, "still typing");
  assert.equal(stale.button.disabled, false);

  // Case A: textarea starting with CR/LF preserved in data-original
  const textarea = new TestElement("textarea");
  textarea.name = "value";
  textarea.value = "a\nb";
  textarea.defaultValue = "a\nb";
  textarea.dataset.original = JSON.stringify("a\r\nb");
  const textRow = makeRow(textarea);

  // Unchanged submit preserves \r\n and retains data-original.
  await submit({ target: textRow.form, defaultPrevented: false, preventDefault() {} });
  assert.deepEqual((sent.at(-1)!.change as { set: unknown }).set, "a\r\nb");
  assert.equal(textarea.defaultValue, "a\nb");
  assert.equal(textarea.dataset.original, JSON.stringify("a\r\nb"));

  // Editing to plain text saves "plain", updates defaultValue, and deletes stale data-original.
  textarea.value = "plain";
  nextReply = { value: "plain", revision: "rev-3", source: "project" };
  await submit({ target: textRow.form, defaultPrevented: false, preventDefault() {} });
  assert.deepEqual((sent.at(-1)!.change as { set: unknown }).set, "plain");
  assert.equal(textarea.defaultValue, "plain");
  assert.equal(textarea.dataset.original, undefined);

  // Later editing back to "a\nb" must send "a\nb", NOT stale "a\r\nb".
  textarea.value = "a\nb";
  nextReply = { value: "a\nb", revision: "rev-4", source: "project" };
  await submit({ target: textRow.form, defaultPrevented: false, preventDefault() {} });
  assert.deepEqual((sent.at(-1)!.change as { set: unknown }).set, "a\nb");
  assert.equal(textarea.defaultValue, "a\nb");
  assert.equal(textarea.dataset.original, undefined);

  // Case B: mid-flight edit while saving still clears stale data-original and updates defaultValue without clobbering input.
  textarea.value = "a\nb";
  textarea.defaultValue = "a\nb";
  textarea.dataset.original = JSON.stringify("a\r\nb");
  holdSave = Promise.withResolvers<void>();
  nextReply = { value: "saved-clean", revision: "rev-5", source: "project" };
  textarea.value = "saved-clean";
  const inFlight = submit({ target: textRow.form, defaultPrevented: false, preventDefault() {} });
  textarea.value = "a\nb"; // typed while save is in flight
  holdSave.resolve();
  holdSave = null;
  await inFlight;
  assert.equal(textarea.value, "a\nb", "in-flight user edit is preserved");
  assert.equal(textarea.defaultValue, "saved-clean", "saved baseline is updated even when user typed mid-flight");
  assert.equal(textarea.dataset.original, undefined, "stale data-original is cleared");
  assert.equal(textRow.output.textContent, "");

  // Case C: checkbox updates defaultChecked.
  const checkbox = new TestElement("input");
  checkbox.type = "checkbox";
  checkbox.name = "value";
  checkbox.checked = true;
  checkbox.defaultChecked = false;
  const checkRow = makeRow(checkbox);
  nextReply = { value: true, revision: "rev-6", source: "project" };
  await submit({ target: checkRow.form, defaultPrevented: false, preventDefault() {} });
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.defaultChecked, true);

  // Case D: select updates option.defaultSelected.
  const select = new TestElement("select");
  select.name = "value";
  select.dataset.format = "json";
  const optA = new TestElement("option"); optA.value = '"a"'; optA.selected = false; optA.defaultSelected = true;
  const optB = new TestElement("option"); optB.value = '"b"'; optB.selected = true; optB.defaultSelected = false;
  select.append(optA, optB);
  select.value = '"b"';
  const selectRow = makeRow(select);
  nextReply = { value: "b", revision: "rev-7", source: "project" };
  await submit({ target: selectRow.form, defaultPrevented: false, preventDefault() {} });
  assert.equal(optA.defaultSelected, false);
  assert.equal(optB.defaultSelected, true);
});

// ---------------------------------------------------------------------------
// 2. PLUGIN_MEMBERSHIP_FACTORY_SCRIPT: patchTiles reorders tiles and updates
//    subgroup headings in place on live directory SSE updates
// ---------------------------------------------------------------------------
test("R3-2 plugin-membership patchTiles reorders existing tiles across zones in place", async () => {
  const makeTile = (id: string, zone: "core" | "tool", title: string, extraClass = "") => {
    const tile = new TestElement("div");
    tile.className = `plugin-rail-tile ${extraClass}`.trim();
    tile.dataset.pluginTile = id;
    const item = new TestElement("button");
    item.className = "plugin-rail-item";
    item.setAttribute("data-rail-zone", zone);
    item.setAttribute("data-work-surface-open", id);
    const label = new TestElement("span");
    label.textContent = title;
    item.append(label);
    const ops = new TestElement("span");
    ops.className = "plugin-rail-ops";
    tile.append(item, ops);
    return tile;
  };
  const makeRailDoc = (nodes: TestElement[]) => {
    const body = new TestElement("body");
    body.dataset.projectPluginRevision = "rev-1";
    const container = new TestElement("div");
    container.className = "plugin-rail-items";
    container.append(...nodes);
    body.append(container);
    return { body, container };
  };

  const tileA = makeTile("alpha", "core", "Alpha", "is-confirming");
  const tileB = makeTile("beta", "tool", "Beta");
  const tileC = makeTile("gamma", "tool", "Gamma");
  const live = makeRailDoc([tileA, tileB, tileC]);

  let nextDoc = makeRailDoc([]);
  const readers = new Set<{ frame: (event: { seq: number; kind: string; partition_id: string | null }) => void }>();
  const streamKey = JSON.stringify(["molis-work-events", undefined, "/api/events"]);
  const streams = new Map([[streamKey, { readers, rendered: new Set(), catchUp() {}, start() {}, stop() {}, reconnect() {} }]]);
  let pageCursor = "00000000-0000-0000-0000-000000000001:1", pageReads = 0;

  const doc = {
    body: live.body,
    querySelector: (selector: string) => {
      if (selector === ".plugin-rail-items") return live.container;
      if (selector === 'meta[name="molis-work-event-cursor"]') return { content: "00000000-0000-0000-0000-000000000001:1" };
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag: string) => new TestElement(tag),
    importNode: (node: TestElement, deep: boolean) => node.cloneNode(deep),
    dispatchEvent: () => true,
  };

  const membershipCtx: Record<string, unknown> = {
    document: doc,
    window: { molisShellStreams: streams, addEventListener() {}, removeEventListener() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CustomEvent: class { constructor(public type: string, public detail?: unknown) {} },
    DOMParser: class { parseFromString() { return { body: nextDoc.body, querySelector: (s: string) => s === ".plugin-rail-items" ? nextDoc.container : s === 'meta[name="molis-work-event-cursor"]' ? { content: pageCursor } : null, querySelectorAll: () => [] }; } },
    molisWorkRequest: async () => { pageReads++; return "<html></html>"; },
    t: { text: (key: string) => key },
  };
  membershipCtx.globalThis = membershipCtx;
  const factory = runInNewContext("(" + PLUGIN_MEMBERSHIP_FACTORY_SCRIPT + ")", membershipCtx);

  factory({ projectId: "proj-1", route: (p: string) => p, translate: (k: string) => k });
  const sseFrame = [...readers][0]?.frame;
  assert.ok(sseFrame, "subscribed to shell SSE events");

  // SSE directory update: gamma pinned before alpha.
  nextDoc = makeRailDoc([
    makeTile("gamma", "core", "Gamma"),
    makeTile("alpha", "core", "Alpha"),
    makeTile("beta", "tool", "Beta"),
  ]);
  sseFrame!({ seq: 2, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();

  const summary = live.container.children.map(node =>
    `TILE:${node.dataset.pluginTile}:${node.querySelector(".plugin-rail-item")?.getAttribute("data-rail-zone")}`,
  );
  assert.deepEqual(summary, ["TILE:gamma:core", "TILE:alpha:core", "TILE:beta:tool"]);
  assert.equal(live.container.children[0], tileC, "reused existing gamma tile DOM node");
  assert.equal(live.container.children[1], tileA, "reused existing alpha tile DOM node");
  assert.equal(tileA.classList.contains("is-confirming"), true, "preserved client-owned OWN classes on live tile");
  assert.equal(live.container.children[2], tileB, "reused existing beta tile DOM node");

  // Second identical directory update must perform zero redundant insertBefore calls (preserves focus).
  live.container.resetInsertBeforeCalls();
  sseFrame!({ seq: 3, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();
  assert.equal(live.container.insertBeforeCalls, 0, "unchanged order must not move DOM nodes");

  // A frame the page last followed already holds (its cursor is at or past the frame) is not read again: a change made here
  // reads the page after the server published that change, and its echo would redraw the rail under the next press.
  pageCursor = "00000000-0000-0000-0000-000000000001:9";
  sseFrame!({ seq: 4, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();
  const reads = pageReads;
  for (const seq of [5, 9]) sseFrame!({ seq, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();
  assert.equal(pageReads, reads, "frames up to the followed page's cursor are already in it");
  sseFrame!({ seq: 10, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();
  assert.equal(pageReads, reads + 1, "a later frame is read");
});

test("plugin-membership resets followedSeq on reset so new-epoch directory frames are not dropped after transient fetch failure or in-flight read", async () => {
  const makeTile = (id: string, available = false) => {
    const tile = new TestElement("div");
    tile.className = available ? "plugin-rail-tile is-available" : "plugin-rail-tile";
    tile.dataset.pluginTile = id;
    const item = new TestElement("button");
    item.className = "plugin-rail-item";
    item.setAttribute("data-work-surface-open", id);
    const label = new TestElement("span");
    label.textContent = id;
    item.append(label);
    const ops = new TestElement("span");
    ops.className = "plugin-rail-ops";
    tile.append(item, ops);
    return tile;
  };
  const makeRailDoc = (nodes: TestElement[]) => {
    const body = new TestElement("body");
    body.dataset.projectPluginRevision = "rev-1";
    const container = new TestElement("div");
    container.className = "plugin-rail-items";
    container.append(...nodes);
    body.append(container);
    return { body, container };
  };

  const live = makeRailDoc([makeTile("alpha"), makeTile("beta")]);
  let nextDoc = makeRailDoc([makeTile("alpha"), makeTile("beta", true)]);
  const readers = new Set<{ frame: (event: { seq: number; kind: string; partition_id?: string | null }) => void }>();
  const streamKey = JSON.stringify(["molis-work-events", undefined, "/api/events"]);
  const streams = new Map([[streamKey, { readers, rendered: new Set(), catchUp() {}, start() {}, stop() {}, reconnect() {} }]]);
  let pageCursor = "00000000-0000-0000-0000-000000000002:2";
  let pageReads = 0;
  let nextRequest: (() => Promise<string>) | null = null;
  const toasts: unknown[] = [];

  const doc = {
    body: live.body,
    querySelector: (selector: string) => {
      if (selector === ".plugin-rail-items") return live.container;
      if (selector === 'meta[name="molis-work-event-cursor"]') return { content: "00000000-0000-0000-0000-000000000001:40" };
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag: string) => new TestElement(tag),
    importNode: (node: TestElement, deep: boolean) => node.cloneNode(deep),
    dispatchEvent: () => true,
  };

  const membershipCtx: Record<string, unknown> = {
    document: doc,
    window: { molisShellStreams: streams, addEventListener() {}, removeEventListener() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CustomEvent: class {
      type: string;
      detail?: unknown;
      constructor(type: string, detail?: unknown) { this.type = type; this.detail = detail; }
    },
    DOMParser: class {
      parseFromString() {
        return {
          body: nextDoc.body,
          querySelector: (s: string) => s === ".plugin-rail-items" ? nextDoc.container : s === 'meta[name="molis-work-event-cursor"]' ? { content: pageCursor } : null,
          querySelectorAll: () => [],
        };
      }
    },
    molisWorkRequest: async () => {
      pageReads++;
      if (nextRequest) {
        const run = nextRequest;
        nextRequest = null;
        return run();
      }
      return "<html></html>";
    },
    t: { text: (key: string) => key },
  };
  membershipCtx.globalThis = membershipCtx;
  const factory = runInNewContext("(" + PLUGIN_MEMBERSHIP_FACTORY_SCRIPT + ")", membershipCtx);
  factory({ projectId: "proj-1", route: (p: string) => p, translate: (k: string) => k, showToast: (msg: unknown) => toasts.push(msg) });
  const sseFrame = [...readers][0]?.frame;
  assert.ok(sseFrame);

  // 1. Host restarts (new epoch, low seq) and the immediate reset follow() fails transiently.
  nextRequest = async () => { throw new Error("host restarting"); };
  sseFrame!({ seq: 1, kind: "reset" });
  await settle();
  await settle();
  assert.equal(pageReads, 1);
  assert.equal(toasts.length, 1);

  // Next external directory change in the new epoch has seq 2 (< old epoch's 40): must NOT be dropped.
  sseFrame!({ seq: 2, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();
  assert.equal(pageReads, 2, "new-epoch directory frame after failed reset must trigger follow()");
  assert.equal(live.container.children[1]?.classList.contains("is-available"), true, "removed plugin updated after new-epoch directory frame");

  // Echo dedup still works within the new epoch.
  sseFrame!({ seq: 2, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();
  assert.equal(pageReads, 2, "same-epoch seq already followed is skipped");

  // 2. A pre-reset in-flight follow() finishing after reset must not clobber followedSeq with old-epoch high seq.
  const inflight = Promise.withResolvers<string>();
  let failResetFollow = false;
  pageCursor = "00000000-0000-0000-0000-000000000002:99";
  nextRequest = () => inflight.promise;
  sseFrame!({ seq: 3, kind: "directory", partition_id: "proj-1" });
  await settle();
  assert.equal(pageReads, 3);

  // Reset arrives while seq 3 read is still in-flight, and the reset's follow-up fetch fails transiently.
  failResetFollow = true;
  sseFrame!({ seq: 1, kind: "reset" });
  nextRequest = async () => {
    if (failResetFollow) {
      failResetFollow = false;
      throw new Error("still restarting");
    }
    return "<html></html>";
  };
  inflight.resolve("<html></html>");
  await settle();
  await settle();
  await settle();
  assert.equal(pageReads, 4);

  // Now a low-seq frame in epoch 3 (seq 2 < stale 99) must still trigger follow().
  pageCursor = "00000000-0000-0000-0000-000000000003:2";
  nextDoc = makeRailDoc([makeTile("alpha"), makeTile("beta")]);
  sseFrame!({ seq: 2, kind: "directory", partition_id: "proj-1" });
  await settle();
  await settle();
  assert.equal(pageReads, 5, "stale in-flight pre-reset read did not clobber reset followedSeq");
  assert.equal(live.container.children[1]?.classList.contains("is-available"), false);
});

// ---------------------------------------------------------------------------
// 3. Tab-group rename Enter commit + IME composition guards (all 3 inputs)
// ---------------------------------------------------------------------------
test("R3-3 tab-group rename commits on Enter and guards IME composition on rename, allTabsMenu, and model settings", () => {
  const docBody = new TestElement("body");
  const renamed: Array<[string, string, string]> = [];
  let applied = 0, persisted = 0;
  const state = {
    panes: [{ id: "p1", tabs: [], activeTabId: null, groups: [{ id: "g1", title: "Old", color: "blue", collapsed: false }] }],
    focusedPaneId: "p1",
    side: { tabs: [] },
  };
  const ops = {
    GROUP_COLORS: ["blue", "red"],
    setGroupTitle: (_s: unknown, p: string, g: string, title: string) => { renamed.push([p, g, title]); },
    setGroupColor: () => {},
    ungroup: () => {},
    closeGroup: () => {},
  };

  const tabMenu = new TestElement("div");
  const sandbox: Record<string, unknown> = {
    document: {
      body: docBody,
      createElement: (tag: string) => new TestElement(tag),
      addEventListener: () => {},
      querySelectorAll: () => [],
    },
    CSS: { escape: (v: string) => v },
    t: { text: (key: string) => key },
    readText: (key: string) => key,
    tabMenu,
    tabMenuAnchor: null,
    innerWidth: 1024,
    innerHeight: 768,
    state, ops,
    paneById: (id: string) => state.panes.find(p => p.id === id) ?? null,
    apply: () => { applied += 1; },
    persist: () => { persisted += 1; },
    onlyMenu: () => {},
    placeMenu: (menu: TestElement) => { menu.showPopover(); },
    GROUP_COLOR: { blue: "blue", red: "red" },
    svg: () => "<svg></svg>",
    keyName: (mac: string) => mac,
    iconOf: () => "file",
    placeOf: () => null,
    pluginGroups: { hueOf: () => "blue", recent: () => [], shows: () => false },
    directory: [],
    failedPlugin: () => false,
    goneRecord: () => false,
    tabLabel: () => "Tab",
    openPlugin: () => {},
    openBeside: () => {},
    activate: () => {},
    focusActiveTab: () => {},
    column: "main",
  };

  const createMenus = runInNewContext(browserExport("shell/tab-workspace-menus", "createMenus"), sandbox);
  const actions = createMenus({...sandbox, panes: sandbox, strip: sandbox, plugins: sandbox, places: sandbox});
  const allTabsMenu = docBody.children.find(child => child.dataset.workspaceAllTabs !== undefined)!;
  const menus = {openGroupMenu: actions.openGroupMenu, tabMenu, allTabsMenu};

  const anchor = new TestElement("button");
  menus.openGroupMenu("p1", "g1", anchor);
  const nameInput = menus.tabMenu.querySelector("input")!;
  assert.ok(nameInput);
  nameInput.value = "  Renamed Group  ";

  // IME composing Enter (isComposing=true OR keyCode=229) must NOT commit or close popover.
  nameInput.dispatch("keydown", { key: "Enter", isComposing: true, keyCode: 13 });
  nameInput.dispatch("keydown", { key: "Enter", isComposing: false, keyCode: 229 });
  assert.deepEqual(renamed, []);
  assert.equal(menus.tabMenu.popoverOpen, true);

  // Real Enter commits trimmed title, hides popover, applies, and persists.
  nameInput.dispatch("keydown", { key: "Enter", isComposing: false, keyCode: 13 });
  assert.deepEqual(renamed, [["p1", "g1", "Renamed Group"]]);
  assert.equal(menus.tabMenu.popoverOpen, false);
  assert.equal(applied, 1);
  assert.equal(persisted, 1);

  // allTabsMenu IME guard: composing Enter / ArrowDown / Escape ignored; normal Enter clicks first item.
  const searchInput = new TestElement("input");
  const item = new TestElement("button");
  item.setAttribute("role", "menuitem");
  menus.allTabsMenu.replaceChildren(searchInput, item);
  menus.allTabsMenu.showPopover();
  menus.allTabsMenu.dispatch("keydown", { key: "Enter", target: searchInput, isComposing: true, keyCode: 13 });
  menus.allTabsMenu.dispatch("keydown", { key: "Enter", target: searchInput, isComposing: false, keyCode: 229 });
  menus.allTabsMenu.dispatch("keydown", { key: "Escape", target: searchInput, isComposing: true, keyCode: 27 });
  assert.equal(item.clicked, 0);
  assert.equal(menus.allTabsMenu.popoverOpen, true);
  menus.allTabsMenu.dispatch("keydown", { key: "Enter", target: searchInput, isComposing: false, keyCode: 13 });
  assert.equal(item.clicked, 1);

  // settings-models.ts IME guard: picker input & detail input ignore isComposing / keyCode 229.
  const modelRoot = new TestElement("div");
  modelRoot.setAttribute("data-model-settings", "");
  const statusEl = new TestElement("p"); statusEl.setAttribute("data-model-status", "");
  const picker = new TestElement("div"); picker.setAttribute("data-model-picker", "");
  const pickerInput = new TestElement("input");
  const pickBtn = new TestElement("button"); pickBtn.setAttribute("data-model-pick", "gpt-5");
  picker.append(pickerInput, pickBtn);
  const detail = new TestElement("div"); detail.setAttribute("data-model-detail", "");
  const nameField = new TestElement("input"); nameField.type = "text";
  const rows = new TestElement("div"); rows.setAttribute("data-model-rows", "");
  const modelIdInput = new TestElement("input"); modelIdInput.setAttribute("data-model-id", "");
  rows.append(modelIdInput);
  const saveBtn = new TestElement("button"); saveBtn.setAttribute("data-model-save", "");
  detail.append(nameField, rows, saveBtn);
  modelRoot.append(statusEl, picker, detail);

  const modelCtx: Record<string, unknown> = {
    document: {
      createElement: (tag: string) => new TestElement(tag),
      createTextNode: (text: string) => text,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    t: { text: (key: string) => key },
    window: { addEventListener: () => {} },
    addEventListener: () => {},
  };
  modelCtx.globalThis = modelCtx;
  const models = settingsClientAsset("/assets/molis-work-settings-models.js");
  assert.ok(models);
  runInNewContext(settingsModule(models), modelCtx).mount(modelRoot, {}, null);

  modelRoot.dispatch("keydown", { key: "Enter", target: pickerInput, isComposing: true, keyCode: 13 });
  modelRoot.dispatch("keydown", { key: "Enter", target: pickerInput, isComposing: false, keyCode: 229 });
  modelRoot.dispatch("keydown", { key: "Enter", target: nameField, isComposing: false, keyCode: 229 });
  assert.equal(modelIdInput.value, "", "IME Enter in picker must not pick a model");
  assert.equal(saveBtn.clicked, 0, "IME Enter (keyCode 229) in detail field must not trigger save");

  modelRoot.dispatch("keydown", { key: "Enter", target: pickerInput, isComposing: false, keyCode: 13 });
  assert.equal(modelIdInput.value, "gpt-5", "non-composing Enter in picker selects the first visible model");
  modelRoot.dispatch("keydown", { key: "Enter", target: nameField, isComposing: false, keyCode: 13 });
  assert.equal(saveBtn.clicked, 1, "non-composing Enter in detail field triggers save");
});

// ---------------------------------------------------------------------------
// 4. CHOOSER_CLIENT_SCRIPT: cached brief refresh failure preserves formatted
//    error & diagnostic ID alongside cached-at timestamp
// ---------------------------------------------------------------------------
test("R3-4 chooser-client preserves formatted error and diagnostic ID when cached brief refresh fails", async () => {
  const arrivalRoot = new TestElement("div");
  arrivalRoot.className = "arrival";
  arrivalRoot.setAttribute("data-screen", "chooser");
  const detail = new TestElement("section"); detail.id = "chooser-detail";
  const list = new TestElement("div"); list.id = "chooser-dir";
  const row = new TestElement("div");
  row.className = "mw-dir-row";
  row.dataset.id = "proj-1";
  row.dataset.name = "Alpha";
  const headline = new TestElement("div"); headline.className = "mw-dir-row__headline";
  row.append(headline);
  list.append(row);
  const search = new TestElement("input"); search.id = "chooser-q";
  const bar = new TestElement("div"); bar.className = "arrival-bar";
  const none = new TestElement("p"); none.setAttribute("data-chooser-none", "");
  const dataNode = new TestElement("script");
  dataNode.id = "arrival-data";
  dataNode.textContent = JSON.stringify({ selected: "proj-1", personalTitle: "Personal", projects: ["proj-1"], loadError: false });

  const makeErrorTemplate = () => {
    const tpl = new TestElement("div");
    const empty = new TestElement("div"); empty.className = "mw-empty mw-empty--error";
    const heading = new TestElement("h2"); heading.textContent = "Summary unavailable";
    const para = new TestElement("p"); para.textContent = "default";
    empty.append(heading, para);
    tpl.append(empty);
    return { content: tpl };
  };

  const sessionMap = new Map<string, string>([["molis-work:arrived", "1"]]);
  const localMap = new Map<string, string>([
    ["molis-work:brief:v1:en:proj-1", JSON.stringify({ html: "<article>Cached Alpha</article>", summary: { project_id: "proj-1", progress_total: 0, waiting: 0 }, at: Date.parse("2026-10-01T08:30:00Z") })],
  ]);

  const doc = {
    documentElement: { lang: "en", dataset: {} },
    body: new TestElement("body"),
    hidden: true,
    getElementById: (id: string) => id === "arrival-data" ? dataNode : null,
    querySelector: (selector: string) => {
      if (selector === '.arrival[data-screen="chooser"]') return arrivalRoot;
      if (selector === "#chooser-detail") return detail;
      if (selector === "#chooser-dir") return list;
      if (selector === "#chooser-q") return search;
      if (selector === ".arrival-bar") return bar;
      if (selector === "[data-chooser-none]") return none;
      if (selector === 'template[data-tpl="error"]') return makeErrorTemplate();
      return null;
    },
    querySelectorAll: () => [],
    createElement: (tag: string) => {
      const node = new TestElement(tag);
      if (tag === "template") Object.assign(node, { content: new TestElement("div") });
      return node;
    },
    importNode: (node: TestElement, deep: boolean) => node.cloneNode(deep),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener: () => {},
  };

  const request = Object.assign(async () => {
    throw Object.assign(new Error("Host timed out"), { diagnosticId: "diag-9981" });
  }, {
    show: (target: TestElement, error: Error & { diagnosticId?: string }) => {
      target.textContent = `${error.message} (${error.diagnosticId})`;
    },
  });

  const ctx: Record<string, unknown> = {
    document: doc,
    NodeFilter: { SHOW_TEXT: 4 },
    window: {
      molisArrival: { mountCaption() {}, typeWordmark() {}, settleWordmark() {}, cascade() {}, arrive() {}, setContent(el: TestElement, html: string) { el.innerHTML = html; } },
      addEventListener: () => {},
      matchMedia: () => ({ matches: false }),
    },
    location: { pathname: "/", search: "", hash: "" },
    history: { state: null, replaceState: () => {} },
    sessionStorage: { getItem: (k: string) => sessionMap.get(k) ?? null, setItem: (k: string, v: string) => sessionMap.set(k, v) },
    localStorage: { getItem: (k: string) => localMap.get(k) ?? null, setItem: (k: string, v: string) => localMap.set(k, v) },
    molisWorkRequest: request,
    AbortController,
    setTimeout: (fn: () => void) => { queueMicrotask(fn); return 1; },
    setInterval: () => 1,
    clearTimeout: () => {},
    t: { text: pageText("en") },
  };
  ctx.globalThis = ctx;

  runInNewContext(CHOOSER_CLIENT_SCRIPT, ctx)({ receipts() {} });
  await settle();
  await settle();

  const notice = detail.children[0];
  assert.ok(notice, "prepended error banner onto cached brief");
  const paragraphs = notice.querySelectorAll("p");
  assert.equal(paragraphs.length, 2, "keeps error paragraph and appends cached-at paragraph separately");
  assert.match(paragraphs[0]!.textContent, /Host timed out \(diag-9981\)/, "formatted error and diagnostic ID are preserved");
  assert.equal(paragraphs[1]!.hasAttribute("data-brief-cached-at"), true);
  assert.match(paragraphs[1]!.textContent, /Showing the copy saved at/, "cached-at timestamp note is rendered");
});

// ---------------------------------------------------------------------------
// 6a. Toolbar: unknown group.intent & prototype keys fall back safely
// ---------------------------------------------------------------------------
test("R3-6a context-bar viewOf falls back cleanly for unknown or prototype group intents", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const translated: string[] = [];
  const text = (key: string) => {
    assert.equal(typeof key, "string", "t.text must never receive undefined");
    translated.push(key);
    return `T:${key}`;
  };

  const out = {
    judgment: null,
    receipt: { fallback: "none" },
    plan: {
      context_id: "ctx-1",
      primary: [],
      emphasis: null,
      candidates: [{ key: "a1", title: "Action 1", available: true, source: { provider_id: "p1" }, provider_title: "P1" }],
      more: [
        { intent: "understand", keys: ["a1"] },
        { intent: "future_custom_intent", title: "Custom Group", keys: ["a1"] },
        { intent: "unknown_no_title", keys: ["a1"] },
        { intent: "toString", keys: ["a1"] },
      ],
    },
  };
  const body = new TestElement("body");
  const document = Object.assign(new TestElement("document"), { body, createElement: (tag: string) => new TestElement(tag) });
  const mount = runInNewContext(`(${CONTEXT_ACTIONS_FACTORY_SCRIPT})`, {
    document, window: new EventTarget(), Element: TestElement, AbortController, Date, setTimeout, clearTimeout, setInterval, clearInterval,
    addEventListener() {}, MutationObserver: class { observe() {} }, matchMedia: () => ({ matches: false }),
    innerWidth: 1440, getSelection: () => null, molisWorkRequest: async () => out, t: { text },
  });
  mount({ translate: text, route: (path: string) => path, showToast: assert.fail });
  document.dispatch("molis:surface-focus", { detail: { context_id: "ctx-1", plugin_id: "p1", object: { id: "doc" }, targets: [] } });
  await settle();
  t.mock.timers.tick(350);
  await settle();
  body.querySelector("[data-more]")!.click();
  assert.deepEqual(
    body.querySelectorAll(".mw-ctx-menu__label").slice(0, 4).map(label => label.textContent),
    ["T:workbench.context-bar.group-understand", "Custom Group", "unknown_no_title", "toString"],
  );
  assert.equal(translated.includes("workbench.context-bar.group-understand"), true);
});

// ---------------------------------------------------------------------------
// 6b. pageRequestKey normalizes <8, >80, non-ASCII,
//     whitespace, and punctuation IDs into valid server [A-Za-z0-9-]{8,80} keys
// ---------------------------------------------------------------------------
test("R3-6b assistant pageRequestKey guarantees valid server [A-Za-z0-9-]{8,80} request keys for all message IDs", async () => {
  const { pageRequestKey } = assistantModule("page-messages", { crypto, TextEncoder });
  const serverPattern = /^[A-Za-z0-9-]{8,80}$/;
  // Valid IDs keep the "msg-" prefix verbatim.
  assert.equal(await pageRequestKey("abcd"), "msg-abcd");
  assert.equal(await pageRequestKey("item-1234-AZ"), "msg-item-1234-AZ");

  // Short (<8 total), long (>80 total), colon/underscore, whitespace, and non-ASCII IDs hash into "msgv1-".
  for (const weird of ["a", "123", "x".repeat(80), "card:123", "msg_1", "hello world", "中文消息", "msg-v1:🚀"]) {
    const key = await pageRequestKey(weird);
    assert.match(key, /^msgv1-[0-9a-f]{64}$/, `expected SHA-256 msgv1 key for ${JSON.stringify(weird)}`);
    assert.match(key, serverPattern, `key for ${JSON.stringify(weird)} must satisfy server regex`);
    assert.equal(await pageRequestKey(weird), key, "hashing must stay deterministic for idempotent retries");
  }
  assert.notEqual(await pageRequestKey("a"), await pageRequestKey("b"));
});

// ---------------------------------------------------------------------------
// 6c. browser/account.ts: inline errors set data-error & empty capabilities
//     throws coded account.invalid_configuration in entry mode
// ---------------------------------------------------------------------------
test("R3-6c browser account script marks inline errors with data-error and shows localized configuration error on empty methods", async () => {
  const bundle = readFileSync(new URL("../apps/workbench/dist/account-client.js", import.meta.url), "utf8");

  async function mountAccount(options: { methods: string[]; popupReturnsNull?: boolean }) {
    const docListeners = new Map<string, Array<(event: any) => void>>();
    const entry = new TestElement("div"); entry.className = "login-body";
    const trigger = new TestElement("button"); trigger.setAttribute("data-unified-account-link", "");
    const status = new TestElement("p"); status.setAttribute("data-account-entry-status", "");
    entry.append(trigger, status);

    const ctx: Record<string, unknown> = {
      Element: TestElement,
      HTMLDialogElement: class {},
      document: {
        visibilityState: "visible",
        body: entry,
        createElement: (tag: string) => new TestElement(tag),
        createElementNS: (_namespace: string, tag: string) => new TestElement(tag),
        createTextNode: (text: string) => text,
        querySelector: (selector: string) => selector === "[data-unified-account-link]" ? trigger : selector === ".login-body" ? entry : null,
        querySelectorAll: () => [],
        addEventListener: (type: string, fn: (event: any) => void) => (docListeners.get(type) ?? docListeners.set(type, []).get(type)!).push(fn),
      },
      window: {
        open: () => options.popupReturnsNull ? null : { opener: {}, location: { replace() {} }, close() {}, closed: false },
      },
      location: { href: "http://127.0.0.1/?accountLogin=nonce1&accountEntry=1", origin: "http://127.0.0.1" },
      URL,
      FormData: class {
        private readonly entries = new Map<string, string>();
        constructor(form: TestElement) {
          for (const input of form.querySelectorAll("input")) if (input.name) this.entries.set(input.name, input.value);
        }
        has(name: string) { return this.entries.has(name); }
        get(name: string) { return this.entries.get(name) ?? null; }
      },
      t: { text: pageText("en") },
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      molisWorkRequest: Object.assign(async (path: string) => {
        if (path === "/api/account/session") return { data: { state: "ANONYMOUS" } };
        if (path === "/api/account/auth/capabilities") return { data: { methods: options.methods } };
        throw new Error(`unexpected request ${path}`);
      }, { show: showFailureWords }),
    };
    ctx.globalThis = ctx;
    runInNewContext(bundle, ctx);
    for (const fn of docListeners.get("click") ?? []) fn({ target: trigger, preventDefault() {} });
    await settle();
    await settle();
    const panel = entry.querySelector(".account-dialog")!;
    return {
      panel,
      status,
      message: panel.querySelector(".account-message")!,
      form: panel.querySelector("form")!,
      social: panel.querySelector(".account-social")!,
      modes: panel.querySelector(".account-modes")!,
    };
  }

  // Empty methods in entry mode -> coded account.invalid_configuration + data-error + 重试 and nothing else in the form.
  const empty = await mountAccount({ methods: [] });
  assert.equal(empty.message.hasAttribute("data-error"), true);
  assert.equal(empty.message.textContent, pageText("en")("workbench.account.account-service-not-configured"));
  assert.deepEqual(empty.form.children.map(child => child.textContent), [pageText("en")("common.control.retry")]);

  // Popup blocked -> data-error set + localized text; password mismatch -> data-error set; mode switch clears data-error.
  const interactive = await mountAccount({ methods: ["ACCOUNT_PASSWORD", "EMAIL_CODE", "GOOGLE"], popupReturnsNull: true });
  const googleBtn = interactive.social.querySelector('[data-method="GOOGLE"]')!;
  googleBtn.click();
  await settle();
  assert.equal(interactive.message.hasAttribute("data-error"), true, "popup blocked sets data-error");
  assert.equal(interactive.message.textContent, pageText("en")("workbench.account.allow-sign-window-open-try-again"));

  // Switch mode clears data-error.
  const signupBtn = interactive.modes.querySelectorAll("button")[1]!;
  signupBtn.click();
  assert.equal(interactive.message.hasAttribute("data-error"), false, "switching mode clears stale data-error");

  // Confirm password mismatch sets data-error.
  const pwd = new TestElement("input"); pwd.name = "password"; pwd.value = "secret-1";
  const confirm = new TestElement("input"); confirm.name = "confirm"; confirm.value = "secret-2";
  interactive.form.append(pwd, confirm);
  interactive.form.dispatch("submit");
  await settle();
  assert.equal(interactive.message.hasAttribute("data-error"), true, "password mismatch sets data-error");
  assert.equal(interactive.message.textContent, pageText("en")("workbench.account.passwords-do-not-match"));
});

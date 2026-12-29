import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { EvaluationRoundView } from "@molis-ai/molis-work-contracts/services/evaluation";

type LocaleEntry = string | { plural_arg: string; forms: Record<string, string> };
type LocaleTable = Record<string, LocaleEntry>;

function loadLocale(locale: "en" | "zh" | "ja"): (key: string, params?: Record<string, unknown>) => string {
  const raw = JSON.parse(
    readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8"),
  ) as { messages: LocaleTable };
  const strings = raw.messages;
  return (key: string, params?: Record<string, unknown>) => {
    const entry = strings[key];
    assert.ok(entry !== undefined, `missing locale key ${key} in ${locale}`);
    const template = typeof entry === "string"
      ? entry
      : Number(params?.[entry.plural_arg] ?? 0) === 1 && entry.forms.one
        ? entry.forms.one
        : (entry.forms.other ?? Object.values(entry.forms)[0] ?? "");
    return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
      const value = params?.[name];
      if (value && typeof value === "object" && "kind" in value) {
        const spec = value as { kind: string; number?: number; at?: string; style?: string };
        if (spec.kind === "number") {
          return new Intl.NumberFormat(
            locale,
            spec.style === "compact" ? { notation: "compact" } : spec.style === "percent" ? { style: "percent" } : undefined,
          ).format(spec.number ?? 0);
        }
        if (spec.kind === "date") return spec.at ?? "";
      }
      return String(value ?? "");
    });
  };
}

const flush = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

const unescapeAttr = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

const kebabToCamel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

type Listener = (event: FakeEvent) => void;

class FakeEvent {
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
    this.children = [];
    this.text = "";
    const parsed = parseHtml(html, this.doc);
    for (const child of parsed.children) this.append(child);
    this.text = parsed.text;
  }
  get textContent(): string {
    return this.children.length ? this.children.map((c) => c.textContent).join("") : this.text;
  }
  set textContent(value: string) {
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
  checkVisibility() { return true; }
  getBoundingClientRect() { return { left: 24, top: 80, right: 140, bottom: 112, width: 116, height: 32 }; }
  get offsetHeight() { return 120; }
  get offsetWidth() { return 240; }
  focus() { this.doc.activeElement = this; }
  click() {
    this.doc.dispatch(this, new FakeEvent("click", { target: this, bubbles: true }));
    this.doc.dispatch(this, new FakeEvent("change", { target: this, bubbles: false }));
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

class FakeDocument {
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

function installDom(locale: "en" | "zh" | "ja" = "en") {
  const doc = new FakeDocument();
  const translate = loadLocale(locale);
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
  g.t = { text: translate };
  g.say = { text: (v: { key: string; args?: Record<string, unknown> }) => translate(v.key, v.args) };
  g.format = { number: (v: number) => new Intl.NumberFormat(locale).format(v) };
  g.molisWorkSubscribeShellEvents = () => ({ close() {} });
  g.molisAnchoredMenu = false;
  const toast = doc.createElement("div");
  toast.setAttribute("data-settings-toast", "");
  doc.body.append(toast);
  return { doc, translate };
}

function sampleRound(overrides: Partial<EvaluationRoundView> = {}): EvaluationRoundView {
  return {
    round_id: "r-1",
    scope: { kind: "all" },
    times: 1,
    state: "completed",
    started_at: "2026-12-10T08:00:00.000Z",
    ended_at: "2026-12-10T08:02:00.000Z",
    platform_version: "0.0.0",
    model: { provider_id: "p1", model_id: "m1", provider_name: "Test" },
    tally: { total: 2, passed: 2, failed: 0, unknown: 0 },
    usage: {
      elapsed_ms: 120_000,
      timed_runs: 2,
      model_requests: 2,
      requests_without_usage: 2,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      matched_prompt_tokens: 0, matched_cache_read_tokens: 0, requests_without_cache_pair: 2,
    },
    ...overrides,
  } as EvaluationRoundView;
}

test("evaluation cold start disables empty model/against tokens, gates ?draft on evaluation permission, and avoids displaying 0 for unreported usage", async () => {
  const { doc, translate } = installDom("en");
  const toasts: unknown[] = [];
  let evaluationAllowed = false;
  let draftCalls = 0;
  let rounds: EvaluationRoundView[] = [];
  const request = Object.assign(
    async (path: string) => {
      if (path === "/api/observation/settings") return { uses: { evaluation: evaluationAllowed } };
      if (path === "/api/observation/settings/set") { evaluationAllowed = true; return { uses: { evaluation: true } }; }
      if (path === "/api/evaluation/rounds/list") return { rounds, next_cursor: null };
      if (path === "/api/evaluation/rounds/get") return { round: rounds[0], sets: [], questions: [] };
      if (path === "/api/evaluation/samples/list") return { samples: [], results: {} };
      if (path === "/api/evaluation/experiments/list") return { experiments: [] };
      if (path === "/api/evaluation/samples/draft") {
        draftCalls += 1;
        return { materials: [], capabilities: [], missing: [] };
      }
      if (path === "/api/assistant/works/work-1") {
        return { rounds: [{ run_id: "run-1", text: "Check report", materials: [], started_at: "2026-12-10T08:00:00.000Z" }] };
      }
      throw new Error(`unexpected request: ${path}`);
    },
    { toast: (_target: unknown, error: unknown, fallback: string) => { toasts.push({ error, fallback }); } },
  );
  (globalThis as Record<string, unknown>).molisWorkRequest = request;

  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");

  // 1) ?draft must not bypass records-off, and must open once allowed.
  const root = doc.createElement("section");
  root.setAttribute("data-ev-models", "[]");
  root.setAttribute("data-ev-draft", "personal:work-1:run-1");
  const body = doc.createElement("div");
  body.setAttribute("data-ev-body", "");
  root.append(body);
  doc.body.append(root);
  mountEvaluation(root as unknown as HTMLElement);
  await flush(12);
  assert.equal(draftCalls, 0, "samples/draft must not be called while work records for evaluation are off");
  assert.equal(root.querySelector("[data-ev-side]"), null, "draft form must stay closed while records are off");
  const allowBtn = root.querySelector("[data-ev-allow]");
  assert.ok(allowBtn);
  allowBtn.click();
  await flush(16);
  assert.equal(draftCalls, 1, "allowing evaluation opens the pending ?draft");
  assert.ok(root.querySelector("[data-ev-side]"), "draft side panel opened after permission granted");

  // 2) Cold start: 0 models and 0 comparable rounds disable dead dropdown tokens.
  const coldRoot = doc.createElement("section");
  coldRoot.setAttribute("data-ev-models", "[]");
  const coldBody = doc.createElement("div");
  coldBody.setAttribute("data-ev-body", "");
  coldRoot.append(coldBody);
  doc.body.append(coldRoot);
  mountEvaluation(coldRoot as unknown as HTMLElement);
  await flush(12);
  const modelToken = coldRoot.querySelector('[data-ev-pick="model"]')!;
  const againstToken = coldRoot.querySelector('[data-ev-pick="against"]')!;
  const timesToken = coldRoot.querySelector('[data-ev-pick="times"]')!;
  assert.equal(modelToken.hasAttribute("disabled"), true);
  assert.equal(modelToken.hasAttribute("aria-haspopup"), false);
  assert.equal(modelToken.getAttribute("title"), translate("workbench.settings-evaluation.model-none-note"));
  assert.equal(againstToken.hasAttribute("disabled"), true);
  assert.equal(againstToken.hasAttribute("aria-haspopup"), false);
  assert.equal(againstToken.getAttribute("title"), translate("workbench.settings-evaluation.against-none-note"));
  assert.equal(timesToken.hasAttribute("disabled"), false);
  assert.equal(timesToken.getAttribute("aria-haspopup"), "menu");
  modelToken.click();
  assert.equal(doc.querySelector("[data-ev-menu]"), null);

  // 3) Unreported usage shows "–" and no-usage cost summary instead of "0".
  rounds = [sampleRound()];
  const usageRoot = doc.createElement("section");
  usageRoot.setAttribute("data-ev-models", "[]");
  const usageBody = doc.createElement("div");
  usageBody.setAttribute("data-ev-body", "");
  usageRoot.append(usageBody);
  doc.body.append(usageRoot);
  mountEvaluation(usageRoot as unknown as HTMLElement);
  await flush(12);
  const html = usageBody.innerHTML;
  assert.ok(html.includes(translate("workbench.settings-evaluation.cost-last-no-usage", { minutes: { kind: "number", number: 2, style: "decimal" } })));
  assert.match(html, /Average tokens per question<\/td><td class="ev-num">–<\/td>/);
  assert.match(html, /Share of input read from cache<\/td><td class="ev-num">–<\/td>/);

  // 4) Partial usage marks the reported subtotal as partial.
  rounds = [sampleRound({
    usage: { elapsed_ms: 120_000, timed_runs: 2, model_requests: 2, requests_without_usage: 1, input_tokens: 200, output_tokens: 100, cache_read_tokens: 40,
      matched_prompt_tokens: 200, matched_cache_read_tokens: 40, requests_without_cache_pair: 1 },
  } as Partial<EvaluationRoundView>)];
  const partialRoot = doc.createElement("section");
  partialRoot.setAttribute("data-ev-models", "[]");
  const partialBody = doc.createElement("div");
  partialBody.setAttribute("data-ev-body", "");
  partialRoot.append(partialBody);
  doc.body.append(partialRoot);
  mountEvaluation(partialRoot as unknown as HTMLElement);
  await flush(12);
  assert.ok(partialBody.innerHTML.includes(translate("workbench.assistant-side-context.coverage-mark", { mark: translate("workbench.assistant-side-context.partial") })));
  assert.deepEqual(toasts, []);
});

test("evaluation anchored menu delegates to installAnchoredMenu without leaking document pointerdown listeners", async () => {
  const { doc } = installDom("en");
  const { openMenu } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const a1 = doc.createElement("button");
  const a2 = doc.createElement("button");
  doc.body.append(a1, a2);

  let closed1 = 0;
  let closed2 = 0;
  let redrawn = 0;
  let picked = "";

  openMenu(a1 as unknown as HTMLElement, [{ label: "One", chosen: true, choose: () => { picked = "one"; } }], () => { redrawn += 1; }, () => { closed1 += 1; });
  assert.equal(doc.listeners.filter((l) => l.type === "pointerdown").length, 0, "must not attach manual document pointerdown listener");
  const menu = doc.querySelector("[data-ev-menu]")!;
  assert.equal(menu.classList.contains("mw-anchored-menu"), true);
  assert.equal(menu.getAttribute("popover"), "auto");
  assert.equal(a1.getAttribute("popovertarget"), menu.id);
  assert.equal(menu.querySelector('[data-at="0"]')?.getAttribute("role"), "menuitemcheckbox");
  await flush(4);
  assert.equal(a1.getAttribute("aria-expanded"), "true");

  // Opening a second menu closes the first and invokes its closed callback.
  openMenu(a2 as unknown as HTMLElement, [{ label: "Two", note: "Second option", chosen: false, choose: () => { picked = "two"; } }], () => { redrawn += 1; }, () => { closed2 += 1; });
  assert.equal(closed1, 1);
  assert.equal(a1.hasAttribute("popovertarget"), false);
  const menu2 = doc.querySelector("[data-ev-menu]")!;
  assert.equal(a2.getAttribute("popovertarget"), menu2.id);

  // Opening the same anchor again toggles it closed instead of reopening.
  openMenu(a2 as unknown as HTMLElement, [{ label: "Two", chosen: false, choose: () => {} }], () => {}, () => {});
  assert.equal(closed2, 1);
  assert.equal(doc.querySelector("[data-ev-menu]"), null);

  // Choosing an option closes, redraws, and calls closed once.
  let closed3 = 0;
  openMenu(a1 as unknown as HTMLElement, [{ label: "Pick me", chosen: false, choose: () => { picked = "picked"; } }], () => { redrawn += 1; }, () => { closed3 += 1; });
  const item = doc.querySelector('[data-at="0"]')!;
  item.click();
  await flush(4);
  assert.equal(picked, "picked");
  assert.equal(redrawn, 1);
  assert.equal(closed3, 1);
  assert.equal(doc.querySelector("[data-ev-menu]"), null);
  assert.equal(a1.hasAttribute("popovertarget"), false);
});

for (const count of [2, 4]) test(`VUX-28: a menu's own arrow move happens once and unhandled keys still work (${count} items)`, async () => {
  const { doc } = installDom();
  const { openMenu } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const { moveFocusByArrow } = await import("../apps/workbench/src/browser/assistant/stage.js");
  const button = document.createElement("button");
  document.body.append(button);
  const options = Array.from({ length: count }, (_, index) => ({
    label: String(index + 1), chosen: false, choose: () => assert.fail("moving focus must not choose an action"),
  }));
  openMenu(button, options, () => {});
  await flush();
  const menu = document.querySelector<HTMLElement>("[data-ev-menu]")!;
  const items = [...menu.querySelectorAll<HTMLElement>("[data-at]")];
  const key = (key: string) => doc.dispatch(doc.activeElement!, new FakeEvent("keydown", { key, bubbles: true }));
  assert.equal(document.activeElement, items[0]);
  key("ArrowDown");
  assert.equal(document.activeElement, items[1], "the default behavior moves one item");
  key("Home");
  // The Assistant moves focus on its own menu before the same key bubbles up to the shared document.
  menu.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (moveFocusByArrow(items, document.activeElement, event.key)) event.preventDefault();
    }
  });
  key("ArrowDown");
  assert.equal(document.activeElement?.getAttribute("data-at"), "1", "one step down");
  key("ArrowUp");
  assert.equal(document.activeElement, items[0]);
  key("End");
  assert.equal(document.activeElement, items.at(-1));
  key("ArrowDown");
  assert.equal(document.activeElement, items[0]);
  assert.equal(key("Escape").defaultPrevented, false, "Escape is left to the native popover");
  menu.hidePopover();
  await flush();
  assert.equal(document.activeElement, button);
});

test("evaluation form paginates beyond 20 earlier_rounds, stops on cursor cycles, validates empty paste, and catches file.text() errors", async () => {
  const { doc, translate } = installDom("en");
  const toasts: Array<{ error: unknown; fallback: string }> = [];
  const requestedBefore: string[] = [];
  let mode: "deep" | "cycle" = "deep";

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string) => {
      if (path === "/api/evaluation/samples/draft") return { materials: [], capabilities: [], missing: [] };
      if (path === "/api/assistant/works/w1") return { rounds: [], earlier_rounds: "p1" };
      const match = path.match(/\?before=(.+)$/);
      if (match) {
        const cursor = decodeURIComponent(match[1]!);
        requestedBefore.push(cursor);
        if (mode === "cycle") return { rounds: [], earlier_rounds: cursor === "p1" ? "p2" : "p1" };
        const num = Number(cursor.slice(1));
        if (num < 25) return { rounds: [], earlier_rounds: `p${num + 1}` };
        return { rounds: [{ run_id: "run-deep", text: "Deep round", materials: [], started_at: "2026-12-01T00:00:00.000Z" }] };
      }
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: (_target: unknown, error: unknown, fallback: string) => { toasts.push({ error, fallback }); } },
  );

  const { openForm } = await import("../apps/workbench/src/browser/evaluation/form.js");
  const root = doc.createElement("section");
  doc.body.append(root);

  // 1) Deep pagination (> 20 pages) succeeds.
  openForm(root as unknown as HTMLElement, { mode: "from", draft: "personal:w1:run-deep" }, async () => {});
  await flush(80);
  assert.equal(requestedBefore.length, 25);
  assert.equal(root.querySelector("[data-ev-request]")?.value, "Deep round");

  // 2) Cursor cycle stops cleanly and reports round-gone instead of looping forever.
  mode = "cycle";
  requestedBefore.length = 0;
  openForm(root as unknown as HTMLElement, { mode: "from", draft: "personal:w1:run-missing" }, async () => {});
  await flush(20);
  assert.equal(requestedBefore.length, 2);
  assert.equal(toasts.length, 1);
  assert.equal((toasts[0]!.error as Error).message, translate("workbench.settings-evaluation.round-gone"));

  // 3) Empty paste shows validation alert; valid paste adds the material.
  openForm(root as unknown as HTMLElement, { mode: "write" }, async () => {});
  await flush(8);
  root.querySelector("[data-ev-add-material]")!.click();
  doc.querySelector('[data-at="0"]')!.click();
  root.querySelector("[data-ev-paste-add]")!.click();
  assert.equal(root.querySelector('[role="alert"]')?.textContent, translate("workbench.settings-evaluation.paste-required"));
  root.querySelector("[data-ev-paste-title]")!.value = "Notes";
  root.querySelector("[data-ev-paste-text]")!.value = "Body content";
  root.querySelector("[data-ev-paste-add]")!.click();
  assert.equal(root.querySelector('[role="alert"]'), null);
  assert.ok(root.innerHTML.includes("Notes"));

  // 4) file.text() rejection is caught and surfaced via toast.
  const fileFailure = new Error("disk unreadable");
  doc.onCreateElement = (tag, el) => {
    if (tag === "input") el.files = [{ name: "broken.txt", text: () => Promise.reject(fileFailure) }];
  };
  root.querySelector("[data-ev-add-material]")!.click();
  doc.querySelector('[data-at="1"]')!.click();
  await flush(8);
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1]!.error, fileFailure);
});

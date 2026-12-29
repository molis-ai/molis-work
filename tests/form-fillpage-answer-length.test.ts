import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { createFormActionHandlers, FORM_PLUGIN_ID, formActions, formFillPageHtml } from "@molis-ai/molis-work-plugin-form";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import type { FormQuestion, FormRecord } from "@molis-ai/molis-work-plugin-form/contract";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { pageText, pageTextScript, withPageText } from "./fixtures/page-text.js";

// B2 F2 (decision 70): neither the exported fill page nor the workbench's answer fields (src/browser/fields.ts) bound an answer's
// length. The checks below run the handlers of the page that is actually shipped against a minimal DOM, and the workbench client
// bundle the same way, and drive them with long emoji / ASCII / mixed answers: the box keeps what was typed, and the saved answer
// file carries it whole.

type Listener = (event: { preventDefault(): void; stopPropagation(): void; target?: FakeElement }) => void;

/** The few DOM properties the two scripts touch, with listeners that a test can fire itself. */
class FakeElement {
  readonly nodeType = 1;
  readonly children: FakeElement[] = [];
  parent: FakeElement | null = null;
  textContent = "";
  protected rawValue = "";
  get value() { return this.rawValue; }
  set value(next: string) { this.rawValue = String(next ?? ""); }
  type = "";
  name = "";
  id = "";
  htmlFor = "";
  checked = false;
  required = false;
  hidden = false;
  className = "";
  title = "";
  maxLength = -1;
  lang = "";
  placeholder = "";
  disabled = false;
  inert = false;
  scrollTop = 0;
  offsetWidth = 0;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  private readonly listeners = new Map<string, Listener[]>();
  readonly classList = {
    add: (name: string) => { if (!this.className.split(/\s+/u).includes(name)) this.className = `${this.className} ${name}`.trim(); },
    remove: (name: string) => { this.className = this.className.split(/\s+/u).filter(item => item && item !== name).join(" "); },
    toggle: () => {},
    contains: (name: string) => this.className.split(/\s+/u).includes(name),
  };
  constructor(readonly tagName: string) {}
  append(...nodes: Array<FakeElement | { textContent: string }>) { for (const node of nodes) this.appendChild(node); }
  appendChild(node: FakeElement | { textContent: string }) { if (node instanceof FakeElement) { node.parent = this; this.children.push(node); } return node; }
  replaceChildren(...nodes: Array<FakeElement | { textContent: string }>) { this.children.length = 0; this.append(...nodes); }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
    if (name.toLowerCase() === "maxlength") this.maxLength = Number(value);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
      (this.dataset as Record<string, string>)[key] = value;
    }
  }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  removeAttribute(name: string) { delete this.attributes[name]; }
  addEventListener(type: string, fn: Listener) { const list = this.listeners.get(type) ?? []; list.push(fn); this.listeners.set(type, list); }
  removeEventListener() {}
  /** Fire what the browser would fire, onto the handlers the page registered. */
  fire(type: string, target: FakeElement = this) {
    const event = { target, preventDefault() {}, stopPropagation() {} };
    for (const fn of this.listeners.get(type) ?? []) fn(event);
    if (type === "submit") this.onsubmit?.(event);
    if (type === "click") this.onclick?.();
  }
  open = false;
  showModal() { this.open = true; }
  close() { this.open = false; }
  onsubmit?: Listener;
  onclick?: () => void;
  hasListeners(type: string) { return (this.listeners.get(type) ?? []).length > 0; }
  querySelectorAll(selector: string) { return descendants(this).filter(node => matchSelector(node, selector)); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  matches(selector: string) { return matchSelector(this, selector); }
  closest(selector: string) { let node: FakeElement | null = this; while (node) { if (matchSelector(node, selector)) return node; node = node.parent; } return null; }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  get previousElementSibling(): FakeElement | null {
    if (!this.parent) return null;
    const index = this.parent.children.indexOf(this);
    return index > 0 ? this.parent.children[index - 1] ?? null : null;
  }
  prepend(...nodes: FakeElement[]) {
    for (const node of [...nodes].reverse()) {
      node.remove();
      node.parent = this;
      this.children.unshift(node);
    }
  }
  after(...nodes: FakeElement[]) {
    if (!this.parent) return;
    let index = this.parent.children.indexOf(this) + 1;
    for (const node of nodes) {
      node.remove();
      node.parent = this.parent;
      this.parent.children.splice(index++, 0, node);
    }
  }
  replaceWith(...nodes: FakeElement[]) {
    if (!this.parent) return;
    const parent = this.parent;
    const index = parent.children.indexOf(this);
    if (index < 0) return;
    parent.children.splice(index, 1);
    this.parent = null;
    let offset = index;
    for (const node of nodes) {
      node.remove();
      node.parent = parent;
      parent.children.splice(offset++, 0, node);
    }
  }
  reset() { for (const node of descendants(this)) if (node instanceof FakeInput || node instanceof FakeTextarea) node.value = ""; }
  click() {}
  focus() {}
  scrollIntoView() {}
  /** The module builds its own workbench and question rows. Parse their fields into the test document. */
  set innerHTML(html: string) {
    this.children.length = 0;
    const stack: FakeElement[] = [this];
    for (const token of html.matchAll(/<\/?([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gu)) {
      const [raw, tag, attributes, text] = token;
      if (text !== undefined) { if (text.trim()) stack.at(-1)!.textContent += text; continue; }
      if (!tag) continue;
      if (raw.startsWith("</")) { if (stack.length > 1) stack.pop(); continue; }
      const node = createFakeElement(tag);
      for (const attribute of attributes!.matchAll(/([\w:-]+)(?:="([^"]*)")?/gu)) node.setAttribute(attribute[1]!, attribute[2] ?? "");
      stack.at(-1)!.appendChild(node);
      if (!["input", "br", "img"].includes(tag.toLowerCase()) && !raw.endsWith("/>")) stack.push(node);
    }
  }
  get innerHTML() { return ""; }
}
class FakeInput extends FakeElement {
  constructor() { super("input"); }
  override get value() { return this.rawValue; }
  override set value(next: string) { this.rawValue = String(next ?? "").replace(/[\r\n]/gu, ""); }
}
class FakeTextarea extends FakeElement {
  rows = 2;
  constructor() { super("textarea"); }
  override get value() { return this.rawValue; }
  override set value(next: string) { this.rawValue = String(next ?? "").replace(/\r\n?/gu, "\n"); }
}
class FakeSelect extends FakeElement { constructor() { super("select"); } }
class FakeLabel extends FakeElement { constructor() { super("label"); } }
class FakeOption { constructor(readonly text: string, readonly value: string) {} }
const createFakeElement = (tag: string): FakeElement => tag === "input" ? new FakeInput() : tag === "textarea" ? new FakeTextarea() : tag === "select" ? new FakeSelect() : tag === "label" ? new FakeLabel() : new FakeElement(tag);
class FakeBlob { static made: FakeBlob[] = []; constructor(readonly parts: unknown[]) { FakeBlob.made.push(this); } }

const descendants = (root: FakeElement): FakeElement[] => root.children.flatMap(child => [child, ...descendants(child)]);

/** The one attribute-looking value a selector may test; properties the scripts assign (type, dataset) count as attributes. */
const attribute = (node: FakeElement, name: string): string | undefined => {
  if (name.startsWith("data-")) {
    const key = name.slice(5).replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
    return (node.dataset as Record<string, string>)[key];
  }
  return node.attributes[name] ?? (name === "type" ? (node.type || undefined) : undefined);
};

const matchOne = (node: FakeElement, raw: string): boolean => {
  let rest = raw.trim();
  const tag = /^([a-zA-Z][\w-]*)/u.exec(rest);
  if (tag) { if (node.tagName.toLowerCase() !== tag[1]!.toLowerCase()) return false; rest = rest.slice(tag[1]!.length); }
  while (rest.length) {
    const not = /^:not\(([^)]*)\)/u.exec(rest);
    if (not) { if (matchOne(node, not[1]!)) return false; rest = rest.slice(not[0].length); continue; }
    if (rest.startsWith(":focus")) return false;
    if (rest.startsWith(":checked")) { if (!node.checked) return false; rest = rest.slice(":checked".length); continue; }
    const attr = /^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/u.exec(rest);
    if (attr) { const got = attribute(node, attr[1]!); if (got === undefined) return false; if (attr[2] !== undefined && got !== attr[2]) return false; rest = rest.slice(attr[0].length); continue; }
    const cls = /^\.([\w-]+)/u.exec(rest);
    if (cls) { if (!node.className.split(/\s+/u).includes(cls[1]!)) return false; rest = rest.slice(cls[0].length); continue; }
    return false;
  }
  return true;
};
const matchSelector = (node: FakeElement, selector: string) => selector.split(",").some(part => matchOne(node, part));

/** A page document: the ids the page script reaches for, and the nodes it builds children under. */
const pageDocument = (dataJson: string) => {
  const byId = new Map<string, FakeElement>();
  const node = (id: string, tag = "div") => { const element = new FakeElement(tag); element.id = id; byId.set(id, element); return element; };
  const documentElement = node("html", "html"), body = node("body", "body");
  const form = node("f", "form"), questions = node("qs"), error = node("e", "p"), title = node("t", "h1"), lede = node("d", "p");
  const go = node("go", "button"), hint = node("h", "p"), ok = node("ok"), okTitle = node("okt", "h1"), okLede = node("okd", "p"), again = node("again", "button");
  const data = node("form-data", "script"); data.textContent = dataJson;
  form.append(title, lede, questions, error, go, hint);
  ok.append(okTitle, okLede, again);
  body.append(form, ok, node("foot", "p"));
  const document = {
    documentElement, body,
    createElement: (tag: string) => createFakeElement(tag),
    createTextNode: (text: string) => ({ textContent: text }),
    getElementById: (id: string) => byId.get(id) ?? descendants(body).find(element => element.id === id) ?? null,
  };
  return { document, byId: (id: string) => byId.get(id)! };
};

/** Run the complete script the exported fill page ships, against the stub document above. */
const runFillPage = (form: FormRecord) => {
  const html = withPageText("zh", ["form"], () => formFillPageHtml(form));
  const dataJson = /<script id="form-data" type="application\/json">([\s\S]*?)<\/script>/u.exec(html)?.[1];
  const script = /<script>\n([\s\S]*?)\n<\/script>\s*<\/body>/u.exec(html)?.[1];
  assert.ok(dataJson && script, "the page ships its data and its script");
  const page = pageDocument(dataJson);
  const revoked: string[] = [];
  const context = vm.createContext({ document: page.document, navigator: { language: "zh-CN" }, crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000000" },
    Blob: FakeBlob, URL: { createObjectURL: () => "blob:fixture", revokeObjectURL: (url: string) => revoked.push(url) }, Option: FakeOption });
  vm.runInContext(script, context, { filename: "fillpage.js" });
  const input = page.byId("qs").querySelectorAll("textarea")[0];
  assert.ok(input instanceof FakeTextarea, "the page built a multiline textarea answer box");
  return { html, input, error: page.byId("e"), form: page.byId("f"), done: page.byId("ok"), again: page.byId("again"), revoked };
};

/** The slice of UiClientScope the Form page scripts use: `own` hands back the release that fill-page.ts calls when its tab closes. */
const fakeScope = (lifetime: AbortController) => ({
  get alive() { return !lifetime.signal.aborted; },
  signal: lifetime.signal,
  own(cleanup: () => void) {
    lifetime.signal.addEventListener("abort", cleanup, { once: true });
    return () => lifetime.signal.removeEventListener("abort", cleanup);
  },
});
/** Mount the same browser module in an empty document and open a form from its list. */
const runWorkbenchFillPage = async (record: FormRecord, lifetime: AbortController, ports?: {
  locale: "zh" | "en" | "ja";
  submit(body: Record<string, unknown>): Promise<unknown>;
  results(): Promise<unknown>;
  confirm(title: string): boolean;
}) => {
  const locale = ports?.locale ?? "zh";
  const bench = new FakeElement("section");
  const requests: Array<{ method: string; path: string }> = [];
  const document = {
    querySelector: (selector: string) => bench.querySelector(selector),
    createElement: (tag: string) => createFakeElement(tag),
    createTextNode: (text: string) => ({ textContent: text }),
    addEventListener() {},
    body: new FakeElement("body"), documentElement: new FakeElement("html"),
  };
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const window = {
    addEventListener(type: string, fn: (event: unknown) => void) { const list = listeners.get(type) ?? []; list.push(fn); listeners.set(type, list); },
    dispatchEvent(event: { type: string }) { for (const fn of listeners.get(event.type) ?? []) fn(event); },
    molisReflow: undefined,
  };
  const molisWorkRequest = Object.assign(async (url: string, init?: { method?: string; body?: string | Record<string, unknown> }) => {
    const method = init?.method ?? "GET";
    requests.push({ method, path: url });
    const path = new URL(url, "http://localhost").pathname;
    if (ports && path.endsWith("/results")) return ports.results();
    if (method === "POST" && init?.body) {
      const parsed = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : init.body;
      if (ports && path.endsWith("/submit")) return ports.submit(parsed);
      return { form: { ...record, ...parsed, version: record.version + 1 } };
    }
    if (method === "GET" && url.includes("/forms/")) return { form: record };
    if (method === "GET") return { items: [record], next_cursor: null, ai_available: false };
    return {};
  }, { show: (node: FakeElement, _error: unknown, fallback: string) => { node.textContent = fallback; } });
  const factory = vm.runInNewContext(`${pageTextScript(locale, "form")}\n(${pageClientScript("form")})`, {
    document, window, molisWorkRequest, setTimeout, clearTimeout, crypto, AbortController, AbortSignal, HTMLElement: FakeElement, HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeTextarea, HTMLLabelElement: FakeLabel, HTMLSelectElement: FakeSelect,
    requestAnimationFrame: (callback: () => void) => callback(),
  }) as (host: unknown) => void;
  factory({ root: bench, scope: fakeScope(lifetime), translate: pageText(locale, "form"), download: async () => true, pluginId: "320281a5-951e-4d88-8059-982a0578e75e", projectId: () => "p",
    route: (path: string) => path, pluginRoute: (path: string) => path,
    confirmBox: async (dialog: FakeElement) => ports?.confirm(dialog.querySelector("[data-confirm-text]")!.textContent) ?? false,
    confirm: async ({ title }: { title: string }) => ports?.confirm(title) ?? false });
  await settle();
  const rows = bench.querySelector("[data-form-rows]")!;
  const preview = bench.querySelector("[data-form-preview]")!;
  const note = bench.querySelector("[data-form-note]")!;
  const row = rows.querySelectorAll("button").find(candidate => candidate.dataset.formId === record.id);
  assert.ok(row, "the workbench list rendered the form");
  bench.fire("click", row);
  await settle();
  const input = preview.querySelectorAll("textarea")[0];
  assert.ok(input instanceof FakeTextarea, `the workbench's own fill fields built a multiline textarea answer box (${note.textContent})`);
  return { bench, input, requests, body: document.body };
};
const settle = async () => { for (let index = 0; index < 20; index += 1) await new Promise(resolve => setImmediate(resolve)); };

const textQuestion = (): FormQuestion => ({ id: "words", title: "备注", type: "text", required: false, order: 0 });

test("B-F2 the shipped fill page and the workbench fields keep a long answer as typed, and the saved answer file carries it whole", async t => {
  const home = await mkdtemp(join(tmpdir(), "form-fillpage-long-"));
  const lifetime = new AbortController();
  t.after(() => { lifetime.abort(); return rm(home, { recursive: true, force: true }); });
  const store = openFormStore(home, "a");
  let form: FormRecord;
  try { form = store.receive("fillpage-long", "长度", [textQuestion()]); }
  finally { store.close(); }

  const page = runFillPage(form);
  const workbench = await runWorkbenchFillPage(form, lifetime);
  for (const field of [page.input, workbench.input]) assert.equal(field.maxLength, -1, "neither native text field limits typing");
  for (const text of ["a".repeat(4001), "🟢".repeat(4001), "第一行\n第二行\n混🟢".repeat(2500)]) {
    page.input.value = text; page.input.fire("input");
    workbench.input.value = text; workbench.input.fire("input");
    assert.equal(page.input.value, text, `the fill page keeps ${[...text].length} characters and newlines as typed`);
    assert.equal(workbench.input.value, text, `the workbench fields keep ${[...text].length} characters and newlines as typed`);
    assert.equal(page.error.textContent, "", "and no length line shows");
  }
  FakeBlob.made.length = 0;
  page.form.fire("submit");
  assert.equal(page.error.textContent, "", "the long answer is not refused on submit");
  const saved = JSON.parse(String(FakeBlob.made.at(-1)?.parts[0])) as { answers: Record<string, string> };
  assert.equal(saved.answers.words, "第一行\n第二行\n混🟢".repeat(2500), "the saved answer file carries the multiline answer whole");
  const retry = page.done.querySelector("a");
  assert.ok(retry && "href" in retry);
  assert.equal(retry.href, "blob:fixture");
  retry.click();
  assert.equal(FakeBlob.made.length, 1, "a second download does not generate a second response");
  assert.deepEqual(page.revoked, []);
  page.again.fire("click");
  assert.deepEqual(page.revoked, ["blob:fixture"]);
  assert.equal(page.done.querySelector("a"), null);
});

test("P0-33 (Dec 91): workbench description and AI prompt render as <textarea> and preserve untouched CRLF lines on unrelated saves", async t => {
  const home = await mkdtemp(join(tmpdir(), "form-editor-multiline-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const originalDescription = "第一行说明\r\n第二行说明\r\n第三行保留";
  const store = openFormStore(home, "a");
  let form: FormRecord;
  try {
    form = store.receive("editor-multiline", "多行说明问卷", [{ ...textQuestion(), title: "多行\r\n题干" }]);
    form = store.update(form.id, { description: originalDescription });
  } finally { store.close(); }

  const bench = new FakeElement("section");
  const sentBodies: Array<Record<string, unknown>> = [];
  const document = {
    querySelector: (selector: string) => bench.querySelector(selector),
    createElement: (tag: string) => createFakeElement(tag),
    createTextNode: (text: string) => ({ textContent: text }),
    addEventListener() {},
    body: new FakeElement("body"), documentElement: new FakeElement("html"),
  };
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const window = {
    addEventListener(type: string, fn: (event: unknown) => void) { const list = listeners.get(type) ?? []; list.push(fn); listeners.set(type, list); },
    dispatchEvent(event: { type: string }) { for (const fn of listeners.get(event.type) ?? []) fn(event); },
    molisReflow: undefined,
  };
  let savedForm = form;
  const failures: unknown[] = [];
  const molisWorkRequest = Object.assign(async (url: string, init?: { method?: string; body?: string | Record<string, unknown> }) => {
    const method = init?.method ?? "GET";
    if (method === "POST" && init?.body) {
      const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : init.body;
      sentBodies.push(body);
      savedForm = { ...savedForm, ...(typeof body.title === "string" ? { title: body.title } : {}), ...(typeof body.description === "string" ? { description: body.description } : {}), version: savedForm.version + 1 };
      return { form: savedForm };
    }
    if (method === "GET" && url.includes("/forms/")) return { form: savedForm };
    if (method === "GET") return { items: [savedForm], next_cursor: null, ai_available: true };
    return {};
  }, { show: (_node: unknown, error: unknown) => { failures.push(error); } });
  const timers: Array<() => void> = [];
  const factory = vm.runInNewContext(`${pageTextScript("zh", "form")}\n(${pageClientScript("form")})`, {
    document, window, molisWorkRequest,
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    crypto, AbortController, AbortSignal, HTMLElement: FakeElement, HTMLInputElement: FakeInput, HTMLTextAreaElement: FakeTextarea,
    HTMLLabelElement: FakeLabel, HTMLSelectElement: FakeSelect,
    requestAnimationFrame: (callback: () => void) => callback(),
  }) as (host: unknown) => void;
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  factory({ root: bench, scope: fakeScope(lifetime), translate: pageText("zh", "form"), download: async () => true, pluginId: "320281a5-951e-4d88-8059-982a0578e75e", projectId: () => "p",
    route: (path: string) => path, pluginRoute: (path: string) => path, confirmBox: async () => false });
  await settle();
  const description = bench.querySelector("[data-form-description]");
  const aiPrompt = bench.querySelector("[data-form-ai-prompt]");
  assert.ok(description instanceof FakeTextarea, "description field must be a <textarea>");
  assert.ok(aiPrompt instanceof FakeTextarea, "AI prompt field must be a <textarea>");
  aiPrompt.value = "要求一\n要求二";
  assert.equal(aiPrompt.value, "要求一\n要求二", "AI prompt preserves newlines");

  const row = bench.querySelector("[data-form-rows]")!.querySelectorAll("button").find(candidate => candidate.dataset.formId === form.id)!;
  bench.fire("click", row);
  await settle();
  assert.equal(description.value, "第一行说明\n第二行说明\n第三行保留", "opening form keeps multiline description");

  // Edit an unrelated field (title): untouched CRLF description must NOT be sent or stripped.
  const titleInput = bench.querySelector("[data-form-title]")!;
  titleInput.value = "改标题不伤说明";
  bench.fire("input", titleInput);
  timers.at(-1)?.();
  await settle();
  assert.deepEqual(failures, [], "saving unrelated title must not trigger any request error");
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0]!.title, "改标题不伤说明");
  assert.deepEqual(Array.from(sentBodies[0]!.edited as string[]), [], "untouched CRLF question title is not edited");
  assert.equal("description" in sentBodies[0]!, false, "untouched CRLF description is omitted from save payload");
  assert.equal(savedForm.description, originalDescription, "stored CRLF description stays intact");
});

for (const source of ["preview", "fill"] as const) test(`A late ${source} receipt leaves later edits in place and a lost reply never duplicates the response`, async t => {
  const home = await mkdtemp(join(tmpdir(), "form-receipt-"));
  const store = openFormStore(home, "p");
  t.after(() => { store.close(); return rm(home, { recursive: true, force: true }); });
  const action = formActions.submit;
  const handlers = createFormActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) });
  const caller = { actor_id: "writer", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions } as const;
  const { actions } = createIsolatedPluginHarness({ plugins: [{ id: FORM_PLUGIN_ID,
    actions: [{ ...action, provider: { provider_id: FORM_PLUGIN_ID, kind: "plugin", title: "Forms" }, availability: { available: true } }],
    invoke: (ref, input, who) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...who, beforeEffect: async () => {} }, input),
  }] });
  for (const locale of ["zh", "en", "ja"] as const) {
    const lifetime = new AbortController();
    t.after(() => lifetime.abort());
    const words = pageText(locale, "form");
    const record = store.publish(store.receive(locale, "Feedback", [textQuestion()]).id);
    const replies = Promise.withResolvers<void>(), finalReply = Promise.withResolvers<void>(), totals = Promise.withResolvers<void>();
    const keys: unknown[] = [], confirmations: string[] = [];
    const { bench, body } = await runWorkbenchFillPage(record, lifetime, {
      locale,
      async submit({ project_id, ...payload }) {
        assert.equal(project_id, "p");
        keys.push(payload.request_id);
        const saved = await actions.invoke(caller, { capability_id: action.capability_id }, { ...payload, id: record.id });
        if (keys.length === 1) throw Object.assign(new Error("Reply lost after commit"), { recovery: "check_result" });
        if (keys.length === 2) await replies.promise;
        if (keys.length === 3) await finalReply.promise;
        return saved;
      },
      async results() {
        if (source === "preview") throw new Error("Results unavailable");
        await totals.promise;
        return { analysis: store.analyze(record.id) };
      },
      confirm(title) { confirmations.push(title); return false; },
    });
    bench.fire("click", bench.querySelector(source === "preview" ? "[data-form-tab=preview]" : "[data-form-fill]")!);
    await settle();
    const area = source === "preview" ? bench.querySelector("[data-form-pane=preview]")! : body.querySelector(".form-fill-sheet")!;
    const answer = area.querySelector("textarea")!;
    const enter = (value: string) => { answer.value = value; bench.fire("input", answer); };
    const stored = () => store.listSubmissions(record.id).map(item => [item.source, item.answers.words]);
    enter("第一份\n  A");
    area.fire("submit");
    await settle();
    assert.deepEqual(stored(), [[source, "第一份\n  A"]]);
    if (source === "preview") bench.fire("click", bench.querySelector("[data-form-back]")!);
    else body.querySelector("dialog")!.fire("cancel");
    await settle();
    assert.deepEqual(confirmations, [words("form.fill.leave-pending")]);
    assert.equal(answer.value, "第一份\n  A");
    assert.equal(area.hidden, false);
    area.fire("submit");
    await settle();
    assert.equal(keys.length, 2);
    assert.ok(keys[0] && keys[0] === keys[1], "retry uses the same request id");
    if (source === "fill") {
      body.querySelector("dialog")!.fire("cancel");
      await settle();
      assert.deepEqual(confirmations, [words("form.fill.leave-pending"), words("form.fill.leave-pending")]);
    }
    enter("后来输入\n  B");
    replies.resolve();
    await settle();
    assert.equal(area.hidden, false);
    assert.equal(area.querySelector("textarea")?.value, "后来输入\n  B");
    assert.deepEqual(stored(), [[source, "第一份\n  A"]]);
    const note = source === "preview" ? bench.querySelector("[data-form-note]") : area.querySelector("[role=status]");
    assert.equal(note?.textContent, words("form.fill.later-edits"));
    area.fire("submit");
    await settle();
    assert.ok(keys[2] && keys[2] !== keys[0]);
    enter("还在改");
    enter("后来输入\n  B");
    finalReply.resolve();
    await settle();
    assert.deepEqual(stored().sort(), [[source, "第一份\n  A"], [source, "后来输入\n  B"]].sort());
    if (source === "preview") {
      assert.equal(area.hidden, true);
      assert.equal(note?.textContent, words("form.result.submitted"));
      assert.equal(bench.querySelector("[data-form-results-retry]")?.hidden, false);
    } else {
      const next = area.querySelectorAll("button").find(item => item.textContent === words("form.fill.next"));
      assert.ok(next, "the receipt does not wait for an unrelated count");
      next.fire("click");
      const nextAnswer = area.querySelector("textarea")!;
      assert.equal(nextAnswer.value, "");
      nextAnswer.value = "下一位";
      totals.resolve();
      await settle();
      assert.equal(area.querySelector("textarea")?.value, "下一位");
    }
    assert.equal(keys.length, 3, "reading results never resubmits");
    lifetime.abort();
  }
});

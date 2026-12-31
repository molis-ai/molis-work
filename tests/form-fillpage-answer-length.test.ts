import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { formFillPageHtml } from "@molis-ai/molis-work-plugin-form";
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
  onsubmit?: Listener | null;
  onclick?: () => void;
  showModal() {}
  /** Fire what the browser would fire, onto the handlers the page registered. */
  fire(type: string, target: FakeElement = this) {
    const event = { target, preventDefault() {}, stopPropagation() {} };
    if (type === "submit") this.onsubmit?.(event);
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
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
  click() { this.onclick?.(); }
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
/** Run the shipped client with the same controls for editing, trial responses and the full-screen page. */
const workbench = async (record: FormRecord, lifetime: AbortController, route?: (path: string, body?: Record<string, unknown>) => unknown) => {
  const bench = new FakeElement("section");
  const document = {
    querySelector: (selector: string) => bench.querySelector(selector),
    createElement: createFakeElement,
    createDocumentFragment: () => new FakeElement("fragment"),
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
  const timers: Array<() => void> = [], failures: unknown[] = [];
  const molisWorkRequest = Object.assign(async (url: string, init?: { body?: Record<string, unknown> }) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path === "/forms") return { items: [record], next_cursor: null, ai_available: true };
    if (!init?.body && path === "/forms/" + record.id) return { form: record };
    return route?.(path, init?.body);
  }, { show: (_node: unknown, error: unknown) => { failures.push(error); } });
  const factory = vm.runInNewContext(`${pageTextScript("zh", "form")}\n(${pageClientScript("form")})`, {
    document, window, molisWorkRequest, Option: FakeOption,
    setTimeout: (fn: () => void) => timers.push(fn), clearTimeout() {},
    crypto, AbortController, AbortSignal, HTMLElement: FakeElement, HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeTextarea, HTMLLabelElement: FakeLabel, HTMLSelectElement: FakeSelect,
    requestAnimationFrame: (callback: () => void) => callback(),
  }) as (host: unknown) => void;
  factory({ root: bench, scope: fakeScope(lifetime), translate: pageText("zh", "form"), download: async () => true, pluginId: "320281a5-951e-4d88-8059-982a0578e75e", projectId: () => "p",
    route: (path: string) => path, pluginRoute: (path: string) => path, confirmBox: async () => false });
  await settle();
  const click = async (selector: string) => {
    const target = bench.querySelector(selector);
    assert.ok(target, selector);
    bench.fire("click", target);
    await settle();
  };
  const open = () => click(`[data-form-id="${record.id}"]`);
  return { bench, body: document.body, open, click, timers, failures };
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
  const { bench, open, click } = await workbench(form, lifetime);
  await open();
  await click("[data-form-tab=preview]");
  const input = bench.querySelector("[data-form-preview]")!.querySelector("textarea");
  assert.ok(input instanceof FakeTextarea, "the trial field is multiline");
  for (const field of [page.input, input]) assert.equal(field.maxLength, -1, "neither native text field limits typing");
  for (const text of ["a".repeat(4001), "🟢".repeat(4001), "第一行\n第二行\n混🟢".repeat(2500)]) {
    page.input.value = text; page.input.fire("input");
    input.value = text; bench.fire("input", input);
    assert.equal(page.input.value, text, `the fill page keeps ${[...text].length} characters and newlines as typed`);
    assert.equal(input.value, text, `the workbench fields keep ${[...text].length} characters and newlines as typed`);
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

for (const source of ["preview", "fill"] as const) test(`Form ${source}: a receipt belongs to the pressed answers and the current respondent`, async t => {
  const home = await mkdtemp(join(tmpdir(), "form-answer-"));
  const lifetime = new AbortController();
  const store = openFormStore(home, "p");
  t.after(() => { lifetime.abort(); store.close(); return rm(home, { recursive: true, force: true }); });
  const form = store.publish(store.receive("meeting", "参会时间", [textQuestion()]).id);
  const receipt = Promise.withResolvers<void>();
  const sent: string[] = [];
  const { bench, body, open, click } = await workbench(form, lifetime, async (path, payload) => {
    if (path.endsWith("/close")) {
      await receipt.promise;
      return { form: store.closeCollection(form.id) };
    }
    if (path.endsWith("/results")) throw new Error("results unavailable");
    if (path !== "/forms/" + form.id + "/submit") throw new Error(path);
    const { answers, request_id, source: from } = payload as { answers: Record<string, string>; request_id: string; source: typeof source };
    sent.push(answers.words!);
    const submission = store.submit(form.id, answers, { requestId: request_id, source: from });
    if (sent.length === 1) throw new Error("reply lost");
    if (sent.length === 2) throw new DOMException("interrupted", "AbortError");
    if (sent.length === 3) await receipt.promise;
    if (sent.length === 4) type("周四");
    if (sent.length === 5) type(answers.words + "\n");
    return { submission };
  });
  await open();
  const trial = source === "preview";
  await click(trial ? "[data-form-tab=preview]" : "[data-form-fill]");
  const sheet = (trial ? bench.querySelector("[data-form-pane=preview]") : body.querySelector("form"))!;
  const button = () => sheet.querySelector(trial ? "[data-form-submit]" : "button[type=submit]")!;
  const type = (value: string) => {
    const input = sheet.querySelector("textarea")!;
    input.value = value;
    (trial ? bench : sheet).fire("input", input);
  };
  const submit = async (value: string) => {
    assert.equal(button().disabled, false);
    type(value);
    sheet.fire("submit");
    await settle();
  };
  const first = "周一\n上午", revised = "周三下午";
  // Rereading a still-empty trial must not discard the answer typed and queued during the read.
  const reloading = trial ? click("[data-form-reload]") : undefined;
  await submit(first);
  await reloading;
  assert.deepEqual(sent, [first]);
  await submit("周二");
  // The preview press waits behind a collection status change. The fill page waits for its own POST.
  if (trial) await click("[data-form-close]");
  await submit(" " + first + " ");
  assert.equal(sent.length, trial ? 2 : 3);
  type(revised);
  receipt.resolve();
  await settle();
  assert.deepEqual(sent, [first, "周二", " " + first + " "]);
  assert.equal(store.analyze(form.id).submission_count, 2, "a retry matches the answer as stored");
  assert.equal(sheet.hidden, false);
  assert.equal(sheet.querySelector("textarea")?.value, revised);
  const note = () => trial ? bench.querySelector("[data-form-note]") : sheet.querySelector("[role=status]");
  const words = pageText("zh", "form");
  assert.equal(note()?.hidden, false);
  assert.equal(note()?.textContent, words("form.fill.edits-unsubmitted"));
  const unsaved = () => JSON.parse(bench.getAttribute("data-assistant-context")!).unsaved;
  if (trial) assert.equal(unsaved(), true);
  await submit(revised);
  assert.equal(sheet.querySelector("textarea")?.value, "周四");
  await submit(first);
  assert.equal(sent.length, 4, "reverting to an acknowledged answer ends this round without another write");
  if (trial) {
    assert.equal(unsaved(), undefined);
    assert.equal(sheet.querySelector("textarea"), null);
    assert.equal(note()?.textContent, words("form.result.submitted"));
    assert.equal(bench.querySelector("[data-form-results-retry]")?.hidden, false);
    await click("[data-form-tab=preview]");
  } else {
    assert.equal(sheet.querySelector("h1")?.textContent, words("form.fill.done-title"));
    sheet.querySelector("button.mw-btn--primary")!.click();
  }
  await submit(revised);
  assert.equal(sent.length, 5);
  assert.equal(sheet.querySelector("textarea"), null, "outer whitespace alone does not leave an unsubmitted change");
  const stored = store.listSubmissions(form.id);
  assert.ok(stored.every(row => row.source === source));
  assert.deepEqual(stored.map(row => row.answers.words).sort(), [first, "周二", revised, revised].sort());
  if (trial) {
    await click("[data-form-tab=preview]");
    const reload = click("[data-form-reload]");
    sheet.fire("submit");
    await reload;
    await settle();
    assert.equal(sent[5], "", "an optional blank answer pressed during reload is submitted too");
    assert.equal(store.analyze(form.id).submission_count, 5);
  }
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

  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const sentBodies: Array<Record<string, unknown>> = [];
  let savedForm = form;
  const { bench, open, timers, failures } = await workbench(form, lifetime, (_path, body) => {
    assert.ok(body);
    sentBodies.push(body);
    savedForm = { ...savedForm, ...(typeof body.title === "string" ? { title: body.title } : {}), ...(typeof body.description === "string" ? { description: body.description } : {}), version: savedForm.version + 1 };
    return { form: savedForm };
  });
  const description = bench.querySelector("[data-form-description]");
  const aiPrompt = bench.querySelector("[data-form-ai-prompt]");
  assert.ok(description instanceof FakeTextarea, "description field must be a <textarea>");
  assert.ok(aiPrompt instanceof FakeTextarea, "AI prompt field must be a <textarea>");
  aiPrompt.value = "要求一\n要求二";
  assert.equal(aiPrompt.value, "要求一\n要求二", "AI prompt preserves newlines");

  await open();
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

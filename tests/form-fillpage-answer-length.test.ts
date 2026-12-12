import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { formFillPageHtml, FORM_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-form";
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
  value = "";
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
  fire(type: string, target: FakeElement = this) { for (const fn of this.listeners.get(type) ?? []) fn({ target, preventDefault() {}, stopPropagation() {} }); }
  hasListeners(type: string) { return (this.listeners.get(type) ?? []).length > 0; }
  querySelectorAll(selector: string) { return descendants(this).filter(node => matchSelector(node, selector)); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  matches(selector: string) { return matchSelector(this, selector); }
  closest(selector: string) { let node: FakeElement | null = this; while (node) { if (matchSelector(node, selector)) return node; node = node.parent; } return null; }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  reset() { for (const node of descendants(this)) if (node instanceof FakeInput) node.value = ""; }
  click() {}
  focus() {}
  scrollIntoView() {}
  /** Only the editor's question rows use innerHTML; parse their tags into stub children so their fields can be found. */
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
class FakeInput extends FakeElement { constructor() { super("input"); } }
class FakeSelect extends FakeElement { constructor() { super("select"); } }
class FakeLabel extends FakeElement { constructor() { super("label"); } }
class FakeOption { constructor(readonly text: string, readonly value: string) {} }
const createFakeElement = (tag: string): FakeElement => tag === "input" ? new FakeInput() : tag === "select" ? new FakeSelect() : tag === "label" ? new FakeLabel() : new FakeElement(tag);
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
    createElement: (tag: string) => tag === "input" ? new FakeInput() : tag === "select" ? new FakeSelect() : tag === "label" ? new FakeLabel() : new FakeElement(tag),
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
  const context = vm.createContext({ document: page.document, navigator: { language: "zh-CN" }, crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000000" },
    Blob: FakeBlob, URL: { createObjectURL: () => "blob:fixture" }, Option: FakeOption });
  vm.runInContext(script, context, { filename: "fillpage.js" });
  const input = page.byId("qs").querySelectorAll("input").find(node => node.type === "text");
  assert.ok(input instanceof FakeInput, "the page built the answer box");
  return { html, input, error: page.byId("e"), form: page.byId("f") };
};

/**
 * Drive the workbench's own Forms page from the build the package ships: `FORM_CLIENT_FACTORY_SCRIPT` is `dist/form-client.js`,
 * the client bundle the workbench mounts (the same build the other exports above come from). It paints the workbench DOM on a
 * stub document, opens a form from its list and hands back the answer box of the form's fill fields (`src/browser/fill-page.ts`
 * → `fields.ts`, bundled). No source file of the package is executed here.
 */
const runWorkbenchFillPage = async (record: FormRecord) => {
  const bench = new FakeElement("div");
  bench.setAttribute("data-form", "workbench");
  const node = (tag: string, attributes: ReadonlyArray<readonly [string, string?]> = [], parent: FakeElement = bench) => {
    const element = createFakeElement(tag);
    for (const [name, value] of attributes) element.setAttribute(name, value ?? "");
    parent.appendChild(element);
    return element;
  };
  node("div", [["data-form", "directory"]]);
  const rows = node("div", [["data-form-rows"]]);
  node("div", [["data-form-empty"]]);
  node("button", [["data-form-more"]]);
  const workspace = node("div", [["data-form-stage-workspace"]]);
  node("h2", [["data-form-editor-title"]], workspace);
  node("span", [["data-form-editor-status"]], workspace);
  node("input", [["data-form-title"]], workspace);
  node("textarea", [["data-form-description"]], workspace);
  node("div", [["data-form-questions"]], workspace);
  node("select", [["data-form-question-type"]], workspace);
  node("textarea", [["data-form-ai-prompt"]], workspace);
  const note = node("p", [["data-form-note"]], workspace);
  const previewForm = node("form", [["data-form-pane", "preview"]], workspace);
  const preview = node("div", [["data-form-preview"]], previewForm);
  node("div", [["data-form-result-summary"]], workspace);
  node("div", [["data-form-result-list"]], workspace);
  node("button", [["data-form-results-more"]], workspace);
  node("div", [["data-form-result-stats"]], workspace);
  node("button", [["data-form-generate-ai"]], workspace);
  node("p", [["data-form-ai-reason"]], workspace);
  node("p", [["data-form-publication-note"]], workspace);
  node("div", [["data-form-draft-ask"]], workspace);

  const requests: Array<{ method: string; path: string }> = [];
  const document = {
    querySelector: (selector: string) => selector === "[data-form=workbench]" ? bench : null,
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
  const molisWorkRequest = async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    requests.push({ method, path: url });
    if (method === "GET" && url.includes("/forms/")) return { form: record };
    if (method === "GET") return { items: [record], next_cursor: null, ai_available: false };
    return {};
  };
  const factory = vm.runInNewContext(`${pageTextScript("zh", "form")}\n(${FORM_CLIENT_FACTORY_SCRIPT})`, {
    document, window, molisWorkRequest, setTimeout, clearTimeout, crypto, HTMLElement: FakeElement, HTMLInputElement: FakeInput,
    HTMLLabelElement: FakeLabel, HTMLSelectElement: FakeSelect, requestAnimationFrame: (callback: () => void) => callback(),
  }) as (host: unknown) => void;
  factory({ scope: { signal: new AbortController().signal }, translate: pageText("zh", "form"), download: async () => {}, pluginId: "320281a5-951e-4d88-8059-982a0578e75e", projectId: () => "p",
    route: (path: string) => path, pluginRoute: (path: string) => path, confirmBox: async () => false });
  await settle();
  const row = rows.querySelectorAll("button").find(candidate => candidate.dataset.formId === record.id);
  assert.ok(row, "the workbench list rendered the form");
  bench.fire("click", row);
  await settle();
  const input = preview.querySelectorAll("input").find(candidate => candidate.type === "text");
  assert.ok(input instanceof FakeInput, `the workbench's own fill fields built the answer box (${note.textContent})`);
  return { input, requests };
};
const settle = async () => { for (let index = 0; index < 20; index += 1) await new Promise(resolve => setImmediate(resolve)); };

const textQuestion = (): FormQuestion => ({ id: "words", title: "备注", type: "text", required: false, order: 0 });

test("B-F2 the shipped fill page and the workbench fields keep a long answer as typed, and the saved answer file carries it whole", async t => {
  const home = await mkdtemp(join(tmpdir(), "form-fillpage-long-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = openFormStore(home, "a");
  let form: FormRecord;
  try { form = store.receive("fillpage-long", "长度", [textQuestion()]); }
  finally { store.close(); }

  const page = runFillPage(form);
  const workbench = await runWorkbenchFillPage(form);
  for (const field of [page.input, workbench.input]) assert.equal(field.maxLength, -1, "neither native text field limits typing");
  for (const text of ["a".repeat(4001), "🟢".repeat(4001), "混🟢".repeat(5000)]) {
    page.input.value = text; page.input.fire("input");
    workbench.input.value = text; workbench.input.fire("input");
    assert.equal(page.input.value, text, `the fill page keeps ${[...text].length} characters as typed`);
    assert.equal(workbench.input.value, text, `the workbench fields keep ${[...text].length} characters as typed`);
    assert.equal(page.error.textContent, "", "and no length line shows");
  }
  FakeBlob.made.length = 0;
  page.form.fire("submit");
  assert.equal(page.error.textContent, "", "the long answer is not refused on submit");
  const saved = JSON.parse(String(FakeBlob.made.at(-1)?.parts[0])) as { answers: Record<string, string> };
  assert.equal(saved.answers.words, "混🟢".repeat(5000), "the saved answer file carries the answer whole");
});

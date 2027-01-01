import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { MiniElement, parseMiniHtml } from "./fixtures/mini-element.js";
import { holdPageRequest } from "./fixtures/page-request.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { createFormActionHandlers, FORM_PLUGIN_ID, formActions, formFillPageHtml } from "@molis-ai/molis-work-plugin-form";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import type { FormQuestion, FormRecord } from "@molis-ai/molis-work-plugin-form/contract";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { pageText, pageTextScript, withPageText } from "./fixtures/page-text.js";

/** Add the form properties and native line endings used by both fill pages. */
class FakeElement extends MiniElement {
  id = "";
  maxLength = -1;
  onsubmit?: (event: { preventDefault(): void }) => void;
  onclick?: () => void;
  constructor(tag: string) {
    super(tag);
    if (tag === "textarea" || tag === "input") {
      let value = "";
      Object.defineProperty(this, "value", {
        get: () => value,
        set(next: string) { value = tag === "input" ? next.replace(/[\r\n]/gu, "") : next.replace(/\r\n?/gu, "\n"); },
      });
    }
  }
  override setAttribute(name: string, value: string) {
    super.setAttribute(name, value);
    if (name.toLowerCase() === "maxlength") this.maxLength = Number(value);
    if (name === "type") this.type = value;
  }
  override set innerHTML(html: string) { this.replaceChildren(...parseMiniHtml(html, createFakeElement).childNodes); }
  override get innerHTML() { return super.innerHTML; }
  override querySelectorAll(selector: string) { return super.querySelectorAll(selector) as FakeElement[]; }
  override querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  appendChild(node: MiniElement) { this.append(node); return node; }
  get previousElementSibling() {
    const nodes = this.parentNode?.children;
    return nodes?.[nodes.indexOf(this) - 1] ?? null;
  }
  prepend(node: MiniElement) { this.insertBefore(node, this.childNodes[0] ?? null); }
  after(node: MiniElement) { this.parentNode?.insertBefore(node, this.nextElementSibling); }
  replaceWith(node: MiniElement) { this.parentNode?.insertBefore(node, this); this.remove(); }
  reset() { for (const node of this.querySelectorAll("input,textarea")) node.value = ""; }
  fire(type: string, target: FakeElement = this) {
    this.dispatchEvent({ type, target });
    if (type === "submit") this.onsubmit?.({ preventDefault() {} });
    if (type === "click") this.onclick?.();
  }
}
class FakeInput extends FakeElement { constructor() { super("input"); } }
class FakeTextarea extends FakeElement { constructor() { super("textarea"); } }
class FakeSelect extends FakeElement {
  constructor() { super("select"); }
  get selectedOptions() { return this.querySelectorAll("option").filter(option => option.value === this.value); }
}
class FakeLabel extends FakeElement { constructor() { super("label"); } }
class FakeOption extends FakeElement { constructor(text: string, value: string) { super("option"); this.textContent = text; this.value = value; } }
const createFakeElement = (tag: string): FakeElement => tag === "input" ? new FakeInput() : tag === "textarea" ? new FakeTextarea() : tag === "select" ? new FakeSelect() : tag === "label" ? new FakeLabel() : new FakeElement(tag);
class FakeBlob { static made: FakeBlob[] = []; constructor(readonly parts: unknown[]) { FakeBlob.made.push(this); } }

const createTextNode = (text: string) => Object.assign(new MiniElement("#text"), { textContent: text });

/** Run the exported script against the controls in the shipped HTML. */
const runFillPage = (form: FormRecord) => {
  const html = withPageText("zh", ["form"], () => formFillPageHtml(form));
  const dataJson = /<script id="form-data" type="application\/json">([\s\S]*?)<\/script>/u.exec(html)?.[1];
  const script = /<script>\n([\s\S]*?)\n<\/script>\s*<\/body>/u.exec(html)?.[1];
  assert.ok(dataJson && script, "the page ships its data and its script");
  const body = new FakeElement("body");
  body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf('<script id="form-data"'));
  const byId = (id: string) => body.querySelector("#" + id)!;
  const document = { body, createElement: createFakeElement, createTextNode,
    getElementById: (id: string) => id === "form-data" ? { textContent: dataJson } : byId(id) };
  const revoked: string[] = [];
  const context = vm.createContext({ document, navigator: { language: "zh-CN" }, crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000000" },
    Blob: FakeBlob, URL: { createObjectURL: () => "blob:fixture", revokeObjectURL: (url: string) => revoked.push(url) }, Option: FakeOption });
  vm.runInContext(script, context, { filename: "fillpage.js" });
  const input = byId("qs").querySelectorAll("textarea")[0];
  assert.ok(input instanceof FakeTextarea, "the page built a multiline textarea answer box");
  return { html, input, error: byId("e"), form: byId("f"), done: byId("ok"), again: byId("again"), revoked };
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
/** Mount the shipped workbench and let the test open a form from its list. */
const mountWorkbench = async (record: FormRecord, lifetime: AbortController, ports: {
  locale?: "zh" | "en" | "ja";
  submit?(body: Record<string, unknown>): Promise<unknown>;
  read?(): Promise<FormRecord>;
  create?(): Promise<FormRecord>;
  close?(): Promise<FormRecord>;
  results?(): Promise<unknown>;
  confirm?(title: string): boolean;
  timers?: Array<() => void>;
  ai_available?: boolean;
} = {}) => {
  const { locale = "zh", ai_available = false, timers } = ports;
  const bench = new FakeElement("section");
  const sentBodies: Array<Record<string, unknown>> = [], failures: unknown[] = [];
  const document = {
    querySelector: (selector: string) => bench.querySelector(selector),
    createElement: (tag: string) => createFakeElement(tag),
    createTextNode,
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
    const path = new URL(url, "http://localhost").pathname;
    if (ports.results && path.endsWith("/results")) return ports.results();
    if (method === "POST" && init?.body) {
      const parsed = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : init.body;
      if (ports.create && path === "/forms") return { form: await ports.create() };
      if (ports.close && path.endsWith("/close")) { record = await ports.close(); return { form: record }; }
      if (ports.submit && path.endsWith("/submit")) return ports.submit(parsed);
      sentBodies.push(parsed);
      record = {
        ...record, version: record.version + 1,
        title: typeof parsed.title === "string" ? parsed.title : record.title,
        description: typeof parsed.description === "string" ? parsed.description : record.description,
      };
      return { form: record };
    }
    if (method === "GET" && url.includes("/forms/")) return { form: await ports.read?.() ?? record };
    if (method === "GET") return { items: [record], next_cursor: null, ai_available };
    return {};
  }, { show: (node: FakeElement, error: unknown, fallback: string) => { failures.push(error); node.textContent = fallback; } });
  const factory = vm.runInNewContext(`${pageTextScript(locale, "form")}\n(${pageClientScript("form")})`, {
    document, window, molisWorkRequest, crypto, AbortController, AbortSignal, HTMLElement: FakeElement, HTMLInputElement: FakeInput,
    setTimeout: timers ? (fn: () => void) => timers.push(fn) : setTimeout, clearTimeout: timers ? () => {} : clearTimeout,
    HTMLTextAreaElement: FakeTextarea, HTMLLabelElement: FakeLabel, HTMLSelectElement: FakeSelect,
    requestAnimationFrame: (callback: () => void) => callback(),
  }) as (host: unknown) => void;
  let refresh!: (event: RefreshEvent) => Promise<void>;
  factory({ root: bench, scope: fakeScope(lifetime), translate: pageText(locale, "form"), download: async () => true, pluginId: "320281a5-951e-4d88-8059-982a0578e75e", projectId: () => "p",
    onRefresh(callback: typeof refresh) { refresh = callback; return () => {}; },
    route: (path: string) => path, pluginRoute: (path: string) => path,
    confirmBox: async (dialog: FakeElement) => ports.confirm?.(dialog.querySelector("[data-confirm-text]")!.textContent) ?? false,
    confirm: async ({ title }: { title: string }) => ports.confirm?.(title) ?? false });
  await settle();
  const click = async (selector: string) => {
    const target = bench.querySelector(selector);
    assert.ok(target, selector);
    bench.fire("click", target);
    await settle();
  };
  const open = async (panel?: "preview" | "fill") => {
    const rows = bench.querySelector("[data-form-rows]")!;
    const row = rows.querySelectorAll("button").find(candidate => candidate.dataset.formId === record.id);
    assert.ok(row, "the workbench list rendered the form");
    bench.fire("click", row);
    await settle();
    if (panel) await click(panel === "preview" ? "[data-form-tab=preview]" : "[data-form-fill]");
  };
  return { bench, open, click, failures, sentBodies, saved: () => record, body: document.body,
    refresh: () => refresh({ trigger: "invalidated", signal: lifetime.signal, target: { topics: ["self"], subjects: [{ kind: "form", id: record.id }] } }) };
};
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

/** Run both workbench leave checks against this VM's controls, including hidden inputs. */
function watchEdits(bench: FakeElement) {
  const checks = vm.runInNewContext(browserBundle("../../../packages/design-system/src/unsaved-inputs"), { document: bench, HTMLInputElement: FakeInput });
  checks.watchTypedInputs();
  return () => {
    for (const field of bench.querySelectorAll("input,textarea")) Object.assign(field, { ownerDocument: bench, defaultValue: "" });
    return [checks.declaredUnsaved(bench), checks.editedInputs(bench)];
  };
}

const textQuestion = (): FormQuestion => ({ id: "words", title: "备注", type: "text", required: false, order: 0 });

async function forms(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "form-answers-"));
  const store = openFormStore(home, "p");
  t.after(() => { store.close(); return rm(home, { recursive: true, force: true }); });
  return store;
}

test("B-F2 the shipped fill page and the workbench fields keep a long answer as typed, and the saved answer file carries it whole", async t => {
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const form = (await forms(t)).receive("fillpage-long", "长度", [textQuestion()]);
  const page = runFillPage(form);
  const workbench = await mountWorkbench(form, lifetime);
  await workbench.open("preview");
  const input = workbench.bench.querySelector("[data-form-preview] textarea");
  assert.ok(input instanceof FakeTextarea, "the workbench built a multiline textarea answer box");
  for (const field of [page.input, input]) assert.equal(field.maxLength, -1, "neither native text field limits typing");
  for (const text of ["a".repeat(4001), "🟢".repeat(4001), "第一行\n第二行\n混🟢".repeat(2500)]) {
    page.input.value = text; page.input.fire("input");
    input.value = text; input.fire("input");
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

test("P0-33 (Dec 91): workbench description and AI prompt render as <textarea> and preserve untouched CRLF lines on unrelated saves", async t => {
  const originalDescription = "第一行说明\r\n第二行说明\r\n第三行保留";
  const store = await forms(t);
  const original = store.receive("editor-multiline", "多行说明问卷", [{ ...textQuestion(), title: "多行\r\n题干" }]);
  const form = store.update(original.id, { description: originalDescription });
  const timers: Array<() => void> = [];
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const { bench, open, failures, sentBodies, saved } = await mountWorkbench(form, lifetime, { timers, ai_available: true });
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
  assert.equal(saved().description, originalDescription, "stored CRLF description stays intact");
});

for (const action of ["reload", "new", "refresh"]) test(`Form keeps trial answers and pending submissions across ${action}`, async t => {
  const store = await forms(t), record = store.receive("trial", "周报反馈", [
    textQuestion(), { id: "rating", title: "是否有用", type: "rating", required: false, order: 1 },
  ]);
  const lifetime = new AbortController(), gate = holdPageRequest(t);
  t.after(() => lifetime.abort());
  let current = record, slow = false;
  const keys: unknown[] = [], prompts: string[] = [];
  const { bench, open, click, refresh } = await mountWorkbench(record, lifetime, {
    async read() { if (slow) await gate.wait(); return current; },
    async create() { await gate.wait(); return store.receive("new", "另一份", [textQuestion()]); },
    async submit({ request_id }) {
      keys.push(request_id);
      await gate.wait();
      throw Object.assign(new Error("Lost"), { recovery: "check_result" });
    },
    confirm(title) { prompts.push(title); return action === "reload"; },
  });
  await open("preview");
  const edits = watchEdits(bench);
  const preview = bench.querySelector("[data-form-pane=preview]")!;
  if (action === "refresh") {
    preview.fire("submit");
    await gate.started;
    assert.deepEqual(edits(), [true, false], "an empty submission is awaiting its reply");
    current = store.update(record.id, { title: "其他窗口" });
    await refresh();
    gate.release();
    await settle();
    await click("[data-form-back]");
    assert.deepEqual(prompts, [pageText("zh", "form")("form.fill.leave-pending")]);
    preview.fire("submit");
    await settle();
    assert.ok(keys[0] && keys.length === 2 && keys[0] === keys[1]);
  } else {
    slow = true;
    await click(`[data-form-${action}]`);
    assert.ok(gate.waiting());
    const field = preview.querySelector("textarea")!;
    field.value = "请保留这一句";
    bench.fire("input", field);
    gate.release();
    await settle();
    assert.equal(bench.querySelector("[data-form-title]")?.value, record.title);
    assert.equal(preview.hidden, false);
    assert.equal(preview.querySelector("textarea")?.value, "请保留这一句");
    assert.equal(keys.length, 0);
    if (action !== "reload") { assert.equal(prompts.length, 1); return; }
    await click("[data-form-reload]");
    assert.equal(preview.querySelector("textarea")?.value, "", "a newly confirmed reload can discard this answer");
    assert.equal(prompts.length, 1);

    const choice = preview.querySelector("input")!;
    assert.equal(choice.type, "radio");
    choice.setAttribute("type", choice.type);
    choice.checked = true;
    bench.fire("input", choice);
    assert.deepEqual(edits(), [true, false], "a choice alone is an unsent answer");
    const words = preview.querySelector("textarea")!;
    words.value = "稍后再填";
    bench.fire("input", words);
    assert.deepEqual(edits(), [true, true], "typing is also detected in the preview fields");
    await click("[data-form-tab=editor]");
    assert.equal(prompts.length, 2);
    assert.deepEqual(edits(), [false, false], "discarded answers cannot block a reload");
  }
});

for (const source of ["preview", "fill"] as const) test(`A late ${source} receipt leaves later edits in place and a lost reply never duplicates the response`, async t => {
  const store = await forms(t);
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
    const first = "第一份\n  A", later = "后来输入\n  B";
    const replies = Promise.withResolvers<void>(), finalReply = Promise.withResolvers<void>(), totals = Promise.withResolvers<void>();
    const keys: unknown[] = [], sent: unknown[] = [], confirmations: string[] = [];
    const { bench, body, open, click } = await mountWorkbench(record, lifetime, {
      locale,
      async close() { await replies.promise; return store.closeCollection(record.id); },
      async submit({ project_id, ...payload }) {
        assert.equal(project_id, "p");
        const attempt = keys.push(payload.request_id);
        sent.push((payload.answers as Record<string, unknown>).words);
        if (attempt === 2) throw Object.assign(new Error("Refused before save"), { status: 413 });
        const saved = await actions.invoke(caller, { capability_id: action.capability_id }, { ...payload, id: record.id });
        if (attempt === 1) throw new Error("Reply lost after commit");
        if (attempt === 3) await replies.promise;
        if (attempt === 4) throw new DOMException("interrupted", "AbortError");
        if (attempt === 5) await finalReply.promise;
        if (attempt === 6) { enter("还在改"); enter(later + "\n"); }
        return saved;
      },
      async results() {
        if (source === "preview") throw new Error("Results unavailable");
        await totals.promise;
        return { analysis: store.analyze(record.id) };
      },
      confirm(title) { confirmations.push(title); return false; },
    });
    await open(source);
    const area = source === "preview" ? bench.querySelector("[data-form-pane=preview]")! : body.querySelector(".form-fill-sheet")!;
    const edits = watchEdits(bench);
    const answer = () => area.querySelector("textarea")!;
    const enter = (value: string) => { answer().value = value; bench.fire("input", answer()); };
    const submit = async (value: string) => {
      const button = source === "preview" ? area.querySelector("[data-form-submit]") : area.querySelectorAll("button").find(candidate => candidate.type === "submit");
      assert.equal(button?.disabled, false);
      enter(value);
      area.fire("submit");
      await settle();
    };
    const stored = () => store.listSubmissions(record.id).map(item => [item.source, item.answers.words]);
    const stay = async (value: string) => {
      if (source === "preview") bench.fire("click", bench.querySelector("[data-form-back]")!);
      else body.querySelector("dialog")!.fire("cancel");
      await settle();
      assert.deepEqual(confirmations.splice(0), [words("form.fill.leave-pending")]);
      assert.equal(answer().value, value);
      assert.equal(area.hidden, false);
    };
    const reload = source === "preview" ? click("[data-form-reload]") : undefined;
    await submit(first);
    await reload;
    assert.deepEqual(stored(), [[source, first]]);
    await stay(first);
    await submit(later);
    assert.ok(keys[1] && keys[1] !== keys[0]);
    await stay(later);
    // The trial waits for the collection change in the queue. The fill page waits for its own POST.
    if (source === "preview") await click("[data-form-close]");
    const spaced = " " + first + " ";
    await submit(spaced);
    assert.equal(keys.length, source === "preview" ? 2 : 3);
    if (source === "fill") await stay(spaced);
    enter(later);
    replies.resolve();
    await settle();
    assert.deepEqual(sent, [first, later, spaced]);
    assert.ok(keys[0] && keys[0] === keys[2], "a retry matches the answer as stored");
    assert.equal(area.hidden, false);
    assert.equal(area.querySelector("textarea")?.value, later);
    assert.deepEqual(stored(), [[source, first]], "a refusal between retries never duplicates the first answer");
    const note = source === "preview" ? bench.querySelector("[data-form-note]") : area.querySelector("[role=status]");
    assert.equal(note?.hidden, false);
    assert.equal(note?.textContent, words("form.fill.edits-unsubmitted"));
    if (source === "preview") assert.equal(edits()[0], true);
    await submit(later);
    assert.ok(keys[3] && keys[3] !== keys[0]);
    await submit(later);
    assert.equal(keys[4], keys[3], "an active page can retry an interrupted request");
    enter("还在改");
    finalReply.resolve();
    await settle();
    assert.equal(area.querySelector("textarea")?.value, "还在改");
    await submit(first);
    assert.deepEqual(stored().sort(), [[source, first], [source, later]].sort());
    assert.equal(keys.length, 5, "an acknowledged answer ends this round without another write");
    if (source === "preview") {
      assert.equal(area.hidden, true);
      assert.deepEqual(edits(), [false, false], "a submitted answer cannot block a reload");
      assert.equal(note?.textContent, words("form.result.submitted"));
      assert.equal(bench.querySelector("[data-form-results-retry]")?.hidden, false);
      bench.fire("click", bench.querySelector("[data-form-tab=preview]")!);
      await settle();
      assert.equal(answer().value, "");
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
    await submit(later);
    assert.equal(keys.length, 6);
    assert.equal(area.querySelector("textarea"), null, "outer whitespace leaves no unsubmitted change");
    assert.ok(keys[5] && keys[5] !== keys[4], "a new respondent can submit identical words");
    assert.deepEqual(stored().sort(), [[source, first], [source, later], [source, later]].sort());
    if (source === "preview") {
      await click("[data-form-tab=preview]");
      const loading = click("[data-form-reload]");
      area.fire("submit");
      await loading;
      await settle();
      assert.equal(sent[6], "", "an optional blank answer pressed during reload is submitted too");
      assert.equal(store.analyze(record.id).submission_count, 4);
    }
    lifetime.abort();
  }
});

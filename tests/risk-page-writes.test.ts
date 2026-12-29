import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createRiskPlugin, riskActions, RISK_PLUGIN_ID } from "@molis-ai/molis-work-plugin-risk";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createRiskActionHandlers } from "../plugins/native/risk/dist/actions.js";
import { RiskStore } from "../plugins/native/risk/dist/store.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
type Listener = (event: unknown) => void;

class Element {
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  markup = "";
  get innerHTML() { return this.markup; }
  set innerHTML(value: string) { this.markup = value; }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return this.attrs.has(k); }
  toggleAttribute(k: string, on: boolean) { if (on) this.attrs.set(k, ""); else this.attrs.delete(k); }
  append() {} appendChild() {} replaceChildren() {} remove() {} focus() {}
  contains() { return true; }
  matches() { return false; }
  closest(selector: string) { return selector === "[data-rk-act]" ? this : null; }
  querySelector(_selector: string): Element | null { return null; }
  querySelectorAll(_selector: string): Element[] { return []; }
  addEventListener(name: string, fn: Listener, { signal }: { signal?: AbortSignal } = {}) {
    const listeners = this.listeners.get(name) ?? new Set<Listener>();
    this.listeners.set(name, listeners);
    listeners.add(fn);
    signal?.addEventListener("abort", () => listeners.delete(fn));
  }
  emit(name: string, event: object) {
    for (const fn of this.listeners.get(name) ?? []) fn({ preventDefault() {}, ...event });
  }
}

class Field extends Element {
  readonly type = "text";
  constructor(readonly form: Form, readonly name: string, public value: string, readonly tagName: string) { super(); }
  dispatchEvent(event: Event) { this.form.body.emit(event.type, { target: this }); }
}

class Form extends Element {
  readonly fields = new Map<string, Field>();
  readonly elements = { namedItem: (name: string) => this.fields.get(name) ?? null };
  constructor(readonly body: Body, kind: string) { super(); this.dataset.rkForm = kind; }
  override querySelectorAll() { return [...this.fields.values()]; }
  cloneNode() {
    const copy = new Form(this.body, this.dataset.rkForm!);
    for (const [key, field] of this.fields) copy.fields.set(key, new Field(copy, key, field.value, field.tagName));
    return copy;
  }
}

// A redraw replaces the controls. The SDK sees the same named fields as the page, including on a draft restore.
const decode = (text: string) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
const attr = (text: string, name: string) => text.split(" " + name + '="')[1]?.split('"')[0] ?? "";
class Body extends Element {
  readonly forms = new Map<string, Form>();
  override get innerHTML() { return this.markup; }
  override set innerHTML(value: string) {
    this.markup = value;
    this.forms.clear();
    for (const [, tag, contents] of value.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gu)) {
      const kind = attr(tag!, "data-rk-form"), form = new Form(this, kind);
      this.forms.set(kind, form);
      for (const [, input, area, text] of contents!.matchAll(/<input\b([^>]*)>|<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gu)) {
        const name = attr(input ?? area!, "name");
        if (name) form.fields.set(name, new Field(form, name, decode(text ?? attr(input!, "value")), input ? "INPUT" : "TEXTAREA"));
      }
    }
  }
  override querySelector(selector: string) {
    for (const [kind, form] of this.forms) if (selector === 'form[data-rk-form="' + kind + '"]') return form;
    return null;
  }
  field(kind: string, name: string) {
    const field = this.forms.get(kind)?.elements.namedItem(name);
    assert.ok(field, kind + " should have " + name);
    return field;
  }
  async type(kind: string, name: string, value: string) {
    const target = this.field(kind, name);
    target.value = value;
    this.emit("input", { target });
    await settle();
  }
  async submit(kind: string, value = "3") {
    const target = this.forms.get(kind);
    assert.ok(target, kind + " should be open");
    this.emit("submit", { target, submitter: { value } });
    await settle();
  }
  async click(rkAct: string, rkValue = "") {
    const target = new Element();
    Object.assign(target.dataset, { rkAct, rkValue });
    this.emit("click", { target });
    await settle();
  }
}

async function mount(t: TestContext) {
  const plugin = createRiskPlugin(), db = memoryPluginDatabase(plugin.manifest.databases!.partition!.schema);
  t.after(() => db.close());
  let review: { instructions: string; run_at: string; next_at: string; id: string; set_by: string; state: string; runs: [] } | undefined;
  const handlers = createRiskActionHandlers({
    read: run => run(new RiskStore(db)), write: run => db.transaction(tx => run(new RiskStore(tx), tx)),
    readSubject: async () => { throw new Error("Unexpected linked item"); },
    now: () => new Date().toISOString(),
    async schedule<O>(ref: { capability_id: string }, input: unknown) {
      if (ref.capability_id === "schedule.tasks.list") return { items: review ? [review] : [] } as O;
      if (ref.capability_id === "schedule.tasks.create" || ref.capability_id === "schedule.tasks.update") {
        const { instructions, at } = input as { instructions: string; at: string };
        review = { id: "review", set_by: RISK_PLUGIN_ID, state: "on", instructions, run_at: at, next_at: at, runs: [] };
        return { item: review } as O;
      }
      throw new Error("Schedule write unavailable");
    },
  });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["risk:read", "risk:write"] },
    plugins: [{ id: RISK_PLUGIN_ID,
      actions: plugin.manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "Risk", provider_id: RISK_PLUGIN_ID }, availability: { available: true } })),
      invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
    }],
  });
  const store = new RiskStore(db);
  async function create(title: string) {
    return (await boundActions.invoke(riskActions.create,
      { title, statement: "Original", impact: "medium", likelihood: "low" })).risk.risk_id;
  }
  const root = new Element(), body = new Body(), ctrl = new AbortController();
  t.after(() => ctrl.abort());
  root.querySelector = selector => selector === "[data-risk-body]" ? body : null;
  const drafts = new Map<string, string>(), calls: string[] = [], failures: unknown[] = [];
  const toasts: { message: string; undo?: () => void; tone: string }[] = [];
  let waitFor = "", failNext = "";
  const release = Promise.withResolvers<void>();
  const host = {
    root, side: false,
    mountPluginClient: () => ({
      alive: true, signal: ctrl.signal, own() {},
      listen: (el: Element, name: string, fn: Listener) => el.addEventListener(name, fn, { signal: ctrl.signal }),
    }),
    drafts: { read: async (key: string) => drafts.get(key) ?? null, compareAndSwap: async (key: string, before: string | null, value: string | null) => {
      if ((drafts.get(key) ?? null) !== before) return false;
      if (value === null) drafts.delete(key); else drafts.set(key, value);
      return true;
    } },
    async invokeAction(ref: { capability_id: string }, input: unknown) {
      calls.push(ref.capability_id);
      if (ref.capability_id === failNext) { failNext = ""; throw new Error("Interrupted"); }
      const definition = plugin.manifest.actions!.find(action => action.capability_id === ref.capability_id);
      assert.ok(definition);
      const result = await boundActions.invoke(definition, input);
      if (ref.capability_id === waitFor) await release.promise;
      return result;
    },
    showToast: (message: string, options: { undo?: () => void; tone: string }) => toasts.push({ message, ...options }),
    readRefusal: () => null, surfaceFor: () => null, onRefresh: () => () => {},
    view: { surfaceSlot: () => ({ dispose() {} }) }, projectTitle: () => "Test",
  };
  const context = {
    document: { documentElement: { lang: "zh" }, activeElement: null, createElement: () => new Element(), addEventListener() {} },
    HTMLElement: Element, HTMLInputElement: Field, HTMLTextAreaElement: Field,
    CSS: { escape: (value: string) => value },
    molisWorkRequest: { show() {}, toast(_target: Element, error: unknown) { failures.push(error); } },
    window: { addEventListener() {} }, AbortController, CustomEvent, Event, setTimeout, clearTimeout,
  };
  const script = pageTextScriptForPacks("zh", chinesePagePacks("risk")) + "\n" + pageClientScript("risk");
  runInNewContext(script, context)(host);
  await settle();
  return { body, store, create, calls, drafts, failures, toasts, review: () => review,
    hold(capability: string) { waitFor = capability; },
    fail(capability: string) { failNext = capability; },
    async release() { release.resolve(); await settle(); assert.deepEqual(failures, []); },
    async select(itemId: string) { root.emit("molis-work:select-item", { detail: { itemId } }); await settle(); },
  };
}

for (const mode of ["new", "edit"] as const) {
  test("RISK-06 " + mode + " keeps text entered after submit against the saved risk, including after switching away and back", async t => {
    const p = await mount(t), b = p.body, other = await p.create("Second");
    if (mode === "new") { await b.click("new"); await b.type("new", "title", "First"); }
    else { await p.select(await p.create("First")); await b.click("edit"); }
    await b.type(mode, "statement", "Submitted");
    p.hold(mode === "new" ? "risk.create" : "risk.update");
    await b.submit(mode);
    const first = p.store.all().find(risk => risk.title === "First")!;
    assert.equal(first.statement, "Submitted");
    // Changing back to the previous value still changes what the server just committed.
    const next = mode === "new" ? "Newer\nline & more" : "Original";
    await b.type(mode, "statement", next);
    await p.release();
    assert.equal(b.field("edit", "statement").value, next);
    await p.select(other);
    await p.select(first.risk_id);
    await b.click("edit");
    assert.equal(b.field("edit", "statement").value, next);
    p.fail("risk.update");
    await b.submit("edit");
    assert.equal(p.failures.length, 1);
    assert.equal(b.field("edit", "statement").value, next);
    await b.submit("edit");
    assert.equal(p.store.get(first.risk_id).statement, next);
    assert.equal(p.store.all().length, 2);
    assert.equal(p.drafts.size, 0);
  });
}

test("RISK-06 a late creation leaves the selected risk open and keeps further edits on the created risk", async t => {
  const p = await mount(t), b = p.body, other = await p.create("Second");
  await b.click("new");
  await b.type("new", "title", "First");
  await b.type("new", "statement", "Submitted");
  p.hold("risk.create");
  await b.submit("new");
  await b.type("new", "statement", "Later draft");
  await p.select(other);
  await p.release();
  await b.click("edit");
  assert.equal(b.field("edit", "title").value, "Second");
  await p.select(p.store.all().find(risk => risk.title === "First")!.risk_id);
  await b.click("edit");
  assert.equal(b.field("edit", "statement").value, "Later draft");
  await b.click("cancel-edit");
  await b.click("back");
  await b.click("new");
  assert.equal(b.field("new", "statement").value, "");
});

test("RISK-06 Escape after submit leaves the editor closed and keeps later work for the next edit", async t => {
  const p = await mount(t), b = p.body, id = await p.create("First");
  await p.select(id);
  await b.click("edit");
  await b.type("edit", "treatment", "Submitted");
  p.hold("risk.update");
  await b.submit("edit");
  await b.type("edit", "treatment", "More");
  b.emit("keydown", { key: "Escape", target: b.field("edit", "treatment") });
  await p.release();
  assert.equal(b.forms.has("edit"), false);
  assert.equal(p.store.get(id).treatment, "Submitted");
  await b.click("edit");
  assert.equal(b.field("edit", "treatment").value, "More");
  await b.click("cancel-edit");
  await b.click("edit");
  assert.equal(b.field("edit", "treatment").value, "Submitted");
});

test("RISK-06 a sent note does not reappear after switching while the reply is pending", async t => {
  const p = await mount(t), b = p.body, id = await p.create("First"), other = await p.create("Second");
  await p.select(id);
  await b.type("note", "note", "Done");
  p.hold("risk.notes.add");
  await b.submit("note");
  await p.select(other);
  await b.type("note", "note", "Separate");
  await p.release();
  await p.select(id);
  assert.equal(b.field("note", "note").value, "");
  await p.select(other);
  assert.equal(b.field("note", "note").value, "Separate");
  assert.equal(p.store.events(id).filter(event => event.kind === "note").length, 1);
});

for (const switchAway of [false, true]) {
  test("RISK-06 a delayed note preserves later text" + (switchAway ? " across a change of risk" : ""), async t => {
    const p = await mount(t), b = p.body, id = await p.create("First"), other = await p.create("Second");
    await p.select(id);
    await b.type("note", "note", "One");
    p.hold("risk.notes.add");
    await b.submit("note");
    await b.type("note", "note", "Two");
    if (switchAway) { await p.select(other); await b.type("note", "note", "Separate"); }
    await p.release();
    if (switchAway) {
      assert.equal(b.field("note", "note").value, "Separate");
      await p.select(id);
    }
    assert.equal(b.field("note", "note").value, "Two");
    await b.submit("note");
    assert.deepEqual(p.store.events(id).filter(event => event.kind === "note").map(event => event.detail.text), ["Two", "One"]);
    assert.equal(b.field("note", "note").value, "");
  });
}

test("RISK-07 a saved review only closes an unchanged picker", async t => {
  const p = await mount(t), b = p.body;
  await p.select(await p.create("First"));
  await b.click("pop", "review");
  await b.type("review", "focus", "Initial question");
  p.hold("risk.review.schedule");
  await b.submit("review");
  await b.type("review", "focus", "A later\nquestion");
  await b.type("review", "time", "14:15");
  await p.release();
  assert.equal(p.review()?.instructions, "Initial question");
  assert.equal(b.field("review", "focus").value, "A later\nquestion");
  assert.equal(b.field("review", "time").value, "14:15");
  await b.submit("review");
  assert.equal(p.review()?.instructions, "A later\nquestion");
  assert.equal(b.forms.has("review"), false);
});

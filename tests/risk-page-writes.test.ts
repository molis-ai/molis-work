import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createRiskPlugin, riskActions, RISK_PLUGIN_ID } from "@molis-ai/molis-work-plugin-risk";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createRiskActionHandlers } from "../plugins/native/risk/dist/actions.js";
import { RiskStore } from "../plugins/native/risk/dist/store.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

class Element extends EventTarget {
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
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
  emit(name: string, data: object) {
    const event = new Event(name, { cancelable: true });
    return this.dispatchEvent(Object.defineProperties(event, Object.getOwnPropertyDescriptors(data)));
  }
}

class Field extends Element {
  readonly type = "text";
  constructor(readonly form: Form, readonly name: string, public value: string, readonly tagName: string) { super(); }
  override dispatchEvent(event: Event) { return this.form.body.emit(event.type, { target: this }); }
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
  private markup = "";
  get innerHTML() { return this.markup; }
  set innerHTML(value: string) {
    this.markup = value;
    this.forms.clear();
    for (const [, tag, contents] of value.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gu)) {
      const kind = attr(tag!, "data-rk-form"), form = new Form(this, kind);
      this.forms.set(kind, form);
      for (const [, input, area, text] of contents!.matchAll(/<input\b([^>]*)>|<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gu)) {
        const name = attr(input ?? area!, "name");
        if (name) {
          const value = input ? decode(attr(input, "value")).replaceAll("\n", "").replaceAll("\r", "")
            : decode(text!).replaceAll("\r\n", "\n").replaceAll("\r", "\n");
          form.fields.set(name, new Field(form, name, value, input ? "INPUT" : "TEXTAREA"));
        }
      }
    }
  }
  override querySelector(selector: string) {
    for (const [kind, form] of this.forms) if (selector === 'form[data-rk-form="' + kind + '"]') return form;
    return null;
  }
  override querySelectorAll(selector: string) {
    if (selector !== "[data-rk-failure]") return [];
    return [...this.markup.matchAll(/data-rk-failure="([^"]+)"/gu)].map(([, part]) =>
      Object.assign(new Element(), { dataset: { rkFailure: part }, isConnected: true }));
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
  async submit(kind: string) {
    const target = this.forms.get(kind);
    assert.ok(target, kind + " should be open");
    this.emit("submit", { target });
    await settle();
  }
  async click(rkAct: string, rkValue = "") {
    const target = new Element();
    Object.assign(target.dataset, { rkAct, rkValue });
    this.emit("click", { target });
    await settle();
  }
}

async function mount(t: TestContext, { locale = "zh", allowToggle = false, side = false } = {}) {
  const plugin = createRiskPlugin(), db = memoryPluginDatabase(plugin.manifest.databases!.partition!.schema);
  t.after(() => db.close());
  let review: { revision: string; instructions: string; run_at: string; next_at: string | null; id: string; set_by: string; state: string; runs: [] } | undefined;
  const handlers = createRiskActionHandlers({
    read: run => run(new RiskStore(db)), write: run => db.transaction(tx => run(new RiskStore(tx), tx)),
    readSubject: async subject => ({ subject, revision: "1", title: "Evidence", content: "Test", truncated: false, next_cursor: null }),
    now: () => new Date().toISOString(),
    async schedule<O>(ref: { capability_id: string }, input: unknown) {
      if (ref.capability_id === "schedule.tasks.list") return { items: review ? [review] : [] } as O;
      if (ref.capability_id === "schedule.tasks.enabled" && allowToggle && review) {
        const { enabled } = input as { enabled: boolean };
        review.state = enabled ? "on" : "paused";
        review.next_at = enabled ? review.run_at : null;
        return { item: review } as O;
      }
      if (ref.capability_id === "schedule.tasks.create" || ref.capability_id === "schedule.tasks.update") {
        const { instructions, at } = input as { instructions: string; at: string };
        review = { id: "review", revision: String(1 + Number(review?.revision ?? 0)), set_by: RISK_PLUGIN_ID, state: "on", instructions, run_at: at, next_at: at, runs: [] };
        return { item: review } as O;
      }
      if (ref.capability_id === "schedule.tasks.delete" && review) {
        const { id, expected_revision } = input as { id: string; expected_revision?: string };
        assert.equal(id, review.id);
        if (expected_revision && expected_revision !== review.revision) throw Object.assign(new Error("rescheduled"), { code: "actions.conflict" });
        review = undefined;
        return { deleted: true } as O;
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
  async function create(title: string, statement = "Original") {
    return (await boundActions.invoke(riskActions.create,
      { title, statement, impact: "medium", likelihood: "low" })).risk.risk_id;
  }
  const root = new Element(), body = new Body(), ctrl = new AbortController();
  t.after(() => ctrl.abort());
  root.querySelector = selector => selector === "[data-risk-body]" ? body : null;
  const drafts = new Map<string, string>(), calls: string[] = [], failures: unknown[] = [];
  t.after(() => assert.deepEqual(failures, []));
  let retry: (() => void) | undefined;
  const toasts: { message: string; undo?: () => void; tone: string }[] = [];
  const prompts = { count: 0, accept: true };
  let waitFor = "", failNext = "", loseNext = "";
  let failureStatus = 0;
  const release = Promise.withResolvers<void>();
  const host = {
    root, side,
    async confirm() { prompts.count++; if (waitFor === "confirm") await release.promise; return prompts.accept; },
    mountPluginClient: () => ({
      alive: true, signal: ctrl.signal, own() {},
      listen: (el: Element, name: string, fn: EventListener) => el.addEventListener(name, fn, { signal: ctrl.signal }),
    }),
    drafts: { read: async (key: string) => drafts.get(key) ?? null, compareAndSwap: async (key: string, before: string | null, value: string | null) => {
      if ((drafts.get(key) ?? null) !== before) return false;
      if (value === null) drafts.delete(key); else drafts.set(key, value);
      return true;
    } },
    async invokeAction(ref: { capability_id: string }, input: unknown) {
      calls.push(ref.capability_id);
      if (ref.capability_id === failNext) { failNext = ""; throw Object.assign(new Error("Interrupted"), { status: failureStatus }); }
      const definition = plugin.manifest.actions!.find(action => action.capability_id === ref.capability_id);
      assert.ok(definition);
      const result = await boundActions.invoke(definition, input);
      if (ref.capability_id === waitFor) await release.promise;
      if (ref.capability_id === loseNext) { loseNext = ""; throw Object.assign(new Error("Reply lost"), { recovery: "check_result" }); }
      return result;
    },
    showToast: (message: string, options: { undo?: () => void; tone: string }) => toasts.push({ message, ...options }),
    readRefusal: () => null, surfaceFor: () => null, onRefresh: () => () => {},
    view: { surfaceSlot: () => ({ dispose() {} }) }, projectTitle: () => "Test",
  };
  const window = Object.assign(new Element(), { setTimeout });
  const context = {
    document: { documentElement: { lang: locale }, activeElement: null, createElement: () => new Element(), addEventListener() {} },
    HTMLElement: Element, HTMLInputElement: Field, HTMLTextAreaElement: Field,
    CSS: { escape: (value: string) => value },
    molisWorkRequest: {
      show(_target: Element, _error: unknown, _words: string, steps: { retry(): void }) { retry = steps.retry; },
      toast(_target: Element, error: unknown) { failures.push(error); },
    },
    window, Element, Node: Element, crypto, AbortController, CustomEvent, Event, setTimeout, clearTimeout,
  };
  const packs = [shippedPagePack("workbench", locale), shippedPagePack("risk", locale)];
  const script = pageTextScriptForPacks(locale, packs) + "\n" + pageClientScript("risk");
  runInNewContext(script, context)(host);
  await settle();
  return { body, window, store, create, calls, drafts, failures, toasts, prompts, review: () => review, text: pageTextForPacks(locale, packs),
    async retry() { assert.ok(retry); retry(); await settle(); },
    hold(capability: string) { waitFor = capability; },
    loseReply(capability: string) { loseNext = capability; },
    fail(capability: string, status = 0) { failNext = capability; failureStatus = status; },
    async release() { release.resolve(); await settle(); assert.deepEqual(failures, []); },
    async select(itemId: string, quiet = false) { root.emit("molis-work:select-item", { detail: { itemId, quiet } }); await settle(); },
  };
}

for (const [kind, name] of [["note", "note"], ["review", "focus"], ["review", "time"]] as const) {
  test("P2-9 Risk UI: quiet restore, cancel and explicit switch with an unsaved " + name, async t => {
    const p = await mount(t, { side: kind === "note" }), other = await p.create("Second"), value = name === "time" ? "16:35" : "Keep this";
    await p.select(await p.create("First"));
    if (kind === "review") await p.body.click("pop", "review");
    await p.body.type(kind, name, value);
    const reads = () => p.calls.filter(call => call === "risk.get").length;
    await p.select(other, true);
    assert.deepEqual([reads(), p.prompts.count], [1, 0]);
    p.prompts.accept = false;
    await p.select(other);
    assert.deepEqual([reads(), p.prompts.count, p.body.field(kind, name).value], [1, 1, value]);
    p.prompts.accept = true;
    await p.select(other);
    assert.deepEqual([reads(), p.prompts.count], [2, 2]);
    assert.ok(p.body.innerHTML.includes("Second"));
  });
}

test("RISK-06 editing treatment keeps multiline text from another entry point intact", async t => {
  const p = await mount(t), title = "First\nline", statement = "Keep\r\nthis";
  await p.select(await p.create(title, statement));
  await p.body.click("edit");
  await p.body.type("edit", "treatment", "Review on Tuesday");
  await p.body.submit("edit");
  const saved = p.store.all()[0]!;
  assert.deepEqual([saved.title, saved.statement, saved.treatment], [title, statement, "Review on Tuesday"]);
});

async function submitRisk(t: TestContext, mode: "new" | "edit") {
  const p = await mount(t), b = p.body, other = await p.create("Second");
  if (mode === "new") { await b.click("new"); await b.type("new", "title", "First"); }
  else { await p.select(await p.create("First")); await b.click("edit"); }
  await b.type(mode, "statement", "Submitted");
  p.hold(mode === "new" ? "risk.create" : "risk.update");
  await b.submit(mode);
  const first = p.store.all().find(risk => risk.title === "First")!;
  assert.equal(first.statement, "Submitted");
  return { ...p, first: first.risk_id, other };
}

for (const mode of ["new", "edit"] as const) {
  test("RISK-06 " + mode + " keeps text entered after submit against the saved risk, including after switching away and back", async t => {
    const p = await submitRisk(t, mode), { body: b, other, first } = p;
    // Changing back to the previous value still changes what the server just committed.
    const next = mode === "new" ? "Newer\nline & more" : "Original";
    await b.type(mode, "statement", next);
    await p.release();
    assert.equal(b.field("edit", "statement").value, next);
    await p.select(other);
    await p.select(first);
    await b.click("edit");
    assert.equal(b.field("edit", "statement").value, next);
    p.fail("risk.update");
    await b.submit("edit");
    assert.equal(p.failures.length, 1);
    p.failures.pop(); // Consume the expected refusal so the retry must complete without further errors.
    assert.equal(b.field("edit", "statement").value, next);
    await b.submit("edit");
    assert.equal(p.store.get(first).statement, next);
    assert.equal(p.store.all().length, 2);
    assert.equal(p.drafts.size, 0);
  });
}

test("RISK-06 a late creation leaves the selected risk open and keeps further edits on the created risk", async t => {
  const p = await submitRisk(t, "new"), { body: b, other, first } = p;
  await b.type("new", "statement", "Later draft");
  await p.select(other);
  await p.release();
  await b.click("edit");
  assert.equal(b.field("edit", "title").value, "Second");
  await p.select(first);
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

for (const [label, draft, switchAway] of [
  ["a sent note does not reappear after switching while the reply is pending", "", true],
  ["a delayed note preserves later text", "Two", false],
  ["a delayed note preserves later text across a change of risk", "Two", true],
] as const) {
  test("RISK-06 " + label, async t => {
    const p = await mount(t, { side: true }), b = p.body, id = await p.create("First"), other = await p.create("Second");
    await p.select(id);
    await b.type("note", "note", "One");
    p.hold("risk.notes.add");
    await b.submit("note");
    if (draft) await b.type("note", "note", draft);
    if (switchAway) { await p.select(other); await b.type("note", "note", "Separate"); }
    await p.release();
    if (switchAway) {
      assert.equal(b.field("note", "note").value, "Separate");
      await p.select(id);
    }
    assert.equal(b.field("note", "note").value, draft);
    if (draft) {
      await b.submit("note");
      assert.equal(b.field("note", "note").value, "");
    }
    const notes = p.store.events(id).filter(event => event.kind === "note");
    assert.deepEqual(notes.map(event => event.detail.text), draft ? [draft, "One"] : ["One"]);
    if (switchAway) {
      await p.select(other);
      assert.equal(b.field("note", "note").value, "Separate");
    }
  });
}

async function openReview(t: TestContext, locale = "zh", allowToggle = false) {
  const p = await mount(t, { locale, allowToggle }), id = await p.create("First");
  await p.select(id);
  await p.body.click("pop", "review");
  await p.body.click("preset", "3");
  assert.equal(p.review(), undefined);
  return { ...p, id };
}

for (const changed of ["rescheduled", "replaced"]) test("RISK-07 cancel keeps the review " + changed + " during confirmation", async t => {
  const p = await openReview(t);
  await p.body.submit("review");
  p.hold("confirm");
  await p.body.click("review-cancel");
  assert.ok(!p.calls.includes("risk.review.cancel"));
  const task = p.review()!;
  if (changed === "replaced") task.id = "next";
  else task.revision = "2";
  task.instructions = "Check on Friday";
  await p.release();
  assert.equal(p.review()?.instructions, "Check on Friday");
  assert.ok(p.body.innerHTML.includes("Check on Friday"));
  assert.equal(p.toasts.at(-1)?.tone, "error");
  await p.body.click("review-cancel");
  assert.equal(p.review(), undefined);
  assert.equal(p.calls.filter(call => call === "risk.review.cancel").length, 2);
});

test("RISK-07 a saved review only closes an unchanged picker", async t => {
  const p = await openReview(t), b = p.body;
  await b.type("review", "focus", "Initial question");
  p.hold("risk.review.schedule");
  // A keyboard submission can still have an active press, delaying the redraw that disables these fields.
  const focus = b.field("review", "focus");
  p.window.emit("pointerdown", { target: focus, button: 0 });
  await b.submit("review");
  assert.equal(b.field("review", "focus"), focus);
  await b.type("review", "focus", "A later\nquestion");
  await b.type("review", "time", "14:15");
  p.window.emit("click", {});
  await p.release();
  assert.equal(p.review()?.instructions, "Initial question");
  assert.equal(b.field("review", "focus").value, "A later\nquestion");
  assert.equal(b.field("review", "time").value, "14:15");
  await b.submit("review");
  assert.equal(p.review()?.instructions, "A later\nquestion");
  assert.equal(b.forms.has("review"), false);
});

test("RISK-07 a committed close keeps its warning and Undo when refreshing the record fails", async t => {
  const p = await openReview(t), { body: b, id } = p;
  await b.submit("review");
  assert.equal(p.review()?.state, "on");
  await b.click("pop", "note");
  await b.type("note", "note", "A draft");
  await b.click("dismiss");
  p.fail("risk.get");
  await b.click("set-status", "closed");
  assert.equal(p.store.get(id).status, "closed");
  assert.equal(p.review()?.state, "on");
  assert.equal(b.forms.has("note"), false);
  assert.ok(b.innerHTML.includes(p.text("risk.status.closed")));
  const warning = p.toasts.at(-1)!;
  assert.equal(warning.tone, "error");
  assert.equal(warning.message, p.text("risk.review.left"));
  assert.ok(warning.undo);
  assert.equal(p.calls.at(-1), "risk.review.get");
  p.calls.length = 0;
  await p.retry();
  assert.deepEqual(p.calls, ["risk.get", "risk.review.get"]);
  assert.ok(b.innerHTML.includes(p.text("risk.status.closed")));
  p.fail("risk.get");
  warning.undo();
  warning.undo();
  await settle();
  assert.equal(p.calls.filter(name => name === "risk.status.restore").length, 1);
  assert.equal(p.store.get(id).status, "open");
  await b.click("pop", "note");
  assert.equal(b.field("note", "note").value, "A draft");
  assert.equal(p.calls.at(-1), "risk.review.get");
});

for (const kind of ["new", "note"] as const) test(`RISK-06 ${kind} retry recovers the committed entry without swallowing an intentional repeat`, async t => {
  const p = await mount(t, { side: kind === "note" }), b = p.body, create = kind === "new";
  const risk = create ? "" : await p.create("Dispatch");
  const open = async () => {
    if (!create) return p.select(risk);
    await b.click("new");
    await b.type("new", "title", "Dispatch");
  };
  const entries = () => create ? p.store.all().map(item => item.statement)
    : p.store.events(risk).filter(event => event.kind === "note").map(event => event.detail.text);
  const submit = async (text: string) => {
    await b.type(kind, create ? "statement" : "note", text);
    await b.submit(kind);
  };
  const action = create ? "risk.create" : "risk.notes.add", text = "Truck delayed\nCall before 17:00";
  await open();
  p.loseReply(action);
  await submit(text);
  assert.deepEqual(entries(), [text]);
  assert.equal((p.failures.pop() as { recovery?: string }).recovery, "check_result");
  if (!create) {
    const other = await p.create("Other");
    await p.select(other);
    await submit(text);
    assert.equal(p.store.events(other)[0]!.detail.text, text);
    await p.select(risk);
  }
  p.fail(action);
  await submit("Different words");
  assert.ok(p.failures.pop());
  await submit(text);
  assert.deepEqual(entries(), [text]);
  assert.equal(b.field("note", "note").value, "");
  if (create) { await b.click("back"); await open(); }
  await submit(text);
  assert.deepEqual(entries(), [text, text]);
});

test("RISK-06 creating, editing and adding a note each survive a failed refresh without repeating a write", async t => {
  const p = await mount(t), b = p.body;
  const submit = async (form: string, field: string, text: string) => {
    await b.type(form, field, text);
    p.fail("risk.get");
    await b.submit(form);
    assert.ok(b.innerHTML.includes(text));
  };
  await b.click("new");
  await b.type("new", "title", "First");
  await submit("new", "statement", "First description");
  assert.equal(p.store.all().length, 1);
  await b.click("edit");
  await submit("edit", "statement", "Revised description");
  await b.click("pop", "note");
  await submit("note", "note", "One new entry");
  assert.ok(!b.innerHTML.includes("<dialog"));
  assert.equal(b.field("note", "note").value, "");
  await p.retry();
  assert.deepEqual(p.store.events(p.store.all()[0]!.risk_id).map(e => e.kind), ["note", "updated", "created"]);
});

test("RISK-06 link and unlink retain their confirmed result across a failed read until access is lost", async t => {
  const p = await mount(t, { side: true }), b = p.body, id = await p.create("First");
  await p.select(id);
  p.fail("risk.get");
  await b.click("link", "item\nproof");
  assert.deepEqual(p.store.links(id).map(link => link.subject.id), ["proof"]);
  assert.ok(b.innerHTML.includes("proof"));
  p.fail("risk.get");
  await b.click("unlink", "item\nproof");
  assert.deepEqual(p.store.links(id), []);
  assert.ok(!b.innerHTML.includes("proof"));
  await b.type("note", "note", "Draft only");
  p.fail("risk.get", 403);
  await p.retry();
  assert.equal(b.forms.has("note"), false);
  assert.ok(!b.innerHTML.includes("Draft only"));
  assert.ok(!b.innerHTML.includes("Original"));
  assert.ok(b.innerHTML.includes(p.text("risk.record.failed")));
});

test("RISK-07 close and Undo act on the submitted risk after a selection change", async t => {
  const p = await mount(t, { side: true }), b = p.body, id = await p.create("First"), other = await p.create("Second");
  await p.select(id);
  p.hold("risk.status.set");
  await b.click("set-status", "closed");
  await p.select(other);
  await b.type("note", "note", "A separate note");
  await p.release();
  assert.equal(p.store.get(id).status, "closed");
  const toast = p.toasts.at(-1)!;
  assert.ok(toast?.undo);
  toast.undo();
  await settle();
  assert.equal(p.store.get(id).status, "open");
  assert.equal(p.store.get(other).revision, 1);
  assert.equal(b.field("note", "note").value, "A separate note");
  assert.ok(b.innerHTML.includes("Second"));
});

test("RISK-06 reopening a closed risk restores its unfinished note and keeps later typing", async t => {
  const p = await mount(t, { side: true }), b = p.body, id = await p.create("First"), other = await p.create("Second");
  await p.select(id);
  await b.type("note", "note", "Unfinished");
  await b.click("set-status", "closed");
  await p.select(other);
  await p.select(id);
  await b.click("set-status", "open");
  assert.equal(b.field("note", "note").value, "Unfinished");
  await b.type("note", "note", "Continued");
  await p.select(other);
  await p.select(id);
  assert.equal(b.field("note", "note").value, "Continued");
});

for (const locale of ["zh", "en", "ja"]) {
  test("RISK-07 VUX-56 " + locale + " shows model use once when scheduling, changing or resuming a review", async t => {
    const p = await openReview(t, locale, true), b = p.body;
    const usage = p.text("risk.review.usage");
    const seen = () => b.innerHTML.split(usage).length - 1;
    assert.equal(seen(), 1);
    assert.equal(p.review(), undefined);
    await b.type("review", "focus", "Check\nthis");
    await b.submit("review");
    assert.equal(p.review()?.instructions, "Check\nthis");
    assert.equal(seen(), 0);
    await b.click("review-enabled", "false");
    assert.equal(p.review()?.state, "paused");
    assert.ok(b.innerHTML.includes(p.text("risk.review.reschedule-paused")));
    assert.equal(seen(), 1);
    await b.click("pop", "review");
    assert.equal(seen(), 1);
    assert.equal(b.field("review", "focus").value, "Check\nthis");
    await b.click("dismiss");
    await b.click("review-enabled", "true");
    assert.equal(p.review()?.state, "on");
    assert.equal(seen(), 0);
  });
}

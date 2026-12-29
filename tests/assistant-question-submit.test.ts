import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const noop = () => {};
class Node {
  readonly dataset: Record<string, string> = {};
  isConnected = false;
  disabled = false;
  children: Node[] = [];
  textContent = "";
  focus = noop;
  prepend() {}
  querySelector() { return null; }
  replaceChildren(...items: Array<string | Node>) {
    for (const node of this.children) node.isConnected = false;
    this.children = items.filter(item => typeof item !== "string");
    for (const node of this.children) node.isConnected = true;
  }
}

const question = { pending_id: "quantity", pending_revision: 4, answerable: true, html: "<form></form>" };
const target = { run_id: "round", pending_id: question.pending_id, pending_revision: question.pending_revision };
const earlier = { n0: "60", t1: "My  original\n初稿" };
const latest = { n0: "75", t1: "Revised  text\n改过的原话" };
type Answer = typeof earlier;
type Handlers = { onChange(): void; onSubmit(): Promise<void> };
function mounted(locale = "zh") {
  const readText = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const button = new Node(), fields = new Node(), note = new Node();
  note.textContent = "Initial hint";
  const card = {
    isConnected: true, dataset: {}, ix: undefined as unknown, ixKey: "",
    querySelector: (key: string) => key === "[type=submit]" ? button : key === "[data-ix-fields]" ? fields : key === "[data-ix-note]" ? note : null,
    querySelectorAll: () => [], contains: (node: unknown) => node === card || node === button,
  };
  const session = { curId: assistantWorkFixture.work_id, signal: new AbortController().signal };
  let handlers!: Handlers, values = { ...earlier }, timer = 0;
  const window = Object.assign(new EventTarget(), { setTimeout: () => ++timer });
  const document = Object.assign(new EventTarget(), { createElement: () => new Node(), activeElement: button, body: new Node() });
  button.focus = () => { document.activeElement = button; };
  const { questionEditors } = assistantModule("question-editors", { document, window, clearTimeout: noop, HTMLElement: Node });
  const save = Promise.withResolvers<void>(), submit = Promise.withResolvers<void>();
  const drafts: unknown[] = [], answers: unknown[] = [], errors: unknown[] = [];
  const received: Array<{ id: string; view: unknown; answer?: typeof target }> = [];
  const client = {
    read: () => ({ ...values }), write: (v: Answer) => { values = { ...v }; }, composing: false, destroy: noop,
    showErrors: (issues: unknown, opts: { focus: boolean }) => errors.push({ issues, focus: opts.focus, editable: !fields.disabled }),
  };
  const work = assistantWorkFixture;
  const editors = questionEditors({
    session, host: { route: String }, readText, poll: noop, showError: (error: unknown) => errors.push(error),
    drawn(_node: unknown, _html: string, events: Handlers, key: string) {
      handlers = events; card.ixKey = key; card.ix = Object.create(client);
      return card.ix;
    },
    async api(_path: string, method: string, body: unknown, route: string) {
      assert.equal(method, "POST");
      const base = "/projects/" + work.scope.project_id + "/api/assistant/works/" + work.work_id;
      if (route === base + "/question-draft") { drafts.push(structuredClone(body)); if (drafts.length === 1) await save.promise; return { ok: true }; }
      assert.equal(route, base + "/answer");
      answers.push(structuredClone(body));
      if (answers.length === 1) await submit.promise;
      return { work };
    },
    adoptView(id: string, view: unknown, show?: boolean, answer?: typeof target) { received.push({ id, view, answer: show ? structuredClone(answer) : undefined }); return true; },
  });
  const mount = () => editors.renderQuestion(card, work, target.run_id, question);
  mount();
  return {
    fields, button, note, client, readText, save, submit, drafts, answers, errors, received, document,
    edit(v: Answer) { assert.equal(fields.disabled, false); values = { ...v }; handlers.onChange(); },
    send: () => handlers.onSubmit(),
    flush: () => editors.flushQuestions(),
    remount() { editors.releaseQuestions(card); mount(); },
  };
}

for (const locale of ["zh", "en", "ja"]) for (const same of [false, true]) {
  test(`editing before the answer leaves waits for another submit (${locale}, changed back ${same})`, async () => {
    const p = mounted(locale);
    p.edit(earlier);
    const held = p.send();
    assert.deepEqual(p.drafts, [{ ...target, values: earlier }]);
    p.edit(latest);
    if (same) p.edit(earlier);
    const current = same ? earlier : latest;
    p.save.resolve();
    await setImmediate();
    assert.deepEqual(p.answers, []);
    await held;
    assert.equal(p.note.textContent, p.readText("workbench.assistant-send.answer-edited"));
    assert.equal(p.button.disabled, false);
    assert.deepEqual(p.client.read(), current);
    await p.flush();
    assert.deepEqual(p.drafts.at(-1), { ...target, values: current });
    assert.deepEqual(p.answers, []);
    p.submit.resolve();
    await p.send();
    assert.deepEqual(p.answers, [{ ...target, values: current }]);
    assert.equal(p.received.length, 1);
    assert.deepEqual(p.received[0]?.answer, target);
    assert.equal(p.note.textContent, "Initial hint");
  });
}

test("an unfinished input method edit cannot submit a half-written answer", async () => {
  const p = mounted();
  p.edit(earlier);
  const held = p.send();
  p.client.composing = true;
  p.save.resolve();
  await setImmediate();
  assert.deepEqual(p.answers, []);
  await held;
  p.client.composing = false;
  p.edit(latest);
  p.submit.resolve();
  await p.send();
  assert.deepEqual(p.answers, [{ ...target, values: latest }]);
});

test("the card locks only while sending, and unlocks before validation focuses the original field", async () => {
  const p = mounted();
  p.edit(earlier);
  const first = p.send();
  await p.send();
  assert.equal(p.drafts.length, 1);
  assert.equal(p.fields.disabled, false);
  p.save.resolve();
  await setImmediate();
  assert.equal(p.fields.disabled, true);
  await p.send();
  assert.deepEqual(p.answers, [{ ...target, values: earlier }]);
  const issues = { n0: "Check duration" };
  p.submit.reject({ body: { details: { errors: issues } } });
  await first;
  assert.equal(p.fields.disabled, false);
  assert.equal(p.button.disabled, false);
  assert.deepEqual(p.errors, [{ issues, focus: true, editable: true }]);
  assert.deepEqual(p.client.read(), earlier);
  p.edit(latest);
  await p.send();
  assert.deepEqual(p.answers.at(-1), { ...target, values: latest });
  assert.equal(p.received.length, 1);
});

test("an unconfirmed save keeps the original answer available and never submits it", async () => {
  const p = mounted();
  p.edit(latest);
  const pending = p.send();
  p.save.reject(new Error("offline"));
  await pending;
  assert.deepEqual(p.answers, []);
  assert.equal(p.fields.disabled, false);
  assert.equal(p.button.disabled, false);
  assert.deepEqual(p.client.read(), latest);
  p.submit.resolve();
  await p.send();
  assert.equal(p.drafts.length, 2);
  assert.deepEqual(p.answers, [{ ...target, values: latest }]);
});

test("a replacement card cannot receive the prior submit after its draft finally saves", async () => {
  const p = mounted();
  p.edit(earlier);
  const held = p.send();
  p.remount();
  p.edit(latest);
  p.save.resolve();
  await held;
  await p.flush();
  assert.deepEqual(p.answers, []);
  assert.deepEqual(p.drafts.at(-1), { ...target, values: latest });
  assert.deepEqual(p.client.read(), latest);
});

for (const moved of [false, true]) test(`a submission failure keeps all text and respects focus (moved ${moved})`, async () => {
  const p = mounted();
  p.edit(latest);
  const first = p.send();
  p.save.resolve();
  await setImmediate();
  const elsewhere = new Node();
  p.document.activeElement = moved ? elsewhere : p.document.body;
  const offline = new Error("offline");
  p.submit.reject(offline);
  await first;
  assert.equal(p.document.activeElement, moved ? elsewhere : p.button);
  assert.equal(p.fields.disabled, false);
  assert.equal(p.button.disabled, false);
  assert.deepEqual(p.client.read(), latest);
  assert.deepEqual(p.answers, [{ ...target, values: latest }]);
  assert.deepEqual(p.errors, [offline]);
});

const receipt = (id: string, pending: string, run = target.run_id) => ({
  input_id: id, key: "answer." + pending, text: "45", source: "person", left_by: { run_id: run, applied: false },
});
const accepted = receipt("mine", question.pending_id), other = receipt("other", "hours");
const queued = { message: "Waiting for the next round" }, refused = { message: "A model is required to continue" };
const past = Array.from({ length: 31 }, (_, i) => ({ run_id: "earlier-" + i, materials: [], awaiting_input: [] }));
const last = { run_id: target.run_id, materials: [], awaiting_input: [] };
const view = {
  work: assistantWorkFixture, rounds: [...past.slice(2), last], earlier_rounds: past[2]!.run_id, objects: [],
  queued_inputs: [other, accepted], problem: queued,
};
function waiting(initial: object) {
  const { createViewLifecycle } = assistantModule("view-lifecycle");
  const session = { curId: view.work.work_id, view: initial, problem: null as Error | null, signal: new AbortController().signal };
  const owner = createViewLifecycle(session, String, () => assert.fail("stream owns the page"), {
    streaming: () => true, readRole: noop, render: noop, renderRecords: noop, drawBoard: noop,
  });
  return {
    answer() { owner.adoptView(view.work.work_id, { ...view, problem: refused }, true, target); },
    snapshot(next: object) { session.view = next; owner.snapshot(); },
    reason() { return session.problem?.message; },
  };
}

test("AC-07: an accepted answer keeps its refusal reason regardless of how much earlier history is open", () => {
  const { replaceWindow } = assistantModule("work-stream");
  const expanded = replaceWindow({ ...view, rounds: [...past, last] }, view);
  assert.equal(expanded.rounds.length, 32);
  for (const [before, after] of [[view, expanded], [expanded, view]]) {
    const page = waiting(before);
    page.answer();
    assert.equal(page.reason(), refused.message);
    page.snapshot(after);
    assert.equal(page.reason(), refused.message);
  }
});

test("AC-07: the precise reason can precede the queue update, but cannot follow a replaced question", () => {
  const parked = (revision: number) => ({ ...view, queued_inputs: [other], rounds: [
    ...view.rounds.slice(0, -1), { ...last, awaiting_input: [{ ...question, pending_revision: revision, parked: true }] },
  ] });
  const page = waiting(parked(question.pending_revision));
  page.answer();
  assert.equal(page.reason(), refused.message);
  page.snapshot(view);
  assert.equal(page.reason(), refused.message);
  const changed = waiting(parked(question.pending_revision + 1));
  changed.answer();
  assert.equal(changed.reason(), undefined);
});

test("AC-07: a newer round or a different queued answer never gets a late refusal", () => {
  const newRound = { ...view, rounds: [...view.rounds.slice(1), { ...last, run_id: "new round" }] };
  const changed = [
    newRound, { ...view, queued_inputs: [other] },
    { ...view, queued_inputs: [other, { ...accepted, input_id: "new" }] },
    { ...view, queued_inputs: [other, receipt("mine", question.pending_id, "another-round")] },
    { ...view, queued_inputs: [other, accepted, { ...accepted, input_id: "duplicate" }] },
    { ...view, queued_inputs: [other, { ...accepted, left_by: { run_id: last.run_id, applied: true } }] },
  ];
  for (const after of changed) {
    const page = waiting(view);
    page.answer();
    assert.equal(page.reason(), refused.message);
    page.snapshot({ ...view, queued_inputs: [accepted] });
    assert.equal(page.reason(), refused.message, "withdrawing an unrelated answer keeps this one");
    page.snapshot(after);
    assert.equal(page.reason(), undefined, "current response is no longer waiting");
    page.answer();
    assert.equal(page.reason(), undefined, "the late receipt cannot bring the old message back");
  }
});

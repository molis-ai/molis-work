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
  const drafts: unknown[] = [], answers: unknown[] = [], errors: unknown[] = [], received: unknown[] = [];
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
    adoptView(id: string, view: unknown) { received.push({ id, view }); return true; },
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

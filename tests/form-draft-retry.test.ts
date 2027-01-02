import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { pageRequest } from "./fixtures/page-request.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

// specs/ai-interaction-experience S1 (AC-26), QA-002: Forms' 「AI 生成题目」 as the page runs it, bundled from its browser source
// the way the plugin's client pack is and run here on a small DOM port. A follow-up the Host refused leaves its reason on the
// editor's note line; tried again, a card the model asked properly takes that reason back, takes focus and can be answered,
// and the form gains no question until the person answers. An answer the Host sends back field by field takes back the reason
// an earlier answer failed with. The note line is the page's own (`showNote`, and the draft's filter `draftNote`, both from
// status.ts): only what the draft said is taken back, never what a save or a publication left there.

const bundle = (file: string, globalName: string) => buildSync({ entryPoints: [fileURLToPath(new URL(`../plugins/native/form/src/browser/${file}`, import.meta.url))],
  bundle: true, write: false, format: "iife", globalName, platform: "browser", target: "es2022" }).outputFiles[0]!.text;
const DRAFT = bundle("draft.ts", "FormDraft"), STATUS = bundle("status.ts", "FormStatus");

class Element {
  hidden = true; inert = false; disabled = false; children: Element[] = [];
  constructor(readonly html = "") {}
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren() { this.children = []; }
}
class Template { content = { firstElementChild: null as Element | null }; set innerHTML(html: string) { this.content.firstElementChild = html ? new Element(html) : null; } }
/** The editor's one note line, as `showNote` paints it. */
class NoteLine {
  hidden = true; textContent = ""; marks = new Set<string>();
  classList = { toggle: (name: string, on: boolean) => { if (on) this.marks.add(name); else this.marks.delete(name); },
    add: (name: string) => { this.marks.add(name); }, remove: (name: string) => { this.marks.delete(name); } };
  scrollIntoView() {}
}

const PROMPT = "另做一份培训反馈问卷，请先问我面向哪种学员和题量。";
const REFUSED = pageText("zh", "form")("form.error.follow-up-incomplete");
const CARD = {
  id: "q-draft-2", kicker: "请确认", title: "培训反馈", footer: { note: "回答后继续", actions: [] },
  fields: ["面向哪种学员？", "要几题？"].map((label, index) => ({ id: "q" + index, label, control: { kind: "text", value: "" } })),
};
const FORM = { id: "form-1", version: 3, title: "培训反馈", questions: ["你的部门", "总体满意度", "讲师表现", "其他建议"].map((title, index) => ({ id: `q${index}`, title, type: "text" })) };
const NEEDS_INPUT = async () => ({ status: "needs_input", interaction: { interaction_id: "draft-2", view: CARD } });
// Everything here is promise work, so one turn of the event loop lets a whole send run its course.
const settle = () => new Promise(resolve => setImmediate(resolve));

type Status = { showNote(page: object, text: string, isError: boolean, scope?: string): void; draftNote(page: object, text: string, isError: boolean): unknown;
  showFailure(page: object, error: unknown, options: { steps?: unknown; scope: string }): void };

function page(replies: Array<() => Promise<unknown>>, locale: "zh" | "en" | "ja" = "zh") {
  const frames: Array<() => void> = [], sent: Array<Record<string, unknown>> = [], done: Array<typeof FORM> = [];
  const cards: Array<{ card: Element; submit: () => void; focused: string[]; shown: Array<{ errors: unknown; focus: unknown }>; destroyed: boolean }> = [];
  const ask = new Element(), button = new Element(), prompt = { value: PROMPT };
  const noteLine = new NoteLine(), editor = { note: noteLine, noteScope: "" };
  const failureView = pageRequest({ origin: "http://localhost", token: () => "", newKey: () => "test",
    fetch: async () => { throw new Error("Unexpected request"); }, readText: pageText(locale, "form") });
  const context = vm.createContext({ HTMLElement: Element, document: { createElement: () => new Template(), documentElement: {} }, requestAnimationFrame: (run: () => void) => frames.push(run),
    crypto: globalThis.crypto, molisWorkRequest: failureView });
  const { showNote, draftNote, showFailure } = vm.runInContext(`${pageTextScript(locale, "form")}\n${STATUS};FormStatus`, context) as Status;
  const { formDraft } = vm.runInContext(`${DRAFT};FormDraft`, context);
  const draft = formDraft({
    host: { interaction: (card: Element, { onSubmit }: { onSubmit: () => void }) => {
      const bound = { card, submit: onSubmit, focused: [] as string[], shown: [] as Array<{ errors: unknown; focus: unknown }>, destroyed: false, read: () => ({ q0: ["1"], q1: ["0"] }),
        showErrors(errors: unknown, options?: { focus?: unknown }) { bound.shown.push({ errors, focus: options?.focus }); },
        focusField(id: string) { bound.focused.push(id); }, destroy() { bound.destroyed = true; } };
      cards.push(bound);
      return bound;
    } },
    request: async (_method: string, path: string, body: Record<string, unknown>) => { assert.equal(path, "/form-1/draft-questions"); sent.push(body); return replies.shift()!(); },
    readText: pageText(locale, "form"), ask, prompt, button, form: () => FORM, available: () => true, done: async (record: typeof FORM) => { done.push(record); },
    // The same one-line port the page gives the draft (client.ts), over the note line's real code.
    note: (text: string, isError: boolean) => draftNote(editor, text, isError),
    failure: (error: unknown, steps?: unknown) => showFailure(editor, error, { steps, scope: "draft" }), reread: async () => true,
  }) as { start(): Promise<void> };
  return { draft, ask, button, prompt, frames, sent, done, cards, editor,
    get line() { return { text: noteLine.textContent, error: noteLine.marks.has("is-error") }; },
    /** Something other than the draft writes on the note line (a save, a publication, another button). */
    say: (text: string, isError: boolean, scope = "") => showNote(editor, text, isError, scope) };
}

test("AC-26 the editor explains an unreadable follow-up in the page's language without adding a question", async () => {
  for (const [locale, text] of [["zh", "当前页面无法显示补充问题，请把要求写得更具体后重试。"],
    ["en", "These follow-up questions can’t be displayed here. Add more detail to your request and try again."]] as const) {
    const p = page([async () => ({ status: "needs_input", interaction: { interaction_id: "draft-2" } })], locale);
    await p.draft.start();
    assert.deepEqual(p.line, { text, error: true });
    assert.equal(p.ask.hidden, true);
    assert.equal(p.prompt.value, PROMPT);
    assert.deepEqual(p.done, []);
  }
});

test("a server object's message is not the editor's failure text", async () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const p = page([() => Promise.reject({ message: "internal detail" })], locale);
    await p.draft.start();
    assert.deepEqual(p.line, { text: pageText(locale, "form")("form.error.request"), error: true });
    assert.equal(p.editor.noteScope, "draft");
    assert.equal(p.prompt.value, PROMPT);
  }
});

test("AC-26, QA-002: after a refused follow-up, the retry's card takes focus and can be answered, the old error is gone, and nothing is added before the answer", async () => {
  const refused = Object.assign(new Error(REFUSED), { code: "form.invalid" });
  const p = page([() => Promise.reject(refused), NEEDS_INPUT,
    async () => ({ status: "done", form: { ...FORM, version: 4, questions: [...FORM.questions, { id: "q4", title: "课程长度合适吗？", type: "text" }] } })]);

  await p.draft.start();
  assert.deepEqual(p.line, { text: REFUSED, error: true }, "the refused follow-up says why");
  assert.equal(p.ask.hidden, true);

  await p.draft.start(); // 「AI 生成题目」 again, with the same request
  for (const run of p.frames.splice(0)) run();
  assert.deepEqual(p.line, { text: "", error: false }, "QA-002 the old generation error is taken back once the new card stands");
  assert.equal(p.ask.hidden, false);
  assert.equal(p.ask.children.length, 1);
  const { html } = p.ask.children[0]!;
  assert.match(html, /data-ix-question="q-draft-2"/u);
  for (const field of CARD.fields) assert.ok(html.includes(field.label));
  assert.equal(p.cards.length, 1);
  assert.equal(p.cards[0]!.card, p.ask.children[0], "and the shared client is bound to it");
  assert.deepEqual(p.cards[0]!.focused, ["q0"], "its first question takes focus");
  assert.equal(p.ask.inert, false, "the card is answerable, not held inert");
  assert.equal(p.button.disabled, false);
  assert.equal(p.prompt.value, PROMPT, "the person's request is kept");
  assert.deepEqual(p.sent.map(body => [body.prompt, "interaction" in body]), [[PROMPT, false], [PROMPT, false]]);
  assert.deepEqual(p.done, [], "no question is added before the person answers");

  p.cards[0]!.submit();
  await settle();
  // The body is built inside the page's realm; it is compared by value.
  assert.deepEqual(JSON.parse(JSON.stringify(p.sent[2])), { prompt: PROMPT, interaction: { interaction_id: "draft-2", values: { q0: ["1"], q1: ["0"] } } },
    "the answer goes on with the same request and the card it answers");
  assert.deepEqual((p.done as Array<{ questions: unknown[] }>).map(record => record.questions.length), [5], "only then does the form gain its questions");
  assert.equal(p.ask.hidden, true);
  assert.equal(p.cards[0]!.destroyed, true);
});

test("AC-26, QA-002: an answer sent back field by field takes back the reason an earlier answer failed with, and marks the fields on the card", async () => {
  const conflictText = pageText("zh", "form")("form.error.conflict");
  const conflict = Object.assign(new Error(conflictText), { code: "form.conflict" });
  const errors = { q0: "请选一项", q1: "题数要在 1 到 20 之间" };
  const fields = Object.assign(new Error("有两个问题没答好"), { code: "form.invalid", details: { errors } });
  const p = page([NEEDS_INPUT, () => Promise.reject(conflict), () => Promise.reject(fields)]);

  await p.draft.start();
  for (const run of p.frames.splice(0)) run();
  const card = p.cards[0]!;

  card.submit();
  await settle();
  assert.deepEqual(p.line, { text: conflictText, error: true }, "an answer refused for no field's sake says why on the note line");
  assert.deepEqual(card.shown, [], "and marks no field");

  card.submit();
  await settle();
  assert.deepEqual(card.shown, [{ errors, focus: true }], "the fields the Host named are marked on the card, focus on the first");
  assert.deepEqual(p.line, { text: "", error: false }, "QA-002 the earlier reason is taken back, not shown beside the field errors");
  assert.equal(p.editor.noteScope, "");
  assert.equal(p.sent.length, 3);
  assert.equal(p.cards.length, 1, "it is still the one card, with the person's picks");
  assert.equal(card.destroyed, false);
  assert.equal(p.ask.hidden, false);
  assert.equal(p.ask.inert, false, "and it can be answered again");
  assert.deepEqual(p.done, [], "no question is added");
});

test("AC-26, QA-002: a card that stands takes back only what the draft said, not what a save, a publication or another button left on the note line", async () => {
  for (const scope of ["save", "publication", "required", ""]) {
    const text = `别处留下的话（${scope || "没有范围"}）`;
    const p = page([NEEDS_INPUT, async () => ({ status: "done", form: FORM })]);
    p.say(text, true, scope);
    await p.draft.start();
    for (const run of p.frames.splice(0)) run();
    assert.equal(p.ask.hidden, false, "the card stands");
    assert.deepEqual(p.line, { text, error: true }, `a note in scope "${scope}" stays`);
    assert.equal(p.editor.noteScope, scope);
    p.cards[0]!.submit();
    await settle();
    assert.deepEqual(p.done, [FORM]);
    assert.deepEqual(p.line, { text, error: true }, "successful generation leaves other failures visible");
    assert.equal(p.editor.noteScope, scope);
  }
});

test("a refused binding leaves the answers visible and waits for an explicit new request in each page language", async () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const refusal = Object.assign(new Error("Host message"), { code: "actions.configuration_changed" });
    const p = page([NEEDS_INPUT, () => Promise.reject(refusal), async () => ({ status: "done", form: FORM })], locale);
    await p.draft.start();
    const original = p.cards[0]!;
    original.submit();
    await settle();
    assert.deepEqual(p.line, { text: pageText(locale, "form")("form.ai.binding-changed"), error: true });
    assert.equal(p.ask.hidden, false);
    assert.equal(original.destroyed, false);
    assert.equal(p.sent.length, 2);
    assert.equal(p.prompt.value, PROMPT);
    assert.deepEqual(p.done, []);
    await p.draft.start();
    assert.deepEqual(JSON.parse(JSON.stringify(p.sent.at(-1))), { prompt: PROMPT });
    assert.equal(original.destroyed, true);
    assert.deepEqual(p.done, [FORM]);
    assert.equal(p.sent.length, 3);
    assert.deepEqual(p.line, { text: "", error: false }, "the previous refusal must not tell the person to generate again");
    assert.equal(p.editor.noteScope, "");
  }
});

test("P1-91 a truncated needs_input reply shows the truncation note without hiding unreadable-card errors", async () => {
  const truncatedNote = pageText("en", "form")("common.model.answer-truncated");
  const p = page([async () => ({ status: "needs_input", truncated: true, interaction: { interaction_id: "draft-2", view: CARD } })], "en");
  await p.draft.start();
  assert.equal(p.ask.hidden, false);
  assert.deepEqual(p.line, { text: truncatedNote, error: false });

  const partial = page([async () => ({ status: "done", form: FORM, truncated: true })], "en");
  partial.say(REFUSED, true, "draft");
  await partial.draft.start();
  assert.deepEqual(partial.done, [FORM]);
  assert.deepEqual(partial.line, { text: truncatedNote, error: false });

  const broken = page([async () => ({ status: "needs_input", truncated: true, interaction: { interaction_id: "draft-2" } })], "en");
  await broken.draft.start();
  assert.equal(broken.ask.hidden, true);
  assert.deepEqual(broken.line, { text: pageText("en", "form")("form.ai.cannot-draw"), error: true });
});

test("P2-9: background AI draft failure while switched away preserves failure and restores check_result on resume to release asked/card", async () => {
  const frames: Array<() => void> = [];
  const sentKeys: Array<string | undefined> = [];
  const toasts: string[] = [];
  const failureSteps: Array<{ error: unknown; check_result?: () => void }> = [];
  let activeForm: typeof FORM | null = FORM;
  let rereads = 0;
  const FORM_B = { ...FORM, id: "form-2", title: "其他表单" };
  const ask = new Element(), button = new Element(), prompt = { value: PROMPT };
  const noteLine = new NoteLine(), editor = { note: noteLine, noteScope: "" };
  const failureView = pageRequest({ origin: "http://localhost", token: () => "", newKey: () => "test",
    fetch: async () => { throw new Error("Unexpected request"); }, readText: pageText("zh", "form") });
  const context = vm.createContext({
    HTMLElement: Element,
    document: { createElement: () => new Template(), documentElement: {} },
    requestAnimationFrame: (run: () => void) => frames.push(run),
    crypto: globalThis.crypto,
    molisWorkRequest: failureView,
  });
  const { draftNote } = vm.runInContext(`${pageTextScript("zh", "form")}\n${STATUS};FormStatus`, context) as Status;
  const { formDraft } = vm.runInContext(`${DRAFT};FormDraft`, context);
  let rejectPending!: (error: unknown) => void;
  let callIndex = 0;
  let submitCard!: () => void;
  const cards: Array<{ destroyed: boolean }> = [];
  const draft = formDraft({
    host: {
      showToast: (text: string) => { toasts.push(text); },
      interaction: (_card: Element, { onSubmit }: { onSubmit: () => void }) => {
        submitCard = onSubmit;
        const bound = { read: () => ({ q0: ["1"] }), showErrors() {}, focusField() {}, destroyed: false, destroy() { bound.destroyed = true; } };
        cards.push(bound);
        return bound;
      },
    },
    request: async (_method: string, _path: string, _body: Record<string, unknown>, _signal?: unknown, key?: string) => {
      sentKeys.push(key);
      callIndex += 1;
      if (callIndex === 1) return NEEDS_INPUT();
      if (callIndex === 2) return await new Promise((_resolve, reject) => { rejectPending = reject; });
      return { status: "done", form: FORM };
    },
    ask, prompt, button, form: () => activeForm, available: () => true,
    done: async () => {},
    note: (text: string, isError: boolean) => draftNote(editor, text, isError),
    failure: (error: unknown, steps?: { check_result?: () => void }) => { failureSteps.push({ error, check_result: steps?.check_result }); },
    reread: async () => { rereads += 1; return true; },
  }) as { start(): Promise<void>; suspend(): void; resume(): void };

  // 1. Start draft on form-1 -> card shown -> user submits card -> switches away to form-2 while request is in flight.
  await draft.start();
  for (const run of frames.splice(0)) run();
  assert.equal(ask.hidden, false);
  submitCard();
  await settle();
  const originalKey = sentKeys[1];
  assert.ok(originalKey);

  draft.suspend();
  activeForm = FORM_B;
  draft.resume();
  assert.equal(ask.hidden, true);

  // 2. In-flight request fails while user is on form-2: toast shown, no failure pushed onto form-2.
  const backgroundFailure = Object.assign(new Error("network drop"), { status: 0, code: "network" });
  rejectPending(backgroundFailure);
  await settle();
  assert.equal(toasts.length, 1);
  assert.equal(failureSteps.length, 0);

  // 3. User returns to form-1: card and saved failure + check_result step are restored immediately.
  draft.suspend();
  activeForm = FORM;
  draft.resume();
  assert.equal(ask.hidden, false, "card stays mounted until user checks result");
  assert.equal(failureSteps.length, 1, "preserved background failure is surfaced on resume");
  assert.equal(failureSteps[0]!.error, backgroundFailure);
  assert.equal(typeof failureSteps[0]!.check_result, "function");

  // 4. Confirming check_result rereads form-1 and releases asked key + card.
  failureSteps[0]!.check_result!();
  await settle();
  assert.equal(rereads, 1);
  assert.equal(cards[0]!.destroyed, true, "confirmed reread destroys stuck card");
  assert.equal(ask.hidden, true, "ask container hidden after check_result");
  await draft.start();
  assert.notEqual(sentKeys.at(-1), originalKey, "new request gets a fresh idempotency key after check_result");
});

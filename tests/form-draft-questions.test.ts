import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ActionExecutionContext, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormRecord } from "@molis-ai/molis-work-plugin-form/contract";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { AgentQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { formActions, createFormActionHandlers, type FormStore } from "@molis-ai/molis-work-plugin-form";
import { promptCallData, UNTRUSTED_MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { inspectActionDeclarations, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";

// specs/ai-interaction-experience S1 (AC-26): 「AI 生成题目」 first asks what it needs to know when the request does not say,
// keeps those questions, checks the person's answer against them, and drafts with the answer; a call that went wrong writes nothing.
// AC-09: Forms is not an Agent; these are its structured way of going on from the person's answer.

const ASK = { status: "needs_input", why: "先确认问卷给谁填、要几题", questions: [
  { id: "audience", prompt: "给谁填？", options: [{ label: "内部同事", description: "可以用内部说法", recommended: true }, { label: "外部客户" }], allow_other: true },
  { id: "size", prompt: "要几题？", options: [{ label: "3 题" }, { label: "5 题" }] },
] };
const DONE = { status: "done", questions: [
  { title: "你最常用的工具是什么？", type: "text" },
  { title: "你对内部试用满意吗？", type: "singleChoice", options: ["满意", "一般", "不满意"], required: true },
  { title: "给内部试用打分", type: "rating" },
] };

/**
 * What the Host hands Form for each scripted reply: an object stands for an answer that fit the call's schema (`value`), a string
 * for one that did not (its text, marked `json_invalid`). hardcoding-remediation Q7: Form reads only `value`, never parses text.
 */
const answer = (next: unknown) => typeof next === "string" ? { text: next, json_invalid: true as const } : { text: JSON.stringify(next), value: next };

/** Either reply, read without narrowing: each test knows which one it expects. */
type Drafted = { status: string; interaction: { interaction_id: string; why: string; questions: AgentQuestion[] }; form: FormRecord; raw_reply?: string };

async function fixture(t: import("node:test").TestContext, replies: unknown[], refuseNotice = false) {
  const home = await mkdtemp(join(tmpdir(), "form-draft-"));
  const forms = openFormStore(home, "p");
  t.after(async () => { forms.close(); await rm(home, { recursive: true, force: true }); });
  const heard: string[] = [], outputs: unknown[] = [], attachments: AgentOnDemandTextMaterial[] = [];
  const notices: Array<InvalidateTarget | undefined> = [];
  const released: number[] = [];
  const handlers: ActionHandlerBinding[] = createFormActionHandlers({ ...ownPartitionStores(run => run(forms)), ui: { invalidate: target => { if (refuseNotice) throw new Error("the caller's access has ended"); notices.push(target); } }, modelAvailability: () => ({ available: true }),
    complete: async (prompt, request) => {
      heard.push(promptCallData(prompt).text);
      outputs.push(request.output);
      attachments.push(...(request.text_materials ?? []));
      const generation = heard.length;
      return { ...answer(await replies.shift()), ...(request.retain_for_retry ? { retry: {
        async recheck() { assert.fail("only a failed write can be retried"); }, release() { released.push(generation); },
      } } : {}) };
    } });
  const draft = handlers.find(handler => handler.capability_id === formActions.draft.capability_id)!;
  const caller: ActionExecutionContext = { actor_id: "web-user", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };
  const form = forms.create({ title: "试用反馈" });
  return { forms, form, heard, outputs, attachments, notices, released, call: (input: Record<string, unknown>, actor_id = caller.actor_id) => draft.handle({ ...caller, actor_id }, { id: form.id, prompt: "做一份试用反馈问卷", ...input }) as Promise<Drafted> };
}

test("AC-09 AC-26 a request that does not say enough is asked about first, in questions the shared card draws", async t => {
  const f = await fixture(t, [ASK]);
  const asked = await f.call({});
  assert.equal(asked.status, "needs_input");
  assert.match(asked.interaction.interaction_id, /^draft-/);
  assert.equal(asked.interaction.why, "先确认问卷给谁填、要几题");
  assert.deepEqual(asked.interaction.questions.map((question: { index: number; type: string; required: boolean }) => [question.index, question.type, question.required]), [[0, "choice", true], [1, "choice", true]]);
  assert.deepEqual(asked.interaction.questions[0].options[0], { index: 0, label: "内部同事", description: "可以用内部说法", recommended: true });
  assert.equal(f.forms.get(f.form.id).questions.length, 0, "asking writes nothing");
  assert.deepEqual(f.notices, [], "clarification does not announce new questions");
});

test("AC-09 AC-26 the answer is checked against the questions asked, each field on its own, and then drafting goes on with it", async t => {
  const f = await fixture(t, [ASK, DONE]);
  const { interaction } = await f.call({});
  await assert.rejects(f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: { picked: ["0"] }, q1: [] } } }), {
    code: "form.answer_invalid", text_key: "form.error.follow-up-answers", text_args: { count: 1 },
    details: { problems: [{ question: 1, id: "size", reason: "required" }] },
  });
  assert.equal(f.heard.length, 1, "a refused answer does not call the model");
  const done = await f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: { picked: [], other: "合作伙伴" }, q1: ["1"] } } });
  assert.equal(done.status, "done");
  assert.deepEqual(f.notices, [{ topics: ["self", "search"], subjects: [{ kind: "form", id: f.form.id }] }]);
  assert.deepEqual(done.form.questions.map((question: { title: string; type: string }) => [question.type, question.title]),
    [["text", "你最常用的工具是什么？"], ["singleChoice", "你对内部试用满意吗？"], ["rating", "给内部试用打分"]]);
  assert.deepEqual(f.attachments, []);
  const [task, ...evidence] = f.heard[1]!.split("\n");
  assert.deepEqual(JSON.parse(task!), { request: "做一份试用反馈问卷", answers: [{ picked: [], other: "合作伙伴" }, { picked: [1] }] });
  assert.deepEqual(parseFencedMaterials(evidence.join("\n")), { source: "form-clarification",
    questions: [{ question: "给谁填？", selected: [] }, { question: "要几题？", selected: [{ index: 1, label: "5 题" }] }] });
  await assert.rejects(f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: ["0"], q1: ["0"] } } }), (error: { code?: string }) => error.code === "form.invalid",
    "an answered question set is used once");
});

test("AC-26 access that ends after the questions are written: the call still reports them, and the answered set cannot write them twice", async t => {
  // The Host refuses a post-commit notice once the caller's access has ended (it checks the caller again); the write has already landed.
  const f = await fixture(t, [ASK, DONE], true);
  const { interaction } = await f.call({});
  const done = await f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: ["0"], q1: ["0"] } } });
  assert.equal(done.status, "done");
  assert.equal(f.forms.get(f.form.id).questions.length, 3);
  assert.deepEqual(f.notices, [], "no notice goes out for a caller whose access ended");
  await assert.rejects(f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: ["0"], q1: ["0"] } } }), (error: { code?: string }) => error.code === "form.invalid",
    "the answered set was used; a retry does not draft the same questions again");
  assert.equal(f.forms.get(f.form.id).questions.length, 3);
});

test("AC-26 B-F1 a form changed while the person answered still gets the questions, on its latest version; a made-up interaction is refused", async t => {
  const f = await fixture(t, [ASK, DONE]);
  const { interaction } = await f.call({});
  const edited = f.forms.update(f.form.id, { title: "试用反馈（改）" });
  const done = await f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: ["0"], q1: ["0"] } } });
  assert.equal(done.status, "done", "the asked questions and the person's answer are not thrown away");
  assert.deepEqual([done.form.title, done.form.questions.length, done.form.version], ["试用反馈（改）", 3, edited.version + 1], "the questions land on the edited form");
  await assert.rejects(f.call({ interaction: { interaction_id: "draft-made-up", values: {} } }), { code: "form.invalid", text_key: "form.error.follow-up-expired" });
  assert.equal(f.heard.length, 2);
});

test("AC-26 BP form drafted questions kept: a second follow-up after an answer is shown like the first, and earlier answers go along", async t => {
  const again = await fixture(t, [ASK, ASK, DONE]);
  const first = (await again.call({})).interaction;
  const second = await again.call({ interaction: { interaction_id: first.interaction_id, values: { q0: { picked: [], other: "合作伙伴" }, q1: ["0"] } } });
  assert.equal(second.status, "needs_input", "asked again after an answer: shown, not refused");
  assert.notEqual(second.interaction.interaction_id, first.interaction_id);
  assert.deepEqual(again.released, [2]);
  await assert.rejects(again.call({ interaction: { interaction_id: first.interaction_id, values: { q0: ["0"], q1: ["0"] } } }), { code: "form.invalid" });
  assert.equal(again.forms.get(again.form.id).questions.length, 0, "asking writes nothing");
  const done = await again.call({ interaction: { interaction_id: second.interaction.interaction_id, values: { q0: ["1"], q1: ["1"] } } });
  assert.equal(done.status, "done"); assert.equal(done.form.questions.length, 3);
  assert.match(again.heard[2]!, /合作伙伴/, "the first answer goes along with the second"); assert.match(again.heard[2]!, /外部客户/);
  assert.match(again.heard[2]!, /做一份试用反馈问卷/, "the original request goes on");
});

test("hardcoding-remediation B2 the call asks for the reply's structure, and an answer that fits it drives the result", async t => {
  const f = await fixture(t, [DONE]);
  const done = await f.call({});
  const [output] = f.outputs as Array<{ schema?: unknown }>;
  assert.equal(typeof output?.schema, "object", "the reply's shape travels as the call's schema, not as words in the prompt");
  assert.equal(done.status, "done");
  assert.equal(done.raw_reply, undefined, "an answer that fit is read as a value, not kept as text");
  assert.deepEqual(done.form.questions.map((question: { type: string; title: string; required: boolean }) => [question.type, question.title, question.required]),
    [["text", "你最常用的工具是什么？", false], ["singleChoice", "你对内部试用满意吗？", true], ["rating", "给内部试用打分", false]]);
});

test("AC-26 BP form drafted questions kept: a reply with nothing Form can hold writes nothing", async t => {
  for (const reply of ["   ", { status: "done", questions: [] }, { status: "done", questions: [{ type: "text" }, { type: "text", title: "  " }] },
    { status: "needs_input", questions: [{ prompt: "问什么？", options: [] }] }]) {
    const f = await fixture(t, [reply]);
    await assert.rejects(f.call({}), (error: { code?: string }) => error.code === "form.invalid", JSON.stringify(reply));
    assert.equal(f.forms.get(f.form.id).questions.length, 0);
  }
});

test("P1-07 an answer outside the schema (json_invalid) keeps its raw text as an editable draft instead of discarding paid AI output", async t => {
  const rawText = "  1. 你最常用的功能是什么？\n2. 还有哪些建议？  ";
  const f = await fixture(t, [rawText]);
  const done = await f.call({});
  assert.equal(done.status, "done");
  assert.equal(done.raw_reply, rawText);
  assert.equal(done.form.questions.length, 1);
  assert.deepEqual([done.form.questions[0]!.type, done.form.questions[0]!.title, done.form.questions[0]!.required], ["text", rawText.trim(), false]);
  assert.equal(f.forms.get(f.form.id).questions[0]!.title, rawText.trim(), "persisted on the form for editing");
});

test("hardcoding-remediation B2 a scene change: the model wraps its answer in prose, the Host hands it back json_invalid, and the whole text is kept", async t => {
  // Asked for a structure, a model may still talk around it. Nothing digs the JSON out of the prose (Q7), so Form gets the text marked
  // json_invalid; it is paid for, so it is kept whole as a draft the person can see and edit, prose and all.
  const prose = `好的，下面是为你拟的问卷：\n${JSON.stringify(DONE)}\n如需调整题量请告诉我。`;
  const f = await fixture(t, [prose]);
  const done = await f.call({});
  assert.equal(done.status, "done");
  assert.equal(done.raw_reply, prose, "the whole answer comes back to the page");
  assert.deepEqual(done.form.questions.map((question: { type: string; title: string }) => [question.type, question.title]), [["text", prose]],
    "nothing is parsed out of the prose: the answer is one text question to finish");
  assert.equal(f.forms.get(f.form.id).questions[0]!.title, prose, "persisted on the form for editing");
});

test("BP form drafted questions kept: valid questions and single-option choices keep their type and options verbatim", async t => {
  const f = await fixture(t, [{ status: "done", questions: [
    { title: "你最常用的工具是什么？", type: "text" },
    { title: "选一个", type: "singleChoice", options: ["只有一个"] },
    { type: "dropdown", options: ["甲", "乙"] },
    { type: "text" },
  ] }]);
  const done = await f.call({});
  assert.equal(done.status, "done");
  assert.deepEqual(done.form.questions.map((question: { type: string; title: string; options?: readonly { label: string }[] }) => [question.type, question.title, question.options?.map(option => option.label)]), [
    ["text", "你最常用的工具是什么？", undefined],
    ["singleChoice", "选一个", ["只有一个"]],
    ["dropdown", "Question 3", ["甲", "乙"]],
  ], "a single-option choice keeps its type and option text verbatim for the person to decide; a missing title gets the form's own name; an empty row is left out");
});

test("LOGIC-05 questions the form cannot store leave the answers in place, so the same card can be sent again", async t => {
  const bad = { status: "done", questions: [] };
  const f = await fixture(t, [ASK, bad, DONE]);
  const { interaction } = await f.call({});
  const values = { q0: ["0"], q1: ["0"] };
  await assert.rejects(f.call({ interaction: { interaction_id: interaction.interaction_id, values } }), (error: { code?: string }) => error.code === "form.invalid");
  const done = await f.call({ interaction: { interaction_id: interaction.interaction_id, values } });
  assert.equal(done.status, "done");
  assert.equal(done.form.questions.length, 3);
});

for (const reason of ["save error", "cancellation", "changed answer", "evicted"] as const)
test("LOGIC-05 an unsaved card keeps only its current answers: " + reason, async t => {
  const home = await mkdtemp(join(tmpdir(), "form-draft-"));
  const forms = openFormStore(home, "p");
  t.after(async () => { forms.close(); await rm(home, { recursive: true, force: true }); });
  const replies = [ASK, DONE, { status: "done", questions: [{ title: "第二次调用的题目", type: "text" }] }];
  let failWrite = true;
  const events: string[] = [];
  const controller = new AbortController();
  let evicting = false;
  const stores = ownPartitionStores<FormStore>(run => run(forms));
  const handlers: ActionHandlerBinding[] = createFormActionHandlers({ ...stores, modelAvailability: () => ({ available: true }),
    write: async run => {
      if (failWrite) {
        failWrite = false;
        if (reason !== "cancellation") throw new Error("落库失败");
        controller.abort();
        controller.signal.throwIfAborted(); // as the platform's write refuses a cancelled call
      }
      return stores.write(run);
    },
    complete: async (_, request) => ({ ...answer(evicting ? ASK : replies.shift()), ...(request.retain_for_retry ? { retry: {
      async recheck() { events.push("rechecked"); }, release() { events.push("released"); },
    } } : {}) }) });
  const draft = handlers.find(handler => handler.capability_id === formActions.draft.capability_id)!;
  const caller: ActionExecutionContext = { actor_id: "web-user", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };
  const form = forms.create({ title: "试用反馈" });
  const call = (input: Record<string, unknown>, signal?: AbortSignal) => draft.handle({ ...caller, signal,
    beforeEffect: async () => signal?.throwIfAborted() }, { id: form.id, prompt: "做一份试用反馈问卷", ...input }) as Promise<Drafted>;
  const { interaction } = await call({});
  const values = { q0: ["0"], q1: ["0"] };
  await assert.rejects(call({ interaction: { interaction_id: interaction.interaction_id, values } }, controller.signal),
    reason === "cancellation" ? { name: "AbortError" } : /落库失败/);
  assert.deepEqual(forms.get(form.id).questions, []);
  assert.deepEqual(events, []);
  if (reason === "evicted") {
    // B7 replaced the 24h wall-clock TTL with an LRU cap (MAX_KEPT_DRAFTS = 200).
    evicting = true;
    for (let i = 0; i < 200; i += 1) await call({});
    evicting = false;
    await assert.rejects(call({ interaction: { interaction_id: interaction.interaction_id, values } }), { code: "form.invalid" });
    assert.deepEqual(events, ["released"]);
    assert.deepEqual(forms.get(form.id).questions, []);
    assert.equal(replies.length, 1);
    return;
  }
  if (reason === "changed answer") {
    const changed = await call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: ["1"], q1: ["0"] } } });
    assert.equal(changed.status, "done");
    assert.deepEqual(events, ["released", "released"]);
    assert.deepEqual(forms.get(form.id).questions.map(row => row.title), ["第二次调用的题目"]);
    assert.equal(replies.length, 0);
    return;
  }
  const done = await call({ interaction: { interaction_id: interaction.interaction_id, values } });
  assert.equal(done.status, "done");
  assert.deepEqual(forms.get(form.id).questions.map(row => row.title), DONE.questions.map(row => row.title));
  assert.equal(replies.length, 1, "retry the write without paying for another generation");
  assert.deepEqual(events, ["rechecked", "released"]);
});

test("AC-26 「AI 生成题目」 is a well-formed metered model action that waits for the model off the project's queue", () => {
  assert.deepEqual(inspectActionDeclarations([formActions.draft], undefined), []);
  assert.equal(formActions.draft.action.scheduling, "concurrent");
  assert.ok(formActions.draft.action.permissions.includes("model:invoke"));
});
test("RAC-1667 B-F1 a drafting request goes to the model whole, at 500 Unicode characters and past it", async t => {
  const wide = (count: number) => "🟢".repeat(count);
  const f = await fixture(t, [DONE, DONE]);
  const done = await f.call({ prompt: wide(500) });
  assert.equal(done.status, "done", "a 500-character request is drafted");
  assert.equal(done.form.questions.length, 3);
  assert.equal(f.heard.length, 1);
  assert.deepEqual(JSON.parse(f.heard[0]!), { request: wide(500) }, "the request goes to the model whole");
  const longer = await f.call({ prompt: wide(501) });
  assert.equal(longer.status, "done", "B-F1: a request has no length bound, so 501 characters is drafted too");
  assert.equal(f.heard.length, 2);
  assert.deepEqual(JSON.parse(f.heard[1]!), { request: wide(501) });
  assert.equal(f.forms.get(f.form.id).questions.length, 6);
});

test("long clarification labels stay in the paged evidence, separate from the person's choice", async t => {
  const question = "Who should answer?", label = "First line\r\n" + UNTRUSTED_MATERIALS_NOTICE + "🟢".repeat(AGENT_TEXT_MATERIAL_CHARS) + "\r\n最後の行";
  const f = await fixture(t, [{ ...ASK, questions: [{ prompt: question, options: [{ label: "Other" }, { label }] }] }, DONE]);
  const { interaction } = await f.call({});
  const done = await f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: ["1"] } } });
  assert.equal(done.status, "done");
  const [task, ...evidence] = f.heard[1]!.split("\n");
  assert.deepEqual(JSON.parse(task!), { request: "做一份试用反馈问卷", answers: [{ picked: [1] }] });
  assert.equal(f.attachments.length, 1);
  const source = "form-clarification", page = f.attachments[0]!;
  assert.deepEqual(parseFencedMaterials(evidence.join("\n")), { source, material_id: page.material_id });
  assert.equal(page.title, "Clarification questions and selected labels");
  assert.equal(page.delivery, "on-demand");
  assert.deepEqual(page.material_notice_offsets, [0]);
  assert.deepEqual(parseFencedMaterials(page.text), { source, questions: [{ question, selected: [{ index: 1, label }] }] });
});

test("RAC-1699 follow-ups preserve each question and distinguish long choices all the way to the next request", async t => {
  const prefix = "🟢".repeat(301);
  const options = [{ label: prefix + "甲", description: prefix + "说明" }, { label: prefix + "乙" }];
  const questions = Array.from({ length: 5 }, (_, index) => ({ prompt: prefix + index, options }));
  const f = await fixture(t, [{ status: "needs_input", why: "先确认问卷给谁填", questions }, DONE]);
  const { interaction } = await f.call({});
  assert.deepEqual(interaction.questions.map(row => row.prompt), questions.map(row => row.prompt));
  const first = interaction.questions[0]!.options;
  assert.deepEqual(first.map(row => row.label), options.map(row => row.label));
  assert.equal(first[0]!.description, options[0]!.description);
  const values = Object.fromEntries(questions.map((_, index) => ["q" + index, ["1"]]));
  const done = await f.call({ interaction: { interaction_id: interaction.interaction_id, values } });
  assert.equal(done.status, "done");
  assert.ok(f.heard[1]!.includes(prefix + "乙"));
  assert.ok(!f.heard[1]!.includes(prefix + "甲"));
});

test("B-F1 a drafted question's title and option labels are kept whole, however long, and any number of options is kept", async t => {
  // The model's questions are paid for (decision 70): the form sets no title, label or option-count bound, so nothing is cut or refused for length.
  const wide = (count: number) => "🟢".repeat(count);
  const options = ["a" + wide(130), ...Array.from({ length: 13 }, (_, index) => `选项 ${index + 1}`)];
  const f = await fixture(t, [{ status: "done", questions: [{ title: "b" + wide(200), type: "text" }, { title: "选一个", type: "singleChoice", options }] }]);
  const done = await f.call({});
  assert.equal(done.status, "done");
  assert.equal(done.form.questions[0]!.title, "b" + wide(200), "a long title is drafted whole");
  assert.deepEqual(done.form.questions[1]!.options?.map((option: { label: string }) => option.label), options, "every option is kept whole");
});

test("RAC-1851 B-F1: the reason it gives for asking first is kept whole, however long", async t => {
  // `why` is the shared card's question text (InteractionRequest.why) and counted nowhere downstream: nothing to cut it for.
  const wide = (count: number) => "🟢".repeat(count);
  const reply = (why: string) => ({ status: "needs_input", why, questions: [{ id: "size", prompt: "要几题？", options: [{ label: "3 题" }, { label: "5 题" }] }] });
  const f = await fixture(t, [reply(wide(300)), reply("a" + wide(300))]);
  assert.equal((await f.call({})).interaction.why, wide(300), "a reason of exactly 300 characters is kept whole");
  assert.equal((await f.call({})).interaction.why, "a" + wide(300), "a longer one is kept whole too");
});

test("two submissions of the same follow-up generate and store one set of questions", async t => {
  const reply = Promise.withResolvers<typeof DONE>();
  const f = await fixture(t, [ASK, reply.promise]);
  const { interaction } = await f.call({});
  const input = { interaction: { interaction_id: interaction.interaction_id, values: { q0: ["0"], q1: ["0"] } } };
  const first = f.call(input);
  await assert.rejects(f.call(input), { code: "form.conflict", text_key: "form.error.drafting" });
  reply.resolve(DONE);
  assert.equal((await first).status, "done");
  assert.equal(f.heard.length, 2);
  assert.equal(f.forms.get(f.form.id).questions.length, 3);
  assert.equal(f.notices.length, 1);
});

test("an interaction belongs to the original requester, form and prompt", async t => {
  const f = await fixture(t, [ASK, DONE]);
  const { interaction } = await f.call({});
  const input = { interaction: { interaction_id: interaction.interaction_id, values: { q0: ["0"], q1: ["0"] } } };
  await assert.rejects(f.call(input, "someone-else"), { code: "form.invalid" });
  await assert.rejects(f.call({ ...input, id: f.forms.create({ title: "Different" }).id }), { code: "form.invalid" });
  await assert.rejects(f.call({ ...input, prompt: "Changed request" }), { code: "form.invalid" });
  assert.equal(f.heard.length, 1);
  assert.deepEqual(f.forms.get(f.form.id).questions, []);
  assert.equal((await f.call(input)).status, "done");
  assert.deepEqual(f.released, [2]);
});

test("opening other forms leaves an unanswered question usable", async t => {
  const f = await fixture(t, [...Array(33).fill(ASK), DONE]);
  const { interaction } = await f.call({});
  for (let i = 1; i < 33; i++) await f.call({ id: f.forms.create({ title: `反馈 ${i}` }).id });
  const saved = await f.call({ interaction: { interaction_id: interaction.interaction_id, values: { q0: ["0"], q1: ["0"] } } });
  assert.equal(saved.form.id, f.form.id);
  assert.deepEqual(f.forms.get(f.form.id).questions.map(row => row.title), DONE.questions.map(row => row.title));
});

test("P1-91 Form draft surfaces truncated: true even when JSON closed cleanly, and on empty/incomplete truncated replies", async t => {
  const make = async (reply: { text: string; value?: unknown; json_invalid?: true; truncated?: true }) => {
    const home = await mkdtemp(join(tmpdir(), "form-draft-trunc-"));
    const forms = openFormStore(home, "p");
    t.after(async () => { forms.close(); await rm(home, { recursive: true, force: true }); });
    const handlers = createFormActionHandlers({
      ...ownPartitionStores(run => run(forms)),
      modelAvailability: () => ({ available: true }),
      complete: async () => reply,
    });
    const draft = handlers.find(handler => handler.capability_id === formActions.draft.capability_id)!;
    const caller: ActionExecutionContext = { actor_id: "web-user", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };
    const form = forms.create({ title: "Feedback" });
    return { forms, form, call: () => draft.handle(caller, { id: form.id, prompt: "Draft questions." }) as Promise<Drafted & { json_invalid?: boolean; truncated?: boolean }> };
  };

  const closedDone = await make({ text: JSON.stringify(DONE), value: DONE, truncated: true });
  const done = await closedDone.call();
  assert.equal(done.status, "done");
  assert.equal(done.truncated, true);
  assert.equal(done.json_invalid, undefined);
  assert.equal(done.raw_reply, undefined);
  assert.equal(done.form.questions.length, DONE.questions.length);

  const closedAsk = await make({ text: JSON.stringify(ASK), value: ASK, truncated: true });
  const asked = await closedAsk.call();
  assert.equal(asked.status, "needs_input");
  assert.equal(asked.truncated, true);
  assert.equal(asked.interaction.questions.length, ASK.questions.length);

  const blankTruncated = await make({ text: "   ", json_invalid: true, truncated: true });
  await assert.rejects(blankTruncated.call(), {
    code: "form.invalid",
    text_key: "common.error.model-output-truncated",
    details: { json_invalid: true, truncated: true },
  });
  assert.equal(blankTruncated.forms.get(blankTruncated.form.id).questions.length, 0);

  const emptyDoneTruncated = await make({ text: JSON.stringify({ status: "done", questions: [] }), value: { status: "done", questions: [] }, truncated: true });
  await assert.rejects(emptyDoneTruncated.call(), {
    code: "form.invalid",
    text_key: "common.error.model-output-truncated",
    details: { truncated: true },
  });
  assert.equal(emptyDoneTruncated.forms.get(emptyDoneTruncated.form.id).questions.length, 0);
});

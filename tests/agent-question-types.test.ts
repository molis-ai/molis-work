import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentQuestionHtml, QUESTION_CARD_TYPES, hostReferenceKinds, questionErrors } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { projectQuestion } from "@molis-ai/molis-work-service-agent-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentPendingQuestion, AgentQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { questionAnswer, questionProblems } from "@molis-ai/molis-work-plugin-sdk";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

// specs/ai-interaction-experience T1 (AC-27): words, numbers, dates and a date and time are offered once both surfaces draw them.

const packs = chinesePagePacks();
const say = pageTextForPacks("zh", packs);
const ASKED = { why: "约下周的复盘会", questions: [
  { id: "title", type: "text", prompt: "会议标题", maxLength: 2 },
  { id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true, unit: "分钟" },
  { id: "due", type: "date", prompt: "截止日期", required: false },
  { id: "at", type: "datetime", prompt: "开会时间", min: "2026-10-19T09:00:00.000000001+08:00" },
] };

type Tool = { name: string; input_schema: { properties: { questions: { items: { properties: Record<string, { enum?: string[] }> } } } } };

// AC-11 (the Molis adapter): the Host hands the Runtime its question types and reads the values back as the Runtime checks them.
test("AC-11 AC-27-1 AC-27-3 AC-27-5 AC-27-6: the model is offered the six types, and the card's values reach the run as the Runtime checks them", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "agent-question-types-"));
  const bodies: Array<{ tools?: Tool[]; messages?: unknown }> = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(await new Request(input, init).text()) as { tools?: Tool[]; messages?: unknown };
    bodies.push(body);
    return bodies.length === 1 ? cogniaScriptedResponse({ name: "ask-user", input: ASKED }) : cogniaModelResponse("复盘会已安排。");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "45dd854a-6ed1-41cd-93d8-eb1b8d823079", appVersion: "1.0.0" },
    storageRoot: join(home, "sdk"), questionTypes: QUESTION_CARD_TYPES, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
  });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "questions", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Questions" });
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
  const handle = await adapter.start({ ...owner, session, role_id: "helper", role, task: "约复盘会" });
  const deadline = Date.now() + 20_000;
  let pending: AgentPendingQuestion | undefined;
  while (!(pending = (await adapter.read(handle.ref)).awaiting_input.find(item => item.answerable && item.kind === "questionnaire"))) {
    assert.ok(Date.now() < deadline, "the SDK did not reach the questionnaire wait");
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  // What the provider really receives: the six types the surfaces draw, with their limits.
  const fields = bodies[0]!.tools!.find(tool => tool.name === "ask-user")!.input_schema.properties.questions.items.properties;
  assert.deepEqual(QUESTION_CARD_TYPES, ["choice", "text", "number", "date", "datetime", "reference"]);
  assert.deepEqual(fields.type!.enum, ["choice", "text", "number", "date", "datetime", "reference"], "the tool's own schema names the types");
  for (const name of ["default", "multiline", "min", "max", "integer", "unit", "refKinds", "maxCount"]) assert.ok(fields[name], `the schema carries ${name}`);
  const questions = pending.questions!;
  assert.deepEqual(questions.map(item => [item.index, item.type]), [[0, "text"], [1, "number"], [2, "date"], [3, "datetime"]]);
  assert.equal(questions[1]!.unit, "分钟", "AC-27-6: the run holds the number's unit as the model wrote it");

  const send = (values: Record<string, unknown>) => {
    const answer = questionAnswer(values);
    assert.ok(answer && "answers" in answer);
    return adapter.control(handle.ref, { kind: "answer", pending_id: pending!.pending_id, pending_revision: pending!.pending_revision, answers: answer.answers });
  };
  const refused = async (values: Record<string, unknown>) => {
    let problems: unknown;
    await assert.rejects(send(values), (error: unknown) => {
      assert.ok(error instanceof ActionError); assert.equal(error.code, "agent.answer_invalid");
      problems = (error as ActionError & { problems?: unknown }).problems;
      return true;
    });
    return problems as Parameters<typeof questionErrors>[0];
  };
  const good = { t0: "Q4 发布复盘" + "计划".repeat(1500) + "长答案末尾", n1: "45", d2: "", w3: { date: "2026-10-23", time: "15:00" } };
  // The card sends whole minutes. This one is still a nanosecond before the minimum the model set.
  const [date, time] = localStamp("2026-10-19T09:00+08:00").split(" ");
  const early = { ...good, w3: { date, time } };
  const tooEarly = await refused(early);
  assert.deepEqual(tooEarly, [{ question: 3, id: "at", reason: "too-early" }]);
  const parsed = questionAnswer(early);
  assert.ok(parsed && "answers" in parsed);
  assert.deepEqual(questionProblems(questions, parsed.answers), tooEarly, "the same answer in a plugin without a run");
  // The field name only says how a value is read: a number sent under a text field's name is still the Runtime's to judge.
  const { n1, ...renamed } = good;
  assert.deepEqual(await refused({ ...renamed, t1: n1 }), [{ question: 1, id: "minutes", reason: "not-a-number" }], "a number question sent as text is refused, not taken");
  // A value past its limit is refused on its own question, and the line beside it names the limit.
  const over = await refused({ ...good, n1: "240", w3: { date: "2026-10-18", time: "09:00" } });
  assert.deepEqual(over.map(problem => [problem.question, problem.reason]), [[1, "too-large"], [3, "too-early"]]);
  assert.deepEqual(questionErrors(over, say, questions), { n1: "不能超过 120 分钟", w3: `不能早于 ${localStamp("2026-10-19T09:00+08:00")}` });
  assert.equal((await adapter.read(handle.ref)).phase, "awaiting-input", "a refused answer leaves the question open");
  assert.equal(bodies.length, 1);

  // APR-13: the original SDK question can still take the person's answer after a full day.
  const now = performance.now.bind(performance);
  // Keep the monotonic clock advanced through the resumed run and shutdown.
  t.mock.method(performance, "now", () => now() + 25 * 60 * 60 * 1000);
  await send(good);
  while (!["completed", "failed", "stopped", "cancelled"].includes((await adapter.read(handle.ref)).phase)) {
    assert.ok(Date.now() < deadline, "the run did not go on after the answer");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal((await adapter.read(handle.ref)).phase, "completed");
  const told = JSON.stringify(bodies[1]!.messages);
  for (const part of [good.t0, "45", "2026-10-23T15:00"]) assert.ok(told.includes(part), `the run went on with ${part}`);
});

const two = (part: number) => String(part).padStart(2, "0");
/** A moment's time of day on this computer, as the card shows it. */
function localTime(moment: string): string {
  const at = new Date(moment);
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}
/** A moment as this computer's date and time, as an error line names it. */
function localStamp(moment: string): string {
  const at = new Date(moment);
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${localTime(moment)}`;
}

test("AC-27-3: the card's fields read back by what they answer; a date and time carries this computer's offset", () => {
  const read = questionAnswer({ q0: ["1"], t1: "  标题 ", n2: "4.5", d3: "2026-10-30", w4: { date: "2026-10-23", time: "15:00" }, t5: "", n6: "四十五", w7: { date: "2026-10-23", time: "" } });
  assert.ok(read && "answers" in read);
  const [choice, text, number, date, moment, empty, words, half] = read.answers;
  assert.deepEqual([choice, text, number, date, empty, words, half], [{ question: 0, indexes: [1] }, { question: 1, value: "标题" }, { question: 2, value: 4.5 },
    { question: 3, value: "2026-10-30" }, { question: 5, value: null }, { question: 6, value: "四十五" }, { question: 7, value: "2026-10-23T" }]);
  assert.ok("value" in moment! && typeof moment.value === "string");
  assert.match(moment.value, /^2026-10-23T15:00[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(moment.value), new Date(2026, 9, 23, 15, 0).getTime(), "the moment is the one typed, on this computer's clock");
  assert.deepEqual(questionAnswer({ text: " 好 " }), { text: "好" }, "a question in words is unchanged");
});

test("AC-27-2 AC-27-6: the shared card draws words, numbers, dates and a date and time, with the person's draft and no stray weekday", () => {
  const typed = (overrides: Partial<AgentQuestion>): AgentQuestion => ({ index: 0, prompt: "?", type: "text", required: true, options: [], multiple: false, allow_other: false, ...overrides });
  const question: AgentPendingQuestion = { pending_id: "p1", kind: "questionnaire", prompt: "约复盘会", options: [], allows_free_text: false, questions: [
    typed({ index: 0, prompt: "会议标题", multiline: true }),
    typed({ index: 1, prompt: "时长", type: "number", min: 15, max: 120, integer: true, default: 45, unit: "分钟" }),
    typed({ index: 2, prompt: "截止日期", type: "date", required: false }),
    typed({ index: 3, prompt: "开会时间", type: "datetime", default: "2026-10-23T15:00+08:00" }),
  ] };
  const html = withPagePacks("zh", packs, () => agentQuestionHtml(question, say, { d2: "2026-10-30" }));
  // A text question accepts whatever the person enters.
  assert.match(html, /<textarea[^>]*data-ix-value="t0"/);
  assert.doesNotMatch(html, /maxlength/i, "no field cuts what the person types");
  assert.match(html, /value="45"[^>]*inputmode="numeric"[^>]*data-ix-min="15" data-ix-max="120" data-ix-value="n1"/);
  assert.match(html, /aria-label="减少 1"/);
  // AC-27-6: the unit sits beside the stepper and is read with the field.
  assert.match(html, /aria-describedby="([^"]*-n1-unit) [^"]*-n1-error"[^>]*>[\s\S]*?<span class="mw-ix-unit" id="\1">分钟<\/span>/, "the unit is beside the number and describes it");
  assert.match(html, /value="2026-10-30"[^>]*data-ix-value="d2"[\s\S]*?data-ix-weekday aria-hidden="true">星期五</, "the drafted date shows its weekday");
  const blank = withPagePacks("zh", packs, () => agentQuestionHtml(question, say));
  assert.match(blank, /placeholder="YYYY-MM-DD"[^>]*data-ix-value="d2"[\s\S]*?data-ix-weekday aria-hidden="true"><\/span>/, "an empty date shows its format and no weekday");
  const when = localTime("2026-10-23T15:00+08:00");
  assert.match(blank, new RegExp(`value="${when}"[^>]*data-ix-part="time"`), "a default moment is shown on this computer's clock");
  assert.match(blank, /<span class="mw-ix-clock"><input[^>]*mw-ix-time[\s\S]*?<span class="mw-ix-zone">[^<]*UTC[+-]\d/, "the zone sits once, right after the time");
  assert.doesNotMatch(blank, /按你本机时区/);
  assert.deepEqual(questionErrors([{ question: 2, reason: "bad-date" }, { question: 3, reason: "bad-date" }, { question: 1, reason: "not-an-integer" }], say, question.questions),
    { d2: "请按 2026-10-23 格式输入日期", w3: "请输入日期和时间，例如 2026-10-23 15:00", n1: "请输入整数" });
  assert.deepEqual(questionErrors([{ question: 1, reason: "too-small" }], say, question.questions), { n1: "不能小于 15 分钟" }, "AC-27-6: a limit is named in the question's unit");
  assert.deepEqual(questionErrors([{ question: 1, reason: "too-large" }], say), { q1: "数值过大" }, "without the questions, the reason alone");
});

// T2 (AC-28-1): the model is told which kinds of object it may ask for, as an enum of the kinds the Host's plugins list and read
// back, each with its owner's name; a kind outside them is refused before the person is asked (Prologue's askUserReferenceKinds).
test("AC-28-1: the ask-user schema names the Home's readable kinds, and a question asking for another kind never reaches the person", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "agent-reference-kinds-"));
  const bodies: Array<{ tools?: Tool[]; messages?: unknown }> = [];
  const guessed = { why: "挂到哪里", questions: [{ id: "where", type: "reference", prompt: "放在哪份资料下", refKinds: ["material"] }] };
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(await new Request(input, init).text()) as { tools?: Tool[]; messages?: unknown };
    bodies.push(body);
    return bodies.length === 1 ? cogniaScriptedResponse({ name: "ask-user", input: guessed }) : cogniaModelResponse("这类对象没有，我换一种问法。");
  });
  const kinds = hostReferenceKinds();
  assert.ok(kinds.some(entry => entry.kind === "goal" && entry.title === "Goal") && kinds.some(entry => entry.kind === "cognia_material"), "the kinds come from the plugins' search sources");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "fb85ff39-d255-4f20-bcce-39b79424f933", appVersion: "1.0.0" },
    storageRoot: join(home, "sdk"), questionTypes: QUESTION_CARD_TYPES, referenceKinds: kinds, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
  });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "questions", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Questions" });
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
  const handle = await adapter.start({ ...owner, session, role_id: "helper", role, task: "把复盘挂到资料下" });
  const deadline = Date.now() + 20_000;
  while (bodies.length < 2) { assert.ok(Date.now() < deadline, "the model was not told about the refused question"); await new Promise(resolve => setTimeout(resolve, 10)); }
  const fields = bodies[0]!.tools!.find(tool => tool.name === "ask-user")!.input_schema.properties.questions.items.properties as Record<string, { items?: { enum?: string[] } }>;
  assert.deepEqual(fields.refKinds!.items!.enum, kinds.map(entry => entry.kind), "AC-28-1: refKinds is an enum of exactly the Home's kinds");
  assert.equal((await adapter.read(handle.ref)).awaiting_input.length, 0, "a guessed kind never opens a wait the person would see");
  assert.match(JSON.stringify(bodies[1]!.messages), /material/, "the model hears which kind was not one the App has");
});

test("a local clock gap and a decimal rounded to an integer stay invalid while adjacent valid answers survive", t => {
  const old = process.env.TZ;
  t.after(() => { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; });
  process.env.TZ = "America/Los_Angeles";
  const date = "2026-03-08";
  assert.deepEqual(questionAnswer({ w0: { date, time: "02:30" }, w1: { date, time: "03:30" }, n2: "0.99999999999999999", n3: "1.0" }), {
    answers: [{ question: 0, value: "2026-03-08 02:30" }, { question: 1, value: "2026-03-08T03:30-07:00" },
      { question: 2, value: "0.99999999999999999" }, { question: 3, value: 1 }],
  });
});

test("AC-20 / AC-19 / AC-17 / AC-04: projectQuestion makes choice defaults explicit, omits absent optional keys, and deep-copies default arrays", () => {
  type SdkQuestion = Parameters<typeof projectQuestion>[0];
  const choice: SdkQuestion = { index: 0, prompt: "沟通方式", options: [{ index: 0, label: "一起复盘", description: "先对齐", recommended: true }, { index: 1, label: "异步审阅" }] };
  const shownChoice = projectQuestion(choice);
  assert.deepEqual(shownChoice, {
    index: 0, prompt: "沟通方式", type: "choice", required: true, multiple: false, allow_other: false,
    options: [{ index: 0, label: "一起复盘", description: "先对齐", recommended: true }, { index: 1, label: "异步审阅" }],
  });
  assert.ok(!("id" in shownChoice) && !("help" in shownChoice), "an absent field stays absent rather than becoming undefined");

  const typed: SdkQuestion[] = [
    { index: 0, id: "format", prompt: "沟通方式", options: [{ index: 0, label: "一起复盘" }, { index: 1, label: "异步审阅" }], default: [0], allowOther: true },
    { index: 1, id: "notes", prompt: "补充要求", options: [], type: "text", multiline: true, required: false, help: "说清想解决什么。" },
    { index: 2, id: "minutes", prompt: "时长", options: [], type: "number", min: 15, max: 120, integer: true, unit: "分钟" },
    { index: 3, id: "deadline", prompt: "截止", options: [], type: "date", min: "2026-01-01" },
    { index: 4, id: "goal", prompt: "关联 Goal", options: [], type: "reference", refKinds: ["goal"], maxCount: 1 },
  ];
  const shown = typed.map(projectQuestion);
  assert.deepEqual(shown[0]?.default, [0]);
  assert.notEqual(shown[0]?.default, (typed[0] as { default: unknown }).default);
  assert.equal(shown[0]?.id, "format");
  assert.equal(shown[0]?.allow_other, true);
  assert.deepEqual([shown[1]?.type, shown[1]?.required, shown[1]?.multiline, shown[1]?.help], ["text", false, true, "说清想解决什么。"]);
  assert.deepEqual([shown[2]?.min, shown[2]?.max, shown[2]?.integer, shown[2]?.unit], [15, 120, true, "分钟"]);
  assert.deepEqual([shown[3]?.type, shown[3]?.min], ["date", "2026-01-01"]);
  assert.deepEqual([shown[4]?.ref_kinds, shown[4]?.max_count], [["goal"], 1]);
});

const EXAMPLE_ASKED = {
  why: "约下周的复盘会",
  questions: [
    { id: "at", type: "datetime", prompt: "开会时间" },
    { id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true, unit: "分钟" },
    { id: "goal", type: "reference", prompt: "关联的 Goal", refKinds: ["goal"] },
  ],
};

test("AC-04 AC-12 §15.8 example 1: one card asks for a moment, a length and a Goal; a wrong length is named on its own field, and the corrected answer lets the run go on", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "interaction-example-1-"));
  const bodies: Array<{ messages?: unknown }> = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(await new Request(input, init).text()) as { messages?: unknown });
    return bodies.length === 1 ? cogniaScriptedResponse({ name: "ask-user", input: EXAMPLE_ASKED }) : cogniaModelResponse("复盘会已安排。");
  });
  const read: Array<readonly { kind: string; id: string }[]> = [];
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "3808057d-47f9-4d6e-ba23-77093b968953", appVersion: "1.0.0" },
    storageRoot: join(home, "sdk"), questionTypes: QUESTION_CARD_TYPES, referenceKinds: hostReferenceKinds(),
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    readReferences: async (_owner, picked) => { read.push(picked); return picked.map(item => item.id === "g1" ? { label: "Q4 发布" } : null); },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
  });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "example", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Example 1" });
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
  const handle = await adapter.start({ ...owner, session, role_id: "helper", role, task: "帮我约一个下周的复盘会" });
  const deadline = Date.now() + 20_000;
  let pending: AgentPendingQuestion | undefined;
  while (!(pending = (await adapter.read(handle.ref)).awaiting_input.find(item => item.answerable && item.kind === "questionnaire"))) {
    assert.ok(Date.now() < deadline, "the run did not stop on the questionnaire");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const questions = pending.questions!;
  assert.deepEqual(questions.map(item => item.type), ["datetime", "number", "reference"]);

  const html = withPagePacks("zh", packs, () => agentQuestionHtml(pending, say));
  assert.match(html, /data-ix-part="time"/);
  assert.match(html, /data-ix-value="n1"[\s\S]*?<span class="mw-ix-unit"[^>]*>分钟<\/span>/);
  assert.match(html, /data-ix-field="r2"[\s\S]*?data-ix-ref-source="goal"/);

  const send = (values: Record<string, unknown>) => {
    const answer = questionAnswer(values);
    assert.ok(answer && "answers" in answer);
    return adapter.control(handle.ref, { kind: "answer", pending_id: pending!.pending_id, pending_revision: pending!.pending_revision, answers: answer.answers });
  };
  const good = { w0: { date: "2026-10-23", time: "15:00" }, n1: "45", r2: [{ value: "goal g1", label: "页面写的标题" }] };
  let problems: Parameters<typeof questionErrors>[0] = [];
  await assert.rejects(send({ ...good, n1: "240" }), (error: unknown) => {
    assert.ok(error instanceof ActionError); assert.equal(error.code, "agent.answer_invalid");
    problems = (error as ActionError & { problems?: typeof problems }).problems ?? [];
    return true;
  });
  assert.deepEqual(questionErrors(problems, say, questions), { n1: "不能超过 120 分钟" }, "only the wrong field gets a line, naming its limit");
  assert.equal((await adapter.read(handle.ref)).phase, "awaiting-input", "the question stays open for the correction");
  assert.equal(bodies.length, 1, "the model heard nothing of the refused answer");

  await send(good);
  while (!["completed", "failed", "stopped", "cancelled"].includes((await adapter.read(handle.ref)).phase)) {
    assert.ok(Date.now() < deadline, "the run did not go on after the answer");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal((await adapter.read(handle.ref)).phase, "completed", "the same run went on");
  assert.deepEqual(read.at(-1), [{ kind: "goal", id: "g1" }], "the Goal was read back from its owner before the run heard it");
  const told = JSON.stringify(bodies[1]!.messages);
  for (const part of ["2026-10-23T15:00", "45", "g1", "Q4 发布"]) assert.ok(told.includes(part), `the run went on with ${part}`);
  assert.ok(!told.includes("页面写的标题"), "under its owner's title, not the page's");
});

test("AC-07, AC-08, AC-11: two places answering the same question at once: one answer is taken, the other is refused, and the model hears once", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "interaction-race-"));
  const bodies: Array<{ messages?: unknown }> = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(await new Request(input, init).text()) as { messages?: unknown });
    return bodies.length === 1 ? cogniaScriptedResponse({ name: "ask-user", input: EXAMPLE_ASKED }) : cogniaModelResponse("复盘会已安排。");
  });
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "23a42a8f-e27f-4ce0-a21a-e785f48b36e4race-test", appVersion: "1.0.0" },
    storageRoot: join(home, "sdk"), questionTypes: QUESTION_CARD_TYPES, referenceKinds: hostReferenceKinds(),
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    readReferences: async (_owner, picked) => picked.map(item => item.id === "g1" ? { label: "Q4 发布" } : null),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
  });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "recovery", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Race" });
  const handle = await adapter.start({ ...owner, session, role_id: "helper", role, task: "帮我约一个下周的复盘会" });
  const deadline = Date.now() + 40_000;
  let pending: AgentPendingQuestion | undefined;
  while (!(pending = (await adapter.read(handle.ref)).awaiting_input.find(item => item.answerable && item.kind === "questionnaire"))) {
    assert.ok(Date.now() < deadline, "the run did not stop on the questionnaire");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const read = questionAnswer({ w0: { date: "2026-10-23", time: "15:00" }, n1: "45", r2: [{ value: "goal g1", label: "页面写的标题" }] });
  assert.ok(read && "answers" in read);
  const answer = { kind: "answer" as const, pending_id: pending.pending_id, pending_revision: pending.pending_revision, answers: read.answers };

  const results = await Promise.allSettled([adapter.control(handle.ref, answer), adapter.control(handle.ref, answer)]);
  assert.deepEqual(results.map(result => result.status).sort(), ["fulfilled", "rejected"], "exactly one answer is taken");
  const refused = results.find((result): result is PromiseRejectedResult => result.status === "rejected")!.reason as { code?: string };
  assert.equal(refused.code, "agent.pending_not_open", "the other is refused because the question was already answered");
  while (!["completed", "failed", "stopped", "cancelled"].includes((await adapter.read(handle.ref)).phase)) {
    assert.ok(Date.now() < deadline, "the run did not go on after the answer");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal((await adapter.read(handle.ref)).phase, "completed");
  assert.equal(bodies.length, 2, "the model heard the answer once");

  await assert.rejects(adapter.control(handle.ref, answer), (error: { code?: string }) => error.code === "agent.pending_not_open",
    "the Host refuses it as not an open question of this round");
  assert.equal(bodies.length, 2);
});

import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { codingRouteActions, runControl, type CodingModelChoice } from "@molis-ai/molis-work-plugin-coding";
import { questionAnswer } from "@molis-ai/molis-work-plugin-sdk";

const control = codingRouteActions["coding.control-run"]!;
const schema = control.definition.action.input_schema;
const base = { session_id: "session-1", run_id: "run-1" };
const offered: CodingModelChoice = { provider_id: "anthropic", model_id: "claude", label: "Claude" };

function request(body: Record<string, unknown>): PluginRouteRequest {
  return { method: "POST", pathname: "/sessions/session-1/control", params: { sessionId: "session-1" }, query: {}, body, actor_id: "web-user" };
}

function rejected(value: unknown): void {
  assert.throws(() => assertActionInput(schema, value), (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid");
}

function checkedUnchanged(input: Record<string, unknown>) {
  const checked = assertActionInput(schema, structuredClone(input));
  assert.deepEqual(checked, input);
  return checked;
}

// ADOPT-CONTROL-V2-01, RC-01, RCPT-321: the current control input and owner restriction survive the version reset.
test("coding.runs.control uses version 1 and remains exclusive to the person at this computer", () => {
  assert.equal(control.definition.capability_id, "coding.runs.control");
  assert.deepEqual(control.definition.action.audiences, ["user"]);
});

test("switch-model without a provider and a model is rejected by the published schema", () => {
  rejected({ ...base, kind: "switch-model" });
  rejected({ ...base, kind: "switch-model", provider_id: "anthropic" });
  rejected(control.toInput(request({ kind: "switch-model", run_id: "run-1" })));
});

test("an answer without its question fields, or a steer without text, is rejected by the published schema", () => {
  rejected({ ...base, kind: "answer" });
  rejected({ ...base, kind: "answer", pending_id: "question-1", pending_revision: 1 });
  rejected({ ...base, kind: "answer", text: "好" });
  rejected({ ...base, kind: "steer" });
  rejected({ ...base, kind: "steer", text: "   " });
  // Who wrote a steer is the Host's to say: an original claimed in the input is dropped (W1-b), and the steer is the caller's own text.
  assert.deepEqual(assertActionInput(schema, { ...base, kind: "steer", text: "x", original: { text: "person", source: "person" } }), { ...base, kind: "steer", text: "x" });
  rejected(control.toInput(request({ kind: "answer", run_id: "run-1", text: "好" })));
  rejected(control.toInput(request({ kind: "steer", run_id: "run-1", text: " " })));
});

test("RC-01: a supplement's key and send mode are checked by the published schema, before any handler", () => {
  rejected({ ...base, kind: "steer", text: "先看测试", key: "has space" });
  rejected({ ...base, kind: "steer", text: "先看测试", key: "-leading" });
  rejected({ ...base, kind: "steer", text: "先看测试", mode: "later" });
  rejected({ ...base, kind: "stop", key: "send.1" });
  assertActionInput(schema, { ...base, kind: "steer", text: "先看测试", key: "send.1", mode: "after-run" });
});

test("RCPT-321: a correction names the input it is about, and taking one back names only the input", async () => {
  rejected({ ...base, kind: "steer", text: "只看错误级别", about: "" });
  rejected({ ...base, kind: "withdraw" });
  rejected({ ...base, kind: "withdraw", input_id: " " });
  rejected({ ...base, kind: "withdraw", input_id: "steer-1", text: "撤回" });
  rejected({ ...base, kind: "stop", about: "steer-1" });
  const corrected = { ...base, kind: "steer", text: "只看错误级别", key: "send.2", about: "steer-1" };
  assertActionInput(schema, corrected);
  assert.deepEqual(await runControl(corrected, async () => []), { kind: "steer", materials: [], send: { text: "只看错误级别", key: "send.2", about: "steer-1" } }, "RCPT-321 about reaches agent.inputs.send");
  const withdrawn = { ...base, kind: "withdraw", input_id: "steer-1" };
  assertActionInput(schema, withdrawn);
  assert.deepEqual(await runControl(withdrawn, async () => []), { kind: "withdraw", input_id: "steer-1" });
});

test("RCPT-368: a supplement says who wrote it, the person or the Host relaying a page's words, and only those two", async () => {
  rejected({ ...base, kind: "steer", text: "浏览器已经交还", source: "peer" });
  rejected({ ...base, kind: "steer", text: "浏览器已经交还", source: "" });
  rejected({ ...base, kind: "stop", source: "host" });
  for (const source of ["person", "host"] as const) {
    const input = { ...base, kind: "steer", text: "浏览器已经交还", key: "send.3", source };
    assertActionInput(schema, input);
    assert.deepEqual(await runControl(input, async () => []), { kind: "steer", materials: [], send: { text: "浏览器已经交还", source, key: "send.3" } }, "BL-144: the source reaches agent.inputs.send");
  }
  const relayed = control.toInput(request({ kind: "steer", run_id: "run-1", text: "浏览器已经交还", source: "host" }));
  assertActionInput(schema, relayed);
  // The field is optional, so the schema alone passes without it: both hops are asserted to keep it.
  assert.equal(relayed.source, "host", "the page route keeps the source");
  assert.equal((control.toRequest(relayed).body as { source?: unknown }).source, "host", "the action call keeps the source on its way to the route");
});

test("a complete control passes the published schema and the handler does not fail for a missing field", async () => {
  const switched = { ...base, kind: "switch-model", provider_id: "anthropic", model_id: "claude" };
  assertActionInput(schema, switched);
  await assert.rejects(runControl(switched, async () => []),
    { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
  assert.deepEqual(await runControl(switched, async () => [offered]), { kind: "switch-model", provider_id: "anthropic", model_id: "claude" });
  assert.deepEqual(await runControl(control.toInput(request({ kind: "switch-model", run_id: "run-1", provider_id: "anthropic", model_id: "claude" })), async () => [offered]),
    { kind: "switch-model", provider_id: "anthropic", model_id: "claude" });

  const written = { ...base, kind: "answer", pending_id: "question-1", pending_revision: 2, text: "用原来的方案" };
  assertActionInput(schema, written);
  assert.deepEqual(await runControl(written, async () => []), { kind: "answer", pending_id: "question-1", pending_revision: 2, text: "用原来的方案" });

  const picked = { ...base, kind: "answer", pending_id: "question-1", pending_revision: 1, answers: [{ question: 0, indexes: [1], other: "补充" }] };
  assertActionInput(schema, picked);
  assert.deepEqual(await runControl(picked, async () => []), { kind: "answer", pending_id: "question-1", pending_revision: 1, answers: [{ question: 0, indexes: [1], other: "补充" }] });

  const steered = { ...base, kind: "steer", text: "先看测试" };
  assertActionInput(schema, steered);
  assert.deepEqual(await runControl(steered, async () => []), { kind: "steer", materials: [], send: { text: "先看测试" } });
  const keyed = { ...base, kind: "steer", text: "先看测试", key: "send.1", mode: "interrupt" };
  assertActionInput(schema, keyed);
  assert.deepEqual(await runControl(keyed, async () => []), { kind: "steer", materials: [], send: { text: "先看测试", key: "send.1", mode: "interrupt" } }, "RC-01: the page's key and mode reach agent.inputs.send");

  for (const kind of ["stop", "pause", "resume"] as const) {
    const input = { ...base, kind };
    assertActionInput(schema, input);
    assert.deepEqual(await runControl(input, async () => []), kind === "stop" ? { kind, reply_only: true } : { kind }, "a stop ends the reply, not the sub-tasks it left going");
    assertActionInput(schema, control.toInput(request({ kind, run_id: "run-1" })));
  }
});

test("VUX-40: a requested model switch starts on the next call and preserves results and permissions in all three languages", () => {
  for (const [locale, timing, preserved] of [
    ["zh", /已请求改用 Claude.*从下一次模型调用起生效/, /已有结果与授权不变/],
    ["en", /Requested a switch to Claude.*starting with the next model call/, /results and permissions are unchanged/],
    ["ja", /Claude への切り替えを依頼.*次のモデル呼び出しから適用/, /結果と権限はそのまま維持/],
  ] as const) {
    const notice = pageText(locale, "coding")("coding.model.switch-asked", { model: offered.label });
    assert.match(notice, timing);
    assert.match(notice, preserved);
  }
});

test("AC-27-4 AC-28-5: the route reads the card's fields into values the published schema checks", async () => {
  const asked = { kind: "answer", run_id: "run-1", pending_id: "question-1", pending_revision: 3 };
  const input = control.toInput(request({ ...asked, values: { q0: ["1"], t1: " 复盘 ", n2: "45", d3: "", w4: { date: "", time: "" } } }));
  assertActionInput(schema, input);
  assert.deepEqual(await runControl(input, async () => []), { kind: "answer", pending_id: "question-1", pending_revision: 3,
    answers: [{ question: 0, indexes: [1] }, { question: 1, value: "复盘" }, { question: 2, value: 45 }, { question: 3, value: null }, { question: 4, value: null }] });
  // A value is words, a number or nothing, and never beside picks; the rest is the Runtime's to judge against the question.
  rejected({ ...base, ...asked, answers: [{ question: 0, value: { at: "now" } }] });
  const longAnswers = [{ question: 0, value: "x".repeat(2001) + "尾" }, { question: 1, indexes: [], other: "y".repeat(501) }];
  const longInput = checkedUnchanged({ ...base, ...asked, answers: longAnswers });
  assert.deepEqual((await runControl(longInput, async () => []) as { answers: unknown }).answers, longAnswers);
  rejected({ ...base, ...asked, answers: [{ question: 0, indexes: [1], value: 1 }] });
  assert.throws(() => control.toInput(request({ ...asked, values: {} })),
    { code: "coding.invalid", text_key: "coding.server.answer-every" }, "a card with nothing in it is not sent");
  // AC-28-5: a reference question's picks go as objects (version 5); their labels are the Host's to replace with the owner's.
  const picked = control.toInput(request({ ...asked, values: { r0: [{ value: "goal g1", label: "内部试用" }] } }));
  assertActionInput(schema, picked);
  assert.deepEqual((picked as { answers: unknown }).answers, [{ question: 0, value: [{ kind: "goal", id: "g1", label: "内部试用" }] }]);
  rejected({ ...base, ...asked, answers: [{ question: 0, value: [{ kind: "goal", id: "g1" }] }] });
  // A revision written on a pick is dropped: the pick is the object and its label, which the Host replaces with the owner's.
  assert.deepEqual(assertActionInput(schema, { ...base, ...asked, answers: [{ question: 0, value: [{ kind: "goal", id: "g1", label: "x", revision: "1" }] }] }),
    assertActionInput(schema, { ...base, ...asked, answers: [{ question: 0, value: [{ kind: "goal", id: "g1", label: "x" }] }] }));
});

// AC-05 (specs/ai-interaction-experience): a reference question answered on Coding's page reached the schema as picked objects
// and then was refused by the handler, which took only words, numbers or nothing. Coding checks the shape and selection count.
// Whether the picks fit their question is the Runtime's to judge, and whether the person may hand them over the Host's (S-26).
test("AC-05: picks keep every object and long fields intact, and reject missing, empty or non-text fields", async () => {
  const asked = { kind: "answer", pending_id: "question-1", pending_revision: 3 };
  const answer = (value: unknown) => ({ ...asked, answers: [{ question: 0, value }] });
  const with_ = (value: unknown) => runControl(answer(value), async () => []);
  const goal = { kind: "goal", id: "g1", label: "内部试用" };
  assert.deepEqual(await with_([goal, { kind: "page", id: "p2", label: "发布笔记" }]), { ...asked, answers: [{ question: 0, value: [goal, { kind: "page", id: "p2", label: "发布笔记" }] }] });
  assert.deepEqual(await with_([]), { ...asked, answers: [{ question: 0, value: [] }] }, "an empty pick goes on for the Runtime to judge against its question");
  const many = Array.from({ length: 21 }, (_, index) => ({ kind: "goal", id: `g${index}`, label: "x" }));
  const long = { kind: "k".repeat(201), id: "i".repeat(201), label: "x".repeat(200) + "尾" };
  // How many questions and choices there are is the question card's to say, never the form's.
  const wide = { ...asked, answers: Array.from({ length: 11 }, (_, question) => ({ question, indexes: Array.from({ length: 21 }, (_, index) => index) })) };
  assert.deepEqual(await runControl(checkedUnchanged({ ...base, ...wide }), async () => []), wide);
  const picks = [long, ...many];
  const checked = checkedUnchanged({ ...base, ...answer(picks) });
  assert.deepEqual(await runControl(checked, async () => []), answer(picks));
  for (const pick of [{ kind: "goal", id: "g1" }, { ...goal, id: 1 }, "goal g1", { ...goal, kind: "" }, { ...goal, id: "" }, { ...goal, label: "" }]) {
    rejected({ ...base, ...answer([pick]) });
    await assert.rejects(with_([pick]), { code: "coding.invalid", text_key: "coding.server.pick-shape" });
  }
  await assert.rejects(runControl({ ...asked, answers: [{ question: 0, value: [goal], other: "x" }] }, async () => []), { code: "coding.invalid", text_key: "coding.server.answer-shape" });
});

test("AC-05: the card's reference field, read by the SDK's questionAnswer, is a shape the handler takes: the page and the action send the same", async () => {
  const read = questionAnswer({ r0: [{ value: "goal g1", label: "内部试用" }, { value: "page p2", label: "发布笔记" }] });
  assert.ok(read && "answers" in read);
  const asked = { kind: "answer", pending_id: "question-1", pending_revision: 3 };
  assertActionInput(schema, { ...base, ...asked, ...read });
  assert.deepEqual(await runControl({ ...asked, ...read }, async () => []), { ...asked, ...read });
});

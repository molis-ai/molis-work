import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createJudgmentProvider, type JudgmentAsk } from "@molis-ai/molis-work-module-judgment-rules";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";

const base = { function_key: "decision", instructions: "Classify the supplied state", declared_by: null };
const providerOf = (ask: JudgmentAsk) => createJudgmentProvider({ available: () => true, ask });
const choice = { ...base, primitive: "choice", criteria: [{ key: "yes", description: "accept" }] } as unknown as JudgmentRuleRecord;

test("each kind of rule is asked as its own question, and an answer carries a probability only when the model gave one", async () => {
  for (const [primitive, criteria, question, answer, expected] of [
    ["choice", [{ key: "yes", description: "accept" }], { type: "choice", options: { yes: "accept" } }, { choice: "yes" }, { choice: "yes", probabilities: {}, probability: null }],
    ["choice", [{ key: "yes", description: "accept" }], { type: "choice", options: { yes: "accept" } }, { choice: "yes", probabilities: { yes: .8 }, confidence: .8 }, { choice: "yes", probabilities: { yes: .8 }, confidence: .8 }],
    ["noul", { true_description: "true condition", false_description: "false condition" }, { type: "holds", yes: "true condition", no: "false condition" }, { holds: false }, { holds: false, probability: null }],
    ["noul", { true_description: "true condition", false_description: "false condition" }, { type: "holds", yes: "true condition", no: "false condition" }, { holds: true, probability: .9 }, { holds: true, probability: .9 }],
    ["score", ["low", "high"], { type: "level", levels: ["low", "high"] }, { level: 1 }, { score: 1, probabilities: {} }],
  ] as const) {
    const record = { ...base, primitive, criteria } as unknown as JudgmentRuleRecord;
    const provider = providerOf(async input => {
      assert.equal(input.state, "untouched state");
      const asked = input.questions.decision as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(question)) assert.deepEqual(asked[key], value, `${primitive} ${key}`);
      assert.equal(asked.instructions, base.instructions);
      return { model: "actual-model", answers: { decision: answer } };
    });
    const result = await provider.evaluate(record, "untouched state");
    assert.equal(result.primitive, primitive); assert.equal(result.model, "actual-model");
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(result[key as keyof typeof result], value, `${primitive} ${key}`);
  }
});

test("scores can fall between levels but never outside the scale", async () => {
  const scale = { ...base, primitive: "score", criteria: ["low", "medium", "high"] } as unknown as JudgmentRuleRecord;
  const evaluate = (level: number) => providerOf(async () => ({ model: "m", answers: { decision: { level } } })).evaluate(scale, "state");
  for (const level of [0, 1.05, 2]) assert.equal((await evaluate(level)).score, level);
  for (const level of [-.01, 2.01, NaN, Infinity]) await assert.rejects(evaluate(level), { code: "functions.provider_failed" });
});

test("cancelling before the question keeps it from being asked, and a late answer is refused", async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(providerOf(async () => assert.fail("must not execute")).evaluate(choice, "state", controller.signal), { name: "AbortError" });
  const late = new AbortController();
  await assert.rejects(providerOf(async () => { late.abort(); return { model: "m", answers: { decision: { choice: "yes" } } }; }).evaluate(choice, "state", late.signal), { name: "AbortError" });
});

test("what the model path says went wrong is passed on; anything else says only that the judgment failed", async () => {
  await assert.rejects(providerOf(async () => { throw new ActionError("actions.model_required", "none", { text_key: "common.error.model-required" }); }).evaluate(choice, "state"), { code: "actions.model_required" });
  await assert.rejects(providerOf(async () => { throw new Error("private fixture-key"); }).evaluate(choice, "state"), (failure: ActionError) => {
    assert.equal(failure.code, "functions.provider_failed");
    assert.doesNotMatch(failure.message, /private|fixture-key/u); return true;
  });
});

test("an answer outside what was asked is refused, never bent to fit", async () => {
  for (const answer of [{ choice: "outside" }, { holds: true }, {}, undefined])
    await assert.rejects(providerOf(async () => ({ model: "m", answers: { decision: answer as never } })).evaluate(choice, "state"), { code: "functions.provider_failed" }, JSON.stringify(answer));
});

test("a declared rule cannot make its own stored text count as a registered one", async () => {
  let attempts = 0;
  const provider = providerOf(async () => { attempts++; return { model: "m", answers: { decision: { choice: "yes" } } }; });
  await assert.rejects(provider.evaluate({ ...choice, declared_by: "owner" } as JudgmentRuleRecord, "state"), { code: "functions.provider_failed" });
  assert.equal(attempts, 0);
});

test("a declared judgment still needs both its installation and its original model connection at write time", async () => {
  let installed = true, connected = true;
  const provider = createJudgmentProvider({
    available: () => true,
    resolve: (_record, state) => ({ state, system: base.instructions, recordUse() {},
      assertCurrent() { if (!installed) throw new Error("Installation removed"); } }),
    ask: async () => ({ model: "m", answers: { decision: { choice: "yes" } },
      assertCurrent() { if (!connected) throw new ActionError("actions.configuration_changed", "Connection changed", { text_key: "common.error.conflict" }); } }),
  });
  const rule = { ...choice, declared_by: "owner" } as JudgmentRuleRecord;
  const result = await provider.evaluate(rule, "state");
  result.assertCurrent?.();
  connected = false;
  assert.throws(() => result.assertCurrent?.(), { code: "actions.configuration_changed" });
  connected = true;
  installed = false;
  assert.throws(() => result.assertCurrent?.(), { code: "functions.provider_failed" });
});

/**
 * How well what came is told from what was waited for (120-4). The questions were written before the instruction. Without a key only the questions themselves
 * are checked; with one, `deepseek-key run --as LIVE_KEY -- node scripts/run-tests.mjs tests/change-wait-judgment.test.ts` asks a real model each of them and
 * says how often a conversation would have gone on for nothing, and how often it would have gone on waiting beside what was there.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { hostJudgment } from "@molis-ai/molis-work-app-local-host/testing";
import { heldTextGeneration } from "@molis-ai/molis-work-service-models";
import { arrivalAsk } from "../horizontal/assistant/dist/assistant-change-waits.js";
import { CHANGE_WAIT_QUESTIONS, type ChangeWaitQuestion } from "./fixtures/change-wait-questions.js";
import { openTestHome } from "./fixtures/test-home.js";

const askOf = ({ waits_for, object, since, came }: ChangeWaitQuestion) => arrivalAsk([{ waits_for, ...(since ? { waiting_since: since } : {}), becomes: object !== undefined, among: came.map((_, at) => `t${at + 1}`) }],
  came.map(({ kind, happened, title, text }, at) => ({ key: `t${at + 1}`, change: { subject: { plugin_uuid: "p", kind, id: `o${at}` }, what: happened === "appeared" ? "made" : "changed", at: `2027-01-04T0${at + 1}:00:00.000Z` }, context: { title, content: text } })));

test("120-4 every question has one right answer among what came, half of them that none is it, and most are kept from whoever words the instruction", () => {
  assert.equal(new Set(CHANGE_WAIT_QUESTIONS.map(({ id }) => id)).size, CHANGE_WAIT_QUESTIONS.length);
  for (const question of CHANGE_WAIT_QUESTIONS) {
    assert.ok(question.right === "none" || question.came[question.right], question.id);
    const { questions: { w1 }, material } = askOf(question);
    assert.deepEqual(Object.keys(w1!.options), [...question.came.map((_, at) => `t${at + 1}`), "none", "cannot_tell"], question.id);
    assert.ok(question.came.every(({ title, text }) => !w1!.instructions.includes(text) && (question.waits_for.includes(title) || !w1!.instructions.includes(title))) && Object.keys(JSON.parse(material) as object).length === question.came.length, `${question.id}: what came is material, never part of the instruction`);
  }
  const none = CHANGE_WAIT_QUESTIONS.filter(({ right }) => right === "none").length, held = CHANGE_WAIT_QUESTIONS.filter(({ use }) => use === "held").length;
  assert.ok(Math.abs(none - CHANGE_WAIT_QUESTIONS.length / 2) <= 2, `${none} of ${CHANGE_WAIT_QUESTIONS.length}`);
  assert.ok(held >= CHANGE_WAIT_QUESTIONS.length / 2);
});

const key = process.env.LIVE_KEY, now = new Date().toISOString(), model_id = process.env.LIVE_MODEL ?? "deepseek-flash";
test("120-4 a real model tells what was waited for from what was not", { skip: !key && "LIVE_KEY is needed", timeout: 600_000 }, async t => {
  const { home } = await openTestHome(t, { catalogPolicy: false });
  const judge = hostJudgment(home, () => heldTextGeneration(home, { api_key: key!, model: { model_id, enabled: true }, provider: { provider_id: "live", display_name: "Live", base_url: process.env.LIVE_BASE_URL ?? "https://api.deepseek.com/anthropic",
    api_format: "anthropic-messages", credential_ref: "live", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id, enabled: true }], created_at: now, updated_at: now } }), "caller" as never);
  const said: { id: string; use: string; right: string; answer: string }[] = [], left = [...CHANGE_WAIT_QUESTIONS];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let question = left.shift(); question; question = left.shift()) {
      const result = await judge(askOf(question)).catch((error: unknown) => ({ answers: { w1: `failed: ${(error as { code?: string }).code ?? String(error)}` } }));
      said.push({ id: question.id, use: question.use, right: question.right === "none" ? "none" : `t${question.right + 1}`, answer: (result.answers as { w1: string } | null)?.w1 ?? "unusable" });
    }
  }));
  const goes = (answer: string) => answer.startsWith("t");
  for (const use of ["trial", "held"]) {
    const some = said.filter(one => one.use === use), wrong = some.filter(({ right, answer }) => goes(right) ? right !== answer : goes(answer));
    t.diagnostic(JSON.stringify({ use, asked: some.length, went_on_for_nothing: some.filter(({ right, answer }) => goes(answer) && answer !== right).length, missed: some.filter(({ right, answer }) => goes(right) && !goes(answer)).length, wrong: wrong.map(({ id, right, answer }) => [id, right, answer]) }));
  }
  assert.ok(said.every(({ answer }) => !answer.startsWith("failed")), "every question was answered");
});

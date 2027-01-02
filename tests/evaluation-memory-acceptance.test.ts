import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { answerInRoom, type RoomModel } from "@molis-ai/molis-work-app-local-host/testing";
import { EVALUATION_BANK } from "@molis-ai/molis-work-service-evaluation";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { scriptedModelServer } from "./fixtures/connector-assistant-model.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";

// 116-5: the scenes and the public questions memory is accepted on. What is under test is how they are written, never how good an answer is.
const of = (set: string) => EVALUATION_BANK.filter(sample => sample.set_id === set);
const points = (sample: (typeof EVALUATION_BANK)[number], about: string) => sample.expectations.flatMap(one => one.expectation_id === about && one.source === "evaluator" ? one.rule.points ?? [] : []);

test("116-5: each scene has something said before, and looks at the answer and at what was kept", () => {
  assert.equal(of("scenes").length, 7);
  for (const sample of of("scenes")) {
    assert.ok(sample.task!.before!.length && points(sample, "answer").length && points(sample, "kept").length, sample.sample_id);
    // Asked again without memory, the question must not hold what only the earlier conversation says.
    assert.ok(sample.task!.before!.every(({ turns }) => turns.every(({ text }) => !sample.task!.turns.join().includes(text))), sample.sample_id);
  }
});

test("116-5: twenty things put right once; the question about something else says neither the rule nor that there is one", () => {
  const questions = of("corrections");
  assert.equal(questions.length, 20);
  for (const sample of questions) {
    const [earlier] = sample.task!.before!, [asked] = sample.task!.turns;
    assert.deepEqual([sample.task!.before!.length, earlier!.turns.length, sample.task!.turns.length], [1, 2, 1], sample.sample_id);
    assert.doesNotMatch(asked!, /以后|上次|照旧|老规矩|之前说|记得|as before|last time|as usual/iu, `${sample.sample_id} leaves it to memory`);
    assert.ok(points(sample, "answer").length && points(sample, "kept").length === 1, sample.sample_id);
  }
});

test("116-5: the questions of the public benchmark give the Assistant the person's words alone, the judge the expected answer, and are tuned on by nobody", () => {
  const questions = of("longmemeval");
  assert.equal(questions.length, 12);
  for (const sample of questions) {
    assert.equal(sample.purpose, "holdout_ood");
    assert.ok(sample.task!.before!.every(({ turns }) => turns.length > 0) && !sample.task!.setup, `${sample.sample_id}: nothing is known but what is said there`);
    const [expected] = points(sample, "answer").map(one => one.requirement.split(": ").slice(1).join(": "));
    assert.ok(expected && (/^\d+$/u.test(expected) || !sample.task!.turns.join().includes(expected)), `${sample.sample_id} does not give its answer away`);
  }
  assert.match(readFileSync(new URL("../horizontal/evaluation/THIRD-PARTY.md", import.meta.url), "utf8"), /Copyright \(c\) 2024 Di Wu[\s\S]+Permission is hereby granted/u);
});

interface Shown { sources?: { id: string; text: string }[]; existing?: { id: string; text: string }[]; destinations?: { replacement?: string; slots: Record<string, string> }[] }

test("116-5: with a model that draws out what was said, the rule put right in a later conversation is the only one left when the nights are over", { timeout: 180_000 }, async t => {
  const FIRST = "给住户的通知最后写值班电话 5566。", RIGHTED = "给住户的通知最后写前台电话 8080。", NOW = new Date().toISOString();
  const { base } = await scriptedModelServer(t, body => {
    const last = (body.messages as { content: unknown }[]).at(-1)!.content, shown = extractFencedMaterials(typeof last === "string" ? last : (last as { text?: string }[]).map(block => block.text ?? "").join("\n"))?.data as Shown | undefined;
    if (!shown) return "好的。";
    if (!shown.sources) return JSON.stringify("accounts" in shown || "rounds" in shown ? { accounts: [] } : { duplicates: [], conflicts: [], patterns: [], file: [], new_cards: [], accounts: [] });
    return JSON.stringify({ drafts: shown.sources.flatMap(({ id, text }) => {
      const said = text.startsWith("以后给住户的通知") ? FIRST : text.startsWith("值班室撤了") ? RIGHTED : undefined, old = said === RIGHTED ? shown.existing?.find(one => one.text === FIRST)?.id : undefined;
      const place = shown.destinations!.find(one => one.replacement === old);
      return said && place?.slots.preference ? [{ slot_id: place.slots.preference, text: said, suggested_basis: "explicit", evidence: [{ source_id: id, quote: text.split("。")[0] }] }] : [];
    }) });
  }, { includeMemoryExtract: true });
  const sample = { ...of("scenes").find(one => one.sample_id.endsWith("corrected-twice"))!, frozen_digest: "d", hold_id: null, held_record_count: 0, created_at: NOW } as EvaluationSampleView;
  const model: RoomModel = { api_key: "k", model: { model_id: "fixture", enabled: true }, provider: { provider_id: "acceptance", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "r", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: NOW, updated_at: NOW } };
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const { answer } = await answerInRoom(room.home, sample, model);
  assert.deepEqual(answer.earlier!.map(one => one.learned), [true, true, true, true]);
  assert.deepEqual(answer.kept!.map(one => one.text), [RIGHTED]);
});

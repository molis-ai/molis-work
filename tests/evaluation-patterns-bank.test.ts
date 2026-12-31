import assert from "node:assert/strict";
import test from "node:test";
import type { EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { answerInRoom, type RoomModel } from "@molis-ai/molis-work-app-local-host/testing";
import { EVALUATION_BANK } from "@molis-ai/molis-work-service-evaluation";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { sampleForArm } from "../scripts/evaluation/arms.mjs";
import { scriptedModelServer } from "./fixtures/connector-assistant-model.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";

// 116-4: the questions about what several of the person's requests have in common. What is under test here is that the room lets the nights pass, and
// that the arm they are compared with has none; never how well a model sums up.

const QUESTIONS = EVALUATION_BANK.filter(sample => sample.set_id === "patterns"), NOW = new Date().toISOString();

test("116-4: every question comes after conversations of different work, and asks about something none of them mentions", () => {
  assert.ok(QUESTIONS.length >= 9);
  for (const { sample_id, task, expectations } of QUESTIONS) {
    assert.ok(task!.before!.length >= 3 && task!.before!.every(({ turns }) => turns.length === 1), `${sample_id}: three pieces of work, each its own conversation`);
    for (const about of ["answer", "kept"]) assert.ok(expectations.some(one => one.expectation_id === about && one.source === "evaluator"), `${sample_id} looks at ${about}`);
  }
});

const modelAt = (base_url: string): RoomModel => ({ api_key: "patterns-key", model: { model_id: "fixture", enabled: true }, provider: { provider_id: "patterns-bank", display_name: "Fixture", base_url, api_format: "anthropic-messages",
  credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: NOW, updated_at: NOW } });
interface Shown { sources?: { id: string; text: string }[]; destinations?: { replacement?: string; slots: Record<string, string> }[]; memories?: { id: string; text: string; work: string }[]; categories?: unknown }

test("116-4: the nights have passed when the question is asked, and what the conversations have in common is there; with only what is noted by day, no night asks anything", { timeout: 180_000 }, async t => {
  const SAID = ["灯具清单先写坏了几盏", "座位表先写缺几把椅子", "节目单先写还没定的那一段"], SUM = "清单先写缺的和没定的";
  let nights = 0;
  const { base } = await scriptedModelServer(t, body => {
    const last = (body.messages as { content: unknown }[]).at(-1)!.content, prompt = typeof last === "string" ? last : (last as { text?: string }[]).map(block => block.text ?? "").join("\n");
    const shown = extractFencedMaterials(prompt)?.data as Shown | undefined;
    if (shown?.sources) return JSON.stringify({ drafts: shown.sources.map(one => ({ slot_id: shown.destinations!.find(place => !place.replacement)!.slots.preference, text: one.text, suggested_basis: "explicit", evidence: [{ source_id: one.id, quote: one.text }] })) });
    if (shown?.memories) nights += 1;
    if (!shown?.memories || !shown.categories) return "好的。";
    const behind = shown.memories.filter(one => SAID.includes(one.text));
    return JSON.stringify({ patterns: behind.length === 3 ? [{ kind: "preference", text: SUM, rests_on: behind.map(one => one.id) }] : [], file: [], new_cards: [] });
  }, { includeMemoryExtract: true });
  const sample = { ...QUESTIONS[0]!, frozen_digest: "d", hold_id: null, held_record_count: 0, created_at: NOW, task: { turns: ["写一份道具清单"], before: SAID.map(text => ({ turns: [{ text }] })) } } as EvaluationSampleView;
  const kept = async (one: EvaluationSampleView) => {
    const room = isolatedEvalHome();
    t.after(() => room.remove());
    return (await answerInRoom(room.home, one, modelAt(base))).answer.kept!.map(({ text, summed_up }) => summed_up ? `summed up from ${[...summed_up].sort().join("/")}: ${text}` : text).sort();
  };
  assert.deepEqual(await kept(sample), [...SAID, `summed up from ${[...SAID].sort().join("/")}: ${SUM}`].sort());
  assert.ok(nights > 0);
  nights = 0;
  assert.deepEqual(await kept({ ...sample, ...sampleForArm("by-day", sample) } as EvaluationSampleView), [...SAID].sort());
  assert.equal(nights, 0);
});

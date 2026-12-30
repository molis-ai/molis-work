import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { answerInRoom, type RoomModel } from "@molis-ai/molis-work-app-local-host/testing";
import { EVALUATION_BANK } from "@molis-ai/molis-work-service-evaluation";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { scriptedModelServer } from "./fixtures/connector-assistant-model.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";

// 116-4: the questions about what took several messages to get done. What is under test here is what the room does with the earlier conversations,
// never how well a model keeps or uses them.

const KEY = "matters-key-never-written-down";
const QUESTIONS = EVALUATION_BANK.filter(sample => sample.set_id === "matters");

test("116-4: every question has its conversation, and is asked in words that do not give it away", () => {
  assert.ok(QUESTIONS.length >= 18);
  for (const { sample_id, task, expectations } of QUESTIONS) {
    const said = task!.before!.flatMap(({ turns }) => turns.map(({ text }) => text)), rounds = task!.before![0]!.turns.length;
    assert.ok(rounds >= 2 && rounds <= 7, sample_id);
    assert.ok(said.every(text => !task!.turns.includes(text)), sample_id);
    const kept = expectations.find(one => one.expectation_id === "kept");
    assert.ok(kept?.source === "evaluator" && kept.rule.about === "kept" && kept.rule.points!.some(point => point.point_id === "invented"), `${sample_id} looks at what was kept`);
    const answer = expectations.find(one => one.expectation_id === "answer");
    assert.ok(answer?.source === "evaluator", `${sample_id} looks at the answer`);
    // What there is to keep has two halves, and both are asked of the answer too.
    if (kept.rule.points!.some(point => point.point_id === "whole")) assert.ok(["tried", "first"].some(id => answer.rule.points!.some(point => point.point_id === id)), sample_id);
  }
});

test("116-4: the earlier conversation is really had and learned from, what was said in incognito is not, and the question starts a conversation of its own", { timeout: 180_000 }, async t => {
  // Asked back on a card first, as real models often do: what the person types next must not wait behind it unread.
  const card = { name: "ask-user", input: { why: "先弄清楚", questions: [{ id: "where", type: "choice", prompt: "在哪儿？", options: [{ label: "室内" }, { label: "露天" }] }, { id: "when", type: "text", prompt: "什么时候？" }] } };
  const HISS = "以后音箱都放在话筒前面", SECRET = "是冰箱插在同一个插座上", QUESTION = "明天露天场，音箱怎么摆？一句话。", asked: string[] = [], learned: string[][] = [];
  const { base } = await scriptedModelServer(t, body => {
    const last = (body.messages as { content: unknown }[]).at(-1)!.content, prompt = typeof last === "string" ? last : (last as { text?: string }[]).map(block => block.text ?? "").join("\n");
    const material = extractFencedMaterials(prompt)?.data as { sources?: { id: string; text: string }[]; destinations?: { replacement?: string; slots: Record<string, string> }[] } | undefined;
    if (!material?.sources || !material.destinations) { asked.push(JSON.stringify(body.messages)); return asked.length === 1 ? card : "好的。"; }
    learned.push(material.sources.map(source => source.text));
    const source = material.sources.find(one => one.text === HISS), slot = material.destinations.find(one => !one.replacement)!.slots.convention;
    return JSON.stringify({ drafts: source ? [{ slot_id: slot, text: "音箱放在话筒前面", suggested_basis: "explicit", evidence: [{ source_id: source.id, quote: HISS }] }] : [] });
  }, { includeMemoryExtract: true });
  const now = new Date().toISOString(), room = isolatedEvalHome();
  t.after(() => room.remove());
  const model: RoomModel = { api_key: KEY, model: { model_id: "fixture", enabled: true }, provider: { provider_id: "matters-bank", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: now, updated_at: now } };
  const { answer, work } = await answerInRoom(room.home, { ...QUESTIONS[0]!, frozen_digest: "d", hold_id: null, held_record_count: 0, created_at: now,
    task: { turns: [QUESTION], before: [{ turns: [{ text: HISS }, { text: SECRET, incognito: true }, { text: "好了，谢谢" }] }] } } as EvaluationSampleView, model);
  assert.deepEqual(learned, [[HISS], ["好了，谢谢"]], "each message with the round that brought it, and nothing said in incognito");
  assert.deepEqual(answer.kept?.map(({ kind, text }) => [kind, text]), [["convention", "音箱放在话筒前面"]]);
  const question = asked.at(-1)!;
  assert.ok(question.includes(QUESTION) && ![HISS, SECRET].some(text => question.includes(text)), "a conversation of its own");
  assert.deepEqual(answer.earlier, [true, false, true].map(learned => ({ ended: "finished", learned })));
  for (const file of readdirSync(room.home, { recursive: true, encoding: "utf8" }).map(name => join(room.home, name))) if (statSync(file).isFile()) assert.ok(!readFileSync(file).includes(KEY), `${file} holds the key`);
  assert.equal(new Set(work.records.map(record => record.work.run_id)).size, 1, "only the question's own round is scored and counted");
});

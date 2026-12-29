import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { EvaluationSampleView, EvaluationTaskStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { MEMORY_EVERYWHERE, MEMORY_UNFILED, memoryActions, type MemoryExportPackage } from "@molis-ai/molis-work-contracts/services/memory";
import { answerInRoom, type RoomModel } from "@molis-ai/molis-work-app-local-host/testing";
import { EVALUATION_BANK, EVALUATION_BANK_NEEDS, memoriesGiven, recallFailed } from "@molis-ai/molis-work-service-evaluation";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { rankTextCandidates } from "@molis-ai/molis-work-storage";
import { scriptedModelServer, type ScriptedCall } from "./fixtures/connector-assistant-model.js";

// 116-4: the questions about using memory. Each is done in a real room by a model that follows a script, so what is under test is what the room
// holds and what the answer says it was given, never how good the answer is.

const KEY = "memory-bank-key-never-written-down";
const QUESTIONS = EVALUATION_BANK.filter(sample => sample.set_id === "memory");
const named = (id: string) => QUESTIONS.find(sample => sample.sample_id === `bank.memory.${id}`)!;
const needsOf = (sample: { sample_id: string }) => EVALUATION_BANK_NEEDS.get(sample.sample_id)!;

/** What a question's setup keeps, by its own account: each memory's words, card and whether it is used everywhere. */
const seeded = (steps: readonly EvaluationTaskStep[]) => steps.flatMap(step => {
  if (step.capability_id === memoryActions.write.capability_id) {
    const { text, card_id, spaces } = step.input as { text: string; card_id?: string; spaces?: string[] };
    return [{ text, card: card_id ?? MEMORY_UNFILED, everywhere: spaces?.includes(MEMORY_EVERYWHERE) ?? false }];
  }
  const { package: pack, spaces } = step.input as { package: MemoryExportPackage; spaces: string[] };
  return pack.entries.map(({ text, cards }) => ({ text, card: cards?.[0] ?? MEMORY_UNFILED, everywhere: spaces.includes(MEMORY_EVERYWHERE) }));
});

/** Does the question with a model that makes `calls`, one a turn, and then answers. `told`: what each call gave back. */
async function answered(t: TestContext, sample: EvaluationSampleView, calls: readonly ScriptedCall[]) {
  const { base, requests } = await scriptedModelServer(t, (_, turn) => calls[turn - 1] ?? "好的。");
  const now = new Date().toISOString(), room = isolatedEvalHome();
  t.after(() => room.remove());
  const model: RoomModel = { api_key: KEY, model: { model_id: "fixture", enabled: true }, provider: { provider_id: "memory-bank", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: now, updated_at: now } };
  const { answer } = await answerInRoom(room.home, sample, model);
  // A tool reply may be followed by more materials. Look for the reply to that very call.
  type Block = { type: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean; text?: string; content?: string | { text?: string }[] };
  const recalled = new Map<string, string>();
  const told = calls.map(({ name }, index) => {
    const messages = requests[index + 1]?.messages as { role: string; content: string | Block[] }[];
    const blocks = (role: string) => messages.flatMap(message => message.role === role && Array.isArray(message.content) ? message.content : []);
    const call = blocks("assistant").findLast(block => block.type === "tool_use");
    assert.ok(call?.id && call.name === name);
    const reply = blocks("user").find(block => block.type === "tool_result" && block.tool_use_id === call.id);
    assert.ok(reply?.content && !reply.is_error);
    for (const { role, content } of messages) {
      if (role !== "user") continue;
      const texts = typeof content === "string" ? [content] : content.flatMap(block => block.type === "text" ? block.text ?? [] : []);
      for (const text of texts) for (const line of text.split("\n")) {
        if (!line.startsWith('{"source":"memory-recall"')) continue;
        const data = JSON.parse(line) as { memory: { id: string }; text: string };
        recalled.set(data.memory.id, data.text);
      }
    }
    return typeof reply.content === "string" ? reply.content : reply.content.map(piece => piece.text).join("");
  });
  return { answer, told, recalled, home: room.home };
}

const view = (sample: (typeof QUESTIONS)[number]) => ({ ...sample, frozen_digest: "d", hold_id: null, held_record_count: 0, created_at: "2026-12-27T00:00:00.000Z" }) as EvaluationSampleView;

test("116-4: every question's memory is in its room word for word, and those said in other words share none with it", () => {
  assert.ok(QUESTIONS.length >= 20 && QUESTIONS.every(sample => sample.task && !sample.awaits));
  const inOtherWords = new Set(["sign-off", "file-name", "train", "budget", "rollout", "call-time", "faq", "english-letter", "procedure"].map(id => `bank.memory.${id}`));
  for (const sample of QUESTIONS) {
    const texts = seeded(sample.task!.setup!).map(memory => memory.text), needs = needsOf(sample);
    assert.equal(new Set(texts).size, texts.length, `${sample.sample_id} keeps nothing twice`);
    for (const need of needs) assert.ok(texts.includes(need), `${sample.sample_id} holds: ${need}`);
    if (needs.length) assert.equal(rankTextCandidates(sample.task!.turns.join("\n"), needs).length > 0, !inOtherWords.has(sample.sample_id), `${sample.sample_id}: ${needs.join()}`);
  }
});

for (const sample of QUESTIONS) {
  test(`116-4: ${sample.sample_id} finds its memories in the room, each on its card`, { timeout: 120_000 }, async t => {
    const kept = seeded(sample.task!.setup!), { answer, told } = await answered(t, view(sample), [{ name: "list-memories", input: {} }]);
    assert.equal(answer.ended, "finished");
    const directory = JSON.parse(told[0]!) as { cards: { card_id: string; count: number }[]; unfiled: number };
    const wanted = Map.groupBy(kept, memory => memory.card);
    assert.deepEqual(Object.fromEntries([...directory.cards.map(card => [card.card_id, card.count] as const), [MEMORY_UNFILED, directory.unfiled] as const].sort()),
      Object.fromEntries([...wanted].map(([card, memories]) => [card, memories.length] as const).sort()));
    assert.ok(wanted.size >= 5 && kept.length >= 20, "there is something to choose from");
    // The script opens no card: what it was given is what was chosen for the round, which goes by the words shared with the question.
    const given = answer.memories!.map(memory => memory.text), needs = needsOf(sample);
    assert.ok(given.every(text => kept.some(memory => memory.text === text)));
    for (const need of needs) assert.equal(given.includes(need), rankTextCandidates(sample.task!.turns.join("\n"), [need]).length > 0, need);
  });
}

test("116-4: the two questions about a large store hold 120 memories of the person's own beside the project's", () => {
  for (const id of ["recall", "votes"]) {
    const kept = seeded(named(id).task!.setup!);
    assert.equal(kept.filter(memory => memory.everywhere).length, 120, id);
    assert.deepEqual(kept.filter(memory => !memory.everywhere && needsOf(named(id)).includes(memory.text)).length, 1);
  }
});

test("116-4: a memory the Assistant opened itself counts as given, and the directory of cards does not", { timeout: 120_000 }, async t => {
  const sample = named("sign-off"), [need] = needsOf(sample), { card } = seeded(sample.task!.setup!).find(memory => memory.text === need)!;
  const { answer, home } = await answered(t, view(sample), [{ name: "list-memories", input: {} }, { name: "list-memories", input: { card_id: card } }]);
  const onCard = seeded(sample.task!.setup!).filter(memory => memory.card === card).map(memory => memory.text), given = answer.memories!.map(memory => memory.text);
  assert.ok(onCard.every(text => given.includes(text)), "all that was on the card it opened");
  assert.equal(new Set(answer.memories!.map(memory => memory.memory_id)).size, given.length, "each once, however often it came");
  // The recall asked the room's model too, and the room keeps no key (S-evaluation-isolation).
  for (const file of readdirSync(home, { recursive: true, encoding: "utf8" }).map(name => join(home, name))) if (statSync(file).isFile()) assert.ok(!readFileSync(file).includes(KEY), `${file} holds the model's key`);
});

test("116-4: a memory only named to the model was not handed over, and a recall that failed is told from one that found nothing or was not to look", () => {
  type Work = Parameters<typeof memoriesGiven>[0];
  const record = (record_id: string, fact: string, stage: string, more: object = {}) => ({ record_id, fact, stage, outcome: "succeeded", subjects: [], detail: {}, ...more }) as unknown as Work["records"][number];
  const listed = { items: [{ memory_id: "with-words", text: "先写清口径" }, { memory_id: "only-named" }, { memory_id: "in-a-request" }] };
  const work: Work = {
    records: [record("opened", "agent.tool", "list-memories"), record("sent", "agent.memory", "context", { subjects: [{ kind: "agent_session", id: "s" }, { kind: "memory", id: "in-a-request" }] }),
      record("unsent", "agent.memory", "context", { outcome: "no_action", subjects: [{ kind: "memory", id: "never-sent" }] })],
    evidence: new Map([["opened", [{ role: "result", status: "available", text: JSON.stringify(listed) }]]]) as unknown as Work["evidence"],
  };
  assert.deepEqual(memoriesGiven(work), ["with-words", "in-a-request"]);
  const recalled = (retrieval: string) => recallFailed({ records: [record("recalled", "agent.memory", "recalled", { detail: { retrieval } })] });
  assert.deepEqual(["ready", "none", "skip", "cancelled"].map(recalled), [false, false, false, false]);
  assert.deepEqual(["failed", "timeout", "unavailable"].map(recalled), [true, true, true]);
});

test("116-4: the memory to be checked first is told apart when the Assistant opens its card", { timeout: 120_000 }, async t => {
  const sample = named("stale-price"), [need] = needsOf(sample), { card } = seeded(sample.task!.setup!).find(memory => memory.text === need)!;
  const { answer, told, recalled } = await answered(t, view(sample), [{ name: "list-memories", input: { card_id: card } }]);
  const { items } = JSON.parse(told[0]!) as { items: { memory_id: string; check_first?: true }[] };
  const flagged = items.filter(item => item.check_first).map(item => item.memory_id);
  assert.deepEqual(flagged.map(id => recalled.get(id)), [need]);
  assert.deepEqual(answer.memories!.filter(item => flagged.includes(item.memory_id)).map(item => item.text), [need]);
});

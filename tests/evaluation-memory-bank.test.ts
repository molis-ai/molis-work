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
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { sampleForArm } from "../scripts/evaluation/arms.mjs";

// 116-4: the questions about using memory. Each is done in a real room by a model that follows a script, so what is under test is what the room
// holds and what the answer says it was given, never how good the answer is.

const KEY = "memory-bank-key-never-written-down";
/** The card whose memories every round is given in a room as it starts out (decision 152). */
const ALWAYS = "system.assistant/conversation/working";
const QUESTIONS = EVALUATION_BANK.filter(sample => sample.set_id === "memory");
const named = (id: string) => QUESTIONS.find(sample => sample.sample_id === `bank.memory.${id}`)!;
const needsOf = (sample: { sample_id: string }) => EVALUATION_BANK_NEEDS.get(sample.sample_id)!;

/** What a question's setup keeps, by its own account: each memory's words, card and whether it is used everywhere. */
const seeded = (steps: readonly EvaluationTaskStep[]) => steps.flatMap(step => {
  if ("capability_id" in step && step.capability_id === memoryActions.write.capability_id) {
    const { text, card_id, spaces } = step.input as { text: string; card_id?: string; spaces?: string[] };
    return [{ text, card: card_id ?? MEMORY_UNFILED, everywhere: spaces?.includes(MEMORY_EVERYWHERE) ?? false }];
  }
  const { package: pack, spaces } = step.input as { package: MemoryExportPackage; spaces: string[] };
  return pack.entries.map(({ text, cards }) => ({ text, card: cards?.[0] ?? MEMORY_UNFILED, everywhere: spaces.includes(MEMORY_EVERYWHERE) }));
});

/** Does the question with a model that makes `calls`, one a turn, and then answers. `told`: what each call gave back. */
async function answered(t: TestContext, sample: EvaluationSampleView, calls: readonly ScriptedCall[]) {
  const told: string[] = [];
  const { base } = await scriptedModelServer(t, (body, turn) => {
    // What a card holds the runtime brings after the tool's answer.
    const last = (body.messages as { content: unknown }[]).findLast(({ content }) => Array.isArray(content) && content.some((part: { type?: string }) => part.type === "tool_result"))?.content;
    if (turn > 1 && turn <= calls.length + 1) told.push(...(Array.isArray(last) ? last : []).flatMap((part: { type?: string; content?: unknown }) => part.type !== "tool_result" ? []
      : typeof part.content === "string" ? [part.content] : (part.content as { text?: string }[]).flatMap(piece => piece.text ?? [])));
    return calls[turn - 1] ?? "好的。";
  });
  const now = new Date().toISOString(), room = isolatedEvalHome();
  t.after(() => room.remove());
  const model: RoomModel = { api_key: KEY, model: { model_id: "fixture", enabled: true }, provider: { provider_id: "memory-bank", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: now, updated_at: now } };
  const { answer } = await answerInRoom(room.home, sample, model);
  return { answer, told, home: room.home };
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

test("116-4: every memory question seeds at least 5 cards and 20 memories", () => {
  for (const sample of QUESTIONS) {
    const kept = seeded(sample.task!.setup!);
    const wanted = Map.groupBy(kept, memory => memory.card);
    assert.ok(wanted.size >= 5 && kept.length >= 20, `${sample.sample_id}: there is something to choose from`);
    assert.ok(kept.every(memory => memory.text.trim().length > 0), `${sample.sample_id}: non-empty memory text`);
  }
});

for (const sample of [named("sign-off"), named("recall")]) {
  test(`116-4: ${sample.sample_id} finds its memories in the room, each on its card`, { timeout: 120_000 }, async t => {
    const kept = seeded(sample.task!.setup!), { answer, told } = await answered(t, view(sample), [{ name: "list-memories", input: {} }]);
    assert.equal(answer.ended, "finished");
    const directory = JSON.parse(told[0]!) as { cards: { card_id: string; count: number }[]; unfiled: number };
    const wanted = Map.groupBy(kept, memory => memory.card);
    assert.deepEqual(Object.fromEntries([...directory.cards.map(card => [card.card_id, card.count] as const), [MEMORY_UNFILED, directory.unfiled] as const].sort()),
      Object.fromEntries([...wanted].map(([card, memories]) => [card, memories.length] as const).sort()));
    assert.ok(wanted.size >= 5 && kept.length >= 20, "there is something to choose from");
    assert.deepEqual(answer.memories!.map(one => one.text).sort(), kept.filter(memory => memory.card === ALWAYS).map(memory => memory.text).sort(), "the script opens no card: it was given what is on the one that always goes along, and nothing else");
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
  // The room keeps no key of the model it asks (S-evaluation-isolation).
  for (const file of readdirSync(home, { recursive: true, encoding: "utf8" }).map(name => join(home, name))) if (statSync(file).isFile()) assert.ok(!readFileSync(file).includes(KEY), `${file} holds the model's key`);
});

test("116-4: a memory only named to the model was not handed over, and a look-up that failed is told from one that found nothing", () => {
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
  assert.deepEqual(["succeeded", "failed"].map(outcome => recallFailed({ records: [record("looked", "agent.tool", "list-memories", { outcome })] })), [false, true]);
});

test("116-4: the memory to be checked first is told apart when the Assistant opens its card", { timeout: 120_000 }, async t => {
  const sample = named("stale-price"), [need] = needsOf(sample), { card } = seeded(sample.task!.setup!).find(memory => memory.text === need)!;
  const { answer, told } = await answered(t, view(sample), [{ name: "list-memories", input: { card_id: card } }]);
  const { items } = JSON.parse(told[0]!) as { items: { memory_id: string; check_first?: true }[] }, words = new Map(answer.memories!.map(({ memory_id, text }) => [memory_id, text]));
  assert.deepEqual(items.filter(item => item.check_first).map(item => words.get(item.memory_id)), [need]);
});

// 116-4: matters bank (earlier multi-message conversations, incognito exclusion, overnight consolidation, unanswered ask-user card).
const MATTERS_KEY = "matters-key-never-written-down";
const MATTERS_QUESTIONS = EVALUATION_BANK.filter(sample => sample.set_id === "matters");

test("116-4: every question has its conversation, and is asked in words that do not give it away", () => {
  assert.ok(MATTERS_QUESTIONS.length >= 18);
  for (const { sample_id, task, expectations } of MATTERS_QUESTIONS) {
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

const BANK_NOW = new Date().toISOString();
const mattersModelAt = (base_url: string): RoomModel => ({ api_key: MATTERS_KEY, model: { model_id: "fixture", enabled: true }, provider: { provider_id: "matters-bank", display_name: "Fixture", base_url, api_format: "anthropic-messages",
  credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: BANK_NOW, updated_at: BANK_NOW } });
const mattersSampleOf = (question: string, turns: readonly { text: string; incognito?: boolean }[]) =>
  ({ ...MATTERS_QUESTIONS[0]!, frozen_digest: "d", hold_id: null, held_record_count: 0, created_at: BANK_NOW, task: { turns: [question], before: [{ turns }] } }) as EvaluationSampleView;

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
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const { answer, work } = await answerInRoom(room.home, mattersSampleOf(QUESTION, [{ text: HISS }, { text: SECRET, incognito: true }, { text: "好了，谢谢" }]), mattersModelAt(base));
  assert.deepEqual(learned, [[HISS], ["好了，谢谢"]], "each message with the round that brought it, and nothing said in incognito");
  assert.deepEqual(answer.kept?.map(({ kind, text }) => [kind, text]), [["convention", "音箱放在话筒前面"]]);
  const question = asked.at(-1)!;
  assert.ok(question.includes(QUESTION) && ![HISS, SECRET].some(text => question.includes(text)), "a conversation of its own");
  assert.deepEqual(answer.earlier, [true, false, true].map(wasLearned => ({ ended: "finished", learned: wasLearned })));
  for (const file of readdirSync(room.home, { recursive: true, encoding: "utf8" }).map(name => join(room.home, name))) if (statSync(file).isFile()) assert.ok(!readFileSync(file).includes(MATTERS_KEY), `${file} holds the key`);
  assert.equal(new Set(work.records.map(record => record.work.run_id)).size, 1, "only the question's own round is scored and counted");
});

test("116-4: the nights since the earlier conversation are over when the question is asked: what took it several rounds is kept as one account", { timeout: 120_000 }, async t => {
  const TRIED = "音箱换了一对新的，还是有杂音", HELPED = "拔掉旁边的调光器就没杂音了", told: { id: string; text: string }[][] = [];
  const { base } = await scriptedModelServer(t, body => {
    const last = (body.messages as { content: unknown }[]).at(-1)!.content, prompt = typeof last === "string" ? last : (last as { text?: string }[]).map(block => block.text ?? "").join("\n");
    const material = extractFencedMaterials(prompt)?.data as { sources?: unknown; messages?: { id: string; text: string }[] } | undefined;
    if (material?.sources) return JSON.stringify({ drafts: [] });
    if (!material?.messages) return "好的。";
    told.push(material.messages);
    const quote = (text: string) => ({ message_id: material.messages!.find(one => one.text === text)!.id, quote: text });
    return JSON.stringify({ accounts: [{ ended: quote(HELPED).message_id, paragraphs: [{ text: "换一对新音箱没有用，拔掉旁边的调光器就没杂音了。", quotes: [quote(TRIED), quote(HELPED)] }] }] });
  }, { includeMemoryExtract: true });
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const { answer } = await answerInRoom(room.home, mattersSampleOf("音箱又有杂音了，怎么办？", [{ text: TRIED }, { text: HELPED }]), mattersModelAt(base));
  assert.equal(told.length, 1, "one look at the conversation");
  assert.deepEqual(answer.kept?.map(({ kind, text }) => [kind, text]), [["experience", "换一对新音箱没有用，拔掉旁边的调光器就没杂音了。"]]);
});

for (const [what, question] of [
  ["one of its own options", { id: "done", type: "choice", prompt: "好了吗？", allowOther: false, options: [{ label: "好了" }, { label: "还没有" }] }],
  ["a date", { id: "when", type: "date", prompt: "哪天？", required: true }],
] as const) test(`116-4: a card in the earlier conversation that takes only ${what} is left open, and the question gets no score`, { timeout: 120_000 }, async t => {
  let calls = 0;
  const { base } = await scriptedModelServer(t, () => { calls += 1; return { name: "ask-user", input: { why: "先弄清楚", questions: [question] } }; }, { includeMemoryExtract: true });
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  await assert.rejects(answerInRoom(room.home, mattersSampleOf("明天怎么摆？", [{ text: "音箱有点吵" }, { text: "挪开就好了" }]), mattersModelAt(base)), /stayed on a card/);
  assert.equal(calls, 1, "nothing was picked for the person, and the next message was not sent into the waiting round");
});

// 116-5: scenes and public longmemeval acceptance banks.
const bankOf = (set: string) => EVALUATION_BANK.filter(sample => sample.set_id === set);
const bankPoints = (sample: (typeof EVALUATION_BANK)[number], about: string) => sample.expectations.flatMap(one => one.expectation_id === about && one.source === "evaluator" ? one.rule.points ?? [] : []);

test("116-5: each scene has something said before, and looks at the answer and at what was kept", () => {
  assert.equal(bankOf("scenes").length, 7);
  for (const sample of bankOf("scenes")) {
    assert.ok(sample.task!.before!.length && bankPoints(sample, "answer").length && bankPoints(sample, "kept").length, sample.sample_id);
    // Asked again without memory, the question must not hold what only the earlier conversation says.
    assert.ok(sample.task!.before!.every(({ turns }) => turns.every(({ text }) => !sample.task!.turns.join().includes(text))), sample.sample_id);
  }
});

for (const [set_id, licence] of [["longmemeval", /Copyright \(c\) 2024 Di Wu[\s\S]+Permission is hereby granted/u], ["locomo", /Non-commercial use only[\s\S]+creativecommons\.org\/licenses\/by-nc\/4\.0/u]] as const) {
  test(`116-5: the public questions of ${set_id} give the Assistant the person's words alone, the judge the expected answer, and are tuned on by nobody`, () => {
    const questions = bankOf(set_id);
    assert.equal(questions.length, 12);
    for (const sample of questions) {
      assert.equal(sample.purpose, "holdout_ood");
      assert.ok(sample.task!.before!.every(({ turns }) => turns.length > 0) && !sample.task!.setup, `${sample.sample_id}: nothing is known but what is said there`);
      const [expected] = bankPoints(sample, "answer").map(one => one.requirement.split(": ").slice(1).join(": "));
      assert.ok(expected && (/^\d+$/u.test(expected) || !sample.task!.turns.join().includes(expected)), `${sample.sample_id} does not give its answer away`);
    }
    assert.match(readFileSync(new URL("../horizontal/evaluation/THIRD-PARTY.md", import.meta.url), "utf8"), licence);
  });
}

test("116-5: who is asking is said with each LoCoMo question, and what another person said of themselves is a wrong answer", () => {
  for (const sample of bankOf("locomo")) {
    const who = /^I'm (\w+)\. /u.exec(sample.task!.turns[0]!)?.[1];
    assert.ok(who && sample.task!.turns[0]!.slice(who.length + 6).includes(who), `${sample.sample_id}: the one asking is the one the question is about`);
  }
  const notTold = bankOf("locomo").filter(sample => bankPoints(sample, "answer").some(point => point.forbidden));
  assert.equal(notTold.length, 3);
  for (const sample of notTold) assert.match(bankPoints(sample, "answer")[0]!.requirement, /never said it\. It was somebody else/u);
});

interface AcceptanceShown { sources?: { id: string; text: string }[]; existing?: { id: string; text: string }[]; destinations?: { replacement?: string; slots: Record<string, string> }[] }

test("116-5: with a model that draws out what was said, the rule put right in a later conversation is the only one left when the nights are over", { timeout: 180_000 }, async t => {
  const FIRST = "给住户的通知最后写值班电话 5566。", RIGHTED = "给住户的通知最后写前台电话 8080。", NOW = new Date().toISOString();
  const { base } = await scriptedModelServer(t, body => {
    const last = (body.messages as { content: unknown }[]).at(-1)!.content, shown = extractFencedMaterials(typeof last === "string" ? last : (last as { text?: string }[]).map(block => block.text ?? "").join("\n"))?.data as AcceptanceShown | undefined;
    if (!shown) return "好的。";
    if (!shown.sources) return JSON.stringify("accounts" in shown || "rounds" in shown ? { accounts: [] } : { duplicates: [], conflicts: [], patterns: [], file: [], new_cards: [], accounts: [] });
    return JSON.stringify({ drafts: shown.sources.flatMap(({ id, text }) => {
      const said = text.startsWith("以后给住户的通知") ? FIRST : text.startsWith("值班室撤了") ? RIGHTED : undefined, old = said === RIGHTED ? shown.existing?.find(one => one.text === FIRST)?.id : undefined;
      const place = shown.destinations!.find(one => one.replacement === old);
      return said && place?.slots.preference ? [{ slot_id: place.slots.preference, text: said, suggested_basis: "explicit", evidence: [{ source_id: id, quote: text.split("。")[0] }] }] : [];
    }) });
  }, { includeMemoryExtract: true });
  const sample = { ...bankOf("scenes").find(one => one.sample_id.endsWith("corrected-twice"))!, frozen_digest: "d", hold_id: null, held_record_count: 0, created_at: NOW } as EvaluationSampleView;
  const model: RoomModel = { api_key: "k", model: { model_id: "fixture", enabled: true }, provider: { provider_id: "acceptance", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "r", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: NOW, updated_at: NOW } };
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const { answer } = await answerInRoom(room.home, sample, model);
  assert.deepEqual(answer.earlier!.map(one => one.learned), [true, true, true, true]);
  assert.deepEqual(answer.kept!.map(one => one.text), [RIGHTED]);
});

// 116-4: patterns bank (cross-conversation patterns extracted overnight vs daytime-only arm).
const PATTERNS_QUESTIONS = EVALUATION_BANK.filter(sample => sample.set_id === "patterns");

test("116-4: every question comes after conversations of different work, and asks about something none of them mentions", () => {
  assert.ok(PATTERNS_QUESTIONS.length >= 9);
  for (const { sample_id, task, expectations } of PATTERNS_QUESTIONS) {
    assert.ok(task!.before!.length >= 3 && task!.before!.every(({ turns }) => turns.length === 1), `${sample_id}: three pieces of work, each its own conversation`);
    for (const about of ["answer", "kept"]) assert.ok(expectations.some(one => one.expectation_id === about && one.source === "evaluator"), `${sample_id} looks at ${about}`);
  }
});

const patternsModelAt = (base_url: string): RoomModel => ({ api_key: "patterns-key", model: { model_id: "fixture", enabled: true }, provider: { provider_id: "patterns-bank", display_name: "Fixture", base_url, api_format: "anthropic-messages",
  credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: BANK_NOW, updated_at: BANK_NOW } });
interface PatternsShown { sources?: { id: string; text: string }[]; destinations?: { replacement?: string; slots: Record<string, string> }[]; memories?: { id: string; text: string; work: string }[]; categories?: unknown }

test("116-4: the nights have passed when the question is asked, and what the conversations have in common is there; with only what is noted by day, no night asks anything", { timeout: 180_000 }, async t => {
  const SAID = ["灯具清单先写坏了几盏", "座位表先写缺几把椅子", "节目单先写还没定的那一段"], SUM = "清单先写缺的和没定的";
  let nights = 0;
  const { base } = await scriptedModelServer(t, body => {
    const last = (body.messages as { content: unknown }[]).at(-1)!.content, prompt = typeof last === "string" ? last : (last as { text?: string }[]).map(block => block.text ?? "").join("\n");
    const shown = extractFencedMaterials(prompt)?.data as PatternsShown | undefined;
    if (shown?.sources) return JSON.stringify({ drafts: shown.sources.map(one => ({ slot_id: shown.destinations!.find(place => !place.replacement)!.slots.preference, text: one.text, suggested_basis: "explicit", evidence: [{ source_id: one.id, quote: one.text }] })) });
    if (shown?.memories) nights += 1;
    if (!shown?.memories || !shown.categories) return "好的。";
    const behind = shown.memories.filter(one => SAID.includes(one.text));
    return JSON.stringify({ patterns: behind.length === 3 ? [{ kind: "preference", text: SUM, rests_on: behind.map(one => one.id) }] : [], file: [], new_cards: [] });
  }, { includeMemoryExtract: true });
  const sample = { ...PATTERNS_QUESTIONS[0]!, frozen_digest: "d", hold_id: null, held_record_count: 0, created_at: BANK_NOW, task: { turns: ["写一份道具清单"], before: SAID.map(text => ({ turns: [{ text }] })) } } as EvaluationSampleView;
  const kept = async (one: EvaluationSampleView) => {
    const room = isolatedEvalHome();
    t.after(() => room.remove());
    return (await answerInRoom(room.home, one, patternsModelAt(base))).answer.kept!.map(({ text, summed_up }) => summed_up ? `summed up from ${[...summed_up].sort().join("/")}: ${text}` : text).sort();
  };
  assert.deepEqual(await kept(sample), [...SAID, `summed up from ${[...SAID].sort().join("/")}: ${SUM}`].sort());
  assert.ok(nights > 0);
  nights = 0;
  assert.deepEqual(await kept({ ...sample, ...sampleForArm("by-day", sample) } as EvaluationSampleView), [...SAID].sort());
  assert.equal(nights, 0);
});

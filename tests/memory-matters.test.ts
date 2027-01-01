import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { memoryInputSource, saveNightlyMost, tonight, type MatterRound, type MemoryCaller, type PatternsAsked } from "@molis-ai/molis-work-service-memory";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { savePrefs } from "./fixtures/memory-prefs.js";
import { memoryServiceHome, originalMemorySources } from "./fixtures/memory-service-home.js";

// 116-4 PR 11b: at night, what took the person several rounds of one conversation is kept as one account (specs/memory-redesign/step-116-4.md §6.2).

interface Shown { id: string; round: number; text: string }
interface Payload { messages: Shown[]; accounts?: { id: string; messages: Shown[] }[]; noted?: { id: string; text: string }[] }
type Told = { of?: string; paragraphs: { text: string; quotes: { message_id: string; quote: string }[] }[]; ended: string };

const PROJECT = "project-q4", CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, consumer: "ui", person: true };
async function night(t: TestContext) {
  let SESSION = "conversation-1";
  const caller = (night: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, consumer: "assistant", current_scene: "assistant", session_id: SESSION, spaces: [PROJECT],
    work: { work_id: "work-1", title: "阳台" }, operation_id: `memory-matter:${SESSION}:${night}` });
  let at = Date.parse("2026-12-20T10:00:00.000Z");
  const now = () => new Date(at), sources = originalMemorySources([PROJECT], () => at), asked: Payload[] = [];
  let answer: (data: Payload) => Told[] = () => [], noting = { text: "", quote: "" }, slots: { replacement?: string }[] = [];
  const generate = (async (prompt, options) => {
    await options?.beforeDispatch?.();
    const data = parseFencedMaterials<Payload & { sources?: { id: string }[]; destinations: { replacement?: string; slots: Record<string, string> }[] }>(prompt);
    const round = data.sources && { drafts: [{ slot_id: data.destinations.find(one => !one.replacement)!.slots.preference, text: noting.text, suggested_basis: "explicit", evidence: [{ source_id: data.sources[0]!.id, quote: noting.quote }] }] };
    if (round) slots = data.destinations; else asked.push(data);
    return { value: "{}", structured: round ?? { accounts: answer(data) }, run_ref: { kind: "run", id: "matter-fixture", revision: 1 }, state: "completed", configuredModel: "fixture", reportedModels: [], usage: [], attempts: [], validateResult() {} };
  }) as HostTextGeneration;
  const env = await memoryServiceHome(t, { projects: [PROJECT], now, sources: sources.port, generate }), service = await env.open(), rounds: MatterRound[] = [];
  /** One round of the conversation, with what the person said in it. */
  const say = (...texts: string[]) => add(texts);
  const add = (texts: readonly string[], unfinished = false) => {
    const run_id = `run-${rounds.length + 1}`;
    rounds.push({ run_id, ...(unfinished ? { unfinished: true as const } : {}), sources: texts.map((text, index) => {
      at += 60_000;
      return sources.add(memoryInputSource({ actor_id: LOCAL_PERSON_ACTOR_ID, session_id: SESSION, kind: "original", input_id: `${run_id}-${index}` }).event_id, text);
    }) });
  };
  /** A preference noted from the round that said this, as it ended. */
  const note = async (text: string, words: string) => {
    const source = rounds.flatMap(round => round.sources).find(one => one.text === text)!;
    noting = { text: words, quote: text };
    const { learned } = await service.learnFromWork({ ...caller("round"), operation_id: `memory-learn:${text}`, said_at: new Date(source.occurred_at_ms).toISOString() }, { said: [text], sources: [source] });
    return learned[0]!.memory_id!;
  };
  return { env, now, service, say, stopped: (text: string) => add([text], true), note, rounds, asked, slots: () => slots, caller, use: (id: string) => { SESSION = id; }, pass: (ms: number) => { at += ms; }, tell: (next: typeof answer) => { answer = next; },
    tonight: async (name: string) => (await service.accountForMatters(caller(name), rounds)).learned,
    kept: async () => (await service.list(person)).items.filter(item => item.state === "active").map(item => item.text) };
}
/** Quotes the whole of the messages with these texts. */
const rests = (data: Payload, ...texts: string[]) => texts.map(text => ({ message_id: [...data.messages, ...data.accounts?.flatMap(one => one.messages) ?? []].find(one => one.text === text)!.id, quote: text }));

const DROOPS = "窗台上的罗勒一到中午就耷拉", WATERED = "一天浇两遍水，还是耷拉", MOVED = "我把它挪到窗帘后面了", STANDS = "一个星期了，一直挺着";
const basil = (data: Payload): Told => ({ ended: rests(data, STANDS)[0]!.message_id, paragraphs: [
  { text: "窗台上的罗勒一到中午就耷拉。一天浇两遍水没有用。", quotes: rests(data, DROOPS, WATERED) },
  { text: "挪到窗帘后面以后，一个星期都挺着。", quotes: rests(data, MOVED, STANDS) }] });

test("116-4: what took several rounds is kept at night as one account in the person's words, once, and the model is not asked again about nothing new", { timeout: 60_000 }, async t => {
  const { service, say, asked, tell, tonight: look, kept } = await night(t);
  say(DROOPS); say(WATERED, "给安娜的卡片写一句话"); say(MOVED); say(STANDS);
  tell(data => [basil(data)]);
  assert.deepEqual((await look("d1")).map(one => one.outcome), ["written"]);
  assert.deepEqual(asked[0]!.messages.map(one => [one.round, one.text]), [[1, DROOPS], [2, WATERED], [2, "给安娜的卡片写一句话"], [3, MOVED], [4, STANDS]]);
  assert.deepEqual(await kept(), ["窗台上的罗勒一到中午就耷拉。一天浇两遍水没有用。\n\n挪到窗帘后面以后，一个星期都挺着。"]);
  assert.deepEqual(await look("d2"), []);
  assert.equal(asked.length, 1, "nothing was said since");
  const told = async (reader: MemoryCaller) => (await service.list(reader, { card_id: "unfiled" })).items.map(item => item.told_in);
  assert.deepEqual([await told({ ...person, person: undefined, consumer: "assistant", current_scene: "assistant", spaces: [PROJECT] }), await told(person)], [["conversation-1"], [undefined]], "the Assistant can go back to what was said there");
  const [change] = await service.changes(person, { limit: 5 });
  assert.ok(change?.undoable && change.account, "it can be taken back, and is told apart from what an answer left");
});

test("a message with a provider's key in it is left out at night, and the matter told around it is kept all the same", { timeout: 60_000 }, async t => {
  const { say, asked, tell, tonight: look } = await night(t), key = ["sk-", "a1b2".repeat(8)].join("");
  say(DROOPS); say(WATERED); say(`顺便把这个存一下：${key}`); say(MOVED); say(STANDS);
  tell(data => [basil(data)]);
  assert.deepEqual((await look("d1")).map(one => one.outcome), ["written"]);
  assert.deepEqual(asked[0]!.messages.map(one => one.text), [DROOPS, WATERED, MOVED, STANDS]);
  say(`换成这个：${key}`);
  assert.deepEqual([await look("d2"), asked.length], [[], 1], "and is nothing new to ask about");
});

test("116-4: an account of one round, without how it ended, with a paragraph resting on nothing said, or sharing a message with another is not kept at all", { timeout: 60_000 }, async t => {
  const { say, tell, tonight: look, kept, asked } = await night(t);
  say(DROOPS); say(WATERED); say(MOVED); say(STANDS);
  const whole = (data: Payload) => basil(data);
  const cases: Record<string, (data: Payload) => Told[]> = {
    "one round": data => [{ ended: rests(data, STANDS)[0]!.message_id, paragraphs: [{ text: "挺着。", quotes: rests(data, STANDS) }] }],
    "no ending": data => [{ ...whole(data), ended: "nobody-said" }],
    "an ending it does not quote": data => [{ ended: rests(data, STANDS)[0]!.message_id, paragraphs: [{ text: "浇水没有用。", quotes: rests(data, DROOPS, WATERED) }] }],
    "a paragraph of its own": data => [{ ...whole(data), paragraphs: [...whole(data).paragraphs, { text: "因为中午太阳太晒。", quotes: [{ message_id: "s9", quote: "太晒" }] }] }],
    "words nobody said": data => [{ ...whole(data), paragraphs: [...whole(data).paragraphs, { text: "因为中午太阳太晒。", quotes: [{ message_id: rests(data, MOVED)[0]!.message_id, quote: "因为中午太阳太晒" }] }] }],
  };
  for (const [name, answer] of Object.entries(cases)) {
    tell(answer);
    assert.ok((await look(name)).every(one => one.outcome !== "written"), name);
    assert.deepEqual(await kept(), [], name);
    say("嗯"); say("好的，先这样");
  }
  assert.equal(asked.length, Object.keys(cases).length);
  // Two that share a message: the first stands, the second does not.
  tell(data => [whole(data), { ended: rests(data, STANDS)[0]!.message_id, paragraphs: [{ text: "罗勒挺着。", quotes: rests(data, MOVED, STANDS) }] }]);
  await look("shared");
  assert.equal((await kept()).length, 1);
});

test("116-4: what was said in incognito, what a forgotten memory came from, and all that was said before asking not to remember are not shown again at night", { timeout: 60_000 }, async t => {
  const { service, say, tell, asked, pass, tonight: look, kept } = await night(t);
  say("前面说的都不算"); say("这件别记"); say(DROOPS); say(WATERED);
  service.saveConversation(person, "conversation-1", { incognito: true, no_earlier: false });
  say("悄悄说一句");
  assert.deepEqual(await look("hidden"), []);
  assert.equal(asked.length, 0, "a conversation in incognito is not looked at");
  pass(60_000);
  service.saveConversation(person, "conversation-1", { incognito: false, no_earlier: false });
  say(MOVED); say(STANDS);
  await look("after");
  assert.deepEqual(asked[0]!.messages.map(one => one.text), [MOVED, STANDS], "nothing from before it was turned off either");
  tell(data => [{ ended: rests(data, STANDS)[0]!.message_id, paragraphs: [{ text: "挪到窗帘后面，一直挺着。", quotes: rests(data, MOVED, STANDS) }] }]);
  say("嗯嗯嗯");
  await look("kept");
  assert.equal((await kept()).length, 1);
  await service.change(person, { action: "remove", memory_id: (await service.list(person)).items[0]!.memory_id });
  say("再说一句", "又一句"); say("还有一句");
  await look("forgotten");
  assert.ok(!asked.at(-1)!.messages.some(one => [MOVED, STANDS].includes(one.text)), "forgetting the account forgets what it rests on");
  assert.deepEqual(await kept(), []);
});

test("116-4: a matter that goes on is written anew from the person's messages, never from its own words, and an earlier version can be brought back", { timeout: 60_000 }, async t => {
  const { say, tell, asked, tonight: look, kept } = await night(t), MORE = "冬天搬回窗台也没事";
  say(DROOPS); say(WATERED); say(MOVED); say(STANDS);
  tell(data => [basil(data)]);
  await look("d1");
  say(MORE);
  tell(data => { const again = basil(data); return [{ ...again, of: data.accounts![0]!.id, paragraphs: [...again.paragraphs, { text: "冬天搬回窗台也没事。", quotes: rests(data, MORE) }] }]; });
  assert.deepEqual((await look("d2")).map(one => one.outcome), ["replaced"]);
  assert.deepEqual(asked[1]!.messages.map(one => one.text), [MORE]);
  assert.deepEqual(asked[1]!.accounts!.map(one => one.messages.map(message => message.text)), [[DROOPS, WATERED, MOVED, STANDS]]);
  assert.ok(!JSON.stringify(asked[1]).includes("没有用"), "its own words are not shown");
  const [text, ...others] = await kept();
  assert.ok(text!.endsWith("冬天搬回窗台也没事。") && !others.length);
});

test("116-4: one look a night for each conversation, at four in the morning", () => {
  const first = tonight("s", new Date(2026, 11, 20, 10)), later = tonight("s", new Date(2026, 11, 20, 23)), next = tonight("s", new Date(2026, 11, 21, 5));
  assert.equal(first.key, later.key);
  assert.equal(new Date(first.due_at).getHours(), 4);
  assert.notEqual(first.key, next.key);
  assert.notEqual(first.key, tonight("other", new Date(2026, 11, 20, 10)).key);
});

test("116-4: forgetting what was noted from one of its messages forgets the account too, for a minute and for good, and both come back together", { timeout: 60_000 }, async t => {
  const env = await night(t), { service, say, tell, pass, tonight: look, kept } = env;
  say(DROOPS); say(WATERED); say(MOVED); say(STANDS);
  const note = await env.note(STANDS, "罗勒放窗帘后面养");
  tell(data => [basil(data)]);
  await look("d1");
  assert.equal((await kept()).length, 2);
  const gone = await service.forget({ ...person, operation_id: "forget-1" }, [note]);
  assert.equal(gone.memory_ids.length, 2);
  assert.deepEqual(await kept(), []);
  service.takeBack(person, gone.forget_id);
  assert.equal((await kept()).length, 2);
  await service.forget({ ...person, operation_id: "forget-2" }, [note]);
  pass(61_000);
  await service.resumeUnfinished(person);
  assert.deepEqual(await kept(), []);
  say("后来又浇了水"); say("还是挺着的");
  await look("d2");
  assert.ok(!env.asked.at(-1)!.messages.some(one => [DROOPS, WATERED, MOVED, STANDS].includes(one.text)), "none of its messages is told again");
});

test("116-4: an account the person changed keeps their text when one of its messages is forgotten, and loses that message in its evidence and every earlier version", { timeout: 60_000 }, async t => {
  const env = await night(t), { service, say, tell, pass, tonight: look, kept } = env;
  say(DROOPS); say(WATERED); say(MOVED); say(STANDS);
  const note = await env.note(STANDS, "罗勒放窗帘后面养");
  tell(data => [basil(data)]);
  await look("d1");
  const account = (await service.list(person)).items.find(item => item.kind === "experience")!, MINE = "罗勒怕中午的太阳，放窗帘后面。";
  await service.change({ ...person, operation_id: "edit-1" }, { action: "update", memory_id: account.memory_id, expected_version: account.version, text: MINE });
  let shown: PatternsAsked | undefined;
  pass(86_400_000);
  await service.upkeep({ ...person, operation_id: "summing-up" }, { patterns: async data => { shown = data; return null; } });
  assert.deepEqual(shown!.memories.map(one => [one.text, one.said]).sort(), [[MINE, undefined], ["罗勒放窗帘后面养", [STANDS]]].sort(), "summing up at night takes their words now, not the messages behind the ones before");
  const gone = await service.forget({ ...person, operation_id: "forget-1" }, [note]);
  assert.deepEqual(gone.memory_ids, [note], "what they wrote themselves is not taken along");
  pass(61_000);
  await service.resumeUnfinished(person);
  assert.deepEqual(await kept(), [MINE]);
  const [mine] = (await service.list(person)).items, history = await service.history(person, mine!.memory_id);
  assert.ok(!JSON.stringify([mine, history]).includes(STANDS), "the forgotten message is in none of it");
  assert.ok(JSON.stringify(mine).includes(DROOPS), "the others are still its evidence");
  assert.match((await service.changes(person, { limit: 1 }))[0]!.reason!, /forgot|忘掉/);
  const before = mine!.memory_id;
  await service.resumeUnfinished(person);
  assert.equal((await service.list(person)).items[0]!.memory_id, before, "done once");
});

const four = (say: (text: string) => void) => { for (const text of [DROOPS, WATERED, MOVED, STANDS]) say(text); };

test("116-4: a wish not to be remembered said in a round that was stopped holds for all said before it, and nothing of that round is told", { timeout: 60_000 }, async t => {
  const { say, stopped, tell, asked, tonight: look, kept } = await night(t);
  say(DROOPS); say(WATERED); stopped("这些别记"); say(MOVED); stopped("我刚才说到一半"); say(STANDS);
  tell(() => []);
  await look("d1");
  assert.deepEqual(asked[0]!.messages.map(one => one.text), [MOVED, STANDS]);
  assert.deepEqual(await kept(), []);
});

test("116-4: what the person had put away, had cleared from this conversation, or turned down as an account is not told at night", { timeout: 60_000 }, async t => {
  const first = await night(t);
  four(first.say);
  const note = await first.note(STANDS, "罗勒放窗帘后面养");
  await first.service.change({ ...person, operation_id: "off" }, { action: "disable", memory_id: note });
  await first.tonight("d1");
  assert.ok(!first.asked[0]!.messages.some(one => one.text === STANDS), "switched off, its message stays out");

  const second = await night(t), { env, service } = second, session = await env.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, plugin_id: CODING, install_id: "coding", role_id: "coding", title: "阳台" });
  second.use(session.session_id);
  four(second.say);
  await service.sessionClear.clear({ ...person, operation_id: "clear", purpose: "management", session_id: session.session_id, current_scene: "coding", memory_session: { session, current_scene: "coding",
    target: { kind: "coding", id: "business-a", project_id: PROJECT, plugin_id: CODING, provider_id: CODING } } });
  second.pass(60_000);
  await second.tonight("d1");
  assert.equal(second.asked.length, 0, "nothing said until it was cleared is looked at");

  const third = await night(t);
  four(third.say);
  savePrefs(third.service, person, "personal", { auto: false });
  savePrefs(third.service, person, "project", { auto: false });
  third.tell(data => [basil(data)]);
  assert.deepEqual((await third.tonight("d1")).map(one => one.outcome), ["candidate"]);
  third.say("再说一句别的"); third.say("还有一句别的");
  third.tell(() => []);
  await third.tonight("d2");
  assert.deepEqual(third.asked[1]!.messages.map(one => one.text), ["再说一句别的", "还有一句别的"], "one that waits for the person is not told twice");
  const [waiting] = await third.service.candidates(person);
  await third.service.accept({ ...person, operation_id: "accept" }, waiting!.candidate_id);
  assert.equal((await third.kept()).length, 1);
});

test("116-4: an account the person only accepted goes with a message of its own, learning by day neither rewrites nor offers it, and its project can still be deleted", { timeout: 60_000 }, async t => {
  const env = await night(t), { service, say, tell, tonight: look, kept } = env;
  four(say);
  savePrefs(service, person, "personal", { auto: false }); savePrefs(service, person, "project", { auto: false });
  tell(data => [basil(data)]);
  await look("d1");
  await service.accept({ ...person, operation_id: "accept" }, (await service.candidates(person))[0]!.candidate_id);
  savePrefs(service, person, "personal", { auto: true }); savePrefs(service, person, "project", { auto: true });
  const note = await env.note(STANDS, "罗勒放窗帘后面养");
  assert.ok(env.slots().every(one => !one.replacement), "no place of an account's among them");
  await service.forget({ ...person, operation_id: "forget" }, [note]);
  assert.deepEqual(await kept(), [], "accepted is not changed: it goes along");
  assert.doesNotThrow(() => env.env.ledger().forgetSpace({ space: PROJECT, prefs_keys: [] }));
});

test("116-4: a quote that is not theirs costs its own account only, and an account taken back is not made again from the same words", { timeout: 60_000 }, async t => {
  const { service, say, tell, asked, tonight: look, kept } = await night(t);
  four(say); say("楼下的门禁卡刷不开"); say("换到手机背面就刷开了");
  tell(data => [basil(data), { ended: data.messages.at(-1)!.id, paragraphs: [{ text: "门禁卡要贴在手机背面。", quotes: [{ message_id: data.messages.at(-2)!.id, quote: "楼下门禁坏了好几天" }, { message_id: data.messages.at(-1)!.id, quote: data.messages.at(-1)!.text }] }] }]);
  assert.deepEqual((await look("d1")).map(one => one.outcome), ["written"]);
  await look("d1-again");
  assert.equal(asked.length, 1, "answered once, it is not asked again about the same words");
  const MORE = "冬天搬回窗台也没事";
  say(MORE);
  tell(data => [{ ...basil(data), of: data.accounts![0]!.id, paragraphs: [...basil(data).paragraphs, { text: "冬天搬回窗台也没事。", quotes: rests(data, MORE) }] }]);
  await look("d2");
  const [change] = await service.changes(person, { limit: 1 });
  await service.undo({ ...person, operation_id: "undo" }, change!.change_id);
  const before = await kept();
  say("夏天再看看吧"); say("先这样");
  tell(() => []);
  await look("d3");
  assert.ok(!asked.at(-1)!.accounts && !asked.at(-1)!.messages.some(one => one.text === MORE));
  assert.deepEqual(await kept(), before);
});

test("116-4: erasing part of what was noted from one of its messages takes the account along when the person does it, with a minute to take it back, and switches it off when an Assistant does", { timeout: 60_000 }, async t => {
  const env = await night(t), { service, say, tell, tonight: look, kept } = env;
  four(say);
  const note = await env.note(STANDS, "罗勒放窗帘后面养");
  tell(data => [basil(data)]);
  await look("d1");
  const { also_forgotten } = await service.change({ ...person, operation_id: "erase" }, { action: "erase", memory_id: note, passage: "窗帘" });
  assert.equal(also_forgotten!.memory_ids.length, 1);
  assert.equal((await kept()).length, 1);
  service.takeBack(person, also_forgotten!.forget_id);
  assert.equal((await kept()).length, 2);
  // Refused, nothing went out of use.
  const [left] = (await service.list(person)).items.filter(item => item.kind === "preference");
  await assert.rejects(service.change({ ...person, operation_id: "erase-2" }, { action: "erase", memory_id: left!.memory_id, passage: "没有这几个字" }), { text_key: "workbench.memory.error.passage-missing" });
  assert.equal((await kept()).length, 2);

  // Stopped between the two, the memory still has its words: the account comes back by itself once the minute is over.
  const account = (await service.list(person)).items.find(item => item.kind === "experience")!.memory_id, at = env.now().toISOString();
  env.env.ledger().saveTask("forget-soon", LOCAL_PERSON_ACTOR_ID, "stopped", { memory_ids: [account], until: new Date(Date.parse(at) + 60_000).toISOString(), erased: left!.memory_id }, at);
  assert.equal((await kept()).length, 1);
  env.pass(61_000);
  await service.resumeUnfinished(person);
  assert.equal((await kept()).length, 2);

  const other = await night(t);
  four(other.say);
  const second = await other.note(STANDS, "罗勒放窗帘后面养");
  other.tell(data => [basil(data)]);
  await other.tonight("d1");
  await other.service.change({ ...other.caller("put-away"), said_at: undefined }, { action: "disable", memory_id: second });
  assert.deepEqual(await other.kept(), [], "put away for the person, the account that says it is out of use too");
  const [line] = await other.service.changes(person, { limit: 1 });
  await other.service.undo({ ...person, operation_id: "back" }, line!.change_id);
  assert.equal((await other.kept()).length, 1);
});

test("116-4: an account on its way out with one memory also goes with what is erased from, or forgotten of, another, and stays away when only the first comes back", { timeout: 60_000 }, async t => {
  for (const how of ["erase", "forget"] as const) {
    const { service, say, note, tell, tonight: look, pass } = await night(t);
    four(say);
    const first = await note(STANDS, "罗勒放窗帘后面养"), second = await note(WATERED, "罗勒一天浇两遍水没用");
    tell(data => [basil(data)]);
    await look("d1");
    const account = (await service.list(person)).items.find(item => item.kind === "experience")!.memory_id, there = async () => (await service.list(person)).items.some(item => item.memory_id === account);
    const one = await service.forget({ ...person, operation_id: "first" }, [first]);
    assert.ok(one.memory_ids.includes(account));
    const two = how === "forget" ? await service.forget({ ...person, operation_id: "second" }, [second])
      : (await service.change({ ...person, operation_id: "second" }, { action: "erase", memory_id: second, passage: "两遍" })).also_forgotten!;
    assert.ok(two.memory_ids.includes(account));
    service.takeBack(person, one.forget_id);
    assert.equal(await there(), false, "it still tells what went with the other");
    pass(61_000);
    await service.resumeUnfinished(person);
    assert.equal(await there(), false);
    assert.ok((await service.list(person)).items.some(item => item.memory_id === first), "what was brought back stays");
  }
});

test("116-4: past the person's limit for the night a conversation waits for the next, and with the nightly tidying off nothing said is read again", { timeout: 60_000 }, async t => {
  const { env, service, say, asked, tell, caller, rounds, kept, pass } = await night(t);
  four(say);
  tell(data => [basil(data)]);
  saveNightlyMost(env.ledger(), LOCAL_PERSON_ACTOR_ID, 1);
  assert.equal((await service.accountForMatters(caller("d1"), rounds)).put_off, undefined);
  say(DROOPS); say("又试了一次，还是挺着");
  assert.equal((await service.accountForMatters(caller("d1-again"), rounds)).put_off, true);
  assert.equal(asked.length, 1);
  pass(86_400_000);
  assert.equal((await service.accountForMatters(caller("d2"), rounds)).put_off, undefined);
  assert.equal(asked.length, 2);
  const before = await kept();
  savePrefs(service, person, "project", { auto_merge: false });
  say(WATERED); say(STANDS); pass(86_400_000);
  assert.deepEqual([service.matterMessages(caller("d3"), rounds), (await service.accountForMatters(caller("d3"), rounds)).learned, asked.length, await kept()], [[], [], 2, before]);
});

test("116-4: a call that never came back is no answer: the conversation is looked at again", { timeout: 60_000 }, async t => {
  const { say, tell, asked, tonight: look, kept } = await night(t);
  four(say);
  tell(() => { throw new Error("model away"); });
  await look("d1").catch(() => undefined);
  tell(data => [basil(data)]);
  await look("d2");
  assert.equal(asked.length, 2);
  assert.equal((await kept()).length, 1);
});

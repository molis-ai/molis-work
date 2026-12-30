import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { nobodyAsked } from "../horizontal/assistant/dist/assistant-hosted.js";
import type { StoredRound } from "../horizontal/assistant/dist/assistant-store.js";
import { ASSISTANT_HOME_TABLES } from "../horizontal/assistant/dist/assistant-tables.js";
import { relationsRig } from "./fixtures/relations-rig.js";

/*
 * Before one conversation changes something another one is still changing, for another matter, the person says which goes first (122-3 ⑥): what is
 * asked is one relation like any other, so it can be answered on the page as well.
 */
test("122-3 a conversation stops before it changes what another one is changing, until the person answers", { timeout: 90_000 }, async t => {
  const f = await relationsRig(t), entry = await f.matter("更新入场指引"), notice = await f.matter("补充排队须知"), guide = f.note("guide", "入场指引"), page = f.note("page", "报名页");
  const one = f.talk("把入口改到东门", entry), two = f.talk("补充排队须知", notice);
  assert.equal(await f.asks(two, guide), undefined, "nobody has changed it");
  await f.edit(f.agent(one), "guide", "入场指引二");
  assert.equal(await f.asks(one, guide), undefined, "it goes on with its own");
  assert.equal(await f.asks(two, page), undefined, "another thing");
  assert.deepEqual((await f.find()).relations, [], "nothing is kept for having asked in vain");

  const asked = await f.asks(two, guide);
  assert.ok(asked && "relation_id" in asked);
  assert.deepEqual([asked.first, asked.thing, asked.other], [false, "入场指引二", "更新入场指引"]);
  const { relations: [told, ...rest] } = await f.find();
  assert.deepEqual([rest, told!.relation_id, told!.kind, told!.state], [[], asked.relation_id, "contention", "open"]);
  assert.deepEqual(told!.evidence.map(({ item_id, did }) => [item_id, did]), [[entry, "changed"], [notice, "wants"]]);
  assert.deepEqual(await f.asks(two, guide), asked, "asked again before the answer, it is the same question");

  await f.decide({ relation_id: asked.relation_id, choice: "dismiss" });
  assert.equal(await f.asks(two, guide), undefined, "the person let it go on");
  await f.edit(f.agent(two), "guide", "入场指引三");
  assert.deepEqual((await f.find()).relations.filter(({ kind }) => kind === "contention"), [], "and is not asked about the change they let it make");

  await f.undo(asked.relation_id);
  await f.decide({ relation_id: asked.relation_id, choice: "first", first: entry });
  const behind = await f.asks(two, guide);
  assert.ok(behind && "relation_id" in behind && behind.first, "the person put the other one first");
  assert.equal(await f.asks(one, guide), undefined, "that one goes on");
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: entry, completed: true });
  assert.equal(await f.asks(two, guide), undefined, "done, it is this one's turn");
});

test("122-3 it does not stop for one that is over, for its own matter, for a plugin, or for what the person changed; without a matter of its own it needs one first", { timeout: 90_000 }, async t => {
  const f = await relationsRig(t), entry = await f.matter("更新入场指引"), other = await f.matter("别的"), guide = f.note("guide", "入场指引");
  const one = f.talk("把入口改到东门", entry), same = f.talk("同一事项的另一段", entry), two = f.talk("别的", other);
  await f.edit(f.person, "guide", "本人改的");
  assert.equal(await f.asks(two, guide), undefined);
  await f.edit(f.agent(one), "guide", "入场指引二");
  assert.equal(await f.asks(same, guide), undefined);
  assert.deepEqual(await f.asks("s-loose", guide), { unplaced: true });
  assert.deepEqual((await f.find()).relations.filter(({ kind }) => kind === "contention"), [], "nothing is kept for one that cannot go first or second");
  f.underWay.delete(one);
  assert.equal(await f.asks(two, guide), undefined);
  assert.equal(await f.asks("s-loose", guide), undefined);
});

/** Two matters, each with a conversation, and two things the first of them changed. */
async function twoTalks(t: import("node:test").TestContext) {
  const f = await relationsRig(t), entry = await f.matter("更新入场指引"), notice = await f.matter("补充排队须知"), guide = f.note("guide", "入场指引"), page = f.note("page", "报名页");
  const one = f.talk("把入口改到东门", entry), two = f.talk("补充排队须知", notice);
  await f.edit(f.agent(one), "guide", "入场指引二"); await f.edit(f.agent(one), "page", "报名页二");
  const asked = async (session: string, subject: typeof guide) => { const found = await f.asks(session, subject); assert.ok(found && "relation_id" in found, JSON.stringify(found)); return found; };
  return { ...f, entry, notice, guide, page, one, two, asked };
}

test("122-3 what the person says in the conversation itself is an answer too: the question stands until it is answered or the change is made", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), { relation_id } = await f.asked(f.two, f.guide);
  f.goesOn(f.two);
  assert.deepEqual((await f.find()).relations.filter(({ kind }) => kind === "contention"), [], "it went on to something: the page asks no more");
  assert.deepEqual((await f.find({ also: [relation_id] })).also!.map(one => [one.relation_id, one.state]), [[relation_id, "open"]], "whoever was told of it still finds it");
  await f.decide({ relation_id, choice: "dismiss" });
  assert.equal(await f.asks(f.two, f.guide), undefined);
  assert.equal((await f.asked(f.two, f.page)).first, false, "the other thing was not spoken of");
});

test("122-3 every question can be answered by its id, whatever else is told between the same two", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t);
  f.waits.push({ session_id: f.two, waits_for: [f.one] });
  const ids = [(await f.asked(f.two, f.guide)).relation_id, (await f.asked(f.two, f.page)).relation_id], { relations, also, free } = await f.find({ also: ids });
  assert.deepEqual([relations.map(({ reason }) => reason.code), also!.map(({ relation_id }) => relation_id).sort(), free], [["waits"], [...ids].sort(), []]);
  for (const relation_id of ids) await f.decide({ relation_id, choice: "dismiss" });
  assert.deepEqual([await f.asks(f.two, f.guide), await f.asks(f.two, f.page)], [undefined, undefined]);
});

test("122-3 asked about two things, the two matters still have one order: the later answer holds for both, and it is taken back as a whole", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), ids = [(await f.asked(f.two, f.guide)).relation_id, (await f.asked(f.two, f.page)).relation_id] as [string, string];
  const orders = async () => (await f.client.invoke(f.person, mainlineItemActions.read, {})).mainline.orders, linked = async () => (await f.find()).relations.filter(({ state }) => state === "linked").map(({ relation_id, a }) => [relation_id, a.item_id]);
  for (const relation_id of ids) await f.decide({ relation_id, choice: "first", first: f.entry });
  assert.deepEqual([await orders(), await linked()], [[{ first: f.entry, then: f.notice }], [[ids[1], f.entry]]]);
  await f.decide({ relation_id: ids[1], choice: "first", first: f.notice });
  assert.deepEqual([await orders(), await linked()], [[{ first: f.notice, then: f.entry }], [[ids[1], f.notice]]], "turned round");
  await f.decide({ relation_id: ids[0], choice: "first", first: f.entry });
  assert.deepEqual(await orders(), [{ first: f.entry, then: f.notice }], "answered the other way under the other thing");
  await f.undo(ids[0]);
  assert.deepEqual([await orders(), (await f.find({ also: ids })).also!.map(({ state }) => state)], [[], ["open", "open"]], "taken back, both are asked again");
  for (const relation_id of ids) await f.decide({ relation_id, choice: "first", first: f.entry });
  await f.decide({ relation_id: ids[0], choice: "dismiss" });
  assert.deepEqual([await orders(), await f.asks(f.two, f.guide), await f.asks(f.two, f.page)], [[], undefined, undefined], "each goes its own way");
  await f.undo(ids[0]);
  assert.deepEqual(await Promise.all([f.guide, f.page].map(async thing => (await f.asked(f.two, thing)).first)), [false, false], "both are asked about again");
  await f.decide({ relation_id: ids[0], choice: "first", first: f.entry });
  await f.decide({ relation_id: ids[1], choice: "dismiss" });
  assert.deepEqual([await orders(), await f.asks(f.two, f.page)], [[], undefined], "told to change the other thing now, it is not held up by the order given before");
  await f.undo(ids[1]);
  for (const relation_id of ids) await f.decide({ relation_id, choice: "first", first: f.entry });
  for (const subject of [f.guide, f.page]) assert.deepEqual((await f.find({ subject })).relations.map(({ state }) => state), ["linked"], "whichever of the two things is asked about");
});

test("122-3 what the person changes after a conversation stopped, which had nothing yet, is what it begins from", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t); await f.put(f.guide, f.entry);
  const { relation_id } = await f.asked(f.two, f.guide);
  await f.edit(f.person, "guide", "入场指引三");
  assert.deepEqual((await f.find()).relations.map(one => [one.relation_id, one.kind]), [[relation_id, "contention"]], "only the two conversations are told of");
  assert.equal((await f.asked(f.two, f.guide)).relation_id, relation_id);
});

test("122-3 a conversation whose own matter is done, as its plugin says, is not asked for an order it could not have", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), own = await f.bound("布置放映区"), session = f.talk("布置放映区", own.item_id);
  own.says("done");
  assert.deepEqual(await f.asks(session, f.guide), { unplaced: true });
  own.says("open");
  assert.equal((await f.asked(session, f.guide)).first, false);
});

test("122-3 who the person put first goes first with everything the two change, until it is done", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), { relation_id } = await f.asked(f.two, f.guide);
  await f.decide({ relation_id, choice: "first", first: f.notice });
  assert.deepEqual([await f.asks(f.two, f.guide), await f.asks(f.two, f.page)], [undefined, undefined], "its turn, with the other thing as well");
  await f.undo(relation_id); await f.decide({ relation_id, choice: "first", first: f.entry });
  for (const thing of [f.guide, f.page]) { const { first, relation_id: by, other } = await f.asked(f.two, thing); assert.deepEqual([first, by, other], [true, relation_id, "更新入场指引"]); }
  assert.deepEqual((await f.find({ also: [relation_id] })).also!.map(({ state }) => state), ["linked"]);
  f.underWay.delete(f.one);
  assert.equal((await f.asked(f.two, f.guide)).first, true, "its conversation rests, and the matter is not done");
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: f.entry, completed: true });
  assert.equal(await f.asks(f.two, f.guide), undefined);
});

test("122-3 with several in the way, an answer about one says nothing of the next, and the order given to one holds", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), third = await f.matter("更新志愿者排班"), three = f.talk("排班", third);
  await f.edit(f.agent(three), "guide", "入场指引三");
  const first = await f.asked(f.two, f.guide);
  await f.decide({ relation_id: first.relation_id, choice: "dismiss" });
  const second = await f.asked(f.two, f.guide);
  assert.notEqual(second.relation_id, first.relation_id);
  assert.deepEqual([first.other, second.other].sort(), ["更新入场指引", "更新志愿者排班"].sort());
  await f.decide({ relation_id: second.relation_id, choice: "first", first: second.other === "更新志愿者排班" ? third : f.entry });
  assert.deepEqual([(await f.asked(f.two, f.guide)).first, (await f.asked(f.two, f.guide)).relation_id], [true, second.relation_id]);
});

test("122-3 once the other one has ended, the question is over and nothing stands in the way of going on", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), { relation_id } = await f.asked(f.two, f.guide);
  f.underWay.delete(f.one);
  const { also, free } = await f.find({ also: [relation_id] });
  assert.deepEqual([also, free!.map(({ by, ...one }) => [one.relation_id, by.kind])], [[], [[relation_id, "assistant_work"]]]);
  assert.deepEqual((await f.find({ also: [relation_id] }, { ...f.person, for_model: true } as never)).free, [], "for_model: true does not receive human-only free resume list");
  await f.edit(f.agent(f.two), "guide", "入场指引三");
  assert.deepEqual((await f.find({ also: [relation_id] })).free, [], "it went on");
});

test("122-3 with one of two ended, the question about it is over, and it is not said that nothing is in the way", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), third = await f.matter("更新志愿者排班"), three = f.talk("排班", third), { relation_id } = await f.asked(f.two, f.guide);
  await f.edit(f.agent(three), "guide", "入场指引三");
  f.underWay.delete(f.one);
  const { also, free } = await f.find({ also: [relation_id] });
  assert.deepEqual([also, free], [[], []]);
  assert.equal((await f.asked(f.two, f.guide)).other, "更新志愿者排班");
});

test("122-3 one that has changed it before wants to again: it is the one that stopped, and that both have changed it stays told when it goes on to something else", { timeout: 90_000 }, async t => {
  const f = await relationsRig(t), entry = await f.matter("更新入场指引"), notice = await f.matter("补充排队须知"), guide = f.note("guide", "入场指引"), one = f.talk("把入口改到东门", entry), two = f.talk("补充排队须知", notice);
  await f.edit(f.agent(two), "guide", "入场指引二"); await f.edit(f.agent(one), "guide", "入场指引三");
  const did = async () => (await f.find()).relations.filter(({ kind }) => kind === "contention").map(({ evidence }) => evidence.map(one => [one.item_id, one.did]));
  assert.deepEqual(await did(), [[[notice, "changed"], [entry, "changed"]]]);
  assert.ok(await f.asks(two, guide));
  assert.deepEqual(await did(), [[[entry, "changed"], [notice, "wants"]]]);
  // Both stopped before the next change: what they made so far is in each other's way still.
  assert.ok(await f.asks(one, guide)); assert.ok(await f.asks(two, guide));
  f.goesOn(two); f.goesOn(one);
  assert.deepEqual(await did(), [[[notice, "changed"], [entry, "changed"]]]);
});

test("122-3 a conversation whose own matter is done still stops, and needs an open one first", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t);
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: f.notice, completed: true });
  assert.deepEqual(await f.asks(f.two, f.guide), { unplaced: true });
});

test("C-09 stopped while it is looked at, nothing is asked and nothing is kept", { timeout: 90_000 }, async t => {
  const f = await twoTalks(t), stopped = new Error("stopped");
  await assert.rejects(f.asks(f.two, f.guide, async () => { throw stopped; }), stopped);
  assert.deepEqual((await f.find()).relations.filter(({ kind }) => kind === "contention"), []);
});

test("122-3 who is asked: the person whose words a round goes on with, and nobody for one that began by itself", () => {
  const round = (run_id: string, more: object = {}) => ({ run_id, text: "", materials: [], context: null, started_at: "", ...more }) as unknown as StoredRound, host = (run_id: string, kind: string | undefined, from?: string) => round(run_id, { written_by: "host", ...(kind ? { opening: { kind } } : {}), ...(from ? { goes_on_from: { rounds: [from] } } : {}) });
  const typed = round("1"), cases: [string, StoredRound[], boolean][] = [
    ["typed", [typed], false], ["pressed on a page", [typed, round("2", { written_by: "page" })], false], ["goes on once a folder was chosen", [typed, host("2", "folder-answer", "1")], false],
    ["goes on with a part handed back", [typed, host("2", "handback", "1")], false], ["its time came", [typed, host("2", "scheduled")], true], ["goes on with what began by itself", [host("1", "scheduled"), host("2", "subtask-update", "1")], true],
    ["reports a task", [host("1", "report")], true], ["handed over by another conversation", [host("1", "delegation")], true]];
  for (const [what, rounds, alone] of cases) assert.equal(nobodyAsked(rounds, rounds.at(-1)!.run_id), alone, what);
  // It acts a moment before it is on record.
  assert.equal(nobodyAsked([typed], "2", { source: "host", goes_on_from: ["1"] }), false);
  assert.equal(nobodyAsked([typed], "2", { source: "host" }), true);
  assert.equal(nobodyAsked([typed], "2"), false);
});

test("122-3 what the person says settles a question once: taken back, or asked again, it is theirs to answer again", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-told-")), store = new AssistantStore(openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES)), pause = () => new Promise(done => setTimeout(done, 3));
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const { work_id } = store.create({ actor_id: "me", scope: "p", project_ref: { project_id: "p" }, origin: null, title: "补充排队须知" } as never), round = (run_id: string, more: object = {}) => store.addRound(work_id, { run_id, text: "", materials: [], context: null, started_at: "", ...more } as unknown as StoredRound);
  const steps: [string, () => void, boolean][] = [["never told", () => round("1"), true], ["told", () => store.relateInRound(work_id, "1", "r"), false], ["they answer in the round", () => store.personSaid(work_id, "1"), true],
    ["stopped again before it was settled", () => store.relateInRound(work_id, "1", "r"), true], ["settled on their word, and taken back", () => store.relateInRound(work_id, "1", "r", true), false], ["told again", () => store.relateInRound(work_id, "1", "r"), false],
    ["they say so again", () => store.personSaid(work_id, "1"), true], ["settled again", () => store.relateInRound(work_id, "1", "r", true), false], ["the next thing they say", () => round("2"), true], ["settled there", () => store.relateInRound(work_id, "2", "r", true), false],
    ["a round that began by itself", () => round("3", { written_by: "host" }), false]];
  for (const [what, step, said] of steps) { await pause(); step(); assert.equal(store.saidSince(work_id, "r"), said, what); }
});

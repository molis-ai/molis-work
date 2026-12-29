import assert from "node:assert/strict";
import test from "node:test";
import { mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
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

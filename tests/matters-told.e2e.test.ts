import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { MAINLINE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/mainline";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { readWork, waitWork } from "./fixtures/assistant-send-journey.js";
import { FACE, FRONT, LINK, type MatterThing, openedMatters } from "./fixtures/matters-page.js";

/**
 * The same relation away from the page of matters (122-3 ⑥): in what the circle opens, and under the reply that told of it. Run by the real Host with
 * a scripted model. Before a conversation changes what another one is changing, it stops there and the person says which goes first.
 */
const OPENS = "东门 18:30 开放，请提前准备预约码。", ENTERS = "请于 18:00 从东门入场，迟到不补票。";
const POP = "[data-work-pop]", TOLD = "[data-assistant-panel] .assistant-relation";
/** What a small card says: each name with what it says or did and where, what the person can do, and what came of it. */
const card = (root: string) => `(() => { const root = document.querySelector('${root}'), text = selector => [...root.querySelectorAll(selector)].map(one => one.textContent.replace(/\\d{2}:\\d{2} 修改/gu, 'HH:MM 修改'));
  return root?.querySelector('.mt-card,.mt-card-over') ? { names: text('.mt-card>span'), says: text('.mt-card>div'), acts: text('.mt-scene-acts button'), over: text('.mt-card-over') } : null; })()`;
/** Nothing of it is wider than the place it stands in. */
const inside = (root: string) => `(() => { const root = document.querySelector('${root}'), its = root.getBoundingClientRect(); return root.scrollWidth <= root.clientWidth + 1 && [...root.querySelectorAll('.mt-card *,.mt-scene-acts *')].map(one => one.getBoundingClientRect()).filter(one => one.width).every(one => one.left >= its.left - 1 && one.right <= its.right + 1); })()`;

async function talking(t: import("node:test").TestContext) {
  const f = await openedMatters(t);
  if (!f) return null;
  const { post, evaluate, behavior, projectId } = f;
  return { ...f,
    write: (thing: MatterThing, notes: string) => post(`${pluginRouteBase(TODO_PLUGIN_ID).replace(/^\/api\//u, "")}/items/${thing.id}`, { notes }),
    hold: (thing: MatterThing, id: string) => post("mainline/holds/bind", { subject: thing, target: { kind: "work_item", id } }),
    relations: async () => (await post<RelationsFindResult>("mainline/relations/find", {})).relations,
    /** A round that calls these in turn and then says so. */
    say: async (words: string, item: string | undefined, steps: NonNullable<typeof behavior.script>, work_id?: string) => {
      behavior.script!.push(...steps);
      const sent = await post<AssistantSendResult & { error?: string }>("assistant/send", { text: words, request_id: randomUUID(), scope: projectId, ...(item ? { work_item_id: item } : {}), ...(work_id ? { work_id } : {}) });
      assert.equal(sent.error, undefined, JSON.stringify(sent));
      await waitWork(f, sent.work.work_id, view => view.work.state === "completed");
      return sent.work.work_id;
    },
    show: (work_id: string) => evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: ${JSON.stringify(work_id)} } }))`),
  };
}

test("122-3 what the Assistant read in two matters stands under its reply and under the circle, counts nowhere, and is settled from either", { timeout: 240_000 }, async t => {
  const f = await talking(t);
  if (!f) return;
  const { evaluate, waitFor, click, shot } = f;
  const entry = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次"), guide = await f.todo("周六入场指引"), page = await f.todo("报名页");
  await f.write(guide, OPENS); await f.write(page, ENTERS); await f.hold(guide, entry); await f.hold(page, signup);
  const work = await f.say("报名页加上周六两个场次", signup, [{ name: "change-reversible", input: { capability_id: "relations.suggest", provider_id: MAINLINE_PROVIDER_ID,
    input: { kind: "affected", words: "开放时间不一致", a: { item_id: entry, subject: guide, quote: OPENS, mark: "18:30 开放" }, b: { item_id: signup, subject: page, quote: ENTERS, mark: "18:00" } } } }, { text: "两个场次已加到报名页。报名页和入场指引写的开放时间不一致。" }]);
  const [relation] = await f.relations();
  assert.deepEqual([relation?.kind, relation?.found_by], ["affected", "assistant"], JSON.stringify((await readWork(f, work)).rounds.at(-1)?.activity));

  await t.test("under the circle it is a group of its own: nothing waits for the person because of it", async () => {
    const before = await evaluate("document.querySelector('[data-work-state]').dataset.state");
    // The list closes when the page goes to another place: the window has to have come to rest.
    await waitFor("!!molisWorkAttention.read()?.line && document.readyState === 'complete'");
    await click("[data-work-state]");
    await waitFor(`document.querySelector('${POP} [data-work-relation] .work-stack-head')?.textContent.replace(/\\s+/gu, ' ').trim() === '开放时间不一致助理提出'`);
    assert.equal(await evaluate(`document.querySelector('${POP} [data-work-relation] h3').textContent`), "事项关联");
    assert.equal(await evaluate("document.querySelector('[data-work-state]').dataset.state"), before);
    await click(`${POP} [data-work-relation] .work-stack-head`);
    await waitFor(`${card(`${POP} [data-work-relation]`)} !== null`);
    assert.deepEqual(await evaluate(card(`${POP} [data-work-relation]`)), { names: ["更新入场指引", "报名页加场次"], says: ["18:30 开放「周六入场指引」", "18:00「报名页」"], acts: ["在事项页查看", "标为已核对"], over: [] });
    assert.equal(await evaluate(inside(`${POP} [data-work-relation]`)), true);
    await shot("told-1-circle");
    await click(`${POP} [data-work-relation] [data-mt-scene=pass]`);
    await waitFor(`${card(`${POP} [data-work-relation]`)}?.over[0] === '已核对。这两处内容不变，就不再提示。撤销'`);
    await shot("told-2-circle-checked");
    await click(`${POP} [data-work-relation] [data-mt-scene=undo]`);
    await waitFor(`${card(`${POP} [data-work-relation]`)}?.acts.length === 2`);
  });

  await t.test("from there both come to the front of the page", async () => {
    await click(`${POP} [data-work-relation] [data-mt-scene=page]`);
    await waitFor(`!!document.querySelector('.mt-scene') && ${FRONT}?.names[0] === '更新入场指引「周六入场指引」'`);
    await evaluate("document.querySelector('.mt-scene [data-mt-scene=close]').click()");
    await waitFor("document.querySelector('.mt-scene').hidden");
  });

  await t.test("under the reply that told of it, with a way to each of the two; settled there, it is settled on the page", async () => {
    await f.show(work);
    await waitFor(`${card(TOLD)}?.acts.length === 3`);
    assert.deepEqual(await evaluate(card(TOLD)), { names: ["更新入场指引", "报名页加场次"], says: ["18:30 开放「周六入场指引」", "18:00「报名页」"], acts: ["打开「周六入场指引」", "打开「报名页」", "标为已核对"], over: [] });
    assert.equal(await evaluate(inside(TOLD)), true);
    await shot("told-3-reply");
    await click(`${TOLD} [data-mt-scene=pass]`);
    await waitFor(`${card(TOLD)}?.over[0] === '已核对。这两处内容不变，就不再提示。撤销'`);
    assert.deepEqual(await f.relations(), []);
    await click(`${TOLD} [data-mt-scene=undo]`);
    await waitFor(`${card(TOLD)}?.acts.length === 3`);
    await f.write(page, ENTERS.replace("18:00", "18:30"));
    await waitFor(`${card(TOLD)}?.over[0] === '这条关联已处理，或其中一处内容已修改。'`);
  });
});

test("122-3 a conversation stops before it changes what another one is changing; let go on, it goes on; put behind, it says so and can be taken back", { timeout: 240_000 }, async t => {
  const f = await talking(t);
  if (!f) return;
  const { evaluate, waitFor, click, shot } = f;
  const entry = await f.matter("更新入场指引"), notice = await f.matter("补充排队须知"), guide = await f.todo("周六入场指引");
  await f.talk(entry, "把入口改到东门", guide, "从东门入场。", "引路牌放哪边？");
  const change = { name: "change-capability", input: { capability_id: "todo.items.update", provider_id: TODO_PLUGIN_ID, input: { id: guide.id, notes: "从东门入场。\n排队请靠右。" } } };
  const heard: string[] = [], work = await f.say("在入场指引里加上排队须知", notice, [change, body => { heard.push(JSON.stringify(body.messages.at(-1))); return { text: "「周六入场指引」正由另一段对话修改，还没有完成。现在修改，两边的改动可能互相覆盖。" }; }]);
  assert.match(heard[0]!, /Another conversation of the person's is changing .*周六入场指引.*更新入场指引/u, "the model is told what is in the way");
  assert.equal((await readWork(f, work)).reviews.length, 0, "no approval is asked for a change that is not to be made yet");

  await f.open(1);
  await waitFor(`document.querySelector('${LINK}')?.textContent === '都要修改「周六入场指引」'`);
  await shot("told-4-line");
  await f.show(work);
  await waitFor(`${card(TOLD)}?.acts.length === 2`);
  assert.deepEqual(await evaluate(card(TOLD)), { names: ["更新入场指引", "补充排队须知"], says: ["今天 HH:MM 修改对话「把入口改到东门」", "准备修改当前对话"], acts: ["先完成「更新入场指引」", "现在修改"], over: [] });
  await shot("told-5-before");
  // It stopped for the person: nothing failed, and what it says to them stands as said.
  assert.deepEqual(await evaluate(`(() => { const round = document.querySelector('[data-assistant-panel] [data-round]'); return [round.textContent.includes('执行失败'), round.textContent.includes('AI 的原始回复'), [...round.querySelectorAll('.assistant-msg--assistant')].some(one => one.checkVisibility() && one.textContent.includes('正由另一段对话修改'))]; })()`), [false, false, true]);

  await click(`${TOLD} [data-mt-scene=first]`);
  await waitFor(`${card(TOLD)}?.over[0] === '已设为先完成「更新入场指引」。它标为完成时，提醒你继续「补充排队须知」。撤销'`);
  await shot("told-6-ordered");
  await waitFor(`document.querySelector('${LINK}')?.textContent === '先完成「更新入场指引」'`);
  await click(`${TOLD} [data-mt-scene=undo]`);
  await waitFor(`${card(TOLD)}?.acts.length === 2`);

  f.behavior.script!.push(change, { text: "加好了。" });
  await click(`${TOLD} [data-mt-scene=pass]`);
  const { reviews: [review] } = await waitWork(f, work, view => view.reviews.length > 0);
  assert.ok(review, "let go on, the change is put to the person as ever");
  assert.match((await readWork(f, work)).rounds.at(-1)!.turns.map(turn => turn.text).join(""), /现在修改，不等另一段对话。/u);
  await f.post(`assistant/works/${work}/reviews/${review.review_id}`, { decision: "approve", version: review.version });
  await waitWork(f, work, view => view.work.state === "completed");
  assert.deepEqual((await f.relations()).filter(({ kind }) => kind === "contention"), [], "they let it: the two are not told as changing one thing again");
  assert.equal(await evaluate(`!!document.querySelector('${FACE}')`), true);
});

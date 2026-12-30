import assert from "node:assert/strict";
import test from "node:test";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { FACE, KEPT_IN, LINK, type MatterThing, openedMatters, SCENE } from "./fixtures/matters-page.js";
import { changedAt } from "./fixtures/observation-block.js";

/* A thing that usually is changed when one of another matter is, and this time was not (122-3 ⑦): where the page says so, and what comes of the answer. */
test("122-3 what usually changes along and has not this time is told in the two matters, drawn when the person presses it there, and put away for this time", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot } = f, away = `document.querySelector('${SCENE}').hidden`, stands = `!${away} && !document.querySelector('${SCENE}[data-calm]') && !document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length`;
  const entry = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次"), guide = await f.todo("入场指引"), page = await f.todo("报名页"), other = await f.todo("采购单");
  for (const [subject, id] of [[guide, entry], [page, signup]] as const) await f.post("mainline/holds/bind", { subject, target: { kind: "work_item", id } });
  // Once a week, and something else on three days in between; this time an hour ago, and the page was left as it was.
  const weeks = [5, 4, 3, 2, 1].map(week => week * 7 * 24), change = async (item: string, thing: MatterThing, hours: number[]) => { await f.talk(item, "改一下", thing, "新的一稿"); await changedAt(f.homeDirectory, thing.id, hours); };
  await change(entry, other, weeks.flatMap(week => [5, 3, 1].map(day => week + day * 24)));
  await change(entry, guide, [...weeks, 1]); await change(signup, page, weeks.filter((_, index) => index !== 2).map(week => week - .1));
  await f.open(0);
  await show("all");
  // On a busy computer the names may not be read at once: then nothing is told until they are.
  let told = await f.post<RelationsFindResult>("mainline/relations/find", {});
  for (let tries = 0; !told.relations.length && tries < 40; tries += 1) { await new Promise(done => setTimeout(done, 250)); told = await f.post<RelationsFindResult>("mainline/relations/find", {}); }
  assert.deepEqual(told.relations.map(({ kind, state, reason }) => [kind, state, reason.code]), [["affected", "open", "goes_along"]], JSON.stringify(told));
  const inside = (id: string) => `${FACE} [data-mt-item="${id}"] [data-mt-link]`, press = async (id: string) => { await click(`${FACE} [data-mt-open="${id}"]`); await waitFor(`!!document.querySelector('${inside(id)}')`); };

  await t.test("it is a hint: the page draws nothing for it, and each matter says it of its own thing", async () => {
    await press(signup);
    assert.deepEqual(await said(`${inside(signup)} span`), ["「入场指引」已修改，常与「报名页」一起修改"]);
    assert.equal(await evaluate(`!!document.querySelector('${FACE} .mt-link')`), false);
    await shot("along-1-inside");
  });

  await t.test("pressed there, the two are at the front with the five times before and this one", async () => {
    await click(inside(signup)); await waitFor(stands);
    assert.deepEqual(await said(`${SCENE} .mt-scene-word`), ["更新入场指引", "报名页加场次"]);
    assert.deepEqual(await said(`${SCENE} .mt-scene-side > p`), ["最近 5 次修改「入场指引」，有 4 次在 30 分钟内也修改了「报名页」"]);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('${SCENE} .mt-scene-times')].map(one => [one.querySelectorAll('span').length, one.querySelectorAll('[data-went]').length, [...one.querySelectorAll('span')].filter(time => time.textContent.length > 7).map(time => time.textContent)])`), [[5, 0, []], [5, 4, [`${(await said(`${SCENE} .mt-scene-times span`))[2]} 30 分钟内未修改`]]], "the day it was not, which is the third of the other's");
    assert.match((await said(`${SCENE} .mt-scene-times b`)).join("|"), /^今天 \d{2}:\d{2} 修改\|这次尚未修改$|^昨天 \d{2}:\d{2} 修改\|这次尚未修改$/u);
    assert.deepEqual([await said(`${SCENE} .mt-scene-says p`), await said(`${SCENE} .mt-scene-acts button`)], [["请核对「报名页」这次是否需要修改。"], ["打开「报名页」", "这次无需修改"]]);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("along-2-front");
    // Closed again, nothing of it stays drawn on the page, and the keyboard is back on the row it was pressed in.
    await f.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, f.sessionId);
    await waitFor(`${away} && !document.querySelector('${FACE} .mt-link')`);
    await waitFor(`document.activeElement === document.querySelector('${inside(signup)}')`);
    await click(inside(signup)); await waitFor(stands);
  });

  await t.test("the one that was not changed opens beside the page; only the person says that it needs no change, and may take that back", async () => {
    await click(`${SCENE} [data-mt-scene=thing]`);
    await waitFor("document.querySelectorAll('[data-tab-pane]:not([hidden])').length === 2");
    await waitFor(`[...document.querySelectorAll('[data-tab-pane]:not([hidden])')].some(one => one.textContent.includes('报名页'))`);
    assert.deepEqual(await f.kinds(), ["affected open"]);
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`${away} && document.querySelector('${LINK}, ${FACE} .mt-link')?.textContent === '已标为这次无需修改撤销'`);
    assert.deepEqual(await f.kinds(), []);
    await shot("along-3-put-away");
    await click(`${FACE} [data-mt-link-undo]`);
    await waitFor(`!!document.querySelector('${inside(signup)}')`);
    assert.deepEqual(await f.kinds(), ["affected open"]);
  });

  await t.test("in a narrow window it stays in its column", async () => {
    await f.setViewport(390, 780);
    await click(inside(signup)); await waitFor(stands);
    assert.deepEqual([await evaluate("document.documentElement.scrollWidth <= innerWidth"), await evaluate(KEPT_IN)], [true, true]);
    await shot("along-4-narrow");
    // What can be done stands below the fold there: it comes clear of the bar at the bottom.
    await evaluate(`document.querySelector('${SCENE}').scrollTop = 10000`);
    await shot("along-5-narrow-end");
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`${away} && !!document.querySelector('${FACE} [data-mt-link-undo]')`);
    await click(`${FACE} [data-mt-link-undo]`);
    await waitFor(`!!document.querySelector('${inside(signup)}')`);
  });

  await t.test("once it is changed as well, nothing is said any more", async () => {
    await f.talk(signup, "也改一下", page, "跟上这次的指引");
    await waitFor(`${away} && !document.querySelector('${inside(signup)}')`);
    assert.deepEqual(await f.kinds(), []);
  });
});

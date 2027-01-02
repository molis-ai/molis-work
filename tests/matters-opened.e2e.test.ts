import assert from "node:assert/strict";
import test from "node:test";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { FACE, KEPT_IN, LINK, type MatterThing, openedMatters, SCENE } from "./fixtures/matters-page.js";
import { changedAt } from "./fixtures/observation-block.js";

/* Two things in two matters that the person opens together (122-3 ⑦): what the page says of them, and what comes of the answer. */
test("122-3 what the person opens together is drawn between the two matters, goes into one of them as well when they say so, and is not brought up again when they do not want it", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot } = f, away = `document.querySelector('${SCENE}').hidden`, rests = `${away} && !!document.querySelector('${LINK}[data-mt-link]') && !document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length`, stands = `!${away} && !document.querySelector('${SCENE}[data-calm]') && !document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length`;
  const key = (name: string, code: number) => f.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: name, code: name, windowsVirtualKeyCode: code }, f.sessionId);
  const hall = await f.matter("准备周六放映"), rent = await f.matter("联系设备租赁"), plan = await f.todo("场地平面图"), list = await f.todo("设备清单");
  const bind = (subject: object, id: string) => f.post("mainline/holds/bind", { subject, target: { kind: "work_item", id } }), held = async (item_id: string) => (await f.post<{ held: { id: string }[] }>("mainline/items/contents", { item_id })).held.map(({ id }) => id).sort();
  await bind(plan, hall); await bind(list, rent);
  // As the shell reports it, on three of the days before.
  const looked = (id: string, minute: number) => [9, 6, 3].map(ago => { const day = new Date(); day.setDate(day.getDate() - ago); day.setHours(9, minute, 0, 0); return { fact: "ui.dwell", stage: "minute", outcome: "succeeded", occurred_at: day.toISOString(), subjects: [{ kind: TODO_PLUGIN_ID, id }], detail: { seconds: 40, scrolled_seconds: 0 } }; });
  assert.deepEqual((await f.post<{ rejected: unknown[] }>("observation/ui", { facts: [...looked(plan.id, 0), ...looked(list.id, 12)] })).rejected, []);
  await f.open(0);
  await show("all");
  await waitFor(`document.querySelector('${LINK}')?.textContent === '常与「场地平面图」一起打开'`);
  assert.deepEqual([await f.kinds(), await evaluate(KEPT_IN)], [["together open"], true]);
  await shot("opened-1-row");

  await t.test("pressed, each matter has its thing across from it with when it was opened; the one looked at is where the other's goes", async () => {
    await click(LINK); await waitFor(stands);
    assert.deepEqual(await said(`${SCENE} .mt-scene-word`), ["准备周六放映", "联系设备租赁"]);
    assert.deepEqual(await said(`${SCENE} .mt-scene-reads strong`), ["场地平面图", "设备清单"]);
    const times = await evaluate<string[][]>(`[...document.querySelectorAll('${SCENE} .mt-scene-times')].map(one => [...one.children].map(time => time.textContent))`);
    assert.deepEqual(times.map(each => each.map(time => time.slice(-5))), [["09:00", "09:00", "09:00"], ["09:12", "09:12", "09:12"]]);
    assert.deepEqual([await said(`${SCENE} .mt-scene-side > p`), await said(`${SCENE} .mt-scene-says > [data-on] p`), await said(`${SCENE} .mt-scene-acts button`)],
      [["最近 30 天有 3 天，你在 30 分钟内先后打开过这两项内容"], ["「设备清单」会添加到此事项，同时保留在「联系设备租赁」中。"], ["添加到「准备周六放映」", "不再提示"]]);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("opened-2-front");
    await key("ArrowDown", 40);
    await waitFor(`document.querySelector('${SCENE} .mt-scene-acts button').textContent === '添加到「联系设备租赁」'`);
    await key("ArrowUp", 38);
    await waitFor(`document.querySelector('${SCENE} .mt-scene-acts button').textContent === '添加到「准备周六放映」'`);
  });

  await t.test("put into the matter, it says where the thing is now, and can be taken back there", async () => {
    await waitFor(stands);
    await click(`${SCENE} [data-mt-scene=join]`);
    await waitFor(`document.querySelector('${SCENE} .mt-scene-title')?.textContent === '已添加到「准备周六放映」'`);
    assert.deepEqual([await held(hall), await held(rent)], [[plan.id, list.id].sort(), [list.id]]);
    assert.deepEqual(await said(`${SCENE} .mt-scene-says p`), ["「设备清单」同时保留在「联系设备租赁」中。"]);
    await waitFor(`!document.querySelector('${SCENE}[data-calm]')`);
    await shot("opened-3-joined");
    await click(`${SCENE} [data-mt-scene=unset]`);
    await waitFor(`document.querySelectorAll('${SCENE} .mt-scene-reads strong').length === 2`);
    assert.deepEqual([await held(hall), await held(rent)], [[plan.id], [list.id]]);
  });

  await t.test("not wanted, it says so in the row, and is not brought up again", async () => {
    await waitFor(stands);
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`${away} && document.querySelector('${LINK}')?.textContent === '已设为不再提示撤销'`);
    assert.deepEqual(await f.kinds(), []);
    // The first try does not get through: that it was put away still holds, and so does the way back.
    await evaluate("(() => { const real = window.fetch; window.fetch = (...sent) => { if (!String(sent[0]?.url ?? sent[0]).includes('relations/undo')) return real(...sent); window.fetch = real; window.undoLost = true; return Promise.reject(new TypeError('offline')); }; })()");
    await click(`${LINK} [data-mt-link-undo]`);
    await waitFor("window.undoLost && !!document.querySelector('[data-toast]')?.textContent.trim()");
    assert.equal(await evaluate(`document.querySelector('${LINK}')?.textContent`), "已设为不再提示撤销");
    await click(`${LINK} [data-mt-link-undo]`);
    await waitFor(`document.querySelector('${LINK}')?.textContent === '常与「场地平面图」一起打开'`);
  });

  await t.test("a long name gives way at the end of a row, and what is said of it stays", async () => {
    await f.post("mainline/holds/release", { subject: plan, target: { kind: "work_item", id: hall } });
    const long = await f.todo("二零二六年十二月河岸露天放映活动场地与设备摆放平面图第三稿");
    assert.deepEqual((await f.post<{ rejected: unknown[] }>("observation/ui", { facts: looked(long.id, 2) })).rejected, []);
    await bind(long, hall);
    await waitFor(`document.querySelector('${LINK}')?.textContent.includes('第三稿')`);
    const [name, after, end] = await evaluate<number[]>(`(() => { const words = document.querySelector('${LINK} [data-named]'), name = words.querySelector('b'), last = document.createRange(); last.selectNode(words.lastChild); return [name.scrollWidth - name.clientWidth, last.getBoundingClientRect().right, document.querySelector('${LINK}').getBoundingClientRect().right]; })()`);
    assert.ok(name! > 0, "the name is cut"); assert.ok(after! <= end! + 1, "the words after it are seen whole");
    await shot("opened-3b-long-name");
    // The matter it goes into may have a long name as well: the way back stays where it can be pressed.
    await f.post("mainline/items/rename", { item_id: hall, name: "准备周六晚上在河岸草坪举行的露天放映活动" });
    await waitFor(rests); await click(LINK); await waitFor(stands);
    await click(`${SCENE} [data-mt-scene=join]`);
    await waitFor(`${away} && !!document.querySelector('${LINK} [data-mt-link-undo]')`);
    assert.equal(await evaluate(`(() => { const undo = document.querySelector('${LINK} [data-mt-link-undo]').getBoundingClientRect(), row = document.querySelector('${LINK}').getBoundingClientRect(); return undo.width > 20 && undo.right <= row.right + 1; })()`), true);
    await shot("opened-3c-long-matter");
    await click(`${LINK} [data-mt-link-undo]`);
    await waitFor(`!document.querySelector('${LINK} [data-mt-link-undo]')`);
    await f.post("mainline/items/rename", { item_id: hall, name: "准备周六放映" });
    await f.post("mainline/holds/release", { subject: long, target: { kind: "work_item", id: hall } }); await bind(plan, hall);
    await waitFor(`document.querySelector('${LINK}')?.textContent === '常与「场地平面图」一起打开'`);
  });

  await t.test("on a touch screen the words and the way back are as large as a finger", async () => {
    const touch = (enabled: boolean) => f.command("Emulation.setTouchEmulationEnabled", { enabled, ...(enabled ? { maxTouchPoints: 1 } : {}) }, f.sessionId);
    await f.setViewport(1024, 768); await touch(true);
    const tall = (selector: string) => evaluate<boolean>(`(() => { const all = [...document.querySelectorAll('${FACE} ${selector}')].filter(one => one.checkVisibility()); return all.length > 0 && all.every(one => one.getBoundingClientRect().height >= 44); })()`);
    await waitFor(`matchMedia('(pointer:coarse)').matches && !!document.querySelector('${LINK}')`);
    assert.deepEqual([await tall("button.mt-link"), await tall(".mt-check > button")], [true, true]);
    await waitFor(rests); await click(LINK); await waitFor(stands);
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`${away} && !!document.querySelector('${LINK} [data-mt-link-undo]')`);
    assert.equal(await tall(".mt-link > button"), true);
    await click(`${LINK} [data-mt-link-undo]`);
    await waitFor(`!document.querySelector('${LINK} [data-mt-link-undo]')`);
    await touch(false); await f.setViewport(1280, 860);
  });

  await t.test("what is in one of them says it as well, and in a narrow window it is under the first of the two", async () => {
    await f.setViewport(390, 780);
    await waitFor(`document.querySelector('${FACE} .mt-link[data-at=first]')?.checkVisibility()`);
    assert.equal(await evaluate(`document.querySelector('${FACE} .mt-link[data-at=first]').textContent`), "常与「设备清单」一起打开");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await click(`${FACE} .mt-link[data-at=first]`); await waitFor(stands);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("opened-4-narrow");
  });
});

/* A thing that usually is changed when one of another matter is, and this time was not (122-3 ⑦): where the page says so, and what comes of the answer. */
test("122-3 what usually changes along and has not this time is told in the two matters, drawn when the person presses it there, and put away for this time", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot } = f, away = `document.querySelector('${SCENE}').hidden`, stands = `!${away} && !document.querySelector('${SCENE}[data-calm]') && !document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length`;
  const entry = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次"), guide = await f.todo("入场指引"), page = await f.todo("报名页"), other = await f.todo("采购单");
  for (const [subject, id] of [[guide, entry], [page, signup]] as const) await f.post("mainline/holds/bind", { subject, target: { kind: "work_item", id } });
  const weeks = [5, 4, 3, 2, 1].map(week => week * 7 * 24), change = async (item: string, thing: MatterThing, hours: number[]) => { await f.talk(item, "改一下", thing, "新的一稿"); await changedAt(f.homeDirectory, thing.id, hours); };
  await change(entry, other, weeks.flatMap(week => [5, 3, 1].map(day => week + day * 24)));
  await change(entry, guide, [...weeks, 1]); await change(signup, page, weeks.filter((_, index) => index !== 2).map(week => week - .1));
  await f.open(0);
  await show("all");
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
    assert.match((await said(`${SCENE} .mt-scene-times b`)).join("|"), /^今天 \d{2}:\d{2} 修改\|这次还未修改$|^昨天 \d{2}:\d{2} 修改\|这次还未修改$/u);
    assert.deepEqual([await said(`${SCENE} .mt-scene-says p`), await said(`${SCENE} .mt-scene-acts button`)], [["请核对「报名页」这次是否需要修改。"], ["打开「报名页」", "这次无需修改"]]);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("along-2-front");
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

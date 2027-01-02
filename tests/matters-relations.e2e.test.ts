import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { readWork, waitWork } from "./fixtures/assistant-send-journey.js";
import { FACE, FRONT, KEPT_IN, LINK, type MatterThing, NOW, openedMatters, SCENE } from "./fixtures/matters-page.js";

/**
 * How matters bear on each other, on their page (122-3, specs/work-mainline/contract-design.md §11), run by the real Host with a scripted model: conversations,
 * each in a matter of its own, change to-dos. The page draws the two together; pressed, both come to the front with what the person can do about it.
 */
test("122-3 two matters change one thing: drawn together, put in order side by side, still so after a reload, and the later one comes up when the first is done", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot, post } = f;
  const guide = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次"), thing = await f.todo("周六入场指引");
  // The first had ended when the second changed the thing, or that one would have stopped before it did; then both go on.
  const first = await f.talk(guide, "把入口改到东门", thing, "从东门入场。"), second = await f.talk(signup, "加上两个场次", thing, "从东门入场，18:30 开放。");
  await f.again(first, "再定一下引路牌", "引路牌放哪边？"); await f.again(second, "再定一下名字", "场次叫什么？");
  assert.deepEqual(await f.kinds(), ["contention open"]);
  await f.open(2);
  const theirs = () => evaluate<number>(`document.querySelectorAll('${FACE} [data-stop=now], ${FACE} [data-stop=next], ${FACE} [data-stop=far]').length`);
  const front = () => evaluate<{ names: string[]; on: string; about: string[]; says: string[]; acts: string[] } | null>(FRONT), key = (name: string, code: number) => f.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: name, code: name, windowsVirtualKeyCode: code }, f.sessionId);
  // A notice of what waits may lie over that corner for a moment.
  const shut = () => evaluate(`document.querySelector('${SCENE} [data-mt-scene=close]').click()`);
  const away = `document.querySelector('.mt-scene').hidden`, stands = `!${away} && !document.querySelector('${SCENE}[data-calm]') && !document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length`;
  const enter = (autoRepeat = false) => f.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", autoRepeat }, f.sessionId);

  await t.test("they are drawn together once, at the end of the later one's row, inside the column of the matters", async () => {
    await waitFor(`${NOW} === '把入口改到东门' && !!document.querySelector('${LINK}')`);
    assert.deepEqual(await said(LINK), ["都在修改「周六入场指引」"]);
    assert.deepEqual(await said(`${FACE} [data-mt-pair=later] .mt-row > span:not(.mt-clip)`), ["加上两个场次", "报名页加场次"], "a row that shows a question names its matter as well");
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("link-1-line");
    // Reading them changes nothing, so once what opening the page set going is over, it is not done again.
    await evaluate("(() => { const realFetch = window.fetch.bind(window), realSetTimeout = window.setTimeout.bind(window), realClearTimeout = window.clearTimeout.bind(window), pending = new Set(); window.__finds = { count: 0, inFlight: 0, settles: 0, pending: 0, restore() { window.fetch = realFetch; window.setTimeout = realSetTimeout; window.clearTimeout = realClearTimeout; } }; window.fetch = (input, init) => { const url = String(input?.url ?? input); if (!url.endsWith('/relations/find')) return realFetch(input, init); window.__finds.count += 1; window.__finds.inFlight += 1; return realFetch(input, init).finally(() => { window.__finds.inFlight -= 1; }); }; window.setTimeout = (fn, ms, ...args) => { const tracked = ms === 700; if (tracked) { window.__finds.settles += 1; window.__finds.pending += 1; } const id = realSetTimeout((...rest) => { if (pending.delete(id)) window.__finds.pending -= 1; return typeof fn === 'function' ? fn(...rest) : fn; }, ms, ...args); if (tracked) pending.add(id); return id; }; window.clearTimeout = id => { if (pending.delete(id)) window.__finds.pending -= 1; return realClearTimeout(id); }; window.molisWorkMatters.relations.read(); })()");
    try {
      await waitFor("window.__finds.count >= 1 && window.__finds.inFlight === 0 && window.__finds.pending === 0");
      const settled = await evaluate<{ count: number; settles: number; at: number }>("({ count: window.__finds.count, settles: window.__finds.settles, at: performance.now() })");
      await waitFor(`performance.now() >= ${settled.at + 300}`);
      assert.deepEqual(await evaluate("({ count: window.__finds.count, settles: window.__finds.settles })"), { count: settled.count, settles: settled.settles });
    } finally {
      await evaluate("window.__finds?.restore()");
    }
    await show("all");
    await waitFor(`!!document.querySelector('[data-mt-item="${signup}"] .mt-link[data-at=later]')`);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("link-2-all");
    await show("line");
    await waitFor(`!!document.querySelector('${LINK}')`);
  });

  await t.test("pressed, both come to the front; the one looked at says who changed it and what choosing it does, and the keyboard goes back where it was", async () => {
    await evaluate(`document.querySelector('${LINK}').focus()`);
    await enter();
    await waitFor(stands);
    const open = await front();
    assert.deepEqual(open, { names: ["更新入场指引今天 HH:MM 修改", "报名页加场次今天 HH:MM 修改"], on: "更新入场指引", about: ["两个事项都在修改同一项内容", "周六入场指引"],
      says: ["由对话「把入口改到东门」修改。", "选择后，「报名页加场次」移到「稍后处理」；「更新入场指引」标为完成时，提醒你处理「报名页加场次」。"], acts: ["先完成「更新入场指引」", "不设先后顺序"] });
    assert.equal(await evaluate("document.querySelector('.mt-canvas').inert && document.activeElement.matches('.mt-scene-name')"), true, "what stepped back takes no press and no key");
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("link-3-front");
    await key("ArrowDown", 40);
    await waitFor(`${FRONT}.on === '报名页加场次'`);
    assert.deepEqual([(await front())!.acts[0], (await front())!.says[0]], ["先完成「报名页加场次」", "由对话「加上两个场次」修改。"]);
    // The names are one stop of the Tab key, so the other one is not taken on the way to the button.
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.mt-scene-name')].map(one => one.tabIndex)"), [-1, 0]);
    // A press on the words leaves the keyboard with them.
    await click(`${SCENE} .mt-scene-side > p`);
    await key("Escape", 27);
    await waitFor(`${away} && document.activeElement.matches('${LINK}')`);
  });

  await t.test("no order wanted, it says so where it was, and can be taken back", async () => {
    await click(LINK); await waitFor(stands);
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`${away} && document.querySelector('${LINK}')?.textContent === '已选择不设先后顺序撤销'`);
    assert.deepEqual(await f.kinds(), ["related open"]);
    await click(`${LINK} [data-mt-link-undo]`);
    await waitFor(`document.querySelector('${LINK}')?.textContent === '都在修改「周六入场指引」'`);
    assert.deepEqual(await f.kinds(), ["contention open"]);
  });

  await t.test("with motion on: a key held down or pressed twice settles nothing, a redraw on the way leaves nothing behind, and no row stays faint", async () => {
    const motion = (value: string) => f.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] }, f.sessionId), surface = "document.querySelector('.system-work-surface[data-system-owner=matters]')";
    await motion("no-preference");
    await f.command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 }, f.sessionId);
    await evaluate(`document.querySelector('${LINK}').focus()`);
    await enter(); await enter(true); await enter(true); await enter(); await enter();
    await post("mainline/items/create", { name: "整理志愿者名单" });
    await waitFor(stands);
    assert.deepEqual([await f.kinds(), (await front())!.names.length, await evaluate(KEPT_IN)], [["contention open"], 2, true]);
    await shut();
    await post("mainline/items/create", { name: "预订场地" });
    await waitFor(`${away} && !${surface}.getAnimations({ subtree: true }).length && !!document.querySelector('${LINK}')`);
    assert.deepEqual(await evaluate(`[['data-linked-open', 'data-linked-alone', 'data-at-once', 'data-aim'].filter(name => ${surface}.hasAttribute(name)), ${surface}.querySelector('.mt-canvas').inert, [...document.querySelectorAll('.mt-face .mt-stop')].every(one => getComputedStyle(one).opacity === '1' && !one.style.transform)]`), [[], false, true]);
    await waitFor("document.querySelector('.mt-threads').checkVisibility()");
    await motion("reduce");
  });

  await t.test("the later one first, though the other was chosen before: they change places, are turned round, and with no order are asked about again", async () => {
    const { subject } = await evaluate<{ subject: MatterThing }>(`({ subject: molisWorkAttention.read().line.table.tasks.filter(task => task.waiting).map(task => task.subject).at(0) })`);
    await post("mainline/first", { subject });
    await click(LINK); await waitFor(stands);
    await click(`${SCENE} .mt-scene-name:nth-of-type(2)`);
    await click(`${SCENE} [data-mt-scene=choose]`);
    await waitFor(`${FRONT}?.names[0] === '报名页加场次先完成'`);
    assert.deepEqual((await front())!.names, ["报名页加场次先完成", "更新入场指引完成后提醒"]);
    // Read, it goes back by itself.
    await waitFor(`${away} && document.querySelector('${LINK}')?.textContent === '先完成「报名页加场次」'`);
    await waitFor(`${NOW} === '加上两个场次' && !document.querySelector('[data-calm]')`);
    assert.equal(await theirs(), 1, "the other one stands aside, though it had been before the person");
    await click(LINK); await waitFor(stands);
    assert.deepEqual((await front())!.acts, ["交换顺序", "取消先后顺序"]);
    await click(`${SCENE} [data-mt-scene=swap]`);
    await waitFor(`${FRONT}?.names[0] === '更新入场指引先完成' && !document.querySelector('${SCENE}[aria-busy]')`);
    assert.equal(await theirs(), 1);
    await waitFor(stands);
    await click(`${SCENE} [data-mt-scene=unset]`);
    await waitFor(`${FRONT}?.acts[1] === '不设先后顺序'`);
    assert.deepEqual(await f.kinds(), ["contention open"]);
    await shut();
    await waitFor(`${away} && document.querySelectorAll('${FACE} [data-stop=next]').length === 1`);
  });

  await t.test("the other goes first: this one is behind it, waits for nobody meanwhile, and is still behind after a reload", async () => {
    await waitFor(`${NOW} === '把入口改到东门' && !document.querySelector('[data-calm]')`);
    await click(LINK); await waitFor(stands);
    // From a name the keyboard goes on to the button, which says what it does; what was pressed gone, it is back at the name.
    await enter();
    assert.equal(await evaluate("document.activeElement.textContent"), "先完成「更新入场指引」");
    await enter(); await enter(); await enter(true);
    await waitFor(`${FRONT}?.names[0] === '更新入场指引先完成'`);
    assert.equal(await evaluate("document.activeElement.matches('.mt-scene-name')"), true);
    await waitFor(`${away} && document.querySelector('${LINK}')?.textContent === '先完成「更新入场指引」'`);
    await waitFor("document.querySelector('.mt-threads').checkVisibility()");
    assert.equal(await evaluate(KEPT_IN), true, "back on the page they are drawn together as before");
    assert.equal(await theirs(), 1);
    assert.deepEqual(await said(`${FACE} [data-stop=ahead] .mt-row`), ["完成后提醒报名页加场次"]);
    assert.deepEqual(await said(`${FACE} [data-stop=now] .mt-after li`), [], "what comes after it is said once, where the two are drawn together");
    await shot("link-4-ordered");
    await f.reloadPage();
    await waitFor(`${NOW} === '把入口改到东门' && document.querySelector('${LINK}')?.textContent === '先完成「更新入场指引」'`);
    assert.equal(await theirs(), 1);
    await show("all");
    await waitFor(`document.querySelector('[data-mt-item="${signup}"] .mt-link[data-at=later]')?.textContent === '先完成「更新入场指引」'`);
    assert.deepEqual(await said(`[data-mt-item="${signup}"] .mt-item-name small`), [""], "what it waits for is said once");
    // One thing in it would open at once; with another matter to tell of, what is in it shows.
    await click(`[data-mt-open="${signup}"]`);
    await waitFor(`!!document.querySelector('[data-mt-item="${signup}"] [data-mt-unlink]')`);
    assert.deepEqual(await said(`[data-mt-item="${signup}"] .mt-inside [data-mt-link]`), ["等待「更新入场指引」完成先后顺序 · 由你设定"]);
    await shot("link-5-inside");
    await click(`[data-mt-item="${signup}"] .mt-inside [data-mt-link]`);
    await waitFor(`${FRONT}?.names[0] === '更新入场指引先完成'`);
    await shut(); await waitFor(away);
    // The project's panel has the same line; from there they come to the front of the page.
    await click("[data-bar-menu=projects]");
    await waitFor("[...document.querySelectorAll('.ml-path .mt-link')].some(one => one.checkVisibility())");
    await evaluate("[...document.querySelectorAll('.ml-path .mt-link')].find(one => one.checkVisibility()).click()");
    await waitFor(`${FRONT}?.names[0] === '更新入场指引先完成'`);
    await shut(); await waitFor(away);
  });

  await t.test("in a narrow window the words stand under the first one and nothing is wider than the page", async () => {
    await show("line");
    await f.setViewport(390, 844);
    await waitFor(`document.querySelector('${FACE} .mt-link[data-at=first]')?.checkVisibility() && !document.querySelector('${LINK}').checkVisibility()`);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await shot("link-6-narrow");
    await click(`${FACE} .mt-link[data-at=first]`);
    await waitFor(stands);
    assert.equal(await evaluate("document.querySelector('.mt-scene').scrollWidth <= innerWidth && [...document.querySelectorAll('.mt-scene button')].every(one => one.getBoundingClientRect().right <= innerWidth)"), true);
    await shot("link-7-narrow-front");
    await shut(); await waitFor(away);
    await f.setViewport(1280, 860);
  });

  await t.test("with nobody on the first any more the person is asked about it; done, the other comes up and says why", async () => {
    const { run_id, awaiting_input: [question] } = (await readWork(f, first)).rounds.at(-1)!;
    const answered = await post<{ error?: string }>(`assistant/works/${first}/answer`, { request_id: randomUUID(), run_id, pending_id: question!.pending_id, pending_revision: question!.pending_revision, answers: [{ question: 0, value: "门口" }] });
    assert.equal(answered.error, undefined, JSON.stringify(answered));
    await waitWork(f, first, view => view.work.state === "completed");
    await waitFor(`${NOW} === '更新入场指引' && !document.querySelector('[data-calm]')`);
    assert.deepEqual(await said(`${FACE} [data-stop=now] .mt-lead :is(b, span)`), ["确认是否完成", "「报名页加场次」正在等待「更新入场指引」完成。", "稍后处理"]);
    await waitFor(`!!document.querySelector('${FACE} [data-stop=now] .mt-thing')`);
    await shot("link-8-waited");
    await click(`${FACE} [data-stop=now] [data-mt-done="${guide}"]`);
    await waitFor(`${NOW} === '加上两个场次'`);
    assert.deepEqual(await said(`${FACE} [data-stop=now] .mt-lead :is(b, span)`), ["前置事项已完成", "「更新入场指引」已完成，可以继续处理。", "稍后处理"]);
    assert.equal(await evaluate(`!!document.querySelector('${FACE} .mt-link')`), false, "there is nothing left between them");
    await shot("link-9-turn");
  });
});

test("122-3 what a conversation worked from changes for another matter: the person is told, opens it beside the page, and once checked hears of it again only when it changes again", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot } = f, away = "document.querySelector('.mt-scene').hidden";
  const guide = await f.matter("改活动方案"), signup = await f.matter("报名页"), plan = await f.todo("活动方案"), draft = await f.todo("报名页草稿");
  await f.post("mainline/holds/bind", { subject: plan, target: { kind: "work_item", id: guide } });
  await f.talk(signup, "照方案改报名页", draft, "两个场次。", undefined, [{ material_id: "plan", kind: "object", title: "活动方案", explicit: true, object: { ...plan, title: "活动方案" },
    reference: { material: { subject: plan, pin: { mode: "current", read_revision: "0" } } } }]);
  const change = (notes: string) => f.talk(guide, notes, plan, notes);
  await f.open(0);
  await show("all");
  await waitFor(`!!document.querySelector('[data-mt-item="${signup}"]')`);
  await change("改成周日。");
  await waitFor(`!!document.querySelector('[data-mt-item="${signup}"] .mt-link')`);
  assert.deepEqual([await f.kinds(), await said(LINK)], [["affected open"], ["引用的「活动方案」已修改"]]);
  // Whichever of the two stands lower says what is so of itself.
  const { mainline: { groups: [group] } } = await f.post<{ mainline: { groups: { group_id: string }[] } }>("mainline/items/read", {}), place = (index: number) => f.post("mainline/items/move", { item_id: signup, group_id: group!.group_id, index });
  await place(0);
  await waitFor(`document.querySelector('[data-mt-item="${guide}"] .mt-link[data-at=later]')?.textContent === '引用「活动方案」的事项待核对'`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-mt-item="${signup}"] .mt-link')].map(one => one.textContent)`), ["引用的「活动方案」已修改"], "where there is no room at the end, it is under the first of the two");
  await shot("link-10-turned");
  await place(1);
  await waitFor(`!!document.querySelector('[data-mt-item="${signup}"] .mt-link[data-at=later]')`);
  await click(LINK); await waitFor(`!${away} && !document.querySelector('${SCENE}[data-calm]')`);
  assert.deepEqual(await evaluate(FRONT), { names: ["改活动方案今天 HH:MM 修改", "报名页今天 HH:MM 引用"], on: "报名页", about: ["「报名页」引用的内容已修改", "活动方案"],
    says: ["由对话「照方案改报名页」引用，用的是修改前的版本。", "请核对「报名页」是否需要跟着修改。"], acts: ["打开「活动方案」", "标为已核对"] });
  await waitFor("!document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length");
  await shot("link-10-affected");
  await click(`${SCENE} [data-mt-scene=thing]:not(.mt-scene-thing)`);
  await waitFor("document.querySelectorAll('[data-tab-pane]:not([hidden])').length === 2");
  assert.deepEqual([await evaluate(`document.querySelector('${SCENE}').checkVisibility()`), await f.kinds()], [true, ["affected open"]], "it opened beside the page, which stays as it was, and only the person says that they checked it");
  await shot("link-11-beside");
  await click(`${SCENE} [data-mt-scene=pass]`);
  await waitFor(`${away} && [...document.querySelectorAll('${FACE} .mt-link')].some(one => one.textContent.startsWith('已核对'))`);
  await change("改回周六。");
  await show("line"); await show("all");
  await waitFor(`[...document.querySelectorAll('${FACE} .mt-link')].some(one => one.textContent === '引用的「活动方案」已修改')`);
});

const OPENS = "东门 18:30 开放，请提前准备预约码。", ENTERS = "请于 18:00 从东门入场，迟到不补票。", REMINDS = "开放前 1 小时到场，具体时间待填。";
const SUGGEST_CHECK = `document.querySelector('${FACE} .mt-check')?.textContent.replace(/\\d{2}:\\d{2}/u, 'HH:MM')`, SUGGEST_AWAY = `document.querySelector('${SCENE}').hidden`;
const SUGGEST_STANDS = `!${SUGGEST_AWAY} && !document.querySelector('${SCENE}[data-calm]') && !document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length`;
const SUGGEST_READS = `[...document.querySelectorAll('${SCENE} .mt-scene-reads>div')].map(one => [one.querySelector('strong').textContent, one.querySelector('p').textContent, one.querySelector('b')?.textContent, one.hasAttribute('data-on')])`;
const SUGGEST_LEVEL = `(() => { const names = [...document.querySelectorAll('${SCENE} .mt-scene-word')], words = [...document.querySelectorAll('${SCENE} .mt-scene-reads strong')], middle = (node, line) => node.getBoundingClientRect().top + line / 2;
  return names.every((name, at) => Math.abs(middle(name, 37.8) - middle(words[at], 30.8)) < 2); })()`;

test("122-3 the person has their matters checked: what two of them say differently is drawn between them, held side by side, and settled or gone once one is changed", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, shot, post, behavior } = f, front = () => evaluate<{ names: string[]; on: string; about: string[]; says: string[]; acts: string[] } | null>(FRONT);
  const write = (thing: MatterThing, notes: string) => post(`${pluginRouteBase(TODO_PLUGIN_ID).replace(/^\/api\//u, "")}/items/${thing.id}`, { notes });
  const matter = async (name: string, title: string, notes: string) => { const id = await f.matter(name), thing = await f.todo(title); await write(thing, notes); await post("mainline/holds/bind", { subject: thing, target: { kind: "work_item", id } }); return { id, thing }; };
  const guide = await matter("更新入场指引", "周六入场指引", OPENS), signup = await matter("报名页加场次", "报名页", ENTERS), remind = await matter("发送到场提醒", "提醒的备注", REMINDS);
  const finds = (answer: (ref: (title: string) => string) => object[], held?: Promise<void>) => { behavior.held = held; behavior.script!.push(body => {
    const text = JSON.stringify(body.messages), ref = (title: string) => new RegExp(`\\\\*"thing\\\\*":\\\\*"([\\d.]+)\\\\*",\\\\*"title\\\\*":\\\\*"${title}`, "u").exec(text)?.[1] ?? "none";
    return { text: JSON.stringify({ relations: answer(ref) }) };
  }); };
  const differ = (ref: (title: string) => string) => ({ kind: "affected", words: "开放时间不一致", a: { thing: ref("周六入场指引"), quote: OPENS, mark: "18:30 开放" }, b: { thing: ref("报名页"), quote: ENTERS, mark: "18:00" } });
  const relations = async () => (await post<RelationsFindResult>("mainline/relations/find", {})).relations;
  const check = async () => { const before = await evaluate(SUGGEST_CHECK); await waitFor(`(document.querySelector('${FACE} [data-mt-check][data-do=check]')?.click(), ${SUGGEST_CHECK} !== ${JSON.stringify(before)})`); };
  await f.open(0);

  await t.test("nothing is read before the person asks, and stopped, nothing is kept", async () => {
    await waitFor(`${SUGGEST_CHECK} === '检查事项关联助理将阅读 3 件事项的资料'`);
    assert.equal(f.model!.requests.length, 0);
    let release!: () => void; finds(ref => [differ(ref)], new Promise<void>(done => { release = done; }));
    await check();
    await waitFor(`${SUGGEST_CHECK} === '助理正在对比 3 件事项的内容停止'`);
    await shot("suggest-1-comparing");
    await evaluate(`document.querySelector('${FACE} [data-mt-check]').focus()`);
    await click(`${FACE} [data-mt-check][data-do=stop]`);
    await waitFor(`${SUGGEST_CHECK} === '检查事项关联助理将阅读 3 件事项的资料'`);
    assert.equal(await evaluate("document.activeElement.matches('[data-mt-check][data-do=check]')"), true, "the keyboard is at the button that stands there now");
    release(); behavior.held = undefined; behavior.script!.length = 0;
    assert.deepEqual(await relations(), []);
  });

  await t.test("while it reads, the page says which one it is at, and the threads go down to that one", async () => {
    await evaluate(`(() => { const real = window.fetch; window.__check = { real }; window.fetch = (input, init) => { if (!String(input?.url ?? input).endsWith('/relations/check')) return real.call(window, input, init);
      return Promise.resolve(new Response(new ReadableStream({ start(line) { window.__check.say = value => line.enqueue(new TextEncoder().encode(JSON.stringify(value) + '\\n')); window.__check.end = () => line.close(); } }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })); }; })()`);
    await check();
    await waitFor(`${SUGGEST_CHECK} === '助理正在准备阅读停止' && !!window.__check.say`);
    for (const [index, { id }] of [guide, signup, remind].entries()) {
      await evaluate(`window.__check.say(${JSON.stringify({ type: "progress", stage: id, progress: (index + 1) / 4 })})`);
      await waitFor(`${SUGGEST_CHECK} === '助理正在阅读第 ${index + 1} 件，共 3 件：${["更新入场指引", "报名页加场次", "发送到场提醒"][index]}停止' && document.querySelector('[data-mt-read]')?.dataset.mtMatter === '${id}'`);
    }
    await waitFor(`(() => { const threads = document.querySelector('.mt-threads [data-side="2"]').getBoundingClientRect(), row = document.querySelector('[data-mt-read] .mt-row').getBoundingClientRect(); return threads.height > 40 && Math.abs(threads.bottom - row.top - row.height / 2) < 12; })()`);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("suggest-0-reading");
    await evaluate(`(window.__check.say(${JSON.stringify({ type: "result", result: { checked: 3, compared: true, found: 0, unread: [{ item_id: remind.id, title: "发送到场提醒" }] } })}), window.__check.end(), window.fetch = window.__check.real, true)`);
    await waitFor(`${SUGGEST_CHECK} === '今天 HH:MM 检查了 3 件事项，「发送到场提醒」的资料未能读取重新检查' && !document.querySelector('[data-mt-read]')`);
  });

  await t.test("what it found is said at the end of the later row, as the assistant's, and by the check", async () => {
    finds(ref => [differ(ref)]);
    await check();
    await waitFor(`${SUGGEST_CHECK} === '今天 HH:MM 检查了 3 件事项，发现 1 条关联重新检查'`);
    assert.deepEqual(await said(LINK), ["开放时间不一致"]);
    assert.equal(await evaluate(`document.querySelector('${LINK}').getAttribute('aria-label')`), "助理提出：开放时间不一致");
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("suggest-2-line");
    await f.show("all");
    await waitFor(`!!document.querySelector('[data-mt-item="${signup.id}"] .mt-link[data-at=later]')`);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("suggest-3-all");
    await f.show("line");
    await waitFor(`!!document.querySelector('${LINK}')`);
  });

  await t.test("pressed, what each says stands across from its name; looked at in turn, each opens its own", async () => {
    await click(LINK); await waitFor(SUGGEST_STANDS);
    assert.deepEqual(await front(), { names: ["更新入场指引「周六入场指引」", "报名页加场次「报名页」"], on: "更新入场指引", about: ["助理对比两处内容后提出：开放时间不一致"], says: ["修改其中一处后，这条提示自动撤下。"], acts: ["打开「周六入场指引」", "标为已核对"] });
    assert.deepEqual(await evaluate(SUGGEST_READS), [["18:30 开放", OPENS, "18:30 开放", true], ["18:00", ENTERS, "18:00", false]]);
    assert.deepEqual(await evaluate(`[${KEPT_IN}, ${SUGGEST_LEVEL}]`), [true, true]);
    await shot("suggest-4-front");
    await click(`${SCENE} .mt-scene-name:nth-of-type(2)`);
    await waitFor(`${FRONT}.acts[0] === '打开「报名页」'`);
    assert.deepEqual((await evaluate<unknown[][]>(SUGGEST_READS)).map(one => one[3]), [false, true]);
    for (const [width, name] of [[1024, "suggest-5-1024"], [390, "suggest-6-390"]] as const) { await f.setViewport(width, 860); await waitFor(SUGGEST_STANDS); assert.equal(await evaluate(KEPT_IN), true, String(width)); await shot(name); }
    await f.setViewport(1280, 860); await waitFor(SUGGEST_STANDS);
  });

  await t.test("marked as checked, it says for how long, can be taken back there and on the page, and the check does not find it anew", async () => {
    const { relation_id } = (await relations())[0]!;
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`${FRONT}?.says[0] === '这两处内容不变，就不再提示。'`);
    assert.deepEqual([await said(`${SCENE} .mt-scene-title`), (await front())!.acts], [["已核对"], ["撤销"]]);
    await shot("suggest-7-checked");
    await waitFor(`!document.querySelector('${SCENE}[data-calm]')`);
    await click(`${SCENE} [data-mt-scene=unset]`);
    await waitFor(`${FRONT}?.acts[1] === '标为已核对' && !document.querySelector('${SCENE}[data-calm]')`);
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`${SUGGEST_AWAY} && document.querySelector('${LINK}')?.textContent === '已核对撤销'`);
    assert.equal(await evaluate(SUGGEST_CHECK), "今天 HH:MM 检查了 3 件事项重新检查");
    finds(ref => [differ(ref)]);
    await check();
    await waitFor(`${SUGGEST_CHECK} === '今天 HH:MM 检查了 3 件事项，没有发现新的关联重新检查' && !document.querySelector('${LINK}')`);
    await post("mainline/relations/undo", { relation_id });
    await waitFor(`document.querySelector('${LINK}')?.textContent === '开放时间不一致'`);
  });

  await t.test("changed on one side, it goes by itself, also from the front", async () => {
    await click(LINK); await waitFor(SUGGEST_STANDS);
    await write(guide.thing, OPENS.replace("18:30", "18:00"));
    await waitFor(`${SUGGEST_AWAY} && !document.querySelector('${LINK}')`);
    assert.deepEqual(await relations(), []);
  });

  await t.test("one has to wait for the other: put first, it is an order like any other, and the other one steps back", async () => {
    finds(ref => [{ kind: "order", words: "到场时间取决于开放时间", a: { thing: ref("周六入场指引"), quote: OPENS.replace("18:30", "18:00"), mark: "18:00 开放" }, b: { thing: ref("提醒的备注"), quote: REMINDS, mark: "具体时间待填" } }]);
    await check();
    await waitFor(`document.querySelector('${LINK}')?.textContent === '到场时间取决于开放时间'`);
    await click(LINK); await waitFor(SUGGEST_STANDS);
    assert.deepEqual((await front())!.acts, ["先完成「更新入场指引」", "不设先后顺序"]);
    assert.deepEqual(await evaluate(`[${KEPT_IN}, ${SUGGEST_LEVEL}]`), [true, true]);
    await shot("suggest-8-order");
    await click(`${SCENE} [data-mt-scene=choose]`);
    await waitFor(`${FRONT}?.names[0] === '更新入场指引先完成' && !document.querySelector('${SCENE}[aria-busy]')`);
    assert.deepEqual([await said(`${SCENE} .mt-scene-title`), (await front())!.says, await said(`${SCENE} .mt-scene-reads`)], [["已设先后顺序"], ["「更新入场指引」标为完成后，提醒你处理「发送到场提醒」。"], []]);
    await shot("suggest-9-ordered");
    await waitFor(`${SUGGEST_AWAY} && document.querySelector('${LINK}')?.textContent === '先完成「更新入场指引」'`);
    assert.deepEqual((await relations()).map(({ kind, state, b }) => [kind, state, b.item_id]), [["order", "linked", remind.id]]);
  });
});

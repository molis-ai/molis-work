import assert from "node:assert/strict";
import test from "node:test";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { FACE, FRONT, KEPT_IN, LINK, type MatterThing, openedMatters, SCENE } from "./fixtures/matters-page.js";

/**
 * What an assistant reads in the person's matters and says of two of them (122-3 ⑥), on their page: run by the real Host with a scripted model. The
 * person asks for the check; what it finds is drawn between the two rows, and pressed, what each of them says stands across from its name.
 */
const OPENS = "东门 18:30 开放，请提前准备预约码。", ENTERS = "请于 18:00 从东门入场，迟到不补票。", REMINDS = "开放前 1 小时到场，具体时间待填。";
const CHECK = `document.querySelector('${FACE} .mt-check')?.textContent.replace(/\\d{2}:\\d{2}/u, 'HH:MM')`, AWAY = `document.querySelector('${SCENE}').hidden`;
const STANDS = `!${AWAY} && !document.querySelector('${SCENE}[data-calm]') && !document.querySelector('.system-work-surface[data-system-owner=matters]').getAnimations({ subtree: true }).length`;
const READS = `[...document.querySelectorAll('${SCENE} .mt-scene-reads>div')].map(one => [one.querySelector('strong').textContent, one.querySelector('p').textContent, one.querySelector('b')?.textContent, one.hasAttribute('data-on')])`;
/** Each name stands on one line with the words across from it. */
const LEVEL = `(() => { const names = [...document.querySelectorAll('${SCENE} .mt-scene-word')], words = [...document.querySelectorAll('${SCENE} .mt-scene-reads strong')], middle = (node, line) => node.getBoundingClientRect().top + line / 2;
  return names.every((name, at) => Math.abs(middle(name, 37.8) - middle(words[at], 30.8)) < 2); })()`;

test("122-3 the person has their matters checked: what two of them say differently is drawn between them, held side by side, and settled or gone once one is changed", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, shot, post, behavior } = f, front = () => evaluate<{ names: string[]; on: string; about: string[]; says: string[]; acts: string[] } | null>(FRONT);
  const write = (thing: MatterThing, notes: string) => post(`${pluginRouteBase(TODO_PLUGIN_ID).replace(/^\/api\//u, "")}/items/${thing.id}`, { notes });
  const matter = async (name: string, title: string, notes: string) => { const id = await f.matter(name), thing = await f.todo(title); await write(thing, notes); await post("mainline/holds/bind", { subject: thing, target: { kind: "work_item", id } }); return { id, thing }; };
  const guide = await matter("更新入场指引", "周六入场指引", OPENS), signup = await matter("报名页加场次", "报名页", ENTERS), remind = await matter("发送到场提醒", "提醒的备注", REMINDS);
  /** The next model call is the check's: it answers with these, by the ref it was given for each thing. */
  const finds = (answer: (ref: (title: string) => string) => object[], held?: Promise<void>) => { behavior.held = held; behavior.script!.push(body => {
    const text = JSON.stringify(body.messages), ref = (title: string) => new RegExp(`\\\\*"thing\\\\*":\\\\*"([\\d.]+)\\\\*",\\\\*"title\\\\*":\\\\*"${title}`, "u").exec(text)?.[1] ?? "none";
    return { text: JSON.stringify({ relations: answer(ref) }) };
  }); };
  const differ = (ref: (title: string) => string) => ({ kind: "affected", words: "开放时间不一致", a: { thing: ref("周六入场指引"), quote: OPENS, mark: "18:30 开放" }, b: { thing: ref("报名页"), quote: ENTERS, mark: "18:00" } });
  const relations = async () => (await post<RelationsFindResult>("mainline/relations/find", {})).relations;
  /** A press right after the last one ended is not taken: it was on its way to the button that stood there. */
  const check = async () => { const before = await evaluate(CHECK); await waitFor(`(document.querySelector('${FACE} [data-mt-check][data-do=check]')?.click(), ${CHECK} !== ${JSON.stringify(before)})`); };
  await f.open(0);

  await t.test("nothing is read before the person asks, and stopped, nothing is kept", async () => {
    await waitFor(`${CHECK} === '检查事项关联助理将阅读 3 件事项的资料'`); // the page may open before the last thing given to a matter has reached the window
    assert.equal(f.model!.requests.length, 0);
    let release!: () => void; finds(ref => [differ(ref)], new Promise<void>(done => { release = done; }));
    await check();
    await waitFor(`${CHECK} === '助理正在对比 3 件事项的内容停止'`);
    await shot("suggest-1-comparing");
    await evaluate(`document.querySelector('${FACE} [data-mt-check]').focus()`);
    await click(`${FACE} [data-mt-check][data-do=stop]`);
    await waitFor(`${CHECK} === '检查事项关联助理将阅读 3 件事项的资料'`);
    assert.equal(await evaluate("document.activeElement.matches('[data-mt-check][data-do=check]')"), true, "the keyboard is at the button that stands there now");
    release(); behavior.held = undefined; behavior.script!.length = 0;
    assert.deepEqual(await relations(), []);
  });

  await t.test("while it reads, the page says which one it is at, and the threads go down to that one", async () => {
    await evaluate(`(() => { const real = window.fetch; window.__check = { real }; window.fetch = (input, init) => { if (!String(input?.url ?? input).endsWith('/relations/check')) return real.call(window, input, init);
      return Promise.resolve(new Response(new ReadableStream({ start(line) { window.__check.say = value => line.enqueue(new TextEncoder().encode(JSON.stringify(value) + '\\n')); window.__check.end = () => line.close(); } }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } })); }; })()`);
    await check();
    await waitFor(`${CHECK} === '助理正在准备阅读停止' && !!window.__check.say`);
    for (const [index, { id }] of [guide, signup, remind].entries()) {
      await evaluate(`window.__check.say(${JSON.stringify({ type: "progress", stage: id, progress: (index + 1) / 4 })})`);
      await waitFor(`${CHECK} === '助理正在阅读第 ${index + 1} 件，共 3 件：${["更新入场指引", "报名页加场次", "发送到场提醒"][index]}停止' && document.querySelector('[data-mt-read]')?.dataset.mtMatter === '${id}'`);
    }
    // They end at the row that is read, inside the column.
    await waitFor(`(() => { const threads = document.querySelector('.mt-threads [data-side="2"]').getBoundingClientRect(), row = document.querySelector('[data-mt-read] .mt-row').getBoundingClientRect(); return threads.height > 40 && Math.abs(threads.bottom - row.top - row.height / 2) < 12; })()`);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("suggest-0-reading");
    await evaluate(`(window.__check.say(${JSON.stringify({ type: "result", result: { checked: 3, compared: true, found: 0, unread: [{ item_id: remind.id, title: "发送到场提醒" }] } })}), window.__check.end(), window.fetch = window.__check.real, true)`);
    await waitFor(`${CHECK} === '今天 HH:MM 检查了 3 件事项，「发送到场提醒」的资料未能读取重新检查' && !document.querySelector('[data-mt-read]')`);
  });

  await t.test("what it found is said at the end of the later row, as the assistant's, and by the check", async () => {
    finds(ref => [differ(ref)]);
    await check();
    await waitFor(`${CHECK} === '今天 HH:MM 检查了 3 件事项，发现 1 条关联重新检查'`);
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
    await click(LINK); await waitFor(STANDS);
    assert.deepEqual(await front(), { names: ["更新入场指引「周六入场指引」", "报名页加场次「报名页」"], on: "更新入场指引", about: ["助理对比两处内容后提出：开放时间不一致"], says: ["修改其中一处后，这条提示自动撤下。"], acts: ["打开「周六入场指引」", "标为已核对"] });
    assert.deepEqual(await evaluate(READS), [["18:30 开放", OPENS, "18:30 开放", true], ["18:00", ENTERS, "18:00", false]]);
    assert.deepEqual(await evaluate(`[${KEPT_IN}, ${LEVEL}]`), [true, true]);
    await shot("suggest-4-front");
    await click(`${SCENE} .mt-scene-name:nth-of-type(2)`);
    await waitFor(`${FRONT}.acts[0] === '打开「报名页」'`);
    assert.deepEqual((await evaluate<unknown[][]>(READS)).map(one => one[3]), [false, true]);
    for (const [width, name] of [[1024, "suggest-5-1024"], [390, "suggest-6-390"]] as const) { await f.setViewport(width, 860); await waitFor(STANDS); assert.equal(await evaluate(KEPT_IN), true, String(width)); await shot(name); }
    await f.setViewport(1280, 860); await waitFor(STANDS);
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
    await waitFor(`${AWAY} && document.querySelector('${LINK}')?.textContent === '已核对撤销'`);
    assert.equal(await evaluate(CHECK), "今天 HH:MM 检查了 3 件事项重新检查");
    finds(ref => [differ(ref)]);
    await check();
    await waitFor(`${CHECK} === '今天 HH:MM 检查了 3 件事项，没有发现新的关联重新检查' && !document.querySelector('${LINK}')`);
    await post("mainline/relations/undo", { relation_id });
    await waitFor(`document.querySelector('${LINK}')?.textContent === '开放时间不一致'`);
  });

  await t.test("changed on one side, it goes by itself, also from the front", async () => {
    await click(LINK); await waitFor(STANDS);
    await write(guide.thing, OPENS.replace("18:30", "18:00"));
    await waitFor(`${AWAY} && !document.querySelector('${LINK}')`);
    assert.deepEqual(await relations(), []);
  });

  await t.test("one has to wait for the other: put first, it is an order like any other, and the other one steps back", async () => {
    finds(ref => [{ kind: "order", words: "到场时间取决于开放时间", a: { thing: ref("周六入场指引"), quote: OPENS.replace("18:30", "18:00"), mark: "18:00 开放" }, b: { thing: ref("提醒的备注"), quote: REMINDS, mark: "具体时间待填" } }]);
    await check();
    await waitFor(`document.querySelector('${LINK}')?.textContent === '到场时间取决于开放时间'`);
    await click(LINK); await waitFor(STANDS);
    assert.deepEqual((await front())!.acts, ["先完成「更新入场指引」", "不设先后顺序"]);
    assert.deepEqual(await evaluate(`[${KEPT_IN}, ${LEVEL}]`), [true, true]);
    await shot("suggest-8-order");
    await click(`${SCENE} [data-mt-scene=choose]`);
    await waitFor(`${FRONT}?.names[0] === '更新入场指引先完成' && !document.querySelector('${SCENE}[aria-busy]')`);
    assert.deepEqual([await said(`${SCENE} .mt-scene-title`), (await front())!.says, await said(`${SCENE} .mt-scene-reads`)], [["已设先后顺序"], ["「更新入场指引」标为完成后，提醒你处理「发送到场提醒」。"], []]);
    await shot("suggest-9-ordered");
    await waitFor(`${AWAY} && document.querySelector('${LINK}')?.textContent === '先完成「更新入场指引」'`);
    assert.deepEqual((await relations()).map(({ kind, state, b }) => [kind, state, b.item_id]), [["order", "linked", remind.id]]);
  });
});

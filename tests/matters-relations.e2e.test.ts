import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { readWork, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import type { IssueModelBehavior } from "./fixtures/issue-model.js";
import { foldConversation } from "./fixtures/workbench-bar.js";

/**
 * How matters bear on each other, on their page (122-3, specs/work-mainline/contract-design.md §11), run by the real Host with a scripted model: conversations,
 * each in a matter of its own, change to-dos. The page draws the two together; pressed, both come to the front with what the person can do about it.
 */
const FACE = ".mt-face", NOW = `document.querySelector('${FACE} [data-stop=now] .mt-title')?.textContent`, LINK = `${FACE} .mt-link[data-at=later]`, SCENE = ".mt-scene";
type Thing = { kind: string; id: string };

async function opened(t: TestContext) {
  const behavior: IssueModelBehavior = { script: [] }, page = await sendBrowser(t, true, ["todo"], behavior);
  if (!page) return null;
  const { evaluate, waitFor, click, navigate, command, sessionId, projectId } = page;
  const post = <T>(path: string, body: object) => evaluate<T>(`fetch("/projects/${projectId}/api/${path}", { method: "POST", headers: molisWorkControlHeaders(), body: ${JSON.stringify(JSON.stringify(body))} }).then(answer => answer.json())`);
  await page.setViewport(1280, 860);
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + projectId + "/" }, sessionId));
  return {
    ...page, post,
    shot: async (name: string) => {
      if (!process.env.MATTERS_SHOTS) return;
      await mkdir(process.env.MATTERS_SHOTS, { recursive: true });
      await writeFile(join(process.env.MATTERS_SHOTS, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
    },
    kinds: async () => (await post<RelationsFindResult>("mainline/relations/find", {})).relations.map(({ kind, state }) => `${kind} ${state}`),
    said: (selector: string) => evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(one => one.textContent.trim())`),
    matter: async (name: string) => (await post<{ item: { item_id: string } }>("mainline/items/create", { name })).item.item_id,
    /** A to-do that is no matter of its own. */
    todo: async (name: string): Promise<Thing> => {
      const { item } = await post<{ item: { source: Thing; item_id: string } }>("mainline/items/create", { create_as: { kind: "todo_item", name }, request_id: name });
      await post("mainline/items/remove", { item_id: item.item_id });
      return item.source;
    },
    /** A conversation of the matter changes a to-do, then asks; with no question it ends there. */
    talk: async (item: string, words: string, thing: Thing, notes: string, ask?: string, materials: object[] = []) => {
      behavior.script!.push({ name: "change-capability", input: { capability_id: "todo.items.update", provider_id: TODO_PLUGIN_ID, input: { id: thing.id, notes } } },
        ask === undefined ? { text: "改好了。" } : { name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: ask }] } });
      const sent = await post<AssistantSendResult & { error?: string }>("assistant/send", { text: words, request_id: randomUUID(), scope: projectId, work_item_id: item, ...(materials.length ? { materials } : {}) });
      assert.equal(sent.error, undefined, JSON.stringify(sent));
      const { work_id } = sent.work, { reviews: [review] } = await waitWork(page, work_id, view => view.reviews.length > 0);
      const decided = await post<{ error?: string }>(`assistant/works/${work_id}/reviews/${review!.review_id}`, { decision: "approve", version: review!.version });
      assert.equal(decided.error, undefined, JSON.stringify(decided));
      await waitWork(page, work_id, view => view.work.state === (ask === undefined ? "completed" : "waiting-input"));
      return work_id;
    },
    /** The two faces. A notice of what waits may lie over the top of the page for a moment. */
    show: (which: "all" | "line") => evaluate(`document.querySelector('[data-mt-face=${which}]').click()`),
    /** Opens the page once that many things that wait have reached the window. */
    open: async (waiting: number) => {
      await waitFor(`molisWorkAttention.read()?.line?.table.tasks.filter(task => task.waiting).length === ${waiting}`);
      await foldConversation(page);
      await click("[data-bar-menu=projects]");
      await click("[data-mainline-all]");
      await waitFor(`!!document.querySelector('${FACE}')`);
    },
  };
}

/** What is at the front: the names from the top with what is said under each, what it is about, what the one looked at says, and what can be done. */
const FRONT = `(() => { const scene = document.querySelector('.mt-scene'), text = selector => [...scene.querySelectorAll(selector)].map(one => one.textContent.replace(/\\d{2}:\\d{2}/gu, 'HH:MM'));
  return scene.hidden ? null : { names: text('.mt-scene-name'), on: scene.querySelector('.mt-scene-name[aria-pressed=true]').getAttribute('aria-label').split(' · ')[0], about: text('.mt-scene-side>p,.mt-scene-thing'), says: text('.mt-scene-says>[data-on] p'), acts: text('.mt-scene-acts button') }; })()`;
/** Nothing of it leaves the column the matters have, and no row between the two has a thread or the words over what it says. */
const KEPT_IN = `(() => { const face = document.querySelector('.mt-face'), its = face.getBoundingClientRect(), pad = parseFloat(getComputedStyle(face).paddingRight), left = its.left + pad - 1, right = its.right - pad + 1;
  const parts = [...document.querySelectorAll('.mt-link,.mt-threads path,.mt-scene:not([hidden]) *')].filter(one => one.checkVisibility()).map(one => one.getBoundingClientRect()).filter(one => one.width);
  return parts.length > 2 && parts.every(one => one.left >= left && one.right <= right); })()`;

test("122-3 two matters change one thing: drawn together, put in order side by side, still so after a reload, and the later one comes up when the first is done", { timeout: 240_000 }, async t => {
  const f = await opened(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot, post } = f;
  const guide = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次"), thing = await f.todo("周六入场指引");
  const first = await f.talk(guide, "把入口改到东门", thing, "从东门入场。", "引路牌放哪边？");
  await f.talk(signup, "加上两个场次", thing, "从东门入场，18:30 开放。", "场次叫什么？");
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
    await evaluate("(() => { const real = window.fetch.bind(window); window.__finds = 0; window.fetch = (input, init) => { const url = String(input?.url ?? input); if (url.endsWith('/relations/find')) window.__finds += 1; return real(input, init); }; })()");
    await new Promise(done => setTimeout(done, 2_000));
    const once = await evaluate<number>("window.__finds");
    await new Promise(done => setTimeout(done, 3_000));
    assert.equal(await evaluate("window.__finds"), once);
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
    const { subject } = await evaluate<{ subject: Thing }>(`({ subject: molisWorkAttention.read().line.table.tasks.filter(task => task.waiting).map(task => task.subject).at(0) })`);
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
  const f = await opened(t);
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

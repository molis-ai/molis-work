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
 * How matters bear on each other, on their page (122-3, docs/design/whole-product `rel-*`), run by the real Host with a scripted model: conversations,
 * each in a matter of its own, change to-dos, and the page says what that means for the person, once, with what they can do about it.
 */
const FACE = ".mt-face", NOW = `document.querySelector('${FACE} [data-stop=now] .mt-title')?.textContent`, REL = `${FACE} .mt-rel`;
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

test("122-3 two matters change one thing: said once under the later one, put in order, still so after a reload, and the later one comes up when the first is done", { timeout: 240_000 }, async t => {
  const f = await opened(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot, post } = f;
  const guide = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次"), thing = await f.todo("周六入场指引");
  const first = await f.talk(guide, "把入口改到东门", thing, "从东门入场。", "引路牌放哪边？");
  await f.talk(signup, "加上两个场次", thing, "从东门入场，18:30 开放。", "场次叫什么？");
  assert.deepEqual(await f.kinds(), ["contention open"]);
  await f.open(2);
  const theirs = () => evaluate<number>(`document.querySelectorAll('${FACE} [data-stop=now], ${FACE} [data-stop=next], ${FACE} [data-stop=far]').length`);

  await t.test("it is said once, under the matter whose conversation came later, with what it rests on in place", async () => {
    await waitFor(`${NOW} === '把入口改到东门' && !!document.querySelector('${FACE} [data-stop=next] .mt-rel')`);
    assert.deepEqual(await said(`${REL} .mt-rel-words > span`), ["「报名页加场次」和「更新入场指引」都在改《周六入场指引》。"]);
    assert.deepEqual(await said(`${REL} .mt-rel-acts button`), ["让它先", "让这件先", "不用"]);
    await shot("rel-1-line");
    await click(`${REL} [data-mt-why]`);
    await waitFor(`!!document.querySelector('${REL} dl')`);
    assert.deepEqual(await said(`${REL} dd`), ["「更新入场指引」的对话改了它", "「报名页加场次」的对话改了它"]);
    assert.equal(await evaluate("document.activeElement.matches('[data-mt-why][aria-expanded=true]')"), true, "the keyboard stays on what was pressed");
    await show("all");
    await waitFor(`!!document.querySelector('[data-mt-item="${signup}"] .mt-rel')`);
    assert.deepEqual(await said(`${REL} .mt-rel-words > span`), ["和「更新入场指引」都在改《周六入场指引》。"], "the row above names the matter already");
    await shot("rel-2-all");
    await show("line");
  });

  await t.test("not wanted, it goes and can be taken back", async () => {
    await click(`${REL} [data-mt-no]`);
    await waitFor(`!document.querySelector('${REL}')`);
    assert.deepEqual(await f.kinds(), ["related open"]);
    await evaluate("[...document.querySelectorAll('button')].filter(one => one.textContent.trim() === '撤销' && one.checkVisibility()).at(-1).click()");
    await waitFor(`!!document.querySelector('${REL} [data-mt-order]')`);
  });

  await t.test("this one first, then neither: the order is taken away where it was said, and it is not asked again", async () => {
    const [{ relation_id }] = (await post<RelationsFindResult>("mainline/relations/find", {})).relations as [RelationsFindResult["relations"][number]];
    await click(`${REL} [data-mt-order][data-mt-before="${signup}"]`);
    await waitFor(`!!document.querySelector('${REL} [data-mt-unlink]')`);
    assert.deepEqual(await said(`${REL} .mt-rel-words`), ["先做「报名页加场次」，「更新入场指引」等它做完再轮到。"]);
    // What has just come up takes no press for a moment.
    await waitFor(`${NOW} === '加上两个场次' && !document.querySelector('[data-calm]')`);
    assert.equal(await theirs(), 1, "the other one stands aside, though it had been before the person");
    await click(`${REL} [data-mt-unlink]`);
    await waitFor(`!document.querySelector('${REL}') && document.querySelectorAll('${FACE} [data-stop=next]').length === 1`);
    assert.deepEqual(await f.kinds(), ["related open"]);
    // Taken back from somewhere else, it is asked again on the page that is open.
    await post("mainline/relations/undo", { relation_id });
    await waitFor(`!!document.querySelector('${REL} [data-mt-order]')`);
  });

  await t.test("the other goes first: this one stands aside where it was said, waits for nobody meanwhile, and is still behind after a reload", async () => {
    assert.equal(await theirs(), 2);
    await click(`${REL} [data-mt-order][data-mt-before="${guide}"]`);
    await waitFor(`!!document.querySelector('${FACE} [data-stop=kept] [data-mt-unlink]')`);
    assert.deepEqual(await said(`${FACE} [data-stop=kept] .mt-rel-words`), ["「报名页加场次」排到「更新入场指引」后面了，它做完就来找你。"]);
    assert.equal(await theirs(), 1);
    assert.deepEqual(await said(`${FACE} [data-stop=ahead] .mt-row`), ["前一件做完后报名页加场次在等「更新入场指引」，点击立即处理"]);
    assert.ok((await said(`${FACE} [data-stop=now] .mt-after li`)).includes("「报名页加场次」等这件事做完就轮到"));
    await shot("rel-3-kept");
    await f.reloadPage();
    await waitFor(`${NOW} === '把入口改到东门' && !!document.querySelector('${FACE} [data-stop=ahead]')`);
    assert.equal(await theirs(), 1);
    assert.equal(await evaluate(`!!document.querySelector('${REL}')`), false, "what was answered was seen");
    await show("all");
    await waitFor(`document.querySelector('[data-mt-item="${signup}"] .mt-item-name small')?.textContent === '在等「更新入场指引」'`);
    // One thing in it would open at once; with another matter to tell of, what is in it shows.
    await click(`[data-mt-open="${signup}"]`);
    await waitFor(`!!document.querySelector('[data-mt-item="${signup}"] [data-mt-unlink]')`);
    assert.deepEqual(await said(`[data-mt-item="${signup}"] [data-mt-other]`), ["在等「更新入场指引」先后 · 你排的"]);
    await shot("rel-4-inside");
  });

  await t.test("with nobody on the first any more the person is asked about it; done, the other comes up and says why", async () => {
    const { run_id, awaiting_input: [question] } = (await readWork(f, first)).rounds.at(-1)!;
    const answered = await post<{ error?: string }>(`assistant/works/${first}/answer`, { request_id: randomUUID(), run_id, pending_id: question!.pending_id, pending_revision: question!.pending_revision, answers: [{ question: 0, value: "门口" }] });
    assert.equal(answered.error, undefined, JSON.stringify(answered));
    await waitWork(f, first, view => view.work.state === "completed");
    await show("line");
    await waitFor(`${NOW} === '更新入场指引' && !document.querySelector('[data-calm]')`);
    assert.deepEqual(await said(`${FACE} [data-stop=now] .mt-lead :is(b, span)`), ["有事在等它", "「报名页加场次」要等这件事做完。", "稍后处理"]);
    await waitFor(`!!document.querySelector('${FACE} [data-stop=now] .mt-thing')`);
    await shot("rel-5-waited");
    await click(`${FACE} [data-stop=now] [data-mt-done="${guide}"]`);
    await waitFor(`${NOW} === '加上两个场次'`);
    assert.deepEqual(await said(`${FACE} [data-stop=now] .mt-lead b`), ["轮到它了"]);
    assert.match((await said(`${FACE} [data-stop=now] .mt-lead span`))[0]!, /^「更新入场指引」做完了。/u);
    await shot("rel-6-turn");
  });
});

test("122-3 what a conversation worked from changes for another matter: the person is told, looks at it beside the page, and hears of it again only when it changes again", { timeout: 240_000 }, async t => {
  const f = await opened(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, show, shot } = f;
  const guide = await f.matter("改活动方案"), signup = await f.matter("报名页"), plan = await f.todo("活动方案"), draft = await f.todo("报名页草稿");
  await f.post("mainline/holds/bind", { subject: plan, target: { kind: "work_item", id: guide } });
  await f.talk(signup, "照方案改报名页", draft, "两个场次。", undefined, [{ material_id: "plan", kind: "object", title: "活动方案", explicit: true, object: { ...plan, title: "活动方案" },
    reference: { material: { subject: plan, pin: { mode: "current", read_revision: "0" } } } }]);
  /** The person's own change, from somewhere else than this page. */
  const change = (completed: boolean) => f.post("mainline/objects/complete", { subject: plan, completed });
  await f.open(0);
  await show("all");
  await waitFor(`!!document.querySelector('[data-mt-item="${signup}"]')`);
  await change(true);
  console.log("DEBUG", JSON.stringify([await f.post("mainline/relations/find", {}), await f.post("observation/records/query", { limit: 40 })]).slice(0, 9000));
  await waitFor(`!!document.querySelector('[data-mt-item="${signup}"] .mt-rel [data-mt-look]')`);
  assert.deepEqual([await f.kinds(), await said(`${REL} .mt-rel-words > span`), await said(`${REL} .mt-rel-acts button`)], [["affected open"], ["照着做的《活动方案》刚改过。"], ["去看看", "不用"]]);
  await click(`${REL} [data-mt-why]`);
  await waitFor(`!!document.querySelector('${REL} dl')`);
  assert.deepEqual(await said(`${REL} dd`), ["「报名页」的对话拿它当材料", "你改了它"]);
  await shot("rel-7-affected");
  await click(`${REL} [data-mt-look]`);
  await waitFor(`!!document.querySelector('${REL} [data-mt-back-to]') && document.querySelectorAll('[data-tab-pane]:not([hidden])').length === 2`);
  assert.deepEqual(await said(`${REL} .mt-rel-words`), ["看过了，它再改才会再提。"]);
  assert.equal(await evaluate(`document.querySelector('${FACE}').checkVisibility()`), true, "it opened beside the page, which stays");
  await shot("rel-8-looked");
  await change(false);
  await show("line"); await show("all");
  await waitFor(`!!document.querySelector('${REL} [data-mt-look]')`);
});

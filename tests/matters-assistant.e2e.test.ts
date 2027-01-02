import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { CODING } from "./fixtures/coding-part.js";
import type { IssueModelBehavior } from "./fixtures/issue-model.js";
import { pageText } from "./fixtures/page-text.js";
import { openDetails, openWork, putInput, readWork, seedWork, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { foldConversation } from "./fixtures/workbench-bar.js";

/**
 * A matter handed to the Assistant (specs/work-mainline §4.2, §6; decision 124), run by the real Host with a scripted model: its question stands on
 * the line like anyone else's, leads to the conversation, is answered from the line, and what it made is in the matter afterwards.
 */
test("a matter handed to the Assistant: what it asks stands on the line and opens its conversation, the answer is kept, and the document it made is in the matter", { timeout: 120_000 }, async t => {
  const behavior: IssueModelBehavior = { script: [
    { name: "change-capability", input: { capability_id: "pages.create", provider_id: PAGES_PLUGIN_ID, input: { title: "餐厅对比", markdown: "三家都能坐 12 人。" } } }, { text: "对比写好了，三家都能坐 12 人。" }] };
  const page = await sendBrowser(t, true, ["pages"], behavior);
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, projectId } = page;
  const shot = async (name: string) => {
    if (!process.env.MATTERS_SHOTS) return;
    await mkdir(process.env.MATTERS_SHOTS, { recursive: true });
    await writeFile(join(process.env.MATTERS_SHOTS, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const mainline = <T>(path: string, body: object) => evaluate<T>(`fetch("/projects/${projectId}/api/mainline/${path}", { method: "POST", headers: molisWorkControlHeaders(), body: ${JSON.stringify(JSON.stringify(body))} }).then(answer => answer.json())`);
  await page.setViewport(1280, 860);
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + projectId + "/" }, sessionId));
  await foldConversation(page);
  await click("[data-bar-menu=projects]");
  await click("[data-mainline-all]");
  await waitFor("!!document.querySelector('[data-mt-name=item] input, [data-mt-jot]')");
  const { item } = await mainline<{ item: { item_id: string } }>("items/create", { name: "预订庆功宴场地" });
  await waitFor(`!!document.querySelector('.mt-face [data-mt-start="${item.item_id}"]')`);
  await click(`.mt-face [data-mt-start="${item.item_id}"]`);
  await waitFor(`!!document.querySelector('.mt-face [data-mt-ask="${item.item_id}"]')`);
  const start = `.mt-face [data-mt-ask="${item.item_id}"]`, edit = `[data-mt-name="ask:${item.item_id}"]`;
  await waitFor("!document.getAnimations().some(one => one.effect?.target?.closest?.('.mt-line'))");
  await shot("assistant-start");
  const before = await evaluate(CURRENT_WORK);
  await click(start);
  assert.equal(await evaluate(`document.querySelector('${edit} input').value`), "预订庆功宴场地");
  await click(`${edit} [data-mt-cancel-edit]`);
  assert.equal(await evaluate(CURRENT_WORK), before, "a cancelled handoff doesn't start a conversation");
  await click(start);
  const request = "帮我比较三家能坐 12 人的餐厅";
  await evaluate(`{ const input = document.querySelector('${edit} input'); input.value = ${JSON.stringify(request)}; input.dispatchEvent(new Event("input", { bubbles: true })); }`);
  await click("[data-mt-face=all]");
  await click("[data-mt-face=line]");
  assert.equal(await evaluate(`document.querySelector('${edit} input').value`), request, "browsing all matters preserves the draft");
  // The ordinary composer may have a different destination. This explicit handoff still belongs to the project.
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await waitFor("document.querySelector('[data-assistant-panel]')?.checkVisibility()");
  await openDetails(page);
  const zh = pageText("zh");
  const personal = `[...document.querySelectorAll('[data-info-details] [aria-label="${zh("workbench.assistant-island.new-work-goes")}"] button')].find(button => button.textContent === ${JSON.stringify(zh("workbench.assistant-island.personal"))})`;
  await waitFor(`!!${personal}`);
  await evaluate(`${personal}.click()`);
  await waitFor(`${personal}?.ariaPressed === "true"`);
  const unrelated = "另一份待发送的资料", draft = "等我补充之后再发";
  const inTray = `document.querySelector('[data-assistant-context-strip]:not([hidden])')?.textContent.includes(${JSON.stringify(unrelated)})`;
  await putInput(page, draft, unrelated);
  await waitFor(inTray);
  await foldConversation(page);
  await shot("assistant-0-handoff");
  await click(`${edit} [type=submit]`);
  await waitFor(`!!${CURRENT_WORK}`);
  const work_id = await evaluate<string>(CURRENT_WORK);
  const { work } = await readWork(page, work_id);
  assert.equal(work.scope.project_id, projectId);
  assert.equal(work.work_item_id, item.item_id, "a new conversation that belongs to the matter");
  assert.equal(work.executor.kind, "assistant");
  const review = await waitWork(page, work_id, view => view.reviews.length > 0);
  assert.equal(review.rounds[0]?.text, request, "the Assistant receives exactly the edit sent by the person");
  assert.equal(review.rounds[0]!.materials.some(one => one.title === unrelated), false, "the ordinary draft's material stays out of the request");
  await foldConversation(page);
  const now = ".mt-face [data-stop=now]";
  // Whose it is, and how to answer it.
  await waitFor(`!!document.querySelector('${now} .mw-btn--primary') && document.querySelector('${now} .mt-lead').textContent.includes('预订庆功宴场地')`);
  assert.equal(await evaluate(`document.querySelector('${now} .work-decision-exact').open`), false, "the call as it will be sent is there to check, folded");
  assert.doesNotMatch(await evaluate(`document.querySelector('${now} .work-decision-changes').textContent`), /pages\.create/);
  await shot("assistant-1-asks");
  await click(`${now} .mt-source`);
  await waitFor("document.querySelector('[data-round] [data-review], [data-round] [data-entry]')?.checkVisibility()");
  assert.equal(await evaluate("!!document.querySelector('[data-matters-rail], [data-matters-strip]')"), false, "it opens beside the page, so the line stays in it");
  await shot("assistant-2-conversation");
  await foldConversation(page);
  await waitFor("!document.querySelector('[data-calm]')");
  await click(`${now} .mw-btn--primary`);
  const done = await waitWork(page, work_id, view => view.work.state === "completed");
  const made = done.rounds[0]!.made![0]!.subject;
  await waitFor(`[...document.querySelectorAll('.mt-face [data-stop=old], .mt-face [data-stop=done]')].some(one => one.textContent.includes('新建文档'))`);
  await shot("assistant-3-kept");
  // It is through, with no step of its own left: nothing of it is still to come.
  await waitFor(`!document.querySelector('.mt-face [data-mt-ahead]') && !!document.querySelector('.mt-face [data-mt-start="${item.item_id}"]')`);
  let held: { kind: string; id: string }[] = [];
  for (let i = 0; i < 50 && !held.length; i++) { held = (await mainline<{ held: typeof held }>("items/contents", { item_id: item.item_id })).held; if (!held.length) await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.deepEqual(held, [{ kind: made.kind, id: made.id }]);
  const linked = await mainline<{ entries: { subject: typeof made; made?: boolean }[] }>("items/contents/view", { item_id: item.item_id });
  assert.deepEqual(linked.entries.filter(entry => entry.made).map(entry => entry.subject), held);
  await click(`.mt-face [data-mt-refs="${item.item_id}"]`);
  await waitFor("!!document.querySelector('#mt-contents[data-pinned] h3 small')");
  assert.equal(await evaluate("document.querySelector('#mt-contents').textContent.includes('餐厅对比')"), true);
  await shot("assistant-linked");
  await click("[data-ref-close]");
  await click("[data-mt-face=all]");
  await click(`[data-mt-open="${item.item_id}"]`);
  await waitFor(`[...document.querySelectorAll('[data-mt-item="${item.item_id}"] .mt-thing')].length === 2`);
  await shot("assistant-4-inside");
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await waitFor(`document.querySelector('[data-assistant-composer] .mw-composer__input').value === ${JSON.stringify(draft)}`);
  await waitFor(inTray);

  // What it asks to do to the matter itself is asked in the person's language: a platform action's registered name is for the model.
  behavior.script!.push({ name: "change-capability", input: { capability_id: "mainline.items.complete", provider_id: "system.mainline", input: { item_id: item.item_id, completed: true } } }, { text: "收好了。" });
  const again = await evaluate<{ error?: string }>(`fetch("/projects/${projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(), body: JSON.stringify({ text: "这件办完了，收起来", request_id: crypto.randomUUID(), scope: ${JSON.stringify(projectId)}, work_id: ${JSON.stringify(work_id)} }) }).then(answer => answer.json())`);
  assert.equal(again.error, undefined);
  const { reviews: [asked] } = await waitWork(page, work_id, view => view.reviews.length > 0);
  assert.match(JSON.stringify(asked), new RegExp(zh("workbench.capability-library.system-mainline--mainline-items-complete.title")));
  assert.doesNotMatch(JSON.stringify(asked!.summary), /Complete or reopen/);
});

test("MLN-33 what Coding asks while it works for the Assistant stands on the page once", { timeout: 120_000 }, async t => {
  // Once it is let go, the Assistant's next words and Coding's first step are asked for side by side: only the Assistant's knows it handed something out.
  const next = (body: { messages: unknown[] }) => JSON.stringify(body.messages).includes('"delegate-work"') ? { text: "交给 Coding 了。" } : { name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: "哪一处？" }] } };
  const page = await sendBrowser(t, true, ["coding"], { script: [{ name: "delegate-work", input: { title: "登录接口", brief: "把登录改到新接口", acceptance: "登录走新接口", role: `plugin:${CODING}/reader` } }, next, next] });
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, projectId } = page;
  await page.setViewport(1280, 860);
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + projectId + "/" }, sessionId));
  await foldConversation(page);
  await click("[data-bar-menu=projects]");
  await click("[data-mainline-all]");
  await waitFor("!!document.querySelector('[data-mt-name=item] input, [data-mt-jot]')");
  const post = async <T>(path: string, body: object) => { await evaluate(`window.answer = undefined, void fetch(${JSON.stringify(`/projects/${projectId}/api/assistant/${path}`)}, { method: "POST", headers: molisWorkControlHeaders(), body: ${JSON.stringify(JSON.stringify(body))} }).then(async answer => { window.answer = await answer.json(); })`);
    await waitFor("window.answer !== undefined", 60_000); return evaluate<T>("window.answer"); };
  const { work: above } = await post<{ work: { work_id: string } }>("send", { text: "把登录改到新接口", request_id: randomUUID(), scope: projectId, hand_to: [{ id: `plugin:${CODING}`, title: "Coding" }] });
  const [card] = (await waitWork(page, above.work_id, view => view.reviews.length === 1)).reviews;
  await post(`works/${above.work_id}/reviews/${encodeURIComponent(card!.review_id)}`, { decision: "approve", version: card!.version });
  const [part] = (await waitWork(page, above.work_id, view => view.delegated?.[0]?.state === "waiting-input")).delegated!;
  const { work } = await readWork(page, part!.work_id);
  const kept = "molisWorkAttention.read().line", ids = JSON.stringify([above.work_id, work.work_id, (work.executor as { session_id: string }).session_id]);
  // The conversation's row, the part's and Coding's own reach the page one after the other; what stands is one thing, in the conversation that handed it out.
  const stands = ".mt-face [data-stop=now], .mt-face [data-stop=next], .mt-face [data-mt-ahead]";
  await waitFor(`document.querySelectorAll(${JSON.stringify(stands)}).length === 1 && document.querySelector(${JSON.stringify(stands)}).textContent.includes("Coding 在等你的回复")`);
  assert.deepEqual(await evaluate(`${kept}.events.filter(one => one.wing !== "done").map(one => one.subject.id).filter(id => ${ids}.includes(id))`), [above.work_id]);
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(stands)}).length`), 1);
});

/**
 * A new conversation goes into the open work item it belongs to (specs/work-mainline §4.2, decision 151), run by the real Host with a scripted
 * model: the conversation says so under what the person said, one press takes it back, and one that belongs to none says nothing.
 */
test("decision 151: a new conversation says which work item it went into, in three languages and on a phone, and one press takes it out again", { timeout: 180_000 }, async t => {
  const name = "办志愿者答谢会", behavior: IssueModelBehavior = { replyText: "邀请函写好了，时间和地点先空着。" };
  const page = await sendBrowser(t, true, ["pages"], behavior);
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, projectId, origin } = page;
  const mainline = <T>(path: string, body: object) => evaluate<T>(`fetch("/projects/${projectId}/api/mainline/${path}", { method: "POST", headers: molisWorkControlHeaders(), body: ${JSON.stringify(JSON.stringify(body))} }).then(answer => answer.json())`);
  const shot = async (called: string) => {
    if (!process.env.MATTERS_SHOTS) return;
    await mkdir(process.env.MATTERS_SHOTS, { recursive: true });
    await writeFile(join(process.env.MATTERS_SHOTS, called + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const home = (locale: string) => navigate(async () => { await command("Network.setCookie", { url: origin, name: "molis_work_locale", value: locale }, sessionId); await command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId); });
  await home("zh");
  const { item } = await mainline<{ item: { item_id: string } }>("items/create", { name });
  await mainline("items/create", { name: "清点器材" });
  const held = async () => (await mainline<{ held: { kind: string; id: string }[] }>("items/contents", { item_id: item.item_id })).held;

  const other = await seedWork(page, "投影仪的流明和分辨率哪个更要紧？");
  behavior.belongs = name;
  const work = await seedWork(page, "志愿者那场答谢会，邀请函帮我起草一版");
  await waitWork(page, work, view => view.undoable?.[0]?.put_in?.name === name);
  assert.deepEqual(await held(), [{ kind: "assistant_work", id: work }]);
  assert.equal((await readWork(page, other)).undoable, undefined, "one that belongs to none is put nowhere");

  const line = "[data-round] .assistant-put-in", words = (selector: string) => evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).textContent.trim()`);
  for (const [locale, width] of [["zh", 1280], ["en", 1280], ["ja", 390], ["en", 390]] as const) {
    await page.setViewport(width, 860);
    await home(locale);
    await openWork(page, work);
    await waitFor(`document.querySelector(${JSON.stringify(line)})?.checkVisibility()`);
    const say = pageText(locale);
    assert.equal(await words(`${line} .mw-note`), say("workbench.assistant-conversation.put-in", { name }));
    const { label, wide, before, high } = await evaluate<{ label: string; wide: boolean; before: boolean; high: number }>(`(() => { const box = document.querySelector(${JSON.stringify(line)}), button = box.querySelector("button"), round = box.closest("[data-round]");
      return { label: button.getAttribute("aria-label"), wide: box.scrollWidth <= box.clientWidth, high: button.getBoundingClientRect().height,
        before: !!(round.querySelector(".assistant-msg--user").compareDocumentPosition(box) & 4) && !!(box.compareDocumentPosition(round.querySelector(".assistant-msg--assistant")) & 4) }; })()`);
    assert.deepEqual([label, wide, before], [say("workbench.assistant-conversation.put-in-undo", { name }), true, true], locale);
    assert.ok(high >= 28, `${locale} ${width}: ${high}`);
    await shot(`own-${locale}-${width}`);
  }
  await openWork(page, other);
  assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(line)})`), false);

  await page.setViewport(1280, 860);
  await home("zh");
  await openWork(page, work);
  await waitFor(`document.querySelector(${JSON.stringify(line + " button")})?.checkVisibility()`);
  await click(`${line} button`);
  await waitFor(`!document.querySelector(${JSON.stringify(line + " button")})`);
  assert.equal(await words(`${line} .mw-note`), pageText("zh")("workbench.assistant-conversation.taken-out", { name }));
  await shot("own-undone");
  assert.deepEqual(await held(), [], "out of the item, which stays");

  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await waitFor("!document.querySelector('[data-assistant-thread] [data-round], .assistant-thread [data-round]')");
  await putInput(page, "答谢会的签到表也帮我做一张");
  await waitFor("!document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor(`document.querySelector(${JSON.stringify(line + " button")})?.checkVisibility()`);
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(line)}).length`), 1);
  assert.equal((await held()).length, 1);
});

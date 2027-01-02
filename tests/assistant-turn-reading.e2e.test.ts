import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { openWork, readWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { enablePersonalPlugin } from "./fixtures/goal-browser.js";
import type { IssueModelBehavior } from "./fixtures/issue-model.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

/**
 * 134-4 (specs/conversation-execution-ui §8.7, CUI-26 to CUI-29): the Assistant's own rounds, run by the real Host with a scripted model, in the
 * floating panel and maximized. A document is made from two things that came along, changed in the next round, and a reminder is refused in the last.
 */
const EVIDENCE = process.env.MOLIS_TURN_SHOTS;
async function shot(page: SendBrowser, name: string) {
  if (!EVIDENCE) return;
  await mkdir(EVIDENCE, { recursive: true });
  const image = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, page.sessionId);
  await writeFile(join(EVIDENCE, name + ".png"), Buffer.from(image.data, "base64"));
}
const change = (capability_id: string, provider_id: string, input: unknown) => ({ name: "change-capability", input: { capability_id, provider_id, input } });
const TITLE = "明早先找谁", FIRST = "还差 6 份，在二号架，王宁明早接着点。\n\n复点完回复客户。", SECOND = "还差 6 份，在二号架，王宁明早接着点。\n\n明早 10 点前回复客户，报复点后的准数。";

export async function say(page: SendBrowser, text: string, work_id?: string, materials: readonly object[] = []) {
  const sent = await page.evaluate<{ work: { work_id: string }; run_id: string }>(`fetch("/projects/${page.projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(),
    body: JSON.stringify(${JSON.stringify({ text, scope: page.projectId, materials, ...(work_id ? { work_id } : {}) })} && { ...${JSON.stringify({ text, scope: page.projectId, materials, ...(work_id ? { work_id } : {}) })}, request_id: crypto.randomUUID() }) }).then(r => r.json())`);
  assert.ok(sent.work, JSON.stringify(sent));
  return { work: sent.work.work_id, run: sent.run_id };
}

test("CUI-27: a result in a personal conversation viewed from a project opens the personal to-do", { timeout: 120_000 }, async t => {
  const title = "核对我的报名资料";
  const page = await sendBrowser(t, true, ["todo"], { script: [
    change("todo.items.create", TODO_PLUGIN_ID, { title }), { text: "已记下。" },
  ] });
  if (!page) return;
  await enablePersonalPlugin(page.web, TODO_PLUGIN_ID);
  const { work } = await page.web.post<{ work: { work_id: string } }>("/api/assistant/send",
    { text: "帮我记一条个人待办，核对我的报名资料", request_id: "personal-result-open", scope: "personal" });
  const id = work.work_id;
  const pending = await waitWork(page, id, view => !!view.reviews.length || view.work.state === "completed");
  for (const review of pending.reviews) {
    await page.web.post(`/api/assistant/works/${id}/reviews/${review.review_id}`, { decision: "approve", version: review.version });
  }
  const view = await waitWork(page, id, current => current.work.state === "completed");
  const result = view.rounds[0]!.made?.find(item => item.subject.kind === "todo_item");
  assert.ok(result);
  await page.navigate(() => page.command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, page.sessionId));
  await page.waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await openWork(page, id);
  const trigger = `[data-round="${view.rounds[0]!.run_id}"] [data-made-open]`;
  await page.waitFor(`document.querySelector('${trigger}')?.checkVisibility()`);
  assert.equal(await page.evaluate("document.body.dataset.projectId"), page.projectId);
  const child = await pluginFrameBrowser(t, page, TODO_PLUGIN_ID);
  const opened: string[] = [];
  await page.command("Network.enable", {}, page.sessionId);
  const off = page.on("Network.requestWillBeSent", event => {
    const request = event.request as { url: string; postData?: string };
    if (request.url.endsWith("/api/mainline/open") && request.postData && JSON.parse(request.postData).subject?.id === result.subject.id)
      opened.push(new URL(request.url).pathname);
  });
  try {
    await page.navigate(() => page.click(trigger));
    await child.waitFor(`document.querySelector('[data-todo-field=title]')?.value === ${JSON.stringify(title)}`, 20_000);
    assert.deepEqual(opened, ["/projects/personal/api/mainline/open"]);
  } finally { off(); }
});

test("134-4 what a round made stays under its own answer, a refusal is no failure, and nothing follows a round that did nothing", { timeout: 120_000 }, async t => {
  let document_id = "";
  const behavior: IssueModelBehavior = { script: [
    change("pages.create", PAGES_PLUGIN_ID, { title: TITLE, markdown: FIRST }), { text: "交接文档写好了。还差 6 份，明早王宁先复点，十点前给客户准数。" },
    () => change("pages.update", PAGES_PLUGIN_ID, { id: document_id, markdown: SECOND }), { text: "改好了，写成「明早 **10 点前**回复客户，报复点后的准数。」" },
    { name: "read-capability", input: { capability_id: "todo.items.list", provider_id: TODO_PLUGIN_ID, input: {} } },
    change("todo.items.create", TODO_PLUGIN_ID, { title: "复点还差的 6 份" }), { text: "提醒没有设置。文档没有改，也没有联系别人。" },
  ] };
  const page = await sendBrowser(t, true, ["pages", "todo"], behavior);
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId } = page;
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  const key = async (name: string, number: number) => {
    const key = { key: name, code: name, windowsVirtualKeyCode: number };
    await command("Input.dispatchKeyEvent", { type: "keyDown", ...key, ...(name === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...key }, sessionId);
  };
  // Opening a directory filter installs the shared keyboard handler for the rest of this document.
  await click('[data-bar-menu="plugins"]');
  await click(`[data-bar-panel="plugins"] [data-plugin-id="${TODO_PLUGIN_ID}"]`);
  await waitFor(`document.querySelector('[data-tab-panes] [data-work-surface="${TODO_PLUGIN_ID}"]')?.checkVisibility()`);
  await click("[data-directory-toggle]");
  const filter = `[data-dir-owner="${TODO_PLUGIN_ID}"] [data-dir-menu]`;
  await waitFor(`document.querySelector('${filter}')?.checkVisibility()`);
  await click(filter);
  await waitFor(`document.querySelector('${filter}').getAttribute("aria-expanded") === "true"`);
  await key("Escape", 27);
  await waitFor(`document.activeElement === document.querySelector('${filter}') && document.activeElement.getAttribute("aria-expanded") === "false"`);
  await click('[data-directory-list] [data-directory-place="home"]');
  await click("[data-directory-toggle]");
  const decide = async (id: string, run: string, action: "approve" | "reject") => {
    await waitWork(page, id, view => view.reviews.some(review => review.run_id === run));
    await openWork(page, id);
    const card = `[data-round="${run}"] > [data-review]`;
    await waitFor(`document.querySelector('${card}')?.checkVisibility()`);
    await shot(page, "waiting-" + action);
    assert.equal(await evaluate(`document.querySelector('${card}').previousElementSibling.dataset.entry`), "process", "what waits stands under the line of the round that needs it");
    await click(`${card} [data-assistant-decision="${action}"]`);
    return waitWork(page, id, view => view.work.state === "completed" && view.rounds.at(-1)!.run_id === run);
  };
  const { work, run: r1 } = await say(page, "把今天的消息和清单整理成一份交接，明早谁先做什么写清楚。", undefined, [
    { kind: "text", title: "今天的三条消息", text: "仓库：今天到了 42 份，点过 36 份。\n王宁：剩下的 6 份在二号架。\n客户：明早十点前要准数。", explicit: true },
    { kind: "text", title: "发货清单", text: "36 滤芯 B 型 已点\n37 滤芯 C 型 没点", explicit: true }]);
  document_id = (await decide(work, r1, "approve")).rounds[0]!.made![0]!.subject.id;
  const { run: r2 } = await say(page, "把回复客户那句写具体点，加上时间。", work);
  await decide(work, r2, "approve");
  const { run: r3 } = await say(page, "明早 9 点提醒我复点还差的 6 份。文档别改，也别联系别人。", work);
  const view = await decide(work, r3, "reject");
  assert.deepEqual(view.rounds.map(round => round.made?.map(item => [item.subject.id, item.change, item.changed ?? null]) ?? null), [[[document_id, "created", null]], [[document_id, "updated", { places: 1 }]], null]);
  await waitFor(`document.querySelector('[data-round="${r3}"] .mw-process__declined')`);
  const reply = `document.querySelector('[data-round="${r2}"] .assistant-msg--assistant')`;
  assert.equal(await evaluate(`${reply}.querySelector("strong")?.innerText`), "10 点前");
  assert.equal(await evaluate(`${reply}.innerText.trim()`), "改好了，写成「明早 10 点前回复客户，报复点后的准数。」");
  assert.ok(view.rounds[1]!.turns.some(turn => turn.kind === "assistant" && turn.text.includes("**10 点前**")));
  await shot(page, "float");
  // What changed opens in its own place, read from the document's owner.
  await click(`[data-round="${r2}"] [data-made-changes]`);
  await waitFor(`document.querySelector('[data-round="${r2}"] .mw-made__changes .mw-diff')`);
  assert.match(await evaluate(`document.querySelector('[data-round="${r2}"] .mw-made__changes').innerText`), /10 点前回复客户/);
  await shot(page, "float-changes");
  await click(`[data-round="${r2}"] [data-made-changes]`);
  // The row's other actions, then a look without leaving the conversation.
  await click(`[data-round="${r2}"] [data-made-more]`);
  await waitFor("document.querySelector('.assistant-made-menu').matches(':popover-open')");
  await shot(page, "float-menu");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.assistant-made-menu [role=menuitem]')].map(item => item.innerText.trim())"), ["快速预览", "在其他项目中使用", "交给", "撤销这次修改"]);
  const focusedItem = () => evaluate<number>("[...document.querySelectorAll('.assistant-made-menu [role=menuitem]')].indexOf(document.activeElement)");
  assert.equal(await focusedItem(), 0);
  await key("ArrowDown", 40);
  assert.equal(await focusedItem(), 1);
  await key("ArrowUp", 38);
  assert.equal(await focusedItem(), 0);
  await key("ArrowUp", 38);
  assert.equal(await focusedItem(), 3);
  await key("Escape", 27);
  const more = `[data-round="${r2}"] [data-made-more]`;
  await waitFor(`document.activeElement === document.querySelector('${more}') && document.activeElement.getAttribute("aria-expanded") === "false"`);
  await click(more);
  await waitFor("document.querySelector('.assistant-made-menu').matches(':popover-open')");
  await click(".assistant-made-menu [data-act='0']");
  await waitFor("document.querySelector('dialog[data-position-dialog][open]')");
  await shot(page, "float-peek");
  await click("dialog[data-position-dialog][open] [data-home-control=close]");
  await click("[data-assistant-expand]");
  await waitFor("document.querySelector('[data-assistant-library-key]')?.checkVisibility()");
  await shot(page, "maximized");
  await click("[data-assistant-library-key]");
  await waitFor("document.querySelector('.assistant-library[popover]').matches(':popover-open')");
  await shot(page, "maximized-library");
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await click("[data-assistant-more]");
  await waitFor("document.querySelector('[data-assistant-handoff]')?.checkVisibility()");
  await shot(page, "maximized-more");
  await click("[data-assistant-more]");
  await click(`[data-round="${r3}"] .mw-process__line`);
  await shot(page, "maximized-steps");
  // 120-3: another page opens this conversation at the round that acted on its object, from that round's first line.
  const topOf = (run: string) => evaluate<number>(`Math.round(document.querySelector('[data-round="${run}"]').getBoundingClientRect().top - document.querySelector('[data-assistant-thread]').getBoundingClientRect().top)`);
  await page.setViewport(1440, 560);
  const outline = "[data-assistant-panel] nav[aria-label='对话目录']", marks = outline + " button";
  await waitFor(`document.querySelectorAll("${marks}").length === 3`);
  await evaluate(`document.querySelector("${marks}").focus()`);
  await key("ArrowDown", 40);
  const text = `document.querySelector("${outline}").innerText`;
  assert.match(await evaluate<string>(text), /把回复客户那句写具体点，加上时间。/);
  assert.match(await evaluate<string>(text), /明早 10 点前回复客户/);
  await key("Escape", 27);
  assert.doesNotMatch(await evaluate<string>(text), /明早 10 点前回复客户/);
  await key("ArrowUp", 38);
  await key("Enter", 13);
  await waitFor(`document.activeElement === document.querySelector('[data-round="${r1}"]')`);
  assert.ok(Math.abs(await topOf(r1)) <= 30, "the first message is in sight");
  for (const run of [r1, r2]) {
    await evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: ${JSON.stringify({ work_id: work, run_id: run })} }))`);
    await waitFor(`Math.abs(document.querySelector('[data-round="${run}"]').getBoundingClientRect().top - document.querySelector('[data-assistant-thread]').getBoundingClientRect().top) < 2`).catch(async error => { throw new Error(`${run} stands at ${await topOf(run)}`, { cause: error }); });
  }
  await page.setViewport(1440, 900);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: "dark" }] }, sessionId);
  await page.setViewport(390, 844, true);
  await waitFor("innerWidth === 390");
  await shot(page, "phone-dark");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);

  // Opening the document from a peek must bring its actual text in front of the maximized conversation.
  await page.setViewport(1440, 900);
  const frame = `[data-work-surface="${PAGES_PLUGIN_ID}"] iframe[data-plugin-frame]`;
  const editor = await pluginFrameBrowser(t, page, PAGES_PLUGIN_ID, undefined, frame);
  const dialog = "dialog[data-position-dialog][open]", open = dialog + " [data-position-peek] [data-presentation-action]";
  const peek = async () => {
    await click(`[data-round="${r2}"] [data-made-more]`);
    await click(".assistant-made-menu [data-act='0']");
    await waitFor(`document.querySelector('${open}')?.checkVisibility()`);
  };
  await peek();
  await click(dialog + " [data-home-control=close]");
  assert.equal(await evaluate("document.querySelector('[data-assistant-panel][data-max]')?.checkVisibility()"), true);
  await peek();
  await click(open);
  await waitFor(`!document.querySelector('${dialog}')`);
  await editor.waitFor("document.querySelector('[data-pages-editor] .ProseMirror')?.innerText.includes('明早 10 点前回复客户，报复点后的准数。')");
  const linePoint = () => editor.evaluate<[number, number]>(`(() => {
    const line = document.querySelector('[data-pages-editor] .ProseMirror p').getBoundingClientRect();
    return [line.left + 24, line.top + line.height / 2];
  })()`);
  const [x, y] = await linePoint();
  await shot(page, "opened-from-peek");
  assert.equal(await evaluate(`(() => {
    const frame = document.querySelector('${frame}'), box = frame.getBoundingClientRect();
    return document.elementFromPoint(box.left + ${x}, box.top + ${y}) === frame;
  })()`), true, "the document line is reachable without having to close the assistant");
  await openWork(page, work);
  await waitFor(`document.querySelector('[data-round="${r2}"] [data-made-more]')?.checkVisibility()`);

  // The side reader is separate from the peek. On a phone it can cover the entire page.
  const intoPlugin = "[data-side-files-action=open]";
  const viaMaterials = async (name: number | "paired" | "paired-next-round", withDiscussion = false) => {
    await click(`[data-round="${r2}"] [data-made-open]`);
    await waitFor(`document.querySelector('${intoPlugin}')?.checkVisibility()`);
    if (typeof name === "number") assert.equal(await evaluate("document.querySelector('[data-assistant-panel][data-max]')?.checkVisibility()"), true);
    const variant = withDiscussion ? "discussion-" + name : name;
    await shot(page, "project-material-" + variant);
    await click(intoPlugin);
    await shot(page, "opened-from-material-" + variant);
  };
  const discussion = "[data-side-block=discussion]";
  const discussionOpen = `document.querySelector('${discussion}')?.checkVisibility() && !document.querySelector('${discussion}').hasAttribute('data-folded')`;
  for (const [width, withDiscussion] of [[390, false], [1440, false], [390, true], [1440, true]] as const) {
    if (withDiscussion) {
      await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' } }))");
      await waitFor(discussionOpen);
    }
    if (await evaluate("document.querySelector('[data-assistant-expand]')?.checkVisibility()")) await click("[data-assistant-expand]");
    else {
      await click("[data-assistant-more]");
      await waitFor("document.querySelector('[data-assistant-expand-menu]')?.checkVisibility()");
      await click("[data-assistant-expand-menu]");
    }
    await page.setViewport(width, width === 390 ? 844 : 900, width === 390);
    await waitFor(`innerWidth === ${width} && document.querySelector('[data-assistant-panel][data-max]')?.checkVisibility()`);
    if (width === 390 && withDiscussion) {
      // Dismissing the reader uncovers the discussion. It must not take over the conversation.
      const trigger = `[data-round="${r2}"] [data-made-open]`, back = "[data-side-files-action=back]";
      for (const exit of ["back", "escape", "close"]) {
        await click(trigger);
        await waitFor(`document.querySelector('${intoPlugin}')?.checkVisibility() && document.activeElement === document.querySelector('${back}')`);
        if (exit === "escape") await key("Escape", 27);
        else await click(exit === "back" ? back : "[data-side-block=files] [data-side-close]");
        await waitFor(`!document.querySelector('${intoPlugin}')?.checkVisibility() && ${discussionOpen}`);
        assert.equal(await evaluate(`document.activeElement === document.querySelector('${trigger}')
          && document.querySelector('[data-assistant-panel][data-max]')?.checkVisibility()`), true, exit);
      }
      await shot(page, "returned-to-round-390");
    }
    await viaMaterials(width, withDiscussion);
    const [left, top] = await linePoint();
    await waitFor(`(() => {
      const frame = document.querySelector('${frame}'), box = frame.getBoundingClientRect();
      return document.elementFromPoint(box.left + ${left}, box.top + ${top}) === frame;
    })()`);
    await evaluate("window.__surfaceHit = 0; window.addEventListener('molis:surface-interaction', () => { window.__surfaceHit++; }, { once: true })");
    await editor.click("[data-pages-editor] .ProseMirror > p:first-of-type");
    await editor.waitFor("document.activeElement.matches('.ProseMirror')");
    await waitFor("window.__surfaceHit > 0");
    if (withDiscussion) {
      if (width === 390) {
        assert.equal(await evaluate(discussionOpen), false, "opening the document leaves the phone sheet out of the way");
        await evaluate(String.raw`window.dispatchEvent(new KeyboardEvent("keydown",{key:"\\",metaKey:true,ctrlKey:true}))`);
      }
      await waitFor(discussionOpen);
      await shot(page, "prior-discussion-" + width);
      await click(discussion + " [data-side-close]");
      await waitFor(`!document.querySelector('${discussion}')?.checkVisibility()`);
    }
    await page.setViewport(1440, 900);
    await openWork(page, work);
    await waitFor(`document.querySelector('[data-round="${r2}"] [data-made-more]')?.checkVisibility()`);
  }

  // CUI-30: the page keeps its real editor while the person consults the answer beside it.
  if (await evaluate("document.querySelector('[data-assistant-retract]')?.checkVisibility()")) await click("[data-assistant-retract]");
  const pair = "[data-assistant-pair]";
  const alongside = `(() => {
    const panel = document.querySelector('[data-assistant-panel]'), doc = document.querySelector('${frame}');
    const left = panel.getBoundingClientRect(), right = doc.getBoundingClientRect();
    return panel.checkVisibility() && doc.checkVisibility() && left.right <= right.left + 1 && right.right <= innerWidth + 1
      && document.querySelector('${pair}').getAttribute('aria-pressed') === 'true';
  })()`;
  await click(pair);
  await waitFor(alongside);
  // The composer now belongs to the answer on the left. The live document uses the right pane's axis.
  await page.setViewport(1800, 960);
  await waitFor(alongside);
  await editor.waitFor(`(() => {
    const box = document.querySelector("[data-pages-editor]").getBoundingClientRect();
    return innerWidth > 960 && box.width > 0 && Math.abs(box.left + box.right - innerWidth) <= 2;
  })()`);
  await page.setViewport(1440, 900);
  await waitFor(alongside);
  await editor.click("[data-pages-editor] .ProseMirror > p:first-of-type");
  await editor.waitFor("document.activeElement.matches('.ProseMirror')");
  assert.equal(await evaluate(alongside), true);
  await shot(page, "alongside");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-assistant-thread]')).scrollbarWidth"), "none");
  const point = await evaluate<{ x: number; y: number }>(`(() => {
    const tick = document.querySelectorAll("${marks}")[1].getBoundingClientRect();
    return { x: tick.left + tick.width / 2, y: tick.top + tick.height / 2 };
  })()`);
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
  await waitFor(`${text}.includes('明早 10 点前回复客户')`);
  await shot(page, "turn-index");
  await click(marks);
  await waitFor(`document.activeElement === document.querySelector('[data-round="${r1}"]')`);
  assert.doesNotMatch(await evaluate<string>(text), /明早 10 点前回复客户/);
  assert.equal(await evaluate(alongside), true);
  // Returning to the same document from its preview has no overlay to put away in this layout.
  await peek();
  await click(open);
  await waitFor(`!document.querySelector('${dialog}')`);
  assert.equal(await evaluate(alongside), true, "opening an original from its preview keeps the paired answer in sight");
  await viaMaterials("paired");
  await waitFor(alongside);
  // A side preview temporarily takes the page's column. The person can still choose another round.
  await click(`[data-round="${r1}"] [data-made-open]`);
  await waitFor(`document.querySelector('${intoPlugin}')?.checkVisibility() && !document.querySelector('${pair}').checkVisibility()`);
  await shot(page, "paired-first-round");
  await viaMaterials("paired-next-round");
  await waitFor(alongside);
  await editor.click("[data-pages-editor] .ProseMirror > p:first-of-type");
  await editor.waitFor("document.activeElement.matches('.ProseMirror')");
  assert.equal(await evaluate(alongside), true, "the second deliverable returns to the paired answer too");
  // Hold the real source list until the person has moved on to the next round.
  const nextRound = `[data-round="${r2}"] [data-made-open]`;
  const changeWhileLoading = async () => {
    const sources = await sendBarrier(page, [{ urlPattern: "*/api/side/files/sources*", requestStage: "Response" }]);
    try {
      await click(`[data-round="${r1}"] [data-made-open]`);
      const first = await sources.next();
      await click(nextRound);
      await sources.release(first);
    } finally {
      await sources.close();
    }
    await waitFor(`document.querySelector('${intoPlugin}')?.checkVisibility()`);
  };
  // Both rounds name the same document. Back must return to the second round's own button.
  await changeWhileLoading();
  await click("[data-side-files-action=back]");
  await waitFor(`document.activeElement === document.querySelector('${nextRound}')`);
  await waitFor(alongside);
  await changeWhileLoading();
  await click(intoPlugin);
  await shot(page, "paired-delayed-sources");
  await waitFor(alongside);
  await editor.click("[data-pages-editor] .ProseMirror > p:first-of-type");
  await editor.waitFor("document.activeElement.matches('.ProseMirror')");
  assert.equal(await evaluate(alongside), true, "switching rounds during loading restores the layout before the first click");
  // A late preview failure must not take the next keystroke away from the draft.
  const pending = await sendBarrier(page, [{ urlPattern: "*/api/side/files/sources*", requestStage: "Response" }]);
  const draft = "[data-assistant-composer] textarea";
  try {
    await click(nextRound);
    const held = await pending.next();
    await click(draft);
    await command("Input.insertText", { text: "再核对" }, sessionId);
    await evaluate(`document.querySelector('${draft}').setSelectionRange(1, 3)`);
    await pending.drop(held);
    await waitFor(`document.querySelector('${intoPlugin}')?.checkVisibility()`);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert.equal(await evaluate(`document.activeElement === document.querySelector('${draft}')`), true, "the person is editing");
    for (const type of ["keyDown", "keyUp"])
      await command("Input.dispatchKeyEvent", { type, key: "k", code: "KeyK", windowsVirtualKeyCode: 75, ...(type === "keyDown" ? { text: "k", unmodifiedText: "k" } : {}) }, sessionId);
    assert.equal(await evaluate(`document.querySelector('${draft}').value`), "再k", "the key replaces the selected text");
  } finally {
    await pending.close();
  }
  await click("[data-side-files-action=back]");
  await waitFor(alongside);
  await click("[data-directory-toggle]");
  await waitFor(`document.querySelector('[data-workspace]').dataset.directory === 'open' && !document.querySelector('${pair}').checkVisibility()`);
  await click("[data-directory-toggle]");
  await waitFor(alongside);
  await page.setViewport(600, 760);
  await waitFor(`innerWidth === 600 && !document.querySelector('${pair}').checkVisibility() && document.documentElement.scrollWidth <= innerWidth`);
  await shot(page, "narrow");
  await page.setViewport(1440, 900);
  await waitFor(alongside);
  await editor.waitFor("document.querySelector('[data-pages-editor] .ProseMirror')?.innerText.includes('明早 10 点前回复客户，报复点后的准数。')");
  await click(pair);
  await waitFor(`document.querySelector('${pair}').getAttribute('aria-pressed') === 'false'`);
  // PTOC-04: starting a fresh conversation clears every old mark. Reopening the original restores only its own rounds.
  await openWork(page, work);
  await click("[data-assistant-more]");
  await click("[data-assistant-new]");
  await waitFor(`!document.querySelector('[data-assistant-thread] [data-round]') && !document.querySelector("${marks}")`);
  await openWork(page, work);
  await waitFor(`document.querySelectorAll("${marks}").length === 3 && document.querySelector("${marks}")?.checkVisibility()`);
  await evaluate(`document.querySelectorAll("${marks}")[1].focus()`);
  assert.match(await evaluate<string>(text), /明早 10 点前回复客户/);
  assert.equal((await readWork(page, work)).rounds.length, 3);
});

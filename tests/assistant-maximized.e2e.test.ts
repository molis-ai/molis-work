import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { assistantTextHtml } from "@molis-ai/molis-work-app-workbench";
import { pageText } from "./fixtures/page-text.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

async function shot(page: SendBrowser, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const dir = reviewEvidenceUrl("assistant-workspace/");
  await mkdir(dir, { recursive: true });
  const image = await page.command<{data: string}>("Page.captureScreenshot", { format: "png" }, page.sessionId);
  await writeFile(new URL(name + ".png", dir), Buffer.from(image.data, "base64"));
}

const helpers = `window.one = selector => document.querySelector(selector);
  window.shown = selector => !!one(selector)?.checkVisibility();
  window.bounds = selector => one(selector).getBoundingClientRect();
  window.box = () => [".assistant-main", ".assistant-side", "[data-assistant-composer]"].flatMap(selector => {
    const {x,y,width,height} = bounds(selector); return [x,y,width,height];
  });
  window.editor = one("[data-assistant-composer] textarea");`;

const projectReceiver = `(() => {
  const label = one("[data-assistant-composer] [data-composer-receiver]");
  const title = document.body.dataset.projectTitle;
  return !!title && label?.checkVisibility() && label.textContent.includes(title)
    && label.getBoundingClientRect().left >= 0 && label.getBoundingClientRect().right <= innerWidth;
})()`;

test("maximizing borrows the project directory and the same editor across conversation changes", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], { replyText: "先验证首次接入，再验证返回对话时草稿有没有保留。\n\n**周三** 核对模型接入流程。\n\n**周五** 验证两段对话之间来回切换，文字和引用都回到原处。" });
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId } = page;
  const first = await seedWork(page, "把内测反馈整理成下周的计划"), other = await seedWork(page, "整理访谈纪要");
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await openWork(page, first);
  await evaluate(helpers);
  await waitFor("shown('[data-round]') && shown('[data-assistant-expand]')");
  await putInput(page, "保留我的草稿");
  await waitWork(page, first, view => view.work.draft === "保留我的草稿");
  const before = await evaluate("box()");
  const directory = await evaluate("one('[data-workspace]').dataset.directory");
  await click("[data-assistant-expand]");
  await waitFor(projectReceiver);
  const checkAxis = async () => {
    const centers = await evaluate<number[]>(`[".assistant-main", "[data-assistant-composer]"].map(selector => {
      const node = one(selector), r = bounds(selector), css = getComputedStyle(node);
      return (r.left + r.right + parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) - innerWidth) / 2;
    })`);
    assert.ok(centers.every(offset => Math.abs(offset) <= 1), `conversation and input offsets ${centers}`);
  };
  await checkAxis();
  await shot(page, "project");
  assert.equal(await evaluate("shown('.assistant-side')"), false, "an ordinary conversation keeps the column away until it is asked for");
  await click("[data-assistant-info-toggle]");
  await waitFor(`shown('.assistant-side') && shown('[data-directory-pane] [data-work-id="${other}"]') && shown('[data-assistant-info-toggle]')`);
  assert.equal(await evaluate(`bounds(".assistant-main").left >= bounds("[data-directory-pane]").right - 1
    && bounds(".assistant-main").right <= bounds(".assistant-side").left
    && bounds(".assistant-main").top >= bounds(".immersive-titlebar").bottom - 1
    && bounds(".assistant-main").bottom <= bounds("[data-assistant-composer]").top
    && bounds(".assistant-main").height > innerHeight - 180 && bounds(".assistant-main").width > bounds("[data-assistant-composer]").width`), true);
  const actions = `.assistant-directory [data-conversation="${other}"] button`;
  await click(actions);
  await click(".conversation-menu button:nth-child(2)");
  await waitFor(`one('.conversation-list h3').textContent === "已置顶" && one('.conversation-link').dataset.workId === "${other}"`);
  await click(actions);
  await click(".conversation-menu button:first-child");
  await waitFor("shown('[data-page-dialog=prompt] input')");
  await command("Input.insertText", { text: "首轮访谈纪要" }, sessionId);
  await click("[data-page-dialog=prompt] [type=submit]");
  await waitFor("one('.conversation-link').textContent==='首轮访谈纪要'");
  await click(actions);
  await click(".conversation-menu button:last-child");
  await click("[data-page-dialog=confirm] [type=submit]");
  await waitFor(`!one('[data-conversation="${other}"]') && shown('[data-archive-undo]')`);
  await click("[data-archive-undo]");
  await waitFor(`one('[data-assistant-head]').dataset.about==="${other}" && editor.value===""`);
  await click(`.assistant-directory [data-work-id="${first}"]`);
  await waitFor(`editor.value==="保留我的草稿"`);
  await click(actions);
  await click(".conversation-menu button:last-child");
  await click("[data-page-dialog=confirm] [type=submit]");
  await waitFor(`!one('[data-conversation="${other}"]')`);
  await click("[data-assistant-retract]");
  await click("[data-assistant-expand]");
  await click("[data-archives]");
  await waitFor("one('.conversation-list>button')?.innerText.includes('首轮访谈纪要')");
  await click(".conversation-list>button");
  await waitFor(`one('[data-assistant-head]').dataset.about==="${other}" && shown('.conversation-link')`);
  await click(".conversation-tools button:last-child");
  await command("Input.insertText", { text: "访谈" }, sessionId);
  await waitFor("document.querySelectorAll('.conversation-link').length === 1");
  await click(`.assistant-directory [data-work-id="${other}"]`);
  await waitFor(`one('[data-assistant-head]').dataset.about==="${other}" && editor.value===""`);
  await putInput(page, "另一份草稿");
  await click(`.assistant-directory [data-work-id="${first}"]`);
  await waitFor(`editor.value==="保留我的草稿" && shown("[data-round]")`);
  await click("[data-directory-toggle]");
  await click("[data-assistant-info-toggle]");
  await waitFor("!shown('.assistant-side') && !shown('.assistant-directory')");
  assert.ok(await evaluate("bounds('.assistant-main').width > innerWidth - 32"));
  await checkAxis();
  await shot(page, "focus");
  await click("[data-assistant-info-toggle]");
  await click("[data-directory-toggle]");
  await page.setViewport(1024, 760);
  await waitFor("shown('.assistant-directory') && shown('.assistant-side')");
  await shot(page, "laptop");
  await page.setViewport(820, 800);
  await waitFor("!shown('.assistant-side') && shown('.assistant-directory')");
  await click("[data-assistant-info-toggle]");
  await waitFor("shown('[data-info-context]')");
  await shot(page, "drawer");
  await page.setViewport(1440, 960);
  await waitFor("bounds('.assistant-main').width > 800");
  await click("[data-assistant-retract]");
  await waitFor("!one('.assistant-directory') && shown('[data-assistant-expand]')");
  assert.equal(await evaluate("shown('[data-assistant-composer] [data-composer-receiver]')"), false, "returning to the project removes the duplicate destination");
  assert.equal(await evaluate("one('[data-workspace]').dataset.directory"), directory);
  assert.deepEqual(await evaluate("box()"), before);
  assert.equal(await evaluate("editor===one('[data-assistant-composer] textarea') && editor.value==='保留我的草稿'"), true);
  assert.equal((await readWork(page, first)).work.draft, "保留我的草稿");
  await click("[data-assistant-more]");
  await click("[data-assistant-works-toggle]");
  await click(`[data-assistant-works] [data-work-id="${other}"]`);
  await waitFor("editor.value==='另一份草稿' && !shown('[data-assistant-works]')");
  assert.equal(page.model!.requests.length, 2);
});

async function replayBoard(page: SendBrowser) {
  await page.evaluate(`(() => {
    const session_id=sample.work.session_id, run_id=sample.rounds.at(-1).run_id;
    const task=(id,title,state)=>({id,title,state,generation:1,title_from:"ai",holder:{kind:"session",relation:"self",session_id},
      attempt:{session_id,run_id,commands:[],checkpoints:[]}});
    emitFrame({type:"board",board:{type:"view",view:{session_id,version:1,tasks:[
      task("read","核对访谈记录","done"),task("report","整理改进建议","running"),task("plan","确认下周排期","waiting")
    ]}}});
  })()`);
}

async function dismissShortList(page: SendBrowser, toggle: string) {
  await page.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, page.sessionId);
  const hitArea = () => page.evaluate<[number, number, number, number]>(`(() => {
    const { x, y, width, height } = bounds('${toggle}');
    return [x, y, width, height];
  })()`);
  const before = await hitArea();
  await page.click(toggle);
  await page.waitFor("shown('.assistant-directory .conversation-link') && !shown('.assistant-side')");
  const opened = await hitArea();
  assert.deepEqual(opened, before, "the close key stays where the directory was opened");
  assert.ok(opened[2] >= 44 && opened[3] >= 44, `touch target: ${opened}`);
  await page.command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 195, y: 420 }] }, page.sessionId);
  await page.command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, page.sessionId);
  await page.waitFor(`!shown('.assistant-directory') && document.activeElement === one('${toggle}')`);
  await page.command("Emulation.setTouchEmulationEnabled", { enabled: false }, page.sessionId);
}

test("a live board shares the column with references and context, then returns to the original floating tabs", { timeout: 90_000 }, async t => {
  const page = await replayWork(t);
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await evaluate(helpers);
  await replayBoard(page);
  await waitFor("shown('.assistant-side [data-task=plan]')");
  const before = await evaluate("box()");
  await click("[data-assistant-expand]");
  await shot(page, "board");
  await waitFor(`shown('.assistant-side [data-task=plan]') && shown('[data-assistant-block=references]') && shown('[data-info-context]')`);
  await click(".assistant-board .assistant-block-head");
  await waitFor("!shown('[data-task=plan]') && shown('[data-info-context]')");
  await click(".assistant-board .assistant-block-head");
  await click("[data-task=report]");
  await waitFor("one('[data-task=report]').getAttribute('aria-current') && shown('.assistant-records')");
  await click(".assistant-records [data-current] [data-record-close]");
  await page.setViewport(390, 844, true);
  await waitFor("shown('[data-assistant-retract]') && !shown('.assistant-directory') && !shown('.assistant-side')");
  await shot(page, "phone");
  await click("[data-assistant-info-toggle]");
  await waitFor("shown('[data-task=plan]')");
  await dismissShortList(page, ".arrival-titlebar [aria-controls=assistant-directory]");
  await click(".arrival-titlebar [aria-controls=assistant-directory]");
  await waitFor("shown('.assistant-directory') && !shown('.assistant-side')");
  await shot(page, "list");
  await click(".assistant-directory .conversation-link");
  await waitFor("!shown('.assistant-directory') && shown('[data-round]')");
  await page.setViewport(1440, 960);
  await waitFor("shown('.assistant-side') && shown('.assistant-directory')");
  await click("[data-assistant-retract]");
  await waitFor("shown('.assistant-board-tabs') && !shown('[data-info-context]')");
  await shot(page, "floating");
  assert.deepEqual(await evaluate("box()"), before);
  assert.deepEqual(await evaluate("[connections, liveConnections]"), [1, 1]);
});

test("references open in the real file reader and return to the same maximized conversation", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], { replyText: "访谈中提到的两个问题都可以复现。先核对接入步骤，再测跨会话恢复。" });
  if (!page) return;
  const { click, command, navigate, sessionId, evaluate, waitFor } = page;
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await evaluate(helpers);
  await putInput(page, "整理内测遇到的问题", "首轮访谈纪要");
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor("one('[data-assistant-thread]').innerText.includes('先核对接入步骤')", 25000);
  await click("[data-assistant-expand]");
  await click("[data-assistant-info-toggle]");
  const reference = "[data-assistant-block=references] button.assistant-item-title";
  // What was read and made is named in the conversation already: beside it the list is one line and a count until it is opened.
  await waitFor("shown('[data-assistant-block=references] summary') && one('[data-assistant-block=references] .assistant-block-badge').textContent === '1'");
  assert.equal(await evaluate(`shown('${reference}')`), false, "the list beside the conversation starts as one line");
  await click("[data-assistant-block=references] summary");
  await waitFor(`shown('${reference}')`);
  await shot(page, "references");
  await click(reference);
  const back = "[data-side-files-preview][data-returnable] [data-side-files-action=back]";
  await waitFor(`shown('${back}') && one('[data-side-files-body]').innerText.includes("首轮访谈纪要的正文")`);
  await shot(page, "preview");
  await click(back);
  await waitFor(`shown('${reference}') && document.activeElement === one('${reference}') && shown('[data-assistant-retract]')`);
  await click(reference);
  await waitFor(`shown('${back}')`);
  await click("[data-assistant-info-toggle]");
  await waitFor(`!shown('${back}') && shown('${reference}') && document.activeElement === one('${reference}')`);
  await click(reference);
  await waitFor(`shown('${back}')`);
  await click("[data-side-block=files] [data-side-close]");
  await waitFor(`!shown('${back}') && shown('${reference}') && shown('[data-assistant-retract]')`);
  await click(".conversation-tools button:first-child");
  await waitFor("one('[data-assistant-head]').dataset.about==='new' && !one('[data-round]') && !one('[data-assistant-block=references] button.assistant-item-title')");
  await putInput(page, "这份新草稿", "验收清单");
  await waitFor("one('[data-assistant-block=references]').innerText.includes('验收清单')");
  await click(".assistant-workspace-tab");
  await waitFor("shown('[data-assistant-expand]') && !one('.assistant-directory')");
  assert.equal(await evaluate("editor.value"), "这份新草稿");
  assert.ok(await evaluate("shown('[data-assistant-context-strip]') && one('[data-assistant-context-strip]').innerText.includes('验收清单')"));
  assert.equal(page.model!.requests.length, 1);
});

test("the smaller floating menu opens the project workspace and Escape unwinds only its front layer", { timeout: 90_000 }, async t => {
  const page = await replayWork(t, "project");
  if (!page) return;
  const { click, command, sessionId, evaluate, waitFor } = page;
  const escape = async () => {
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  };
  await evaluate(helpers);
  await page.setViewport(1024, 768);
  await waitFor("shown('[data-assistant-side-toggle]') && !shown('[data-assistant-expand]')");
  await click("[data-assistant-more]");
  await click("[data-assistant-expand-menu]");
  await waitFor("shown('.assistant-directory') && !shown('.assistant-side')");
  await click("[data-assistant-info-toggle]");
  await waitFor("shown('[data-info-context]')");
  const text = "访谈记录已核对完，最影响首次使用的是两件事。\n\n1. **模型接入**\n首次配置时，用户不知道从哪里获取密钥。\n2. **草稿恢复**\n切换对话后，用户会担心未发送的内容丢失。\n\n建议周三验收接入流程，周五验收草稿恢复。这个排期合适吗？";
  const html = assistantTextHtml(text, [], pageText("zh"));
  await evaluate(`(() => {
    const round = sample.rounds.at(-1);
    round.turns = [round.turns[0], ${JSON.stringify({ turn_id: "progress", kind: "assistant", text, html, sequence: 2 })}];
    sample.objects = [{relation:"material", subject:{kind:"interview",id:"notes"}, title:"首轮访谈纪要", state:"current",
      recorded_revision:null, current_revision:null, recorded_at:round.started_at, open:{surface:"notes",id:"notes"}}];
    snapshot();
  })()`);
  await replayBoard(page);
  const source = "[data-assistant-block=references] button.assistant-item-title";
  await waitFor("shown('[data-assistant-block=references] summary')");
  if (!await evaluate(`shown('${source}')`)) await click("[data-assistant-block=references] summary");
  await waitFor(`shown('${source}') && shown('[data-task=plan]') && one('[data-assistant-thread]').innerText.includes('这个排期合适吗')`);
  assert.ok(await evaluate("bounds('[data-task=plan]').bottom < bounds('[data-assistant-block=references]').top"));
  assert.equal(await evaluate("shown('[data-card-ask][data-tone=done]')"), false, "beside the conversation its own card says how it stands, never that the matter is finished (decision 120)");
  await shot(page, "project-board");
  await click(source);
  const back = "[data-side-files-preview][data-returnable] [data-side-files-action=back]";
  await waitFor(`shown('${back}') && one('[data-side-files-title]').innerText.includes('首轮访谈纪要') && shown('[data-assistant-retract]')`);
  await click(back);
  await waitFor(`shown('${source}') && document.activeElement === one('${source}') && shown('[data-task=plan]')`);
  await click("[data-directory-toggle]");
  await click("[data-assistant-more]");
  await click("[data-assistant-works-toggle]");
  await waitFor("shown('.assistant-directory') && !shown('[data-assistant-works]')");
  await click("[data-assistant-info-toggle]");
  await click("[data-assistant-more]");
  await click("[data-info-details-open]");
  await waitFor("shown('[data-info-details]')");
  await escape();
  await waitFor("!shown('[data-info-details]') && shown('[data-assistant-retract]')");
  await page.setViewport(390, 844, true);
  await waitFor("!shown('.assistant-directory') && !shown('.assistant-side')");
  await click("[data-directory-toggle]");
  await waitFor("shown('[data-directory-pane] .conversation-link')");
  await escape();
  await waitFor("!shown('.assistant-directory') && shown('.assistant-main')");
  await click("[data-assistant-info-toggle]");
  await waitFor("shown('[data-info-context]')");
  await escape();
  await waitFor("!shown('.assistant-side') && shown('[data-assistant-retract]')");
  await click("[data-assistant-composer] textarea");
  await escape();
  await waitFor("shown('[data-assistant-side-toggle]') && !one('.assistant-directory')");
  assert.deepEqual(await evaluate("[connections, liveConnections]"), [1, 1]);
});

async function pressKey(page: SendBrowser, key: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) {
  for (const type of ["keyDown", "keyUp"])
    await page.command("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers }, page.sessionId);
}

async function conversations(t: Parameters<typeof sendBrowser>[0], place: "project" | "pages" | "chooser" = "project") {
  const page = await sendBrowser(t, true, place === "pages" ? ["pages"] : [], { replyText: "青松谷访谈纪要" });
  if (!page) return;
  const scope = place === "chooser" ? "personal" : "project";
  const first = await seedWork(page, "访谈准备", scope), second = await seedWork(page, "工作计划", scope);
  if (place === "chooser") await page.reloadPage();
  else await page.navigate(() => page.command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, page.sessionId));
  await page.waitFor("document.querySelector('[data-assistant-composer] textarea')");
  if (place === "pages") await page.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("pages")}"]`);
  await openWork(page, first);
  await page.evaluate(helpers);
  await page.waitFor("shown('[data-round]') && shown('[data-assistant-expand]')");
  await page.click("[data-assistant-expand]");
  await page.waitFor(`shown('[data-conversation="${second}"] .conversation-link')`);
  return { page, first, second };
}

const row = (id: string) => `[data-conversation="${id}"]`;
async function archiveWork(page: SendBrowser, id: string) {
  await page.click(row(id) + " button");
  await page.click(".conversation-menu button:last-child");
  await page.click("[data-page-dialog=confirm] [type=submit]");
  await page.waitFor(`!one('${row(id)}') && shown('[data-archive-undo]')`);
}

test("restoring a conversation preserves both kinds of pending material, and it goes on by what the person sends next", { timeout: 90_000 }, async t => {
  const setup = await conversations(t);
  if (!setup) return;
  const { page, first, second } = setup;
  const { waitFor, click, evaluate } = page;
  await putInput(page, "请核对两份资料", "待发文字");
  await waitWork(page, first, v => v.work.draft === "请核对两份资料");
  // A page reference must survive on its own, even when no uploaded file holds this editor.
  const reference = "one('[data-assistant-context-strip]').innerText.includes('待发文字')";
  await waitFor(reference);
  await archiveWork(page, first);
  await click("[data-archive-undo]");
  await waitFor("editor.value==='请核对两份资料' && shown('[data-round]')");
  assert.ok(await evaluate(reference), "the restored draft still includes the page material before any file is attached");
  await evaluate(`(() => {
    const data = new DataTransfer();
    data.items.add(new File(["本地附件正文"], "核对.txt", { type:"text/plain" }));
    editor.dispatchEvent(new ClipboardEvent("paste", { bubbles:true, clipboardData:data }));
  })()`);
  const both = reference + " && one('[data-assistant-composer] .mw-upload:not(.is-reading)')?.textContent.includes('核对.txt')";
  await waitFor(both);
  await archiveWork(page, first);
  await click("[data-archive-undo]");
  await waitFor("editor.value==='请核对两份资料' && shown('[data-round]')");
  assert.ok(await evaluate(both));
  assert.equal((await readWork(page, first)).rounds.length, 1);
  await click(row(second) + " a");
  await waitFor("editor.value===''");
  assert.equal(await evaluate("shown('[data-assistant-composer] .mw-upload') || shown('[data-assistant-context-strip]')"), false);
  await click(row(first) + " a");
  await waitFor(both);
  await archiveWork(page, first);
  await click(".assistant-workspace-tab");
  await click("[data-assistant-expand]");
  await click("[data-archives]");
  await waitFor("shown('.conversation-list>button')");
  await click(".conversation-list>button");
  await waitFor("editor.value==='请核对两份资料'");
  assert.ok(await evaluate(both));
  assert.equal(page.model!.requests.length, 2);
  // Brought back from the archive, it goes on by what the person sends: nothing is asked of them first.
  await click("[data-assistant-composer] [data-composer-send]");
  await waitWork(page, first, v => v.rounds.length === 2 && v.work.state === "completed");
  const round = (await readWork(page, first)).rounds[1]!;
  assert.equal(round.text, "请核对两份资料");
  assert.deepEqual(round.materials.map(item => item.title).sort(), ["待发文字", "核对.txt"].sort());
  const search = (query: string) => evaluate(`fetch('/api/assistant/works/search', {
    method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ query: ${JSON.stringify(query)}, archived: false })
  }).then(r => r.json())`);
  assert.deepEqual(await search("两份资料"), { items: [first], next_cursor: null });
  assert.deepEqual(await search("本地附件正文"), { items: [], next_cursor: null });
  assert.deepEqual(await search("待发文字的正文"), { items: [], next_cursor: null });
  await archiveWork(page, first);
  await click("[data-archive-undo]");
  await waitFor("shown('[data-round]')");
  await page.reloadPage();
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await openWork(page, first);
  await evaluate(helpers);
  await click("[data-assistant-expand]");
  await waitFor(`shown('[data-round]')`);
  assert.equal(page.model!.requests.length, 3);
});

for (const place of ["chooser", "pages"] as const) test(`assistant history and close shortcuts leave the underlying ${place} and navigation untouched`, { timeout: 90_000 }, async t => {
  const setup = await conversations(t, place);
  if (!setup) return;
  const { page, first, second } = setup;
  const { waitFor, click, evaluate } = page;
  const current = "one('[data-titlebar-tabs] [data-tab-id][aria-current]')?.dataset.tabId";
  const behind = await evaluate(current);
  if (place === "pages") assert.ok(behind);
  else assert.ok(await evaluate("shown('.arrival-titlebar [data-workspace-history=back] svg')"));
  const back = "[data-workspace-history=back]", forward = "[data-workspace-history=forward]";
  const mac = await evaluate("navigator.platform.includes('Mac')");
  assert.ok(await evaluate(`one('${back}').disabled`));
  await putInput(page, "未发送的提纲");
  await waitWork(page, first, view => view.work.draft === "未发送的提纲");
  await click(row(second) + " a");
  await waitFor("editor.value==='' && shown('[data-round]')");
  assert.ok(await evaluate(`shown('${row(first)} [data-conversation-draft]')`));
  await click(back);
  await waitFor("editor.value==='未发送的提纲' && shown('[data-assistant-retract]')");
  await click(forward);
  await waitFor(`one('[data-assistant-head]').dataset.about==='${second}'`);
  await evaluate(`one('${back}').focus()`);
  if (mac) await pressKey(page, "[", "BracketLeft", 219, 4);
  else await pressKey(page, "ArrowLeft", "ArrowLeft", 37, 1);
  await waitFor("editor.value==='未发送的提纲'");
  await evaluate(`one('${forward}').focus()`);
  if (mac) await pressKey(page, "]", "BracketRight", 221, 4);
  else await pressKey(page, "ArrowRight", "ArrowRight", 39, 1);
  await waitFor(`one('[data-assistant-head]').dataset.about==='${second}'`);
  assert.equal(await evaluate(current), behind);
  await click("[data-assistant-retract]");
  await click("[data-assistant-expand]");
  await click(row(first) + " a");
  await waitFor("editor.value==='未发送的提纲'");
  await pressKey(page, "w", "KeyW", 87, mac ? 4 : 2);
  await waitFor("!one('.assistant-directory') && shown('[data-assistant-expand]')");
  assert.equal(await evaluate(current), behind);
  if (place === "pages") assert.equal(await evaluate(`one('${back}').disabled`), false);
  else assert.ok(await evaluate("shown('.chooser') && !one('[data-workspace-history]')"));
  assert.equal(await evaluate("editor.value"), "未发送的提纲");
});

test("directory searches visible replies, including archives, and drops stale matches", { timeout: 90_000 }, async t => {
  const setup = await conversations(t);
  if (!setup) return;
  const { page, first, second } = setup;
  const { waitFor, click, command, sessionId, evaluate } = page;
  await archiveWork(page, second);
  await click(".conversation-tools button:last-child");
  const enter = async (query: string) => {
    await evaluate("one('.conversation-tools input').select()");
    await command("Input.insertText", { text: query }, sessionId);
  };
  await enter("青松谷");
  await waitFor(`shown('${row(first)}') && one('.conversation-list').getAttribute('aria-busy')!=='true'`);
  assert.equal(await evaluate("document.querySelectorAll('.conversation-link').length"), 1);
  await enter("不存在的地点");
  await waitFor("!one('.conversation-link') && one('.conversation-list').getAttribute('aria-busy')!=='true'");
  await click("[data-archives]");
  await waitFor("shown('.conversation-list>button')");
  await enter("青松谷");
  await waitFor("shown('.conversation-list>button') && one('.conversation-list').getAttribute('aria-busy')!=='true'");
  assert.ok(await evaluate("one('.conversation-list>button').innerText.includes('工作计划')"));
  // Keep one real result in flight while a newer search completes.
  await evaluate(`(() => {
    const original = window.fetch;
    window.fetch = async (url, init) => {
      if (!new URL(url instanceof Request ? url.url : url, location.href).pathname.endsWith('/api/assistant/works/search'))
        return original(url, init);
      window.fetch = original;
      const data = await (await original(url, init)).json();
      window.oldMatches = data.items;
      await new Promise(resolve => { window.returnOldMatches = resolve; });
      return Response.json(data);
    };
  })()`);
  await enter("访谈");
  await waitFor("!!window.returnOldMatches");
  assert.deepEqual(await evaluate("window.oldMatches"), [second]);
  await enter("无关文字");
  await waitFor("!one('.conversation-list>button') && one('.conversation-list').getAttribute('aria-busy')!=='true'");
  await evaluate("window.returnOldMatches(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  assert.equal(await evaluate("shown('.conversation-list>button')"), false);
  await enter("计划");
  await waitFor("shown('.conversation-list>button') && one('.conversation-list').getAttribute('aria-busy')!=='true'");
  await pressKey(page, "Escape", "Escape", 27);
  assert.ok(await evaluate("shown('.assistant-directory') && !shown('.conversation-tools input')"));
});

test("keyboard focus stays in the front drawer and Escape returns to its trigger", { timeout: 90_000 }, async t => {
  const setup = await conversations(t);
  if (!setup) return;
  const { page } = setup;
  await page.setViewport(390, 844, true);
  await page.waitFor("!shown('.assistant-directory') && !shown('.assistant-side')");
  await dismissShortList(page, "[data-directory-toggle]");
  for (const [trigger, drawer] of [["[data-directory-toggle]", ".assistant-directory"], ["[data-assistant-info-toggle]", ".assistant-side"]] as const) {
    await page.click(trigger);
    await page.waitFor(`shown('${drawer}')`);
    for (const shift of [0, 1, 1, 0, 0, 0, 0, 0, 0, 0]) {
      await pressKey(page, "Tab", "Tab", 9, shift);
      assert.ok(await page.evaluate(`one('${drawer}').contains(document.activeElement)`));
    }
    await pressKey(page, "Escape", "Escape", 27);
    await page.waitFor(`!shown('${drawer}') && document.activeElement===one('${trigger}') && shown('[data-assistant-retract]')`);
  }
});

// The greeting hides the thread without taking its room, so "shown" also asks whether it can be seen.
const talkHelpers = helpers + `;
  window.shown = selector => !!one(selector)?.checkVisibility({ visibilityProperty: true });
  window.capsule = "[data-assistant-island]";`;
/** The input's edges and the words' edges, within a pixel. */
const aligned = `(() => { const column = one(".assistant-main"), style = getComputedStyle(column), box = column.getBoundingClientRect(), input = bounds(capsule);
  return Math.abs(box.left + parseFloat(style.paddingLeft) - input.left) < 1.5 && Math.abs(box.right - parseFloat(style.paddingRight) - input.right) < 1.5; })()`;
const started = "document.body.hasAttribute('data-assistant-start')";
const atFoot = "innerHeight - bounds(capsule).bottom < 30";
const send = "[data-assistant-composer] [data-composer-send]";

async function project(page: SendBrowser) {
  // On a wide empty Home the centered input has no bar keys (decision 147). Open the sheet from the narrow bar, then maximize at desktop width.
  await page.setViewport(760, 960);
  await page.navigate(() => page.command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, page.sessionId));
  await page.waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await page.evaluate(talkHelpers);
  if (!await page.evaluate("shown('[data-assistant-panel]')")) await page.click(".work-expand");
  await page.waitFor("shown('[data-assistant-panel]')");
  await page.setViewport(1440, 960);
  await page.waitFor("shown('[data-assistant-expand]') && !document.body.hasAttribute('data-home-start')");
}
async function maximize(page: SendBrowser) {
  if (!await page.evaluate("shown('[data-assistant-expand]')")) await page.click(".work-expand");
  await page.waitFor("shown('[data-assistant-expand]')");
  await page.click("[data-assistant-expand]");
}

test("WLN-41: the app mark stays centered above the greeting, leaving the input and narrow windows clear", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true);
  if (!page) return;
  await project(page);
  await page.waitFor("one('[data-work-line]')");
  await maximize(page);
  for (const [width, height, theme] of [[1440, 900, "light"], [390, 844, "dark"], [320, 540, "light"]] as const) {
    await page.setViewport(width, height, width < 700);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, page.sessionId);
    await page.waitFor(`${started} && document.documentElement.dataset.resolvedTheme === "${theme}" && shown('.talk-greeting') && shown('.talk-hello svg')`);
    assert.equal(await page.evaluate(`(() => {
      const mark = bounds('.talk-hello svg'), greeting = bounds('.talk-greeting');
      return mark.width > 0 && Math.abs(mark.width - mark.height) < 1
        && Math.abs(mark.left + mark.right - greeting.left - greeting.right) < 2
        && mark.top >= bounds('.immersive-titlebar').bottom && mark.bottom <= greeting.top
        && greeting.bottom <= bounds(capsule).top && document.documentElement.scrollWidth <= innerWidth;
    })()`), true, `the Molis Work mark and greeting fit at ${width}px`);
    assert.equal(await page.evaluate(projectReceiver), true, `a new conversation shows the current project at ${width}px`);
    await shot(page, "greeting-" + width + "-" + theme);
  }
  await page.setViewport(680, 420);
  await page.waitFor("!shown('.talk-hello svg') && shown(capsule)");
});

test("WLN-41/42: one input greets in the middle, keeps its place until the first message is accepted, then reads along the words", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], { replyText: "小时候，我总爱盯着家里的落地扇。\n\n那个时候，一个下午好像怎么也过不完。" });
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  const old = await seedWork(page, "内测反馈复盘");
  await project(page);
  await page.waitFor("one('[data-work-line]')");
  await maximize(page);
  await waitFor(`${started} && shown('.talk-greeting') && !shown('.assistant-head')`);
  assert.equal(await evaluate("document.activeElement === editor"), true, "typing can begin at once");
  assert.equal(await evaluate("document.querySelectorAll('[data-assistant-composer] textarea').length"), 1);
  const middle = await evaluate<{ top: number; bottom: number; height: number }>("(() => { const { top, bottom } = bounds(capsule); return { top, bottom, height: innerHeight }; })()");
  assert.ok(middle.top > middle.height * .4 && middle.bottom < middle.height * .7, `the input stands in the middle: ${JSON.stringify(middle)}`);
  await shot(page, "new");
  // The greeting stays where it was while a draft grows below it.
  const greeting = await evaluate("bounds('.talk-greeting').top");
  await putInput(page, "第一行\n第二行\n第三行");
  assert.equal(await evaluate("bounds('.talk-greeting').top"), greeting);
  assert.equal(await evaluate(`${started} && shown('.talk-greeting')`), true);
  const requests = page.model!.requests.length;
  await putInput(page, "写一段三十秒的开场白");
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await click(send);
    const sent = await barrier.next();
    await waitFor("one('[data-assistant-thread]').innerText.includes('写一段三十秒的开场白')");
    assert.ok(await evaluate(`${started} && bounds(capsule).top === ${middle.top}`), "the input waits in the middle until the message is accepted");
    assert.equal(await evaluate("shown('.talk-greeting')"), false);
    await barrier.release(sent);
  } finally { await barrier.close(); }
  await waitFor(`!${started} && ${atFoot}`);
  await waitFor("one('[data-assistant-thread]').innerText.includes('落地扇')", 25_000);
  assert.equal(await evaluate("editor === one('[data-assistant-composer] textarea') && document.querySelectorAll('.mw-composer textarea:not([hidden])').length === 1"), true, "the same editor, and no second one");
  assert.equal(page.model!.requests.length, requests + 1);
  assert.ok(await evaluate(aligned));
  // A short draft is one row; more words raise it.
  const single = await evaluate<number>("one(capsule).offsetHeight");
  await putInput(page, "短消息");
  assert.equal(await evaluate("one(capsule).offsetHeight"), single);
  await putInput(page, "第一行\n第二行\n第三行");
  await waitFor(`one(capsule).offsetHeight > ${single + 40} && ${atFoot} && bounds('[data-assistant-thread]').bottom <= bounds(capsule).top`);
  await putInput(page, "");
  await shot(page, "chat");
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 640]] as const) {
    await page.setViewport(width, height, width < 700);
    await waitFor(`${aligned} && ${atFoot} && bounds(capsule).left >= 0 && bounds(capsule).right <= innerWidth`);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `${width}px has no sideways scroll`);
    // The bar's own keys give the input its place.
    await waitFor(`["[data-composer-add]", "[data-composer-send]"].every(key => { const { x, y, width, height } = bounds("[data-assistant-composer] " + key);
      return document.elementFromPoint(x + width / 2, y + height / 2)?.closest("[data-assistant-composer]"); })`);
    await shot(page, "chat-" + width);
  }
  await page.setViewport(1440, 900);
  // Either side opens and closes: the words and the input go together.
  for (const key of ["[data-assistant-info-toggle]", "[data-directory-toggle]", "[data-assistant-info-toggle]", "[data-directory-toggle]"]) {
    await click(key);
    await waitFor(aligned);
  }
  // An existing conversation is read, never greeted.
  await click(`.assistant-directory [data-work-id="${old}"]`);
  await waitFor(`one('[data-assistant-head]').dataset.about === '${old}' && !${started} && shown('[data-round]') && ${atFoot}`);
  await click(".conversation-tools button:first-child");
  await waitFor(`${started} && shown('.talk-greeting')`);
  // The circle is here as everywhere: what waits elsewhere is found from the largest conversation too (decision 125).
  assert.ok(await evaluate("shown('[data-work-state]') && bounds('[data-work-state]').right <= bounds('[data-composer-add]').left + 1"));
  assert.ok(await evaluate("parseFloat(getComputedStyle(one('[data-work-pop]')).maxHeight) <= bounds(capsule).top - bounds('.immersive-titlebar').bottom"), "its list has only the room above the input");
  // A tall draft with files in a small window keeps Send in reach, and the greeting gives way.
  await page.setViewport(320, 400, true);
  const draft = Array.from({ length: 12 }, (_, at) => "第 " + (at + 1) + " 行").join("\n");
  await putInput(page, draft, "首轮访谈纪要");
  await evaluate(`(() => { const data = new DataTransfer(); for (const name of ["核对.txt", "排期.txt"]) data.items.add(new File(["附件正文"], name, { type: "text/plain" })); editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data })); })()`);
  await waitFor("document.querySelectorAll('[data-assistant-composer] .mw-upload:not(.is-reading)').length === 2");
  // Kept in the middle, this one would end below the window.
  assert.ok(await evaluate("(innerHeight - 48) * .41 + 48 + one(capsule).offsetHeight > innerHeight"));
  await waitFor(`bounds("${send}").bottom <= innerHeight && bounds(capsule).top >= bounds(".immersive-titlebar").bottom - 1`);
  assert.equal(await evaluate("shown('.talk-greeting') && bounds('.talk-hello').top < bounds('.immersive-titlebar').bottom"), false);
  const reachable = (selector: string) => `(() => {
    const key = one("${selector}"), { x, y, width, height } = key.getBoundingClientRect();
    return key.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })()`;
  const file = "[data-assistant-composer] .mw-upload";
  for (const landscape of [false, true]) {
    if (landscape) await page.setViewport(400, 320, true);
    await waitFor(reachable(send));
    for (const at of ["first", "last"]) {
      const key = `${file}:${at}-child [data-composer-remove]`;
      await evaluate(`one("${key}").focus()`);
      await waitFor(reachable(key));
    }
    assert.equal(await evaluate("editor.value"), draft);
  }
  await click(`${file}:last-child [data-composer-remove]`);
  await waitFor(`document.querySelectorAll("${file}").length === 1 && ${reachable(send)}`);
  await page.setViewport(320, 640, true);
  await click(`${file} [data-composer-remove]`);
  await waitFor(`!one("${file}") && ${reachable(send)}`);
  assert.equal(await evaluate("editor.value"), draft);
});

test("WLN-41: a suggestion only fills the draft, and leaves once there is one", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, []);
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await project(page);
  await evaluate(`document.addEventListener("molis:assistant-starters-request", event => queueMicrotask(() => document.dispatchEvent(new CustomEvent("molis:assistant-starters", { detail: { request_id: event.detail.request_id, items: [] } }))))`);
  await evaluate(`(() => { const page = document.createElement("div"); page.style.cssText = "position:fixed;width:8px;height:8px"; page.dataset.assistantContext = JSON.stringify({ plugin_id: "sample", surface: "sample" }); document.body.append(page); })()`);
  await maximize(page);
  await waitFor(`${started} && shown('.talk-offers button')`);
  await shot(page, "suggestions");
  const label = await evaluate("one('.talk-offers button').textContent.trim()");
  await click(".talk-offers button");
  await waitFor("editor.value.length > 0 && !shown('.talk-offers')");
  const suggestion = await evaluate("editor.value"), words = "只看  北区，保留原数字";
  await putInput(page, words);
  await click("[data-assistant-composer] [data-composer-add]");
  const command = `[...document.querySelectorAll('[data-assistant-composer] [data-composer-command]')].find(row => row.textContent.includes(${JSON.stringify(label)}))`;
  await waitFor(`Boolean(${command})`);
  await evaluate(`${command}.click()`);
  assert.equal(await evaluate("editor.value"), words + "\n" + suggestion);
  assert.equal(await evaluate(started), true);
  assert.equal(page.model!.requests.length, 0);
  await putInput(page, "");
  await waitFor("shown('.talk-offers button')");
});

test("WLN-44: with no usable model the words stay in the input with the reason beside them, and nothing sends itself", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, false, []);
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await project(page);
  await maximize(page);
  await waitFor(started);
  await evaluate("window.posts = []; const real = fetch; window.fetch = (input, init) => { if (String(input?.url ?? input).endsWith('/api/assistant/send')) posts.push(init?.body); return real(input, init); }");
  await putInput(page, "你好");
  await evaluate(`(() => { const data = new DataTransfer(); data.items.add(new File(["附件正文"], "核对.txt", { type: "text/plain" })); editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data })); })()`);
  await waitFor("one('[data-assistant-composer] .mw-upload:not(.is-reading)')?.textContent.includes('核对.txt')");
  await click(send);
  await waitFor("shown('.talk-unsent a[href]')");
  const kept = "editor.value === '你好' && one('[data-assistant-composer] .mw-upload')?.textContent.includes('核对.txt')";
  assert.ok(await evaluate(kept), "the words and the file are still in the input");
  assert.ok(await evaluate(`${started} && !one('.assistant-problem')`), "said once, beside the input");
  assert.equal(await evaluate("one('.talk-unsent a[href]').getAttribute('href')"), "/settings/models");
  assert.ok(await evaluate("Math.abs(bounds('.talk-unsent').top - bounds(capsule).bottom) < 24"));
  assert.equal(await evaluate("shown('.talk-unsent [data-molis-call-id]')"), false);
  await click(".talk-unsent__key");
  await waitFor("shown('.talk-unsent [data-molis-call-id]')");
  await shot(page, "unsent");
  // The floating sheet says it in the thread, as it always has. Maximizing brings it back to the input.
  await click(".assistant-workspace-tab");
  await waitFor(`shown('.assistant-problem') && !one('.talk-unsent') && ${kept}`);
  await maximize(page);
  await waitFor(`shown('.talk-unsent') && !one('.assistant-problem') && ${kept}`);
  // A model becoming available clears the reason and leaves sending to the person.
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:model-ready'))");
  await waitFor("!shown('.talk-unsent')");
  assert.ok(await evaluate(kept));
  assert.equal(await evaluate("posts.length"), 1);
  // A refusal that arrives late does not touch what was written since.
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await click(send);
    const sent = await barrier.next();
    await putInput(page, "后来写的一句");
    await barrier.release(sent);
    await waitFor("shown('.talk-unsent a[href]')");
    assert.equal(await evaluate("editor.value"), "后来写的一句");
    assert.equal(await evaluate("posts.length"), 2);
  } finally { await barrier.close(); }
});

test("WLN-43: the column opens by itself only for a conversation that came with tasks, and stays as the person left it", { timeout: 90_000 }, async t => {
  const page = await replayWork(t, "project");
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await evaluate(talkHelpers);
  const board = (tasks: string[]) => evaluate(`(() => { const session_id = sample.work.session_id, run_id = sample.rounds.at(-1).run_id;
    emitFrame({ type: "board", board: { type: "view", view: { session_id, version: Date.now(), tasks: ${JSON.stringify(tasks)}.map((title, at) => ({ id: "task-" + at, title, state: at ? "running" : "waiting", generation: 1, title_from: "ai",
      holder: { kind: "session", relation: "self", session_id }, attempt: { session_id, run_id } })) } } }); })()`);
  await board(["确认下周排期", "整理改进建议"]);
  await waitFor("shown('[data-task=task-0]')");
  const before = await evaluate("box()");
  await click("[data-assistant-expand]");
  await waitFor(`shown('.assistant-side [data-task=task-0]') && ${aligned} && bounds(capsule).right < bounds('.assistant-side').left`);
  await shot(page, "tasks");
  await click("[data-assistant-info-toggle]");
  await waitFor(`!shown('.assistant-side') && ${aligned}`);
  await board(["确认下周排期", "整理改进建议", "约下一轮访谈"]);
  await waitFor("one('[data-task=task-2]')");
  assert.equal(await evaluate("shown('.assistant-side')"), false, "news of the tasks does not open what the person closed");
  await click("[data-assistant-retract]");
  await waitFor("shown('[data-assistant-expand]')");
  await board(["确认下周排期", "整理改进建议"]);
  await waitFor("!one('[data-task=task-2]')");
  assert.deepEqual(await evaluate("box()"), before, "the floating sheet comes back exactly as it was");
  await click("[data-assistant-expand]");
  await waitFor("shown('[data-assistant-retract]')");
  assert.equal(await evaluate("shown('.assistant-side')"), false, "their choice holds for this conversation");
  // Each conversation keeps its own choice.
  const first = await evaluate<string>("one('[data-assistant-head]').dataset.about");
  await click(".conversation-tools button:first-child");
  await waitFor(started);
  await click("[data-assistant-info-toggle]");
  await waitFor("shown('.assistant-side')");
  await click(`.assistant-directory [data-work-id="${first}"]`);
  await waitFor(`one('[data-assistant-head]').dataset.about === '${first}' && !${started} && shown('[data-round]')`);
  assert.equal(await evaluate("shown('.assistant-side')"), false);
  // What waits for the person is marked on the key, and is there when the column opens.
  await evaluate(`sample.memory_candidates = [{ candidate_id: "remember", version: 1, text: "周五验收", why: "这段对话里说的", spaces: ["*"], held: null }]; snapshot()`);
  await waitFor("document.body.hasAttribute('data-assistant-attention')");
  assert.notEqual(await evaluate("getComputedStyle(one('[data-assistant-info-toggle]'), '::after').content"), "none");
  await click("[data-assistant-info-toggle]");
  await waitFor("shown('.info-pane [data-assistant-block=attention]') && one('.info-pane [data-assistant-block=attention]').innerText.includes('周五验收')");
  await shot(page, "attention");
  await evaluate("sample.memory_candidates = []; snapshot()");
  await click("[data-assistant-info-toggle]");
  await waitFor("!shown('.assistant-side')");
  // Reading back is left alone when more arrives, whichever side opens or closes.
  const thread = "one('[data-assistant-thread]')";
  const say = (more: string) => evaluate(`(() => { const round = sample.rounds.at(-1), text = "把访谈原话逐条核对一遍。\\n\\n".repeat(60) + ${JSON.stringify(more)};
    round.turns = [round.turns[0], { turn_id: "long", kind: "assistant", text, html: text.split("\\n\\n").map(line => "<p>" + line + "</p>").join(""), sequence: 2 }]; snapshot(); })()`);
  await say("第一段");
  await waitFor(`${thread}.scrollHeight > ${thread}.clientHeight + 900`);
  await evaluate(`${thread}.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 })); ${thread}.scrollTop = 400`);
  await waitFor(`${thread}.scrollTop === 400 && ${thread}.dataset.follow === "detached"`);
  await say("第二段刚刚写完");
  await waitFor(`${thread}.innerText.includes("第二段刚刚写完")`);
  assert.equal(await evaluate(`${thread}.scrollTop`), 400, "a new reply does not pull the reader down");
  await click("[data-directory-toggle]");
  await waitFor(aligned);
  assert.equal(await evaluate(`${thread}.scrollTop`), 400);
  // However the column opens, the bar's keys leave the input its place, and come back with the room.
  await page.setViewport(1024, 768);
  await waitFor("!shown('.assistant-side') && !shown('.assistant-directory') && shown('.mw-bar-circles')");
  await click("[data-assistant-more]");
  await click("[data-info-details-open]");
  await waitFor(`shown("[data-info-details]") && ${aligned} && !shown(".mw-bar-circles") && one(capsule).contains(document.elementFromPoint(bounds("[data-composer-add]").x + 10, bounds("[data-composer-add]").y + 10))`);
  await click("[data-assistant-info-toggle]");
  await waitFor("!shown('.assistant-side') && shown('.mw-bar-circles')");
});

test("handing a long conversation on works with the column closed, and what was brought along is read before anything is said", { timeout: 90_000 }, async t => {
  const page = await replayWork(t, "project");
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  /** Going on elsewhere is in the conversation's own menu; only one that is nearly full says so at its end. */
  const handOn = async () => { await click("[data-assistant-more]"); await click("[data-assistant-handoff]"); };
  await evaluate(talkHelpers);
  await click("[data-assistant-expand]");
  await waitFor("shown('[data-assistant-retract]') && !shown('.assistant-side')");
  await evaluate(`(() => { const stream = molisWorkUiTransport;
    window.molisWorkUiTransport = (input, init) => new URL(input, location.href).pathname.endsWith("/handoff")
      ? Promise.resolve(Response.json({ revision: "one", busy: false, facts: [{ kind: "decision", text: "先改首次接入" }, { kind: "correction", text: "周五验收，不是周四" }] })) : stream(input, init); })()`);
  await handOn();
  await waitFor("shown('.assistant-side .assistant-handoff') && one('.assistant-side .assistant-handoff').contains(document.activeElement)");
  await shot(page, "handoff");
  await click(".assistant-side .assistant-handoff .assistant-folder-actions button:first-child");
  await waitFor("!shown('.assistant-side') && document.activeElement === one('[data-assistant-more]')");
  // Leaving with the choice open does not wear the key out: it opens the column again next time.
  const work = await evaluate<string>("one('[data-assistant-head]').dataset.about");
  await handOn();
  await waitFor("shown('.assistant-side .assistant-handoff')");
  await click(".conversation-tools button:first-child");
  await waitFor(started);
  await click(`.assistant-directory [data-work-id="${work}"]`);
  await waitFor(`!${started} && one('[data-assistant-handoff]').hidden === false && !one('.assistant-side .assistant-handoff')`);
  if (await evaluate("shown('.assistant-side')")) await click("[data-assistant-info-toggle]");
  await waitFor("!shown('.assistant-side')");
  await handOn();
  await waitFor("shown('.assistant-side .assistant-handoff')");
  await click(".assistant-side .assistant-handoff .assistant-folder-actions button:first-child");
  await waitFor("!shown('.assistant-side')");
  // Maximizing in the middle of the choice keeps it in sight.
  await click("[data-assistant-retract]");
  await waitFor("one('[data-assistant-handoff]').hidden === false");
  await handOn();
  await waitFor("shown('.assistant-side .assistant-handoff')");
  await click("[data-assistant-expand]");
  await waitFor("shown('[data-assistant-retract]') && shown('.assistant-side .assistant-handoff')");
  await click(".assistant-side .assistant-handoff .assistant-folder-actions button:first-child");
  await waitFor("!shown('.assistant-side') && one('[data-assistant-handoff]').hidden === false");
  // The same empty conversation is a beginning without anything handed on, and something to read with it.
  await evaluate("sample.rounds = []; sample.cards = []; sample.work.state = 'idle'; snapshot()");
  await waitFor(`${started} && shown('.talk-greeting')`);
  await evaluate("sample.handoff = [{ kind: 'correction', text: '周五验收，不是周四' }]; sample.handoff_checks = [{ title: '写入排期', state: 'pending' }]; snapshot()");
  await waitFor(`!${started} && shown('.assistant-handoff-carried') && shown('.assistant-handoff-checks') && !shown('.talk-greeting')`);
});

test("WLN-45: in the space page, maximizing and restoring leave the floating sheet, the draft and the focus as they were", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], { replyText: "收到。" });
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  const work = await seedWork(page, "访谈准备", "personal");
  await page.reloadPage();
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await openWork(page, work);
  await evaluate(talkHelpers);
  await waitFor("shown('[data-round]') && shown('[data-assistant-expand]')");
  await putInput(page, "没写完的一句");
  await waitWork(page, work, view => view.work.draft === "没写完的一句");
  await evaluate("one('[data-assistant-expand]').focus()");
  const styles = `[...[".assistant-main", ".assistant-thread", ".assistant-msg--user", "[data-assistant-composer] .mw-composer__box", ".arrival-bar", capsule]].map(selector => { const s = getComputedStyle(one(selector)); return [s.position, s.padding, s.borderRadius, s.fontSize, s.boxShadow, s.gridTemplateColumns].join("|"); })`;
  const before = await evaluate(`[box(), ${styles}]`);
  await click("[data-assistant-expand]");
  await waitFor(`shown('.assistant-directory') && ${atFoot} && ${aligned}`);
  await shot(page, "chooser");
  await click(".conversation-tools button:first-child");
  await waitFor(`${started} && shown('.talk-greeting')`);
  await shot(page, "chooser-new");
  await click(`.assistant-directory [data-work-id="${work}"]`);
  await waitFor(`!${started} && editor.value === '没写完的一句'`);
  await click("[data-assistant-composer] textarea");
  for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, page.sessionId);
  await waitFor("shown('[data-assistant-expand]') && document.activeElement === one('[data-assistant-expand]')");
  assert.deepEqual(await evaluate(`[box(), ${styles}]`), before);
  // Closing it while maximized puts everything back as well.
  await click("[data-assistant-expand]");
  await waitFor("shown('.assistant-directory')");
  await click("[data-assistant-panel-close]");
  await waitFor("!shown('.assistant-main') && !document.body.hasAttribute('data-assistant-max') && !one('.talk-hello')");
  await openWork(page, work);
  await waitFor("shown('[data-round]') && shown('[data-assistant-expand]')");
  await evaluate("one('[data-assistant-expand]').focus()");
  assert.deepEqual(await evaluate(`[box(), ${styles}]`), before);
  assert.equal(await evaluate("editor.value"), "没写完的一句");
  assert.equal((await readWork(page, work)).rounds.length, 1);
});

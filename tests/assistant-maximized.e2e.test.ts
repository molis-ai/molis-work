import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { openWork, putInput, readWork, seedWork, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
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
  await shot(page, "project");
  await waitFor(`shown('[data-directory-pane] [data-work-id="${other}"]') && shown('[data-assistant-info-toggle]')`);
  assert.equal(await evaluate(`bounds(".assistant-main").left >= bounds("[data-directory-pane]").right - 1
    && bounds(".assistant-main").right < bounds(".assistant-side").left
    && bounds(".assistant-main").top >= bounds(".immersive-titlebar").bottom - 1
    && bounds(".assistant-main").bottom <= bounds("[data-assistant-composer]").top
    && bounds(".assistant-main").height > innerHeight - 180 && bounds(".assistant-main").width > bounds("[data-assistant-composer]").width`), true);
  const actions = `.assistant-directory [data-conversation="${other}"] button`;
  await click(actions);
  await click(".conversation-menu button:nth-child(2)");
  await waitFor(`one('.conversation-list h3').textContent === "置顶" && one('.conversation-link').dataset.workId === "${other}"`);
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
  const reference = "[data-assistant-block=references] button.assistant-item-title";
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
  await waitFor("shown('.assistant-directory') && shown('[data-info-context]')");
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
  await waitFor(`shown('${source}') && shown('[data-task=plan]') && one('[data-assistant-thread]').innerText.includes('这个排期合适吗')`);
  await waitFor("shown('[data-card-ask][data-tone=done]')");
  assert.ok(await evaluate("bounds('[data-task=plan]').bottom < bounds('[data-assistant-block=references]').top && bounds('[data-info-context]').bottom < bounds('[data-card-ask][data-tone=done]').top"));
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

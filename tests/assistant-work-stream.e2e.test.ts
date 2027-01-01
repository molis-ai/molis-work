import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { AgentRunControl, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { arrangementActions } from "@molis-ai/molis-work-contracts/services/arrangement";
import { arrangementCall } from "./fixtures/arranging-home.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { recordingTextModel, wireText, type ModelWire } from "./fixtures/recording-text-model.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { pageText } from "./fixtures/page-text.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { DatabaseSync } from "node:sqlite";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { AssistantStore, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { openDetails, openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, type SendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";

const answer = "document.querySelector('[data-assistant-thread] .assistant-msg--assistant')";
const input = "document.querySelector('[data-assistant-composer] .mw-composer__input')";

async function openProject(browser: SendBrowser) {
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor(input);
}

async function sendFromEmptyProject(browser: SendBrowser, text: string) {
  await browser.waitFor("document.body.hasAttribute('data-home-start')");
  await putInput(browser, text);
  await browser.click("[data-assistant-composer] [data-composer-send]");
  await browser.waitFor(`${CURRENT_WORK} && document.querySelector('[data-assistant-thread] [data-round]')`, 20_000);
  return browser.evaluate<string>(CURRENT_WORK);
}

test("PWA-134: pause at a model boundary, resume the same round and stop only the selected work", { timeout: 120_000 }, async t => {
  const boundary = Promise.withResolvers<void>(), independent = Promise.withResolvers<void>();
  const stop = Promise.withResolvers<void>(), last = Promise.withResolvers<void>();
  t.after(() => { boundary.resolve(); independent.resolve(); stop.resolve(); last.resolve(); });
  const calls: ModelWire[] = [];
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, {
    prepareHome: async home => { await recordingTextModel(t, home, async request => {
      calls.push(request);
      if (calls.length === 1) {
        await boundary.promise;
        return cogniaScriptedResponse({ name: "find-capabilities", input: {} });
      }
      if (calls.length === 2) { await independent.promise; return "独立核对完成。"; }
      await last.promise;
      return "后续查询结束。";
    }); },
  });
  if (!browser) return;
  const { command, sessionId, waitFor, evaluate, click } = browser;
  const word = pageText("zh");
  const state = "document.querySelector('[data-assistant-work-state]')";
  const button = (kind: string) => '.assistant-summary [data-assistant-control="' + kind + '"]';
  const visible = (kind: string) => `document.querySelector('${button(kind)}')?.checkVisibility()`;
  const shown = (key: string) => `${state}?.checkVisibility() && ${state}.textContent === ${JSON.stringify(word("common.run-state." + key))}`;
  await browser.setViewport(1440, 960);
  await openProject(browser);
  const task = "列出项目可用的操作。", otherTask = "独立核对周报。";
  await putInput(browser, task);
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor(CURRENT_WORK);
  const id = await evaluate<string>(CURRENT_WORK);
  const original = await waitWork(browser, id, v => v.rounds[0]?.phase === "running");
  const run = original.rounds[0]!.run_id;
  assert.ok(wireText(await untilSetup(async () => calls[0], "selected work at the provider")).includes(task));
  const other = await browser.web.post<AssistantSendResult>("/projects/" + browser.projectId + "/api/assistant/send",
    { text: otherTask, request_id: randomUUID(), scope: browser.projectId });
  assert.notEqual(other.work.work_id, id);
  assert.ok(wireText(await untilSetup(async () => calls[1], "independent work at the provider")).includes(otherTask));
  await openDetails(browser);
  await waitFor(visible("pause"));

  // The request has succeeded, but the SDK can only pause at the next safe boundary.
  const pause = await sendBarrier(browser, [{ urlPattern: "*/works/" + id + "/control", requestStage: "Response" }]);
  try {
    await click(button("pause"));
    const response = await pause.next(15_000);
    assert.equal(response.responseStatusCode, 200);
    await pause.release(response);
  } finally { await pause.close(); }
  const pausing = await readWork(browser, id);
  assert.deepEqual([pausing.rounds[0]?.phase, pausing.work.state, pausing.work.pending_control], ["running", "running", "pausing"]);
  await waitFor(shown("pausing") + " && !" + visible("resume"));
  boundary.resolve();
  const paused = await waitWork(browser, id, v => v.rounds[0]?.phase === "paused" && v.work.state === "paused");
  assert.equal(paused.work.pending_control, undefined);
  await waitFor(shown("paused") + " && " + visible("resume"));
  assert.equal(calls.length, 2, "no further request before Resume");
  await click(button("resume"));
  const next = await untilSetup(async () => calls[2], "the selected work continued");
  assert.ok(wireText(next).includes(task));
  assert.ok(next.messages.some(message => Array.isArray(message.content) && message.content.some(block => block.type === "tool_result")));
  const resumed = await waitWork(browser, id, v => v.work.state === "running" && v.rounds[0]?.phase === "running");
  assert.deepEqual(resumed.rounds.map(round => round.run_id), [run]);
  assert.equal((await readWork(browser, other.work.work_id)).work.state, "running");
  await waitFor(shown("running") + " && " + visible("stop"));

  // Delay delivery to the real adapter, without manufacturing a stop result.
  assert.ok(browser.localHost);
  const adapter = ensureSystemAgentService(browser.localHost, browser.homeDirectory).agentHost.adapter("prologue");
  const control = adapter.control.bind(adapter);
  let target: string | undefined;
  t.mock.method(adapter, "control", async (ref: AgentRunRef, action: AgentRunControl) => {
    if (action.kind === "stop") { target = ref.run_id; await stop.promise; }
    return control(ref, action);
  });
  await click(button("stop"));
  assert.equal(await untilSetup(async () => target, "stop reached the original adapter"), run);
  const stopping = await readWork(browser, id);
  assert.deepEqual([stopping.rounds[0]?.phase, stopping.work.state, stopping.work.pending_control], ["running", "running", "stopping"]);
  await waitFor(shown("stopping") + " && !" + visible("pause"));
  await browser.setViewport(390, 844, true);
  await openDetails(browser);
  await waitFor(shown("stopping"));
  stop.resolve();
  const ended = await waitWork(browser, id, v => v.work.state === "stopped" && v.rounds[0]?.phase === "stopped");
  assert.equal(ended.work.pending_control, undefined);
  assert.deepEqual(ended.rounds.map(round => round.run_id), [run]);
  await waitFor(shown("stopped") + " && !" + visible("stop"));
  const stillRunning = await readWork(browser, other.work.work_id);
  assert.equal(stillRunning.work.state, "running");
  independent.resolve();
  const completed = await waitWork(browser, other.work.work_id, v => v.work.state === "completed");
  assert.deepEqual(completed.rounds.map(round => round.run_id), [other.run_id]);
  assert.equal(calls.length, 3, "no new round or replay on either work");
});

test("PWA-134: a settled snapshot takes “pausing” off the work list and the maximized directory at once", { timeout: 90_000 }, async t => {
  const page = await replayWork(t, "project");
  if (!page) return;
  const { waitFor, click, evaluate, workId } = page;
  const word = pageText("zh");
  const pausing = word("common.run-state.pausing");
  const paused = word("common.run-state.paused");

  const listMeta = `document.querySelector('[data-assistant-works] [data-work-id="${workId}"] .assistant-works-meta')?.textContent`;
  const dirLink = `document.querySelector('.assistant-directory [data-work-id="${workId}"]')`;

  // Open the floating work list first so its initial /works load settles before replaying stream frames.
  await click("[data-assistant-works-toggle]");
  await waitFor(`Boolean(${listMeta})`);

  // Emit a live snapshot where the work is waiting for input with pending_control = "pausing" and has an active step.
  await evaluate(`(() => {
    sample.work = { ...sample.work, revision: sample.work.revision + 1, state: "waiting-input", pending_control: "pausing" };
    sample.next_html = "<div>waiting</div>";
    sample.rounds.at(-1).phase = "awaiting-input";
    sample.rounds.at(-1).steps = [{ text: "确认执行方案", state: "in-progress" }];
    snapshot();
  })()`);
  await waitFor(`document.querySelector('[data-assistant-work-state]')?.textContent === ${JSON.stringify(pausing)}`);
  await waitFor(`${listMeta}?.includes(${JSON.stringify(pausing)})`);
  // Emit the settled paused snapshot with pending_control omitted (as workView() produces) and verify work list updates immediately without a /works reload.
  await evaluate(`(() => {
    const { pending_control: _cleared, ...rest } = sample.work;
    sample.work = { ...rest, revision: rest.revision + 1, state: "paused" };
    sample.rounds.at(-1).phase = "paused";
    snapshot();
  })()`);
  await waitFor(`document.querySelector('[data-assistant-work-state]')?.textContent === ${JSON.stringify(paused)}`);
  await waitFor(`${listMeta}?.includes(${JSON.stringify(paused)}) && !${listMeta}?.includes(${JSON.stringify(pausing)})`);

  // Maximize and verify the directory updates from pausing -> paused immediately on stream snapshots too.
  await click("[data-assistant-expand]");
  await waitFor(`Boolean(${dirLink})`);
  await evaluate(`(() => {
    sample.work = { ...sample.work, revision: sample.work.revision + 1, state: "running", pending_control: "pausing" };
    sample.rounds.at(-1).phase = "running";
    snapshot();
  })()`);
  await waitFor(`${dirLink}?.title?.includes(${JSON.stringify(pausing)})`);
  await evaluate(`(() => {
    const { pending_control: _cleared, ...rest } = sample.work;
    sample.work = { ...rest, revision: rest.revision + 1, state: "paused" };
    sample.rounds.at(-1).phase = "paused";
    snapshot();
  })()`);
  await waitFor(`${dirLink}?.title?.includes(${JSON.stringify(paused)}) && !${dirLink}?.title?.includes(${JSON.stringify(pausing)})`);
});

test("CUI-01: one live Assistant stream appends to the same reply; a reread never sends the message again", { timeout: 90_000 }, async t => {
  const text = new PassThrough({ objectMode: true });
  t.after(() => { text.end(); });
  let calls = 0;
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async home => { await recordingTextModel(t, home, () => { calls++; return text; }); },
  });
  if (!browser) return;
  const { on, command, sessionId, waitFor, evaluate } = browser;
  const paths: string[] = [];
  await command("Network.enable", {}, sessionId);
  t.after(on("Network.requestWillBeSent", (message, session) => {
    if (session !== sessionId) return;
    const url = new URL((message.request as { url: string }).url);
    paths.push(url.pathname);
  }));
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.errors = []; addEventListener('error', e => errors.push(e.message)); addEventListener('unhandledrejection', e => errors.push(String(e.reason)));` }, sessionId);
  await browser.setViewport(1440, 960);
  await openProject(browser);
  // Feed two packets within one animation and close an inline delimiter. This
  // deliberately runs synchronously, independent of network and CI speed.
  const motion = await evaluate(`(() => {
    const el = document.createElement("div");
    document.body.append(el);
    const show = html => molisStreamText(el, '<p>' + html + '</p>', { reveal: true });
    show('已经');
    const wave = el.querySelector('.mw-fresh');
    show('已经完成');
    const kept = !!wave && wave.isConnected && el.querySelectorAll('.mw-fresh').length === 2;
    show('已经完成 **审核');
    show('已经完成 <strong>审核</strong>');
    const marked = el.querySelector('strong')?.textContent;
    const flashed = !!el.querySelector('strong .mw-fresh');
    show("选中刚刚到达的几个字");
    show("选中刚刚到达的几个字，并保留原位");
    const fresh = el.querySelector(".mw-fresh");
    const selection = getSelection();
    selection.setBaseAndExtent(fresh.firstChild, 5, fresh.firstChild, 1);
    const selected = selection.toString();
    molisStreamText(el, '<p>选中刚刚到达的几个字，并保留原位</p>');
    const held = !el.querySelector('.mw-fresh') && selected && selected === selection.toString() && selection.anchorOffset > selection.focusOffset;
    selection.removeAllRanges();
    const head = '<div lang="ja">', fixed = '<p>最初の段落</p>';
    molisStreamText(el, '<div>' + fixed + '<p>次</p></div>');
    molisStreamText(el, head + fixed + '<p>次の段落</p></div>', { stable: { keep: 1, open: head.length, from: head.length + fixed.length } });
    const whole = el.textContent;
    el.remove();
    return { kept, marked, flashed, held, whole };
  })()`);
  assert.deepEqual(motion, { kept: true, marked: "审核", flashed: false, held: true, whole: "最初の段落次の段落" });
  const original = "回答本周的上线情况\n" + "请检查统计口径。\n".repeat(45) + "原始记录的末句";
  const user = "document.querySelector('[data-assistant-thread] .assistant-msg--user')";
  const thread = "document.querySelector('[data-assistant-thread]')";
  const id = await sendFromEmptyProject(browser, original), path = "/api/assistant/works/" + id;
  const count = (end: string) => paths.filter(p => p.endsWith(end)).length;
  assert.equal(count(path + "/stream"), 1);
  const prelude = "**周五已上线。**\n\n" + "周五 14 时，已核验。\n\n".repeat(500);
  assert.equal(await evaluate(`${user}?.textContent`), original);
  assert.equal(await evaluate(`${user}.offsetHeight > 300 && !${user}.hasAttribute("data-folded")`), true);
  const quoted = "[retained assistant run:demo]";
  text.write(quoted);
  await waitFor(`${answer}?.textContent === ${JSON.stringify(quoted)}`);
  assert.equal(await evaluate(`${answer}.hasAttribute('data-streamed') && !${user}.querySelector('.mw-fresh')`), true);
  text.write("\n\n" + prelude);
  await waitFor(`${answer}?.querySelector('strong')?.textContent === '周五已上线。'`);
  await evaluate(`(() => {
    window.bubble = ${answer};
    window.firstBlock = bubble.firstElementChild.firstElementChild;
    const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    window.parsed = [];
    Object.defineProperty(HTMLTemplateElement.prototype, 'innerHTML', { ...html, set(value) {
      if (String(value).includes("assistant-rich")) parsed.push(value.length);
      html.set.call(this, value);
    } });
  })()`);
  const at = paths.length;
  let appended = "";
  for (const chunk of ["最新的", "核验", "记录", "来自", "值班表。"]) {
    text.write(chunk); appended += chunk;
    await waitFor(`${answer}?.textContent.endsWith(${JSON.stringify(appended)})`);
    assert.equal(await evaluate(`${answer} === bubble && bubble.firstElementChild.firstElementChild === firstBlock`), true);
  }
  assert.equal(count(path + "/stream"), 1);
  const parsed = await evaluate<number[]>("window.parsed");
  assert.ok(parsed.length >= 5 && Math.max(...parsed) < prelude.length / 10, JSON.stringify(parsed));
  assert.deepEqual(paths.slice(at).filter(p => p.endsWith(path) || p.endsWith(path + "/surfaces")), []);
  const word = pageText("zh");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-assistant-thread] .mw-process__step')].map(step => [step.dataset.readingKey, step.querySelector(':scope > span').textContent])"),
    [["skills", word("workbench.assistant-process.used", { skills: word("workbench.skill.space-setup.name") })]], "the method the page added is said once, and the words arriving add no step");
  assert.deepEqual(await evaluate("window.errors"), []);
  await browser.reloadPage();
  await waitFor(`${answer}?.textContent.includes("最新的核验记录来自值班表。")`);
  assert.equal(count(path + "/stream"), 2);
  assert.equal(await evaluate(`${answer}.textContent.startsWith(${JSON.stringify(quoted)})`), true);
  assert.equal(await evaluate(`${answer}.hasAttribute('data-streamed') || !!${answer}.querySelector('.mw-fresh')`), false, "a snapshot restores a still-running reply without replaying it");
  // The last work streams on reload even while the dock is closed. Open it before using its keyboard controls.
  await openWork(browser, id);
  await evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', {
    configurable: true, value: async text => { window.copiedReply = text }
  })`);
  // Copy is revealed by keyboard focus or hovering the round.
  const copy = '[data-assistant-thread] button.assistant-copy';
  await waitFor(`document.querySelector('${copy}')?.checkVisibility()`);
  assert.equal(await evaluate(`(() => {
    const button = document.querySelector('${copy}'); button.focus(); return document.activeElement === button;
  })()`), true);
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await command("Input.dispatchKeyEvent", { ...enter, type: "keyDown", text: "\r" }, sessionId);
  await command("Input.dispatchKeyEvent", { ...enter, type: "keyUp" }, sessionId);
  await waitFor("typeof window.copiedReply === 'string'");
  assert.equal(await evaluate("window.copiedReply"), quoted + "\n\n" + prelude + appended);
  await waitFor(`${user}?.matches('[data-folded][data-more]')`);
  assert.equal(await evaluate(`getComputedStyle(${user}).getPropertyValue('--mw-fd').trim()`), "to bottom");
  assert.equal(await evaluate(`${user}.querySelector('[hidden=until-found]').textContent.includes('原始记录的末句')`), true);
  // Close before the next frame, after the "until-found" mutation was delivered.
  // The horizontal overflow sensor must not erase a folded message's vertical fade.
  const expanded = await evaluate(`(async () => {
    const message = ${user};
    message.querySelector('[hidden=until-found]').dispatchEvent(new Event("beforematch", { bubbles: true }));
    const opened = [message.innerText, message.matches('[data-user-toggled]:not([data-folded])')];
    await Promise.resolve();
    message.nextElementSibling.click();
    ${thread}.scrollTop = 580;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return opened;
  })()`);
  assert.deepEqual(expanded, [original, true]);
  assert.equal(await evaluate(`${user}.matches('[data-folded][data-more=end]')`), true);
  await waitFor(`${thread}.scrollTop === 580 && ${thread}.dataset.follow === 'detached'`);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await waitFor(`!${CURRENT_WORK} && !${answer}`);
  await openWork(browser, id);
  await waitFor(`${thread}.scrollTop === 580 && ${thread}.dataset.follow === 'detached'`);
  assert.equal(count(path + "/stream"), 3);
  text.write("\n\n~~~\n{\n" + '  "n": 1,\n'.repeat(19));
  await waitFor(`${answer}?.querySelector('.assistant-code[data-bound]')`);
  await evaluate(`window.figure = ${answer}.querySelector('.assistant-code')`);
  assert.equal(await evaluate("figure.hasAttribute('data-folded') || !!figure.querySelector('.assistant-code-more')"), false);
  text.write('  "last": true\n}\n~~~\n\n');
  await waitFor(`${answer}?.querySelector('.assistant-code-lang')?.textContent === 'JSON'`);
  assert.equal(await evaluate(`${answer}.querySelector('.assistant-code') === figure && !figure.hasAttribute('data-folded') && !!figure.querySelector('.assistant-code-more')`), true);
  await putInput(browser, "第一行\n第二行\n第三行");
  await evaluate(`${input}.focus(); ${input}.setSelectionRange(4, 7)`);
  text.end("共有 3 项。");
  await waitFor(`${answer}?.textContent.includes("共有 3 项。")`);
  assert.equal(await evaluate(`document.querySelectorAll('.assistant-msg--assistant').length`), 1);
  assert.deepEqual(await evaluate("window.errors"), []);
  assert.deepEqual(await evaluate(`[${thread}.scrollTop, ${thread}.dataset.follow, document.activeElement === ${input}, ${input}.value, ${input}.selectionStart, ${input}.selectionEnd]`),
    [580, "detached", true, "第一行\n第二行\n第三行", 4, 7]);
  assert.equal(calls, 1);
  assert.equal(count("/api/assistant/send"), 1);
});

test("a proposed project template shows its parts before the first task, then continues with just the selected ones", { timeout: 90_000 }, async t => {
  const proposal = arrangementCall("change-reversible", arrangementActions.propose.capability_id, {
    scene: "4c8f1a27-93be-4d65-8a10-6e2b7f50c9d4", understanding: "维护报名网站", title: "活动报名", first_task: "介绍项目用途和运行办法",
  });
  const browser = await sendBrowser(t, true, [], { script: [proposal, { text: "可以用编写代码模板。" }] });
  if (!browser) return;
  await openProject(browser);
  const request = "我要维护报名网站，先介绍一下怎么运行。";
  const id = await sendFromEmptyProject(browser, request);
  const initial = await waitWork(browser, id, view => view.work.state === "completed");
  assert.deepEqual(initial.rounds.map(round => round.text), [request]);
  const word = pageText("zh");
  const adopt = '[data-setup-act="adopt"]:enabled';
  await browser.waitFor(`document.querySelector('${adopt}')?.checkVisibility()`);
  const chosen = () => browser.evaluate(`molisWorkRequest('/projects/${browser.projectId}/api/blueprints/library').then(r => r.adoptions.map(a => a.request.part_ids))`);
  assert.deepEqual(await chosen(), []);
  await browser.setViewport(390, 844, true);
  await browser.reloadPage();
  await openWork(browser, id);
  await browser.waitFor(`document.querySelector('${adopt}')?.textContent.trim() === ${JSON.stringify(word("workbench.assistant-setup.adopt"))}`);
  const todo = `document.querySelector('[data-setup-part="todo"]')`;
  await browser.evaluate(`${todo}.focus()`);
  const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32 };
  await browser.command("Input.dispatchKeyEvent", { type: "keyDown", ...space, text: " " }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", ...space }, browser.sessionId);
  assert.deepEqual(await browser.evaluate(`[document.activeElement === ${todo}, ${todo}.checked]`), [true, false]);
  const toggleOthers = `document.querySelectorAll('[data-setup-part]:enabled:not([data-setup-part="todo"])').forEach(el => el.click())`;
  await browser.evaluate(toggleOthers);
  assert.equal(await browser.evaluate(`!!document.querySelector('${adopt}')`), false);
  await browser.evaluate(toggleOthers);
  assert.equal(browser.model!.requests.length, 2, "propose and explain once, including after reopening");
  await browser.click(adopt);
  const started = await waitWork(browser, id, view => view.rounds.length === 2 && view.work.state === "completed");
  assert.deepEqual(started.rounds.map(round => round.text), [request, word("workbench.assistant-setup.go-on")]);
  assert.equal(browser.model!.requests.length, 3, "start the first task once, after confirmation");
  assert.deepEqual(await chosen(), [["coding", "diff", "git", "source-control"]]);
});

test("CUI-01/05: reopen the paragraph on an older page, with its actual reply and without sending again", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], { replyText: "**第一份材料**是本周数据。" });
  if (!browser) return;
  const id = await seedWork(browser, "第一份材料记录了什么？");
  const { evaluate, waitFor, sessionId, command } = browser;
  // Keep the first model response. The later inputs are history whose Run details have expired.
  const grow = (from: number, to: number) => {
    const db = new DatabaseSync(homeSqlitePath(browser.homeDirectory, "home"));
    try {
      const store = new AssistantStore(db);
      for (let index = from; index <= to; index++) store.addRound(id, {
        run_id: "archived-" + index, text: "核对记录 " + index, materials: [], context: null, started_at: new Date(Date.now() + index).toISOString(),
      });
    } finally { db.close(); }
  };
  grow(1, 65);
  const url = "/api/assistant/works/" + id, paths: string[] = [];
  await command("Network.enable", {}, sessionId);
  t.after(browser.on("Network.requestWillBeSent", (message, session) => {
    if (session === sessionId) paths.push(new URL((message.request as { url: string }).url).pathname);
  }));
  const earlier = "[data-assistant-thread] [data-earlier-rounds]";
  const thread = "document.querySelector('[data-assistant-thread]')";
  const rounds = thread + ".querySelectorAll('[data-round]')";
  const firstReply = answer + "?.querySelector('strong')?.textContent";
  await openWork(browser, id);
  await waitFor(`document.querySelector('${earlier}')`);
  const firstTurnName = `document.querySelector('[data-assistant-panel] nav[aria-label="对话目录"] button')?.getAttribute('aria-label')`;
  assert.equal(await evaluate(firstTurnName), "已加载的第 1 轮");
  await evaluate(`${thread}.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })); ${thread}.scrollTop = 0`);
  let pages = 0;
  while (await evaluate(`!!document.querySelector('${earlier}')`)) {
    const count = await evaluate<number>(rounds + ".length");
    await evaluate(`document.querySelector('${earlier}').click()`);
    await waitFor(`${rounds}.length > ${count}`);
    pages++;
  }
  assert.ok(pages > 1);
  assert.equal(await evaluate(firstTurnName), "第 1 轮", "with the beginning loaded, numbers cover the entire conversation");
  assert.equal(await evaluate(firstReply), "第一份材料", "earlier rounds use the same Markdown rendering as the current one");
  await evaluate(`${thread}.scrollTop = 32`);
  await waitFor(`${thread}.scrollTop === 32 && ${thread}.dataset.follow === 'detached'`);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await waitFor(`!${CURRENT_WORK} && !${answer}`);
  grow(66, 66);
  await openWork(browser, id);
  await waitFor(`${firstReply} === '第一份材料' && ${thread}.scrollTop === 32 && ${thread}.dataset.follow === 'detached'`);
  assert.equal(await evaluate(rounds + ".length"), 67, "one new round appended while away");
  await browser.reloadPage();
  await openWork(browser, id);
  await waitFor(`${firstReply} === '第一份材料' && ${thread}.scrollTop === 32 && ${thread}.dataset.follow === 'detached'`);
  assert.equal(paths.filter(path => path.endsWith(url + "/rounds")).length, pages * 3);
  assert.equal(paths.filter(path => path.endsWith("/api/assistant/send")).length, 0);
});

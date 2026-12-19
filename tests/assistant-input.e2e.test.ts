import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { putInput, readWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
const field = "document.querySelector('[data-assistant-composer] textarea')";
const chip = "[data-assistant-answer]";
const ready = "!document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')";
async function key(browser: SendBrowser, key: "Enter" | "Escape", modifiers = 0) {
  const options = { key, code: key, modifiers, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 };
  await browser.command("Input.dispatchKeyEvent", { type: "keyDown", ...options, ...(key === "Enter" && !(modifiers & 7) ? { text: "\r" } : {}) }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", ...options }, browser.sessionId);
}
async function trace(browser: SendBrowser) {
  const posts: AssistantSendInput[] = [];
  await browser.command("Network.enable", {}, browser.sessionId);
  const close = browser.on("Network.requestWillBeSent", event => {
    const req = event.request as { method: string; url: string; postData: string };
    if (req.method === "POST" && req.url.endsWith("/api/assistant/send")) posts.push(JSON.parse(req.postData));
  });
  return { posts, close };
}

test("CUI-17: Enter on the first screen keeps its exact words through a slow composer load", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const { posts, close } = await trace(browser);
  await browser.command("Network.setCacheDisabled", { cacheDisabled: true }, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/assets/molis-work-composer.js", requestStage: "Response" }]);
  const text = "核对本期";
  try {
    const page = browser.reloadPage(), script = await barrier.next();
    await browser.waitFor(`${field} && window.molisComposer && !window.molisComposerProgram`);
    await putInput(browser, text); await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter"); await key(browser, "Enter");
    const before = await browser.evaluate(`[${field}.value, document.querySelector('[data-assistant-composer] [data-composer-send]').disabled]`);
    await barrier.release(script); await page;
    assert.deepEqual(before, [text, true], "no stray line break or second submission while the program loads");
    await browser.waitFor(`${CURRENT_WORK} && ${ready}`);
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.text, text);
    assert.equal(posts[0]!.delivery, undefined);
    assert.equal(await browser.evaluate(`${field}.value`), "");
  } finally { close(); await barrier.close(); }
});

test("CUI-17: a candidate or a changed edit on the first screen cannot submit on load", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const { posts, close } = await trace(browser);
  await browser.command("Network.setCacheDisabled", { cacheDisabled: true }, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/assets/molis-work-composer.js", requestStage: "Response" }]);
  const send = "[data-assistant-composer] [data-composer-send]";
  try {
    const page = browser.reloadPage(), script = await barrier.next();
    await browser.waitFor(`${field} && window.molisComposer && !window.molisComposerProgram`);
    await putInput(browser, "待核对");
    const candidate = await browser.evaluate(`(() => {
      const field = ${field}; field.focus();
      field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      return field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    })()`);
    assert.equal(candidate, false, "the return that confirmed a candidate stays in the input method");
    assert.equal(await browser.evaluate(`document.querySelector('${send}').disabled`), false, "no send is pending");
    await browser.click(send);
    await browser.waitFor(`document.querySelector('${send}').disabled`);
    assert.equal(await browser.evaluate(`document.activeElement === ${field}`), true, "the user can continue typing");
    await putInput(browser, "待核对，口径改了");
    await barrier.release(script); await page;
    await browser.waitFor(`Boolean(window.molisComposerProgram) && !document.querySelector('${send}').disabled`);
    assert.equal(await browser.evaluate(`${field}.value`), "待核对，口径改了");
    assert.equal(posts.length, 0, "a click cannot be replayed on different words");
    await browser.click(send); await browser.waitFor(`${CURRENT_WORK} && ${ready}`);
    assert.deepEqual(posts.map(post => post.text), ["待核对，口径改了"]);
  } finally { close(); await barrier.close(); }
});

test("CUI-17: a later page selection cannot ride an earlier press during startup", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const { posts, close } = await trace(browser);
  await browser.command("Network.setCacheDisabled", { cacheDisabled: true }, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/assets/molis-work-composer.js", requestStage: "Response" }]);
  const text = "先核对 A", selected = "下一份材料 B";
  try {
    const page = browser.reloadPage(), script = await barrier.next();
    await browser.waitFor(`${field} && window.molisComposer && !window.molisComposerProgram`);
    await putInput(browser, text); await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter");
    await browser.evaluate(`(() => {
      const paragraph = document.createElement("p"); paragraph.textContent = ${JSON.stringify(selected)};
      document.body.append(paragraph); getSelection().selectAllChildren(paragraph);
    })()`);
    await browser.waitFor(`document.querySelector('[data-strip-key="selection"]')?.textContent.includes(${JSON.stringify(selected)})`);
    await barrier.release(script); await page;
    await browser.waitFor(`Boolean(window.molisComposerProgram) && ${ready}`);
    assert.deepEqual(posts.map(post => post.context?.selection?.text), []);
    assert.equal(await browser.evaluate(`${field}.value`), text);
    await browser.click("[data-assistant-composer] [data-composer-send]");
    await browser.waitFor(`${CURRENT_WORK} && ${ready}`);
    assert.deepEqual(posts.map(post => [post.text, post.context?.selection?.text]), [[text, selected]]);
  } finally { close(); await barrier.close(); }
});

test("CUI-18: reloading during startup restores the draft without replaying Enter", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const { posts, close } = await trace(browser);
  await browser.command("Network.setCacheDisabled", { cacheDisabled: true }, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/assets/molis-work-composer.js", requestStage: "Response" }]);
  const text = "核对 A\n\n保留  空格";
  try {
    const page = browser.reloadPage(); await barrier.next(); await page;
    await browser.waitFor(`${field} && window.molisComposer && !window.molisComposerProgram`);
    await putInput(browser, text); await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter");
    const next = browser.reloadPage(), script = await barrier.next();
    await barrier.release(script); await next;
    await browser.waitFor(`Boolean(window.molisComposerProgram) && ${field}?.hasAttribute("data-draft-kept")`);
    assert.equal(await browser.evaluate(`${field}.value`), text);
    assert.equal(posts.length, 0);
  } finally { close(); await barrier.close(); }
});

test("CUI-17: an incoming free-text question leaves a supplement in place and only an explicit answer reaches the card", { timeout: 90_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const behavior = { question: "free-text" as const, replyText: "", held: gate.promise };
  const browser = await sendBrowser(t, true, ["pages"], behavior, chrome);
  if (!browser) return;
  const { posts, close } = await trace(browser);
  try {
    await putInput(browser, "记录一个问题");
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter", 8);
    assert.equal(await browser.evaluate(`${field}.value`), "记录一个问题\n");
    assert.equal(posts.length, 0);
    await key(browser, "Enter");
    await browser.waitFor(`${CURRENT_WORK} && ${ready} && document.querySelector('[data-assistant-composer] [data-composer-stop]')`);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    await putInput(browser, "补充，影响两名同事");
    gate.resolve();
    await browser.waitFor(`document.querySelector('${chip}')?.checkVisibility()`);
    const view = await waitWork(browser, id, v => v.rounds.at(-1)?.phase === "awaiting-input");
    const round = view.rounds.at(-1)!, question = round.awaiting_input[0]!;
    assert.deepEqual(round.activity.map(item => [item.verb, item.state]), [["ask", "started"]]);
    await browser.waitFor("document.querySelector('[data-assistant-thread] [data-question]')?.checkVisibility()");
    const process = "document.querySelector('[data-assistant-thread] .assistant-steps[data-state]')";
    assert.equal(await browser.evaluate(`${process}?.checkVisibility()`), false, "the pending question is already on its card");
    behavior.replyText = "已记录两名同事遇到的切换问题。";
    assert.equal(await browser.evaluate(`document.querySelector('${chip}').textContent`), "补充这一轮");
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter");
    await browser.waitFor(ready);
    const after = await waitWork(browser, id, v => v.rounds[0]?.turns.some(turn => Boolean(turn.steer)) === true);
    assert.equal(after.rounds[0]!.phase, "awaiting-input");
    assert.equal(posts[1]?.target, "steer"); assert.equal(posts[1]?.steer_run_id, round.run_id);
    assert.equal(posts[1]?.answer_to, undefined);
    assert.equal(await browser.evaluate("document.querySelectorAll('.assistant-round[data-pending]').length"), 0);
    await browser.waitFor(`document.querySelector('${chip}').textContent === '回答上面的问题'`);
    const reply = "在工作台首页切换标签时，编辑内容消失了\n" + "对照记录  保留空格\n".repeat(1_800) + "最后一行 🟢";
    await putInput(browser, reply);
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter", 8 | 2);
    await browser.waitFor(`document.querySelector('[data-assistant-composer] .mw-composer__status')?.checkVisibility()`);
    assert.equal(posts.length, 2, "queue is unavailable for an answer and must not fall through to Enter");
    assert.equal(await browser.evaluate(`${field}.value`), reply);
    await browser.click(chip); await browser.click(chip);
    await browser.evaluate(`${field}.focus()`); await key(browser, "Enter");
    await browser.waitFor(ready);
    const result = await waitWork(browser, id, v => v.work.state === "completed");
    assert.equal(result.rounds[0]!.activity.find(step => step.verb === "ask")?.answer, reply);
    await browser.waitFor(`${process}?.checkVisibility() && ${process}.innerText.includes("在工作台首页切换标签时，编辑内容消失了")`);
    await browser.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
    await browser.evaluate(`${process}.querySelector("summary").focus()`);
    await key(browser, "Enter");
    await browser.waitFor(`${process}.open`);
    const visible = await browser.evaluate<{ content: string; clipped: boolean }>(`(() => {
      const node = ${process}.querySelector(".assistant-step-slot > span");
      return { content: node.innerText, clipped: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight };
    })()`);
    assert.equal(visible.clipped, false);
    assert.ok(visible.content.includes(reply), "the expanded receipt contains every line with spaces intact");
    assert.equal(posts.length, 3);
    assert.equal(posts[2]?.target, "answer");
    assert.deepEqual(posts[2]?.answer_to, { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision });
    assert.equal(posts[2]?.delivery, undefined); assert.equal(posts[2]?.steer_run_id, undefined);
  } finally { gate.resolve(); close(); }
});

test("CUI-10: a project's own conversation is a process, only a handed-off task is delegated", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], { question: "free-text", replyText: "" }, chrome);
  if (!browser) return;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor(`${field} && document.querySelector('[data-work-line]')`);
  await putInput(browser, "核对本期预算");
  await browser.click("[data-assistant-composer] [data-composer-send]");
  await browser.waitFor("document.querySelector('[data-assistant-thread] [data-question]')?.checkVisibility()");
  const work = await browser.evaluate<string>(CURRENT_WORK);
  const task = "document.querySelector('[data-assistant-event-card] [data-card-tasks]')";
  await browser.waitFor(`${task}?.querySelector('[data-task-open]')`, 25_000);
  assert.equal(await browser.evaluate(`${task}.querySelector('small').textContent`), "过程",
    "the conversation's own work keeps its task and controls without claiming a handoff");
  assert.equal(await browser.evaluate(`${task}.closest('[data-event-card]').dataset.eventCard`), "assistant_work:" + work);
});

test("CUI-17: Esc only closes the menu, the queue waits for a real next round, and interruption is explicit", { timeout: 90_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const browser = await sendBrowser(t, true, ["pages"], { held: gate.promise }, chrome); if (!browser) return;
  const { posts, close } = await trace(browser);
  try {
    await putInput(browser, "核对本期"); await browser.evaluate(`${field}.focus()`); await key(browser, "Enter");
    await browser.waitFor(`${CURRENT_WORK} && ${ready} && document.querySelector('[data-assistant-composer] [data-composer-stop]')`);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    const round = (await readWork(browser, id)).rounds[0]!;
    const menu = "[data-assistant-composer] [data-compose-menu-toggle]";
    await putInput(browser, "下一轮再算同比");
    await browser.click(menu);
    await browser.waitFor("document.querySelector('[data-composer-delivery=interrupt]')?.checkVisibility()");
    await key(browser, "Escape");
    assert.equal(await browser.evaluate("!!document.querySelector('[data-composer-delivery=interrupt]')?.checkVisibility()"), false);
    assert.equal((await readWork(browser, id)).rounds[0]!.phase, "running");
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter", (process.platform === "darwin" ? 4 : 2) | 8);
    await browser.waitFor(ready);
    assert.equal(posts[1]?.delivery, "after-run"); assert.equal(posts[1]?.steer_run_id, round.run_id);
    // D31: a live session exposes the original send receipt. The queue itself
    // is read only after the run ends. Verify both, including the exact key.
    const receipt = await browser.evaluate(`fetch('/api/assistant/requests/${posts[1]!.request_id}').then(r => r.json()).then(r => [r.state, r.result.outcome, r.result.submission_id])`);
    assert.deepEqual(receipt, ["sent", "queued", posts[1]!.submission_id]);
    const waiting = await readWork(browser, id);
    assert.equal(waiting.rounds.length, 1);
    assert.equal(waiting.queued_inputs, undefined);
    assert.equal(waiting.rounds[0]!.turns.some(turn => turn.text === "下一轮再算同比"), false);
    await putInput(browser, "先查成本，不再查销售额");
    await browser.click(menu); await browser.click("[data-composer-delivery=interrupt]");
    assert.equal(posts.length, 2, "choosing a mode doesn't submit it");
    assert.ok(await browser.evaluate(`(() => {
      const button = document.querySelector('[data-assistant-composer] [data-composer-send]');
      const label = button.querySelector('[data-slot=button-label]');
      const rect = label.getBoundingClientRect(), target = button.getBoundingClientRect();
      return label.innerText === button.title && rect.width >= label.scrollWidth - 1
        && rect.left >= target.left && rect.right <= target.right && rect.top >= target.top && rect.bottom <= target.bottom;
    })()`), "show the selected interrupt action in full before submission");
    await key(browser, "Enter");
    await browser.waitFor(ready);
    assert.equal(posts[2]?.delivery, "interrupt"); assert.equal(posts[2]?.steer_run_id, round.run_id);
    gate.resolve();
    const result = await waitWork(browser, id, v => v.work.state === "completed");
    assert.equal(result.rounds.length, 1);
    assert.ok(result.queued_inputs?.some(input => input.text === "下一轮再算同比" && input.key === "send." + posts[1]!.request_id));
    assert.equal(result.rounds[0]!.turns.filter(turn => turn.text === "先查成本，不再查销售额").length, 1);
    assert.equal(posts.length, 3);
  } finally { gate.resolve(); close(); }
});

test("CUI-19: touch targets stay clear and a press on Add cannot become Stop or start a fresh turn", { timeout: 90_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const browser = await sendBrowser(t, true, [], { held: gate.promise }, chrome);
  if (!browser) return;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.querySelector('.work-line-slot [data-composer-add]')?.checkVisibility()");
  const { posts, close } = await trace(browser);
  const { evaluate, waitFor, command, sessionId } = browser;
  const send = "document.querySelector('[data-assistant-composer] [data-composer-send]')";
  const stop = "document.querySelector('[data-assistant-composer] [data-composer-stop]')";
  const landscape = 852;
  const widths = [1440, 1024, landscape, 600, 480, 390, 320];
  const check = async (width: number, running: boolean) => {
    await browser.setViewport(width, width === landscape ? 393 : 820, width < 500);
    const touch = width <= 600 || width === landscape;
    await command("Emulation.setTouchEmulationEnabled", { enabled: touch }, sessionId);
    const boxes = await evaluate<Record<string, { x: number; y: number; w: number; h: number; hit: boolean; round: boolean }>>(`new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const entries = [];
        const bounds = document.querySelector('[data-assistant-composer]').getBoundingClientRect();
        for (const [name, selector] of Object.entries({ field: 'textarea', add: '[data-composer-add]', clock: '[data-work-state]', expand: '[data-dialog-open]',
          send: '[data-composer-send]', menu: '[data-compose-menu-toggle]', stop: '[data-composer-stop]' })) {
          const el = document.querySelector((name === 'clock' || name === 'expand' ? '.work-line-slot ' : '[data-assistant-composer] ') + selector);
          if (!el?.checkVisibility()) continue;
          const { left, top, width: w, height: h } = el.getBoundingClientRect();
          const x = left + w / 2, y = top + h / 2;
          const radius = getComputedStyle(el).borderRadius;
          const round = w === h && radius.split(' ').every(corner => parseFloat(corner) >= (corner.endsWith('%') ? 50 : h / 2));
          entries.push([name, { x, y, w, h, round, hit: left >= bounds.left && left + w <= bounds.right && el.contains(document.elementFromPoint(x, y)) }]);
        }
        resolve(Object.fromEntries(entries));
      })))`);
    assert.equal(await evaluate("!!document.querySelector('[data-assistant-composer] :is(.mw-composer__to, [data-composer-more])')"), false);
    for (const name of ["field", "add", "clock", "expand", "send", "menu", ...(running ? ["stop"] : [])]) {
      const box = boxes[name];
      assert.ok(box?.hit && box.x - box.w / 2 >= 0 && box.x + box.w / 2 <= width && (!touch || box.w >= 44 && box.h >= 44), `${width} ${name}: ${JSON.stringify(box)}`);
      if (!["field", "send", "menu"].includes(name)) assert.ok(box.round, `${width} ${name} has a round target`);
      if (name !== "field") assert.ok(Math.abs(box.y - boxes.send!.y) < 1, `${width} ${name} shares the action row`);
    }
    const { send, menu, add, expand } = boxes;
    assert.ok(Math.abs(send!.x + send!.w / 2 - menu!.x + menu!.w / 2) < 1, `${width} the two send targets share an edge`);
    assert.ok(expand!.x + expand!.w / 2 <= add!.x - add!.w / 2, `${width} expand and add stay separate`);
    if (width > 760) {
      const left = await evaluate<number>("(() => { const r = document.querySelector('.mw-bar-circle:not([hidden])').getBoundingClientRect(); return r.top + r.height / 2; })()");
      assert.ok(Math.abs(left - boxes.clock!.y) < 1, `${width} the clock aligns with the outer buttons`);
    }
    return boxes.send!;
  };
  try {
    await putInput(browser, "核对进度");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    await waitFor(`${CURRENT_WORK} && ${ready} && ${stop}`);
    // The project clock is available on the closed bar. In the panel its place is the conversation's own task board.
    if (await evaluate("document.querySelector('[data-assistant-panel-close]')?.checkVisibility()")) await browser.click("[data-assistant-panel-close]");
    await putInput(browser, "补充两份账单");
    const positions = new Map<number, Awaited<ReturnType<typeof check>>>();
    for (const width of widths) positions.set(width, await check(width, true));
    const { x: middle, w, y } = positions.get(320)!;
    // The label may be replaced mid-click. Press on the button's own padding.
    const x = middle - w / 2 + 3;
    assert.equal(await evaluate(`(window.sendTarget = ${send}) === document.elementFromPoint(${x}, ${y})`), true);
    const press = (type: string) => command("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, sessionId);
    await press("mousePressed");
    gate.resolve();
    await waitFor(`!${stop}`);
    assert.equal(await evaluate(`${send} === sendTarget && sendTarget.contains(document.elementFromPoint(${x}, ${y}))`), true);
    await press("mouseReleased");
    assert.equal(await evaluate(`${field}.value`), "补充两份账单", "lifting a press after the action changed cannot submit");
    for (const width of widths) assert.deepEqual(await check(width, false), positions.get(width));
    assert.equal(await evaluate(`${field}.value`), "补充两份账单");
    assert.equal(posts.length, 1);
    await press("mousePressed"); await press("mouseReleased");
    await waitFor(`${ready} && ${field}.value === ''`);
    const result = await waitWork(browser, await evaluate<string>(CURRENT_WORK), view => view.rounds.length === 2 && view.work.state === "completed");
    assert.equal(result.rounds[0]!.phase, "completed");
    assert.equal(posts.length, 2); assert.equal(posts[1]!.text, "补充两份账单");
    assert.equal(posts[1]!.steer_run_id, undefined);
    assert.ok(await evaluate(`${field}.getBoundingClientRect().width >= 44 && !document.querySelector('[data-assistant-composer] .mw-composer__to')`));
    await putInput(browser, "再验一段长草稿，单独一行写不下时，文字应该有整条输入栏的空间。");
    await waitFor(`${field}.getBoundingClientRect().width > 240 && ${field}.scrollHeight <= ${field}.clientHeight + 2`);
  } finally { gate.resolve(); close(); }
});

test("CUI-03/17: inserting, undoing and reinserting multiline text delivers every line and paints before Enter returns", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome);
  if (!browser) return;
  const { evaluate, command, sessionId, waitFor } = browser;
  const { posts, close } = await trace(browser);
  t.after(close);
  const original = Array.from({ length: 40 }, (_, i) => `${i + 1}.  日本語　原文   #${i} ‹&› 😄`).join("\n\n");
  await evaluate(`${field}.focus()`);
  // Insert a block as one native edit without putting fixture data on the person's clipboard.
  const insert = () => command("Input.insertText", { text: original }, sessionId);
  await insert();
  assert.equal(await evaluate(`${field}.value`), original);
  assert.equal(await evaluate("document.execCommand('undo')"), true);
  assert.equal(await evaluate(`${field}.value`), "");
  await insert();
  assert.equal(await evaluate(`${field}.value`), original);
  await evaluate(`(() => {
    document.addEventListener('keydown', () => { window.pressedAt = performance.now(); }, { once: true, capture: true });
    document.addEventListener('keydown', () => {
      const el = document.querySelector('.assistant-round[data-pending] .assistant-msg--user');
      window.firstSend = { elapsed: performance.now() - pressedAt, text: el?.textContent, visible: el?.checkVisibility() };
    }, { once: true });
  })()`);
  await key(browser, "Enter");
  const measured = await evaluate<{elapsed: number; text?: string; visible: boolean}>("window.firstSend");
  t.diagnostic(`Enter to pending message in the same event: ${measured.elapsed.toFixed(2)} ms`);
  assert.equal(measured.visible, true);
  assert.equal(measured.text, original);
  await waitFor(`${CURRENT_WORK} && ${ready}`);
  const result = await waitWork(browser, await evaluate<string>(CURRENT_WORK), v => v.work.state === "completed");
  const user = "document.querySelector('[data-assistant-thread] .assistant-msg--user')";
  await waitFor(`${user} && !document.querySelector('.assistant-round[data-pending]')`);
  assert.equal(posts.length, 1); assert.equal(posts[0]!.text, original);
  assert.ok(result.rounds[0]!.turns.some(turn => turn.text === original));
  assert.equal(await evaluate(`${user}.textContent`), original);
  assert.equal(await evaluate(`${user}.offsetHeight > 300 && !${user}.hasAttribute('data-folded')`), true);
});

test("CUI-18: checking a committed correction after a dropped reply preserves the next edit and does not send twice", { timeout: 90_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const browser = await sendBrowser(t, true, ["pages"], { held: gate.promise }, chrome);
  if (!browser) return;
  const { posts, close } = await trace(browser);
  try {
    await putInput(browser, "写客户通知");
    await browser.evaluate(`${field}.focus()`); await key(browser, "Enter");
    await browser.waitFor(`${CURRENT_WORK} && ${ready} && document.querySelector('[data-assistant-composer] [data-composer-stop]')`);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    await putInput(browser, "周四上线");
    await browser.evaluate(`${field}.focus()`); await key(browser, "Enter");
    const receipt = "[data-assistant-thread] .mw-receipt[data-entry]";
    await browser.waitFor(`${ready} && document.querySelector('${receipt} summary')`);
    await browser.click(receipt + " summary");
    await browser.click(receipt + " .mw-receipt__acts .mw-btn--ghost");
    const area = `document.querySelector('${receipt} form textarea')`;
    const change = async (value: string) => browser.evaluate(`(() => {const a=${area}; a.value=${JSON.stringify(value)}; a.dispatchEvent(new InputEvent('input', {bubbles:true}));})()`);
    const submit = receipt + " form .mw-btn--primary";
    const barrier = await sendBarrier(browser, [
      { urlPattern: "*/api/assistant/send", requestStage: "Response" },
      { urlPattern: "*/api/assistant/requests/*", requestStage: "Request" },
    ]);
    try {
      await change("改为周五");
      await browser.click(submit);
      const sent = await barrier.next();
      const body = JSON.parse(sent.request.postData!) as AssistantSendInput;
      assert.equal(sent.responseStatusCode, 200);
      assert.equal(body.work_id, id); assert.ok(body.about);
      await barrier.drop(sent);
      await browser.waitFor(`document.querySelector('${submit}').textContent === "核对送达"`);
      await browser.click(submit);
      const check = await barrier.next();
      assert.equal(new URL(check.request.url).pathname, `/projects/${browser.projectId}/api/assistant/requests/${body.request_id}`);
      await change("这句还没发，保留在这里");
      await browser.evaluate(`${area}.focus(); ${area}.setSelectionRange(1,5)`);
      await barrier.release(check);
      await browser.waitFor(`document.querySelector('${submit}')?.textContent === "发送更正" && !document.querySelector('${submit}').disabled`);
      assert.deepEqual(await browser.evaluate(`((a)=>[a.value,a===document.activeElement,a.selectionStart,a.selectionEnd])(${area})`), ["这句还没发，保留在这里", true, 1, 5]);
      assert.equal(posts.length, 3);
      const view = await readWork(browser, id);
      assert.deepEqual(view.rounds[0]!.turns.filter(turn => turn.steer?.about === body.about).map(turn => turn.text), ["改为周五"]);
    } finally { await barrier.close(); }
  } finally { gate.resolve(); close(); }
});

test("CUI-17/18: losing a questionnaire draft reply never appends the same words on retry or answers the form", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], { replyText: "", question: {
    why: "核实交付信息", questions: [
      { id: "minutes", type: "number", prompt: "时长", integer: true, unit: "分钟" },
      { id: "details", type: "text", prompt: "备注" },
    ],
  } }, chrome);
  if (!browser) return;
  const { click, evaluate, waitFor } = browser;
  const send = "[data-assistant-composer] [data-composer-send]";
  const form = "document.querySelector('[data-assistant-thread] [data-question]')";
  const entry = form + "?.querySelector('[data-ix-value=t1]')";
  await putInput(browser, "准备复盘会"); await click(send);
  await waitFor(`${entry} && document.querySelector('${chip}')?.checkVisibility()`);
  const id = await evaluate<string>(CURRENT_WORK);
  const text = "带上两份周报。";
  await putInput(browser, text);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/works/*/question-draft", requestStage: "Response" }]);
  try {
    await click(send);
    const first = await barrier.next();
    assert.equal(first.responseStatusCode, 200);
    assert.equal(JSON.parse(first.request.postData!).values.t1, text);
    await barrier.drop(first);
    await waitFor(`${ready} && ${entry}?.value === '${text}'`);
    assert.equal(await evaluate(field + ".value"), "", "once placed, words must not also be offered to send a second time");
    const retry = "[data-assistant-thread] [data-question] [data-ix-note] button";
    await waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
    await putInput(browser, "别的事情");
    await click(retry);
    const retried = await barrier.next();
    assert.equal(retried.responseStatusCode, 200);
    assert.equal(JSON.parse(retried.request.postData!).values.t1, text);
    await barrier.release(retried);
    await waitFor(`!document.querySelector('${retry}')`);
    assert.equal(await evaluate(field + ".value"), "别的事情");
    assert.equal(await evaluate(entry + ".value"), text);
    const view = await readWork(browser, id);
    assert.equal(view.work.state, "waiting-input");
    assert.equal(browser.model!.requests.length, 1);
    const card = view.rounds[0]!.awaiting_input[0]!;
    assert.ok("html" in card && typeof card.html === "string" && card.html.split(text).length === 2);
  } finally { await barrier.close(); }
});

test("CUI-17/18: restoring an unsent answer after a supplement preserves both destinations", { timeout: 90_000 }, async t => {
  const behavior = { replyText: "", question: "free-text" as const };
  const browser = await sendBrowser(t, true, ["pages"], behavior, chrome);
  if (!browser) return;
  const { click, evaluate, waitFor } = browser;
  const send = "[data-assistant-composer] [data-composer-send]";
  const restore = "[data-assistant-composer] [data-composer-status-action=restore]";
  const choice = `document.querySelector('${chip}')`;
  await putInput(browser, "问一下要用的日期"); await click(send);
  await waitFor(`${choice}?.checkVisibility() && ${ready}`);
  const id = await evaluate<string>(CURRENT_WORK), view = await readWork(browser, id);
  const round = view.rounds.at(-1)!, original = round.awaiting_input[0]!;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  const answer = "按签收日", more = "请把表格按门店排序。";
  try {
    await putInput(browser, answer); await click(send);
    const first = await barrier.next();
    const body = JSON.parse(first.request.postData!);
    assert.deepEqual(body.answer_to, { run_id: round.run_id, pending_id: original.pending_id, pending_revision: original.pending_revision });
    await click(chip); await putInput(browser, more);
    assert.equal(await evaluate(choice + ".textContent"), "补充这一轮");
    await barrier.drop(first);
    const check = "[data-assistant-composer] [data-composer-status-action=check]";
    await waitFor(`document.querySelector('${check}')?.checkVisibility()`);
    await click(check);
    await waitFor(`document.querySelector('${restore}')?.checkVisibility()`);
    await click(restore);
    assert.deepEqual(await evaluate(`[${field}.value, ${choice}.textContent]`), [answer, "回答上面的问题"]);
    await click(restore);
    assert.deepEqual(await evaluate(`[${field}.value, ${choice}.textContent]`), [more, "补充这一轮"]);
    await click(restore);
    await click(send);
    const retried = await barrier.next();
    const next = JSON.parse(retried.request.postData!);
    assert.equal(next.request_id, body.request_id);
    assert.deepEqual(next.answer_to, body.answer_to);
    assert.equal(next.target, "answer");
    behavior.replyText = "已按签收日统计。";
    await barrier.release(retried);
    await waitWork(browser, id, work => work.work.state === "completed");
    assert.equal(browser.model!.requests.length, 2);
  } finally { await barrier.close(); }
});

test("CUI-17: a question answered elsewhere while its draft is moving keeps the original words and asks before retargeting", { timeout: 90_000 }, async t => {
  const behavior = { replyText: "", question: {
    why: "安排会议", questions: [
      { id: "minutes", type: "number" as const, prompt: "时长", integer: true },
      { id: "details", type: "text" as const, prompt: "议程" },
    ],
  } };
  const browser = await sendBrowser(t, true, ["pages"], behavior, chrome);
  if (!browser) return;
  const { click, evaluate, waitFor } = browser;
  const send = "[data-assistant-composer] [data-composer-send]";
  const choice = `document.querySelector('${chip}')`;
  await putInput(browser, "准备例会"); await click(send);
  await waitFor(`${choice}?.textContent === "写进问卷" && ${ready}`);
  const id = await evaluate<string>(CURRENT_WORK);
  const text = "还要说明预算变更。";
  await putInput(browser, text);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/works/*/question-draft", requestStage: "Request" }]);
  const { posts, close } = await trace(browser);
  try {
    await click(send);
    const late = await barrier.next();
    const { run_id, pending_id, pending_revision, values } = JSON.parse(late.request.postData!);
    assert.equal(values.t1, text);
    behavior.replyText = "例会安排完成。";
    const answer = { run_id, pending_id, pending_revision, values: { n0: "45", t1: "本次先讨论合同。" } };
    const answerUrl = new URL("answer", late.request.url);
    const result = await evaluate<{ status: number; code?: string }>(`fetch(${JSON.stringify(answerUrl)}, {
      method: "POST", headers: molisWorkControlHeaders(), body: JSON.stringify(${JSON.stringify(answer)})
    }).then(async response => ({ status: response.status, code: (await response.json()).code }))`);
    assert.equal(result.status, 200, result.code);
    await waitWork(browser, id, view => view.work.state === "completed");
    await barrier.release(late);
    await waitFor(`${ready} && ${field}.value === '${text}' && ${choice}?.textContent === '原问题已变，改为补充'`);
    await evaluate(`${field}.focus()`); await key(browser, "Enter");
    const status = 'document.querySelector("[data-assistant-composer] .mw-composer__status")';
    await waitFor(`${status}?.innerText.includes("核对发送方式")`);
    assert.equal(await evaluate(`!!${status}.querySelector("button")`), false, "the closed question cannot be retried");
    assert.equal(posts.length, 0);
    assert.equal(await evaluate(field + ".value"), text);
    const final = await readWork(browser, id);
    assert.equal(final.work.draft, text);
    assert.equal(final.rounds.at(-1)?.awaiting_input.length, 0);
    assert.equal(browser.model!.requests.length, 2);
  } finally { close(); await barrier.close(); }
});

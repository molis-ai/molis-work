import assert from "node:assert/strict";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { issueModel } from "./fixtures/issue-model.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { domCounters } from "./fixtures/dom-counters.js";
import { untilPasses } from "./fixtures/until-passes.js";
import { ASSISTANT_FOLD_KEY } from "./fixtures/assistant-fold.js";

test("CUI-01/19: switching a live conversation releases its subscription, and the old account keeps no visible work", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { command, sessionId, evaluate, on, waitFor } = browser;
  const id = await seedWork(browser, "这条记录只属于当前账号。");
  const active = new Set<string>();
  let starts = 0;
  await command("Network.enable", {}, sessionId);
  t.after(on("Network.requestWillBeSent", (message, session) => {
    if (session !== sessionId || !new URL((message.request as { url: string }).url).pathname.endsWith("/works/" + id + "/stream")) return;
    active.add(String(message.requestId));
    starts++;
  }));
  for (const name of ["Network.loadingFailed", "Network.loadingFinished"]) t.after(on(name, (event, session) => {
    if (session === sessionId) active.delete(String(event.requestId));
  }));
  await evaluate(`window.errors = []; addEventListener("error", e => errors.push(e.message)); addEventListener("unhandledrejection", e => errors.push(String(e.reason)))`);
  const answer = "document.querySelector('[data-assistant-thread] .assistant-msg--assistant')";
  const read = async () => {
    await openWork(browser, id);
    await waitFor(`${answer}?.textContent.includes('收到本次发送。')`);
    assert.equal(active.size, 1);
  };
  const leave = async () => {
    await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
    await waitFor(`!${CURRENT_WORK} && !${answer}`);
    await untilPasses(() => assert.equal(active.size, 0));
  };
  const cycle = async () => { await read(); await leave(); };
  await cycle(); await cycle();
  const before = await domCounters(command, sessionId);
  const turns = 24;
  for (let i = 0; i < turns; i++) await cycle();
  const after = await domCounters(command, sessionId);
  t.diagnostic(`${turns} switches: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  // Same noise allowance as VUX-36. A retained editor or stream exceeds it on every switch.
  assert.ok(after.listeners <= before.listeners + 10);
  assert.ok(after.nodes <= before.nodes + 200);
  assert.ok(after.arrays < before.arrays + 40);
  await read();
  assert.equal(starts, turns + 3);
  await putInput(browser, "切换账号前的最后一次编辑");
  await evaluate("molisWorkAccountTransition.prepare('switch')");
  await evaluate("molisWorkAccountTransition.resume()");
  assert.equal((await readWork(browser, id)).work.draft, "切换账号前的最后一次编辑");
  assert.equal(active.size, 1, "cancelling the switch keeps exactly the current stream");
  await evaluate("molisWorkAccountTransition.prepare('switch').then(() => molisWorkAccountTransition.invalidate())");
  await untilPasses(() => assert.equal(active.size, 0));
  assert.equal(await evaluate("!!document.querySelector('[data-assistant-island] *, [data-assistant-thread], [data-assistant-composer]')"), false);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: '" + id + "' } }))");
  assert.equal(starts, turns + 3);
  assert.deepEqual(await evaluate("errors"), []);
});

test("CUI-01/18: a late receipt cannot put a cleared conversation, its files or title back in the work list", { timeout: 90_000 }, async t => {
  const page = await replayWork(t);
  if (!page) return;
  const { workId, evaluate, click, waitFor } = page;
  const field = "document.querySelector('[data-assistant-composer] textarea')";
  const paused = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(page, "核对已收款的原始数据");
    await click("[data-assistant-composer] [data-composer-send]");
    const receipt = await paused.next();
    assert.equal(receipt.responseStatusCode, 200);
    const posting = JSON.parse(receipt.request.postData!).request_id;
    const recorded = `Object.values(localStorage).some(value => value.includes("${posting}"))`;
    assert.ok(await evaluate(recorded));
    // One work and a real Send. The permission change is the controlled SSE
    // clear. Publish that same absence on subsequent directory reads.
    await evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(["这份内容已撤权"], "账款核对.txt", { type: "text/plain" }));
      ${field}.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
    })()`);
    await waitFor("document.querySelector('[data-assistant-composer] .mw-upload:not(.is-reading)')");
    await evaluate(`(() => {
      const actual = window.molisWorkUiTransport;
      window.molisWorkUiTransport = (url, init) => new URL(url, location.href).pathname.endsWith("/api/assistant/works")
        ? Promise.resolve(Response.json({items:[], next_cursor:null})) : actual(url, init);
      emitFrame({type:'clear'});
    })()`);
    await waitFor(`!${CURRENT_WORK} && !window.liveConnections && !document.querySelector('[data-assistant-composer] .mw-upload')`);
    const previous = () => evaluate(`[...document.querySelectorAll('[data-assistant-island] *')].filter(el => [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.data.includes('按材料核验本周进度'))).map(el => el.className)`);
    assert.deepEqual(await previous(), [], "clearing removes the previous title everywhere");
    await putInput(page, "下一件工作");
    await paused.release(receipt);
    await waitFor(`!${recorded} && !document.querySelector('[data-assistant-island] [data-state=sending]')`);
    await waitFor(`document.querySelector('[data-assistant-head-title]').parentElement.dataset.about === 'new'`);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert.equal(await evaluate(`${field}.value`), "下一件工作");
    assert.deepEqual(await previous(), [], "settling an earlier Send does not restore the previous title");
    assert.equal(await evaluate(`document.querySelector('[data-assistant-island]').textContent.includes('按材料核验本周进度')`), false);
    assert.equal(await evaluate(`!!document.querySelector('[data-assistant-island] [data-work-id="${workId}"], .assistant-round[data-pending], [data-assistant-island] .mw-upload')`), false);
    assert.equal(page.model!.requests.length, 2);
  } finally { await paused.close(); }
});

test("CUI-18: folding the Assistant away keeps an old finished conversation and its attachment", { timeout: 90_000 }, async t => {
  const page = await replayWork(t);
  if (!page) return;
  const { evaluate, waitFor, click, workId } = page;
  const file = "document.querySelector('[data-assistant-composer] .mw-upload')";
  const close = async () => {
    await click(await evaluate<string>(ASSISTANT_FOLD_KEY));
    await waitFor("document.querySelector('[data-assistant-panel]').hidden");
  };
  await evaluate(`(() => {
    sample.work.updated_at = new Date(Date.now() - 16 * 60 * 1000).toISOString();
    sample.work.revision++;
    snapshot();
    const data = new DataTransfer();
    data.items.add(new File(["原始记录"], "上次的补充.txt", { type: "text/plain" }));
    document.querySelector('[data-assistant-composer] textarea').dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
  })()`);
  await waitFor(`${file}?.textContent.includes("上次的补充.txt") && !${file}.classList.contains("is-reading")`);
  await close();
  assert.equal(await evaluate(CURRENT_WORK), workId);
  assert.equal(await evaluate(`${file}?.textContent.includes("上次的补充.txt")`), true);
  await openWork(page, workId);
  await click("[data-assistant-composer] .mw-upload [data-composer-remove]");
  await waitFor(`!${file}`);
  await close();
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  assert.equal(await evaluate(CURRENT_WORK), workId, "an empty box is no reason to leave the conversation (BM-780)");
});

test("BM-780: a page opened again long after the last reply is still on the conversation the person left", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t);
  if (!page) return;
  const id = await seedWork(page, "先核对这份周报。");
  await openWork(page, id);
  // Twenty minutes later, by the page's own clock.
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: "{ const now = Date.now; Date.now = () => now() + 20 * 60 * 1000; }" }, page.sessionId);
  await page.navigate(() => page.command("Page.reload", {}, page.sessionId));
  // The works are read, then the conversation itself: both are behind the point where the page used to start a blank one.
  await page.waitFor("document.querySelector('[data-assistant-thread] .assistant-msg--assistant')?.textContent.includes('收到本次发送。')");
  assert.equal(await page.evaluate(CURRENT_WORK), id);
});

test("CUI-17: a question draft joins the page flush before an account change", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { question: "free-text", replyText: "" });
  if (!page) return;
  await putInput(page, "请追问缺少的报表口径");
  await page.click("[data-assistant-composer] [data-composer-send]");
  const field = "document.querySelector('[data-assistant-thread] [data-question] textarea')";
  await page.waitFor(`${field}?.checkVisibility()`);
  const id = await page.evaluate<string>(CURRENT_WORK);
  const text = "只计算已签收的本周订单";
  await page.evaluate(`(async () => {
    const input = ${field};
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await molisWorkAccountTransition.prepare("switch");
    molisWorkAccountTransition.resume();
  })()`);
  const view = await readWork(page, id);
  assert.equal(view.work.state, "waiting-input");
  const question = view.rounds[0]!.awaiting_input[0]!;
  assert.ok("html" in question && typeof question.html === "string" && question.html.includes(text), "the original question reopens with every word in place");
  assert.equal(page.model!.requests.length, 1, "a draft does not submit an answer");
});

test("CUI-17/18: switching away during a failed save keeps the unsent fields on their own question", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { question: "free-text", replyText: "" });
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await putInput(page, "请先问我缺少的口径");
  await click("[data-assistant-composer] [data-composer-send]");
  const field = "document.querySelector('[data-assistant-thread] [data-question] textarea')";
  const retry = "[data-assistant-thread] [data-question] [data-ix-note] button";
  await waitFor(`${field}?.checkVisibility()`);
  const id = await evaluate<string>(CURRENT_WORK);
  const text = "按签收日统计\n不包括已撤销的";
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/works/*/question-draft", requestStage: "Request" }]);
  try {
    await evaluate(`(() => {
      const input = ${field};
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await click("[data-assistant-composer] [data-composer-add]");
    await click("[data-assistant-composer] [data-composer-control=new]");
    const first = await barrier.next();
    await waitFor(`!${CURRENT_WORK} && !${field}`);
    await barrier.drop(first);
    await putInput(page, "另一段话");
    await openWork(page, id);
    await waitFor(`${field}?.checkVisibility()`);
    assert.equal(await evaluate(field + ".value"), text, "a failed save while leaving cannot erase the person's answer");
    await waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
    await click(retry);
    const again = await barrier.next();
    assert.deepEqual(JSON.parse(again.request.postData!), JSON.parse(first.request.postData!));
    await barrier.release(again);
    await waitFor(`!document.querySelector('${retry}')`);
    assert.equal((await readWork(page, id)).work.state, "waiting-input");
    assert.equal(page.model!.requests.length, 1);
  } finally { await barrier.close(); }
});

for (const stage of ["request", "response"] as const) test(
  `CUI-17: after restart a closed question can be asked again with its draft despite a delayed ${stage}`, { timeout: 90_000 }, async t => {
  const draft = "按签收日统计，退单口径待确认", amended = draft + "。扣除已撤销的记录。";
  let requests!: unknown[];
  const behavior = { question: "free-text" as const, replyText: "" };
  let id!: string;
  const page = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    projectPlugins: [],
    async prepareHome(home) {
      ({ requests } = await issueModel(t, home, behavior));
      const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
      try {
        const server = await serveTestHost(null, { home, host });
        try {
          const sent = await server.web.post<AssistantSendResult>("/api/assistant/send", {
            text: "请核对本周报表", request_id: crypto.randomUUID(), scope: PERSONAL_SPACE_PROJECT_ID,
          });
          id = sent.work.work_id;
          const path = `/api/assistant/works/${id}`;
          const read = () => server.web.get<AssistantWorkView>(path);
          await untilPasses(async () => assert.equal((await read()).work.state, "waiting-input"), { timeout: 15_000 });
          const { pending_id, pending_revision } = (await read()).rounds[0]!.awaiting_input[0]!;
          await server.web.post(path + "/question-draft", { run_id: sent.run_id, pending_id, pending_revision, values: { text: draft } });
        } finally { await server.close(); }
      } finally { await host.close(); }
    },
  });
  if (!page) return;
  await page.navigate(() => page.command("Page.navigate", { url: page.origin + "/" }, page.sessionId));
  await page.waitFor("document.querySelector('[data-assistant-composer]')");
  await openWork(page, id);
  const card = "[data-assistant-thread] [data-question]";
  const value = `document.querySelector('${card} textarea')?.value`;
  await page.waitFor(`${value} === ${JSON.stringify(draft)}`);
  const question = (await readWork(page, id)).rounds[0]!.awaiting_input[0]!;
  assert.equal(question.parked, true);
  if (stage === "request") {
    const refused = await page.evaluate(`(async () => {
      const url = '/api/assistant/works/${id}/recovery';
      const { run_id, version } = (await (await fetch(url)).json()).rounds[0];
      const response = await fetch(url, { method: 'POST', headers: molisWorkControlHeaders(),
        body: JSON.stringify({ run_id, version: [version] }) });
      return [(await response.json()).code, (await (await fetch(url)).json()).rounds[0]?.version === version];
    })()`);
    assert.deepEqual(refused, ["assistant.invalid", true], "an array cannot stand in for the confirmed version");
  }
  // Window A edits the same parked question. Delay the autosave or its receipt until
  // window B has closed it, then check both screens and the model request.
  const { targetId } = await page.command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  t.after(() => page.command("Target.closeTarget", { targetId }).catch(() => undefined));
  const other = await page.openPage(targetId);
  await other.viewport(1280, 900);
  await other.command("Page.navigate", { url: page.origin + "/" });
  // The composer is in the server's markup; it hears a page request only once the page's own programs have run.
  await other.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-composer]')");
  await other.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: "${id}" } }))`);
  await other.wait(`${value} === ${JSON.stringify(draft)}`);
  const late = await sendBarrier({ ...page, sessionId: other.sessionId },
    ["Request", "Response"].map(requestStage => ({ urlPattern: "*/api/assistant/works/*/question-draft", requestStage })));
  const older = "另一窗口尚未核对的版本";
  await other.evaluate(`(() => {
    const field = document.querySelector('${card} textarea');
    field.value = ${JSON.stringify(older)};
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const oldWrite = await late.next();
  assert.equal(JSON.parse(oldWrite.request.postData!).values.text, older);
  const deliver = async () => { await late.release(oldWrite); return late.next(); };
  const earlierReceipt = stage === "response" ? await deliver() : undefined;
  await page.click(".assistant-problem .mw-btn--secondary");
  await page.waitFor("document.querySelector('.assistant-problem .mw-btn--primary')");
  const editAndClose = () => page.evaluate(`(() => {
    const field = document.querySelector('${card} textarea');
    field.value = ${JSON.stringify(amended)};
    field.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector(".assistant-problem .mw-btn--primary").click();
  })()`);
  const saving = await sendBarrier(page, [{ urlPattern: "*/api/assistant/works/*/question-draft", requestStage: "Request" }]);
  try {
    await editAndClose();
    const first = await saving.next();
    assert.equal(JSON.parse(first.request.postData!).values.text, amended);
    assert.equal((await readWork(page, id)).work.state, "needs-check", "close waits for the unsent answer");
    await saving.drop(first);
    await page.waitFor(`document.querySelector('${card} [data-ix-note] button')?.checkVisibility()`);
    assert.equal(await page.evaluate(value), amended);
    assert.equal((await readWork(page, id)).work.state, "needs-check", "a failed save keeps the original question open");
    await page.click(".assistant-problem .mw-btn--primary");
    const retry = await saving.next();
    assert.deepEqual(JSON.parse(retry.request.postData!), JSON.parse(first.request.postData!));
    await saving.release(retry);
  } finally { await saving.close(); }
  const closed = await waitWork(page, id, view => view.work.state !== "needs-check");
  const retained = closed.rounds[0]!.awaiting_input[0];
  assert.equal(retained?.answerable, false);
  assert.ok(retained && "html" in retained && typeof retained.html === "string" && retained.html.includes(draft));
  const checkClosed = (view: AssistantWorkView) => {
    assert.equal("has_waiting_step" in view && view.has_waiting_step, false);
    for (const name of ["next_html", "next_all_html"] as const) {
      const row = Reflect.get(view, name);
      assert.ok(typeof row === "string" && !row.includes("question:" + question.pending_id));
    }
  };
  checkClosed(closed);
  const again = card + " [data-ix-action=reask]";
  await page.waitFor(`document.querySelector('${again}')?.checkVisibility()`);
  try {
    if (earlierReceipt) {
      await other.wait(`document.querySelector('${again}')?.checkVisibility()`);
      assert.equal(earlierReceipt.responseStatusCode, 200);
      assert.equal(await other.evaluate(value), amended, "the locked form comes from the saved version, not an older unacknowledged edit");
      await late.release(earlierReceipt);
    } else {
      const response = await deliver();
      await late.release(response);
      assert.equal(response.responseStatusCode, 409, "a late autosave cannot change the closed answer");
      await other.wait(`document.querySelector('${card} [data-ix-note][data-tone=error]')?.checkVisibility()`);
      assert.equal(await other.evaluate(value), older, "the other window keeps its unsaved words");
      const compare = card + " [data-ix-note] button";
      assert.equal(await other.evaluate(`document.querySelector('${again}').disabled`), true);
      await other.click(compare);
      assert.equal(await other.evaluate(value), amended, "both windows see the answer asking again would use");
      assert.equal(await other.evaluate(`document.querySelector('${again}').disabled`), false);
      assert.equal(await other.evaluate(`document.activeElement.matches('${compare}')`), true);
      await other.click(compare);
      assert.equal(await other.evaluate(value), older);
      assert.equal(await other.evaluate(`document.querySelector('${again}').disabled`), true);
    }
  } finally { await late.close(); }
  assert.equal(await page.evaluate(value), amended);
  assert.equal(await page.evaluate(`document.querySelector('${card} textarea').matches(':disabled')`), true);
  assert.equal(await page.evaluate(`document.querySelector('${card} [data-ix-action=answer]') === null`), true);
  const now = await page.evaluate<string>("document.querySelector('[data-assistant-strip-now]').textContent");
  assert.ok(!now.includes(question.prompt), "a closed question is no longer due");
  behavior.replyText = "请确认退单的统计口径。";
  await page.click(again);
  const after = await waitWork(page, id, view => view.rounds.length === 2 && view.work.state === "completed");
  assert.equal(after.rounds[0]!.awaiting_input[0]?.answerable, false);
  assert.notEqual(after.rounds[1]!.run_id, after.rounds[0]!.run_id);
  checkClosed(after);
  assert.ok(JSON.stringify(requests.at(-1)).includes(amended), "the new round reads the latest saved draft");
  assert.ok(!JSON.stringify(requests.at(-1)).includes(older), "a late draft from another window never reaches the model");
});

test("an interrupted conversation shows why it cannot close, and can check again after an empty read", { timeout: 90_000 }, async t => {
  const page = await replayWork(t, "project", "ja");
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  const panel = ".assistant-problem", button = panel + " .mw-btn--secondary";
  await evaluate(`(() => {
    const actual = window.molisWorkUiTransport;
    const round = { run_id: sample.rounds.at(-1).run_id, version: 1, can_close: true, blockers: [], operations: [] };
    const reports = [
      { blockers: ["記録を確認できません <b>通信</b>"], rounds: [round] },
      { blockers: [], rounds: [] },
      { blockers: [], rounds: [round] },
    ];
    window.molisWorkUiTransport = (url, init) => new URL(url, location.href).pathname.endsWith("/recovery")
      ? Promise.resolve(Response.json({ ...reports.shift(), steps: [] })) : actual(url, init);
    sample.work.state = "needs-check";
    sample.work.revision++;
    sample.problem = { message: "中断" };
    snapshot();
  })()`);
  const close = `document.querySelector('${panel} [data-assistant-round-close]')`;
  const message = `document.querySelector('${panel} [role=status]')?.textContent`;
  await waitFor(`document.querySelector('${button}')?.checkVisibility()`);
  await click(button);
  await waitFor(`${message}?.includes("記録を確認できません <b>通信</b>")`);
  assert.equal(await evaluate(close + " === null"), true);
  await click(button);
  await waitFor(`${message} && !${message}.includes("通信") && !document.querySelector('${button}').disabled`);
  assert.equal(await evaluate(close + " === null"), true);
  await click(button);
  await waitFor(`${close}?.checkVisibility()`);
  assert.equal(await evaluate(`${close}.dataset.assistantRoundClose === sample.rounds.at(-1).run_id`), true);
});

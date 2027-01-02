import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { serveTestHost } from "./fixtures/test-home.js";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { untilPasses } from "./fixtures/until-passes.js";

const chrome = sharedGoalChrome();
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { pageText } from "./fixtures/page-text.js";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { holdSubtaskDraft } from "./fixtures/subtask-draft-barrier.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ASSISTANT_FOLD_KEY } from "./fixtures/assistant-fold.js";

/** What the page looks like, kept only when the run is told to. */
async function shot(browser: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const to = process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", image = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, `subtask-${name}.png`), Buffer.from(image.data, "base64"));
}

/** What a hand-written reader of Markdown breaks: a bar inside a cell, and a link whose address has brackets of its own. */
const ADA = "https://en.wikipedia.org/wiki/Ada_(programming_language)", DRAWN = `\n\n| Command | Use |\n| --- | --- |\n| \`ls \\| wc\` | count |\n\n[Ada](${ADA})`;
const userTexts = (body: ModelWire) => body.messages.filter(message => message.role === "user").map(message => typeof message.content === "string" ? message.content : JSON.stringify(message.content));

// SAI-01/02/04/05/07/11/15: real local HTTP provider, installed SDK, resident Host, native page, original Work/child histories.
// The model responses are scripted; this is engineering integration evidence, not a real-provider or user acceptance claim.
for (const place of ["project", "home"] as const) for (const source of ["work", "sdk"] as const) test(`Assistant ${place} ${source} child opens in a conversation tab, continues its own context, and leaves main input untouched`, { timeout: 120_000 }, async t => {
  let parentCalls = 0, childCalls = 0; const bodies: ModelWire[] = [];
  const followUp = Promise.withResolvers<void>(), last = Promise.withResolvers<void>();
  t.after(() => { followUp.resolve(); last.resolve(); });
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, prepareHome: async home => {
    await recordingTextModel(t, home, async body => {
      bodies.push(body);
      const words = userTexts(body).join("\n");
      if (userTexts(body)[0]?.includes(`CHILD_${source}_59`)) {
        childCalls++;
        if (words.includes("WAIT_FOR_CHILD_STOP")) await last.promise;
        if (words.includes(`FOLLOW_UP_${source}_59`)) await followUp.promise;
        return reply(undefined, `Child answer ${childCalls}` + (childCalls === 1 ? DRAWN : ""));
      }
      if (words.includes(`PARENT_${source}_59`) && ++parentCalls === 1) {
        if (source === "work") return reply({ name: "delegate-work", input: { title: "真实子任务 59", brief: `CHILD_${source}_59: reply with one sentence.`, acceptance: "一句话" } });
        return reply({ name: "delegate-work", input: { subagent: { instruction: `CHILD_${source}_59: reply with one sentence.`, tools: [], idempotencyKey: "ui-child" } } });
      }
      return reply(undefined, "Parent stays here.");
    });
  } }); if (!browser) return;
  const width = place === "home" ? source === "work" ? 390 : 1024 : 1440;
  // Beside the input there is room for the tasks at 1440 only: narrower, they lie over the conversation when asked for.
  const over = width < 1440;
  const locale = source === "sdk" ? "en" : "zh", theme = source === "sdk" ? "dark" : "light";
  await browser.command("Emulation.setDeviceMetricsOverride", { width, height: 960, deviceScaleFactor: 1, mobile: width === 390 }, browser.sessionId);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  await browser.command("Network.setCookie", { name: "molis_work_locale", value: locale, url: browser.origin }, browser.sessionId);
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `window.__subtaskErrors=[];addEventListener('error',e=>window.__subtaskErrors.push(e.message));addEventListener('unhandledrejection',e=>window.__subtaskErrors.push(String(e.reason?.stack??e.reason)));` }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: place === "project" ? `${browser.origin}/projects/${browser.projectId}/` : `${browser.origin}/` }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input')", 20_000);
  const base = place === "project" ? `/projects/${browser.projectId}/api/assistant` : "/api/assistant";
  const scope = place === "project" ? browser.projectId! : PERSONAL_SPACE_PROJECT_ID;
  assert.equal(await browser.evaluate("!!document.querySelector('script[data-page-part=assistant-subtasks]')"), false, "subtask program is not fetched before first opening");
  const sent = await browser.evaluate<AssistantSendResult>(`fetch(${JSON.stringify(base + "/send")}, {method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({text:${JSON.stringify(`PARENT_${source}_59`)},scope:${JSON.stringify(scope)},request_id:crypto.randomUUID()})}).then(r=>r.json())`);
  assert.ok(sent.work, JSON.stringify(sent));
  await browser.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open',{detail:{work_id:${JSON.stringify(sent.work.work_id)}}}))`);
  const read = () => browser.evaluate<AssistantWorkView>(`fetch(${JSON.stringify(base + "/works/" + sent.work.work_id)}).then(r=>r.json())`);
  let current: AssistantWorkView | undefined;
  // The parent takes up what its child first handed back before the person writes to the child: it waits for all its parts, one the person went on with included.
  for (const end = Date.now() + 35_000; Date.now() < end;) {
    current = await read();
    for (const review of current.reviews) await browser.evaluate(`fetch(${JSON.stringify(base + "/works/" + sent.work.work_id + "/reviews/" + review.review_id)}, {method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({decision:'approve',version:${JSON.stringify(review.version)}})}).then(r=>r.json())`);
    if (childCalls && (source === "work" ? current.delegated?.some(child => child.state === "completed") && current.rounds.length === 2 && current.work.state === "completed" : current.sdk_subtasks && "children" in current.sdk_subtasks && current.sdk_subtasks.children.some(child => child.state === "completed"))) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(childCalls, JSON.stringify(current));
  if (source === "sdk") {
    await browser.waitFor("[...document.querySelectorAll('.assistant-msg--note')].some(node=>node.textContent.includes('Child answer 1'))", 15_000);
    const report = await browser.evaluate<{ folded: boolean; call: string }>(`(() => {
      const note = [...document.querySelectorAll('.assistant-msg--note')].find(el => el.textContent.includes('Child answer 1'));
      const process = note.closest('.mw-process details');
      return { folded: Boolean(process && !process.open && !note.checkVisibility()), call: note.closest('.mw-process__step')?.dataset.readingKey };
    })()`);
    assert.ok(report.folded, "an original subagent report stays available inside the one process summary");
    const currentRun = (await read()).rounds.at(-1)!;
    const child = currentRun.activity.find(item => item.verb === "child")!;
    assert.equal(currentRun.turns.find(turn => turn.text.includes("Child answer 1") && turn.kind === "notice")?.report_for, child.call_id);
    assert.equal(report.call, child.sequence + ":" + child.call_id, "a report belongs to its exact child row");
    const peer = await browser.evaluate<string[]>("[...document.querySelectorAll('.assistant-msg--note')].map(node=>node.textContent)");
    assert.doesNotMatch(peer.join("\n"), /resume: subagent|board-report|A person added input to subagent/, "SAI-07: parent notices show the original report summary, without model protocol");
  }
  const notices = async () => (await browser.evaluate<{ notifications: PersonNotifications }>(`fetch("/api/attention").then(r=>r.json())`)).notifications.items.filter(one => one.unseen && one.channel_id === "done");
  await notices();
  await browser.evaluate(`fetch(${JSON.stringify(base + "/notices")},{method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({work_id:${JSON.stringify(sent.work.work_id)},state:'seen'})}).then(r=>r.json())`);
  const entry = ".assistant-board button.mw-task-line:not([data-board-group])";
  const ready = async () => {
    await browser.waitFor("document.querySelector('.assistant-board button.mw-task-line')", 15_000);
    if (over) await browser.click(".mw-task-glance");
    await browser.waitFor(`document.querySelector('${entry}')?.offsetWidth > 0`);
  };
  await ready();
  await browser.evaluate(`(() => { const input=document.querySelector('[data-assistant-composer] .mw-composer__input');input.value='main draft stays';input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  if (place === "home" && source === "sdk") {
    // P1-11 / localhost-02: retired SDK subtask /wait long-polling endpoint returns 404; live updates arrive over `/api/events` SSE.
    const sdkTasks = current?.sdk_subtasks;
    assert.ok(sdkTasks && "children" in sdkTasks && sdkTasks.children[0]?.state === "completed");
    const child = sdkTasks.children[0]!;
    const waitPath = base + "/works/" + sent.work.work_id + "/sdk-subtasks/" + child.parent_run.run_id + "/" + child.subagent_id + "/wait?timeout=0";
    assert.equal(await browser.evaluate<number>(`fetch(${JSON.stringify(waitPath)}).then(r=>r.status)`), 404);

    // SAI-04/11: the first load is still pending when its parent is closed; a late error cannot reopen it.
    const held = Promise.withResolvers<{ requestId: string; session: string | undefined }>();
    const off = browser.on("Fetch.requestPaused", (event, session) => held.resolve({ requestId: String(event.requestId), session }));
    t.after(off);
    await browser.command("Fetch.enable", { patterns: [{ urlPattern: "*/assets/molis-work-assistant-subtasks.js", requestStage: "Request" }] }, browser.sessionId);
    await browser.click(entry);
    const request = await held.promise;
    await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
    await browser.command("Fetch.failRequest", { requestId: request.requestId, errorReason: "ConnectionFailed" }, request.session);
    await browser.command("Fetch.disable", {}, browser.sessionId); off();
    await browser.waitFor("!document.querySelector('script[data-page-part=assistant-subtasks]')");
    assert.equal(await browser.evaluate("!!document.querySelector('[data-child-record]')"), false);
    await browser.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open',{detail:{work_id:${JSON.stringify(sent.work.work_id)}}}))`);
    await ready();
  }
  const workPath = source === "work" ? base + "/works/" + current!.delegated![0]!.work_id : undefined;
  const draftPath = place === "home" ? workPath : undefined;
  const followUpText = `FOLLOW_UP_${source}_59`;
  const writeDraft = (draft: string) => browser.evaluate<boolean>(`fetch(${JSON.stringify(draftPath + "/draft")},{method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({draft:${JSON.stringify(draft)}})}).then(response=>response.ok)`);
  if (draftPath) assert.equal(await writeDraft(followUpText), true);
  await browser.evaluate(`window.__subtaskEntry=document.querySelector('${entry}')`);
  assert.equal(await browser.evaluate("document.querySelectorAll('.assistant-board button.mw-task-line').length"), 1);
  await browser.click(entry);
  try { await browser.waitFor("document.querySelector('[data-child-record] .mw-subtask__composer .mw-composer__input')", 15_000); }
  catch (error) { t.diagnostic(JSON.stringify(await browser.evaluate("({errors:window.__subtaskErrors,bar:!!document.querySelector('[data-work-bar]'),float:document.querySelector('[data-child-record]')?.outerHTML.slice(0,1500)})"))); throw error; }
  assert.equal(await browser.evaluate("document.querySelectorAll('script[data-page-part=assistant-subtasks]').length"), 1, "both native shells load the same shared program once");
  const childInput = "document.querySelector('[data-child-record] .mw-subtask__composer .mw-composer__input')";
  await browser.waitFor(`${childInput} && !${childInput}.disabled`);
  // Its reply is drawn as in the conversation it came from, not shown as it was typed.
  assert.deepEqual(await browser.evaluate(`(() => { const words = document.querySelector('[data-child-record] .mw-subtask__message[data-role=assistant] .mw-subtask__words');
    return [[...words.querySelectorAll('td')].map(cell => cell.textContent.trim()), words.querySelector('a')?.getAttribute('href')]; })()`), [["ls | wc", "count"], ADA]);
  assert.equal(await browser.evaluate(`[...document.querySelectorAll('[data-child-record] .mw-subtask__message')].filter(message => message.textContent.includes('CHILD_${source}_59')).length`), 1, "what it was asked stands there once");
  // SAI-13: the tab keeps both drafts but exposes only the active recipient.
  assert.deepEqual(await browser.evaluate(`[!!document.querySelector('[data-work-task-float]'), document.querySelector('[data-assistant-composer]').offsetHeight,
    ${childInput}.offsetWidth > 0, ${childInput}.placeholder.length > 0, document.querySelectorAll('.assistant-records [aria-selected=true]').length]`), [false,0,true,true,1]);
  const layout = await browser.evaluate<{ left: number; right: number; top: number; bottom: number; viewport: number; height: number; theme: string; locale: string }>(`(() => {
    const rect=document.querySelector('.assistant-task-record').getBoundingClientRect();
    return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,viewport:innerWidth,height:innerHeight,theme:document.documentElement.dataset.resolvedTheme,locale:document.documentElement.lang};
  })()`);
  assert.ok(layout.left >= 0 && layout.right <= layout.viewport + 1 && layout.top >= 0 && layout.bottom <= layout.height + 1, JSON.stringify(layout));
  assert.equal(layout.theme, theme); assert.ok(layout.locale.startsWith(locale));
  await shot(browser, `${source === "work" ? "part" : "helper"}-${width}-${locale}-${theme}`);
  const before = childCalls;
  // Every save of the draft fails until the page says so: a send saves it once more by itself where the first one failed before it.
  const failsDraft = place === "project" && Boolean(workPath), stopFailing = !failsDraft ? () => {} : browser.on("Fetch.requestPaused", (event, session) => void browser.command("Fetch.failRequest", { requestId: String(event.requestId), errorReason: "ConnectionFailed" }, session).catch(() => undefined));
  if (failsDraft) {
    t.after(stopFailing);
    await browser.command("Fetch.enable", { patterns: [{ urlPattern: `*${workPath}/draft` }] }, browser.sessionId);
  }
  if (draftPath) {
    // B59-FIX-02: Work restored the first revision. A later owner write must survive sending the visible text.
    await browser.waitFor(`${childInput}.value === ${JSON.stringify(followUpText)}`);
    assert.equal(await writeDraft("a newer draft from another page"), true);
    await browser.evaluate(`${childInput}.focus()`);
  } else {
    await browser.evaluate(`(() => { const input=${childInput};input.value=${JSON.stringify(followUpText)};input.dispatchEvent(new Event('input',{bubbles:true}));input.focus(); })()`);
  }
  await browser.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, browser.sessionId);
  if (failsDraft) {
    // B59-FIX-02: a failed Work autosave must leave the same edit retryable without retyping it.
    const retry = '[data-child-record] [data-composer-status-action="retry"]';
    await browser.waitFor(`document.querySelector(${JSON.stringify(retry)})`);
    stopFailing();
    await browser.command("Fetch.disable", {}, browser.sessionId);
    assert.equal(await browser.evaluate(`${childInput}.value`), followUpText);
    assert.equal(childCalls, before);
    // The original turn entered recovery just before dispatch. The Host refused this Send before handing it off.
    const barrier = await sendBarrier(browser, [{ urlPattern: `*${workPath}/subtasks/part`, requestStage: "Request" }], "POST");
    const refused = pageText("zh")("workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first");
    try {
      await browser.click(retry);
      const attempt = await barrier.next();
      const body = JSON.stringify({ state: "not-applied", reason: refused, recovery: "check_result" });
      await browser.command("Fetch.fulfillRequest", { requestId: attempt.requestId, responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(body).toString("base64") }, browser.sessionId);
      const own = `${childInput}.closest(".mw-composer")`;
      await browser.waitFor(`${own}.matches("[data-state=unknown],[data-state=failed]")`);
      assert.deepEqual(await browser.evaluate(`[${childInput}.value, ${own}.dataset.state,
        ${own}.innerText.includes(${JSON.stringify(refused)})]`), [followUpText, "failed", true]);
      assert.equal(childCalls, before);
    } finally { await barrier.close(); }
    await browser.click("[data-child-record] .assistant-task-input [data-composer-send]");
  }
  try { await browser.waitFor(`document.querySelector('[data-child-record]')?.textContent.includes('FOLLOW_UP_${source}_59')`, 20_000); }
  catch (error) { t.diagnostic(JSON.stringify({ parentCalls, childCalls, view: await read(), ui: await browser.evaluate("({errors:window.__subtaskErrors,float:document.querySelector('[data-child-record]')?.outerHTML})") })); throw error; }
  for (const end = Date.now() + 20_000; childCalls === before && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(childCalls, before + 1);
  assert.ok(bodies.some(body => userTexts(body).some(text => text.includes(`FOLLOW_UP_${source}_59`))));
  if (draftPath) assert.equal((await browser.evaluate<AssistantWorkView>(`fetch(${JSON.stringify(draftPath)}).then(response=>response.json())`)).work.draft, "a newer draft from another page");
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "main draft stays");
  await browser.evaluate("window.dispatchEvent(new Event('focus'))");
  try { await browser.waitFor("document.querySelector('.assistant-task-record [data-subtask-action=stop]') && document.querySelector('.assistant-board [aria-current=true]')?.dataset.task === window.__subtaskEntry.dataset.task", 15_000); }
  catch (error) { t.diagnostic(JSON.stringify({ before, parentCalls, childCalls, original: current, now: await read(), ui: await browser.evaluate("({hidden:document.hidden,entry:window.__subtaskEntry.outerHTML,path:document.querySelector('[data-assistant-side-path]')?.textContent,errors:window.__subtaskErrors})") })); throw error; }
  await browser.evaluate(`${childInput}.focus()`);
  await browser.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, browser.sessionId);
  await browser.waitFor("!document.querySelector('[data-child-record]')");
  await browser.waitFor("document.activeElement?.dataset.task===window.__subtaskEntry.dataset.task");
  assert.equal(await browser.evaluate("document.activeElement===window.__subtaskEntry"), true, "the live row and its focus survive a refresh");
  assert.equal(await browser.evaluate("!!document.querySelector('.assistant-task-record [data-subtask-action], .assistant-task-record [data-subtask-message],.assistant-task-input textarea')"), false, "closed tabs retain reading and draft references, never hidden original actions or content");
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "main draft stays");
  // A result still being read in the open parent is correctly marked seen. Close it before this new reply arrives.
  await browser.click(entry); await browser.waitFor(childInput);
  await browser.click(".assistant-records [data-current] [data-record-close]");
  await browser.waitFor("!document.querySelector('[data-child-record]') && document.activeElement?.dataset.task===window.__subtaskEntry.dataset.task");
  await browser.click(entry); await browser.waitFor(childInput);
  // CUI-22 replaces the former floating card. Choose the conversation explicitly
  // before typing there; the child remains open, with its separate draft.
  await browser.click(".assistant-records .mw-record-tab:first-child [role=tab]");
  await browser.click("[data-assistant-composer] .mw-composer__input");
  assert.equal(await browser.evaluate("document.activeElement===document.querySelector('[data-assistant-composer] .mw-composer__input')"), true);
  assert.equal(await browser.evaluate("document.activeElement.value"), "main draft stays");
  assert.equal(await browser.evaluate("document.querySelectorAll('.assistant-records [role=tab]').length"), over ? 3 : 2);
  await browser.click(".assistant-records .mw-record-tab:last-child [role=tab]");
  await browser.waitFor(childInput);
  await browser.click(".assistant-records [data-current] [data-record-close]");
  await browser.waitFor("!document.querySelector('[data-child-record]')");
  await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-panel]').hidden"), true, "minimize closes the parent before the reply arrives");
  followUp.resolve();
  let updates: PersonNotifications["items"] = [];
  for (const end = Date.now() + 15_000; Date.now() < end;) {
    updates = (await notices()).filter(one => one.work_id === sent.work.work_id);
    if (updates.length) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(updates.length, 1, "a closed task tab still leaves the new result at the parent entry");
  assert.ok("key" in updates[0]!.text && updates[0]!.text.key === "workbench.assistant-notice.subtask-result");
  assert.equal((await read()).rounds.length, source === "work" ? 2 : 1, "result observation never restarts the parent");
  await browser.evaluate(`fetch("/api/notifications",{method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({notification_id:${JSON.stringify(updates[0]!.notification_id)},state:'seen'})}).then(r=>r.json())`);
  assert.equal((await notices()).filter(one => one.work_id === sent.work.work_id).length, 0, "original result replay preserves the read state");
  if (place === "project" && workPath) {
    // Lose both the actual stop response and the automatic check. An explicit
    // check after reopening the child must address the same request exactly once.
    await browser.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open',{detail:{work_id:${JSON.stringify(sent.work.work_id)}}}))`);
    await ready();
    await browser.click(entry);
    await browser.waitFor(`${childInput} && !${childInput}.disabled`);
    await browser.evaluate(`(() => { const input=${childInput};input.value='WAIT_FOR_CHILD_STOP';input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await browser.click("[data-child-record] .assistant-task-input [data-composer-send]");
    const stop = "[data-child-record] [data-subtask-action=stop]", check = "[data-child-record] [data-subtask-check]";
    await browser.waitFor(`document.querySelector('${stop}') && document.querySelector('[data-child-record]').textContent.includes('WAIT_FOR_CHILD_STOP')`);
    const originalRounds = (await read()).rounds.map(round => round.run_id), originalCalls = parentCalls;
    const control = await sendBarrier(browser, [{ urlPattern: `*${workPath}/subtasks/part*`, requestStage: "Response" }], "POST");
    let original = "";
    try {
      await browser.click(stop);
      const first = await control.next(), { command, part } = JSON.parse(first.request.postData!);
      assert.equal(command.kind, "stop");
      assert.ok(command.request_id);
      assert.deepEqual([part.work_id, part.run], [current!.delegated![0]!.work_id, command.child_run], "exactly the round and the assignment on show");
      await control.drop(first);
      const auto = await control.next();
      original = `${workPath}/subtasks/part/requests/${command.request_id}`;
      assert.equal(new URL(auto.request.url).pathname, original);
      await control.drop(auto);
      await browser.waitFor(`document.querySelector('${check}')`);
      await browser.click(".assistant-records [data-current] [data-record-close]");
      await browser.waitFor("!document.querySelector('[data-child-record]')");
      await browser.click(entry);
      await browser.waitFor(`document.querySelector('${check}')`);
      await browser.click(check);
      const manual = await control.next();
      assert.equal(new URL(manual.request.url).pathname, original);
      assert.equal(manual.responseStatusCode, 200);
      await control.release(manual);
      await browser.waitFor(`!document.querySelector('${check}') && document.querySelector('[data-child-record] [data-subtask-action=continue]')`);
      assert.equal((await read()).delegated![0]!.state, "stopped");
      assert.equal(parentCalls, originalCalls, "checking the original stop does not invoke the parent again");
      assert.deepEqual((await read()).rounds.map(round => round.run_id), originalRounds);
    } finally { last.resolve(); await control.close(); }
    assert.equal((await browser.evaluate<{ state: string }>(`fetch(${JSON.stringify(original)},{method:'POST',headers:molisWorkControlHeaders(),body:'{}'}).then(r=>r.json())`)).state, "applied");
  }
  if (place === "home" && source === "sdk") {
    // B59-FIX-01/02: a close before the first budget POST leaves the same action usable on the Home tab.
    await browser.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open',{detail:{work_id:" + JSON.stringify(sent.work.work_id) + "}}))");
    await ready();
    const extend = "[data-child-record] [data-subtask-action=extend-budget]";
    await browser.click(entry);
    await browser.waitFor("document.querySelector(" + JSON.stringify(extend) + ") && " + childInput + ".disabled");
    const held = await holdSubtaskDraft(browser, "extend-budget");
    try {
      await browser.click(extend);
      await held.wait();
      await browser.click(".assistant-records [data-current] [data-record-close]");
      await browser.waitFor("!document.querySelector('[data-child-record]')");
    } finally { await held.release(); }
    await browser.click(entry);
    await browser.waitFor("document.querySelector(" + JSON.stringify(extend + ":not(:disabled)") + ")");
    assert.equal(held.posts(), 0, "closing during draft CAS prevents the intercepted request");
    assert.equal(childCalls, 2);
    await browser.click(extend);
    await browser.waitFor(childInput + " && !" + childInput + ".disabled");
    assert.equal(held.posts(), 1);
    held.dispose();
    assert.equal(childCalls, 2, "extending the original budget does not dispatch a run");
    const beforeRetry = (await read()).sdk_subtasks;
    assert.ok(beforeRetry && "children" in beforeRetry && beforeRetry.children[0]?.budget?.max_attempts === 5);
    await browser.evaluate("(() => { const input=" + childInput + ";input.value='SAI_THIRD_ASSISTANT';input.dispatchEvent(new Event('input',{bubbles:true})); })()");
    const send = "[data-child-record] .assistant-task-input [data-composer-send]";
    assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('[data-child-record] [data-composer-send]')].filter(node=>node.offsetWidth).map(node=>node.matches('${send}'))`), [true]);
    await browser.click(send);
    await browser.waitFor("document.querySelector('[data-child-record]')?.textContent.includes('Child answer 3')");
    assert.equal(childCalls, 3);
    assert.ok(bodies.some(body => userTexts(body).join("\n").includes("SAI_THIRD_ASSISTANT") && JSON.stringify(body.messages).includes("Child answer 2")));
    const afterRetry = await read(), children = afterRetry.sdk_subtasks;
    assert.ok(children && "children" in children);
    assert.equal(children.children[0]?.subagent_id, beforeRetry.children[0]!.subagent_id);
    assert.equal(children.children[0]?.child_run?.session_id, beforeRetry.children[0]!.child_run!.session_id);
    assert.notEqual(children.children[0]?.child_run?.run_id, beforeRetry.children[0]!.child_run!.run_id);
    assert.equal(afterRetry.rounds.length, 1);
  }
});

async function durationModel(t: TestContext, home: string, called: { parent: number; child: number }) {
  await recordingTextModel(t, home, async body => {
    const first = userTexts(body)[0] ?? "";
    if (first.includes("QUESTION_DURATION")) {
      if (++called.child === 1) return reply({ name: "ask-user", input: { why: "确认时长", questions: [{ id: "minutes", type: "number", prompt: "活动几分钟？", min: 15, max: 120, integer: true }] } });
      return reply(undefined, "活动为 45 分钟。");
    }
    if (first.includes("ASSIGN_DURATION") && ++called.parent === 1) return reply({ name: "delegate-work", input: { title: "核对活动时长", brief: "QUESTION_DURATION", acceptance: "明确活动时长。" } });
    return reply(undefined, "收到。");
  });
}

for (const continued of [false, true]) test(`CUI-21/22: a child question reaches the original card, one answer, one return, one take-back; late draft ${continued ? "after continuing" : "on this turn"}`, { timeout: 120_000 }, async t => {
  const called = { parent: 0, child: 0 };
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, prepareHome: home => durationModel(t, home, called) });
  if (!browser) return;
  const { waitFor, click, evaluate, command, sessionId } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  await browser.navigate(() => command("Page.navigate", { url: browser.origin + "/", }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  const result = await evaluate<AssistantSendResult>(`fetch("/api/assistant/send",{method:"POST",headers:molisWorkControlHeaders(),body:JSON.stringify({
    text:"ASSIGN_DURATION", scope:${JSON.stringify(PERSONAL_SPACE_PROJECT_ID)},request_id:crypto.randomUUID()
  })}).then(r=>r.json())`);
  assert.ok(result.work);
  const path = "/api/assistant/works/" + result.work.work_id;
  const read = () => evaluate<AssistantWorkView>(`fetch("${path}").then(r=>r.json())`);
  await evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open",{detail:{work_id:"${result.work.work_id}"}}))`);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    const view = await read();
    if (called.child && view.work.state === "completed") break;
    for (const review of view.reviews) await evaluate(`fetch("${path}/reviews/${review.review_id}",{method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({decision:'approve',version:${JSON.stringify(review.version)}})}).then(r=>r.json())`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(called.child, 1);
  const row = ".assistant-board button[data-task][data-state=waiting]";
  const form = ".assistant-task-record [data-subtask-owner-mounted]";
  const answer = form + ' [data-ix-action=answer]';
  const input = form + ' input:not([type=hidden])';
  const ui = () => evaluate(`[...document.querySelectorAll(".assistant-board,.assistant-task-record,.assistant-record-message")].map(node=>[node.innerText,node.querySelector('[data-state]')?.dataset.state])`);
  try {
    await waitFor(`document.querySelector("${row}")?.offsetWidth`);
    await evaluate(`window.originRow = document.querySelector("${row}")`);
    // Replay the same real question as history, then during the instant a
    // handover leaves no current target. Neither can acquire the new editor.
    const childPath = "/api/assistant/works/" + (await read()).delegated![0]!.work_id + "/subtasks/part";
    await evaluate(`(async () => {
      const original = await fetch("${childPath}").then(response => response.json());
      window.savedTransport = window.molisWorkUiTransport;
      window.historyDraftWrites = 0;
      window.molisWorkUiTransport = (url, init) => {
        const path = new URL(url, location.href).pathname;
        if (path.endsWith("/question-draft")) window.historyDraftWrites++;
        if (path !== "${childPath}") return window.savedTransport?.(url, init);
        const record = structuredClone(original);
        record.part.unconfirmed = true; record.conversation.input_unavailable = "changed meanwhile";
        for (const question of record.conversation.questions) question.answerable = false;
        if (window.handover) { delete record.part.binding; delete record.conversation.child.child_run; }
        return Promise.resolve(Response.json(record));
      };
    })()`);
    for (const handover of [false, true]) {
      await evaluate(`window.handover = ${handover}`);
      await click(row);
      await waitFor(`document.querySelector("${input}")?.offsetHeight`);
      assert.equal(await evaluate(`document.querySelector("${input}").matches(':disabled')`), true, "history remains legible and read-only");
      assert.equal(await evaluate(`document.querySelector("${answer}")`), null);
      await evaluate(`document.querySelector("${input}").dispatchEvent(new Event('input', {bubbles:true}))`);
      for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
      await waitFor("document.activeElement === window.originRow");
      assert.equal(await evaluate("window.historyDraftWrites"), 0);
    }
    await evaluate("window.molisWorkUiTransport = window.savedTransport");
    await click(row);
    await waitFor(`document.querySelector("${input}")?.offsetHeight`);
    assert.equal(await evaluate(`document.querySelectorAll("${answer}").length`), 1);
    // innerText also includes the clipped, accessible fieldset legend. Check both roles and the rendered size.
    assert.deepEqual(await evaluate(`(() => {
      const record = document.querySelector(".assistant-task-record");
      const legend = record.querySelector("[data-ix-fields] > legend");
      const box = legend.getBoundingClientRect();
      const clipped = box.width <= 1 && box.height <= 1 && getComputedStyle(legend).clip !== "auto";
      const title = record.querySelector("[data-ix-question] h3");
      return [title.innerText, title.offsetWidth > 1, legend.innerText, clipped,
        record.innerText.split("确认时长").length - 1 - Number(clipped)];
    })()`), ["确认时长", true, "确认时长", true, 1], "one visible heading and a named fieldset for screen readers");
    assert.equal(await evaluate(`document.activeElement?.matches("${input}")`), true, "focus goes to the unanswered field on the original card");
    await waitFor("document.querySelector('.assistant-task-input [data-composer-send]')?.offsetWidth");
    assert.deepEqual(await evaluate(`[
      document.querySelector(".assistant-task-input .mw-composer__status")?.innerText ?? "",
      document.querySelector(".assistant-task-input [data-composer-send]").innerText.trim()
    ]`), ["", "补充"], "waiting for an answer is not executing; the composer still sends supplements");
    assert.equal(await evaluate("!!document.querySelector('.assistant-task-input [data-composer-stop]')"), false, "a child without a stop action keeps its own delivery control");
    assert.equal(called.child, 1, "opening a pending task must not call a model");
    // Leave a different answer in a second window, in flight until this one finishes.
    const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    t.after(() => command("Target.closeTarget", { targetId }).catch(() => undefined));
    const other = await browser.openPage(targetId);
    await other.viewport(1280, 900);
    await other.command("Page.navigate", { url: browser.origin + "/" });
    // The composer is in the server's markup; it hears a page request only once the page's own programs have run.
    await other.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-composer]')");
    await other.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: "${result.work.work_id}" } }))`);
    await other.wait(`document.querySelector("${row}")?.offsetWidth`);
    await other.click(row);
    await other.wait(`document.querySelector("${input}")?.offsetHeight`);
    const late = await sendBarrier({ ...browser, sessionId: other.sessionId },
      ["Request", "Response"].map(requestStage => ({ urlPattern: "*/api/assistant/works/*/question-draft", requestStage })));
    t.after(() => late.close().catch(() => undefined));
    await other.evaluate(`(() => {
      const field = document.querySelector("${input}");
      field.value = "65";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    const delayed = await late.next();
    const field = await other.evaluate<string>(`document.querySelector("${input}").closest("[data-ix-field]").dataset.ixField`);
    assert.deepEqual(JSON.parse(delayed.request.postData!).values, { [field]: "65" });
    await command("Page.bringToFront", {}, sessionId);
    await click(input);
    await command("Input.insertText", { text: "45" }, sessionId);
    await evaluate(`(() => {const button=document.querySelector("${answer}");button.focus();button.click();button.click()})()`);
    await waitFor(`!document.querySelector("${answer}") && document.querySelector(".assistant-task-record").innerText.includes("活动为 45 分钟")`, 20_000);
    assert.equal(called.child, 2);
    await waitFor("document.querySelector('.assistant-board [data-task][data-state=done]')");
    assert.equal(await evaluate("document.activeElement.matches('[data-subtask-thread]')"), true, "the submitted question yields focus to its own thread");
    await other.wait(`!document.querySelector("${answer}") && document.querySelector(".assistant-task-record").innerText.includes("活动为 45 分钟")`);
    if (continued) {
      // The work read and its executor read can straddle the next run.
      // Replay the temporarily unbound view until this window has shown it.
      await other.evaluate(`(() => {
        window.previousTransport = window.molisWorkUiTransport;
        window.molisWorkUiTransport = (url, init) => {
          if (new URL(url, location.href).pathname !== "${childPath}") return window.previousTransport?.(url, init);
          return fetch(url, init).then(r => r.json()).then(view => {
            view.part.unconfirmed = true; view.conversation.input_unavailable = "changed meanwhile"; delete view.part.binding; delete view.conversation.child.child_run;
            return Response.json(view);
          });
        };
      })()`);
      const note = "请补上每段讨论的时长";
      await evaluate(`(() => {
        const field = document.querySelector('.assistant-task-input textarea');
        field.value = ${JSON.stringify(note)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await click(".assistant-task-input [data-composer-send]");
      assert.equal(await evaluate("document.activeElement.matches('.assistant-task-input textarea')"), true);
      await other.wait(`document.querySelector(".assistant-task-record").innerText.includes(${JSON.stringify(note)})`);
      await untilPasses(() => assert.equal(called.child, 3));
      await other.wait("document.querySelector('.assistant-task-input textarea:disabled')");
      assert.equal(await other.evaluate(`!!document.querySelector("${input}")`), false, "no previous draft on an unverified view");
      await other.evaluate("window.molisWorkUiTransport = window.previousTransport");
    }
    await late.release(delayed);
    const response = await late.next();
    await late.release(response);
    assert.equal(response.responseStatusCode, 409);
    await other.wait(`document.querySelector("${form} [data-ix-note][data-tone=error]")?.offsetHeight`);
    assert.deepEqual(await other.evaluate(`(() => {
      const local = document.querySelector("${input}");
      local.focus(); local.select();
      return [local.value, local.readOnly, local.selectionStart, local.selectionEnd, !!document.querySelector("${answer}")];
    })()`), ["65", true, 0, 2, false], "the other window can still read its unsaved draft, without sending it");
    assert.equal(await evaluate(`document.querySelector("${input}")`), null, "the saved answer has no orphan draft");
    for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await waitFor("document.activeElement === window.originRow");
    await evaluate("window.originRow.click()");
    const take = "[data-subtask-action=take-back]";
    await waitFor(`document.querySelector("${take}:not(:disabled)")`);
    await evaluate(`(() => {const button=document.querySelector("${take}");button.click();button.click()})()`);
    await waitFor(`!document.querySelector("${take}")`);
    assert.equal((await read()).delegated![0]!.taken_back, true);
    await other.wait(`!document.querySelector("${form} [data-ix-note][data-tone=error]")`);
    assert.equal(called.child, continued ? 3 : 2);
  } catch (error) { t.diagnostic(JSON.stringify({ ...called, ui: await ui() })); throw error; }
});

test("CUI-21/22: a parked child can take its original answer after restarting, without opening ordinary Send", { timeout: 90_000 }, async t => {
  let owner!: string, task!: string;
  const called = { parent: 0, child: 0 };
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, async prepareHome(home) {
    await durationModel(t, home, called);
    const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    try {
      const server = await serveTestHost(null, { home, host });
      try {
        const result = await server.web.post<AssistantSendResult>("/api/assistant/send", {
          text: "ASSIGN_DURATION", scope: PERSONAL_SPACE_PROJECT_ID, request_id: crypto.randomUUID(),
        });
        owner = result.work.work_id;
        const path = "/api/assistant/works/" + owner;
        await untilPasses(async () => {
          const view = await server.web.get<AssistantWorkView>(path);
          for (const review of view.reviews) await server.web.post(path + "/reviews/" + review.review_id, { decision: "approve", version: review.version });
          assert.equal(view.work.state, "completed");
          assert.ok(view.delegated?.[0]);
          task = "/api/assistant/works/" + view.delegated[0].work_id;
          assert.equal((await server.web.get<AssistantWorkView>(task)).work.state, "waiting-input");
        }, { timeout: 30_000 });
      } finally { await server.close(); }
    } finally { await host.close(); }
  } });
  if (!browser) return;
  const { evaluate, click, waitFor, command, sessionId } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  await browser.navigate(() => command("Page.navigate", { url: browser.origin + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  const read = () => evaluate<{ view: AssistantWorkView; unconfirmed?: true }>(`Promise.all(["", "/subtasks/part"].map(path => fetch("${task}" + path).then(r => r.json()))).then(([view, { part }]) => ({ view, unconfirmed: part.unconfirmed }))`);
  const looked = await read();
  const before = looked.view.rounds.at(-1)!;
  assert.equal(before.phase, "awaiting-input");
  assert.equal(before.awaiting_input[0]?.parked, true);
  assert.equal(looked.unconfirmed, undefined);
  await evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open",{detail:{work_id:"${owner}"}}))`);
  const row = ".assistant-board button[data-task]";
  const card = ".assistant-task-record [data-subtask-owner-mounted]";
  const input = card + " input:not([type=hidden])", answer = card + " [data-ix-action=answer]";
  await waitFor(`document.querySelector("${row}")?.offsetWidth`);
  await click(row);
  await waitFor(`document.querySelector("${input}")?.offsetHeight`);
  assert.equal(await evaluate(`document.querySelector("${input}").matches(":disabled")`), false);
  assert.equal(await evaluate("Boolean(document.querySelector('.assistant-task-input textarea:enabled')?.offsetWidth)"), false);
  assert.equal(called.child, 1);
  await click(input);
  await command("Input.insertText", { text: "45" }, sessionId);
  await click(answer);
  await untilPasses(async () => {
    const { view } = await read();
    assert.notEqual(view.rounds.at(-1)?.run_id, before.run_id);
    assert.equal(view.work.state, "completed");
  }, { timeout: 20_000 });
  await waitFor(`!document.querySelector("${answer}") && document.querySelector(".assistant-task-record").innerText.includes("活动为 45 分钟")`);
  assert.equal(called.child, 2);
});

/** A project page on the conversation that was sent NOTES_PARENT, where writing a note waits for approval. */
async function openNotes(t: TestContext, answer: (body: ModelWire, write: (text: string) => { name: string; input: unknown }) => Response | Promise<Response>) {
  const providerId = "3f0c7a52-41f6-4d0b-9f3f-2b1f6f0f7c11";
  const saveNote: ActionDefinition = { capability_id: "fixture.notes.write", operation: "command", action: { title: "写笔记", description: "保存一条笔记", kind: "operation", effect: "local_write",
    scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { text: { type: "string", title: "内容" } }, required: ["text"] } } };
  const write = (text: string) => ({ name: "change-capability", input: { capability_id: saveNote.capability_id, provider_id: providerId, input: { text } } });
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, prepareHome: async home => { await recordingTextModel(t, home, async body => answer(body, write)); } });
  if (!browser) return;
  const { evaluate, waitFor, command, sessionId, localHost, projectId, databasePath } = browser;
  assert.ok(localHost && projectId);
  localHost.actionRegistry(molisWorkHostProjectReference({ projectId, databasePath })).registerProvider({ provider: { provider_id: providerId, kind: "plugin", title: "笔记" },
    definitions: [saveNote], handlers: [{ ...saveNote, handle: () => ({ saved: true }) }] });
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await browser.navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input')", 20_000);
  const { work } = await evaluate<AssistantSendResult>(`fetch("/projects/${projectId}/api/assistant/send",{method:"POST",headers:molisWorkControlHeaders(),body:JSON.stringify({
    text:"NOTES_PARENT",scope:${JSON.stringify(projectId)},request_id:crypto.randomUUID()})}).then(r=>r.json())`);
  assert.ok(work);
  await evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open",{detail:{work_id:${JSON.stringify(work.work_id)}}}))`);
  const height = () => evaluate<number>("document.querySelector('.assistant-panel').offsetHeight");
  // Where the answer to a card stands on the screen, frame by frame from the first one it is drawn in: nothing moves under someone about to press.
  const watch = (approve: string) => evaluate(`(() => { const run=window.__watch={ tops:[] }; (function look() { if (window.__watch !== run) return;
    const at=document.querySelector(${JSON.stringify(approve)}); if (at?.getClientRects().length) run.tops.push(Math.round(at.getBoundingClientRect().top)); requestAnimationFrame(look); })(); })()`);
  const still = async (from = 0) => {
    await waitFor("window.__watch.tops.length > 30", 15_000);
    const tops = (await evaluate<number[]>("window.__watch.tops")).slice(from);
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, tops.join(" "));
  };
  return { ...browser, localHost, projectId, work, height, watch, still, row: ".assistant-board button.mw-task-line:not([data-board-group])" };
}

// The card is read after the conversation has been drawn at its end. The person sees what is asked and the answer, both on opening the conversation and while following it.
test("a helper's approval card is the conversation's own, is given the room to stand whole, and leaves a reader who went back in place", { timeout: 120_000 }, async t => {
  const story = (name: string) => Array.from({ length: 30 }, (_, line) => `${name}第 ${line + 1} 段核对说明。`).join("\n\n");
  const steps = ["第一条", "第二条", "第三条"], third = Promise.withResolvers<void>();
  let sent = false, asked = 0;
  t.after(() => third.resolve());
  const page = await openNotes(t, async (body, write) => {
    if (userTexts(body)[0]?.includes("SAVE_THE_NOTES")) {
      const text = steps[asked++];
      if (asked === 3) await third.promise;
      return text ? reply([undefined, write(text)], story(text)) : reply(undefined, "三条笔记都处理完了。");
    }
    if (!sent && userTexts(body).join().includes("NOTES_PARENT")) {
      sent = true;
      return reply({ name: "delegate-work", input: { subagent: { instruction: "SAVE_THE_NOTES", background: true, idempotencyKey: "notes" } } });
    }
    return reply(undefined, "已安排记笔记。");
  });
  if (!page) return;
  const { evaluate, waitFor, click, command, sessionId, localHost, projectId, work, height, watch, still, row } = page;
  const queue = localHost.ensureAgentService(page.homeDirectory, () => { throw new Error("The web composition owns the Agent service"); }).agentHost.reviews;
  const waiting = (count: number) => untilPasses(() => {
    // The parent's own proposal to hand the notes over is not what this test is about.
    for (const review of queue.list(projectId, "pending")) if (review.run?.session_id === work.session_id) void queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" }).catch(() => undefined);
    const review = queue.list(projectId, "pending").find(one => one.run?.session_id !== work.session_id);
    assert.equal(asked, count); assert.ok(review);
    return review;
  }, { timeout: 40_000 });
  const thread = `document.querySelector(".assistant-task-record [data-subtask-thread]")`, list = ".assistant-task-record .assistant-review[data-review]";
  const shown = () => evaluate(`(() => { const thread=${thread}, own=thread?.getBoundingClientRect();
    return { cards:[...document.querySelectorAll("${list}")].map(card=>{const at=card.getBoundingClientRect();return [card.dataset.review,Math.round(at.top-own.top),Math.round(own.bottom-at.bottom)]}),
      follow:thread?.dataset.follow, left:thread && thread.scrollHeight-thread.clientHeight-thread.scrollTop, height:thread?.clientHeight, panel:document.querySelector(".assistant-panel")?.offsetHeight, details:[...document.querySelectorAll("[data-subtask-detail]")].map(node=>node.dataset.subtaskDetail) }; })()`);
  const seen = async (id: string, whole = true) => {
    const card = `document.querySelector('${list}[data-review="${id}"]')`;
    try {
      // The panel makes room for the whole of it, its answers included. Where the window has none, it stands with its head at the top, never with only its foot in view, and its answers are a scroll away, as in the conversation.
      await waitFor(`(() => { const card=${card}, approve=card?.querySelector("[data-assistant-decision=approve]"), at=approve?.getBoundingClientRect(), own=${thread}?.getBoundingClientRect(), all=card?.getBoundingClientRect();
        return Boolean(at) && all.top >= own.top - 1 && all.top < own.bottom && all.bottom <= own.bottom === ${whole} && (${!whole} || approve.contains(document.elementFromPoint(at.x+at.width/2,at.y+at.height/2))); })()`, 15_000);
    } catch (error) { t.diagnostic(JSON.stringify(await shown())); throw error; }
    assert.equal(await evaluate(`Math.max(...[...document.querySelectorAll("${list}")].map(card=>card.getBoundingClientRect().bottom)) === ${card}.getBoundingClientRect().bottom`), true, "nothing stands under the card that waits");
  };
  const decide = (review: { review_id: string; reference: { version: string } }) => queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "web-user", decision: "approve" });


  const first = await waiting(1);
  await waitFor(`document.querySelector("${row}")?.offsetWidth > 0`, 15_000);
  await watch(`${list}[data-review="${first.review_id}"] [data-assistant-decision=approve]`);
  await click(row);
  await seen(first.review_id);
  // It is drawn, and brought into view in the next frame.
  await still(2);
  const grown = await height();
  await shot(page, "helper-approval");
  assert.equal(await evaluate(`${thread}.scrollTop > 0`), true, "the conversation is longer than its place");
  // The wheel's own scroll has come to rest before the place is read.
  const rest = () => evaluate<number>(`new Promise(done => { const thread=${thread}; let last=-1, still=0;
    (function look() { still = thread.scrollTop === last ? still+1 : 0; last = thread.scrollTop; if (still > 10) done(last); else requestAnimationFrame(look); })(); })`);
  const wheel = async (deltaY: number) => {
    const at = await evaluate<{ x: number; y: number }>(`(() => { const box=${thread}.getBoundingClientRect(); return {x:box.x+box.width/2,y:box.y+box.height/2}; })()`);
    await command("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY }, sessionId);
    return rest();
  };
  const windowHeight = (value: number) => command("Emulation.setDeviceMetricsOverride", { width: 1440, height: value, deviceScaleFactor: 1, mobile: false }, sessionId);

  // A window with room for two thirds of the card gives what it has, and the card stands in it from its head.
  await windowHeight(await evaluate(`(() => { const panel=document.querySelector(".assistant-panel");
    return Math.round(innerHeight - parseFloat(getComputedStyle(panel).maxHeight) + panel.offsetHeight - ${thread}.clientHeight + document.querySelector("${list}").offsetHeight * 2 / 3); })()`));
  await seen(first.review_id, false);
  assert.equal(await evaluate("document.querySelector('.assistant-panel').getBoundingClientRect().top >= 0"), true);
  // A line above the card that goes takes the card with it only until the next thing drawn.
  const head = await rest();
  await evaluate(`(() => { const line=document.createElement("p"); line.id="line-above"; line.style.minHeight="40px"; ${thread}.prepend(line); window.molisFollow(${thread}).pin(); })()`);
  assert.ok(await rest() >= head + 40);
  await evaluate(`(() => { document.getElementById("line-above").remove(); window.molisFollow(${thread}).pin(); })()`);
  assert.equal(await rest(), head);
  // Reading on down to the card's foot is not undone by it.
  const foot = await wheel(900);
  assert.ok(foot > head);
  await evaluate(`window.molisFollow(${thread}).pin()`);
  assert.equal(await rest(), foot);
  // Someone who went back a little and pressed in the card keeps their place when the page is read again: it asks about the same card.
  const near = await wheel(-60);
  await click(`${list} .assistant-card-title`);
  await evaluate("window.dispatchEvent(new Event('focus'))");
  assert.equal(await rest(), near);
  await evaluate(`window.molisFollow(${thread}).toLatest()`);
  await windowHeight(960);
  await seen(first.review_id);
  await decide(first);
  const second = await waiting(2);
  await seen(second.review_id);
  assert.equal(await evaluate(`document.querySelectorAll("${list}").length`), 1, "as in the conversation, what was decided stands among the steps and no longer as a card");

  // Someone who went back to read is left there; the card is where they come back to.
  await decide(second);
  await waitFor(`!document.querySelector("${list}")`, 15_000);
  // The model has not answered yet: the conversation already says the child goes on, and that it waits again once it asks.
  const stands = (state: string) => waitFor(`document.querySelector(".assistant-task-record .mw-subtask__state [data-mw-state]")?.dataset.mwState === "${state}"`, 15_000);
  await stands("running");
  // Nothing waits: the panel has gone back.
  const usual = await height();
  assert.ok(usual < grown, `${usual} < ${grown}`);
  const place = await wheel(-900);
  assert.equal(await evaluate(`${thread}.dataset.follow`), "detached");
  third.resolve();
  const last = await waiting(3);
  await waitFor(`document.querySelector('${list}[data-review="${last.review_id}"]')`, 15_000);
  await stands("approval");
  await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
  assert.equal(await evaluate(`${thread}.scrollTop`), place);
  assert.equal(await height(), usual, "the panel does not move under someone reading");
  // Back at the card's head they are at the newest again, though its foot is still further down.
  await wheel(await evaluate<number>(`document.querySelector('${list}[data-review="${last.review_id}"]').getBoundingClientRect().top - ${thread}.getBoundingClientRect().top - 10`));
  assert.equal(await evaluate(`${thread}.dataset.follow`), "following");
  await seen(last.review_id);
  assert.ok(await height() > usual);
});

/** The conversation itself, and the card that waits in it. */
const TALK = "document.querySelector('[data-assistant-thread]')", CARD = "[data-assistant-thread] .assistant-card--review[data-review]", APPROVE = `${CARD} [data-assistant-decision=approve]`;
const WHOLE = `(() => { const card=document.querySelector("${CARD}")?.getBoundingClientRect(), own=${TALK}.getBoundingClientRect(); return card?.height > 0 && card.top >= own.top - 1 && card.bottom <= own.bottom; })()`;
const STEP = "[data-ix-step-id^='review:']", LONG_NOTE = "要点一条，写得很长。".repeat(60);
const NOTE_REPLY = "我来帮你写这条笔记。";
const AT_REPLY = `${TALK}.innerText.includes("${NOTE_REPLY}") && ${TALK}.scrollHeight - ${TALK}.clientHeight - ${TALK}.scrollTop < 2`;
const talkWheel = async (page: NonNullable<Awaited<ReturnType<typeof openNotes>>>, deltaY: number) => {
  const at = await page.evaluate<{ x: number; y: number }>(`(() => { const box=${TALK}.getBoundingClientRect(); return {x:box.x+8,y:box.y+box.height/2}; })()`);
  await page.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY }, page.sessionId);
  return page.evaluate<number>(`new Promise(done => { let last=-1, still=0; (function look() { const now=${TALK}.scrollTop; still = now === last ? still+1 : 0; last = now; if (still > 10) done(now); else requestAnimationFrame(look); })(); })`);
};

test("a card waiting in the conversation itself stands whole, the next one comes to whoever stayed, and a reader is left alone", { timeout: 150_000 }, async t => {
  // The words of the whole round stand under its card: a few with the first note, more than the window holds from the second on.
  const said = [NOTE_REPLY, "", "", "", "", ""], notes = said.map(() => Promise.withResolvers<void>());
  t.after(() => { for (const note of notes) note.resolve(); });
  let turns = 0;
  const page = await openNotes(t, async (body, write) => {
    if (userTexts(body)[0]?.includes("LOOK_FIRST")) return reply(undefined, "都看过了。");
    if (!userTexts(body).join().includes("NOTES_PARENT")) return reply(undefined, "好。");
    if (++turns === 1) return reply({ name: "delegate-work", input: { subagent: { instruction: "LOOK_FIRST", background: true, idempotencyKey: "look" } } });
    const at = turns - 2;
    if (at >= notes.length) return reply(undefined, "写好了。");
    await notes[at]!.promise;
    return reply([undefined, write(LONG_NOTE)], said[at] || Array.from({ length: 30 }, (_, line) => `第 ${at + 1} 条第 ${line + 1} 段说明。`).join("\n\n"));
  });
  if (!page) return;
  const { evaluate, waitFor, click, command, sessionId, height, watch, still, row } = page;
  const lower = (than: number) => waitFor(`!document.querySelector("${CARD}") && document.querySelector(".assistant-panel").offsetHeight < ${than}`, 15_000);
  await waitFor(`document.querySelector("${row}")?.offsetWidth > 0`, 30_000);
  const usual = await height();

  notes[0]!.resolve();
  await waitFor(WHOLE, 20_000);
  const tall = await height();
  assert.ok(tall > usual, `${tall} > ${usual}`);
  await waitFor(AT_REPLY, 15_000);
  // Nothing waits in the task's own conversation: it is as high as ever, and the room is there again on the way back.
  await click(row);
  await waitFor(`document.querySelector(".assistant-task-record [data-subtask-thread]")?.innerText.includes("都看过了。")`, 15_000);
  assert.ok(await height() < tall);
  await click("[data-record-home]");
  await waitFor(WHOLE, 15_000);
  await click(APPROVE);
  await lower(tall);

  // Having stayed there they get the next one the same way, long answer or not: whole, and in its place from the first frame.
  await watch(APPROVE);
  notes[1]!.resolve();
  await waitFor(WHOLE, 20_000);
  await still();
  const alone = await height();
  await click(APPROVE);
  await lower(alone);

  // Having gone on to read, they are left with their lines when another comes, until they ask for it.
  await talkWheel(page, 300);
  await evaluate(`(() => { const box=${TALK}.getBoundingClientRect(); window.__line=document.elementFromPoint(box.x+40, box.y+box.height/2); })()`);
  const lines = () => evaluate<number[]>("[window.__line, document.querySelector('.assistant-panel')].map(node => node.getBoundingClientRect().top)");
  const place = await lines(), low = await height();
  notes[2]!.resolve();
  await waitFor(`document.querySelector("${CARD}")`, 20_000);
  await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
  // The browser makes up for what is drawn above in whole pixels.
  const now = await lines();
  assert.ok(now.every((top, at) => Math.abs(top - place[at]!) <= 1), `neither the words nor the panel's edge move under a reader: ${place} to ${now}`);
  await click(STEP);
  await waitFor(WHOLE, 15_000);
  assert.ok(await height() > low);
  await click(APPROVE);
  await lower(alone);

  // At the end of a long answer, a card that comes above it takes nobody from there: it is a press away.
  await talkWheel(page, 20_000);
  await waitFor(`${TALK}.dataset.follow === "following"`);
  const reading = await height();
  notes[3]!.resolve();
  await waitFor(`document.querySelector("${CARD}") && ${TALK}.innerText.includes("第 4 条第 30 段说明。")`, 20_000);
  await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
  assert.deepEqual(await evaluate(`(() => { const talk=${TALK}; return { follow: talk.dataset.follow, newest: talk.scrollHeight - talk.clientHeight - talk.scrollTop < 2,
    above: document.querySelector("${CARD}").getBoundingClientRect().bottom < talk.getBoundingClientRect().top, height: document.querySelector(".assistant-panel").offsetHeight }; })()`),
  { follow: "following", newest: true, above: true, height: reading });
  await click(STEP);
  await waitFor(WHOLE, 15_000);
  await click(APPROVE);
  await lower(alone);

  // Someone who was following goes on following once the card brought to them is answered.
  await evaluate(`window.molisFollow(${TALK}).toLatest()`);
  await waitFor(`${TALK}.dataset.follow === "following"`);
  await watch(APPROVE);
  notes[4]!.resolve();
  await waitFor(WHOLE, 20_000);
  await still();
  await click(APPROVE);
  await waitFor(`!document.querySelector("${CARD}") && ${TALK}.dataset.follow === "following"`, 15_000);

  // Saying something new is leaving the card: the words are in view at the newest, and the card is a press away.
  notes[5]!.resolve();
  await waitFor(WHOLE, 20_000);
  await click("[data-assistant-composer] .mw-composer__input");
  await command("Input.insertText", { text: "先说一句别的" }, sessionId);
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor(`(() => { const mine=[...${TALK}.querySelectorAll(".assistant-msg--user")].at(-1), at=mine?.getBoundingClientRect(), own=${TALK}.getBoundingClientRect();
    return mine?.innerText.includes("先说一句别的") && at.top >= own.top && at.bottom <= own.bottom && ${TALK}.dataset.follow === "following"; })()`, 15_000);
  await click(STEP);
  await waitFor(WHOLE, 15_000);
  await click(APPROVE);
  await lower(alone);
});

test("without a task beside it, a low window gives the card its room too, and keeps it under a reader", { timeout: 90_000 }, async t => {
  const page = await openNotes(t, (body, write) => userTexts(body).join().includes("NOTES_PARENT") && !JSON.stringify(body.messages).includes("tool_result")
    ? reply([undefined, write(LONG_NOTE)], NOTE_REPLY) : reply(undefined, "写好了。"));
  if (!page) return;
  const { evaluate, waitFor, click, command, sessionId, height } = page;
  const seeCard = async (width: number, viewHeight: number) => {
    await command("Emulation.setDeviceMetricsOverride", { width, height: viewHeight, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
    await waitFor(WHOLE, 30_000);
    // Following the short reply below the card must not scroll the card's top out of view.
    await waitFor(AT_REPLY, 15_000);
    assert.equal(await evaluate(WHOLE), true, "the entire card stays visible at the latest reply");
    assert.ok(await evaluate("document.querySelector('.assistant-panel').getBoundingClientRect().top >= document.querySelector('.immersive-titlebar').getBoundingClientRect().bottom"));
  };
  await seeCard(1440, 740);
  assert.equal(await evaluate("document.querySelector('[data-with-board]')"), null);
  const tall = await height(), above = await evaluate<number>("innerHeight * .62");
  assert.ok(tall > above, `${tall} > ${above}`);
  // In a narrow window the tools have their own row above the input.
  await seeCard(390, 844);
  await seeCard(1440, 740);
  await talkWheel(page, -40);
  assert.equal(await height(), tall, "the room stays while the card does");
  await click(STEP);
  await waitFor(`${WHOLE} && ${TALK}.dataset.follow === "detached"`, 15_000);
  await click(APPROVE);
  await waitFor(`!document.querySelector("${CARD}") && document.querySelector(".assistant-panel").offsetHeight <= ${above} + 1`, 15_000);
});

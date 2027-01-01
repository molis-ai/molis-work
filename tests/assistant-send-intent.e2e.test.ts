import { selectMatter } from "./fixtures/workbench-bar.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendInput, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { aimAt, openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { issueModel, type IssueModelBehavior } from "./fixtures/issue-model.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { untilPasses } from "./fixtures/until-passes.js";

const chrome = sharedGoalChrome();
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { ASSISTANT_FOLD_KEY } from "./fixtures/assistant-fold.js";

for (const retry of [false, true]) test(`CUI-18: first message keeps its original materials and setup method (${retry ? "retry" : "new attachment"})`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome); if (!browser) return;
  const held = retry ? "/api/host/surface-home" : "/api/assistant/methods";
  let barrier = await sendBarrier(browser, [
    { urlPattern: "*" + held, requestStage: "Response" },
    { urlPattern: "*/api/assistant/send", requestStage: "Request" },
  ]);
  try {
    if (retry) await browser.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
    await browser.waitFor(retry ? "document.querySelector('[data-assistant-composer] textarea')?.checkVisibility()" : "document.body.hasAttribute('data-home-start')");
    await browser.click("[data-assistant-composer] textarea");
    const reading = await barrier.next();
    assert.ok(reading.request.url.endsWith(held));
    await putInput(browser, "准备  周报");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const next = `[...document.querySelectorAll("[data-strip-key^='file:']")].some(item => item.innerText.includes("第二条的材料"))`;
    if (!retry) { await putInput(browser, "再看这份", "第二条的材料"); await browser.waitFor(next); }
    await barrier.release(reading);
    const first = await barrier.next();
    const body = JSON.parse(first.request.postData!) as AssistantSendInput;
    assert.equal(body.text, "准备  周报");
    assert.deepEqual(body.materials?.map(item => item.method?.kind === "skill" && item.method.ref.skill_id), ["space-setup"]);
    if (retry) {
      await barrier.drop(first); await barrier.close();
      barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
      const check = "[data-assistant-composer] [data-composer-status-action=check]";
      await browser.waitFor(`document.querySelector('${check}')`); await browser.click(check);
      await browser.waitFor(`!document.querySelector('${check}') && document.querySelector('[data-assistant-composer] textarea').value === '准备  周报'`);
      await browser.click("[data-assistant-composer] [data-composer-send]");
      const again = await barrier.next();
      assert.deepEqual(JSON.parse(again.request.postData!), body);
      await barrier.release(again);
      await browser.waitFor(CURRENT_WORK);
      return;
    }
    await barrier.release(first);
    await browser.waitFor(`${CURRENT_WORK} && !document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')`);
    assert.equal(await browser.evaluate(next), true);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "再看这份");
  } finally { await barrier.close(); }
});

// W2-18-SEND-01: a real draft HTTP request holds Send while the person chooses B and prepares B's next message.
test("W2-18-SEND-01: waiting for A's draft sends A's intent and preserves B's selection, draft and materials", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "工作 A"), b = await seedWork(browser, "工作 B");
  await openWork(browser, a);
  const beforeB = await readWork(browser, b);
  const barrier = await sendBarrier(browser, [{ urlPattern: `*/api/assistant/works/${a}/draft`, requestStage: "Request" }, { urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "只给 A 的补充", "A 的材料");
    const draft = await barrier.next();
    await browser.evaluate(`document.querySelector('.chooser').setAttribute('data-assistant-context', JSON.stringify({ plugin_id: '${builtinPluginUuid("todo")}', surface_title: '页面 A' }))`);
    await browser.click("[data-assistant-composer] [data-composer-send]");
    await openWork(browser, b);
    await browser.evaluate(`document.querySelector('.chooser').setAttribute('data-assistant-context', JSON.stringify({ plugin_id: '${builtinPluginUuid("todo")}', surface_title: '页面 B' }))`);
    await putInput(browser, "B 的下一条输入", "B 的材料");
    await barrier.release(draft);
    const sent = await barrier.next();
    const body = JSON.parse(sent.request.postData!);
    assert.equal(body.work_id, a, "the delayed request must still name the work chosen at Send");
    assert.equal(body.text, "只给 A 的补充");
    assert.equal(body.context.source.title, "页面 A", "context is captured with the original work before waiting for its draft");
    assert.deepEqual(body.materials.map((item: { title: string }) => item.title), ["A 的材料"]);
    await barrier.release(sent);
    await browser.waitFor("!document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
    assert.equal(await browser.evaluate(CURRENT_WORK), b);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "B 的下一条输入");
    assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-context-strip]:not([hidden])').textContent"), /B 的材料/);
    const afterA = await readWork(browser, a), afterB = await readWork(browser, b);
    assert.equal(afterA.rounds.at(-1)?.text, "只给 A 的补充");
    assert.deepEqual(afterB.rounds, beforeB.rounds, "B receives no round or steer from A's send");
    await waitWork(browser, b, view => view.work.draft === "B 的下一条输入");
    await browser.reloadPage();
    await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input').value === 'B 的下一条输入'");
    assert.equal(await browser.evaluate(CURRENT_WORK), b, "the preserved draft and choice survive a reload");
  } finally { await barrier.close(); }
});

// W3-10-4-01 and W2-18-SEND-01: a real refusal includes work A; receiving it late must not put A's problem or draft into B.
test("W2-18-SEND-01: a late Host refusal belongs to A and leaves B's input and materials intact", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, false, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "未配置模型的 A"), b = await seedWork(browser, "未配置模型的 B");
  await openWork(browser, a);
  const beforeB = await readWork(browser, b);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "A 的失败输入", "A 的材料");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const sent = await barrier.next();
    assert.ok(sent.responseStatusCode! >= 400, "this is a real Host refusal, not a fabricated error body");
    await openWork(browser, b);
    await putInput(browser, "B 留下的输入", "B 的材料");
    await barrier.release(sent);
    await browser.waitFor("!document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
    assert.equal(await browser.evaluate(CURRENT_WORK), b);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "B 留下的输入");
    assert.equal(await browser.evaluate("document.querySelector('.assistant-problem')"), null);
    assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-context-strip]:not([hidden])').textContent"), /B 的材料/);
    assert.equal((await readWork(browser, a)).work.draft, "A 的失败输入");
    assert.deepEqual((await readWork(browser, b)).rounds, beforeB.rounds);
  } finally { await barrier.close(); }
});

// W2-18-SEND-01: switching away saves a newer draft for A after its send, so the Host cannot clear that later input.
test("W2-18-SEND-01: text written after Send survives in A while B remains current", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "工作 A"), b = await seedWork(browser, "工作 B");
  await openWork(browser, a);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "A 发出的内容");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const sent = await barrier.next();
    await putInput(browser, "A 还没发送的新输入");
    await openWork(browser, b);
    await putInput(browser, "B 的输入");
    await barrier.release(sent);
    await browser.waitFor("!document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
    const afterA = await waitWork(browser, a, view => view.work.draft === "A 还没发送的新输入");
    assert.equal(afterA.rounds.at(-1)?.text, "A 发出的内容");
    assert.equal(afterA.rounds.length, 2);
    assert.equal(await browser.evaluate(CURRENT_WORK), b);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "B 的输入");
    const afterB = await waitWork(browser, b, view => view.work.draft === "B 的输入");
    assert.equal(afterB.rounds.length, 1);
  } finally { await barrier.close(); }
});

// W2-18-SEND-01: returning to A before its receipt must read A's later draft, even after B rereads the work list.
// PWA-130: switching A to B to A keeps each draft.
test("W2-18-SEND-01: A to B to A before the receipt retains A's later draft on screen, in Host and after reload", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "工作 A"), b = await seedWork(browser, "工作 B");
  await openWork(browser, b); await openWork(browser, a);
  await browser.waitFor("document.querySelector('[data-assistant-thread]').textContent.includes('工作 A')");
  // POLISH-19: the conversation has no tab row; a work comes in front as 全部工作 opens it, without waiting for its read.
  const turnTo = (id: string) => browser.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: '${id}' } }))`);
  await browser.command("Network.enable", {}, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "A 已发送的文字");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const sent = await barrier.next();
    await putInput(browser, "A 等回执期间写下的 X");
    await turnTo(b);
    await browser.waitFor("document.querySelector('[data-assistant-thread]').textContent.includes('工作 B')");
    await putInput(browser, "B 自己的 Y");
    await waitWork(browser, a, view => view.work.draft === "A 等回执期间写下的 X");
    // Observe the real list request, so A's local pending draft must also survive a fresh server snapshot while B is current.
    let listRequest = "";
    let stopResponse = () => {}, stopFinished = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reread = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Work-list reread did not finish")), 5_000);
      stopResponse = browser.on("Network.responseReceived", (event, session) => {
        const response = event.response as { url: string; status: number };
        if (session === browser.sessionId && new URL(response.url).pathname.endsWith("/api/assistant/works") && response.status === 200) listRequest = String(event.requestId);
      });
      stopFinished = browser.on("Network.loadingFinished", (event, session) => {
        if (session === browser.sessionId && event.requestId === listRequest) resolve();
      });
    });
    try {
      await browser.click("[data-assistant-more]"); await browser.click("[data-assistant-works-toggle]");
      await reread;
      await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    } finally { clearTimeout(timer); stopResponse(); stopFinished(); }
    await browser.click(`[data-assistant-works] [data-work-id="${a}"]`);
    assert.equal(await browser.evaluate(CURRENT_WORK), a);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "A 等回执期间写下的 X", "loadDraft must use A's later input before the receipt arrives");
    await barrier.release(sent);
    await browser.waitFor("!document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "A 等回执期间写下的 X", "the send receipt cannot restore the sent words over the later input");
    const afterA = await waitWork(browser, a, view => view.work.draft === "A 等回执期间写下的 X");
    assert.equal(afterA.rounds.at(-1)?.text, "A 已发送的文字"); assert.equal(afterA.rounds.length, 2);
    const afterB = await waitWork(browser, b, view => view.work.draft === "B 自己的 Y"); assert.equal(afterB.rounds.length, 1);
    await browser.reloadPage();
    await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input').value === 'A 等回执期间写下的 X'");
    assert.equal(await browser.evaluate(CURRENT_WORK), a);
    await openWork(browser, b);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "B 自己的 Y");
    // B's later edit alone is not an edit of A: returning without typing in A must still clear only A's sent text.
    await turnTo(a);
    await putInput(browser, "A 下一次发送的文字");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const nextSend = await barrier.next();
    await turnTo(b);
    await putInput(browser, "B 再写的 Y2");
    await turnTo(a);
    await barrier.release(nextSend);
    await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input').value === ''");
    const finalA = await waitWork(browser, a, view => view.work.state === "completed"); assert.equal(finalA.work.draft, ""); assert.equal(finalA.rounds.length, 3);
    await waitWork(browser, b, view => view.work.draft === "B 再写的 Y2");
  } finally { await barrier.close(); }
});

// W3-10-4-01, W2-18-SEND-02 and CUI-18: the selected receiver owns the next click.
// The old click has its own read-only check, even if the two drafts have identical words.
test("CUI-18: same words after a chooser change go only to B while A is checked without replay", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "等待草稿的旧工作");
  await openWork(browser, a);
  const barrier = await sendBarrier(browser, [{ urlPattern: `*/api/assistant/works/${a}/draft`, requestStage: "Request" }, { urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "留在旧工作里的草稿");
    const draft = await barrier.next();
    await browser.click("[data-assistant-more]"); await browser.click("[data-assistant-new]");
    await putInput(browser, "项目 A 的新工作", "项目 A 的材料");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
    await aimAt(browser, "personal");
    await putInput(browser, "项目 A 的新工作", "后来选择的材料");
    await barrier.release(draft);
    const first = await barrier.next();
    const body = JSON.parse(first.request.postData!);
    assert.equal(new URL(first.request.url).pathname, `/projects/${browser.projectId}/api/assistant/send`);
    assert.equal(body.scope, browser.projectId);
    assert.deepEqual(body.materials.map((item: { title: string }) => item.title), ["项目 A 的材料"]);
    assert.equal(first.responseStatusCode, 200, "the Host committed before the response is lost");
    const created = await browser.evaluate<Array<{ work_id: string }>>("fetch('/api/assistant/works').then(r => r.json()).then(b => b.items)");
    const newId = created.find(work => work.work_id !== a)?.work_id; assert.ok(newId);
    await barrier.drop(first);
    await browser.waitFor("!document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
    assert.equal(await browser.evaluate("document.querySelector('.chooser').dataset.selected"), "personal");
    assert.equal(await browser.evaluate(CURRENT_WORK), null);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "项目 A 的新工作");
    assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-context-strip]:not([hidden])').textContent"), /后来选择的材料/);
    const persisted = await waitWork(browser, newId, view => view.work.state === "completed");
    assert.deepEqual(persisted.work.scope, { kind: "project", project_id: browser.projectId });
    assert.equal(persisted.rounds.length, 1);
    assert.equal(persisted.rounds[0]?.text, "项目 A 的新工作");
    assert.equal(browser.model!.requests.length, 2, "one seed round and one new round");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const personal = await barrier.next(), personalBody = JSON.parse(personal.request.postData!);
    assert.notEqual(personalBody.request_id, body.request_id);
    assert.equal(new URL(personal.request.url).pathname, "/api/assistant/send");
    assert.equal(personalBody.scope, PERSONAL_SPACE_PROJECT_ID);
    assert.deepEqual(personalBody.materials.map((item: { title: string }) => item.title), ["后来选择的材料"]);
    await barrier.release(personal);
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === ''");
    await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
    await aimAt(browser, browser.projectId!);
    await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    const reads: string[] = [];
    const off = browser.on("Network.requestWillBeSent", event => {
      const request = event.request as { method: string; url: string };
      if (request.url.includes("/api/assistant/requests/")) reads.push(request.method + " " + new URL(request.url).pathname);
    });
    await browser.command("Network.enable", {}, browser.sessionId);
    try {
      await browser.click("[data-composer-status-action=check]");
      await browser.waitFor(`${CURRENT_WORK} === '${newId}' && !document.querySelector('[data-composer-status-action=check]')`);
      assert.deepEqual(reads, ["GET /projects/" + browser.projectId + "/api/assistant/requests/" + body.request_id]);
      assert.equal((await readWork(browser, newId)).rounds.length, 1);
      assert.deepEqual((await readWork(browser, newId)).rounds[0]!.materials.map(item => item.title), ["项目 A 的材料"]);
      assert.equal(browser.model!.requests.length, 3, "checking A neither replays it nor submits anything for B");
    } finally { off(); }
  } finally { await barrier.close(); }
});


for (const stage of ["Request", "Response"]) test(`B10-R3: checking a lost Send at ${stage} reads its outcome without submitting again`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: stage }]);
  try {
    await putInput(browser, "只发送这一次");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const sent = await barrier.next(), body = JSON.parse(sent.request.postData!);
    await barrier.drop(sent);
    await browser.waitFor("document.querySelector('[data-composer-status-action=check]')", 10_000);
    // If Check POSTs again, this barrier holds it and the assertions time out. The actual GET remains free.
    await browser.click("[data-composer-status-action=check]");
    await browser.waitFor("!document.querySelector('[data-composer-status-action=check]') && !document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')", 10_000);
    const works = await browser.evaluate<Array<{ work_id: string }>>("fetch('/api/assistant/works').then(r => r.json()).then(b => b.items)");
    assert.equal(works.length, stage === "Response" ? 1 : 0);
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), stage === "Response" ? "" : "只发送这一次");
    const checked = await browser.evaluate<{ state: string }>(`fetch('/api/assistant/requests/${body.request_id}').then(r => r.json())`);
    assert.equal(checked.state, stage === "Response" ? "sent" : "not-sent");
    if (works[0]) assert.equal((await readWork(browser, works[0].work_id)).rounds.length, 1);
  } finally { await barrier.close(); }
});

test("B10-R2: the Assistant keeps each work's selected files across A to B to A", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "附件工作 A"), b = await seedWork(browser, "附件工作 B");
  await openWork(browser, a);
  await putInput(browser, "A 的草稿");
  await browser.evaluate(`(() => { const data = new DataTransfer(); data.items.add(new File(["A 的资料"], "A.txt", { type: "text/plain" }));
    document.querySelector('[data-assistant-composer] textarea').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: data })); })()`);
  await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-upload:not(.is-reading)')");
  await openWork(browser, b);
  assert.equal(await browser.evaluate("document.querySelectorAll('[data-assistant-composer] .mw-upload').length"), 0);
  await openWork(browser, a);
  await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'A 的草稿'");
  assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-composer] .mw-upload').textContent"), /A.txt/);
});


test("B10-R2: A's successful response never refills an empty B draft", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "发送 A"), b = await seedWork(browser, "空草稿 B");
  await openWork(browser, a);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "只能留在 A"); await browser.click("[data-assistant-composer] [data-composer-send]");
    const sent = await barrier.next(); await openWork(browser, b); await barrier.release(sent);
    await waitWork(browser, a, view => view.rounds.length === 2 && view.work.state === "completed");
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "");
    assert.equal((await readWork(browser, b)).work.draft, "");
  } finally { await barrier.close(); }
});

test("B10-R3: two new-work scopes keep independently checkable lost Send intents", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    for (const [space, text] of [[browser.projectId!, "项目的未知发送"], ["personal", "个人的未知发送"]] as const) {
      await aimAt(browser, space); await putInput(browser, text); await browser.click("[data-assistant-composer] [data-composer-send]");
      await barrier.drop(await barrier.next()); await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
      await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
    }
    await aimAt(browser, browser.projectId!);
    await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    await browser.click("[data-composer-status-action=check]");
    await browser.waitFor("!document.querySelector('[data-composer-status-action=check]')");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "项目的未知发送");
    // Known not to be sent, these words would go along to the next space; this is about what is there.
    await putInput(browser, "");
    await aimAt(browser, "personal");
    await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    await browser.click("[data-composer-status-action=check]");
    await browser.waitFor("!document.querySelector('[data-composer-status-action=check]')");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "个人的未知发送");
  } finally { await barrier.close(); }
});


test("B10-R3: after reload a new work changed to personal cannot replay the project's lost request", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await putInput(browser, "相同的字，不同的范围");
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const first = await barrier.next(), original = JSON.parse(first.request.postData!);
    assert.equal(original.scope, browser.projectId);
    await barrier.drop(first);
    await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    await browser.reloadPage();
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === '相同的字，不同的范围'");
    await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').focus()");
    await browser.evaluate("document.querySelector('[data-assistant-side-toggle]')?.click()");
    await browser.waitFor("document.querySelector('[aria-label=新工作保存位置] button:last-child')");
    await browser.evaluate("document.querySelector('[aria-label=新工作保存位置] button:last-child').click()");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const next = await barrier.next(), body = JSON.parse(next.request.postData!);
    assert.equal(next.request.url, first.request.url, "this regression changes scope on the same project page and route");
    assert.equal(body.scope, PERSONAL_SPACE_PROJECT_ID); assert.notEqual(body.request_id, original.request_id);
    await barrier.release(next);
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === ''");
    const current = await browser.evaluate<string>(CURRENT_WORK);
    assert.deepEqual((await readWork(browser, current)).work.scope, { kind: "project", project_id: PERSONAL_SPACE_PROJECT_ID });
  } finally { await barrier.close(); }
});


for (const stage of ["Request", "Response"]) test(`B10-R3: after reload a lost ${stage} is checked before sending newly attached material`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  await putInput(browser, "刷新后仍在框里的文字");
  let barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: stage }]);
  try {
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const first = await barrier.next(), original = JSON.parse(first.request.postData!);
    if (stage === "Response") assert.equal(first.responseStatusCode, 200);
    await barrier.drop(first);
    await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    await barrier.close();
    await browser.reloadPage();
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === '刷新后仍在框里的文字'");
    await browser.evaluate(`(() => { const data = new DataTransfer(); data.items.add(new File(["刷新后新加的正文"], "new-after-reload.txt", { type: "text/plain" }));
      document.querySelector('[data-assistant-composer] textarea').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: data })); })()`);
    await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-upload:not(.is-reading)')");
    barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/requests/*", requestStage: "Response" }, { urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const check = await barrier.next();
    assert.ok(check.request.url.endsWith("/requests/" + original.request_id), "read the old outcome before arbitrating another content attempt");
    await barrier.release(check);
    if (stage === "Response") {
      await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer[data-state=failed]')");
      assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "刷新后仍在框里的文字");
      assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-composer] .mw-upload').textContent"), /new-after-reload.txt/);
      const old = await browser.evaluate<Array<{ work_id: string }>>("fetch('/api/assistant/works').then(r => r.json()).then(b => b.items)");
      assert.equal(old.length, 1); assert.equal((await readWork(browser, old[0]!.work_id)).rounds.length, 1);
      await browser.click("[data-assistant-composer] [data-composer-send]");
    }
    const sent = await barrier.next(), body = JSON.parse(sent.request.postData!);
    assert.ok(sent.request.url.endsWith("/send"));
    assert.equal(body.request_id === original.request_id, stage === "Request", "no record yet still uses the old key for atomic arbitration");
    assert.notEqual(body.submission_id, original.submission_id);
    assert.equal(body.materials[0].title, "new-after-reload.txt");
    if (stage === "Request") {
      // The old request arrives only after GET saw no ledger and the new content won the atomic claim.
      await browser.evaluate(`void fetch(${JSON.stringify(first.request.url)}, { method: 'POST', headers: molisWorkControlHeaders(), body: ${JSON.stringify(first.request.postData!)} }).then(r => r.json()).then(result => { globalThis.lateOriginal = result; })`);
      const late = await barrier.next(); await barrier.release(late);
      await browser.waitFor("Boolean(globalThis.lateOriginal)");
      assert.deepEqual(await browser.evaluate("[globalThis.lateOriginal.outcome, globalThis.lateOriginal.submission_id]"), ["repeated", body.submission_id]);
    }
    await barrier.release(sent);
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === ''");
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-assistant-composer] .mw-upload').length"), 0);
    const work = await waitWork(browser, await browser.evaluate<string>(CURRENT_WORK), view => view.work.state === "completed");
    // A lost Response's words started a conversation: reading the old request by its key finds it, and the page goes back to it, so
    // the new content is its next round (no main conversation, user decision 2026-12-01); a lost Request started none.
    assert.equal(work.rounds.length, stage === "Response" ? 2 : 1); assert.equal(work.rounds.at(-1)!.materials?.[0]?.title, "new-after-reload.txt");
    assert.equal((await browser.evaluate<unknown[]>("fetch('/api/assistant/works').then(r => r.json()).then(b => b.items)")).length, 1, "one conversation either way");
    assert.match(JSON.stringify(browser.model!.requests.at(-1)), /刷新后新加的正文/, "the submitted attachment reaches the actual model request");
  } finally { await barrier.close(); }
});


test("B10-R6: the receiver opens by keyboard with a draft present and does not send it", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const work = await seedWork(browser, "键盘打开的工作"); await openWork(browser, work); await putInput(browser, "还没有发送的草稿");
  await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
  await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').focus()");
  const press = async (key: string, code: number, modifiers = 0) => {
    const params = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers };
    await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(key === 'Enter' ? { text: '\r' } : {}) }, browser.sessionId);
    await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', ...params }, browser.sessionId);
  };
  await press('Tab', 9);
  assert.equal(await browser.evaluate("document.activeElement?.matches('[data-composer-add]')"), true);
  await press('Enter', 13);
  assert.equal(await browser.evaluate("document.activeElement?.matches('[data-composer-files]')"), true);
  await press('ArrowDown', 40);
  assert.equal(await browser.evaluate("document.activeElement?.matches('[data-composer-control=conversations]')"), true);
  await press('ArrowDown', 40);
  assert.equal(await browser.evaluate("document.activeElement?.matches('[data-composer-control=to]')"), true);
  await press('Enter', 13);
  await browser.waitFor("document.querySelector('[data-assistant-send-to]:popover-open [aria-checked=true]') === document.activeElement");
  await press('Enter', 13);
  await browser.waitFor("!document.querySelector('[data-assistant-panel]').hidden");
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "还没有发送的草稿");
  assert.equal((await readWork(browser, work)).rounds.length, 1);
});


test("B10-R3: a late old request winning after the lookup never consumes the changed draft or newly chosen material", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return; await putInput(browser, "只执行其中一份内容");
  let barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await browser.click('[data-assistant-composer] [data-composer-send]'); const old = await barrier.next(), original = JSON.parse(old.request.postData!);
    await barrier.drop(old); await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    await putInput(browser, '改过的下一份内容', '仍待发送的资料');
    await browser.click('[data-composer-status-action=check]'); await browser.waitFor("!document.querySelector('[data-composer-status-action=check]')"); await barrier.close();
    barrier = await sendBarrier(browser, [{ urlPattern: '*/api/assistant/requests/*', requestStage: 'Response' }, { urlPattern: '*/api/assistant/send', requestStage: 'Response' }]);
    await browser.click('[data-assistant-composer] [data-composer-send]'); const check = await barrier.next();
    assert.ok(check.request.url.endsWith('/requests/' + original.request_id));
    // GET has already read no row. The original HTTP body arrives before the new content's POST.
    await browser.evaluate(`void fetch(${JSON.stringify(old.request.url)}, { method: 'POST', headers: molisWorkControlHeaders(), body: ${JSON.stringify(old.request.postData!)} }).then(r => r.json()).then(result => { globalThis.oldWinner = result; })`);
    const late = await barrier.next(); assert.equal(late.responseStatusCode, 200); await barrier.release(late);
    await browser.waitFor('Boolean(globalThis.oldWinner)'); await barrier.release(check);
    const recovery = await barrier.next(), body = JSON.parse(recovery.request.postData!);
    assert.equal(body.request_id, original.request_id); assert.notEqual(body.submission_id, original.submission_id);
    await barrier.release(recovery); await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer[data-state=failed]')");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), '改过的下一份内容');
    assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-context-strip]:not([hidden])').textContent"), /仍待发送的资料/);
    const works = await browser.evaluate<Array<{ work_id: string }>>("fetch('/api/assistant/works').then(r => r.json()).then(b => b.items)");
    assert.equal(works.length, 1); const work = await waitWork(browser, works[0]!.work_id, view => view.work.state === 'completed');
    assert.equal(work.rounds.length, 1); assert.equal(work.rounds[0]!.materials?.length ?? 0, 0);
    assert.equal(browser.model!.requests.length, 1);
  } finally { await barrier.close(); }
});

test("B10-R3: reading a historical send receipt cannot replace an existing work's newer draft", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, '历史回执 A'), b = await seedWork(browser, '空白 B'); await openWork(browser, a);
  let barrier = await sendBarrier(browser, [{ urlPattern: '*/api/assistant/send', requestStage: 'Response' }]);
  try {
    await putInput(browser, 'A 已经送到的内容'); await browser.click('[data-assistant-composer] [data-composer-send]');
    const sent = await barrier.next(); await barrier.drop(sent); await browser.waitFor("document.querySelector('[data-composer-status-action=check]')"); await barrier.close();
    await browser.reloadPage(); await browser.waitFor("document.querySelector('[data-assistant-composer] textarea')"); await openWork(browser, a);
    await putInput(browser, 'A 从宿主恢复的新草稿'); await waitWork(browser, a, view => view.work.draft === 'A 从宿主恢复的新草稿');
    barrier = await sendBarrier(browser, [{ urlPattern: '*/api/assistant/requests/*', requestStage: 'Response' }]);
    await browser.click('[data-assistant-composer] [data-composer-send]'); const check = await barrier.next();
    await openWork(browser, b); await barrier.release(check);
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await openWork(browser, a); await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'A 从宿主恢复的新草稿'");
    assert.equal((await readWork(browser, a)).work.draft, 'A 从宿主恢复的新草稿'); assert.equal((await readWork(browser, a)).rounds.length, 2);
  } finally { await barrier.close(); }
});

test("B10-R3: a delayed original Send preserves the newer Host draft across a second reload", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "Persisted draft owner"); await openWork(browser, a);
  await putInput(browser, "Original delayed content");
  const before = await waitWork(browser, a, view => view.work.draft === "Original delayed content");
  let barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await browser.click('[data-assistant-composer] [data-composer-send]');
    const old = await barrier.next(), original = JSON.parse(old.request.postData!);
    assert.equal(original.draft_revision, before.work.draft_revision);
    await barrier.drop(old); await browser.waitFor("document.querySelector('[data-composer-status-action=check]')"); await barrier.close();
    await browser.reloadPage(); await browser.waitFor("document.querySelector('[data-assistant-composer] textarea')"); await openWork(browser, a);
    await putInput(browser, "New draft already saved on Host");
    await waitWork(browser, a, view => view.work.draft === "New draft already saved on Host");
    barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/requests/*", requestStage: "Response" }, { urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
    await browser.click('[data-assistant-composer] [data-composer-send]'); const check = await barrier.next();
    assert.ok(check.request.url.endsWith('/requests/' + original.request_id));
    await browser.evaluate(`void fetch(${JSON.stringify(old.request.url)}, { method: 'POST', headers: molisWorkControlHeaders(), body: ${JSON.stringify(old.request.postData!)} }).then(r => r.json()).then(result => { globalThis.durableOld = result; })`);
    const late = await barrier.next(); assert.equal(late.responseStatusCode, 200);
    assert.equal((await readWork(browser, a)).work.draft, "New draft already saved on Host", "the old request cannot replace or clear the newer persisted draft");
    await barrier.release(late); await browser.waitFor('Boolean(globalThis.durableOld)'); await barrier.release(check);
    const repeated = await barrier.next(); assert.equal(JSON.parse(repeated.request.postData!).request_id, original.request_id);
    await barrier.release(repeated); await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer[data-state=failed]')");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "New draft already saved on Host");
    const result = await waitWork(browser, a, view => view.work.state === "completed");
    assert.equal(result.rounds.length, 2); assert.equal(result.rounds.at(-1)?.text, "Original delayed content");
    assert.equal(browser.model!.requests.length, 2);
    await barrier.close(); await browser.reloadPage();
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'New draft already saved on Host'");
    assert.equal((await readWork(browser, a)).work.draft, "New draft already saved on Host");
  } finally { await barrier.close(); }
});

for (const changedMaterials of [false, true]) test(`B10-R3: same-page retry claims the original receipt only for unchanged complete content (${changedMaterials})`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  await putInput(browser, "Unchanged original text");
  let barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await browser.click('[data-assistant-composer] [data-composer-send]'); const old = await barrier.next(), original = JSON.parse(old.request.postData!);
    await barrier.drop(old); await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    await browser.click('[data-composer-status-action=check]'); await browser.waitFor("!document.querySelector('[data-composer-status-action=check]')"); await barrier.close();
    if (changedMaterials) await putInput(browser, "Unchanged original text", "New unsent material");
    barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/requests/*", requestStage: "Response" }, { urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
    await browser.evaluate(`void fetch(${JSON.stringify(old.request.url)}, { method: 'POST', headers: molisWorkControlHeaders(), body: ${JSON.stringify(old.request.postData!)} }).then(r => r.json()).then(result => { globalThis.unchangedOld = result; })`);
    const late = await barrier.next(); assert.equal(late.responseStatusCode, 200); await barrier.release(late); await browser.waitFor('Boolean(globalThis.unchangedOld)');
    await browser.click('[data-assistant-composer] [data-composer-send]'); const retry = await barrier.next();
    if (changedMaterials) {
      assert.ok(retry.request.url.endsWith('/requests/' + original.request_id)); await barrier.release(retry);
      await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer[data-state=failed]')");
      assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "Unchanged original text");
      assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-context-strip]:not([hidden])').textContent"), /New unsent material/);
    } else {
      assert.ok(retry.request.url.endsWith('/send')); const body = JSON.parse(retry.request.postData!);
      assert.equal(body.request_id, original.request_id); assert.equal(body.submission_id, original.submission_id);
      assert.equal(retry.request.url, old.request.url);
      assert.deepEqual(body, original, "the original context, complete materials and route stay fixed on retry");
      await barrier.release(retry); await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === ''");
      assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').disabled"), true, "the successful unchanged retry is consumed, so another click cannot repeat it");
    }
    const works = await browser.evaluate<Array<{ work_id: string }>>("fetch('/api/assistant/works').then(r => r.json()).then(b => b.items)");
    assert.equal(works.length, 1); assert.equal((await waitWork(browser, works[0]!.work_id, view => view.work.state === "completed")).rounds.length, 1);
    assert.equal(browser.model!.requests.length, 1);
  } finally { await barrier.close(); }
});


for (const checkReceipt of [false, true]) test(`B10-R3: another window's saved draft survives ${checkReceipt ? "Check" : "Send"} settlement and switching work`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "Shared draft A"), b = await seedWork(browser, "Work B"); await openWork(browser, a);
  await putInput(browser, "My sent text"); await waitWork(browser, a, view => view.work.draft === "My sent text");
  let barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await browser.click('[data-assistant-composer] [data-composer-send]'); let receipt = await barrier.next();
    if (checkReceipt) {
      await barrier.drop(receipt); await browser.waitFor("document.querySelector('[data-composer-status-action=check]')"); await barrier.close();
      barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/requests/*", requestStage: "Response" }]);
      await browser.click('[data-composer-status-action=check]'); receipt = await barrier.next();
    }
    await browser.evaluate(`fetch('/api/assistant/works/${a}/draft', { method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ draft: 'Other window durable Y' }) }).then(r => { if (!r.ok) throw new Error('save failed'); })`);
    if (checkReceipt) { await putInput(browser, "Same page newer Z"); await waitWork(browser, a, view => view.work.draft === "Same page newer Z"); }
    await barrier.release(receipt); await browser.waitFor("!document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')");
    if (!checkReceipt) assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "");
    await openWork(browser, b); await openWork(browser, a);
    if (checkReceipt) await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'Same page newer Z'");
    assert.equal((await readWork(browser, a)).work.draft, checkReceipt ? "Same page newer Z" : "Other window durable Y", "settlement and remount must not write an empty stale field over the newer draft");
    await barrier.close(); await browser.reloadPage();
    await browser.waitFor(`document.querySelector('[data-assistant-composer] textarea').value === ${JSON.stringify(checkReceipt ? "Same page newer Z" : "Other window durable Y")}`);
    assert.equal((await readWork(browser, a)).rounds.length, 2);
  } finally { await barrier.close(); }
});

for (const sameText of [false, true]) test(`B10-R3: a stale page draft keeps its own version after work polling (same text ${sameText})`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "Draft pair A"), b = await seedWork(browser, "Pair B"); await openWork(browser, a);
  await putInput(browser, "X"); const original = await waitWork(browser, a, view => view.work.draft === "X");
  await browser.evaluate(`(async () => { for (const draft of ${JSON.stringify(sameText ? ["", "X"] : ["Y"])}) { const res = await fetch('/api/assistant/works/${a}/draft', { method:'POST', headers:molisWorkControlHeaders(), body:JSON.stringify({draft}) }); if (!res.ok) throw new Error('save failed'); } })()`);
  // Both view rendering and list refresh must keep the old draft paired with its old version.
  await openWork(browser, a);
  await browser.click("[data-assistant-more]"); await browser.click('[data-assistant-works-toggle]');
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await browser.click('[data-assistant-composer] [data-composer-send]'); const receipt = await barrier.next();
    assert.equal(JSON.parse(receipt.request.postData!).draft_revision, original.work.draft_revision);
    assert.equal((await readWork(browser, a)).work.draft, sameText ? "X" : "Y");
    await barrier.release(receipt); await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === ''");
    await openWork(browser, b);
    assert.equal((await readWork(browser, a)).work.draft, sameText ? "X" : "Y", "switching after the stale Send must preserve the new generation");
  } finally { await barrier.close(); }
});

// B10-R3: the same words typed after Send are a new draft, even if the debounce never saved the intermediate empty value.
test("B10-R3: clearing and retyping the sent text while its receipt is held preserves the new generation", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "Same text generation"), b = await seedWork(browser, "Other work"); await openWork(browser, a);
  await putInput(browser, "X"); await waitWork(browser, a, view => view.work.draft === "X");
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await browser.click('[data-assistant-composer] [data-composer-send]'); const receipt = await barrier.next();
    await putInput(browser, ""); await putInput(browser, "X");
    const newer = await waitWork(browser, a, view => view.work.draft === "X");
    await barrier.release(receipt); await browser.waitFor("!document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "X");
    await openWork(browser, b); await openWork(browser, a);
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'X'");
    assert.equal((await readWork(browser, a)).work.draft_revision, newer.work.draft_revision);
    await barrier.close(); await browser.reloadPage(); await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'X'");
  } finally { await barrier.close(); }
});

test("B10-R3: retyping the same text while Send is unknown survives the delayed request, Check and reload", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "Unknown same text generation"); await openWork(browser, a);
  await putInput(browser, "X"); const saved = await waitWork(browser, a, view => view.work.draft === "X");
  let barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await browser.click('[data-assistant-composer] [data-composer-send]'); const original = await barrier.next();
    assert.equal(JSON.parse(original.request.postData!).draft_revision, saved.work.draft_revision);
    await barrier.drop(original); await browser.waitFor("document.querySelector('[data-composer-status-action=check]')");
    // One JS turn: the debounce cannot save the intermediate empty string.
    await browser.evaluate("{ const field = document.querySelector('[data-assistant-composer] textarea'); for (const text of ['', 'X']) { field.value = text; field.dispatchEvent(new Event('input', { bubbles: true })); } }");
    const newer = await waitWork(browser, a, view => view.work.draft === "X" && view.work.draft_revision > saved.work.draft_revision);
    await barrier.close();
    barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
    await browser.evaluate(`void fetch(${JSON.stringify(original.request.url)}, { method: 'POST', headers: molisWorkControlHeaders(), body: ${JSON.stringify(original.request.postData!)} }).then(r => r.json()).then(result => { globalThis.sameTextOld = result; })`);
    const late = await barrier.next(); assert.equal(late.responseStatusCode, 200); await barrier.release(late);
    await browser.waitFor("Boolean(globalThis.sameTextOld)");
    assert.equal((await readWork(browser, a)).work.draft_revision, newer.work.draft_revision);
    await browser.click('[data-composer-status-action=check]'); await browser.waitFor("!document.querySelector('[data-composer-status-action=check]')");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "X");
    const done = await waitWork(browser, a, view => view.work.state === "completed");
    assert.equal(done.work.draft, "X"); assert.equal(done.work.draft_revision, newer.work.draft_revision);
    assert.equal(done.rounds.length, 2); assert.equal(browser.model!.requests.length, 2, "one seed and exactly one delayed Send");
    await barrier.close(); await browser.reloadPage(); await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'X'");
    assert.equal((await readWork(browser, a)).work.draft, "X");
  } finally { await barrier.close(); }
});

test("B10-R3: switching work before the shared composer script arrives saves only the edited owner's text", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const a = await seedWork(browser, "Early input A"), b = await seedWork(browser, "Early input B"); await openWork(browser, a);
  await browser.command("Network.setCacheDisabled", { cacheDisabled: true }, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/assets/molis-work-composer.js", requestStage: "Response" }]);
  try {
    const loading = browser.reloadPage(); const script = await barrier.next();
    await browser.waitFor("Boolean(window.molisComposer) && !window.molisComposerProgram");
    const field = "document.querySelector('[data-assistant-composer] textarea')";
    const paste = (name: string) => browser.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(["original " + "${name}"], "${name}.txt", { type: "text/plain" }));
      return ${field}.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    })()`);
    const files = "[...document.querySelectorAll('[data-assistant-composer] .mw-upload:not(.is-reading)')]";
    await putInput(browser, "Typed before the program arrived");
    await browser.evaluate(`${field}.setSelectionRange(2, 8, 'backward')`);
    const acceptedA = await paste("alpha");
    await browser.waitFor("document.querySelector('.assistant-drop')");
    const droppedA = await browser.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(["from the material panel"], "side.txt", { type: "text/plain" }));
      return document.querySelector(".assistant-drop").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    })()`);
    assert.equal(droppedA, false, "the panel accepted the file");
    await browser.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: '${b}' } }))`);
    await browser.waitFor(`${CURRENT_WORK} === '${b}'`);
    await waitWork(browser, a, view => view.work.draft === "Typed before the program arrived");
    const acceptedB = await paste("bravo");
    // Capture the WebKit event order without relying on a network load time.
    await browser.evaluate(`(() => {
      ${field}.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      window.candidateReturn = new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true });
    })()`);
    await barrier.release(script); await loading;
    await browser.waitFor("Boolean(window.molisComposerProgram)");
    assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "");
    assert.deepEqual([acceptedA, acceptedB], [false, false], "both pastes belong to the first screen");
    assert.equal(await browser.evaluate(`${field}.dispatchEvent(window.candidateReturn)`), false,
      "the same field still owns the candidate-confirming return after the program arrives");
    await browser.waitFor(`${files}.some(row => row.textContent.includes('bravo.txt'))`);
    assert.equal(await browser.evaluate(`${files}.length`), 1);
    await openWork(browser, a);
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea').value === 'Typed before the program arrived'");
    await browser.waitFor(`${files}.some(row => row.textContent.includes('alpha.txt')) && !document.querySelector('[data-assistant-composer] .mw-upload.is-reading')`);
    assert.deepEqual(await browser.evaluate(`[${files}.length,${field}.selectionStart,${field}.selectionEnd,${field}.selectionDirection]`),
      [2, 2, 8, "backward"], "the first owner's selection and both of its files return together");
    assert.equal(await browser.evaluate(`${files}[1].textContent.includes('side.txt')`), true);
  } finally { await barrier.close(); }
});

test("MLN-16: a late receipt for the first send in item A preserves item B's focused draft", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!browser) return;
  const route = "/projects/" + browser.projectId + "/api/mainline/items/create";
  const createItem = async (name: string) => {
    const saved = await browser.evaluate<{ item: { item_id: string } }>(`fetch(${JSON.stringify(route)}, {
      method: "POST", headers: molisWorkControlHeaders(), body: JSON.stringify({name: ${JSON.stringify(name)}})
    }).then(r => r.json())`);
    return saved.item.item_id;
  };
  const a = await createItem("事项 A"), b = await createItem("事项 B");
  await browser.navigate(() => browser.command("Page.navigate", {
    url: browser.origin + "/projects/" + browser.projectId + "/",
  }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-bar-menu=projects]') && document.querySelector('[data-assistant-composer] .mw-composer__input')");
  const field = "document.querySelector('[data-assistant-composer] .mw-composer__input')";
  const thread = "document.querySelector('[data-assistant-thread]')?.textContent";
  const selectItem = (id: string, name: string) => selectMatter(browser, id, name);
  await selectItem(a, "事项 A");
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "给事项 A 的第一条");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const receipt = await barrier.next();
    assert.equal(receipt.responseStatusCode, 200);
    assert.equal(JSON.parse(receipt.request.postData!).work_item_id, a);
    const pendingKey = JSON.stringify("molis.assistant.unsent:" + browser.projectId + ":item:" + a + ":new");
    assert.ok(await browser.evaluate(`localStorage.getItem(${pendingKey})`));

    await selectItem(b, "事项 B");
    await browser.waitFor(field + ".value === ''");
    await browser.evaluate(field + ".focus()");
    await putInput(browser, "事项 B 的草稿");
    await barrier.release(receipt);
    await browser.waitFor(`localStorage.getItem(${pendingKey}) === null`);
    assert.equal(await browser.evaluate(field + ".value"), "事项 B 的草稿");
    assert.equal(await browser.evaluate("document.activeElement === " + field), true);
    assert.doesNotMatch(await browser.evaluate<string>(thread + " || ''"), /给事项 A 的第一条/);

    await selectItem(a, "事项 A");
    await browser.waitFor(thread + "?.includes('给事项 A 的第一条')");
    await selectItem(b, "事项 B");
    await browser.waitFor(field + ".value === '事项 B 的草稿'");
  } finally {
    await barrier.close();
  }
});

// PWA-130 (specs/proactive-assistant §6「查看或固定某个任务不会暗中改变对话的输入接收目标」, §12.8): opening a background task's
// card to read how it stands leaves the conversation in front and its draft as they were, and the words sent from the same
// input are that conversation's round — the task gets nothing. Only 「打开」 on that card, which enters the task's own
// conversation, makes the task the receiver. Keeping each draft across switching is the A→B→A case above.
test("PWA-130: viewing a background task's progress does not change where the conversation's words go; entering the task's conversation does", { timeout: 120_000 }, async t => {
  const behavior: IssueModelBehavior = {};
  const browser = await sendBrowser(t, true, ["pages"], behavior, chrome); if (!browser) return;
  const { projectId } = browser;
  const post = (body: object) => browser.evaluate<AssistantSendResult>(`fetch(${JSON.stringify(`/projects/${projectId}/api/assistant/send`)}, { method: 'POST', headers: molisWorkControlHeaders(),
    body: JSON.stringify(${JSON.stringify({ ...body, scope: projectId })}) }).then(r => r.json())`);
  const greeting = "你好";
  const talk = (await post({ text: greeting, request_id: crypto.randomUUID() })).work.work_id;
  // The fixture model uses each request as its title. Wait for that title before checking the recipient displayed by the composer.
  await waitWork(browser, talk, view => view.work.state === "completed" && view.work.title === greeting);
  // From here every Assistant call is held, so the task stays under way and stands in the task table.
  let release!: () => void;
  behavior.held = new Promise<void>(resolve => { release = resolve; }); t.after(() => release());
  const TASK = "整理季度预算对比表", task = (await post({ text: TASK, request_id: crypto.randomUUID() })).work.work_id;
  await waitWork(browser, task, view => view.rounds.at(-1)?.phase === "running" && view.work.title === TASK);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/` }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input')");
  await openWork(browser, talk);
  const title = "document.querySelector('[data-assistant-head-title]')", FIELD = "document.querySelector('[data-assistant-composer] .mw-composer__input')";
  const receiver = () => browser.evaluate<{ about: string; current: string; title: string; duplicate: boolean }>(`({ about: document.querySelector('[data-assistant-head]')?.dataset.about,
    current: ${CURRENT_WORK}, title: ${title}.textContent.trim(), duplicate: Boolean(document.querySelector('[data-assistant-composer] .mw-composer__to')) })`);
  const before = await receiver();
  assert.deepEqual({ ...before, title: before.title.includes(greeting) }, { about: talk, current: talk, title: true, duplicate: false }, "only the panel names the conversation");
  const SAID = "PWA-130 对话的补充：预算按季度拆开";
  await putInput(browser, SAID);

  // The task's row in the information column opens its card: what it is doing now, and its controls.
  const attention = await browser.evaluate<{ tasks: BackgroundTasksReadResult }>(
    `fetch(${JSON.stringify(`/projects/${projectId}/api/attention`)}, { headers: molisWorkControlHeaders() }).then(r => r.json())`);
  const taskRow = attention.tasks.tasks.find(row => row.subject.id === task);
  assert.ok(taskRow, "the running task is in the task table");
  // CUI-20: a conversation only reports its own tasks. Enter the project list
  // through Home, without changing the conversation that owns the editor.
  await browser.waitFor("document.querySelector('[data-assistant-panel][data-personal-thread]')");
  assert.equal(await browser.evaluate("[...document.querySelectorAll('[data-assistant-side] [data-task-open]')].some(row => row.checkVisibility())"), false);
  await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
  const list = await browser.evaluate<string>(`[...document.querySelectorAll('[data-assistant-side] [data-task-open]')].find(row => row.dataset.taskOpen === ${JSON.stringify(taskRow.id)})?.closest('[data-work-list-rows]')?.dataset.workListRows`);
  assert.ok(list, "the project list contains the actual task");
  const CARD = "document.querySelector('[data-work-task-float] [data-task-card]')";
  const viewTask = async () => {
    if (await browser.evaluate(`${CARD}?.dataset.taskCard === ${JSON.stringify(taskRow.id)} && ${CARD}.checkVisibility()`)) return;
    if (await browser.evaluate("!document.querySelector('[data-assistant-panel]').hidden")) await browser.click(await browser.evaluate<string>(ASSISTANT_FOLD_KEY));
    await browser.click("[data-work-state]");
    // The conversation is an event of the line: its row opens in the list, and there is the way to how its task goes.
    const way = `[data-work-overview] [data-task-open=${JSON.stringify(taskRow.id)}]`;
    await browser.waitFor("document.querySelector('[data-work-overview] .work-stack-head')?.checkVisibility()", 20_000);
    if (!await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(way)}))`)) await browser.click("[data-work-overview] .work-stack-head");
    await browser.waitFor(`document.querySelector(${JSON.stringify(way)})?.checkVisibility()`, 20_000);
    await browser.click(way);
    await browser.waitFor(`${CARD}?.dataset.taskCard === ${JSON.stringify(taskRow.id)} && ${CARD}.checkVisibility()`, 20_000);
  };
  await viewTask();
  assert.deepEqual(await receiver(), before, "viewing the task changes neither the conversation in front nor 「发给」");
  assert.equal(await browser.evaluate(`${FIELD}.value`), SAID, "the conversation's draft stays in the input");

  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  const sendFromInput = async () => {
    await browser.click("[data-assistant-composer] [data-composer-send]");
    const sent = await barrier.next(); await barrier.release(sent);
    return JSON.parse(sent.request.postData!) as { work_id?: string };
  };
  try {
    const sent = await sendFromInput();
    assert.notEqual(sent.work_id, task, "the request does not name the task being viewed");
    // What the Host kept: the words are the conversation's newest round, and nothing of them reached the task.
    const kept = await waitWork(browser, talk, view => view.rounds.at(-1)?.text === SAID);
    assert.equal(kept.rounds.length, 2);
    assert.doesNotMatch(JSON.stringify(await readWork(browser, task)), /PWA-130 对话的补充/u, "the viewed task did not receive the conversation's words");

    // The contrast: 「打开」 on the same card enters the task's conversation, and only then does the task receive what is sent.
    await viewTask();
    await browser.click("[data-work-task-float] [data-task-go]");
    await browser.waitFor(`${CURRENT_WORK} === ${JSON.stringify(task)} && ${title}.textContent.includes(${JSON.stringify(TASK)})`, 15_000);
    assert.equal((await receiver()).duplicate, false);
    const TOLD = "PWA-130 给任务的补充：只看第三季度";
    await putInput(browser, TOLD);
    assert.equal((await sendFromInput()).work_id, task, "entered explicitly, the task is the receiver");
    await waitWork(browser, task, view => JSON.stringify(view).includes(TOLD));
    assert.doesNotMatch(JSON.stringify(await readWork(browser, talk)), /PWA-130 给任务的补充/u, "and the conversation did not take the task's words");
  } finally { await barrier.close(); }
});

test("CUI-18: sending during the previous draft save writes the submitted generation once and leaves no phantom draft", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome);
  if (!browser) return;
  const id = await seedWork(browser, "草稿顺序");
  await openWork(browser, id);
  const path = "/api/assistant/works/" + id + "/draft";
  const drafts: string[] = [];
  const { command, sessionId, waitFor, evaluate } = browser;
  await command("Network.enable", {}, sessionId);
  const off = browser.on("Network.requestWillBeSent", (event, session) => {
    const request = event.request as { url: string; postData?: string };
    if (session === sessionId && new URL(request.url).pathname.endsWith(path) && request.postData) drafts.push(JSON.parse(request.postData).draft);
  });
  t.after(off);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*" + path, requestStage: "Request" }]);
  try {
    await putInput(browser, "上一版");
    const older = await barrier.next();
    await putInput(browser, "最后一版");
    await browser.click("[data-assistant-composer] [data-composer-send]");
    await waitFor(`document.querySelector("[data-pending] .assistant-msg--user")?.textContent === "最后一版"`);
    await barrier.release(older);
  } finally { await barrier.close(); }
  const sent = await waitWork(browser, id, view => view.rounds.length === 2 && view.work.state === "completed");
  assert.equal(sent.rounds.at(-1)?.text, "最后一版");
  await waitFor("!document.querySelector('[data-pending]')");
  await evaluate(`(async () => {
    const writes = [];
    document.dispatchEvent(new CustomEvent("molis-work:draft-flush", {detail: {waitUntil: pending => writes.push(pending)}}));
    await Promise.all(writes);
  })()`);
  assert.deepEqual(drafts, ["上一版", "最后一版"]);
  assert.equal((await readWork(browser, id)).work.draft, "");
  assert.equal(browser.model!.requests.length, 2);
});

test("91-3: queueing an after-run input on a completed streamed work paints .mw-tray and showWork clears stale withdrawn cards", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome);
  if (!browser) return;
  const id = await seedWork(browser, "先完成的对话");
  await openWork(browser, id);
  await browser.waitFor("document.querySelector('[data-assistant-thread]').textContent.includes('收到本次发送')");
  await putInput(browser, "留到下一轮再查");
  await waitWork(browser, id, view => view.work.draft === "留到下一轮再查");
  const META = process.platform === "darwin" ? 4 : 2, SHIFT = 8;
  await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').focus()");
  await browser.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: META | SHIFT }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: META | SHIFT }, browser.sessionId);
  await browser.waitFor("document.querySelector('[data-assistant-thread] .mw-tray')?.textContent.includes('留到下一轮再查')", 15_000);
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "");
  assert.equal(await browser.evaluate("document.querySelectorAll('[data-assistant-thread] [data-round]').length"), 1);

  await browser.evaluate(`(() => {
    const card = document.createElement("article");
    card.dataset.withdrawn = "rev-stale";
    card.textContent = "已撤回的旧审批";
    document.querySelector("[data-assistant-thread]").append(card);
  })()`);
  assert.equal(await browser.evaluate("document.querySelectorAll('[data-assistant-thread] > [data-withdrawn]').length"), 1);
  await browser.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await browser.waitFor(`${CURRENT_WORK} === null`);
  assert.equal(await browser.evaluate("document.querySelectorAll('[data-assistant-thread] > [data-withdrawn]').length"), 0, "showWork must remove stale [data-withdrawn] cards");
});

test("91-3: answering a parked question on a streamed work surfaces transient afterParkedAnswer failure and updates .mw-tray", { timeout: 90_000 }, async t => {
  let id!: string;
  const page = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    chrome,
    projectPlugins: [],
    async prepareHome(home) {
      await issueModel(t, home, { question: "free-text", replyText: "" });
      const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
      try {
        const server = await serveTestHost(null, { home, host });
        try {
          const sent = await server.web.post<AssistantSendResult>("/api/assistant/send", {
            text: "请核对本周上线记录", request_id: crypto.randomUUID(), scope: PERSONAL_SPACE_PROJECT_ID,
          });
          id = sent.work.work_id;
          const read = () => server.web.get<AssistantWorkView>(`/api/assistant/works/${id}`);
          await untilPasses(async () => assert.equal((await read()).work.state, "waiting-input"), { timeout: 15_000 });
        } finally { await server.close(); }
      } finally { await host.close(); }
      // Disable the model after parking the question so automatic continuation fails with a specific refusal reason.
      await runWithMolisWorkHome(home, () => withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
        const provider = catalog.models.get("issue-fixture");
        if (provider) catalog.models.upsert({ ...provider, models: provider.models.map(row => ({ ...row, enabled: false })) });
      }));
    },
  });
  if (!page) return;
  await page.navigate(() => page.command("Page.navigate", { url: page.origin + "/" }, page.sessionId));
  await page.waitFor("document.querySelector('[data-assistant-composer]')");
  await openWork(page, id);
  const card = "[data-assistant-thread] [data-question]";
  await page.waitFor(`Boolean(document.querySelector('${card} textarea'))`, 15_000);
  await page.evaluate(`(() => {
    const field = document.querySelector('${card} textarea');
    field.value = "按最终版本核对";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  // The stream is ahead of the answer to the person's own press: it says that the answer waits, and why the round could not start comes after.
  const answered = Promise.withResolvers<string>();
  t.after(page.on("Fetch.requestPaused", event => answered.resolve(String(event.requestId))));
  await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/answer*", requestStage: "Response" }] }, page.sessionId);
  await page.click(`${card} [type=submit]`);
  await page.waitFor(`!document.querySelector('${card}') && Boolean(document.querySelector('[data-assistant-thread] .mw-tray'))`, 15_000);
  const refusal = "document.querySelector('[data-assistant-thread] .assistant-problem')";
  await page.waitFor(`${refusal}?.textContent.includes('下一轮未开始')`, 15_000);
  await page.command("Fetch.continueRequest", { requestId: await answered.promise }, page.sessionId);
  await page.command("Fetch.disable", {}, page.sessionId);
  await page.waitFor(`${refusal}?.textContent.includes('下一轮未能启动：')`, 15_000).catch(() => {});
  const problemText = await page.evaluate<string>("document.querySelector('[data-assistant-thread] .assistant-problem').textContent");
  assert.match(problemText, /下一轮未能启动：/u, `expected transient afterParkedAnswer refusal banner (not generic sessionProblem), got: ${problemText}`);
  assert.match(problemText, /模型|model/u, `expected specific model-missing refusal reason to survive SSE streaming, got: ${problemText}`);
  // Withdrawing the queued answer via the tray clears the transient refusal banner on the next SSE snapshot.
  await page.click("[data-assistant-thread] .mw-tray button");
  await page.waitFor("!document.querySelector('[data-assistant-thread] .mw-tray') && !document.querySelector('[data-assistant-thread] .assistant-problem')", 15_000);
});

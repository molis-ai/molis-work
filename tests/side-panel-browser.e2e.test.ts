import { pressSideTool } from "./fixtures/workbench-bar.js";
import { observeSurface, performSurface, surfaceContext, surfaceTarget } from "./fixtures/surface-target.js";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isHostSurfaceRefusal } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { readReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";

import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-app-local-host";
import { readWorkbenchRef, readWorkbenchText } from "../apps/local-host/dist/ui-error-words.js";
import { BrowserHost, type BrowserListener, type BrowserPage } from "../apps/local-host/dist/browser/browser-host.js";
import { createBrowserSurfaceDriver } from "../apps/local-host/dist/browser/surface-driver.js";
import { locateBrowser } from "../apps/local-host/dist/browser/locate.js";
import { BROWSER_SOCKET_PATH, type BrowserClientMessage, type BrowserPageState, type BrowserServerMessage } from "@molis-ai/molis-work-contracts/services/browser";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const sharedUiChrome = sharedGoalChrome();
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { AgentReviewQueue, createPrologueNodeAdapter, reviewText } from "@molis-ai/molis-work-service-agent-host";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

/*
 * The side panel's browser on a real local Chrome (specs/archive/side-panel P2, P5): what the person sees and drives, and what
 * the Assistant's driver sees and does, on one page. Skipped when this machine has no Chrome-family browser.
 */

const PAGE = `<!doctype html><html><head><title>侧栏测试页</title></head><body style="margin:0;font:16px sans-serif">
  <main><h1>订单填写</h1><p>请填写邮箱后提交。</p>
  <label>邮箱 <input id="email" autocomplete="email"></label>
  <label>密码 <input id="pw" type="password" value="secret-value"></label>
  <button id="send" style="position:absolute;left:40px;top:200px;width:120px;height:40px" onclick="document.getElementById('state').textContent='已提交：'+document.getElementById('email').value">提交</button>
  <p id="state">未提交</p>
  <button id="popup" style="position:absolute;left:40px;top:260px;width:120px;height:40px" onclick="window.open('/second','_blank')">打开新窗口</button>
  <button id="alert" style="position:absolute;left:40px;top:320px;width:120px;height:40px" onclick="alert('确认一下')">提示</button>
  </main></body></html>`;

function serve(page = PAGE): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(request.url === "/second" ? "<!doctype html><title>新窗口</title><p>第二个页面</p>" : page);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => {
    const address = server.address(); if (!address || typeof address === "string") throw new Error("no address");
    resolve({ server, origin: `http://127.0.0.1:${address.port}` });
  }));
}

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

const centre = async (page: BrowserPage, selector: string) => {
  const raw = await page.evaluate(`JSON.stringify((() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })())`);
  return JSON.parse(String(raw)) as { x: number; y: number };
};

test("RAC-115: a real input protocol refusal reaches the existing socket, stays private and permits the next explicit input", { timeout: 120_000 }, async t => {
  const ui = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome: sharedUiChrome }); if (!ui) return;
  const chrome = locateTestChrome(); assert.ok(chrome); assert.ok(ui.projectId);
  const home = await mkdtemp(join(tmpdir(), "browser-input-owner-"));
  const site = await serve("<!doctype html><title>RAC115 input</title><input id='probe' autofocus>");
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  let socket: WebSocket | undefined, restoreLog = () => {};
  try {
    const running = await browsers.browser();
    // The real server keeps its page, takeover and socket wiring; only its public browser port uses our owned process.
    t.mock.method(BrowserHost.prototype, "browser", async () => running);
    const sendCdp = running.cdp.send.bind(running.cdp);
    let pageSession: string | undefined, refuse = true, inputAttempts = 0;
    const protocolRefusals: unknown[] = [];
    const privateMethod = "Input.RAC115_PRIVATE_PROTOCOL", privateText = "RAC115 PRIVATE INPUT";
    t.mock.method(running.cdp, "send", (method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs?: number, beforeSend?: () => void) => {
      if (method === "Page.navigate" && params.url === `${site.origin}/`) pageSession = sessionId;
      if (method === "Input.insertText") {
        inputAttempts++;
        if (refuse) return sendCdp(privateMethod, params, sessionId, timeoutMs, beforeSend).catch((error: unknown) => {
          protocolRefusals.push(error); throw error;
        });
      }
      return sendCdp(method, params, sessionId, timeoutMs, beforeSend);
    });
    const messages: BrowserServerMessage[] = [];
    socket = new WebSocket(ui.origin.replace(/^http/u, "ws") + BROWSER_SOCKET_PATH, { headers: { Origin: ui.origin } });
    socket.on("message", (bytes, binary) => { if (!binary) messages.push(JSON.parse(String(bytes)) as BrowserServerMessage); });
    await new Promise<void>((resolve, reject) => { socket!.once("open", () => resolve()); socket!.once("error", reject); });
    const send = (message: BrowserClientMessage) => socket!.send(JSON.stringify(message));
    send({ type: "auth", token: ui.controlToken });
    await until(() => messages.some(message => message.type === "ready"), Boolean, "authenticated browser socket");
    send({ type: "attach", project_id: ui.projectId, viewport: { width: 800, height: 600, dpr: 1 } });
    await until(() => messages.some(message => message.type === "state" && message.state.status === "ready"), Boolean, "real socket page startup");
    send({ type: "navigate", input: `${site.origin}/` });
    await until(() => messages.some(message => message.type === "state" && message.state.url === `${site.origin}/` && !message.state.loading), Boolean, "input page loaded");
    assert.ok(pageSession);
    const evaluate = async (expression: string) => {
      const result = await sendCdp("Runtime.evaluate", { expression, returnByValue: true }, pageSession) as { result: { value: unknown }; exceptionDetails?: unknown };
      assert.equal(result.exceptionDetails, undefined);
      return result.result.value;
    };
    await until(() => evaluate("!!document.getElementById('probe')"), Boolean, "input field ready");
    await evaluate("document.getElementById('probe').focus()");
    const entries: HostLogEntry[] = [];
    restoreLog = captureHostLog(entries);
    send({ type: "text", text: privateText });
    await until(() => protocolRefusals.length, count => count === 1, "actual Chrome protocol rejection");
    const refusal = protocolRefusals[0]; assert.ok(refusal instanceof Error);
    assert.equal(refusal.name, "CdpError");
    assert.ok(refusal.message.includes(privateMethod), "Chrome's original error contains private protocol details");
    const errors = () => messages.filter(message => message.type === "error");
    await until(errors, value => value.length === 1, "input failure on the existing browser socket", 5_000);
    assert.deepEqual(errors(), [{ type: "error", code: "browser.load_failed", text_key: "workbench.browser.error.check-result", message: readWorkbenchText("workbench.browser.error.check-result", "zh") }]);
    assert.equal(inputAttempts, 1, "no automatic retry after an uncertain input result");
    assert.equal(await evaluate("document.getElementById('probe').value"), "");
    const diagnostics = entries.filter(entry => entry.event === "input_dispatch_failed");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.area, "browser"); assert.equal(diagnostics[0]!.level, "warn");
    assert.deepEqual(diagnostics[0]!.error, { name: "CdpError" });
    assert.deepEqual(diagnostics[0]!.fields, { method: "Input.insertText" });
    const exposed = JSON.stringify({ errors: errors(), diagnostics });
    for (const value of [privateText, privateMethod, site.origin, refusal.message, refusal.stack!]) {
      assert.equal(exposed.includes(value), false, "input, URL and raw protocol details stay out of errors and logs");
    }
    refuse = false;
    send({ type: "text", text: "下一次中文输入" });
    await until(() => evaluate("document.getElementById('probe').value"), value => value === "下一次中文输入", "next explicit input after recovery");
    assert.equal(inputAttempts, 2); assert.equal(errors().length, 1);
    // RAC-115: the other successful Input branches still drive the same real field through the socket.
    const point = await evaluate("(() => { const r=document.getElementById('probe').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}; })()") as { x: number; y: number };
    await evaluate("document.getElementById('probe').blur()");
    for (const event of ["down", "up"] as const) send({ type: "mouse", event, ...point, button: "left", buttons: event === "down" ? 1 : 0, click_count: 1, modifiers: 0 });
    await until(() => evaluate("document.activeElement.id"), value => value === "probe", "successful mouse focus");
    await evaluate("(() => { const e=document.getElementById('probe');e.setSelectionRange(e.value.length,e.value.length); })()");
    for (const event of ["down", "up"] as const) send({ type: "key", event, key: "ArrowLeft", code: "ArrowLeft", key_code: 37, modifiers: 0 });
    await until(() => evaluate("(() => { const e=document.getElementById('probe');return e.selectionStart===e.value.length-1; })()"), Boolean, "successful key input");
    send({ type: "compose", text: "组字" });
    await until(() => evaluate("document.getElementById('probe').value"), value => value === "下一次中文输组字入", "successful input composition");
    send({ type: "compose", text: "" });
    await until(() => evaluate("document.getElementById('probe').value"), value => value === "下一次中文输入", "composition cancellation");
    assert.equal(inputAttempts, 2); assert.equal(errors().length, 1);
    assert.equal(entries.filter(entry => entry.event === "input_dispatch_failed").length, 1);
  } finally {
    restoreLog(); t.mock.restoreAll();
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      await new Promise<void>(resolve => { socket!.once("close", () => resolve()); socket!.terminate(); });
    }
    await browsers.close();
    await new Promise<void>(resolve => site.server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

// The panel sends what follows a binding right behind it (attach, visible and a queued navigate in one go; with the side open on
// load, the first address can follow the attach within milliseconds). The binding waits on the project check, and a message that
// arrived meanwhile used to find no page and be dropped (07-S1 full run 42266539848). A refused scheme answers without starting a
// browser, so the answer shows the navigate reached the page.
test("PFG-22: a navigate sent in the same tick as the watch that binds the page reaches that page", { timeout: 60_000 }, async t => {
  const ui = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome: sharedUiChrome }); if (!ui) return;
  assert.ok(ui.projectId);
  const messages: BrowserServerMessage[] = [];
  const socket = new WebSocket(ui.origin.replace(/^http/u, "ws") + BROWSER_SOCKET_PATH, { headers: { Origin: ui.origin } });
  t.after(() => new Promise<void>(resolve => { if (socket.readyState === WebSocket.CLOSED) resolve(); else { socket.once("close", () => resolve()); socket.terminate(); } }));
  socket.on("message", (bytes, binary) => { if (!binary) messages.push(JSON.parse(String(bytes)) as BrowserServerMessage); });
  await new Promise<void>((resolve, reject) => { socket.once("open", () => resolve()); socket.once("error", reject); });
  const send = (message: BrowserClientMessage) => socket.send(JSON.stringify(message));
  send({ type: "auth", token: ui.controlToken });
  await until(() => messages.some(message => message.type === "ready"), Boolean, "authenticated browser socket");
  send({ type: "watch", project_id: ui.projectId });
  send({ type: "navigate", input: "javascript:void(0)" });
  const refused = await until(() => messages.find(message => message.type === "state" && message.state.problem?.code === "browser.blocked_scheme"), Boolean, "the navigate answered on the page the watch bound", 5_000);
  assert.ok(refused && refused.type === "state");
  assert.equal(refused.state.project_id, ui.projectId);
  assert.equal(messages.some(message => message.type === "error"), false, JSON.stringify(messages.filter(message => message.type === "error")));
});

test("R5B-01/03: real page and browser process crashes retain their distinct recovery controls", { timeout: 120_000 }, async t => {
  const ui = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome: sharedUiChrome }); if (!ui) return;
  await ui.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const Native=window.WebSocket;window.browserRecoveryMessages=[];
    window.WebSocket=class extends Native {constructor(...args){super(...args);if(String(args[0]).endsWith('/browser'))window.browserRecoverySocket=this;}
      send(text){if(String(this.url).endsWith('/browser'))window.browserRecoveryMessages.push(JSON.parse(text));return super.send(text);}};
  })();` }, ui.sessionId);
  await ui.navigate(() => ui.command("Page.navigate", { url: `${ui.origin}/projects/${ui.projectId}/` }, ui.sessionId));
  await ui.waitFor("window.browserRecoverySocket?.readyState===1 && document.querySelector('[data-browser]')");
  await pressSideTool(ui, `browser`);
  await ui.waitFor("document.querySelector('[data-side-tool=browser]').getAttribute('aria-pressed')==='true'");
  const home = await mkdtemp(join(tmpdir(), "browser-recovery-owner-")), site = await serve();
  // The test machine's Chrome (CI runs it unsandboxed): on a runner that restricts user namespaces a sandboxed renderer told to
  // crash hangs instead of dying, so the page never reports the crash (diagnosed on ubuntu-latest, 2026-10-15).
  const chrome = locateTestChrome();
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => chrome ? { path: chrome, name: basename(chrome) } : locateBrowser() });
  const page = browsers.page("recovery");
  const listener: BrowserListener = { state: () => undefined, frame: () => undefined };
  let detach = () => {};
  try {
    detach = page.attach(listener, { width: 800, height: 600, dpr: 1 });
    await until(() => page.snapshot().status, value => value === "ready", "owned page startup");
    await page.navigate(site.origin);
    await until(() => page.snapshot(), value => value.url.startsWith(site.origin) && !value.loading, "owned page loaded");
    const running = await browsers.browser();
    const targets = await running.cdp.send("Target.getTargets") as { targetInfos: Array<{ targetId: string }> };
    const target = targets.targetInfos.find(row => page.owns(row.targetId)); assert.ok(target);
    const attached = await running.cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true }) as { sessionId: string };
    const crashing = running.cdp.send("Page.crash", {}, attached.sessionId, 1_000).catch(() => undefined);
    const crashed = await until(() => page.snapshot(), value => value.problem?.code === "browser.page_crashed", "real page crash");
    await crashing;
    assert.equal(crashed.status, "crashed");
    const present = async (state: BrowserPageState, action: string) => {
      await ui.evaluate(`window.browserRecoverySocket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'state',state:${JSON.stringify(state)}})}))`);
      await ui.waitFor(`document.querySelector('[data-browser-cover-copy] [data-browser-action="${action}"]')`);
      await ui.evaluate("window.browserRecoveryMessages=[]");
      await ui.click(`[data-browser-cover-copy] [data-browser-action="${action}"]`);
      assert.equal(await ui.evaluate("window.browserRecoveryMessages.at(-1)?.type"), action, "the actual production click sends its recovery command");
    };
    await present(crashed, "reload");
    assert.equal(await ui.evaluate("document.querySelector('[data-browser-cover-copy] [data-browser-action=restart]')"), null);
    await page.reload();
    await until(() => page.snapshot(), value => value.status === "ready" && value.url.startsWith(site.origin) && !value.loading, "page reload recovery");
    assert.equal((await browsers.browser()).child.pid, running.child.pid, "page recovery retains its running browser");
    assert.ok(running.child.pid); running.child.kill("SIGTERM");
    const stopped = await until(() => page.snapshot(), value => value.problem?.code === "browser.crashed", "owned browser process exit");
    assert.equal(stopped.status, "stopped");
    await present(stopped, "restart");
    assert.equal(await ui.evaluate("document.querySelector('[data-browser-cover-copy] [data-browser-action=reload]')"), null);
    await browsers.restart();
    await until(() => page.snapshot(), value => value.status === "ready" && value.url.startsWith(site.origin) && !value.loading, "browser restart recovery");
    assert.notEqual((await browsers.browser()).child.pid, running.child.pid);
  } finally {
    detach(); await browsers.close();
    await new Promise<void>(resolve => site.server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

test("T405-S4-02 T405-S4-03 browser node tokens keep the real object through movement and refuse stale targets without mouse input", { timeout: 120_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "browser-node-target-"));
  const targetHtml = '<button id="target" data-target="original" style="position:absolute;left:100px;top:100px;width:120px;height:40px">移动目标</button>';
  const site = await serve(`<!doctype html><title>Node target</title><body style="margin:0">
    <button id="trap" style="position:absolute;left:0;top:0;width:30px;height:30px">坐标诱饵</button>${targetHtml}
    <script>window.nodeClicks=[];document.addEventListener('click',event=>{const el=event.target.closest('button');if(el)window.nodeClicks.push({id:el.id,target:el.dataset.target||'',trusted:event.isTrusted})});</script>`);
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  const page = browsers.page("node-project"), driver = createBrowserSurfaceDriver(page);
  const detach = page.attach({ state: () => {}, frame: () => {} }, { width: 800, height: 600, dpr: 1 });
  let mouseInputs = 0, mousePresses = 0;
  const mouseEvents: Array<{ sessionId: string | undefined; params: Record<string, unknown> }> = [];
  let afterPress: (() => Promise<void>) | null = null;
  let gate: { waiting: boolean; entered(method: string): void; hold: Promise<void> } | null = null;
  const groups = new Set<string>();
  const clicks = () => page.evaluate("JSON.stringify(window.nodeClicks)");
  let context = surfaceContext("node-session");
  const targets = new Map<string, { expected: Awaited<ReturnType<typeof surfaceTarget>>; control: typeof context }>();
  const observeNode = async () => {
    const expected = await surfaceTarget(driver, context);
    const outline = new TextDecoder().decode(await driver.observe("accessibility-tree", context, expected));
    const node = /^node=(\S+)/u.exec(outline.split("\n").find(line => line.includes("移动目标")) ?? "")?.[1];
    assert.ok(node, outline);
    assert.match(node, /^node_[a-f0-9]{32}$/u, "the token is opaque, not the current element's index");
    targets.set(node, { expected, control: context });
    return node;
  };
  const pointer = (node: string) => {
    const original = targets.get(node);
    return performSurface(driver, { what: "pointer", node, x: 0, y: 0, button: "left", clicks: 1 }, original?.control ?? context, original?.expected);
  };
  const describeNode = async (node: string) => {
    const original = targets.get(node);
    return driver.describeNode!(node, original?.control ?? context, original?.expected ?? await surfaceTarget(driver, context));
  };
  const release = () => {
    const original = context;
    context = surfaceContext("node-session");
    return driver.release!(original);
  };
  const refused = async (node: string, reason: string, text_key = "workbench.browser.error.target-unavailable") => {
    const beforeInputs = mouseInputs, beforeClicks = await clicks();
    await assert.rejects(describeNode(node), { code: "browser.load_failed", text_key }, `${reason}: approval cannot name a replacement`);
    await assert.rejects(pointer(node), { code: "browser.load_failed", text_key }, `${reason}: injection itself refuses`);
    assert.equal(mouseInputs, beforeInputs, `${reason}: no mouse input was dispatched`);
    assert.equal(await clicks(), beforeClicks, `${reason}: no target or fallback-point effect`);
  };
  try {
    const running = await browsers.browser(), send = running.cdp.send.bind(running.cdp);
    t.mock.method(running.cdp, "send", (method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs?: number, beforeSend?: () => void) => {
      if (method === "Input.dispatchMouseEvent") mouseInputs += 1;
      if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") mousePresses += 1;
      if (method === "Runtime.evaluate" && typeof params.objectGroup === "string") groups.add(params.objectGroup);
      return send(method, params, sessionId, timeoutMs, beforeSend).then(async result => {
        if (method === "Input.dispatchMouseEvent") mouseEvents.push({ sessionId, params: { ...params } });
        if (method === "Runtime.releaseObjectGroup") groups.delete(String(params.objectGroup));
        const active = gate;
        if (active && !active.waiting && (method === "Runtime.releaseObject" || method === "Input.dispatchMouseEvent" && params.type === "mouseMoved")) {
          active.waiting = true;
          active.entered(method);
          await active.hold;
        }
        if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed" && afterPress) {
          const interrupt = afterPress; afterPress = null; await interrupt();
        }
        return result;
      });
    });
    await page.navigate(`${site.origin}/`);
    await until(() => page.snapshot(), state => state.title === "Node target" && !state.loading, "the node page");
    const node = await observeNode();
    assert.equal(await describeNode(node), "移动目标");
    await refused("1", "an index is not a browser node token");
    await page.evaluate("document.getElementById('target').style.left='420px';document.getElementById('target').style.top='240px';const first=document.createElement('button');first.textContent='更早的元素';first.style.cssText='position:absolute;left:100px;top:100px';document.body.prepend(first)");
    assert.equal(await describeNode(node), "移动目标", "moving the original object does not change what was approved");
    await pointer(node);
    assert.equal(await clicks(), JSON.stringify([{ id: "target", target: "original", trusted: true }]), "the real CDP click reaches the moved original with isTrusted, never (0,0) or the new earlier element");
    assert.equal(await page.evaluate("document.activeElement.id"), "target");
    assert.deepEqual(page.snapshot().control.activity?.point, { x: 480, y: 260 }, "the owner's current position is used");

    // T405-S4-03: block a real CDP response in the former cleanup gap, or the first actual move after that gap is removed.
    // The move may already have happened; neither its completion nor a cached point permits a later press on a clone.
    for (const interrupt of ["replace", "release"] as const) {
      const raced = await observeNode(), beforeInputs = mouseInputs, beforePresses = mousePresses, beforeClicks = await clicks();
      let entered: (method: string) => void = () => {}, resume: () => void = () => {};
      const reached = new Promise<string>(resolve => { entered = resolve; });
      const hold = new Promise<void>(resolve => { resume = resolve; });
      gate = { waiting: false, entered, hold };
      const acting = pointer(raced);
      try {
        const heldMethod = await Promise.race([reached, acting.then(() => { throw new Error("the action passed its CDP barrier"); })]);
        if (interrupt === "replace") await page.evaluate("const original=document.getElementById('target'),replacement=original.cloneNode(true);replacement.dataset.target='raced replacement';original.replaceWith(replacement)");
        else { void release().catch(() => undefined); }
        resume();
        await assert.rejects(acting, {
          code: "browser.load_failed", text_key: interrupt === "replace" ? "workbench.browser.error.target-unavailable" : "workbench.prologue.error.surface-released",
        }, `${interrupt} during the real CDP wait refuses the remaining action`);
        assert.equal(mousePresses, beforePresses, `${interrupt}: no press follows the invalidated object or observation`);
        assert.equal(mouseInputs, beforeInputs + (heldMethod === "Input.dispatchMouseEvent" ? 1 : 0), `${interrupt}: count an already-dispatched move, with no later input`);
        assert.equal(await clicks(), beforeClicks, `${interrupt}: the replacement and fallback point have no click effect`);
      } finally { resume(); gate = null; }
    }

    // T405-S4-03: a trusted mousedown replaces its own node; release the owner before the successful press returns.
    // The action must preserve that refusal, pair its started gesture outside the viewport, and leave no click behind.
    const downNode = await observeNode(), downStart = mouseEvents.length, beforeDownClicks = await clicks();
    await page.evaluate("(() => {window.nodeDowns=[];const target=document.getElementById('target');target.addEventListener('mousedown',event=>{window.nodeDowns.push({trusted:event.isTrusted,button:event.button,buttons:event.buttons});const replacement=target.cloneNode(true);replacement.dataset.target='mousedown replacement';target.replaceWith(replacement)},{once:true})})()");
    afterPress = async () => { void release().catch(() => undefined); };
    try {
      await assert.rejects(pointer(downNode), error => {
        assert.ok(error instanceof ActionError && isHostSurfaceRefusal(error));
        assert.equal(error.partial, true);
        assert.equal(error.code, "browser.load_failed");
        assert.equal(error.text_key, "workbench.browser.error.check-result");
        assert.ok(error.cause instanceof ActionError, "the original refusal survives without a mouse release failure");
        assert.equal(error.cause.code, "browser.load_failed");
        assert.equal(error.cause.text_key, "workbench.prologue.error.surface-released");
        return true;
      });
    } finally { afterPress = null; }
    const cancelled = mouseEvents.slice(downStart);
    assert.deepEqual(cancelled.map(event => event.params.type), ["mouseMoved", "mousePressed", "mouseReleased"], "an actual press is followed only by its cancellation release, not another target input");
    assert.deepEqual(cancelled[2]!.params, { type: "mouseReleased", x: -1, y: -1, button: "left", buttons: 0, clickCount: 0 });
    assert.equal(cancelled[2]!.sessionId, cancelled[1]!.sessionId, "cleanup uses the exact session that pressed, without opening another");
    assert.equal(await page.evaluate("JSON.stringify(window.nodeDowns)"), JSON.stringify([{ trusted: true, button: 0, buttons: 1 }]));
    assert.equal(await clicks(), beforeDownClicks, "neither the removed original, replacement nor fallback point receives a click");
    await pointer(await observeNode());
    assert.equal(await clicks(), JSON.stringify([{ id: "target", target: "original", trusted: true }, { id: "target", target: "mousedown replacement", trusted: true }]), "the next explicit fresh click works once, without a leftover press or cleanup click");

    const replaced = await observeNode();
    await page.evaluate("const el=document.getElementById('target'),copy=el.cloneNode(true);copy.dataset.target='replacement';el.replaceWith(copy)");
    await refused(replaced, "same-name same-position replacement");
    const removed = await observeNode();
    await page.evaluate("document.getElementById('target').remove()");
    await refused(removed, "removed original");
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend',${JSON.stringify(targetHtml)})`);

    const covered = await observeNode();
    await page.evaluate("const cover=document.createElement('div');cover.id='cover';cover.style.cssText='position:fixed;inset:0;z-index:999;background:white';document.body.append(cover)");
    await refused(covered, "obscured original");
    await page.evaluate("document.getElementById('cover').remove()");
    const disabled = await observeNode();
    await page.evaluate("document.getElementById('target').disabled=true");
    await refused(disabled, "disabled original");
    await page.evaluate("document.getElementById('target').disabled=false");

    const invalidated = await observeNode();
    await observeSurface(driver, "window-metadata", context);
    await refused(invalidated, "a later non-tree observation");
    const previous = await observeNode(), current = await observeNode();
    assert.notEqual(previous, current, "a new observation never reuses an earlier token");
    await refused(previous, "a later tree observation");

    const timeOrigin = await page.evaluate("performance.timeOrigin");
    await page.reload();
    await until(() => page.evaluate("performance.timeOrigin"), value => value !== timeOrigin, "a new document at the same address");
    await until(() => page.evaluate("document.readyState === 'complete' && Array.isArray(window.nodeClicks)"), value => value === true, "the new document's click listener");
    await until(() => page.snapshot(), state => state.title === "Node target" && !state.loading, "the new document ready");
    await refused(current, "a changed document at the same URL", "workbench.prologue.error.surface-changed");
    const released = await observeNode();
    await release();
    assert.equal(groups.size, 0, "round release releases the retained CDP object group");
    await refused(released, "round release", "workbench.prologue.error.surface-released");
    const closed = await observeNode();
    await driver.close();
    assert.equal(groups.size, 0, "driver close releases the retained CDP object group");
    await refused(closed, "driver close", "workbench.prologue.error.surface-released");
  } finally {
    await driver.close(); detach(); await browsers.close();
    await new Promise<void>(resolve => site.server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

// T405-S4-04: retain the original coordinate, redaction, takeover and site-policy paths and their assertions below.
test("the side panel browser shows and drives a real page, and the Assistant's driver acts on the same page within its bounds", { skip: !locateBrowser() && "no Chrome-family browser on this machine", timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "side-panel-browser-"));
  const site = await serve();
  const forbidden = await serve("<!doctype html><title>本机服务</title><p>控制令牌在这里</p>");
  const browsers = new BrowserHost({ homeDirectory: home, forbiddenOrigins: () => [forbidden.origin] });
  let state: BrowserPageState | null = null;
  let frames = 0;
  const listener: BrowserListener = { state: next => { state = next; }, frame: () => { frames += 1; } };
  try {
    const page = browsers.page("p1");
    page.attach(listener, { width: 800, height: 600, dpr: 1 });
    await until(() => state?.status, status => status === "ready", "the page to start");

    // Before any site: Prologue's blank browser page, which the Assistant can look at and open a site from.
    const blank = createBrowserSurfaceDriver(page, () => false);
    const context = surfaceContext("s1");
    assert.equal(await blank.scope(context), "about:blank");
    assert.match(new TextDecoder().decode(await observeSurface(blank, "accessibility-tree", context)), /blank page[\s\S]*navigate/u);
    await blank.close();

    await page.navigate(`${site.origin}/`);
    await until(() => state, value => !!value && value.title === "侧栏测试页" && !value.loading, "the test page");
    assert.equal(state!.origin, site.origin);
    await until(() => frames, count => count > 0, "a screencast frame");
    // On a 2x screen the person gets sharp frames, while the page and the Assistant keep CSS pixels.
    let frameWidth = 0;
    listener.frame = (bytes: Buffer) => { frames += 1;
      for (let i = 2; i < bytes.length && bytes[i] === 0xff;) { const marker = bytes[i + 1]!, length = bytes.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xc3) { frameWidth = bytes.readUInt16BE(i + 7); break; } i += 2 + length; } };
    await page.resize({ width: 800, height: 600, dpr: 2 });
    await until(() => frameWidth, width => width === 1600, "a 2x frame");
    assert.equal(await page.evaluate("devicePixelRatio"), 2);
    await page.resize({ width: 800, height: 600, dpr: 1 });

    // The person clicks and types through CDP input, as the panel sends it.
    const email = await centre(page, "#email");
    await page.input({ type: "mouse", event: "down", x: email.x, y: email.y, button: "left", buttons: 1, click_count: 1, modifiers: 0 });
    await page.input({ type: "mouse", event: "up", x: email.x, y: email.y, button: "left", buttons: 0, click_count: 1, modifiers: 0 });
    await page.input({ type: "text", text: "me@example.com" });
    assert.equal(await page.evaluate("document.getElementById('email').value"), "me@example.com");

    // What 交给助理 takes: the page's own readable text, with its source.
    const capture = await page.capture();
    assert.equal(capture.origin, site.origin);
    assert.match(capture.text, /订单填写[\s\S]*请填写邮箱后提交/u);
    assert.equal(capture.selection, false);

    // The Assistant's view: actionable elements with the centres it clicks.
    const driver = createBrowserSurfaceDriver(page, origin => origin === "https://blocked.example");
    assert.equal(await driver.scope(context), site.origin);
    const expected = await surfaceTarget(driver, context);
    const outline = new TextDecoder().decode(await driver.observe("accessibility-tree", context, expected));
    assert.match(outline.split("\n").find(line => line.includes("提交") && line.startsWith("node=")) ?? "", /@\(100,220\)/u, outline);
    assert.doesNotMatch(outline, /secret-value/u, "a password's value never enters the outline");
    assert.equal(state!.control.mode, "assistant", "looking shows in the panel");
    await driver.perform({ what: "pointer", x: 100, y: 220, button: "left", clicks: 1 }, context, expected);
    assert.equal(await page.evaluate("document.getElementById('state').textContent"), "已提交：me@example.com");
    assert.match(state!.control.activity?.summary ?? "", /点击「提交」/u);

    // Screenshots leave only as the driver's own covered ones.
    const shot = await observeSurface(driver, "screenshot", context);
    assert.deepEqual([...shot.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    const pngSize = (bytes: Uint8Array) => { const view = new DataView(bytes.buffer, bytes.byteOffset); return [view.getUint32(16), view.getUint32(20)]; };
    assert.deepEqual(pngSize(shot), [800, 600], "the Assistant's screenshot is in the CSS pixels it clicks with");
    assert.equal(driver.masked(shot), true);
    assert.equal(driver.masked(new Uint8Array([1, 2, 3])), false);
    assert.equal(await page.evaluate("!!document.getElementById('__molis_side_mask')"), false, "the cover is removed after the capture");

    // The input activity names the actual field, and a password value never stands in for its name.
    await page.evaluate("document.getElementById('email').focus()");
    assert.equal((await driver.focusedField!(context, expected)).label, "邮箱");
    await page.evaluate("document.getElementById('pw').focus()");
    const password = await driver.focusedField!(context, expected);
    assert.equal(password.label, "密码"); assert.equal(password.sensitive, true);

    // Looking shows which work is using the page, so a takeover and its handback reach that work.
    await observeSurface(driver, "dom", context);
    assert.equal(state!.control.work_id, "s1");

    // The person takes over: from then on the driver refuses; handing back lets it act again — on a fresh look only,
    // since what it saw before may have changed under the person's hands.
    const seenBefore = await driver.identity(context);
    page.setControl({ mode: "taken-over", work_id: "s1", activity: null });
    await assert.rejects(driver.perform({ what: "wait", ms: 10 }, context, expected),
      { code: "browser.load_failed", text_key: "workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand" });
    page.setControl({ mode: "person", work_id: null, activity: null });
    assert.notEqual(await driver.identity(context), seenBefore, "an observation from before the takeover is stale afterwards");
    await performSurface(driver, { what: "key", keys: ["Tab"] }, context);

    // A shortcut written the Windows way still edits on macOS: select the field's text and replace it.
    await page.evaluate("document.getElementById('email').focus()");
    await performSurface(driver, { what: "key", keys: ["Control", "a"] }, context);
    await performSurface(driver, { what: "text", text: "you@example.com" }, context);
    assert.equal(await page.evaluate("document.getElementById('email').value"), "you@example.com");

    // A window the page opens stacks over it; closing it returns to the page below.
    const popup = await centre(page, "#popup");
    await page.input({ type: "mouse", event: "down", x: popup.x, y: popup.y, button: "left", buttons: 1, click_count: 1, modifiers: 0 });
    await page.input({ type: "mouse", event: "up", x: popup.x, y: popup.y, button: "left", buttons: 0, click_count: 1, modifiers: 0 });
    await until(() => state, value => !!value && value.popup_depth === 1 && value.title === "新窗口", "the popup to show");
    await page.closePopup();
    await until(() => state, value => !!value && value.popup_depth === 0 && value.title === "侧栏测试页", "back on the page");

    // A page dialog waits for the person in the panel.
    const alertButton = await centre(page, "#alert");
    await page.input({ type: "mouse", event: "down", x: alertButton.x, y: alertButton.y, button: "left", buttons: 1, click_count: 1, modifiers: 0 });
    void page.input({ type: "mouse", event: "up", x: alertButton.x, y: alertButton.y, button: "left", buttons: 0, click_count: 1, modifiers: 0 });
    const dialog = (await until(() => state, value => !!value?.dialog, "the dialog"))!.dialog!;
    assert.equal(dialog.message, "确认一下");
    await page.answerDialog(dialog.id, true);
    await until(() => state, value => !value?.dialog, "the dialog to close");

    // Only web addresses; never the local Host itself.
    await page.navigate("file:///etc/passwd");
    // R5B-01: the actual browser refuses non-Web schemes under its current owner code.
    assert.equal(state!.problem?.code, "browser.blocked_scheme");
    await page.navigate(`${forbidden.origin}/`);
    // Settled means the refusal is in: right after the navigation the previous state can still read "not loading" while the
    // document is between pages (no body yet), which is how this failed on the Linux runner.
    await until(() => state, value => !!value && !value.loading && value.problem?.code === "browser.load_failed", "the blocked load to settle");
    // After the refused load the document can still be between pages, with no body: then nothing of that page is there either.
    assert.equal(await page.evaluate("document.body?.innerText.includes('控制令牌在这里') === true"), false, "the forbidden origin's page never loaded");
    assert.notEqual(state!.title, "本机服务");
    assert.equal(state!.problem?.code, "browser.load_failed");

    // A site the person blocked is not even looked at.
    const blocking = createBrowserSurfaceDriver(page, () => true);
    await page.navigate(`${site.origin}/`);
    await until(() => state, value => !!value && value.title === "侧栏测试页" && !value.loading, "the test page again");
    await driver.release?.(context);
    await assert.rejects(observeSurface(blocking, "dom", context), { code: "actions.forbidden", text_key: "workbench.browser.error.site-blocked" });
  } finally {
    await browsers.close();
    site.server.close(); forbidden.server.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("BL-side-browser-stale-frame-after-resize: on a still page the picture follows the view getting shorter and back", { skip: !locateBrowser() && "no Chrome-family browser on this machine", timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "side-panel-browser-"));
  const site = await serve();
  const browsers = new BrowserHost({ homeDirectory: home });
  let state: BrowserPageState | null = null;
  // The size of the last frame the panel would draw, read from its JPEG header.
  let last = { width: 0, height: 0 };
  const listener: BrowserListener = { state: next => { state = next; }, frame: (bytes: Buffer) => {
    for (let i = 2; i < bytes.length && bytes[i] === 0xff;) { const marker = bytes[i + 1]!, length = bytes.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xc3) { last = { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) }; break; } i += 2 + length; } } };
  // A second window of the same project shows the same page.
  const other: BrowserListener = { state: () => undefined, frame: () => undefined };
  try {
    const page = browsers.page("p1");
    // Two panels attaching in the same tick each ask for the screencast once the page is up: the overlap that once left
    // Chrome casting while the record said nothing was, so the next size change was never cast.
    page.attach(listener, { width: 800, height: 600, dpr: 1 });
    page.attach(other, { width: 800, height: 600, dpr: 1 });
    await page.navigate(`${site.origin}/`);
    await until(() => state, value => !!value && value.title === "侧栏测试页" && !value.loading, "the test page");
    await until(() => last, size => size.width === 800 && size.height === 600, "a frame at the first size");
    // A card above the page makes the view shorter while nothing on the page moves.
    await page.resize({ width: 800, height: 400, dpr: 1 });
    await until(() => last, size => size.width === 800 && size.height === 400, "a frame at the shorter size");
    await page.resize({ width: 800, height: 600, dpr: 1 });
    await until(() => last, size => size.width === 800 && size.height === 600, "a frame back at the first size");
  } finally {
    await browsers.close();
    site.server.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("sign-ins last: a site's cookies survive the browser closing, and a browser left behind by a Host that stopped", { skip: !locateBrowser() && "no Chrome-family browser on this machine", timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "side-panel-cookies-"));
  const site = createServer((request, response) => {
    const set = /^\/set\/(\w+)$/u.exec(request.url ?? "");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(set ? { "set-cookie": `${set[1]}=kept; Max-Age=86400; Path=/` } : {}) });
    response.end(`<!doctype html><title>cookies</title><p id="c">${request.headers.cookie ?? ""}</p>`);
  });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const address = site.address(); if (!address || typeof address === "string") throw new Error("no address");
  const origin = `http://127.0.0.1:${address.port}`;
  const open = async (host: BrowserHost) => {
    let state: BrowserPageState | null = null;
    const page = host.page("p1");
    page.attach({ state: next => { state = next; }, frame: () => {} }, { width: 800, height: 600, dpr: 1 });
    await until(() => state?.status, status => status === "ready", "the page to start");
    return { page, visit: async (path: string) => { await page.navigate(`${origin}${path}`); await until(() => state, value => !!value && value.url === `${origin}${path}` && !value.loading, path); } };
  };
  const hosts: BrowserHost[] = [];
  try {
    // Closed the ordinary way: the browser is asked to quit and writes what it holds.
    const first = new BrowserHost({ homeDirectory: home }); hosts.push(first);
    await (await open(first)).visit("/set/closed");
    await first.close();
    const second = new BrowserHost({ homeDirectory: home }); hosts.push(second);
    const reopened = await open(second);
    await reopened.visit("/echo");
    assert.match(String(await reopened.page.evaluate("document.getElementById('c').textContent")), /closed=kept/u);

    // A Host that stopped without closing leaves its browser running; the next one asks it to quit before starting.
    await reopened.visit("/set/left");
    const third = new BrowserHost({ homeDirectory: home }); hosts.push(third);
    const after = await open(third);
    await after.visit("/echo");
    assert.match(String(await after.page.evaluate("document.getElementById('c').textContent")), /left=kept/u);
  } finally {
    for (const host of hosts.reverse()) await host.close().catch(() => undefined);
    site.close();
    await rm(home, { recursive: true, force: true });
  }
});

/*
 * BL-101 (PMR-30): the Assistant clicks a search box and the person approves "type Molis Work" seconds later. On the real
 * side-panel page, through the real SDK round and review queue (only the model is scripted), the approval card names the
 * field the text reaches; a delay alone changes nothing; a field that is replaced, or a focus the person moves elsewhere,
 * refuses the input instead of writing it somewhere else; a click that leaves no focused field gives a card that cannot be
 * approved, never a silent input into nothing.
 */
const BL101_FIELDS = `<textarea id="q" aria-label="搜索" style="position:absolute;left:40px;top:40px;width:300px;height:30px"></textarea>
  <input id="other" aria-label="其他" style="position:absolute;left:40px;top:120px;width:300px;height:30px">`;
const BL101_PAGES: Record<string, string> = {
  plain: BL101_FIELDS,
  // A framework swaps the box right after it gains focus and focuses the new node.
  "rerender-on-focus": `${BL101_FIELDS}<script>let swapped = false; document.addEventListener('focusin', e => { if (swapped || e.target.id !== 'q') return; swapped = true;
    setTimeout(() => { const next = e.target.cloneNode(); next.dataset.gen = '2'; e.target.replaceWith(next); next.focus(); }, 50); });</script>`,
  // A late script replaces the box while the card waits and does not restore focus (triggered deterministically once the card opens).
  "late-rerender": `${BL101_FIELDS}<script>window.__replaceLateField = () => { const el = document.getElementById('q'); if (!el || el.dataset.gen) return; const next = el.cloneNode(); next.dataset.gen = '2'; el.replaceWith(next); };</script>`,
  // The visible box is a cover that keeps the click from focusing anything.
  "no-focus": `${BL101_FIELDS}<div style="position:absolute;left:40px;top:40px;width:300px;height:30px;background:#eee" onmousedown="event.preventDefault()"></div>`,
};

test("BL-101: delayed text approval types into the approved field or refuses; it never lands elsewhere or silently nowhere", { timeout: 120_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "bl101-")), root = await mkdtemp(join(tmpdir(), "bl101-agent-"));
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    const name = (request.url ?? "/").slice(1);
    response.end(`<!doctype html><title>BL101 ${name}</title><body style="margin:0">${BL101_PAGES[name] ?? ""}</body>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  const page = host.page("bl101"), surface = createBrowserSurfaceDriver(page);
  t.after(async () => { await surface.close(); await host.close(); server.close(); await rm(home, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); });

  const actions = [{ do: "pointer", x: 190, y: 55, button: "left", clicks: 1 }, { do: "text", text: "Molis Work" }];
  let turn = 0, target: string | undefined;
  const lastResult = (body: { messages?: { content?: unknown }[] }) => {
    for (const message of [...(body.messages ?? [])].reverse()) {
      const result = Array.isArray(message.content) ? message.content.find((item: { type?: string }) => item?.type === "tool_result") : undefined;
      if (result) return JSON.stringify(result.content);
    }
    return "";
  };
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { messages?: { content?: unknown }[] };
    const current = turn++;
    if (current === 0) return cogniaScriptedResponse({ name: "surface-list", input: {} });
    if (current > actions.length * 2) return cogniaScriptedResponse();
    if (current % 2 === 1) {
      target = /([A-Za-z0-9_-]+) — browser/u.exec(lastResult(body))?.[1] ?? target;
      return cogniaScriptedResponse({ name: "surface-observe", input: { target, kind: "accessibility-tree" } });
    }
    const observation = /observation ([A-Za-z0-9_-]+)/u.exec(lastResult(body))?.[1];
    return cogniaScriptedResponse({ name: "surface-act", input: { observation, ...actions[(current - 2) / 2] } });
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "770ba3b6-4fc4-4132-8571-fad48e56c3a1", appVersion: "1.0.0" }, storageRoot: root, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only", surfaces: { driverFor: () => surface, siteDecisions: () => [] },
  });
  t.after(() => adapter.close());
  const owner = { project_id: "project", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  // The side panel is a grant its trusted caller gives the round.
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["context-remaining"], side_panel: true as const };
  const fields = async () => JSON.parse(String(await page.evaluate("JSON.stringify(Object.fromEntries([...document.querySelectorAll('textarea,input')].map(el => [el.id + (el.dataset.gen ? '#' + el.dataset.gen : ''), el.value])))"))) as Record<string, string>;
  const focused = async () => String(await page.evaluate("(() => { const el = document.activeElement; return el && el !== document.body ? el.id + (el.dataset.gen ? '#' + el.dataset.gen : '') : 'body'; })()"));

  const scenario = async (name: string, delay: number, personSwitches = false) => {
    await page.navigate(`http://127.0.0.1:${address.port}/${name}`);
    await until(() => page.snapshot(), state => state.title === `BL101 ${name}` && !state.loading, `the ${name} page`);
    turn = 0; target = undefined;
    const session = await adapter.createSession({ ...owner, role_id: "helper", title: name });
    const run = await adapter.start({ ...owner, session, role_id: role.role_id, role, task: "Search.", budget: { max_turns: 10 } });
    const seen = new Set<string>(), row = { focusAtCard: "", card: "", decision: "" as string | Error };
    const settled = () => adapter.read(run.ref).then(view => ["completed", "failed", "cancelled", "stopped"].includes(view.phase));
    for (let n = 0; n < 3000 && !await settled(); n++) {
      const review = queue.list(owner.project_id, "pending").find(item => !seen.has(item.review_id));
      if (!review) { await new Promise(resolve => setTimeout(resolve, 10)); continue; }
      seen.add(review.review_id);
      const decision = { review_id: review.review_id, version: review.reference.version, actor_id: "person" };
      const doc = review.document;
      assert.equal(doc.kind, "tool-operation");
      assert.equal(doc.tool, "surface-act");
      const action = doc.fields.find(field => field.key === "action")?.value_text;
      if (action?.some(word => typeof word !== "string" && "key" in word && word.key === "workbench.assistant-review.surface.browser.text")) {
        row.focusAtCard = await focused();
        const detail = doc.fields.find(field => field.key === "detail")?.value_text;
        assert.ok(detail);
        assert.ok(doc.summary_text?.some(word => typeof word !== "string" && "key" in word && word.key === "workbench.assistant-review.surface.browser.text"));
        assert.deepEqual(detail, name === "no-focus"
          ? [reviewText("workbench.assistant-review.surface.input-unreadable")]
          : [reviewText("workbench.assistant-review.surface.input-in-field"), " ", "搜索", ":\n", "Molis Work"]);
        row.card = readReviewWords(detail, word => "literal" in word ? word.literal : readWorkbenchRef(word, "zh"));
        if (name === "rerender-on-focus") {
          await until(focused, value => value === "q#2", "rerendered field to gain focus");
          row.focusAtCard = await focused();
        }
        if (name === "late-rerender") {
          await page.evaluate("window.__replaceLateField()");
        }
        if (personSwitches) {
          // The person clicks the other field in the side panel while the card waits.
          await page.input({ type: "mouse", event: "down", x: 190, y: 135, button: "left", buttons: 1, click_count: 1, modifiers: 0 });
          await page.input({ type: "mouse", event: "up", x: 190, y: 135, button: "left", buttons: 0, click_count: 1, modifiers: 0 });
        }
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      }
      try { row.decision = (await queue.respond({ ...decision, decision: "approve" })).status; }
      catch (error) { assert.ok(error instanceof Error); row.decision = error; await queue.respond({ ...decision, decision: "reject" }); }
    }
    await until(settled, Boolean, `the ${name} round to settle`);
    return { ...row, fields: await fields() };
  };

  const searchInput = readWorkbenchText("workbench.assistant-review.surface.input-in-field", "zh") + " 搜索:\nMolis Work";
  for (const delay of [0, 150]) {
    const plain = await scenario("plain", delay);
    assert.equal(plain.focusAtCard, "q"); assert.equal(plain.card, searchInput);
    assert.equal(plain.decision, "approved"); assert.deepEqual(plain.fields, { q: "Molis Work", other: "" }, `delay ${delay}`);
  }
  const moved = await scenario("plain", 0, true);
  assert.equal(moved.card, searchInput);
  assert.ok(moved.decision instanceof ActionError);
  assert.equal(moved.decision.code, "agent.review_not_permitted");
  assert.equal(moved.decision.text_key, "workbench.prologue.error.focus-changed", "a focus the person moved refuses the approval before any input");
  assert.deepEqual(moved.fields, { q: "", other: "" });

  const swapped = await scenario("rerender-on-focus", 0);
  assert.equal(swapped.focusAtCard, "q#2"); assert.equal(swapped.card, searchInput);
  assert.equal(swapped.decision, "approved"); assert.deepEqual(swapped.fields, { "q#2": "Molis Work", other: "" });

  const replaced = await scenario("late-rerender", 0);
  assert.equal(replaced.card, searchInput);
  assert.ok(replaced.decision instanceof ActionError);
  assert.equal(replaced.decision.code, "browser.load_failed");
  assert.equal(replaced.decision.text_key, "workbench.computer.error.field", "a field replaced during the wait refuses instead of typing into nothing");
  assert.deepEqual(replaced.fields, { "q#2": "", other: "" });

  const none = await scenario("no-focus", 0);
  assert.equal(none.focusAtCard, "body");
  assert.equal(none.card, readWorkbenchText("workbench.assistant-review.surface.input-unreadable", "zh"));
  assert.ok(!none.card.includes(readWorkbenchText("workbench.assistant-review.surface.input-in-current-field", "zh")));
  assert.notEqual(none.decision, "approved", "a card without a focused field cannot be approved");
  assert.deepEqual(none.fields, { q: "", other: "" });
});

test("BROWERR-01/BROWERR-02: no installed browser refuses with its current code, an English message for developers, and the dictionary key of the person's sentence", async () => {
  const home = await mkdtemp(join(tmpdir(), "browser-no-engine-"));
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => null });
  try {
    // Decision 97: the sentence a person reads lives in the dictionary (`text_key`); the error's own message stays English.
    await assert.rejects(browsers.browser(), {
      code: "browser.not_found", kind: "invalid",
      message: "No supported Chrome-family browser found.",
      text_key: "workbench.side-panel-browser.problem-not-found",
    });
  } finally {
    await browsers.close();
    await rm(home, { recursive: true, force: true });
  }
});

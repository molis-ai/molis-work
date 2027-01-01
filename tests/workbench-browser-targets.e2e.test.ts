import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { armResponse, clickBrowserPoint, conversationPage, openAuditBrowser, openSideBrowser, releaseResponse, setPickerFiles, typeField, until, waitHeld, type AuditBrowser } from "./fixtures/workbench-audit-browser.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();

// The step's card is said urgently; a refusal is said urgently in its place, as some other line.
const ALERT = "(document.querySelector('[data-mw-announce=assertive]')?.textContent || '')";
const saidOtherThan = (line: string) => `(${ALERT}) !== '' && (${ALERT}) !== ${JSON.stringify(line)}`;

async function site(t: TestContext, title: string) {
  const uploads: Array<Array<{ name: string; text: string }>> = [];
  let effects = 0;
  const server = createServer((request, response) => {
    void (async () => {
      if (request.url === "/receive") {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        uploads.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        response.writeHead(200, { "content-type": "application/json" }); response.end("{}"); return;
      }
      if (request.url === "/effect") { effects++; response.end("applied"); return; }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>${title}</title><body style="margin:0">
        <input id="files" type="file" multiple hidden>
        <button style="position:absolute;left:40px;top:40px;width:120px;height:40px" onclick="files.click()">Choose files</button>
        <button style="position:absolute;left:40px;top:140px;width:120px;height:40px" onclick="fetch('/effect',{method:'POST'}).then(()=>result.textContent='Applied')">Apply</button><p id="result"></p>
        <script>files.onchange=async()=>{const picked=await Promise.all([...files.files].map(async file=>({name:file.name,text:await file.text()})));
          await fetch('/receive',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(picked)});result.textContent='Files received';};</script>`);
    })().catch(error => { response.writeHead(500); response.end(String(error)); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  t.after(() => new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }));
  return { origin: `http://127.0.0.1:${address.port}`, uploads, effects: () => effects };
}

// T405-FULL-03: keep the original browser-open predicate and record only bounded public socket/DOM state on failure.
async function observedSideBrowser(t: TestContext, browser: AuditBrowser, url: string, session?: string): Promise<void> {
  const messages: unknown[] = [];
  const off = ['Network.webSocketFrameSent', 'Network.webSocketFrameReceived'].map(method => browser.on(method, (params, session) => {
    if (session !== browser.sessionId) return;
    const response = params.response as { opcode?: number; payloadData?: string } | undefined;
    if (response?.opcode !== 1 || !response.payloadData) return;
    try {
      const message = JSON.parse(response.payloadData);
      if (!['ready', 'state', 'error', 'attach', 'navigate', 'visible'].includes(message.type)) return;
      messages.push({ method, type: message.type, state: message.state, message: message.message, input: message.input, viewport: message.viewport });
      if (messages.length > 12) messages.shift();
    } catch { /* Binary or unrelated socket messages are not diagnostic input. */ }
  }));
  try {
    await browser.command('Network.enable', {}, browser.sessionId);
    await openSideBrowser(browser, url, session ? () => conversationPage(t, browser, session, url) : undefined);
  } catch (error) {
    const state = await browser.command('Runtime.evaluate', { expression: `(()=>{const q=s=>document.querySelector(s),view=q('[data-browser-view]'),canvas=q('[data-browser-canvas]');return {address:q('[data-browser-address]')?.value,stopHidden:q('[data-browser-action=stop]')?.hidden,coverHidden:q('[data-browser-cover]')?.hidden,cover:q('[data-browser-cover]')?.textContent.slice(0,500),live:[...document.querySelectorAll('[data-mw-announce]')].map(n=>n.textContent),canvas:canvas?{width:canvas.width,height:canvas.height,box:canvas.getBoundingClientRect().toJSON()}:null,viewport:view?.getBoundingClientRect().toJSON(),tab:q('[data-side-tool=browser]')?.getAttribute('aria-pressed'),requests:window.__auditRequests?.filter(r=>r.path.includes('/browser')).slice(-8)}})()`, returnByValue: true }, browser.sessionId, 1500).catch(observation => ({ unavailable: String(observation) }));
    t.diagnostic('T405 side browser open failed ' + JSON.stringify({ url, messages, state }));
    throw error;
  } finally { for (const stop of off) stop(); }
}

async function chooser(browser: AuditBrowser) {
  await clickBrowserPoint(browser, 100, 60);
  await browser.waitFor("!document.querySelector('[data-browser-sheet]').hidden && !!document.querySelector('[data-browser-action=file-pick]')", 15_000);
  return browser.evaluate<string>("document.querySelector('[data-browser-sheet]').dataset.id");
}

/** The conversation whose AI asks here: its steps are asked about beside its own page, and only there. */
const SESSION = "audit-browser-session";
function review(browser: AuditBrowser, id: string, scope: string): AgentReviewRequest {
  return { reference: { owner: { kind: "agent-review" as const, project_id: browser.projectId!, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install" }, id: id, version: "proposal-1" }, review_id: id, run: { run_id: "audit-browser-run", session_id: SESSION }, project_id: browser.projectId!,
    plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", kind: "tool-operation", requested_at: new Date().toISOString(),
    document: { kind: "tool-operation", tool: "surface-act", summary_text: [id], fields: [{ key: "site", label_text: [{ owner: "workbench", key: "workbench.assistant-review.field.site" }], value: scope }] } };
}

function queueOf(browser: AuditBrowser) {
  assert.ok(browser.localHost);
  return browser.localHost.ensureAgentService(browser.homeDirectory, () => { throw new Error("The real web composition must already own the Agent service"); }).agentHost.reviews;
}

async function browserSites(browser: AuditBrowser): Promise<{ sites: Array<{ scope: string; decision: string }> }> {
  const response = await fetch(browser.origin + "/api/browser/sites", {
    headers: { "x-molis-work-control-token": browser.controlToken },
  });
  assert.equal(response.status, 200, `GET /api/browser/sites failed: ${response.status}`);
  return await response.json() as { sites: Array<{ scope: string; decision: string }> };
}

test("W2-18-BROWSER-UPLOAD-01 / W2-18-BROWSER-UPLOAD-02: a delayed FileReader for A cannot give its bytes to B's real file input; multiple files, cancel and reselect work", { timeout: 120_000 }, async t => {
  const browser = await openAuditBrowser(t, false, undefined, chrome); if (!browser) return;
  const a = await site(t, "File site A"), b = await site(t, "File site B");
  const files = ["A.txt", "B1.txt", "B2.txt"].map(name => join(browser.homeDirectory, name));
  await Promise.all(files.map((path, index) => writeFile(path, ["A private fixture bytes", "B first fixture bytes", "B second fixture bytes"][index])));
  await browser.command("Page.setInterceptFileChooserDialog", { enabled: true }, browser.sessionId);
  await browser.evaluate(`(() => { const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function(file) {
      if (file.name !== 'A.txt') return read.call(this,file);
      window.__auditReaderWaiting = true;
      window.__auditReleaseReader = () => { read.call(this,file); };
    }; })()`);
  await observedSideBrowser(t, browser, a.origin + "/");
  const chooserA = await chooser(browser);
  await browser.click("[data-browser-action=file-pick]"); await setPickerFiles(browser, [files[0]!]);
  await browser.waitFor("window.__auditReaderWaiting === true");
  await observedSideBrowser(t, browser, b.origin + "/");
  const chooserB = await chooser(browser); assert.notEqual(chooserB, chooserA);
  await browser.click("[data-browser-action=file-pick]");
  await browser.evaluate("window.__auditReleaseReader()");
  await browser.waitFor("[document.querySelector('[data-mw-announce=polite]'),document.querySelector('[data-mw-announce=assertive]')].some(node => node?.textContent.includes('未向网页提交文件'))");
  assert.deepEqual(b.uploads, [], "B's receiver got no A bytes");
  assert.equal(await browser.evaluate("document.querySelector('[data-browser-sheet]').dataset.id"), chooserB, "B is still waiting on its own chooser");
  assert.equal(await browser.evaluate("window.__auditRequests.filter(row=>row.path.endsWith('/api/browser/upload')).length"), 0);
  await setPickerFiles(browser, [files[1]!, files[2]!]);
  await until(() => b.uploads, rows => rows.length === 1, "B receives its chosen files");
  assert.deepEqual(b.uploads[0], [{ name: "B1.txt", text: "B first fixture bytes" }, { name: "B2.txt", text: "B second fixture bytes" }]);
  await chooser(browser); await browser.click("[data-browser-action=file-cancel]");
  await browser.waitFor("document.querySelector('[data-browser-sheet]').hidden");
  assert.equal(b.uploads.length, 1);
  await chooser(browser); await browser.click("[data-browser-action=file-pick]"); await setPickerFiles(browser, [files[1]!]);
  await until(() => b.uploads, rows => rows.length === 2, "the same file can be selected again");
  assert.deepEqual(b.uploads[1], [{ name: "B1.txt", text: "B first fixture bytes" }]);
  assert.deepEqual(a.uploads, []);
});

test("W2-18-BROWSER-GRANT-01 / W2-18-BROWSER-GRANT-02: A's delayed site grant decides only A; B stays pending with no page effect, and a displayed site's button retains its origin", { timeout: 120_000 }, async t => {
  const browser = await openAuditBrowser(t, false, undefined, chrome); if (!browser) return;
  const a = await site(t, "Review A"), b = await site(t, "Review B"), queue = queueOf(browser);
  queue.request(review(browser, "review-A", a.origin));
  queue.registerDecisionHandler("review-A", async (_input, commit) => await commit());
  await browser.reloadPage();
  await observedSideBrowser(t, browser, a.origin + "/", SESSION);
  await browser.waitFor("document.querySelector('[data-browser-approval]').textContent.includes('review-A')", 15_000);
  await armResponse(browser, "grant-A", "/api/browser/sites", "POST");
  await browser.click("[data-browser-action=approve-site]"); await waitHeld(browser, "grant-A");
  // BBA-02: repeat the click and try the other choice while the same review's site save is in flight.
  await browser.click("[data-browser-action=approve-site]");
  await browser.click("[data-browser-action=reject]");
  assert.deepEqual(await browser.evaluate("window.__auditRequests.filter(row=>row.method==='POST'&&(row.path.endsWith('/api/browser/sites')||row.path.endsWith('/api/agent/reviews/decide'))).map(row=>row.path)"), ["/api/browser/sites"]);
  assert.equal(queue.receipt("review-A")?.status, "pending");
  // The original operation settles through another legitimate Host entry while its site's response is delayed.
  await queue.respond({ review_id: "review-A", version: "proposal-1", decision: "reject", actor_id: "web-user" });
  queue.request(review(browser, "review-B", b.origin));
  queue.registerDecisionHandler("review-B", async (input, commit) => {
    const receipt = await commit();
    if (input.decision !== "approve") return receipt;
    queue.consumeApproval("review-B");
    await clickBrowserPoint(browser, 100, 160);
    await until(b.effects, value => value === 1, "B's reviewed effect");
    return queue.settle("review-B", { ok: true });
  });
  await observedSideBrowser(t, browser, b.origin + "/", SESSION);
  await browser.waitFor("document.querySelector('[data-browser-approval]').textContent.includes('review-B')", 15_000);
  await armResponse(browser, "decision", "/api/agent/reviews/decide", "POST");
  await releaseResponse(browser, "grant-A"); await waitHeld(browser, "decision");
  assert.equal(queue.receipt("review-B")?.status, "pending");
  assert.equal(b.effects(), 0, "no B page effect was authorized by the click for A");
  const bodies = await browser.evaluate<string[]>("window.__auditRequests.filter(row=>row.path.endsWith('/api/agent/reviews/decide')).map(row=>row.body)");
  assert.deepEqual(bodies.map(body => JSON.parse(body).review_id), ["review-A"]);
  await releaseResponse(browser, "decision");
  assert.equal(await browser.evaluate("document.querySelector('[data-browser-approval]').hidden"), false);
  const decisions = await browserSites(browser);
  assert.deepEqual(decisions.sites.map(row => [row.scope, row.decision]), [[a.origin, "allow"]]);
  await queue.respond({ review_id: "review-B", version: "proposal-1", decision: "reject", actor_id: "web-user" });
  await browser.click("[data-browser-action=sites]");
  await browser.waitFor(`document.querySelector('[data-browser-action=site-block]')?.dataset.scope === ${JSON.stringify(b.origin)}`);
  await observedSideBrowser(t, browser, a.origin + "/", SESSION);
  await browser.click("[data-browser-action=site-block]");
  await until(async () => (await browserSites(browser)).sites,
    rows => rows.some(row => row.scope === b.origin && row.decision === "block"), "the displayed B scope is blocked");
  const final = await browserSites(browser);
  assert.deepEqual(final.sites.map(row => [row.scope, row.decision]).sort(), [[a.origin, "allow"], [b.origin, "block"]].sort());
});

test("W2-18-BROWSER-GRANT-01: a real Host rejection of the site save does not approve the operation", { timeout: 90_000 }, async t => {
  const browser = await openAuditBrowser(t, false, undefined, chrome); if (!browser) return;
  const a = await site(t, "Denied grant"), queue = queueOf(browser);
  queue.request(review(browser, "save-rejected", a.origin));
  queue.registerDecisionHandler("save-rejected", async (_input, commit) => await commit());
  await browser.reloadPage();
  await observedSideBrowser(t, browser, a.origin + "/", SESSION);
  await browser.waitFor("!!document.querySelector('[data-browser-action=approve-site]')", 15_000);
  // The page is done loading first, so this case is only about the refused save. A load that finishes after the refusal is the
  // last case in this file (BL-side-browser-alert-overwritten).
  await browser.waitFor("document.querySelector('[data-browser-action=stop]')?.hidden === true && document.querySelector('[data-browser-action=reload]')?.hidden === false", 15_000);
  await browser.evaluate(`(() => { const send=window.fetch;
    window.fetch=(input,init={})=>{if(String(input).endsWith('/api/browser/sites')&&init.method==='POST') {
      init={...init,headers:{...init.headers,'x-molis-work-page-session':'fixture-invalid-proof'}};
    } return send(input,init);}; })()`);
  await armResponse(browser, "denied-grant", "/api/browser/sites", "POST");
  // The step's own card is said first, as an alert; it is waited for, since the announcer writes on the next frame. The refusal
  // must then be said in its place, as another line.
  await browser.waitFor(`${ALERT} !== ''`, 15_000);
  const card = await browser.evaluate<string>(ALERT);
  await browser.click("[data-browser-action=approve-site]"); await waitHeld(browser, "denied-grant");
  // Every line the page says from here on, to show what came in which order if the last one is not the refusal.
  await browser.evaluate(`(() => { window.__said = [];
    for (const live of document.querySelectorAll('[data-mw-announce]')) new MutationObserver(() => { if (live.textContent) window.__said.push({ region: live.dataset.mwAnnounce, text: live.textContent }); })
      .observe(live, { childList: true, characterData: true, subtree: true }); })()`);
  await releaseResponse(browser, "denied-grant");
  // The refused save is answered once the step's choices can be pressed again: the decision's `finally`, after its failure was said.
  await browser.waitFor("document.querySelector('[data-browser-action=approve-site]')?.ariaDisabled !== 'true'");
  // The refusal is said as an alert, in place of the card's line.
  await browser.waitFor(saidOtherThan(card), 5_000)
    .catch(async error => { throw new Error(String(error) + " " + JSON.stringify(await browser.evaluate("window.__said"))); });
  assert.equal(queue.receipt("save-rejected")?.status, "pending");
  assert.equal(await browser.evaluate("window.__auditRequests.filter(row=>row.path.endsWith('/api/agent/reviews/decide')).length"), 0);
  assert.deepEqual((await browserSites(browser)).sites, []);
});

test("BL-360: the same browser review drops decisions when its original waiter becomes unavailable", { timeout: 90_000 }, async t => {
  const browser = await openAuditBrowser(t, false, undefined, chrome); if (!browser) return;
  const a = await site(t, "Original wait"), queue = queueOf(browser);
  let live = true, effects = 0;
  const id = "owner-became-unavailable";
  queue.request(review(browser, id, a.origin));
  queue.registerDecisionHandler(id, async (_input, commit) => { const receipt = commit(); effects++; return receipt; }, { available: async () => () => live });
  await browser.reloadPage();
  await observedSideBrowser(t, browser, a.origin + "/", SESSION);
  await browser.waitFor("!!document.querySelector('[data-browser-action=approve-site]')", 15_000);
  await browser.evaluate("document.querySelector('[data-browser-action=reject]').focus()");
  assert.equal(await browser.evaluate("document.activeElement.matches('[data-browser-action=reject]')"), true, "the review's original choice has focus before its owner changes");
  live = false;
  await browser.waitFor("!document.querySelector('[data-browser-action=approve-once]') && !document.querySelector('[data-browser-action=approve-site]') && !document.querySelector('[data-browser-action=reject]')", 10_000);
  assert.equal(await browser.evaluate("document.querySelector('[data-browser-approval]').hidden"), false);
  assert.equal(await browser.evaluate("document.activeElement.id"), "side-browser-approval-title", "desktop copy uses display:contents, so focus moves to the visible review heading");
  await assert.rejects(queue.respond({ review_id: id, version: "proposal-1", decision: "reject", actor_id: "web-user" }), { code: "agent.pending_not_open" });
  assert.equal(effects, 0); assert.equal(queue.receipt(id)?.status, "pending");
  assert.deepEqual((await browserSites(browser)).sites, []);
});

test("BBA-01 / BBA-02: a narrow Assistant leaves the browser's review choices reachable and a rejection returns focus", { timeout: 90_000 }, async t => {
  const browser = await openAuditBrowser(t, false, undefined, chrome); if (!browser) return;
  const a = await site(t, "Narrow review"), queue = queueOf(browser);
  const id = "narrow-review";
  queue.request(review(browser, id, a.origin));
  queue.registerDecisionHandler(id, async (_input, commit) => await commit());
  await browser.setViewport(740, 900);
  await browser.reloadPage();
  await observedSideBrowser(t, browser, a.origin + "/", SESSION);
  await browser.waitFor("!document.querySelector('[data-browser-approval]').hidden", 15_000);
  await browser.click("[data-browser-action=give]");
  await browser.waitFor("document.querySelector('[data-step-offer]')");
  await browser.click("[data-step-offer]");
  await browser.waitFor("document.querySelector('.workbench-bar [data-assistant-panel]:not([hidden])') && document.querySelector('[data-side-tool=browser][aria-pressed=true]')");
  const reachable = await browser.evaluate(`(() => {
    const selectors = ['[data-browser-action=approve-once]', '[data-browser-action=approve-site]',
      '[data-browser-action=reject]', '[data-browser-action=sites]', '.work-expand[data-dialog-open]'];
    return selectors.map(selector => {
      const target = document.querySelector(selector), box = target.getBoundingClientRect();
      // A round key has no corners to reach: its nine points are taken inside the circle.
      const at = getComputedStyle(target).borderRadius === "50%" || parseFloat(getComputedStyle(target).borderRadius) * 2 >= box.width ? [.25,.5,.75] : [.1,.5,.9];
      return at.flatMap(x => at.map(y => target.contains(document.elementFromPoint(box.left + x*box.width, box.top + y*box.height)))).filter(Boolean).length;
    });
  })()`);
  assert.deepEqual(reachable, [9, 9, 9, 9, 9], "all three browser choices, site settings and Assistant minimise are physically reachable");
  await browser.click("[data-browser-action=reject]");
  await browser.waitFor("document.querySelector('[data-browser-approval]').hidden");
  assert.equal(await browser.evaluate("document.activeElement.closest('[data-side-block]')?.dataset.sideBlock"), "browser");
  const bodies = await browser.evaluate<string[]>("window.__auditRequests.filter(row=>row.path.endsWith('/api/agent/reviews/decide')).map(row=>row.body)");
  assert.deepEqual(bodies.map(body => JSON.parse(body)), [{ review_id: id, version: "proposal-1", decision: "reject" }]);
  assert.equal(queue.receipt(id)?.status, "rejected");
  assert.equal(a.effects(), 0);
  await browser.waitFor("document.querySelector('[data-assistant-panel]').hidden");
});

test("BL-side-browser-alert-overwritten: a refused site save stays announced as an alert when the page finishes loading after it, until the person acts", { timeout: 90_000 }, async t => {
  const browser = await openAuditBrowser(t, false, undefined, chrome); if (!browser) return;
  // A site whose /slow page is answered only when the test says so: the page is still loading when the refusal is said.
  const slow: { answer?: () => void } = {};
  const server = createServer((request, response) => {
    const send = (title: string) => { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(`<!doctype html><title>${title}</title><body>${title}</body>`); };
    if (request.url === "/slow") { slow.answer = () => send("Slow page"); return; }
    send(request.url === "/again" ? "Again page" : "Refused grant");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port, origin = `http://127.0.0.1:${port}`;
  t.after(() => new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }));
  const queue = queueOf(browser);
  queue.request(review(browser, "refused-then-loaded", origin));
  queue.registerDecisionHandler("refused-then-loaded", async (_input, commit) => await commit());
  await browser.reloadPage();
  // Opened without openSideBrowser's frame-size wait: this case reads only the bar and the announcement, not the page's frames.
  await conversationPage(t, browser, SESSION, origin + "/");
  await browser.waitFor("!!document.querySelector('[data-browser-action=approve-site]') && document.querySelector('[data-browser-action=stop]').hidden && document.querySelector('[data-browser-view]').getAttribute('aria-label').includes('Refused grant')", 15_000);
  await browser.evaluate(`(() => { const send=window.fetch;
    window.fetch=(input,init={})=>{if(String(input).endsWith('/api/browser/sites')&&init.method==='POST') {
      init={...init,headers:{...init.headers,'x-molis-work-page-session':'fixture-invalid-proof'}};
    } return send(input,init);}; })()`);
  await typeField(browser, "[data-browser-address]", origin + "/slow");
  await browser.evaluate("document.querySelector('[data-browser-bar]').requestSubmit()");
  await until(() => slow.answer, value => value !== undefined, "the slow page's request reached the site");
  await browser.waitFor("!document.querySelector('[data-browser-action=stop]').hidden", 15_000);
  await armResponse(browser, "refused", "/api/browser/sites", "POST");
  // The step's own card is said first, as an alert; it is waited for, since the announcer writes on the next frame. The refusal
  // must then be said in its place, as another line.
  await browser.waitFor(`${ALERT} !== ''`, 15_000);
  const card = await browser.evaluate<string>(ALERT);
  await browser.click("[data-browser-action=approve-site]"); await waitHeld(browser, "refused");
  await releaseResponse(browser, "refused");
  // The refused save is answered once the step's choices can be pressed again: the decision's `finally`, after its failure was said.
  await browser.waitFor("document.querySelector('[data-browser-action=approve-site]')?.ariaDisabled !== 'true'", 15_000);
  await browser.waitFor(saidOtherThan(card), 5_000);
  const refusal = await browser.evaluate<string>("document.querySelector('[data-mw-announce=assertive]').textContent");
  const politeBefore = await browser.evaluate<string>("document.querySelector('[data-mw-announce=polite]').textContent");
  slow.answer!();
  // The render that shows the loaded page's title is the one that would say it was opened.
  await browser.waitFor("document.querySelector('[data-browser-action=stop]').hidden && document.querySelector('[data-browser-view]').getAttribute('aria-label').includes('Slow page')", 15_000);
  // While the alert is held, the page having opened is not said over it.
  assert.equal(await browser.evaluate("document.querySelector('[data-mw-announce=assertive]').textContent"), refusal);
  assert.equal(await browser.evaluate("document.querySelector('[data-mw-announce=polite]').textContent"), politeBefore);
  assert.equal(queue.receipt("refused-then-loaded")?.status, "pending");
  // The person's own next action frees the alert: the next page opened is said again.
  await typeField(browser, "[data-browser-address]", origin + "/again");
  await browser.evaluate("document.querySelector('[data-browser-bar]').requestSubmit()");
  await browser.waitFor("document.querySelector('[data-mw-announce=polite]').textContent.includes('Again page')", 15_000);
});

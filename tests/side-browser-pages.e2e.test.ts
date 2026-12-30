import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { BrowserHost, createBrowserSurfaceDriver } from "@molis-ai/molis-work-service-browser";
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { observeSurface, performSurface, surfaceContext } from "./fixtures/surface-target.js";
import { openSideTool } from "./fixtures/workbench-bar.js";

// Decision 138, on the real workbench: the panel goes along with the conversation in front, the pages stand side by side to choose from, and
// one line under the page says who has it and hands it over.

const chrome = sharedGoalChrome();
const PAGES: Record<string, string> = {
  "/signup": `<title>河岸放映会</title><body style="margin:0;font:16px sans-serif"><div style="height:220px;background:#152442;color:#f4ead7;padding:40px"><h1>河岸放映会</h1></div><p style="padding:20px">选一场 <button id="go">报名</button></p>`,
  "/hotel": `<title>河边住处</title><body style="margin:0;background:#33543f;color:#fff"><h1 style="padding:30px">柳岸小馆</h1>`,
  "/gate": `<title>东门</title><body style="margin:0;background:#cfdcc6"><h1 style="padding:30px">东门 6:00 – 21:00</h1>`,
};

test("the side panel's browser follows the conversation in front, shows its pages by sight and hands them over", { timeout: 180_000 }, async t => {
  const executable = locateTestChrome(); assert.ok(executable, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "side-browser-pages-"));
  const site = createServer((request, response) => { response.setHeader("content-type", "text/html; charset=utf-8"); response.end("<!doctype html>" + (PAGES[request.url ?? ""] ?? "")); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const address = `127.0.0.1:${(site.address() as AddressInfo).port}`, origin = `http://${address}`;
  // The workbench's own server keeps its pages and its channel; the browser they run in is this test's.
  const own = new BrowserHost({ homeDirectory: home, locate: () => ({ path: executable, name: basename(executable) }) });
  t.after(async () => { await own.close(); site.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const running = await own.browser(), page = BrowserHost.prototype.page;
  const served = Promise.withResolvers<BrowserHost>();
  t.mock.method(BrowserHost.prototype, "browser", async () => running);
  t.mock.method(BrowserHost.prototype, "page", function (this: BrowserHost, ...asked: Parameters<typeof page>) { served.resolve(this); return page.apply(this, asked); });

  const ui = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!ui) return;
  assert.ok(ui.projectId);
  await ui.setViewport(1440, 900);
  await ui.navigate(() => ui.command("Page.navigate", { url: `${ui.origin}/projects/${ui.projectId}/` }, ui.sessionId));
  await ui.waitFor("document.querySelector('[data-side-tool=browser]')", 30_000);
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const { data } = await ui.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, ui.sessionId);
    await mkdir(reviewEvidenceUrl(), { recursive: true }); await writeFile(reviewEvidenceUrl(`side-browser-${name}.png`), Buffer.from(data, "base64"));
  };
  const host = await served.promise, pages = (conversation: string | null) => host.page(ui.projectId!, conversation);
  const front = (conversation: string | null) => ui.evaluate(`(() => {
    const surface = [...document.querySelectorAll('[data-tab-panes] [data-work-surface]')].find(node => node.getClientRects().length) ?? document.querySelector('[data-tab-panes]').firstElementChild;
    surface.setAttribute('data-assistant-context', JSON.stringify({ plugin_id: 'coding'${conversation ? `, conversation_id: ${JSON.stringify(conversation)}` : ""} }));
  })()`);
  const key = "document.querySelector('[data-browser-pages-open]')", bar = "document.querySelector('[data-browser-address]').dataset.url", line = "document.querySelector('[data-browser-control]')";
  const at = (path: string) => ui.waitFor(`${bar} === '${origin}${path}' && !document.querySelector('[data-browser-view]').hasAttribute('data-turning')`);

  await openSideTool(ui, "browser");
  assert.equal(await ui.evaluate(`${key}.hidden`), true, "with only the person's own page there is nothing to choose");
  await pages(null).navigate(`${origin}/gate`);
  await at("/gate");

  // A conversation's AI comes to its own page. The person is elsewhere, and theirs stays where it is.
  const coding = createBrowserSurfaceDriver(pages("c1")), helper = createBrowserSurfaceDriver(pages("c2"));
  const round = surfaceContext("c1"), other = surfaceContext("c2");
  t.after(async () => { await coding.close(); await helper.close(); });
  for (const [driver, context, path] of [[coding, round, "/signup"], [helper, other, "/hotel"]] as const) {
    await observeSurface(driver, "dom", context);
    await performSurface(driver, { what: "navigate", url: origin + path }, context);
  }
  await ui.waitFor(`!${key}.hidden && ${key}.textContent.includes('我的页面')`);
  assert.equal(await ui.evaluate(bar), `${origin}/gate`);
  await ui.waitFor("document.querySelector('[data-side-tool=browser] .side-busy-mark')");

  // They go to that conversation, and the panel goes along; at a width of the AI's own it shows the whole of it, unstretched.
  await front("c1");
  await at("/signup");
  await observeSurface(coding, "dom", round);
  await performSurface(coding, { what: "viewport", width: 1280, mobile: false }, round);
  await ui.waitFor("document.querySelector('[data-browser-view]').dataset.laidOut === 'desktop'");
  await ui.waitFor("(({ offsetWidth, offsetHeight }) => Math.abs(offsetWidth / offsetHeight - 1.6) < 0.02)(document.querySelector('[data-browser-canvas]'))");
  assert.match(String(await ui.evaluate(`${line}.textContent`)), /按电脑宽度看/u);
  await shot("desktop");
  await performSurface(coding, { what: "viewport", width: 390, mobile: true }, round);
  await ui.waitFor("(({ offsetWidth, offsetHeight }) => Math.abs(offsetWidth / offsetHeight - 390 / 844) < 0.02)(document.querySelector('[data-browser-canvas]'))");
  await ui.waitFor(`${line}.textContent.includes('按手机宽度看')`);
  await shot("phone");

  // The person takes it with a click, which the page does not hear, and gives it back.
  await pages("c1").evaluate("window.heard = 0; addEventListener('mousedown', () => { window.heard += 1; })");
  await ui.click("[data-browser-canvas]");
  await ui.waitFor(`${line}.dataset.mode === 'you' && ${line}.textContent.includes('你在用')`);
  assert.equal(await pages("c1").evaluate("window.heard"), 0);
  assert.equal(coding.waitsFor!(round), "person");
  await shot("taken");
  await ui.click("[data-browser-action=handback]");
  await ui.waitFor(`${line}.hidden`);
  assert.equal(coding.waitsFor!(round), null);

  // Side by side, each as it looks now.
  await ui.click("[data-browser-pages-open]");
  await ui.waitFor("document.querySelectorAll('[data-browser-page]').length === 3 && [...document.querySelectorAll('[data-browser-page] img')].every(img => img.complete && img.naturalWidth > 0)");
  assert.deepEqual(await ui.evaluate("[...document.querySelectorAll('[data-browser-page]')].map(cell => [cell.dataset.browserPage, cell.getAttribute('aria-current'), cell.querySelector('b').textContent])"),
    [["c1", "true", "没起名的对话"], ["", null, "我的页面"], ["c2", null, "没起名的对话"]]);
  await shot("pages");
  await ui.click('[data-browser-page="c2"]');
  await at("/hotel");
  assert.equal(await ui.evaluate("document.querySelector('[data-browser-pages]').hidden"), true);
  await ui.waitFor(`${line}.querySelector('[data-browser-action=page-back]')`);
  await shot("other");
  await ui.click("[data-browser-action=page-back]");
  await at("/signup");

  // On their own page AI can only look, and it says so while they are away from the conversation's.
  await ui.click("[data-browser-pages-open]");
  await ui.click('[data-browser-page=""]');
  await at("/gate");
  assert.match(String(await ui.evaluate(`${line}.textContent`)), /AI 只能看/u);
  // An address opened from anywhere in the workbench is the person's, and goes to their page.
  await front("c2"); await at("/hotel");
  await ui.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'browser', target: { url: '${origin}/signup' } }, cancelable: true }))`);
  await ui.waitFor(`${key}.textContent.includes('我的页面')`);
  await at("/signup");
  assert.match(pages("c2").snapshot().url, /\/hotel$/u);

  // The conversation is no longer in front: back to their own page.
  await front(null);
  await ui.waitFor(`${line}.hidden && ${key}.textContent.includes('我的页面')`);
});

test("the computer's panel lists who waits for it, by the names of their conversations, and lets one go first or do without", { timeout: 180_000 }, async t => {
  const ui = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!ui) return;
  await ui.setViewport(1440, 900);
  await ui.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const Native = window.WebSocket, send = window.fetch; window.asked = [];
    window.WebSocket = class extends Native { constructor(...args) { super(...args); if (String(args[0]).endsWith('/computer')) window.computerSocket = this; } };
    window.fetch = (input, init = {}) => { if (String(input.url ?? input).includes('/api/computer/control')) window.asked.push(JSON.parse(init.body)); return send(input, init); };
  })();` }, ui.sessionId);
  await ui.navigate(() => ui.command("Page.navigate", { url: `${ui.origin}/projects/${ui.projectId}/` }, ui.sessionId));
  await ui.waitFor("window.computerSocket?.readyState === 1 && document.querySelector('[data-side-tool=computer]')", 30_000);
  await openSideTool(ui, "computer");
  const state = (queue: unknown[], mode = "assistant") => ui.evaluate(`window.computerSocket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'state', state: ${JSON.stringify({
    enabled: true, helper: { state: "ready", problem: null, version: "1" }, permissions: { accessibility: true, screen_recording: true, input_monitoring: true }, presence: { locked: false, away: false, reason: null },
    control: { mode, session_id: "holder", paused_reason: null, activity: { summary: "换开场那一页的图", point: null, at: new Date().toISOString(), app: "Keynote" } }, target: { bundle_id: "k", name: "Keynote", tier: "allowed", reason: null }, allowed_apps: [], record_id: null, queue })} }) }))`);
  const rows = "[...document.querySelectorAll('[data-computer-waiting]')].map(row => row.querySelector('b').textContent)";
  await state([{ id: "w1", session_id: "s1", title: "海报导出" }, { id: "w2", session_id: "s2" }]);
  assert.deepEqual(await ui.evaluate(rows), ["海报导出", "没起名的对话"]);
  if (shouldSaveReviewScreenshots()) {
    const { data } = await ui.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, ui.sessionId);
    await writeFile(reviewEvidenceUrl("side-computer-queue.png"), Buffer.from(data, "base64"));
  }
  await ui.evaluate("document.querySelector('[data-computer-waiting=w2] [data-computer-wait=first]').focus()");
  await state([{ id: "w2", session_id: "s2", title: "周六住哪" }, { id: "w1", session_id: "s1", title: "海报导出" }]);
  assert.deepEqual(await ui.evaluate(rows), ["周六住哪", "海报导出"]);
  await ui.click("[data-computer-waiting=w1] [data-computer-wait=first]");
  await ui.click("[data-computer-waiting=w2] [data-computer-wait=skip]");
  assert.deepEqual(await ui.evaluate("window.asked"), [{ action: "first", waiting: "w1" }, { action: "skip", waiting: "w2" }]);
  // This test's rounds are not the Host's: its own answer is what the person reads.
  await ui.waitFor("document.querySelector('[data-computer-live]').textContent.includes('已经不在等电脑')");
  await state([]);
  assert.equal(await ui.evaluate("document.querySelector('[data-computer-queue]').hidden"), true);
});

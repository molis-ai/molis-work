import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import type { ChromeContext, ChromeHarness, ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

// One Chrome per E2E file is safe only if a browser context is as fresh as a new profile: cookies on 127.0.0.1 ignore the
// port, and the HTTP cache is keyed by URL, so without real isolation one test's state would change another's assertions.

const chrome = sharedGoalChrome();

/** A local site: `/set` sets a cookie, `/cookie` echoes the request's cookie, `/cached.js` may be cached for an hour and counts its requests. */
async function probeSite(t: TestContext) {
  let cachedRequests = 0;
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/cached.js") {
      cachedRequests += 1;
      response.writeHead(200, { "content-type": "text/javascript", "cache-control": "public, max-age=3600" });
      response.end("// cached probe");
    } else if (path === "/cookie") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ cookie: request.headers.cookie ?? null }));
    } else {
      response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store",
        ...(path === "/set" ? { "set-cookie": "probe=first; Path=/; Max-Age=3600" } : {}) });
      response.end("<!doctype html><title>probe</title>");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { origin: `http://127.0.0.1:${address.port}`, cachedRequests: () => cachedRequests };
}

/** Opens a page in `context` with lifecycle events on, so `load` can tell its own navigation's load from an earlier one. */
async function openPage(context: ChromeContext): Promise<ChromePage> {
  const page = await context.page();
  await page.command("Page.enable");
  await page.command("Page.setLifecycleEventsEnabled", { enabled: true });
  return page;
}

/** Navigates and waits for the load of that navigation (matched by its loader), failing after `LOAD_LIMIT_MS`. */
const LOAD_LIMIT_MS = 15_000;
async function load(harness: ChromeHarness, page: ChromePage, url: string): Promise<void> {
  const loads = new Set<string>();
  let loaderId: string | undefined, settle = () => {};
  const stop = harness.on("Page.lifecycleEvent", (event, session) => {
    if (session !== page.sessionId || event.name !== "load") return;
    loads.add(String(event.loaderId));
    if (loaderId && loads.has(loaderId)) settle();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const loaded = new Promise<void>((resolve, reject) => {
      settle = resolve;
      timer = setTimeout(() => reject(new Error(`page load timeout: ${url}`)), LOAD_LIMIT_MS);
    });
    ({ loaderId } = await page.command<{ loaderId: string }>("Page.navigate", { url }));
    if (loads.has(loaderId)) settle();
    await loaded;
  } finally { stop(); clearTimeout(timer); }
}

const fetchCached = "fetch('/cached.js').then(response => response.text()).then(() => true)";
const sentCookie = "fetch('/cookie').then(response => response.json()).then(body => body.cookie)";
const databases = "indexedDB.databases().then(list => list.map(entry => entry.name))";
const createDatabase = `new Promise((resolve, reject) => {
  const request = indexedDB.open('probe-db', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('probe');
  request.onsuccess = () => { request.result.close(); resolve(true); };
  request.onerror = () => reject(request.error);
})`;

test("GOLDEN-CTX-01 two browser contexts of one Chrome share no cookies, HTTP cache, localStorage or IndexedDB", async (t) => {
  const harness = await chrome.harness();
  if (!harness) { t.skip("Chrome is required"); return; }
  const site = await probeSite(t);
  const first = await harness.context();
  t.after(() => first.close());
  const firstPage = await openPage(first);
  await load(harness, firstPage, `${site.origin}/set`);
  await firstPage.evaluate(`localStorage.setItem('probe', 'first')`);
  await firstPage.evaluate(createDatabase);
  await firstPage.evaluate(fetchCached);
  // The first context's state is real: it sends its cookie, keeps its storage and answers the second fetch from its cache.
  assert.equal(await firstPage.evaluate(sentCookie), "probe=first");
  await load(harness, firstPage, `${site.origin}/plain`);
  await firstPage.evaluate(fetchCached);
  assert.equal(site.cachedRequests(), 1, "the first context fetched /cached.js once and then used its cache");
  assert.equal(await firstPage.evaluate(`localStorage.getItem('probe')`), "first");
  assert.ok((await firstPage.evaluate<string[]>(databases)).includes("probe-db"));

  const second = await harness.context();
  t.after(() => second.close());
  assert.notEqual(second.browserContextId, first.browserContextId);
  const secondPage = await openPage(second);
  await load(harness, secondPage, `${site.origin}/plain`);
  assert.equal(await secondPage.evaluate("document.cookie"), "");
  assert.equal(await secondPage.evaluate(sentCookie), null, "the second context sends no cookie of the first");
  assert.equal(await secondPage.evaluate(`localStorage.getItem('probe')`), null);
  assert.deepEqual(await secondPage.evaluate<string[]>(databases), []);
  await secondPage.evaluate(fetchCached);
  assert.equal(site.cachedRequests(), 2, "the second context sent its own request for what the first had cached");
  await secondPage.evaluate(`localStorage.setItem('probe', 'second')`);

  // Disposing a context closes its pages and leaves the other context's pages and state alone.
  await first.close();
  const { targetInfos } = await harness.command<{ targetInfos: { targetId: string; browserContextId?: string }[] }>("Target.getTargets");
  assert.ok(!targetInfos.some(target => target.browserContextId === first.browserContextId), "no page of the disposed context is left");
  assert.ok(targetInfos.some(target => target.targetId === secondPage.targetId));
  assert.equal(await secondPage.evaluate(`localStorage.getItem('probe')`), "second");
  await first.close(); // closing again is harmless
});

test("GOLDEN-CTX-02 a file's shared Chrome ends with its profile directory removed, and closing it again is harmless", async (t) => {
  if (!(await chrome.harness())) { t.skip("Chrome is required"); return; }
  const own = sharedGoalChrome();
  const harness = await own.harness();
  assert.ok(harness);
  assert.equal(await (await harness.context()).page().then(page => page.evaluate("1 + 1")), 2);
  const directory = own.directory;
  assert.ok(directory);
  await access(directory);
  await own.close();
  assert.equal(harness.ended, true);
  await assert.rejects(harness.command("Browser.getVersion"), /CDP connection closed/);
  await assert.rejects(access(directory), { code: "ENOENT" });
  await own.close();
  assert.throws(() => own.harness(), /already been closed/);
});

test("GOLDEN-CTX-03 a shared Chrome that went away is replaced for the next test, and its profile directory is removed", async (t) => {
  if (!(await chrome.harness())) { t.skip("Chrome is required"); return; }
  const own = sharedGoalChrome();
  t.after(() => own.close());
  const gone = await own.harness();
  assert.ok(gone);
  const goneDirectory = own.directory;
  assert.ok(goneDirectory);
  // What a crash looks like to the next test: the connection has ended.
  await gone.close();
  const next = await own.harness();
  assert.ok(next && next !== gone);
  assert.equal(await (await next.context()).page().then(page => page.evaluate("1 + 1")), 2);
  assert.notEqual(own.directory, goneDirectory);
  await assert.rejects(access(goneDirectory), { code: "ENOENT" });
  assert.equal(await own.harness(), next, "a Chrome that is still there is reused");
});

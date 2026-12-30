import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { BrowserHost, createBrowserSurfaceDriver, type BrowserPage } from "@molis-ai/molis-work-service-browser";
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { observeSurface, surfaceContext } from "./fixtures/surface-target.js";

// Decision 138: a page per conversation and one of the person's own, on one browser with one set of sign-ins; past six running, the longest
// unused is put away and opens again at its address, and nothing in use or half filled in ever is.

const LISTENER = { state: () => undefined, frame: () => undefined };
const VIEW = { width: 800, height: 600, dpr: 1 };

async function browser(t: TestContext) {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "browser-pages-"));
  const site = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (request.url === "/sign-in") response.setHeader("set-cookie", "who=me; Path=/");
    response.end(`<!doctype html><title>${request.url}</title><input id="name"><select id="kind"><option>a<option>b</select><p>cookie ${request.headers.cookie ?? "none"}</p>`);
  });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  t.after(async () => { await host.close(); site.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const loaded = async (page: BrowserPage, path: string) => {
    for (let waited = 0; waited < 200; waited++) {
      if (page.running && await page.evaluate("document.readyState + location.pathname").catch(() => "") === `complete${path}`) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail(`${path} did not load`);
  };
  /** Opened and left: nobody looks at it afterwards. */
  const visit = async (conversation: string | null, path: string, meanwhile?: (page: BrowserPage) => Promise<unknown>) => {
    const page = host.page("p", conversation), leave = page.attach(LISTENER, VIEW);
    await page.navigate(`${origin}${path}`); await loaded(page, path);
    await meanwhile?.(page);
    leave();
    return page;
  };
  return { host, origin, visit, loaded };
}

test("each conversation has its own page, the person has one, and a sign-in in one is there in all", { timeout: 90_000 }, async t => {
  const { host, visit } = await browser(t);
  const mine = await visit(null, "/sign-in"), first = await visit("c1", "/one"), second = await visit("c2", "/two");
  assert.equal(new Set([mine, first, second, host.page("p", "c1"), host.page("other", "c1")]).size, 4);
  assert.match(String(await first.evaluate("document.body.innerText")), /who=me/u);
  assert.match(String(await mine.evaluate("location.pathname")), /sign-in/u, "another conversation's page did not move it");
  assert.deepEqual(host.pagesOf("p").map(page => page.conversation), ["c2", "c1", null], "the last used first");
  assert.deepEqual(host.pagesOf("other"), [], "a page nobody opened is not listed");
});

test("past six running pages the longest unused is put away and opens again at its address, for the person and for its AI", { timeout: 120_000 }, async t => {
  const { host, visit, loaded } = await browser(t);
  const pages = [];
  for (const name of ["a", "b", "c", "d", "e", "f"]) pages.push(await visit(name, `/${name}`));
  await host.makeRoom();
  assert.equal(pages.every(page => page.running), true);
  await visit("g", "/g"); await visit("h", "/h"); await host.makeRoom();
  assert.deepEqual(pages.map(page => page.running), [false, false, true, true, true, true]);
  assert.equal(host.pagesOf("p").length, 8, "one put away is still listed");
  assert.match(pages[0]!.snapshot().url, /\/a$/u);

  const leave = pages[0]!.attach(LISTENER, VIEW);
  await loaded(pages[0]!, "/a"); leave();
  const driver = createBrowserSurfaceDriver(pages[1]!), round = surfaceContext("round"); t.after(() => driver.close());
  await observeSurface(driver, "dom", round); await loaded(pages[1]!, "/b");
  assert.match(new TextDecoder().decode(await observeSurface(driver, "dom", round)), /\/b/u);

  // The person blocked the site while the page was away: its AI may not bring it back.
  await host.makeRoom();
  const away = pages.find(page => !page.running)!, blocked = createBrowserSurfaceDriver(away, origin => away.snapshot().url.startsWith(origin)); t.after(() => blocked.close());
  await assert.rejects(observeSurface(blocked, "dom", surfaceContext("other")), { text_key: "workbench.browser.error.site-blocked" });
  assert.equal(away.running, false);
});

test("a page in a round, looked at, or half filled in is never put away: there are more than six instead", { timeout: 120_000 }, async t => {
  const { host, visit } = await browser(t);
  const typed = await visit("typed", "/typed", async page => {
    await page.evaluate("document.getElementById('name').focus()");
    await page.input({ type: "text", text: "半句话" });
    // As a page that keeps its own state does: what was typed becomes the field's starting value.
    await page.evaluate("document.getElementById('name').defaultValue = document.getElementById('name').value");
  });
  const chosen = await visit("chosen", "/chosen", page => page.evaluate("document.getElementById('kind').selectedIndex = 1"));
  const held = await visit("held", "/held"), looked = await visit("looked", "/looked");
  const driver = createBrowserSurfaceDriver(held), round = surfaceContext("round"); t.after(() => driver.close());
  await observeSurface(driver, "dom", round);
  t.after(looked.attach(LISTENER, VIEW));
  const idle = await visit("idle", "/idle");
  for (const name of ["x", "y", "z"]) await visit(name, `/${name}`);
  await host.makeRoom();
  assert.deepEqual([typed, chosen, held, looked].map(page => page.running), [true, true, true, true]);
  assert.equal(idle.running, false);
  assert.equal(await held.putAway(), false);
  await driver.release!(round);
  assert.equal(await held.putAway(), true, "let go of, it may go");
  assert.equal(await typed.putAway(), false);
  await typed.evaluate("document.getElementById('name').value = ''; document.getElementById('name').defaultValue = ''");
  assert.equal(await typed.putAway(), true, "sent and empty again, it may go");
});

test("the project's pages are told as they change, each with a look at it that outlives its being put away", { timeout: 120_000 }, async t => {
  const { host, visit } = await browser(t);
  let told = 0;
  t.after(host.onPagesChanged("p", () => { told += 1; }));
  host.onPagesChanged("other", () => assert.fail("another project's pages did not change"));
  assert.equal(await host.page("p", "blank").glance(), null, "nothing has been opened in it");
  const page = await visit("c1", "/one"), look = await page.glance();
  assert.ok(told > 0);
  assert.deepEqual([...look!.subarray(0, 3)], [0xff, 0xd8, 0xff], "a JPEG");
  assert.equal(await page.putAway(), true);
  assert.deepEqual([page.away, page.running, (await page.glance())?.length! > 0], [true, false, true]);
  const kept = await visit("c2", "/two", one => one.evaluate("document.querySelector('#name').value = 'x'"));
  assert.deepEqual([await kept.putAway(), kept.halfFilled], [false, true]);
  await kept.evaluate("document.querySelector('#name').value = ''");
  assert.deepEqual([await kept.putAway(), kept.halfFilled], [true, false]);
});

test("whoever comes to a page that is already shown somewhere sees it at once, without waiting for it to change", { timeout: 60_000 }, async t => {
  const { host, visit } = await browser(t);
  const page = await visit("c1", "/one"), first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  t.after(page.attach({ state: () => undefined, frame: () => first.resolve() }, VIEW)); await first.promise;
  await new Promise(resolve => setTimeout(resolve, 300));
  const leave = page.attach({ state: () => undefined, frame: () => second.resolve() }, VIEW); t.after(leave);
  await second.promise;
  assert.equal(host.pagesOf("p").length, 1);
});

test("a round that waits for the person's page is named on it, and they can let it in at once", { timeout: 60_000 }, async t => {
  const { visit } = await browser(t);
  const page = await visit("c1", "/one"), driver = createBrowserSurfaceDriver(page), round = { ...surfaceContext("round"), plugin_id: "coding" };
  t.after(() => driver.close());
  page.personActs();
  assert.equal(driver.waitsFor!(round), "pause");
  assert.equal(page.snapshot().awaited_by, null, "asking is not waiting");
  const off = driver.onWaitChanged!(() => undefined, round);
  assert.deepEqual(page.snapshot().awaited_by, { plugin_id: "coding" });
  page.handBack();
  assert.equal(driver.waitsFor!(round), null, "the person let it in before the pause was over");
  off();
  assert.equal(page.snapshot().awaited_by, null);
  page.personActs(); page.handBack();
  assert.equal(driver.waitsFor!(round), "pause", "with nobody waiting there is nobody to let in");
});

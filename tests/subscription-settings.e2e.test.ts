import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText, pageTextScript, pluginIdOf } from "./fixtures/page-text.js";
import { shippedRegistration } from "./fixtures/shipped-registrations.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { browserBundle, browserExport } from "./fixtures/workbench-browser-module.js";

const subject = { ownerId: "alice", ownerKind: "USER", spaceId: "space-a" };
const billing = { product: "WORK", ownerId: subject.ownerId, ownerKind: subject.ownerKind };
const rights = { syncEnabled: false, storageLimitBytes: "1073741824", historyRetentionDays: "30", seatLimit: null };
const plan = {
  ...billing, planId: "pro", planVersion: 1, tierRank: 2, name: "Pro annual", currency: "CNY", monthlyPriceMinor: "800",
  yearlyPriceMinor: "8000", monthlyCredits: "5000000000", entitlements: rights,
};
const period = {
  ...plan, planName: "Alice active", interval: "MONTH", startsAt: Date.now() - 86_400_000, endsAt: Date.now() + 29 * 86_400_000,
};
const subscription = { ...billing, currentPeriod: period, futurePeriod: null };
const balance = {
  ...billing, reserved: "0", currentCreditPeriod: { startsAt: period.startsAt, expiresAt: period.endsAt },
  available: "4961036850", granted: "5000000000",
};
const order = {
  ...billing, id: "order-1", planId: plan.planId, planVersion: 1, interval: "YEAR", status: "PAID",
  currency: "CNY", amountMinor: "8000", createdAt: period.startsAt,
};
const ok = (data: unknown, owner = subject) => ({ ...owner, data });
const batch = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor });
const row = (id: string) => ({
  id, kind: "GRANT", occurredAt: Date.UTC(2026, 4, 10), deltaAvailable: "100000000", deltaConsumed: "0", deltaReserved: "0",
});
function call(id: string, holdId: string, taskType: string, month: number) {
  const startedAt = Date.UTC(2026, month - 1, 10);
  const amounts = { startedAt, reserved: "0", amount: "100", settled: "100", released: "0", expired: "0" };
  return { ...row(id), holdId, usage: {
    ...amounts, service: "work", taskType, taskId: id, taskDetail: id, updatedAt: startedAt,
    model: "example", totals: { ...amounts, count: 1 },
  } };
}

const first = ["subscriptions", "credits/balance", "catalog/plans", "credits/ledger"];
const fresh = (tab = "credits/ledger") => [...first.slice(0, 3), tab].map(path => path + "?fresh=1");

// Transport promises stay under test control. Each reply crosses a browser task boundary
// so both the response and its dependent microtasks have finished before an assertion.
async function open(t: TestContext, browser: ChromeHarness, origin: string, locale?: "zh" | "en" | "ja") {
  const context = await browser.context();
  t.after(() => context.close());
  const page = await context.page();
  await page.viewport(600, 720);
  await page.command("Page.navigate", { url: origin });
  await page.wait("location.hostname === '127.0.0.1' && document.readyState === 'complete'");
  const evaluate = <T = unknown>(code: string) => page.evaluate<T>(code);
  await evaluate(`(() => {
    ${pageTextScript(locale ?? "zh")}
    const mount = ${browserExport("settings/subscription/entry", "mount")};
    const stage = document.querySelector("main"), root = document.querySelector("section");
    const calls = [], get = selector => root.querySelector(selector);
    let now = Date.now();
    Date.now = () => now;
    Object.assign(globalThis, {
      stage, root, get, calls, bind: () => mount(root), advance: ms => now += ms,
      frame: () => new Promise(resolve => requestAnimationFrame(() => resolve(true))),
      molisWorkAccountTransition: {
        page(node, flush, dispose, resume) {
          globalThis.revoke = dispose;
          return () => { globalThis.revoke = undefined; };
        }
      },
      lifecycleCalls: [], lifecycle: { usedBytes: 0 },
      molisWorkRequest(path, options) {
        if (path.startsWith("/api/sync/subscription/lifecycle") && !globalThis.delayLifecycle) {
          lifecycleCalls.push({ path, ...options });
          return Promise.resolve(options.method === "POST" ? { acknowledged: true } : globalThis.lifecycle);
        }
        if (path === "/api/settings/plugin-context") {
          if (${Boolean(locale)}) return new Promise((resolve, reject) => Object.assign(globalThis, { resolveLabels: resolve, rejectLabels: reject }));
          return Promise.resolve({ plugins: [] });
        }
        return new Promise(resolve => calls.push({ path: path.replace("/api/settings/subscription/", ""), ...options, resolve }));
      }
    });
    bind(); bind();
  })()`);
  const reply = (index: number, result: unknown) => evaluate(`calls[${index}].resolve(${JSON.stringify(result)})`);
  const paths = (start = 0) => evaluate<string[]>(`calls.slice(${start}).map(c => c.path)`);
  const click = (selector: string) => evaluate(`get(${JSON.stringify(selector)}).click()`);
  const action = (name: string) => click(`[data-do="${name}"]`);
  const change = (filter: string, value: string) => evaluate(`(() => {
    const select = get('[data-filter="${filter}"]');
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event("change", {bubbles: true}));
  })()`);
  const ids = () => evaluate<string[]>("[...root.querySelectorAll('details')].map(node => node.dataset.id)");
  const leave = () => evaluate("root.remove()");
  const back = (elapsed = 0) => evaluate(`advance(${elapsed}); stage.append(root); bind(); bind(); frame()`);
  const complete = async (i = 0, items: unknown[] = []) => {
    for (const data of [subscription, balance, batch([plan]), batch(items)]) await reply(i++, ok(data));
  };
  assert.deepEqual(await paths(), first);
  assert.equal(await evaluate("calls.every(c => c.method === 'GET' && c.control === true) && get('.sub-shell').checkVisibility() && !!get('.sub-empty')"), true);
  return { page, evaluate, reply, paths, click, action, change, ids, leave, back, complete };
}

test("subscription settings with independently delayed Billing replies", { timeout: 120_000 }, async t => {
  const site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><meta name="molis-work-page-session" content="page.one">
      <main data-settings-stage-body style="height:220px;overflow:auto"><section data-subscription-settings></section></main>`);
  });
  t.after(() => { site.closeAllConnections(); site.close(); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const address = site.address();
  assert.ok(address && typeof address === "object");
  const browser = await ChromeHarness.start("subscription", { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const start = (child: TestContext) => open(child, browser, "http://127.0.0.1:" + address.port);

  for (const locale of ["zh", "en", "ja"] as const) {
    const text = pageText(locale);
    const dictionary = pageText(locale, "pages", "ppt");
    const plugins = ["pages", "ppt"].map(prefix => {
      const plugin_uuid = pluginIdOf(prefix);
      const { name_text, sync } = shippedRegistration(plugin_uuid).manifest;
      assert.ok(name_text && "key" in name_text);
      const history_preview = sync?.collections.find(row => row.history_preview)?.history_preview;
      assert.equal(history_preview, prefix === "pages" ? "document" : "slides");
      return { plugin_uuid, title: dictionary(name_text.key), history_preview };
    });
    const names = plugins.map(plugin => plugin.title);
    const expected = (days: string) => text("workbench.subscription.retention", { plugin: listArg(names), days });
    const catalog = ["30", "90"].map((days, index) => ({
      ...plan, planId: index ? "second" : plan.planId, tierRank: plan.tierRank + index,
      entitlements: { ...rights, syncEnabled: true, historyRetentionDays: days },
    }));
    for (const currentPeriod of [null, period, { ...period, entitlements: { ...rights, syncEnabled: true, historyRetentionDays: "47" } }]) {
      const state = !currentPeriod ? "first purchase" : currentPeriod.entitlements.syncEnabled ? "active" : "sync off";
      await t.test(`history cards ${locale} ${state} resolve labels after opening`, async child => {
        const { evaluate, reply, action } = await open(child, browser, "http://127.0.0.1:" + address.port, locale);
        await reply(0, ok({ ...subscription, currentPeriod }));
        await reply(1, ok(balance));
        await reply(2, ok(batch(catalog)));
        await reply(3, ok(batch([])));
        await action("plans");
        await action("YEAR");
        await action("select-1");
        const cards = () => evaluate<string[]>("[...root.querySelectorAll('[data-choice] article')].map(card => card.textContent)");
        assert.ok((await cards())[0]!.includes(text("workbench.subscription.history-scope", { days: "30" })));
        await evaluate(`globalThis.resolveLabels?.(${JSON.stringify({ plugins: [...plugins].reverse() })})`);
        const rendered = await cards();
        for (const [index, days] of ["30", "90"].entries()) {
          assert.ok(rendered[index]!.includes(expected(days)), rendered[index]);
          for (const name of names) assert.equal(rendered[index]!.split(name).length, 2);
        }
        assert.equal(await evaluate("!!get('dialog[open]') && get('[data-do=YEAR]').getAttribute('aria-pressed') === 'true'"), true);
        const cloud = await evaluate<string>("get('[data-cloud]').textContent");
        if (state === "active") assert.ok(cloud.includes(expected("47")));
        else assert.ok(cloud.includes(text("workbench.subscription.off")) && !names.some(name => cloud.includes(name)));
        await action("cancel");
        await evaluate("frame()");
        await action("MONTH");
        assert.ok((await cards())[1]!.includes(expected("90")));
        await action("back");
        if (currentPeriod) {
          await action("renew");
          assert.deepEqual((await cards()).map(card => card.includes(expected("30"))), [true]);
        }
      });
    }
    for (const failure of ["missing", "offline"]) {
      await t.test(`history cards ${locale} keep safe scope when labels are ${failure}`, async child => {
        const { evaluate, reply, action } = await open(child, browser, "http://127.0.0.1:" + address.port, locale);
        await reply(0, ok({ ...subscription, currentPeriod: null }));
        await reply(2, ok(batch(catalog)));
        await action("plans");
        await evaluate(failure === "missing" ? `resolveLabels({ plugins: ${JSON.stringify(plugins.slice(1))} })` : "rejectLabels(new Error('offline'))");
        const card = await evaluate<string>("get('[data-choice] article').textContent");
        assert.ok(card.includes(text("workbench.subscription.history-scope", { days: "30" })));
        assert.ok(!names.some(name => card.includes(name)));
      });
    }
  }

  await t.test("the foreground shell shows the current expiry once without opening plans", async child => {
    const { page, evaluate } = await start(child);
    await page.viewport(390, 720);
    await evaluate(`(() => {
      document.body.insertAdjacentHTML("beforeend", '<span data-sync-indicator><span data-sync-indicator-label></span></span>');
      globalThis.lifecycle = { notice:"expired", noticeId:"notice-2", expiresAt:Date.UTC(2027,0,1), cleanupAt:Date.UTC(2027,3,1) };
      globalThis.molisWorkSubscribeShellEvents = callbacks => { globalThis.events = callbacks; return {close(){}}; };
      const prev = globalThis.molisWorkRequest;
      globalThis.molisWorkRequest = (path,options) => path === "/api/sync?view=indicator"
        ? Promise.resolve({ available:true, spaceId:"space-a", progress:{} }) : prev(path,options);
      Object.defineProperty(document, "hidden", {value:true, configurable:true});
      ${browserBundle("browser/settings/sync/indicator")};
    })()`);
    assert.equal(await evaluate("lifecycleCalls.length"), 0);
    await evaluate("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))");
    await page.wait("lifecycleCalls.some(c => c.method === 'POST')");
    assert.deepEqual(await evaluate("lifecycleCalls[1].body"), { spaceId:"space-a", noticeId:"notice-2" });
    assert.equal(await evaluate("document.querySelector('[data-subscription-reminder]').innerText.split('2027').length"), 3);
    await evaluate("events.frame({kind:'platform', topic:'sync'}); frame()");
    assert.equal(await evaluate("lifecycleCalls.length"), 2);
    await evaluate("revoke()");
    assert.equal(await evaluate("!!document.querySelector('[data-subscription-reminder]')"), false);
  });

  await t.test("repurchase discloses capacity and revalidates usage before submitting", async child => {
    const { page, evaluate, reply, action } = await start(child);
    await page.viewport(390, 720);
    const offer = { ...plan, entitlements: { ...rights, syncEnabled: true, storageLimitBytes: "5368709120" } };
    const expired = ok({ ...subscription, currentPeriod: null });
    await evaluate("globalThis.lifecycle = {usedBytes:12884901888, notice:'cleanup', noticeId:'notice-1', expiresAt:Date.UTC(2027,0,1), cleanupAt:Date.UTC(2027, 3, 1)}");
    await reply(0, expired);
    await reply(1, ok(balance));
    await reply(2, ok(batch([offer])));
    await reply(3, ok(batch([])));
    await page.wait("lifecycleCalls.some(c => c.method === 'POST')");
    assert.deepEqual(await evaluate("lifecycleCalls.find(c => c.method === 'POST').body"), {spaceId:"space-a",noticeId:"notice-1"});
    await action("plans");
    await action("select-0");
    const details = await evaluate<string>("get('dialog').textContent");
    assert.equal(await evaluate("get('dialog').scrollWidth <= get('dialog').clientWidth"), true);
    assert.ok(details.includes("12 GiB") && details.includes("5 GiB"));
    assert.ok(details.includes(pageText("zh")("workbench.subscription.cloud-deletion")));
    assert.ok(details.includes(pageText("zh")("workbench.subscription.capacity-full")));
    await evaluate("globalThis.lifecycle = {usedBytes: 1}");
    await action("submit");
    await reply(4, expired);
    await reply(5, ok(balance));
    await reply(6, ok(batch([offer])));
    assert.equal(await evaluate("!get('dialog') && calls.every(c => c.method === 'GET')"), true);
  });

  await t.test("unknown cloud usage does not count as zero on repurchase", async child => {
    const { evaluate, reply, action } = await start(child);
    await evaluate("globalThis.lifecycle = {usedBytes: null}");
    await reply(0, ok({ ...subscription, currentPeriod: null }));
    await reply(1, ok(balance));
    await reply(2, ok(batch([{ ...plan, entitlements: { ...rights, syncEnabled: true } }])));
    await action("plans");
    await action("select-0");
    assert.equal(await evaluate("get('[data-do=submit]').disabled"), true);
    assert.ok((await evaluate<string>("get('dialog').textContent")).includes(pageText("zh")("workbench.subscription.capacity-review")));
  });

  await t.test("the first folded batch waits only for its owner, counts towards five and survives a late catalog", async child => {
    const { evaluate, reply, paths, click, change, ids } = await start(child);
    await evaluate("globalThis.delayLifecycle = true");
    await reply(3, ok(batch([call("A", "h1", "CHAT", 5), call("duplicate", "h1", "CHAT", 5)], "2")));
    assert.deepEqual(await ids(), []);
    await reply(0, ok({ ...subscription, currentPeriod: { ...period, entitlements: { ...rights, syncEnabled: true } } }));
    assert.deepEqual(await ids(), ["A"]);
    assert.deepEqual(await paths(4), ["/api/sync/subscription/lifecycle?spaceId=space-a", "credits/ledger?cursor=2"]);
    assert.equal(await evaluate("calls[4].headers['x-molis-sync-space']"), "space-a");
    assert.equal(await evaluate("!!get('.sub-pager-loading') && get('[data-do=plans]').disabled"), true);
    await reply(1, ok(balance));
    assert.equal(await evaluate("get('[data-balance] strong').textContent"), "49.61");
    await reply(4, { usedBytes: 1048576 });
    assert.equal(await evaluate("get('[data-cloud]').textContent.includes('1 MiB')"), true);
    for (let i = 2; i <= 5; i++) {
      await reply(i + 3, ok(batch([call(String(i), "h" + i, "TASK", 4)], String(i + 1))));
      assert.equal((await ids()).length, i);
    }
    assert.equal(await evaluate("!!get('.sub-pager-loading')"), false);
    assert.equal((await paths()).length, 9);
    await click("summary");
    await evaluate("globalThis.firstRow = get('details'); get('[data-filter=month]').focus()");
    await reply(2, ok(batch([plan])));
    assert.equal(await evaluate("firstRow === get('details') && firstRow.open && document.activeElement === get('[data-filter=month]')"), true);
    assert.equal((await paths()).length, 9);
    await change("page-size", "5");
    await click("[data-pagination=next]");
    await reply(9, { error: "offline" });
    assert.equal((await ids()).length, 5);
    await click("[data-do=page-retry]");
    assert.deepEqual(await paths(9), ["credits/ledger?cursor=6", "credits/ledger?cursor=6"]);
    await reply(10, ok(batch([call("B", "h6", "CHAT", 5)], "end")));
    assert.deepEqual(await ids(), ["B"]);
    await reply(11, ok(batch([], "ignored")));
    assert.equal((await paths()).length, 12);
    await click("[data-pagination=prev]");
    await change("month", "2026-05");
    assert.deepEqual(await ids(), ["A", "B"]);
    await click("[data-type=TASK]");
    assert.deepEqual(await ids(), []);
    assert.equal(await evaluate("get('.sub-empty').textContent === t.text('workbench.subscription.empty')"), true);
    await change("month", "");
    assert.deepEqual(await ids(), ["2", "3", "4", "5"]);
  });

  await t.test("the local tabs work before subscription, and old list replies cannot replace orders", async child => {
    const { reply, paths, action, ids, evaluate } = await start(child);
    await action("orders");
    await action("ledger");
    await action("orders");
    assert.deepEqual(await paths(4), ["orders", "credits/ledger", "orders"]);
    await reply(0, ok(subscription));
    await reply(6, ok(batch([order])));
    await reply(3, ok(batch([row("old")])));
    await reply(4, ok(batch([])));
    await reply(5, ok(batch([row("late")])));
    await reply(1, { error: "offline" });
    assert.deepEqual(await ids(), ["order-1"]);
    assert.equal(await evaluate("get('[data-order-plan]').textContent"), "pro");
    assert.equal(await evaluate("!!get('[data-balance] [data-do=refresh]') && !get('[data-balance] strong')"), true);
    await reply(2, ok(batch([plan])));
    assert.equal(await evaluate("get('[data-order-plan]').textContent"), plan.name);
    assert.equal((await paths()).length, 7);
  });

  await t.test("discard staged results on login failure and bound recovery across spaces and accounts", async child => {
    const { reply, paths, action, ids, evaluate } = await start(child);
    await reply(3, ok(batch([row("secret")])));
    await reply(1, ok(balance));
    await reply(0, { error: "login" });
    await reply(2, ok(batch([plan])));
    assert.equal(await evaluate("get('[data-unified-account-link]')?.checkVisibility()"), true);
    assert.equal(await evaluate("get('[role=alert]').textContent === t.text('workbench.subscription.login') && !get('.sub-hero')"), true);
    await action("refresh");
    assert.deepEqual(await paths(4), fresh());
    await reply(4, ok(subscription));
    await reply(7, ok(batch([row("foreign")]), { ...subject, spaceId: "space-b" }));
    assert.deepEqual(await paths(8), fresh());
    assert.deepEqual(await ids(), []);
    assert.equal(await evaluate("!!get('.sub-hero')"), false);
    await reply(8, ok({ ...subscription, ownerId: "bob" }));
    await reply(5, ok(balance));
    await reply(11, ok(batch([row("untrusted")])));
    assert.equal((await paths()).length, 12);
    assert.equal(await evaluate("!!get('[role=alert]') && !get('.sub-hero') && !root.textContent.includes('secret')"), true);
  });

  await t.test("resume lost reads once, keep the cursor and filters, and observe both TTLs", async child => {
    const { reply, paths, evaluate, ids, leave, back, click } = await start(child);
    await leave();
    await reply(0, ok(subscription));
    await back();
    assert.deepEqual(await paths(4), first);
    await reply(4, ok(subscription));
    await reply(5, ok(balance));
    await reply(6, ok(batch([])));
    assert.equal(await evaluate("get('.sub-notice').textContent === t.text('workbench.subscription.noplans')"), true);
    await reply(7, ok(batch([call("first", "one", "CHAT", 5)], "a b")));
    await leave();
    await reply(8, ok(batch([row("detached")])));
    await back();
    assert.deepEqual(await paths(8), ["credits/ledger?cursor=a%20b", "credits/ledger?cursor=a%20b"]);
    assert.deepEqual(await ids(), ["first"]);
    await reply(9, ok(batch([row("kept")])));
    await reply(3, ok(batch([row("too late")])));
    assert.deepEqual(await ids(), ["first", "kept"]);
    await click("[data-type=CHAT]");
    await evaluate("stage.scrollTop = 60; frame()");
    await leave();
    await back(14_999);
    assert.equal((await paths()).length, 10);
    await leave();
    await back(1);
    assert.deepEqual(await paths(10), [first[0], first[1], first[3]]);
    assert.deepEqual(await ids(), ["first"]);
    await reply(12, ok(batch([row("excluded"), call("new", "two", "CHAT", 5)])));
    await reply(10, ok(subscription));
    await reply(11, ok(balance));
    assert.deepEqual(await ids(), ["new"]);
    assert.equal(await evaluate("stage.scrollTop"), 60);
    await leave();
    await back(285_000);
    assert.deepEqual(await paths(13), first);
    await reply(13, ok(subscription));
    await reply(15, { error: "offline" });
    assert.equal(await evaluate("get('.sub-notice').textContent === t.text('workbench.subscription.nocatalog')"), true);
  });

  for (const tierRank of [1, 3]) {
    await t.test("same plan v2 changes rank from 2 to " + tierRank + " without offering renewal", async child => {
      const { reply, action, evaluate } = await start(child);
      await reply(0, ok(subscription));
      await reply(1, ok(balance));
      await reply(2, ok(batch([{ ...plan, planVersion: 2, tierRank }])));
      await reply(3, ok(batch([])));
      assert.equal(await evaluate("!get('[data-do=renew]')"), true);
      assert.equal(await evaluate("get('[data-do=plans]').disabled"), tierRank === 1);
      if (tierRank === 3) {
        await action("plans");
        await action("select-0");
        const text = await evaluate<string>("get('dialog').textContent");
        assert.ok(text.includes("全价") && text.includes("49.6103685"), text);
      }
    });
  }

  await t.test("annual upgrade uses rank despite fewer credits and rejects a changed balance before POST", async child => {
    const { reply, action, evaluate, paths } = await start(child);
    const annual = { ...period, interval: "YEAR", startsAt: Date.now() - 100 * 86_400_000, endsAt: Date.now() + 265 * 86_400_000 };
    const active = { ...subscription, currentPeriod: annual };
    const higher = { ...plan, planId: "plus", name: "Plus", tierRank: 3, monthlyCredits: "100000000" };
    const lower = { ...plan, name: "Basic", planId: "basic", tierRank: 1, monthlyCredits: "999999999999" };
    const offers = batch([higher, lower]);
    await reply(0, ok(active));
    await reply(1, ok(balance));
    await reply(2, ok(offers));
    await reply(3, ok(batch([])));
    assert.equal(await evaluate("get('[data-do=plans]').textContent"), "升级套餐");
    await action("plans");
    assert.equal(await evaluate("get('.sub-options').textContent.includes('Basic')"), false);
    await action("select-0");
    const text = await evaluate<string>("get('dialog').textContent");
    for (const part of ["¥80", "全价", "一年", "每月完整额度", "1 积分", "个月", "天", "49.6103685"]) {
      assert.ok(text.includes(part), text);
    }
    await action("submit");
    assert.deepEqual(await paths(4), fresh().slice(0, 3));
    await reply(4, ok(active));
    await reply(5, ok({ ...balance, available: "4961036849" }));
    await reply(6, ok(offers));
    assert.deepEqual(await paths(7), fresh());
    assert.equal(await evaluate("!get('dialog') && calls.every(c => c.method === 'GET')"), true);
    await reply(7, ok({ ...active, futurePeriod: period }));
    await reply(8, ok(balance));
    await reply(9, ok(offers));
    await reply(10, ok(batch([])));
    assert.equal(await evaluate("!get('[data-do=renew]') && !get('[data-do=plans]') && root.textContent.includes('退款')"), true);
  });

  await t.test("renewal uses the on-sale version and a new future period cancels the quote", async child => {
    const { reply, action, evaluate, paths } = await start(child);
    const revised = { ...plan, planVersion: 2, name: "Pro v2" };
    await reply(0, ok(subscription));
    await reply(1, ok(balance));
    await reply(2, ok(batch([revised])));
    await reply(3, ok(batch([])));
    await action("renew");
    await action("YEAR");
    await action("select-0");
    const text = await evaluate<string>("get('dialog').textContent");
    assert.match(text, /Pro v2/u);
    assert.match(text, /本期结束/u);
    await action("submit");
    await reply(4, ok({ ...subscription, futurePeriod: period }));
    await reply(5, ok(balance));
    await reply(6, ok(batch([revised])));
    assert.deepEqual(await paths(7), fresh());
    assert.equal(await evaluate("calls.every(c => c.method === 'GET') && !get('dialog')"), true);
  });

  for (const outcome of ["rejected", "PENDING_PAYMENT", "EXPIRED"] as const) {
    await t.test(outcome + " keeps the current subscription until Billing reports a change", async child => {
      const { action, evaluate, reply, paths } = await start(child);
      const plus = { ...plan, planId: "plus", name: "Plus", tierRank: 3 };
      const data = [subscription, balance, batch([plus])];
      for (const [i, value] of [...data, batch([])].entries()) await reply(i, ok(value));
      await action("plans");
      await action("select-0");
      await action("submit");
      for (const [i, value] of data.entries()) await reply(4 + i, ok(value));
      assert.deepEqual(await paths(7), ["orders"]);
      const pending = { ...order, planId: plus.planId, status: outcome, servicePeriod: null, paidAt: null };
      await reply(7, outcome === "rejected" ? { error: outcome } : ok(pending));
      assert.deepEqual(await paths(8), fresh("orders"));
      assert.equal(await evaluate("get('.sub-hero h2').textContent"), period.planName);
      for (const [i, value] of [...data, batch(outcome === "rejected" ? [] : [pending])].entries()) await reply(8 + i, ok(value));
      assert.equal(await evaluate("get('.sub-hero h2').textContent"), period.planName);
      assert.equal(await evaluate("calls.filter(c => c.method === 'POST').length"), 1);
    });
  }

  await t.test("a catalog revision invalidates the quote and an expired service needs a refreshed subscription", async child => {
    const { action, evaluate, reply, paths, complete } = await start(child);
    await complete();
    await action("renew");
    await action("select-0");
    await action("submit");
    await reply(4, ok(subscription));
    await reply(5, ok(balance));
    await reply(6, ok(batch([{ ...plan, planVersion: 2, monthlyPriceMinor: "900" }])));
    assert.deepEqual(await paths(7), fresh());
    await complete(7);
    await action("renew");
    await action("select-0");
    await evaluate("advance(31 * 86400000)");
    await action("submit");
    await reply(11, ok({ ...subscription, currentPeriod: null }));
    await reply(12, ok({ ...balance, available: "0", currentCreditPeriod: null }));
    await reply(13, ok(batch([plan])));
    assert.deepEqual(await paths(14), fresh());
    assert.equal(await evaluate("!get('dialog') && calls.every(c => c.method === 'GET')"), true);
    await reply(14, ok({ ...subscription, currentPeriod: null }));
    await reply(15, ok({ ...balance, available: "0", currentCreditPeriod: null }));
    await reply(16, ok(batch([{ ...plan, planId: "basic", tierRank: 1, name: "Basic", entitlements: { ...rights, syncEnabled: true } }])));
    await reply(17, ok(batch([])));
    await action("plans");
    assert.equal(await evaluate("get('.sub-options').textContent.includes('Basic')"), true);
    await action("select-0");
    assert.equal(await evaluate("get('dialog').textContent.includes(t.text('workbench.subscription.limits'))"), true);
  });

  await t.test("a stale confirmation stays open, a lost receipt keeps its key and success forces four fresh reads", async child => {
    const { complete, evaluate, paths, action, leave, back, reply } = await start(child);
    await complete();
    await action("plans");
    await action("YEAR");
    await action("select-0");
    await evaluate("globalThis.original = get('dialog'); get('[data-do=submit]').focus()");
    await leave();
    await back(300_000);
    assert.deepEqual(await paths(4), first);
    await action("submit");
    assert.deepEqual(await paths(4), first);
    await complete(4);
    assert.equal(await evaluate("original === get('dialog:modal') && get('[data-do=YEAR]').ariaPressed === 'true' && document.activeElement === get('[data-do=submit]')"), true);
    await evaluate("const submitButton = get('[data-do=submit]'); submitButton.click(); submitButton.click(); bind()");
    const checkQuote = async (index: number) => {
      assert.deepEqual(await paths(index), fresh().slice(0, 3));
      await reply(index, ok(subscription));
      await reply(index + 1, ok(balance));
      await reply(index + 2, ok(batch([plan])));
    };
    await checkQuote(8);
    const intent = await evaluate<{ key: string; ownerId: string; interval: string; planId: string }>("calls[11].body");
    assert.equal(intent.key.length, 36);
    assert.deepEqual(intent, { ownerId: "alice", interval: "YEAR", planId: "pro", key: intent.key });
    await leave();
    await reply(11, { error: "offline" });
    await back();
    assert.equal(await evaluate("get('.sub-notice').textContent === t.text('workbench.subscription.uncertain')"), true);
    assert.deepEqual(await paths(12), ["subscriptions", "credits/balance", "orders"]);
    await reply(12, ok(subscription));
    await reply(13, ok(balance));
    await reply(14, ok(batch([])));
    await action("plans");
    await action("YEAR");
    await action("select-0");
    await action("submit");
    await checkQuote(15);
    assert.deepEqual(await evaluate("calls[18].body"), intent);
    await leave();
    await back();
    await reply(18, ok(order));
    assert.deepEqual(await paths(19), fresh("orders"));
    await complete(19, [order]);
    await leave();
    await back();
    assert.equal((await paths()).length, 23);
    assert.equal(await evaluate("calls.filter(c => c.method === 'POST').length"), 2);
  });

  await t.test("the plan, the balance and the records stay when they cannot be read again, until the sign-in is gone", async child => {
    const { complete, evaluate, reply, paths, action, ids, click } = await start(child);
    await complete(0, [row("kept")]);
    const shown = () => evaluate("[!!get('.sub-hero'), get('[data-balance] strong')?.textContent, !!get('[data-unread]'), get('[data-do=plans]').disabled]");
    assert.deepEqual(await shown(), [true, "49.61", false, false]);
    await action("refresh");
    for (let i = 4; i < 8; i++) await reply(i, { error: "offline" });
    assert.deepEqual(await shown(), [true, "49.61", true, true], "nothing can be ordered from what was not confirmed");
    assert.deepEqual(await ids(), ["kept"]);
    await click("[data-unread] [data-do=refresh]");
    assert.deepEqual(await paths(8), fresh());
    await complete(8, [row("kept")]);
    assert.deepEqual(await shown(), [true, "49.61", false, false]);
    await action("refresh");
    await reply(12, { error: "login" });
    assert.equal(await evaluate("!get('.sub-hero') && !get('details') && !!get('[data-unified-account-link]')"), true);
  });

  await t.test("refresh, tab changes and a new account invalidate the right requests", async child => {
    const { complete, evaluate, reply, paths, action, ids } = await start(child);
    await complete(0, [row("alice")]);
    await action("refresh");
    assert.deepEqual(await paths(4), fresh());
    await action("orders");
    await reply(8, ok(batch([order])));
    await reply(4, ok(subscription));
    await reply(7, ok(batch([row("old tab")])));
    await reply(5, ok({ ...balance, available: "1100000000" }));
    await reply(6, ok(batch([{ ...plan, name: "Updated" }])));
    assert.deepEqual(await ids(), ["order-1"]);
    assert.equal(await evaluate("get('[data-balance] strong').textContent"), "11");
    assert.equal(await evaluate("get('[data-order-plan]').textContent"), "Updated");
    await action("plans");
    await action("YEAR");
    await action("select-0");
    await evaluate("document.querySelector('meta').content = 'page.two'; bind()");
    assert.equal(await evaluate("!get('dialog') && !get('.sub-hero') && !get('details')"), true);
    assert.deepEqual(await paths(9), first);
    const team = { ownerId: "team", ownerKind: "TENANT", spaceId: "other" };
    await reply(9, ok({ ...subscription, ...team, currentPeriod: null }, team));
    await reply(11, ok(batch([plan]), team));
    assert.equal(await evaluate("!!get('.sub-readonly') && !get('[data-do=plans]')"), true);
    await evaluate("revoke()");
    await reply(12, ok(batch([row("revoked")]), team));
    assert.equal(await evaluate("root.textContent"), "");
  });

  await t.test("filters reuse the first request, and an obsolete quota cannot overwrite the new limit", async child => {
    const { reply, paths, click, evaluate, ids, action } = await start(child);
    await evaluate("globalThis.delayLifecycle = true");
    await click("[data-type=CHAT]");
    assert.deepEqual(await paths(), first);
    const currentPeriod = { ...period, entitlements: { ...rights, syncEnabled: true } };
    await reply(0, ok({ ...subscription, currentPeriod }));
    await reply(3, ok(batch([call("keep", "a", "CHAT", 5), call("other", "b", "TASK", 5)])));
    assert.deepEqual(await ids(), ["keep"]);
    await action("refresh");
    assert.deepEqual(await paths(5), fresh());
    await reply(5, ok({ ...subscription, currentPeriod }));
    await reply(4, { usedBytes: 1048576 });
    await reply(9, { error: "offline" });
    assert.equal(await evaluate("get('[data-cloud] strong').textContent"), "1 GiB");
    assert.equal(await evaluate("get('[data-type=CHAT]').ariaPressed"), "true");
  });

  await t.test("a local space has no quota and cannot accept a remote balance", async child => {
    const { reply, paths, evaluate } = await start(child);
    const local = { ownerKind: subject.ownerKind, ownerId: subject.ownerId };
    const currentPeriod = { ...period, entitlements: { ...rights, syncEnabled: true } };
    await reply(0, { ...local, data: { ...subscription, currentPeriod, futurePeriod: period } });
    await reply(2, { ...local, data: batch([plan]) });
    assert.equal(await evaluate("!!get('.sub-hero-next') && !get('[data-do=plans]')"), true);
    assert.equal((await paths()).length, 4);
    await reply(1, ok(balance));
    assert.deepEqual(await paths(4), first);
    assert.equal(await evaluate("!!get('[data-balance]')"), false);
  });

  await t.test("shows loaded-pages empty copy when filtered results are empty with more cursor pages, and picks async task titles", async child => {
    const { reply, click, evaluate, ids } = await start(child);
    const startedAt = Date.UTC(2026, 4, 10);
    const amounts = { startedAt, reserved: "0", amount: "100", settled: "100", released: "0", expired: "0" };
    const asyncTitled = [
      {
        ...row("first-call"), holdId: "h-first",
        usage: {
          ...amounts, service: "work", taskType: "CHAT", taskId: "task-async", taskDetail: null,
          updatedAt: startedAt, model: "molis/deepseek-flash", totals: { ...amounts, count: 2 },
        },
      },
      {
        ...row("second-call"), holdId: "h-second",
        usage: {
          ...amounts, startedAt: startedAt + 1000, service: "work", taskType: "CHAT", taskId: "task-async",
          taskDetail: "异步标题", updatedAt: startedAt + 1000, model: "molis/deepseek-flash",
          totals: { ...amounts, count: 2 },
        },
      },
    ];
    await reply(0, ok(subscription));
    await reply(1, ok(balance));
    await reply(2, ok(batch([plan])));
    await reply(3, ok(batch(asyncTitled, "c1")));
    for (let i = 1; i <= 4; i++) {
      await reply(3 + i, ok(batch([call("chat-" + i, "hc-" + i, "CHAT", 5)], "c" + (i + 1))));
    }
    assert.equal(await evaluate("get('.sub-task-title').textContent"), "异步标题");
    // Filter to TASK while cursor still has more pages (5 hops reached with 0 matches).
    await click("[data-type=TASK]");
    for (let i = 0; i < 5; i++) {
      await reply(8 + i, ok(batch([call("chat-more-" + i, "hm-" + i, "CHAT", 5)], "m" + (i + 1))));
    }
    assert.deepEqual(await ids(), []);
    assert.equal(await evaluate("get('.sub-empty').textContent === t.text('workbench.subscription.empty-loaded')"), true);
    assert.equal(await evaluate("get('[data-footer]').hidden"), false);
  });
});

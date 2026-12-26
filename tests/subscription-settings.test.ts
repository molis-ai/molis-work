import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindManagedAccount } from "@molis-ai/molis-work-service-models";
import { renderPagination } from "@molis-ai/molis-work-design-system/navigation";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

test("Work subscription shares the account lease and forwards only allowlisted Billing operations", async t => {
  const home = await mkdtemp(join(tmpdir(), "work-subscription-"));
  const controlToken = randomUUID();
  const server = createSingleHomeTestWebServer({ homeDirectory: home, controlToken });
  const keys = ["MOLIS_WORK_SYNC_ORIGIN", "MOLIS_WORK_SYNC_LOCAL", "MOLIS_WORK_ACCOUNT_CONFIG"];
  const saved = keys.map(key => process.env[key]);
  const native = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = native;
    keys.forEach((key,i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home,{ recursive:true, force:true });
  });
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.test";
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const endpoint = origin + "/api/settings/subscription/";
  const page = await (await native(origin + "/settings/subscription")).text();
  assert.match(page, /data-subscription-settings/u);
  const noLease = await (await native(endpoint+"subscriptions")).json();
  assert.equal(noLease.error,"login");
  const lease = { userId:"alice", applicationId:"work", authOrigin:"https://auth.test",
    signal: new AbortController().signal, assertCurrent() {}, async accessToken(old?: string) { return old ? "refreshed" : "initial"; } };
  const release = bindManagedAccount(home,{ lease, assertCurrent: lease.assertCurrent });
  t.after(release);
  const calls: Array<{path:string; headers: Headers; body: string}> = [];
  let ownerId = "alice";
  globalThis.fetch = async (input,init) => {
    const url = new URL(String(input));
    assert.equal(url.origin,process.env.MOLIS_WORK_SYNC_ORIGIN);
    calls.push({path: url.pathname+url.search,headers: new Headers(init?.headers),body:String(init?.body)});
    if (calls.length === 1) return new Response("",{ status:401 });
    return Response.json({ data:{ product:"WORK",ownerId,ownerKind:"USER", status:"PENDING_PAYMENT" } });
  };
  const result = await (await native(endpoint+"subscriptions?ownerId=bob")).json();
  assert.equal(result.data.ownerId,"alice");
  assert.equal(calls.length,2);
  assert.equal(calls[1]?.headers.get("authorization"),"Bearer refreshed");
  assert.equal(calls[1]?.path,"/v1/billing/subscriptions");
  assert.ok(!JSON.stringify(result).includes("refreshed"));
  ownerId = "bob";
  assert.equal((await (await native(endpoint+"credits/balance")).json()).error,"forbidden");
  const post = async (account: string, key: string) => (await native(endpoint+"orders",{
    method:"POST",headers:{ origin, "content-type":"application/json", "x-molis-work-control-token":controlToken,
      "x-molis-work-idempotency-key":randomUUID() },
    body: JSON.stringify({key,ownerId:account,planId:"basic",interval:"MONTH",amountMinor:"1"}),
  })).json();
  const key = randomUUID();
  assert.equal((await post("bob",key)).error,"forbidden");
  ownerId = "alice";
  assert.equal((await post("alice",key)).data.status,"PENDING_PAYMENT");
  assert.equal(calls.length,4);
  assert.equal(calls[3]?.headers.get("Idempotency-Key"),key);
  assert.equal(calls[3]?.path,"/v1/billing/orders");
  assert.equal(JSON.parse(calls[3]!.body).amountMinor,undefined);
  await native(endpoint+"admin");
  assert.equal(calls.length,4);
});

test("Subscription view formats credits cleanly without dropping tiny nonzero amounts or exact tooltips", () => {
  const realm = { t: { text: pageText("zh") }, Intl, BigInt, Number, Math, String, Date, Array, Set, RegExp };
  const view = browserModule("settings/subscription/view", realm);
  const ledger = browserModule("settings/subscription/ledger", realm);

  assert.deepEqual({ ...view.formatCredit("4961036850", 2, false) }, { text: "49.61", exact: "49.6103685", approx: true });
  assert.deepEqual({ ...view.formatCredit("5000000000", 2, false) }, { text: "50", exact: "50", approx: false });
  assert.deepEqual({ ...view.formatCredit("188482700", 2, true) }, { text: "1.88", exact: "1.884827", approx: true });
  assert.deepEqual({ ...view.formatCredit("180390150", 2, true) }, { text: "1.80", exact: "1.8039015", approx: true });
  assert.deepEqual({ ...view.formatCredit("8092550", 2, true) }, { text: "0.08", exact: "0.0809255", approx: true });
  assert.deepEqual({ ...view.formatCredit("84321", 2, true) }, { text: "0.00084", exact: "0.00084321", approx: true });
  assert.deepEqual({ ...view.formatCredit("0", 2, true) }, { text: "0", exact: "0", approx: false });

  const sub = {
    product: "WORK",
    ownerKind: "USER",
    ownerId: "alice",
    billingTimeZone: "Asia/Shanghai",
    currentPeriod: {
      startsAt: Date.UTC(2026, 11, 6),
      endsAt: Date.UTC(2027, 0, 6),
      planId: "sync-personal",
      planVersion: 1,
      planName: "个人同步版",
      interval: "MONTH",
      monthlyCredits: "5000000000",
      entitlements: { syncEnabled: true, storageLimitBytes: String(5 * 1073741824), historyRetentionDays: "30", seatLimit: null },
    },
    futurePeriod: null,
    paidThroughAt: Date.UTC(2027, 0, 6),
  };
  const html = view.overview(
    sub,
    { product: "WORK", ownerKind: "USER", ownerId: "alice", available: "4961036850", granted: "5000000000", reserved: "10000000", currentCreditPeriod: null },
    [],
  );
  assert.match(html, /title="49\.6103685">49\.61</u);
  assert.match(html, /99%/u);
  assert.ok(!html.includes("> · "), "meta line should not start with a stray separator when consumed is absent");

  const rowHtml = ledger.ledgerRow({
    entry: {
      id: "led-1",
      kind: "SETTLE",
      creditPeriodId: "cp-1",
      holdId: "hold-1",
      deltaGranted: "0",
      deltaAvailable: "180390150",
      deltaReserved: "-188482700",
      deltaConsumed: "8092550",
      deltaExpired: "0",
      referenceId: "task-1",
      actorUserId: "alice",
      callingService: "ai-gateway",
      requestId: "req-1",
      occurredAt: Date.UTC(2026, 11, 26, 16, 15),
      createdAt: Date.UTC(2026, 11, 26, 16, 15),
    },
    calls: [{
      service: "ai-gateway",
      amount: "188482700",
      reserved: "0",
      settled: "8092550",
      released: "180390150",
      expired: "0",
      startedAt: Date.UTC(2026, 11, 26, 16, 15),
      updatedAt: Date.UTC(2026, 11, 26, 16, 15, 4),
      purpose: "general.chat",
      source: "ACTUAL",
      taskId: "task-1",
      taskType: "DOCUMENT",
      callType: "TITLE",
      taskDetail: "整理<读书计划>",
      model: "molis/deepseek-flash",
      input: "12480",
      output: "860",
      totals: null,
    }],
    totals: {
      amount: "188482700",
      reserved: "0",
      settled: "8092550",
      released: "180390150",
      expired: "0",
      startedAt: Date.UTC(2026, 11, 26, 16, 15),
      count: 1,
    },
  });
  assert.match(rowHtml, /title="1\.884827">1\.88</u);
  assert.match(rowHtml, /title="1\.8039015">1\.80</u);
  assert.match(rowHtml, /title="0\.0809255">0\.08</u);
  assert.match(rowHtml, /12,480/u);
  assert.match(rowHtml, /整理&lt;读书计划&gt;/u);
  assert.doesNotMatch(rowHtml, /<读书计划>/u);
  assert.match(rowHtml, /class="sub-kind t-doc">文档处理</u);
  assert.match(rowHtml, /sub-formula-bar/u);
  assert.match(rowHtml, /1\.884827/u);
});

test("Shared renderPagination exposes page hooks, collapses long page lists, and supports remote cursor hasMore", () => {
  const simple = renderPagination({ page: 2, pages: 5, previousLabel: "上一页", nextLabel: "下一页", label: "分页" });
  assert.match(simple, /class="mw-pagination"/u);
  assert.match(simple, /data-pagination="prev" data-page="1"/u);
  assert.match(simple, /data-pagination="page" data-page="2" aria-current="page"/u);
  assert.match(simple, /data-pagination="next" data-page="3"/u);
  assert.ok(!simple.includes("mw-pagination__gap"));

  const withMore = renderPagination({ page: 3, pages: 3, hasMore: true, previousLabel: "上一页", nextLabel: "下一页", label: "分页" });
  assert.match(withMore, /mw-pagination__gap/u);
  assert.ok(!withMore.includes('data-pagination="next" data-page="4" disabled'));

  const collapsed = renderPagination({ page: 5, pages: 10, previousLabel: "上一页", nextLabel: "下一页", label: "分页" });
  assert.equal((collapsed.match(/mw-pagination__gap/gu) ?? []).length, 2);
  assert.match(collapsed, /data-page="1"/u);
  assert.match(collapsed, /data-page="4"/u);
  assert.match(collapsed, /data-page="5" aria-current="page"/u);
  assert.match(collapsed, /data-page="6"/u);
  assert.match(collapsed, /data-page="10"/u);
  assert.ok(!collapsed.includes('data-page="2"'));

  const busy = renderPagination({ page: 2, pages: 4, disabled: true, previousLabel: "上一页", nextLabel: "下一页", label: "分页" });
  assert.match(busy, /data-pagination="prev" data-page="1" disabled/u);
  assert.match(busy, /data-pagination="next" data-page="3" disabled/u);
});

import "./fixtures/host-provisions.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getEventListeners } from "node:events";
import { type IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MANAGED_MODEL_DISPLAY_NAMES } from "@molis-ai/molis-work-contracts/services/models";
import { releaseHomeTables } from "@molis-ai/molis-work-host-base";
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { subscriptionSettings } from "../apps/local-host/dist/web-subscription.js";
import { bindManagedAccount } from "@molis-ai/molis-work-service-models";
import { renderPagination } from "@molis-ai/molis-work-design-system/navigation";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { assertPageWords, pageText } from "./fixtures/page-text.js";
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
  const authHeaders = { origin, "x-molis-work-control-token": controlToken };
  const page = await (await native(origin + "/settings/subscription")).text();
  assert.match(page, /data-subscription-settings/u);
  // P1-5: subscription GET reads require the same local control proof + same-origin Origin/Referer as /api/account.
  assert.equal((await native(endpoint + "subscriptions")).status, 403);
  assert.equal((await native(endpoint + "subscriptions", { headers: { origin } })).status, 403);
  assert.equal((await native(endpoint + "subscriptions", { headers: { "x-molis-work-control-token": controlToken } })).status, 403);
  assert.equal((await native(endpoint + "subscriptions", { headers: { origin: "http://evil.example", "x-molis-work-control-token": controlToken } })).status, 403);
  assert.equal((await native(endpoint + "subscriptions", { headers: { referer: origin + "/settings/subscription", "sec-fetch-site": "cross-site", "x-molis-work-control-token": controlToken } })).status, 403);
  assert.equal((await native(endpoint + "subscriptions", { headers: { referer: origin + "/settings/subscription", "sec-fetch-site": "same-origin", "x-molis-work-control-token": controlToken } })).status, 403);
  const noLease = await (await native(endpoint + "subscriptions", { headers: authHeaders })).json();
  assert.deepEqual(noLease, { error: "login" });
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
  // Same-origin Referer without Origin satisfies authorizePrivateRead on GET.
  const response = await native(endpoint + "subscriptions?ownerId=bob", {
    headers: { referer: origin + "/settings/subscription", "x-molis-work-control-token": controlToken },
  });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const result = await response.json();
  assert.equal(result.data.ownerId,"alice");
  assert.equal(calls.length,2);
  assert.equal(calls[1]?.headers.get("authorization"),"Bearer refreshed");
  assert.equal(calls[1]?.path,"/v1/billing/subscriptions");
  assert.ok(!JSON.stringify(result).includes("refreshed"));
  ownerId = "bob";
  assert.equal((await (await native(endpoint + "credits/balance", { headers: authHeaders })).json()).error, "forbidden");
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
  await native(endpoint + "admin", { headers: authHeaders });
  assert.equal(calls.length,4);
});

const mutable = ["subscriptions", "credits/balance", "orders", "credits/ledger"];
const plans = "catalog/plans";
const paths = [...mutable, plans];
const alice = { product: "WORK", ownerKind: "USER", ownerId: "alice" };
const order = () => ({ ownerId: "alice", planId: "basic", interval: "MONTH", key: randomUUID() });

function accepted(path: string, version: number) {
  const data = path === "subscriptions" || path === "credits/balance"
    ? { ...alice, version, currentPeriod: null, available: "0" }
    : { items: [], version };
  return Response.json({ data });
}

interface RequestOptions {
  home?: string;
  assertCurrent?: () => void;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  method?: string;
}

// Exercise the real handler with independent request controls and a controllable Billing peer.
async function billingFixture(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "work-billing-"));
  const keys = ["MOLIS_WORK_SYNC_ORIGIN", "MOLIS_WORK_SYNC_LOCAL", "MOLIS_WORK_ACCOUNT_CONFIG"];
  const saved = keys.map(key => process.env[key]);
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.test";
  const calls: { url: URL; method: string; authorization: string | null; idempotencyKey: string | null }[] = [];
  const queue: (() => Response | Promise<Response>)[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    calls.push({ url, method: init.method!, authorization: headers.get("authorization"), idempotencyKey: headers.get("idempotency-key") });
    const next = queue.shift();
    return next ? next() : accepted(url.pathname.slice("/v1/billing/".length), calls.length);
  });
  const hold = () => {
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    queue.push(() => { started.resolve(); return response.promise; });
    return { started: started.promise, finish: response.resolve };
  };
  const releases: (() => void)[] = [];
  const bind = (directory = home, controller = new AbortController()) => {
    const lease = { userId: "alice", applicationId: "work", authOrigin: "https://auth.test",
      signal: controller.signal, assertCurrent() { controller.signal.throwIfAborted(); },
      async accessToken(old?: string) { return old ? "updated" : "initial"; } };
    const release = bindManagedAccount(directory, { lease, assertCurrent: lease.assertCurrent });
    releases.push(release, () => { controller.abort(); releaseHomeTables(directory); });
    return { lease, controller, release };
  };
  t.after(async () => {
    for (const release of releases) release();
    keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    await rm(home, { recursive: true, force: true });
  });

  async function request(path: string, options: RequestOptions = {}) {
    const { body, headers = {}, method = body ? "POST" : "GET", assertCurrent = () => {} } = options;
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), { method, headers }) as IncomingMessage;
    const response = new ServerResponse(req);
    response.setHeader("x-content-type-options", "nosniff");
    let json = "";
    t.mock.method(response, "end", (chunk: string) => { json = chunk; });
    await subscriptionSettings(req, response, new URL("http://localhost/api/settings/subscription/" + path), options.home ?? home,
      { assertCurrent, beforeEffect: assertCurrent, assertAfterResponse: assertCurrent, signal: new AbortController().signal, dispose() {} });
    assert.equal(response.statusCode, 200);
    assert.equal(response.getHeader("cache-control"), "private, no-store");
    return JSON.parse(json);
  }
  return { request, home, calls, queue, bind, hold, ...bind() };
}

for (const path of paths) test(`Billing ${path} shares cold and forced reads, accepts empty values and expires at its exact TTL`, async t => {
  const { request, calls, hold } = await billingFixture(t);
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const ttl = path === plans ? 300_000 : 15_000;
  const delayed = hold();
  const first = request(path);
  const peer = request(path);
  await delayed.started;
  now += 200;
  delayed.finish(accepted(path, 1));
  const result = await first;
  assert.equal(result.data.version, 1);
  assert.deepEqual(await peer, result);
  now += ttl - 1;
  assert.deepEqual(await request(path), result);
  assert.equal(calls.length, 1);
  now++;
  assert.equal((await request(path)).data.version, 2);
  const forced = path + "?fresh=1&ownerId=bob&teamId=forged";
  const next = await Promise.all([request(forced), request(forced), request(path)]);
  assert.deepEqual(next.map(value => value.data.version), [3, 3, 3]);
  assert.deepEqual(await request(path), next[0]);
  assert.deepEqual(calls.map(call => call.url.search), ["", "", ""]);
});

test("Billing cursor pages share only identical active reads and never replace the first page", async t => {
  const { request, calls } = await billingFixture(t);
  for (const path of ["orders", "credits/ledger"]) {
    const first = await request(path);
    const before = calls.length;
    const page = path + "?cursor=" + encodeURIComponent("a:+&=");
    const [a, b, c] = await Promise.all([request(page), request(page), request(path + "?cursor=b")]);
    assert.deepEqual(a, b);
    assert.notDeepEqual(a, c);
    assert.notDeepEqual(await request(page), a);
    assert.deepEqual(await request(path), first);
    assert.deepEqual(calls.slice(before).map(call => call.url.searchParams.get("cursor")), ["a:+&=", "b", "a:+&="]);
  }
});

test("Billing forced generations survive older completions both before and after the new response", async t => {
  const { request, calls, hold } = await billingFixture(t);
  for (const oldFirst of [true, false]) {
    const path = oldFirst ? "subscriptions" : "credits/balance";
    const old = hold(), fresh = hold();
    const previous = request(path);
    await old.started;
    const current = request(path + "?fresh=1");
    await fresh.started;
    if (oldFirst) {
      old.finish(accepted(path, 1));
      await previous;
    }
    const peer = request(path);
    fresh.finish(accepted(path, 2));
    assert.equal((await current).data.version, 2);
    assert.deepEqual(await peer, await current);
    if (!oldFirst) {
      old.finish(accepted(path, 1));
      await previous;
    }
    assert.deepEqual(await request(path), await current);
  }
  assert.equal(calls.length, 4);
});

test("Billing rechecks each caller on hits and completion without lending the first caller's control", async t => {
  const { request, calls, hold } = await billingFixture(t);
  const path = "subscriptions";
  const denied = new Error("caller revoked");
  let valid = true;
  const assertCurrent = () => { if (!valid) throw denied; };
  const gate = hold();
  const leader = request(path, { assertCurrent });
  const peer = request(path);
  await gate.started;
  valid = false;
  gate.finish(accepted(path, 1));
  await assert.rejects(leader, denied);
  assert.equal((await peer).data.version, 1);
  await assert.rejects(request(path, { assertCurrent }), denied);
  let checks = 0;
  await assert.rejects(request(path, { assertCurrent() { if (++checks > 1) throw denied; } }), denied);
  assert.deepEqual(await request(path), await peer);
  assert.equal(calls.length, 1);

  valid = true;
  const only = hold();
  const revoked = request(path + "?fresh=1", { assertCurrent });
  await only.started;
  valid = false;
  only.finish(accepted(path, 2));
  await assert.rejects(revoked, denied);
  assert.equal((await request(path)).data.version, 3);
});

test("Billing refuses plugin and context pages, invalid methods and invalid personal orders even on a warm Home", async t => {
  const { request, calls } = await billingFixture(t);
  const { mountedPluginIds } = createIsolatedPluginHarness({
    plugins: [{ id: randomUUID(), actions: [], invoke: () => assert.fail("No plugin action should run") }],
  });
  await request("orders");
  for (const header of ["x-molis-plugin-page", "x-molis-context-page"]) {
    const headers = { [header]: mountedPluginIds[0]! };
    assert.deepEqual(await request("orders", { headers }), { error: "forbidden" });
    assert.deepEqual(await request("orders", { headers, body: order() }), { error: "forbidden" });
  }
  assert.deepEqual(await request("orders", { method: "DELETE" }), { error: "forbidden" });
  assert.deepEqual(await request("subscriptions", { body: order() }), { error: "forbidden" });
  for (const patch of [{ key: "invalid" }, { ownerId: "bob" }, { interval: "DAY" }, { planId: 1 }]) {
    assert.deepEqual(await request("orders", { body: { ...order(), ...patch } }), { error: "forbidden" });
  }
  assert.equal(calls.length, 1);
  assert.equal((await request("orders")).data.version, 2);
});

test("Billing caches only accepted payloads and retries a shared GET 401 at most once", async t => {
  const { request, calls, queue } = await billingFixture(t);
  const path = "subscriptions";
  const wrong = { ...alice, ownerId: "bob" };
  const failures: [string, () => Response, string][] = [
    [path, () => Response.json({ data: wrong }), "forbidden"],
    [path, () => Response.json({ data: { ...alice, product: "OTHER" } }), "forbidden"],
    ["credits/balance", () => Response.json({ data: { ...alice, ownerKind: "TENANT" } }), "forbidden"],
    ["orders", () => Response.json({ data: { items: [alice, wrong] } }), "offline"],
    ["orders", () => Response.json({ data: {} }), "offline"],
    [plans, () => Response.json({ data: { items: {} } }), "offline"],
    ["credits/ledger", () => Response.json({ data: { items: null } }), "offline"],
    [path, () => Response.json({ error: "denied", data: alice }), "offline"],
    [path, () => Response.json({}), "offline"],
    [path, () => new Response("malformed"), "offline"],
    [path, () => new Response(null, { status: 403 }), "forbidden"],
    [path, () => new Response(null, { status: 503 }), "offline"],
    [path, () => { throw new DOMException("expired", "TimeoutError"); }, "offline"],
    [path, () => { throw new TypeError("network"); }, "offline"],
  ];
  for (const [route, respond, error] of failures) {
    queue.push(respond);
    const before = calls.length;
    assert.deepEqual(await request(route + "?fresh=1"), { error });
    assert.equal((await request(route)).data.version, before + 2);
  }
  const unauthorized = () => new Response(null, { status: 401 });
  queue.push(unauthorized, unauthorized);
  const before = calls.length;
  const get = () => request(path + "?fresh=1");
  assert.deepEqual(await Promise.all([get(), get()]), [{ error: "login", expired: true }, { error: "login", expired: true }]);
  assert.deepEqual(calls.slice(before).map(c => c.authorization), ["Bearer initial", "Bearer updated"]);
  assert.equal((await request(path)).data.version, before + 3);
  queue.push(() => Response.json({ data: { items: [alice] } }));
  assert.deepEqual((await request("orders?fresh=1")).data.items, [alice]);
  assert.deepEqual((await request("orders")).data.items, [alice]);
});

test("Billing separates Homes, account fields, spaces, team owners and trusted endpoints", async t => {
  const { home, lease, bind, request, calls, queue } = await billingFixture(t);
  const other = join(home, "other");
  ensureStorageSpace(other);
  bind(other);
  const first = await request(plans);
  assert.equal((await request(plans, { home: other })).data.version, 2);
  assert.deepEqual(await request(plans), first);
  for (const change of [{ applicationId: "desktop" }, { authOrigin: "https://next.test" }, { userId: "bob" }]) {
    const before = calls.length;
    Object.assign(lease, change);
    const current = await request(plans);
    assert.equal(current.data.version, before + 1);
    assert.equal(current.ownerId, lease.userId);
    assert.deepEqual(await request(plans), current);
  }
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://new.example.test";
  assert.equal((await request(plans)).data.version, 6);
  assert.equal(calls.at(-1)?.url.origin, process.env.MOLIS_WORK_SYNC_ORIGIN);
  delete process.env.MOLIS_WORK_SYNC_ORIGIN;
  assert.deepEqual(await request(plans), { error: "offline" });
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.test";
  const personal = personalStorageSpace(lease.authOrigin, lease.applicationId, lease.userId);
  ensureStorageSpace(home, personal);
  assert.equal((await request(plans)).spaceId, personal.spaceId);
  await rm(join(home, "storage-space.json"));
  assert.throws(() => ensureStorageSpace(home, { ...personal, spaceId: "space_second" }), /SPACE_METADATA_INVALID/);
  // Only local spaces can change their ID without changing the owner, issuer or application.
  const local = ensureStorageSpace(home);
  const localPlans = await request(plans);
  assert.equal(localPlans.spaceId, undefined);
  await rm(join(home, "storage-space.json"));
  assert.notEqual(ensureStorageSpace(home).spaceId, local.spaceId);
  const nextPlans = await request(plans);
  assert.equal(nextPlans.data.version, localPlans.data.version + 1);
  assert.deepEqual(await request(plans), nextPlans);
  await rm(join(home, "storage-space.json"));
  ensureStorageSpace(home, teamStorageSpace(lease.authOrigin, lease.applicationId, "team-1"));
  const catalog = await request(plans + "?teamId=other");
  assert.equal(catalog.ownerKind, "TENANT");
  assert.equal(catalog.ownerId, "team-1");
  assert.equal(calls.at(-1)?.url.search, "?teamId=team-1");
  queue.push(() => Response.json({ data: { ...alice, ownerKind: "TENANT", ownerId: "team-1" } }));
  assert.equal((await request("subscriptions")).ownerId, "team-1");
  assert.deepEqual(await request("orders", { body: { ...order(), ownerId: lease.userId } }), { error: "forbidden" });
  assert.ok(calls.every(call => call.method === "GET"));
});

test("Billing retires a lease's listener and in-flight reads across rebind, logout, abort and Home release", async t => {
  const { request, bind, controller, home, hold, calls } = await billingFixture(t);
  const listenerCount = () => getEventListeners(controller.signal, "abort").length;
  const baseline = listenerCount();
  await Promise.all(paths.map(path => request(path)));
  assert.equal(listenerCount(), baseline + 1);
  const rebound = bind(home, controller);
  assert.equal((await request(plans)).data.version, 6);
  assert.equal(listenerCount(), baseline + 1);
  rebound.release();
  assert.deepEqual(await request(plans), { error: "login" });
  assert.equal(listenerCount(), 0);
  const account = bind();
  const gate = hold();
  const stale = request(plans);
  await gate.started;
  account.controller.abort();
  assert.equal(getEventListeners(account.controller.signal, "abort").length, 0);
  bind();
  const next = await request(plans);
  gate.finish(accepted(plans, 7));
  await assert.rejects(stale, { code: "actions.forbidden", message: "managed model binding ended" });
  assert.deepEqual(await request(plans), next);
  assert.equal(calls.length, 8);
  releaseHomeTables(home);
  assert.equal((await request(plans)).data.version, 9);
});

test("Billing refuses a late same-owner result after a space change, including a return to the original space", async t => {
  const { request, home, hold, calls } = await billingFixture(t);
  const gate = hold();
  const old = request(plans);
  await gate.started;
  ensureStorageSpace(home, personalStorageSpace("https://auth.test", "work", "alice"));
  assert.ok((await request(plans)).spaceId);
  await rm(join(home, "storage-space.json"));
  const current = await request(plans);
  gate.finish(accepted(plans, 1));
  await assert.rejects(old, /Subscription subject changed/u);
  assert.equal(current.data.version, 3);
  assert.deepEqual(await request(plans), current);
  assert.equal(calls.length, 3);
});

test("Every order outcome invalidates all mutable reads on entry and exit, retaining the plan directory", async t => {
  const { request, hold, calls, queue } = await billingFixture(t);
  const outcomes: [() => Response, string | undefined, (() => Response)?][] = [
    [() => Response.json({ data: alice }), undefined],
    [() => Response.json({ data: { ...alice, product: "OTHER" } }), "forbidden"],
    [() => new Response(null, { status: 401 }), "login", () => new Response(null, { status: 401 })],
    [() => new Response(null, { status: 403 }), "forbidden"],
    [() => new Response(null, { status: 409 }), "rejected"],
    [() => new Response(null, { status: 500 }), "offline"],
    [() => new Response("lost receipt"), "offline"],
  ];
  const readAll = () => Promise.all(paths.map(path => request(path)));
  let before = await readAll();
  for (const [respond, error, retryRespond] of outcomes) {
    const gate = hold();
    const post = request("orders", { body: order() });
    await gate.started;
    const during = await readAll();
    if (retryRespond) queue.push(retryRespond);
    gate.finish(respond());
    const receipt = await post;
    if (error) assert.deepEqual(receipt, error === "login" ? { error: "login", expired: true } : { error });
    else assert.deepEqual(receipt.data, alice);
    const after = await readAll();
    for (const index of mutable.keys()) {
      assert.notDeepEqual(during[index], before[index], paths[index]);
      assert.notDeepEqual(after[index], during[index], paths[index]);
    }
    assert.deepEqual(during.at(-1), before.at(-1));
    assert.deepEqual(after.at(-1), before.at(-1));
    before = after;
  }
  assert.equal(calls.filter(call => call.method === "POST").length, outcomes.length + 1);
  assert.equal(calls.length, paths.length + 1 + outcomes.length * (1 + 2 * mutable.length));
});

test("Billing retries POST orders once on 401 reusing the same Idempotency-Key and classifies lease token failures accurately", async t => {
  const { request, calls, queue, lease } = await billingFixture(t);
  const body = order();
  queue.push(
    () => new Response(null, { status: 401 }),
    () => Response.json({ data: { ...alice, status: "PENDING_PAYMENT" } }),
  );
  const retried = await request("orders", { body });
  assert.equal(retried.data.status, "PENDING_PAYMENT");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(c => c.authorization), ["Bearer initial", "Bearer updated"]);
  assert.deepEqual(calls.map(c => c.idempotencyKey), [body.key, body.key]);

  // Expired session (expired: true) vs keychain lock (login without expired) from lease.accessToken() never invoke fetch().
  const originalAccessToken = lease.accessToken;
  const tokenFailures: Array<[Error, { error: "login"; expired?: true } | { error: "forbidden" | "offline" }]> = [
    [new ActionError("account.login_required", "Account session has expired", { text_key: "common.error.forbidden" }), { error: "login", expired: true }],
    [new ActionError("account.unavailable", "Keychain locked", { text_key: "common.error.account-credential-store", details: { reason: "credential_store" } }), { error: "login" }],
    [new ActionError("account.forbidden", "Account refresh changed its login", { text_key: "common.error.forbidden" }), { error: "forbidden" }],
    [new ActionError("account.unavailable", "Auth unreachable", { text_key: "common.error.account-service-unavailable" }), { error: "offline" }],
    [new ActionError("account.timeout", "Auth timed out", { text_key: "common.error.timeout" }), { error: "offline" }],
  ];
  for (const [failure, expected] of tokenFailures) {
    lease.accessToken = async () => { throw failure; };
    assert.deepEqual(await request("subscriptions?fresh=1"), expected);
    assert.deepEqual(await request("orders", { body: order() }), expected);
  }
  assert.equal(calls.length, 2, "failed initial accessToken reads must never invoke upstream fetch");

  // 401 followed by expired-session error during token refresh returns { error: "login", expired: true }.
  lease.accessToken = async (old?: string) => {
    if (!old) return "initial";
    throw new ActionError("account.login_required", "Refresh token expired", { text_key: "common.error.forbidden" });
  };
  queue.push(() => new Response(null, { status: 401 }));
  assert.deepEqual(await request("orders", { body: order() }), { error: "login", expired: true });
  assert.equal(calls.length, 3);

  // Revoked caller during accessToken failure still rethrows assertCurrent().
  let active = true;
  const revoked = new Error("caller revoked during token read");
  lease.accessToken = async () => {
    active = false;
    throw new ActionError("account.login_required", "expired", { text_key: "common.error.forbidden" });
  };
  await assert.rejects(
    request("subscriptions?fresh=1", { assertCurrent() { if (!active) throw revoked; } }),
    revoked,
  );
  lease.accessToken = originalAccessToken;
});

test("Late reads from before and during an uncertain order cannot replace or detach post-order reads", async t => {
  const { request, hold, calls } = await billingFixture(t);
  const path = "credits/ledger";
  const old = hold(), write = hold(), during = hold(), latest = hold();
  const before = request(path);
  await old.started;
  const post = request("orders", { body: order() });
  await write.started;
  const concurrent = request(path);
  await during.started;
  write.finish(new Response(null, { status: 504 }));
  assert.deepEqual(await post, { error: "offline" });
  const next = request(path);
  await latest.started;
  old.finish(accepted(path, 1));
  await before;
  const peer = request(path);
  latest.finish(accepted(path, 4));
  assert.equal((await next).data.version, 4);
  assert.deepEqual(await peer, await next);
  during.finish(accepted(path, 3));
  await concurrent;
  assert.deepEqual(await request(path), await next);
  assert.equal(calls.length, 4);
});

test("Subscription history keys are complete across all shipped locales", () => {
  assertPageWords("workbench", [
    "workbench.subscription.history-scope", "workbench.subscription.retention", "workbench.subscription.history-details",
    "workbench.subscription.history-off", "workbench.subscription.history-unknown",
    "workbench.subscription.team-period", "workbench.subscription.team-catalog",
  ]);
});

test("Subscription labels come from the installed preview declarations before purchase", async t => {
  const { parsePluginSyncDeclaration } = await import("@molis-ai/molis-work-plugin-sdk");
  const collection = { id: "example", title: "Example", schema_version: 1, requires: [] };
  const parse = (history_preview: unknown) => parsePluginSyncDeclaration({
    protocol_version: 1, collections: [{ ...collection, history_preview }],
  }).collections[0]?.history_preview;
  assert.equal(parse(undefined), undefined);
  assert.equal(parse("document"), "document");
  assert.equal(parse("slides"), "slides");
  for (const invalid of [true, {}, "other", null]) assert.throws(() => parse(invalid), { code: "plugin.sync_invalid" });

  const home = await mkdtemp(join(tmpdir(), "subscription-owners-"));
  const controlToken = randomUUID();
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { prepareSyncTestHome } = await import("./fixtures/runtime-personal-sync.js");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const { ensurePreinstalled, openHomePluginStore, homeConsentLedger } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { pluginIdOf } = await import("./fixtures/page-text.js");
  prepareSyncTestHome(home);
  const { db } = openHomePluginStore(home);
  try {
    ensurePreinstalled({ key: db, db, home, consents: homeConsentLedger(home) });
  } finally { db.close(); }
  await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const { project_id } = await catalog.createProject({ display_name: "Before purchase", actor_id: "user-1" });
    for (const plugin_id of [pluginIdOf("pages"), pluginIdOf("ppt")]) {
      if (!catalog.listProjectPlugins(project_id).includes(plugin_id))
        await catalog.addProjectPlugin({ project_id, plugin_id, actor_id: "user-1" });
    }
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: host, controlToken });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const path = "/api/settings/plugin-context";
  const response = await fetch(origin + path, { headers: { origin, "x-molis-work-control-token": controlToken } });
  assert.equal(response.status, 200);
  const settings = await response.json() as import("@molis-ai/molis-work-contracts/platform/plugin-context").PluginContextSettings;
  const kinds = settings.plugins.flatMap(row => row.history_preview ?? []);
  assert.deepEqual(kinds.sort(), ["document", "slides"]);
  const entry = browserModule("settings/subscription/entry", { Intl, molisWorkRequest: async (url: string) => {
    assert.equal(url, path);
    return settings;
  } });
  const names: string[] = await entry.historyPluginNames();
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1]);
});

const historyCopy = {
  zh: {
    unit: "天",
    details: ["连续编辑可能合并", "历史稿占用云空间", "主动固定的版本不受此期限限制"],
    purchased: ["本期已购", "仅适用于已支持的功能", "尚未开放"], catalog: "暂未开售",
  },
  en: {
    unit: "days",
    details: ["Consecutive edits may be grouped", "History uses cloud storage", "Versions you pin are exempt"],
    purchased: ["current subscription includes", "supported features only", "not available yet"], catalog: "not yet for sale",
  },
  ja: {
    unit: "日間",
    details: ["連続した編集は一つの版にまとめ", "履歴はクラウド容量を使用", "自分で固定した版にはこの期限は適用されません"],
    purchased: ["購入済みの今期", "対応機能に限り", "未提供"], catalog: "まだ販売していません",
  },
} as const;

for (const locale of ["zh", "en", "ja"] as const) {
  test(`Subscription history uses period and catalog rights independently in ${locale}`, async () => {
    const text = pageText(locale);
    const dictionary = pageText(locale, "pages", "ppt");
    const names = [dictionary("pages.directory.name"), dictionary("ppt.directory.name")];
    const plugins = [
      { plugin_uuid: randomUUID(), history_preview: "slides", title: names[1] },
      { plugin_uuid: randomUUID(), history_preview: "document", title: names[0] },
    ];
    const entry = browserModule("settings/subscription/entry", { molisWorkRequest: async () => ({ plugins }), Intl });
    const labels: string[] = await entry.historyPluginNames();
    assert.deepEqual([...labels], names);
    plugins.push({ ...plugins[1]!, plugin_uuid: randomUUID(), title: "Ambiguous" });
    assert.equal((await entry.historyPluginNames()).length, 0);
    plugins.splice(1);
    const missing: string[] = await entry.historyPluginNames();
    assert.equal(missing.length, 0);
    const scope = text("common.generated.formatted", { value: listArg(names) });
    const view = browserModule("settings/subscription/view", { t: { text }, Intl });
    const render = (historyRetentionDays: unknown, ownerKind = "USER", syncEnabled = true, titles = labels) => {
      const entitlements = { syncEnabled, storageLimitBytes: "1073741824", historyRetentionDays, seatLimit: null };
      const plan = {
        planId: "same", planVersion: 1, product: "WORK", ownerKind, name: "Example", currency: "CNY",
        monthlyPriceMinor: "100", yearlyPriceMinor: "1000", monthlyCredits: "100000000", entitlements,
      };
      const currentPeriod = { ...plan, planName: plan.name, interval: "MONTH", startsAt: 0, endsAt: Date.now() + 86400000 };
      const sub = { ownerKind, currentPeriod, futurePeriod: null };
      return [
        view.capacity(sub, undefined, titles), view.capacity(sub, 1024, titles), view.chooser([plan], "MONTH", false, sub, titles),
        view.overview(sub, undefined, [plan], false, titles),
      ] as const;
    };
    const copy = historyCopy[locale];
    for (const days of ["30", "90", "47", "99000000"]) {
      const pages = render(days);
      for (const html of pages) {
        assert.ok(html.includes(scope), html);
        for (const name of names) assert.equal(html.split(name).length, 2, html);
        assert.ok(html.includes(days + " " + copy.unit), html);
      }
      for (const html of [pages[2], pages[3]]) {
        for (const detail of copy.details) assert.ok(html.includes(detail), html);
      }
    }
    for (const html of render("47", "USER", true, missing)) {
      assert.ok(html.includes(text("workbench.subscription.history-scope", { days: "47" })), html);
      for (const name of names) assert.ok(!html.includes(name));
    }
    for (const days of ["180", "365"]) {
      const [period, used, catalog, overview] = render(days, "TENANT");
      for (const html of [period, used, overview]) {
        assert.ok(html.includes(days + " " + copy.unit), html);
        for (const phrase of copy.purchased) assert.ok(html.includes(phrase), html);
        assert.ok(!html.includes(scope));
      }
      assert.ok(catalog.includes(copy.catalog), catalog);
      assert.ok(!catalog.includes(days) && !catalog.includes(scope));
    }
    for (const html of render("0")) {
      assert.ok(html.includes(text("workbench.subscription.history-off")));
      assert.ok(!html.includes(scope) && !html.includes(copy.details[0]));
    }
    for (const html of render("90", "USER", false)) {
      assert.ok(html.includes(text("workbench.subscription.off")));
      assert.ok(!html.includes(scope) && !html.includes(copy.details[0]));
    }
    for (const invalid of [30, "-1", "030", "100000000", "9007199254740991", "9007199254740992", null]) {
      for (const html of render(invalid)) {
        assert.ok(html.includes(text("workbench.subscription.history-unknown")));
        assert.ok(!html.includes(scope) && !html.includes(copy.details[0]));
      }
    }
  });
}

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
  const current = { ...sub.currentPeriod, tierRank: 2, startsAt: Date.now() - 1000, endsAt: Date.now() + 86400000 };
  const active = { ...sub, currentPeriod: current };
  const latest = {
    ...current, ...active, planVersion: 2, name: "Sync v2", currency: "CNY",
    monthlyPriceMinor: "800", yearlyPriceMinor: "8000",
  };
  const demoted = { ...latest, tierRank: 1 };
  const promoted = { ...latest, tierRank: 3 };
  assert.deepEqual([...view.eligiblePlans(active, [demoted, promoted])], [promoted]);
  assert.doesNotMatch(view.planSummary(active, [promoted]), /data-do="renew"/u);
  assert.match(view.chooser([promoted], "YEAR", false, active), /升级套餐/u);
  assert.doesNotMatch(view.chooser([promoted], "YEAR", false, active), /本期结束/u);
  assert.equal(view.remainingTime(Date.UTC(2027, 2, 30), Date.UTC(2027, 0, 31), true, "UTC"), "1 个月 28 天");
  assert.equal(view.remainingTime(Date.UTC(2028, 2, 31), Date.UTC(2028, 1, 29), true, "UTC"), "1 个月 0 天");
  assert.equal(view.remainingTime(Date.UTC(2027, 2, 14, 16), Date.UTC(2027, 2, 13, 17), false, "America/New_York"), "1 天");
  const higher = { ...latest, planId: "pro", tierRank: 3, monthlyCredits: "1" };
  const lower = { ...latest, planId: "basic", tierRank: 1, monthlyCredits: "999999999999" };
  const offers = [latest, higher, lower, { ...higher, tierRank: 2 }, { ...higher, tierRank: undefined }];
  assert.deepEqual([...view.eligiblePlans(active, offers)], [latest, higher]);
  assert.deepEqual([...view.eligiblePlans({ ...active, currentPeriod: null }, [lower])], [lower]);
  assert.equal(view.eligiblePlans({ ...active, ownerKind: "TENANT" }, offers).length, 0);
  assert.equal(view.eligiblePlans({ ...active, futurePeriod: current }, offers).length, 0);
  assert.equal(view.eligiblePlans({ ...active, currentPeriod: { ...current, endsAt: Date.now() } }, offers).length, 0);
  assert.equal(view.eligiblePlans({ ...active, currentPeriod: { ...current, tierRank: undefined } }, offers).length, 0);
  assert.match(view.planSummary(active, [latest]), /续订/u);
  assert.match(view.chooser([latest], "MONTH", false, active), /续订/u);
  assert.match(view.chooser([latest], "YEAR", false, active), /本期结束/u);
  assert.doesNotMatch(view.planSummary(active, [lower]), /升级套餐/u);
  assert.match(view.confirmation(latest, "MONTH", { ...active, currentPeriod: { ...current, interval: "YEAR" } }), /本期结束/u);

  for (const language of ["zh", "en", "ja"] as const) {
    const localized = browserModule("settings/subscription/view", { ...realm, t: { text: pageText(language) } });
    const preview = localized.confirmation(higher, "YEAR", active, { available: "100000001" });
    assert.ok(preview.includes("1.00000001"));
    const restart = localized.confirmation(demoted, "MONTH", { ...active, currentPeriod: null });
    assert.ok(restart.includes(localized.t("limits")) && !restart.includes(localized.t("offline")));
    assert.ok(preview.includes(localized.t("fullPrice")) && preview.includes(localized.t("fullGrant")));
    assert.ok(!preview.includes(localized.t("offline")));
    assert.ok(localized.planSummary({ ...active, futurePeriod: current }, offers).includes(localized.t("locked")));
  }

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

  // P1-16 & P2-1: expired + mixed reserved/settled ledger accounting, async task title pickup, shared model names, and guarded BigInt.
  const usage = browserModule("settings/subscription/usage", realm);
  for (const [modelId, displayName] of Object.entries(MANAGED_MODEL_DISPLAY_NAMES)) {
    assert.equal(usage.modelName({ model: modelId }), displayName);
  }
  assert.equal(usage.modelName({ model: "custom/model" }), "custom/model");
  assert.equal(usage.modelName({ model: "toString" }), "toString");
  assert.equal(usage.modelName({ model: null }), "");

  const baseEntry = {
    id: "led-2", kind: "SETTLE", creditPeriodId: "cp-1", holdId: "hold-2",
    deltaGranted: "0", deltaAvailable: "0", deltaReserved: "0", deltaConsumed: "0", deltaExpired: "0",
    referenceId: "task-2", actorUserId: "alice", callingService: "ai-gateway", requestId: "req-2",
    occurredAt: Date.UTC(2026, 11, 26, 17, 0), createdAt: Date.UTC(2026, 11, 26, 17, 0),
  };
  const mixedAndExpired = ledger.ledgerRow({
    entry: baseEntry,
    calls: [
      {
        service: "ai-gateway", amount: "100000000", reserved: "0", settled: "40000000", released: "10000000", expired: "20000000",
        startedAt: Date.UTC(2026, 11, 26, 17, 0), updatedAt: Date.UTC(2026, 11, 26, 17, 1),
        purpose: "general.chat", source: "ACTUAL", taskId: "task-2", taskType: "CHAT", callType: "CHAT",
        taskDetail: "   ", model: "molis/deepseek-flash", input: "100", output: "50", totals: null,
      },
      {
        service: "ai-gateway", amount: "30000000", reserved: "30000000", settled: "0", released: "0", expired: "0",
        startedAt: Date.UTC(2026, 11, 26, 17, 2), updatedAt: Date.UTC(2026, 11, 26, 17, 2),
        purpose: "general.chat", source: "ACTUAL", taskId: "task-2", taskType: "CHAT", callType: "CHAT",
        taskDetail: "异步生成的任务标题", model: "molis/deepseek-v4-pro", input: null, output: null, totals: null,
      },
    ],
    totals: {
      amount: "100000000", reserved: "30000000", settled: "40000000", released: "10000000", expired: "20000000",
      startedAt: Date.UTC(2026, 11, 26, 17, 0), count: 2,
    },
  });
  assert.match(mixedAndExpired, /异步生成的任务标题/u, "picks non-empty taskDetail from later call");
  assert.match(mixedAndExpired, /sub-col-mixed/u, "mixed reserved>0 && settled>0 renders both settled and still-held");
  assert.match(mixedAndExpired, /\+ 0\.30 待结算/u);
  assert.match(mixedAndExpired, /<span>−<\/span><span>到期失效 <b>0\.2<\/b><\/span>/u, "formula bar subtracts expired amount");
  assert.match(mixedAndExpired, /<span>−<\/span><span>待结算 <b>0\.3<\/b><\/span>/u, "formula bar subtracts still-held amount when not purely pending");

  const pendingWithExpired = ledger.ledgerRow({
    entry: baseEntry,
    calls: [{
      service: "ai-gateway", amount: "100000000", reserved: "80000000", settled: "0", released: "0", expired: "20000000",
      startedAt: Date.UTC(2026, 11, 26, 17, 0), updatedAt: Date.UTC(2026, 11, 26, 17, 0),
      purpose: "general.chat", source: "ACTUAL", taskId: "task-3", taskType: "TASK", callType: "TASK",
      taskDetail: "进行中", model: "molis/deepseek-flash", input: null, output: null, totals: null,
    }],
    totals: {
      amount: "100000000", reserved: "80000000", settled: "0", released: "0", expired: "20000000",
      startedAt: Date.UTC(2026, 11, 26, 17, 0), count: 1,
    },
  });
  assert.match(pendingWithExpired, /<span>−<\/span><span>到期失效 <b>0\.2<\/b><\/span>/u);
  assert.doesNotMatch(pendingWithExpired, /<span>−<\/span><span>待结算/u, "purely pending row does not double-subtract still-held");

  // Guarded BigInt parsing in planSummary & chooser never throws on malformed numeric strings.
  const malformedPlan = {
    product: "WORK", ownerKind: "USER", ownerId: "alice",
    planId: "bad-plan", planVersion: 1, name: "Malformed", currency: "CNY",
    monthlyPriceMinor: "not-a-number", yearlyPriceMinor: "", monthlyCredits: "1.5",
    entitlements: { syncEnabled: false, storageLimitBytes: "0", historyRetentionDays: "30", seatLimit: null },
  };
  const malformedSub = { ...sub, currentPeriod: { ...sub.currentPeriod, monthlyCredits: "oops" } };
  assert.doesNotThrow(() => view.planSummary(malformedSub, [malformedPlan]));
  const chooserHtml = view.chooser([malformedPlan], "YEAR", false, malformedSub);
  assert.match(chooserHtml, /Malformed/u);
  assert.doesNotMatch(chooserHtml, /年付可省/u);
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

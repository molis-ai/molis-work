import {
  completeApiOAuth, type ConnectorProtocolConfiguration, createPluginConnectionsPort, listConnectorConnectionViews, startApiOAuth,
  uninstallConnectionServices, withConnectorConnections, withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import { connectorProtocolSecrets, pluginSlotScope, sourceAccountRequests, startSharedRefresh } from "@molis-ai/molis-work-service-connectors/testing";
import { startFixture, startService } from "./fixtures/integration-plugins.js";
import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeIntegrationRegistry, pluginPageRequest, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { createPluginConnectionsClient, createSourceAccountClient, type PluginConnectionDispatch, type PluginConnectionsPort } from "@molis-ai/molis-work-plugin-runtime";
import { connectionsProbe, grantConnections } from "./fixtures/connections-runtime.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { alternateAsanaIntegration } from "./fixtures/alternate-asana.js";

// OAuth calls on the same account share one refresh. Each caller retains its own authorization.
// - RAC-1085: a sent refresh is not aborted when its callers leave. Its answer is written only after the last check (the same
//   service generation, confirmed addresses and account revision); with nobody waiting, only the
//   rotated credentials are kept (用户 10-27 定：只存新令牌); a call that lost its authority keeps nothing of it, and so does one the
//   platform withdrew by aborting it: only a cancellation (an abort for `cancelled` or `timeout`, or an `AbortError`) is the caller leaving.
//   What counts is what holds after the last wait before the write: a call that passed its check and lost its authority while another's
//   check or the declaring plugin's lookup was out keeps nothing either (S-95, #1479 统筹裁定 T-063).
// - RAC-2458～2461 (T-218): the person closing a plugin page, its request ending, and an in-process plugin aborting its own request are
//   the caller leaving: the platform aborts them as `actions.cancelled`, so the rotated tokens are kept. Only while the call still has its
//   authority: one that has lost it is aborted for that, and keeps nothing (a page whose activation is withdrawn, a plugin without its grant).
// - RAC-2420 (T-296): a call whose authority is withdrawn while the shared refresh is out, its signal never aborted, is a withdrawal,
//   not a cancellation: `outcome()` says `discard` and nothing of the answer is written. It runs on every platform.
//   Covered by the RAC-1085 case below ("a call that lost its authority while its refresh was out keeps nothing of the answer, even
//   with another caller cancelled"), whose `alone` subcase walks the same path; its own duplicate case was removed (T-342).
// - RAC-1087: a connection bound to another plugin or token endpoint, or to none, is marked for reauthorization before its
//   refresh token or client secret is sent anywhere.
// - RAC-1088: a sleeping partition leaves other authorized consumers free to use and refresh the account.

const ORIGIN = "http://localhost:19358";
const ASANA_TOKEN = "https://app.asana.com/-/oauth_token";
const ASANA_ME = "https://app.asana.com/api/1.0/users/me";
const unavailable = (error: unknown) => error instanceof ActionError && error.code === "connector.plugin_requests.connection_unavailable";
const target = { plugin_id: "04d154f0-1af9-4392-a239-105603ff44d5", install_id: "install-rac1085", slot_id: "account", service_id: "asana" };

/** A Home with an Asana account authorized through the generic flow (access `old-access`, refresh `refresh-1`), bound to the plugin's slot. */
async function connected(t: TestContext, expired = true) {
  const home = await mkdtemp(join(tmpdir(), "oauth-shared-refresh-")); t.after(() => rm(home, { recursive: true, force: true }));
  await startService(home, "asana");
  const started = await startApiOAuth(home, { serviceId: "asana", displayName: "Asana", clientId: "asana-app", clientSecret: "asana-secret", origin: ORIGIN });
  const state = new URL(started.authorization_url).searchParams.get("state")!;
  await completeApiOAuth(home, { origin: ORIGIN, state, code: "code-from-provider" }, (async (url: unknown) => String(url) === ASANA_TOKEN
    ? Response.json({ access_token: "old-access", refresh_token: "refresh-1", expires_in: 3600 })
    : Response.json({ data: { gid: "someone", name: "Someone", email: "someone@example.test" } })) as typeof fetch);
  const id = started.connection_id;
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id, slotId: "account", serviceId: "asana", connectionId: id }));
  const secrets = connectorProtocolSecrets(home, id);
  // An expired access token: the next request refreshes it first.
  if (expired) secrets.put("expires", String(Date.now() - 60_000));
  const stored = () => Object.fromEntries(["access", "oauth", "expires", "client"].map(key => [key, secrets.get(key)]));
  const protocol = () => JSON.stringify(withConnectorProtocols(home, store => store.get(id)));
  return { home, id, stored, protocol, revision: () => withConnectorConnections(home, store => store.require(id)).updated_at,
    state: () => listConnectorConnectionViews(home, "asana")[0]?.state };
}

/**
 * The token endpoint holds each refresh until the test releases it (answering access-n and refresh-n+1), or answers at once after
 * `answerAll`; the service answers 200, or 401 to the bearer `refused` names, and holds a read `holdRead` was asked for until released.
 */
function network(t: TestContext, refused?: string) {
  const refreshes: Array<{ body: URLSearchParams; release: () => void }> = [], reads: string[] = [], held: Array<() => void> = [];
  const gates: Array<{ reached: () => void; open: Promise<void> }> = [];
  let arrived = () => {}, answering = false;
  const tokenUrl = ASANA_TOKEN, me = ASANA_ME;
  const refreshed = async (body: string) => {
    const index = refreshes.length;
    await new Promise<void>(release => { refreshes.push({ body: new URLSearchParams(body), release }); arrived(); if (answering) release(); });
    return Response.json({ access_token: `access-${index}`, refresh_token: `refresh-${index + 2}`, expires_in: 3600 });
  };
  oauthNetwork(t, async (url, init) => {
    if (url === tokenUrl) return refreshed(init.body);
    assert.equal(url, me, "no other request");
    const bearer = Object.entries(init.headers).find(([name]) => name.toLowerCase() === "authorization")?.[1] ?? "";
    reads.push(bearer);
    const gate = gates.shift();
    if (gate) { gate.reached(); await gate.open; }
    return bearer === refused ? new Response(null, { status: 401 }) : Response.json({ data: { gid: "someone" } });
  });
  const releaseAll = () => { refreshes.forEach(entry => entry.release()); held.forEach(release => release()); };
  const holdRead = () => {
    let reached!: () => void, release!: () => void;
    const at = new Promise<void>(resolve => { reached = resolve; });
    gates.push({ reached, open: new Promise<void>(resolve => { release = resolve; held.push(resolve); }) });
    return { reached: at, release };
  };
  return { refreshes, reads, next: () => new Promise<void>(resolve => { arrived = resolve; }), releaseAll, holdRead,
    answerAll: () => { answering = true; releaseAll(); } };
}

/**
 * One plugin call: its abort (by default the cancellation the action gateway makes when the caller goes, `actions.cancelled`), and an
 * authority it can lose without being aborted.
 */
function call(url = ASANA_ME) {
  const abort = new AbortController();
  let withdrawn = false, gate: { reached: () => void; open: Promise<void> } | undefined;
  const withdrawal = new Error("Call authority withdrawn");
  const current = () => { if (withdrawn) throw withdrawal; };
  // `hold` keeps the call's next `beforeEffect` waiting until the test releases it, and says when it is reached.
  const beforeEffect = async () => { const held = gate; gate = undefined; if (held) { held.reached(); await held.open; } };
  const dispatch: PluginConnectionDispatch = { ...connectorControl({ signal: abort.signal, current, beforeEffect }), url: new URL(url), method: "GET", headers: {}, signal: abort.signal };
  const hold = () => {
    let reached!: () => void, release!: () => void;
    const at = new Promise<void>(resolve => { reached = resolve; });
    gate = { reached, open: new Promise<void>(resolve => { release = resolve; }) };
    return { reached: at, release };
  };
  return { dispatch, hold, withdrawal, cancel: (reason: unknown = new ActionError("actions.cancelled", "Caller disconnected", { text_key: "common.error.cancelled" })) => abort.abort(reason), withdraw: () => { withdrawn = true; } };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test("RAC-1085 calls that need a refresh share one token request, and one of them cancelling leaves the other's answer whole", { timeout: 30_000 }, async t => {
  const { home, stored } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
  const [leaving, staying] = [call(), call()];
  try {
    const sent = net.next();
    const left = port.request(target, leaving.dispatch);
    await sent;
    const answered = port.request(target, staying.dispatch);
    await turn();
    assert.equal(net.refreshes.length, 1, "the second call joined the refresh in flight");
    const rejected = assert.rejects(left, { code: "actions.cancelled", text_key: "common.error.cancelled" });
    leaving.cancel();
    net.refreshes[0]!.release();
    await rejected;
    assert.equal((await answered).status, 200);
    assert.deepEqual(net.reads, ["Bearer access-0"], "only the call still waiting sent its request, with the new token");
    assert.equal(net.refreshes.length, 1);
    assert.deepEqual([stored().access, stored().oauth], ["access-0", "refresh-2"]);
  } finally { net.releaseAll(); }
});

test("RAC-1085 a sent refresh every caller cancelled still ends, keeps only the rotated credentials, and the next call uses them", { timeout: 30_000 }, async t => {
  // 用户 10-27 定：只存新令牌. A service that rotates its refresh token may already have retired the one the request carried.
  const { home, stored, protocol, revision, state } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
  const before = { stored: stored(), protocol: protocol(), revision: revision() }, calls = [call(), call()];
  try {
    const sent = net.next();
    const first = port.request(target, calls[0]!.dispatch);
    await sent;
    const second = port.request(target, calls[1]!.dispatch);
    await turn();
    const settled = Promise.allSettled([first, second]);
    calls.forEach(each => each.cancel());
    net.refreshes[0]!.release();
    for (const result of await settled) assert.equal(result.status, "rejected");
    const after = stored();
    assert.deepEqual([after.access, after.oauth, after.client], ["access-0", "refresh-2", before.stored.client]);
    assert.ok(Number(after.expires) > Date.now());
    assert.equal(protocol(), before.protocol, "nothing but the credentials is written");
    assert.equal(revision(), before.revision);
    assert.equal(state(), "connected");
    assert.deepEqual(net.reads, [], "no request was sent for a cancelled call");
    assert.equal((await port.request(target, call().dispatch)).status, 200);
    assert.deepEqual(net.reads, ["Bearer access-0"], "the next call uses the kept token, with no refresh");
    assert.equal(net.refreshes.length, 1);
  } finally { net.releaseAll(); }
});

test("RAC-1085 RAC-2420 a call that lost its authority while its refresh was out keeps nothing of the answer, even with another caller cancelled", { timeout: 30_000 }, async t => {
  for (const alongside of [false, true]) await t.test(alongside ? "with a cancelled caller" : "alone", async t => {
    const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
    const before = { stored: stored(), protocol: protocol() }, lost = call(), other = call();
    try {
      const sent = net.next();
      const pending = [port.request(target, lost.dispatch)];
      await sent;
      if (alongside) { pending.push(port.request(target, other.dispatch)); await turn(); }
      const settled = Promise.allSettled(pending);
      lost.withdraw();
      if (alongside) other.cancel();
      net.refreshes[0]!.release();
      const [result] = await settled;
      assert.equal(result!.status, "rejected");
      if (result!.status === "rejected") assert.equal(result!.reason, lost.withdrawal);
      assert.deepEqual(stored(), before.stored, "no credential of the answer is written");
      assert.equal(protocol(), before.protocol);
      assert.deepEqual(net.reads, []);
    } finally { net.releaseAll(); }
  });
});

// C7 (S-95): a source call's account sends through the same refresh as a slot's request. A pull stopped while its refresh is out (its
// call no longer current, its signal not aborted) keeps nothing of the answer either: what the sandbox broker's RAC-2463 asserted, on the
// path that replaced it.
test("S-95 C7 RAC-2463: a source call's account whose pull is stopped while its refresh is out keeps nothing of the answer", { timeout: 30_000 }, async t => {
  const { home, id, stored, protocol } = await connected(t), net = network(t);
  const before = { stored: stored(), protocol: protocol() }, stopped = call();
  const registry = await homeIntegrationRegistry(home);
  const account = createSourceAccountClient(sourceAccountRequests(home, { connection_id: id, service_id: "asana", requestService: registry.requestService("asana"), install_id: target.install_id, granted: () => true }), stopped.dispatch);
  try {
    const sent = net.next(), pending = account.request({ url: ASANA_ME });
    await sent;
    stopped.withdraw();
    net.refreshes[0]!.release();
    await assert.rejects(pending, error => error === stopped.withdrawal);
    assert.deepEqual(stored(), before.stored, "no credential of the answer is written");
    assert.equal(protocol(), before.protocol);
    assert.deepEqual(net.reads, [], "the read never left");
  } finally { net.releaseAll(); }
});

test("S-95 C7 RAC-2463: a source call's account whose integration no longer holds its grant (its instance let go) while its refresh is out keeps nothing of the answer", { timeout: 30_000 }, async t => {
  const { home, id, stored, protocol } = await connected(t), net = network(t);
  const before = { stored: stored(), protocol: protocol() }, pull = call();
  let live = true;
  const registry = await homeIntegrationRegistry(home);
  const account = createSourceAccountClient(sourceAccountRequests(home, { connection_id: id, service_id: "asana", requestService: registry.requestService("asana"), install_id: target.install_id, granted: () => live }), pull.dispatch);
  try {
    const sent = net.next(), pending = account.request({ url: ASANA_ME });
    // The pull itself still holds; only the grant the registry answers with goes, as it does once the instance is let go. The real
    // ExtensionHost stop is its own test (`security-invariants-sandbox-signed-resources`, "S-95 C7 RAC-2463 real ExtensionHost").
    await sent; live = false; net.refreshes[0]!.release();
    await assert.rejects(pending, (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
    assert.deepEqual(stored(), before.stored, "no credential of the answer is written");
    assert.equal(protocol(), before.protocol);
    assert.deepEqual(net.reads, [], "the read never left");
  } finally { net.releaseAll(); }
});

// The participants' checks are asked one after another, and a call that passed may lose its authority while a later one's check is out,
// or while the refresh asks who declares the service (#1479 统筹裁定 T-063): only what is current after the last wait counts (S-95).
test("S-95 RAC-1085 calls that passed the refresh's checks and lost their authority while another's check was out keep nothing of the answer", { timeout: 30_000 }, async t => {
  const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
  const before = { stored: stored(), protocol: protocol() }, [first, second] = [call(), call()];
  try {
    const sent = net.next();
    const pending = [port.request(target, first.dispatch)];
    await sent;
    pending.push(port.request(target, second.dispatch));
    await turn();
    assert.equal(net.refreshes.length, 1, "the second call joined the refresh in flight");
    const settled = Promise.allSettled(pending);
    const held = second.hold();
    net.refreshes[0]!.release();
    // The first call passed its check; the second's is out. Both lose their authority before it is back, neither is aborted.
    await held.reached;
    first.withdraw(); second.withdraw();
    held.release();
    for (const result of await settled) assert.equal(result.status, "rejected");
    assert.deepEqual(stored(), before.stored, "no credential of the answer is written");
    assert.equal(protocol(), before.protocol, "no protocol context of the answer is written");
    assert.deepEqual(net.reads, []);
  } finally { net.releaseAll(); }
});

test("S-95 RAC-1085 a call that lost its authority while the refresh asked who declares the service keeps nothing of the answer", { timeout: 30_000 }, async t => {
  const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
  const registry = await homeIntegrationRegistry(home), owner = registry.oauthOwner.bind(registry);
  let asked = () => {};
  t.mock.method(registry, "oauthOwner", (serviceId: string) => { asked(); return owner(serviceId); });
  const before = { stored: stored(), protocol: protocol() }, lost = call();
  try {
    const sent = net.next();
    const settled = Promise.allSettled([port.request(target, lost.dispatch)]);
    await sent;
    // The next lookup is the one after the answer, once the participants' checks passed: the call loses its authority during it.
    let lookups = 0;
    asked = () => { lookups += 1; asked = () => {}; lost.withdraw(); };
    net.refreshes[0]!.release();
    const [result] = await settled;
    assert.equal(lookups, 1, "the call lost its authority while the refresh asked who declares the service");
    assert.equal(result!.status, "rejected");
    assert.deepEqual(stored(), before.stored, "no credential of the answer is written");
    assert.equal(protocol(), before.protocol);
    assert.deepEqual(net.reads, []);
  } finally { net.releaseAll(); }
});

// The refresh asked the participants for the last time at the end of `settle`, and wrote after `await refresh.settle()` resumed: a
// withdrawal already queued ran in between (#1479 补位验证 6513862465, 统筹裁定 T-063). Whatever the code between the last check and the
// write, a withdrawal that comes before anything is written must leave nothing written: the test withdraws both calls 0, 1, 2… microtasks
// after the second call's check comes back, no timer involved, and at each depth either the write came first or nothing is written.
test("S-95 RAC-1085 calls that lost their authority in the microtask after the refresh's last check came back keep nothing of the answer", { timeout: 60_000 }, async t => {
  let withdrawnFirst = 0;
  for (let depth = 0; depth <= 24; depth++) await t.test(`both withdrawn ${depth} microtasks after the second call's check came back`, async t => {
    const { home, stored } = await connected(t, false), net = network(t, "Bearer old-access"), port = createPluginConnectionsPort(home);
    const before = stored(), [first, second] = [call(), call()];
    try {
      // Both calls read with the old token and are refused; the first's forced refresh goes out, then the second joins it.
      const readOne = net.holdRead(), pending = [port.request(target, first.dispatch)];
      await readOne.reached;
      const readTwo = net.holdRead();
      pending.push(port.request(target, second.dispatch));
      await readTwo.reached;
      const sent = net.next();
      readOne.release();
      await sent;
      const joining = second.hold();
      readTwo.release();
      await joining.reached;
      joining.release();
      await turn();
      assert.equal(net.refreshes.length, 1, "the second call joined the refresh in flight");
      const settled = Promise.allSettled(pending);
      // The first call's check passes at once, the second's is held; neither call is aborted.
      const checking = second.hold();
      net.refreshes[0]!.release();
      await checking.reached;
      let atWithdrawal: unknown, chain = Promise.resolve();
      checking.release();
      for (let step = 0; step < depth; step++) chain = chain.then(() => {});
      void chain.then(() => { atWithdrawal = stored(); first.withdraw(); second.withdraw(); });
      const results = await settled;
      if (JSON.stringify(atWithdrawal) !== JSON.stringify(before)) {
        assert.deepEqual(atWithdrawal, stored(), "written whole before the withdrawal, and nothing after it");
        return;
      }
      withdrawnFirst += 1;
      for (const result of results) assert.equal(result.status, "rejected");
      assert.deepEqual(stored(), before, "no credential of the answer is written");
      assert.deepEqual(net.reads, ["Bearer old-access", "Bearer old-access"], "no request was sent with the new token");
    } finally { net.releaseAll(); }
  });
  assert.ok(withdrawnFirst > 0, "some withdrawal came before the write");
});

// A platform withdrawal can abort the call instead of failing its checks (second review of #1479): a plugin instance stopped
// (`plugin-runtime` background services abort with `actions.plugin_unavailable`), an authority the call's monitor saw lost
// (`createExecutionLifetime` aborts with the check's own error), a connection changed under the call (`invalidateConnectorRequests`).
// None of these is the caller leaving, so none may write; an abort is a cancellation only for `cancelled` or `timeout`, or an `AbortError`.
test("RAC-1085 a call the platform withdrew by aborting it keeps nothing of the answer: only a cancellation is the caller leaving", { timeout: 30_000 }, async t => {
  const withdrawals: Record<string, unknown> = {
    "a stopped plugin instance": new ActionError("actions.plugin_unavailable", "插件实例已停止", { text_key: "" }),
    "an authority its monitor saw lost": new Error("调用已失去授权"),
    "a connection changed under it": new ActionError("connector.request.changed", "连接已改变，请重新执行", { text_key: "", kind: "conflict" }),
  };
  const cancellations: Record<string, unknown> = {
    "a cancelled action call": new ActionError("actions.cancelled", "调用连接已断开", { text_key: "" }),
    "the call's own time limit": new ActionError("actions.timeout", "执行超时", { text_key: "" }),
    "an abort with no reason": undefined,
  };
  for (const [why, reason, withdrawn] of [...Object.entries(withdrawals).map(([why, reason]) => [why, reason, true] as const),
    ...Object.entries(cancellations).map(([why, reason]) => [why, reason, false] as const)]) await t.test(`${why}: ${withdrawn ? "nothing is kept" : "a cancellation, only the rotated credentials are kept"}`, async t => {
    const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
    const before = { stored: stored(), protocol: protocol() }, aborted = call();
    try {
      const sent = net.next();
      const settled = Promise.allSettled([port.request(target, aborted.dispatch)]);
      await sent;
      aborted.cancel(reason);
      net.refreshes[0]!.release();
      const [result] = await settled;
      assert.equal(result!.status, "rejected");
      const after = stored();
      if (withdrawn) assert.deepEqual(after, before.stored, "no credential of the answer is written");
      else assert.deepEqual([after.access, after.oauth, after.client], ["access-0", "refresh-2", before.stored.client]);
      assert.equal(protocol(), before.protocol);
      assert.deepEqual(net.reads, []);
    } finally { net.releaseAll(); }
  });
});

test("RAC-1085 uninstall or reinstall while the refresh is out: nothing of the answer is written", { timeout: 30_000 }, async t => {
  for (const change of ["uninstall", "reinstall"] as const) await t.test(change, async t => {
    const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
    const registry = await homeIntegrationRegistry(home), owner = registry.oauthOwner("asana")!;
    const before = { stored: stored(), protocol: protocol() };
    try {
      const sent = net.next();
      const pending = port.request(target, call().dispatch);
      await sent;
      const refused = assert.rejects(pending, { code: "connector.request.changed" });
      registry.detach(owner.plugin_id);
      uninstallConnectionServices(home, owner.plugin_id);
      if (change === "reinstall") {
        await startService(home, "asana");
        assert.notEqual(registry.oauthOwner("asana")?.installation_generation, owner.installation_generation);
      }
      net.refreshes[0]!.release();
      await refused;
      assert.deepEqual(stored(), before.stored, "the rotated credentials are dropped with the rest");
      assert.equal(protocol(), before.protocol);
      assert.deepEqual(net.reads, []);
    } finally { net.releaseAll(); }
  });
});

test("RAC-1085 a different plugin cannot take an uninstalled service with an account, while the refresh is out: nothing of the answer is written", { timeout: 30_000 }, async t => {
  const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
  const registry = await homeIntegrationRegistry(home), originalId = registry.oauthOwner("asana")!.plugin_id;
  const replacement = alternateAsanaIntegration();
  registry.detach(originalId);
  await startFixture(registry, { ...replacement, manifest: { ...replacement.manifest, plugin_uuid: originalId } });
  const owner = registry.oauthOwner("asana")!;
  const before = { stored: stored(), protocol: protocol() };
  try {
    const sent = net.next();
    const pending = port.request(target, call().dispatch);
    await sent;
    const refused = assert.rejects(pending, { code: "connector.request.changed" });
    registry.detach(owner.plugin_id);
    uninstallConnectionServices(home, owner.plugin_id);
    await assert.rejects(startFixture(registry, replacement), { code: "plugin.integration_declaration_conflict" });
    assert.equal(registry.oauthOwner("asana")?.plugin_id, owner.plugin_id);
    net.refreshes[0]!.release();
    await refused;
    assert.deepEqual(stored(), before.stored, "the rotated credentials are dropped with the rest");
    assert.equal(protocol(), before.protocol);
    assert.deepEqual(net.reads, []);
  } finally { net.releaseAll(); }
});

test("RAC-1085 two calls the service refuses with 401 at once share one forced refresh", { timeout: 30_000 }, async t => {
  const { home, stored } = await connected(t, false), net = network(t, "Bearer old-access"), port = createPluginConnectionsPort(home);
  const [one, two] = [call(), call()];
  try {
    // Both calls read with the same token before either is answered.
    const readOne = net.holdRead(), first = port.request(target, one.dispatch);
    await readOne.reached;
    const readTwo = net.holdRead(), second = port.request(target, two.dispatch);
    await readTwo.reached;
    // The first is refused and its forced refresh goes out; then the second is refused and forces one while that one is in flight.
    const sent = net.next();
    readOne.release();
    await sent;
    const forced = two.hold();
    readTwo.release();
    await forced.reached;
    forced.release();
    net.answerAll();
    assert.deepEqual([(await first).status, (await second).status], [200, 200]);
    assert.equal(net.refreshes.length, 1, "one token request for both calls");
    assert.deepEqual(net.reads, ["Bearer old-access", "Bearer old-access", "Bearer access-0", "Bearer access-0"]);
    assert.deepEqual([stored().access, stored().oauth], ["access-0", "refresh-2"]);
  } finally { net.releaseAll(); }
});

test("RAC-1087 a connection bound to another plugin or token endpoint, or to none, is marked for reauthorization and sends nothing", { timeout: 30_000 }, async t => {
  type Bound = ConnectorProtocolConfiguration & { binding?: Record<string, string> };
  const changes: Record<string, (binding: Record<string, string>) => Record<string, string> | undefined> = {
    "no binding (authorized before slice 5)": () => undefined,
    "another plugin": binding => ({ ...binding, plugin_id: "296d2525-b2bf-43fb-bdc6-a908599c22b8" }),
    "another token endpoint": binding => ({ ...binding, endpoint: "0".repeat(64) }),
  };
  for (const expired of [true, false]) for (const [why, change] of Object.entries(changes)) await t.test(`${why}, ${expired ? "expired" : "usable"} access token`, async t => {
    const { home, id, stored, state } = await connected(t, expired), net = network(t), port = createPluginConnectionsPort(home);
    withConnectorProtocols(home, store => {
      const { binding, ...rest } = store.get<Bound>(id)!;
      assert.ok(binding, "the authorization recorded its binding");
      const next = change(binding);
      const saved: Bound = next ? { ...rest, binding: next } : rest;
      store.save(saved);
    });
    const before = stored();
    await assert.rejects(port.request(target, call().dispatch), unavailable);
    assert.deepEqual([net.refreshes.length, net.reads.length], [0, 0], "neither the refresh token nor the access token was sent");
    assert.equal(state(), "reauth_required");
    assert.deepEqual(stored(), before);
  });
});

test("RAC-1088 a sleeping partition does not prevent another consumer from using or refreshing an OAuth account", { timeout: 30_000 }, async t => {
  for (const expired of [true, false]) await t.test(expired ? "expired access token" : "usable access token", async t => {
    const { home, state } = await connected(t, expired), net = network(t), port = createPluginConnectionsPort(home);
    const registry = await homeIntegrationRegistry(home), owner = registry.oauthOwner("asana")!;
    registry.detach(owner.plugin_id);
    assert.equal(state(), "connected");
    assert.equal(registry.oauthOwner("asana")?.installation_generation, owner.installation_generation);
    const sent = net.next(), answered = port.request(target, call().dispatch);
    if (expired) { await sent; net.refreshes[0]!.release(); }
    assert.equal((await answered).status, 200);
    assert.deepEqual(net.reads, [expired ? "Bearer access-0" : "Bearer old-access"]);
  });
});

const codeOf = (reason: unknown) => reason instanceof ActionError ? reason.code : reason;

/**
 * A plugin page open on the Home's page authority, with one request bound to it (a check, which every page may make): its dispatch is
 * the page's signal and authority. `lose` makes the page's activation stop being current without anything being aborted.
 */
function pageRequest(t: TestContext, home: string) {
  let lost = false;
  const manifest = { plugin_uuid: target.plugin_id, name: "Shared refresh",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], permissions: [],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } } as PluginManifest;
  const pages = pluginPagesFor(home);
  const withdraw = pages.connect({ manifest, install_id: target.install_id, project_id: null, actor_id: "web-user",
    assertCurrent: () => { if (lost) throw new ActionError("actions.forbidden", "插件授权已收回", { text_key: "" }); } });
  t.after(withdraw);
  const { page_id } = pages.open(target.plugin_id, null, "web-user");
  return {
    id: page_id, withdraw, lose: () => { lost = true; },
    async bind() {
      const request = new IncomingMessage(new Socket());
      request.method = "POST"; request.headers = { "x-molis-plugin-page": page_id };
      const release = await pages.bind(request, new URL("http://localhost/api/host/plugin-page-check"));
      const page = pluginPageRequest(request)!;
      const dispatch: PluginConnectionDispatch = { ...connectorControl({ signal: page.signal, current: page.assertCurrent }), url: new URL(ASANA_ME), method: "GET", headers: {}, signal: page.signal };
      return { dispatch, signal: page.signal, release: release! };
    },
  };
}

test("S-95 RAC-2458 a plugin page closed, or its request ended, while the refresh is out keeps only the rotated credentials", { timeout: 30_000 }, async t => {
  for (const ending of ["closing the page", "its request ending"] as const) await t.test(ending, async t => {
    const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
    const before = protocol(), page = pageRequest(t, home), bound = await page.bind();
    try {
      const sent = net.next();
      const settled = Promise.allSettled([port.request(target, bound.dispatch)]);
      await sent;
      if (ending === "closing the page") await pluginPagesFor(home).finish(page.id, undefined); else bound.release();
      assert.equal(codeOf(bound.signal.reason), "actions.cancelled", "the person leaving the page is a cancellation");
      net.refreshes[0]!.release();
      const [result] = await settled;
      assert.equal(result!.status, "rejected");
      assert.deepEqual([stored().access, stored().oauth], ["access-0", "refresh-2"], "the rotated credentials are kept");
      assert.equal(protocol(), before, "nothing but the credentials is written");
      assert.deepEqual(net.reads, []);
    } finally { net.releaseAll(); }
  });
});

test("S-95 RAC-2459 a plugin page that lost its authority keeps nothing of the answer, closed or withdrawn", { timeout: 30_000 }, async t => {
  for (const how of ["its activation withdrawn", "closed after its authority was lost", "its request ended after its authority was lost"] as const) await t.test(how, async t => {
    const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
    const before = { stored: stored(), protocol: protocol() }, page = pageRequest(t, home), bound = await page.bind();
    try {
      const sent = net.next();
      const settled = Promise.allSettled([port.request(target, bound.dispatch)]);
      await sent;
      if (how === "its activation withdrawn") page.withdraw();
      else { page.lose(); if (how === "closed after its authority was lost") await pluginPagesFor(home).finish(page.id, undefined); else bound.release(); }
      assert.equal(codeOf(bound.signal.reason), "actions.forbidden", "a page without its authority is withdrawn, not left");
      net.refreshes[0]!.release();
      const [result] = await settled;
      assert.equal(result!.status, "rejected");
      assert.deepEqual(stored(), before.stored, "no credential of the answer is written");
      assert.equal(protocol(), before.protocol);
      assert.deepEqual(net.reads, []);
    } finally { net.releaseAll(); }
  });
});

// The plugin's own `request.signal`, through the platform's client in the plugin's own concurrent action: the client's port hands the
// request to the Host's real one for the test's Asana account.
test("S-95 RAC-2460 RAC-2461 a plugin aborting its own request is a cancellation while its call has its authority, and keeps nothing once it has lost it", { timeout: 60_000 }, async t => {
  for (const lost of [false, true]) await t.test(lost ? "without its grant, by AbortController.abort()" : "with its authority, for a reason of its own", async t => {
    // The probe runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin).
    const probe = connectionsProbe(lost ? "ownabortlost" : "ownabort"), { host, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
    const space = await project("Own abort");
    await grantConnections(host, space, probe);
    const { home, stored, protocol } = await connected(t), net = network(t), port = createPluginConnectionsPort(home);
    const before = { stored: stored(), protocol: protocol() }, own = new AbortController();
    let granted = true, reason: unknown;
    const forwarded: PluginConnectionsPort = {
      request(_target, dispatch) { dispatch.signal.addEventListener("abort", () => { reason = dispatch.signal.reason; }, { once: true }); return port.request(target, dispatch); },
      describe: () => ({ bound: true }), release() {},
    };
    probe.behavior.send = async context => createPluginConnectionsClient(probe.definition.manifest, forwarded, { install_id: context.install_id,
      installation_generation: context.installation_generation, assertActive() {},
      requireGrant: permission => { if (!granted) throw new ActionError("actions.forbidden", `没有 ${permission}`, { text_key: "" }); } }).request("github", { url: ASANA_ME, signal: own.signal });
    try {
      const sent = net.next();
      const settled = Promise.allSettled([host.actionClient(space.reference).invoke(person(probe.permissions, space.project_id), probe.send, {})]);
      await sent;
      if (lost) { granted = false; own.abort(); } else own.abort(new Error("插件不要这次的答复了"));
      assert.equal(codeOf(reason), lost ? "actions.forbidden" : "actions.cancelled");
      net.refreshes[0]!.release();
      const [result] = await settled;
      assert.equal(result!.status, "rejected");
      if (lost) assert.deepEqual(stored(), before.stored, "a call without its authority cannot make its abort a cancellation");
      else assert.deepEqual([stored().access, stored().oauth], ["access-0", "refresh-2"], "the rotated credentials are kept");
      assert.equal(protocol(), before.protocol);
      assert.deepEqual(net.reads, []);
    } finally { net.releaseAll(); }
  });
});

// #1479 second review, advice 1 (W5-11 §7 slice 6): once the answer of a sent refresh is to be dropped because a call lost its authority,
// a call arriving after that is not joined to it and told its authority is lost; it waits for a refresh of its own.
test("RAC-2483 a refresh whose answer is dropped takes no new caller, and one whose answer is kept still does", async () => {
  const lost = { withdrawn: false }, caller = (state: { withdrawn: boolean }) => {
    const abort = new AbortController();
    return connectorControl({ signal: abort.signal, current: () => { if (state.withdrawn) throw new Error("调用已失去授权"); } });
  };
  const kept = { withdrawn: false };
  let release!: () => void;
  const answered = new Promise<void>(resolve => { release = resolve; });
  for (const [name, state, expected] of [["a caller lost its authority", lost, "discard"], ["every caller still has it", kept, "deliver"]] as const) {
    const refresh = startSharedRefresh(caller(state), async run => { await answered; await run.settle(); return run.outcome(); });
    assert.equal(refresh.open, true, `${name}: open while undecided`);
    state.withdrawn = state === lost;
    release();
    assert.equal(await refresh.first.catch(() => "failed"), state === lost ? "failed" : expected, name);
    await refresh.done;
    assert.equal(refresh.open, state !== lost, `${name}: ${state === lost ? "closed once the answer is to be dropped" : "still open"}`);
  }
});

test("S-95 whoever joins a refresh while its only caller stops at the last check before it is sent goes on with it", async () => {
  const stopped = new AbortController(), asked = Promise.withResolvers<void>(), checked = Promise.withResolvers<void>();
  const refresh = startSharedRefresh({ signal: stopped.signal, current() {}, beforeEffect: async () => { asked.resolve(); await checked.promise; } },
    async run => { await run.control.beforeEffect(); return "sent"; });
  const first = assert.rejects(refresh.first, { name: "AbortError" });
  await asked.promise;
  const other = refresh.join({ signal: new AbortController().signal, current() {}, beforeEffect: async () => {} });
  stopped.abort(); checked.resolve();
  assert.equal(await other, "sent");
  await first;
});

test("P2-8 S-95 startSharedRefresh closes open synchronously on pre-send cancellation and immediately on rejection", async () => {
  // 1. Pre-send cancellation in beforeEffect closes `open` synchronously before `done` settles.
  const cancelled = new AbortController();
  const checked = Promise.withResolvers<void>();
  let openRightAfterThrow: boolean | undefined;
  const refresh = startSharedRefresh(
    { signal: cancelled.signal, current() {}, beforeEffect: async () => { await checked.promise; } },
    async run => {
      try { await run.control.beforeEffect(); }
      catch (error) { openRightAfterThrow = refresh.open; throw error; }
      return "never";
    },
  );
  assert.equal(refresh.open, true);
  cancelled.abort();
  checked.resolve();
  await assert.rejects(refresh.first, { name: "AbortError" });
  assert.equal(openRightAfterThrow, false, "open closes synchronously when pre-send beforeEffect rejects");
  assert.equal(refresh.open, false);
  await refresh.done;
  assert.equal(refresh.open, false);

  // 2. Any other rejection from `run` also closes `open` immediately when `result` rejects.
  const boom = new Error("provider 500");
  const failing = startSharedRefresh(connectorControl(), async () => { throw boom; });
  await assert.rejects(failing.first, error => error === boom);
  assert.equal(failing.open, false, "open closes when shared refresh rejects so late arrivals never join a failed refresh");
  await failing.done;
  assert.equal(failing.open, false);
});

test("F-hc-06 RAC-1085 two concurrent 401 forced refreshes arriving during beforeEffect still share a single token request", { timeout: 30_000 }, async t => {
  const { home, stored } = await connected(t, false), net = network(t, "Bearer old-access"), port = createPluginConnectionsPort(home);
  const [one, two] = [call(), call()];
  try {
    const readOne = net.holdRead(), first = port.request(target, one.dispatch);
    await readOne.reached;
    const readTwo = net.holdRead(), second = port.request(target, two.dispatch);
    await readTwo.reached;
    // Pause caller one at its forced-refresh beforeEffect before the HTTP token call starts, while caller two also hits 401.
    const beforeRefresh = one.hold();
    readOne.release();
    await beforeRefresh.reached;
    readTwo.release();
    await turn();
    beforeRefresh.release();
    net.answerAll();
    assert.deepEqual([(await first).status, (await second).status], [200, 200]);
    assert.equal(net.refreshes.length, 1, "concurrent forced refreshes share one token request even when joining during beforeEffect");
    assert.deepEqual([stored().access, stored().oauth], ["access-0", "refresh-2"]);
  } finally { net.releaseAll(); }
});

// WUA-06 WUA-07 WUA-08 WUA-09 S-unified-account-session: WORK-02/UAS-09/10/11/25/26/38: one Host owns durable sessions, refresh rotation and local-first logout.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { AccountCallControl, AccountEnvironmentConfig, SessionView, UserView } from "@molis-ai/molis-work-contracts/services/account";
import { createAccountAuthentication, createAccountSessionManager, parseAccountEnvironment, validateAccountContract, type AccountLoginAttempt, type AccountSessionManager, type AccountSessionStorage } from "@molis-ai/molis-work-service-account";

const config = (): AccountEnvironmentConfig => parseAccountEnvironment({
  environmentId: "unified-local", environmentKind: "LOCAL", authOrigin: "http://127.0.0.1:8787", productOrigin: "http://127.0.0.1:4207",
  clientId: "molis-work-unified-local", applicationId: "molis-work-unified-local-app",
  redirectAllowlist: ["http://127.0.0.1:4207/account/callback"], providerMode: "MOCK", deliveryMode: "MOCK",
});
const control = (signal?: AbortSignal): AccountCallControl => ({ assertCurrent() {}, ...(signal ? { signal } : {}) });
const key = () => randomBytes(16).toString("hex");
const json = (data: unknown) => Response.json({ requestId: "request-aaaaaaaa", data });
const unauthorized = () => Response.json({ requestId: "request-aaaaaaaa", error: { code: "SESSION_EXPIRED" } }, { status: 401 });
const stamp = (milliseconds: number) => new Date(milliseconds).toISOString();
function tokensAt(now: number, session?: SessionView) {
  return { accessToken: randomBytes(32).toString("base64url"), refreshToken: randomBytes(32).toString("base64url"), tokenType: "Bearer" as const,
    accessExpiresAt: stamp(now + 900_000), session: session ?? { loginSessionId: "login-aaaaaaaa", applicationId: config().applicationId,
      clientId: config().clientId, authenticatedAt: stamp(now), lastActiveAt: stamp(now), idleExpiresAt: stamp(now + 30 * 86400000),
      absoluteExpiresAt: stamp(now + 90 * 86400000), sessionRevision: 0 } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
class MemoryStore implements AccountSessionStorage {
  record: unknown | null = null;
  readonly writes: unknown[] = [];
  reject: (record: unknown) => boolean = () => false;
  read(): unknown | null { return structuredClone(this.record); }
  write(record: unknown): void {
    if (this.reject(record)) throw new Error("storage unavailable");
    this.record = structuredClone(record); this.writes.push(structuredClone(record));
  }
}
interface Call { path: string; headers: Headers; body: Record<string, unknown>; signal: AbortSignal | null | undefined }
function harness(store = new MemoryStore()) {
  let now = Date.now();
  let tokens = tokensAt(now);
  const user: UserView = { issuer: config().authOrigin, userId: "user-aaaaaaaa", displayName: "Person", email: null, avatarUrl: null, version: 0 };
  const calls: Call[] = [];
  let hook: (call: Call) => Promise<Response | undefined> = async () => undefined;
  const fetcher: typeof fetch = async (url, init) => {
    const call = { path: new URL(String(url)).pathname, headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : {}, signal: init?.signal };
    calls.push(call);
    const overridden = await hook(call); if (overridden) return overridden;
    if (call.path === "/api/v1/auth/token") { tokens = tokensAt(now, tokens.session); return json(tokens); }
    if (call.path === "/api/v1/users/me") return json({ user, session: tokens.session, loginMethods: [], passwordEnabled: false, platformCapabilities: [] });
    if (call.path === "/api/v1/sessions/current/activity") {
      tokens = { ...tokens, session: { ...tokens.session, lastActiveAt: stamp(now), idleExpiresAt: stamp(Math.min(now + 30 * 86400000,
        Date.parse(tokens.session.absoluteExpiresAt))), sessionRevision: tokens.session.sessionRevision } };
      return json(tokens.session);
    }
    if (call.path === "/api/v1/sessions/current/logout") return json({ revokedScope: "CURRENT_LOGIN", status: "REVOKED", loginSessionId: tokens.session.loginSessionId });
    if (call.path === "/api/v1/sessions/logout-all") return json({ revokedScope: "ALL_MOLIS_PRODUCTS", status: "REVOKED" });
    if (call.path === "/api/v1/users/me/profile") return json({ ...user, displayName: call.body.displayName, version: user.version + 1 });
    throw new Error("Unexpected mock path");
  };
  const create = () => createAccountSessionManager(config(), { storage: store, fetch: fetcher, now: () => now });
  const manager = create();
  return { store, calls, manager, create, user, fetcher,
    get tokens() { return structuredClone(tokens); }, get now() { return now; },
    advance(milliseconds: number) { now += milliseconds; },
    replaceTokens(value: ReturnType<typeof tokensAt>) { tokens = value; },
    setHook(value: typeof hook) { hook = value; },
    async login(target: AccountSessionManager = manager) { return target.completeLogin(target.beginLogin(control()), tokens, control()); },
  };
}
const refreshes = (calls: Call[]) => calls.filter(call => call.path === "/api/v1/auth/token");
const logouts = (calls: Call[]) => calls.filter(call => call.path.endsWith("/logout") || call.path.endsWith("/logout-all"));
const stateOf = (record: unknown) => record && typeof record === "object" && "state" in record ? record.state : undefined;

// No browser API accepts these tokens: tests use the trusted Host-only bootstrap port.
test("WORK-02/UAS-25/26: anonymous defaults, trusted bootstrap, safe view and restart preserve the same login", async () => {
  const h = harness();
  assert.deepEqual(await h.manager.readSession(control()), { state: "ANONYMOUS" }); assert.equal(h.calls.length, 0); assert.equal(h.store.record, null);
  const view = await h.login(); assert.equal(view.state, "AUTHENTICATED");
  assert.ok(!JSON.stringify(view).includes(h.tokens.accessToken)); assert.ok(!JSON.stringify(view).includes(h.tokens.refreshToken));
  assert.throws(() => h.manager.beginLogin(control()), { code: "account.conflict", text_key: "workbench.account.error.sign-out-first" });
  const persisted = structuredClone(h.store.record); await h.manager.close(); assert.deepEqual(h.store.record, persisted);
  const resumed = h.create(); assert.equal((await resumed.readSession(control())).state, "AUTHENTICATED");
  assert.equal(refreshes(h.calls).length, 0); assert.equal(logouts(h.calls).length, 0);
  assert.equal(h.calls.filter(call => call.path.endsWith("/activity")).length, 0);
  await resumed.close();
});

test("WORK-02/UAS-11/26: attempts are exclusive, single-use and tied to the original bootstrap identity", async () => {
  const h = harness(), first = h.manager.beginLogin(control()), second = h.manager.beginLogin(control());
  assert.equal(first.signal.aborted, true);
  await assert.rejects(h.manager.completeLogin(first, h.tokens, control()), { code: "account.invalid_request", text_key: "workbench.account.error.login-ended" });
  const forged = { ...second, assertCurrent() { assert.fail("foreign attempt must never run"); } };
  await assert.rejects(h.manager.completeLogin(forged, h.tokens, control()), { code: "account.invalid_request" });
  await assert.rejects(h.manager.completeLogin(second, { ...h.tokens, session: { ...h.tokens.session, clientId: "another-client" } }, control()), { code: "account.upstream_invalid" });
  await assert.rejects(h.manager.completeLogin(second, h.tokens, control()), { code: "account.invalid_request" });
  const third = h.manager.beginLogin(control());
  h.setHook(async call => call.path.endsWith("/me") ? json({ user: h.user, session: { ...h.tokens.session, loginSessionId: "another-login" }, loginMethods: [], passwordEnabled: false, platformCapabilities: [] }) : undefined);
  await assert.rejects(h.manager.completeLogin(third, h.tokens, control()), { code: "account.forbidden" });
  assert.equal(h.store.record, null); await h.manager.close();
});

test("WORK-02/UAS-09/26: refresh is single-flight, burns the old refresh before dispatch, and retains activity deadlines", async () => {
  const h = harness(); await h.login(); const before = h.tokens, entered = deferred<void>(), release = deferred<void>(); h.advance(901_000);
  h.setHook(async call => { if (call.path.endsWith("/token")) {
    assert.equal(stateOf(h.store.record), "REFRESHING");
    assert.ok(!JSON.stringify(h.store.record).includes(before.refreshToken)); assert.ok(!JSON.stringify(h.store.record).includes(before.accessToken));
    assert.equal(call.body.refreshToken, before.refreshToken); assert.equal(call.headers.has("authorization"), false);
    entered.resolve(); await release.promise;
  } return undefined; });
  const one = h.manager.readSession(control()); await entered.promise;
  const two = h.manager.readSession(control()); release.resolve();
  const views = await Promise.all([one, two]); assert.ok(views.every(view => view.state === "AUTHENTICATED"));
  assert.equal(refreshes(h.calls).length, 1); assert.equal(h.tokens.session.lastActiveAt, before.session.lastActiveAt);
  assert.equal(h.tokens.session.idleExpiresAt, before.session.idleExpiresAt); assert.equal(h.tokens.session.absoluteExpiresAt, before.session.absoluteExpiresAt);
  assert.notEqual(h.tokens.refreshToken, before.refreshToken); await h.manager.close();
});

test("WORK-02/UAS-09/26: concurrent server-expired access responses cause only one rotation even when local expiry looks valid", async () => {
  const h = harness(); await h.login(); const oldAccess = h.tokens.accessToken;
  const oldReads = deferred<void>(), late401 = deferred<void>(); let reads = 0;
  h.setHook(async call => {
    if (call.path.endsWith("/users/me") && call.headers.get("authorization") === `Bearer ${oldAccess}`) {
      const ordinal = ++reads; if (ordinal === 2) oldReads.resolve(); await oldReads.promise;
      if (ordinal === 2) await late401.promise;
      return unauthorized();
    }
    return undefined;
  });
  const first = h.manager.readSession(control()), second = h.manager.readSession(control());
  await first; late401.resolve(); assert.equal((await second).state, "AUTHENTICATED");
  assert.equal(refreshes(h.calls).length, 1); await h.manager.close();
});

test("WORK-02/UAS-09/25/26: uncertain refresh is never replayed, including after restart, and offline cache cannot manage accounts", async () => {
  const h = harness(); await h.login(); const oldRefresh = h.tokens.refreshToken; h.advance(901_000);
  h.setHook(async call => { if (call.path.endsWith("/token")) throw new Error("response lost after consumption"); return undefined; });
  assert.deepEqual(await h.manager.readSession(control()), { state: "OFFLINE_CACHED", user: h.user });
  assert.equal(refreshes(h.calls).length, 1); assert.ok(!JSON.stringify(h.store.record).includes(oldRefresh));
  await h.manager.close(); const restored = h.create();
  assert.deepEqual(await restored.readSession(control()), { state: "OFFLINE_CACHED", user: h.user });
  await assert.rejects(restored.invoke("updateProfile", { body: { displayName: "Changed", expectedVersion: 0 }, idempotencyKey: key() }, control()), { code: "account.login_required" });
  await assert.rejects(restored.activity({ eventId: "event-aaaaaaaa", kind: "OPEN" }, control()), { code: "account.login_required" });
  assert.equal(refreshes(h.calls).length, 1); await restored.close();
});

test("WORK-02/UAS-09/26: failed storage after refresh cannot restore or replay consumed credentials", async () => {
  const h = harness(); await h.login(); h.advance(901_000);
  h.store.reject = record => stateOf(record) === "ACTIVE";
  assert.equal((await h.manager.readSession(control())).state, "OFFLINE_CACHED");
  assert.equal(stateOf(h.store.record), "REFRESHING"); await h.manager.close(); h.store.reject = () => false;
  const restored = h.create(); assert.equal((await restored.readSession(control())).state, "OFFLINE_CACHED");
  assert.equal(refreshes(h.calls).length, 1); await restored.close();
});

test("WORK-02/UAS-09/26: one cancelled refresh waiter does not cancel another caller", async () => {
  const h = harness(); await h.login(); h.advance(901_000); const entered = deferred<void>(), release = deferred<void>(), cancelled = new AbortController();
  h.setHook(async call => { if (call.path.endsWith("/token")) { entered.resolve(); await release.promise; } return undefined; });
  const first = h.manager.readSession(control(cancelled.signal)); const rejected = assert.rejects(first, { code: "account.cancelled" }); await entered.promise;
  const second = h.manager.readSession(control()); cancelled.abort(); release.resolve();
  await rejected; assert.equal((await second).state, "AUTHENTICATED"); assert.equal(refreshes(h.calls).length, 1); await h.manager.close();
});

// User decision, 2026-12-21 (D-04): closing or reloading a page does not affect the renewal of the sign-in.
test("WORK-02/UAS-09/26: when all refresh callers leave the rotation finishes and the next caller is still signed in", async () => {
  const h = harness(); await h.login(); h.advance(901_000); const entered = deferred<void>(), release = deferred<void>(), cancelled = new AbortController();
  h.setHook(async call => { if (call.path.endsWith("/token")) { entered.resolve(); await release.promise; } return undefined; });
  const first = h.manager.readSession(control(cancelled.signal)); const rejected = assert.rejects(first, { code: "account.cancelled" });
  await entered.promise; cancelled.abort(); await rejected; release.resolve();
  await new Promise(resolve => setTimeout(resolve, 20)); // nobody waits for it any more
  assert.equal(stateOf(h.store.record), "ACTIVE");
  assert.equal((await h.manager.readSession(control())).state, "AUTHENTICATED"); await h.manager.close();
  const restored = h.create(); assert.equal((await restored.readSession(control())).state, "AUTHENTICATED");
  assert.equal(refreshes(h.calls).length, 1, "the single-use refresh token is spent once"); await restored.close();
});

test("WORK-02/UAS-09/38: only explicit activity extends idle expiry and the original absolute bound remains fixed", async () => {
  const h = harness(); await h.login(); const original = h.tokens.session; h.advance(86400000);
  const activity = await h.manager.activity({ eventId: "event-aaaaaaaa", kind: "INTERACT" }, control());
  assert.equal(activity.absoluteExpiresAt, original.absoluteExpiresAt); assert.ok(Date.parse(activity.idleExpiresAt) > Date.parse(original.idleExpiresAt));
  assert.equal(h.calls.filter(call => call.path.endsWith("/activity")).length, 1);
  h.advance(91 * 86400000); assert.deepEqual(await h.manager.readSession(control()), { state: "EXPIRED" });
  assert.equal(stateOf(h.store.record), "EXPIRED"); await h.manager.close();
});

test("WORK-02/UAS-10/26: logout clears durable credentials before contacting Auth, shares in-flight result and keeps its receipt across restart", async () => {
  const h = harness(); await h.login(); const credentials = h.tokens, entered = deferred<void>(), release = deferred<void>(), idempotencyKey = key();
  h.setHook(async call => { if (call.path.endsWith("/logout")) {
    assert.equal(stateOf(h.store.record), "EMPTY"); assert.ok(!JSON.stringify(h.store.record).includes(credentials.accessToken));
    assert.ok(!JSON.stringify(h.store.record).includes(credentials.refreshToken)); assert.equal(call.headers.get("authorization"), `Bearer ${credentials.accessToken}`);
    assert.deepEqual(call.body, {}); entered.resolve(); await release.promise;
  } return undefined; });
  const first = h.manager.logout("CURRENT_LOGIN", idempotencyKey, control()); await entered.promise;
  const second = h.manager.logout("CURRENT_LOGIN", idempotencyKey, control());
  assert.deepEqual(await h.manager.readSession(control()), { state: "ANONYMOUS" });
  assert.throws(() => h.manager.beginLogin(control()), { code: "account.conflict", text_key: "workbench.account.error.signing-out" });
  await assert.rejects(h.manager.logout("ALL_MOLIS_PRODUCTS", key(), control()), { code: "account.conflict", text_key: "workbench.account.error.signing-out", details: { reason: "busy" } }); release.resolve();
  assert.deepEqual(await first, { localCleared: true, remoteRevocation: "CONFIRMED" }); assert.deepEqual(await second, await first);
  assert.equal(logouts(h.calls).length, 1); assert.ok(!JSON.stringify(h.store.record).includes(idempotencyKey));
  await h.manager.close(); const restored = h.create(); assert.deepEqual(await restored.logout("CURRENT_LOGIN", idempotencyKey, control()), await first);
  assert.equal(logouts(h.calls).length, 1); await restored.close();
});

test("WORK-02/UAS-10/26: global logout uses an unused refresh proof without Bearer after access expiry", async () => {
  const h = harness(); await h.login(); const credentials = h.tokens; h.advance(901_000);
  const result = await h.manager.logout("ALL_MOLIS_PRODUCTS", key(), control()); assert.equal(result.remoteRevocation, "CONFIRMED");
  const sent = logouts(h.calls)[0]; assert.equal(sent.path, "/api/v1/sessions/logout-all"); assert.equal(sent.headers.has("authorization"), false);
  assert.deepEqual(sent.body, { refreshProof: { clientId: config().clientId, refreshToken: credentials.refreshToken } });
  assert.equal(refreshes(h.calls).length, 0); await h.manager.close();
});

test("WORK-02/UAS-10/26: server-expired Bearer can fall back to refresh proof in a separate logout request", async () => {
  const h = harness(); await h.login();
  h.setHook(async call => call.path.endsWith("/logout") && call.headers.has("authorization") ? unauthorized() : undefined);
  assert.equal((await h.manager.logout("CURRENT_LOGIN", key(), control())).remoteRevocation, "CONFIRMED");
  const sent = logouts(h.calls); assert.equal(sent.length, 2); assert.equal(sent[0].headers.has("authorization"), true);
  assert.equal(sent[1].headers.has("authorization"), false); assert.ok("refreshProof" in sent[1].body); await h.manager.close();
});

test("WORK-02/UAS-10/26: failed durable clear never reports success and a same-key retry can finish without allowing another login", async () => {
  const h = harness(); await h.login(); const idempotencyKey = key(); h.store.reject = record => stateOf(record) === "EMPTY";
  await assert.rejects(h.manager.logout("CURRENT_LOGIN", idempotencyKey, control()), { code: "account.unavailable", text_key: "common.error.account-credential-store" });
  assert.equal(logouts(h.calls).length, 0);
  assert.throws(() => h.manager.beginLogin(control()), { code: "account.conflict", text_key: "workbench.account.error.sign-out-incomplete" });
  await assert.rejects(h.manager.logout("ALL_MOLIS_PRODUCTS", key(), control()), {
    code: "account.conflict", text_key: "workbench.account.error.sign-out-incomplete", details: { reason: "busy" },
  });
  assert.deepEqual(await h.manager.readSession(control()), { state: "ANONYMOUS" });
  h.store.reject = () => false; assert.equal((await h.manager.logout("CURRENT_LOGIN", idempotencyKey, control())).remoteRevocation, "CONFIRMED");
  assert.equal(stateOf(h.store.record), "EMPTY"); await h.manager.close();
});

test("WORK-02/UAS-10/26: logout racing a consumed refresh revokes its late new proof without persisting returned tokens", async () => {
  const h = harness(); await h.login(); const old = h.tokens; h.advance(901_000);
  const entered = deferred<void>(), release = deferred<void>();
  h.setHook(async call => {
    if (call.path.endsWith("/token")) { entered.resolve(); await release.promise; }
    if (call.path.endsWith("/logout") && JSON.stringify(call.body).includes(old.refreshToken)) return unauthorized();
    return undefined;
  });
  const read = h.manager.readSession(control()); const rejected = assert.rejects(read, { code: "account.conflict" }); await entered.promise;
  const logout = h.manager.logout("CURRENT_LOGIN", key(), control());
  assert.equal(stateOf(h.store.record), "EMPTY"); release.resolve();
  assert.equal((await logout).remoteRevocation, "CONFIRMED"); await rejected;
  assert.equal(logouts(h.calls).length, 2); assert.equal(stateOf(h.store.record), "EMPTY");
  assert.ok(!JSON.stringify(h.store.writes).includes(h.tokens.refreshToken)); await h.manager.close();
});

test("WORK-02/UAS-10/26: offline logout stays anonymous and stale callbacks cannot overwrite a later login", async () => {
  const h = harness(); await h.login(); h.setHook(async call => { if (call.path.endsWith("/logout")) throw new Error("offline"); return undefined; });
  assert.deepEqual(await h.manager.logout("CURRENT_LOGIN", key(), control()), { localCleared: true, remoteRevocation: "UNCONFIRMED" });
  const entered = deferred<void>(), release = deferred<void>(); let first = true;
  h.setHook(async call => { if (call.path.endsWith("/me") && first) { first = false; entered.resolve(); await release.promise; } return undefined; });
  const attempt = h.manager.beginLogin(control()), oldCompletion = h.manager.completeLogin(attempt, h.tokens, control());
  const rejected = assert.rejects(oldCompletion, { code: "account.conflict" }); await entered.promise; const current = h.manager.beginLogin(control());
  await h.manager.completeLogin(current, h.tokens, control()); const saved = structuredClone(h.store.record); release.resolve(); await rejected;
  assert.deepEqual(h.store.record, saved); await h.manager.close();
});

test("WORK-02/UAS-11/26: unknown durable records, extra fields and another environment are rejected without transport", async () => {
  const h = harness(); await h.login(); const good = h.store.record; await h.manager.close();
  assert.ok(good && typeof good === "object");
  for (const raw of [{ ...good, version: 0 }, { ...good, binding: "other-home" }, { ...good, extra: true }, { ...good, state: "UNKNOWN" }]) {
    const store = new MemoryStore(); store.record = raw; const bad = harness(store);
    await assert.rejects(bad.manager.readSession(control()), { code: "account.unavailable" }); assert.equal(bad.calls.length, 0); await bad.manager.close();
  }
});

test("WORK-02/UAS-25/26: cached identity never authorizes management and a write 401 is not automatically replayed", async () => {
  const h = harness(); await h.login();
  for (const operation of ["exchangeToken", "logoutCurrent", "recordActivity", "createTransaction"])
    await assert.rejects(h.manager.invoke(operation, {}, control()), { code: "account.invalid_request" });
  assert.ok((await h.manager.invoke("getMe", {}, control())).data);
  h.setHook(async call => { if (call.path.endsWith("/users/me")) throw new Error("offline"); return undefined; });
  assert.equal((await h.manager.readSession(control())).state, "OFFLINE_CACHED");
  await assert.rejects(h.manager.invoke("updateProfile", { body: { displayName: "Changed", expectedVersion: 0 }, idempotencyKey: key() }, control()), { code: "account.unavailable" });
  assert.equal(h.calls.filter(call => call.path.endsWith("/profile")).length, 0);
  h.setHook(async call => call.path.endsWith("/profile") ? unauthorized() : undefined);
  await assert.rejects(h.manager.invoke("updateProfile", { body: { displayName: "Changed", expectedVersion: 0 }, idempotencyKey: key() }, control()), {
    code: "account.login_required", text_key: "common.error.account-session-expired",
  });
  assert.equal(h.calls.filter(call => call.path.endsWith("/profile")).length, 1); assert.equal(refreshes(h.calls).length, 0); await h.manager.close();
});

test("A password sign-in refused with 401 names the incorrect credentials, even though it shares the expired session code", async () => {
  const h = harness(), auth = createAccountAuthentication(config(), h.manager, h.fetcher);
  h.setHook(async call => call.path === "/api/v1/auth/login/password"
    ? Response.json({ requestId: "request-aaaaaaaa", error: { code: "INVALID_CREDENTIALS" } }, { status: 401 }) : undefined);
  await assert.rejects(auth.loginPassword({ identifier: "person@example.test", password: key() }, control()), {
    code: "account.login_required", kind: "forbidden", text_key: "workbench.account.email-password-code-incorrect-please-try-again",
    details: { authCode: "INVALID_CREDENTIALS", requestId: "request-aaaaaaaa" },
  });
  assert.equal((await h.manager.readSession(control())).state, "ANONYMOUS");
  auth.close();
  await h.manager.close();
});

test("WUA-06 WUA-09: beginLogin keeps its original cancellation and authority even if completion provides another control", async () => {
  for (const kind of ["cancel", "withdraw"] as const) {
    const h = harness(), source = new AbortController(); let allowed = true;
    const original = { signal: source.signal, assertCurrent() { if (!allowed) throw new Error("permission withdrawn"); } };
    const attempt = h.manager.beginLogin(original);
    if (kind === "cancel") source.abort(); else allowed = false;
    await assert.rejects(h.manager.completeLogin(attempt, h.tokens, control()), kind === "cancel" ? { code: "account.cancelled" } : { message: "permission withdrawn" });
    assert.equal(h.store.record, null); assert.equal(logouts(h.calls).length, 1);
    assert.equal(h.calls.filter(call => call.path.endsWith("/me")).length, 0); await h.manager.close();
  }
});

test("WUA-08 WUA-09: rejected late bootstrap revokes only its own issued login and cannot restore logged-out state", async () => {
  const h = harness(), entered = deferred<void>(), release = deferred<void>();
  h.setHook(async call => { if (call.path.endsWith("/me")) { entered.resolve(); await release.promise; } return undefined; });
  const completion = h.manager.completeLogin(h.manager.beginLogin(control()), h.tokens, control());
  const rejected = assert.rejects(completion, { code: "account.conflict" }); await entered.promise;
  await h.manager.logout("CURRENT_LOGIN", key(), control()); release.resolve(); await rejected;
  assert.equal(logouts(h.calls).length, 1); assert.equal(logouts(h.calls)[0].path, "/api/v1/sessions/current/logout");
  assert.deepEqual(await h.manager.readSession(control()), { state: "ANONYMOUS" }); assert.equal(stateOf(h.store.record), "EMPTY"); await h.manager.close();
});


test("WUA-07 WUA-09: out-of-order explicit activity responses cannot roll back the stored idle deadline", async () => {
  const h = harness(); await h.login(); const original = h.tokens;
  const entered = deferred<void>(), release = deferred<void>();
  const earlier = { ...original.session, lastActiveAt: stamp(h.now + 1000), idleExpiresAt: stamp(h.now + 30 * 86400000 + 1000) };
  const later = { ...original.session, lastActiveAt: stamp(h.now + 2000), idleExpiresAt: stamp(h.now + 30 * 86400000 + 2000) };
  h.setHook(async call => {
    if (!call.path.endsWith("/activity")) return undefined;
    if (call.body.eventId === "event-earlier") { entered.resolve(); await release.promise; return json(earlier); }
    h.replaceTokens({ ...original, session: later }); return json(later);
  });
  const first = h.manager.activity({ eventId: "event-earlier", kind: "INTERACT" }, control()); await entered.promise;
  await h.manager.activity({ eventId: "event-later", kind: "INTERACT" }, control()); release.resolve(); await first;
  assert.match(JSON.stringify(h.store.record), /"sessionRevision":0/u);
  assert.ok(JSON.stringify(h.store.record).includes(later.idleExpiresAt)); await h.manager.close();
});


test("WUA-08 WUA-09 S-unified-account-session: completion after cancellation or logout cleans issued tokens before any identity query", async () => {
  for (const action of ["cancel", "logout", "completion-cancelled"] as const) {
    const h = harness(), attempt = h.manager.beginLogin(control()), completion = new AbortController();
    assert.equal(Object.isFrozen(attempt), true);
    if (action === "cancel") h.manager.cancelLogin(attempt);
    else if (action === "logout") await h.manager.logout("CURRENT_LOGIN", key(), control());
    else completion.abort();
    const before = structuredClone(h.store.record);
    await assert.rejects(h.manager.completeLogin(attempt, h.tokens, control(completion.signal)), { code: action === "completion-cancelled" ? "account.cancelled" : "account.invalid_request" });
    assert.equal(logouts(h.calls).length, 1); assert.equal(h.calls.filter(call => call.path.endsWith("/me")).length, 0);
    assert.deepEqual(h.store.record, before); assert.deepEqual(await h.manager.readSession(control()), { state: "ANONYMOUS" });
    await h.manager.close();
  }
});

test("WUA-08 WUA-09 S-unified-account-session: forged attempts and malformed tokens cannot initiate cleanup revocation", async () => {
  const h = harness(), real = h.manager.beginLogin(control()); h.manager.cancelLogin(real);
  const forged = { ...real, assertCurrent() { assert.fail("forged attempts must not run"); } };
  await assert.rejects(h.manager.completeLogin(forged, h.tokens, control()), { code: "account.invalid_request" });
  await assert.rejects(h.manager.completeLogin(real, { ...h.tokens, session: { ...h.tokens.session, clientId: "other-client" } }, control()), { code: "account.upstream_invalid" });
  assert.equal(h.calls.length, 0); assert.equal(h.store.record, null); await h.manager.close();
});

test("WUA-08 WUA-09 WUA-34 S-unified-account-session: duplicate or superseded completion cannot revoke an already adopted login", async () => {
  const h = harness(), superseded = h.manager.beginLogin(control()), adopted = h.manager.beginLogin(control());
  await h.manager.completeLogin(adopted, h.tokens, control()); const saved = structuredClone(h.store.record);
  await assert.rejects(h.manager.completeLogin(adopted, h.tokens, control()), { code: "account.invalid_request" });
  await assert.rejects(h.manager.completeLogin(superseded, h.tokens, control()), { code: "account.invalid_request" });
  assert.equal(logouts(h.calls).length, 0); assert.deepEqual(h.store.record, saved);
  assert.equal((await h.manager.readSession(control())).state, "AUTHENTICATED"); await h.manager.close();
});

test("F-horiz-runtime-28: finished management transactions evict cleanly for new logins and capacity conflict cancels its login attempt", async t => {
  const h = harness();
  const auth = createAccountAuthentication(config(), h.manager, h.fetcher);
  let seq = 0;
  h.setHook(async call => {
    if (call.path === "/api/v1/users/me/reauthentications") {
      return json({ transactionId: `reauth-${String(++seq).padStart(8, "0")}`, status: "VERIFIED", nextStep: "COMPLETE", expiresAt: stamp(h.now + 600_000) });
    }
    if (call.path.startsWith("/api/v1/auth/transactions/") && call.path.endsWith("/complete")) {
      return json({ kind: "OPERATION_PROOF", operationProof: `proof-${"a".repeat(32)}`, expiresAt: stamp(h.now + 600_000) });
    }
    if (call.path === "/api/v1/users/me/password/change") {
      return json({ passwordChanged: true, keptLoginSessionId: h.tokens.session.loginSessionId, session: h.tokens.session });
    }
    if (call.path === "/api/v1/auth/transactions") {
      return json({ transactionId: `login-${String(++seq).padStart(8, "0")}`, status: "PENDING", nextStep: "REQUEST_CHALLENGE", expiresAt: stamp(h.now + 600_000) });
    }
    return undefined;
  });
  await h.login();
  for (let i = 0; i < 32; i++) {
    const tx = await auth.reauthenticate({ method: "EMAIL_PASSWORD", operation: "CHANGE_PASSWORD", target: { kind: "PASSWORD" } }, control());
    await auth.submit(tx.handle, { step: "COMPLETE" }, control());
    await auth.mutate("password", { reauthHandle: tx.handle, newPassword: ["new", "password", "1234"].join("-"), expectedVersion: 0 }, key(), control());
  }
  await h.manager.logout("CURRENT_LOGIN", key(), control());
  const nextLogin = await auth.create({ purpose: "LOGIN", method: "EMAIL_CODE" }, control());
  assert.equal(nextLogin.status, "PENDING");
  auth.close();
  await h.manager.close();

  const h2 = harness();
  const auth2 = createAccountAuthentication(config(), h2.manager, h2.fetcher);
  let seq2 = 0;
  h2.setHook(async call => {
    if (call.path === "/api/v1/users/me/reauthentications") {
      return json({ transactionId: `open-${String(++seq2).padStart(8, "0")}`, status: "VERIFIED", nextStep: "COMPLETE", expiresAt: stamp(h2.now + 600_000) });
    }
    return undefined;
  });
  await h2.login();
  for (let i = 0; i < 32; i++) {
    await auth2.reauthenticate({ method: "EMAIL_PASSWORD", operation: "CHANGE_PASSWORD", target: { kind: "PASSWORD" } }, control());
  }
  await h2.manager.logout("CURRENT_LOGIN", key(), control());
  let leaked: AccountLoginAttempt | undefined;
  const origBegin = h2.manager.beginLogin.bind(h2.manager);
  t.mock.method(h2.manager, "beginLogin", (callControl: AccountCallControl) => {
    leaked = origBegin(callControl);
    return leaked;
  });
  await assert.rejects(auth2.create({ purpose: "LOGIN", method: "EMAIL_CODE" }, control()), { code: "account.conflict", text_key: "workbench.account.error.too-many-verifications" });
  assert.ok(leaked);
  assert.equal(leaked.signal.aborted, true, "capacity conflict must cancel the freshly begun login attempt");
  assert.equal(h2.calls.filter(call => call.path === "/api/v1/auth/transactions").length, 0);
  auth2.close();
  await h2.manager.close();
});

test("F-horiz-runtime-28: authentication invoke racing with logout during rotation never returns a credential or account.unavailable", async () => {
  const h = harness();
  await h.login();
  const authSession = await h.manager.authentication(control());
  const refreshEntered = deferred<void>(), refreshRelease = deferred<void>();
  h.setHook(async call => {
    if (call.path.endsWith("/token")) {
      refreshEntered.resolve();
      await refreshRelease.promise;
    }
    return undefined;
  });

  let logoutPromise: Promise<unknown> | undefined;
  let readRejected: Promise<unknown> | undefined;
  const invokePromise = authSession.invoke(
    "createReauthentication",
    {
      body: {
        clientId: config().clientId,
        redirectUri: config().redirectAllowlist[0],
        state: "state-".padEnd(32, "a"),
        method: "EMAIL_PASSWORD",
        codeChallenge: "challenge-".padEnd(43, "a"),
        codeChallengeMethod: "S256",
        initiatorChallenge: "initiator-".padEnd(43, "a"),
        operation: "CHANGE_PASSWORD",
        target: { kind: "PASSWORD" },
      },
    },
    {
      assertCurrent() {},
      async beforeEffect() {
        h.advance(901_000);
        readRejected = assert.rejects(h.manager.readSession(control()), { code: "account.conflict" });
        await refreshEntered.promise;
        logoutPromise = h.manager.logout("CURRENT_LOGIN", key(), control());
      },
    },
  );
  await assert.rejects(invokePromise, (error: { code?: string }) => {
    assert.notEqual(error.code, "account.unavailable");
    assert.ok(["account.cancelled", "account.conflict", "account.login_required"].includes(String(error.code)));
    return true;
  });
  refreshRelease.resolve();
  await logoutPromise;
  await readRejected;
  assert.equal(h.calls.filter(call => call.path === "/api/v1/users/me/reauthentications").length, 0);
  await h.manager.close();
});

test("BLIND-10 C-11: a login that ran out keeps its person on this computer, one Auth ended earlier does not; the public view stays EXPIRED, and nothing is sent after it", async () => {
  const userOf = (record: unknown) => record && typeof record === "object" && "user" in record ? record.user : undefined;
  // Past its own time, read locally: the person stays.
  const clock = harness(); await clock.login();
  clock.advance(91 * 86400000);
  assert.deepEqual(await clock.manager.readSession(control()), { state: "EXPIRED" }, "the public AccountView is unchanged");
  assert.equal(stateOf(clock.store.record), "EXPIRED"); assert.deepEqual(userOf(clock.store.record), clock.user);
  assert.deepEqual(clock.manager.localOwner(), clock.user);
  const sent = clock.calls.length, restarted = clock.create();
  assert.deepEqual(restarted.localOwner(), clock.user, "a restart still knows whose computer this is");
  assert.deepEqual(await restarted.readSession(control()), { state: "EXPIRED" });
  await assert.rejects(restarted.accessToken(control()), { code: "account.login_required" });
  await assert.rejects(restarted.invoke("getMe", {}, control()), { code: "account.login_required" });
  assert.equal(clock.calls.length, sent, "an expired login asks Auth nothing: every token, account call included, stops here");
  await restarted.logout("CURRENT_LOGIN", key(), control());
  assert.equal(restarted.localOwner(), null, "logout forgets the person");
  await restarted.close(); await clock.manager.close();
  // Auth answers every ended login with the same 401 SESSION_EXPIRED (revoked on another device, account disabled, signed out
  // everywhere, or simply out of time). Refused before the login's own end time, someone ended it: the person leaves this computer.
  const refused = harness(); await refused.login();
  refused.setHook(async call => call.path === "/api/v1/auth/token" ? unauthorized() : undefined);
  refused.advance(900_001);
  assert.deepEqual(await refused.manager.readSession(control()), { state: "EXPIRED" });
  assert.equal(stateOf(refused.store.record), "EXPIRED"); assert.equal(userOf(refused.store.record), undefined);
  assert.equal(refused.manager.localOwner(), null, "a refused refresh before the end: nobody owns this computer's account any more");
  assert.equal(refused.create().localOwner(), null, "not after a restart either");
  await refused.manager.close();
  const read = harness(); await read.login();
  read.setHook(async call => call.path === "/api/v1/users/me" ? unauthorized() : undefined);
  assert.deepEqual(await read.manager.readSession(control()), { state: "EXPIRED" });
  assert.equal(read.manager.localOwner(), null, "a refused session read before the end: the same");
  await read.manager.close();
  assert.equal(harness().manager.localOwner(), null, "nobody signed in");
});

test("BLIND-10 C-11: a clock running behind Auth cannot tell an ended login from one that ran out, so it takes the safe side and leaves", async () => {
  // This computer believes the login has a minute left; Auth, on its own clock, says it has ended (the same 401 SESSION_EXPIRED it
  // sends for a revoked device). That cannot be told apart from someone ending it, so the person leaves, as for a revoked login.
  const h = harness(); await h.login();
  h.advance(30 * 86400000 - 60_000);
  h.setHook(async call => call.path === "/api/v1/auth/token" || call.path === "/api/v1/users/me" ? unauthorized() : undefined);
  assert.deepEqual(await h.manager.readSession(control()), { state: "EXPIRED" });
  assert.equal(h.manager.localOwner(), null, "refused before this computer's own end time: the person leaves");
  await h.manager.close();
  // One minute later on this computer's clock the same refusal is the login simply running out: the person stays.
  const late = harness(); await late.login();
  late.advance(30 * 86400000 + 60_000);
  assert.deepEqual(await late.manager.readSession(control()), { state: "EXPIRED" });
  assert.deepEqual(late.manager.localOwner(), late.user);
  await late.manager.close();
});

test("BLIND-10: an Auth service that never answers reads as offline after the one account wait, with the login kept", async () => {
  const h = harness(); await h.login();
  let hung: AbortSignal | null | undefined;
  h.setHook(call => call.path === "/api/v1/users/me" ? new Promise<Response>((_, reject) => {
    hung = call.signal; call.signal?.addEventListener("abort", () => reject(call.signal?.reason), { once: true });
  }) : Promise.resolve(undefined));
  assert.deepEqual(await h.manager.readSession(control()), { state: "OFFLINE_CACHED", user: h.user });
  assert.equal(hung?.aborted, true, "the request was given up, not left hanging");
  assert.equal(stateOf(h.store.record), "ACTIVE", "giving up on Auth ends nothing");
  await h.manager.close();
});

test("T3 cached access stays local until the inclusive 30-second rotation boundary", async () => {
  const h = harness();
  await h.login();
  const manager = h.manager;
  try {
    const old = h.tokens.accessToken;
    h.advance(869_999);
    h.calls.length = 0;
    const cached = await Promise.all(Array.from({length: 8}, () => manager.accessToken(control())));
    assert.deepEqual(cached, Array(8).fill(old));
    assert.deepEqual(h.calls.map(call => call.path), []);

    h.advance(1);
    const rotated = await Promise.all(Array.from({length: 8}, () => manager.accessToken(control())));
    assert.notEqual(h.tokens.accessToken, old);
    assert.deepEqual(rotated, Array(8).fill(h.tokens.accessToken));
    assert.deepEqual(h.calls.map(call => call.path), ["/api/v1/auth/token"]);
    const restarted = h.create();
    try { assert.equal(await restarted.accessToken(control()), h.tokens.accessToken); }
    finally { await restarted.close(); }
  } finally { await manager.close(); }
});

test("T3 concurrent and delayed 401s rotate only the rejected credential", async () => {
  const h = harness();
  await h.login();
  try {
    const rejected = h.tokens.accessToken;
    h.calls.length = 0;
    const tokens = await Promise.all(Array.from({length: 8}, () => h.manager.accessToken(control(), rejected)));
    const current = await h.manager.accessToken(control(), rejected);
    assert.notEqual(current, rejected);
    assert.deepEqual(tokens, Array(8).fill(current));
    assert.deepEqual(h.calls.map(call => call.path), ["/api/v1/auth/token"]);
  } finally { await h.manager.close(); }
});

test("a late session read returns the same newer profile that remains stored", async t => {
  const h = harness();
  t.after(() => h.manager.close());
  await h.login();
  const entered = deferred<void>(), release = deferred<void>();
  let held = false;
  h.setHook(async call => {
    if (call.path !== "/api/v1/users/me") return;
    const version = held ? 2 : 1;
    if (!held) { held = true; entered.resolve(); await release.promise; }
    return json({ user: { ...h.user, version }, session: h.tokens.session, loginMethods: [], passwordEnabled: false, platformCapabilities: [] });
  });
  const first = h.manager.readSession(control());
  await entered.promise;
  const second = await h.manager.readSession(control());
  release.resolve();
  const late = await first;
  assert.ok(second.state === "AUTHENTICATED" && late.state === "AUTHENTICATED");
  assert.equal(second.user.version, 2);
  assert.equal(late.user.version, 2);
  assert.equal(h.manager.localOwner()?.version, 2);
});

test("P1-22 transient network error during refresh recovers cleanly to EXPIRED once Auth is reachable, preserves localOwner, and allows re-login without replaying burned refresh", async () => {
  const h = harness();
  await h.login();
  h.advance(901_000);
  let online = false;
  h.setHook(async call => {
    if (!online) throw new Error("network unreachable");
    if (call.path === "/api/v1/auth/capabilities") {
      return json({ methods: ["ACCOUNT_PASSWORD", "EMAIL_CODE"] });
    }
    return undefined;
  });

  // 1. Offline during refresh: returns OFFLINE_CACHED and burns refresh token without replay (UAS-09).
  assert.deepEqual(await h.manager.readSession(control()), { state: "OFFLINE_CACHED", user: h.user });
  assert.equal(refreshes(h.calls).length, 1);

  // 2. Still offline on retry: remains OFFLINE_CACHED and never replays the consumed refresh token.
  assert.deepEqual(await h.manager.readSession(control()), { state: "OFFLINE_CACHED", user: h.user });
  assert.equal(refreshes(h.calls).length, 1);

  // 3. Network recovers: readSession probes unauthenticated capabilities, transitions to EXPIRED keeping localOwner so UI shows "Sign in again".
  online = true;
  assert.deepEqual(await h.manager.readSession(control()), { state: "EXPIRED" });
  assert.equal(stateOf(h.store.record), "EXPIRED");
  assert.deepEqual(h.manager.localOwner(), h.user, "localOwner stays intact so local personal space is preserved");
  assert.equal(refreshes(h.calls).length, 1, "burned refresh token is never replayed");

  // 4. Re-login succeeds cleanly from EXPIRED back to AUTHENTICATED.
  const freshTokens = tokensAt(h.now);
  h.replaceTokens(freshTokens);
  const recovered = await h.manager.completeLogin(h.manager.beginLogin(control()), freshTokens, control());
  assert.equal(recovered.state, "AUTHENTICATED");
  assert.equal((await h.manager.readSession(control())).state, "AUTHENTICATED");
  await h.manager.close();

  // 5. Same recovery works across restart from persisted OFFLINE state.
  const h2 = harness();
  await h2.login();
  h2.advance(901_000);
  let online2 = false;
  h2.setHook(async call => {
    if (!online2) throw new Error("offline");
    if (call.path === "/api/v1/auth/capabilities") {
      return json({ methods: ["ACCOUNT_PASSWORD"] });
    }
    return undefined;
  });
  assert.deepEqual(await h2.manager.readSession(control()), { state: "OFFLINE_CACHED", user: h2.user });
  await h2.manager.close();
  const restarted = h2.create();
  assert.deepEqual(await restarted.readSession(control()), { state: "OFFLINE_CACHED", user: h2.user });
  online2 = true;
  assert.deepEqual(await restarted.readSession(control()), { state: "EXPIRED" });
  assert.deepEqual(restarted.localOwner(), h2.user);
  assert.equal(refreshes(h2.calls).length, 1);
  const fresh2 = tokensAt(h2.now);
  h2.replaceTokens(fresh2);
  assert.equal((await restarted.completeLogin(restarted.beginLogin(control()), fresh2, control())).state, "AUTHENTICATED");
  await restarted.close();
});

test("PR-10 / P0-18: late 401 after all refresh participants cancel/revoke aborts exchangeToken and never writes EXPIRED", async () => {
  const h = harness();
  await h.login();
  h.advance(901_000);
  const entered = deferred<void>();
  const release = deferred<void>();
  let exchangeSignal: AbortSignal | null | undefined;
  h.setHook(async call => {
    if (call.path.endsWith("/token")) {
      exchangeSignal = call.signal;
      entered.resolve();
      await release.promise;
      return unauthorized();
    }
    return undefined;
  });
  const abort = new AbortController();
  let authorized = true;
  const caller: AccountCallControl = {
    signal: abort.signal,
    assertCurrent() { if (!authorized) throw new Error("REVOKED"); },
  };
  const pending = h.manager.readSession(caller);
  const rejected = assert.rejects(pending, { code: "account.cancelled" });
  await entered.promise;
  const writesBeforeCancel = h.store.writes.length;
  const stateBeforeCancel = stateOf(h.store.record);
  const epochBeforeCancel = (h.store.record as { epoch: number }).epoch;
  const ownerBeforeCancel = h.manager.localOwner();
  authorized = false;
  abort.abort();
  await rejected;
  assert.equal(exchangeSignal?.aborted, true, "in-flight exchangeToken signal must abort when participants drop to zero");
  release.resolve();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.store.writes.length, writesBeforeCancel, "late 401 with zero active participants must perform zero storage writes");
  assert.equal(stateOf(h.store.record), stateBeforeCancel);
  assert.equal((h.store.record as { epoch: number }).epoch, epochBeforeCancel);
  assert.deepEqual(h.manager.localOwner(), ownerBeforeCancel, "localOwner must remain intact");
  await h.manager.close();
});

test("HR-P1-06: concurrent logout caller exits immediately on abort and rejects if revoked while waiting", async () => {
  const h = harness();
  await h.login();
  const idempotencyKey = key(), entered = deferred<void>(), release = deferred<void>();
  h.setHook(async call => {
    if (call.path.endsWith("/logout")) { entered.resolve(); await release.promise; }
    return undefined;
  });
  const first = h.manager.logout("CURRENT_LOGIN", idempotencyKey, control());
  await entered.promise;
  const abortB = new AbortController();
  const second = h.manager.logout("CURRENT_LOGIN", idempotencyKey, control(abortB.signal));
  abortB.abort();
  await assert.rejects(second, { code: "account.cancelled" });
  let allowedC = true;
  const third = h.manager.logout("CURRENT_LOGIN", idempotencyKey, {
    assertCurrent() { if (!allowedC) throw new Error("caller C revoked"); },
  });
  allowedC = false;
  release.resolve();
  await assert.rejects(third, { message: "caller C revoked" });
  assert.deepEqual(await first, { localCleared: true, remoteRevocation: "CONFIRMED" });
  await h.manager.close();
});

test("HR-P1-09: caller abort during privateAccountRequest reports account.cancelled instead of account.unavailable", async () => {
  const h = harness();
  const abort = new AbortController(), entered = deferred<void>();
  h.setHook(call => call.path === "/api/v1/users/me" ? new Promise<Response>((_, reject) => {
    entered.resolve();
    call.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  }) : Promise.resolve(undefined));
  const pending = h.manager.completeLogin(h.manager.beginLogin(control()), h.tokens, control(abort.signal));
  await entered.promise;
  abort.abort();
  await assert.rejects(pending, { code: "account.cancelled" });
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(h.manager.completeLogin(h.manager.beginLogin(control()), h.tokens, control(preAborted.signal)), { code: "account.cancelled" });
  await h.manager.close();
});

test("HR-P1-10: internal read-only preflights strip beforeEffect so writes trigger it exactly once", async () => {
  const h = harness();
  await h.login();
  let writeChecks = 0;
  await h.manager.invoke("updateProfile", { body: { displayName: "Updated", expectedVersion: 0 }, idempotencyKey: key() }, {
    assertCurrent() {},
    async beforeEffect() { writeChecks += 1; },
  });
  assert.equal(writeChecks, 1);

  let readChecks = 0;
  assert.equal((await h.manager.readSession({ assertCurrent() {}, async beforeEffect() { readChecks += 1; } })).state, "AUTHENTICATED");
  assert.equal(readChecks, 0);

  let authInitChecks = 0;
  const authSession = await h.manager.authentication({ assertCurrent() {}, async beforeEffect() { authInitChecks += 1; } });
  assert.equal(authInitChecks, 0);

  let authInvokeChecks = 0;
  h.setHook(async call => call.path === "/api/v1/users/me/reauthentications"
    ? json({ transactionId: "reauth-00000001", status: "PENDING", nextStep: "REQUEST_CHALLENGE", expiresAt: stamp(h.now + 600_000) })
    : undefined);
  await authSession.invoke("createReauthentication", { body: {
    clientId: config().clientId, redirectUri: config().redirectAllowlist[0], state: "state-".padEnd(32, "a"),
    method: "EMAIL_PASSWORD", codeChallenge: "challenge-".padEnd(43, "a"), codeChallengeMethod: "S256",
    initiatorChallenge: "initiator-".padEnd(43, "a"), operation: "CHANGE_PASSWORD", target: { kind: "PASSWORD" },
  } }, { assertCurrent() {}, async beforeEffect() { authInvokeChecks += 1; } });
  assert.equal(authInvokeChecks, 1);

  // Offline recovery probe must also strip beforeEffect.
  h.advance(901_000);
  h.setHook(async call => {
    if (call.path === "/api/v1/auth/token") throw new Error("network lost");
    if (call.path === "/api/v1/auth/capabilities") return json({ methods: ["ACCOUNT_PASSWORD"] });
    return undefined;
  });
  assert.deepEqual(await h.manager.readSession({ assertCurrent() {}, async beforeEffect() { readChecks += 1; } }), { state: "OFFLINE_CACHED", user: h.user });
  assert.deepEqual(await h.manager.readSession({ assertCurrent() {}, async beforeEffect() { readChecks += 1; } }), { state: "EXPIRED" });
  assert.equal(readChecks, 0);
  await h.manager.close();
});

test("HR-P1-11: read-only localOwner performs zero writes and preserves REFRESHING.session for offline expiry", async () => {
  const h = harness();
  await h.login();
  h.advance(901_000);
  h.store.reject = record => stateOf(record) === "ACTIVE";
  assert.equal((await h.manager.readSession(control())).state, "OFFLINE_CACHED");
  assert.equal(stateOf(h.store.record), "REFRESHING");
  await h.manager.close();
  h.store.reject = () => false;

  const writesBefore = h.store.writes.length;
  const callsBefore = h.calls.length;
  const restarted = h.create();
  assert.deepEqual(restarted.localOwner(), h.user);
  assert.equal(h.store.writes.length, writesBefore, "localOwner must not write to storage");
  assert.equal(stateOf(h.store.record), "REFRESHING");
  assert.ok("session" in (h.store.record as Record<string, unknown>));

  h.advance(31 * 86400000);
  assert.deepEqual(await restarted.readSession(control()), { state: "EXPIRED" });
  assert.equal(h.calls.length, callsBefore, "expired REFRESHING session transitions locally without network probes");
  assert.deepEqual(restarted.localOwner(), h.user);
  await restarted.close();
});

test("HR-P1-12: readSession catch reloads latest state after concurrent activity extends idleExpiresAt", async () => {
  const store = new MemoryStore();
  const race = harness(store);
  const initialTokens = { ...tokensAt(race.now, {
    loginSessionId: "login-aaaaaaaa", applicationId: config().applicationId, clientId: config().clientId,
    authenticatedAt: stamp(race.now), lastActiveAt: stamp(race.now),
    idleExpiresAt: stamp(race.now + 60_000), absoluteExpiresAt: stamp(race.now + 90 * 86400000), sessionRevision: 0,
  }), accessExpiresAt: stamp(race.now + 60_000) };
  race.replaceTokens(initialTokens);
  await race.login();
  const meEntered = deferred<void>(), meRelease = deferred<void>();
  let activityDone = false, firstRead = true;
  race.setHook(async call => {
    if (call.path === "/api/v1/users/me") {
      if (firstRead) { firstRead = false; meEntered.resolve(); await meRelease.promise; return unauthorized(); }
      return activityDone ? unauthorized() : json({ user: race.user, session: race.tokens.session, loginMethods: [], passwordEnabled: false, platformCapabilities: [] });
    }
    return undefined;
  });
  const pendingRead = race.manager.readSession(control());
  await meEntered.promise;
  race.advance(5_000);
  await race.manager.activity({ eventId: "event-extend", kind: "INTERACT" }, control());
  activityDone = true;
  race.advance(60_000); // Past original idleExpiresAt (+60s), but before extended (+30d).
  meRelease.resolve();
  assert.deepEqual(await pendingRead, { state: "EXPIRED" });
  assert.equal(race.manager.localOwner(), null, "revoked session after concurrent activity must clear localOwner");
  await race.manager.close();
});

test("HR-P1-07: authentication preserves identifier, dispatches PHONE_LOGIN, returns schema-valid callback results, and forwards useSession", async () => {
  const h = harness();
  const auth = createAccountAuthentication(config(), h.manager, h.fetcher);
  const seen: Array<{ path: string; body: Record<string, unknown> }> = [];
  let txStatus = "PENDING", txNextStep = "PASSWORD_LOGIN", txId = "tx-00000001";
  let completeKind = "LOGIN_CODE";
  let capturedState = "";
  h.setHook(async call => {
    seen.push({ path: call.path, body: call.body });
    if (call.path === "/api/v1/auth/transactions" || call.path === "/api/v1/users/me/reauthentications") {
      capturedState = String(call.body.state);
      return json({ transactionId: txId, status: txStatus, nextStep: txNextStep, expiresAt: stamp(h.now + 600_000) });
    }
    if (call.path === `/api/v1/auth/transactions/${txId}`) {
      return json({ transactionId: txId, status: txStatus, nextStep: txNextStep, expiresAt: stamp(h.now + 600_000) });
    }
    if (call.path === `/api/v1/auth/transactions/${txId}/password`) {
      txStatus = "VERIFIED"; txNextStep = "COMPLETE";
      return json({ status: "VERIFIED", nextStep: "COMPLETE" });
    }
    if (call.path.endsWith("/challenges")) {
      return json({ challengeId: "chal-00000001", expiresAt: stamp(h.now + 600_000), retryAfterSeconds: 60 });
    }
    if (call.path.endsWith("/verify")) {
      txNextStep = "PHONE_LOGIN";
      return json({ verificationProof: "p".repeat(32), expiresAt: stamp(h.now + 600_000) });
    }
    if (call.path.endsWith("/phone")) {
      txStatus = "VERIFIED"; txNextStep = "COMPLETE";
      return json({ status: "VERIFIED", nextStep: "COMPLETE" });
    }
    if (call.path.endsWith("/complete")) {
      if (completeKind === "OPERATION_PROOF") return json({ kind: "OPERATION_PROOF", operationProof: "o".repeat(32), expiresAt: stamp(h.now + 600_000) });
      return json({ kind: "LOGIN_CODE", code: "c".repeat(32), state: capturedState, expiresAt: stamp(h.now + 600_000) });
    }
    if (call.path.endsWith("/providers/google/start")) {
      return json({ browserStartUrl: `${config().authOrigin}/api/v1/auth/external/google/browser-start?ticket=abc` });
    }
    return undefined;
  });

  // 1. PASSWORD_LOGIN preserves identifier.
  const pw = await auth.create({ purpose: "LOGIN", method: "EMAIL_PASSWORD" }, control());
  await auth.submit(pw.handle, { step: "PASSWORD_LOGIN", identifier: "person@example.test", password: "synthetic-fixture-password" }, control());
  const pwCall = seen.find(call => call.path.endsWith("/password"));
  assert.deepEqual(pwCall?.body, { identifier: "person@example.test", password: "synthetic-fixture-password" });
  await auth.cancel(pw.handle, control());

  // 2. PHONE_LOGIN dispatches to /phone.
  txId = "tx-00000002"; txStatus = "PENDING"; txNextStep = "REQUEST_CHALLENGE";
  const phone = await auth.create({ purpose: "LOGIN", method: "PHONE_OTP" }, control());
  const ch = await auth.submit(phone.handle, { step: "REQUEST_CHALLENGE", address: "+8613800138000" }, control()) as { challengeHandle: string };
  await auth.submit(phone.handle, { step: "VERIFY_CHALLENGE", challengeHandle: ch.challengeHandle, credential: "123456" }, control());
  await auth.submit(phone.handle, { step: "PHONE_LOGIN" }, control());
  const phoneCall = seen.find(call => call.path.endsWith("/phone"));
  assert.deepEqual(phoneCall?.body, { verificationProof: "p".repeat(32) });
  await auth.cancel(phone.handle, control());

  // 3a. callback() with result=FAILED preserves FAILED.
  txId = "tx-00000003"; txStatus = "PENDING"; txNextStep = "START_PROVIDER";
  const failedTx = await auth.create({ purpose: "LOGIN", method: "GOOGLE" }, control());
  await auth.submit(failedTx.handle, { step: "START_PROVIDER" }, control());
  txStatus = "CANCELLED"; txNextStep = "NONE";
  const failedCallback = await auth.callback(new URL(`${config().redirectAllowlist[0]}?transactionId=${txId}&state=${capturedState}&result=FAILED`), config().authOrigin, control());
  assert.deepEqual(failedCallback, { status: "FAILED" });
  assert.equal(validateAccountContract("ProductCallbackResult", failedCallback), true);

  // 3b. callback() with result=VERIFIED returns { account } (not { status: "COMPLETE" }).
  txId = "tx-00000004"; txStatus = "PENDING"; txNextStep = "START_PROVIDER";
  const loginTx = await auth.create({ purpose: "LOGIN", method: "GOOGLE" }, control());
  await auth.submit(loginTx.handle, { step: "START_PROVIDER" }, control());
  txStatus = "VERIFIED"; txNextStep = "COMPLETE";
  const loginCallback = await auth.callback(new URL(`${config().redirectAllowlist[0]}?transactionId=${txId}&state=${capturedState}&result=VERIFIED`), config().authOrigin, control());
  assert.ok("account" in loginCallback);
  assert.equal(validateAccountContract("ProductCallbackResult", loginCallback), true);

  // 4. reauthenticate() forwards useSession and callback returns { operationReady: true }.
  txId = "tx-00000005"; txStatus = "PENDING"; txNextStep = "START_PROVIDER"; completeKind = "OPERATION_PROOF";
  const reauthTx = await auth.reauthenticate({ method: "GOOGLE", operation: "CHANGE_PASSWORD", target: { kind: "PASSWORD" }, useSession: true }, control());
  const reauthCall = seen.find(call => call.path === "/api/v1/users/me/reauthentications");
  assert.equal(reauthCall?.body.useSession, true);
  await auth.submit(reauthTx.handle, { step: "START_PROVIDER" }, control());
  txStatus = "VERIFIED"; txNextStep = "COMPLETE";
  const reauthCallback = await auth.callback(new URL(`${config().redirectAllowlist[0]}?transactionId=${txId}&state=${capturedState}&result=VERIFIED`), config().authOrigin, control());
  assert.deepEqual(reauthCallback, { operationReady: true });
  assert.equal(validateAccountContract("ProductCallbackResult", reauthCallback), true);

  auth.close();
  await h.manager.close();
});

test("P2-09/P2-12: failed reauthenticate removes pending entry, tokenTimeoutMs bounds exchangeToken, and authentication uses injected clock", async () => {
  const h = harness();
  await h.login();
  let clock = h.now;
  const auth = createAccountAuthentication(config(), h.manager, h.fetcher, { now: () => clock });
  h.setHook(async call => call.path === "/api/v1/users/me/reauthentications"
    ? Response.json({ requestId: "request-aaaaaaaa", error: { code: "RATE_LIMITED", retryAfterSeconds: 1 } }, { status: 429 })
    : call.path === "/api/v1/auth/transactions"
      ? json({ transactionId: "clock-tx-0001", status: "PENDING", nextStep: "REQUEST_CHALLENGE", expiresAt: stamp(clock + 600_000) })
      : undefined);
  for (let i = 0; i < 33; i++) {
    await assert.rejects(auth.reauthenticate({ method: "EMAIL_PASSWORD", operation: "CHANGE_PASSWORD", target: { kind: "PASSWORD" } }, control()), { code: "account.rate_limited" });
  }
  await h.manager.logout("CURRENT_LOGIN", key(), control());
  const tx = await auth.create({ purpose: "LOGIN", method: "EMAIL_CODE" }, control());
  assert.equal(tx.expiresAt, stamp(clock + 600_000));
  clock += 600_001;
  assert.equal((await auth.get(tx.handle, control())).status, "EXPIRED");
  auth.close();
  await h.manager.close();

  const store = new MemoryStore();
  let fastNow = Date.now();
  const slowTokens = tokensAt(fastNow);
  const fastManager = createAccountSessionManager(config(), {
    storage: store,
    now: () => fastNow,
    tokenTimeoutMs: 50,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/v1/users/me") return json({ user: h.user, session: slowTokens.session, loginMethods: [], passwordEnabled: false, platformCapabilities: [] });
      if (path === "/api/v1/auth/token") {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
      }
      throw new Error("unexpected path " + path);
    },
  });
  await fastManager.completeLogin(fastManager.beginLogin(control()), slowTokens, control());
  fastNow += 901_000;
  assert.deepEqual(await fastManager.readSession(control()), { state: "OFFLINE_CACHED", user: h.user });
  await fastManager.close();
});

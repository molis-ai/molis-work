import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, IncomingMessage, ServerResponse, type Server } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventEmitter, once } from "node:events";
import { WebSocket } from "ws";
import { type SpaceWebSurface } from "@molis-ai/molis-work-app-local-host";
import { authorizeLocalWebRequest, createSpaceWebServer } from "@molis-ai/molis-work-app-local-host/testing";
import { accountDraftOwner, accountSpace } from "../apps/local-host/dist/team-spaces.js";
import { WebSessions, webPageScope, bindWebSocketAuthority, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { bindSocketAuthority, type AuthoritySocket } from "@molis-ai/molis-work-host-base/testing";
import { reserveLoopbackPort } from "../scripts/account-test-port.mjs";
import { accountPeer } from "./fixtures/account-peer.js";
import { deferred, grantHomeProbe, homeProbe, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { completeInstallationLogin } from "./fixtures/installation-login.js";
import { createSingleHomeTestCore } from "./fixtures/local-web-core.js";

const HEADER = "x-molis-work-page-session";
const cookieJar = (...cookies: string[]) => [...new Map(cookies.map(cookie => [cookie.slice(0, cookie.indexOf("=")), cookie])).values()].join("; ");
const readPage = async (origin: string, cookie?: string, path = "/") => {
  const response = await fetch(origin + path, { headers: cookie ? { cookie } : {} });
  assert.equal(response.status, 200, await response.clone().text());
  const html = await response.text();
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(html)?.[1];
  assert.ok(proof, "a trusted page receives only a cookie-bound CSRF proof");
  const cookies = response.headers.getSetCookie();
  const session = cookies.find(value => value.startsWith("molis-work-web-"));
  return { proof, cookie: session?.split(";")[0] ?? cookie ?? "", html, cookies };
};

test("WAS-01 WAS-02 real workbench pages exclude Host credentials and require both cookie and CSRF proof", { timeout: 30_000 }, async t => {
  // The standalone Home plugin page went with the Home runtime in batch 109-3; a plugin's content shows inside the project's workbench page.
  const f = await serveHomeRuntime(t);
  const a = await readPage(f.origin), b = await readPage(f.origin);
  assert.equal((await f.request("/api/browser/ai", { method: "POST", body: { enabled: false } })).status, 200);
  assert.ok(a.cookie); assert.match(a.cookies[0]!, /HttpOnly; SameSite=Strict/);
  assert.notEqual(a.proof, f.token); assert.notEqual(a.proof, b.proof);
  const project = await f.project("Session HTML coverage");
  for (const path of ["/", "/settings/appearance", "/settings/models", `/projects/${project.project_id}/`, `/projects/${project.project_id}/settings`]) {
    const page = await readPage(f.origin, a.cookie, path);
    assert.ok(!page.html.includes(f.token), path + " must not contain the Host control token");
    assert.doesNotMatch(page.html, /<meta[^>]+name=["']molis-work-control-token["']/);
    assert.equal(page.proof, a.proof, "ordinary refresh retains the same current session");
  }
  const request = (headers: Record<string, string>, key = randomUUID()) => fetch(f.origin + "/api/browser/ai", {
    method: "POST", headers: { origin: f.origin, "content-type": "application/json", "x-molis-work-idempotency-key": key, ...headers }, body: '{"enabled":true}',
  });
  const valid = { cookie: a.cookie, [HEADER]: a.proof };
  assert.equal((await fetch(f.origin + "/api/browser/ai", { headers: { "sec-fetch-site": "same-origin" } })).status, 403, "browser API reads require a current session");
  for (const headers of ([{ [HEADER]: a.proof }, { cookie: a.cookie }, { cookie: b.cookie, [HEADER]: a.proof },
    { ...valid, [HEADER]: f.token }, { ...valid, origin: "http://127.0.0.1:1" }, { ...valid, origin: "null" },
    { cookie: a.cookie + "; " + a.cookie, [HEADER]: a.proof }, { cookie: a.cookie, "x-molis-work-control-token": f.token }] as Array<Record<string, string>>)) {
    const response = await request(headers);
    assert.equal(response.status, 403, JSON.stringify(Object.keys(headers)) + ": " + await response.text());
    assert.deepEqual(await (await f.request("/api/browser/ai")).json(), { enabled: false }, "refusal must precede the setting write");
  }
  const key = randomUUID();
  assert.equal((await request(valid, key)).status, 200);
  assert.deepEqual(await (await f.request("/api/browser/ai")).json(), { enabled: true });
  assert.equal((await request(valid, key)).status, 409);
});

test("C-11 a page of the next start gets the same name for one person's unsent text in one space, and nobody else does; the name opens nothing", async t => {
  // Every start and sign-in gives an account's space a new control token, so the page's scope is new each time (space-web-context.ts).
  const page = async (home: string, control: string, space?: string) => {
    const sessions = new WebSessions(home);
    if (space) sessions.nameDraftOwner(control, space);
    const server = createServer((request, response) => {
      sessions.bind(request, control, response);
      if (!authorizeLocalWebRequest(request, response, new URL(request.url!, "http://localhost"), control, new Map())) return;
      response.setHeader("content-type", "text/html");
      response.end('<meta name="molis-work-page-session" content="' + sessions.pageToken(request) + '">');
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => { sessions.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = "http://127.0.0.1:" + address.port, opened = await readPage(origin);
    const [, scope, , drafts] = opened.proof.split(".");
    return { scope, drafts, asProof: async (proof: string) => (await fetch(origin + "/api/test", { headers: { cookie: opened.cookie, [HEADER]: proof } })).status, proof: opened.proof };
  };
  const member = (userId: string) => ({ userId, applicationId: "app", authOrigin: "https://auth.test", signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => "" });
  const owner = (userId: string, team?: string) => accountDraftOwner(member(userId), accountSpace(member(userId), team));
  const first = await page("home", "control-token-of-the-first-start-0123456789", owner("alice", "team"));
  const second = await page("home", "control-token-of-the-second-start-012345678", owner("alice", "team"));
  const others = [await page("home", "control-token-of-another-member-0123456789", owner("bob", "team")), await page("home", "control-token-of-her-own-space-01234567890", owner("alice"))];
  assert.equal(first.scope, webPageScope("control-token-of-the-first-start-0123456789"));
  assert.notEqual(first.scope, second.scope);
  assert.ok(first.drafts); assert.equal(first.drafts, second.drafts);
  assert.equal(new Set([first.drafts, ...others.map(other => other.drafts)]).size, 3, "another member of the same team and the same person's other space have names of their own");
  assert.ok(!first.proof.includes("alice"), "the page is told no account name");
  assert.equal(await first.asProof(first.proof), 200);
  assert.deepEqual([await first.asProof(first.drafts), await first.asProof(second.proof)], [403, 403]);
  assert.equal((await page("home", "control-token-of-the-local-space-0123456789")).drafts, undefined, "the local space's scope never changes and names its drafts itself");
});

test("WAS-03 WAS-05 session issuer binds origin, rejects cross-site issuance and expires original credentials", { timeout: 30_000 }, async t => {
  let now = 100;
  let sessions = new WebSessions("synthetic-session-home", () => now, 60_000);
  const control = "synthetic-private-control-token-0123456789";
  let effects = 0;
  const server = createServer((request, response) => {
    sessions.bind(request, control, response);
    if (!authorizeLocalWebRequest(request, response, new URL(request.url!, "http://localhost"), control, new Map())) return;
    if (request.method === "GET") {
      response.setHeader("content-type", "text/html");
      response.end('<meta name="molis-work-page-session" content="' + sessions.pageToken(request) + '">');
    } else { effects++; response.end("{}"); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { sessions.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const cross = await fetch(origin, { headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(cross.headers.getSetCookie().length, 0); assert.ok(!(await cross.text()).includes(control));
  const processRead = await fetch(origin, { headers: { "x-molis-work-control-token": control } });
  assert.equal(processRead.headers.getSetCookie().length, 0, "a trusted process read does not become a browser session");
  assert.equal(await processRead.text(), '<meta name="molis-work-page-session" content="">');
  const a = await readPage(origin), b = await readPage(origin);
  const send = (cookie: string, proof: string) => fetch(origin + "/api/test", { method: "POST", headers: { origin, cookie, [HEADER]: proof, "x-molis-work-idempotency-key": randomUUID() } });
  // Neither a page's proof by itself nor a cookie from another precise origin is sufficient.
  assert.equal((await send(b.cookie, a.proof)).status, 403);
  const request = { method: "GET", url: "/", headers: { host: "127.0.0.1:1", cookie: a.cookie } } as IncomingMessage;
  sessions.bind(request, control); assert.equal(sessions.pageToken(request), "");
  assert.equal((await send(a.cookie, a.proof)).status, 200); assert.equal(effects, 1);
  now += 60_001;
  assert.equal((await send(a.cookie, a.proof)).status, 403); assert.equal(effects, 1);
  const fresh = await readPage(origin, a.cookie); assert.notEqual(fresh.proof, a.proof);
  assert.equal((await send(fresh.cookie, fresh.proof)).status, 200); assert.equal(effects, 2);
  sessions.close(); sessions = new WebSessions("synthetic-session-home", () => now, 60_000);
  assert.equal((await send(fresh.cookie, fresh.proof)).status, 403, "restarted Host does not revive a persisted cookie"); assert.equal(effects, 2);
});

// WAS-05 (the user's choice, 2026-12-02): a page session lasts as long as it is used. Each request the common guard lets through moves
// its end to now + its lifetime; one left idle for a lifetime ends. Logging out, switching accounts (A→B→A included) and a request the
// guard refuses never extend it. The page's own background reads are use too: the Host cannot tell a person from the page.
test("WAS-05 a page session in use outlives its lifetime; idle for a lifetime it ends; a refused request, a logout or a switch never extends it", { timeout: 30_000 }, async t => {
  let now = 100, control = "synthetic-private-control-token-0123456789";
  const first = control, lifetime = 60_000;
  const sessions = new WebSessions("synthetic-renewal-home", () => now, lifetime);
  let effects = 0;
  const server = createServer((request, response) => {
    sessions.bind(request, control, response);
    if (!authorizeLocalWebRequest(request, response, new URL(request.url!, "http://localhost"), control, new Map())) return;
    if (request.method === "GET") {
      response.setHeader("content-type", "text/html");
      response.end('<meta name="molis-work-page-session" content="' + sessions.pageToken(request) + '">');
    } else { effects++; response.end("{}"); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { sessions.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const write = (page: { cookie: string; proof: string }, headers: Record<string, string> = { origin }) =>
    fetch(origin + "/api/test", { method: "POST", headers: { cookie: page.cookie, [HEADER]: page.proof, "x-molis-work-idempotency-key": randomUUID(), ...headers } });
  const read = (page: { cookie: string; proof: string }) => fetch(origin + "/api/test", { headers: { cookie: page.cookie, [HEADER]: page.proof } });

  const page = await readPage(origin);
  const issued = page.cookies.find(value => value.startsWith("molis-work-web-"))!;
  assert.doesNotMatch(issued, /Max-Age|Expires/iu, "the cookie lasts the browser's session; the Host's idle limit is the only end");
  // In use, writes and the page's own reads alike: past three lifetimes and still valid.
  for (let step = 0; step < 6; step++) {
    now += 40_000;
    assert.equal((step % 2 ? await read(page) : await write(page)).status, 200, `use ${step} at ${now}`);
  }
  // Idle for a lifetime: it ends, and a fresh page gets a new session.
  now += lifetime + 1;
  assert.equal((await write(page)).status, 403, "idle for a lifetime");
  const next = await readPage(origin, page.cookie); assert.notEqual(next.proof, page.proof);
  // Each session has its own cookie name and no cookie expires on its own: the ended one's name is cleared as the new one is set.
  const ended = page.cookie.slice(0, page.cookie.indexOf("="));
  assert.ok(next.cookies.some(value => value.startsWith(ended + "=;") && /Max-Age=0/u.test(value)), JSON.stringify(next.cookies));
  assert.ok(!next.cookies.some(value => value.startsWith(next.cookie.slice(0, next.cookie.indexOf("=") + 1)) && /Max-Age=0/u.test(value)), "the new cookie is kept");

  // A request the guard refuses never renews: no Origin (refused after the session's own proof was checked), a proof that is not the
  // session's, no one-time key. A lifetime after the last request let through, the session has ended.
  now += 10_000; assert.equal((await write(next)).status, 200); const effectsBefore = effects;
  now += 30_000;
  assert.equal((await write(next, {})).status, 403, "a write without Origin");
  // The proof begins with a random character, so the other one must differ from whatever it is.
  const other = (next.proof.startsWith("x") ? "y" : "x") + next.proof.slice(1);
  assert.equal((await write({ cookie: next.cookie, proof: other })).status, 403, "another proof");
  assert.equal((await fetch(origin + "/api/test", { method: "POST", headers: { origin, cookie: next.cookie, [HEADER]: next.proof } })).status, 400, "no one-time key");
  assert.equal((await fetch(origin + "/api/account", { headers: { cookie: next.cookie, [HEADER]: next.proof } })).status, 403, "an account read with neither Origin nor Referer");
  // Nor does a read let through that another local port or another site sent with the cookie: it is not the page in use.
  const elsewhere = (site: string) => fetch(origin + "/", { headers: { cookie: next.cookie, "sec-fetch-site": site } });
  assert.equal((await elsewhere("same-site")).status, 200, "another local port reads"); assert.equal((await elsewhere("cross-site")).status, 200, "another site reads");
  now += 30_001;
  assert.equal((await write(next)).status, 403, "refused requests and others' reads did not move its end"); assert.equal(effects, effectsBefore);

  // Logging out ends it at once, in use and within its lifetime; use after that never brings it back.
  const kept = await readPage(origin, next.cookie);
  now += 1_000; assert.equal((await write(kept)).status, 200);
  sessions.revokeScope(control);
  assert.equal((await write(kept)).status, 403, "logged out within its lifetime");
  assert.equal((await read(kept)).status, 403, "and a read does not revive it");
  // A read the guard lets through for a session of another scope (a page left open on another account's token) does not renew it.
  const scoped = await readPage(origin, kept.cookie);
  now += 1_000; assert.equal((await write(scoped)).status, 200);
  control = "synthetic-other-scope-token-0123456789";
  now += 30_000; assert.equal((await fetch(origin + "/api/test", { headers: { cookie: scoped.cookie } })).status, 200, "a read with the cookie alone is let through");
  control = first;
  now += 30_001; assert.equal((await write(scoped)).status, 403, "that read did not move its end");
  // A switch (A→B, then back to A's token) ends A's session, and coming back to A does not bring it back.
  const a = await readPage(origin, scoped.cookie);
  now += 1_000; assert.equal((await write(a)).status, 200);
  sessions.revokeScope(control); control = "synthetic-second-account-token-0123456789";
  assert.equal((await write(a)).status, 403, "after a switch to B");
  control = first;
  assert.equal((await write(a)).status, 403, "and after switching back to A");
});

// The timer is only a sweep: it removes a session whose end has passed, and waits again for one that use has moved on.
test("WAS-05 a session's timer does not end a session that was used since it was made, and removes one left idle", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const control = "synthetic-private-control-token-0123456789", lifetime = 60_000;
  const sessions = new WebSessions("synthetic-sweep-home", () => now, lifetime);
  t.after(() => sessions.close());
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const page = (cookie?: string) => ({ method: "GET", url: "/", headers: { host: "127.0.0.1:4173", ...(cookie ? { cookie } : {}) } }) as IncomingMessage;
  const issued = page(); sessions.bind(issued, control, response);
  const cookie = String(response.getHeader("set-cookie")).split(";")[0]!, proof = sessions.pageToken(issued);
  assert.ok(proof);
  const proofNow = () => { const request = page(cookie); sessions.bind(request, control); return sessions.pageToken(request); };
  // Used at 40 s: its end moves to 100 s.
  now = 40_000;
  const used = page(cookie), answered = new ServerResponse(used); sessions.bind(used, control);
  assert.equal(authorizeLocalWebRequest(used, answered, new URL("http://localhost/"), control, new Map()), true);
  answered.emit("close");
  // Its first lifetime runs out: the timer fires, finds the end moved, and waits again.
  now = 60_001; t.mock.timers.tick(lifetime);
  assert.equal(proofNow(), proof, "a session used since it was made outlives its first timer");
  // Left idle: when the timer fires past its end, the session is gone.
  now = 100_001; t.mock.timers.tick(lifetime);
  assert.equal(proofNow(), "", "a session idle for a lifetime is removed");
});

// WAS-05 (the user's choice, 2026-12-02): a page still connected is in use. An event stream or WebSocket the guard let through keeps
// its session from expiring while it is open, with no other request; its lifetime of idleness starts when the last one closes. A
// connection never keeps alive a session that was revoked, and a request the guard refused holds nothing open.
test("WAS-05 a page connected only by its event stream stays valid past its lifetime; once it closes it ends a lifetime later; a revoke ends it with its stream open", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const control = "synthetic-private-control-token-0123456789", lifetime = 60_000;
  const sessions = new WebSessions("synthetic-stream-home", () => now, lifetime);
  t.after(() => sessions.close());
  const page = (cookie?: string, path = "/", headers: Record<string, string> = {}) =>
    ({ method: "GET", url: path, headers: { host: "127.0.0.1:4173", ...(cookie ? { cookie } : {}), ...headers } }) as IncomingMessage;
  const open = () => {
    const issued = page(), response = new ServerResponse(issued); sessions.bind(issued, control, response);
    return { cookie: String(response.getHeader("set-cookie")).split(";")[0]!, proof: sessions.pageToken(issued) };
  };
  const stream = (session: { cookie: string; proof: string }, path = "/api/events", headers: Record<string, string> = {}) => {
    const proof: Record<string, string> = path === "/api/events" ? { [HEADER]: session.proof, referer: "http://127.0.0.1:4173/" } : {};
    const request = page(session.cookie, path, { accept: "text/event-stream", ...proof, ...headers });
    const response = new ServerResponse(request); sessions.bind(request, control);
    return { allowed: authorizeLocalWebRequest(request, response, new URL("http://localhost" + path), control, new Map()), close: () => response.emit("close") };
  };
  const proofNow = (cookie: string) => { const request = page(cookie); sessions.bind(request, control); return sessions.pageToken(request); };

  const connected = open(), events = stream(connected);
  assert.equal(events.allowed, true);
  for (const at of [lifetime + 1, 2 * lifetime + 1, 3 * lifetime + 1]) { now = at; t.mock.timers.tick(lifetime); }
  assert.equal(proofNow(connected.cookie), connected.proof, "three lifetimes with only its event stream open");
  events.close();
  now += lifetime - 1; t.mock.timers.tick(lifetime - 1);
  assert.equal(proofNow(connected.cookie), connected.proof, "a lifetime has not yet passed since the stream closed");
  now += 2; t.mock.timers.tick(lifetime);
  assert.equal(proofNow(connected.cookie), "", "a lifetime after its last connection closed");

  // The same for a page WebSocket (a terminal) its socket guard let through with the page's proof.
  const terminal = open(), wire = new EventEmitter();
  const socket = { close: () => wire.emit("close"), once: (event: "close", listener: () => void) => wire.once(event, listener) };
  const upgrade = page(terminal.cookie, "/pty", { origin: "http://127.0.0.1:4173" }); sessions.bind(upgrade, control);
  assert.ok(bindWebSocketAuthority(upgrade, control, terminal.proof, socket));
  for (let step = 0; step < 3; step++) { now += lifetime + 1; t.mock.timers.tick(lifetime + 1); }
  assert.equal(proofNow(terminal.cookie), terminal.proof, "three lifetimes with only its terminal socket open");
  socket.close();
  now += lifetime + 1; t.mock.timers.tick(lifetime + 1);
  assert.equal(proofNow(terminal.cookie), "", "a lifetime after its socket closed");

  // An ordinary request still in flight is not a connection: it does not keep its session from ending.
  const waiting = open(), slow = stream(waiting, "/api/slow", { accept: "application/json" });
  assert.equal(slow.allowed, true);
  now += lifetime + 1; t.mock.timers.tick(lifetime + 1);
  assert.equal(proofNow(waiting.cookie), "", "a request in flight did not hold it");
  slow.close();

  // A read the guard refuses (an account read with neither Origin nor Referer) holds nothing open.
  const refused = open(), refusedStream = stream(refused, "/api/account", { [HEADER]: refused.proof });
  assert.equal(refusedStream.allowed, false);
  now += lifetime + 1; t.mock.timers.tick(lifetime + 1);
  assert.equal(proofNow(refused.cookie), "", "a refused request kept nothing open");

  // Logging out ends the session at once, its stream still open; closing the stream afterwards does not bring it back.
  const revoked = open(), held = stream(revoked);
  assert.equal(held.allowed, true);
  sessions.revokeScope(control);
  assert.equal(proofNow(revoked.cookie), "", "revoked with its stream open");
  held.close();
  assert.equal(proofNow(revoked.cookie), "", "and its stream closing does not revive it");
});

test("WAS-09 concurrent first documents in one browser retain both original sessions without cookie overwrite", { timeout: 30_000 }, async t => {
  const f = await serveHomeRuntime(t);
  // Two tabs of one browser can navigate before either response's cookie has arrived.
  const [a, b] = await Promise.all([readPage(f.origin), readPage(f.origin)]);
  const cookie = cookieJar(a.cookie, b.cookie);
  const request = (proof: string, method = "POST", path = "/api/browser/ai") => fetch(f.origin + path, { method,
    headers: { origin: f.origin, cookie, [HEADER]: proof, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() },
    ...(method === "POST" ? { body: '{"enabled":false}' } : {}) });
  assert.equal((await request(a.proof)).status, 200, "the later Set-Cookie must not invalidate the first document");
  assert.equal((await request(b.proof)).status, 200);
  assert.equal((await request(a.proof, "DELETE", "/api/web-session")).status, 200);
  assert.equal((await request(a.proof)).status, 403, "a revoked document must not borrow the other cookie");
  assert.equal((await request(b.proof)).status, 200, "the other initial window retains its own authority");
});

test("WAS-04 WAS-05 all real socket entries require the paired cookie and close when that session is revoked", { timeout: 30_000 }, async t => {
  const sockets = new Set<WebSocket>();
  t.after(() => { for (const socket of sockets) socket.terminate(); });
  const f = await serveHomeRuntime(t), a = await readPage(f.origin), b = await readPage(f.origin);
  assert.equal((await f.request("/api/browser/ai", { method: "POST", body: { enabled: false } })).status, 200);
  const open = async (path: string, cookie: string, proof: string) => {
    const socket = new WebSocket(f.origin.replace("http:", "ws:") + path, { origin: f.origin, headers: { cookie } });
    sockets.add(socket);
    await once(socket, "open");
    const reply = once(socket, "message"); socket.send(JSON.stringify({ type: "auth", token: proof }));
    const [raw] = await reply; return { socket, message: JSON.parse(String(raw)) };
  };
  const live: WebSocket[] = [];
  for (const path of ["/pty", "/browser", "/computer"]) {
    const refused = await open(path, path === "/computer" ? cookieJar(b.cookie, "molis_work_locale=ja") : b.cookie, a.proof);
    assert.equal(refused.message.type, "error", path);
    if (path === "/computer") {
      assert.equal(refused.message.code, "actions.unauthenticated");
      assert.equal(refused.message.text_key, "workbench.computer.error.authentication");
      assert.equal(refused.message.message, resolveActionErrorText(refused.message, "ja"));
    }
    const accepted = await open(path, a.cookie, a.proof);
    if (path === "/computer" && accepted.message.type === "error") {
      assert.equal(accepted.message.code, "computer.driver_unavailable");
      assert.equal(accepted.message.text_key, "workbench.side-panel-computer.computer-helper-unavailable-right-now");
      assert.equal(accepted.message.message, resolveActionErrorText(accepted.message, "zh"));
    }
    else { assert.equal(accepted.message.type, "ready", path); live.push(accepted.socket); }
  }
  const combined = await open("/pty", cookieJar(a.cookie, b.cookie), a.proof);
  assert.equal(combined.message.type, "ready", "a shared WebView cookie jar selects the session named by the socket proof");
  live.push(combined.socket);
  const closed = live.map(socket => once(socket, "close"));
  const response = await fetch(f.origin + "/api/web-session", { method: "DELETE", headers: { origin: f.origin, cookie: a.cookie, [HEADER]: a.proof, "x-molis-work-idempotency-key": randomUUID() } });
  assert.equal(response.status, 200); await Promise.all(closed);
  assert.equal((await fetch(f.origin + "/api/browser/ai", { method: "POST", headers: { origin: f.origin, cookie: a.cookie, [HEADER]: a.proof, "x-molis-work-idempotency-key": randomUUID() }, body: '{"enabled":true}' })).status, 403);
  assert.deepEqual(await (await f.request("/api/browser/ai")).json(), { enabled: false });
  assert.equal((await open("/pty", b.cookie, b.proof)).message.type, "ready", "another browser session survives");
});

test("WAS-02 WAS-05 WAS-07 revocation fences a real Runtime action held before its storage effect", { timeout: 30_000 }, async t => {
  // The probe runs in a project's partition (batch 109-3) and its route is asked under that project's path.
  const probe = homeProbe("sessionprobe", undefined, "project"), entered = deferred(), release = deferred(), finished = deferred();
  let refusal: unknown;
  t.after(() => release.resolve());
  probe.behavior.ask = async context => {
    entered.resolve(); await release.promise;
    try { context.services!.storage!.set("late-effect", "must not commit"); }
    catch (error) { refusal = error; throw error; }
    finally { finished.resolve(); }
    return "unexpected commit";
  };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } }), space = await f.project("Session revocation");
  await grantHomeProbe(f.host, space, probe);
  const page = await readPage(f.origin), headers = { origin: f.origin, cookie: page.cookie, [HEADER]: page.proof,
    "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() };
  const pending = fetch(`${f.origin}/projects/${space.project_id}/api/plugins/${probe.id}/ask`, { method: "POST", headers, body: "{}" })
    .then(response => response.text()).catch(() => "transport closed on revocation");
  await entered.promise;
  assert.equal((await fetch(f.origin + "/api/web-session", { method: "DELETE", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() } })).status, 200);
  release.resolve(); await finished.promise; await pending;
  assert.ok(refusal instanceof Error, "the actual SDK storage effect must reject, not only the HTTP response");
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late-effect"), null);
});

function fakeAuthoritySocket() {
  const listeners: Array<() => void> = [];
  return {
    closes: 0,
    close() {
      this.closes += 1;
    },
    once(event: "close", listener: () => void) {
      assert.equal(event, "close");
      listeners.push(listener);
    },
    fireClose() {
      for (const listener of listeners.splice(0)) listener();
    },
  } satisfies AuthoritySocket & { closes: number; fireClose(): void };
}

test("a refused socket proof binds no authority; the caller answers with its own error and closes the socket", () => {
  const socket = fakeAuthoritySocket();
  const authority = bindWebSocketAuthority({ headers: {} }, "control-token", "wrong-proof", socket);
  assert.equal(authority, null);
  assert.equal(socket.closes, 0);
});

test("the control token binds the same authority the page session uses, without an abort source of its own", () => {
  const socket = fakeAuthoritySocket();
  const authority = bindWebSocketAuthority({ headers: {} }, "control-token", "control-token", socket);
  assert.ok(authority);
  assert.equal(authority.valid(), true);
  assert.equal(socket.closes, 0);
});

test("a revoked session closes the bound socket once; a socket that closed first leaves no abort listener behind", () => {
  const socket = fakeAuthoritySocket();
  const controller = new AbortController();
  bindSocketAuthority({ signal: controller.signal, valid: () => !controller.signal.aborted }, socket);
  controller.abort();
  assert.equal(socket.closes, 1);

  const closedFirst = fakeAuthoritySocket();
  const later = new AbortController();
  bindSocketAuthority({ signal: later.signal, valid: () => true }, closedFirst);
  closedFirst.fireClose();
  later.abort();
  assert.equal(closedFirst.closes, 0, "the socket's own close removed the abort listener");
});

test("PR-08 / P2-11: native control-token WS authority binds to nativeCaller revocation signal", () => {
  const control = "synthetic-native-ws-control-0123456789";
  const sessions = new WebSessions("synthetic-native-ws-home");
  const request = { method: "GET", url: "/pty", headers: { host: "127.0.0.1:4173", "x-molis-work-control-token": control } } as unknown as IncomingMessage;
  sessions.bind(request, control);
  const socket = fakeAuthoritySocket();
  const authority = bindWebSocketAuthority(request, control, control, socket);
  assert.ok(authority);
  assert.ok(authority.signal, "native control-token WS must carry a revocation signal");
  assert.equal(authority.valid(), true);
  sessions.revokeScope(control);
  assert.equal(authority.valid(), false);
  assert.equal(authority.signal.aborted, true);
  assert.equal(socket.closes, 1);
  sessions.close();
});

test("S-web-sessions P0-1a: signed out, with a stored owner or without one, the Host never mints a business sessions cookie on GET / and refuses /api/* with 401 and zero state change", { timeout: 60_000 }, async t => {
  const closeHttp = (server: Server) => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  };
  const home = mkdtempSync(join(tmpdir(), "web-sessions-owner-gate-"));
  const reserved = await reserveLoopbackPort();
  const peer = accountPeer(() => "alice");
  await new Promise<void>(resolve => peer.server.listen(0, "127.0.0.1", resolve));
  const previousConfig = process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(reserved.origin);

  const rootToken = randomBytes(32).toString("hex");
  const accountEntry = {
    render: (token: string) => `<meta name="molis-work-page-session" content="${token}"><p data-owner-gate-entry>Sign in</p>`,
    renderSameOriginEntry: () => "",
    asset: () => false,
  };
  const servers: Server[] = [];
  t.after(async () => {
    for (const server of servers) if (server.listening) await closeHttp(server);
    await closeHttp(peer.server);
    await reserved.release();
    if (previousConfig === undefined) delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    else process.env.MOLIS_WORK_ACCOUNT_CONFIG = previousConfig;
    if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
    rmSync(home, { recursive: true, force: true });
  });

  // 1. Sign in once so an encrypted owner record is persisted, then restart the server cleanly.
  const first = createSpaceWebServer({ homeDirectory: home, controlToken: rootToken }, createSingleHomeTestCore, undefined, accountEntry);
  first.keepAliveTimeout = 0;
  servers.push(first);
  await reserved.listen(first);
  let accountCookie = "";
  const authRequest = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(reserved.origin + path, {
      ...init,
      headers: {
        Cookie: accountCookie,
        Origin: reserved.origin,
        "content-type": "application/json",
        "x-molis-work-control-token": rootToken,
        "x-molis-work-idempotency-key": randomUUID(),
        ...init.headers,
      },
    });
    const sessionCookie = response.headers.getSetCookie().find(value => value.startsWith("molis-work-session="));
    if (sessionCookie) accountCookie = sessionCookie.split(";")[0]!;
    return response;
  };
  const begun = await authRequest("/api/personal/login?returnTo=%2F", { method: "POST", body: "{}" });
  assert.equal(begun.status, 200, await begun.clone().text());
  assert.equal((await completeInstallationLogin(authRequest, (await begun.json() as { loginUrl: string }).loginUrl, "alice@example.test")).status, 200);
  await closeHttp(first);

  // 2. Restart on the same Home: an owner is stored, nobody is signed in to this process.
  let coreOpened = 0;
  let coreRequests = 0;
  const restarted = createSpaceWebServer({ homeDirectory: home, controlToken: rootToken }, options => {
    coreOpened += 1;
    const core: SpaceWebSurface = createSingleHomeTestCore(options);
    const handleRequest = core.handleRequest.bind(core);
    return {
      ...core,
      handleRequest(request, response) {
        coreRequests += 1;
        return handleRequest(request, response);
      },
    };
  }, undefined, accountEntry);
  restarted.keepAliveTimeout = 0;
  servers.push(restarted);
  await reserved.listen(restarted);

  const landing = await readPage(reserved.origin);
  assert.match(landing.html, /data-owner-gate-entry/);
  const headers = (withKey = false): Record<string, string> => ({
    Origin: reserved.origin,
    Cookie: landing.cookie,
    "content-type": "application/json",
    [HEADER]: landing.proof,
    ...(withKey ? { "x-molis-work-idempotency-key": randomUUID() } : {}),
  });

  for (const [path, body] of [
    ["/api/settings/projects", JSON.stringify({ display_name: "Bypass attempt", user_confirmed: true })],
    ["/projects/personal/api/plugins/probe/ask", "{}"],
  ] as const) {
    const response = await fetch(reserved.origin + path, { method: "POST", headers: headers(true), body });
    assert.equal(response.status, 401, path);
    assert.equal((await response.json() as { code: string }).code, "actions.forbidden", path);
  }
  for (const path of ["/api/settings/projects", "/api/spaces", "/projects/personal/api/plugins/probe/ask"]) {
    const response = await fetch(reserved.origin + path, { headers: headers(false) });
    assert.equal(response.status, 401, path);
    assert.equal((await response.json() as { code: string }).code, "actions.forbidden", path);
  }
  const syncReply = await fetch(reserved.origin + "/api/sync", { headers: headers(false) });
  assert.equal(syncReply.status, 403);
  assert.equal((await syncReply.json() as { code: string }).code, "host.request_refused");

  const socket = new WebSocket(reserved.origin.replace("http:", "ws:") + "/pty", { origin: reserved.origin, headers: { cookie: landing.cookie } });
  await new Promise<void>(resolve => {
    socket.once("unexpected-response", () => resolve());
    socket.once("error", () => resolve());
    socket.once("close", () => resolve());
  });
  socket.terminate();
  assert.equal(coreOpened, 0, "unauthenticated requests must not open the local Home while a stored owner exists");
  assert.equal(coreRequests, 0, "no business request may execute in signed-out stored-owner mode");

  // 3. Sign in and explicitly log out, which also clears the stored owner.
  accountCookie = "";
  const secondBegin = await authRequest("/api/personal/login?returnTo=%2F", { method: "POST", body: "{}" });
  assert.equal(secondBegin.status, 200, await secondBegin.clone().text());
  assert.equal((await completeInstallationLogin(authRequest, (await secondBegin.json() as { loginUrl: string }).loginUrl, "alice@example.test")).status, 200);
  const status = await authRequest("/api/personal/status?page=owner-gate");
  assert.equal(status.status, 200);
  assert.equal((await status.json() as { identity: { userId: string } }).identity.userId, "alice");
  const business = await fetch(reserved.origin + "/", { redirect: "manual", headers: { Cookie: accountCookie } });
  // The fixed part of the name, which is the pool's; the random part after it may hold a dash of its own.
  const pool = (cookie: string) => /^molis-work-web-[0-9a-f]{16}-[0-9a-f]{12}/u.exec(cookie)![0];
  const minted = business.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"));
  assert.ok(minted, "someone signed in gets a business page session");
  assert.notEqual(pool(landing.cookie), pool(minted), "a sign-in page never mints into the business sessions' cookies");
  const startPrep = await authRequest("/api/personal/prepare?action=start&page=owner-gate&intent=logout", { method: "POST", body: "{}" });
  assert.equal(startPrep.status, 200, await startPrep.clone().text());
  const { id: prepId } = await startPrep.json() as { id: string };
  assert.equal((await authRequest(`/api/personal/prepare?action=ack&page=owner-gate&id=${prepId}`, { method: "POST", body: "{}" })).status, 200);
  const loggedOut = await authRequest(`/api/personal/logout?page=owner-gate&preparation=${prepId}`, { method: "POST", body: "{}" });
  assert.equal(loggedOut.status, 200, await loggedOut.clone().text());

  // 4. Signed out, with no owner stored either: the same sign-in page and the same refusals (decision 70, ASR-02). Neither the page left
  // open from before nor a new one, nor the installation's control token, reaches the device's own space.
  const opened = coreOpened, answered = coreRequests;
  const signedOut = await readPage(reserved.origin);
  assert.match(signedOut.html, /data-owner-gate-entry/);
  const page = ({ cookie, proof }: { cookie: string; proof: string }) => ({ Cookie: cookie, [HEADER]: proof });
  for (const [held, credentials] of Object.entries<Record<string, string>>({
    "the earlier sign-in page": page(landing), "a new sign-in page": page(signedOut), "the control token": { "x-molis-work-control-token": rootToken },
  })) {
    const written = await fetch(reserved.origin + "/api/settings/projects", {
      method: "POST",
      headers: { Origin: reserved.origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), ...credentials },
      body: JSON.stringify({ display_name: "Nobody signed in", user_confirmed: true }),
    });
    assert.equal(written.status, 401, held);
    for (const path of ["/api/settings/projects", "/api/spaces", "/projects/personal/api/events"])
      assert.equal((await fetch(reserved.origin + path, { headers: { Origin: reserved.origin, ...credentials } })).status, 401, `${held}: ${path}`);
    assert.equal((await fetch(reserved.origin + "/api/sync", { headers: { Origin: reserved.origin, ...credentials } })).status, 403, held);
  }
  assert.equal(coreOpened, opened, "nobody signed in must not open the device's own space");
  assert.equal(coreRequests, answered);
});

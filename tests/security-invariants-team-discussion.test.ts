import assert from "node:assert/strict";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PlatformShellTopic } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { onPlatformChange } from "@molis-ai/molis-work-app-local-host/testing";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";

test("S-team-discussion a delayed submit after revocation cannot enqueue or send", async (t) => {
  const originalLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  t.after(() => {
    if (originalLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = originalLocal;
  });
  let linkRead: (() => void) | undefined;
  const runtime = await serveHomeRuntime(t, {}, { cloudImLease: {
    userId: "author", authOrigin: "https://auth.invalid", applicationId: "work",
    signal: new AbortController().signal,
    assertCurrent() { linkRead?.(); },
    async accessToken() { return "fixture-account"; },
  } });
  const project = await runtime.project("Shared");
  const base = "/projects/" + project.project_id + "/api/cloud-im";
  const room = { id: "room", projectId: "remote", tenantId: "team", title: "Shared", lastSequence: 0 };
  const originalFetch = globalThis.fetch;
  const sends: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("http://127.0.0.1:8788/")) return originalFetch(input, init);
    switch (new URL(input).pathname) {
      case "/v1/im/shares": return Response.json({projectId: "remote"});
      case "/v1/im/rooms/ensure": return Response.json(room);
      case "/v1/im/rooms/room/bootstrap": return Response.json({room, threads: [], messages: [], reads: []});
      case "/v1/im/rooms/room/messages":
        sends.push(JSON.parse(String(init?.body)).clientId);
        throw new TypeError("Offline");
      case "/v1/im/shares/revoke": return new Response(null,{status: 204});
      default: throw new Error("Unexpected Worker path " + new URL(input).pathname);
    }
  });
  assert.equal((await runtime.request(base + "/publish", {method: "POST", body: {tenantId: "team"}})).status, 200);
  const path = base + "/rooms/room/messages";
  assert.equal((await runtime.request(path, {method: "POST", body: {client_id: "prior", body: "my draft"}})).status, 503);

  // Hold the request body until the Host has captured the binding, then withdraw access.
  const captured = deferred();
  linkRead = captured.resolve;
  const pending = http.request(runtime.origin + path, {method: "POST", headers: {
    origin: runtime.origin, "content-type": "application/json", "x-molis-work-control-token": runtime.token,
    "x-molis-work-idempotency-key": randomUUID(),
  }});
  t.after(() => pending.destroy());
  const result = new Promise<number | undefined>((resolve, reject) => {
    pending.on("error", reject);
    pending.on("response", res => { res.resume(); resolve(res.statusCode); });
  });
  pending.write('{"client_id":"late",');
  await captured.promise;
  linkRead = undefined;
  assert.equal((await runtime.request(base + "/revoke", {method: "POST", body: {}})).status, 200);
  pending.end('"body":"late"}');
  assert.equal(await result, 403);
  assert.deepEqual(sends, ["prior"]);
  const state = await (await runtime.request(base + "/state")).json();
  assert.equal(state.revoked, true);
  assert.deepEqual(state.drafts, ["my draft"]);
  const db = new DatabaseSync(join(runtime.home, "home", "home.db"), {readOnly: true});
  try {
    assert.equal(db.prepare("SELECT count(*) n FROM cloud_im_outbox WHERE held=0").get()?.n, 0);
  } finally {
    db.close();
  }
});

// The Worker side (membership and share checked inside the commit) runs in apps/sync-worker/im.test.mjs on real D1; the
// root suite has no Worker build, so here the Worker is a stand-in answering exactly as that commit refusal does.
test("S-team-discussion a send the Worker refuses at commit after the author left the team is not kept, resent or shown", async (t) => {
  const originalLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  t.after(() => {
    if (originalLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = originalLocal;
  });
  const runtime = await serveHomeRuntime(t, {}, { cloudImLease: {
    userId: "author", authOrigin: "https://auth.invalid", applicationId: "work",
    signal: new AbortController().signal,
    assertCurrent() {},
    async accessToken() { return "fixture-account"; },
  } });
  const project = await runtime.project("Left team");
  const base = "/projects/" + project.project_id + "/api/cloud-im";
  const room = { id: "room-left", projectId: "remote-left", tenantId: "team", title: "Left team", lastSequence: 0 };
  const originalFetch = globalThis.fetch;
  const sends: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("http://127.0.0.1:8788/")) return originalFetch(input, init);
    switch (new URL(input).pathname) {
      case "/v1/im/shares": return Response.json({projectId: "remote-left"});
      case "/v1/im/rooms/ensure": return Response.json(room);
      case "/v1/im/rooms/room-left/bootstrap": return Response.json({room, threads: [], messages: [], reads: []});
      // Admitted, then refused by the membership condition of its own transaction (server/src/im/access.rs).
      case "/v1/im/rooms/room-left/messages":
        sends.push(JSON.parse(String(init?.body)).clientId);
        return Response.json({error: "FORBIDDEN"}, {status: 403});
      default: throw new Error("Unexpected Worker path " + new URL(input).pathname);
    }
  });
  assert.equal((await runtime.request(base + "/publish", {method: "POST", body: {tenantId: "team"}})).status, 200);
  const path = base + "/rooms/room-left/messages";
  assert.equal((await runtime.request(path, {method: "POST", body: {client_id: "late", body: "said too late"}})).status, 403);
  assert.equal((await runtime.request(path, {method: "POST", body: {client_id: "again", body: "and again"}})).status, 403);
  assert.deepEqual(sends, ["late"], "the refused send is neither retried nor followed by another");
  const state = await (await runtime.request(base + "/state")).json();
  assert.equal(state.revoked, true);
  assert.deepEqual(state.drafts, ["said too late"], "the author keeps their own words, unsent");
  const db = new DatabaseSync(join(runtime.home, "home", "home.db"), {readOnly: true});
  try {
    assert.equal(db.prepare("SELECT count(*) n FROM cloud_im_outbox WHERE held=0").get()?.n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM cloud_im_messages").get()?.n, 0);
  } finally {
    db.close();
  }
});

// `server/src/im/access.rs`: a disabled team refuses every write with TENANT_DISABLED while its owner and administrators still read.
test("S-team-discussion a disabled team refuses its owner's writes, and the discussion they may still read stays; a refused read ends it at once", async (t) => {
  const originalLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  t.after(() => {
    if (originalLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = originalLocal;
  });
  const runtime = await serveHomeRuntime(t, {}, { cloudImLease: {
    userId: "owner", authOrigin: "https://auth.invalid", applicationId: "work",
    signal: new AbortController().signal,
    assertCurrent() {},
    async accessToken() { return "fixture-account"; },
  } });
  const project = await runtime.project("Disabled team");
  const base = "/projects/" + project.project_id + "/api/cloud-im";
  const room = { id: "room-off", projectId: "remote-off", tenantId: "team", title: "Disabled team", lastSequence: 1 };
  const message = (sequence: number, body: string) => ({ id: "m-" + sequence, roomId: room.id, threadId: null, body, sequence, createdAt: 1700000000,
    authorUserId: "peer", authorDisplayName: "Peer", quoteId: null, sharedMessageId: null, clientId: "c-" + sequence });
  let offline = false, withdrawn = false;
  const originalFetch = globalThis.fetch;
  const writes: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("http://127.0.0.1:8788/")) return originalFetch(input, init);
    const { pathname } = new URL(input);
    switch (pathname) {
      case "/v1/im/shares": return Response.json({ projectId: room.projectId });
      case "/v1/im/rooms/ensure": return Response.json(room);
      case "/v1/im/rooms/room-off/bootstrap": return Response.json({ room, threads: [], messages: [message(1, "first")], reads: [] });
      case "/v1/im/rooms/room-off/changes":
        if (withdrawn) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
        return Response.json({ afterSequence: 2, lastSequence: 2, threads: [], messages: [message(2, "still readable")] });
      case "/v1/im/rooms/room-off/messages": case "/v1/im/rooms/room-off/read":
        writes.push(pathname.split("/").at(-1)!);
        if (offline) throw new TypeError("Offline");
        return Response.json({ error: "TENANT_DISABLED" }, { status: 403 });
      default: throw new Error("Unexpected Worker path " + pathname);
    }
  });
  assert.equal((await runtime.request(base + "/publish", { method: "POST", body: { tenantId: "team" } })).status, 200);
  const at = base + "/rooms/room-off";
  const shown = async () => (await (await runtime.request(at + "/messages")).json() as { messages: Array<{ body: string }> }).messages.map(row => row.body);
  const linked = async () => { const state = await (await runtime.request(base + "/state")).json() as { linked: boolean; revoked: boolean }; return [state.linked, state.revoked]; };

  // Reading to the end marks the room read by itself: that refused write is reported and nothing more.
  assert.equal((await runtime.request(at + "/read", { method: "POST", body: { message_id: "m-1" } })).status, 403);
  assert.deepEqual(await linked(), [true, false]);
  assert.deepEqual(await shown(), ["first"]);

  // A message kept from an offline moment is refused too: the person hears it when they send, and the discussion still opens and moves on.
  offline = true;
  assert.equal((await runtime.request(at + "/messages", { method: "POST", body: { client_id: "kept", body: "my words" } })).status, 503);
  offline = false;
  assert.equal((await runtime.request(at + "/messages", { method: "POST", body: { client_id: "second", body: "again" } })).status, 403);
  assert.equal((await runtime.request(base + "/session")).status, 200);
  assert.equal((await runtime.request(at + "/refresh", { method: "POST", body: {} })).status, 200);
  assert.deepEqual(await shown(), ["first", "still readable"]);
  assert.deepEqual(await linked(), [true, false]);
  assert.deepEqual([...new Set(writes)].sort(), ["messages", "read"]);

  withdrawn = true;
  assert.equal((await runtime.request(at + "/refresh", { method: "POST", body: {} })).status, 403);
  assert.deepEqual(await linked(), [false, true], "a refused read is access gone");
  const state = await (await runtime.request(base + "/state")).json() as { drafts: string[] };
  assert.deepEqual(state.drafts, ["my words", "again"], "their own unsent words stay with them");
});

test("P1-11 / localhost-02 cloud-im retires per-room SSE/polling and publishes room changes on /api/events (`cloud-im` topic)", async (t) => {
  const originalLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  t.after(() => {
    if (originalLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = originalLocal;
  });
  const runtime = await serveHomeRuntime(t, {}, { cloudImLease: {
    userId: "author", authOrigin: "https://auth.invalid", applicationId: "work",
    signal: new AbortController().signal,
    assertCurrent() {},
    async accessToken() { return "fixture-account"; },
  } });
  const topics: PlatformShellTopic[] = [];
  t.after(onPlatformChange(runtime.home, topic => topics.push(topic)));

  const project = await runtime.project("Cloud SSE");
  const base = "/projects/" + project.project_id + "/api/cloud-im";
  const room = { id: "room-sse", projectId: "remote-sse", tenantId: "team", title: "Cloud SSE", lastSequence: 0 };
  let changePolls = 0;
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("http://127.0.0.1:8788/")) return originalFetch(input, init);
    const url = new URL(input);
    switch (url.pathname) {
      case "/v1/im/shares": return Response.json({ projectId: "remote-sse" });
      case "/v1/im/rooms/ensure": return Response.json(room);
      case "/v1/im/rooms/room-sse/bootstrap": return Response.json({ room, threads: [], messages: [], reads: [] });
      case "/v1/im/rooms/room-sse/changes": {
        changePolls += 1;
        return Response.json({
          afterSequence: 1,
          lastSequence: 1,
          threads: [],
          messages: [{
            id: "m-1", roomId: "room-sse", threadId: null, body: "hello over sse", sequence: 1,
            createdAt: 1700000000, authorUserId: "peer", authorDisplayName: "Peer",
            quoteId: null, sharedMessageId: null, clientId: "c-1",
          }],
        });
      }
      default: throw new Error("Unexpected Worker path " + url.pathname);
    }
  });

  assert.equal((await runtime.request(base + "/publish", { method: "POST", body: { tenantId: "team" } })).status, 200);
  assert.ok(topics.includes("cloud-im"), "binding a cloud room must emit a cloud-im platform frame");

  // Retired per-room SSE endpoint returns 404 (no second EventSource or 2.5s polling loop).
  const retiredEvents = await runtime.request(base + "/rooms/room-sse/events");
  assert.equal(retiredEvents.status, 404);
  assert.equal(changePolls, 0, "no background polling timer may call /changes");

  // Explicit on-demand refresh pulls new changes and emits a cloud-im platform frame for /api/events.
  const before = topics.filter(topic => topic === "cloud-im").length;
  const synced = await runtime.request(base + "/rooms/room-sse/refresh", { method: "POST", body: {} });
  assert.equal(synced.status, 200);
  assert.equal(changePolls, 1);
  assert.ok(topics.filter(topic => topic === "cloud-im").length > before, "new cloud changes must emit a cloud-im platform frame");
});

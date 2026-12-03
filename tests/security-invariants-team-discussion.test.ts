import assert from "node:assert/strict";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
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

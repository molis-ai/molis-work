// D-03 (user decision, 2026-12-21): a cloud discussion message that could not be sent waits where its author can see it, take it back or delete it.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

interface Sent { client: string; body: string }
interface Waiting { client_id: string; thread_id: string | null; body: string; subjects: unknown[]; refused: null | { error: string; text_key: string } }

/** One shared discussion over real HTTP; the Worker is a stand-in that keeps messages once per author and client id, as its table does. */
async function discussion(t: TestContext) {
  const local = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  t.after(() => { if (local === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL; else process.env.MOLIS_WORK_SYNC_LOCAL = local; });
  const runtime = await serveHomeRuntime(t, {}, { cloudImLease: {
    userId: "author", authOrigin: "https://auth.invalid", applicationId: "work", signal: new AbortController().signal,
    assertCurrent() {}, async accessToken() { return "fixture-account"; },
  } });
  const project = await runtime.project("Shared");
  const base = "/projects/" + project.project_id + "/api/cloud-im", at = base + "/rooms/room";
  const room = { id: "room", projectId: "remote", tenantId: "team", title: "Shared", lastSequence: 0 };
  const stored: Sent[] = [], attempts: string[] = [];
  const worker = { online: true, loseAnswer: false, withdrawn: false, refuse: undefined as undefined | ((body: string) => Response | undefined) };
  const row = (sent: Sent, index: number) => ({ id: "m-" + (index + 1), roomId: "room", threadId: null, body: sent.body, sequence: index + 1, createdAt: 1700000000,
    authorUserId: "author", authorDisplayName: "Author", quoteId: null, sharedMessageId: null, clientId: sent.client });
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("http://127.0.0.1:8788/")) return originalFetch(input, init);
    const url = new URL(input);
    if (!worker.online) throw new TypeError("Offline");
    switch (url.pathname) {
      case "/v1/im/shares": return Response.json({ projectId: "remote" });
      case "/v1/im/rooms/ensure": return Response.json(room);
      case "/v1/im/rooms/room/bootstrap": return Response.json({ room, threads: [], messages: [], reads: [] });
      case "/v1/im/rooms/room/changes": {
        if (worker.withdrawn) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
        const after = Number(url.searchParams.get("afterSequence"));
        if (after >= stored.length) return new Response(null, { status: 304 });
        return Response.json({ afterSequence: stored.length, lastSequence: stored.length, threads: [], messages: stored.map(row).slice(after) });
      }
      case "/v1/im/rooms/room/messages": {
        const { clientId, body } = JSON.parse(String(init?.body)) as { clientId: string; body: string };
        attempts.push(body);
        if (worker.withdrawn) return Response.json({ error: "FORBIDDEN" }, { status: 403 });
        const refused = worker.refuse?.(body);
        if (refused) return refused;
        if (!stored.some(sent => sent.client === clientId)) stored.push({ client: clientId, body });
        if (worker.loseAnswer) throw new TypeError("Connection lost");
        const index = stored.findIndex(sent => sent.client === clientId);
        return Response.json({ message: row(stored[index]!, index) });
      }
      default: throw new Error("Unexpected Worker path " + url.pathname);
    }
  });
  const post = (path: string, body: unknown = {}) => runtime.request(path, { method: "POST", body });
  assert.equal((await post(base + "/publish", { tenantId: "team" })).status, 200);
  return {
    worker, stored, attempts, base,
    send: async (client: string, body: string, extra: object = {}) => (await post(at + "/messages", { client_id: client, body, ...extra })).status,
    refresh: async () => (await post(at + "/refresh")).status,
    waiting: async () => (await (await runtime.request(at + "/waiting")).json() as { waiting: Waiting[] }).waiting,
    async withdraw(client: string) {
      const reply = await post(at + "/waiting/" + client + "/withdraw");
      return { status: reply.status, ...await reply.json() as { withdrawn?: Waiting | null; sent?: { body: string } | null } };
    },
    state: async () => await (await runtime.request(base + "/state")).json() as { revoked: boolean; drafts?: string[] },
  };
}

test("D-03 a message written offline is listed as waiting and goes out once when the connection is back", async t => {
  const f = await discussion(t);
  f.worker.online = false;
  const words = "  first line\nsecond line 🌿 ", subjects = [{ kind: "goal", id: "g-1" }];
  assert.equal(await f.send("one", words, { subjects }), 503);
  // Every page reads the same queue, so a reload finds it again.
  for (let load = 0; load < 2; load++) assert.deepEqual((await f.waiting()).map(({ client_id, body, subjects: objects, refused }) => ({ client_id, body, objects, refused })),
    [{ client_id: "one", body: words, objects: subjects, refused: null }]);
  f.worker.online = true;
  assert.equal(await f.refresh(), 200);
  assert.equal(await f.refresh(), 200);
  assert.deepEqual(f.stored, [{ client: "one", body: words }]);
  assert.deepEqual(await f.waiting(), []);
});

test("D-03 a message taken back, changed and sent again reaches the others once; a deleted one never does", async t => {
  const f = await discussion(t);
  f.worker.online = false;
  assert.equal(await f.send("old", "meet at 3"), 503);
  assert.equal(await f.send("unwanted", "never mind"), 503);
  const back = await f.withdraw("old");
  assert.deepEqual([back.status, back.withdrawn?.body, back.sent], [200, "meet at 3", null]);
  assert.equal((await f.withdraw("unwanted")).status, 200);
  assert.deepEqual(await f.waiting(), []);
  f.worker.online = true;
  assert.equal(await f.send("new", "meet at 4"), 200);
  assert.equal(await f.refresh(), 200);
  assert.deepEqual(f.stored.map(sent => sent.body), ["meet at 4"]);
  assert.equal((await f.withdraw("old")).status, 404);
});

test("D-03 a message that had just been sent is not handed back: its author is told it is out", async t => {
  const f = await discussion(t);
  f.worker.loseAnswer = true;
  assert.equal(await f.send("lost", "already there"), 503);
  assert.deepEqual((await f.waiting()).map(row => row.client_id), ["lost"]);
  f.worker.loseAnswer = false;
  const reply = await f.withdraw("lost");
  assert.deepEqual([reply.status, reply.withdrawn, reply.sent?.body], [200, null, "already there"]);
  assert.equal(await f.refresh(), 200);
  assert.deepEqual(f.stored.map(sent => sent.body), ["already there"]);
});

for (const [name, status, error, key] of [
  ["invalid", 400, "INVALID_REQUEST", "common.error.invalid"],
  ["not allowed to write", 403, "TENANT_DISABLED", "common.error.forbidden"],
] as const) test(`D-03 a message the server refuses for good (${name}) keeps its words and the reason, is not retried, and does not hold up the next`, async t => {
  const f = await discussion(t);
  f.worker.online = false;
  assert.equal(await f.send("bad", "refused words"), 503);
  f.worker.online = true;
  f.worker.refuse = body => body === "refused words" ? Response.json({ error }, { status }) : undefined;
  assert.equal(await f.send("good", "fine"), 200);
  assert.equal(await f.refresh(), 200);
  const [kept, ...rest] = await f.waiting();
  assert.deepEqual([kept?.body, kept?.refused?.text_key, rest.length], ["refused words", key, 0]);
  assert.ok(kept?.refused?.error);
  assert.deepEqual(f.attempts, ["refused words", "fine"], "tried once");
  assert.equal(await f.send("direct", "refused words"), status, "a send refused at once says so");
  assert.equal((await f.withdraw("bad")).withdrawn?.body, "refused words");
});

test("C-09 D-03 nothing that waited or was refused is sent after the share is withdrawn, and the author keeps the words", async t => {
  const f = await discussion(t);
  f.worker.refuse = () => Response.json({ error: "TENANT_DISABLED" }, { status: 403 });
  assert.equal(await f.send("refused", "refused words"), 403);
  f.worker.online = false;
  assert.equal(await f.send("waiting", "waiting words"), 503);
  Object.assign(f.worker, { online: true, refuse: undefined, withdrawn: true });
  assert.equal(await f.refresh(), 403);
  const tried = f.attempts.length;
  assert.equal(await f.refresh(), 403);
  assert.equal((await f.withdraw("waiting")).status, 403);
  assert.equal(f.attempts.length, tried);
  assert.deepEqual(f.stored, []);
  const state = await f.state();
  assert.deepEqual([state.revoked, state.drafts], [true, ["refused words", "waiting words"]]);
});

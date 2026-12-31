import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationReadResult, ConversationSearchResult } from "@molis-ai/molis-work-contracts/services/conversations";
import type { ImSearchPage } from "@molis-ai/molis-work-contracts/services/im";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";

// R2: a team room's search pages like a room on this machine (ImSearchPage); no fixed count leaves matches out.
test("cloud-im search reads page after page by cursor, the caller choosing the size, and says when there is no more", async (t) => {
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
  const project = await runtime.project("Shared");
  const base = "/projects/" + project.project_id + "/api/cloud-im";
  const room = { id: "room", projectId: "remote", tenantId: "team", title: "Shared", lastSequence: 0 };
  // 250 matching messages on the service, which pages them newest first. It numbers the messages of all its rooms together, so this one's are far apart.
  const all = Array.from({ length: 250 }, (_, index) => ({ sequence: (index + 1) * 60, id: `m-${index + 1}`, roomId: "room", threadId: null,
    authorUserId: "author", authorDisplayName: "Author", body: `match ${index + 1}`, quoteId: null, sharedMessageId: null, subjects: [], clientId: `c-${index + 1}`, createdAt: 1_800_000_000 }));
  const topic = all.slice(0, 3).map(row => ({ ...row, id: "topic-" + row.id, threadId: "topic", body: "topic " + row.sequence }));
  const newer = { id: "newer", title: "Newer", sourceMessageId: null, createdAt: 1_800_000_001 };
  const older = { ...newer, id: "older", title: "Older", createdAt: 1_800_000_000 };
  let heldSearch: { arrived: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  let retraction: typeof all[number] | undefined;
  const asked: URLSearchParams[] = [];
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("http://127.0.0.1:8788/")) return originalFetch(input, init);
    const url = new URL(input);
    switch (url.pathname) {
      case "/v1/im/shares": return Response.json({ projectId: "remote" });
      case "/v1/im/rooms/ensure": return Response.json(room);
      // The newest topic comes with the room, the older one on a page of its own.
      case "/v1/im/rooms/room/bootstrap": return Response.json({ room, threads: [newer], nextThread: "1800000001:newer", messages: [], reads: [] });
      case "/v1/im/rooms/room/threads": {
        assert.equal(url.searchParams.get("before"), "1800000001:newer");
        return Response.json({ threads: [older], nextThread: null });
      }
      case "/v1/im/rooms/room/changes": {
        const after = Number(url.searchParams.get("afterSequence"));
        if (after && !retraction) return Response.json({ messages: all.filter(row => row.sequence > after).slice(0, 20), threads: [], afterSequence: after + 1, lastSequence: room.lastSequence });
        const next = retraction && retraction.sequence > after ? retraction : undefined;
        return Response.json({ messages: next ? [next] : [], threads: [], afterSequence: next?.sequence ?? after,
          lastSequence: retraction?.sequence ?? room.lastSequence });
      }
      case "/v1/im/rooms/room/messages": {
        const before = Number(url.searchParams.get("beforeSequence")), size = Number(url.searchParams.get("limit"));
        if (url.searchParams.get("threadId") === "topic") return Response.json({ messages: topic.toReversed() });
        return Response.json({ messages: all.filter(row => row.sequence < before).reverse().slice(0, size) });
      }
      case "/v1/im/rooms/room/search": {
        if (url.searchParams.get("q") === "topic") return Response.json({ messages: [topic[1]], nextBeforeSequence: null });
        asked.push(url.searchParams);
        const before = Number(url.searchParams.get("beforeSequence") ?? Number.MAX_SAFE_INTEGER), size = Number(url.searchParams.get("limit"));
        const rows = all.filter(row => row.sequence < before).sort((a, b) => b.sequence - a.sequence).slice(0, size + 1);
        const more = rows.length > size, page = rows.slice(0, size);
        if (heldSearch) {
          const { arrived, release } = heldSearch;
          heldSearch = undefined;
          arrived.resolve();
          await release.promise;
        }
        return Response.json({ messages: page, nextBeforeSequence: more ? page.at(-1)!.sequence : null });
      }
      default: throw new Error("Unexpected Worker path " + url.pathname);
    }
  });
  assert.equal((await runtime.request(base + "/publish", { method: "POST", body: { tenantId: "team" } })).status, 200);

  await t.test("opening a room reads its topics page after page", async () => {
    const opened = await (await runtime.request(base + "/rooms/room")).json() as { threads: { title: string }[] };
    assert.deepEqual(opened.threads.map(row => row.title).sort(), ["Newer", "Older"]);
  });

  await t.test("looked through with everything else the person said, what is typed stays here; read in place, one found alone has its neighbours", async () => {
    // One message of the middle is here, and nothing around it.
    assert.equal(((await (await runtime.request(base + "/rooms/room/search?q=match&page_size=1&cursor=6001")).json()) as ImSearchPage).items[0]!.id, "m-100");
    asked.length = 0;
    const mine = `/projects/${project.project_id}/api/memory/conversations`, found = await (await runtime.request(mine + "?from=molis&query=match")).json() as ConversationSearchResult;
    const [talk] = found.conversations;
    assert.deepEqual([talk!.discussion, talk!.passages.map(one => one.round), talk!.last_activity_at, asked], [true, ["m-100"], new Date(1_800_000_000_000).toISOString(), []]);
    assert.ok(found.sources.some(one => one.reason === "kept_here"));
    const read = async () => (await (await runtime.request(`${mine}/read?discussion=1&around=m-100&limit=5&conversation=${encodeURIComponent(talk!.conversation)}`)).json() as ConversationReadResult).said.map(one => one.round);
    assert.deepEqual(await read(), ["m-98", "m-99", "m-100", "m-101", "m-102"]);
  });

  const seen: string[] = [];
  let cursor: string | null = null, pages = 0;
  do {
    const response = await runtime.request(base + "/rooms/room/search?q=match&page_size=80" + (cursor ? "&cursor=" + cursor : ""));
    assert.equal(response.status, 200);
    const page = await response.json() as ImSearchPage;
    seen.push(...page.items.map(item => item.id));
    cursor = page.next_cursor;
    pages += 1;
  } while (cursor);
  assert.deepEqual(seen, all.map(row => row.id).reverse(), "every match, newest first, none left out");
  assert.ok(pages > 1);
  assert.ok(asked.every(params => params.get("limit") === "80"), "the caller's page size goes to the service");
  assert.equal(asked[0]!.has("beforeSequence"), false);

  await t.test("a single search hit does not stand in for a thread's first page", async () => {
    const found = await runtime.request(base + "/rooms/room/search?q=topic");
    assert.deepEqual((await found.json() as ImSearchPage).items.map(item => item.id), [topic[1]!.id]);
    const response = await runtime.request(base + "/rooms/room/threads/topic/messages");
    const page = await response.json() as { messages: { id: string }[]; has_more: boolean };
    assert.deepEqual(page.messages.map(row => row.id), topic.map(row => row.id));
    assert.equal(page.has_more, false);
  });

  const history = async (before: number) => {
    const response = await runtime.request(base + "/rooms/room/messages?before=" + before);
    assert.equal(response.status, 200);
    return await response.json() as { messages: { sequence: number }[]; has_more: boolean; next_before: number | null };
  };
  const first = await history(all.at(-1)!.sequence + 1);
  assert.ok(first.has_more);
  assert.equal(first.next_before, first.messages[0]!.sequence);
  const fullLast = await history(all[first.messages.length]!.sequence);
  assert.equal(fullLast.messages.length, first.messages.length);
  assert.equal(fullLast.messages[0]!.sequence, all[0]!.sequence);
  assert.equal(fullLast.has_more, false);
  assert.equal(fullLast.next_before, null);

  // Looks like a cursor or page size but is not valid: refused before the service is asked.
  const before = asked.length;
  for (const bad of ["0", "-3", "1.5", "abc"])
    assert.equal((await runtime.request(base + "/rooms/room/search?q=match&cursor=" + bad)).status, 400, bad);
  for (const bad of ["0", "-1", "101", "99999"])
    assert.equal((await runtime.request(base + "/rooms/room/search?q=match&page_size=" + bad)).status, 400, `page_size=${bad}`);
  assert.equal(asked.length, before);
  assert.equal((await runtime.request(base + "/rooms/room/search?q=match&page_size=100")).status, 200);

  await t.test("T4 a search result that arrives after a retraction cannot restore old text", async () => {
    const arrived = deferred(), release = deferred();
    heldSearch = { arrived, release };
    const pending = runtime.request(base + "/rooms/room/search?q=match&page_size=1");
    await arrived.promise;
    const original = all.at(-1)!;
    retraction = { ...original, sequence: original.sequence + 1, body: "…" };
    try {
      assert.equal((await runtime.request(base + "/rooms/room/refresh", { method: "POST", body: {} })).status, 200);
    } finally {
      release.resolve();
    }
    const response = await pending;
    assert.equal(response.status, 200);
    const page = await response.json() as ImSearchPage;
    assert.deepEqual(page, { items: [], next_cursor: String(original.sequence) });
    const history = await runtime.request(base + "/rooms/room/messages");
    assert.equal(history.status, 200);
    const { messages } = await history.json() as { messages: Array<{ id: string; body: string; sequence: number }> };
    const current = messages.find(row => row.id === retraction!.id);
    assert.equal(current?.body, "…");
    assert.equal(current?.sequence, retraction.sequence);
  });
});

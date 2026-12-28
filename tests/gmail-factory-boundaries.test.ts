import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createGmailProvider } from "@molis-ai/molis-work-integration-catalog";

test("RAC-127 / RAC-128: provider preserves resolver receivers, per-call tokens, clocks and ordered fetch context through mapping", async () => {
  const paths: string[] = [];
  const nowMs = 1800000000000;
  let clockReads = 0;
  let phase = "health";
  let syncReceiver: unknown;
  const options = {
    calls: 0,
    getNowMs: () => { clockReads += 1; return nowMs; },
    async resolveUsableToken(input: { nowMs?: number }) {
      assert.equal(input.nowMs, nowMs);
      this.calls += 1;
      return { ok: true as const, accessToken: `access-${this.calls}` };
    },
    async fetchImpl(this: unknown, input: string, init?: RequestInit) {
      // W5-10 equivalence guards preserve health's bare fetch call and sync's shared receiver from before the split.
      // They are not public plugin contracts; reassess them if an accepted W5-11 spec changes the behavior.
      if (phase === "health") assert.equal(this, undefined, "health invokes the captured fetch as a bare function");
      else {
        assert.ok(this && typeof this === "object");
        syncReceiver ??= this;
        assert.equal(this, syncReceiver, "all sync requests share the original context");
      }
      assert.equal(new Headers(init?.headers).get("Authorization"), phase === "health" ? "Bearer access-1" : "Bearer access-2");
      const url = new URL(input);
      paths.push(url.pathname);
      if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "200", emailAddress: "ME@example.test" });
      if (url.pathname.endsWith("/messages")) {
        return url.searchParams.has("pageToken") ? Response.json({ messages: [{ id: "m1" }, { id: "m2" }] })
          : Response.json({ messages: [{ id: "m1" }], nextPageToken: "more" });
      }
      assert.equal(url.searchParams.get("format"), "full");
      return Response.json({ id: url.pathname.split("/").at(-1), snippet: "Read the document", labelIds: ["INBOX", "UNREAD", "STARRED"], payload: { headers: [{ name: "Subject", value: "A decision" }, { name: "From", value: "colleague@example.test" }, { name: "To", value: "me@example.test" }] } });
    },
  };
  const provider = createGmailProvider(options);
  assert.equal((await provider.health(connectorControl())).ok, true);
  phase = "sync";
  const result = await provider.sync({ cursor: null }, connectorControl());
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) assert.fail("full sync failed");
  assert.deepEqual(paths, ["/gmail/v1/users/me/profile", "/gmail/v1/users/me/profile", "/gmail/v1/users/me/messages", "/gmail/v1/users/me/messages/m1"]);
  assert.equal(result.more, true, "the first sync comes in batches, each stored before the next is read");
  assert.equal(options.calls, 2);
  // W5-10 equivalence guard preserves the original count of clock reads, not a public plugin contract.
  // Reassess this count if an accepted W5-11 spec changes the behavior.
  assert.equal(clockReads, 3);
  const cursor = result.cursor;
  assert.ok(cursor && typeof cursor === "object" && "historyId" in cursor);
  assert.equal(cursor.historyId, "200");
  assert.deepEqual(result.items.map(item => item.externalId), ["gmail-msg-m1"]);
  const item = result.items[0];
  assert.equal(item.externalId, "gmail-msg-m1");
  assert.equal(item.title, "A decision");
  assert.equal(item.occurredAt, new Date(nowMs).toISOString());
  assert.equal(item.priority, "high");
  assert.deepEqual(item.tags, ["gmail", "label:inbox", "label:unread", "label:starred"]);
  assert.doesNotMatch(JSON.stringify(result), /access-[12]/);
});

test("RAC-127: auth-ref methods remain instance-bound and absent optional resolvers do not read the clock", async () => {
  const options = {
    authRef: "ref-a", reads: 0,
    resolveAuthRef(ref: string) { assert.equal(ref, this.authRef); this.reads += 1; return null; },
  };
  const provider = createGmailProvider(options);
  assert.equal((await provider.health(connectorControl())).ok, false);
  assert.equal((await provider.sync({ cursor: null }, connectorControl())).ok, false);
  assert.equal(options.reads, 2);
  const absent = createGmailProvider({ getNowMs: () => assert.fail("absent resolver evaluated its arguments") });
  assert.equal((await absent.health(connectorControl())).ok, false);
  assert.equal((await absent.sync({ cursor: null }, connectorControl())).ok, false);
});

test("a failed later Gmail page leaves the watermark uncommitted and a retry includes that page", async () => {
  let failing = true;
  const provider = createGmailProvider({
    resolveUsableToken: async () => ({ ok: true as const, accessToken: "fixture" }),
    fetchImpl: async input => {
      const url = new URL(input);
      if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "301", emailAddress: "me@example.test" });
      if (url.pathname.endsWith("/messages")) {
        if (!url.searchParams.has("pageToken")) return Response.json({ nextPageToken: "next" });
        return failing ? new Response(null, { status: 503 }) : Response.json({ messages: [{ id: "last" }] });
      }
      return Response.json({ id: "last", labelIds: ["INBOX", "UNREAD"], snippet: "Last page", payload: { headers: [] } });
    },
  });
  const first = await provider.sync({ cursor: null }, connectorControl());
  assert.ok(first.ok);
  assert.deepEqual([first.more, (first.cursor as { listing?: string }).listing], [true, "next"], "what is stored says where the listing goes on, not that it is done");
  const initial = await provider.sync({ cursor: first.cursor }, connectorControl());
  assert.equal(initial.ok, false);
  assert.ok(!("cursor" in initial));
  failing = false;
  const retry = await provider.sync({ cursor: first.cursor }, connectorControl());
  assert.ok(retry.ok);
  assert.equal(retry.more, undefined);
  assert.equal((retry.cursor as { listing?: string }).listing, undefined);
  assert.deepEqual(retry.items.map(item => item.externalId), ["gmail-msg-last"]);
  assert.equal((retry.cursor as { historyId?: string } | null)?.historyId, "301");
});

test("a first sync goes on from its page; a page Google has forgotten, or another range, begins it again", async () => {
  const listed: (string | null)[] = [], known = new Set(["p2"]);
  let now = Date.parse("2026-12-24T08:00:00.000Z");
  const provider = (scope?: string) => createGmailProvider({ accessToken: "token", getNowMs: () => now, ...(scope ? { scope } : {}), fetchImpl: async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "400", emailAddress: "me@example.test" });
    if (!url.pathname.endsWith("/messages")) return Response.json({ id: url.pathname.split("/").at(-1), labelIds: ["INBOX", "UNREAD"], snippet: "x", payload: { headers: [] } });
    const page = url.searchParams.get("pageToken"); listed.push(page);
    if (page && !known.has(page)) return new Response(null, { status: 400 });
    return Response.json(page ? { messages: [{ id: "old" }] } : { messages: [{ id: "new" }], nextPageToken: "p2" });
  } });
  const first = await provider().sync({ cursor: null }, connectorControl()); assert.ok(first.ok);
  const second = await provider().sync({ cursor: structuredClone(first.cursor) }, connectorControl()); assert.ok(second.ok);
  assert.deepEqual([second.items.map(item => item.externalId), second.more], [["gmail-msg-old"], undefined]);
  const other = await provider("in:inbox").sync({ cursor: first.cursor }, connectorControl()); assert.ok(other.ok);
  assert.deepEqual(other.items.map(item => item.externalId), ["gmail-msg-new"]);
  known.clear();
  // Refused right after it was listed, the page was not forgotten: beginning again would list and be refused the same way for ever.
  const refused = await provider().sync({ cursor: first.cursor }, connectorControl());
  assert.equal(refused.ok, false);
  assert.deepEqual(listed.splice(0), [null, "p2", null, "p2"]);
  now += 26 * 60 * 60 * 1_000;
  const forgotten = await provider().sync({ cursor: first.cursor }, connectorControl()); assert.ok(forgotten.ok);
  assert.deepEqual([forgotten.items.map(item => item.externalId), forgotten.more], [["gmail-msg-new"], true]);
  assert.deepEqual(listed, ["p2", null]);
});

test("P1-27 C-04 all Gmail fetch calls set redirect: 'error' across health, full sync, and history sync", async () => {
  const seenRedirects: Array<{ path: string; redirect: RequestRedirect | undefined }> = [];
  const provider = createGmailProvider({
    resolveUsableToken: async () => ({ ok: true as const, accessToken: "fixture" }),
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      seenRedirects.push({ path: url.pathname, redirect: init?.redirect });
      if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "500", emailAddress: "me@example.test" });
      if (url.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "m1" }] });
      if (url.pathname.endsWith("/history")) return Response.json({ historyId: "501", history: [{ id: "501", messagesAdded: [{ message: { id: "m2" } }] }] });
      return Response.json({ id: url.pathname.split("/").at(-1), snippet: "ok", labelIds: ["INBOX"], payload: { headers: [{ name: "Subject", value: "Subj" }] } });
    },
  });
  assert.equal((await provider.health(connectorControl())).ok, true);
  const full = await provider.sync({ cursor: null }, connectorControl());
  assert.equal(full.ok, true);
  assert.ok(full.ok);
  const incremental = await provider.sync({ cursor: full.cursor }, connectorControl());
  assert.equal(incremental.ok, true);
  assert.ok(seenRedirects.length >= 5, "exercised all Gmail fetch paths");
  assert.ok(seenRedirects.every(entry => entry.redirect === "error"), JSON.stringify(seenRedirects));
});

test("Gmail only resumes a listing or a history position for the same mailbox", async () => {
  let emailAddress = "a@example.test", historyId = "500";
  const paths: (string | null)[] = [];
  const provider = createGmailProvider({ accessToken: "fixture", fetchImpl: async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/profile")) return Response.json({ historyId, emailAddress });
    if (url.pathname.endsWith("/history")) { paths.push("history"); return Response.json({ historyId }); }
    const page = url.searchParams.get("pageToken"); paths.push(page);
    return Response.json(page ? {} : { nextPageToken: "next" });
  } });
  const first = await provider.sync({ cursor: null }, connectorControl()); assert.ok(first.ok);
  historyId = "600";
  const second = await provider.sync({ cursor: first.cursor }, connectorControl()); assert.ok(second.ok);
  assert.equal((second.cursor as { historyId: string }).historyId, "500", "preserve the position before the first page");
  emailAddress = "b@example.test";
  for (const cursor of [first.cursor, second.cursor]) {
    const fresh = await provider.sync({ cursor }, connectorControl()); assert.ok(fresh.ok);
    const next = fresh.cursor as { account_email: string; historyId: string };
    assert.deepEqual([next.account_email, next.historyId, fresh.more], [emailAddress, "600", true]);
  }
  assert.deepEqual(paths, [null, "next", null, null]);
});

test("Gmail previews list current messages and keep neither a position nor a continuation", async () => {
  const paths: string[] = [];
  const provider = createGmailProvider({ accessToken: "fixture", fetchImpl: async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "500", emailAddress: "a@example.test" });
    paths.push(url.pathname.split("/").at(-1)!);
    return Response.json(url.pathname.endsWith("/history") ? { historyId: "500" } : { nextPageToken: "next" });
  } });
  const cursor = { v: 1, historyId: "100", mode: "live", at: "2026-09-02T08:00:00.000Z", provenance: "history", scope: "in:inbox is:unread" };
  const result = await provider.sync({ cursor, mode: "preview" }, connectorControl()); assert.ok(result.ok);
  assert.deepEqual([paths, result.cursor, result.more], [["messages"], {}, undefined]);
});

test("Gmail cannot report a connection without a usable profile", async () => {
  for (const profile of [{}, { emailAddress: "mailbox" }]) {
    const provider = createGmailProvider({ accessToken: "fixture", fetchImpl: async () => Response.json(profile) });
    assert.equal((await provider.health(connectorControl())).ok, false);
  }
});

test("Gmail cannot advance over a malformed change", async () => {
  const paths: string[] = [];
  let change: Record<string, unknown> = {};
  const provider = createGmailProvider({ accessToken: "fixture", fetchImpl: async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "200", emailAddress: "me@example.test" });
    if (url.pathname.endsWith("/messages")) return Response.json({});
    if (url.pathname.endsWith("/history")) return Response.json({ historyId: "202", history: [{ id: "201", ...change }] });
    paths.push(url.pathname); return new Response("", { status: 404 });
  } });
  const first = await provider.sync({ cursor: null }, connectorControl()); assert.ok(first.ok);
  for (change of [{ messagesAdded: [{ message: {} }] }, { labelsAdded: {} }, { labelsAdded: [{ message: { id: ".." } }] }]) {
    const next = await provider.sync({ cursor: first.cursor }, connectorControl());
    assert.equal(next.ok, false);
    assert.ok(!("cursor" in next));
  }
  assert.deepEqual(paths, []);
  change = { messages: [{ id: "duplicate" }], messagesDeleted: [{ message: { id: "gone" } }] };
  const next = await provider.sync({ cursor: first.cursor }, connectorControl());
  assert.ok(next.ok);
  assert.deepEqual([next.items, paths], [[], []]);
});

test("Gmail checks current labels before requesting details from history and checks again before reading parts", async () => {
  for (const [scope, matching, outside] of [
    ["is:starred", ["STARRED"], ["INBOX"]],
    ["is:important", ["IMPORTANT"], ["STARRED"]],
    ["in:inbox", ["INBOX"], ["UNREAD"]],
    ["in:inbox is:unread", ["INBOX", "UNREAD"], ["INBOX"]],
  ] as const) {
    const requests: string[] = [];
    const provider = createGmailProvider({ accessToken: "fixture", scope, fetchImpl: async (input, init) => {
      const { pathname, searchParams } = new URL(input);
      assert.equal(init?.redirect, "error");
      if (pathname.endsWith("/profile")) return Response.json({ historyId: "100", emailAddress: "me@example.test" });
      if (pathname.endsWith("/messages")) {
        assert.equal(searchParams.get("q"), scope);
        requests.push(`list ${searchParams.get("fields")}`);
        return Response.json({});
      }
      if (pathname.endsWith("/history")) {
        requests.push(`history ${searchParams.get("fields")}`);
        return Response.json({ historyId: "102", history: [{
          id: "101", messagesAdded: ["outside", "changed", "gone"].map(id => ({ message: { id } })),
          labelsAdded: [{ message: { id: "match" } }],
        }] });
      }
      if (pathname.includes("/attachments/")) {
        requests.push(pathname);
        return Response.json({ data: Buffer.from("Body").toString("base64url") });
      }
      const id = pathname.split("/").at(-1), format = searchParams.get("format");
      requests.push(`${id} ${format} ${searchParams.get("fields") ?? "all"}`);
      if (id === "gone") return new Response(null, { status: 410 });
      if (format === "minimal") return Response.json({ id, labelIds: id === "outside" ? outside : matching });
      return Response.json({ id, labelIds: id === "match" ? matching : outside, payload: {
        mimeType: "text/plain", body: { attachmentId: "body" }, headers: [{ name: "Subject", value: "Notice" }],
      } });
    } });
    const first = await provider.sync({ cursor: null }, connectorControl()); assert.ok(first.ok);
    const next = await provider.sync({ cursor: first.cursor }, connectorControl()); assert.ok(next.ok);
    assert.deepEqual(requests, [
      "list nextPageToken,messages(id)",
      "history historyId,nextPageToken,history(id,messagesAdded(message(id)),labelsAdded(message(id)))",
      "outside minimal id,labelIds", "changed minimal id,labelIds", "changed full all",
      "gone minimal id,labelIds", "match minimal id,labelIds", "match full all", "/gmail/v1/users/me/messages/match/attachments/body",
    ], scope);
    assert.deepEqual(next.items.map(item => item.externalId), ["gmail-msg-match"]);
    assert.equal((next.cursor as { historyId: string }).historyId, "102");
  }
});

test("Gmail cannot advance or request a body when the label check fails", async () => {
  const requests: string[] = [];
  let labels = () => new Response(null, { status: 503 });
  const provider = createGmailProvider({ accessToken: "fixture", scope: "is:starred", fetchImpl: async input => {
    const { pathname, searchParams } = new URL(input);
    if (pathname.endsWith("/profile")) return Response.json({ historyId: "100", emailAddress: "me@example.test" });
    if (pathname.endsWith("/messages")) return Response.json({});
    if (pathname.endsWith("/history")) return Response.json({ historyId: "101", history: [{ id: "101", labelsAdded: [{ message: { id: "mail" } }] }] });
    requests.push(searchParams.get("format")!);
    return labels();
  } });
  const first = await provider.sync({ cursor: null }, connectorControl()); assert.ok(first.ok);
  for (const response of [labels, () => Response.json({ id: "other", labelIds: ["STARRED"] }), () => Response.json({ id: "mail", labelIds: [null] })]) {
    labels = response;
    const next = await provider.sync({ cursor: first.cursor }, connectorControl());
    assert.ok(!next.ok);
    assert.equal(next.failure, "provider");
    assert.ok(!("cursor" in next));
  }
  labels = () => Response.json({ id: "mail", labelIds: [] });
  const retry = await provider.sync({ cursor: first.cursor }, connectorControl()); assert.ok(retry.ok);
  assert.deepEqual(retry.items, []);
  assert.deepEqual(requests, ["minimal", "minimal", "minimal", "minimal"]);
});

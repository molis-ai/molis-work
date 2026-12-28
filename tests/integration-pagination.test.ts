import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import test from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { createGithubProvider } from "@molis-ai/molis-work-integration-catalog";
import { createGmailProvider } from "@molis-ai/molis-work-integration-catalog";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "@molis-ai/molis-work-plugin-feed";
import { countSetAsideDeliveries, fromProjectConnection, SignalsModule } from "@molis-ai/molis-work-plugin-feed/store";
import { feedDatabaseOf } from "./fixtures/feed-library.js";
import { withIntegrationHome } from "./fixtures/integration-home.js";

const AT = "2026-08-30T10:00:00.000Z";
const gmailCursor = { v: 1, historyId: "100", mode: "live", at: AT, provenance: "full_sync", scope: "in:inbox is:unread", account_email: "owner@example.com" };
const json = (value: unknown, init?: ResponseInit) => new Response(JSON.stringify(value), init);
const sourceItems = (feed: FeedApplication, sourceId: string) => feed.snapshot(DEMO_PROJECT_ID).feed_items.filter(item => item.source_id === sourceId);
const sourceAttention = (feed: FeedApplication, sourceId: string) => {
  const ids = new Set(sourceItems(feed, sourceId).map(item => item.item_id));
  return feed.snapshot(DEMO_PROJECT_ID).attention_entries.filter(entry => entry.subject_type === "feed_item" && ids.has(entry.subject_id));
};
const gmailMessage = (id: string) => ({ id, internalDate: String(Date.parse(AT)), labelIds: ["INBOX", "UNREAD"], snippet: `Literal ${id}`,
  payload: { headers: [{ name: "Subject", value: `Message ${id}` }, { name: "From", value: "sender@example.com" }, { name: "To", value: "owner@example.com" }] } });

test("W2-18-GMAIL-01 + W2-18-GMAIL-02: one large history record drains within one run; a detail failure keeps the committed batch and its exact offset", async () => {
  await withIntegrationHome(async home => {
    const ids = Array.from({ length: 52 }, (_, index) => `m-${index + 1}`), reads: string[] = [], labelChecks: string[] = [];
    let fail = false, bootstrapped = false;
    const provider = () => createGmailProvider({ accessToken: "dummy-fixture-token", getNowMs: () => Date.parse(AT), fetchImpl: async url => {
      if (url.includes("/profile")) return json({ historyId: bootstrapped ? "200" : "100", emailAddress: "owner@example.com" });
      if (url.includes("/messages?")) return json({ messages: [] });
      if (url.includes("/history?")) {
        const start = new URL(url).searchParams.get("startHistoryId");
        return json({ historyId: "200", history: start === "200" ? [] : [{ id: "101", messagesAdded: ids.map(id => ({ message: { id } })) }] });
      }
      const id = decodeURIComponent(new URL(url).pathname.split("/").at(-1)!);
      if (new URL(url).searchParams.get("format") === "minimal") {
        labelChecks.push(id);
        return json({ id, labelIds: ["INBOX", "UNREAD"] });
      }
      reads.push(id);
      return fail && id === "m-26" ? json({ error: "fixture failure" }, { status: 503 }) : json(gmailMessage(id));
    } });
    let chain = home.chain(provider());
    const source = chain.source("gmail");
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-record-bootstrap" });
    assert.deepEqual(chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, gmailCursor); bootstrapped = true;
    fail = true;
    await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: "gmail-record-failed" }), error => error instanceof ActionError && error.code === "feed.connector_failed");
    assert.deepEqual(chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, { ...gmailCursor, provenance: "history", position: { historyId: "101", offset: 25 } });
    assert.deepEqual(reads, ids.slice(0, 26));
    assert.deepEqual(labelChecks.splice(0), reads);
    assert.equal(sourceItems(chain.feed, source.source_id).length, 25, "the batch read before the failure stays");
    home.reopen(); chain = home.chain(provider()); fail = false; reads.length = 0;
    const recovered = await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-record-recovery" });
    assert.deepEqual([recovered.run.outcome, recovered.created], ["completed", 27]);
    assert.deepEqual(reads, ids.slice(25));
    assert.deepEqual(labelChecks, reads);
    assert.equal((chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as { historyId: string }).historyId, "200");
    assert.equal("position" in (chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as Record<string, unknown>), false);
    assert.deepEqual(sourceItems(chain.feed, source.source_id).map(item => item.external_id).sort(), ids.map(id => `${source.source_id}:gmail-msg-${id}`).sort());
    const signals = new SignalsModule(fromProjectConnection(feedDatabaseOf(home.store().db, DEMO_PROJECT_ID))).query.list(DEMO_PROJECT_ID, source.source_id);
    assert.deepEqual(signals.map(signal => signal.provider_dedupe_id).sort(), ids.map(id => `gmail-msg-${id}`).sort());
    assert.equal(sourceAttention(chain.feed, source.source_id).length, 52);
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-record-repeat" });
    assert.equal(sourceItems(chain.feed, source.source_id).length, 52);
  });
});

test("a Gmail catch-up stops between batches when the person cancels, keeping what it read; the next run finishes it", async () => {
  await withIntegrationHome(async home => {
    const ids = Array.from({ length: 60 }, (_, index) => `c-${index + 1}`), cancel = new AbortController();
    let bootstrapped = false;
    const port = createGmailProvider({ accessToken: "dummy-fixture-token", getNowMs: () => Date.parse(AT), fetchImpl: async url => {
      if (url.includes("/profile")) return json({ historyId: bootstrapped ? "200" : "100", emailAddress: "owner@example.com" });
      if (url.includes("/messages?")) return json({ messages: [] });
      if (url.includes("/history?")) return json({ historyId: "200", history: new URL(url).searchParams.get("startHistoryId") === "200" ? []
        : [{ id: "101", messagesAdded: ids.map(id => ({ message: { id } })) }] });
      const id = new URL(url).pathname.split("/").at(-1)!;
      if (id === "c-26") cancel.abort();
      return json(gmailMessage(id));
    } });
    const chain = home.chain(port), source = chain.source("gmail");
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-cancel-bootstrap" }); bootstrapped = true;
    await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: "gmail-cancel", signal: cancel.signal }), { name: "AbortError" });
    assert.deepEqual(chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, { ...gmailCursor, provenance: "history", position: { historyId: "101", offset: 25 } });
    assert.equal(sourceItems(chain.feed, source.source_id).length, 25);
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-cancel-after" });
    assert.equal(sourceItems(chain.feed, source.source_id).length, 60);
  });
});

test("a message set aside in the first of two Gmail batches does not end the run, and each batch keeps its own cursor", async () => {
  await withIntegrationHome(async home => {
    const ids = Array.from({ length: 30 }, (_, index) => `s-${index + 1}`);
    let bootstrapped = false, between: unknown;
    const port = createGmailProvider({ accessToken: "dummy-fixture-token", getNowMs: () => Date.parse(AT), fetchImpl: async url => {
      if (url.includes("/profile")) return json({ historyId: bootstrapped ? "200" : "100", emailAddress: "owner@example.com" });
      if (url.includes("/messages?")) return json({ messages: [] });
      if (url.includes("/history?")) return json({ historyId: "200", history: [{ id: "101", messagesAdded: ids.map(id => ({ message: { id } })) }] });
      const id = new URL(url).pathname.split("/").at(-1)!;
      if (id === "s-26") between = chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor;
      return json(gmailMessage(id));
    } });
    const chain = home.chain(port), source = chain.source("gmail");
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-aside-bootstrap" }); bootstrapped = true;
    // The last message of the first batch, the one that carries that batch's cursor, cannot be read in.
    const db = feedDatabaseOf(home.store().db, DEMO_PROJECT_ID);
    db.exec("CREATE TEMP TRIGGER unreadable_mail BEFORE INSERT ON signals WHEN NEW.provider_dedupe_id = 'gmail-msg-s-25' BEGIN SELECT RAISE(ABORT, 'unreadable'); END");
    for (const attempt of [1, 2, 3, 4]) {
      await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: `gmail-aside-${attempt}` }), { code: "feed.source_sync_interrupted" });
    }
    assert.equal(between, undefined, "until it is set aside the second batch is not asked for");
    const setting = await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-aside-5" });
    assert.deepEqual([setting.run.outcome, setting.created, setting.deduped], ["completed", 5, 24]);
    assert.deepEqual(between, { ...gmailCursor, provenance: "history", position: { historyId: "101", offset: 25 } });
    assert.equal((chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as { historyId: string }).historyId, "200");
    assert.deepEqual(countSetAsideDeliveries(fromProjectConnection(db)), { [source.source_id]: 1 });
    assert.deepEqual(sourceItems(chain.feed, source.source_id).map(item => item.external_id).sort(),
      ids.filter(id => id !== "s-25").map(id => `${source.source_id}:gmail-msg-${id}`).sort());
  });
});

test("an expired Gmail history position is recovered by one full sync in the same run, and a full sync that fails is not repeated", async () => {
  await withIntegrationHome(async home => {
    let expired = false, limited = false; const calls: string[] = [];
    const port = createGmailProvider({ accessToken: "dummy-fixture-token", getNowMs: () => Date.parse(AT), fetchImpl: async url => {
      const { pathname } = new URL(url), path = pathname.split("/users/me/")[1]!;
      calls.push(path);
      if (path === "profile") return json({ historyId: expired ? "900" : "100", emailAddress: "owner@example.com" });
      if (path === "history") return expired && new URL(url).searchParams.get("startHistoryId") === "100" ? json({}, { status: 404 }) : json({ historyId: "900", history: [] });
      if (path === "messages") return limited ? json({}, { status: 429, headers: { "retry-after": "120" } })
        : json({ messages: (expired ? ["old", "gap"] : ["old"]).map(id => ({ id })) });
      return json(gmailMessage(path.split("/")[1]!));
    } });
    const chain = home.chain(port), source = chain.source("gmail");
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-expiry-bootstrap" });
    expired = true; limited = true; calls.length = 0;
    await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: "gmail-expiry-limited" }), { code: "feed.connector_failed" });
    assert.deepEqual(calls, ["profile", "history", "profile", "messages"], "one full sync is tried, once");
    const failed = chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id);
    assert.equal(failed.last_error_code, "connector.rate_limited", "the person sees why the full sync stopped");
    assert.equal((failed.cursor as { historyId: string }).historyId, "100");
    limited = false;
    const recovered = await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-expiry" });
    assert.deepEqual([recovered.run.outcome, recovered.created, recovered.deduped], ["completed", 1, 1]);
    const cursor = chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as { historyId: string; provenance: string };
    assert.deepEqual([cursor.historyId, cursor.provenance], ["900", "full_sync"]);
    assert.equal(sourceItems(chain.feed, source.source_id).length, 2);
  });
});

test("W2-18-GMAIL-01: page-boundary progress does not skip the 26th message; failure and duplicate history entries recover", async () => {
  await withIntegrationHome(async home => {
    const ids = Array.from({ length: 26 }, (_, index) => `p-${index + 1}`);
    let failPage = true, bootstrapped = false;
    const port = createGmailProvider({ accessToken: "dummy-fixture-token", getNowMs: () => Date.parse(AT), fetchImpl: async url => {
      if (url.includes("/profile")) return json({ historyId: bootstrapped ? "300" : "100", emailAddress: "owner@example.com" });
      if (url.includes("/messages?")) return json({ messages: [] });
      if (url.includes("/history?")) {
        const query = new URL(url).searchParams;
        if (query.get("startHistoryId") === "300") return json({ historyId: "300", history: [] });
        if (query.get("startHistoryId") === "101" || query.has("pageToken")) return failPage ? json({}, { status: 503 })
          : json({ historyId: "300", history: [{ id: "102", messagesAdded: [{ message: { id: "p-26" } }, { message: { id: "p-25" } }] }] });
        return json({ historyId: "300", nextPageToken: "second", history: [{ id: "101", messagesAdded: ids.slice(0, 25).map(id => ({ message: { id } })) }] });
      }
      return json(gmailMessage(new URL(url).pathname.split("/").at(-1)!));
    } });
    const chain = home.chain(port), source = chain.source("gmail");
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-page-bootstrap" }); bootstrapped = true;
    await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: "gmail-page-fail" }), { code: "feed.connector_failed" });
    assert.equal((chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as { historyId: string }).historyId, "101");
    assert.equal(sourceItems(chain.feed, source.source_id).length, 25);
    failPage = false;
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-page-recovery" });
    assert.deepEqual(sourceItems(chain.feed, source.source_id).map(item => item.external_id).sort(), ids.map(id => `${source.source_id}:gmail-msg-${id}`).sort());
    assert.equal(sourceAttention(chain.feed, source.source_id).length, 26);
  });
});

test("W2-18-GMAIL-01 + W2-18-GMAIL-02: a later HTTP page failure retains the bootstrap checkpoint; recovery drains the partial record on that page", async () => {
  await withIntegrationHome(async home => {
    const ids = Array.from({ length: 30 }, (_, index) => `cross-${index + 1}`);
    let bootstrapped = false, failPage = true, committed = () => {};
    const port = createGmailProvider({ accessToken: "dummy-fixture-token", getNowMs: () => Date.parse(AT), fetchImpl: async url => {
      if (new URL(url).searchParams.get("startHistoryId") === "101") committed();
      if (url.includes("/profile")) return json({ historyId: bootstrapped ? "200" : "100", emailAddress: "owner@example.com" });
      if (url.includes("/messages?")) return json({ messages: [] });
      if (url.includes("/history?")) {
        const query = new URL(url).searchParams;
        if (query.get("startHistoryId") === "101" || query.has("pageToken")) return failPage ? json({}, { status: 503 })
          : json({ historyId: "200", history: [{ id: "102", messagesAdded: [...ids.slice(10), ids[0]!].map(id => ({ message: { id } })) }] });
        return json({ historyId: "200", nextPageToken: "second", history: [{ id: "101", messagesAdded: ids.slice(0, 10).map(id => ({ message: { id } })) }] });
      }
      return json(gmailMessage(new URL(url).pathname.split("/").at(-1)!));
    } });
    const chain = home.chain(port), source = chain.source("gmail");
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-cross-bootstrap" }); bootstrapped = true;
    await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: "gmail-cross-fail" }), { code: "feed.connector_failed" });
    assert.deepEqual(chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, gmailCursor);
    assert.deepEqual(sourceItems(chain.feed, source.source_id), []);
    failPage = false;
    let between: unknown;
    committed = () => { between = [chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id), sourceItems(chain.feed, source.source_id).length]; };
    await chain.sync.sync(source.source_id, { idempotencyKey: "gmail-cross" });
    const [, read] = between as [unknown, number];
    assert.equal(read, 25, "the first batch is committed before the second is asked for");
    assert.equal((chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as { historyId: string }).historyId, "200");
    assert.deepEqual(sourceItems(chain.feed, source.source_id).map(item => item.external_id).sort(), ids.map(id => `${source.source_id}:gmail-msg-${id}`).sort());
    assert.equal(sourceAttention(chain.feed, source.source_id).length, 30);
  });
});

test("initial Gmail snapshot fetches every listed detail before committing the profile watermark", async () => {
  const messages = Array.from({ length: 52 }, (_, index) => ({ id: `m-${index}` }));
  const port = createGmailProvider({ accessToken: "dummy-fixture-token", getNowMs: () => Date.parse(AT), fetchImpl: async url => {
    if (url.includes("/profile")) return json({ historyId: "100", emailAddress: "owner@example.com" });
    if (url.includes("/messages?")) return json({ messages });
    return json(gmailMessage(new URL(url).pathname.split("/").at(-1)!));
  } });
  const result = await port.sync({ cursor: null }, connectorControl());
  assert.ok(result.ok);
  assert.deepEqual(result.items.map(item => item.externalId), messages.map(message => `gmail-msg-${message.id}`));
});

const notifications = Array.from({ length: 51 }, (_, index) => ({ id: `n-${index + 1}`, repository: { full_name: "fixture/repo", html_url: "https://github.com/fixture/repo" },
  subject: { title: `Literal ${index + 1}`, type: "Issue", url: `https://api.github.com/repos/fixture/repo/issues/${index + 1}` }, reason: "mention", unread: true, updated_at: AT }));

test("W2-18-GITHUB-PAGES-01: the 20-page batch checkpoints at next_page 21 and keeps last_modified unchanged", async () => {
  let pages = 0;
  const previousLastModified = "Sat, 29 Aug 2026 10:00:00 GMT";
  const batchLastModified = "Sun, 30 Aug 2026 10:00:00 GMT";
  const port = createGithubProvider({ token: "dummy-fixture-token", fetchImpl: async url => {
    if (url.endsWith("/user")) return json({ login: "fixture" }, { headers: { "x-oauth-scopes": "notifications" } });
    const page = Number(new URL(url).searchParams.get("page") ?? 1); pages++;
    return json([], { headers: { "last-modified": batchLastModified, link: `<https://api.github.com/notifications?page=${page + 1}&per_page=50>; rel="next"` } });
  } });
  const result = await port.sync({ cursor: { v: 1, provider: "github", mode: "live", account_login: "fixture", next_poll_at: AT, last_modified: previousLastModified } }, connectorControl());
  assert.equal(pages, 20);
  assert.equal(result.ok, true);
  if (!result.ok) assert.fail("expected checkpointed success");
  const cursor = result.cursor as { next_page?: number; pending_last_modified?: string; last_modified?: string };
  assert.equal(cursor.next_page, 21);
  assert.equal(result.more, true);
  assert.equal(cursor.pending_last_modified, batchLastModified);
  assert.equal(cursor.last_modified, previousLastModified);
});

test("GitHub continues a committed batch in the same pull, carrying only the first page’s validator", async () => {
  await withIntegrationHome(async home => {
    const pages: number[] = [];
    const modified = "Sun, 30 Aug 2026 09:45:00 GMT";
    const port = createGithubProvider({ token: "fixture", now: () => new Date(AT), fetchImpl: async (url, init) => {
      if (url.endsWith("/user")) return json({ login: "fixture", id: 4 });
      const page = Number(new URL(url).searchParams.get("page") ?? 1);
      pages.push(page);
      assert.ok(page <= 21);
      assert.equal(new Headers(init?.headers).has("if-modified-since"), false);
      return json([notifications[page - 1]], { headers: {
        "last-modified": page === 1 ? modified : AT,
        ...(page < 21 && { link: `<https://api.github.com/notifications?page=${page + 1}>; rel="next"` }),
      } });
    } });
    const chain = home.chain(port), source = chain.source("github");
    const pulled = await chain.sync.sync(source.source_id, { idempotencyKey: "github-resume-now" });
    assert.equal(pulled.created, 21);
    assert.deepEqual(pages, Array.from({ length: 21 }, (_, i) => i + 1));
    const cursor = chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as Record<string, unknown>;
    assert.deepEqual([cursor.last_modified, cursor.pending_last_modified, cursor.next_page], [modified, undefined, undefined]);
  });
});

test("GitHub starts a preview without advancing the cursor and only reuses a validator for the same account", async () => {
  const calls: (string | null)[] = [];
  const old = "Sun, 30 Aug 2026 09:45:00 GMT";
  let identity: { login: string; id?: number } = { login: "renamed", id: 1 };
  const port = createGithubProvider({ token: "fixture", now: () => new Date(AT), fetchImpl: async (url, init) => {
    if (url.endsWith("/user")) return json(identity);
    calls.push(new Headers(init?.headers).get("if-modified-since"));
    return json([notifications[0]]);
  } });
  const cursor = { v: 1, provider: "github", mode: "live", account_id: "1", account_login: "original", next_poll_at: AT, last_modified: old };
  const preview = await port.sync({ cursor: { ...cursor, next_poll_at: "2026-08-31T00:00:00Z" }, mode: "preview" }, connectorControl());
  assert.ok(preview.ok);
  assert.deepEqual([preview.items.length, preview.cursor, preview.more], [1, {}, undefined]);
  const renamed = await port.sync({ cursor }, connectorControl());
  assert.ok(renamed.ok);
  assert.equal("last_modified" in (renamed.cursor as object), false, "a fresh 200 did not include a validator");
  identity = { login: "original" };
  const missing = await port.sync({ cursor }, connectorControl());
  assert.ok(!missing.ok);
  assert.equal(missing.failure, "provider");
  identity = { login: "original", id: 2 };
  const changed = await port.sync({ cursor }, connectorControl());
  assert.ok(changed.ok);
  assert.equal((changed.cursor as { account_id: string }).account_id, "2");
  assert.deepEqual(calls, [null, old, null]);
});

test("GitHub Feed localizes the notification without rewriting its title, reason tag or attention signal", async () => {
  const original = "Fix   colors 🖌";
  const port = createGithubProvider({ token: "fixture", fetchImpl: async url => url.endsWith("/user")
    ? json({ login: "reader" }) : json([{ ...notifications[0], subject: { ...notifications[0]!.subject, title: original } }]) });
  const languages = new Set<string>();
  for (const language of ["zh", "en", "ja"] as const) {
    const pulled = await runWithLocale(language, () => port.sync({ cursor: null }, connectorControl()));
    assert.ok(pulled.ok);
    const item = pulled.items[0]!;
    assert.ok(item.title.endsWith(original));
    assert.ok(item.tags?.includes("reason:mention"));
    assert.ok(item.attention && item.attention.detail?.provider_reason === "mention");
    assert.ok(item.summary && item.body && item.body.includes("fixture/repo"));
    assert.ok(!item.body.includes("github.notice.") && !item.body.includes("Reason: mention"));
    languages.add(item.summary + item.body);
  }
  assert.equal(languages.size, 3);
});

test("W2-18-GITHUB-PAGES-01: all pages reach Signals and Feed; a later page failure leaves the old cursor and recovers once", async () => {
  await withIntegrationHome(async home => {
    let fail = true, clock = Date.parse(AT);
    const calls: Array<{ url: string; conditional?: string }> = [];
    const port = createGithubProvider({ token: "dummy-fixture-token", now: () => new Date(clock), fetchImpl: async (url, init) => {
      assert.equal(new URL(url).origin, "https://api.github.com"); assert.equal(init?.redirect, "error"); assert.equal(init?.method ?? "GET", "GET");
      if (url.endsWith("/user")) return json({ login: "fixture" }, { headers: { "x-oauth-scopes": "notifications" } });
      const headers = init!.headers as Record<string, string>; calls.push({ url, conditional: headers["If-Modified-Since"] });
      if (new URL(url).searchParams.get("page") === "2") return fail ? json({}, { status: 503 }) : json(notifications.slice(50));
      if (headers["If-Modified-Since"]) return new Response(null, { status: 304 });
      return json(notifications.slice(0, 50), { headers: { "last-modified": "Sun, 30 Aug 2026 10:00:00 GMT", link: '<https://api.github.com/notifications?page=2&per_page=50>; rel="next"' } });
    } });
    const chain = home.chain(port), source = chain.source("github");
    await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: "github-pages-fail" }), { code: "feed.connector_failed" });
    assert.deepEqual(chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, {});
    assert.equal(sourceItems(chain.feed, source.source_id).length, 0);
    fail = false;
    await chain.sync.sync(source.source_id, { idempotencyKey: "github-pages-ok" });
    assert.deepEqual(sourceItems(chain.feed, source.source_id).map(item => item.external_id).sort(), notifications.map(row => `${source.source_id}:github-notification-${row.id}`).sort());
    assert.deepEqual(new SignalsModule(fromProjectConnection(feedDatabaseOf(home.store().db, DEMO_PROJECT_ID))).query.list(DEMO_PROJECT_ID, source.source_id).map(signal => signal.provider_dedupe_id).sort(), notifications.map(row => `github-notification-${row.id}`).sort());
    assert.equal(sourceAttention(chain.feed, source.source_id).length, 51);
    const cursor = chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor as { last_modified: string };
    assert.equal(cursor.last_modified, "Sun, 30 Aug 2026 10:00:00 GMT");
    assert.equal(calls.filter(call => new URL(call.url).searchParams.get("page") === "2").every(call => !call.conditional), true);
    clock += 120_000;
    await chain.sync.sync(source.source_id, { idempotencyKey: "github-pages-304" });
    assert.equal(sourceItems(chain.feed, source.source_id).length, 51);
    assert.equal(calls.at(-1)?.conditional, cursor.last_modified);
  });
});

test("W2-18-GITHUB-PAGES-01: hostile Link destinations and later-page rate limits cannot receive credentials or publish partial progress", async () => {
  for (const link of ['<https://evil.example/notifications?page=2>; rel="next"', '<http://api.github.com/notifications?page=2>; rel="next"',
    '<https://api.github.com/notifications?page=1>; rel="next"', '<https://api.github.com/user?page=2>; rel="next"', '<https://api.github.com/notifications?page=2>; rel="next"']) {
    const calls: string[] = [];
    const port = createGithubProvider({ token: "dummy-fixture-token", now: () => new Date(AT), fetchImpl: async url => {
      calls.push(url);
      if (url.endsWith("/user")) return json({ login: "fixture" }, { headers: { "x-oauth-scopes": "notifications" } });
      if (new URL(url).searchParams.get("page") === "2") return json({}, { status: 429, headers: { "retry-after": "120" } });
      return json(notifications.slice(0, 50), { headers: { link } });
    } });
    const result = await port.sync({ cursor: {} }, connectorControl()); assert.equal(result.ok, false);
    assert.equal(calls.every(url => new URL(url).origin === "https://api.github.com"), true);
    if (!result.ok && link.includes('page=2>;') && link.includes('https://api.github.com/notifications')) {
      assert.equal(result.failure, "rate_limited"); assert.equal(result.retryAfterAt, "2026-08-30T10:02:00.000Z");
    }
    assert.equal(JSON.stringify(result).includes("dummy-fixture-token"), false);
  }
});

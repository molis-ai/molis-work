import { fromProjectConnection, nextAskedAttachment } from "@molis-ai/molis-work-plugin-feed/store";
import { connectorControl } from "./fixtures/connector-control.js";
import { connectorDefinition, connectorText } from "./fixtures/connector-text.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { lstat, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";


import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { createGithubProvider, createGmailIntegrationPlugin, createGmailProvider, createRssIntegrationPlugin } from "@molis-ai/molis-work-integration-catalog";
import { connectorReadFailure } from "@molis-ai/molis-work-service-connectors/testing";
import type { IntegrationProviderItem as ConnectorIngestItem, IntegrationProviderPort as ConnectorPort, IntegrationProviderSyncResult } from "@molis-ai/molis-work-contracts/platform/plugin";
type ConnectorSyncFailure = Extract<IntegrationProviderSyncResult, { ok: false }>;
type ConnectorSyncSuccess = Extract<IntegrationProviderSyncResult, { ok: true }>;

import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeSqlitePath, resetSecretStoreCache, resolveHomeSecurityDirectory, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { toFeedPublicError, type FeedSourceRecord } from "@molis-ai/molis-work-plugin-feed";
import { startService } from "./fixtures/integration-plugins.js";
import { DEMO_PROJECT_ID, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { feedDatabaseOf, createLocalFeedApplication, createLocalFeedConnectorSync, seedLocalFeedSourceAccount } from "./fixtures/feed-library.js";

/** A sync the provider reported as failed is one Feed code, and the provider's own code (what a run and a source fault store) rides in its details. */
function providerFailure(error: unknown, providerCode: string): error is ActionError {
  return error instanceof ActionError && error.code === "feed.connector_failed" && error.details?.error_code === providerCode;
}

async function withBoard<T>(run: (store: LocalProjectDatabase, home: string) => Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-connectors-"));
  const databasePath = join(directory, "molis-work.sqlite");
  const home = join(directory, "home");
  const oldHome = process.env.MOLIS_WORK_HOME;
  const oldBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  const oldNodeEnv = process.env.NODE_ENV;
  try {
    process.env.MOLIS_WORK_HOME = home;
    process.env.MOLIS_WORK_SECRET_BACKEND = "file";
    process.env.NODE_ENV = "test";
    resetSecretStoreCache();
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      await startService(home, "github");
      await startService(home, "gmail");
      return await run(store, home);
    } finally {
      store.close();
    }
  } finally {
    resetSecretStoreCache();
    if (oldHome == null) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = oldHome;
    if (oldBackend == null) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = oldBackend;
    if (oldNodeEnv == null) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldNodeEnv;
    rmSync(directory, { recursive: true, force: true });
  }
}

function success(
  items: ConnectorIngestItem[],
  cursor: unknown,
): ConnectorSyncSuccess {
  return { ok: true, mode: "live", items, cursor };
}

function failure(kind: ConnectorSyncFailure["failure"]): ConnectorSyncFailure {
  return {
    ok: false,
    mode: "live",
    failure: kind,
    message: "Provider request failed safely",
    action: "Reconnect and retry",
    httpStatus: kind === "needs_auth" ? 401 : 503,
  };
}

test("GitHub live adapter reads notifications, records provider cursor, and separates attention", async () => {
  const token = "github-live-token-that-must-not-leak";
  const at = new Date("2026-08-30T10:00:00.000Z");
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  const connector = createGithubProvider({
    token,
    now: () => at,
    fetchImpl: async (url, init) => {
      const headers = init?.headers as Record<string, string>;
      requests.push({ url, headers });
      assert.equal(headers.Authorization, `Bearer ${token}`);
      assert.equal(init?.method, undefined, "GitHub connector must use GET only");
      if (url.endsWith("/user")) {
        return new Response(JSON.stringify({ login: "molis-work-user" }), {
          status: 200,
          headers: { "x-oauth-scopes": "notifications, read:user" },
        });
      }
      return new Response(JSON.stringify([
        {
          id: "thread-review-9",
          repository: {
            full_name: "adeptify/molis-work",
            html_url: "https://github.com/molis-ai/molis-work",
          },
          subject: {
            title: "Review the notification connector",
            type: "PullRequest",
            url: "https://api.github.com/repos/adeptify/molis-work/pulls/99",
          },
          reason: "review_requested",
          unread: true,
          updated_at: "2026-08-30T09:58:00Z",
        },
        {
          id: "thread-subscribed-10",
          repository: {
            full_name: "adeptify/molis-work",
            html_url: "https://github.com/molis-ai/molis-work",
          },
          subject: {
            title: "Release v1.2.0",
            type: "Release",
            url: "https://api.github.com/repos/adeptify/molis-work/releases/120",
          },
          reason: "subscribed",
          unread: true,
          updated_at: "2026-08-30T09:55:00Z",
        },
      ]), {
        status: 200,
        headers: {
          "last-modified": "Sun, 30 Aug 2026 09:58:00 GMT",
          "x-poll-interval": "120",
        },
      });
    },
  });

  const health = await connector.health(connectorControl());
  assert.deepEqual({ ok: health.ok, status: health.status }, { ok: true, status: "connected" });
  const synced = await runWithLocale("zh", () => connector.sync({ cursor: null }, connectorControl()));
  assert.equal(synced.ok, true);
  if (synced.ok) {
    assert.equal(synced.mode, "live");
    assert.equal(synced.items.length, 2);
    const words = connectorText(connectorDefinition("github"));
    const labels = { repository: "adeptify/molis-work", type: words({ key: "github.notice.type-pr" }), reason: words({ key: "github.notice.review" }) };
    assert.deepEqual(synced.items[0], {
      externalId: "github-notification-thread-review-9",
      title: "adeptify/molis-work · Review the notification connector",
      summary: words({ key: "github.notice.overview", args: textArgs(labels) }),
      body: words({ key: "github.notice.detail", args: textArgs({ ...labels, state: words({ key: "github.notice.unread" }) }) }),
      url: "https://github.com/adeptify/molis-work/pull/99",
      occurredAt: "2026-08-30T09:58:00.000Z",
      kind: "pr",
      priority: "high",
      tags: ["github", "repository:adeptify/molis-work", "reason:review_requested", "subject:pullrequest"],
      author: "adeptify",
      attention: {
        reason: "source_rule",
        detail: {
          provider_reason: "review_requested",
          repository: "adeptify/molis-work",
          rule: "github_direct_attention_v1",
        },
      },
    });
    assert.equal(synced.items[1]?.attention, false);
    assert.deepEqual(synced.cursor, {
      v: 1,
      provider: "github",
      mode: "live",
      granted_scopes: ["notifications", "read:user"],
      authorization_kind: "classic_pat_or_oauth_notifications",
      poll_interval_seconds: 120,
      next_poll_at: "2026-08-30T10:02:00.000Z",
      synced_at: "2026-08-30T10:00:00.000Z",
      last_modified: "Sun, 30 Aug 2026 09:58:00 GMT",
      last_provider_updated_at: "2026-08-30T09:58:00.000Z",
      account_login: "molis-work-user",
    });
    const callsBeforeEarlyPoll = requests.length;
    const early = await connector.sync({ cursor: synced.cursor }, connectorControl());
    assert.equal(early.ok, true);
    assert.equal(requests.length, callsBeforeEarlyPoll, "poll boundary must stop before provider access");
  }
  assert.deepEqual(requests.map((request) => request.url), [
    "https://api.github.com/user",
    "https://api.github.com/user",
    "https://api.github.com/notifications?all=false&participating=false&per_page=50",
  ]);
  assert.equal(JSON.stringify({ health, synced }).includes(token), false);
});

test("GitHub notification adapter revalidates with Last-Modified and accepts 304", async () => {
  const seenHeaders: Record<string, string>[] = [];
  const connector = createGithubProvider({
    token: "github-304-token",
    now: () => new Date("2026-08-30T10:03:00.000Z"),
    fetchImpl: async (url, init) => {
      const headers = init?.headers as Record<string, string>;
      if (url.endsWith("/user")) {
        return new Response(JSON.stringify({ login: "molis-work-user" }), {
          status: 200,
          headers: { "x-oauth-scopes": "notifications, read:user" },
        });
      }
      seenHeaders.push(headers);
      return new Response(null, { status: 304, headers: { "x-poll-interval": "60" } });
    },
  });
  const result = await connector.sync({
    cursor: {
      v: 1,
      provider: "github",
      mode: "live",
      account_login: "molis-work-user",
      granted_scopes: ["notifications", "read:user"],
      authorization_kind: "classic_pat_or_oauth_notifications",
      last_modified: "Sun, 30 Aug 2026 09:58:00 GMT",
      last_provider_updated_at: "2026-08-30T09:58:00.000Z",
      poll_interval_seconds: 120,
      next_poll_at: "2026-08-30T10:02:00.000Z",
      synced_at: "2026-08-30T10:00:00.000Z",
    },
  }, connectorControl());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.items, []);
    assert.equal((result.cursor as { last_modified?: string }).last_modified, "Sun, 30 Aug 2026 09:58:00 GMT");
    assert.equal((result.cursor as { next_poll_at?: string }).next_poll_at, "2026-08-30T10:04:00.000Z");
  }
  assert.equal(seenHeaders[0]?.["If-Modified-Since"], "Sun, 30 Aug 2026 09:58:00 GMT");
});

test("GitHub notification adapter distinguishes auth, scope, network, and rate limit safely", async () => {
  const missingScope = await createGithubProvider({
    token: "github-missing-scope-token",
    fetchImpl: async () => new Response(JSON.stringify({ login: "molis-work-user" }), {
      status: 200,
      headers: { "x-oauth-scopes": "read:user" },
    }),
  }).sync({ cursor: null }, connectorControl());
  assert.equal(missingScope.ok, false);
  if (!missingScope.ok) {
    assert.equal(missingScope.failure, "needs_auth");
    assert.equal(missingScope.httpStatus, 403);
  }

  const expiredAuth = await createGithubProvider({
    token: "github-expired-token",
    fetchImpl: async () => new Response("", { status: 401 }),
  }).sync({ cursor: null }, connectorControl());
  assert.equal(expiredAuth.ok, false);
  if (!expiredAuth.ok) {
    assert.equal(expiredAuth.failure, "needs_auth");
    assert.equal(expiredAuth.httpStatus, 401);
  }

  const offline = await createGithubProvider({
    token: "github-offline-token",
    fetchImpl: async () => { throw new Error("provider token must not escape"); },
  }).sync({ cursor: null }, connectorControl());
  assert.equal(offline.ok, false);
  if (!offline.ok) assert.equal(offline.failure, "network");

  const rateLimited = await createGithubProvider({
    token: "github-rate-token",
    now: () => new Date("2026-08-30T10:00:00.000Z"),
    fetchImpl: async (url) => url.endsWith("/user")
      ? new Response(JSON.stringify({ login: "molis-work-user" }), {
          status: 200,
          headers: { "x-oauth-scopes": "notifications, read:user" },
        })
      : new Response("", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Date.parse("2026-08-30T10:05:00.000Z") / 1_000),
          },
        }),
  }).sync({ cursor: null }, connectorControl());
  assert.equal(rateLimited.ok, false);
  if (!rateLimited.ok) {
    assert.equal(rateLimited.failure, "rate_limited");
    assert.equal(rateLimited.retryAfterAt, "2026-08-30T10:05:00.000Z");
  }
  const safeResult = JSON.stringify({ missingScope, expiredAuth, offline, rateLimited });
  for (const secret of ["github-missing-scope-token", "github-expired-token", "github-offline-token", "github-rate-token"]) {
    assert.equal(safeResult.includes(secret), false);
  }
});

test("Gmail live adapter advances only a provider-backed cursor and redacts failures", async () => {
  const token = "ya29.gmail-token-that-must-not-leak";
  const requestedUrls: string[] = [];
  const connector = createGmailProvider({
    accessToken: token,
    getNowMs: () => Date.parse("2026-08-30T10:00:00.000Z"),
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      if (url.includes("/profile")) {
        return new Response(JSON.stringify({ emailAddress: "user@example.com", historyId: "1234567890" }), { status: 200 });
      }
      if (url.includes("/messages/live-1")) {
        return new Response(JSON.stringify({
          id: "live-1",
          internalDate: String(Date.parse("2026-08-30T09:45:00.000Z")),
          labelIds: ["INBOX", "UNREAD", "STARRED"],
          snippet: "Please review this update",
          payload: { headers: [
            { name: "Subject", value: "Live Gmail message" },
            { name: "From", value: "Sender <sender@example.com>" },
            { name: "To", value: "Molis Work User <user@example.com>" },
          ] },
        }), { status: 200 });
      }
      if (url.includes("/messages?")) {
        return new Response(JSON.stringify({ messages: [{ id: "live-1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    },
  });
  const synced = await connector.sync({ cursor: null }, connectorControl());
  assert.equal(synced.ok, true);
  if (synced.ok) {
    assert.equal(synced.mode, "live");
    assert.deepEqual(synced.items[0], {
      externalId: "gmail-msg-live-1",
      title: "Live Gmail message",
      summary: "Please review this update",
      url: "https://mail.google.com/mail/u/?authuser=user%40example.com#all/live-1",
      occurredAt: "2026-08-30T09:45:00.000Z",
      kind: "message",
      priority: "high",
      tags: ["gmail", "label:inbox", "label:unread", "label:starred"],
      author: "Sender <sender@example.com>",
      attention: {
        reason: "source_rule",
        detail: {
          rule: "gmail_attention_v1",
          matched_by: ["starred", "direct_recipient"],
          system_labels: ["STARRED"],
        },
      },
    });
    const cursor = synced.cursor as {
      v?: number;
      historyId?: string;
      mode?: string;
      provenance?: string;
      at?: string;
      scope?: string;
      account_email?: string;
    };
    assert.equal(cursor.v, 1);
    assert.equal(cursor.historyId, "1234567890");
    assert.equal(cursor.mode, "live");
    assert.equal(cursor.provenance, "full_sync");
    assert.equal(cursor.at, "2026-08-30T10:00:00.000Z");
    assert.equal(cursor.scope, "in:inbox is:unread");
    assert.equal(cursor.account_email, "user@example.com");
  }
  const listUrl = new URL(requestedUrls.find((url) => url.includes("/messages?"))!);
  assert.equal(listUrl.searchParams.get("q"), "in:inbox is:unread");
  assert.equal(JSON.stringify(synced).includes(token), false);

  const failed = await createGmailProvider({
    accessToken: token,
    fetchImpl: async () => new Response(JSON.stringify({ access_token: token }), { status: 401 }),
  }).sync({ cursor: null }, connectorControl());
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.failure, "needs_auth");
    assert.equal(failed.httpStatus, 401);
  }
  assert.equal(JSON.stringify(failed).includes(token), false);
});

test("Gmail incremental sync enforces the configured range and preserves account metadata", async () => {
  const calls: string[] = [];
  const connector = createGmailProvider({
    accessToken: "gmail-incremental-token",
    scope: "is:starred",
    getNowMs: () => Date.parse("2026-08-30T11:00:00.000Z"),
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes("/profile")) {
        return new Response(JSON.stringify({ emailAddress: "owner@example.com", historyId: "200" }));
      }
      if (url.includes("/history?")) {
        return new Response(JSON.stringify({
          historyId: "201",
          history: [{ id: "200",
            messagesAdded: [
              { message: { id: "starred-1" } },
              { message: { id: "ordinary-2" } },
            ],
          }],
        }));
      }
      if (url.includes("/messages/starred-1")) {
        return new Response(JSON.stringify({
          id: "starred-1",
          internalDate: String(Date.parse("2026-08-30T10:50:00.000Z")),
          labelIds: ["INBOX", "STARRED"],
          snippet: "A starred provider update",
          payload: { headers: [
            { name: "Subject", value: "Starred update" },
            { name: "From", value: "provider@example.com" },
            { name: "To", value: "owner@example.com" },
            { name: "Precedence", value: "bulk" },
          ] },
        }));
      }
      if (url.includes("/messages/ordinary-2")) {
        return new Response(JSON.stringify({
          id: "ordinary-2",
          labelIds: ["INBOX", "UNREAD"],
          snippet: "Must remain outside this source range",
          payload: { headers: [
            { name: "Subject", value: "Ordinary update" },
            { name: "From", value: "person@example.com" },
            { name: "To", value: "owner@example.com" },
          ] },
        }));
      }
      return new Response("{}", { status: 404 });
    },
  });

  const result = await connector.sync({
    cursor: {
      v: 1,
      historyId: "199",
      mode: "live",
      at: "2026-08-30T10:00:00.000Z",
      provenance: "full_sync",
      scope: "is:starred",
      account_email: "owner@example.com",
    },
  }, connectorControl());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.items.map((item) => item.externalId), ["gmail-msg-starred-1"]);
    assert.deepEqual(result.items[0]?.attention, {
      reason: "source_rule",
      detail: {
        rule: "gmail_attention_v1",
        matched_by: ["starred"],
        system_labels: ["STARRED"],
      },
    });
    assert.deepEqual(result.cursor, {
      v: 1,
      historyId: "201",
      mode: "live",
      at: "2026-08-30T11:00:00.000Z",
      provenance: "history",
      scope: "is:starred",
      account_email: "owner@example.com",
    });
  }
  assert.equal(calls.some((url) => url.includes("/history?")), true);
  assert.equal(calls.some((url) => url.includes("/messages/ordinary-2")), true, "incremental candidates are checked against labels");
});

test("Gmail range changes force a complete full sync instead of reusing the old history range", async () => {
  const calls: string[] = [];
  const connector = createGmailProvider({
    accessToken: "gmail-scope-change-token",
    scope: "in:inbox",
    getNowMs: () => Date.parse("2026-08-30T12:00:00.000Z"),
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes("/profile")) {
        return new Response(JSON.stringify({ emailAddress: "owner@example.com", historyId: "300" }));
      }
      if (url.includes("/messages?")) {
        return new Response(JSON.stringify({ messages: [] }));
      }
      return new Response("{}", { status: 500 });
    },
  });
  const result = await connector.sync({
    cursor: {
      v: 1,
      historyId: "299",
      mode: "live",
      at: "2026-08-30T11:00:00.000Z",
      provenance: "history",
      scope: "is:starred",
      account_email: "owner@example.com",
    },
  }, connectorControl());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal((result.cursor as { provenance?: string }).provenance, "full_sync");
    assert.equal((result.cursor as { scope?: string }).scope, "in:inbox");
  }
  assert.equal(calls.some((url) => url.includes("/history?")), false);
  const listUrl = new URL(calls.find((url) => url.includes("/messages?"))!);
  assert.equal(listUrl.searchParams.get("q"), "in:inbox");
});

/** An account Source and the Host connector sync, as Feed's source actions use them; the provider is the test's port. */
function connectorService(store: LocalProjectDatabase, home: string, port: ConnectorPort) {
  const feed = createLocalFeedApplication(store.db);
  const connectors = createLocalFeedConnectorSync(store.db, DEMO_PROJECT_ID, home, () => port, feed);
  return {
    feed,
    sync: (sourceId: string, input: Parameters<typeof connectors.sync>[1]) => connectors.sync(sourceId, input),
    accountSource(kind: "github" | "gmail"): FeedSourceRecord {
      const source = feed.sources.upsert(accountSourceRecord(kind));
      seedLocalFeedSourceAccount(home, source);
      return source;
    },
  };
}

test("Connector service persists cursor only after success and safely replays or retries", async () => {
  await withBoard(async (store, home) => {
    let calls = 0;
    const cursor1 = {
      v: 1,
      provider: "github",
      mode: "live",
      account_login: "molis-work-user",
      granted_scopes: ["notifications", "read:user"],
      authorization_kind: "classic_pat_or_oauth_notifications",
      next_poll_at: "2026-08-30T10:02:00.000Z",
      synced_at: "2026-08-30T10:00:00.000Z",
    };
    let next: ConnectorSyncSuccess | ConnectorSyncFailure = success([
      {
        externalId: "issue-1",
        title: "First issue",
        summary: "Needs a decision",
        kind: "issue",
        priority: "high",
        tags: ["github"],
        author: "octocat",
        attention: { reason: "source_rule", detail: { provider_reason: "assign" } },
      },
      {
        externalId: "release-1",
        title: "Subscribed release",
        summary: "Feed only",
        kind: "notification",
        priority: "low",
        tags: ["github"],
        attention: false,
      },
    ], cursor1);
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() { calls += 1; return next; },
    };
    const service = connectorService(store, home, port);
    const name = "我的  订阅「週報」🌿";
    const source = service.feed.sources.upsert({
      ...service.accountSource("github"),
      name,
      status: "active",
    });

    const first = await service.sync(source.source_id, { idempotencyKey: "connector-sync-0001" });
    assert.equal(first.created, 2);
    assert.deepEqual(first.source.cursor, cursor1);
    assert.equal(first.source.account_label, "@molis-work-user");
    assert.equal(first.source.config.scope, "GitHub 通知 · 同步仅用 GET · notifications 权限");
    const firstItems = service.feed.snapshot(DEMO_PROJECT_ID).feed_items.filter((item) => item.source_id === source.source_id);
    const issue = firstItems.find((item) => item.external_id?.endsWith(":issue-1"));
    assert.equal(issue?.item_type, "feed");
    assert.ok(service.feed.listInboxEntries(DEMO_PROJECT_ID).some(
      (entry) => entry.subject_id === issue?.item_id && entry.reason === "source_rule",
    ));
    assert.equal(firstItems.find((item) => item.external_id?.endsWith(":release-1"))?.item_type, "feed");

    const replay = await service.sync(source.source_id, { idempotencyKey: "connector-sync-0001" });
    assert.equal(replay.replayed, true);
    assert.equal(calls, 1, "terminal replay must not call the Provider again");

    next = failure("needs_auth");
    await assert.rejects(
      service.sync(source.source_id, { idempotencyKey: "connector-sync-0002" }),
      (error: unknown) => {
        assert.ok(providerFailure(error, "connector.needs_auth"));
        assert.equal(error.text_key, "feed.error.source-reauthorize");
        assert.deepEqual(error.text_args, { name });
        assert.equal(error.recovery, "reconnect", "a source whose account needs signing in again offers the connection settings");
        assert.ok(!error.message.includes(name));
        return true;
      },
    );
    assert.deepEqual(service.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, cursor1);
    const fault = service.feed.listInboxEntries(DEMO_PROJECT_ID).find(
      (entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id,
    );
    assert.equal(fault?.status, "open");

    next = success([{
      externalId: "issue-2",
      title: "Recovered issue",
      summary: "Retry worked",
      kind: "issue",
      priority: "medium",
      tags: ["github"],
    }], { ...cursor1, next_poll_at: "2026-08-30T10:04:00.000Z", synced_at: "2026-08-30T10:02:00.000Z" });
    const recovered = await service.sync(source.source_id, { idempotencyKey: "connector-sync-0003" });
    assert.equal(recovered.created, 1);
    assert.equal((recovered.source.cursor as { next_poll_at?: string }).next_poll_at, "2026-08-30T10:04:00.000Z");
    assert.equal(service.feed.listInboxEntries(DEMO_PROJECT_ID).find(
      (entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id,
    )?.status, "done");

    service.feed.sources.setEnabled(DEMO_PROJECT_ID, source.source_id, false);
    await assert.rejects(
      service.sync(source.source_id, { idempotencyKey: "connector-sync-0004" }),
      (error: unknown) => error instanceof ActionError && error.code === "feed.source_paused",
    );
  });
});

test("Stale history keeps the old position until the person requests a new one without a backfill", async () => {
  await withBoard(async (store, home) => {
    const modes: Array<string | undefined> = [];
    const service = connectorService(store, home, {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync({ mode }) {
        modes.push(mode);
        return mode === "rebuild_cursor" ? success([], { position: "now" })
          : modes.length === 1 ? success([], { position: "before" }) : failure("stale_history");
      },
    });
    const source = service.feed.sources.upsert({ ...service.accountSource("github"), status: "active" });
    const id = source.source_id;
    await service.sync(id, { idempotencyKey: "before-expiry" });
    await assert.rejects(service.sync(id, { idempotencyKey: "stale" }), (error: unknown) => {
      assert.ok(providerFailure(error, "connector.stale_history"));
      assert.equal(error.text_key, "feed.error.pull-history-expired");
      return true;
    });
    const failed = service.feed.sources.get(DEMO_PROJECT_ID, id);
    assert.equal(failed.last_error_code, "connector.stale_history");
    assert.deepEqual(failed.cursor, { position: "before" });
    const journal = store.db.prepare("SELECT reason FROM events WHERE project_id = ? AND object_id = ? AND type = 'feed_connector.sync_failed'").get(DEMO_PROJECT_ID, id);
    assert.deepEqual(journal, { reason: `feed.journal.connector-expired ${JSON.stringify({ name: source.name })}` });
    const rebuilt = await service.sync(id, { idempotencyKey: "restart", mode: "rebuild_cursor" });
    assert.equal(rebuilt.created, 0);
    assert.deepEqual(rebuilt.source.cursor, { position: "now" });
    assert.equal(rebuilt.source.last_error_code, null);
    assert.deepEqual(modes, ["normal", "normal", "rebuild_cursor"]);
  });
});

test("Connector failure commits Source and event together while retaining the Listener terminal receipt", async () => {
  await withBoard(async (store, home) => {
    let calls = 0;
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "test" }; },
      async sync() { calls += 1; return failure("needs_auth"); },
    };
    const service = connectorService(store, home, port);
    const source = service.feed.sources.upsert({
      ...service.accountSource("github"),
      status: "active",
      cursor: { retained: "before-failure" },
    });
    store.db.exec(`CREATE TEMP TRIGGER fail_connector_event BEFORE INSERT ON events
      WHEN NEW.type = 'feed_connector.sync_failed'
      BEGIN SELECT RAISE(ABORT, 'injected_connector_commit_failure'); END`);
    await assert.rejects(service.sync(source.source_id, { idempotencyKey: "connector-commit-failure-1" }), /injected_connector_commit_failure/);
    assert.deepEqual(service.feed.sources.get(DEMO_PROJECT_ID, source.source_id), source, "the failed event rolls back the preceding Source update");
    assert.equal(service.feed.listInboxEntries(DEMO_PROJECT_ID).some((entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id), false);
    store.db.exec("DROP TRIGGER fail_connector_event");
    const replay = await service.sync(source.source_id, { idempotencyKey: "connector-commit-failure-1" });
    assert.equal(replay.replayed, true);
    assert.equal(replay.run.phase, "terminal");
    assert.equal(replay.run.outcome, "failed");
    assert.deepEqual(replay.source, source);
    assert.equal(calls, 1, "the Listener receipt remains durable independently of the later Source/event transaction");
    await assert.rejects(service.sync(source.source_id, { idempotencyKey: "connector-commit-failure-2" }), (error: unknown) => providerFailure(error, "connector.needs_auth"));
    const updated = service.feed.sources.get(DEMO_PROJECT_ID, source.source_id);
    assert.equal(updated.status, "error");
    assert.equal(updated.last_error_code, "connector.needs_auth");
    assert.deepEqual(updated.cursor, source.cursor);
    const events = store.db.prepare("SELECT actor_id, reason, payload_json FROM events WHERE project_id = ? AND object_id = ? AND type = 'feed_connector.sync_failed'").all(DEMO_PROJECT_ID, source.source_id) as Array<{ actor_id: string; reason: string; payload_json: string }>;
    assert.deepEqual(events, [{ actor_id: "feed-connector-service",
      reason: `feed.journal.connector-reauthorize ${JSON.stringify({ name: source.name })}`,
      payload_json: JSON.stringify({ failure: "needs_auth", action: "Reconnect and retry" }) }]);
    assert.equal(service.feed.listInboxEntries(DEMO_PROJECT_ID).find((entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id)?.status, "open");
  });
});

// BL-1008: the Host ends a pull refused for a private address as `configuration`; Feed stops there instead of retrying it.
test("Connector configuration failure is terminal: replaying the key never pulls again and the person is asked to fix the source", async () => {
  await withBoard(async (store, home) => {
    let calls = 0;
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() { calls += 1; return { ok: false, mode: "live", failure: "configuration", message: "这个来源的地址解析到本机或内网，宿主不会访问", action: "请改用可从公网访问的地址" }; },
    };
    const service = connectorService(store, home, port);
    const source = service.feed.sources.upsert({ ...service.accountSource("github"), status: "active", cursor: { trusted: "cursor" } });
    let refused: unknown;
    await assert.rejects(service.sync(source.source_id, { idempotencyKey: "connector-private-address-1" }), (error: unknown) => {
      refused = error;
      return providerFailure(error, "connector.configuration") && error.text_key === "feed.error.pull-configuration";
    });
    assert.deepEqual(
      { category: toFeedPublicError(refused).category, retryable: toFeedPublicError(refused).retryable, user_action: toFeedPublicError(refused).user_action },
      { category: "configuration", retryable: false, user_action: "fix_configuration" },
    );
    const run = service.feed.snapshot(DEMO_PROJECT_ID).runs[0]!;
    assert.deepEqual({ phase: run.phase, outcome: run.outcome, error_code: run.error_code }, { phase: "terminal", outcome: "failed", error_code: "connector.configuration" });
    const replay = await service.sync(source.source_id, { idempotencyKey: "connector-private-address-1" });
    assert.equal(replay.replayed, true);
    assert.equal(calls, 1);
    const updated = service.feed.sources.get(DEMO_PROJECT_ID, source.source_id);
    assert.equal(updated.status, "error");
    assert.deepEqual(updated.cursor, { trusted: "cursor" });
    assert.equal(service.feed.listInboxEntries(DEMO_PROJECT_ID).find((entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id)?.status, "open");
    assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = ? AND object_id = ? AND type = 'feed_connector.sync_interrupted'").get(DEMO_PROJECT_ID, source.source_id) as { n: number }).n, 0);
  });
});

// J3C-01/J3C-03: the real Feed chain retains retry time and avoids Inbox noise.
test("Connector service preserves cursor and schedules rate-limit recovery without Inbox noise", async () => {
  await withBoard(async (store, home) => {
    const retryAfterAt = "2026-08-30T10:05:00.000Z";
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() {
        return {
          ok: false,
          mode: "live",
          failure: "rate_limited",
          message: "GitHub rate limited",
          action: "Retry later",
          httpStatus: 403,
          retryAfterAt,
        };
      },
    };
    const service = connectorService(store, home, port);
    const source = service.feed.sources.upsert({
      ...service.accountSource("github"),
      status: "active",
      cursor: { trusted: "cursor" },
      schedule: { mode: "interval", enabled: true, interval_minutes: 30, next_pull_at: null },
    });
    await assert.rejects(
      service.sync(source.source_id, { idempotencyKey: "connector-rate-limit-0001" }),
      (error: unknown) => providerFailure(error, "connector.rate_limited"),
    );
    const durable = service.feed.sources.get(DEMO_PROJECT_ID, source.source_id);
    assert.equal(durable.status, "active");
    assert.deepEqual(durable.cursor, { trusted: "cursor" });
    assert.equal(durable.schedule.mode, "interval");
    if (durable.schedule.mode === "interval") assert.equal(durable.schedule.next_pull_at, retryAfterAt);
    assert.equal(service.feed.listInboxEntries(DEMO_PROJECT_ID).some(
      (entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id,
    ), false);
  });
});

test("disconnected connector stops before any Provider pull", async () => {
  await withBoard(async (store, home) => {
    let calls = 0;
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() {
        calls += 1;
        return success([], {});
      },
    };
    const service = connectorService(store, home, port);
    const disconnected = service.accountSource("github");
    assert.equal(disconnected.status, "disconnected");
    await assert.rejects(
      service.sync(disconnected.source_id, { idempotencyKey: "disconnected-must-not-pull" }),
      (error: unknown) => error instanceof ActionError && error.code === "feed.connector_needs_auth" && error.text_key === "feed.error.account-disconnected" && error.recovery === "reconnect",
    );
    assert.equal(calls, 0);
  });
});

test("Connector interruption is recoverable with the same idempotency key", async () => {
  await withBoard(async (store, home) => {
    let calls = 0;
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error("socket failed"), { code: "connector.network" });
        return success([], { since: "cursor-after-retry" });
      },
    };
    const service = connectorService(store, home, port);
    const source = service.feed.sources.upsert({
      ...service.accountSource("github"),
      status: "active",
    });
    await assert.rejects(
      service.sync(source.source_id, { idempotencyKey: "connector-recovery-0001" }),
      (error: unknown) => error instanceof ActionError && error.code === "feed.source_sync_interrupted",
    );
    const interrupted = service.feed.snapshot(DEMO_PROJECT_ID).runs[0]!;
    assert.equal(interrupted.phase, "interrupted");
    // J3E-01: the real Connector/Listener wrapper and Feed catch preserve their refusal while retrying.
    assert.equal(interrupted.error_code, "listener.connector_failed");
    assert.equal(service.feed.sources.get(DEMO_PROJECT_ID, source.source_id).last_error_code, "listener.connector_failed");
    assert.deepEqual(service.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, {});

    const retried = await service.sync(source.source_id, { idempotencyKey: "connector-recovery-0001" });
    assert.equal(retried.run.phase, "terminal");
    assert.equal(retried.run.recovery_count, 1);
    assert.deepEqual(retried.source.cursor, { since: "cursor-after-retry" });
    assert.equal(calls, 2);
  });
});

test("P1-63: post-capture judgment failure leaves a completed account pull active with completed outcome", async () => {
  await withBoard(async (store, home) => {
    let judgmentCalls = 0;
    const cursor1 = {
      v: 1,
      provider: "github",
      mode: "live",
      account_login: "molis-work-user",
      granted_scopes: ["notifications", "read:user"],
      authorization_kind: "classic_pat_or_oauth_notifications",
      next_poll_at: "2026-08-30T10:02:00.000Z",
      synced_at: "2026-08-30T10:00:00.000Z",
    };
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() {
        return success([{
          externalId: "issue-post-capture",
          title: "Launch update",
          summary: "Needs judgment after commit",
          kind: "issue",
          priority: "medium",
          tags: ["github"],
          attention: false,
        }], cursor1);
      },
    };
    const feed = createLocalFeedApplication(store.db, {
      captureJudgment: async () => {
        judgmentCalls += 1;
        throw new Error("post-capture judgment failed");
      },
    });
    const connectors = createLocalFeedConnectorSync(store.db, DEMO_PROJECT_ID, home, () => port, feed);
    const source = feed.sources.upsert({ ...accountSourceRecord("github"), status: "active" });
    seedLocalFeedSourceAccount(home, source);
    feed.outRules.create(DEMO_PROJECT_ID, {
      name: "judge",
      match: { source_id: source.source_id },
      judgment: { capability_id: "fixture.judge", provider_id: "fixture" },
    });

    await assert.rejects(
      connectors.sync(source.source_id, { idempotencyKey: "connector-post-capture-fail-1" }),
      /post-capture judgment failed/u,
    );
    assert.equal(judgmentCalls, 1);
    const persisted = feed.sources.get(DEMO_PROJECT_ID, source.source_id);
    assert.equal(persisted.status, "active");
    assert.equal(persisted.last_outcome, "completed");
    assert.ok(persisted.last_sync_at);
    assert.equal(persisted.last_error_code, null);
    assert.deepEqual(persisted.cursor, cursor1);
    assert.equal(
      (store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = ? AND object_id = ? AND type = 'feed_connector.sync_interrupted'").get(DEMO_PROJECT_ID, source.source_id) as { n: number }).n,
      0,
    );
    assert.equal(
      feed.listInboxEntries(DEMO_PROJECT_ID).some(entry => entry.subject_type === "source_fault" && entry.subject_id === source.source_id),
      false,
    );
  });
});

test("mail that was there before the source is only listed; what comes after is kept with its files", async () => {
  await withBoard(async (store, home) => {
    const mail = (externalId: string, occurredAt: string) => ({ externalId, title: externalId, summary: externalId, body: "whole text", kind: "message", occurredAt, attention: false,
      attachments: [{ attachment_id: "1", name: "plan.pdf", media_type: "application/pdf", byte_length: 9 }, { attachment_id: 7, name: "no id" } as never] }) satisfies ConnectorIngestItem;
    let next = [mail("old", "2020-01-01T00:00:00.000Z")];
    const service = connectorService(store, home, { type: "gmail", async health() { return { ok: true, status: "connected", message: "stub" }; }, async sync() { return success(next, { historyId: String(next.length) }); } });
    const source = service.feed.sources.upsert({ ...service.accountSource("gmail"), status: "active" }), sql = fromProjectConnection(feedDatabaseOf(store.db, DEMO_PROJECT_ID));
    await service.sync(source.source_id, { idempotencyKey: "attachments-first-0001" });
    assert.equal(nextAskedAttachment(sql), null, "a first pull reads the whole mailbox and downloads none of it");
    next = [mail("new", new Date(Date.now() + 60_000).toISOString())];
    await service.sync(source.source_id, { idempotencyKey: "attachments-later-0001" });
    const items = service.feed.snapshot(DEMO_PROJECT_ID).feed_items, stored = items.find(item => item.title === "new")!;
    assert.deepEqual(nextAskedAttachment(sql), { item_id: stored.item_id, attachment_id: "1" });
    for (const { item_id } of items) {
      const item = service.feed.getFeedItem(DEMO_PROJECT_ID, item_id);
      assert.deepEqual([item.body, item.body_omitted, item.attachments], ["whole text", false, [{ attachment_id: "1", name: "plan.pdf", media_type: "application/pdf", byte_length: 9 }]]);
    }
  });
});

test("Connector Item dedupe is scoped by Source so Gmail accounts never collide", async () => {
  await withBoard(async (store, home) => {
    const item = {
      externalId: "same-provider-message-id",
      title: "Account-scoped message",
      summary: "same id, different account",
      kind: "message",
      priority: "medium",
      tags: ["gmail"],
    } satisfies ConnectorIngestItem;
    const port: ConnectorPort = {
      type: "gmail",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() { return success([item], { historyId: "2" }); },
    };
    const service = connectorService(store, home, port);
    const legacy = service.feed.sources.upsert({
      ...service.accountSource("gmail"),
      status: "active",
    });
    const now = new Date().toISOString();
    const second: FeedSourceRecord = service.feed.sources.upsert({
      ...legacy,
      source_id: "feed-source-gmail-account-two",
      name: "Gmail · second@example.com",
      account_label: "second@example.com",
      imported_at: now,
      updated_at: now,
    });
    seedLocalFeedSourceAccount(home, second);

    await service.sync(legacy.source_id, { idempotencyKey: "gmail-account-one-0001" });
    await service.sync(second.source_id, { idempotencyKey: "gmail-account-two-0001" });
    const items = service.feed.snapshot(DEMO_PROJECT_ID).feed_items;
    assert.equal(items.length, 2);
    assert.equal(new Set(items.map((entry) => entry.source_id)).size, 2);
  });
});

test("Connector service writes Gmail identity and keeps only explicit Gmail attention in Inbox", async () => {
  await withBoard(async (store, home) => {
    const port: ConnectorPort = {
      type: "gmail",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync() {
        return success([
          {
            externalId: "gmail-attention-1",
            title: "Needs a reply",
            summary: "Sensitive preview that must stay on the Feed item",
            tags: ["gmail", "label:important"],
            attention: {
              reason: "source_rule",
              detail: {
                rule: "gmail_attention_v1",
                matched_by: ["important"],
                system_labels: ["IMPORTANT"],
              },
            },
          },
          {
            externalId: "gmail-feed-only-2",
            title: "Newsletter",
            summary: "Feed only",
            tags: ["gmail", "label:unread"],
            attention: false,
          },
        ], {
          v: 1,
          historyId: "400",
          mode: "live",
          at: "2026-08-30T12:00:00.000Z",
          provenance: "history",
          scope: "in:inbox is:unread",
          account_email: "owner@example.com",
        });
      },
    };
    const service = connectorService(store, home, port);
    const source = service.feed.sources.upsert({
      ...service.accountSource("gmail"),
      status: "active",
    });

    const result = await service.sync(source.source_id, { idempotencyKey: "gmail-attention-service-0001" });
    assert.equal(result.source.account_label, "owner@example.com");
    assert.equal(result.source.config.scope, "in:inbox is:unread");
    assert.deepEqual(result.source.config.authorization, {
      provider: "gmail",
      kind: "oauth_readonly",
      minimum_scopes: [
        "https://www.googleapis.com/auth/gmail.readonly",
        "openid",
        "email",
      ],
      molis_work_http_methods: ["GET"],
    });
    const items = service.feed.snapshot(DEMO_PROJECT_ID).feed_items
      .filter((item) => item.source_id === source.source_id);
    assert.equal(items.find((item) => item.external_id?.endsWith(":gmail-attention-1"))?.item_type, "feed");
    assert.equal(items.find((item) => item.external_id?.endsWith(":gmail-feed-only-2"))?.item_type, "feed");
    const inbox = service.feed.listInboxEntries(DEMO_PROJECT_ID)
      .find((entry) => entry.subject_id === items.find((item) => item.external_id?.endsWith(":gmail-attention-1"))?.item_id);
    assert.deepEqual(inbox?.detail, {
      rule: "gmail_attention_v1",
      matched_by: ["important"],
      system_labels: ["IMPORTANT"],
    });
    assert.equal(JSON.stringify(inbox).includes("Sensitive preview"), false);
    assert.equal(JSON.stringify(inbox).includes("Needs a reply"), false);
  });
});

test("F-pm3-08 connector failure after pending delivery recovery preserves the cursor advanced by Listener", async () => {
  await withBoard(async (store, home) => {
    const cursor1 = {
      v: 1,
      provider: "github",
      mode: "live",
      step: "c1",
    };
    const cursor2 = {
      v: 1,
      provider: "github",
      mode: "live",
      step: "c2",
    };
    const retryAfterAt = "2026-08-30T10:15:00.000Z";
    const seenCursors: unknown[] = [];
    let attempt = 0;
    const port: ConnectorPort = {
      type: "github",
      async health() { return { ok: true, status: "connected", message: "stub" }; },
      async sync(input) {
        attempt += 1;
        seenCursors.push(input.cursor);
        if (attempt === 1) {
          return success([{
            externalId: "pending-item-1",
            title: "Recovered before rate limit",
            summary: "Persisted delivery advances cursor",
            kind: "issue",
            priority: "high",
            tags: ["github"],
          }], cursor2);
        }
        return {
          ok: false,
          mode: "live",
          failure: "rate_limited",
          message: "GitHub rate limited",
          action: "Retry later",
          httpStatus: 403,
          retryAfterAt,
        };
      },
    };

    const service = connectorService(store, home, port);
    const source = service.feed.sources.upsert({
      ...service.accountSource("github"),
      status: "active",
      cursor: cursor1,
      schedule: { mode: "interval", enabled: true, interval_minutes: 30, next_pull_at: null },
    });

    // Attempt 1: persist delivery then fail acceptance so the run becomes interrupted with a pending delivery.
    store.db.exec("CREATE TEMP TRIGGER fail_signal_once BEFORE INSERT ON signals BEGIN SELECT RAISE(ABORT, 'pause_before_accept'); END");
    await assert.rejects(
      service.sync(source.source_id, { idempotencyKey: "connector-pending-cursor-1" }),
      { code: "feed.source_sync_interrupted" },
    );
    store.db.exec("DROP TRIGGER fail_signal_once");
    assert.deepEqual(service.feed.sources.get(DEMO_PROJECT_ID, source.source_id).cursor, cursor1);

    // Attach per-event cursor_after = cursor2 on the persisted delivery so recovery advances Listener's cursor before the next pull.
    const cursor2Json = JSON.stringify(cursor2);
    const updated = store.db.prepare(
      "UPDATE listener_deliveries SET raw_event_json = json_set(raw_event_json, '$.cursor_after', json(?)), cursor_after_json = ? WHERE source_id = ?",
    ).run(cursor2Json, cursor2Json, source.source_id);
    assert.equal(Number(updated.changes), 1);

    // Attempt 2: recovers the pending delivery (advancing cursor to cursor2), then Provider returns rate_limited.
    await assert.rejects(
      service.sync(source.source_id, { idempotencyKey: "connector-pending-cursor-1" }),
      (error: unknown) => providerFailure(error, "connector.rate_limited"),
    );
    assert.deepEqual(seenCursors[1], cursor2, "Listener passed the recovered cursor to the retry pull");
    const durable = service.feed.sources.get(DEMO_PROJECT_ID, source.source_id);
    assert.deepEqual(durable.cursor, cursor2, "failure branch must not overwrite Listener's advanced cursor with the stale pre-pull source");
    const checkpointRow = store.db.prepare(
      "SELECT cursor_json FROM listener_instances WHERE source_id = ?",
    ).get(source.source_id) as { cursor_json: string };
    assert.deepEqual(JSON.parse(checkpointRow.cursor_json), cursor2);
    assert.equal(durable.schedule.mode, "interval");
    if (durable.schedule.mode === "interval") assert.equal(durable.schedule.next_pull_at, retryAfterAt);
    assert.equal(
      service.feed.snapshot(DEMO_PROJECT_ID).feed_items.filter((item) => item.source_id === source.source_id).length,
      1,
    );
  });
});

const LIVE_FEED_HOME_PREFIX = "molis-live-feed-home-";

async function preparedLiveFeedHome(directory: string | undefined): Promise<string> {
  assert.ok(directory, "Set MOLIS_WORK_LIVE_FEED_HOME to the prepared temporary Home");
  const temp = await realpath("/tmp");
  const name = basename(directory);
  const home = join(temp, name);
  assert.ok(/^molis-live-feed-home-[a-zA-Z0-9]{6,}$/u.test(name) && (directory === home || directory === join("/tmp", name)),
    "Use a dedicated Home created with mktemp -d /tmp/molis-live-feed-home-XXXXXXXX");
  const stat = await lstat(home);
  assert.ok(stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o777) === 0o700,
    "The prepared Home must be a private directory owned by this user");
  const secrets = runWithMolisWorkHome(home, resolveHomeSecurityDirectory);
  for (const file of [homeSqlitePath(home, "home"), join(secrets, "secrets.json"), join(secrets, "secrets.key")]) {
    assert.ok(await realpath(file) === file, "Prepare the OAuth connections with files inside the temporary Home");
  }
  assert.equal(runWithMolisWorkHome(home, () => JSON.parse(readFileSync(join(resolveHomeSecurityDirectory(), "secrets.json"), "utf8"))).backend, "aes-gcm-file", "Prepare the Home with the file secret backend");
  return home;
}

test("BFR-04 live account setup rejects a missing path, ordinary Home and symlink alias", async t => {
  const temp = await realpath("/tmp");
  const ordinaryHome = await mkdtemp(join(temp, "molis-ordinary-home-"));
  t.after(() => rm(ordinaryHome, { recursive: true, force: true }));
  const link = join(temp, LIVE_FEED_HOME_PREFIX + randomUUID().replaceAll("-", ""));
  await symlink(ordinaryHome, link, "dir");
  t.after(() => rm(link, { force: true }));
  await assert.rejects(preparedLiveFeedHome(undefined), /Set MOLIS_WORK_LIVE_FEED_HOME/u);
  await assert.rejects(preparedLiveFeedHome(ordinaryHome), /Use a dedicated Home/u);
  await assert.rejects(preparedLiveFeedHome(link), /must be a private directory/u);
});

test("P1-80 gmail sync preserves 429 Retry-After and identity classifies 403 service_disabled as configuration", async () => {
  const now = Date.parse("2026-12-19T12:00:00.000Z");
  const gmail = createGmailProvider({
    accessToken: "fixture-token",
    getNowMs: () => now,
    fetchImpl: async () => new Response(null, { status: 429, headers: { "retry-after": "120" } }),
  });
  const synced = await gmail.sync({ cursor: null }, connectorControl());
  assert.equal(synced.ok, false);
  if (!synced.ok) {
    assert.equal(synced.failure, "rate_limited");
    assert.equal(synced.httpStatus, 429);
    assert.equal(synced.retryAfterAt, "2026-12-19T12:02:00.000Z");
  }
  const health = await gmail.health(connectorControl());
  assert.equal(health.ok, false);
  assert.equal(health.failure, "rate_limited");
  assert.equal(health.retryAfterAt, "2026-12-19T12:02:00.000Z");

  const plugin = createGmailIntegrationPlugin({ providerFor: () => gmail });
  const started = await plugin.start({ requireGrant() {} } as never);
  const identity = await started.accounts!.gmail!.identity({
    signal: new AbortController().signal,
    current() {},
    async beforeEffect() {},
    account: {
      describe: async () => ({ bound: true, display_name: "Ada" }),
      request: async () => ({
        status: 403,
        authenticated: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { errors: [{ reason: "service_disabled" }] } }),
      }),
    },
  });
  assert.equal(identity.ok, false);
  if (!identity.ok) {
    assert.equal(identity.failure, "configuration");
    assert.equal(identity.http_status, 403);
    assert.equal(connectorReadFailure(identity).code, "connector.connection.invalid");
  }
});

test("P1-81 rss preserves WAF HTML as retryable provider feed_blocked_html and non-RSS HTML as configuration feed_not_rss", async () => {
  const plugin = createRssIntegrationPlugin();
  const started = await plugin.start({ requireGrant() {} } as never);
  const pull = (await started.sources!["custom-rss"]!({ config: {}, has_account: false } as never)).connector_driver;
  for (const [body, expectedFailure, expectedCode] of [
    ["<html><body>火山引擎安全验证 captcha</body></html>", "provider", "feed_blocked_html"],
    ["<html><body>Welcome to example site</body></html>", "configuration", "feed_not_rss"],
  ] as const) {
    const result = await pull.poll({ cursor: null }, {
      ...connectorControl(),
      request: async () => ({ status: 200, body, final_url: "https://36kr.com/feed", content_type: "text/html" }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure, expectedFailure);
      assert.equal(result.details?.error_code, expectedCode);
    }
  }
});

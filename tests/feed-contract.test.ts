import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ActionError, type ActionErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { feedContentActions, toFeedPublicError } from "@molis-ai/molis-work-plugin-feed";
import { PROVIDER_CONTRACT_FIXTURES } from "./fixtures/provider-contract.js";

import type { FeedSourceRecord } from "@molis-ai/molis-work-plugin-feed";
import { DEMO_PROJECT_ID} from "@molis-ai/molis-work-app-local-host/testing";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";

test("GitHub, Gmail and RSS fixtures all write FeedItem first and attention separately", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-infoflow-fixtures-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    await seedDemoGoals(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const feed = createLocalFeedApplication(store.db);
      const now = "2026-08-30T00:00:00.000Z";
      // A new demo project already holds Feed's own sample (the platform seeds it like any project plugin's), so the counts below are of
      // the fixtures' rows only.
      const seeded = feed.snapshot(DEMO_PROJECT_ID);
      const sampleItems = new Set(seeded.feed_items.map(item => item.item_id)), sampleEntries = new Set(seeded.attention_entries.map(entry => entry.entry_id));
      const fixtureItems = () => feed.snapshot(DEMO_PROJECT_ID).feed_items.filter(item => !sampleItems.has(item.item_id));
      const ingested = PROVIDER_CONTRACT_FIXTURES.map((fixture) => {
        const source: FeedSourceRecord = feed.sources.upsert({
          project_id: DEMO_PROJECT_ID,
          source_id: fixture.source.source_id,
          kind: fixture.provider,
          definition_id: fixture.provider,
          sync_kind: fixture.source.sync_kind,
          name: fixture.provider.toUpperCase(),
          description: "Contract fixture",
          status: "active",
          enabled: true,
          item_count: 0,
          origin: "molis_work",
          config: {},
          schedule: fixture.source.schedule,
          cursor: fixture.cursor_before,
          credential_ref: fixture.provider === "rss" ? null : `fixture:${fixture.provider}`,
          account_label: null,
          last_sync_at: null,
          last_outcome: null,
          last_error_code: null,
          imported_at: now,
          updated_at: now,
        });
        return feed.ingestItem({
          source,
          externalId: fixture.source.external_id,
          title: fixture.message.title,
          summary: fixture.message.summary,
          body: fixture.message.body,
          occurredAt: now,
          attention: fixture.creates_attention as Parameters<typeof feed.ingestItem>[0]["attention"],
        });
      });
      assert.equal(ingested.every((result) => result.created), true);
      const snapshot = feed.snapshot(DEMO_PROJECT_ID);
      assert.equal(fixtureItems().length, 3);
      assert.equal(snapshot.feed_items.every((item) => item.item_type === "feed"), true);
      assert.equal(snapshot.attention_entries.filter(entry => !sampleEntries.has(entry.entry_id)).length, 2);
      assert.equal("items" in snapshot, false);
      assert.equal(snapshot.attention_entries.every((entry) => !Object.hasOwn(entry, "body")), true);
      // Feed has no Goal facts: a Goal's decision reminder is Goals' to open, so Feed's manifest attention guard refuses it.
      assert.throws(() => feed.createInboxEntry({
        projectId: DEMO_PROJECT_ID,
        subjectType: "goal_decision",
        subjectId: "CORE",
        reason: "goal_decision",
        detail: { obligation_id: "fixture-obligation" },
      }), { code: "actions.forbidden" });
      const sourceFault = feed.createInboxEntry({
        projectId: DEMO_PROJECT_ID,
        subjectType: "source_fault",
        subjectId: PROVIDER_CONTRACT_FIXTURES[2]!.source.source_id,
        reason: "source_fault",
        detail: { error_code: "fixture_network" },
      });
      assert.equal(sourceFault.entry.subject_type, "source_fault");

      const github = PROVIDER_CONTRACT_FIXTURES[0]!;
      const githubSource = feed.sources.get(DEMO_PROJECT_ID, github.source.source_id);
      // J3D-01/J3D-03: the internal deletion contract refuses before any facts change.
      const beforeBadDelete = feed.snapshot(DEMO_PROJECT_ID);
      assert.throws(() => feed.sources.retire(DEMO_PROJECT_ID, githubSource.source_id, "invalid-history" as never), { code: "feed.contract_source_history_decision_required", kind: "internal" });
      assert.deepEqual(feed.snapshot(DEMO_PROJECT_ID), beforeBadDelete);
      const replay = feed.ingestItem({
        source: githubSource,
        externalId: github.source.external_id,
        title: github.message.title,
        summary: github.message.summary,
        body: github.message.body,
        occurredAt: now,
      });
      assert.equal(replay.created, false);
      assert.equal(fixtureItems().length, 3);

      const secondGithubSource = feed.sources.upsert({
        ...githubSource,
        source_id: "fixture-source-github-second",
        name: "GITHUB SECOND",
        account_label: "second-account",
      });
      const sameProviderIdDifferentSource = feed.ingestItem({
        source: secondGithubSource,
        externalId: github.source.external_id,
        title: github.message.title,
        summary: github.message.summary,
        body: github.message.body,
        occurredAt: now,
      });
      assert.equal(sameProviderIdDifferentSource.created, true);
      assert.equal(fixtureItems().length, 4);

      const resolved = feed.setDisposition(
        DEMO_PROJECT_ID,
        ingested[0]!.item.item_id,
        "saved",
      );
      assert.equal(resolved.item_type, "feed");
      assert.equal(feed.snapshot(DEMO_PROJECT_ID).attention_entries.find(
        (entry) => entry.subject_id === resolved.item_id,
      )?.status, "done");
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// J3D-01/J3D-03: an unknown thrown failure retains the safe fallback and category.
test("public errors expose only stable category, retryability and user action", () => {
  assert.deepEqual(toFeedPublicError(new Error("Unclassified failure")), { code: "feed.unknown", category: "unknown", retryable: false, user_action: "contact_support" });
  assert.deepEqual(toFeedPublicError({ code: "connector.needs_auth", message: "Reconnect GitHub" }), {
    code: "connector.needs_auth",
    category: "auth",
    retryable: false,
    user_action: "reconnect",
  });
  assert.deepEqual(toFeedPublicError({ code: "connector.network", message: "Network unavailable" }), {
    code: "connector.network",
    category: "network",
    retryable: true,
    user_action: "retry",
  });
  assert.deepEqual(toFeedPublicError({ code: "connector.rate_limited", message: "Retry later" }), {
    code: "connector.rate_limited",
    category: "rate_limit",
    retryable: true,
    user_action: "retry",
  });
});

// The words in a code are its owner's; what the person can do comes from the kind the owner declared.
test("a failure Feed did not declare is read by its kind, never by words in its code", () => {
  const thrown = (code: string, kind: ActionErrorKind) => {
    const { category, retryable, user_action } = toFeedPublicError(new ActionError(code, "Developer text", { kind, text_key: "common.error.unavailable" }));
    return { category, retryable, user_action };
  };
  assert.deepEqual(thrown("actions.timeout", "timeout"), { category: "network", retryable: true, user_action: "retry" });
  assert.deepEqual(thrown("actions.service_unavailable", "unavailable"), { category: "network", retryable: true, user_action: "retry" });
  assert.deepEqual(thrown("connector.oauth.refused", "forbidden"), { category: "auth", retryable: false, user_action: "reconnect" });
  assert.deepEqual(thrown("connector.request.changed", "conflict"), { category: "conflict", retryable: false, user_action: "refresh" });
  // `credential`, `provider` and `stale` are only part of these names.
  assert.equal(thrown("materials.credential_index_busy", "unavailable").category, "network");
  assert.equal(thrown("prompts.provider_text_missing", "not_found").category, "not_found");
  // A stored platform code has no error around it any more: the platform still knows its kind.
  assert.equal(toFeedPublicError({ code: "actions.timeout" }).category, "network");
  // A code only reported by another failure does not take that failure's kind.
  assert.equal(toFeedPublicError(new ActionError("feed.connector_failed", "", { kind: "invalid", text_key: "common.error.invalid", details: { error_code: "listener.unknown" } })).category, "unknown");
});

test("PS-07: feed.content.list action description explicitly clarifies url/body omission and directs callers to item readers", () => {
  assert.match(feedContentActions.list.action.description, /omitting body and url/i);
  assert.match(feedContentActions.list.action.description, /feed\.items\.material/);
});

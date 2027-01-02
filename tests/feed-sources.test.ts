import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { SignalsModule } from "@molis-ai/molis-work-plugin-feed/store";
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { withMaterials, createTestSourcePull, completedSourcePull } from "./fixtures/source-pull.js";
import { pageSource, servicePlugin, startFixture } from "./fixtures/integration-plugins.js";

import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { accountSourceRecord } from "./fixtures/feed-account-source.js";

const gmailSource = (db: LocalProjectDatabase["db"], project_id = DEMO_PROJECT_ID) => createLocalFeedApplication(db).sources.upsert(accountSourceRecord("gmail", { project_id }));

import { readRssHttpState } from "@molis-ai/molis-work-integration-catalog";
import { ActionError, RUN_MISSED_GRACE_MS } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, IntegrationRegistry, pluginPackageText, recordProjectEnabledConsentAtHome, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { createLocalFeedSourceService, createLocalFeedApplication, pullLocalDueSource } from "./fixtures/feed-library.js";
import { readFeedFrame } from "./workbench-renderer-fixture.js";
import { renderSourceWorkbench } from "../plugins/native/feed/dist/browser/workbench.js";
import { buildFeedStageUiModel } from "../plugins/native/feed/dist/browser/stage-ui.js";
import { nextPullAt } from "../plugins/native/feed/dist/source-plan.js";
import { createFeedInboxHandlers, feedInboxActions, feedManifest, type FeedMaterial } from "@molis-ai/molis-work-plugin-feed";
import { WEB_SEARCH_QUOTA_EXHAUSTED } from "@molis-ai/molis-work-contracts/services/web-search";
import type { SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";

test("public Feed sources register offline, replay terminal sync, and roll back failed commits", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-source-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      let executeCount = 0;
      let retained = "";
      const runtimeFactory = () => {
        const client = createTestSourcePull();
        return withMaterials(client, async (request, options) => {
          executeCount += 1;
          retained = "# Full retained article\n\nEvidence body.";
          return completedSourcePull(client, request, options, [{
            id: "material:molis-work-feed-source-test", candidate_id: "candidate:test-1", canonical_url: "https://example.com/article",
            title: "公开材料", source_name: "Example", preview: "可核对摘要", content_ref: "molis-work-evidence/sha256/" + "a".repeat(64),
            content_hash: `sha256:${"a".repeat(64)}`, content_type: "text/markdown", character_count: retained.length,
            captured_at: "2026-08-29T08:00:00.000Z", content_available: true,
            provenance: { operationId: request.operation_id, providerId: "rss", providerVersion: "1.0.0", bindingRevision: 1,
              retrievedAt: "2026-08-29T08:00:00.000Z", matchedLaneIds: ["intent:exact"], rankProfile: "feed-v1",
              transportProfileFingerprint: `sha256:${"b".repeat(64)}` },
          }]);
        });
      };
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, runtimeFactory);
      const definition = listTestFeedSourceCatalog()[0]!;
      const firstRegistration = await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: definition.id, values: {} });
      assert.equal(firstRegistration.registered, true);
      assert.equal(executeCount, 0, "registration must not fetch");
      const duplicate = await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: definition.id, values: {} });
      assert.equal(duplicate.registered, false);
      assert.equal(duplicate.source.source_id, firstRegistration.source.source_id);

      const first = await service.sync(firstRegistration.source.source_id, {
        idempotencyKey: "source-sync-test-0001",
      });
      assert.equal(first.created, 1);
      assert.equal(first.run.phase, "terminal");
      assert.equal(first.run.outcome, "completed");
      assert.equal(executeCount, 1);

      const replay = await service.sync(firstRegistration.source.source_id, {
        idempotencyKey: "source-sync-test-0001",
      });
      assert.equal(replay.replayed, true);
      assert.equal(executeCount, 1, "terminal replay must not call the provider again");
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.length, 1);

      // Fail the final journal write after material, Source, and Run writes.
      // A real SQLite failure must roll the entire public-result commit back.
      const rollbackSource = (await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/rollback-feed.xml" } })).source;
      store.db.exec(`CREATE TEMP TRIGGER reject_source_completion BEFORE INSERT ON events
        WHEN NEW.type = 'feed_source.sync_completed'
        BEGIN SELECT RAISE(ABORT, 'injected source commit failure'); END;`);
      await assert.rejects(
        service.sync(rollbackSource.source_id, { idempotencyKey: "source-rollback-0001" }),
        (error: unknown) => error instanceof ActionError && error.code === "feed.source_sync_interrupted",
      );
      const afterFailure = service.feed.sources.get(DEMO_PROJECT_ID, rollbackSource.source_id);
      assert.equal(afterFailure.item_count, 0);
      assert.equal(afterFailure.last_sync_at, null);
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.length, 1, "the new material must roll back");
      const interruptedRun = service.feed.snapshot(DEMO_PROJECT_ID).runs.find((run) => run.source_id === rollbackSource.source_id);
      assert.equal(interruptedRun?.phase, "interrupted");
      assert.equal(interruptedRun?.outcome, null);
      store.db.exec("DROP TRIGGER reject_source_completion");
      const retried = await service.sync(rollbackSource.source_id, { idempotencyKey: "source-rollback-0001" });
      assert.equal(retried.created, 1);
      assert.equal(executeCount, 3, "retry after a failed commit must fetch again");
      assert.equal(retried.run.phase, "terminal");
      assert.equal(retried.run.recovery_count, 1);
      assert.equal(retried.source.item_count, 1);
      const retriedReplay = await service.sync(rollbackSource.source_id, { idempotencyKey: "source-rollback-0001" });
      assert.equal(retriedReplay.replayed, true);
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.length, 2);

      service.setEnabled(firstRegistration.source.source_id, false);
      await assert.rejects(
        service.sync(firstRegistration.source.source_id, { idempotencyKey: "source-sync-test-0002" }),
        (error: unknown) => error instanceof ActionError && error.code === "feed.source_paused",
      );
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// J3E-01/J3E-02/J3E-03: actual public sync preserves a current owner code and keeps unsafe values out of storage.
test("public Feed interruption preserves current owner failures and an uncoded retry still recovers", async () => {
  const directory = mkdtempSync(join(tmpdir(), "feed-current-error-code-")), databasePath = join(directory, "project.sqlite");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  try {
    const queries: string[] = [];
    let failure: unknown = Object.assign(new Error("Source needs authorization"), { code: "connector.needs_auth" });
    const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => {
      const client = createTestSourcePull();
      return withMaterials(client, async (request, options) => {
        if (request.kind === "web_query") queries.push(request.query);
        if (failure) throw failure;
        return completedSourcePull(client, request, options);
      });
    });
    const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
    for (const [error, expected, operation] of [
      [failure, "connector.needs_auth", "owner-code-1"],
      [Object.assign(new Error("Unsafe upstream value"), { code: "private detail with spaces" }), "feed.provider_interrupted", "owner-code-2"],
    ] as const) {
      failure = error;
      await assert.rejects(service.sync(source.source_id, { idempotencyKey: operation }), { code: "feed.source_sync_interrupted" });
      const snapshot = service.feed.snapshot(DEMO_PROJECT_ID), run = snapshot.runs.find(item => item.source_id === source.source_id && item.phase === "interrupted");
      assert.equal(service.feed.sources.get(DEMO_PROJECT_ID, source.source_id).last_error_code, expected);
      assert.ok(snapshot.runs.some(item => item.source_id === source.source_id && item.error_code === expected && item.phase === "interrupted"));
      assert.ok(run); assert.equal(snapshot.feed_items.length, 0);
    }
    failure = undefined;
    const recovered = await service.sync(source.source_id, { idempotencyKey: "owner-code-2" });
    assert.equal(recovered.run.phase, "terminal"); assert.equal(recovered.run.recovery_count, 1);
    assert.equal(recovered.source.last_error_code, null);
    assert.equal((await service.sync(source.source_id, { idempotencyKey: "owner-code-2" })).replayed, true);

    // C-04 D-19: keep the interruption record and return the Host's proxy remedy to the person who requested the web search.
    const web = (await service.register({ kind: "web_query", query: " 水 " })).source;
    // Decision 91: only the leading/trailing whitespace of what the person typed is trimmed.
    assert.equal(service.feed.sources.get(DEMO_PROJECT_ID, web.source_id).config.query, "水");
    failure = new ActionError("network.proxy.unavailable", "Only a SOCKS proxy is configured", {
      kind: "unavailable", details: { reason: "proxy_configuration" }, text_key: "common.error.socks-proxy",
    });
    const syncWeb = () => service.sync(web.source_id, { idempotencyKey: "same-web-pull" });
    await assert.rejects(syncWeb(), { code: "network.proxy.unavailable", text_key: "common.error.socks-proxy" });
    assert.equal(service.feed.sources.get(DEMO_PROJECT_ID, web.source_id).last_error_code, "network.proxy.unavailable");
    failure = undefined;
    assert.equal((await syncWeb()).run.recovery_count, 1);
    assert.deepEqual(queries, ["水", "水"]);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("a web query source says which search last answered it, and nothing before one did", async () => {
  const directory = mkdtempSync(join(tmpdir(), "feed-web-search-used-")), databasePath = join(directory, "project.sqlite");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  try {
    let search: SourcePullResult["search"] = { source_id: "builtin:anysearch", title: "AnySearch" }, unread = false, refusal = "connector.web_search.source_unusable";
    const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => {
      const client = createTestSourcePull();
      return withMaterials(client, async (request, options) => {
        const result = await completedSourcePull(client, request, options);
        const failed = (step: string, errorCode: string) => ({ ...result, outcome: "failed", requirement_met: false, receipts: [{ step, errorCode }] });
        return !search ? failed("search", refusal) : unread ? { ...failed("page", "material.source.unavailable"), search } : { ...result, search };
      });
    });
    const { source_id } = (await service.register({ kind: "web_query", query: "tides" })).source;
    installHostUiText();
    const model = () => buildFeedStageUiModel({ data: {
      snapshot: { ...service.feed.directory(DEMO_PROJECT_ID, { limit: 1, offset: 0 }), facets: [] }, attention_entries: [], source_catalog: [], source_messages: {}, source_presentations: {},
      connector_auth: { github: { bound: false }, gmail: { bound: false } }, rule_authoring_here: false,
    } }, "/projects/demo");
    const inEnglish = <T>(read: () => T) => runWithLocale("en", () => runWithRegisteredText(pluginPackageText(feedManifest)!, read));
    const shown = () => inEnglish(() => model().sources.find(source => source.source_id === source_id)!.searched_with);
    const line = () => inEnglish(() => /<div class="feed-source-search".*?<\/div>/su.exec(renderSourceWorkbench(model()))?.[0] ?? "");
    assert.equal(shown(), null);
    assert.match(line(), /href="\/settings\/connections\?project=demo"/u, "before the first pull the source already leads to where the search is chosen");
    await service.sync(source_id, { idempotencyKey: "built-in" });
    assert.equal(shown(), "the built-in search", "the built-in search is named as Settings names it");
    search = { source_id: "connection-1", title: "Tavily" };
    await service.sync(source_id, { idempotencyKey: "tavily" });
    assert.equal(shown(), "Tavily");
    assert.match(line(), /Tavily/u);
    search = undefined;
    await service.sync(source_id, { idempotencyKey: "stopped" });
    assert.equal(shown(), "Tavily", "a pull no search answered leaves the last one that did");
    refusal = WEB_SEARCH_QUOTA_EXHAUSTED;
    const { source, run } = await service.sync(source_id, { idempotencyKey: "no-quota" });
    assert.deepEqual([run.error_code, source.status, source.last_error_code], [WEB_SEARCH_QUOTA_EXHAUSTED, "error", WEB_SEARCH_QUOTA_EXHAUSTED]);
    assert.match(line(), /reached its free limit.*href="\/settings\/connections/su, "the source says why nothing comes in, beside the link to where the search is chosen");
    search = { source_id: "connection-2", title: "Brave Search" }; unread = true;
    await service.sync(source_id, { idempotencyKey: "unread" });
    assert.equal(shown(), "Brave Search", "a changed search shows even when none of its pages could be read");
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("custom RSS registration rejects private and catalog-shadowing URLs before network", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-custom-rss-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID);
      const refusal = async (run: () => unknown) => {
        try { await run(); } catch (error) { const { status, body } = actionErrorResponse(error); return [body.code, status, body.text_key]; }
        return assert.fail("expected a refusal");
      };
      assert.deepEqual(await refusal(() => service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "http://127.0.0.1/feed.xml" } })), ["host.source.configuration", 400, "rss.error.address-invalid"]);
      assert.deepEqual(await refusal(() => service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv" } })), ["host.source.configuration", 400, "rss.error.use-channel"]);
      const reddit = (await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://www.reddit.com/r/news/.rss" } })).source;
      assert.equal((reddit.config.values as Record<string, string>).feed_url, "https://www.reddit.com/r/news/.rss");
      assert.deepEqual(await refusal(() => service.register({ kind: "configured", integration_id: "youtube-channel", values: { channel_id: "not a channel" } })), ["host.source.configuration", 400, "rss.error.channel-invalid"]);
      assert.deepEqual(await refusal(() => service.register({ kind: "web_query", query: "  " })), ["feed.source_query_invalid", 400, "feed.error.query-required"]);
      assert.deepEqual(await refusal(() => service.register({ kind: "configured", integration_id: "custom-rss", preset_id: "no-such-feed", values: {} })), ["host.source.configuration", 400, "common.error.invalid"]);
      const catalog = listTestFeedSourceCatalog()[0]!;
      await assert.rejects(
        () => service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: catalog.feed_url } }),
        (error: unknown) => error instanceof ActionError && error.code === "feed.source_use_catalog",
      );
      // Known only by its address, a feed is the same source it would be from the catalog or from the form.
      const preset = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: catalog.id, values: {} })).source;
      const listed = await service.register({ kind: "address", url: ` ${catalog.feed_url} `, name: "Another name" });
      assert.deepEqual([listed.registered, listed.source.source_id], [false, preset.source_id]);
      const typed = await service.register({ kind: "address", url: "https://feeds.example.com/by-address.xml", name: "Field notes" });
      assert.deepEqual([typed.registered, typed.source.name, typed.source.schedule], [true, "Field notes", { mode: "manual" }]);
      assert.equal((await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://feeds.example.com/by-address.xml" } })).source.source_id, typed.source.source_id);
      assert.deepEqual(await refusal(() => service.register({ kind: "address", url: "https://127.0.0.1/feed.xml" })), ["host.source.configuration", 400, "rss.error.address-invalid"]);
      const custom = (await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://feeds.example.com/first.xml" }, name: "Custom feed" })).source;
      service.feed.sources.upsert({
        ...custom,
        cursor: {
          rss_http: {
            schema: "molis-work-rss-http-v1",
            etag: '"old-feed"',
            consecutive_failures: 0,
          },
        },
      });
      const edited = await service.update(custom.source_id, {
        values: { feed_url: "https://feeds.example.com/next.xml" },
      });
      assert.equal((edited.config.values as Record<string, string>).feed_url, "https://feeds.example.com/next.xml");
      assert.deepEqual(edited.cursor, {}, "editing the feed URL clears validators tied to the old address");
      const scheduled = service.configureSchedule(edited.source_id, { mode: "interval", enabled: true, interval_minutes: 15 });
      const again = { kind: "configured" as const, integration_id: "custom-rss", values: { feed_url: "https://feeds.example.com/first.xml" } };
      const separate = (await service.register(again)).source;
      assert.notEqual(separate.source_id, edited.source_id);
      assert.equal((await service.register(again)).source.source_id, separate.source_id);
      const retained = service.feed.sources.get(DEMO_PROJECT_ID, edited.source_id);
      assert.deepEqual([retained.config, retained.schedule], [edited.config, scheduled.schedule]);
      await assert.rejects(
        () => service.update(custom.source_id, { values: { feed_url: catalog.feed_url } }),
        (error: unknown) => error instanceof ActionError && error.code === "feed.source_use_catalog",
      );
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a feed known only by its address goes to the source that reads feeds, whatever else takes an address", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-address-"));
  const databasePath = join(directory, "molis-work.sqlite");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  try {
    const registry = new IntegrationRegistry();
    await startFixture(registry, pageSource());
    const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => createTestSourcePull({ integrations: async () => registry }));
    const add = () => service.register({ kind: "address", url: "https://feeds.example.com/by-address.xml" });
    assert.deepEqual((await service.ports.sourcePull!.connector!.catalog()).map(entry => entry.integration_id), ["page-notes"]);
    await assert.rejects(add(), { code: "feed.source_definition_unavailable" });
    assert.deepEqual(service.feed.sources.stored(DEMO_PROJECT_ID).filter(source => source.kind === "page-notes"), []);

    await startFixture(registry, servicePlugin("rss"));
    assert.equal((await service.ports.sourcePull!.connector!.catalog())[0]!.integration_id, "page-notes", "the other source is still the first that takes an address");
    const { source } = await add();
    assert.deepEqual([source.kind, source.definition_id], ["rss", "custom-rss"]);

    // Another source that reads feeds too, and comes first: an address already followed stays the source it is.
    const both = new IntegrationRegistry();
    await startFixture(both, pageSource(undefined, true)); await startFixture(both, servicePlugin("rss"));
    const later = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => createTestSourcePull({ integrations: async () => both }));
    const again = await later.register({ kind: "address", url: "https://feeds.example.com/by-address.xml" });
    assert.deepEqual([again.registered, again.source.source_id], [false, source.source_id]);
    assert.equal((await later.register({ kind: "address", url: "https://feeds.example.com/new.xml" })).source.definition_id, "page-notes");
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("RSS sync persists feed identity and validators, then treats 304 as a successful empty pull", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-rss-http-"));
  const databasePath = join(directory, "molis-work.sqlite");
  const oldHome = process.env.MOLIS_WORK_HOME;
  const oldBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_HOME = join(directory, "home");
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  resetSecretStoreCache();
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const seenHeaders: Headers[] = [];
      let fetchCount = 0;
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () =>
        createTestSourcePull({ async fetch(_input, init) {
            fetchCount += 1;
            const headers = new Headers(init?.headers);
            seenHeaders.push(headers);
            if (fetchCount === 2) {
              assert.equal(headers.get("if-none-match"), '"feed-v1"');
              assert.equal(headers.get("if-modified-since"), "Sat, 30 Aug 2026 08:00:00 GMT");
              return new Response(null, {
                status: 304,
                headers: { etag: '"feed-v1"' },
              });
            }
            return new Response(`<?xml version="1.0"?><rss version="2.0"><channel>
              <title>Product Signals</title><link>https://example.com/</link>
              <item><guid>https://example.com/posts/one</guid><title>One useful update</title>
              <link>https://example.com/posts/one</link><description>Evidence-rich summary.</description>
              <pubDate>Sat, 30 Aug 2026 08:00:00 GMT</pubDate><dc:creator>Author A</dc:creator></item>
              <item><guid>https://example.com/posts/two</guid><title>Undated update</title>
              <link>https://example.com/posts/two</link><description>Says no date.</description></item>
            </channel></rss>`, {
              status: 200,
              headers: {
                "content-type": "application/rss+xml",
                etag: '"feed-v1"',
                "last-modified": "Sat, 30 Aug 2026 08:00:00 GMT",
              },
            });
          },
        }));
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      const first = await service.sync(source.source_id, { idempotencyKey: "rss-http-sync-0001" }).catch((error) => {
        const failed = service.feed.sources.get(DEMO_PROJECT_ID, source.source_id);
        assert.fail(`first RSS sync failed with ${failed.last_error_code}: ${String(error)}`);
      });
      assert.equal(first.created, 2);
      const material = createFeedInboxHandlers(service.feed, DEMO_PROJECT_ID, { hydrate: item => item, authorize: async () => ({ authorized: true }) })
        .find(handler => handler.capability_id === feedInboxActions.material.capability_id)!;
      const dates = await Promise.all(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.map(async ({ item_id }) => {
        const read = await material.handle({ audience: "agent", project_id: DEMO_PROJECT_ID } as never, { item_id }) as FeedMaterial;
        return [read.title, read.published_at];
      }));
      assert.deepEqual(Object.fromEntries(dates), { "One useful update": "2026-08-30T08:00:00.000Z", "Undated update": null });
      assert.equal(seenHeaders[0]!.get("if-none-match"), null);
      const firstState = readRssHttpState(first.source.cursor);
      assert.equal(firstState.etag, '"feed-v1"');
      assert.equal(firstState.last_modified, "Sat, 30 Aug 2026 08:00:00 GMT");
      assert.equal(firstState.feed_title, "Product Signals");
      assert.equal(firstState.home_url, "https://example.com/");
      assert.equal(firstState.consecutive_failures, 0);

      const second = await service.sync(source.source_id, { idempotencyKey: "rss-http-sync-0002" });
      assert.equal(second.created, 0);
      assert.equal(second.deduped, 0);
      assert.equal(second.run.empty, true);
      assert.deepEqual((second.run.receipt?.receipts as unknown[])[0], {
        status: 304,
        not_modified: true,
        final_url: listTestFeedSourceCatalog()[0]!.feed_url,
        validator: "etag",
      });
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.length, 2);
      assert.equal(readRssHttpState(second.source.cursor).feed_title, "Product Signals");

      // Delete → add again → sync: deleting with the local history and adding the source again pulls from the beginning, so the deleted
      // messages come back instead of being skipped by the old validators. It is a new source: every synced device refuses the deleted ids.
      // What deleting turned off stays off: the schedule is manual.
      service.delete(source.source_id, "delete_local_history");
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.length, 0);
      const revived = await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} });
      assert.notEqual(revived.source.source_id, source.source_id);
      assert.deepEqual(revived.source.cursor, {}); assert.equal(revived.source.last_sync_at, null);
      assert.deepEqual(revived.source.schedule, { mode: "manual" });
      const third = await service.sync(revived.source.source_id, { idempotencyKey: "rss-http-sync-0003" });
      assert.equal(seenHeaders[2]!.get("if-none-match"), null, "no validator of the deleted history is sent");
      assert.equal(third.created, 2);
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.length, 2);
    } finally {
      store.close();
    }
  } finally {
    resetSecretStoreCache();
    if (oldHome == null) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = oldHome;
    if (oldBackend == null) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = oldBackend;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("RSS transient failures preserve history and become actionable only after the third failure", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-rss-recovery-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      let recover = false;
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => createTestSourcePull({
        fetch: async () => new Response(null, { status: recover ? 304 : 200 }),
      }));
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const result = await service.sync(source.source_id, { idempotencyKey: `rss-recovery-000${attempt}` });
        assert.equal(result.run.error_code, "feed_unavailable");
        const current = service.feed.sources.get(DEMO_PROJECT_ID, source.source_id);
        assert.equal(readRssHttpState(current.cursor).consecutive_failures, attempt);
        assert.equal(current.status, attempt < 3 ? "active" : "error");
        const faults = service.feed.listInboxEntries(DEMO_PROJECT_ID).filter(
          (entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id,
        );
        assert.equal(faults.length, attempt < 3 ? 0 : 1);
      }

      recover = true;
      const recovered = await service.sync(source.source_id, { idempotencyKey: "rss-recovery-0004" });
      assert.equal(recovered.run.outcome, "completed");
      assert.equal(recovered.source.status, "active");
      assert.equal(readRssHttpState(recovered.source.cursor).consecutive_failures, 0);
      const fault = service.feed.listInboxEntries(DEMO_PROJECT_ID).find(
        (entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id,
      );
      assert.equal(fault?.status, "done");
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the RSS worker rejects both DOCTYPE and entity declarations before returning any item", async () => {
  for (const declaration of ['<!DOCTYPE rss>', '<!ENTITY sample "replacement">']) {
    const xml = declaration + '<rss version="2.0"><channel><title>News</title><item><title>Story</title><link>https://example.org/1</link></item></channel></rss>';
    const client = createTestSourcePull({ fetch: async () => new Response(xml, { headers: { "content-type": "application/rss+xml" } }) });
    const { result } = await client.connector.pull({ integration_id: "custom-rss", record_key: "news", operation_id: "refuse-xml",
      values: { feed_url: "https://example.org/news.xml" }, cursor: {} }, { signal: new AbortController().signal, hold: async () => assert.fail("unexpected body") });
    assert.equal(result.ok, false);
    assert.equal(result.details?.error_code, "feed_parse_failed");
  }
});

test("RSS parse failures immediately create a configuration recovery reference", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-rss-parse-fault-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => createTestSourcePull({
        fetch: async () => new Response("<html>Error</html>", { headers: { "content-type": "text/html" } }),
      }));
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      const result = await service.sync(source.source_id, { idempotencyKey: "rss-parse-fault-0001" });
      assert.equal(result.run.error_code, "feed_not_rss");
      assert.equal(result.source.status, "error");
      const fault = service.feed.listInboxEntries(DEMO_PROJECT_ID).find(
        (entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id,
      );
      assert.deepEqual(fault?.detail, {
        error_code: "feed_not_rss",
        category: "configuration",
        retryable: false,
        user_action: "fix_configuration",
        detected_at: result.run.completed_at,
      });
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a timed pull spends its slot, goes on from the next interval however late it came, and leaves a paused source alone", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-scheduler-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      let now = new Date("2026-08-30T09:00:00.000Z");
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => now);
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      const scheduled = service.configureSchedule(source.source_id, {
        mode: "interval",
        enabled: true,
        interval_minutes: 15,
      });
      assert.deepEqual(scheduled.schedule, {
        mode: "interval",
        enabled: true,
        interval_minutes: 15,
        next_pull_at: "2026-08-30T09:15:00.000Z",
      });
      const keys: string[] = [];
      now = new Date("2026-08-30T09:15:00.000Z");
      assert.equal(await pullLocalDueSource(store.db, DEMO_PROJECT_ID, source.source_id, async (_candidate, key) => { keys.push(key); }, () => now), "completed");
      assert.match(keys[0]!, /^scheduled-[a-f0-9]{32}$/);
      const next = () => { const { schedule } = service.feed.sources.get(DEMO_PROJECT_ID, source.source_id); return schedule.mode === "interval" ? schedule.next_pull_at : null; };
      assert.equal(next(), "2026-08-30T09:30:00.000Z");
      // User 12-06 §5.3 ("错过的定时任务不补"): the platform wakes it at an interval that did come, not for the ones before it.
      now = new Date("2026-08-30T10:31:00.000Z");
      assert.equal(await pullLocalDueSource(store.db, DEMO_PROJECT_ID, source.source_id, async (_candidate, key) => { keys.push(key); }, () => now), "completed");
      assert.deepEqual([keys.length, next()], [2, "2026-08-30T10:45:00.000Z"]);
      service.setEnabled(source.source_id, false);
      assert.equal(await pullLocalDueSource(store.db, DEMO_PROJECT_ID, source.source_id, async (_candidate, key) => { keys.push(key); }, () => now), "skipped", "a paused source is not pulled");
      assert.equal(keys.length, 2);
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const MISSED_PULL_MINUTE = 60_000;

function missedPullHarness(t: TestContext, outcome?: "failed" | "reconciliation_required" | "completed") {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-missed-"));
  const databasePath = join(directory, "molis-work.sqlite");
  seedDemoBoard(databasePath);
  const clock = { now: new Date("2026-11-10T09:00:00.000Z") }, pulls: string[] = [];
  let store = new LocalProjectDatabase(databasePath);
  const open = () => ({
    service: createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => clock.now),
  });
  let current = open();
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    clock, pulls,
    async source(catalogIndex = 0) {
      const source = (await current.service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[catalogIndex]!.id, values: {} })).source;
      current.service.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 15 });
      return source.source_id;
    },
    next(sourceId: string) { const schedule = current.service.feed.sources.get(DEMO_PROJECT_ID, sourceId).schedule; return schedule.mode === "interval" ? schedule.next_pull_at : null; },
    pull: (sourceId: string) => pullLocalDueSource(store.db, DEMO_PROJECT_ID, sourceId, async (source, key) => {
      pulls.push(`${source.source_id}:${key}`);
      if (outcome) return { source, run: { phase: "terminal", outcome, error_code: null } } as never;
    }, () => clock.now),
    coming: (sourceId: string) => nextPullAt(current.service.feed.sources.get(DEMO_PROJECT_ID, sourceId), clock.now.getTime()),
    restart() { store.close(); store = new LocalProjectDatabase(databasePath); current = open(); },
  };
}

test("User 12-06 §5.3 after a sleep Feed says its next interval is next, and pulls once when that comes", async t => {
  const h = missedPullHarness(t), sourceId = await h.source();
  // 09:15 was due; at 10:00 nothing had run for 45 minutes.
  h.clock.now = new Date("2026-11-10T10:00:00.000Z");
  assert.equal(h.coming(sourceId), "2026-11-10T10:15:00.000Z");
  h.restart();
  h.clock.now = new Date(Date.parse("2026-11-10T10:15:00.000Z") + RUN_MISSED_GRACE_MS - MISSED_PULL_MINUTE);
  assert.equal(await h.pull(sourceId), "completed");
  assert.deepEqual([h.pulls.length, h.next(sourceId)], [1, "2026-11-10T10:30:00.000Z"]);
  assert.equal(await h.pull(sourceId), "skipped", "its plan is ahead now: nothing is due");
});

test("a resolved pull still counts as a failure if its receipt reports failure or pending reconciliation", async t => {
  for (const outcome of ["failed", "reconciliation_required", "completed"] as const) {
    const h = missedPullHarness(t, outcome), id = await h.source();
    h.clock.now = new Date("2026-11-10T09:15:00Z");
    assert.equal(await h.pull(id), outcome === "completed" ? "completed" : "failed");
    assert.equal(h.next(id), "2026-11-10T09:30:00.000Z");
  }
});

test("non-retryable scheduled source failures create one actionable Inbox reference", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-scheduler-fault-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      let now = new Date("2026-08-30T09:00:00.000Z");
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => now);
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      service.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
      now = new Date("2026-08-30T09:05:00.000Z");
      assert.equal(await pullLocalDueSource(store.db, DEMO_PROJECT_ID, source.source_id, async () => {
        throw Object.assign(new Error("需要重新授权"), { code: "connector.needs_auth" });
      }, () => now), "failed");
      const fault = service.feed.snapshot(DEMO_PROJECT_ID).attention_entries.find(
        (entry) => entry.subject_type === "source_fault" && entry.subject_id === source.source_id,
      );
      assert.ok(fault);
      assert.equal(fault.reason, "source_fault");
      assert.deepEqual(fault.detail, {
        error_code: "connector.needs_auth",
        category: "auth",
        retryable: false,
        user_action: "reconnect",
        detected_at: "2026-08-30T09:05:00.000Z",
      });
      assert.equal(JSON.stringify(fault).includes("需要重新授权"), false, "provider error text is not copied into Inbox");
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("source lifecycle keeps secrets out of configuration and honors explicit history deletion", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-source-lifecycle-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID);
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      const updated = await service.update(source.source_id, {
        name: "Product RSS",
        description: "产品与 Agent 更新",
        scope: "new articles",
      });
      assert.equal(updated.name, "Product RSS");
      assert.equal(updated.config.scope, "new articles");
      service.feed.ingestItem({
        source: updated,
        externalId: "lifecycle-item-1",
        title: "A retained item",
        summary: "summary",
        occurredAt: "2026-08-30T09:00:00.000Z",
        attention: { reason: "source_rule", detail: { rule: "test" } },
      });
      const retained = service.delete(source.source_id, "retain_history");
      assert.equal(retained.enabled, false);
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).sources.some((item) => item.source_id === source.source_id), false);
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.length, 1);

      // Adding the deleted source again brings it back under its own id, with the history kept when it was deleted (spec slimming §5.2).
      const revived = await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} });
      assert.deepEqual([revived.registered, revived.source.source_id, revived.source.status, revived.source.enabled], [true, source.source_id, "active", true]);
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).sources.some((item) => item.source_id === source.source_id), true);
      assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.filter(item => item.source_id === source.source_id).length, 1);
      service.delete(source.source_id, "retain_history");
      const replacement = (await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/new-lifecycle.xml" } })).source;
      service.feed.ingestItem({
        source: replacement,
        externalId: "lifecycle-item-2",
        title: "A disposable item",
        summary: "summary",
        occurredAt: "2026-08-30T10:00:00.000Z",
        attention: { reason: "source_rule", detail: { rule: "test" } },
      });
      const disposableIds = new Set(service.feed.snapshot(DEMO_PROJECT_ID).feed_items.filter(item => item.source_id === replacement.source_id).map(item => item.item_id));
      service.delete(replacement.source_id, "delete_local_history");
      const snapshot = service.feed.snapshot(DEMO_PROJECT_ID);
      assert.equal(snapshot.feed_items.some((item) => item.source_id === replacement.source_id), false);
      assert.equal(snapshot.feed_items.some((item) => item.source_id === source.source_id), true, "retained history remains retained");
      assert.equal(snapshot.attention_entries.some((entry) => entry.subject_type === "feed_item" && disposableIds.has(entry.subject_id)), false);
      assert.equal(JSON.stringify(snapshot).includes("token"), false);
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Gmail source configuration accepts only incrementally enforceable range presets", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-gmail-scope-"));
  const databasePath = join(directory, "molis-work.sqlite");
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const sourceService = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID);
      const gmail = gmailSource(store.db);
      assert.equal(gmail.config.scope, "in:inbox is:unread");
      const configured = await sourceService.update(gmail.source_id, { scope: "is:starred" });
      assert.equal(configured.config.scope, "is:starred");
      const custom = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => ({
        ...createTestSourcePull(),
        vocabulary: { async presentation() { return { scope_options: [{ value: "all-mail", label: "All" }, { value: "work-mail", label: "Work" }] }; } },
      }));
      assert.equal((await custom.update(gmail.source_id, { scope: "work-mail" })).config.scope, "work-mail");
      await assert.rejects(custom.update(gmail.source_id, { scope: "is:starred" }), { code: "feed.source_invalid_configuration" });
      assert.equal((await custom.update(gmail.source_id, { scope: "" })).config.scope, "all-mail");
      await assert.rejects(
        () => sourceService.update(gmail.source_id, { scope: "from:someone@example.com" }),
        (error: unknown) => error instanceof ActionError
          && error.code === "feed.source_invalid_configuration",
      );
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Feed source Web API manages local sources and reads accounts from Connectors", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-source-api-"));
  const home = join(directory, "home");
  const controlToken = "molis-work-feed-source-api-control-token";
  const oldHome = process.env.MOLIS_WORK_HOME;
  const oldBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  const oldNodeEnv = process.env.NODE_ENV;
  process.env.MOLIS_WORK_HOME = home;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.NODE_ENV = "test";
  resetSecretStoreCache();
  // Feed runs in the Plugin Runtime of a project that has it (FI-7): the page and its routes are the project's, under its prefix.
  let databasePath!: string;
  const projectId = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const created = await catalog.createProject({ display_name: "来源", actor_id: "test" });
    if (!catalog.listProjectPlugins(created.project_id).includes(builtinPluginUuid("feed"))) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("feed"), actor_id: "test" });
    databasePath = catalog.getProject(created.project_id).database_path;
    const seeded = new LocalProjectDatabase(databasePath);
    try { gmailSource(seeded.db, created.project_id); } finally { seeded.close(); }
    return created.project_id;
  });
  await recordProjectEnabledConsentAtHome(home, projectId, ["feed", "inbox"].map(builtinPluginUuid));
  const prefix = `/projects/${encodeURIComponent(projectId)}`;
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    let mutation = 0;
    const mutate = async (pathname: string, method: string, body?: unknown) => {
      mutation += 1;
      return fetch(`${origin}${prefix}${pathname}`, {
        method,
        headers: {
          origin,
          "content-type": "application/json",
          "x-molis-work-control-token": controlToken,
          "x-molis-work-idempotency-key": `feed-source-api-${mutation}`,
        },
        body: body == null ? undefined : JSON.stringify(body),
      });
    };
    const homePage = await fetch(`${origin}${prefix}/`);
    assert.equal(homePage.status, 200);
    const shell = await homePage.text();
    assert.ok(shell.includes(`data-work-surface="${builtinPluginUuid("feed")}"`));
    const stage = () => fetch(`${origin}${prefix}/api/stage/${builtinPluginUuid("feed")}`);
    const page = await readFeedFrame(await stage(), prefix);
    assert.match(page, /data-feed-sources-dialog/);
    assert.match(page, /id="feed-source-dialog-title">添加来源/);
    assert.match(page, /<select class="mw-select" data-source-config-field="scope">[\s\S]*value="in:inbox is:unread" selected[\s\S]*value="is:starred"/);
    assert.match(await readFeedFrame(await stage(), prefix, renderSourceWorkbench), /首次和后续同步都按所选范围收信，不会导入整个邮箱的历史邮件。/);
    assert.match(page, /打开外部连接/);
    assert.match(page, /请先在「设置 › 外部连接」中授权 Gmail，创建来源后在来源设置中选择对应邮箱账号。/);
    // RAC-2667 (T-121): an account source's settings name the plugin, the slot and the record, never an account or an installation; the
    // page script reads and binds through the Host's record-slot path, and an account already chosen is changed by disconnecting first.
    assert.match(page, /data-plugin-record-slot="\{&quot;plugin_id&quot;:&quot;04e96c4f-993a-405f-8b01-d65d1b47ef51&quot;,&quot;slot_id&quot;:&quot;gmail&quot;,&quot;service_id&quot;:&quot;gmail&quot;,&quot;record_key&quot;:&quot;[^&]+&quot;\}"/);
    assert.doesNotMatch(page, /data-source-config-field="connection_id"/);
    assert.ok([...page.matchAll(/data-plugin-record-slot="([^"]*)"/g)].every(([, slot]) => !slot!.includes("install_id") && !slot!.includes("connection_id")));
    assert.match(page, /<form class="feed-account-source" data-feed-add-account="github">/);
    const cookie = homePage.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))!.split(";")[0]!;
    const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(shell)![1]!;
    const projection = await fetch(`${origin}${prefix}/plugins/${builtinPluginUuid("feed")}?frame=workbench`,
      { headers: { cookie, "x-molis-work-page-session": proof, accept: "application/json" } });
    assert.equal(projection.status, 200);
    const { page: { client: moduleUrl } } = await projection.json();
    assert.ok(moduleUrl.startsWith(`${prefix}/plugins/${builtinPluginUuid("feed")}/client.mjs?`));
    const client = await fetch(origin + moduleUrl, { headers: { origin: "null", "sec-fetch-dest": "script" } });
    assert.equal(client.status, 200);
    const script = await client.text();
    assert.ok(script.includes("connectionSlot") && script.includes("[data-plugin-record-slot-account]"), "the actual Feed owner reads and chooses through the Host's record-slot port");
    const bridge = await fetch(`${origin}/assets/molis-work-plugin-frame.js`);
    assert.equal(bridge.status, 200);
    assert.ok((await bridge.text()).includes("/api/host/plugin-page-slot"), "the trusted bridge binds through the current page's record-slot path");
    assert.ok(!script.includes('data-source-config-field="connection_id"'), "and no longer saves an account with the source");
    assert.doesNotMatch(page, /data-feed-connector-token/);
    assert.doesNotMatch(page, /不会迁移账号凭据/);

    const definition = listTestFeedSourceCatalog()[0]!;
    const registered = await mutate("/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources", "POST", { kind: "configured", integration_id: "custom-rss", preset_id: definition.id, values: {} });
    assert.equal(registered.status, 201, registered.ok ? undefined : await registered.text());
    const registeredBody = await registered.json() as { source: { source_id: string; sync_kind: string } };
    assert.equal(registeredBody.source.sync_kind, "public_source");

    const paused = await mutate(
      `/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/${encodeURIComponent(registeredBody.source.source_id)}/pause`,
      "POST",
      {},
    );
    assert.equal(paused.status, 200);
    assert.equal((await paused.json() as { source: { status: string } }).source.status, "paused");

    const configured = await mutate(
      `/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/${encodeURIComponent(registeredBody.source.source_id)}`,
      "PATCH",
      { name: "Internal RSS", description: "真实来源", scope: "product updates" },
    );
    assert.equal(configured.status, 200);
    assert.equal((await configured.json() as { source: { name: string } }).source.name, "Internal RSS");

    const scheduled = await mutate(
      `/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/${encodeURIComponent(registeredBody.source.source_id)}/schedule`,
      "PUT",
      { mode: "interval", enabled: true, interval_minutes: 30 },
    );
    assert.equal(scheduled.status, 200);
    const scheduledSource = (await scheduled.json() as { source: { enabled: boolean; status: string; schedule: { mode: string } } }).source;
    assert.equal(scheduledSource.schedule.mode, "interval");
    assert.equal(scheduledSource.enabled, false, "saving a schedule does not resume the paused source");
    assert.equal(scheduledSource.status, "paused");

    const feedPage = await readFeedFrame(await stage(), prefix);
    assert.match(feedPage, new RegExp(`data-feed-task="${registeredBody.source.source_id}"`));
    assert.match(feedPage, new RegExp(`data-feed-task-config="${registeredBody.source.source_id}"`));
    assert.match(feedPage, new RegExp(`data-source-runtime-action="resume" data-source-id="${registeredBody.source.source_id}"`));
    const realPage = await readFeedFrame(await stage(), prefix, renderSourceWorkbench);
    assert.match(realPage, new RegExp(`data-real-source-id="${registeredBody.source.source_id}"`));
    assert.match(realPage, /首次拉取后自动检测/);
    assert.match(realPage, /data-source-runtime-action="pause"/);
    // 91B-2: the details and the schedule save with one 「保存来源设置」, and the schedule is a frequency said in words.
    assert.match(realPage, new RegExp(`data-source-config-save data-source-id="${registeredBody.source.source_id}"`));
    assert.match(realPage, /<option value="30" selected>每 30 分钟<\/option>/);
    assert.match(realPage, new RegExp(`data-source-runtime-action="resume" data-source-id="${registeredBody.source.source_id}"`));

    const github = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: "github-test-token-12345" }));
    const feed = await (await fetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot`)).json() as {
      sources: Array<{ kind: string; status: string }>;
      connector_auth: { github: { bound: boolean } };
    };
    assert.equal(feed.connector_auth.github.bound, true);
    // Feed's declared stage returns the current instance vocabulary (S-97).
    const pageReply = await stage();
    assert.equal(pageReply.status, 200);
    assert.ok((await pageReply.json()).page.data.source_catalog.length > 0);
    assert.equal(feed.sources.some((source) => source.kind === "github"), false, "a connection alone adds no Feed source");
    assert.equal(JSON.stringify(feed).includes("github-test-token-12345"), false);

    withConnectorConnections(home, store => store.disconnect(github.connection_id));
    assert.equal((await (await fetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot`)).json() as { connector_auth: { github: { bound: boolean } } })
      .connector_auth.github.bound, false);

    // C-08: a delete that does not say whether the local history goes with it is refused at the route, and nothing is deleted.
    for (const body of [{}, { history_decision: "maybe" }]) {
      const refused = await mutate(`/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/${encodeURIComponent(registeredBody.source.source_id)}`, "DELETE", body);
      assert.equal(refused.status, 400, await refused.clone().text());
      assert.ok(((await (await fetch(`${origin}${prefix}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot`)).json()) as { sources: Array<{ source_id: string }> })
        .sources.some(source => source.source_id === registeredBody.source.source_id), "the refused delete left the source");
    }
    const deleted = await mutate(
      `/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/${encodeURIComponent(registeredBody.source.source_id)}`,
      "DELETE",
      { history_decision: "retain_history" },
    );
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json() as { history_decision: string }).history_decision, "retain_history");
    // RAC-2665: the page adds an account source empty, through Feed's own route; the same name is the same source, and no account is named.
    const added = await mutate("/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/accounts", "POST", { service: "github", name: "Work GitHub" });
    assert.equal(added.status, 201, await added.clone().text());
    assert.equal((await mutate("/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/accounts", "POST", { service: "github", name: "Work GitHub" })).status, 200, "the same name is the same source");
    assert.equal((await mutate("/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/sources/accounts", "POST", { service: "github", name: "Other", connection_id: github.connection_id })).status, 201,
      "the route passes on only the service and the name");

    // S-71 RAC-2666: the source's account is chosen on its record slot; a record bound to one account is not moved to another there (409,
    // the binding and the source's cursor as they were) until the person unbinds it.
    const record = { plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", slot_id: "github", service_id: "github", record_key: (await added.json() as { source: { source_id: string } }).source.source_id };
    const choose = (connection_id: string | null) => fetch(`${origin}/api/settings/connectors/plugin-slots/record?project=${encodeURIComponent(projectId)}`, {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": `feed-record-slot-${++mutation}` }, body: JSON.stringify({ ...record, connection_id }) });
    const sourceNow = () => { const board = new LocalProjectDatabase(databasePath); try { return createLocalFeedApplication(board.db).sources.get(projectId, record.record_key); } finally { board.close(); } };
    const [first, second] = withConnectorConnections(home, store => [store.createToken({ serviceId: "github", displayName: "GitHub one", token: "github-test-token-24680" }),
      store.createToken({ serviceId: "github", displayName: "GitHub two", token: "github-test-token-67890" })]);
    const chosen = await choose(first!.connection_id);
    assert.equal(chosen.status, 200, await chosen.clone().text());
    { const board = new LocalProjectDatabase(databasePath); try { const feedHere = createLocalFeedApplication(board.db); feedHere.sources.upsert({ ...feedHere.sources.get(projectId, record.record_key), cursor: { after: "kept" } }); } finally { board.close(); } }
    const moved = await choose(second!.connection_id);
    assert.equal(moved.status, 409, await moved.clone().text());
    const boundTo = async () => (await (await fetch(`${origin}/api/settings/connectors/plugin-slots/record?${new URLSearchParams({ project: projectId, plugin_id: record.plugin_id, slot_id: record.slot_id, record_key: record.record_key })}`,
      { headers: { origin, "x-molis-work-control-token": controlToken } })).json() as { connection: { connection_id: string } | null }).connection?.connection_id ?? null;
    assert.equal(await boundTo(), first!.connection_id);
    assert.deepEqual(sourceNow().cursor, { after: "kept" });
    assert.equal((await choose(first!.connection_id)).status, 200, "the same account again is no change");
    assert.equal((await choose(null)).status, 200);
    assert.equal((await choose(second!.connection_id)).status, 200);
    assert.equal(await boundTo(), second!.connection_id);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    resetSecretStoreCache();
    if (oldHome == null) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = oldHome;
    if (oldBackend == null) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = oldBackend;
    if (oldNodeEnv == null) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldNodeEnv;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("D0117 source history removes signals, revisions and events atomically and retains other sources", async () => {
  const directory = mkdtempSync(join(tmpdir(), "feed-signal-history-")), file = join(directory, "project.db");
  seedDemoBoard(file); const store = new LocalProjectDatabase(file);
  try {
    const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID);
    const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
    const other = (await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/retained-signals.xml" } })).source;
    const signals = new SignalsModule(fromProjectConnection(store.db));
    const draft = { project_id: DEMO_PROJECT_ID, source_id: source.source_id, provider_dedupe_id: "history", kind: "update", occurred_at: "2026-11-08T00:00:00.000Z", observed_at: "2026-11-08T00:00:00.000Z", payload: { title: "first" }, raw_event_id: "raw-history", adapter: { plugin_id: "5079f23d-b962-4eb2-bc95-a97949994d1c" }, provenance: {} };
    const first = signals.commands.submitDraft(draft).signal;
    signals.commands.submitDraft({ ...draft, payload: { title: "second" } });
    const kept = signals.commands.submitDraft({ ...draft, source_id: other.source_id }).signal;
    store.db.exec("CREATE TEMP TRIGGER fail_signal_delete BEFORE DELETE ON signal_events BEGIN SELECT RAISE(ABORT, 'signal cleanup refused'); END");
    assert.throws(() => service.delete(source.source_id, "delete_local_history"), /signal cleanup refused/);
    assert.equal(signals.query.get(DEMO_PROJECT_ID, first.signal_id).revision, 2, "failed history deletion restores all signal payloads");
    assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).sources.some(row => row.source_id === source.source_id), true);
    store.db.exec("DROP TRIGGER fail_signal_delete");
    service.delete(source.source_id, "delete_local_history");
    assert.deepEqual(signals.query.list(DEMO_PROJECT_ID, source.source_id), []);
    assert.deepEqual(signals.events.list(DEMO_PROJECT_ID, source.source_id), []);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM signal_revisions WHERE signal_id = ?").get(first.signal_id) as { n: number }).n, 0);
    service.delete(other.source_id, "retain_history");
    assert.equal(signals.query.get(DEMO_PROJECT_ID, kept.signal_id).source_id, other.source_id);
    assert.equal(signals.events.list(DEMO_PROJECT_ID, other.source_id).length, 1);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("RSS entries past one pull's limit are read by later pulls, and no validator of a partial read answers 304 over them", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-rss-catch-up-"));
  const databasePath = join(directory, "molis-work.sqlite");
  const oldHome = process.env.MOLIS_WORK_HOME;
  const oldBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_HOME = join(directory, "home");
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  resetSecretStoreCache();
  try {
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      let published = 30;
      const validators: (string | null)[] = [];
      // The newest entry first, one validator per state of the feed.
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => createTestSourcePull({ async fetch(_input, init) {
        const etag = `"${published}"`, asked = new Headers(init?.headers).get("if-none-match");
        validators.push(asked);
        if (asked === etag) return new Response(null, { status: 304, headers: { etag } });
        const entries = Array.from({ length: published }, (_, index) => `<item><guid>https://example.com/p/${published - index}</guid>
          <title>Entry ${published - index}</title><link>https://example.com/p/${published - index}</link><description>Summary.</description></item>`).join("");
        return new Response(`<?xml version="1.0"?><rss version="2.0"><channel><title>Busy</title>${entries}</channel></rss>`,
          { status: 200, headers: { "content-type": "application/rss+xml", etag } });
      } }));
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      let pulls = 0;
      const pull = () => service.sync(source.source_id, { idempotencyKey: `rss-catch-up-${++pulls}` });
      const titles = () => service.feed.snapshot(DEMO_PROJECT_ID, { limit: 200, offset: 0 }).feed_items
        .filter(item => item.source_id === source.source_id).map(item => Number(item.title.slice("Entry ".length))).sort((a, b) => a - b);
      const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

      // A new subscription starts with the newest twenty; what was older is not owed.
      assert.equal((await pull()).created, 20);
      assert.equal((await pull()).run.empty, true);
      assert.deepEqual(titles(), range(11, 30));

      // Forty-five more arrive at once, and five after the first pull of them.
      published = 75;
      const first = await pull();
      assert.deepEqual([first.created, first.run.outcome], [20, "partial"]);
      published = 80;
      assert.equal((await pull()).created, 20);
      const last = await pull();
      assert.deepEqual([last.created, last.run.outcome], [10, "completed"]);
      assert.deepEqual(titles(), range(11, 80));
      assert.equal((await pull()).run.empty, true);
      assert.deepEqual(validators, [null, '"30"', '"30"', null, null, '"80"']);
    } finally {
      store.close();
    }
  } finally {
    resetSecretStoreCache();
    if (oldHome === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = oldHome;
    if (oldBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = oldBackend;
    rmSync(directory, { recursive: true, force: true });
  }
});

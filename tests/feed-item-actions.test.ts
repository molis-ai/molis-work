import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase, seedDemoBoard, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { feedItemActions, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { pageText } from "./fixtures/page-text.js";
import { FEED_API, feedTestRoutes } from "./fixtures/feed-http.js";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { inboxActions } from "@molis-ai/molis-work-plugin-inbox";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { HOME_ACTION_PERMISSIONS } from "../apps/local-host/dist/home-actions.js";
import { homeOfferActions, type HomeActionOffers } from "../apps/local-host/dist/home-actions.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";

const PROJECT = "project-feed-items";

test("Feed item commands are directory actions: Home prepares and runs them, the last action wins, and the old route forwards", { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "feed-item-actions-"));
  const dbPath = join(home, "project.db");
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  seedDemoBoard(dbPath, PROJECT);
  const seed = new LocalProjectDatabase(dbPath);
  const source = (await createLocalFeedSourceService(seed.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  const feedApp = createLocalFeedApplication(seed.db);
  const ingest = (externalId: string, title: string) => feedApp.ingestItem({ source, externalId, title, summary: title, body: title + " 的正文", occurredAt: new Date().toISOString(), attention: false }).item;
  const first = ingest("one", "客户反馈导出失败"), second = ingest("two", "周报已生成"), third = ingest("three", "需要跟进的合同");
  seed.close();
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...HOME_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions, "context-ledger:write"] };
  const client = host.actionClient(reference);
  const actions = bindActionClient(client, () => caller);
  installHostUiText();
  const owner = pluginPackageText(feedManifest);
  assert.ok(owner);
  const localized = <T>(run: () => T, locale: "en" | "zh" | "ja" = "en") => runWithLocale(locale, () => runWithRegisteredText(owner, run));
  const prepare = (itemId: string, context = caller, locale: "en" | "zh" | "ja" = "en") =>
    localized(() => client.invoke(context, homeOfferActions.offers, { subject: { kind: "feed_item", id: itemId }, request_id: "req-" + itemId }) as Promise<HomeActionOffers>, locale);
  const run = (itemId: string, offer: HomeActionOffers["offers"][number]) => {
    const { availability: _availability, ...selected } = offer;
    return localized(() => actions.invoke(homeOfferActions.execute, { subject: { kind: "feed_item", id: itemId }, request_id: "req-" + itemId, offer: selected }));
  };
  try {
    // Goals confirms the promoted input through the ledger; a caller missing that permission cannot start a partial promotion.
    const withoutLedger = { ...caller, permissions: caller.permissions.filter(permission => permission !== "context-ledger:write") };
    assert.ok(!(await prepare(third.item_id, withoutLedger)).offers.some(offer => offer.offer_id === "feed.promote"));
    // Feed links the item to its Goal through the platform's ledger, so promotion declares `context-ledger:write` itself: the directory
    // does not list it to a caller without that permission, and a direct call is refused below.
    const declared = (await client.discover(caller)).find(view => view.capability_id === feedItemActions.promote.capability_id)!;
    assert.deepEqual(declared.action.permissions.filter(permission => !withoutLedger.permissions.includes(permission)), ["context-ledger:write"]);
    assert.equal((await client.discover(withoutLedger)).find(view => view.capability_id === feedItemActions.promote.capability_id), undefined);
    const promotionState = () => host.withProject(reference, runtime => {
      const goalsDb = goalApplicationOf(runtime).goalsStore.db;
      return {
        goals: goalsDb.prepare("SELECT count(*) AS n FROM goals").get(),
        events: goalsDb.prepare("SELECT count(*) AS n FROM events WHERE object_type LIKE '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:%'").get(),
        receipts: goalsDb.prepare("SELECT count(*) AS n FROM idempotency_records WHERE operation LIKE '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:%'").get(),
        item: createLocalFeedApplication(runtime.store.db).getFeedItem(PROJECT, third.item_id),
      };
    });
    const beforeRefusal = await promotionState();
    await assert.rejects(client.invoke(withoutLedger, feedItemActions.promote, { item_id: third.item_id }), { code: "actions.forbidden" });
    assert.deepEqual(await promotionState(), beforeRefusal);

    // The offers come from Feed's own declaration, named for what they do; on this machine the last action wins, so no offer carries a revision.
    const offered = await prepare(first.item_id);
    for (const locale of ["en", "zh", "ja"] as const) {
      const words = pageText(locale, "feed");
      const result = locale === "en" ? offered : await prepare(first.item_id, caller, locale);
      assert.deepEqual(result.offers.map(offer => [offer.offer_id, offer.title]), [
        ["feed.inbox", words("feed.item.offer.inbox")], ["feed.save", words("feed.item.offer.save")],
        ["feed.promote", words("feed.item.offer.promote")], ["feed.archive", words("feed.item.offer.archive")],
      ]);
    }
    assert.ok(offered.offers.every(offer => offer.availability.available && offer.recommendation_key), JSON.stringify(offered));
    assert.ok(offered.offers.every(offer => (offer.input as { item_id: string }).item_id === first.item_id && !("expected_revision" in (offer.input as object))));

    const saved = await run(first.item_id, offered.offers.find(offer => offer.offer_id === "feed.save")!) as { title: string; result: { item: { disposition: string } } };
    assert.equal(saved.title, pageText("en", "feed")("feed.item.offer.save"));
    assert.equal(saved.result.item.disposition, "saved");
    const after = await prepare(first.item_id);
    assert.deepEqual(after.offers.map(offer => [offer.offer_id, offer.title]), offered.offers.filter(offer => offer.offer_id !== "feed.save").map(offer => [offer.offer_id, offer.title]));

    // An offer the item no longer has is not replayed.
    await assert.rejects(run(first.item_id, offered.offers.find(offer => offer.offer_id === "feed.save")!), { code: "actions.offer_changed" });

    await run(first.item_id, after.offers.find(offer => offer.offer_id === "feed.inbox")!);
    const { items: entries } = await actions.invoke(inboxActions.list, {});
    assert.ok(entries.some(entry => entry.subject_type === "feed_item" && entry.subject_id === first.item_id && entry.status === "open"));
    assert.ok(!(await prepare(first.item_id)).offers.some(offer => offer.offer_id === "feed.inbox"));

    const promoted = await run(second.item_id, (await prepare(second.item_id)).offers.find(offer => offer.offer_id === "feed.promote")!) as { result: { goal_id: string; created: boolean; item: { linked_goal_id: string | null } } };
    assert.equal(promoted.result.created, true);
    assert.equal(promoted.result.item.linked_goal_id, promoted.result.goal_id);
    assert.ok(!(await prepare(second.item_id)).offers.some(offer => offer.offer_id === "feed.promote"));

    // Without Feed write permission the same offers are listed but cannot run.
    const reader = { ...caller, permissions: caller.permissions.filter(permission => permission !== "feed:write") };
    assert.ok((await prepare(third.item_id, reader)).offers.every(offer => !offer.availability.available));

    // The page's route (Feed's Manifest, under the plugin prefix) translates its URL into the same action and keeps its answers.
    const table = feedTestRoutes(actions);
    const archived = await table.handle({ method: "POST", pathname: `${FEED_API}/items/${third.item_id}/archive`, query: new URLSearchParams(), body: {} });
    assert.equal(archived?.status, 200);
    assert.equal((archived?.body as { item: { disposition: string } }).item.disposition, "archived");
    assert.deepEqual((await prepare(third.item_id)).offers.map(offer => [offer.offer_id, offer.title]),
      [["feed.restore", pageText("en", "feed")("feed.item.offer.restore")]]);
    // An ignored item comes back through restore; saving it directly is refused as a transition, whatever revision the page last read.
    const ignored = await table.handle({ method: "POST", pathname: `${FEED_API}/items/${third.item_id}/save`, query: new URLSearchParams(), body: { expected_revision: third.revision } }).catch(actionErrorResponse);
    assert.deepEqual([ignored?.status, (ignored?.body as { code: string }).code], [400, "feed.invalid_transition"]);
    const missing = await table.handle({ method: "POST", pathname: `${FEED_API}/items/nope/save`, query: new URLSearchParams(), body: {} }).catch(actionErrorResponse);
    assert.deepEqual([missing?.status, (missing?.body as { code: string }).code], [404, "feed.item_not_found"]);
    const undeclared = await table.handle({ method: "POST", pathname: `${FEED_API}/items/${third.item_id}/explode`, query: new URLSearchParams(), body: {} }).catch(actionErrorResponse);
    assert.deepEqual([undeclared?.status, (undeclared?.body as { code: string }).code], [400, "feed.request_invalid"], "an item action the route does not declare is refused, not run as an archive");
    const goal = await table.handle({ method: "POST", pathname: `${FEED_API}/items/${first.item_id}/promote`, query: new URLSearchParams(),
      body: {} });
    // The route answers the action's own result; where the page goes next (the Goal's address under its route prefix) is the page's to build.
    const body = goal?.body as { goal_id: string; created: boolean };
    assert.equal(typeof body.goal_id, "string");
    assert.equal(body.created, true);
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("Feed keeps creation and update times separate from arrival, including after retry and reopen", async t => {
  const home = mkdtempSync(join(tmpdir(), "feed-source-times-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dbPath = join(home, "project.db");
  seedDemoBoard(dbPath, PROJECT);
  const database = new LocalProjectDatabase(dbPath);
  const source = (await createLocalFeedSourceService(database.db, PROJECT).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
  const created = "2018-01-01T00:00:00.000Z", updated = "2018-02-01T00:00:00.000Z";
  const ids: string[] = [];
  try {
    const feed = createLocalFeedApplication(database.db);
    const write = (externalId: string, known: boolean) => feed.ingestItem({ source, externalId, title: externalId, summary: "", refresh: true,
      occurredAt: known ? updated : null, sourceCreatedAt: known ? created : null, sourceUpdatedAt: known ? updated : null, attention: false }).item;
    ids.push(write("old", true).item_id, write("unknown", false).item_id);
    assert.equal(write("old", false).item_id, ids[0]);
  } finally { database.close(); }
  const again = new LocalProjectDatabase(dbPath);
  try {
    const feed = createLocalFeedApplication(again.db);
    const values = ids.map(id => feed.getFeedItem(PROJECT, id));
    assert.deepEqual(values.map(item => [item.source_created_at, item.source_updated_at]), [[created, updated], [null, null]]);
    assert.ok(values.every(item => item.imported_at > updated));
  } finally { again.close(); }
});

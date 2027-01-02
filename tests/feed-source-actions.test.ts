import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { FEED_ACTION_PERMISSIONS, FeedSourceService, feedSourceActions as s, sourceBefore } from "@molis-ai/molis-work-plugin-feed";
import { FEED_API, feedTestRoutes } from "./fixtures/feed-http.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import type { PluginConnectorSourceClient } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";

const PROJECT = "project-feed-sources";

test("Feed sources are managed through registered actions; the Feed page route forwards and keeps its answers", { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "feed-source-actions-"));
  const dbPath = join(home, "project.db");
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  seedDemoBoard(dbPath, PROJECT);
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: FEED_ACTION_PERMISSIONS };
  const client = host.actionClient(reference);
  const actions = bindActionClient(client, () => caller);
  try {
    const first = await actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" }, name: "研究库" });
    assert.equal(first.registered, true);
    const again = await actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } });
    assert.equal(again.registered, false);
    assert.equal(again.source.source_id, first.source.source_id);
    await assert.rejects(actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library" } }), { code: "host.source.configuration" });
    const id = first.source.source_id;

    assert.equal((await actions.invoke(s.update, { source_id: id, name: "改名后的研究库" })).source.name, "改名后的研究库");
    // What the person typed is kept as typed (decision 91): a long name, description and scope whole, a GitHub address beside the `owner/name`
    // parsed from it, and a web query with its own blanks.
    const longName = "名".repeat(3000) + "😀".repeat(20) + "\n第二行", longText = "说明  " + "尾".repeat(10_000) + "\n😀";
    const renamed = (await actions.invoke(s.update, { source_id: id, name: `  ${longName}  `, description: longText, scope: longText })).source as unknown as { name: string; description: string; config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.ok(renamed.name === longName && renamed.description === longText && renamed.config.scope === longText, "name, description and scope are stored whole");
    const typedAddress = "https://github.com/molis-ai/research-notes/";
    const addressed = (await actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: typedAddress, research_source: "notes" } })).source as unknown as { config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.deepEqual([addressed.config.input.repository, addressed.config.values.repository], [typedAddress, "molis-ai/research-notes"]);
    const query = "AI   agent\n news 😀 ".repeat(40) + "最后";
    const queried = (await actions.invoke(s.register, { kind: "web_query", query: `  ${query}  ` })).source as unknown as { name: string; config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.deepEqual([queried.config.query, queried.name], [query, `Web query: ${query}`]);
    // Why an address is refused is the source's to say: its own words reach the reader in each language, through Feed's process and its own.
    for (const [url, key] of [
      ["http://example.com/feed.xml", "rss.error.address-invalid"], ["https://name:word@example.com/feed.xml", "rss.error.address-invalid"],
      ["https://www.youtube.com/@channel", "rss.error.use-channel"],
    ] as const) {
      const refused: unknown = await actions.invoke(s.register, { kind: "address", url }).then(() => assert.fail("the address is refused"), error => error);
      assert.equal(actionErrorResponse(refused).body.code, "host.source.configuration");
      for (const locale of ["zh", "en", "ja"]) {
        const words = JSON.parse(readFileSync(new URL(`../plugins/official-integrations/catalog/providers/rss/locales/${locale}.json`, import.meta.url), "utf8")) as { messages: Record<string, string> };
        assert.equal(localizeActionErrorResponse(refused, locale).body.error, words.messages[key], `${url} in ${locale}`);
      }
    }
    const typedFeed = "https://EXAMPLE.com/typed-feed.xml";
    const custom = (await actions.invoke(s.register, { kind: "configured", integration_id: "custom-rss", values: { feed_url: `  ${typedFeed}  ` } })).source as unknown as { source_id: string; config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.equal(custom.config.input.feed_url, typedFeed, "the address is kept as typed");
    assert.ok(typeof custom.config.values.feed_url === "string" && custom.config.values.feed_url, "beside the normalized address the pull uses");
    const retyped = (await actions.invoke(s.update, { source_id: custom.source_id, values: { feed_url: " https://EXAMPLE.com/retyped-feed.xml " } })).source as unknown as { config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.equal(retyped.config.input.feed_url, "https://EXAMPLE.com/retyped-feed.xml");
    const scheduled = (await actions.invoke(s.schedule, { source_id: id, mode: "interval", enabled: true, interval_minutes: 1 })).source.schedule;
    assert.equal(scheduled.mode, "interval");
    assert.equal(scheduled.interval_minutes, 1);
    await assert.rejects(actions.invoke(s.schedule, { source_id: id, mode: "interval" } as never), { code: "actions.input_invalid" });
    // P1-05 ②: huge interval_minutes (e.g. 1e12) is rejected cleanly by the L5/R8 JS Date upper bound (never uncaught 500 RangeError or poisoned persistence).
    await assert.rejects(actions.invoke(s.schedule, { source_id: id, mode: "interval", enabled: true, interval_minutes: 1e12 }), { code: "actions.input_invalid" });
    await assert.rejects(actions.invoke(s.schedule, { source_id: id, mode: "interval", enabled: false, interval_minutes: 52_560_001 }), { code: "actions.input_invalid" });
    const paused = (await actions.invoke(s.enabled, { source_id: id, enabled: false })).source;
    assert.deepEqual(paused.schedule, scheduled, "the refused values were never persisted: the last accepted schedule stands");
    assert.equal(paused.enabled, false);
    await assert.rejects(actions.invoke(s.disconnect, { source_id: id }), { code: "feed.source_invalid_state" });

    // Removing an account's credentials stays with the person at this computer; other management is open to granted clients.
    const external = (await client.discover({ ...caller, actor_id: "client-x", audience: "mcp" })).filter(row => row.capability_id.startsWith("feed.sources."));
    assert.ok(!external.some(row => row.capability_id === s.disconnect.capability_id));
    assert.ok(external.some(row => row.capability_id === s.register.capability_id));

    const table = feedTestRoutes(actions);
    const call = (method: "POST" | "PATCH" | "PUT" | "DELETE", pathname: string, body: Record<string, unknown>) =>
      table.handle({ method, pathname, query: new URLSearchParams(), body }).catch(actionErrorResponse);
    for (const body of [
      { kind: "web_query" },
      { kind: "web_query", query: "notes", values: {} },
      { kind: "configured", values: {} },
      { kind: "configured", integration_id: "research-library" },
    ]) {
      const invalid = await call("POST", `${FEED_API}/sources`, body);
      assert.deepEqual([invalid?.status, (invalid?.body as { code: string }).code], [400, "actions.input_invalid"]);
    }
    const created = await call("POST", `${FEED_API}/sources`, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/feed.xml" }, name: "示例", ignored: "extra field" });
    assert.equal(created?.status, 201);
    const createdId = (created?.body as { source: { source_id: string } }).source.source_id;
    assert.equal((await call("POST", `${FEED_API}/sources`, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/feed.xml" } }))?.status, 200);
    assert.equal((await call("POST", `${FEED_API}/sources`, { kind: "configured", integration_id: "custom-rss", values: {} }))?.status, 400);
    assert.equal((await call("PUT", `${FEED_API}/sources/${id}/schedule`, { mode: "manual" }))?.status, 200);
    assert.deepEqual((await actions.invoke(s.enabled, { source_id: id, enabled: false })).source.schedule, { mode: "manual" });
    const badSchedule = await call("PUT", `${FEED_API}/sources/${createdId}/schedule`, { mode: "interval" });
    assert.deepEqual([badSchedule?.status, (badSchedule?.body as { code: string }).code], [400, "actions.input_invalid"], "an interval needs its minutes");
    assert.equal((await call("POST", `${FEED_API}/sources/${createdId}/pause`, {}))?.status, 200);
    const unknownAction = await call("POST", `${FEED_API}/sources/${createdId}/explode`, {});
    assert.deepEqual([unknownAction?.status, (unknownAction?.body as { code: string }).code], [400, "feed.request_invalid"], "a source action the route does not declare is refused, not run as a sync");
    const undecided = await call("DELETE", `${FEED_API}/sources/${createdId}`, {});
    assert.deepEqual([undecided?.status, (undecided?.body as { code: string }).code], [400, "feed.request_invalid"], "a delete must say what happens to local history");
    const deleted = await call("DELETE", `${FEED_API}/sources/${createdId}`, { history_decision: "retain_history" });
    assert.equal(deleted?.status, 200);
    assert.equal((deleted?.body as { history_decision: string }).history_decision, "retain_history");
    const absent = await call("PATCH", `${FEED_API}/sources/missing`, { name: "x" });
    assert.deepEqual([absent?.status, (absent?.body as { code: string }).code], [404, "feed.source_not_found"]);
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("P1-61: FeedSourceService.update merges submitted fields with LWW when background sync refreshes updated_at during configure()", async () => {
  const home = mkdtempSync(join(tmpdir(), "feed-source-lww-"));
  const dbPath = join(home, "project.db");
  seedDemoBoard(dbPath, DEMO_PROJECT_ID);
  const store = new LocalProjectDatabase(dbPath);
  const feed = createLocalFeedApplication(store.db);
  const syncedAt = "2026-12-19T12:00:00.000Z";
  let simulateConcurrentSync = false;
  const connector: PluginConnectorSourceClient = {
    catalog: async () => [{
      integration_id: "custom-rss",
      service_id: "rss",
      plugin_id: "rss-plugin",
      title: "RSS",
      category: "content",
      label_ref: { owner: "rss-plugin", key: "title" },
      setup: {
        fields: [{ key: "feed_url", label: "Feed URL", editable: true }],
        target: { url_field: "feed_url" },
      },
    }] as unknown as Awaited<ReturnType<PluginConnectorSourceClient["catalog"]>>,
    accounts: async () => ({}),
    configure: (async (input: { values: Record<string, string | undefined> }) => {
      if (simulateConcurrentSync) {
        const latest = feed.sources.get(DEMO_PROJECT_ID, first.source.source_id);
        feed.sources.upsert({
          ...latest,
          description: "Background description",
          last_sync_at: syncedAt,
          last_outcome: "completed",
          updated_at: "2099-01-01T00:00:00.000Z",
        });
      }
      return { values: { feed_url: input.values.feed_url!.toLowerCase() } };
    }) as never,
    pull: async () => { throw new Error("unused"); },
    verifyDelivery: async () => { throw new Error("unused"); },
    open: async () => { throw new Error("unused"); },
    adapt: async () => { throw new Error("unused"); },
  };
  const service = new FeedSourceService({
    feed,
    sourcePull: { connector },
    transaction: operation => operation(),
    appendEvent: () => {},
  }, DEMO_PROJECT_ID);
  let first!: Awaited<ReturnType<FeedSourceService["register"]>>;
  try {
    first = await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/a.xml" }, name: "My Blog" });
    const second = await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/b.xml" }, name: "Other Blog" });

    simulateConcurrentSync = true;
    const updated = await service.update(first.source.source_id, { name: "Renamed Blog", values: { feed_url: "https://example.com/c.xml" } });
    assert.equal(updated.name, "Renamed Blog");
    assert.equal((updated.config.input as Record<string, string>).feed_url, "https://example.com/c.xml");
    assert.equal(updated.description, "Background description");
    // That pull read the old address: the new one has not been pulled, as after adding a source.
    assert.deepEqual([updated.last_sync_at, updated.last_outcome], [null, null]);

    simulateConcurrentSync = false;
    feed.sources.upsert({ ...updated, status: "error", last_error_code: "connector.rate_limited", last_sync_at: syncedAt, last_outcome: "failed" });
    const sameAddress = await service.update(first.source.source_id, { name: "Same feed", values: { feed_url: "https://EXAMPLE.com/c.xml" } });
    assert.equal(sameAddress.name, "Same feed");
    assert.deepEqual([sameAddress.status, sameAddress.last_error_code, sameAddress.last_sync_at, sameAddress.last_outcome],
      ["error", "connector.rate_limited", syncedAt, "failed"], "renaming cannot turn a failed pull into a recovery");
    await assert.rejects(
      service.update(first.source.source_id, { values: { feed_url: "https://example.com/b.xml" } }),
      { code: "feed.source_idempotency_conflict", text_key: "feed.error.source-exists" },
    );
    assert.equal(feed.sources.get(DEMO_PROJECT_ID, second.source.source_id).name, "Other Blog");
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a source added again carries on with a kept history, and is a new one after its history was deleted", async t => {
  const home = mkdtempSync(join(tmpdir(), "feed-source-again-")), dbPath = join(home, "project.db");
  seedDemoBoard(dbPath, DEMO_PROJECT_ID);
  const store = new LocalProjectDatabase(dbPath);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const feed = createLocalFeedApplication(store.db), events: string[] = [];
  const service = new FeedSourceService({ feed, transaction: operation => operation(), appendEvent: (_project, id, type) => { events.push(`${id}:${type}`); } }, DEMO_PROJECT_ID);
  const mail = { service: "gmail", integration_id: "gmail", name: "Work mail" };
  for (const add of [() => service.register({ kind: "web_query", query: "agent news" }), () => service.addAccount(mail)]) {
    const { source } = await add();
    const rule = feed.outRules.create(DEMO_PROJECT_ID, { name: "Invoices", match: { source_id: source.source_id, contains: "invoice" } });
    const other = feed.outRules.create(DEMO_PROJECT_ID, { name: "Anywhere", match: { contains: "invoice" } });

    service.delete(source.source_id, "retain_history");
    assert.deepEqual([(await add()).source.source_id, (await add()).registered], [source.source_id, false], "a kept history goes on under the same source");

    service.delete(source.source_id, "delete_local_history");
    const again = await add();
    assert.equal(again.registered, true);
    assert.notEqual(again.source.source_id, source.source_id, "the deleted messages' ids are refused everywhere, so nothing is made under them again");
    assert.deepEqual(feed.sources.list(DEMO_PROJECT_ID).filter(row => row.name === source.name).map(row => row.source_id), [again.source.source_id], "and it is listed once");
    assert.deepEqual(feed.outRules.get(DEMO_PROJECT_ID, rule.rule_id).match, { source_id: again.source.source_id, contains: "invoice" }, "the person's rule goes on with it");
    assert.equal(feed.outRules.get(DEMO_PROJECT_ID, other.rule_id).revision, other.revision);
    assert.deepEqual([(await add()).source.source_id, (await add()).registered], [again.source.source_id, false]);
    assert.equal(events.at(-1), `${again.source.source_id}:feed_source.registered`);
  }
});

test("adding a source and changing it are undone while nothing came of them; a pull or a rule since keeps the source", async t => {
  const home = mkdtempSync(join(tmpdir(), "feed-source-undo-")), dbPath = join(home, "project.db");
  seedDemoBoard(dbPath, DEMO_PROJECT_ID);
  const store = new LocalProjectDatabase(dbPath);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const feed = createLocalFeedApplication(store.db);
  let clock = Date.now();
  const service = new FeedSourceService({ feed, transaction: operation => operation(), appendEvent: () => {} }, DEMO_PROJECT_ID, () => new Date(clock += 1000));
  const add = () => service.addAccount({ service: "gmail", integration_id: "gmail", name: "Work mail" });
  const get = (id: string) => feed.sources.get(DEMO_PROJECT_ID, id), listed = (id: string) => feed.sources.list(DEMO_PROJECT_ID).some(row => row.source_id === id);
  const first = await add(), id = first.source.source_id;
  assert.equal((await add()).made, undefined, "a source already here was not made by this call");
  await service.discard(id, first.made!);
  assert.equal(listed(id), false);
  const added = await add();
  const before = sourceBefore(get(id)), planned = service.configureSchedule(id, { mode: "interval", enabled: true, interval_minutes: 30 });
  await assert.rejects(service.discard(id, added.made!), { code: "feed.revision_conflict" });
  const undone = await service.restore(id, planned.updated_at, before);
  assert.deepEqual([undone.schedule, undone.name], [{ mode: "manual" }, "Work mail"]);
  await assert.rejects(service.restore(id, planned.updated_at, before), { code: "feed.revision_conflict" });

  let was: ReturnType<typeof sourceBefore> | undefined;
  const renamed = await service.update(id, { name: "Private mail" }, value => { was = value; });
  assert.equal((await service.restore(id, renamed.updated_at, was!)).name, "Work mail");

  service.delete(id, "delete_local_history");
  const again = await add();
  feed.outRules.create(DEMO_PROJECT_ID, { name: "Invoices", match: { source_id: again.source.source_id } });
  feed.outRules.saveUpdate({ ...feed.outRules.list(DEMO_PROJECT_ID)[0]!, updated_at: new Date(clock + 60_000).toISOString() });
  await assert.rejects(service.discard(again.source.source_id, again.made!), { code: "feed.revision_conflict" });
  assert.equal(listed(again.source.source_id), true);
});

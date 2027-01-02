import { startService } from "./fixtures/integration-plugins.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { scriptRssNetwork } from "./fixtures/source-network.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { FEED_PLUGIN_ID, createFeedRouteHandlers, createFeedSourceHandlers, feedManifest, feedQueryActions, feedSourceActions, type FeedRouteHandlerPorts } from "@molis-ai/molis-work-plugin-feed";
import { SignalsModule } from "@molis-ai/molis-work-plugin-feed/store";
import { FEED_ACTION_PERMISSIONS } from "./fixtures/feed-permissions.js";
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { DEMO_PROJECT_ID, seedDemoBoard, LocalProjectDatabase, partitionPluginScope, runningPartitionPlatformServices, startWebProjectSchedulers } from "@molis-ai/molis-work-app-local-host/testing";
import { sourceContentReplicationDefinition } from '@molis-ai/molis-work-plugin-feed/store';
import { LocalSqliteStorage } from '@molis-ai/molis-work-storage';
import { replicaTransaction } from '@molis-ai/molis-work-sync-journal';
import { createProjectReplicaSection } from '@molis-ai/molis-work-module-sync-replication';
import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, recordInstallConsent } from "@molis-ai/molis-work-app-local-host/testing";
import { authorizeMcpActions } from "../apps/local-host/dist/mcp-action-client.js";
import { IntegrationRegistry, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { serveTestHost } from "./fixtures/test-home.js";
import { bindLocalFeedSourceAccount, createLocalFeedSourceService, createLocalFeedApplication, createLocalFeedConnectorSync, feedDatabaseOf, seedLocalFeedSourceAccount } from "./fixtures/feed-library.js";
import { withIntegrationHome } from "./fixtures/integration-home.js";

const caller: ActionCallContext = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: DEMO_PROJECT_ID, permissions: [...FEED_ACTION_PERMISSIONS] };
/** The same call as Feed makes when the platform wakes it: only Feed itself pulls a source on its plan. */
const asFeed = (context: ActionCallContext): ActionCallContext => ({ ...context, audience: "plugin", principal: { kind: "plugin", plugin_uuid: FEED_PLUGIN_ID } });
const code = (expected: string) => (error: unknown) => !!error && typeof error === "object" && "code" in error && error.code === expected;
const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Product Signals</title><link>https://example.com/</link>
<item><guid>https://example.com/posts/one</guid><title>One useful update</title><link>https://example.com/posts/one</link>
<description>Evidence-rich summary.</description><pubDate>Sat, 30 Aug 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
const enteredOrFailure = (entered: Promise<void>, pending: Promise<unknown>) => Promise.race([
  entered, pending.then(() => { throw new Error("Sync returned before the external response gate"); }),
]);

/**
 * The person turned Feed on in the demo project, as the project's plugin switch records it (batch 113 P3): its pulls send out, so they pass
 * only on the stored allow that switch writes. A Host with no catalog has no switch to press; this is that press.
 */
async function feedTurnedOn(host: MolisWorkLocalHost) {
  const service = host.permissions?.service;
  assert.ok(service, "the Host has its permission service");
  await recordInstallConsent(service, feedManifest, DEMO_PROJECT_ID, { principal: { kind: "human", entry: "workbench" }, project_id: DEMO_PROJECT_ID });
}

/** The Home's due timer, once Feed has registered its wakeup entry on `services.due` (113-4). */
async function feedDue(home: string, host: MolisWorkLocalHost, reference: ReturnType<typeof molisWorkHostProjectReference>) {
  await host.actionClient(reference).discover(caller);
  const services = runningPartitionPlatformServices(home);
  assert.ok(services, "the Host runs PartitionPlatformServices for this Home");
  const hasEntry = () => services.due.entries({ partition_id: DEMO_PROJECT_ID }).items.some(entry => entry.plugin_id === FEED_PLUGIN_ID && entry.entry_key.startsWith("source:"));
  for (let waited = 0; !hasEntry() && waited < 5_000; waited += 25) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(hasEntry(), "Feed registered its wakeup entry on services.due");
  return services;
}

test("the platform's clock wakes Feed through its registered action, records refusal, and cannot commit an old response after plugin disablement", { timeout: 20_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "feed-web-schedule-")), database = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(database);
  const store = new LocalProjectDatabase(database), sources = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => new Date(Date.now() - 240_000));
  const source = (await sources.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
  sources.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let enabled = true;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", actionAvailability: (_, action) => !enabled && action.provider.plugin_id === "04e96c4f-993a-405f-8b01-d65d1b47ef51"
    ? { available: false, code: "actions.plugin_disabled", reason: "Disabled" } : { available: true } });
  await feedTurnedOn(host);
  scriptRssNetwork(t, new Map([[listTestFeedSourceCatalog()[0]!.feed_url, rss]]), [], async () => { entered.resolve(); await release.promise; return { status: 200, body: rss }; });
  try {
    const services = await feedDue(home, host, molisWorkHostProjectReference({ databasePath: database, projectId: DEMO_PROJECT_ID }));
    const waking = services.timer.fire(new Date(Date.now() + 120_000));
    await Promise.race([entered.promise, waking.then(() => { throw new Error("The wakeup returned before the external response gate"); })]);
    enabled = false;
    const before = sources.feed.snapshot(DEMO_PROJECT_ID);
    release.resolve(); await waking;
    const call = host.callLog!.list(DEMO_PROJECT_ID).find(row => row.capability_id === "feed.sources.wake");
    assert.ok(call, "the automatic pull must be visible in the shared Action call log");
    assert.equal(call.ok, false); assert.equal(call.code, "actions.plugin_disabled");
    assert.deepEqual(sources.feed.snapshot(DEMO_PROJECT_ID), before);
  } finally {
    release.resolve(); await host.close(); store.close(); await rm(home, { recursive: true, force: true });
  }
});

test("W3-01 C every wakeup of the platform's clock is an operation of its own, not part of any request's", { timeout: 20_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "feed-web-call-ids-")), database = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(database);
  const store = new LocalProjectDatabase(database), sources = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => new Date(Date.now() - 240_000));
  const source = (await sources.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
  sources.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  await feedTurnedOn(host);
  scriptRssNetwork(t, new Map([[listTestFeedSourceCatalog()[0]!.feed_url, rss]]), [], async () => ({ status: 200, body: rss }));
  try {
    const services = await feedDue(home, host, molisWorkHostProjectReference({ databasePath: database, projectId: DEMO_PROJECT_ID }));
    const wakeups = () => host.callLog!.list(DEMO_PROJECT_ID).filter(row => row.capability_id === "feed.sources.wake").flatMap(row => row.call_ids ?? [row.call_id]);
    await services.timer.fire(new Date(Date.now() + 120_000));
    assert.equal(wakeups().length, 1);
    // Before the source's next 5-minute interval arrives, the clock does not wake Feed again every 30 seconds.
    await services.timer.fire(new Date(Date.now() + 180_000));
    assert.equal(wakeups().length, 1);
    const nextDue = services.due.next();
    assert.ok(nextDue && Date.parse(nextDue) > Date.now() + 180_000, "the next wake is armed at the source's exact 5-minute interval");
    // Once the source's next interval arrives, the clock wakes Feed again as a distinct operation.
    await services.timer.fire(new Date(Date.parse(nextDue) + 1));
    const [first, second] = wakeups();
    assert.ok(first && second && first !== second, "a wakeup of the clock has a number of its own");
  } finally { await host.close(); store.close(); await rm(home, { recursive: true, force: true }); }
});

test("BL-feed-precise-wakeup a Feed project idles to sleep with manual or far-future sources and wakes on time when due", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "feed-idle-sleep-")), database = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(database);
  // The stub catalog below names the project; a real catalog has made its partition's directory, and a library opens only in a partition that exists (C-09).
  await mkdir(partitionRoot(home, DEMO_PROJECT_ID), { recursive: true });
  const reference = molisWorkHostProjectReference({ databasePath: database, projectId: DEMO_PROJECT_ID });
  let fetches = 0;
  scriptRssNetwork(t, new Map([[listTestFeedSourceCatalog()[0]!.feed_url, rss]]), [], async () => {
    fetches += 1;
    return { status: 200, body: rss };
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  await feedTurnedOn(host);
  // The project has on what it uses: Feed, and the plugin its source is from.
  const plugins = [builtinPluginUuid("feed"), PREINSTALLED_LIST.find(entry => entry.manifest.integrations?.some(one => one.integration_id === "custom-rss"))!.plugin_uuid];
  const withCatalog = async <T>(_options: unknown, operation: (catalog: { assertCurrentSchema: () => void; catalogDataStamp: () => null; listPartitions: () => Array<{ database_path: string; project_id: string }>; listProjects: () => Array<{ project_id: string }>; projectPluginMembership: () => { plugins: string[] }; disabledPartitionPlugins: () => string[] }) => Promise<T> | T) =>
    operation({
      assertCurrentSchema: () => {},
      catalogDataStamp: () => null,
      listPartitions: () => [{ database_path: database, project_id: DEMO_PROJECT_ID }],
      listProjects: () => [],
      projectPluginMembership: () => ({ plugins }),
      disabledPartitionPlugins: () => [],
    });
  host.configurePersonalPlanning(home, withCatalog as never);
  let runRound: (() => Promise<void>) | undefined;
  const schedulers = startWebProjectSchedulers({
    localHost: host,
    homeDirectory: home,
    withCatalog: withCatalog as never,
    fixture: null,
    periodic: { every(task: { run(): Promise<void> }) { runRound = () => Promise.resolve(task.run()).then(() => undefined); return () => {}; }, list: () => [], stop: async () => {} } as never,
    changed() {},
    onError(error) { throw error; },
    idleMs: 0,
  });
  const services = () => runningPartitionPlatformServices(home)!;
  const readDue = () => services().due.next();
  const settleRound = async () => {
    await runRound!();
    for (let waited = 0; schedulers.activeCount() > 0 && waited < 5_000; waited += 25) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(schedulers.activeCount(), 0, "the scheduler round's ticks and idle-sleep offer settled");
  };
  try {
    // 1) Open the project with only manual demo sources: no enabled wake entry, so a scheduler round puts the project to sleep.
    const client = host.actionClient(reference);
    await client.discover(caller);
    assert.equal(readDue(), null, "a Feed project with no enabled auto-pull sources has no due wake entry");
    await settleRound();
    assert.equal(host.projects().length, 0, "a Feed project without auto-pull sources idle-sleeps");

    // 2) Add a source scheduled 30 minutes in the future (> 2 scheduler rounds away): project still idle-sleeps.
    const { source } = await client.invoke(caller, feedSourceActions.register, { kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} }) as { source: { source_id: string } };
    const scheduled = await client.invoke(caller, feedSourceActions.schedule, { source_id: source.source_id, mode: "interval", enabled: true, interval_minutes: 30 }) as { source: { schedule: { mode: string; next_pull_at?: string | null } } };
    const farDue = scheduled.source.schedule.mode === "interval" ? (scheduled.source.schedule.next_pull_at ?? null) : null;
    assert.ok(farDue && Date.parse(farDue) > Date.now() + 2 * 30_000, "next due entry is > 2 rounds away");
    assert.equal(readDue(), farDue);
    await settleRound();
    assert.equal(host.projects().length, 0, "a Feed project with sources due far in the future idle-sleeps");

    // 3) Once the source is due, the Home due timer wakes only Feed in the sleeping partition, pulls the source, advances its wake time, and the project sleeps again.
    await services().timer.fire(new Date(Date.parse(farDue) + 1));
    assert.equal(fetches, 1, "the sleeping Feed project woke on time and pulled the due source");
    const nextDue = readDue();
    assert.ok(nextDue && Date.parse(nextDue) > Date.parse(farDue), "after pulling, the next wake time moves forward by the interval");
    await settleRound();
    assert.equal(host.projects().length, 0, "after pulling and re-arming for +30m, the idle Feed project sleeps again");
  } finally {
    await schedulers.stop();
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

for (const mode of ["grant-revoked", "disabled", "paused", "reconfigured", "deleted", "cancelled", "revoked-provider-failure", "replica-restored", "replica-restored-provider-failure"] as const) {
  test(`public RSS ${mode}: real Host dispatch cannot commit stale data or failure bookkeeping; a new authorized invocation recovers`, { timeout: 20_000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), "feed-public-authority-"));
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), controller = new AbortController();
    let enabled = true, upstreamFails = mode === "revoked-provider-failure"||mode==='replica-restored-provider-failure', requests = 0;
    const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", actionAvailability: () => enabled ? { available: true }
      : { available: false, code: "actions.plugin_disabled", reason: "Disabled" } });
    // Grants are made through the access settings of the served Home, before the test scripts the upstream HTTPS response.
    // The pull itself stays in process: it passes its own signal, and this test asserts what the server does when it fires.
    const served = await serveTestHost(t, { home, host });
    const project = await served.createProject("公开 RSS 授权", [builtinPluginUuid("feed")]);
    const PROJECT = project.project_id, reference = project.reference, owner: ActionCallContext = { ...caller, project_id: PROJECT };
    const store = new LocalProjectDatabase(project.database_path), sources = createLocalFeedSourceService(store.db, PROJECT);
    scriptRssNetwork(t, new Map([[listTestFeedSourceCatalog()[0]!.feed_url, rss]]), [], async () => {
      requests++; entered.resolve(); await release.promise;
      return upstreamFails ? { status: 503, body: "Unavailable" } : { status: 200, body: rss };
    });
    t.signal.addEventListener("abort", () => { controller.abort(); release.resolve(); }, { once: true });
    try {
      const { source } = await typedActionClient(host.actionClient(reference)).invoke(owner, feedSourceActions.register, { kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} });
      const mcpCaller: ActionCallContext = { ...owner, actor_id: "rss-client", audience: "mcp", permissions: [] };
      const view = (await host.inspectActions(mcpCaller, reference)).find(row => row.capability_id === feedSourceActions.sync.capability_id)!;
      await served.grant(mcpCaller.actor_id, PROJECT, [view]);
      const authorized = await authorizeMcpActions(host, mcpCaller, reference);
      const input = { source_id: source.source_id };
      const pending = authorized.service.invoke({ ...authorized.context, signal: controller.signal }, feedSourceActions.sync, input);
      const error = mode === "cancelled" ? { name: "AbortError" } : code(mode === "disabled" ? "actions.plugin_disabled"
        : mode === "paused" ? "feed.source_paused" : mode === "reconfigured" ? "feed.source_configuration_changed"
          : mode === "deleted" ? "feed.source_not_found" : mode.startsWith('replica-restored')?'feed.source_changed':"mcp.action_revoked");
      const rejected = assert.rejects(pending, error);
      await enteredOrFailure(entered.promise, pending);
      if (mode === "grant-revoked" || mode === "revoked-provider-failure") await served.revoke(mcpCaller.actor_id, PROJECT, [view]);
      if (mode === "disabled") enabled = false;
      if (mode === "paused") sources.setEnabled(source.source_id, false);
      if (mode === "reconfigured") await sources.update(source.source_id, { scope: "Changed while fetching" });
      if (mode === "deleted") sources.delete(source.source_id, "retain_history");
      if (mode === "cancelled") controller.abort();
      if(mode.startsWith('replica-restored')){
        // Same visible description/configuration and numeric business state, but a newly adopted source branch in Feed's own WAL partition DB.
        const scope = partitionPluginScope(home, PROJECT, FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}-test`);
        const feedStorage = new LocalSqliteStorage(scope.libraryPath());
        try {
          const replicaDb = { exec: (sql: string) => feedStorage.db.exec(sql), prepare: (sql: string) => feedStorage.db.prepare(sql) as never };
          const owner=sourceContentReplicationDefinition(),definition={...owner,tables:owner.tables.map(table=>({...table,where:`? IS NOT NULL`}))};
          const section=createProjectReplicaSection(replicaDb,definition,PROJECT),wire=section.validate(section.read());
          replicaTransaction(replicaDb,()=>{section.write(wire);});
        } finally { feedStorage.close(); }
      }
      const before = sources.feed.snapshot(PROJECT);
      release.resolve(); await rejected;
      assert.deepEqual(sources.feed.snapshot(PROJECT), before, "original Feed content, cursor, source status, runs and Inbox stay exactly as they were at refusal");
      assert.ok(requests > 0, "the real RSS transport must have been reached");
      if (mode === "deleted") return;
      enabled = true; upstreamFails = false;
      if (mode === "paused") sources.setEnabled(source.source_id, true);
      await served.grant(mcpCaller.actor_id, PROJECT, [view]);
      // The refused pull wrote nothing after its refusal, not even the end of its own run. It holds the source no more, so no reader is told it is still pulling.
      const shown = await typedActionClient(host.actionClient(reference)).invoke(owner, feedQueryActions.snapshot, {});
      assert.deepEqual(shown.runs.filter(run => run.phase === "running"), [], "a pull nobody is running does not read as running");
      const restored = await authorizeMcpActions(host, mcpCaller, reference);
      const restoredService = typedActionClient(restored.service);
      const recovered = await restoredService.invoke(restored.context, feedSourceActions.sync, input);
      assert.equal(recovered.run.outcome, "completed", JSON.stringify(recovered.run));
      assert.equal(sources.feed.snapshot(PROJECT).feed_items.filter(item => item.source_id === source.source_id).length, 1);
      assert.equal((await restoredService.invoke(restored.context, feedSourceActions.sync, input)).created, 0, "pulling twice brings nothing in twice");
      assert.equal(sources.feed.snapshot(PROJECT).feed_items.filter(item => item.source_id === source.source_id).length, 1);
    } finally { release.resolve(); await served.close(); await host.close(); store.close(); await rm(home, { recursive: true, force: true }); }
  });
}

for (const mode of ["disabled", "paused", "reconfigured"] as const) {
  test(`scheduled RSS ${mode}: a refused pull at its time leaves the plan and everything downstream as it was, and the next one goes on`, { timeout: 60_000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), "feed-schedule-authority-")), database = join(home, "project.sqlite");
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    seedDemoBoard(database);
    const store = new LocalProjectDatabase(database), sources = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => new Date(Date.now() - 240_000));
    const source = (await sources.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
    const original = sources.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let enabled = true, requests = 0;
    const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", actionAvailability: () => enabled ? { available: true }
      : { available: false, code: "actions.plugin_disabled", reason: "Disabled" } });
    await feedTurnedOn(host);
    const reference = molisWorkHostProjectReference({ databasePath: database, projectId: DEMO_PROJECT_ID });
    scriptRssNetwork(t, new Map([[listTestFeedSourceCatalog()[0]!.feed_url, rss]]), [], async () => { requests++; entered.resolve(); await release.promise; return { status: 200, body: rss }; });
    try {
      const services = await feedDue(home, host, reference), client = typedActionClient(host.actionClient(reference));
      const planned = () => Date.parse(services.due.entries({ partition_id: DEMO_PROJECT_ID }).items.find(entry => entry.plugin_id === FEED_PLUGIN_ID)!.due_at);
      const first = planned(), pending = services.timer.fire(new Date(first + 1_000));
      await enteredOrFailure(entered.promise, pending);
      if (mode === "disabled") enabled = false;
      if (mode === "paused") await client.invoke(caller, feedSourceActions.enabled, { source_id: source.source_id, enabled: false });
      if (mode === "reconfigured") await client.invoke(caller, feedSourceActions.update, { source_id: source.source_id, scope: "Changed scheduled source" });
      const before = sources.feed.snapshot(DEMO_PROJECT_ID);
      release.resolve(); await pending;
      const refused = host.callLog!.list(DEMO_PROJECT_ID).find(row => row.capability_id === "feed.sources.wake");
      assert.deepEqual([refused?.ok, refused?.code], [false, mode === "disabled" ? "actions.plugin_disabled" : mode === "paused" ? "feed.source_paused" : "feed.source_configuration_changed"]);
      assert.deepEqual(sources.feed.snapshot(DEMO_PROJECT_ID), before, "a refused scheduled pull cannot advance next_pull_at or create an actionable failure");
      enabled = true;
      if (mode === "paused") await client.invoke(caller, feedSourceActions.enabled, { source_id: source.source_id, enabled: true });
      // Past the minute a refused wake is put off.
      const again = new Date(Math.max(planned(), first) + 120_000);
      await services.timer.fire(again);
      assert.notDeepEqual(sources.feed.sources.get(DEMO_PROJECT_ID, source.source_id).schedule, original.schedule);
      assert.equal(sources.feed.snapshot(DEMO_PROJECT_ID).feed_items.filter(item => item.source_id === source.source_id).length, 1);
      const calls = requests;
      await services.timer.fire(again);
      assert.equal(requests, calls, "a second round at the same time pulls nothing again");
    } finally { release.resolve(); await host.close(); store.close(); await rm(home, { recursive: true, force: true }); }
  });
}

test("BFR-01 a binding for a different Feed source cannot authorize this source's provider", async () => {
  await withIntegrationHome(async ({ directory, store }) => {
    const db = store().db, feed = createLocalFeedApplication(db);
    const source = feed.sources.upsert(accountSourceRecord("github", { status: "active" }));
    const other = feed.sources.upsert(accountSourceRecord("github", { source_id: "github-account-other", status: "active" }));
    seedLocalFeedSourceAccount(directory, other);
    let asked = false;
    const sync = createLocalFeedConnectorSync(db, DEMO_PROJECT_ID, directory, () => {
      asked = true;
      throw new Error("Unbound source reached the provider");
    }, feed);
    await assert.rejects(sync.sync(source.source_id, { idempotencyKey: "unbound-record" }), code("feed.connector_failed"));
    assert.equal(asked, false);
  });
});

test("an account message that keeps failing to be read in is set aside, later ones arrive, and the person's retry reads it in", { timeout: 20_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "feed-set-aside-")), database = join(home, "project.sqlite");
  seedDemoBoard(database);
  const store = new LocalProjectDatabase(database);
  let pulls = 0, broken = true;
  const item = (externalId: string) => ({ externalId, title: externalId, summary: "Provider evidence", kind: "issue" as const, priority: "medium" as const, tags: ["github"], attention: false as const });
  // The provider offers the message on every pull, with a newer one beside it.
  const provider: IntegrationProviderPort = { type: "github", async health() { return { ok: true, status: "connected", message: "Fixture" }; },
    async sync() { pulls++; return { ok: true, mode: "live", items: [item("unreadable"), item("later-" + pulls)], cursor: { pull: pulls } }; } };
  const feed = createLocalFeedApplication(store.db), ingest = feed.ingestItem.bind(feed);
  t.mock.method(feed, "ingestItem", (input: Parameters<typeof ingest>[0]) => {
    if (broken && input.externalId.endsWith(":unreadable")) throw new Error("this message cannot be read in");
    return ingest(input);
  });
  const connectorSync = createLocalFeedConnectorSync(store.db, DEMO_PROJECT_ID, home, () => provider, feed);
  const sources = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID);
  await startService(home, "github");
  const account = withConnectorConnections(home, rows => rows.createToken({ serviceId: "github", displayName: "Fixture account", token: "fixture-account-token" }));
  const source = feed.sources.upsert(accountSourceRecord("github", { status: "active" }));
  bindLocalFeedSourceAccount(home, source, account.connection_id);
  const actions = typedActionClient(new ActionService());
  const dispose = actions.registerProvider({ provider: { provider_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", title: "Feed", kind: "plugin", project_id: DEMO_PROJECT_ID }, definitions: Object.values(feedSourceActions),
    handlers: createFeedSourceHandlers(DEMO_PROJECT_ID, { feed: () => feed, sources: () => sources, connectorSync: () => connectorSync }) });
  try {
    const sync = () => actions.invoke(caller, feedSourceActions.sync, { source_id: source.source_id });
    // The page's retry goes through Feed's route, which carries what was asked to the action.
    const routes = createFeedRouteHandlers({ actions: { invoke: ((definition, input) => actions.invoke(caller, definition, input)) as FeedRouteHandlerPorts["actions"]["invoke"] } });
    const retry = () => routes["feed.sources.action"]!({ params: { source_id: source.source_id, action: "sync" },
      request: { method: "POST", pathname: "", query: new URLSearchParams(), body: { retry_set_aside: true } } });
    const arrived = () => feed.snapshot(DEMO_PROJECT_ID).feed_items.filter(row => row.source_id === source.source_id).map(row => row.title).sort();
    const setAside = () => feed.directory(DEMO_PROJECT_ID, { limit: 50, offset: 0 }).set_aside[source.source_id] ?? 0;
    for (let attempt = 1; attempt <= 4; attempt++) await assert.rejects(sync(), code("feed.source_sync_interrupted"));
    assert.equal(setAside(), 0);
    assert.equal((await sync()).run.outcome, "completed", "the fifth failure sets the message aside and the pull goes on");
    assert.equal(setAside(), 1);
    assert.deepEqual(arrived(), ["later-5"]);
    assert.equal(feed.sources.get(DEMO_PROJECT_ID, source.source_id).status, "active");
    broken = false;
    await sync();
    assert.equal(setAside(), 1, "a pull does not try it again by itself");
    await retry();
    assert.equal(setAside(), 0);
    assert.deepEqual(arrived(), ["later-5", "later-6", "later-7", "unreadable"]);
  } finally { dispose(); store.close(); await rm(home, { recursive: true, force: true }); }
});

for (const mode of ["revoked", "paused", "cancelled", "disconnected", "rebound", "revoked-provider-failure", "scheduled-revoked"] as const) {
  test(`BFR-01 BFR-02 account connector ${mode}: Listener must stop before raw delivery, Signal, Feed and cursor writes, then recover without duplicates`, { timeout: 15_000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), "feed-account-authority-")), database = join(home, "project.sqlite");
    seedDemoBoard(database);
    const store = new LocalProjectDatabase(database), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), controller = new AbortController();
    let allowed = true, fails = mode === "revoked-provider-failure", requests = 0;
    const provider: IntegrationProviderPort = { type: "github", async health() { return { ok: true, status: "connected", message: "Fixture" }; }, async sync() {
      requests++; entered.resolve(); await release.promise;
      if (fails) return { ok: false, mode: "live", failure: "needs_auth", message: "Expired upstream", action: "Reconnect" };
      return { ok: true, mode: "live", items: [{ externalId: "issue-1", title: "One authorized issue", summary: "Provider evidence", kind: "issue", priority: "medium", tags: ["github"], attention: false }], cursor: { position: "after-one" } };
    } };
    const feed = createLocalFeedApplication(store.db);
    const bind = t.mock.method(IntegrationRegistry.prototype, "bind");
    const bindings: IntegrationBinding[] = [];
    const connectorSync = createLocalFeedConnectorSync(store.db, DEMO_PROJECT_ID, home, (_integration, binding) => {
      bindings.push(binding);
      return provider;
    }, feed);
    const sources = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => new Date(Date.now() - 360_000));
    await startService(home, "github");
    const account = withConnectorConnections(home, rows => rows.createToken({ serviceId: "github", displayName: "Fixture account", token: "fixture-account-token" }));
    const source = feed.sources.upsert(accountSourceRecord("github", { status: "active" }));
    bindLocalFeedSourceAccount(home, source, account.connection_id);
    const selectReplacement = () => {
      const replacement = withConnectorConnections(home, rows => rows.createToken({ serviceId: "github", displayName: "Restored account", token: "fixture-restored-token" }));
      bindLocalFeedSourceAccount(home, source, null);
      bindLocalFeedSourceAccount(home, source, replacement.connection_id);
      return replacement;
    };
    if (mode === "scheduled-revoked") sources.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
    const feedDb = feedDatabaseOf(store.db, DEMO_PROJECT_ID);
    const signals = new SignalsModule(fromProjectConnection(feedDb)), actions = typedActionClient(new ActionService(undefined, { pluginPermits: () => true }));
    const dispose = actions.registerProvider({ provider: { provider_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", title: "Feed", kind: "plugin", project_id: DEMO_PROJECT_ID }, definitions: Object.values(feedSourceActions),
      handlers: createFeedSourceHandlers(DEMO_PROJECT_ID, { feed: () => feed, sources: () => sources, connectorSync: () => connectorSync }) });
    const context: ActionCallContext = { ...caller, validate_authority: () => { if (!allowed) throw new ActionError("actions.revoked", "Revoked", { text_key: "common.error.forbidden" }); } };
    const snapshot = () => ({ feed: feed.snapshot(DEMO_PROJECT_ID), signals: signals.query.list(DEMO_PROJECT_ID, source.source_id),
      checkpoint: feedDb.prepare("SELECT cursor_json, state, attempt, retry_at, last_error_code, updated_at FROM listener_instances WHERE source_id = ?").get(source.source_id),
      deliveries: feedDb.prepare("SELECT * FROM listener_deliveries WHERE source_id = ?").all(source.source_id),
      events: feedDb.prepare("SELECT * FROM events WHERE project_id = ? AND object_id = ? ORDER BY event_id").all(DEMO_PROJECT_ID, source.source_id) });
    t.signal.addEventListener("abort", () => { controller.abort(); release.resolve(); }, { once: true });
    try {
      const input = { source_id: source.source_id }, wake = () => actions.invoke(asFeed(context), feedSourceActions.wake, { ...input, due_at: new Date().toISOString() });
      const pending = mode === "scheduled-revoked" ? wake() : actions.invoke({ ...context, signal: controller.signal }, feedSourceActions.sync, input);
      const changesConnection = mode === "disconnected" || mode === "rebound";
      const rejected = assert.rejects(pending, mode === "cancelled" ? { name: "AbortError" } : code(mode === "paused" ? "feed.source_paused" : changesConnection ? "feed.source_connection_changed" : "actions.revoked"));
      await enteredOrFailure(entered.promise, pending);
      const handed = { source_id: source.source_id, connection_id: null, credential_ref: null, has_account: true, config: {} };
      assert.deepEqual(bind.mock.calls.map(call => call.arguments[2]), [
        { source_id: source.source_id, connection_id: account.connection_id, credential_ref: account.credential_ref, config: {} },
      ]);
      assert.deepEqual(bindings, [handed]);
      let recoveryAccount = account;
      if (mode === "revoked" || mode === "revoked-provider-failure" || mode === "scheduled-revoked") allowed = false;
      if (mode === "paused") sources.setEnabled(source.source_id, false);
      if (mode === "cancelled") controller.abort();
      if (mode === "disconnected") withConnectorConnections(home, rows => rows.disconnect(account.connection_id));
      if (mode === "rebound") {
        recoveryAccount = selectReplacement();
        assert.equal(withConnectorConnections(home, rows => rows.state(rows.require(account.connection_id))), "connected", "only the record binding changed");
      }
      const before = snapshot(); release.resolve(); await rejected;
      assert.deepEqual(snapshot(), before, "even interrupted-run and failure-Inbox bookkeeping may not write after refusal");
      assert.equal(requests, 1);
      assert.equal((feedDb.prepare("SELECT lease_owner FROM listener_instances WHERE source_id = ?").get(source.source_id) as { lease_owner: string | null }).lease_owner, null, "the owned lease is released even after refusal");
      allowed = true; fails = false;
      if (mode === "paused") sources.setEnabled(source.source_id, true);
      if (mode === "disconnected") recoveryAccount = selectReplacement();
      if (mode === "scheduled-revoked") {
        assert.equal((await wake()).outcome, "completed", "the timed pull accepts the account metadata written by its own authorized sync");
      } else assert.equal((await actions.invoke(context, feedSourceActions.sync, input)).run.outcome, "completed");
      assert.deepEqual(bind.mock.calls.at(-1)!.arguments[2], {
        source_id: source.source_id, connection_id: recoveryAccount.connection_id, credential_ref: recoveryAccount.credential_ref, config: {},
      });
      assert.deepEqual(bindings.at(-1), handed);
      assert.equal(signals.query.list(DEMO_PROJECT_ID, source.source_id).length, 1);
      assert.equal(snapshot().feed.feed_items.filter(item => item.source_id === source.source_id).length, 1);
      assert.deepEqual(snapshot().feed.runs.filter(run => run.phase === "running"), [], "the run the refused pull could not end is settled by the next one");
      const recovered = feed.sources.get(DEMO_PROJECT_ID, source.source_id);
      assert.deepEqual(recovered.cursor, { position: "after-one" });
      assert.equal(recovered.credential_ref, null);
      assert.equal(JSON.stringify(recovered.config).includes(recoveryAccount.connection_id), false);
      const calls = requests;
      if (mode === "scheduled-revoked") {
        assert.equal((await wake()).outcome, "skipped");
        assert.equal(requests, calls);
      }
    } finally { release.resolve(); dispose(); store.close(); await rm(home, { recursive: true, force: true }); }
  });
}

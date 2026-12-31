import { sourceRegistry } from "./fixtures/source-pull.js";
import { fixtureIntegrations } from "./fixtures/integration-plugins.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { SignalsModule, fromProjectConnection } from "@molis-ai/molis-work-plugin-feed/store";
import { scriptAnysearchNetwork, scriptRssNetwork } from "./fixtures/source-network.js";
import { createDemoFeedApplication } from "./fixtures/feed-assembly.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, defineSubjectContextAction, JUDGMENT_RESULT_TYPE, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type SelfRunningCollection, type WorkflowItemRef } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderPort, PluginBackgroundClient, PluginDatabase, PluginDatabaseTransaction, PluginDefinition, PluginJobControl, PluginWriteOptions } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ATTENTION_ENTRIES_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOST_CONNECTION_CHANGED_EVENT } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { PluginEvidenceClient } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import {
  closeHomeExtensionHost, createPluginPlatform, DEMO_PROJECT_ID, existingPartitionPluginHost,
  LocalProjectDatabase, openHomePluginStore, PartitionPlatformServices, partitionPluginScope, pluginSyncDatabaseDeclaration, seedDemoBoard,
  withFunctionsService,
} from "@molis-ai/molis-work-app-local-host/testing";
import { connectorPluginSlotActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { applySqliteBaseline, createEvidenceContentStore, createLazyFileSecretStore, ensureStorageSpace, LocalSqliteStorage, openPartitionLibrary, releaseHeldHomeSqlite, runWithMolisWorkHome, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { directEligible } from "../horizontal/assistant/dist/change-undos.js";
import { createConnectionWatch, createFeedContentHandlers, createFeedInboxHandlers, createFeedItemHandlers, createFeedPlugin, createFeedSourceSyncLease, createFeedWriter, FEED_DATABASE, FEED_PLUGIN_ID, assembleFeedApplication, feedCaptureUse, feedContentActions, feedInboxActions, feedItemActions, feedQueryActions, feedRuleActions, feedManifest, feedSourceActions, feedSourceListAction, feedSubjectAction, keepFeedReconcile, type FeedApplication, type FeedDirectorySnapshot, type FeedSourceListRow } from "@molis-ai/molis-work-plugin-feed";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { artifactsActions, ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { inboxActions } from "@molis-ai/molis-work-plugin-inbox";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { libraryGit, publishLibrary, repositoryDns } from "./fixtures/research-library.js";
import { openTestHome } from "./fixtures/test-home.js";
import { createLocalFeedApplication, endedFeedRuns, feedDatabaseOf, storedFeedRuns } from "./fixtures/feed-library.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";

/** A station's answer (`{ subject, title }`) as the Feed item it made. */
const itemOf = (made: unknown) => { const { subject, title } = made as WorkflowItemRef; return { item_id: subject.id, title }; };

// FI-4 step 4e-1 (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §11): Feed as a Plugin Runtime plugin, not
// registered anywhere yet. Started beside the platform's own services (project database, Attention, Context Ledger), it answers the
// reads and the synchronous writes of the item, rule, inbox and content actions. RAC-506, RAC-508 and RAC-509 are pinned here for the
// part this step reaches; the rest of each (sources, connectors, judgments) arrives with 4e-2.

const HOST_ACTOR = "tester", OWNER = "owner";
/** The journal keeps an event under the namespace of the plugin that wrote it (RAC-508). */
const FEED_OBJECT = `${FEED_PLUGIN_ID}:feed_item`;
const READ = ["feed:read"];
/** An action that gives an item's retained text, or judges the item by it, reads the bodies through the platform, so its caller holds this too (4e-2f). */
const BODIES = [...READ, "evidence:read"];
const WRITE = ["feed:read", "feed:write", "inbox:write", "evidence:read"];
/** Setting a source up (adding, changing, scheduling, pausing it) changes what Feed pulls on the clock, so the call holds every pull a source makes (batch 113 P3). */
const CONFIGURE = [...WRITE, "sources:pull_public_feed", "sources:pull_query", "sources:read_repository", "sources:pull_connector"];
/** A hand-in is judged by the capture rules in its own commit: a rule may open the item's Inbox entry (FI-C-08) and pin what it captures (RAC-510). */
const RECEIVE = [...WRITE, "attention:write", "artifact:write", "judgments:write"];
/** Saving a rule asks whether the caller may use the capture scene for its judgment, so it declares the scene's permissions and the caller holds them. */
const RULES = [...WRITE, "attention:write", "judgments:write"];

/**
 * The platform's evidence ledger (`services.evidence`, batch 109), as the Host gives it to Feed in this fixture Home, with a seam to make it
 * fail or wait: the next `broken` calls fail as a ledger that went away would, before anything is recorded; the next call once answered
 * waits for `paused` before Feed sees the answer. `holds()` reads the ledger's rows in the fixture Home, partition and holder key as the
 * project and the source.
 */
function evidenceSeam(home: string) {
  let broken = 0, paused: (() => Promise<void>) | undefined;
  const seamed = (evidence: PluginEvidenceClient): PluginEvidenceClient => {
    const call = <T>(run: () => Promise<T>) => async (): Promise<T> => {
      if (broken > 0) { broken -= 1; throw new Error("the evidence ledger is unavailable"); }
      const result = await run(), pause = paused;
      paused = undefined;
      await pause?.();
      return result;
    };
    return { hold: (key, refs) => call(() => evidence.hold(key, refs))(), reclaim: (key, refs) => call(() => evidence.reclaim(key, refs))(),
      release: (key, candidates) => call(() => evidence.release(key, candidates))() };
  };
  const ledger = () => new DatabaseSync(join(home, "home", "home.db"));
  const read = <T>(run: (db: DatabaseSync) => T, empty: T): T => {
    if (!existsSync(join(home, "home", "home.db"))) return empty;
    const db = ledger();
    try { return run(db); } finally { db.close(); }
  };
  return { seamed, breakWrites: (count: number) => { broken = count; }, pauseAfterWrite: (pause: () => Promise<void>) => { paused = pause; },
    forget: () => read(db => { db.exec("DELETE FROM evidence_holds"); }, undefined),
    holds: () => read(db => db.prepare("SELECT content_ref, partition_id AS project_id, holder_key AS source_id FROM evidence_holds ORDER BY content_ref").all() as
      Array<{ content_ref: string; project_id: string; source_id: string }>, []) };
}

/** What the Goals stand-in was asked to make a Goal from: a promotion's trace on the Goals side. */
interface GoalsAsked { created: Array<{ goal_id: string; source_id: string; read: unknown }> }

/**
 * Goals, stood in for: it answers `goals.contract.read` for the goals it knows and refuses the rest, as the real one does for a goal that is not
 * there, and what a promotion looks for (it reads goals, `goals.subject.read`, and makes one from an object, `goals.attach.create`). A Goal it makes is known from then on.
 */
function goalsStandIn(known: readonly string[], asked: GoalsAsked): PluginDefinition {
  // The real output is the whole Goal; this answers only what Feed reads it for.
  const contract: ActionDefinition = { ...goalPluginActions.contract, action: { ...goalPluginActions.contract.action, output_schema: { type: "object", required: ["goal"] } } };
  // A relation always has its `list` part beside the others.
  const { attachList: list, attachCreate: create } = goalsActions;
  const reader = defineSubjectContextAction("goals.subject.read", "goal", "goal", ["goals:read"]);
  const goals = new Set(known);
  return { manifest: { plugin_uuid: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", name: "Goals (test)",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: ["goals:read", "goals:write"].map(permission => ({ permission, reason: "The Goal contract and the promotion" })), capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [contract, reader, list, create] },
  async start() {
    const bind = (definition: ActionDefinition, handle: (input: Record<string, unknown>) => unknown) => ({ capability_id: definition.capability_id, 
      handle: (_caller: ActionExecutionContext, input: unknown) => handle(input as Record<string, unknown>) });
    return { actions: [
      bind(contract, input => {
        const goalId = input.goal_id as string;
        if (!goals.has(goalId)) throw new ActionError("goals.not_found", `no goal ${goalId}`, { text_key: "" });
        return { goal: { goal_id: goalId, project_id: DEMO_PROJECT_ID } };
      }),
      bind(list, () => ({ targets: [] })),
      bind(reader, () => { throw new ActionError("actions.subject_unavailable", "no such goal", { text_key: "" }); }),
      bind(create, input => {
        const goalId = `goal-from-${input.request_id as string}`;
        if (!goals.has(goalId)) { goals.add(goalId); asked.created.push({ goal_id: goalId, source_id: (input.subject as { id: string }).id, read: input.read }); }
        return { targets: [{ kind: "goal", id: goalId }] };
      }),
    ] };
  } };
}

async function platform(t: TestContext, options: { afterPlan?: () => Promise<void>; fetch?: (input: string | URL) => Promise<Response>; ledger?: boolean; git?: ReturnType<typeof libraryGit>; clock?: boolean; goals?: readonly string[]; provider?: (binding: IntegrationBinding) => IntegrationProviderPort; resident?: boolean } = {}) {
  installHostUiText();
  const home = mkdtempSync(join(tmpdir(), "feed-runtime-plugin-")), file = join(home, "projects", DEMO_PROJECT_ID, "molis-work.db");
  // A Host on the Home, for a test that reads a kept body: that asks the Home's permission service, as every Host has one (S-asset-bytes).
  const resident = options.resident ? new MolisWorkLocalHost({ homeDirectory: home, completeText: null, membersWithoutCatalog: "every shipped plugin" }) : null;
  mkdirSync(join(home, "projects", DEMO_PROJECT_ID), { recursive: true });
  ensureStorageSpace(home);
  seedDemoBoard(file);
  // Every call once it is over, as the Host's call log writes it: which action, and whether it went through.
  const calls: Array<{ capability_id: string; ok: boolean }> = [];
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID, (_call, action, outcome) => { calls.push({ capability_id: action.capability_id, ok: outcome.ok }); });
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const homeInstalls = openHomePluginStore(home);
  const scope = partitionPluginScope(home, DEMO_PROJECT_ID, FEED_PLUGIN_ID, installIdentity(feedManifest));
  const platformHome = standIn<NonNullable<Parameters<typeof createPluginPlatform>[0]["home"]>>({ directory: home, completeText: () => null });
  const registry = options.provider ? await fixtureIntegrations((_integration, binding) => options.provider!(binding), DEMO_PROJECT_ID, await homeIntegrationRegistry(home)) : await sourceRegistry(DEMO_PROJECT_ID);
  const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: HOST_ACTOR, db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    home: platformHome, installDatabase: homeInstalls.db, partitionScope: scope,
    ...(options.goals ? { dependencyCheck: reference => reference.capability_id === goalPluginActions.contract.capability_id ? { available: true }
      : { available: false, code: "actions.dependency_missing", reason: "Only the Goals stand-in is here" } } : {}),
    sourcePullIntegrations: async () => registry, ...(options.fetch ? { sourcePullFetch: options.fetch } : {}), ...(options.git ? { sourcePullGit: options.git } : {}) });
  const goalsRunning = options.goals ? createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: HOST_ACTOR, db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    home: platformHome, installDatabase: homeInstalls.db }) : null;
  let dueWoken = 0, dueFailed = 0;
  const services = options.clock ? new PartitionPlatformServices({
    home,
    assembly: { acquire: async () => ({ scope, release() {} }) },
    deliverDue: async (_lease, entry) => {
      await running.deliverDue(entry.plugin_id, { entry_key: entry.entry_key, due_at: entry.due_at, source: entry.source, late: false });
      dueWoken += 1;
    },
    failed: () => { dueFailed += 1; },
  }) : undefined;
  const ledger = options.ledger ? evidenceSeam(home) : null;
  const goalsAsked: GoalsAsked = { created: [] };
  let feedStorage: LocalSqliteStorage | undefined;
  t.after(async () => {
    try {
      services?.close();
      await running.closeCoordination();
      if (goalsRunning) await goalsRunning.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
      if (goalsRunning) for (const instance of goalsRunning.runtime.list()) if (instance.state === "running") await goalsRunning.runtime.stop(instance.install_id);
    } finally {
      feedStorage?.close();
      await resident?.close();
      await closeHomeExtensionHost(home);
      releaseHeldHomeSqlite(home);
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
  const definition = createFeedPlugin();
  // Without `ledger` Feed runs without the evidence ledger, as an instance the Host gave none; with it, through the seam above.
  const feedDefinition: PluginDefinition = { ...definition, start(context) {
    const pull = context.services!.sourcePull!, evidence = context.services!.evidence;
    return definition.start({ ...context, services: { ...context.services!,
      evidence: ledger && evidence ? ledger.seamed(evidence) : undefined,
      sourcePull: options.afterPlan ? { ...pull, async plan(request) {
        const result = await pull.plan!(request);
        await options.afterPlan!();
        return result;
      } } : pull } });
  } };
  // Started from its installation, as a preinstalled plugin is: Attention reads an owner's declaration from the archived Manifest.
  const started = await running.start([preinstalledEntry(running, feedDefinition)]);
  assert.deepEqual([...started.running].sort(), [feedManifest.plugin_uuid], JSON.stringify(started));
  if (goalsRunning && options.goals) {
    const goalsStarted = await goalsRunning.start([preinstalledEntry(goalsRunning, goalsStandIn(options.goals, goalsAsked))]);
    assert.deepEqual([...goalsStarted.running].sort(), ["1bb0edb2-133e-4ec8-a8aa-f6461b1ba891"], JSON.stringify(goalsStarted));
  }
  feedStorage = new LocalSqliteStorage(scope.libraryPath());
  const feedDb = feedStorage.db;
  const projectOnlyTable = /\b(artifacts|artifact_versions)\b/u;
  const count = (sql: string, ...parameters: unknown[]) => {
    const target = projectOnlyTable.test(sql) ? store.db : feedDb;
    return (target.prepare(sql).get(...parameters as never[]) as { n: number }).n;
  };
  const installId = () => running.runtime.list().find(record => record.plugin_id === feedManifest.plugin_uuid)!.install_id;
  const fireDue = async (at: Date) => {
    const beforeWoken = dueWoken, beforeFailed = dueFailed;
    await services!.timer.fire(at);
    return { invoked: dueWoken - beforeWoken, failed: dueFailed - beforeFailed, skipped: 0 };
  };
  // The bodies the platform keeps are this fixture Home's, sealed with its own key; never the Home the test process would resolve to by default.
  const bodies = () => runWithMolisWorkHome(home, () => createEvidenceContentStore({ secretStore: createLazyFileSecretStore(home) }));
  return { store, feedDb, home, running, client: actions.client, registry: actions.registry, count, holds: () => ledger?.holds() ?? [], forgetHolds: () => ledger?.forget(),
    breakLedger: (count = 1) => ledger?.breakWrites(count), pauseLedger: (pause: () => Promise<void>) => ledger!.pauseAfterWrite(pause),
    due: services?.due, fireDue, installId, bodies, goalsAsked, calls };
}

/** The original caller of an action, who can be cancelled or revoked from outside. */
function caller(permissions: readonly string[], refuseFrom?: number) {
  const abort = new AbortController();
  let checks = 0;
  const context: ActionCallContext = { actor_id: OWNER, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...permissions], signal: abort.signal,
    // The authority is asked again at every point the platform has to trust the caller; from `refuseFrom` on, it is gone.
    assert_authority_current: () => { checks += 1; if (refuseFrom !== undefined && checks >= refuseFrom) throw new ActionError("actions.forbidden", "the caller was revoked", { text_key: "" }); } };
  // The Host cancels a call whose connection went away with this reason (action-gateway-http.ts).
  return { context, checks: () => checks, cancel: () => abort.abort(new ActionError("actions.cancelled", "调用连接已断开", { text_key: "" })) };
}

const receive = (requestId: string) => ({ request_id: requestId, title: `T ${requestId}`, body: `body of ${requestId}` });

// RAC-506 (4e-1)
test("RAC-506 a Runtime Feed's content action commits the source, the item and the journal event together under the original caller", async t => {
  const { client, count } = await platform(t);
  const before = { items: count("SELECT count(*) AS n FROM feed_items"), events: count(`SELECT count(*) AS n FROM events WHERE object_type = '${FEED_OBJECT}'`) };
  const written = await client.invoke(caller(RECEIVE).context, feedContentActions.receive, receive("one")).then(itemOf);
  assert.equal(written.title, "T one");
  assert.equal(count("SELECT count(*) AS n FROM feed_items WHERE item_id = ?", written.item_id), 1);
  assert.equal(count("SELECT count(*) AS n FROM feed_items"), before.items + 1);
  // RAC-508 (4e-1): the event is the platform journal's, and its actor is the caller, not the Host's.
  assert.ok(count(`SELECT count(*) AS n FROM events WHERE object_type = '${FEED_OBJECT}' AND object_id = ? AND actor_id = ?`, written.item_id, OWNER) >= 1,
    "a journal event of the item recorded under the original caller");
  assert.equal(count(`SELECT count(*) AS n FROM events WHERE object_type = '${FEED_OBJECT}' AND object_id = ? AND actor_id = ?`, written.item_id, HOST_ACTOR), 0);
  const snapshot = await client.invoke(caller(BODIES).context, feedQueryActions.snapshot, {}) as unknown as { items: Array<{ item_id: string }> };
  assert.ok(snapshot.items.some(item => item.item_id === written.item_id), "the read answers from the same tables");
  const read = await client.invoke(caller(BODIES).context, feedQueryActions.item, { item_id: written.item_id }) as { item: { item_id: string; revision: number; tags: string[] } };
  assert.deepEqual(read.item.tags, [], "handing in an item does not add an internal source tag");
  const marked = await client.invoke(caller(WRITE).context, feedItemActions.read, { item_id: written.item_id }) as { item: { item_id: string } };
  assert.equal(marked.item.item_id, read.item.item_id);
});

// RAC-509 (4e-1)
test("RAC-509 the caller cancelled or revoked at any point writes nothing partial: all of the delivery or none of it", async t => {
  const { client, count } = await platform(t);
  const state = () => ({ sources: count("SELECT count(*) AS n FROM feed_sources"), items: count("SELECT count(*) AS n FROM feed_items"),
    events: count(`SELECT count(*) AS n FROM events WHERE object_type = '${FEED_OBJECT}'`) });
  // How many times one delivery asks whether its caller is still allowed.
  const probe = caller(RECEIVE);
  await client.invoke(probe.context, feedContentActions.receive, receive("probe"));
  const asked = probe.checks();
  assert.ok(asked >= 2, "the platform asks more than once: " + asked);
  let refused = 0, committed = 0, late = 0;
  for (let from = 1; from <= asked + 1; from += 1) {
    const before = state(), requestId = `sweep-${from}`;
    const outcome = await client.invoke(caller(RECEIVE, from).context, feedContentActions.receive, receive(requestId)).then(() => "written" as const, (error: unknown) => error as ActionError);
    const after = state();
    if (outcome === "written") {
      committed += 1;
      assert.equal(after.items, before.items + 1, `delivery ${from} wrote its item`);
      assert.ok(after.events > before.events, `delivery ${from} wrote its journal event`);
    } else {
      refused += 1;
      // The delivery is judged by the capture rules after its commit, which asks the caller again: a caller revoked then is refused, and what the
      // commit wrote stays whole. Refused before the commit, nothing was written.
      const wrote = count("SELECT count(*) AS n FROM feed_items WHERE external_id = ?", requestId) === 1;
      if (wrote) {
        late += 1;
        // The hand-in source is made by the first delivery and reused by the rest.
        assert.equal(after.items, before.items + 1, `delivery ${from} was refused (${outcome.code}) after its commit: its item is there`);
        assert.ok(after.sources >= 1 && after.sources >= before.sources, `delivery ${from}: the source its item belongs to is there`);
        assert.ok(after.events > before.events, `delivery ${from} was refused after its commit: its journal event is there`);
      } else assert.deepEqual(after, before, `delivery ${from} was refused (${outcome.code}) and left nothing: source, item and event are one commit`);
    }
  }
  assert.ok(refused - late >= 1 && committed + late >= 1, `the sweep reached both sides of the commit (cut off before ${refused - late}, committed ${committed + late})`);
});

test("RAC-509 a rule is saved after its choices are checked, as a commit of its own: a caller revoked at any point leaves the whole rule or none of it", async t => {
  const { client, count } = await platform(t);
  const rules = () => count("SELECT count(*) AS n FROM feed_out_rules");
  const probe = caller(RULES);
  await client.invoke(probe.context, feedRuleActions.create, { name: "probe", match: { contains: "x" }, enabled: false });
  const asked = probe.checks();
  assert.ok(asked >= 2 && rules() === 1, "the rule is saved, and the platform asks the caller more than once: " + asked);
  let cut = 0, saved = 0;
  for (let from = 1; from <= asked + 1; from += 1) {
    const before = rules();
    const outcome = await client.invoke(caller(RULES, from).context, feedRuleActions.create, { name: `swept ${from}`, match: { contains: "x" }, enabled: false }).then(() => "saved" as const, () => "refused" as const);
    const gained = rules() - before;
    if (outcome === "saved") { saved += 1; assert.equal(gained, 1, `rule ${from} is there`); } else { cut += 1; assert.ok(gained === 0 || gained === 1, `rule ${from} is whole or not there`); }
    assert.equal(count("SELECT count(*) AS n FROM feed_out_rules WHERE name = ?", `swept ${from}`), gained, `rule ${from}: the row is the only trace`);
  }
  assert.ok(cut >= 1 && saved >= 1, `the sweep reached both sides (cut off ${cut}, saved ${saved})`);
});

// RAC-506 (4e-2a)
test("RAC-506 a Runtime Feed changes a source's schedule and pause state in one commit with its journal event, under the original caller", async t => {
  const { client, count } = await platform(t);
  const written = await client.invoke(caller(RECEIVE).context, feedContentActions.receive, receive("sourced")).then(itemOf);
  const sourceId = (await client.invoke(caller(BODIES).context, feedQueryActions.item, { item_id: written.item_id }) as { item: { source_id: string } }).item.source_id;
  const events = (type: string) => count(`SELECT count(*) AS n FROM events WHERE object_type = '${FEED_PLUGIN_ID}:feed_source' AND object_id = ? AND type = ? AND actor_id = ?`, sourceId, `${FEED_PLUGIN_ID}:feed_source.${type}`, OWNER);
  const paused = await client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: sourceId, enabled: false }) as { source: { enabled: boolean } };
  assert.equal(paused.source.enabled, false);
  assert.equal(events("paused"), 1, "the pause is journaled under the caller, not the Host");
  const scheduled = await client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id: sourceId, mode: "interval", enabled: true, interval_minutes: 30 }) as { source: { schedule: { mode: string; interval_minutes?: number } } };
  assert.deepEqual([scheduled.source.schedule.mode, scheduled.source.schedule.interval_minutes], ["interval", 30]);
  assert.equal(events("schedule_updated"), 1);
  await assert.rejects(client.invoke(caller([...WRITE, "connections:use"]).context, feedSourceActions.disconnect, { source_id: sourceId }), { code: "feed.source_invalid_state" });
  // A caller revoked at any check changes nothing.
  const before = { enabled: count("SELECT enabled AS n FROM feed_sources WHERE source_id = ?", sourceId), events: events("resumed") };
  for (let from = 1; from <= 6; from += 1) {
    await client.invoke(caller(CONFIGURE, from).context, feedSourceActions.enabled, { source_id: sourceId, enabled: true }).catch(() => undefined);
    const after = count("SELECT enabled AS n FROM feed_sources WHERE source_id = ?", sourceId), resumed = events("resumed");
    assert.equal(after === 1, resumed === before.events + 1, `the pause state and its event move together (revoked from check ${from})`);
    if (after === 1) await client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: sourceId, enabled: false });
    before.events = events("resumed");
  }
});

// RAC-506 (4e-2a, 4c-3)
// A call that describes a source with the platform's vocabulary holds every pull a source makes, as the action declares (batch 113 P3).
const DESCRIBE = CONFIGURE;
test("RAC-506 a Runtime Feed registers a source from the platform's vocabulary, once, under the original caller", async t => {
  const { client, count } = await platform(t);
  const sources = () => count("SELECT count(*) AS n FROM feed_sources");
  const before = sources();
  const custom = await client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://Example.com/updates.xml#top" }, name: "Updates" }) as unknown as { source: { source_id: string; config: { values: { feed_url: string } } }; registered: boolean };
  assert.equal(custom.registered, true);
  assert.equal(custom.source.config.values.feed_url, "https://example.com/updates.xml", "the address is the platform's normal form");
  assert.equal(sources(), before + 1);
  assert.equal(count(`SELECT count(*) AS n FROM events WHERE object_type = '${FEED_PLUGIN_ID}:feed_source' AND object_id = ? AND actor_id = ?`, custom.source.source_id, OWNER), 1);
  const again = await client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/updates.xml" } }) as { source: { source_id: string }; registered: boolean };
  assert.deepEqual([again.registered, again.source.source_id, sources()], [false, custom.source.source_id, before + 1], "the same source is not added twice");
  const youtube = await client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "youtube-channel", values: { channel_id: "UCabcdefghijklmnopqrstuv" } }) as { registered: boolean };
  assert.equal(youtube.registered, true);
  // An address the platform refuses is refused, and nothing is left behind.
  await assert.rejects(client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "http://127.0.0.1/feed.xml" } }), { code: "host.source.configuration" });
  assert.equal(sources(), before + 2);
});

// RAC-492 .. RAC-518 (4e-2b): a Runtime Feed pulls a public source through the platform, names and holds every body before it is written,
// commits the result as one write, and gives the bodies back when the source's history is deleted.
// 4c-4: an account source is pulled with the person's bound account, so a sync also holds connections:use and sources:pull_connector,
// and records a source that needs the person in the Inbox.
const CONNECTOR = ["connections:use", "sources:pull_connector"];
const SYNC = [...WRITE, "evidence:collect", "sources:pull_public_feed", "sources:pull_query", "sources:read_repository", ...CONNECTOR, "attention:write", "artifact:write", "judgments:write"];
/**
 * Deleting a source also removes its items' Inbox entries and links to Goals, so the call holds what those ledgers ask; it gives its
 * bodies back in the platform's evidence ledger, which only an action that declares `evidence:collect` may do (S-98, batch 109).
 */
const DELETE = [...DESCRIBE, "attention:write", "context-ledger:write", "connections:use", "evidence:collect"];
const feedXml = (entries: Array<{ id: string; title: string }>) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Runtime feed</title><link>https://example.com/</link>${entries.map(entry => `
  <item><guid>https://example.com/posts/${entry.id}</guid><title>${entry.title}</title><link>https://example.com/posts/${entry.id}</link>
  <description>Body of ${entry.title} for the runtime sync test.</description><pubDate>Sat, 30 Aug 2026 08:00:00 GMT</pubDate></item>`).join("")}</channel></rss>`;

async function syncing(t: TestContext, options: { custom?: boolean; ledger?: boolean; clock?: boolean; goals?: readonly string[] } = {}) {
  const fetched: string[] = [], feeds = new Map<string, string>();
  if (options.custom) scriptRssNetwork(t, feeds, fetched);
  const fetch = async (input: string | URL) => {
    fetched.push(String(input));
    const body = feeds.get(String(input));
    return body ? new Response(body, { status: 200, headers: { "content-type": "application/rss+xml" } }) : new Response("missing", { status: 404 });
  };
  const f = await platform(t, { fetch, ledger: options.ledger ?? true, ...(options.clock ? { clock: true } : {}), ...(options.goals ? { goals: options.goals } : {}) });
  const catalogEntry = listTestFeedSourceCatalog()[0]!;
  const entry = options.custom ? { ...catalogEntry, feed_url: "https://example.com/held.xml" } : catalogEntry;
  feeds.set(entry.feed_url, feedXml([{ id: "one", title: "First" }, { id: "two", title: "Second" }]));
  const registered = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, options.custom ? { kind: "configured", integration_id: "custom-rss", values: { feed_url: entry.feed_url } } : { kind: "configured", integration_id: "custom-rss", preset_id: entry.id, values: {} }) as { source: { source_id: string } };
  const sourceId = registered.source.source_id;
  const sourceEvents = (type: string) => f.count(`SELECT count(*) AS n FROM events WHERE object_type = '${FEED_PLUGIN_ID}:feed_source' AND object_id = ? AND type = ? AND actor_id = ?`, sourceId, `${FEED_PLUGIN_ID}:feed_source.${type}`, OWNER);
  /** The bodies the source's runs name, whatever state each run is in. */
  const named = () => (f.feedDb.prepare("SELECT receipt_json AS receipt FROM feed_source_runs WHERE source_id = ?").all(sourceId) as Array<{ receipt: string | null }>)
    .flatMap(row => { const refs = row.receipt ? (JSON.parse(row.receipt) as { content_refs?: string[] }).content_refs : undefined; return refs ?? []; });
  return { ...f, fetched, feeds, entry, sourceId, sourceEvents, named };
}

test("QEA-68 a Runtime Feed registers and pulls a YouTube channel through SourcePull and pulls it again without duplicating the item or its body", async t => {
  const fetched: string[] = [];
  const url = "https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv";
  const f = await platform(t, { ledger: true, fetch: async input => {
    fetched.push(String(input));
    assert.equal(String(input), url);
    return new Response(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <id>yt:channel:UCabcdefghijklmnopqrstuv</id><title>Channel</title><updated>2026-08-30T08:00:00Z</updated>
      <entry><id>yt:video:video-one</id><yt:videoId>video-one</yt:videoId><title>Channel update</title>
      <link rel="alternate" href="https://www.youtube.com/watch?v=video-one"/><published>2026-08-30T08:00:00Z</published>
      <updated>2026-08-30T08:00:00Z</updated><summary>Retained channel update body.</summary></entry></feed>`,
    { headers: { "content-type": "application/atom+xml" } });
  } });
  const registered = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "youtube-channel", values: { channel_id: "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv" } }) as unknown as { source: { source_id: string; config: { values: { channel_id: string } } } };
  assert.equal(registered.source.config.values.channel_id, "UCabcdefghijklmnopqrstuv");
  const input = { source_id: registered.source.source_id, idempotency_key: "youtube-original-pull" };
  const result = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, input) as { created: number; replayed: boolean; run: { phase: string; outcome: string } };
  assert.deepEqual([result.created, result.replayed, result.run.phase, result.run.outcome], [1, false, "terminal", "completed"]);
  const counts = () => [f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", input.source_id),
    f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ?", input.source_id), f.holds().length, fetched.length];
  assert.deepEqual(counts(), [1, 1, 1, 1]);
  assert.ok(f.bodies().has(f.holds()[0]!.content_ref), "the actual retained body exists");
  const replay = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, input) as { replayed: boolean; created: number };
  assert.deepEqual([replay.replayed, replay.created], [true, 0]);
  assert.deepEqual(counts(), [1, 1, 1, 1], "replaying the original idempotency key neither fetches nor writes again");
  const again = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: registered.source.source_id }) as { replayed: boolean; created: number };
  assert.deepEqual([again.replayed, again.created], [false, 0]);
  assert.deepEqual(fetched, [url, url]);
  assert.deepEqual(counts(), [1, 2, 1, 2], "pulling again brings nothing in twice");
});

test("RAC-518 a Runtime Feed pulls a public source through the platform: one write for the items, the run and the event, and every body held before it was written", async t => {
  const f = await syncing(t);
  const items = () => f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId);
  const synced = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId }) as { created: number; deduped: number; replayed: boolean; run: { phase: string; outcome: string } };
  assert.deepEqual([synced.created, synced.deduped, synced.replayed, synced.run.phase, synced.run.outcome], [2, 0, false, "terminal", "completed"]);
  assert.equal(items(), 2);
  assert.deepEqual([f.sourceEvents("sync_started"), f.sourceEvents("sync_completed")], [1, 1], "the journal names the caller, not the Host");
  assert.equal(f.holds().length, 2, "the Home's ledger holds both bodies for this project's source");
  assert.ok(f.holds().every(hold => hold.project_id === DEMO_PROJECT_ID && hold.source_id === f.sourceId));
  assert.deepEqual([...f.named()].sort(), f.holds().map(hold => hold.content_ref).sort(), "the run names exactly the bodies the ledger holds");
  const bodies = f.bodies();
  for (const hold of f.holds()) assert.ok(bodies.has(hold.content_ref), "the held body exists");
  const { item_id } = f.feedDb.prepare("SELECT item_id FROM feed_items WHERE source_id = ? LIMIT 1").get(f.sourceId) as { item_id: string };
  const material = await f.client.invoke(caller([...BODIES, "connections:use"]).context, feedInboxActions.material, { item_id }) as { published_at: string | null };
  assert.equal(material.published_at, "2026-08-30T08:00:00.000Z", "the date the feed gave, not the time of this pull");
  // Pulling the same feed again finds the same items and holds nothing new.
  const second = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId }) as { created: number; deduped: number };
  assert.deepEqual([second.created, second.deduped, items(), f.holds().length], [0, 2, 2, 2]);
});

test("RAC-518 a source that cannot be read ends the run failed, and a pull the ledger refuses ends it interrupted with nothing half written", async t => {
  const down = await syncing(t);
  down.feeds.delete(down.entry.feed_url);
  const failed = await down.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: down.sourceId }) as { run: { phase: string; outcome: string; error_code: string } };
  assert.deepEqual([failed.run.phase, failed.run.outcome, failed.run.error_code], ["terminal", "failed", "provider_unavailable"]);
  assert.equal(down.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", down.sourceId), 0);
  assert.deepEqual(down.holds(), [], "no body was written, so none is held");
  // Without the Home's ledger a body cannot be held, so none is written: the pull stops, and the run says it did not finish.
  const refused = await syncing(t, { ledger: false });
  refused.feeds.set(refused.entry.feed_url, feedXml([{ id: "never", title: "A body no ledger would hold" }]));
  await assert.rejects(refused.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: refused.sourceId }), { code: "feed.source_sync_interrupted" });
  assert.equal(refused.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ? AND phase = 'interrupted'", refused.sourceId), 1);
  assert.equal(refused.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", refused.sourceId), 0);
  assert.equal(refused.sourceEvents("sync_interrupted"), 1);
  const bodies = refused.bodies();
  assert.ok(refused.named().length > 0, "the run names the body before it is held");
  for (const ref of refused.named()) assert.equal(bodies.has(ref), false, "a body the ledger refused was never written");
});

test("RAC-518 a caller revoked at any point leaves every held body named by a run, and a pull that completes is complete", async t => {
  const f = await syncing(t);
  const probe = caller(SYNC);
  await f.client.invoke(probe.context, feedSourceActions.sync, { source_id: f.sourceId });
  const asked = probe.checks();
  assert.ok(asked >= 6, "a sync asks its caller many times: " + asked);
  let refused = 0, completed = 0;
  // An interrupted predecessor adds authority checks when its orphaned holds are reclaimed, and when what it brought in is judged.
  for (let from = 1; from <= asked + 2 || (!completed && from < asked * 4); from += 3) {
    f.feeds.set(f.entry.feed_url, feedXml([{ id: `sweep-${from}-a`, title: `Sweep ${from} a` }, { id: `sweep-${from}-b`, title: `Sweep ${from} b` }]));
    const outcome = await f.client.invoke(caller(SYNC, from).context, feedSourceActions.sync, { source_id: f.sourceId }).then(() => "done" as const, () => "refused" as const);
    if (outcome === "done") completed += 1; else refused += 1;
    const named = new Set(f.named());
    for (const hold of f.holds()) assert.ok(named.has(hold.content_ref), `a body held after revocation at check ${from} is named by a run`);
  }
  assert.ok(refused >= 1 && completed >= 1, `the sweep reached both sides (refused ${refused}, completed ${completed})`);
});

const pullRecords = (f: Awaited<ReturnType<typeof syncing>>) => f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ?", f.sourceId);

test("D0117 RAC-518 deleting a source with its local history gives its bodies and runs back, and the commit records it", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const refs = f.holds().map(hold => hold.content_ref), bodies = f.bodies();
  assert.equal(refs.length, 2);
  assert.ok(pullRecords(f) > 0, "the pull left its run");
  // D0117: seed both payload revisions and a different source, then exercise the real delete action.
  const signals = new SignalsModule(fromProjectConnection(f.feedDb));
  const draft = { project_id: DEMO_PROJECT_ID, source_id: f.sourceId, provider_dedupe_id: "history-probe", kind: "update", occurred_at: "2026-11-08T00:00:00.000Z", observed_at: "2026-11-08T00:00:00.000Z", payload: { title: "first" }, raw_event_id: "raw-history-probe", adapter: { plugin_id: "5079f23d-b962-4eb2-bc95-a97949994d1c" }, provenance: {} };
  const signal = signals.commands.submitDraft(draft).signal;
  signals.commands.submitDraft({ ...draft, payload: { title: "second" } });
  const other = signals.commands.submitDraft({ ...draft, source_id: "other-source" }).signal;
  assert.equal(f.count("SELECT count(*) AS n FROM signal_revisions WHERE signal_id = ?", signal.signal_id), 2);
  const deleted = await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id: f.sourceId, history_decision: "delete_local_history" }) as { history_decision: string };
  assert.equal(deleted.history_decision, "delete_local_history");
  assert.deepEqual(f.holds(), [], "the ledger holds nothing of the deleted source");
  for (const ref of refs) assert.ok(!bodies.has(ref), "a body nobody else holds is gone");
  assert.equal(pullRecords(f), 0, "and the runs of its pulls");
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 0);
  for (const table of ["signals", "signal_events"]) assert.equal(f.count(`SELECT count(*) AS n FROM ${table} WHERE source_id = ?`, f.sourceId), 0, table);
  assert.equal(f.count("SELECT count(*) AS n FROM signal_revisions WHERE signal_id = ?", signal.signal_id), 0, "signal payload revisions go with local history");
  assert.equal(signals.query.get(DEMO_PROJECT_ID, other.signal_id).source_id, "other-source", "another source remains intact");
  assert.equal(f.sourceEvents("deleted"), 1);
  assert.equal(f.sourceEvents("history_released"), 1, "what the release found is recorded with the deletion");
});

test("RAC-518 deleting a source that keeps its local history keeps its items, its bodies with their holds, and its runs", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const holds = f.holds(), records = pullRecords(f), items = () => f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId);
  const kept = items();
  assert.ok(holds.length === 2 && records > 0 && kept === 2);
  const deleted = await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id: f.sourceId, history_decision: "retain_history" }) as { history_decision: string };
  assert.equal(deleted.history_decision, "retain_history");
  assert.equal(items(), kept, "the items stay as the record they were");
  assert.deepEqual(f.holds(), holds, "the ledger still holds every body");
  const bodies = f.bodies();
  for (const hold of holds) assert.ok(bodies.has(hold.content_ref), "and every body stays");
  assert.equal(pullRecords(f), records, "the runs stay");
  assert.deepEqual([f.sourceEvents("deleted"), f.sourceEvents("history_released")], [1, 0], "nothing records a release that did not happen");
});

// FI-C-06 & F-pm3-05: deleting local history holds the source's sync lease, commits the project deletion first (so a revoked or failed
// commit never removes live disk bodies), and only then releases Home holds and disk bodies; a post-commit Home ledger failure preserves
// extra holds (superset invariant) and records `complete: false`.
test("FI-C-06 F-pm3-05 deleting local history guards against revoked commits and in-flight syncs, commits before releasing Home holds, and records incomplete post-commit releases", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const holds = f.holds(), refs = holds.map(hold => hold.content_ref), bodies = f.bodies();
  assert.equal(refs.length, 2);
  const live = () => f.count("SELECT count(*) AS n FROM feed_sources WHERE source_id = ? AND json_extract(config_json, '$._molis_work_lifecycle.deleted_at') IS NULL", f.sourceId);
  const rows = () => [f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ?", f.sourceId)];
  const kept = rows();
  assert.ok(kept[0]! > 0 && kept[1]! > 0);
  const remove = (who = caller(DELETE)) => f.client.invoke(who.context, feedSourceActions.delete, { source_id: f.sourceId, history_decision: "delete_local_history" });

  // 1. Caller revoked before commit: neither the project rows nor any Home hold/disk body is removed.
  await assert.rejects(remove(caller(DELETE, 1)), { code: "actions.forbidden" });
  assert.equal(live(), 1, "a revoked deletion leaves the source live");
  assert.deepEqual(rows(), kept, "its items and runs stay");
  assert.deepEqual(f.holds(), holds, "Home holds are untouched when the commit never happens");
  for (const ref of refs) assert.ok(bodies.has(ref), "no body went");
  assert.deepEqual([f.sourceEvents("deleted"), f.sourceEvents("history_released")], [0, 0], "nothing records a refused deletion");

  // 2. Concurrent pull in flight: delete_local_history acquires the source sync lease and refuses to race the pull.
  const syncEntered = Promise.withResolvers<void>(), syncRelease = Promise.withResolvers<void>();
  t.after(() => syncRelease.resolve());
  f.feeds.set(f.entry.feed_url, feedXml([{ id: "one", title: "First" }, { id: "two", title: "Second" }, { id: "three", title: "Third" }]));
  f.pauseLedger(() => { syncEntered.resolve(); return syncRelease.promise; });
  const inFlight = f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  await syncEntered.promise;
  await assert.rejects(remove(), { code: "feed.source_sync_interrupted" });
  assert.equal(live(), 1, "a concurrent pull keeps the source intact until its lease finishes");
  syncRelease.resolve();
  await inFlight;
  const holdsAfterSync = f.holds(), refsAfterSync = holdsAfterSync.map(hold => hold.content_ref);
  assert.equal(refsAfterSync.length, 3);

  // 3. Home ledger fails AFTER commit: deletion stays committed, holds/bodies remain intact (superset invariant), and history_released records complete: false.
  f.breakLedger();
  await remove();
  assert.equal(live(), 0, "the deletion committed before releasing Home holds");
  assert.deepEqual(rows(), [0, 0], "the source's items and runs are gone");
  assert.deepEqual(f.holds(), holdsAfterSync, "failed post-commit release leaves extra holds rather than dangling references");
  for (const ref of refsAfterSync) assert.ok(bodies.has(ref), "failed post-commit release keeps every disk body intact");
  assert.deepEqual([f.sourceEvents("deleted"), f.sourceEvents("history_released")], [1, 1], "deletion and incomplete release are each recorded once");
  const releaseEvent = f.feedDb.prepare(
    `SELECT payload_json FROM events WHERE object_type = '${FEED_PLUGIN_ID}:feed_source' AND object_id = ? AND type = '${FEED_PLUGIN_ID}:feed_source.history_released'`,
  ).get(f.sourceId) as { payload_json: string } | undefined;
  assert.ok(releaseEvent);
  assert.equal((JSON.parse(releaseEvent.payload_json) as { complete?: boolean }).complete, false);
  await assert.rejects(remove(), { code: "feed.source_not_found" });
});

/** A stand-in for a platform handle: only the members these cases exercise, the rest absent. */
const standIn = <T extends object>(members: Partial<Record<keyof T, unknown>>): T => members as T;

/** A transaction as the platform's client runs it, with the Feed ports bound for the length of its synchronous body. */
function fakes() {
  const log: string[] = [];
  let bound = false;
  const transaction = standIn<PluginDatabaseTransaction>({});
  const database = standIn<PluginDatabase>({ transaction: async (body: (tx: PluginDatabaseTransaction) => unknown, options?: PluginWriteOptions) => {
    await options?.before?.(); log.push("begin");
    try { const result = body(transaction); if (result instanceof Promise) throw new Error("the body must be synchronous"); log.push("commit"); return result; }
    catch (error) { log.push("rollback"); throw error; }
  } });
  const ports = { within: <T>(_tx: PluginDatabaseTransaction, actorId: string, body: () => T): T => {
    log.push("actor:" + actorId); bound = true;
    try { return body(); } finally { bound = false; }
  } };
  const write = (what: string) => { if (!bound) throw new ActionError("actions.execution_failed", "Feed wrote outside a write transaction", { text_key: "" }); log.push("write:" + what); };
  const command: ActionDefinition = { capability_id: "t.command", operation: "command", action: standIn<ActionDefinition["action"]>({}) };
  const query: ActionDefinition = { capability_id: "t.query", operation: "query", action: standIn<ActionDefinition["action"]>({}) };
  const context = standIn<ActionExecutionContext>({ actor_id: "person", audit_actor_id: "audited", beforeEffect: async () => { log.push("before"); } });
  return { log, database, ports, write, command, query, context, bound: () => bound };
}

test("RAC-509 writing() commits a handler's synchronous part after beforeEffect, in the caller's name, and leaves queries alone", async () => {
  const { log, database, ports, write, command, query, context, bound } = fakes();
  const writer = createFeedWriter(database, ports);
  const [wrapped, read] = writer.writing([command, query], [
    { capability_id: "t.command", handle: () => { write("one"); return "done"; } },
    { capability_id: "t.query", handle: () => bound() },
  ]) as [ActionHandlerBinding, ActionHandlerBinding];
  assert.equal(await wrapped.handle(context, {}), "done");
  assert.deepEqual(log, ["before", "begin", "actor:audited", "write:one", "commit"]);
  assert.equal(await read!.handle(context, {}), false, "a query runs outside every transaction");
});

test("RAC-509 writing() does not let a handler write after it awaited; what it did before is already committed, what it tries after fails", async () => {
  const { log, database, ports, write, command, context } = fakes();
  const [wrapped] = createFeedWriter(database, ports).writing([command], [{ capability_id: "t.command", handle: () => {
    write("first"); return Promise.resolve().then(() => { write("second"); return "unreachable"; });
  } }]);
  await assert.rejects(wrapped!.handle(context, {}) as Promise<unknown>, { code: "actions.execution_failed" });
  assert.deepEqual(log, ["before", "begin", "actor:audited", "write:first", "commit"]);
});

test("RAC-509 writing() rolls back what a handler wrote when it fails in its synchronous part, and surfaces nothing unobserved", async () => {
  const { log, database, ports, write, command, context } = fakes();
  const [wrapped] = createFeedWriter(database, ports).writing([command], [{ capability_id: "t.command", handle: () => { write("first"); throw new ActionError("feed.invalid_transition", "refused", { text_key: "" }); } }]);
  await assert.rejects(wrapped!.handle(context, {}) as Promise<unknown>, { code: "feed.invalid_transition" });
  assert.deepEqual(log, ["before", "begin", "actor:audited", "write:first", "rollback"]);
});

test("F-pm3-07 writing() rejects AsyncFunction command handlers and rolls back synchronous failures in feed.items.inbox and feed.items.admit", async () => {
  const { log, database, ports, write, command, context } = fakes();
  assert.throws(
    () => createFeedWriter(database, ports).writing([command], [{ capability_id: "t.command", handle: async () => "bad" }]),
    { code: "actions.execution_failed" },
  );
  const fakeFeed = standIn<FeedApplication>({
    getFeedItem: () => ({ item_id: "item-1", revision: 1, disposition: "unread" }),
    ensureInboxEntryForFeedItem: () => {
      write("ensure");
      return { entry: { entry_id: "entry-1", status: "done", revision: 1 }, created: false };
    },
    setInboxEntryStatus: () => {
      throw new ActionError("feed.invalid_transition", "reopen refused", { text_key: "" });
    },
    flushPendingInboxJudgments: async () => {
      assert.fail("judgment must not run after failed admission");
    },
  });

  const itemBinding = createFeedItemHandlers(fakeFeed, DEMO_PROJECT_ID, { inboxActive: () => false })
    .find(binding => binding.capability_id === feedItemActions.inbox.capability_id)!;
  const [wrappedInbox] = createFeedWriter(database, ports).writing([feedItemActions.inbox], [itemBinding]);
  await assert.rejects(
    wrappedInbox!.handle(context, { item_id: "item-1" }) as Promise<unknown>,
    { code: "feed.invalid_transition" },
  );
  assert.deepEqual(log, ["before", "begin", "actor:audited", "write:ensure", "rollback"]);

  log.length = 0;
  const admitBinding = createFeedInboxHandlers(fakeFeed, DEMO_PROJECT_ID, {
    hydrate: async item => item,
    authorize: async () => ({ authorized: true }),
  }).find(binding => binding.capability_id === feedInboxActions.admit.capability_id)!;
  const [wrappedAdmit] = createFeedWriter(database, ports).writing([feedInboxActions.admit], [admitBinding]);
  await assert.rejects(
    wrappedAdmit!.handle(standIn<ActionExecutionContext>({ ...context, audience: "workflow" }), { item_id: "item-1" }) as Promise<unknown>,
    { code: "feed.invalid_transition" },
  );
  assert.deepEqual(log, ["before", "begin", "actor:audited", "write:ensure", "rollback"]);
});

/** Makes a source's next pull due: its plan is moved back. */
const dueNow = (feedDb: SqliteDatabase, sourceId: string) =>
  feedDb.prepare("UPDATE feed_sources SET schedule_json = json_set(schedule_json, '$.next_pull_at', ?) WHERE source_id = ?").run(new Date(Date.now() - 60_000).toISOString(), sourceId);
/** A scheduled pull may also tell the person what it brought in. */
const WAKE = [...SYNC, "notifications:write"];
/** The same call as Feed makes when the platform wakes it: only Feed itself pulls a source on its plan. */
const asFeed = (context: ActionCallContext): ActionCallContext => ({ ...context, audience: "plugin", principal: { kind: "plugin", plugin_uuid: FEED_PLUGIN_ID } });

test("RAC-518 a research library is read through the platform: one item per published package, and the same package again is not new", async t => {
  const files = new Map<string, string>(), calls: Array<readonly string[]> = [];
  publishLibrary(files);
  repositoryDns(t, "93.184.216.34");
  const f = await platform(t, { git: libraryGit(files, calls) });
  const registered = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "research-library", values: { repository: "fixture/research", research_source: "observations" } }) as { source: { source_id: string } };
  const sourceId = registered.source.source_id;
  const sync = () => f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: sourceId }) as Promise<{ created: number; deduped: number; replayed: boolean; run: { outcome: string } }>;
  const first = await sync();
  assert.deepEqual([first.created, first.deduped, first.replayed, first.run.outcome], [1, 0, false, "completed"]);
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", sourceId), 1);
  assert.ok(calls.length > 0, "the platform's reader ran Git, not the plugin");
  const again = await sync();
  assert.deepEqual([again.created, again.deduped], [0, 1], "an unchanged package is not a new item");
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", sourceId), 1);
  // A library that cannot be read ends the run interrupted and leaves the source in error, with nothing half written.
  files.clear();
  await assert.rejects(sync(), { code: "feed.source_sync_interrupted" });
  assert.equal(f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ? AND phase = 'interrupted'", sourceId), 1);
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", sourceId), 1);
});

// FI-C-04 (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §13): a research package's material is its library's
// inline text, not a body of the Home's evidence store, so no read of the item asks the evidence store for it. Each read action gives the
// package's text after a real Runtime sync, the next rule preview sees it too, and a caller revoked is still refused.
test("FI-C-04 an item synced from a research library is read by every read action, with its library's text and its reference left as synced", async t => {
  const files = new Map<string, string>();
  publishLibrary(files);
  repositoryDns(t, "93.184.216.34");
  const f = await platform(t, { git: libraryGit(files) });
  const { source: { source_id: sourceId } } = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "research-library", values: { repository: "fixture/research", research_source: "observations" } }) as { source: { source_id: string } };
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: sourceId });
  const { item_id: itemId } = f.feedDb.prepare("SELECT item_id FROM feed_items WHERE source_id = ?").get(sourceId) as { item_id: string };
  const text = "One verifiable finding", read = (permissions: readonly string[] = BODIES) => caller(permissions).context;
  const { item } = await f.client.invoke(read(), feedQueryActions.item, { item_id: itemId });
  assert.ok(item.body?.includes(text), `the item carries the package's text: ${item.body}`);
  assert.deepEqual(item.materials.map(material => [material.content_ref === null, material.content_available, Boolean(material.preview?.includes(text))]), [[true, false, true]],
    "the material is the library's, as the sync recorded it");
  const snapshot = await f.client.invoke(read(), feedQueryActions.snapshot, {}) as unknown as { items: Array<{ item_id: string; body: string | null }> };
  assert.equal(snapshot.items.find(row => row.item_id === itemId)?.body, null, "FBR-02: directory pages never hydrate article bodies; the exact item/content readers above and below retain them");
  assert.ok((await f.client.invoke(read(), feedContentActions.read, { item_id: itemId }) as { body: string }).body.includes(text));
  assert.ok((await f.client.invoke(read(), feedSubjectAction, { subject_id: itemId }) as { content: string }).content.includes(text));
  const preview = await f.client.invoke(read(), feedRuleActions.preview, { source_id: sourceId, contains: "verifiable" }) as { samples: Array<{ item_id: string; matched: boolean }> };
  assert.deepEqual(preview.samples.map(sample => [sample.item_id, sample.matched]), [[itemId, true]], "the next rule read matches the package's text");
  // Not asking the evidence store does not skip the call's own checks.
  await assert.rejects(f.client.invoke(caller(BODIES, 1).context, feedQueryActions.item, { item_id: itemId }), { code: "actions.forbidden" });
});

test("RAC-518 the platform's clock wakes Feed at each source's own time, stays idle without auto-pull sources, and pulls what is due", async t => {
  const f = await syncing(t, { clock: true });
  const wakeEntries = () => f.due!.entries({ partition_id: DEMO_PROJECT_ID }).items.filter(entry => entry.plugin_id === FEED_PLUGIN_ID);
  // With only manual sources, Feed registers no wakeup entry so the project can idle-sleep.
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(wakeEntries(), [], "Feed leaves no wake entry when no source needs auto-pull");
  assert.equal(f.due!.next(), null);
  const scheduled = await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, {
    source_id: f.sourceId, mode: "interval", enabled: true, interval_minutes: 30,
  }) as { source: { schedule: { mode: "interval"; next_pull_at: string } } };
  const firstDue = scheduled.source.schedule.next_pull_at;
  assert.ok(Date.parse(firstDue) > Date.now() + 2 * 30_000, "the scheduled due time is well beyond two scheduler rounds");
  assert.equal(wakeEntries().length, 1, "scheduling a source registers one exact due entry");
  assert.equal(wakeEntries()[0]!.due_at, firstDue);
  assert.equal(f.due!.next(), firstDue);
  // Ticking before the due time does not wake Feed.
  assert.deepEqual(await f.fireDue(new Date(Date.now() + 60_000)), { invoked: 0, failed: 0, skipped: 0 });
  const woke = await f.fireDue(new Date(Date.parse(firstDue) + 1));
  assert.deepEqual([woke.invoked, woke.failed], [1, 0]);
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 2, "the wakeup pulled the due source as the plugin");
  assert.equal(f.holds().length, 2, "the bodies it pulled are held in the Home's ledger like any other pull");
  const nextSchedule = JSON.parse((f.feedDb.prepare("SELECT schedule_json FROM feed_sources WHERE source_id = ?").get(f.sourceId) as { schedule_json: string }).schedule_json) as { next_pull_at: string };
  assert.ok(Date.parse(nextSchedule.next_pull_at) > Date.parse(firstDue), "the source's next pull advanced");
  assert.equal(wakeEntries().length, 1, "one next wake entry is armed immediately after the pull");
  assert.equal(f.due!.next(), nextSchedule.next_pull_at);
});

/** What the person has been told by Feed: what counts now, and everything they can still find. */
const told = (home: string) => withPersonNotices(home, true, notices => ({
  now: notices.all.current().map(({ channel_id, level, content }) => {
    const args = (content.text as { args?: Array<{ name: string; text?: string; number?: number }> }).args, arg = (name: string) => args?.find(one => one.name === name);
    return { channel_id, level, open: content.open?.id, tab: content.open?.title, source: arg("source")?.text, count: arg("count")?.number, body: (content.detail as { literal?: string } | undefined)?.literal };
  }),
  listed: notices.all.current().length + notices.all.earlier(null, 50).items.length,
}))!;
/** A followed source with an account of what each scheduled pull finds; `wake` is the platform's clock coming for it. */
async function followed(t: TestContext) {
  const f = await syncing(t);
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id: f.sourceId, mode: "interval", enabled: true, interval_minutes: 30 });
  const entries = [{ id: "one", title: "First" }, { id: "two", title: "Second" }];
  return { ...f, name: (f.feedDb.prepare("SELECT name FROM feed_sources WHERE source_id = ?").get(f.sourceId) as { name: string }).name,
    publish(...titles: string[]) { for (const title of titles) entries.unshift({ id: title.toLowerCase().replaceAll(" ", "-"), title }); f.feeds.set(f.entry.feed_url, feedXml(entries)); },
    async wake() { dueNow(f.feedDb, f.sourceId); return await f.client.invoke(asFeed(caller(WAKE).context), feedSourceActions.wake, { source_id: f.sourceId, due_at: new Date().toISOString() }); },
    sync: () => f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId }),
    async read(title: string) {
      const { item_id } = f.feedDb.prepare("SELECT item_id FROM feed_items WHERE source_id = ? AND title = ?").get(f.sourceId, title) as { item_id: string };
      await f.client.invoke(caller(WRITE).context, feedItemActions.read, { item_id });
    } };
}

test("new mail: a source's first pull says nothing, and what later pulls bring is one notification that counts what is unread", async t => {
  const f = await followed(t);
  assert.deepEqual(await f.wake(), { outcome: "completed" });
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 2);
  assert.deepEqual(told(f.home), { now: [], listed: 0 }, "what was there before the person followed it is not new mail");
  await f.wake();
  assert.equal(told(f.home).listed, 0, "a pull that brings nothing says nothing");
  f.publish("Third");
  await f.wake();
  const one = { channel_id: "new-mail", level: "gentle", open: f.sourceId, tab: f.name, source: f.name };
  assert.deepEqual(told(f.home), { now: [{ ...one, count: 1, body: "Third" }], listed: 1 });
  f.publish("Fourth", "Fifth");
  await f.wake();
  const { now: [grown], listed } = told(f.home);
  assert.deepEqual([listed, grown!.count, grown!.open], [1, 3, f.sourceId], "the same batch stays one notification, with the new number");
});

test("new mail: it goes once the batch is read, and the next one is told again even in the same words", async t => {
  const f = await followed(t);
  await f.wake();
  f.publish("Build failed");
  await f.wake();
  await f.read("Build failed");
  assert.deepEqual(told(f.home), { now: [], listed: 0 }, "the older messages stay unread and do not keep it");
  assert.equal(f.count("SELECT count(*) AS n FROM feed_new_mail"), 0);
  f.publish("Second build failed", "Third build failed");
  await f.wake();
  assert.equal(told(f.home).now[0]?.count, 2);
  // One of the two is opened: the person has seen that notification, so what comes next is counted by itself.
  await f.read("Second build failed");
  assert.deepEqual([told(f.home).listed, told(f.home).now[0]?.count], [1, 2], "one is still unread");
  f.publish("Fourth build failed", "Fifth build failed");
  await f.wake();
  assert.deepEqual([told(f.home).listed, told(f.home).now.map(notice => notice.count)], [1, [2]], "the same number again is still news, and one source never has two");
  await f.client.invoke(caller([...WRITE, "attention:write"]).context, feedItemActions.disposition, { item_id: (f.feedDb.prepare("SELECT item_id FROM feed_items WHERE title = 'Fourth build failed'").get() as { item_id: string }).item_id, disposition: "archived" });
  await f.read("Fifth build failed");
  assert.equal(told(f.home).listed, 0, "filing a message away finishes it too");
});

test("new mail: pausing or deleting the source takes it down, and a pull the person asks for tells nobody", async t => {
  const f = await followed(t);
  await f.sync();
  f.publish("Third");
  await f.sync();
  assert.equal(told(f.home).listed, 0, "the person is looking at what they pulled");
  const enabled = (on: boolean) => f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: f.sourceId, enabled: on });
  f.publish("Fourth");
  await f.wake();
  assert.deepEqual(told(f.home).now.map(notice => notice.count), [1], "and is not told of it later either");
  await enabled(false);
  assert.equal(told(f.home).listed, 0, "paused");
  await enabled(true);
  f.publish("Fifth");
  await f.wake();
  assert.deepEqual(told(f.home).now.map(notice => notice.count), [1]);
  await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id: f.sourceId, history_decision: "retain_history" });
  assert.equal(told(f.home).listed, 0, "deleted, with its messages kept");
});

test("new mail: what another device read, or paused, is taken down without a call here", async t => {
  const f = await followed(t);
  await f.wake();
  f.publish("Third");
  await f.wake();
  assert.equal(told(f.home).listed, 1);
  f.feedDb.prepare("UPDATE feed_items SET read_at = ? WHERE title = 'Third'").run(new Date().toISOString());
  await connectionChanged(f);
  await until(() => told(f.home).listed === 0, "the kept job took it down");
});

test("new mail: a source pointed at another address, or connected again after a disconnect, starts over", async t => {
  const f = await syncing(t, { custom: true });
  const lastPull = () => (f.feedDb.prepare("SELECT last_sync_at FROM feed_sources WHERE source_id = ?").get(f.sourceId) as { last_sync_at: string | null }).last_sync_at;
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  assert.ok(lastPull());
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: f.sourceId, enabled: false });
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: f.sourceId, enabled: true });
  assert.ok(lastPull(), "a pause keeps its place");
  // The settings form sends the address along with a new name.
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.update, { source_id: f.sourceId, name: "Renamed", description: "", values: { feed_url: f.entry.feed_url } });
  assert.ok(lastPull(), "so does a new name");
  // One synced from another device comes without its address, and takes the one the person gives it here.
  const { config_json } = f.feedDb.prepare("SELECT config_json FROM feed_sources WHERE source_id = ?").get(f.sourceId) as { config_json: string };
  f.feedDb.prepare("UPDATE feed_sources SET config_json = '{}' WHERE source_id = ?").run(f.sourceId);
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.update, { source_id: f.sourceId, values: { feed_url: f.entry.feed_url } });
  assert.deepEqual(JSON.parse((f.feedDb.prepare("SELECT config_json FROM feed_sources WHERE source_id = ?").get(f.sourceId) as { config_json: string }).config_json), JSON.parse(config_json));
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const elsewhere = "https://example.com/elsewhere.xml";
  f.feeds.set(elsewhere, feedXml([{ id: "old-a", title: "Old A" }, { id: "old-b", title: "Old B" }]));
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.update, { source_id: f.sourceId, values: { feed_url: elsewhere } });
  assert.equal(lastPull(), null, "this address was never pulled");
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id: f.sourceId, mode: "interval", enabled: true, interval_minutes: 30 });
  dueNow(f.feedDb, f.sourceId);
  assert.deepEqual(await f.client.invoke(asFeed(caller(WAKE).context), feedSourceActions.wake, { source_id: f.sourceId, due_at: new Date().toISOString() }), { outcome: "completed" });
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 4);
  assert.equal(told(f.home).listed, 0);
});

test("RAC-518 only the platform's clock or Feed itself wakes Feed's sources: another plugin, or the person, asking to wake it is refused and nothing is pulled", async t => {
  const f = await syncing(t, { clock: true });
  const wake = feedManifest.actions!.find(action => action.capability_id === "feed.sources.wake")!;
  const scheduled = await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id: f.sourceId, mode: "interval", enabled: true, interval_minutes: 30 }) as { source: { schedule: { next_pull_at: string } } };
  const input = { source_id: f.sourceId, due_at: scheduled.source.schedule.next_pull_at };
  const before = f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId);
  const other = { ...caller(CONFIGURE).context, audience: "plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: "5f0c1c55-0000-4000-8000-000000000001" } };
  await assert.rejects(f.client.invoke(other, wake, input), { code: "actions.forbidden" }, "another plugin cannot wake Feed");
  await assert.rejects(f.client.invoke({ ...caller(CONFIGURE).context, audience: "plugin" }, wake, input), { code: "actions.forbidden" }, "nor the person, through the plugin audience");
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), before, "a refused wake pulls nothing");
  assert.equal(wake.action.execution?.timeout_ms, undefined, "P1-92: feed.sources.wake has no wall-clock timeout_ms kill");
});

test("BL-feed-precise-wakeup keeps one entry for each source that is pulled on its own across source create, schedule, update, pause, resume, disable, delete, and manual mode", async t => {
  const f = await syncing(t, { clock: true });
  const second = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/second-feed.xml" }, name: "Second Feed" }) as { source: { source_id: string } };
  const enabledWake = () => f.due!.entries({ partition_id: DEMO_PROJECT_ID }).items.filter(entry => entry.plugin_id === FEED_PLUGIN_ID);
  assert.equal(f.due!.next(), null);

  const far = await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, {
    source_id: f.sourceId, mode: "interval", enabled: true, interval_minutes: 60,
  }) as { source: { schedule: { next_pull_at: string } } };
  const farDue = far.source.schedule.next_pull_at;
  assert.equal(f.due!.next(), farDue);
  assert.ok(Date.parse(farDue) > Date.now() + 2 * 30_000, "a source due in 60 minutes allows idle sleep");

  const nearer = await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, {
    source_id: second.source.source_id, mode: "interval", enabled: true, interval_minutes: 10,
  }) as { source: { schedule: { next_pull_at: string } } };
  const nearDue = nearer.source.schedule.next_pull_at;
  assert.ok(Date.parse(nearDue) < Date.parse(farDue));
  assert.equal(f.due!.next(), nearDue, "adding an earlier source moves the wake time earlier");
  assert.deepEqual(enabledWake().map(entry => entry.due_at), [nearDue, farDue], "each source waits for its own time");

  await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.update, { source_id: second.source.source_id, name: "Second Feed Renamed" });
  assert.equal(f.due!.next(), nearDue, "updating metadata preserves the exact earliest wake time");

  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: second.source.source_id, enabled: false });
  assert.equal(f.due!.next(), farDue, "pausing the earlier source moves the wake time to the remaining active source");

  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: second.source.source_id, enabled: true });
  assert.equal(f.due!.next(), nearDue, "resuming the earlier source restores its earlier wake time");

  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, {
    source_id: second.source.source_id, mode: "interval", enabled: false, interval_minutes: 10,
  });
  assert.equal(f.due!.next(), farDue, "disabling a source's interval schedule drops it from the wake computation");

  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, {
    source_id: second.source.source_id, mode: "interval", enabled: true, interval_minutes: 10,
  });
  await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id: second.source.source_id, history_decision: "retain_history" });
  assert.equal(f.due!.next(), farDue, "deleting the earlier source moves the wake time back to the remaining source");

  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id: f.sourceId, mode: "manual" });
  assert.deepEqual(enabledWake(), [], "switching the last scheduled source to manual cancels the wake entry");
  assert.equal(f.due!.next(), null);
});

test("BL-feed-precise-wakeup updates the exact wake time on pull failure, connector rate-limit backoff, account disconnect, and missed-run decisions", async t => {
  const f = await syncing(t, { clock: true });
  // 1) RSS failure consumes the slot and advances the wake entry to the next interval rather than polling every 30s.
  f.feeds.delete(f.entry.feed_url);
  const scheduled = await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, {
    source_id: f.sourceId, mode: "interval", enabled: true, interval_minutes: 20,
  }) as { source: { schedule: { next_pull_at: string } } };
  const firstDue = scheduled.source.schedule.next_pull_at;
  const failedWake = await f.fireDue(new Date(Date.parse(firstDue) + 1));
  assert.deepEqual([failedWake.invoked, failedWake.failed], [1, 0]);
  const afterFailure = JSON.parse((f.feedDb.prepare("SELECT schedule_json FROM feed_sources WHERE source_id = ?").get(f.sourceId) as { schedule_json: string }).schedule_json) as { next_pull_at: string };
  assert.ok(Date.parse(afterFailure.next_pull_at) > Date.parse(firstDue));
  assert.equal(f.due!.next(), afterFailure.next_pull_at, "pull failure advances the wake entry to the next scheduled interval");

  // 2) User 12-06 §5.3 ("错过的定时任务不补"): a time nothing was running for is passed over, and the source goes on from the next of its interval
  // by itself (it used to stop until someone touched it).
  f.feeds.set(f.entry.feed_url, feedXml([{ id: "missed-recovered", title: "Pulled at the next interval" }]));
  const missed = Date.parse(afterFailure.next_pull_at), next = new Date(missed + 60 * 60_000).toISOString();
  await f.fireDue(new Date(missed + 55 * 60_000));
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 0, "the times that passed are settled without a pull");
  assert.equal(f.due!.next(), next, "the next of the interval is waited for");
  await f.fireDue(new Date(Date.parse(next) + 1000));
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 1);
});

test("BL-feed-precise-wakeup honors connector rate-limit retry_after_at backoff and account disconnect on the wake clock", async t => {
  const retryAfterAt = new Date(Date.now() + 47 * 60_000).toISOString();
  const f = await platform(t, {
    clock: true, ledger: true,
    provider: () => ({
      type: "github",
      async health() { return { ok: true, status: "connected", message: "ok" }; },
      async sync() { return { ok: false, mode: "live", failure: "rate_limited", message: "Rate limited", action: "Wait", retryAfterAt }; },
    }),
  });
  const account = withConnectorConnections(f.home, store => store.createToken({ serviceId: "github", displayName: "RateLimit", token: "secret-rate-limit-token" }));
  const sourceId = "feed-source-github-backoff";
  const now = new Date().toISOString();
  f.feedDb.prepare(`INSERT INTO feed_sources (source_id, kind, definition_id, sync_kind, name, description, status, enabled, origin, config_json, schedule_json,
    credential_ref, account_label, last_sync_at, last_outcome, last_error_code, imported_at, updated_at)
    VALUES (?, 'github', 'github', 'github', 'GitHub Backoff', '', 'active', 1, 'molis_work', '{}', '{"mode":"manual"}', NULL, NULL, NULL, NULL, NULL, ?, ?)`).run(sourceId, now, now);
  const scope = pluginBindingScope({ install_id: f.installId(), project_id: DEMO_PROJECT_ID, record_key: sourceId });
  withConnectorConnections(f.home, store => store.bind({ scopeId: scope, pluginId: feedManifest.plugin_uuid, slotId: "github", serviceId: "github", connectionId: account.connection_id }));
  const scheduled = await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, {
    source_id: sourceId, mode: "interval", enabled: true, interval_minutes: 15,
  }) as { source: { schedule: { next_pull_at: string } } };
  const dueAt = scheduled.source.schedule.next_pull_at;
  assert.equal(f.due!.next(), dueAt);
  const woke = await f.fireDue(new Date(Date.parse(dueAt) + 1));
  assert.deepEqual([woke.invoked, woke.failed], [1, 0], "rate-limited connector backoff is handled cleanly without tripping feed.source_changed");
  assert.equal(f.due!.next(), retryAfterAt, "wake clock arms the exact connector retry_after_at backoff timestamp");
  await f.client.invoke(caller([...WRITE, "connections:use"]).context, feedSourceActions.disconnect, { source_id: sourceId });
  assert.equal(f.due!.next(), null, "disconnecting the last active scheduled source clears the wake clock");
});

test("BL-feed-precise-wakeup reconciles a stale due entry on plugin startup/recovery", async () => {
  for (const mode of ["no-sources", "scheduled-source"] as const) {
    const home = mkdtempSync(join(tmpdir(), `feed-stale-due-${mode}-`)), file = join(home, "project.db");
    ensureStorageSpace(home);
    seedDemoBoard(file);
    const store = new LocalProjectDatabase(file);
    const homeInstalls = openHomePluginStore(home);
    const installId = installIdentity(feedManifest);
    const scope = partitionPluginScope(home, DEMO_PROJECT_ID, FEED_PLUGIN_ID, installId);
    const futureDue = new Date(Date.now() + 45 * 60_000).toISOString();
    const staleDue = new Date(Date.now() + 5 * 60_000).toISOString();
    const now = new Date().toISOString();
    const due = openDueRegistry(home);
    due.register({ install_id: installId, plugin_id: FEED_PLUGIN_ID, partition_id: DEMO_PROJECT_ID }, { entry_key: "source:gone", due_at: staleDue });
    // C-09: Feed opens its library only in a partition that exists, with or without a source in it; this bare Home has no catalog to have made it.
    mkdirSync(scope.root, { recursive: true });
    if (mode === "scheduled-source") {
      const declaration = pluginSyncDatabaseDeclaration(feedManifest, FEED_DATABASE);
      const lib = openPartitionLibrary({
        homeDirectory: home,
        partitionRoot: scope.root,
        pluginUuid: scope.plugin_id,
        initialize: db => applySqliteBaseline(db, scope.libraryPath(), declaration),
      });
      try {
        lib.writer.prepare(`INSERT INTO feed_sources (source_id, kind, definition_id, sync_kind, name, description, status, enabled, origin, config_json, schedule_json,
          credential_ref, account_label, last_sync_at, last_outcome, last_error_code, imported_at, updated_at)
          VALUES ('scheduled', 'rss', 'custom-rss', 'public_source', 'Scheduled', '', 'active', 1, 'molis_work', '{"values":{"feed_url":"https://example.com/scheduled.xml"}}', ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`)
          .run(JSON.stringify({ mode: "interval", enabled: true, interval_minutes: 45, next_pull_at: futureDue }), now, now);
      } finally { lib.close(); }
    }
    const actions = pluginActions(store, DEMO_PROJECT_ID);
    const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
      eventCursor: (projectId: string) => store.eventCursor(projectId) };
    const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: HOST_ACTOR, db: store.db, journal: store,
      artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
      privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
      home: standIn<NonNullable<Parameters<typeof createPluginPlatform>[0]["home"]>>({ directory: home, completeText: () => null }),
      installDatabase: homeInstalls.db, partitionScope: scope });
    try {
      await running.start([preinstalledEntry(running, createFeedPlugin())]);
      const expected = mode === "no-sources" ? null : futureDue;
      assert.equal(due.next(), expected, `startup recovery reconciles stale due entry (${mode})`);
      if (mode === "scheduled-source") {
        const active = due.entries({ partition_id: DEMO_PROJECT_ID }).items;
        assert.equal(active.length, 1);
        assert.equal(active[0]!.entry_key, "source:scheduled");
      }
    } finally {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
      due.close();
      releaseHeldHomeSqlite(home);
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  }
});

// RAC-507 (4e-2d)
test("RAC-507 feed.goals.context reads the Goal as the caller, then the item the Context Ledger links to it; nothing else is given", async t => {
  const f = await platform(t, { goals: ["goal-1"] });
  const receiveItem = async (id: string) => (await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, receive(id)) as WorkflowItemRef).subject.id;
  const [linked, newer, unlinked] = [await receiveItem("linked"), await receiveItem("newer"), await receiveItem("unlinked")];
  // The link is Feed's edge in Feed's own partition Context Ledger, stored under Feed's namespace and read by the platform's service.
  const ledger = createContextLedger(f.feedDb, { authorize: () => true });
  const scope = { kind: "personal" as const, id: DEMO_PROJECT_ID };
  for (const id of [linked, newer]) {
    ledger.commands.put({ actor_id: FEED_PLUGIN_ID, scope }, { key: `${FEED_PLUGIN_ID}:feed.goal:${id}`, type: "feed.goal", source: { module: "plugins", plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", object_type: "feed_item", id, version: null, scope },
      target: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "goal-1", version: null, scope }, cause: "feed.link_goal" });
  }
  f.feedDb.prepare("UPDATE feed_items SET updated_at = ? WHERE item_id = ?").run("2099-01-01T00:00:00.000Z", newer);
  const ask = (input: { goal_id: string; item_id?: string }, permissions: readonly string[] = [...BODIES, "goals:read"]) =>
    f.client.invoke(caller(permissions).context, feedQueryActions.linkedContext, input) as Promise<{ source_context: string } | null>;
  assert.match((await ask({ goal_id: "goal-1", item_id: linked }))!.source_context, /Title: T linked/, "the named item that is linked");
  assert.match((await ask({ goal_id: "goal-1" }))!.source_context, /Title: T newer/, "without a name, the most recently changed linked item");
  assert.equal(await ask({ goal_id: "goal-1", item_id: unlinked }), null, "an item no edge links is not injected by naming it");
  await assert.rejects(ask({ goal_id: "goal-2" }), { code: "goals.not_found" }, "a Goal that is not there gives nothing, whatever is linked to it");
  await assert.rejects(ask({ goal_id: "goal-1" }, BODIES), { code: "actions.forbidden" }, "a caller who may not read Goals is refused before any material");
  await assert.rejects(ask({ goal_id: "goal-1" }, [...READ, "goals:read"]), { code: "actions.forbidden" }, "FI-C-03: a caller who may not read the retained bodies is refused before any material");
  // The links are read live and the content is the owner's at the time of the call: a relinked item leaves, an edited one reads as edited, a removed edge ends the link.
  f.feedDb.prepare("UPDATE feed_items SET title = ? WHERE item_id = ?").run("T newer, edited", newer);
  assert.match((await ask({ goal_id: "goal-1" }))!.source_context, /Title: T newer, edited/);
  ledger.commands.put({ actor_id: FEED_PLUGIN_ID, scope }, { key: `${FEED_PLUGIN_ID}:feed.goal:${newer}`, type: "feed.goal", source: { module: "plugins", plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", object_type: "feed_item", id: newer, version: null, scope },
    target: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "goal-other", version: null, scope }, cause: "feed.relink" });
  assert.match((await ask({ goal_id: "goal-1" }))!.source_context, /Title: T linked/, "the relinked item no longer answers for this Goal");
  ledger.commands.remove({ actor_id: FEED_PLUGIN_ID, scope }, `${FEED_PLUGIN_ID}:feed.goal:${linked}`, "feed.item_deleted");
  assert.equal(await ask({ goal_id: "goal-1" }), null, "with no live link there is nothing to give");
});

// RAC-1024 .. RAC-1026 (4c-4; provisional numbers until the coordinator assigns the range): a Runtime Feed pulls an account source with the
// account the person bound to the source's slot, through the platform's connector service. Feed never holds a connection, a credential or a token.
const SECRET = "fixture-token-value-for-the-feed-connector";
const ISSUE = { externalId: "n1", title: "Review requested", summary: "A pull request wants your review" };

async function connecting(t: TestContext, options: { sync?: (binding: IntegrationBinding) => void } = {}) {
  const calls: IntegrationBinding[] = [];
  const f = await platform(t, { ledger: true, provider: binding => ({ type: "github", async health() { return { ok: true, status: "connected", message: "ok" }; },
    async sync() { calls.push(binding); options.sync?.(binding); return { ok: true, mode: "live", items: [ISSUE], cursor: "c1" }; } }) });
  const connect = (name = "Work") => withConnectorConnections(f.home, store => store.createToken({ serviceId: "github", displayName: name, token: SECRET }));
  /** A GitHub source of the project, as the Host's connector flow leaves it (the Runtime Feed has no way to make one before FI-7); `of(id)` is everything about one. */
  const of = (sourceId: string) => {
    const now = new Date().toISOString();
    f.feedDb.prepare(`INSERT INTO feed_sources (source_id, kind, definition_id, sync_kind, name, description, status, enabled, origin, config_json, schedule_json,
      credential_ref, account_label, last_sync_at, last_outcome, last_error_code, imported_at, updated_at)
      VALUES (?, 'github', 'github', 'github', 'GitHub', '', 'active', 1, 'molis_work', '{}', '{"mode":"manual"}', NULL, NULL, NULL, NULL, NULL, ?, ?)`).run(sourceId, now, now);
    const scope = pluginBindingScope({ install_id: f.installId(), project_id: DEMO_PROJECT_ID, record_key: sourceId });
    return { sourceId,
      bind: (connectionId: string, expectedConnectionId?: string) => withConnectorConnections(f.home, store => store.bind({ expectedConnectionId, scopeId: scope, pluginId: feedManifest.plugin_uuid, slotId: "github", serviceId: "github", connectionId })),
      bound: () => withConnectorConnections(f.home, store => store.binding(scope, feedManifest.plugin_uuid, "github")),
      sync: (who = caller(SYNC)) => f.client.invoke(who.context, feedSourceActions.sync, { source_id: sourceId }) as Promise<{ created: number; replayed: boolean; run: { phase: string; outcome: string } }>,
      items: () => f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", sourceId),
      runs: () => f.feedDb.prepare("SELECT phase, outcome FROM feed_source_runs WHERE source_id = ?").all(sourceId) as Array<{ phase: string; outcome: string | null }>,
      row: () => f.feedDb.prepare("SELECT * FROM feed_sources WHERE source_id = ?").get(sourceId) as Record<string, unknown> };
  };
  return { ...f, calls, connect, of, ...of("feed-source-github-1") };
}

test("RAC-1024 a Runtime Feed pulls an account source with the account the person bound to it, and keeps no connection, credential or token", async t => {
  const f = await connecting(t), account = f.connect();
  f.bind(account.connection_id);
  const synced = await f.sync();
  assert.deepEqual([synced.created, synced.replayed, synced.run.phase, synced.run.outcome], [1, false, "terminal", "completed"]);
  assert.equal(f.items(), 1);
  // Only the Host sees the binding. The provider gets a source id and the person sees the account name.
  assert.equal(f.bound()?.connection_id, account.connection_id);
  assert.deepEqual([f.calls.length, f.calls[0]!.connection_id, f.calls[0]!.credential_ref, f.calls[0]!.source_id], [1, null, null, f.sourceId]);
  assert.equal(f.row().account_label, "Work");
  assert.equal(f.row().credential_ref, null);
  const everything = JSON.stringify(["feed_sources", "feed_source_runs", "feed_items", "events"].map(table => f.feedDb.prepare(`SELECT * FROM ${table}`).all()));
  for (const secret of [SECRET, account.connection_id, account.credential_ref!]) assert.equal(everything.includes(secret), false, "nothing of the account is stored with the source");
  assert.equal(f.count("SELECT count(*) AS n FROM events WHERE object_id = ? AND type = ? AND actor_id = ?", f.sourceId, `${FEED_PLUGIN_ID}:feed_connector.sync_completed`, OWNER), 1, "the journal names the caller");
  // Pulling again asks the provider again and brings nothing in twice.
  await f.sync();
  assert.deepEqual([f.items(), f.calls.length], [1, 2]);
});

test("RAC-1024 an account source nobody bound an account to needs the person: the provider is never asked, nothing is read, and the Inbox is told", async t => {
  const f = await connecting(t);
  await assert.rejects(f.sync(), { code: "feed.connector_failed" });
  assert.equal(f.calls.length, 0, "the provider was not called");
  assert.equal(f.items(), 0);
  assert.equal(f.row().status, "error");
  assert.equal(f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = 'source_fault' AND subject_id = ?`, f.sourceId), 1);
});

test("RAC-1025 the Home's account status says only whether there is an account, and an item's material is read while its source's account still works", async t => {
  const f = await connecting(t);
  type Status = { github: unknown; gmail: unknown; others?: { service_id: string; plugin_id: string; label_ref: unknown; bound?: boolean }[] };
  const full = () => f.client.invoke(caller([...READ, "sources:pull_connector"]).context, feedQueryActions.connections, {}) as Promise<Status>;
  const status = async () => { const { github, gmail } = await full(); return { github, gmail }; };
  assert.deepEqual(await status(), { github: { bound: false }, gmail: { bound: false } });
  // BL-917: every other service the Home can pull by account, by the name the person reads, and nothing of any account.
  const others = (await full()).others ?? [];
  assert.ok(others.some(row => row.service_id === "linear" && row.plugin_id && row.label_ref && row.bound === false), JSON.stringify(others.slice(0, 3)));
  assert.ok(others.every(row => row.service_id !== "github" && row.service_id !== "gmail"));
  assert.ok(others.every(row => !("connection_id" in row) && !("credential_ref" in row) && !("display_name" in row)));
  const account = f.connect();
  f.bind(account.connection_id);
  assert.deepEqual(await status(), { github: { bound: true }, gmail: { bound: false } });
  await f.sync();
  const itemId = (f.feedDb.prepare("SELECT item_id FROM feed_items WHERE source_id = ?").get(f.sourceId) as { item_id: string }).item_id;
  const material = () => f.client.invoke(caller([...BODIES, "connections:use"]).context, feedInboxActions.material, { item_id: itemId }) as Promise<{ title: string }>;
  assert.equal((await material()).title, ISSUE.title);
  // Whether the Home has an account is a pure read (batch 113 P3, 总规范 §5.9 统筹口径二十四, 统筹 12-05): a caller who may read Feed asks it
  // too, and learns nothing of the account. Reading an item's material with its source's account still needs connections:use.
  assert.deepEqual(Object.keys(await f.client.invoke(caller(READ).context, feedQueryActions.connections, {}) as Status).sort(), ["github", "gmail", "others"]);
  await assert.rejects(f.client.invoke(caller(READ).context, feedInboxActions.material, { item_id: itemId }), { code: "actions.forbidden" });
  // The person disconnects the account: the Home has none, and the item's source is no longer one to read it from.
  withConnectorConnections(f.home, store => store.disconnect(account.connection_id));
  assert.deepEqual(await status(), { github: { bound: false }, gmail: { bound: false } });
  await assert.rejects(material(), { code: "actions.source_unavailable" });
});

test("RAC-1025 disconnecting an account source takes the person's binding off it, and the next pull needs a new authorization", async t => {
  const f = await connecting(t), account = f.connect();
  f.bind(account.connection_id);
  assert.ok(f.bound(), "the person bound an account to the source");
  const disconnected = await f.client.invoke(caller([...WRITE, "connections:use"]).context, feedSourceActions.disconnect, { source_id: f.sourceId }) as { source: { status: string } };
  assert.equal(disconnected.source.status, "disconnected");
  assert.ok(!f.bound(), "the source no longer reads with that account");
  await assert.rejects(f.sync(), { code: "feed.connector_needs_auth" });
  assert.equal(f.calls.length, 0);
});

// T-121 (FI-7b): Feed makes an account source empty and never writes which account it reads with; the person binds one on the platform.
test("RAC-2665 BL-917 SCAF-06 a Runtime Feed adds a declared, pullable account source and uses the account the person binds", async t => {
  const f = await connecting(t);
  const add = (input: unknown) => f.client.invoke(caller([...WRITE, "sources:pull_connector"]).context, feedSourceActions.add_account, input) as Promise<{ source: { source_id: string; sync_kind: string; config: Record<string, unknown>; status: string; enabled: boolean }; registered: boolean }>;
  const added = await add({ service: "github", name: "Work GitHub" });
  assert.deepEqual([added.registered, added.source.sync_kind, added.source.config, added.source.status], [true, "github", {}, "active"]);
  const again = await add({ service: "github", name: "Work GitHub" });
  assert.deepEqual([again.registered, again.source.source_id], [false, added.source.source_id]);
  // BL-917: any service Feed has an account slot for is a source: GitHub and Gmail by their own kinds, the rest as a `connector` source
  // of the service, its account bound the same way (the slot is the service, the record the source).
  const notion = await add({ service: "notion", name: "Docs" });
  assert.deepEqual([notion.registered, notion.source.sync_kind, (notion.source as { kind?: string }).kind, notion.source.config, notion.source.status], [true, "connector", "notion", {}, "active"]);
  await assert.rejects(add({ service: "figma", name: "No source reader" }), { code: "feed.source_invalid_configuration" });
  for (const service of ["brave-search", "not-a-service"]) {
    await assert.rejects(add({ service, name: "Search" }), { code: "feed.source_invalid_configuration" });
  }
  await assert.rejects(add({ service: "github", name: "" }), { code: "actions.input_invalid" });
  // Fields that name an account or an installation are dropped before the handler (W1-b): the same source, still with no account bound.
  const named = await add({ service: "github", name: "Work GitHub", connection_id: "c-1", install_id: "i-1" });
  assert.deepEqual([named.registered, named.source.source_id, named.source.config], [false, added.source.source_id, {}]);
  // As whole values: a source's own random id can hold either as a part of it.
  assert.doesNotMatch(JSON.stringify(named), /"(?:c-1|i-1)"/u);
  const sync = () => f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: added.source.source_id }) as Promise<{ created: number; run: { outcome: string } }>;
  // The person has a working GitHub account, but has not chosen it for this source: the platform pulls with no account of its own choosing.
  const account = f.connect();
  await assert.rejects(sync(), { code: "feed.connector_failed" });
  assert.equal(f.calls.length, 0, "an account not bound to the source is not used");
  withConnectorConnections(f.home, store => store.bind({ scopeId: pluginBindingScope({ install_id: f.installId(), project_id: DEMO_PROJECT_ID, record_key: added.source.source_id }),
    pluginId: feedManifest.plugin_uuid, slotId: "github", serviceId: "github", connectionId: account.connection_id }));
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: added.source.source_id, enabled: true });
  const pulled = await sync();
  assert.deepEqual([pulled.run.outcome, pulled.created, f.calls[0]?.source_id, f.calls[0]?.connection_id], ["completed", 1, added.source.source_id, null]);
  const row = f.feedDb.prepare("SELECT config_json, credential_ref FROM feed_sources WHERE source_id = ?").get(added.source.source_id) as { config_json: string; credential_ref: string | null };
  assert.deepEqual([JSON.parse(row.config_json), row.credential_ref], [{}, null], "the source holds nothing of the account");

  // Deleting it (keeping its history) takes the person's binding off it; the same service and name bring it back under its own id, with no account.
  const scope = pluginBindingScope({ install_id: f.installId(), project_id: DEMO_PROJECT_ID, record_key: added.source.source_id });
  const boundNow = () => withConnectorConnections(f.home, store => store.binding(scope, feedManifest.plugin_uuid, "github"))?.connection_id ?? null;
  assert.equal(boundNow(), account.connection_id);
  await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id: added.source.source_id, history_decision: "retain_history" });
  assert.equal(boundNow(), null, "a deleted source keeps no account");
  const deleted = f.feedDb.prepare("SELECT status, enabled FROM feed_sources WHERE source_id = ?").get(added.source.source_id) as { status: string; enabled: number };
  assert.deepEqual([deleted.status, deleted.enabled], ["disconnected", 0]);
  const revived = await add({ service: "github", name: "Work GitHub" });
  assert.deepEqual([revived.source.source_id, revived.source.status, revived.source.enabled], [added.source.source_id, "active", true]);
  assert.equal(boundNow(), null, "the revived source holds no account until the person binds one again");
});

test("RAC-2664 feed.sources.update@1 changes a source's own fields only: an account is not one of them, and retired @2 is gone", async t => {
  const f = await connecting(t), account = f.connect();
  f.bind(account.connection_id);
  const who = caller(CONFIGURE), update = (input: unknown) => f.client.invoke(who.context, feedSourceActions.update, input);
  assert.equal(feedSourceActions.update.capability_id, "feed.sources.update");
  // An account named in the input is dropped before the handler (W1-b): the rename changes the source's own fields and binds nothing.
  await update({ source_id: f.sourceId, name: "Renamed", description: "Work notifications", connection_id: account.connection_id });
  const row = f.row();
  assert.deepEqual([row.name, JSON.parse(String(row.config_json)), row.credential_ref], ["Renamed", {}, null]);
  assert.equal(JSON.stringify(row).includes(account.connection_id), false);
  assert.ok(f.bound(), "renaming leaves the person's binding as it was");
});

test("RAC-2668 changing a source's account is disconnecting and binding again: the source keeps its id, and the next pull starts from no cursor", async t => {
  const f = await connecting(t), first = f.connect("First");
  f.bind(first.connection_id);
  await f.sync();
  const cursor = () => (f.feedDb.prepare("SELECT cursor_json FROM listener_instances WHERE source_id = ?").get(f.sourceId) as { cursor_json: string } | undefined)?.cursor_json;
  assert.notEqual(cursor(), "{}", "the first account's pull left a cursor");
  await f.client.invoke(caller([...WRITE, "connections:use"]).context, feedSourceActions.disconnect, { source_id: f.sourceId });
  assert.deepEqual([cursor(), f.bound()], ["{}", null], "disconnecting forgets the cursor and the binding");
  const second = f.connect("Second");
  f.bind(second.connection_id);
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: f.sourceId, enabled: true });
  assert.equal(f.count("SELECT last_sync_at IS NULL AS n FROM feed_sources WHERE source_id = ?", f.sourceId), 1, "the other account was never pulled, so its older messages are not new mail");
  const pulled = await f.sync();
  assert.deepEqual([pulled.run.outcome, f.calls.at(-1)?.connection_id, f.calls.at(-1)?.source_id], ["completed", null, f.sourceId]);
  assert.equal(f.bound()?.connection_id, second.connection_id);
  assert.equal(f.count("SELECT count(*) AS n FROM feed_sources"), 1, "no second source was made for the other account");
});

test("an account source deleted with its messages kept and added again starts over, as its account was let go of", async t => {
  const f = await connecting(t), account = f.connect();
  const add = () => f.client.invoke(caller([...WRITE, "sources:pull_connector"]).context, feedSourceActions.add_account, { service: "github", name: "Work GitHub" }) as Promise<{ source: { source_id: string; last_sync_at: string | null } }>;
  const { source: { source_id } } = await add();
  withConnectorConnections(f.home, store => store.bind({ scopeId: pluginBindingScope({ install_id: f.installId(), project_id: DEMO_PROJECT_ID, record_key: source_id }), pluginId: feedManifest.plugin_uuid, slotId: "github", serviceId: "github", connectionId: account.connection_id }));
  const { source: pulled } = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id }) as { source: { last_sync_at: string | null } };
  assert.ok(pulled.last_sync_at);
  await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id, history_decision: "retain_history" });
  const { source: again } = await add();
  assert.deepEqual([again.source_id, again.last_sync_at], [source_id, null]);
});

test("RAC-1026 an account the person changes while a pull is running ends the pull refused: nothing is written, not even the bookkeeping", async t => {
  let swap = () => {};
  const f = await connecting(t, { sync: () => swap() }), account = f.connect(), other = f.connect("Other");
  f.bind(account.connection_id);
  const snapshot = () => JSON.stringify(["feed_items", "feed_source_runs", "events", "listener_deliveries", ATTENTION_ENTRIES_TABLE].map(table => f.feedDb.prepare(`SELECT * FROM ${table}`).all()));
  let before = "";
  swap = () => { before = snapshot(); f.bind(other.connection_id, account.connection_id); };
  await assert.rejects(f.sync(), { code: "feed.source_connection_changed" });
  assert.equal(f.calls.length, 1);
  assert.equal(f.items(), 0);
  assert.equal(snapshot(), before, "the pull wrote nothing after the person changed the account");
});

test("RAC-1026 a caller revoked at any point of an account pull leaves at most its items, and the next pull completes with no item twice", async t => {
  const f = await connecting(t), account = f.connect();
  const probe = f.of("feed-source-probe");
  probe.bind(account.connection_id);
  const asked = await (async () => { const who = caller(SYNC); await probe.sync(who); return who.checks(); })();
  assert.ok(asked >= 6, "a sync asks its caller many times: " + asked);
  let refused = 0, completed = 0;
  for (let from = 1; from <= asked + 2; from += 1) {
    // Each attempt has a source of its own: a pull cut off in the middle keeps its lease until it expires, as a crash does.
    const one = f.of(`feed-source-sweep-${from}`);
    one.bind(account.connection_id);
    const outcome = await one.sync(caller(SYNC, from)).then(() => "done" as const, () => "refused" as const);
    if (outcome === "done") completed += 1; else refused += 1;
    // What a cut-off pull leaves is a run that did not finish, and the items it had already accepted.
    assert.ok(one.items() <= 1 && one.runs().every(run => run.phase === "running" || run.outcome === "completed"), `revoked at check ${from}: ${one.items()} items, ${JSON.stringify(one.runs())}`);
    f.feedDb.prepare("UPDATE listener_instances SET lease_expires_at = ? WHERE source_id = ?").run(new Date(0).toISOString(), one.sourceId);
    const again = await one.sync();
    assert.equal(again.run.outcome, "completed");
    assert.equal(one.items(), 1, `the pull cut off at check ${from} gave its item exactly once`);
  }
  assert.ok(refused >= 1 && completed >= 1, `the sweep reached both sides (refused ${refused}, completed ${completed})`);
});

test("RAC-1038 Feed's Manifest declares what its actions, jobs and services use, keeps only Functions management optional, and has no Home half", () => {
  const used = new Set<string>(["storage:private", "plugins:read", "evidence:collect", "connections:observe"]);
  for (const action of feedManifest.actions!) for (const permission of action.action.permissions) used.add(permission);
  for (const job of feedManifest.background!.jobs!) for (const permission of job.permissions) used.add(permission);
  const declared = feedManifest.permissions.map(item => item.permission);
  assert.equal(new Set(declared).size, declared.length, "no permission is listed twice");
  assert.deepEqual([...used].filter(permission => !declared.includes(permission)), [], "a permission an action or job asks for is declared");
  for (const permission of ["goals:read", "goals:write", "functions:manage"]) assert.ok(declared.includes(permission), `${permission} is declared, so installing grants it`);
  assert.ok(feedManifest.permissions.every(item => !("required" in item)), "a permission declaration carries no required flag");
  // Batch 113-4 ②: Feed keeps its own WAL partition library (`databases.partition`) and uses `services.due`, with no Home half.
  assert.equal(feedManifest.runtime, undefined);
  assert.deepEqual(Object.keys(feedManifest.databases ?? {}).sort(), ["partition"]);
  // Deleting local history releases its bodies, and the next pull reclaims bodies this instance left in an interrupted pull.
  assert.deepEqual(feedManifest.actions!.filter(action => action.action.permissions.includes("evidence:collect")).map(action => action.capability_id).sort(), [
    feedSourceActions.delete.capability_id, feedSourceActions.sync.capability_id, feedSourceActions.sync_many.capability_id, feedSourceActions.wake.capability_id,
  ]);
});

test("RAC-1025 each Runtime Feed action that uses an account declares what it needs", () => {
  for (const permission of ["connections:use", "sources:pull_connector"]) assert.ok(feedManifest.permissions.some(declared => declared.permission === permission), `${permission} is declared`);
  const declared = (definition: ActionDefinition) => feedManifest.actions!.find(action => action.capability_id === definition.capability_id)!.action.permissions;
  for (const permission of ["connections:use", "sources:pull_connector", "attention:write"]) assert.ok(declared(feedSourceActions.sync).includes(permission), `a sync declares ${permission}`);
  for (const releases of [feedSourceActions.disconnect, feedSourceActions.delete]) assert.ok(declared(releases).includes("connections:use"), `${releases.capability_id} releases the binding`);
  assert.ok(declared(feedInboxActions.material).includes("connections:use"));
  // 4e-2f: the actions that give an item's retained text, and those that judge a new item by it, declare evidence:read; the status of accounts does not.
  for (const definition of [feedQueryActions.snapshot, feedQueryActions.item, feedInboxActions.material, feedInboxActions.content, feedContentActions.read, feedRuleActions.previewJudgment,
    feedSourceActions.sync, feedSourceActions.wake, feedContentActions.receive, feedRuleActions.evaluate,
    // FI-C-03: the Goal's linked material is the item's text, and a recommendation holds only for the text judged.
    feedQueryActions.linkedContext, feedRuleActions.recommendations]) assert.ok(declared(definition).includes("evidence:read"), definition.capability_id);
  for (const definition of [feedQueryActions.connections, feedItemActions.promote]) assert.ok(!declared(definition).includes("evidence:read"), definition.capability_id);
  // The actions that wait for a scene's judgment are concurrent, and the scene is declared with what its callbacks write.
  const scheduling = (definition: ActionDefinition) => feedManifest.actions!.find(action => action.capability_id === definition.capability_id)!.action.scheduling;
  for (const definition of [feedSourceActions.sync, feedSourceActions.wake, feedContentActions.receive, feedRuleActions.evaluate]) assert.equal(scheduling(definition), "concurrent", definition.capability_id);
  assert.deepEqual(feedManifest.judgment_uses!.map(use => use.use_id), ["feed.capture"]);
  for (const permission of ["judgments:use", "judgments:read", "judgments:write", "actions:delegate"]) assert.ok(feedManifest.permissions.some(declared => declared.permission === permission), permission);
  // The status is a pure read, asked of the permission service as one (总规范 §5.9 统筹口径二十四): it names no pull permission, no source and nothing of an account.
  assert.ok(!declared(feedQueryActions.connections).includes("sources:pull_connector"), "the status names no pull permission");
  assert.ok(!declared(feedQueryActions.connections).includes("connections:use"), "the status names no source and nothing of an account");
});

// RAC-1029 (4e-2f; provisional number)
test("RAC-1029 feed.content.receive is one write: a delivery that fails after the hand-in source was written leaves neither the source nor the item", async t => {
  const f = await platform(t);
  const sources = () => f.count("SELECT count(*) AS n FROM feed_sources"), items = () => f.count("SELECT count(*) AS n FROM feed_items");
  const before = [sources(), items()];
  // The item cannot be written (Feed's database refuses it), after the source it would belong to has been.
  f.feedDb.exec("CREATE TRIGGER refuse_item BEFORE INSERT ON feed_items WHEN NEW.title = 'refused' BEGIN SELECT RAISE(ABORT, 'the item is refused'); END");
  await assert.rejects(f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, { request_id: "refused", title: "refused", body: "b" }), { code: "ERR_SQLITE_ERROR", errcode: 23 });
  assert.deepEqual([sources(), items()], before, "nothing of the failed delivery remains");
  // The same delivery with an item the database takes is one source and one item.
  f.feedDb.exec("DROP TRIGGER refuse_item");
  const ok = await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, { request_id: "taken", title: "Taken", body: "b" }).then(itemOf);
  assert.deepEqual([sources(), items(), f.count("SELECT count(*) AS n FROM feed_items WHERE item_id = ?", ok.item_id)], [before[0]! + 1, before[1]! + 1, 1]);
});

// RAC-1030 (4e-2f; provisional number)
test("RAC-1030 a Runtime Feed gives an item's retained text through the platform to a caller who holds evidence:read, and to no one else", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const itemId = (f.feedDb.prepare("SELECT item_id FROM feed_items WHERE source_id = ? LIMIT 1").get(f.sourceId) as { item_id: string }).item_id;
  type Item = { item: { materials: Array<{ content_ref?: string | null; content?: string | null; content_available?: boolean }> } };
  const read = (permissions: readonly string[]) => f.client.invoke(caller(permissions).context, feedQueryActions.item, { item_id: itemId }) as Promise<Item>;
  const retained = (await read(BODIES)).item.materials.filter(material => material.content_ref);
  assert.ok(retained.length > 0 && retained.every(material => material.content_available === true && typeof material.content === "string" && material.content.length > 0), JSON.stringify(retained));
  // A caller who may read Feed but not decrypt its bodies is refused by the action, before any body is read.
  await assert.rejects(read(READ), { code: "actions.forbidden" });
  // A body the platform no longer has makes the material unavailable, not the item unreadable.
  for (const material of retained) f.bodies().delete(material.content_ref!);
  const gone = (await read(BODIES)).item.materials.filter(material => material.content_ref);
  assert.ok(gone.every(material => material.content_available === false && material.content === null), JSON.stringify(gone));
});

// RAC-1031 .. RAC-1034 (4e-2f; provisional numbers): the capture rules judge what a Runtime Feed brings in. The judgment, Home's and the
// Inbox's are the platform's `services.judgments` and action directory, called as the action's caller; every write is a commit.
/** What a caller holds when Feed judges as it: judging writes Inbox entries and the judgment ledger, and the model answers. */
const JUDGING = [...WRITE, "model:invoke", "attention:write", "judgments:write", "artifact:write"];
const JUDGING_SYNC = [...SYNC, "model:invoke"];
const JUDGE = { capability_id: "feed.test.capture-judge" };
const JUDGE_PROVIDER = "feed-test-judgments";

/** Stand-ins for what Feed does not own: a judgment a capture rule can use, and the Inbox's and Home's actions that judge what Feed opens. */
/** The Inbox and Home are given a Feed entry by its key (S-inbox-entry-key), never by its bare id. */
const feedKey = (entryId: string) => attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: entryId });

const CAPTURE_INPUT = { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] };
const CAPTURE_ANSWER = { type: "object", required: ["status", "suggested_behavior_ids"], properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: feedCaptureUse.options!.map(option => option.key) } } } };
async function judging(t: TestContext, options: { goals?: readonly string[] } = {}) {
  const f = await syncing(t, options);
  const seen = { judged: [] as string[], inbox: [] as string[][], home: [] as Array<Array<{ kind: string; id: string }>>, onJudge: async (_content: string) => {}, onInbox: async () => {} };
  const define = (id: string, kind: "judgment" | "operation", input: object, output: object, extra: object = {}): ActionDefinition => ({ capability_id: id, operation: "command",
    action: { title: id, description: id, kind, effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp", "agent"], permissions: [], subject_kinds: kind === "judgment" ? ["feed_item"] : [],
      input_schema: input, output_schema: output, ...extra } as ActionDefinition["action"] });
  const judge = define(JUDGE.capability_id, "judgment", CAPTURE_INPUT, CAPTURE_ANSWER, { output_type: JUDGMENT_RESULT_TYPE });
  const idsInput = (key: string, items: object) => ({ type: "object", properties: { [key]: { type: "array", items } }, required: [key] });
  const inboxEvaluate = define("inbox.judgment.evaluate", "operation", idsInput("entry_keys", { type: "string" }), { type: "object" }, { scheduling: "concurrent" });
  const homeEvaluate = define("home.judgment.evaluate", "operation", idsInput("subjects", { type: "object" }), { type: "object" }, { scheduling: "concurrent" });
  f.registry.registerProvider({ provider: { provider_id: JUDGE_PROVIDER, title: "判断", kind: "system" }, definitions: [judge, inboxEvaluate, homeEvaluate], handlers: [
    { ...judge, handle: async (_caller: ActionCallContext, input: unknown) => { const { content } = input as { content: string }; seen.judged.push(content); await seen.onJudge(content);
      return { status: "ok", suggested_behavior_ids: ["inbox.admit"] }; } },
    { ...inboxEvaluate, handle: async (_caller: ActionCallContext, input: unknown) => { seen.inbox.push((input as { entry_keys: string[] }).entry_keys); await seen.onInbox(); return {}; } },
    { ...homeEvaluate, handle: (_caller: ActionCallContext, input: unknown) => { seen.home.push((input as { subjects: Array<{ kind: string; id: string }> }).subjects); return {}; } },
  ] });
  const judgment = { ...JUDGE, provider_id: JUDGE_PROVIDER };
  const rule = async (match: object, name = "judged") => (await f.client.invoke(caller(JUDGING).context, feedRuleActions.create,
    { name, match, admission: "inbox", judgment }) as { rule: { rule_id: string; revision: string } }).rule;
  const ledger = () => withFunctionsService(f.home, service => service.listJudgments());
  const entriesOf = (itemId: string) => f.feedDb.prepare(`SELECT entry_id, subject_id, reason FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = 'feed_item' AND subject_id = ?`).all(itemId) as Array<{ entry_id: string; subject_id: string; reason: string }>;
  return { ...f, seen, judgment, rule, ledger, entriesOf };
}

test("RAC-1031 a hand-in item is judged by the capture rule as the caller: the judgment is in the Home, the Inbox entry in the project, and Home and the Inbox judge what Feed opened", async t => {
  const f = await judging(t);
  const rule = await f.rule({ contains: "judge" });
  const written = await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, receive("judge-1")).then(itemOf);
  assert.equal(f.seen.judged.length, 1, "the model was asked once");
  assert.ok(f.seen.judged[0]!.includes("T judge-1") && f.seen.judged[0]!.includes("body of judge-1"), "it read the item");
  const recorded = f.ledger().filter(row => row.use_id === feedCaptureUse.use_id);
  assert.deepEqual(recorded.map(row => [row.subject.kind, row.subject.id, row.subject.project_id, row.outcome]), [["feed_item", written.item_id, DEMO_PROJECT_ID, "ok"]]);
  assert.equal(recorded[0]!.provenance?.slot_id, rule.rule_id);
  const entries = f.entriesOf(written.item_id);
  assert.deepEqual(entries.map(entry => entry.reason), ["source_rule"], "the rule admitted the item to the Inbox");
  assert.deepEqual(f.seen.inbox, [[feedKey(entries[0]!.entry_id)]], "the Inbox judged the entry the judgment opened, as the same call");
  assert.deepEqual(f.seen.home.flat().map(subject => `${subject.kind}:${subject.id}`).sort(), [`feed_item:${written.item_id}`, `inbox_entry:${feedKey(entries[0]!.entry_id)}`].sort());
  assert.ok(f.count(`SELECT count(*) AS n FROM events WHERE type LIKE '%judgment_completed' AND actor_id = ?`, OWNER) >= 1, "the judgment is in the journal, under the caller");
  // An item no rule matches is not judged.
  await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, { request_id: "plain", title: "Plain", body: "nothing here" });
  assert.equal(f.seen.judged.length, 1);
});

test("RAC-1032 a sync judges what it brought in by the retained bodies, which only the action can read; a rule changed meanwhile records nothing", async t => {
  const f = await judging(t);
  const rule = await f.rule({ source_id: f.sourceId });
  await f.client.invoke(caller(JUDGING_SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  assert.equal(f.seen.judged.length, 2);
  for (const title of ["First", "Second"]) assert.ok(f.seen.judged.some(content => content.includes(`Body of ${title} for the runtime sync test.`)), `the judgment of ${title} read its retained body`);
  assert.equal(f.ledger().filter(row => row.use_id === feedCaptureUse.use_id).length, 2);
  // Decision 70 (f6620da4a2): renaming a rule while the model answers keeps the paid AI judgment; disabling the rule stops recording (C-09).
  f.feeds.set(f.entry.feed_url, feedXml([{ id: "three", title: "Third" }]));
  f.seen.onJudge = async () => { await f.client.invoke(caller(JUDGING).context, feedRuleActions.update, { rule_id: rule.rule_id, patch: { name: "renamed meanwhile" } }); };
  const synced = await f.client.invoke(caller(JUDGING_SYNC).context, feedSourceActions.sync, { source_id: f.sourceId }) as { created: number; run: { outcome: string } };
  assert.deepEqual([synced.created, synced.run.outcome], [1, "completed"]);
  assert.equal(f.seen.judged.length, 3);
  assert.equal(f.ledger().filter(row => row.use_id === feedCaptureUse.use_id).length, 3, "a paid judgment of a renamed rule is kept");
  f.feeds.set(f.entry.feed_url, feedXml([{ id: "four", title: "Fourth" }]));
  f.seen.onJudge = async () => { await f.client.invoke(caller(JUDGING).context, feedRuleActions.update, { rule_id: rule.rule_id, patch: { enabled: false } }); };
  const syncedDisabled = await f.client.invoke(caller(JUDGING_SYNC).context, feedSourceActions.sync, { source_id: f.sourceId }) as { created: number; run: { outcome: string } };
  assert.deepEqual([syncedDisabled.created, syncedDisabled.run.outcome], [1, "completed"]);
  assert.equal(f.ledger().filter(row => row.use_id === feedCaptureUse.use_id).length, 3, "C-09: disabling a rule while the model answers records nothing");
});

// RAC-1215 BL-801: after the pull committed, the Inbox's judgment of the entry it opened fails with a coded error; that error reaches the
// sync's caller instead of the guard's source_changed, and the committed item and terminal run stay. A capture rule's own refusal never
// takes this path: `askForRecord` records it as needs_review. The code thrown here is the
// test's stand-in for a platform refusal on the Inbox judgment's own call; the trigger rethrows what that call fails with (`throughDirectory`).
test("RAC-1215 a judgment of the Inbox that fails after a committed sync reports that failure, not a source change", { timeout: 30_000 }, async t => {
  const f = await judging(t);
  await f.rule({ source_id: f.sourceId });
  f.seen.onInbox = async () => { throw new ActionError("plugin.source_pull_call_required", "服务只在本插件自己的并行动作里给", { text_key: "" }); };
  await assert.rejects(
    f.client.invoke(caller(JUDGING_SYNC).context, feedSourceActions.sync, { source_id: f.sourceId }),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.source_pull_call_required",
  );
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 2, "the pull committed its items");
  assert.equal(f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ? AND phase = 'terminal'", f.sourceId), 1);
  assert.equal(f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ? AND phase = 'interrupted'", f.sourceId), 0);
});

// RAC-1028 D4-d: a hand-in is judged after its commit, so a judgment that fails then takes neither the item nor its Inbox entry back, and the
// judgments still to come run. The Inbox's own failure is the call's; the capture rule's is Feed's to record (RAC-1121).
const NOTE = "用户的笔记正文";
const handIn = (key: string) => ({ request_id: key, title: `Title ${key}`, body: `Body of ${key}: ${NOTE}` });
const judgedSubjects = (f: Awaited<ReturnType<typeof judging>>) => f.seen.home.flat().map(subject => `${subject.kind}:${subject.id}`).sort();

test("RAC-1028 D4-d: the Inbox's judgment failing after a hand-in keeps the item and its entry, and Home still judges both", async t => {
  const f = await judging(t);
  await f.rule({ contains: "judged" });
  f.seen.onInbox = async () => { throw new ActionError("inbox.rule_store_down", "rule store", { text_key: "" }); };
  await assert.rejects(f.client.invoke(caller(JUDGING).context, feedContentActions.receive, handIn("judged-2")), { code: "inbox.rule_store_down" });
  const { item_id: itemId } = f.feedDb.prepare("SELECT item_id FROM feed_items WHERE external_id = ?").get("judged-2") as { item_id: string };
  const entries = f.entriesOf(itemId);
  assert.equal(entries.length, 1, "the item and its Inbox entry are kept");
  assert.equal(f.seen.judged.length, 1, "the capture rule judged the item");
  assert.deepEqual(f.seen.inbox.flat(), [feedKey(entries[0]!.entry_id)], "the Inbox was asked, and failed");
  assert.deepEqual(judgedSubjects(f), [`feed_item:${itemId}`, `inbox_entry:${feedKey(entries[0]!.entry_id)}`].sort(), "Home still judged both after the Inbox failed");
});

test("RAC-1121 RAC-1028 D4-d: a capture rule whose judgment fails after a hand-in records the failure in the ledger by its code, and the Inbox and Home still judge", async t => {
  const f = await judging(t);
  await f.rule({ contains: "judged" });
  f.seen.onJudge = async () => { throw new ActionError("functions.model_down", `模型不可用：${NOTE}`, { text_key: "" }); };
  const log: HostLogEntry[] = [], restore = captureHostLog(log);
  let written: ReturnType<typeof itemOf>;
  try { written = await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, handIn("judged-3")).then(itemOf); } finally { restore(); }
  assert.equal(f.seen.judged.length, 1, "the capture rule asked the model once, and it failed");
  const recorded = f.ledger().filter(entry => entry.use_id === feedCaptureUse.use_id);
  assert.deepEqual(recorded.map(entry => [entry.subject.kind, entry.subject.id, entry.outcome, entry.error_code]), [["feed_item", written.item_id, "needs_review", "functions.model_down"]]);
  const entries = f.entriesOf(written.item_id);
  assert.equal(entries.length, 1, "the item is in the Inbox once, for the person to look at");
  assert.deepEqual(f.seen.inbox.flat(), [feedKey(entries[0]!.entry_id)], "the Inbox still judged the entry");
  assert.deepEqual(judgedSubjects(f), [`feed_item:${written.item_id}`, `inbox_entry:${feedKey(entries[0]!.entry_id)}`].sort(), "Home still judged the item and the entry");
  assert.ok(!JSON.stringify([recorded, log]).includes(NOTE), "neither the ledger nor the log keeps the failure's message");
});

// FI-C-03 (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §13): the Goal's linked material and the capture
// recommendations read an item's retained text, so each declares evidence:read; the promotion hands over the item and its title, never its text (124-6). A synced item whose bodies the platform keeps is promoted, gives its
// Goal its text and keeps its recommendation; a caller who holds everything else but not evidence:read is refused at the entry, before any write.
const PROMOTE = [...WRITE.filter(permission => permission !== "evidence:read"), "goals:read", "goals:write", "attention:write", "context-ledger:write"];
test("FI-C-03 a synced item's retained text reaches its capture recommendation and its Goal's linked material, each refused without evidence:read; a promotion takes none of it along", async t => {
  const f = await judging(t, { goals: [] });
  await f.rule({ source_id: f.sourceId });
  await f.client.invoke(caller(JUDGING_SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const { item_id: itemId } = f.feedDb.prepare("SELECT item_id FROM feed_items WHERE source_id = ? AND title = ?").get(f.sourceId, "First") as { item_id: string };
  type Item = { item: { revision: number; linked_goal_id: string | null; materials: Array<{ content_ref?: string | null; content?: string | null; content_available?: boolean }> } };
  const read = async () => (await f.client.invoke(caller(BODIES).context, feedQueryActions.item, { item_id: itemId }) as Item).item;
  const before = await read();
  const retained = before.materials.filter(material => material.content_ref);
  assert.ok(retained.length > 0 && retained.every(material => material.content_available === true), "the synced item's text is kept by the platform, not in Feed's row");
  const without = (permissions: readonly string[]) => permissions.filter(permission => permission !== "evidence:read");

  // The recommendation holds for the text that was judged, so reading it reads the bodies; it is offered to a caller who may read the items.
  const recommend = (permissions: readonly string[]) => f.client.invoke(caller(permissions).context, feedRuleActions.recommendations, {}) as unknown as Promise<{ items: Array<{ item_id: string; suggested_behavior_ids: string[] }> }>;
  assert.deepEqual((await recommend(JUDGING)).items.find(row => row.item_id === itemId)?.suggested_behavior_ids, ["inbox.admit"]);
  await assert.rejects(recommend(without(JUDGING)), { code: "actions.forbidden" }, "a caller who may not read the bodies is refused, not given a shorter list");

  const promoted = await f.client.invoke(caller(PROMOTE).context, feedItemActions.promote, { item_id: itemId }) as { goal_id: string; created: boolean };
  assert.equal(promoted.created, true);
  assert.deepEqual(f.goalsAsked.created, [{ goal_id: promoted.goal_id, source_id: itemId, read: { title: "First", revision: String(before.revision) } }]);
  assert.equal((await read()).linked_goal_id, promoted.goal_id);

  // The Goal's linked material is the item's text with its retained bodies.
  const context = (permissions: readonly string[]) => f.client.invoke(caller(permissions).context, feedQueryActions.linkedContext, { goal_id: promoted.goal_id }) as Promise<{ source_context: string } | null>;
  const linked = await context([...BODIES, "goals:read"]);
  assert.ok(linked && retained.every(material => linked.source_context.includes(`Body: ${material.content!.slice(0, 40)}`)), `the linked material carries the retained text: ${linked?.source_context}`);
  await assert.rejects(context([...READ, "goals:read"]), { code: "actions.forbidden" });
});

test("RAC-1033 a caller revoked at any point of a judged hand-in never leaves an Inbox entry or a judgment event the ledger does not have, and writes nothing after", async t => {
  const f = await judging(t);
  await f.rule({ contains: "judge" });
  const state = () => ({ items: f.count("SELECT count(*) AS n FROM feed_items"), ledger: f.ledger().filter(row => row.use_id === feedCaptureUse.use_id).length,
    entries: f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE reason = 'source_rule'`), events: f.count("SELECT count(*) AS n FROM events WHERE type LIKE '%judgment_completed'") });
  const probe = caller(JUDGING);
  await f.client.invoke(probe.context, feedContentActions.receive, receive("judge-probe"));
  const asked = probe.checks();
  assert.ok(asked >= 6, "judging asks the caller many more times than a plain hand-in: " + asked);
  let cut = 0, whole = 0;
  for (let from = 1; from <= asked + 1; from += 1) {
    const before = state();
    const outcome = await f.client.invoke(caller(JUDGING, from).context, feedContentActions.receive, receive(`judge-sweep-${from}`)).then(() => "done" as const, () => "refused" as const);
    const after = state();
    // The ledger is written first, and the rows that point at it follow: an entry or an event without its judgment would be a lie.
    assert.ok(after.entries - before.entries <= after.ledger - before.ledger, `delivery ${from}: an Inbox entry always has its judgment`);
    assert.ok(after.events - before.events <= after.ledger - before.ledger, `delivery ${from}: a judgment event always has its judgment`);
    if (outcome === "done") whole += 1; else cut += 1;
    assert.ok(after.items - before.items <= 1);
  }
  assert.ok(cut >= 1 && whole >= 1, `the sweep reached both sides (cut off ${cut}, whole ${whole})`);
});

test("RAC-1034 which judgment a rule uses can be changed as one of the places Feed lists: checked first, one commit, the last save wins", async t => {
  const f = await judging(t);
  const plain = (await f.client.invoke(caller(JUDGING).context, feedRuleActions.create, { name: "bound later", match: { contains: "later" }, admission: "inbox" }) as { rule: { rule_id: string; revision: string } }).rule;
  const listed = await f.client.invoke(caller(READ).context, feedRuleActions.slots, {});
  assert.partialDeepStrictEqual(listed.slots.find(slot => slot.slot_id === plain.rule_id), { title: "bound later", rule: null, revision: plain.revision });
  const change = { use_id: feedCaptureUse.use_id, slot_id: plain.rule_id, enabled: true };
  await assert.rejects(f.client.invoke(caller(JUDGING).context, feedRuleActions.changeSlot, { ...change, rule: { capability_id: "feed.test.unknown", provider_id: JUDGE_PROVIDER } }), { code: "actions.judgment_incompatible" });
  await assert.rejects(f.client.invoke(caller(JUDGING).context, feedRuleActions.changeSlot, { ...change, slot_id: "gone", rule: f.judgment }), { code: "actions.binding_missing" });
  const saved = (await f.client.invoke(caller(JUDGING).context, feedRuleActions.changeSlot, { ...change, rule: f.judgment })).slots.find(slot => slot.slot_id === plain.rule_id)!;
  assert.deepEqual([saved.rule, saved.enabled], [f.judgment, true]);
  assert.notEqual(saved.revision, plain.revision);
  await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, { request_id: "later-1", title: "Do it later", body: "later" });
  assert.equal(f.seen.judged.length, 1, "the rule given a judgment this way judges");
});

test("124-3a a message no model could judge waits in Feed's library, through a restart, and the next pull judges it once there is one; a rule turned off meanwhile asks nothing", async t => {
  const f = await judging(t);
  const rule = await f.rule({ contains: "judge" }), waiting = () => f.count("SELECT count(*) AS n FROM feed_judgments_waiting WHERE question = 'capture'");
  let model = false;
  f.seen.onJudge = async () => { if (!model) throw new ActionError("actions.model_required", "no model", { text_key: "" }); };
  const written = await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, receive("judge-waits")).then(itemOf);
  assert.equal(waiting(), 1, "the message is kept, and so is what it is still to be asked");
  assert.deepEqual(f.ledger().filter(row => row.use_id === feedCaptureUse.use_id), [], "nothing is recorded as judged");
  model = true;
  await f.client.invoke(caller(JUDGING_SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  assert.equal(waiting(), 0);
  assert.deepEqual(f.ledger().filter(row => row.use_id === feedCaptureUse.use_id).map(row => [row.subject.id, row.outcome]), [[written.item_id, "ok"]]);
  model = false;
  await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, receive("judge-off"));
  const asked = f.seen.judged.length;
  await f.client.invoke(caller(JUDGING).context, feedRuleActions.update, { rule_id: rule.rule_id, patch: { enabled: false } });
  model = true;
  await f.client.invoke(caller(JUDGING_SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  assert.deepEqual([waiting(), f.seen.judged.length], [0, asked], "a rule turned off while the message waited is not asked (C-09)");
});

test("RAC-1035 admitting an item to the Inbox asks the Inbox and Home to judge the entry it opened, as the caller, once the entry is committed", async t => {
  const f = await judging(t);
  const item = await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, { request_id: "plain-1", title: "Plain", body: "nothing here" }).then(itemOf);
  assert.deepEqual(f.seen.inbox, [], "no rule matched, so nothing was opened yet");
  const admitted = await f.client.invoke(caller(JUDGING).context, feedInboxActions.admit, { item_id: item.item_id }) as { entry_id: string; created: boolean };
  assert.ok(admitted.created);
  assert.deepEqual(f.seen.inbox, [[feedKey(admitted.entry_id)]], "the Inbox judged the admitted entry");
  assert.ok(f.seen.home.flat().some(subject => subject.kind === "inbox_entry" && subject.id === feedKey(admitted.entry_id)), "Home judged it too");
  assert.equal(f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`, admitted.entry_id), 1, "judged after the commit that wrote it, so the entry was already there");
  // Ignoring the item settles its entry, and restoring it is allowed again: both write the Inbox, so both are actions that may.
  const open = () => f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ? AND status IN ('open', 'in_progress')`, admitted.entry_id);
  assert.equal(open(), 1);
  await f.client.invoke(caller(JUDGING).context, feedItemActions.disposition, { item_id: item.item_id, disposition: "archived" });
  assert.equal(open(), 0, "ignoring the item closed its entry");
  await f.client.invoke(caller(JUDGING).context, feedItemActions.restore, { item_id: item.item_id });
});

// FI-C-08 (specs/.../feed-inbox-runtime-plugins.md §13): a hand-in that a rule admits to the Inbox, without a judgment, opens the entry in the same
// commit as the item, as it did on main where the host's Feed held the Attention module. The platform lets a call write the Inbox only when its
// action declares attention:write (S-68), so `feed.content.receive` declares it; a caller who holds everything else is refused at the entry.
test("FI-C-08 a hand-in a plain rule admits to the Inbox opens its entry with the item; the action declares attention:write, and a caller without it is refused at the entry", async t => {
  const f = await platform(t);
  await f.client.invoke(caller(RULES).context, feedRuleActions.create, { name: "into the Inbox", match: { contains: "admit me" }, admission: "inbox" });
  const entries = (itemId: string) => f.feedDb.prepare(`SELECT reason FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = 'feed_item' AND subject_id = ?`).all(itemId) as Array<{ reason: string }>;
  const admitted = await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, { request_id: "admit-1", title: "Please admit me", body: "b" }).then(itemOf);
  assert.deepEqual(entries(admitted.item_id).map(entry => entry.reason), ["source_rule"], "the rule admitted the item in the hand-in's own commit");
  // The rule also captures what it admits (RAC-510): the item, its entry and its 成果 are there together, and no capture failed.
  assert.equal(f.count("SELECT count(*) AS n FROM artifact_versions WHERE visibility = 'library' AND json_extract(origin_json, '$.subject.id') = ?", admitted.item_id), 1);
  assert.equal(f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE reason = 'artifact_out_failed'`), 0);
  const declared = feedManifest.actions!.find(definition => definition.capability_id === feedContentActions.receive.capability_id)!.action.permissions;
  assert.ok(declared.includes("attention:write"), JSON.stringify(declared));
  const items = f.count("SELECT count(*) AS n FROM feed_items");
  await assert.rejects(f.client.invoke(caller(RECEIVE.filter(permission => permission !== "attention:write")).context, feedContentActions.receive, { request_id: "admit-2", title: "Also admit me", body: "b" }), { code: "actions.forbidden" });
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items"), items, "the refused hand-in wrote nothing");
});

// specs/artifact-positioning A4: the 成果库 opens a captured message through Feed's preview, which reads the version Feed keeps (batch 111),
// not a body the library holds.
test("A4 a captured message previews as Markdown from the version Feed keeps of it", async t => {
  const f = await platform(t, { resident: true });
  await f.client.invoke(caller(RULES).context, feedRuleActions.create, { name: "keep", match: { contains: "keep me" } });
  const item = await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, { request_id: "preview-1", title: "Please keep me", body: "The launch moved to Friday.", url: "https://example.com/launch" }).then(itemOf);
  const { version_uuid } = f.store.db.prepare(`SELECT version_uuid FROM artifact_versions WHERE visibility = 'library' AND json_extract(origin_json, '$.subject.id') = ?`)
    .get(item.item_id) as { version_uuid: string };
  const library = new ArtifactsModule({ db: f.store.db, appendEvent: event => f.store.appendEvent(event), eventCursor: projectId => f.store.eventCursor(projectId) });
  const artifact = library.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid })!;
  assert.equal(artifact.payload, null, "the library holds no body of it");
  const previewAction = feedManifest.actions!.find(definition => definition.capability_id === "feed.artifacts.preview")!;
  const preview = await f.client.invoke(caller(READ).context, previewAction, { artifact }) as { media_type: string; data: string };
  assert.equal(preview.media_type, "text/markdown");
  assert.ok(preview.data.startsWith("# Please keep me\n"), preview.data);
  // The words and the link are in the version Feed keeps, nowhere else the preview could take them from.
  assert.ok(preview.data.includes("The launch moved to Friday.") && preview.data.includes("(https://example.com/launch)"), preview.data);
});

// RAC-510 (specs/.../feed-inbox-runtime-plugins.md §13): what a capture rule matches is kept as a fixed version of the message right after the hand-in's
// own commit (`services.fixedVersions`), and the 成果库 lists it: the producer is Feed's Manifest, the author is the caller. Every action whose items
// the rules judge declares artifact:write, so a caller without it is refused at the entry, and a caller revoked at any point never leaves a capture
// without its message.
test("RAC-510 a hand-in a capture rule matches is kept as a version of the message, as Feed's Manifest and the caller; a caller revoked at any point leaves no capture without its message", async t => {
  const f = await platform(t);
  await f.client.invoke(caller(RULES).context, feedRuleActions.create, { name: "pin it", match: { contains: "pin me" } });
  const pinned = (itemId: string) => f.store.db.prepare(`SELECT i.producer_plugin_id AS plugin, v.created_by AS author FROM artifacts i JOIN artifact_versions v USING (artifact_id, visibility)
    WHERE i.visibility = 'library' AND json_extract(v.origin_json, '$.subject.id') = ?`).all(itemId);
  const written = await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, { request_id: "pin-1", title: "Please pin me", body: "b" }).then(itemOf);
  assert.deepEqual(pinned(written.item_id), [{ plugin: feedManifest.plugin_uuid, author: OWNER }]);
  assert.equal(f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_id = ? AND reason = 'artifact_out_failed'`, written.item_id), 0, "the capture did not fail");
  for (const definition of [feedContentActions.receive, feedRuleActions.evaluate, feedSourceActions.sync, feedSourceActions.wake]) {
    const declared = feedManifest.actions!.find(action => action.capability_id === definition.capability_id)!.action.permissions;
    assert.ok(declared.includes("artifact:write"), `${definition.capability_id}: ${JSON.stringify(declared)}`);
  }
  const items = f.count("SELECT count(*) AS n FROM feed_items");
  await assert.rejects(f.client.invoke(caller(RECEIVE.filter(permission => permission !== "artifact:write")).context, feedContentActions.receive, { request_id: "pin-2", title: "Also pin me", body: "b" }), { code: "actions.forbidden" });
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items"), items, "the refused hand-in wrote nothing");
  const state = () => ({ items: f.count("SELECT count(*) AS n FROM feed_items"), captures: f.count("SELECT count(*) AS n FROM artifacts WHERE visibility = 'library' AND producer_plugin_id = ?", feedManifest.plugin_uuid) });
  const probe = caller(RECEIVE);
  await f.client.invoke(probe.context, feedContentActions.receive, { request_id: "pin-probe", title: "pin me", body: "b" });
  const asked = probe.checks();
  let before = 0, afterCaptured = 0;
  for (let from = 1; from <= asked + 1; from += 1) {
    const was = state();
    await f.client.invoke(caller(RECEIVE, from).context, feedContentActions.receive, { request_id: `pin-sweep-${from}`, title: "pin me", body: "b" }).catch(() => undefined);
    const now = state(), gained = now.items - was.items, captured = now.captures - was.captures;
    // Feed commits first, then keeps the message under `beforeEffect` (C-09): revoked before the commit writes neither, revoked after it keeps nothing.
    assert.ok(captured === 0 || captured === 1, `delivery ${from}: at most one capture`);
    assert.ok(captured <= gained, `delivery ${from}: never pins an artifact without its committed item`);
    if (gained === 0) before += 1; else if (captured === 1) afterCaptured += 1;
  }
  assert.ok(before >= 1 && afterCaptured >= 1, `the sweep reached both sides of the commit (cut off before ${before}, committed and captured ${afterCaptured})`);
});

// RAC-510 (§13, review case 1): a sync cancelled once its pull is done, while it waits to commit, writes none of what its capture rule makes: no
// item, no Inbox entry, no 成果 and no artifact_out_failed.
test("RAC-510 a sync cancelled after its pull and before its commit leaves no item, Inbox entry, 成果 or capture failure", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(RULES).context, feedRuleActions.create, { name: "admit and pin", match: { contains: "Captured" }, admission: "inbox" });
  const state = () => ({ items: f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId),
    entries: f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = 'feed_item' AND reason = 'source_rule'`),
    captures: f.count("SELECT count(*) AS n FROM artifacts WHERE visibility = 'library' AND producer_plugin_id = ?", feedManifest.plugin_uuid),
    failures: f.count(`SELECT count(*) AS n FROM ${ATTENTION_ENTRIES_TABLE} WHERE reason = 'artifact_out_failed'`) });
  // The same rule on an uncancelled pull makes all four but the failure.
  const start = state();
  f.feeds.set(f.entry.feed_url, feedXml([{ id: "captured-a", title: "Captured A" }]));
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const before = state();
  assert.deepEqual([before.items - start.items, before.entries - start.entries, before.captures - start.captures, before.failures], [1, 1, 1, 0]);
  f.feeds.set(f.entry.feed_url, feedXml([{ id: "captured-b", title: "Captured B" }]));
  const call = caller(SYNC), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  // Pause before writing the held body or committing the project changes.
  f.pauseLedger(() => { entered.resolve(); return release.promise; });
  const pending = f.client.invoke(call.context, feedSourceActions.sync, { source_id: f.sourceId })
    .then(() => "written" as const, (error: unknown) => error as { code?: string });
  await entered.promise;
  call.cancel();
  release.resolve();
  assert.equal((await pending as { code?: string }).code, "actions.cancelled");
  assert.deepEqual(state(), before, "nothing of the cancelled sync's commit is there");
  assert.ok(f.holds().length > 0, "the ledger's hold went through before the cancelled commit");
});

// RAC-1036 .. RAC-1038 (4e-2f; provisional numbers until the coordinator assigns the range): what a Runtime Feed sets right with no call. A kept job
// names every body the library keeps in the Home's ledger when the plugin starts (RAC-518 project half), and follows the person's accounts: once
// at start (a change made while it was stopped is not lost), and again each time the Home says a connection changed (RAC-493).
const until = async (condition: () => boolean, what: string) => {
  for (let waited = 0; waited < 5_000; waited += 20) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.fail(`never happened: ${what}`);
};
const connectionChanged = async (f: { running: Awaited<ReturnType<typeof platform>>["running"] }) => {
  assert.equal(f.running.hostEvents.broadcast({ event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1, payload: { connection_id: "any" } }), 1, "Feed hears connection changes");
  await f.running.hostEvents.drain();
};

test("RAC-1036 an account source follows the account the person bound to it: it is set right at start, even for a change made while Feed was stopped", async t => {
  const f = await connecting(t), account = f.connect();
  f.bind(account.connection_id);
  await f.running.runtime.stop(f.installId());
  withConnectorConnections(f.home, store => store.disconnect(account.connection_id));
  await f.running.runtime.start(f.installId());
  await until(() => f.row().status === "disconnected", "the source learned its account is gone");
  assert.equal(f.row().last_error_code, "sources.connector_disconnected");
  // The bookkeeping is the plugin's own: the library keeps it, and no caller's name is on it.
  assert.equal(f.count("SELECT count(*) AS n FROM feed_sources WHERE source_id = ? AND status = 'disconnected'", f.sourceId), 1);
});

test("RAC-1037 a connection change wakes the job: an account that stops working takes its source to disconnected, a working one gives it back, and a paused source stays paused", async t => {
  const f = await connecting(t), account = f.connect();
  const paused = f.of("feed-source-paused");
  f.bind(account.connection_id);
  paused.bind(account.connection_id);
  f.feedDb.prepare("UPDATE feed_sources SET status = 'paused' WHERE source_id = ?").run(paused.sourceId);
  await connectionChanged(f);
  assert.deepEqual([f.row().status, paused.row().status], ["active", "paused"], "an account that works changes nothing");
  withConnectorConnections(f.home, store => store.disconnect(account.connection_id));
  await connectionChanged(f);
  await until(() => f.row().status === "disconnected", "the source learned its account is gone");
  assert.equal(paused.row().status, "paused", "a source the person paused stays paused");
  // The person connects an account again and binds it: the source is usable, and the next change says so.
  const again = f.connect("Again");
  f.bind(again.connection_id, account.connection_id);
  await connectionChanged(f);
  await until(() => f.row().status === "active", "the source is back");
  assert.equal(f.row().last_error_code, null);
  // A source nobody bound an account to is not touched: its sync tells the person.
  const unbound = f.of("feed-source-unbound");
  await connectionChanged(f);
  assert.equal(unbound.row().status, "active");
});

test("restart interrupts a pull before commit, reclaims its abandoned body and fetches the current response", async t => {
  const f = await syncing(t);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const input = { source_id: f.sourceId };
  const call = caller(SYNC);
  f.pauseLedger(async () => f.pauseLedger(() => { entered.resolve(); return release.promise; }));
  const pending = f.client.invoke(call.context, feedSourceActions.sync, input);
  const cancelled = assert.rejects(pending, { code: "actions.cancelled" });
  await Promise.race([entered.promise, pending.then(() => assert.fail("second hold missing"))]);
  call.cancel();
  release.resolve();
  await cancelled;
  const abandoned = f.holds().map(row => row.content_ref);
  assert.ok(abandoned.some(ref => f.bodies().has(ref)));
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", f.sourceId), 0);
  await f.running.runtime.stop(f.installId());
  await f.running.runtime.start(f.installId());
  await until(() => f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ? AND phase = 'interrupted'", f.sourceId) === 1, "pull marked interrupted");
  f.feeds.set(f.entry.feed_url, feedXml([{ id: "new", title: "Fresh article" }]));
  const recovered = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, input) as { created: number };
  assert.equal(recovered.created, 1);
  assert.deepEqual(f.fetched, [f.entry.feed_url, f.entry.feed_url]);
  assert.ok(abandoned.every(ref => !f.bodies().has(ref)));
  assert.deepEqual(f.holds().map(row => row.content_ref), f.named());
});

test("RAC-518 a Runtime Feed names every body its library keeps in the Home's ledger when it starts, so a library that came without its ledger entries is held again", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const held = f.holds().map(hold => hold.content_ref).sort();
  assert.equal(held.length, 2);
  // The library is copied to another Home: the items and their runs are there, the Home's ledger knows nothing of them.
  f.forgetHolds();
  assert.equal(f.holds().length, 0);
  await f.running.runtime.stop(f.installId());
  await f.running.runtime.start(f.installId());
  await until(() => f.holds().length === held.length, "the ledger holds the library's bodies");
  assert.deepEqual(f.holds().map(hold => hold.content_ref).sort(), held);
  assert.ok(f.holds().every(hold => hold.project_id === DEMO_PROJECT_ID && hold.source_id === f.sourceId));
  // Starting again names nothing twice.
  await f.running.runtime.stop(f.installId());
  await f.running.runtime.start(f.installId());
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(f.holds().length, held.length);
});

// FI-C-07 (specs/.../feed-inbox-runtime-plugins.md §13): the Home's ledger may not answer when the instance starts (it starts on its own, maybe
// later); the job tries again rather than leave the library's bodies unnamed.
test("FI-C-07 a start the Home's ledger first refuses still names the library's bodies", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const held = f.holds().map(hold => hold.content_ref).sort(), bodies = f.bodies();
  assert.equal(held.length, 2);
  f.forgetHolds();
  await f.running.runtime.stop(f.installId());
  f.breakLedger(1);
  await f.running.runtime.start(f.installId());
  await until(() => f.holds().length === held.length, "the ledger holds the library's bodies after it first refused");
  assert.deepEqual(f.holds().map(hold => hold.content_ref).sort(), held);
  for (const ref of held) assert.ok(bodies.has(ref), "no body went: the library still holds them");
});

// FI-C-05 (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §13): a pull checks its source again as the first statement of
// every commit body, so a person who pauses, edits or deletes the source while a commit waits for the caller gets nothing of the old pull
// written. The sweep makes the change at each of the caller's checks in turn, which are the points where the call waits; a check inside a
// transaction is passed over, since a change made there would be part of the pull's own write. A change made before the pull read its source
// is simply the source it pulls: that pull begins after the change, and only an edited configuration lets it finish.
type SourceChange = "pause" | "configure" | "delete";
const SOURCE_CHANGES: readonly SourceChange[] = ["pause", "configure", "delete"];
const SOURCE_REFUSALS = new Set(["feed.source_paused", "feed.source_not_found", "feed.source_configuration_changed", "feed.source_changed"]);

function changeSource(feedDb: SqliteDatabase, sourceId: string, change: SourceChange): void {
  if (change === "pause") feedDb.prepare("UPDATE feed_sources SET enabled = 0, status = 'paused' WHERE source_id = ?").run(sourceId);
  else if (change === "configure") feedDb.prepare("UPDATE feed_sources SET config_json = json_set(config_json, '$.fi_c_05', 'changed') WHERE source_id = ?").run(sourceId);
  else feedDb.prepare("UPDATE feed_sources SET config_json = json_set(config_json, '$._molis_work_lifecycle', json_object('deleted_at', ?)) WHERE source_id = ?").run(new Date().toISOString(), sourceId);
}

/** Calls `attempt(k)` for every check `k` a call asks (and two more), changing its source at that check; what the call left is compared with the moment of the change. */
async function sweepSourceChanges(store: LocalProjectDatabase, feedDb: SqliteDatabase, checks: number, attempt: (k: number) => { sourceId: string; call(who: ActionCallContext): Promise<unknown> }) {
  const feedTables = (feedDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'feed%' OR name LIKE '%listener%' OR name LIKE '%signal%' OR name IN ('${ATTENTION_ENTRIES_TABLE}', 'events')) ORDER BY name`)
    .all() as Array<{ name: string }>).map(row => row.name);
  assert.ok(["feed_items", "feed_source_runs", ATTENTION_ENTRIES_TABLE, "listener_deliveries"].every(name => feedTables.includes(name)), feedTables.join());
  // What still waits to be judged, and what the person is told, is settled after the pull: that is not the pull writing.
  const tables = feedTables.filter(name => name !== "feed_judgments_waiting" && name !== "feed_new_mail");
  const snapshot = () => JSON.stringify(tables.map(table => feedDb.prepare(`SELECT * FROM "${table}"`).all()));
  /** The rows that differ between two snapshots, by table: `+table row` written, `-table row` removed. */
  const differences = (before: string, after: string) => tables.flatMap((table, index) => {
    const was = new Set((JSON.parse(before) as unknown[][])[index]!.map(row => JSON.stringify(row))), is = new Set((JSON.parse(after) as unknown[][])[index]!.map(row => JSON.stringify(row)));
    return [...[...is].filter(row => !was.has(row)).map(row => `+${table} ${row}`), ...[...was].filter(row => !is.has(row)).map(row => `-${table} ${row}`)];
  });
  const runs = (sourceId: string) => feedDb.prepare("SELECT * FROM feed_source_runs WHERE source_id = ? ORDER BY run_id").all(sourceId) as Array<{ run_id: string; operation_id: string }>;
  const tally = { refused: { pause: 0, configure: 0, delete: 0 } as Record<SourceChange, number>, midPull: 0, pulledChanged: 0, inTransaction: 0 };
  for (let k = 1; k <= checks + 2; k += 1) {
    const change = SOURCE_CHANGES[k % 3]!, { sourceId, call } = attempt(k), before = runs(sourceId), runsBefore = before.length, what = `${change} at check ${k}`;
    let atChange: { tables: string; runs: Array<{ run_id: string; operation_id: string }> } | undefined, seen = 0;
    const who: ActionCallContext = { actor_id: OWNER, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...WAKE], assert_authority_current: () => {
      if (++seen !== k) return;
      if (store.db.inTransaction || feedDb.inTransaction) { tally.inTransaction += 1; return; }
      feedDb.exec("PRAGMA busy_timeout = 0");
      try { changeSource(feedDb, sourceId, change); } catch (error) {
        if (String(error).includes("locked") || String(error).includes("busy")) { tally.inTransaction += 1; return; }
        throw error;
      } finally {
        feedDb.exec("PRAGMA busy_timeout = 5000");
      }
      atChange = { tables: snapshot(), runs: runs(sourceId) };
    } };
    const outcome = await call(who).then(() => null, (error: unknown) => error);
    if (!atChange) { assert.equal(outcome, null, `${what}: with nothing changed, nothing refuses`); continue; }
    const at = atChange;
    if (outcome === null && snapshot() !== at.tables) {
      // Only a pull begun after the change writes after it: the configuration it pulled is the edited one, and the run it finished is its own.
      assert.equal(change, "configure", `${what}: the pull finished and wrote after the source was changed`);
      const after = runs(sourceId);
      assert.deepEqual(after.filter(run => at.runs.some(old => old.run_id === run.run_id)), at.runs, `${what}: no run begun before the change was carried on`);
      assert.ok(after.length > at.runs.length, `${what}: the pull that wrote began after the change`);
      tally.pulledChanged += 1;
    } else {
      const left = differences(at.tables, snapshot());
      assert.deepEqual(left, [], `${what}: nothing of the pull was written after the change (${String(outcome)}):\n${left.join("\n")}`);
      if (outcome !== null) {
        const code = (outcome as { code?: unknown }).code;
        assert.ok(typeof code === "string" && SOURCE_REFUSALS.has(code), `${what}: refused for its source, not otherwise: ${String(outcome)}`);
        tally.refused[change] += 1;
        if (at.runs.length > runsBefore) tally.midPull += 1;
      }
    }
    feedDb.prepare("UPDATE feed_sources SET enabled = 1, status = 'active', config_json = json_remove(config_json, '$.fi_c_05', '$._molis_work_lifecycle') WHERE source_id = ?").run(sourceId);
  }
  // Each change was refused somewhere, and some refusals came after the pull had begun writing: the waits inside the pull were reached.
  assert.ok(SOURCE_CHANGES.every(change => tally.refused[change] >= 1) && tally.midPull >= 1, JSON.stringify(tally));
  return tally;
}

test("FI-C-05 a public source paused, edited or deleted while a pull waits to commit gets nothing of that pull written", async t => {
  const f = await syncing(t);
  const probe = caller(SYNC);
  await f.client.invoke(probe.context, feedSourceActions.sync, { source_id: f.sourceId });
  await sweepSourceChanges(f.store, f.feedDb, probe.checks(), k => {
    f.feeds.set(f.entry.feed_url, feedXml([{ id: `fi-c-05-${k}`, title: `Change ${k}` }]));
    return { sourceId: f.sourceId, call: who => f.client.invoke(who, feedSourceActions.sync, { source_id: f.sourceId }) };
  });
});

test("FI-C-05 a research library paused, edited or deleted while a pull waits to commit gets nothing of that pull written", async t => {
  const files = new Map<string, string>();
  publishLibrary(files);
  repositoryDns(t, "93.184.216.34");
  const f = await platform(t, { git: libraryGit(files) });
  const { source: { source_id: sourceId } } = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "configured", integration_id: "research-library", values: { repository: "fixture/research", research_source: "observations" } }) as { source: { source_id: string } };
  const probe = caller(SYNC);
  await f.client.invoke(probe.context, feedSourceActions.sync, { source_id: sourceId });
  await sweepSourceChanges(f.store, f.feedDb, probe.checks(), () => ({ sourceId, call: who => f.client.invoke(who, feedSourceActions.sync, { source_id: sourceId }) }));
});

test("FI-C-05 an account source paused, edited or deleted while its Listener pull waits to commit gets nothing of that pull written", async t => {
  const f = await connecting(t), account = f.connect();
  const probe = f.of("feed-source-fi-c-05-probe"), who = caller(SYNC);
  probe.bind(account.connection_id);
  await probe.sync(who);
  // Each attempt has a source of its own: a pull cut off in the middle keeps its lease until it expires (RAC-1026).
  await sweepSourceChanges(f.store, f.feedDb, who.checks(), k => {
    const one = f.of(`feed-source-fi-c-05-${k}`);
    one.bind(account.connection_id);
    return { sourceId: one.sourceId, call: context => f.client.invoke(context, feedSourceActions.sync, { source_id: one.sourceId }) };
  });
});

test("FI-C-05 a source paused, edited or deleted while a timed pull or its schedule waits to commit keeps the schedule the person gave it", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id: f.sourceId, mode: "interval", enabled: true, interval_minutes: 30 });
  dueNow(f.feedDb, f.sourceId);
  const probe = caller(WAKE);
  const wake = (who: ActionCallContext) => f.client.invoke(asFeed(who), feedSourceActions.wake, { source_id: f.sourceId, due_at: new Date().toISOString() });
  assert.deepEqual(await wake(probe.context), { outcome: "completed" });
  await sweepSourceChanges(f.store, f.feedDb, probe.checks(), k => {
    dueNow(f.feedDb, f.sourceId);
    f.feeds.set(f.entry.feed_url, feedXml([{ id: `fi-c-05-tick-${k}`, title: `Tick ${k}` }]));
    return { sourceId: f.sourceId, call: wake };
  });
});

// T396 / PG-045: this segment uses the real Host, Runtime Feed, per-record binding action and built-in registry. No provider override.
type CurrentConnector = "github" | "gmail" | "google-drive";
function currentConnectorResponse(service: CurrentConnector, input: RequestInfo | URL): { response: Response; final: boolean } {
  const path = new URL(String(input)).pathname;
  if (service === "github") {
    if (path === "/user") return { response: Response.json({ id: 17, login: "octo" }, { headers: { "x-oauth-scopes": "notifications, read:user" } }), final: false };
    assert.equal(path, "/notifications");
    return { response: Response.json([{ id: "t396-notification", repository: { full_name: "fixture/project", html_url: "https://github.com/fixture/project" },
      subject: { title: "Captured connector update", type: "Issue", url: "https://api.github.com/repos/fixture/project/issues/1" },
      reason: "subscribed", unread: true, updated_at: "2026-11-01T12:00:00Z" }]), final: true };
  }
  if (service === "gmail") {
    if (path.endsWith("/profile")) return { response: Response.json({ historyId: "200", emailAddress: "me@example.test" }), final: false };
    if (path.endsWith("/messages")) return { response: Response.json({ messages: [{ id: "t396-message" }] }), final: false };
    assert.ok(path.endsWith("/messages/t396-message"));
    return { response: Response.json({ id: "t396-message", snippet: "Captured connector update", labelIds: ["INBOX", "UNREAD"],
      internalDate: "1793534400000", payload: { headers: [{ name: "Subject", value: "Captured connector update" }, { name: "From", value: "colleague@example.test" }] } }), final: true };
  }
  if (path === "/drive/v3/about") return { response: Response.json({ user: { emailAddress: "drive@example.test" } }), final: false };
  assert.equal(path, "/drive/v3/files");
  return { response: Response.json({ files: [{ id: "t396-file", name: "Captured connector update", modifiedTime: "2026-11-01T12:00:00Z", webViewLink: "https://drive.google.com/file/d/t396-file" }] }), final: true };
}

const CURRENT_CONNECTOR_FAULTS = [
  { service: "github", fault: "grant" }, { service: "gmail", fault: "swap" },
  { service: "google-drive", fault: "unbind" }, { service: "github", fault: "cancel" },
] as const;

for (const { service, fault } of CURRENT_CONNECTOR_FAULTS) test(`RAC-2863 RAC-2864 ${service}: a real connector's late response after ${fault} writes no source result, item, Inbox entry, capture or failure`, { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject(`T396 ${service} ${fault}`, ["feed", "inbox"].map(builtinPluginUuid)), client = f.host.actionClient(project.reference);
  const person = () => f.host.localPersonContext(project.reference);
  await client.discover(await person());
  const platform = existingPartitionPluginHost(f.home)?.platform(FEED_PLUGIN_ID, project.project_id);
  assert.ok(platform);
  const install = platform.runtime.list().find(record => record.plugin_id === FEED_PLUGIN_ID)!;
  assert.ok(install.grants.includes("connections:use") && install.grants.includes("sources:pull_connector"));
  const token = `fixture-t396-${service}-${fault}-current`, otherToken = `fixture-t396-${service}-${fault}-other`;
  const account = withConnectorConnections(f.home, store => store.createToken({ serviceId: service, displayName: "Current", token }));
  const other = withConnectorConnections(f.home, store => store.createToken({ serviceId: service, displayName: "Other", token: otherToken }));
  const bind = async (sourceId: string, connectionId: string | null, expectedConnectionId?: string) => client.invoke(await person(), connectorPluginSlotActions.bindRecord,
    { install_id: install.install_id, plugin_id: FEED_PLUGIN_ID, slot_id: service, record_key: sourceId, service_id: service, connection_id: connectionId, ...(expectedConnectionId ? { expected_connection_id: expectedConnectionId } : {}) });
  const source = async (name: string) => {
    const sourceId = (await client.invoke(await person(), feedSourceActions.add_account, { service, name }) as { source: { source_id: string } }).source.source_id;
    await bind(sourceId, account.connection_id);
    return sourceId;
  };
  const positive = await source("positive control"), negative = await source("held response");
  await client.invoke(await person(), feedRuleActions.create, { name: "T396 capture", match: { contains: "Captured" }, admission: "inbox" });
  const read = async () => ({ feed: await client.invoke(await person(), feedQueryActions.snapshot, {}),
    inbox: await client.invoke(await person(), inboxActions.list, {}), artifacts: await client.invoke(await person(), artifactsActions.browser, {}) });
  const before = await read(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let held = false;
  const dispatched: Array<{ held: boolean; authorization: string | null }> = [];
  oauthNetwork(t, async (input, init) => {
    const authorization = new Headers(init.headers).get("authorization");
    dispatched.push({ held, authorization });
    assert.equal(authorization, `Bearer ${token}`, "the selected account is resolved in this Host's Home");
    const answer = currentConnectorResponse(service, input);
    if (held && answer.final) { entered.resolve(); await release.promise; }
    return answer.response;
  });
  const sync = async (source_id: string, signal?: AbortSignal) => client.invoke(await f.host.localPersonContext(project.reference, signal), feedSourceActions.sync, { source_id });
  const control = await sync(positive) as { created: number };
  assert.equal(control.created, 1, "the same production path and fixed response can commit an item");
  const committed = await read();
  assert.equal((committed.feed as { items: unknown[] }).items.length, (before.feed as { items: unknown[] }).items.length + 1);
  assert.equal((committed.inbox as { items: unknown[] }).items.length, (before.inbox as { items: unknown[] }).items.length + 1);
  assert.equal((committed.artifacts as { versions: unknown[] }).versions.length, (before.artifacts as { versions: unknown[] }).versions.length + 1);
  const positiveRequests = dispatched.length, abort = new AbortController();
  held = true;
  const pending = sync(negative, abort.signal).then(() => null, (error: unknown) => error as { code?: string });
  try {
    await Promise.race([entered.promise, pending.then(error => { throw new Error(`Connector ended before its response gate: ${error?.code}`); })]);
    let expected = await read();
    if (fault === "swap" || fault === "unbind") {
      if (fault === "swap") await bind(negative, other.connection_id, account.connection_id);
      else await bind(negative, null);
      expected = await read();
    }
    if (fault === "cancel") abort.abort(new ActionError("actions.cancelled", "调用已取消", { text_key: "" }));
    if (fault === "grant") {
      // The real activation is stopped and the person switches connections:use off in the permission service (perm-11b); no copied
      // context or fake control revokes this pull.
      await platform.runtime.stop(install.install_id);
      await setServiceSwitch(f.host.permissions!.service, FEED_PLUGIN_ID, project.project_id, "connections:use", false);
      assert.equal(f.host.permissions!.service.holdsService({ plugin_uuid: FEED_PLUGIN_ID, space: project.project_id, permission: "connections:use", effect: "external_send" }), false);
    }
    const stored = storedFeedRuns(f.home, project.project_id);
    release.resolve();
    const refusal = await pending;
    assert.ok(refusal, "the late response must reject the original sync");
    assert.deepEqual(storedFeedRuns(f.home, project.project_id), stored, "the refused pull writes nothing, not even its own end");
    if (fault === "swap" || fault === "unbind") assert.equal(refusal.code, "feed.source_connection_changed");
    if (fault === "cancel") assert.equal(refusal.code, "actions.cancelled");
    if (fault === "grant") {
      await setServiceSwitch(f.host.permissions!.service, FEED_PLUGIN_ID, project.project_id, "connections:use", true);
      await platform.runtime.start(install.install_id);
    }
    const after = await read();
    const ended = (state: typeof after) => { const feed = state.feed as { runs: { phase: string }[] }; return { ...state, feed: { ...feed, runs: endedFeedRuns(feed.runs) } }; };
    assert.deepEqual(ended(after), ended(expected), "public owner reads include unchanged source state, items, Inbox failures and all captured versions; the run only reads as ended");
    assert.equal(dispatched.filter(call => call.held).length, positiveRequests, "no extra request follows the refused response");
    const visible = JSON.stringify([after, f.host.callLog!.list(project.project_id)]);
    for (const secret of [token, otherToken, account.credential_ref!, other.credential_ref!]) assert.equal(visible.includes(secret), false, "business outputs and call logs contain no credential");
  } finally { release.resolve(); await pending; }
});

test("FBR-01 FBR-02 FBR-04 FBR-05 owner pages include later data, facets and deduplicated receipt references", async t => {
  const f = await syncing(t);
  await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, { source_id: f.sourceId });
  const feed = createLocalFeedApplication(f.feedDb, undefined, DEMO_PROJECT_ID), source = feed.sources.get(DEMO_PROJECT_ID, f.sourceId);
  f.feedDb.transaction(() => {
    for (let n = 0; n < 405; n++) feed.ingestItem({ source, externalId: `bounded-${n}`, title: `Bounded ${String(n).padStart(3, "0")}`, summary: "summary",
      body: "body only for detail", occurredAt: "2026-11-11T00:00:00Z", attention: false });
  })();
  const prepared: string[] = [], prepare = f.feedDb.prepare.bind(f.feedDb);
  f.feedDb.prepare = <Params extends unknown[] = unknown[], Row = unknown>(sql: string) => {
    prepared.push(sql); return prepare<Params, Row>(sql);
  };
  try { assert.ok(feed.sources.list(DEMO_PROJECT_ID).some(row => row.source_id === source.source_id)); }
  finally { f.feedDb.prepare = prepare; }
  assert.ok(prepared.length > 0);
  assert.ok(prepared.every(sql => !/feed_materials/u.test(sql) && (!/feed_items/u.test(sql)
    || /^SELECT COUNT\(\*\) AS count FROM feed_items WHERE source_id = \?$/u.test(sql.trim().replace(/\s+/gu, " ")))),
    "FBR-01 source reads retain their scalar count but never load item rows or materials");
  const read = async (cursor: string | null, page_size = 200): Promise<FeedDirectorySnapshot> =>
    await f.client.invoke(caller(BODIES).context, feedQueryActions.snapshot, { cursor, page_size, filter: JSON.stringify({ sort: "title" }) }) as FeedDirectorySnapshot;
  const first = await read(null); assert.ok(first.next_cursor);
  const second = await read(first.next_cursor); assert.ok(second.next_cursor);
  const last = await read(second.next_cursor);
  const pages = [first, second, last];
  assert.deepEqual(pages.map(page => page.items.length), [200, 200, 7]);
  assert.equal(last.next_cursor, null);
  assert.equal(new Set(pages.flatMap(page => page.items.map(item => item.item_id))).size, 407);
  assert.ok(pages.every(page => page.facets.reduce((sum, row) => sum + row.count, 0) === 407));
  assert.ok(pages.flatMap(page => page.items).every(item => item.body === null && item.materials.length === 0));
  assert.deepEqual((await read(null, 407)).items.map(item => item.item_id), pages.flatMap(page => page.items.map(item => item.item_id)));
  // A deleted anchor cannot move the first remaining row into the previous page.
  f.feedDb.prepare("DELETE FROM feed_items WHERE item_id = ?").run(first.items.at(-1)!.item_id);
  assert.deepEqual((await read(first.next_cursor)).items.map(item => item.item_id), second.items.map(item => item.item_id));
  const searched = await f.client.invoke(caller(BODIES).context, feedQueryActions.snapshot, { filter: JSON.stringify({ search: "Bounded 404" }) }) as FeedDirectorySnapshot;
  assert.equal(searched.items[0]?.title, "Bounded 404");
  assert.equal(searched.items.length, 1);
  // FBR-11 / N1203: directory summaries preserve refusal status without exposing the full receipt.
  f.feedDb.prepare("UPDATE feed_source_runs SET receipt_json = ? WHERE source_id = ?").run(JSON.stringify({ http_status: 403, retry_after_at: "2026-11-13T00:00:00Z", secret_body: "not-a-summary" }), source.source_id);
  const summary = await read(null);
  assert.ok(summary.runs.some(run => run.receipt?.http_status === 403));
  assert.equal(JSON.stringify(summary.runs).includes("not-a-summary"), false);
  const runIds = Array.from({ length: 12 }, (_, n) => "history-" + String(n).padStart(2, "0"));
  for (const id of runIds) f.feedDb.prepare("INSERT INTO feed_source_runs (run_id,operation_id,source_id,phase,started_at,updated_at) VALUES (?,?,?,'terminal',?,?)")
    .run(id, id, source.source_id, "2099-01-01T00:00:00Z", "2099-01-01T00:00:00Z");
  const runs = feed.runPage(DEMO_PROJECT_ID, { page_size: 4 }, source.source_id);
  assert.deepEqual(runs.items.map(run => run.run_id), runIds.slice(0, 4));
  assert.ok(runs.next_cursor);
  f.feedDb.prepare("DELETE FROM feed_source_runs WHERE run_id = ?").run(runIds[3]!);
  assert.deepEqual(feed.runPage(DEMO_PROJECT_ID, { cursor: runs.next_cursor, page_size: 4 }, source.source_id).items.map(run => run.run_id), runIds.slice(4, 8));
  assert.deepEqual((await read(null)).runs.filter(run => run.run_id.startsWith("history-")).map(run => run.run_id),
    runIds.filter(id => id !== runIds[3]), "the directory includes surviving runs beyond the former eight-run cutoff");
  const refs = Array.from({ length: 405 }, (_, n) => `molis-work-evidence/sha256/${n.toString(16).padStart(64, "0")}`);
  // A single large receipt is expanded and deduplicated inside the owner database, never loaded as a JS snapshot.
  f.feedDb.prepare("UPDATE feed_source_runs SET receipt_json = ? WHERE source_id = ?").run(JSON.stringify({ content_refs: [...refs, ...refs] }), source.source_id);
  const refPages = [...feed.reads.history(source.source_id)];
  assert.ok(refPages.every(page => page.length <= 200));
  const expected = [...new Set([...refs, ...f.holds().map(row => row.content_ref)])].sort();
  assert.deepEqual(refPages.flat(), expected);
  // Since batch 109-1 a partition's library holds one project, so there is no other project in it to keep these references from.
  assert.deepEqual([...feed.reads.history("foreign-source")], []);
});

test("113-6 every source fetched by itself is listed with its next time, however many there are", async t => {
  const f = await syncing(t);
  const feed = createLocalFeedApplication(f.feedDb, undefined, DEMO_PROJECT_ID), source = feed.sources.get(DEMO_PROJECT_ID, f.sourceId);
  const now = Date.now();
  f.feedDb.transaction(() => {
    for (let i = 0; i < 205; i++) feed.sources.upsert({ ...source, source_id: "projection-next-" + i,
      schedule: { mode: "interval", enabled: true, interval_minutes: 60, next_pull_at: new Date(now + (120 + i) * 60_000).toISOString() } });
  })();
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id: source.source_id, mode: "interval", enabled: true, interval_minutes: 60 });
  const { items } = await f.client.invoke(caller(["feed:sources"]).context, { capability_id: "feed.sources.running" }, {}) as SelfRunningCollection;
  assert.equal(items.filter(item => item.id.startsWith("projection-next-") && item.next_at! > new Date(now).toISOString() && item.stop).length, 205);
});

test("118-6 every source followed is listed, fetched by itself or not, without saying which account it uses; a deleted one and what was handed in are not", async t => {
  const f = await connecting(t), account = f.connect("Work mailbox"), feed = createLocalFeedApplication(f.feedDb, undefined, DEMO_PROJECT_ID);
  type Listed = { items: FeedSourceListRow[]; next_cursor: string | null };
  const asAgent = (permissions: readonly string[]) => ({ ...caller(permissions).context, audience: "agent" as const, principal: { kind: "assistant" as const } });
  const list = (input: object = {}, permissions: readonly string[] = READ) => f.client.invoke(asAgent(permissions), feedSourceListAction, input) as Promise<Listed>;
  const register = async (url: string, name: string) => (await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "address", url, name }) as { source: { source_id: string } }).source.source_id;
  const manual = await register("https://example.com/manual.xml", "手动的"), timed = await register("https://example.com/timed.xml", "定时的"), paused = await register("https://example.com/paused.xml", "暂停的"), gone = await register("https://example.com/gone.xml", "删掉的");
  for (const source_id of [timed, paused]) await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.schedule, { source_id, mode: "interval", enabled: true, interval_minutes: 60 });
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: paused, enabled: false });
  await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id: gone, history_decision: "retain_history" });
  await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, receive("handed-in"));
  f.bind(account.connection_id);
  await f.sync();
  const at = f.row().last_sync_at;
  assert.ok(typeof at === "string");
  // A failed fetch keeps the time of the last one that went through.
  feed.sources.upsert({ ...feed.sources.get(DEMO_PROJECT_ID, manual), last_sync_at: at, last_outcome: "failed", last_error_code: "rss.unreachable", status: "error" });

  // One that broke off reached no result: the outcome before it stands, and the error tells.
  feed.sources.upsert({ ...feed.sources.get(DEMO_PROJECT_ID, timed), last_outcome: "completed", last_error_code: "feed.sync_interrupted", status: "error" });

  const { items, next_cursor } = await list(), row = (id: string) => items.find(item => item.source_id === id);
  assert.equal(next_cursor, null);
  assert.deepEqual(items.map(item => item.source_id).sort(), [manual, timed, paused, f.sourceId].sort());
  assert.deepEqual(row(manual), { source_id: manual, label: "手动的", name: "手动的", kind: "rss", account: false, state: "error", last_fetched_at: at, last_outcome: "failed", last_error: "rss.unreachable", every_minutes: null, next_fetch_at: null });
  assert.deepEqual([row(timed)!.every_minutes, row(timed)!.last_fetched_at, row(timed)!.state, row(timed)!.last_outcome, row(timed)!.last_error], [60, null, "error", "completed", "feed.sync_interrupted"]);
  assert.ok(Date.parse(row(timed)!.next_fetch_at!) > Date.now());
  assert.deepEqual([row(paused)!.state, row(paused)!.every_minutes, row(paused)!.next_fetch_at], ["paused", null, null], "a paused one is not fetched by itself, whatever its schedule");
  assert.deepEqual(row(f.sourceId), { source_id: f.sourceId, label: "GitHub", name: "GitHub", kind: "github", account: true, state: "active", last_fetched_at: at, last_outcome: "completed", last_error: null, every_minutes: null, next_fetch_at: null });
  for (const kept of ["Work mailbox", account.connection_id, "example.com"]) assert.equal(JSON.stringify(items).includes(kept), false, `${kept} is not told`);

  const first = await list({ page_size: 3 }), rest = await list({ page_size: 3, cursor: first.next_cursor });
  assert.deepEqual([...first.items, ...rest.items], items, "pages leave none out");
  assert.equal(rest.next_cursor, null);
  await assert.rejects(list({}, ["feed:sources"]), { code: "actions.forbidden" }, "seeing them all takes reading Feed");
  const declared = feedManifest.actions!.find(action => action.capability_id === feedSourceListAction.capability_id)!.action;
  assert.deepEqual([declared.audiences, declared.permissions, declared.explicit_plugin_permissions], [["user", "agent"], ["feed:read"], ["feed:read"]], "another plugin on the way holds feed:read itself");
});

const asAssistant = (context: ActionCallContext): ActionCallContext => ({ ...context, audience: "agent", principal: { kind: "assistant" } });
/** Three followed feeds beside the one `syncing` made, and how to fetch several of them as the Assistant does. */
async function several(t: TestContext) {
  const f = await syncing(t);
  const add = async (name: string, slug: string) => {
    const url = `https://example.com/${slug}.xml`;
    f.feeds.set(url, feedXml([{ id: slug, title: `From ${slug}` }]));
    return (await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "address", url, name }) as { source: { source_id: string } }).source.source_id;
  };
  const ids = { a: await add("甲", "a"), b: await add("乙", "b"), c: await add("丙", "c") };
  const many = (sources: readonly string[], who = caller(SYNC)) => f.client.invoke(asAssistant(who.context), feedSourceActions.sync_many, { sources: [...sources] });
  const items = (id: string) => f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", id);
  return { ...f, add, ids, many, items };
}

test("118-6 one approved list fetches every source in it, and each answers for itself", async t => {
  const f = await several(t);
  f.feeds.delete("https://example.com/b.xml");
  await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id: f.ids.c, enabled: false });
  const { sources } = await f.many(["甲", "乙", "丙"]);
  assert.deepEqual(sources.map(row => [row.source_id, row.name, row.outcome, row.created, row.error]), [
    [f.ids.a, "甲", "completed", 1, null], [f.ids.b, "乙", "failed", 0, "provider_unavailable"], [f.ids.c, "丙", "failed", 0, "feed.source_paused"]]);
  assert.deepEqual([f.items(f.ids.a), f.items(f.ids.b), f.items(f.ids.c)], [1, 0, 0]);
  assert.equal((await f.many(["甲"])).sources[0]!.created, 0, "what was already received is not brought in twice");
});

test("118-6 a source is named on the card or nothing is fetched: a bare id, a name two sources share and one nobody has are refused before any fetch", async t => {
  const f = await several(t);
  const twin = await f.add("甲", "twin"), before = f.fetched.length;
  await assert.rejects(f.many([f.ids.b]), { code: "actions.input_invalid" }, "an id says nothing to the person");
  await assert.rejects(f.many(["乙", "甲"]), { code: "feed.source_not_found" }, "the name alone would not say which");
  await assert.rejects(f.many(["乙", "没有这个"]), { code: "feed.source_not_found" });
  await assert.rejects(f.many([]), { code: "actions.input_invalid" });
  assert.deepEqual([f.fetched.length, f.items(f.ids.b)], [before, 0], "not even the one that was named right");
  const { items } = await f.client.invoke(asAssistant(caller(READ).context), feedSourceListAction, {});
  const labels = items.filter(row => row.name === "甲").map(row => row.label).sort();
  assert.deepEqual(labels, [`甲 · ${f.ids.a}`, `甲 · ${twin}`].sort());
  assert.deepEqual((await f.many(labels)).sources.map(row => row.created), [1, 1]);
  // A name that reads like another source's label takes a label of its own, so neither stands for the other.
  const mimic = `甲 · ${f.ids.a}`, third = await f.add(mimic, "mimic");
  const again = await f.client.invoke(asAssistant(caller(READ).context), feedSourceListAction, {});
  assert.equal(new Set(again.items.map(row => row.label)).size, again.items.length);
  assert.deepEqual((await f.many([mimic])).sources.map(row => row.source_id), [f.ids.a]);
  assert.equal(f.items(third), 0);
});

test("118-6 fetching still asks the person each time, and an AI has no way to fetch one card at a time", async t => {
  const f = await several(t);
  const views = await f.client.discover(asAssistant(caller(SYNC).context)), many = views.find(view => view.capability_id === feedSourceActions.sync_many.capability_id);
  assert.ok(many);
  assert.equal(directEligible(many, views, new Set()), false, "it cannot be taken back, so it never runs without a yes");
  assert.equal(many.action.delegation, "confirmation-only", "a yes is for this list this once, never kept for good");
  assert.equal(views.some(view => view.capability_id === feedSourceActions.sync.capability_id), false);
  await assert.rejects(f.client.invoke(asAssistant(caller(SYNC).context), feedSourceActions.sync, { source_id: f.ids.a }), { code: "actions.forbidden" });
  await assert.rejects(f.many(["甲"], caller(SYNC.filter(permission => permission !== "sources:pull_public_feed"))), { code: "actions.forbidden" });
  assert.equal(f.items(f.ids.a), 0);
});

test("118-6 a yes that is taken back or a stop ends the whole list, and nothing is written once the call has answered", async t => {
  const probe = caller(SYNC), whole = await several(t);
  await whole.many(["甲", "乙", "丙"], probe);
  const f = await several(t), all = () => [f.ids.a, f.ids.b, f.ids.c].map(f.items), settle = () => new Promise(done => setTimeout(done, 60));
  await assert.rejects(f.many(["甲", "乙", "丙"], caller(SYNC, 1)), { code: "actions.forbidden" });
  assert.deepEqual([f.fetched.length, all()], [0, [0, 0, 0]], "refused before anything is asked of a source");
  for (const from of [2, 6, Math.floor(probe.checks() / 3), Math.floor(probe.checks() / 2)]) {
    await assert.rejects(f.many(["甲", "乙", "丙"], caller(SYNC, from)), { code: "actions.forbidden" }, `from check ${from}`);
    const answered = all(); await settle();
    assert.deepEqual(all(), answered, `nothing goes on behind the refusal from check ${from}`);
  }
  const stopped = caller(SYNC), call = f.many(["甲", "乙", "丙"], stopped);
  stopped.cancel();
  await assert.rejects(call, { code: "actions.cancelled" });
  const answered = all(); await settle();
  assert.deepEqual(all(), answered);
});

test("118-6 what goes wrong inside one source is its own answer: a rule that may not file does not take the others with it, nor hide what came in", async t => {
  const f = await judging(t);
  f.feeds.set("https://example.com/plain.xml", feedXml([{ id: "plain", title: "Plain" }]));
  await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, { kind: "address", url: "https://example.com/plain.xml", name: "普通的" });
  const { items: listed } = await f.client.invoke(asAssistant(caller(READ).context), feedSourceListAction, {}), ruled = listed.find(row => row.source_id === f.sourceId)!;
  await f.rule({ source_id: f.sourceId });
  const { sources } = await f.client.invoke(asAssistant(caller(JUDGING_SYNC.filter(permission => permission !== "inbox:write")).context), feedSourceActions.sync_many, { sources: [ruled.label, "普通的"] });
  assert.deepEqual(sources.map(row => [row.outcome, row.created]), [["completed", 2], ["completed", 1]], "both came in");
  // Whichever is done first judges what waits for both.
  assert.deepEqual(sources.map(row => row.error).filter(Boolean), ["actions.forbidden"]);
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", sources[1]!.source_id), 1);
});

test("118-6 an account source without its account says so in the same list, and the others are fetched", async t => {
  const f = await connecting(t), account = f.connect(), other = f.of("feed-source-github-2");
  f.feedDb.prepare("UPDATE feed_sources SET name = '工作 GitHub' WHERE source_id = ?").run(other.sourceId);
  f.bind(account.connection_id);
  const { sources } = await f.client.invoke(asAssistant(caller(SYNC).context), feedSourceActions.sync_many, { sources: ["GitHub", "工作 GitHub"] });
  assert.deepEqual(sources.map(row => [row.name, row.outcome, row.created]), [["GitHub", "completed", 1], ["工作 GitHub", "failed", 0]]);
  assert.match(sources[1]!.error!, /needs_auth|connection|auth/u);
  assert.equal(other.items(), 0);
});

// QEA-74: the source owner must recheck after its actual Home hold reply, before the platform stores the body.
test("QEA-74 pausing a source through its action while Home hold waits prevents any later body write", { timeout: 60_000 }, async t => {
  const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  const f=await syncing(t);
  f.feeds.set(f.entry.feed_url, feedXml([{id:"late-hold",title:"Body that must not be written after pause"}]));
  f.pauseLedger(()=>{entered.resolve();return release.promise;});
  const pending=f.client.invoke(caller(SYNC).context,feedSourceActions.sync,{source_id:f.sourceId}).then(()=>null,(error:unknown)=>error);
  await entered.promise;
  let held:string[]=[];
  try {
    held=f.holds().map(row=>row.content_ref);
    assert.equal(held.length,1);
    assert.deepEqual(f.named(),held,"the run names the body before its Home hold returns");
    assert.ok(held.every(ref=>!f.bodies().has(ref)),"the body has not been written yet");
    const paused=await f.client.invoke(caller(CONFIGURE).context,feedSourceActions.enabled,{source_id:f.sourceId,enabled:false}) as {source:{enabled:boolean}};
    assert.equal(paused.source.enabled,false);
  } finally { release.resolve(); }
  const outcome=await pending as {code?:string};
  assert.equal(outcome?.code,"feed.source_paused");
  assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?",f.sourceId),0);
  assert.equal(f.sourceEvents("sync_completed"),0);
  assert.deepEqual(held.map(ref=>f.bodies().has(ref)),[false],"a pause accepted while Home held the reply must stop the ensuing body write");
  await f.client.invoke(caller(CONFIGURE).context,feedSourceActions.enabled,{source_id:f.sourceId,enabled:true});
  const recovered=await f.client.invoke(caller(SYNC).context,feedSourceActions.sync,{source_id:f.sourceId}) as {created:number};
  assert.equal(recovered.created,1);
  assert.deepEqual(f.holds().map(row=>row.content_ref),held,"the retry retains the same ledger reference without duplication");
  assert.ok(held.every(ref=>f.bodies().has(ref)),"the successful retry writes the body");
  await f.client.invoke(caller(DELETE).context,feedSourceActions.delete,{source_id:f.sourceId,history_decision:"delete_local_history"});
  assert.equal(f.holds().length,0);assert.ok(held.every(ref=>!f.bodies().has(ref)),"deleting the recovered source clears its actual body");

});

// QEA-73/74: hold only the real platform plan's reply, after permission and owner planning have run.
for (const change of ["pause", "configure", "delete", "cancel", "revoke", "pause-after-terminal"] as const) {
  test(`QEA-74 a ${change} accepted while the real SourcePull plan waits refuses later work`, { timeout: 60_000 }, async t => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let waiting = false, allowed = true, fetched = 0;
    const original = caller(SYNC);
    t.after(() => { waiting = false; release.resolve(); original.cancel(); });
    const f = await platform(t, { ledger: true, afterPlan: async () => { if (waiting) { entered.resolve(); await release.promise; } },
      fetch: async () => { fetched++; return new Response(feedXml([{ id:"planned-body", title:"Body after a current plan" }]), { headers: { "content-type":"application/rss+xml" } }); } });
    const registered = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register,
      { kind: "web_query", query: "planned" }) as { source:{source_id:string} };
    const source_id = registered.source.source_id, input = { source_id };
    if (change === "pause-after-terminal") await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, input);
    waiting = true;
    const context = { ...original.context, assert_authority_current() { if (!allowed) throw new ActionError("actions.forbidden", "revoked during plan", { text_key: "" }); } };
    const before = [fetched, f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ?", source_id), f.holds().length];
    const pending = f.client.invoke(context, feedSourceActions.sync, input).then(() => null, (error: unknown) => error);
    await entered.promise;
    assert.deepEqual([fetched, f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ?", source_id), f.holds().length], before, "planning fetched and wrote nothing");
    try {
      if (change.startsWith("pause")) await f.client.invoke(caller(CONFIGURE).context, feedSourceActions.enabled, { source_id, enabled:false });
      else if (change === "configure") await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.update, { source_id, scope: "changed" });
      else if (change === "delete") await f.client.invoke(caller(DELETE).context, feedSourceActions.delete, { source_id, history_decision:"retain_history" });
      else if (change === "cancel") original.cancel();
      else allowed = false;
    } finally { waiting = false; release.resolve(); }
    const error = await pending as { code?:string };
    const expected = change.startsWith("pause") ? "feed.source_paused" : change === "configure" ? "feed.source_configuration_changed"
      : change === "delete" ? "feed.source_not_found" : change === "cancel" ? "actions.cancelled" : "actions.forbidden";
    assert.equal(error?.code, expected);
    assert.deepEqual([fetched, f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ?", source_id), f.holds().length], before, "no pull or run follows the refused plan, even after an earlier pull completed");
  });
}

for (const change of ["configure", "delete", "cancel", "revoke"] as const) {
  test(`QEA-74 ${change} during the actual Home hold prevents body writes and preserves named references`, { timeout:60_000 }, async t => {
    const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>(), original=caller(SYNC);
    let allowed=true;
    t.after(()=>{release.resolve();original.cancel();});
    const f=await syncing(t,{custom:true});
    f.feeds.set(f.entry.feed_url,feedXml([{id:"held-ref",title:"A held body"}]));
    f.pauseLedger(()=>{entered.resolve();return release.promise;});
    const context={...original.context,assert_authority_current(){if(!allowed)throw new ActionError("actions.forbidden","revoked while holding", { text_key: "" });}};
    const input={source_id:f.sourceId};
    const pending=f.client.invoke(context,feedSourceActions.sync,input).then(()=>null,(error:unknown)=>error);
    await Promise.race([entered.promise, pending.then(error => { throw error ?? new Error("sync completed before the expected Home hold"); })]);
    const held=f.holds().map(row=>row.content_ref);
    try {
      assert.equal(held.length,1);assert.deepEqual(f.named(),held);assert.ok(held.every(ref=>!f.bodies().has(ref)));
      if(change==="configure")await f.client.invoke(caller(DESCRIBE).context,feedSourceActions.update,{source_id:f.sourceId,values: { feed_url:"https://example.com/reconfigured.xml" }});
      else if(change==="delete")await f.client.invoke(caller(DELETE).context,feedSourceActions.delete,{source_id:f.sourceId,history_decision:"retain_history"});
      else if(change==="cancel")original.cancel();else allowed=false;
    } finally {release.resolve();}
    const error=await pending as {code?:string};
    assert.equal(error?.code,change==="configure"?"feed.source_configuration_changed":change==="delete"?"feed.source_not_found":change==="cancel"?"actions.cancelled":"actions.forbidden");
    assert.ok(held.every(ref=>!f.bodies().has(ref)),"no body is written after the accepted change");
    assert.equal(f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?",f.sourceId),0);assert.equal(f.sourceEvents("sync_completed"),0);
    assert.deepEqual(f.named(),held,"the interrupted run still names everything the Home holds");
    if(change==="delete")return;
    if(change==="configure")await f.client.invoke(caller(DESCRIBE).context,feedSourceActions.update,{source_id:f.sourceId,values: { feed_url:f.entry.feed_url }});
    const recovered=await f.client.invoke(caller(SYNC).context,feedSourceActions.sync,input) as {created:number};
    assert.equal(recovered.created,1);assert.equal(f.holds().length,1);assert.ok(held.every(ref=>f.bodies().has(ref)));
    await f.client.invoke(caller(DELETE).context,feedSourceActions.delete,{source_id:f.sourceId,history_decision:"delete_local_history"});
    assert.equal(f.holds().length,0);assert.ok(held.every(ref=>!f.bodies().has(ref)));
  });
}


// QEA-73: the real Feed Runtime consumer uses the same public plan, the default web search source (the built-in AnySearch transport here)
// and the public link reader for the result page (113-5 ⑥), not a fabricated pull receipt.
test("QEA-73 a Runtime Feed pulls a web query through SourcePull and replays without repeated network or writes", { timeout: 30_000 }, async t => {
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false });
  const f = await platform(t, { ledger: true });
  const query = "interview evidence  ".repeat(120) + "full search term";
  const name = "Team mail digest " + "briefing".repeat(260);
  const registered = await f.client.invoke(caller(DESCRIBE).context, feedSourceActions.register, {
    kind: "web_query", query, name,
  }) as { source: { source_id: string } };
  const input = { source_id: registered.source.source_id, idempotency_key: "qea73-web-query" };
  const result = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, input) as { created: number; run: { phase: string; outcome: string } };
  assert.deepEqual([result.created, result.run.phase, result.run.outcome], [1, "terminal", "completed"]);
  assert.deepEqual(seen.calls, ["search", "page"]);
  assert.ok(JSON.stringify(seen.arguments).includes(query), "the public search receives the whole configured query");
  const snapshot = (provider: string) => f.client.invoke(caller(BODIES).context, feedQueryActions.snapshot, {
    filter: JSON.stringify({ search: name, provider }),
  }) as Promise<FeedDirectorySnapshot>;
  assert.deepEqual((await snapshot("other")).items.map(item => [item.source_id, item.provider]), [[input.source_id, "other"]]);
  assert.deepEqual((await snapshot("gmail")).items, [], "source display words do not classify a provider");
  assert.equal(f.holds().length, 1);
  assert.ok(f.bodies().has(f.holds()[0]!.content_ref), "the real platform wrote the retained source body");
  const counts = () => [f.count("SELECT count(*) AS n FROM feed_items WHERE source_id = ?", input.source_id),
    f.count("SELECT count(*) AS n FROM feed_source_runs WHERE source_id = ?", input.source_id), f.holds().length, seen.connections];
  const before = counts();
  const replay = await f.client.invoke(caller(SYNC).context, feedSourceActions.sync, input) as { replayed: boolean; created: number };
  assert.deepEqual([replay.replayed, replay.created], [true, 0]);
  assert.deepEqual(counts(), before);
});

test("F-pm3-03 Runtime Feed validates Gmail source scopes without throwing not-implemented", async t => {
  const f = await connecting(t);
  const added = await f.client.invoke(caller([...WRITE, "sources:pull_connector"]).context, feedSourceActions.add_account, {
    service: "gmail",
    name: "Work Gmail",
  }) as { source: { source_id: string; sync_kind: string; config: Record<string, unknown> } };
  assert.equal(added.source.sync_kind, "gmail");
  const update = (scope: string) => f.client.invoke(caller(DESCRIBE).context, feedSourceActions.update, {
    source_id: added.source.source_id,
    scope,
  }) as Promise<{ source: { config: Record<string, unknown> } }>;

  const starred = await update("is:starred");
  assert.equal(starred.source.config.scope, "is:starred");
  const unread = await update("IN:INBOX   is:unread");
  assert.equal(unread.source.config.scope, "in:inbox is:unread");
  const important = await update("  IS:IMPORTANT  ");
  assert.equal(important.source.config.scope, "is:important");
  const defaulted = await update("");
  assert.equal(defaulted.source.config.scope, "in:inbox is:unread");
  await assert.rejects(update("in:trash"), { code: "feed.source_invalid_configuration" });
  const persisted = f.feedDb.prepare("SELECT config_json FROM feed_sources WHERE source_id = ?").get(added.source.source_id) as { config_json: string };
  assert.equal((JSON.parse(persisted.config_json) as { scope?: string }).scope, "in:inbox is:unread");
});

test("F-pm3-09 a hand-in judges only its own item and entry without draining other queued work", async t => {
  const f = await judging(t);
  await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, {
    request_id: "existing-queued-item",
    title: "PR #418",
    body: "Existing queued item before the hand-in",
  });
  f.seen.judged.length = 0;
  f.seen.inbox.length = 0;
  f.seen.home.length = 0;
  await f.rule({ contains: "PR #418" }, "demo-rule");
  await f.rule({ contains: "judged" }, "hand-in-rule");
  assert.deepEqual([f.seen.judged.length, f.seen.inbox.length, f.seen.home.length], [0, 0, 0]);

  const written = await f.client.invoke(caller(JUDGING).context, feedContentActions.receive, handIn("judged-isolated")).then(itemOf);
  assert.equal(f.seen.judged.length, 1, "only the new item is judged");
  assert.ok(f.seen.judged[0]!.includes("Body of judged-isolated"));
  const entries = f.entriesOf(written.item_id);
  assert.equal(entries.length, 1);
  assert.deepEqual(f.seen.inbox.flat(), [feedKey(entries[0]!.entry_id)], "only the new item's Inbox entry is judged");
  assert.deepEqual(
    judgedSubjects(f),
    [`feed_item:${written.item_id}`, `inbox_entry:${feedKey(entries[0]!.entry_id)}`].sort(),
    "Home judges only the new item and entry",
  );
});

test("F-pm3-09 feed.items.inbox flushes the exact manual Inbox entry rather than an existing source_rule entry", async t => {
  const f = await judging(t);
  await f.client.invoke(caller(RULES).context, feedRuleActions.create, {
    name: "plain-admit",
    match: { contains: "manual-target" },
    admission: "inbox",
  });
  const written = await f.client.invoke(caller(RECEIVE).context, feedContentActions.receive, {
    request_id: "manual-target-1",
    title: "manual-target",
    body: "body of manual target",
  }).then(itemOf);
  const initialEntries = f.entriesOf(written.item_id);
  assert.equal(initialEntries.length, 1);
  assert.equal(initialEntries[0]!.reason, "source_rule");

  f.seen.inbox.length = 0;
  await f.client.invoke(caller(JUDGING).context, feedItemActions.inbox, { item_id: written.item_id });
  const manualEntry = f.entriesOf(written.item_id).find(entry => entry.reason === "manual");
  assert.ok(manualEntry && manualEntry.entry_id !== initialEntries[0]!.entry_id);
  assert.deepEqual(f.seen.inbox.flat(), [feedKey(manualEntry.entry_id)], "manual admission judges the manual entry, not the older source_rule entry");
});

test("F-pm3-09 a judged step whose write is undone leaves neither its item nor anything to judge", async t => {
  const directory = mkdtempSync(join(tmpdir(), "feed-judgeown-rollback-"));
  const file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const judgedItems: string[] = [];
  const judgedEntries: string[] = [];
  const feed = createLocalFeedApplication(store.db, {
    homeJudgment: async subject => { judgedItems.push(`${subject.kind}:${subject.id}`); },
    inboxJudgment: async entry => { judgedEntries.push(entry.entry_id); },
  });
  const now = new Date().toISOString();
  const source = feed.sources.upsert({
    project_id: DEMO_PROJECT_ID,
    source_id: "src-judgeown-rollback",
    kind: "manual",
    definition_id: null,
    sync_kind: "manual",
    name: "Manual",
    description: "",
    status: "active",
    enabled: true,
    item_count: 0,
    origin: "molis_work",
    config: {},
    schedule: { mode: "manual" },
    cursor: {},
    credential_ref: null,
    account_label: null,
    last_sync_at: null,
    last_outcome: null,
    last_error_code: null,
    imported_at: now,
    updated_at: now,
  });
  let pending: Promise<unknown> | undefined;
  assert.throws(() => feedDatabaseOf(store.db, DEMO_PROJECT_ID).transaction(() => {
    pending = feed.ingestItemJudged({
      source,
      externalId: "rollback-ext-1",
      title: "Should not linger",
      summary: "summary",
      occurredAt: now,
      attention: { reason: "source_rule" },
    });
    throw new ActionError("actions.cancelled", "aborted inside the write", { text_key: "" });
  })(), { code: "actions.cancelled" });

  await pending;
  await feed.flushPendingJudgments();
  assert.deepEqual(feed.snapshot(DEMO_PROJECT_ID).feed_items.filter(item => item.source_id === source.source_id), []);
  assert.deepEqual(judgedItems, []);
  assert.deepEqual(judgedEntries, []);
});

test("F-pm3-10 account reconciliation never resurrects a source retired while connections.describe is suspended", async t => {
  const directory = mkdtempSync(join(tmpdir(), "feed-reconcile-retired-"));
  const file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const feed = createLocalFeedApplication(store.db);
  const now = new Date().toISOString();
  const source = feed.sources.upsert({
    project_id: DEMO_PROJECT_ID,
    source_id: "src-reconcile-retired",
    kind: "github",
    definition_id: "github",
    sync_kind: "github",
    name: "Work GitHub",
    description: "",
    status: "disconnected",
    enabled: true,
    item_count: 0,
    origin: "molis_work",
    config: {},
    schedule: { mode: "manual" },
    cursor: {},
    credential_ref: null,
    account_label: null,
    last_sync_at: null,
    last_outcome: null,
    last_error_code: "sources.connector_disconnected",
    imported_at: now,
    updated_at: now,
  });

  const describeEntered = Promise.withResolvers<void>();
  const describeRelease = Promise.withResolvers<void>();
  const commitDone = Promise.withResolvers<void>();
  const commitResults: boolean[] = [];
  let changedCalls = 0;
  const stop = new AbortController();
  t.after(() => { describeRelease.resolve(); stop.abort(); });

  let runningJob: Promise<void> | undefined;
  const background = standIn<PluginBackgroundClient>({
    keep(_jobId: string, run: (control: PluginJobControl) => Promise<void>) {
      const control = standIn<PluginJobControl>({ signal: stop.signal, beforeEffect: async () => {} });
      runningJob = run(control);
    },
  });
  const connections = standIn<NonNullable<Parameters<typeof keepFeedReconcile>[1]["connections"]>>({
    async describe() {
      describeEntered.resolve();
      await describeRelease.promise;
      return { bound: true, state: "connected", display_name: "Octocat", origin: "oauth" };
    },
  });

  keepFeedReconcile(background, {
    feed,
    projectId: DEMO_PROJECT_ID,
    connections,
    async commit<T>(_control: PluginJobControl, body: () => T) {
      const result = body();
      if (typeof result === "boolean") {
        commitResults.push(result);
        commitDone.resolve();
      }
      return result;
    },
    hold: undefined,
    onSourceStateChanged: () => { changedCalls += 1; },
  }, createConnectionWatch());

  await describeEntered.promise;
  feed.sources.retire(DEMO_PROJECT_ID, source.source_id, "retain_history");
  describeRelease.resolve();
  await commitDone.promise;
  stop.abort();
  await runningJob;

  assert.deepEqual(commitResults, [false]);
  assert.equal(changedCalls, 0);
  const persisted = feed.sources.get(DEMO_PROJECT_ID, source.source_id);
  assert.equal(persisted.status, "disconnected");
  assert.equal(persisted.enabled, false);
  assert.ok((persisted.config._molis_work_lifecycle as { deleted_at?: string } | undefined)?.deleted_at);
});

test("P1-64: C-09 refusals propagate from completeFailure and work-events while missing Goal keeps fallback label", async t => {
  const directory = mkdtempSync(join(tmpdir(), "feed-p164-refusals-"));
  const file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  // (a) completeFailure must rethrow cancellations and forbidden refusals instead of swallowing them.
  let attentionError: unknown;
  const captureFeed = assembleFeedApplication({
    projectId: DEMO_PROJECT_ID,
    sql: fromProjectConnection(store.db),
    ledger: standIn<Parameters<typeof assembleFeedApplication>[0]["ledger"]>({}),
    attention: () => standIn<ReturnType<Parameters<typeof assembleFeedApplication>[0]["attention"]>>({
      query: { findForSubject: () => { throw attentionError; } },
      commands: {},
    }),
    deferCapture: () => {},
    appendEvent: () => {},
    subscribeInboxCreated: () => {},
  });
  for (const error of [
    new ActionError("actions.cancelled", "cancelled", { text_key: "common.error.cancelled" }),
    new ActionError("actions.forbidden", "revoked", { text_key: "common.error.forbidden" }),
  ]) {
    attentionError = error;
    assert.throws(() => captureFeed.capture.completeFailure({ project_id: DEMO_PROJECT_ID, item_id: "item-1" } as never), { code: error.code });
  }

  // (b) work-events checks caller.signal before iterating and only swallows not_found when reading Goal titles.
  const feed = createLocalFeedApplication(store.db);
  const now = new Date().toISOString();
  const source = feed.sources.upsert({
    project_id: DEMO_PROJECT_ID, source_id: "src-work-events", kind: "manual", definition_id: null, sync_kind: "manual",
    name: "Manual", description: "", status: "active", enabled: true, item_count: 0, origin: "molis_work",
    config: {}, schedule: { mode: "manual" }, cursor: {}, credential_ref: null, account_label: null,
    last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
  });
  const { item } = feed.ingestItem({ source, externalId: "we-1", title: "Linked item", summary: "s", occurredAt: now, attention: false });
  feed.linkGoal(DEMO_PROJECT_ID, item.item_id, "goal-missing", "promoted");
  installHostUiText();
  const window = { from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString(), now };
  const baseCaller = { actor_id: OWNER, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["feed:read", "inbox:read"], signal: new AbortController().signal, beforeEffect: async () => {}, assert_authority_current: () => {} };

  let readCalls = 0;
  const eventsFor = (readSubject: NonNullable<Parameters<typeof createFeedContentHandlers>[3]>) =>
    createFeedContentHandlers(feed, DEMO_PROJECT_ID, async current => current, readSubject)[0]!;

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    async () => eventsFor(async () => { readCalls += 1; return { title: "Goal" } as never; }).handle({ ...baseCaller, signal: preAborted.signal }, window),
    { name: "AbortError" },
  );
  assert.equal(readCalls, 0);

  await assert.rejects(
    async () => eventsFor(async () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "common.error.forbidden" }); }).handle(baseCaller, window),
    { code: "actions.forbidden" },
  );

  const abortMidCall = new AbortController();
  await assert.rejects(
    async () => eventsFor(async () => { abortMidCall.abort(); throw new Error("interrupted"); }).handle({ ...baseCaller, signal: abortMidCall.signal }, window),
    { name: "AbortError" },
  );

  const words = pluginPackageText(feedManifest);
  assert.ok(words);
  const missingResult = await runWithLocale("zh", () => runWithRegisteredText(words, () => eventsFor(async () => {
    throw new ActionError("actions.subject_unavailable", "missing goal", { text_key: "common.error.not-found" });
  }).handle(baseCaller, window))) as { events: Array<{ facts: Array<[string, string]> }> };
  assert.equal(missingResult.events.length, 1);
  assert.ok(missingResult.events[0]!.facts.some(([, value]) => value.includes("goal-missing")));
});

test("P1-64: what a rolled-back write would have had judged is never judged; the committed one is judged once", async t => {
  const f = await judging(t);
  await f.rule({ contains: "judge" });
  const db = feedDatabaseOf(f.store.db, DEMO_PROJECT_ID);
  const asked: string[] = [];
  const feed = createDemoFeedApplication(f.store.db, { captureJudgment: async event => { asked.push(event.item_id); }, homeJudgment: async subject => { asked.push(subject.id); } }, DEMO_PROJECT_ID);
  const source = feed.sources.get(DEMO_PROJECT_ID, f.sourceId);
  const bring = (externalId: string) => feed.ingestItem({ source, externalId, title: "judge me", summary: "s", occurredAt: new Date().toISOString(), attention: false }).item.item_id;
  db.exec("BEGIN"); bring("undone"); db.exec("ROLLBACK");
  await feed.flushPendingJudgments();
  assert.deepEqual(asked, [], "a rolled-back message leaves nothing to judge");
  const kept = bring("kept");
  await feed.flushPendingJudgments(); await feed.flushPendingJudgments();
  assert.deepEqual(asked, [kept, kept], "the capture rule and Home were each asked once");
});

test("P1-64: runtime connector sync holding single-process lease takes over stale DB lease left by a cancelled pull", async t => {
  const directory = mkdtempSync(join(tmpdir(), "feed-p164-lease-"));
  const file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

  const { createRuntimeConnectorSync } = await import("../plugins/native/feed/dist/runtime-connector.js");
  const feedDb = feedDatabaseOf(store.db, DEMO_PROJECT_ID);
  const sql = fromProjectConnection(feedDb);
  const feed = createLocalFeedApplication(store.db);
  const now = new Date().toISOString();
  const source = feed.sources.upsert({
    project_id: DEMO_PROJECT_ID, source_id: "src-lease-takeover", kind: "github", definition_id: "github", sync_kind: "github",
    name: "GitHub", description: "", status: "active", enabled: true, item_count: 0, origin: "molis_work",
    config: {}, schedule: { mode: "manual" }, cursor: {}, credential_ref: null, account_label: null,
    last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
  });
  let firstAttempt = true;
  const controller = new AbortController();
  const sync = createRuntimeConnectorSync({
    feed, caller: caller(SYNC).context,
    projectId: DEMO_PROJECT_ID,
    sql,
    signals: new SignalsModule(sql).commands,
    commit: async operation => operation(),
    acquireSync: createFeedSourceSyncLease(),
    appendEvent: () => {},
    services: {
      connections: {
        describe: async () => ({ bound: true, state: "connected", display_name: "octocat", origin: "oauth" }),
      } as never,
      connector: {
        open: async () => ({ adapter: { plugin_id: "github", schema_version: 1 } }),
        pull: async () => {
          if (firstAttempt) {
            firstAttempt = false;
            controller.abort();
            throw new DOMException("aborted", "AbortError");
          }
          return {
            receipt_id: "r-2", connection_id: "c-1", driver_id: "github",
            started_at: now, completed_at: now,
            result: { ok: true, mode: "live", events: [], cursor_after: { ok: true } },
          };
        },
        adapt: async () => { throw new Error("unused"); },
      } as never,
    },
  });

  await assert.rejects(
    sync.sync(source.source_id, { idempotencyKey: "pull-1", signal: controller.signal }),
    { name: "AbortError" },
  );
  const stale = feedDb.prepare("SELECT lease_owner, lease_expires_at FROM listener_instances WHERE source_id = ?").get(source.source_id) as { lease_owner: string | null; lease_expires_at: string | null };
  assert.ok(stale.lease_owner, "runtime cancel leaves DB lease row rather than writing after cancel");
  assert.ok(Date.parse(stale.lease_expires_at!) > Date.now(), "DB lease has not expired yet");

  const retried = await sync.sync(source.source_id, { idempotencyKey: "pull-2" });
  assert.equal(retried.run.phase, "terminal");
  assert.equal(retried.run.outcome, "completed");
  const cleared = feedDb.prepare("SELECT lease_owner FROM listener_instances WHERE source_id = ?").get(source.source_id) as { lease_owner: string | null };
  assert.equal(cleared.lease_owner, null);
});

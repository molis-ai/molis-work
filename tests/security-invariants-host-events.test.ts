import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  HOST_ASSISTANT_WORK_CHANGED_EVENT, HOST_EVENT_SOURCE, HOST_REVIEW_SETTLED_EVENT, HOST_WORKSPACE_CHANGED_EVENT,
  type PluginContribution, type PluginDefinition, type PluginEventDeliveryContext, type PluginEventDeliveryFailure, type PluginEventRecord,
  type PluginEventSubscribeDeclaration, type PluginHostServices, type PluginManifest, type PluginPermissionDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { AssistantStore, createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, observeReviewSettlements, reviewSettlementForwarder, seedDemoBoard, servicePermission, type AgentWritePlaces } from "@molis-ai/molis-work-app-local-host/testing";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { currentPluginAction, ledBy, PluginHostEvents, type PluginHostEventsLifecycle, SqlitePluginPrivateStorage, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { scheduledTellings } from "../apps/local-host/dist/assistant/assistant-work-tellings.js";
import { noteProjectOpened, noteProjectReleased } from "../apps/local-host/dist/periodic-tasks.js";
import { deferred } from "./fixtures/home-runtime.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { agreeToTheirOwn, setServiceSwitch } from "./fixtures/runtime-grants.js";
import { preinstalled, preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// S-54: a host event (X-6) goes only to the installation it is addressed to — for `host.review.settled@1`, the one that asked for
// the review — or, for a broadcast such as `host.workspace.changed@1`, to each installation of the project that holds the type's
// permission, declared and granted; and only while that very activation runs, is enabled and subscribes in its current Manifest.
// It is not stored, never starts a plugin, is never replayed, and runs outside any action as the subscriber itself.

const A = "f5a059f5-1406-4c46-9530-894c2ac5ec7d", B = "a6c24d73-2e91-49e9-983d-812d8c01c7c9", C = "e7e93edc-f752-491b-85aa-15917b22c86f";
const W = "274b5936-2364-4949-82e1-92ed163715c8", V = "b5c0c0cf-d210-4e79-95d4-f9631a52303b", R = "91163f31-82a7-4d27-a668-882f03c53b06";
const SETTLED: PluginEventSubscribeDeclaration = { event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1 };
const CHANGED: PluginEventSubscribeDeclaration = { event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 1 };
const READ: PluginPermissionDeclaration = { permission: "workspace:read", reason: "工作区变了就重读" };
const OWNER: ActionCallContext = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };

function manifestFor(pluginId: string, subscribes: PluginEventSubscribeDeclaration[], actions: ActionDefinition[] = [],
  permissions: PluginPermissionDeclaration[] = []): PluginManifest {
  return { plugin_uuid: pluginId, name: pluginId,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    events: { publishes: [{ event_type_id: `${pluginId}.noted`, type_version: 1 }], subscribes }, actions };
}

/**
 * A plugin that records what it hears. Each start is one activation; its `stop` ends it, as the Host withdraws the caller an
 * activation asked with (PG-009), so an authority taken from it stops holding once it stops, is disabled or reinstalled.
 */
function probe(pluginId: string, subscribes: PluginEventSubscribeDeclaration[], permissions: PluginPermissionDeclaration[] = []) {
  const settleNow: ActionDefinition<{ review_id: string }, boolean> = { capability_id: `${pluginId}.settle-now`, operation: "command",
    action: { scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], title: "结算一项审查", description: "结算一项审查",
      kind: "operation", effect: "local_write", input_schema: { type: "object", required: ["review_id"], properties: { review_id: { type: "string" } } },
      output_schema: { type: "boolean" } } };
  const state = {
    heard: [] as { record: PluginEventRecord; context: PluginEventDeliveryContext; action: unknown }[],
    starts: 0, activation: { live: false }, services: undefined as PluginHostServices | undefined,
    /** Set by a test: what `onEvent` does after it records the event. */
    handle: undefined as ((record: PluginEventRecord, context: PluginEventDeliveryContext) => Promise<void> | void) | undefined,
    /** Set by a test: what the plugin's own action does inside the action. */
    inside: undefined as ((reviewId: string) => void) | undefined,
    /** Set by a test: what the plugin's stop hook waits for before it returns. */
    stopping: undefined as Promise<unknown> | undefined,
  };
  // It publishes an event of its own, so it holds the event client a plugin publishes through (X6-03).
  const definition: PluginDefinition = { manifest: manifestFor(pluginId, subscribes, [settleNow], permissions),
    event_types: [{ event_type_id: `${pluginId}.noted`, type_version: 1, validate: (payload: unknown) => payload }], async start(context) {
    state.starts += 1; state.activation = { live: true }; state.services = context.services;
    return { views: [], actions: [{ ...settleNow, handle: (_caller: ActionCallContext, input: unknown) => { state.inside?.((input as { review_id: string }).review_id); return true; } }],
      // A plugin that subscribes to nothing may not hand over a handler at all (`plugin.contribution_unredeemed`).
      ...subscribes.length === 0 ? {} : { onEvent: async (record: PluginEventRecord, eventContext: PluginEventDeliveryContext) => {
        state.heard.push({ record, context: eventContext, action: currentPluginAction() });
        await state.handle?.(record, eventContext);
      } } };
  }, async stop() { state.activation.live = false; await state.stopping; } };
  return { definition, settleNow, state, heard: () => state.heard.map(item => item.record) };
}

/** A plugin that rereads a workspace when it changes: it subscribes to `host.workspace.changed@1` and declares `workspace:read`. */
const watcher = (pluginId: string) => probe(pluginId, [CHANGED], [READ]);

/**
 * The project platform the Host builds, a review queue, and the settlement forwarder the Host wires between them. `extra` are
 * started with the three probes every test has, each as a bundled plugin, so it holds every permission it declares.
 */
async function platform(t: TestContext, extra: ReturnType<typeof probe>[] = [], places?: AgentWritePlaces) {
  const home = mkdtempSync(join(tmpdir(), "host-events-")), file = join(home, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID), privateStorage = new SqlitePluginPrivateStorage(store.db);
  // What each plugin holds is the person's switch in the permission service, as the Host's Runtime asks it (perm-11b).
  const permissions = testPermissionService({ cautious: [DEMO_PROJECT_ID] });
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest), home: null,
    servicePermits: servicePermission(() => permissions, DEMO_PROJECT_ID) });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [DEMO_PROJECT_ID] }), decisions: reviewDecisionStorage().store }), forwarder = reviewSettlementForwarder(running.hostEvents);
  queue.observe(review => queue.registerDecisionHandler(review.review_id, async (_input, commit) => commit()));
  forwarder.update(listener => observeReviewSettlements(queue, DEMO_PROJECT_ID, listener, places));
  const failures: PluginEventDeliveryFailure[] = [];
  running.hostEvents.observeFailures(failure => failures.push(failure));
  t.after(async () => {
    forwarder.stop();
    try {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const asker = probe(A, [SETTLED]), bystander = probe(B, [SETTLED]), deaf = probe(C, []), all = [asker, bystander, deaf, ...extra];
  await agreeToTheirOwn(permissions, all.map(item => item.definition), DEMO_PROJECT_ID);
  const report = await running.start(all.map(item => (preinstalledEntry(running, item.definition))));
  assert.deepEqual(report.running.toSorted(), all.map(item => item.definition.manifest.plugin_uuid).toSorted(), JSON.stringify(report));
  const installOf = (pluginId: string) => running.runtime.list().find(install => install.plugin_id === pluginId)!;
  let counter = 0;
  /** A plugin operation `who` asks for now, still waiting for a person. */
  const request = (who: ReturnType<typeof probe>, projectId = DEMO_PROJECT_ID, writes = true) => {
    const reviewId = `review-${++counter}`, pluginId = who.definition.manifest.plugin_uuid, asked = who.state.activation;
    queue.request({ reference: { owner: { kind: "agent-review" as const, project_id: projectId, plugin_id: pluginId, install_id: installOf(pluginId).install_id }, id: reviewId, version: "proposal-1" }, review_id: reviewId, run: null, project_id: projectId, plugin_id: pluginId, kind: "operation",
      operation: { kind: "git-operation", operation_id: `operation-${counter}`, workspace_id: "w", writes_workspace: writes, directory: "/repo", plugin_text: { literal: "Probe" } },
      document: { kind: "operation", title_text: { literal: "Commit" }, action_text: { literal: "提交暂存区" }, fields: [] }, requested_at: "2026-10-22T00:00:00Z" },
    { plugin_id: pluginId, install_id: installOf(pluginId).install_id, kind: "git-operation", holds: () => asked.live });
    return reviewId;
  };
  /** A plugin operation `who` asks for now, approved by a person and handed to its execution owner. */
  const ask = async (who: ReturnType<typeof probe>, projectId = DEMO_PROJECT_ID, writes = true) => {
    const reviewId = request(who, projectId, writes);
    await queue.respond({ review_id: reviewId, version: "proposal-1", decision: "approve", actor_id: "owner" });
    queue.consumeApproval(reviewId);
    return reviewId;
  };
  const settled = async () => { await running.hostEvents.drain(); };
  /** The person switching one permission of a plugin off or back on in the permission service. */
  const setService = (pluginId: string, permission: string, enabled: boolean) => setServiceSwitch(permissions, pluginId, DEMO_PROJECT_ID, permission, enabled);
  return { running, queue, asker, bystander, deaf, request, ask, settled, failures, installOf, setService, client: actions.client, db: store.db };
}

test("X6-01 S-54 a settled review goes only to the installation that asked for it, never to another subscriber or another project", async t => {
  const { running, queue, asker, bystander, ask, settled, installOf, db } = await platform(t);
  for (const outcome of ["succeeded", "failed", "unknown"] as const) {
    const reviewId = await ask(asker);
    if (outcome === "unknown") queue.uncertain(reviewId, { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" });
    else queue.settle(reviewId, outcome === "succeeded" ? { ok: true } : { ok: false, error: { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
    await settled();
    const record = asker.heard().at(-1)!;
    assert.deepEqual(record.payload, { review_id: reviewId, kind: "git-operation", operation_id: reviewId.replace("review-", "operation-"), workspace_id: "w", outcome });
    assert.equal(record.event_type_id, HOST_REVIEW_SETTLED_EVENT);
    assert.equal(record.source_plugin_id, HOST_EVENT_SOURCE);
    assert.equal(record.source_install_id, HOST_EVENT_SOURCE);
    assert.equal(record.correlation_id, reviewId);
    assert.equal(record.sequence, 0, "not in the event log");
    assert.equal(asker.state.heard.at(-1)!.context.install_id, installOf(A).install_id);
  }
  assert.equal(asker.heard().length, 3);
  assert.deepEqual(bystander.heard(), [], "a plugin that subscribes to the same type hears nothing of a review it did not ask for");
  // The bystander's own review reaches it, and not the asker.
  const own = await ask(bystander);
  queue.settle(own, { ok: true });
  await settled();
  assert.deepEqual(bystander.heard().map(record => record.correlation_id), [own]);
  assert.equal(asker.heard().length, 3);
  // A review of another project is not this project's to send.
  queue.settle(await ask(asker, "another-project"), { ok: true });
  await settled();
  assert.equal(asker.heard().length, 3);
  assert.deepEqual(running.events.log(DEMO_PROJECT_ID).filter(record => record.event_type_id.startsWith("host.")), [], "host events are not in the event log");
  assert.deepEqual(db.prepare("SELECT event_id FROM plugin_events WHERE event_type_id LIKE 'host.%'").all(), [], "nor in the project's library");
});

test("X6-02 S-54 an installation that does not subscribe gets nothing, and a stopped subscriber is not started for one", async t => {
  const { running, queue, asker, deaf, ask, settled, installOf } = await platform(t);
  queue.settle(await ask(deaf), { ok: true });
  await settled();
  assert.deepEqual(deaf.heard(), [], "asked for the review, but its Manifest does not subscribe");
  assert.equal(running.hostEvents.notify({ plugin_id: C, install_id: installOf(C).install_id },
    { event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1, payload: {} }), false);
  await running.runtime.stop(installOf(A).install_id);
  const starts = asker.state.starts;
  assert.equal(running.hostEvents.notify({ plugin_id: A, install_id: installOf(A).install_id },
    { event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1, payload: {} }), false, "not running: dropped, not kept");
  await settled();
  assert.equal(asker.state.starts, starts, "never started for a host event");
  assert.notEqual(installOf(A).state, "running");
  assert.deepEqual(asker.heard(), []);
});

test("X6-03 S-54 a plugin cannot publish a host event, and its services offer no way to send one", async t => {
  const { asker } = await platform(t);
  const events = asker.state.services!.events!;
  assert.throws(() => events.publish({ event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1, payload: {} }), { code: "plugin.event_type_reserved" });
  assert.equal("notify" in events, false, "the plugin's event client only publishes its own events");
  assert.equal(Reflect.get(events, "notify"), undefined);
  assert.equal(Object.keys(asker.state.services!).some(key => /host.?events/i.test(key)), false, "no host-event service is handed to a plugin");
});

test("X6-04 S-54 a Manifest subscribes to a host event by type and version only, and only to one the Host publishes", () => {
  const parse = (subscribes: unknown[]) => parsePluginManifest({ ...manifestFor(A, []), events: { publishes: [], subscribes } } as PluginManifest);
  assert.doesNotThrow(() => parse([SETTLED]));
  assert.throws(() => parse([{ ...SETTLED, from_plugin_ids: [B] }]), declarationRefusal(/Subscription to host event host\.review\.settled takes no source plugin/));
  assert.throws(() => parse([{ ...SETTLED, from_plugin_ids: [] }]), declarationRefusal(/takes no source plugin/));
  assert.throws(() => parse([{ event_type_id: "host.review.other", type_version: 1 }]), declarationRefusal(/The host has no event host\.review\.other@1/));
  assert.throws(() => parse([{ ...SETTLED, type_version: 2 }]), declarationRefusal(/The host has no event host\.review\.settled@2/));
  assert.throws(() => parse([{ event_type_id: "molis.anything", type_version: 1 }]), declarationRefusal(/The host has no event molis\.anything@1/));
  assert.throws(() => parse([{ event_type_id: `${B}.changed`, type_version: 1 }]), declarationRefusal(/must name its source plugins explicitly/),
    "another plugin's event still names its source");
});

test("X6-05 S-54 a reinstalled, disabled, stopped or restarted installation gets nothing asked for or queued before", async t => {
  const { running, queue, asker, ask, settled, failures, installOf } = await platform(t);
  const install = () => installOf(A).install_id;
  // Reinstalled: the installation id stays, the activation that asked is gone.
  const beforeReinstall = await ask(asker);
  await running.runtime.stop(install());
  await running.runtime.uninstall(install());
  running.runtime.install({ definition: preinstalled(asker.definition), deployment: "local", grants: [] });
  await running.runtime.start(install());
  queue.settle(beforeReinstall, { ok: true });
  await settled();
  assert.deepEqual(asker.heard(), [], "the new installation does not hear what the old one asked for");
  // Disabled.
  const beforeDisable = await ask(asker);
  running.supervisor.revoke(A);
  queue.settle(beforeDisable, { ok: true });
  await settled();
  assert.deepEqual(asker.heard(), []);
  await running.supervisor.enable(A);
  await settled();
  assert.deepEqual(asker.heard(), [], "enabling again replays nothing");
  // Stopped after queued: the first handler holds the queue, the second waits; stopping aborts the first and drops the second.
  const entered = deferred(), release = deferred();
  asker.state.handle = async (_record, context) => { entered.resolve(); await Promise.race([release.promise, new Promise(resolve => context.signal.addEventListener("abort", resolve))]); };
  const first = await ask(asker), second = await ask(asker);
  queue.settle(first, { ok: true });
  queue.settle(second, { ok: true });
  await entered.promise;
  assert.deepEqual(asker.heard().map(record => record.correlation_id), [first], "the second is queued behind the first");
  const handlerContext = asker.state.heard.at(-1)!.context;
  await running.runtime.stop(install());
  release.resolve();
  await settled();
  assert.equal(handlerContext.signal.aborted, true, "stopping aborts the running handler");
  assert.throws(() => handlerContext.beforeEffect(), { code: "plugin.event_delivery_revoked" });
  assert.deepEqual(asker.heard().map(record => record.correlation_id), [first], "queued before the stop, dropped at dispatch");
  assert.equal(failures.at(-1)?.code, "plugin.subscriber_revoked");
  // Restarted after queued: the same installation runs again, but not the activation the event was queued for.
  await running.runtime.start(install());
  const held = deferred(), letGo = deferred();
  asker.state.handle = async () => { held.resolve(); await letGo.promise; };
  const third = await ask(asker), fourth = await ask(asker);
  queue.settle(third, { ok: true });
  queue.settle(fourth, { ok: true });
  await held.promise;
  asker.state.handle = undefined;
  await running.runtime.stop(install());
  await running.runtime.start(install());
  letGo.resolve();
  await settled();
  assert.deepEqual(asker.heard().map(record => record.correlation_id), [first, third], "the fourth was queued for an activation that is gone");
  // An address that is not the running installation is refused outright.
  assert.equal(running.hostEvents.notify({ plugin_id: A, install_id: "another-install" }, { event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1, payload: {} }), false);
});

test("X6-05 S-54 a crashing installation gets nothing queued for it, even while its own stop hook is still running", async t => {
  const { running, queue, asker, ask, settled, failures, installOf } = await platform(t);
  // The first handler holds the queue, the second waits behind it; then the installation crashes.
  const entered = deferred(), stopHook = deferred();
  asker.state.handle = async (_record, context) => { entered.resolve(); await new Promise(resolve => context.signal.addEventListener("abort", resolve)); };
  const first = await ask(asker), second = await ask(asker);
  queue.settle(first, { ok: true });
  queue.settle(second, { ok: true });
  await entered.promise;
  asker.state.handle = undefined;
  // A crash stops the executor first and only then forgets the contribution, so the plugin's stop hook runs while the
  // installation still reads as running: the second must not reach it then.
  asker.state.stopping = stopHook.promise;
  const crashed = running.runtime.reportCrash(installOf(A).install_id);
  try {
    await settled();
    assert.deepEqual(asker.heard().map(record => record.correlation_id), [first], "queued before the crash, dropped at dispatch");
    assert.equal(failures.at(-1)?.code, "plugin.subscriber_revoked");
  } finally { stopHook.resolve(); }
  assert.equal((await crashed).install.state, "crashed");
});

test("X6-06 S-54 an Agent's own change sends no settlement to anyone, and a review restored from history sends nothing at all", async t => {
  const watching = watcher(W);
  const { queue, asker, bystander, deaf, settled } = await platform(t, [watching], places({ "run-1": "/repo" }));
  queue.request({ reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: A, install_id: "install" }, id: "agent-own", version: "proposal-1" }, review_id: "agent-own", run: { run_id: "run-1", session_id: "s-1" }, project_id: DEMO_PROJECT_ID, plugin_id: A, kind: "command",
    document: { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"] }, requested_at: "2026-10-22T00:00:00Z" });
  await queue.respond({ review_id: "agent-own", version: "proposal-1", decision: "approve", actor_id: "owner" });
  queue.consumeApproval("agent-own");
  queue.settle("agent-own", { ok: true });
  const restored = { reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: A, install_id: "install" }, id: "restored", version: "proposal-1" }, review_id: "restored", run: null, project_id: DEMO_PROJECT_ID, plugin_id: A, kind: "operation" as const,
    operation: { kind: "git-operation", operation_id: "operation-restored", workspace_id: "w", writes_workspace: true, directory: "/repo", plugin_text: { literal: "Probe" } },
    document: { kind: "operation" as const, title_text: { literal: "Commit" }, action_text: { literal: "提交暂存区" }, fields: [] }, requested_at: "2026-10-22T00:00:00Z" };
  queue.restoreDecision(restored, { status: "approved", decided_by: "owner", decided_at: "2026-10-22T00:00:00Z", note: null });
  queue.settle("restored", { ok: true }, { restored: true });
  queue.restoreDecision({ ...restored, review_id: "restored-later", reference: { ...restored.reference, id: "restored-later" } }, { status: "approved", decided_by: "owner", decided_at: "2026-10-22T00:00:00Z", note: null });
  queue.uncertain("restored-later", { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" });
  await placed();
  await settled();
  // The restored ones ran in an earlier process, before anything running now started: no workspace change to announce either.
  for (const item of [asker, bystander, deaf]) assert.deepEqual(item.heard(), [], item.definition.manifest.plugin_uuid);
  assert.deepEqual(watching.heard().map(record => record.payload), [{ workspace_id: "w", cause: "agent-change" }], "only the Agent's own change, as a workspace change (BL-366)");
});

/** An Agent's write is placed after the settlement returns: let that finish before the host events drain. */
const placed = () => new Promise(resolve => setImmediate(resolve));

/** The places an Agent's write is matched against: each round's frozen directory, and the project's one workspace `w` at `/repo`. */
function places(rounds: Record<string, string>, gate?: Promise<unknown>): AgentWritePlaces {
  return {
    async runDirectory(run) { await gate; return rounds[run.run_id] ?? null; },
    async workspaces() { return [{ workspace_id: "w", canonical_path: "/repo", realpath_verified: true, display_name: "repo" },
      { workspace_id: "w-docs", canonical_path: "/repo/docs", realpath_verified: true, display_name: "docs" }]; },
  };
}

test("RAC-331 BL-366 S-54 an Agent's approved write is announced to the workspace it landed in, whatever its outcome; one that never ran, another project's, or one outside every workspace is not", async t => {
  const watching = watcher(W);
  const { queue, asker, bystander, deaf, settled } = await platform(t, [watching], places({ "run-1": "/repo", "run-2": "/elsewhere" }));
  let counter = 0;
  const agent = (document: Parameters<AgentReviewQueue["request"]>[0]["document"], options: { run?: string; project?: string } = {}) => {
    const reviewId = `agent-${++counter}`;
    queue.request({ reference: { owner: { kind: "agent-review" as const, project_id: options.project ?? DEMO_PROJECT_ID, plugin_id: A, install_id: "install" }, id: reviewId, version: "proposal-1" }, review_id: reviewId, run: { run_id: options.run ?? "run-1", session_id: "s-1" }, project_id: options.project ?? DEMO_PROJECT_ID, plugin_id: A,
      kind: document.kind, document, requested_at: "2026-10-23T00:00:00Z" });
    return reviewId;
  };
  const approve = async (reviewId: string) => { await queue.respond({ review_id: reviewId, version: "proposal-1", decision: "approve", actor_id: "owner" }); queue.consumeApproval(reviewId); return reviewId; };
  const edit = (extra: object = {}) => ({ kind: "text-edit" as const, target_path: "a.ts", exists: true, before_text: "a", after_text: "b", ...extra });
  const command = { kind: "command" as const, command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"] };
  const heard = () => watching.heard().map(record => record.payload);

  queue.settle(await approve(agent(edit())), { ok: true });
  queue.settle(await approve(agent(command)), { ok: false, error: { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
  queue.uncertain(await approve(agent(command)), { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" });
  // A subtask's root inside the project names the deepest workspace that holds it. (An integration is a plugin's operation since
  // batch 109-2, announced by its kind's `writes_workspace`: X6-12.)
  queue.settle(await approve(agent(edit({ workspace_path: "/repo/docs/guide" }), { run: "run-2" })), { ok: true });
  await placed(); await settled();
  // Each write is placed on its own, so they may arrive in any order.
  assert.deepEqual(heard().map(payload => JSON.stringify(payload)).toSorted(), [
    { workspace_id: "w", cause: "agent-change" }, { workspace_id: "w", cause: "agent-change" }, { workspace_id: "w", cause: "agent-change" },
    { workspace_id: "w-docs", cause: "agent-change" },
  ].map(payload => JSON.stringify(payload)));

  // Refusals: rejected (never ran), another project's, a round whose directory is outside every workspace, a subtask's own worktree,
  // a round that is gone, and kinds that write no directory. (A review with no round is refused when asked: the queue needs one.)
  const rejected = agent(edit());
  await queue.respond({ review_id: rejected, version: "proposal-1", decision: "reject", actor_id: "owner" });
  queue.settle(await approve(agent(edit(), { project: "another-project" })), { ok: true });
  queue.settle(await approve(agent(edit(), { run: "run-2" })), { ok: true });
  queue.settle(await approve(agent(edit({ workspace_path: "/tmp/subtask" }))), { ok: true });
  queue.settle(await approve(agent(edit(), { run: "run-gone" })), { ok: true });
  queue.settle(await approve(agent({ kind: "tool-operation", tool: "open", summary_text: ["打开"], fields: [] })), { ok: true });
  queue.settle(await approve(agent({ kind: "mcp", server: "s", tool: "t", arguments_json: "{}" })), { ok: true });
  await placed(); await settled();
  assert.equal(heard().length, 4, JSON.stringify(heard()));
  // The payload names the workspace and the cause only; nobody is addressed a settlement for an Agent's write.
  for (const item of [asker, bystander, deaf]) assert.deepEqual(item.heard(), [], item.definition.manifest.plugin_uuid);
});

test("BL-366 a round that wrote many files is read once to place them, and one that was not there is asked for again", async t => {
  const watching = watcher(W), found: Record<string, string> = { "run-1": "/repo" }, known = places(found), read: string[] = [];
  const { queue, settled } = await platform(t, [watching], { ...known, runDirectory: run => { read.push(run.run_id); return known.runDirectory(run); } });
  const write = async (run_id: string, id: string) => {
    queue.request({ reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: A, install_id: "install" }, id, version: "proposal-1" }, review_id: id, run: { run_id, session_id: "s" }, project_id: DEMO_PROJECT_ID, plugin_id: A,
      kind: "text-edit", document: { kind: "text-edit", target_path: `${id}.ts`, exists: true, before_text: "a", after_text: "b" }, requested_at: "2026-12-29T00:00:00Z" });
    await queue.respond({ review_id: id, version: "proposal-1", decision: "approve", actor_id: "owner" });
    queue.consumeApproval(id);
    queue.settle(id, { ok: true });
  };
  for (let at = 0; at < 20; at += 1) await write("run-1", `many-${at}`);
  await write("run-late", "early");
  await placed(); await settled();
  assert.deepEqual([read, watching.heard().length], [["run-1", "run-late"], 20]);
  found["run-late"] = "/repo";
  await write("run-late", "again");
  await placed(); await settled();
  assert.deepEqual([read.at(-1), read.length, watching.heard().length], ["run-late", 3, 21]);
});

test("RAC-331 BL-366 S-54 an Agent's write still being placed when the Host stops forwarding is not announced", async t => {
  const watching = watcher(W);
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const { queue, settled, running } = await platform(t, [watching], places({ "run-1": "/repo" }, gate));
  const forwarder = reviewSettlementForwarder(running.hostEvents);
  forwarder.update(listener => observeReviewSettlements(queue, DEMO_PROJECT_ID, listener, places({ "run-1": "/repo" }, gate)));
  queue.request({ reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: A, install_id: "install" }, id: "late", version: "proposal-1" }, review_id: "late", run: { run_id: "run-1", session_id: "s-1" }, project_id: DEMO_PROJECT_ID, plugin_id: A, kind: "text-edit",
    document: { kind: "text-edit", target_path: "a.ts", exists: true, before_text: "a", after_text: "b" }, requested_at: "2026-10-23T00:00:00Z" });
  await queue.respond({ review_id: "late", version: "proposal-1", decision: "approve", actor_id: "owner" });
  queue.consumeApproval("late");
  queue.settle("late", { ok: true });
  forwarder.stop();
  open();
  await placed(); await settled();
  // The helper's own forwarder still runs: it alone announces the write, once.
  assert.deepEqual(watching.heard().map(record => record.payload), [{ workspace_id: "w", cause: "agent-change" }]);
});

test("X6-07 S-54 a settlement inside an action is delivered outside it, as the subscriber itself; a failing handler changes nothing", async t => {
  const { queue, asker, ask, settled, failures, installOf, client } = await platform(t);
  const reviewId = await ask(asker);
  let receipt: unknown;
  asker.state.inside = id => { receipt = queue.settle(id, { ok: true }); };
  asker.state.handle = () => { throw new Error("the subscriber failed"); };
  assert.equal(await client.invoke(OWNER, asker.settleNow, { review_id: reviewId }), true, "the settling action is not affected");
  await settled();
  assert.equal((receipt as { effect_settled?: boolean }).effect_settled, true, "the settlement stands");
  const heard = asker.state.heard.at(-1)!;
  assert.equal(heard.action, undefined, "the handler runs outside every action");
  assert.equal(heard.context.actor_id, `plugin:${A}`, "as the subscriber, not the person who approved or the caller who settled");
  assert.equal(heard.context.install_id, installOf(A).install_id);
  assert.equal(heard.context.project_id, DEMO_PROJECT_ID);
  assert.equal(failures.at(-1)?.code, "plugin.subscriber_handler_failed");
  assert.equal(failures.at(-1)?.source_plugin_id, HOST_EVENT_SOURCE);
  // Not retried.
  await settled();
  assert.equal(asker.heard().length, 1);
});

test("X6-05 S-54 a workspace change is not kept for a stopped, disabled or reinstalled subscriber, and never starts one", async t => {
  const watching = watcher(W);
  const { running, queue, asker, ask, settled, installOf } = await platform(t, [watching]);
  const install = () => installOf(W).install_id;
  // Stopped.
  await running.runtime.stop(install());
  const starts = watching.state.starts;
  queue.settle(await ask(asker), { ok: true });
  await settled();
  assert.equal(watching.state.starts, starts, "never started for a broadcast");
  await running.runtime.start(install());
  await settled();
  assert.deepEqual(watching.heard(), [], "nor replayed once it runs again");
  // Disabled.
  running.supervisor.revoke(W);
  queue.settle(await ask(asker), { ok: true });
  await settled();
  await running.supervisor.enable(W);
  await settled();
  assert.deepEqual(watching.heard(), [], "enabling again replays nothing");
  // Queued, then reinstalled before dispatch: the first handler holds the queue, the second waits behind it.
  const entered = deferred(), release = deferred();
  watching.state.handle = async () => { entered.resolve(); await release.promise; };
  queue.settle(await ask(asker), { ok: true });
  queue.settle(await ask(asker), { ok: true });
  await entered.promise;
  watching.state.handle = undefined;
  await running.runtime.stop(install());
  await running.runtime.uninstall(install());
  running.runtime.install({ definition: preinstalled(watching.definition), deployment: "local", grants: [] });
  await running.runtime.start(install());
  release.resolve();
  await settled();
  assert.equal(watching.heard().length, 1, "the second was queued for the installation before the reinstall");
});

test("X6-08 S-54 a workspace change goes only to a subscriber that holds workspace:read, declared and granted", async t => {
  const watching = watcher(W), switchedOff = watcher(V);
  const { queue, asker, ask, settled, installOf, setService } = await platform(t, [watching, switchedOff]);
  // An installation the person switched it off for in the permission service: still declared and installed with it, no longer held.
  await setService(V, READ.permission, false);
  assert.deepEqual(installOf(V).grants, [READ.permission]);
  queue.settle(await ask(asker), { ok: true });
  await settled();
  assert.deepEqual(watching.heard().map(record => record.event_type_id), [HOST_WORKSPACE_CHANGED_EVENT]);
  assert.deepEqual(switchedOff.heard(), [], "declared but switched off");
});

test("X6-08 S-54 a workspace change queued while its subscriber held workspace:read is dropped at dispatch once the grant or the declaration is gone", async () => {
  // A running installation whose holding and current Manifest the test changes between queueing and dispatch, as the person's switch in
  // the permission service changes what a running one holds (`installation().holds` asks it each time).
  const subscriber = { grants: [READ.permission], permissions: [READ], heard: [] as string[] };
  let hold: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  const contribution: PluginContribution = { async onEvent(record) {
    subscriber.heard.push(record.event_id);
    const held = hold;
    hold = undefined;
    if (held) { held.entered.resolve(); await held.release.promise; }
  } };
  const manifest = manifestFor(W, [CHANGED]);
  const lifecycle: PluginHostEventsLifecycle = {
    manifest: () => ({ ...manifest, permissions: subscriber.permissions }),
    contract: () => ({ plugin_id: W, publishes: new Map(), subscribes: [{ ...CHANGED, from_plugin_ids: new Set<string>() }] }),
    generation: () => 1,
    installation: () => ({ install_id: "install-w", installation_generation: "generation-1", manifest_digest: "digest-1", running: true,
      holds: (permission: string) => subscriber.grants.includes(permission) }),
    enabledPluginIds: () => [W],
    ensureStarted: async () => undefined,
    contribution: () => contribution,
  };
  let counter = 0;
  const events = new PluginHostEvents({ projectId: DEMO_PROJECT_ID, lifecycle, createId: () => `event-${++counter}` });
  const send = () => events.broadcast({ event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 1, payload: { workspace_id: "w", cause: "plugin-operation" } });
  const withdrawnWhileQueued = async (withdraw: () => void) => {
    const held = hold = { entered: deferred(), release: deferred() }, before = subscriber.heard.length;
    assert.equal(send(), 1);
    await held.entered.promise;
    assert.equal(send(), 1, "queued behind the first while it still holds the permission");
    withdraw();
    held.release.resolve();
    await events.drain();
    assert.equal(subscriber.heard.length, before + 1, "the second is dropped at dispatch");
  };
  await withdrawnWhileQueued(() => { subscriber.grants = []; });
  assert.equal(send(), 0, "nothing is queued while the grant is gone");
  subscriber.grants = [READ.permission];
  await withdrawnWhileQueued(() => { subscriber.permissions = []; });
  assert.equal(send(), 0, "nor while the current Manifest no longer declares it");
  assert.equal(subscriber.heard.length, 2, "in each round only the event dispatched before the withdrawal");
});

test("S-partition-wake-scope what the Host sent an event for goes on with what its recipient does about it, and the event does not say whose work that was", async () => {
  const heard: unknown[] = [], records: string[] = [], manifest = { ...manifestFor(W, [CHANGED]), permissions: [READ] };
  const contribution: PluginContribution = { async onEvent(record) { await new Promise(resolve => setTimeout(resolve, 1)); heard.push(workBehind(undefined).pieces_of_work); records.push(JSON.stringify(record)); } };
  const events = new PluginHostEvents({ projectId: DEMO_PROJECT_ID, lifecycle: { manifest: () => manifest, generation: () => 1, enabledPluginIds: () => [W], ensureStarted: async () => undefined, contribution: () => contribution,
    contract: () => ({ plugin_id: W, publishes: new Map(), subscribes: [{ ...CHANGED, from_plugin_ids: new Set<string>() }] }),
    installation: () => ({ install_id: "install-w", installation_generation: "generation-1", manifest_digest: "digest-1", running: true, holds: () => true }) } });
  const send = () => events.broadcast({ event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 1, payload: { workspace_id: "w", cause: "plugin-operation" } });
  assert.deepEqual([ledBy([{ plugin_uuid: V, work: "job-1" }], send), send()], [1, 1]);
  await events.drain();
  assert.deepEqual(heard, [[{ plugin_uuid: V, work: "job-1", led: true }], undefined]);
  assert.doesNotMatch(records.join("\n"), /job-1/u);
});

test("X6-09 S-54 a workspace change reaches no installation that does not subscribe to it, and none for another project's write", async t => {
  const watching = watcher(W), reader = probe(R, [SETTLED], [READ]);
  const { queue, asker, bystander, deaf, ask, settled } = await platform(t, [watching, reader]);
  queue.settle(await ask(asker, "another-project"), { ok: true });
  await settled();
  assert.deepEqual(watching.heard(), [], "another project's write is not this project's to announce");
  queue.settle(await ask(bystander), { ok: true });
  await settled();
  assert.equal(watching.heard().length, 1);
  assert.deepEqual(reader.heard(), [], "holds workspace:read, but subscribes only to settlements of its own reviews");
  assert.deepEqual(bystander.heard().map(record => record.event_type_id), [HOST_REVIEW_SETTLED_EVENT], "the asker hears its own settlement only");
  assert.deepEqual(asker.heard(), []);
  assert.deepEqual(deaf.heard(), []);
});

test("X6-10 S-54 a workspace change names only the workspace and the cause: no review, operation, outcome, asker or correlation", async t => {
  const first = watcher(W), second = watcher(V);
  const { running, queue, asker, ask, settled, installOf, db } = await platform(t, [first, second]);
  const reviewId = await ask(asker);
  queue.settle(reviewId, { ok: false, error: { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
  await settled();
  const [mine, theirs] = [first, second].map(item => { assert.equal(item.heard().length, 1); return item.heard()[0]!; });
  for (const record of [mine!, theirs!]) {
    assert.equal(record.event_type_id, HOST_WORKSPACE_CHANGED_EVENT);
    assert.deepEqual(Object.keys(record.payload as object).toSorted(), ["cause", "workspace_id"]);
    assert.deepEqual(record.payload, { workspace_id: "w", cause: "plugin-operation" });
    assert.equal(record.correlation_id, null, "a review id would say which review it was");
    assert.equal(record.source_plugin_id, HOST_EVENT_SOURCE);
    assert.equal(record.source_install_id, HOST_EVENT_SOURCE);
    assert.equal(record.sequence, 0, "not in the event log");
    for (const secret of [reviewId, reviewId.replace("review-", "operation-"), A, "failed", "失败"]) {
      assert.equal(JSON.stringify(record).includes(secret), false, secret);
    }
  }
  assert.notEqual(mine!.event_id, theirs!.event_id, "each installation gets a delivery of its own");
  const heard = first.state.heard[0]!;
  assert.equal(heard.context.install_id, installOf(W).install_id);
  assert.equal(heard.context.actor_id, `plugin:${W}`, "as the subscriber itself");
  assert.equal(heard.action, undefined, "outside every action");
  assert.deepEqual(running.events.log(DEMO_PROJECT_ID).filter(record => record.event_type_id.startsWith("host.")), []);
  assert.deepEqual(db.prepare("SELECT event_id FROM plugin_events WHERE event_type_id LIKE 'host.%'").all(), []);
});

test("X6-11 S-54 the type table fixes how a host event is sent: a settlement is never broadcast, a workspace change never addressed", async t => {
  const { running, installOf } = await platform(t);
  const events = running.hostEvents;
  assert.throws(() => events.broadcast({ event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1, payload: {} }),
    { code: "plugin.event_type_invalid", text_key: "common.error.invalid", message: /host\.review\.settled@1\b.*\baddressed\b/u });
  assert.throws(() => events.notify({ plugin_id: A, install_id: installOf(A).install_id }, { event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 1, payload: {} }),
    { code: "plugin.event_type_invalid", text_key: "common.error.invalid", message: /host\.workspace\.changed@1\b.*\bbroadcast\b/u });
  assert.throws(() => events.broadcast({ event_type_id: "host.workspace.other", type_version: 1, payload: {} }),
    { code: "plugin.event_type_invalid", text_key: "common.error.invalid", message: /\bunknown\b.*host\.workspace\.other@1\b/iu });
  assert.throws(() => events.broadcast({ event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 2, payload: {} }),
    { code: "plugin.event_type_invalid", text_key: "common.error.invalid", message: /\bunknown\b.*host\.workspace\.changed@2\b/iu });
});

test("X6-12 S-54 every settled workspace operation is announced, whatever its outcome and whether its asker still runs; one that never ran is not", async t => {
  const watching = watcher(W);
  const { running, queue, asker, request, ask, settled, installOf } = await platform(t, [watching]);
  queue.settle(await ask(asker), { ok: true });
  queue.settle(await ask(asker), { ok: false, error: { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
  queue.uncertain(await ask(asker), { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" });
  await settled();
  assert.equal(watching.heard().length, 3, "a failed or unknown operation may have written part of its change");
  assert.equal(asker.heard().length, 3, "and the asker hears each of its own settlements");
  // S-54: only execution can produce a settlement, including when a request has been waiting for a person.
  const rejected = request(asker), cancelled = request(asker), pending = request(asker);
  await queue.respond({ review_id: rejected, version: "proposal-1", decision: "reject", actor_id: "owner" });
  queue.cancel(cancelled, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
  assert.equal(queue.receipt(pending)?.status, "pending");
  for (const reviewId of [rejected, cancelled, pending]) assert.throws(() => queue.settle(reviewId, { ok: true }), { code: "agent.review_not_approved", text_key: "common.error.invalid", message: /Cannot settle an operation before consuming approval/ });
  await settled();
  assert.equal(watching.heard().length, 3);
  // The asker stopped after asking: the operation ran all the same, so the others still hear of it, and the asker does not.
  const afterStop = await ask(asker);
  await running.runtime.stop(installOf(A).install_id);
  queue.settle(afterStop, { ok: true });
  await settled();
  assert.equal(watching.heard().length, 4);
  assert.equal(asker.heard().length, 3);
  // S-54 (batch 109-2): a kind that does not declare `writes_workspace` changes no workspace: its asker hears it settle, nobody else does.
  await running.runtime.start(installOf(A).install_id);
  queue.settle(await ask(asker, DEMO_PROJECT_ID, false), { ok: true });
  await settled();
  assert.equal(watching.heard().length, 4);
  assert.equal(asker.heard().length, 4);
});

test("X6-13 S-54 a Manifest that subscribes to a workspace change must declare workspace:read", () => {
  const parse = (subscribes: PluginEventSubscribeDeclaration[], permissions: PluginPermissionDeclaration[]) =>
    parsePluginManifest({ ...manifestFor(A, [], [], permissions), events: { publishes: [], subscribes } } as PluginManifest);
  assert.doesNotThrow(() => parse([CHANGED], [READ]));
  for (const permissions of [[], [{ ...READ, permission: "workspace:write" }]]) {
    assert.throws(() => parse([CHANGED], permissions), declarationRefusal(/Subscribing to host event host\.workspace\.changed@1 requires declaring permission workspace:read/));
  }
  assert.doesNotThrow(() => parse([SETTLED], []), "an addressed host event asks for no permission of its own");
});

test("P1-10 PluginHostEvents.close() waits for an active onEvent callback to settle after abort", async t => {
  const { running, queue, asker, ask } = await platform(t);
  const entered = deferred(), release = deferred();
  let handlerFinished = false;
  asker.state.handle = async () => {
    entered.resolve();
    await release.promise;
    handlerFinished = true;
  };
  const reviewId = await ask(asker);
  queue.settle(reviewId, { ok: true });
  await entered.promise;

  let closeResolved = false;
  const closing = running.hostEvents.close().then(() => { closeResolved = true; });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(closeResolved, false, "close() must wait until the active host onEvent callback finishes unwinding");
  assert.equal(handlerFinished, false);

  release.resolve();
  await closing;
  assert.equal(closeResolved, true);
  assert.equal(handlerFinished, true);
});

test("117-2 S-54 a conversation a plugin's time opened is told to that plugin alone once it stands otherwise, also by a part it handed out, naming only the conversation", async t => {
  const KEEPER = "4bf2ba62-9fbf-4992-afb8-a439d8224336", OTHER = "c0e291ad-8f48-464e-b0b8-d86e558306a8", home = "/home-of-scheduled-works";
  const hears = { event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }, keeper = probe(KEEPER, [hears]), other = probe(OTHER, [hears]);
  const { running, settled, installOf } = await platform(t, [keeper, other]);
  const project = { ports: { homeDirectory: home, projectId: DEMO_PROJECT_ID }, ready: Promise.resolve({ partitions: { platforms: () => [running] } }) };
  noteProjectOpened(project); t.after(() => { noteProjectReleased(project); });
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db); t.after(() => { db.close(); });
  const open = (more: object, scope = DEMO_PROJECT_ID) => store.create({ actor_id: "person", title: "每晚检查", scope, origin: null, project_ref: { project_id: scope, database_path: "" } as never, ...more }).work_id;
  let state: "running" | "waiting" | "succeeded" = "running";
  const asked: string[] = [], tell = scheduledTellings(home, store, "person", async id => { asked.push(id); return state; });
  /** What the two plugins hear once `work` changed while the conversation stands like that. */
  const told = async (work: string, now: typeof state) => {
    const from = [keeper.heard().length, other.heard().length] as const;
    state = now; tell(work);
    await new Promise(resolve => setImmediate(resolve)); await settled();
    return { keeper: keeper.heard().slice(from[0]).map(record => record.payload), other: other.heard().slice(from[1]).map(record => record.payload) };
  };
  const work_id = open({ scheduled_by: KEEPER }), nobody = { keeper: [], other: [] }, theirs = { keeper: [{ work_id }], other: [] };
  assert.deepEqual([await told(work_id, "running"), await told(work_id, "waiting"), await told(work_id, "waiting"), await told(work_id, "running")], [nobody, theirs, nobody, theirs], "no title, state or words, and nothing where it stands as before");
  store.update("person", work_id, null, { taskboard_id: "board" });
  const part = open({ delegated_by: { taskboard_id: "board", node_id: "part", title: "每晚检查", acceptance: "" } });
  assert.deepEqual([await told(part, "waiting"), asked.at(-1)], [theirs, work_id], "a part is looked at as the conversation that plugin opened");
  asked.length = 0;
  assert.deepEqual([await told(open({ origin: { surface: KEEPER, plugin_id: KEEPER } }), "succeeded"), asked], [nobody, []], "one the person began on the plugin's page is theirs");
  assert.deepEqual(await told(open({ scheduled_by: KEEPER }, "another-project"), "succeeded"), nobody, "the plugin runs here, and the conversation is elsewhere");
  const { starts } = keeper.state;
  await running.runtime.stop(installOf(KEEPER).install_id);
  assert.deepEqual([await told(work_id, "succeeded"), keeper.state.starts], [nobody, starts], "a stopped plugin is not started for it");
});

test("P2-8 scheduledTellings delivers a post-restart waiting -> running transition while still suppressing a fresh work's initial running", async t => {
  const KEEPER = "4bf2ba62-9fbf-4992-afb8-a439d8224336", home = "/home-of-restarted-scheduled-works";
  const keeper = probe(KEEPER, [{ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }]);
  const { running, settled } = await platform(t, [keeper]);
  const project = { ports: { homeDirectory: home, projectId: DEMO_PROJECT_ID }, ready: Promise.resolve({ partitions: { platforms: () => [running] } }) };
  noteProjectOpened(project); t.after(() => { noteProjectReleased(project); });
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db); t.after(() => { db.close(); });
  const open = () => store.create({ actor_id: "person", title: "重启恢复", scope: DEMO_PROJECT_ID, origin: null, project_ref: { project_id: DEMO_PROJECT_ID, database_path: "" } as never, scheduled_by: KEEPER }).work_id;
  // Already stored before Host restart (e.g. previously waiting for approval, now resumed into running).
  const resumed = open();
  let state: "running" | "waiting" = "running";
  const tell = scheduledTellings(home, store, "person", async () => state);
  const fresh = open();
  const told = async (work: string, now: typeof state) => {
    const from = keeper.heard().length;
    state = now; tell(work);
    await new Promise(resolve => setImmediate(resolve)); await settled();
    return keeper.heard().slice(from).map(record => record.payload);
  };
  assert.deepEqual(await told(resumed, "running"), [{ work_id: resumed }], "first running after restart is delivered instead of swallowed");
  assert.deepEqual(await told(resumed, "running"), [], "subsequent duplicate running is still suppressed");
  assert.deepEqual(await told(fresh, "running"), [], "newly opened work after startup still suppresses its initial running");
  assert.deepEqual(await told(fresh, "waiting"), [{ work_id: fresh }]);
});

import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { scriptRssNetwork } from "./fixtures/source-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginDueContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LocalActionGatewayClient, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, molisWorkHostProjectReference, runningPartitionPlatformServices, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { FEED_ACTION_PERMISSIONS } from "./fixtures/feed-permissions.js";
import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { serveTestHost } from "./fixtures/test-home.js";
import { scheduleTold } from "./fixtures/schedule-runtime.js";
import { createLocalFeedSourceService } from "./fixtures/feed-library.js";

/** A plugin that keeps one time of its own (`services.due`) and works when it comes. */
function residentOwner(work: (delivery: PluginDueContext) => Promise<void>) {
  const definition: PluginDefinition = { manifest: { plugin_uuid: "c0e291ad-8f48-464e-b0b8-d86e558306a8", name: "定时笔记", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "owner:read", reason: "Its own library" }, { permission: "owner:write", reason: "Its own library" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    databases: { partition: { version: 1, read_permission: "owner:read", write_permission: "owner:write", schema: "CREATE TABLE kept (id INTEGER PRIMARY KEY)" } } },
    async start(context) { due = context.services!.due!; return { onDue: async (_entry, delivery) => { calls++; await work(delivery); return {}; } }; } };
  let due: NonNullable<NonNullable<Parameters<PluginDefinition["start"]>[0]["services"]>["due"]> | undefined, calls = 0;
  return { definition, calls: () => calls, at: (due_at: string) => due!.register({ entry_key: "once", due_at }) };
}
async function waitAutomatic(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 10000;
  while (!await check()) { assert.ok(Date.now() < end, "automatic service effect did not settle"); await new Promise(resolve => setTimeout(resolve, 10)); }
}

// Only the production setInterval is advanced: no manual schedule.tick and no project page.
test("W2-18-SCHEDULE-01: what was set before a restart and what a client sets over the gateway both run without any project page", { timeout: 60000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const home = await mkdtemp(join(tmpdir(), "schedule-resident-")), previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  const options = { homeDirectory: home, membersWithoutCatalog: "every shipped plugin" as const, completeText: null };
  let host = new MolisWorkLocalHost(options), served = await serveTestHost(null, { home, host });
  try {
    const project = await served.createProject("Resident public jobs"), actor = "runtime:periodic";
    await served.grant(actor, project.project_id, [scheduleActions.create]);
    const caller = { actor_id: actor, project_id: project.project_id, audience: "mcp" as const, principal: { kind: "mcp_client" as const, client_id: actor }, permissions: ["schedule:read", "schedule:write"] };
    const gateway = () => new LocalActionGatewayClient({ url: served.origin, homeDirectory: home, clientId: actor, projectId: project.project_id, controlToken: served.controlToken });
    let client = gateway(); await client.discover(caller);
    const at = new Date(Date.now() + 1_500).toISOString();
    await client.invoke(caller, scheduleActions.create, { title: "Persisted automatic run", instructions: "Summarize supplied facts", at });
    await served.close(); await host.close();
    host = new MolisWorkLocalHost(options); served = await serveTestHost(null, { home, host });
    assert.equal(host.status().projects.length, 0, "launch leaves projects unopened until the first round");
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(at) - Date.now() + 20)));
    t.mock.timers.tick(30000);
    await waitAutomatic(() => host.status().projects.some(row => row.project_id === project.project_id && row.state === "ready"));
    // With no model there is no conversation to open, so each time comes to one notice that it did not run.
    const told = () => scheduleTold(home, project.project_id).map(row => row.content.open?.title);
    await waitAutomatic(() => told().includes("Persisted automatic run"));
    client = gateway(); await client.discover(caller);
    const freshAt = new Date(Date.now() + 1_500).toISOString();
    await client.invoke(caller, scheduleActions.create, { title: "Gateway automatic run", instructions: "Summarize supplied facts", at: freshAt });
    await new Promise(resolve => setTimeout(resolve, 120)); t.mock.timers.tick(30000);
    await waitAutomatic(() => told().includes("Gateway automatic run"));
    t.mock.timers.tick(30000); await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(told().sort(), ["Gateway automatic run", "Persisted automatic run"]);
    // With no auto-pull Feed sources and both single runs over, no due entry remains so the project can idle-sleep.
    await waitAutomatic(() => runningPartitionPlatformServices(home)!.due.entries({ partition_id: project.project_id }).items.length === 0);
  } finally {
    await served.close(); await host.close();
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous;
    resetSecretStoreCache(); await rm(home, { recursive: true, force: true });
  }
});

for (const disposition of ["service", "project", "delete"] as const) test(`W2-18-SCHEDULE-02: ${disposition} close revokes a plugin's own time while it is being carried out`, { timeout: 60000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const home = await mkdtemp(join(tmpdir(), "schedule-resident-stop-"));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), late = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  let revoked = false, effects = 0;
  const owner = residentOwner(async delivery => {
    delivery.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    entered.resolve(); await release.promise;
    try { delivery.beforeEffect(); effects++; }
    catch (error) { revoked = delivery.signal.aborted; throw error; }
    finally { late.resolve(); }
  });
  let host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project: [owner.definition] } });
  let served = await serveTestHost(null, { home, host });
  try {
    const project = await served.createProject("Waiting public job");
    await host.inspectActions({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, project.reference);
    const at = new Date(Date.now() + 1_500).toISOString();
    owner.at(at);
    await new Promise(resolve => setTimeout(resolve, 120)); t.mock.timers.tick(30000);
    await Promise.race([entered.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("scheduled dependency did not start")), 10000))]);
    const closing = disposition === "service" ? Promise.all([served.close(), host.close()]) : disposition === "project" ? host.closeProject(project.reference)
      : served.web.post(`/api/settings/projects/${project.project_id}/delete`, { delete_confirmed: true, idempotency_key: "schedule-resident-delete" });
    await Promise.race([aborted.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("close did not cancel dependency")), 10000))]);
    release.resolve(); await late.promise;
    const closed = await closing;
    if (disposition === "delete") assert.equal((closed as { deletion: { project_id: string } }).deletion.project_id, project.project_id);
    assert.equal(revoked, true); assert.equal(effects, 0);
    if (disposition === "service") {
      host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project: [owner.definition] } });
      served = await serveTestHost(null, { home, host });
      await host.inspectActions({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, project.reference);
      // Cut off within the grace, its time comes again: whether that is worth doing twice is the plugin's to say.
      await waitAutomatic(() => owner.calls() === 2);
    } else assert.equal(host.status().projects.some(row => row.project_id === project.project_id), false);
  } finally { release.resolve(); await served.close(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

// The 30-second round used to send Feed's tick as a Host call, which waited in Home preparation and could reopen a project closed meanwhile.
// FI-6 took Feed off that round: its pull is its own wakeup on the project's clock, dispatched to the Runtime plugin with no Home
// preparation on the way. The same promise on that path: a wakeup in flight when the project closes cannot reopen it or commit what it fetched.
test("W2-18-SCHEDULE-02: a Feed wakeup waiting on its source cannot reopen a project after close", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "schedule-prepare-stop-")), database = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(database);
  const store = new LocalProjectDatabase(database), sources = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, undefined, () => new Date(Date.now() - 240_000));
  const preset = listTestFeedSourceCatalog()[0]!;
  const source = (await sources.register({ kind: "configured", integration_id: "custom-rss", preset_id: preset.id, values: {} })).source;
  sources.configureSchedule(source.source_id, { mode: "interval", enabled: true, interval_minutes: 5 });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Signals</title><link>https://example.com/</link>
<item><guid>https://example.com/posts/one</guid><title>One update</title><link>https://example.com/posts/one</link><description>Summary.</description></item></channel></rss>`;
  scriptRssNetwork(t, new Map([[preset.feed_url, rss]]), [], async (url, _headers, signal) => {
    assert.equal(url, preset.feed_url);
    assert.ok(signal);
    signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    entered.resolve(); await release.promise;
    return { status: 200, body: rss };
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null }), reference = molisWorkHostProjectReference({ databasePath: database, projectId: DEMO_PROJECT_ID });
  const caller: ActionCallContext = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: DEMO_PROJECT_ID, permissions: [...FEED_ACTION_PERMISSIONS] };
  try {
    await host.actionClient(reference).discover(caller);
    const services = runningPartitionPlatformServices(home)!;
    await waitAutomatic(() => services.due.entries({ partition_id: DEMO_PROJECT_ID }).items.some(entry => entry.plugin_id === FEED_PLUGIN_ID && entry.entry_key === "source:" + source.source_id));
    const waking = services.timer.fire(new Date(Date.now() + 120_000));
    await Promise.race([entered.promise, waking.then(() => { throw new Error("the wakeup returned before its source answered"); })]);
    const before = sources.feed.snapshot(DEMO_PROJECT_ID);
    const closing = host.closeProject(reference);
    await Promise.race([aborted.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("close did not cancel the wakeup")), 10_000))]);
    release.resolve();
    assert.equal(await closing, true, "close released the actual target runtime");
    await waking; await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(host.status().projects.some(row => row.project_id === DEMO_PROJECT_ID), false, "the cancelled wakeup never opens a replacement instance");
    assert.deepEqual(sources.feed.snapshot(DEMO_PROJECT_ID), before, "what the cancelled wakeup fetched is not committed: items, cursor, source status and runs stay as they were");
  } finally { release.resolve(); await host.close(); store.close(); await rm(home, { recursive: true, force: true }); }
});

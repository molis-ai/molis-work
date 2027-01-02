import { installRecordsOf } from "./fixtures/plugin-installations.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// BCC-09 (N44/BL-943): after a display read, an enable/hide/disable submitted through the current owner is consumed by the next
// display or target path; queued rounds share only what queued before the read began, and a late/failed/closed read never revives a
// stopped plugin.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { existingPartitionPluginHost, memorySceneTaxonomy, onPluginChanged, watchPluginManifests, PREINSTALLED_LIST, PluginHostExecutor, pluginInstallRecords, projectPluginPlatform, recordProjectEnabledConsentAtHome, runningPluginPlatform, runningProjectPluginState } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import type { PluginDefinition, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectRuntimeDeclaration } from "@molis-ai/molis-work-app-local-host/testing";
import { GIT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-git";
import { registration as feed } from "@molis-ai/molis-work-plugin-feed/registration";
import { createSchedulePlugin, SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { registration as schedule } from "@molis-ai/molis-work-plugin-schedule/registration";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { recordBuildMemberPermissions } from "../apps/local-host/dist/permission-host.js";
import { projectMembership } from "../apps/local-host/dist/project-plugin-state.js";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { inPluginChangeRound, pluginChanged } from "../apps/local-host/dist/partition-plugin-scope.js";
import { memoryRuntimePolicy } from "../apps/local-host/dist/memory/memory-runtime-policy.js";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";

// RAC-1120 (T-007, R-70 / BL-813): the enablement refresh each project request runs used to stop every switched-off plugin it still
// counted as enabled, crashed ones included; the Runtime refused to stop an installation that was not running (`plugin.state_invalid`),
// and the refusal failed the request that ran into the refresh (the revoke before it means the next refresh no longer tries). Since
// T-034 the Runtime records a stopped crashed or never-started installation disabled and refuses only a quarantined one; the refresh
// leaves a quarantine in place and finishes recording other stopped installations as disabled.
test("RAC-1120 a project plugin that crashed and is then switched off is recorded disabled, the project's pages keep answering, and adding it back starts it", async t => {
  const { home, host, project, request } = await serveHomeRuntime(t);
  const one = await project("Crashed, then switched off");
  const page = async (path: string) => (await request(`/projects/${one.project_id}${path}`)).status;
  assert.equal(await page("/"), 200); // opening the project page starts its plugin platform
  const platform = await host.withProject(one.reference, runtime => runningPluginPlatform(runtime.store, one.project_id, SCHEDULE_PLUGIN_ID));
  assert.ok(platform);
  const installId = platform.supervisor.state(SCHEDULE_PLUGIN_ID)!.install_id!;
  await platform.runtime.reportCrash(installId);
  assert.equal(platform.runtime.get(installId).state, "crashed");
  assert.ok(platform.supervisor.enabledPluginIds().includes(SCHEDULE_PLUGIN_ID), "the supervisor still counts a crashed plugin enabled");

  const plugins = (change: "addProjectPlugin" | "removeProjectPlugin") => host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home },
    catalog => { catalog[change]({ project_id: one.project_id, plugin_id: builtinPluginUuid("schedule"), actor_id: "test" }); });
  await plugins("removeProjectPlugin");
  for (const path of ["/", "/api/board", "/"]) assert.equal(await page(path), 200, path);
  assert.equal(platform.supervisor.enabledPluginIds().includes(SCHEDULE_PLUGIN_ID), false, "switched off");
  assert.equal(await host.withProject(one.reference, runtime => runningPluginPlatform(runtime.store, one.project_id, SCHEDULE_PLUGIN_ID)), null, "its per-partition instance stopped");

  await plugins("addProjectPlugin");
  assert.equal(await page("/"), 200);
  const restarted = await host.withProject(one.reference, runtime => runningPluginPlatform(runtime.store, one.project_id, SCHEDULE_PLUGIN_ID));
  assert.ok(restarted);
  assert.equal(restarted.supervisor.state(SCHEDULE_PLUGIN_ID)?.status, "running");
  assert.equal(restarted.runtime.get(installId).state, "running", "adding it back starts the same installation");
});

test("a project plugin remains available across repeated successful recoveries and still follows the person's enable switch", async t => {
  const { home, host, project, request } = await serveHomeRuntime(t);
  const one = await project("Repeated recoveries");
  const page = async (path: string) => (await request(`/projects/${one.project_id}${path}`)).status;
  assert.equal(await page("/"), 200);
  const platform = await host.withProject(one.reference, runtime => runningPluginPlatform(runtime.store, one.project_id, SCHEDULE_PLUGIN_ID));
  assert.ok(platform);
  const installId = platform.supervisor.state(SCHEDULE_PLUGIN_ID)!.install_id!;
  for (let n = 0; n < 5; n++) {
    await platform.runtime.reportCrash(installId);
    assert.equal(platform.runtime.get(installId).last_error_code, "plugin.process_crashed");
    await platform.runtime.recover(installId);
    assert.equal(platform.runtime.get(installId).state, "running");
    assert.equal(platform.runtime.get(installId).recovery_count, 0);
  }
  // Removing the plugin stops its per-partition instance without failing project pages; re-adding starts a fresh instance.
  const plugins = (change: "addProjectPlugin" | "removeProjectPlugin") => host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home },
    catalog => { catalog[change]({ project_id: one.project_id, plugin_id: builtinPluginUuid("schedule"), actor_id: "test" }); });
  await plugins("removeProjectPlugin");
  for (const path of ["/", "/api/board"]) assert.equal(await page(path), 200, path);
  assert.equal(await host.withProject(one.reference, runtime => runningPluginPlatform(runtime.store, one.project_id, SCHEDULE_PLUGIN_ID)), null);
  await plugins("addProjectPlugin");
  assert.equal(await page("/"), 200);
  const restarted = await host.withProject(one.reference, runtime => runningPluginPlatform(runtime.store, one.project_id, SCHEDULE_PLUGIN_ID));
  assert.equal(restarted?.supervisor.state(SCHEDULE_PLUGIN_ID)?.status, "running");
});

async function projectRefreshFixture(t: TestContext, title: string) {
  const { home, host, project, request } = await serveHomeRuntime(t);
  const one = await project(title);
  const page = () => request(`/projects/${one.project_id}/`);
  assert.equal((await page()).status, 200);
  const { db, state } = await host.withProject(one.reference, async runtime => ({
    db: runtime.store.db,
    state: await runningProjectPluginState(runtime.store, one.project_id),
  }));
  assert.ok(state?.refreshEnablement);
  const platformOf = (pluginId: string) => projectPluginPlatform(state, pluginId);
  const catalog = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  const membership = () => catalog.withCatalog({ homeDirectory: home }, value => value.projectPluginMembership(one.project_id));
  const setMember = async (plugin_id: string, enabled: boolean) => {
    const saved = await catalog.withCatalog({ homeDirectory: home }, value => value.commit(() =>
      value[enabled ? "addProjectPlugin" : "removeProjectPlugin"]({ project_id: one.project_id, plugin_id, actor_id: "test" })));
    if (enabled) await recordProjectEnabledConsentAtHome(home, one.project_id, Array.isArray(saved) ? saved : saved.plugins);
  };
  const events = () => {
    const read = openTestSqlite(join(home, "projects", "catalog.db"), { readonly: true });
    try {
      return read.prepare("SELECT event_id, type, payload_json FROM project_events WHERE project_id = ? AND type IN ('project.plugin_added', 'project.plugin_removed') ORDER BY rowid").all(one.project_id);
    } finally { read.close(); }
  };
  const installId = (pluginId: string) => {
    const id = platformOf(pluginId)?.supervisor.state(pluginId)?.install_id;
    assert.ok(id);
    return id;
  };
  return { home, state, platformOf, db, page, refresh: state.refreshEnablement, membership, setMember, events, installId };
}

const startHooks = new WeakMap<TestContext, Map<string, (context: PluginStartContext) => void | Promise<void>>>();

function beforeStart(t: TestContext, entry: Pick<ProjectRuntimeDeclaration, "manifest">, before: (context: PluginStartContext) => void | Promise<void>) {
  let hooks = startHooks.get(t);
  if (!hooks) {
    hooks = new Map();
    startHooks.set(t, hooks);
    const origStart = PluginHostExecutor.prototype.start;
    t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, definition: PluginDefinition, context: Parameters<PluginHostExecutor["start"]>[1]) {
      const hook = hooks!.get(definition.manifest.plugin_uuid);
      if (!hook) return origStart.call(this, definition, context);
      const inner = definition.start;
      definition.start = async sessionContext => {
        definition.start = inner;
        await hook(sessionContext);
        return inner.call(definition, sessionContext);
      };
      try { return await origStart.call(this, definition, context); }
      finally { definition.start = inner; }
    });
  }
  hooks.set(entry.manifest.plugin_uuid, before);
}

test("opening consent rolls back together, checks membership at each write and preserves an explicit off decision", async t => {
  const { database, close } = memoryPermissionDatabase();
  t.after(close);
  const service = createPermissionService({ database, host: {
    enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false,
  } });
  const { db } = await projectRefreshFixture(t, "Opening consent");
  const first = feed.manifest.plugin_uuid, second = SCHEDULE_PLUGIN_ID, plugins = [first, second];
  const records = installRecordsOf(db);
  const directory = new Map(plugins.map(plugin_id => [plugin_id, { plugin_id, source: "installed" as const, record: records.get(plugin_id)!, confirmedGrants: ["terminal:run"] }]));
  const open = (reachable: (id: string) => boolean) => recordBuildMemberPermissions(service, "p", plugins, directory, reachable);
  const decisions = (id: string) => service.listGrantsSync({ subjectKey: pluginSubjectKey(id) }).map(row => row.effect);
  const failure = new Error("catalog unavailable");
  assert.throws(() => open(id => {
    if (id === second) throw failure;
    return true;
  }), failure);
  assert.deepEqual(decisions(first), []);

  // The second member is switched off as soon as the first decision is visible inside the transaction.
  const disabled = () => decisions(first).includes("allow") ? [second] : [];
  const catalog = { projectPluginMembership: () => ({ plugins }), disabledPartitionPlugins: disabled,
    catalogDataStamp: () => JSON.stringify(disabled()) };
  open(id => {
    const membership = projectMembership(catalog, "p")!;
    return membership.members.has(id) && !membership.disabled.has(id);
  });
  assert.deepEqual(decisions(first), ["allow"]);
  assert.deepEqual(decisions(second), []);
  service.patchToggleSync({ principal: { kind: "human", entry: "workbench" }, project_id: "p" }, {
    scope: { kind: "partition", partitionId: "p" }, subjectKey: pluginSubjectKey(first), capability: capability.service("terminal:run"), enabled: false,
  });
  open(() => true);
  assert.deepEqual(decisions(first), ["deny"]);
  assert.deepEqual(decisions(second), ["allow"]);
});

test("a partition announces one change after its starts, with declarations readable during the round", async t => {
  const f = await projectRefreshFixture(t, "Plugin changes");
  const ids = [feed.manifest.plugin_uuid, schedule.manifest.plugin_uuid];
  for (const id of ids) await f.setMember(id, false);
  assert.deepEqual(await f.refresh(), []);
  for (const id of ids) await f.setMember(id, true);

  // Not Feed's rules too: a rule has one owner, and Feed is starting with its own.
  const scene = { ...feed.manifest, plugin_uuid: testPluginUuid("round"), memory_scene: "round-notes", judgment_uses: [] };
  const visible = () => memorySceneTaxonomy(f.home).includes(scene.memory_scene);
  assert.equal(visible(), false);
  let changes = 0;
  const stop = onPluginChanged(() => changes++);
  t.after(stop);
  const entered = deferred(), release = deferred();
  let withdraw!: () => void;
  beforeStart(t, feed, async () => {
    withdraw = watchPluginManifests({ alive: () => true, knownPluginIds: () => [scene.plugin_uuid], effectiveManifests: () => [scene] }, null, f.home);
    t.after(withdraw);
    entered.resolve();
    await release.promise;
  });
  const round = f.refresh();
  try {
    await Promise.race([entered.promise, round.then(() => assert.fail("start hook not reached"))]);
    assert.equal(changes, 0);
    assert.equal(visible(), true, "a concurrent reader sees the new declaration before notification");
  } finally { release.resolve(); }
  assert.deepEqual(await round, []);
  for (const id of ids) assert.equal(f.platformOf(id)?.supervisor.state(id)?.status, "running");
  assert.equal(changes, 1);
  withdraw();
  assert.equal(changes, 2, "a change outside the round is delivered synchronously");
  assert.equal(visible(), false);
});

test("a failed round still announces its changes and a later callback announces its own", async t => {
  const home = join(tmpdir(), "plugin-change-round");
  const resume = deferred();
  let later!: Promise<void>, changes = 0;
  t.after(onPluginChanged(() => changes++));
  const failure = new Error("start interrupted");
  await assert.rejects(inPluginChangeRound(home, async () => {
    pluginChanged(home);
    pluginChanged(home);
    later = resume.promise.then(() => pluginChanged(home));
    throw failure;
  }), failure);
  assert.equal(changes, 1);
  resume.resolve();
  await later;
  assert.equal(changes, 2);
});

// PR 5084's shared test Home: each plugin of a closing project told three times that the Home's plugins changed, and every time all that the
// other open projects run was read again, so closing 18 projects read the database two million times.
test("closing a project is one change of the Home's plugins, however many plugins it stops and whatever else is open", async t => {
  const { home, host, project, request } = await serveHomeRuntime(t);
  const open = async (title: string) => {
    const one = await project(title);
    assert.equal((await request(`/projects/${one.project_id}/`)).status, 200);
    return one;
  };
  const kept = await open("Stays open"), closing = await open("Closes");
  const running = (projectId: string) => existingPartitionPluginHost(home)!.platforms(projectId).length;
  const before = running(kept.project_id);
  assert.ok(running(closing.project_id) > 1, "several plugins stop with it");
  const seen: number[] = [];
  t.after(onPluginChanged(() => seen.push(running(closing.project_id))));
  assert.equal(await host.closeProject(closing.reference), true);
  assert.deepEqual(seen, [0], "told once, when all of them have stopped");
  assert.equal(running(kept.project_id), before);
});

test("the memory policy of a Home reads its plugins again for a change of that Home only", async t => {
  const home = join(tmpdir(), "memory-policy-home"), other = join(tmpdir(), "memory-policy-other-home");
  let reads = 0;
  const scene = { ...feed.manifest, plugin_uuid: testPluginUuid("policy"), memory_scene: "policy-notes", judgment_uses: [] };
  let declared: PluginManifest[] = [];
  t.after(watchPluginManifests({ alive: () => true, knownPluginIds: () => [], effectiveManifests: () => { reads++; return declared; } }, null, home));
  const scenes: unknown[] = [];
  t.after(memoryRuntimePolicy(() => undefined, undefined, home).watchPolicy!(policy => { scenes.push(policy); }));
  const before = reads;
  pluginChanged(other);
  assert.equal(reads, before, "another Home's change reads nothing here");
  declared = [scene];
  pluginChanged(home);
  assert.equal(reads, before + 1);
  assert.equal(scenes.length, 1, "its own new scene reaches the running policy at once");
});

test("SPC-C08 a failed membership enable recovers on the existing project page, leaving an unrelated crash alone", async t => {
  let failStart = false;
  beforeStart(t, schedule, () => { if (failStart) throw new Error("test Schedule start failure"); });
  const f = await projectRefreshFixture(t, "Retry enablement");
  const installId = f.installId(SCHEDULE_PLUGIN_ID);
  await f.setMember(builtinPluginUuid("git"), true);
  await f.setMember(builtinPluginUuid("schedule"), false);
  assert.deepEqual(await f.refresh(), []);
  const gitPlatform = f.platformOf(GIT_PLUGIN_ID)!;
  const unrelated = f.installId(GIT_PLUGIN_ID);
  await gitPlatform.runtime.reportCrash(unrelated);

  failStart = true;
  await f.setMember(builtinPluginUuid("schedule"), true);
  assert.deepEqual(await f.refresh(), [{
    plugin_id: SCHEDULE_PLUGIN_ID, desired_enabled: true, reason: runWithLocale("zh", () => uiText.text("workbench.project-plugin-stages.start-failed")),
  }]);
  const schedulePlatform = f.platformOf(SCHEDULE_PLUGIN_ID)!;
  assert.equal(schedulePlatform.runtime.get(installId).state, "crashed");
  assert.equal(schedulePlatform.supervisor.state(SCHEDULE_PLUGIN_ID)?.code, "plugin.executor_failed");
  assert.equal(schedulePlatform.supervisor.state(SCHEDULE_PLUGIN_ID)?.text_key, "workbench.project-plugin-stages.start-failed");
  assert.ok(schedulePlatform.supervisor.enabledPluginIds().includes(SCHEDULE_PLUGIN_ID));
  assert.equal(gitPlatform.runtime.get(unrelated).state, "crashed");
  const saved = await f.membership(), events = f.events();
  assert.ok(saved.plugins.includes(builtinPluginUuid("schedule")));

  failStart = false;
  assert.equal((await f.page()).status, 200);
  assert.equal(f.platformOf(SCHEDULE_PLUGIN_ID)!.runtime.get(installId).state, "running");
  assert.equal(gitPlatform.runtime.get(unrelated).state, "crashed");
  assert.deepEqual(await f.membership(), saved);
  assert.deepEqual(f.events(), events);
});

test("SPC-C08 a real failure of the explicitly awaited stop remains resumable after revoke", async t => {
  const f = await projectRefreshFixture(t, "Retry disablement");
  const schedulePlatform = f.platformOf(SCHEDULE_PLUGIN_ID)!;
  const installId = f.installId(SCHEDULE_PLUGIN_ID);
  const stop = schedulePlatform.runtime.stop.bind(schedulePlatform.runtime);
  const failedStops: string[] = [];
  let failing = true;
  t.mock.method(schedulePlatform.runtime, "stop", async (...args: Parameters<typeof stop>) => {
    try {
      if (failing && args[0] === installId) throw new Error("test Schedule disabled write");
      return await stop(...args);
    } catch (error) { if (args[0] === installId) failedStops.push(String(error)); throw error; }
  });
  await f.setMember(builtinPluginUuid("schedule"), false);
  const saved = await f.membership(), events = f.events();
  assert.equal(saved.plugins.includes(builtinPluginUuid("schedule")), false);
  try {
    const unfinished = await f.refresh();
    assert.ok(unfinished);
    assert.equal(unfinished.length, 1);
    assert.equal(unfinished[0]!.plugin_id, SCHEDULE_PLUGIN_ID);
    assert.equal(unfinished[0]!.desired_enabled, false);
    assert.ok(failedStops.length >= 1, "the stop failure is surfaced");
    for (const failure of failedStops) assert.match(failure, /test Schedule disabled write/u);
    assert.equal(schedulePlatform.supervisor.enabledPluginIds().includes(SCHEDULE_PLUGIN_ID), false);
    assert.equal(schedulePlatform.runtime.get(installId).state, "running", "the stop was refused");
    assert.equal((await f.page()).status, 200, "other project content remains available during failure");
  } finally { failing = false; }

  assert.equal((await f.page()).status, 200);
  assert.equal(f.platformOf(SCHEDULE_PLUGIN_ID), null);
  assert.deepEqual(await f.membership(), saved);
  assert.deepEqual(f.events(), events);
});

test("SPC-C08 adding a plugin back during a failed stop never revives the revoked instance", async t => {
  const f = await projectRefreshFixture(t, "Rejoin while stopping");
  const original = f.platformOf(SCHEDULE_PLUGIN_ID)!;
  const install = f.installId(SCHEDULE_PLUGIN_ID);
  const stop = original.runtime.stop.bind(original.runtime);
  let blocked = true;
  t.mock.method(original.runtime, "stop", async (...args: Parameters<typeof stop>) => {
    if (blocked && args[0] === install) throw new Error("fixture stop is still blocked");
    return stop(...args);
  });
  try {
    await f.setMember(SCHEDULE_PLUGIN_ID, false);
    const removing = await f.refresh();
    assert.ok(removing?.some(item => item.plugin_id === SCHEDULE_PLUGIN_ID && !item.desired_enabled));
    await f.setMember(SCHEDULE_PLUGIN_ID, true);
    const adding = await f.refresh();
    assert.ok(adding?.some(item => item.plugin_id === SCHEDULE_PLUGIN_ID && item.desired_enabled));
    assert.equal(original.supervisor.enabledPluginIds().includes(SCHEDULE_PLUGIN_ID), false);
  } finally { blocked = false; }
  const saved = await f.membership(), events = f.events();
  assert.equal((await f.page()).status, 200);
  const replacement = f.platformOf(SCHEDULE_PLUGIN_ID);
  assert.ok(replacement && replacement !== original);
  assert.equal(replacement.supervisor.state(SCHEDULE_PLUGIN_ID)?.status, "running");
  assert.equal(original.supervisor.enabledPluginIds().includes(SCHEDULE_PLUGIN_ID), false);
  assert.deepEqual(await f.membership(), saved);
  assert.deepEqual(f.events(), events);
});

test("SPC-C08 a first enable rechecks membership after an earlier plugin awaits startup", async t => {
  const entered = deferred(), release = deferred();
  let scheduleStarts = 0, pauseFeed = false;
  beforeStart(t, schedule, () => { scheduleStarts++; });
  beforeStart(t, feed, async () => {
    if (pauseFeed) { entered.resolve(); await release.promise; }
  });
  const f = await projectRefreshFixture(t, "Reverse a first enable");
  const installId = f.installId(SCHEDULE_PLUGIN_ID);
  await f.setMember(builtinPluginUuid("schedule"), false);
  await f.setMember(builtinPluginUuid("feed"), false);
  assert.deepEqual(await f.refresh(), []);
  assert.equal(f.platformOf(SCHEDULE_PLUGIN_ID), null);
  assert.equal(pluginInstallRecords(f.db).get(installId)?.state, "installed");
  const startsBefore = scheduleStarts;

  pauseFeed = true;
  await f.setMember(builtinPluginUuid("schedule"), true);
  await f.setMember(builtinPluginUuid("feed"), true);
  const round = f.refresh();
  await Promise.race([entered.promise, round.then(() => assert.fail("Feed never reached its start hook"))]);
  const { saved, events } = await f.setMember(builtinPluginUuid("schedule"), false)
    .then(async () => ({ saved: await f.membership(), events: f.events() }))
    .finally(release.resolve);

  assert.equal(saved.plugins.includes(builtinPluginUuid("schedule")), false);
  assert.deepEqual(await round, []);
  assert.equal(f.platformOf(SCHEDULE_PLUGIN_ID), null);
  assert.equal(scheduleStarts, startsBefore);
  assert.equal((await f.page()).status, 200);
  assert.deepEqual(await f.membership(), saved);
  assert.deepEqual(f.events(), events);
});

for (const changed of ["membership reversed", "uninstalled", "reinstalled"] as const) {
  test(`SPC-C08 an incomplete enable does not start a plugin after ${changed}`, async t => {
    let starts = 0, failStart = false;
    let pauseFeed = false;
    const entered = deferred(), release = deferred();
    beforeStart(t, schedule, () => { starts++; if (failStart) throw new Error("test Schedule start failure"); });
    if (changed === "membership reversed") beforeStart(t, feed, async () => {
      if (pauseFeed) { entered.resolve(); await release.promise; }
    });
    const f = await projectRefreshFixture(t, changed);
    const installId = f.installId(SCHEDULE_PLUGIN_ID);
    if (changed === "membership reversed") await f.setMember(builtinPluginUuid("feed"), false);
    await f.setMember(builtinPluginUuid("schedule"), false);
    assert.deepEqual(await f.refresh(), []);
    failStart = true;
    await f.setMember(builtinPluginUuid("schedule"), true);
    const unfinished = await f.refresh();
    assert.equal(unfinished?.some(change => change.plugin_id === SCHEDULE_PLUGIN_ID && change.desired_enabled), true);
    const schedulePlatform = f.platformOf(SCHEDULE_PLUGIN_ID)!;
    assert.equal(schedulePlatform.runtime.get(installId).state, "crashed");
  assert.equal(schedulePlatform.supervisor.state(SCHEDULE_PLUGIN_ID)?.code, "plugin.executor_failed");
  assert.equal(schedulePlatform.supervisor.state(SCHEDULE_PLUGIN_ID)?.text_key, "workbench.project-plugin-stages.start-failed");

    const prior = schedulePlatform.runtime.get(installId);
    if (changed === "membership reversed") {
      // The round initially reads Schedule as enabled, then awaits Feed (switched first) before reaching Schedule's retry.
      pauseFeed = true;
      await f.setMember(builtinPluginUuid("feed"), true);
      const round = f.refresh();
      await Promise.race([entered.promise, round.then(() => assert.fail("the first switch never reached its start hook"))]);
      try { await f.setMember(builtinPluginUuid("schedule"), false); }
      finally { release.resolve(); }
      assert.deepEqual(await round, []);
    } else await schedulePlatform.runtime.uninstall(installId);
    if (changed === "reinstalled") {
      const { install } = schedulePlatform.runtime.install({ definition: preinstalled({ ...createSchedulePlugin(), execution: "sandbox" }), deployment: "local" });
      assert.equal(install.install_id, installId);
      assert.notEqual(install.installation_generation, prior.installation_generation);
    }
    failStart = false;
    const attempts = starts, events = f.events();
    assert.equal((await f.page()).status, 200);
    if (changed === "membership reversed") assert.equal(f.platformOf(SCHEDULE_PLUGIN_ID), null);
    else assert.equal(schedulePlatform.runtime.get(installId).state, changed === "uninstalled" ? "uninstalled" : "installed");
    assert.equal(starts, attempts);
    assert.deepEqual(f.events(), events);
  });
}

test("SPC-C08 a blocked plugin stays unavailable and is reported without failing the project page", async t => {
  // The release's list as this process read it: Schedule's package, here declaring a capability nothing provides (before the Home opens,
  // so its installation is reconciled with this Manifest).
  const entry = PREINSTALLED_LIST.find(item => item.plugin_uuid === SCHEDULE_PLUGIN_ID)! as { manifest: PluginManifest; manifest_digest: string };
  const original = { manifest: entry.manifest, manifest_digest: entry.manifest_digest };
  entry.manifest = { ...original.manifest, requires: [{ capability_id: "test.missing.provider", reason: "Missing test dependency" }] };
  entry.manifest_digest = pluginManifestDigest(entry.manifest);
  t.after(() => { Object.assign(entry, original); });
  beforeStart(t, schedule, () => { assert.fail("an unresolved dependency must prevent activation"); });
  const f = await projectRefreshFixture(t, "Blocked dependency");
  await f.setMember(builtinPluginUuid("schedule"), false);
  assert.deepEqual(await f.refresh(), []);
  await f.setMember(builtinPluginUuid("schedule"), true);
  const unfinished = await f.refresh();
  assert.ok(unfinished);
  assert.equal(unfinished.length, 1);
  assert.equal(unfinished[0]!.plugin_id, SCHEDULE_PLUGIN_ID);
  assert.equal(unfinished[0]!.desired_enabled, true);
  assert.equal(f.state.partitions?.failure(SCHEDULE_PLUGIN_ID)?.code, "plugin.capability_missing");
  assert.equal(f.platformOf(SCHEDULE_PLUGIN_ID), null);
  assert.equal((await f.page()).status, 200);
  assert.ok(pluginInstallRecords(f.db).list().every(install => install.plugin_id !== SCHEDULE_PLUGIN_ID || install.state !== "running"), "it never ran");
});

// Batch 109-3: the Home keeps one install table for every partition, and taking Git out of a project leaves its row and its derived
// directories (UPP-03). What a round may run in is an installation this project runs now, never a row another project, or the past, left.
test("Git taken out of a project is no longer among the installations it runs, so its derived directories are no place to run there", async t => {
  const { home, host, project, request } = await serveHomeRuntime(t);
  const one = await project("Git here"), two = await project("Git elsewhere");
  const change = async (target: { project_id: string }, verb: "addProjectPlugin" | "removeProjectPlugin") => {
    await host.ensureWebCatalog(home, openMolisWorkProjectCatalog)
      .withCatalog({ homeDirectory: home }, catalog => { catalog[verb]({ project_id: target.project_id, plugin_id: builtinPluginUuid("git"), actor_id: "test" }); });
    if (verb === "addProjectPlugin") await recordProjectEnabledConsentAtHome(home, target.project_id, [builtinPluginUuid("git")]);
  };
  const runsGit = (target: { project_id: string }) => host.projectPluginInstalls(target.project_id).some(record => record.plugin_id === GIT_PLUGIN_ID);
  await change(one, "addProjectPlugin");
  for (const target of [one, two]) assert.equal((await request(`/projects/${target.project_id}/`)).status, 200);
  if (runsGit(two)) { await change(two, "removeProjectPlugin"); assert.equal((await request(`/projects/${two.project_id}/`)).status, 200); }
  assert.equal(runsGit(one), true, "the project that runs Git lists its installation");
  assert.equal(runsGit(two), false, "the Home's one install table lists Git, but this project does not run it");
  await change(one, "removeProjectPlugin");
  assert.equal((await request(`/projects/${one.project_id}/`)).status, 200);
  assert.equal(runsGit(one), false, "taken out, Git's installation is no longer one this project runs");
});

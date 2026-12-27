import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { ProjectPluginInstalledView, RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { githubIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { PluginPackageStore, openHomePluginStore } from "@molis-ai/molis-work-app-local-host/testing";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { runningInstalledPlugins } from "../apps/local-host/dist/installed-plugin-host.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

const GIT_PLUGIN_ID = builtinPluginUuid("git");
const FEED_PLUGIN_ID = builtinPluginUuid("feed");
const GITHUB_PLUGIN_ID = githubIntegrationManifest.plugin_uuid;

interface TrustOverview {
  plugins: ProjectPluginInstalledView[];
  restorable?: RestorablePlugin[];
}

const personCaller = (project_id: string | null) => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user" as const,
  permissions: [],
  principal: { kind: "human" as const, entry: "workbench" as const },
  project_id,
});

async function trustOverview(home: Awaited<ReturnType<typeof openTestHome>>, projectId: string): Promise<TrustOverview> {
  return home.web.get<TrustOverview>(`/projects/${encodeURIComponent(projectId)}/api/plugin-trust/overview`);
}

async function uninstallPreinstalled(home: Awaited<ReturnType<typeof openTestHome>>, projectId: string, pluginId: string): Promise<void> {
  const overview = await trustOverview(home, projectId);
  const installed = overview.plugins.find(item => item.plugin_id === pluginId);
  assert.ok(installed?.uninstall_target, `expected uninstall target for preinstalled plugin ${pluginId}`);
  await home.web.post(`/projects/${encodeURIComponent(projectId)}/api/plugin-trust/installed/uninstall`, {
    plugin_id: pluginId,
    keep_data: true,
    target: installed.uninstall_target,
  });
}

async function restorePreinstalled(home: Awaited<ReturnType<typeof openTestHome>>, projectId: string, pluginId: string): Promise<void> {
  const overview = await trustOverview(home, projectId);
  const choice = overview.restorable?.find(item => item.plugin_id === pluginId);
  assert.ok(choice && !choice.damaged, `expected intact restorable entry for ${pluginId}`);
  await home.web.post(`/projects/${encodeURIComponent(projectId)}/api/plugin-trust/installed/restore`, {
    plugin_id: pluginId,
    target: choice.target,
    package_digest: choice.package_digest,
  });
}

test("restoring an uninstalled preinstalled plugin in a new project grants its HELD_SERVICES immediately without restart", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const projectA = (await home.createProject("Project A", [GIT_PLUGIN_ID])).project_id;
  await uninstallPreinstalled(home, projectA, GIT_PLUGIN_ID);

  // Create Project B while Git is uninstalled so Project B has neither membership nor HELD_SERVICES grants for Git.
  const projectB = (await home.createProject("Project B")).project_id;
  const permissions = home.host.permissions?.service;
  assert.ok(permissions, "Host permission service is active");

  assert.equal(
    permissions.holdsService({ plugin_uuid: GIT_PLUGIN_ID, space: projectB, permission: "vcs:run", effect: "exec" }),
    false,
    "uninstalled preinstalled plugin has no vcs:run grant in Project B before restore",
  );

  await restorePreinstalled(home, projectB, GIT_PLUGIN_ID);

  // Without restarting the Host, Git must immediately hold its declared HELD_SERVICES grant in Project B.
  assert.equal(
    permissions.holdsService({ plugin_uuid: GIT_PLUGIN_ID, space: projectB, permission: "vcs:run", effect: "exec" }),
    true,
    "restored preinstalled plugin holds vcs:run immediately in Project B without restart",
  );
  const grants = await permissions.listGrants(
    personCaller(projectB),
    {
      scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectB }),
      subjectKey: pluginSubjectKey(GIT_PLUGIN_ID),
      capabilityPrefix: capability.service("vcs:run"),
    },
    { page_size: 10 },
  );
  assert.equal(
    grants.items.some(row => row.capability === capability.service("vcs:run") && row.effect === "allow"),
    true,
    "Project B permission_grants contains lasting allow for restored Git vcs:run",
  );
});

test("C-09 C-11 restoring an uninstalled preinstalled plugin preserves explicit user denies while filling undecided HELD_SERVICES", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const projectA = (await home.createProject("Project A", [FEED_PLUGIN_ID])).project_id;
  await uninstallPreinstalled(home, projectA, FEED_PLUGIN_ID);

  const projectB = (await home.createProject("Project B")).project_id;
  const permissions = home.host.permissions?.service;
  assert.ok(permissions, "Host permission service is active");

  // Record an explicit partition-scope deny for `connections:use` and a Home-scope deny for `sources:pull_query`,
  // while leaving `sources:pull_public_feed` undecided.
  const subjectKey = pluginSubjectKey(FEED_PLUGIN_ID);
  permissions.applySync(personCaller(projectB), [
    {
      kind: "store",
      effect: "deny",
      input: {
        scope: { kind: "partition", partitionId: projectB },
        subjectKey,
        capability: capability.service("connections:use"),
        source: "ui_toggle",
        origin: "explicit_grant",
      },
    },
    {
      kind: "store",
      effect: "deny",
      input: {
        scope: { kind: "home" },
        subjectKey,
        capability: capability.service("sources:pull_query"),
        source: "ui_toggle",
        origin: "explicit_grant",
      },
    },
  ]);

  await restorePreinstalled(home, projectB, FEED_PLUGIN_ID);

  // Undecided HELD_SERVICES grant is recorded and allowed immediately.
  assert.equal(
    permissions.holdsService({ plugin_uuid: FEED_PLUGIN_ID, space: projectB, permission: "sources:pull_public_feed", effect: "external_send" }),
    true,
    "undecided HELD_SERVICES capability is granted on restore",
  );
  // Explicit partition-scope deny MUST NOT be overwritten by restore (C-09 / C-11).
  assert.equal(
    permissions.holdsService({ plugin_uuid: FEED_PLUGIN_ID, space: projectB, permission: "connections:use", effect: "external_send" }),
    false,
    "explicit partition-scope deny stays denied after restore",
  );
  const deniedPartitionRows = await permissions.listGrants(
    personCaller(projectB),
    {
      scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectB }),
      subjectKey,
      capabilityPrefix: capability.service("connections:use"),
    },
    { page_size: 10 },
  );
  assert.deepEqual(
    deniedPartitionRows.items.filter(row => row.capability === capability.service("connections:use")).map(row => row.effect),
    ["deny"],
    "partition-scope deny row is preserved with no competing allow",
  );
  // Explicit Home-scope deny also continues to block the service (C-09 / C-11).
  assert.equal(
    permissions.holdsService({ plugin_uuid: FEED_PLUGIN_ID, space: projectB, permission: "sources:pull_query", effect: "external_send" }),
    false,
    "explicit Home-scope deny stays enforced after restore",
  );
});

test("C-09 a refused preinstalled restore writes zero HELD_SERVICES grants", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const projectA = (await home.createProject("Project A", [GIT_PLUGIN_ID])).project_id;
  await uninstallPreinstalled(home, projectA, GIT_PLUGIN_ID);

  const projectB = (await home.createProject("Project B")).project_id;
  const overview = await trustOverview(home, projectB);
  const choice = overview.restorable?.find(item => item.plugin_id === GIT_PLUGIN_ID);
  assert.ok(choice, "Git is restorable");

  const refused = await fetch(`${home.origin}/projects/${encodeURIComponent(projectB)}/api/plugin-trust/installed/restore`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: home.origin,
      "x-molis-work-control-token": home.controlToken,
    },
    body: JSON.stringify({
      plugin_id: GIT_PLUGIN_ID,
      target: choice.target,
      package_digest: "0".repeat(64),
    }),
  });
  assert.notEqual(refused.status, 200, "mismatched package_digest restore is refused");

  const permissions = home.host.permissions?.service;
  assert.ok(permissions);
  const grants = await permissions.listGrants(
    personCaller(projectB),
    {
      scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectB }),
      subjectKey: pluginSubjectKey(GIT_PLUGIN_ID),
      capabilityPrefix: capability.service("vcs:run"),
    },
    { page_size: 10 },
  );
  assert.deepEqual(grants.items, [], "refused restore writes zero grants in Project B");
});

test("P1-7 129-6 restoring a runtime.scope: home preinstalled integration writes HELD_SERVICES in Home scope and preserves explicit Home denies", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const projectA = (await home.createProject("Project A")).project_id;
  await uninstallPreinstalled(home, projectA, GITHUB_PLUGIN_ID);

  const projectB = (await home.createProject("Project B")).project_id;
  // Also open Personal Space while GitHub is uninstalled so both Project B and Personal Space have live runtimes without GitHub.
  await trustOverview(home, PERSONAL_SPACE_PROJECT_ID);

  const permissions = home.host.permissions?.service;
  assert.ok(permissions, "Host permission service is active");

  // Clear the prior Home-scope allows recorded when Project A first opened (revoke turns allow -> deny, second revoke clears to undecided),
  // then record an explicit Home-scope deny on `sources:read_repository` while leaving `connections:use` undecided.
  const subjectKey = pluginSubjectKey(GITHUB_PLUGIN_ID);
  for (let pass = 0; pass < 2; pass++) {
    const existing = await permissions.listGrants(personCaller(null), { scopeKey: "home", subjectKey }, { page_size: 50 });
    for (const row of existing.items) {
      await permissions.revoke(personCaller(null), row.grantId);
    }
  }
  assert.deepEqual(
    (await permissions.listGrants(personCaller(null), { scopeKey: "home", subjectKey }, { page_size: 50 })).items,
    [],
    "all prior GitHub Home grants cleared before restore",
  );
  permissions.applySync(personCaller(null), [
    {
      kind: "store",
      effect: "deny",
      input: {
        scope: { kind: "home" },
        subjectKey,
        capability: capability.service("sources:read_repository"),
        source: "ui_toggle",
        origin: "explicit_grant",
      },
    },
  ]);

  assert.equal(
    permissions.holdsService({ plugin_uuid: GITHUB_PLUGIN_ID, space: projectB, permission: "connections:use", effect: "external_send" }),
    false,
    "uninstalled GitHub has no connections:use grant in Project B before restore",
  );
  assert.equal(
    permissions.holdsService({ plugin_uuid: GITHUB_PLUGIN_ID, space: PERSONAL_SPACE_PROJECT_ID, permission: "connections:use", effect: "external_send" }),
    false,
    "uninstalled GitHub has no connections:use grant in personal space before restore",
  );

  await restorePreinstalled(home, projectB, GITHUB_PLUGIN_ID);
  // Refresh Personal Space view so its already-open partition picks up the restored Home-scoped integration without Host restart.
  await trustOverview(home, PERSONAL_SPACE_PROJECT_ID);

  const homeGrants = await permissions.listGrants(
    personCaller(null),
    { scopeKey: "home", subjectKey },
    { page_size: 50 },
  );
  assert.equal(
    homeGrants.items.some(row => row.capability === capability.service("connections:use") && row.effect === "allow"),
    true,
    "restored home-scoped GitHub records connections:use allow in Home scope",
  );
  assert.deepEqual(
    homeGrants.items.filter(row => row.capability === capability.service("sources:read_repository")).map(row => row.effect),
    ["deny"],
    "explicit Home-scope deny on sources:read_repository is preserved across restore (C-09/C-11)",
  );

  const projectBGrants = await permissions.listGrants(
    personCaller(projectB),
    { scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectB }), subjectKey, capabilityPrefix: capability.service("connections:use") },
    { page_size: 10 },
  );
  assert.deepEqual(projectBGrants.items, [], "home-scoped restore writes Home scope, not partition-only Project B scope");

  assert.equal(
    permissions.holdsService({ plugin_uuid: GITHUB_PLUGIN_ID, space: projectB, permission: "connections:use", effect: "external_send" }),
    true,
    "restored GitHub holds connections:use in Project B immediately without restart",
  );
  assert.equal(
    permissions.holdsService({ plugin_uuid: GITHUB_PLUGIN_ID, space: PERSONAL_SPACE_PROJECT_ID, permission: "connections:use", effect: "external_send" }),
    true,
    "restored GitHub holds connections:use in Personal Space immediately without restart",
  );
  assert.equal(
    permissions.holdsService({ plugin_uuid: GITHUB_PLUGIN_ID, space: projectB, permission: "sources:read_repository", effect: "external_send" }),
    false,
    "explicit Home deny stays denied in Project B",
  );
  assert.equal(
    permissions.holdsService({ plugin_uuid: GITHUB_PLUGIN_ID, space: PERSONAL_SPACE_PROJECT_ID, permission: "sources:read_repository", effect: "external_send" }),
    false,
    "explicit Home deny stays denied in Personal Space",
  );
  assert.equal(
    permissions.holdsService({ plugin_uuid: GITHUB_PLUGIN_ID, space: null, permission: "sources:read_repository", effect: "external_send" }),
    false,
    "explicit Home deny stays denied at Home scope",
  );
});

test("P2-8a rolling back a failed enableHere during restore restores the uninstalled tombstone and keeps the plugin restorable", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const projectA = (await home.createProject("Project A", [GIT_PLUGIN_ID])).project_id;
  await uninstallPreinstalled(home, projectA, GIT_PLUGIN_ID);

  const projectB = await home.createProject("Project B");
  // Ensure Project B's installed plugin host is open before invoking installPackage directly.
  const beforeOverview = await trustOverview(home, projectB.project_id);
  const choice = beforeOverview.restorable?.find(item => item.plugin_id === GIT_PLUGIN_ID);
  assert.ok(choice && !choice.damaged, "Git is restorable before failed enableHere");

  const readHomeRow = () => {
    const { db } = openHomePluginStore(home.home);
    try {
      return new SqlitePluginRuntimeRepository(db).get(GIT_PLUGIN_ID);
    } finally {
      db.close();
    }
  };
  const tombstoneBefore = readHomeRow();
  assert.equal(tombstoneBefore?.state, "uninstalled");

  const release = new PluginPackageStore(home.home).load(GIT_PLUGIN_ID, choice.package_digest);
  const installedHost = await home.host.withProject(projectB.reference, runtime => runningInstalledPlugins(runtime.store, runtime.project_id));
  assert.ok(installedHost, "Project B installed plugin host is open");

  await assert.rejects(
    installedHost.installPackage(release, {
      consent: true,
      enableHere: async () => {
        throw new Error("simulated catalog enableHere failure");
      },
    }),
    /simulated catalog enableHere failure/,
  );

  // Home install record must be rolled back to the exact prior uninstalled tombstone, not stuck in running.
  const tombstoneAfter = readHomeRow();
  assert.equal(tombstoneAfter?.state, "uninstalled", "failed enableHere rolls back Home install record to uninstalled");
  assert.equal(tombstoneAfter?.installation_generation, tombstoneBefore?.installation_generation, "prior tombstone generation is restored");

  // Plugin remains in restorablePlugins and a subsequent real restore succeeds cleanly.
  const afterFailureOverview = await trustOverview(home, projectB.project_id);
  assert.ok(afterFailureOverview.restorable?.some(item => item.plugin_id === GIT_PLUGIN_ID), "Git remains restorable after enableHere failure");

  await restorePreinstalled(home, projectB.project_id, GIT_PLUGIN_ID);
  assert.equal(
    home.host.permissions!.service.holdsService({ plugin_uuid: GIT_PLUGIN_ID, space: projectB.project_id, permission: "vcs:run", effect: "exec" }),
    true,
    "retry restore succeeds and grants vcs:run immediately",
  );
});

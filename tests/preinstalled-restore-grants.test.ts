import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { ProjectPluginInstalledView, RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

const GIT_PLUGIN_ID = builtinPluginUuid("git");
const FEED_PLUGIN_ID = builtinPluginUuid("feed");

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

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { capability, permissionScopeKey, type PermissionRevokedEvent, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createHostPermissions } from "@molis-ai/molis-work-app-local-host/testing";
import { onHomePermissionRevoked } from "../apps/local-host/dist/permission-host.js";
import { createStoredServiceAllows } from "../apps/local-host/dist/plugin-callers.js";

const PLUGIN_A = "00000000-0000-4000-8000-000000000010";

test("createStoredServiceAllows ends partition running entries when Home revokes the service (P0-02)", () => {
  let homeAllowed = true;
  const service = {
    holdsService: ({ space }: { space: string | null }) => homeAllowed || space === "proj-override",
  } as unknown as UnifiedPermissionService;

  const allows = createStoredServiceAllows(service);
  let projAKilled = 0;
  let projOverrideKilled = 0;
  let homeKilled = 0;

  allows.whileAllowed(PLUGIN_A, "proj-a", "terminal:run", "exec", () => { projAKilled += 1; });
  allows.whileAllowed(PLUGIN_A, "proj-override", "terminal:run", "exec", () => { projOverrideKilled += 1; });
  allows.whileAllowed(PLUGIN_A, null, "terminal:run", "exec", () => { homeKilled += 1; });

  homeAllowed = false;
  const event: PermissionRevokedEvent = {
    grantId: "g-home",
    scopeKey: "home",
    subjectKey: pluginSubjectKey(PLUGIN_A),
    capability: capability.service("terminal:run"),
  };
  allows.end(event);

  assert.equal(homeKilled, 1);
  assert.equal(projAKilled, 1);
  assert.equal(projOverrideKilled, 0, "partition with its own allow remains running");

  // Re-emitting does not double-kill already terminated entries.
  allows.end(event);
  assert.equal(homeKilled, 1);
  assert.equal(projAKilled, 1);
});

test("createStoredServiceAllows partition revocation only ends that partition and close clears state", () => {
  const service = { holdsService: () => true } as unknown as UnifiedPermissionService;
  const allows = createStoredServiceAllows(service);
  let projAKilled = 0;
  let projBKilled = 0;

  allows.whileAllowed(PLUGIN_A, "proj-a", "vcs:run", "exec", () => { projAKilled += 1; });
  allows.whileAllowed(PLUGIN_A, "proj-b", "vcs:run", "exec", () => { projBKilled += 1; });

  allows.end({
    grantId: "g-a",
    scopeKey: permissionScopeKey({ kind: "partition", partitionId: "proj-a" }),
    subjectKey: pluginSubjectKey(PLUGIN_A),
    capability: capability.service("vcs:run"),
  });

  assert.equal(projAKilled, 1);
  assert.equal(projBKilled, 0);

  allows.close();
  assert.throws(() => allows.whileAllowed(PLUGIN_A, "proj-b", "vcs:run", "exec", () => undefined), { code: "plugin.grant_denied" });
  // After close, running map is cleared so subsequent end() is a no-op.
  allows.end({
    grantId: "g-b",
    scopeKey: permissionScopeKey({ kind: "partition", partitionId: "proj-b" }),
    subjectKey: pluginSubjectKey(PLUGIN_A),
    capability: capability.service("vcs:run"),
  });
  assert.equal(projBKilled, 0);
});

test("C-09 a running thing that fails to end does not keep the revocation from the Home's other listeners", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-service-allow-"));
  const manifest: Pick<PluginManifest, "permissions"> = { permissions: [{ permission: "terminal:run", reason: "Runs a program" }] };
  const enabled = { enabledPluginIds: () => [PLUGIN_A], manifest: () => manifest, grantsOf: () => undefined };
  const permissions = createHostPermissions(home, { partition: () => [enabled], home: () => undefined });
  const heard: string[] = [], stop = onHomePermissionRevoked(home, event => { heard.push(event.capability); });
  t.after(() => { stop(); permissions.close(); rmSync(home, { recursive: true, force: true }); });
  const me = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const, running = capability.service("terminal:run");
  const { grantId } = await permissions.service.recordGrant(me, { scope: { kind: "partition", partitionId: "proj-a" },
    subjectKey: pluginSubjectKey(PLUGIN_A), capability: running, origin: "explicit_grant" });
  let asked = 0;
  permissions.storedAllows.whileAllowed(PLUGIN_A, "proj-a", "terminal:run", "exec", () => { asked += 1; throw new Error("cannot end"); });
  await permissions.service.revoke(me, grantId).catch(() => undefined);
  assert.equal(asked, 1);
  assert.deepEqual(heard, [running]);
});

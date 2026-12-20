import assert from "node:assert/strict";
import test from "node:test";
import { capability, permissionScopeKey, type PermissionRevokedEvent, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createStoredServiceAllows } from "../apps/local-host/dist/plugin-service-allow.js";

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

  allows.whileAllowed(PLUGIN_A, "proj-a", "terminal:run", "execute", () => { projAKilled += 1; });
  allows.whileAllowed(PLUGIN_A, "proj-override", "terminal:run", "execute", () => { projOverrideKilled += 1; });
  allows.whileAllowed(PLUGIN_A, null, "terminal:run", "execute", () => { homeKilled += 1; });

  homeAllowed = false;
  const event: PermissionRevokedEvent = {
    grantId: "g-home",
    scopeKey: "home",
    subjectKey: pluginSubjectKey(PLUGIN_A),
    capability: capability.service("terminal:run"),
    at: "2026-12-19T00:00:00.000Z",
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

  allows.whileAllowed(PLUGIN_A, "proj-a", "vcs:run", "execute", () => { projAKilled += 1; });
  allows.whileAllowed(PLUGIN_A, "proj-b", "vcs:run", "execute", () => { projBKilled += 1; });

  allows.end({
    grantId: "g-a",
    scopeKey: permissionScopeKey({ kind: "partition", partitionId: "proj-a" }),
    subjectKey: pluginSubjectKey(PLUGIN_A),
    capability: capability.service("vcs:run"),
    at: "2026-12-19T00:00:00.000Z",
  });

  assert.equal(projAKilled, 1);
  assert.equal(projBKilled, 0);

  allows.close();
  assert.throws(() => allows.whileAllowed(PLUGIN_A, "proj-b", "vcs:run", "execute", () => undefined), { code: "plugin.grant_denied" });
  // After close, running map is cleared so subsequent end() is a no-op.
  allows.end({
    grantId: "g-b",
    scopeKey: permissionScopeKey({ kind: "partition", partitionId: "proj-b" }),
    subjectKey: pluginSubjectKey(PLUGIN_A),
    capability: capability.service("vcs:run"),
    at: "2026-12-19T00:00:00.000Z",
  });
  assert.equal(projBKilled, 0);
});

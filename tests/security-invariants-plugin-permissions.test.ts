import { sandboxPluginManifest } from '@molis-ai/molis-work-plugin-sdk';
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, SandboxPackageStore, installedPluginViews, pluginInstallActions, pluginInstallProvider } from "@molis-ai/molis-work-app-local-host";
import { PACKAGE_PLUGIN_ID } from "./fixtures/sandbox-package.js";

// PG-002, S-94 (docs/system/SECURITY-INVARIANTS.md), install means grant (user decision 2026-11-28): the one consent given at install allows every
// permission the Manifest declares. RAC-946 there is no per-permission switch, for a project's plugin or the Home's own, behind any door or for any
// audience; RAC-949 the installed list shows each permission the plugin asked for, with its reason and meaning, and no per-permission state. The
// route half is in security-invariants-plugin-permissions-http.test.ts.

const AT = "2026-10-25T00:00:00.000Z";
const NETWORK = "network:api.example.com";
const record = (grants: string[]): PluginInstanceRecord => ({
  install_id: "install-1", installation_generation: "g1", plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0", publisher_id: "example", publisher_signature: "ed25519:sha256:aa",
  manifest_digest: "digest", deployment: "local", selected_entrypoint: "./plugin.mjs", grants, execution: "sandbox", publisher_trust: "pinned", state: "running",
  recovery_count: 0, last_error_code: null, installed_at: AT, updated_at: AT, uninstalled_at: null, retain_private_data: false });

function fixture() {
  const manifest = sandboxPluginManifest({ pluginId: PACKAGE_PLUGIN_ID, version: "1.0.0", name: "Example notes", publisher: { publisher_id: "example", signature: "ed25519:sha256:aa" }, presentation: false });
  manifest.permissions = [...manifest.permissions, { permission: NETWORK, reason: "查询天气" }];
  // An ordinary Host plugin declaring a permission of its own. Signed sandbox saved-package projection has its real-package tests.
  const ordinary: PluginInstanceRecord = { ...record(["storage:private"]), execution: "host", publisher_trust: "host", publisher_signature: "host" };
  manifest.publisher.signature = "host";
  const calls: unknown[][] = [];
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new SandboxPackageStore("/nonexistent"), now: () => AT, installInProject: async () => undefined,
    installed: async () => [{ record: ordinary, manifest }],
    homeControl: async (...args) => { calls.push(args); return { state: "disabled" }; } });
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(service));
  const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project-one", permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
  return { actions, calls, caller, service };
}

test("RAC-946 S-94 install means grant: no per-permission switch exists for a project's plugin or the Home's own, for any audience or door", async () => {
  const { actions, calls, caller } = fixture();
  assert.equal("setPermission" in pluginInstallActions, false, "the project switch action is gone");
  assert.equal("setHomePermission" in pluginInstallActions, false, "the Home switch action is gone");
  const input = { install_id: "install-1", permission: NETWORK, granted: false };
  const doors = ["web:settings:plugin-permissions", "web:settings:home-plugin-permissions", "web:settings:plugin-consents"];
  for (const capability_id of ["plugins.permissions.set", "plugins.home.permissions.set"]) {
    for (const audience of ["user", "agent", "mcp", "workflow", "plugin"] as const) {
      for (const project_id of ["project-one", null]) {
        assert.deepEqual((await actions.discover(caller({ audience, project_id }))).filter(view => view.capability_id === capability_id), [], `${capability_id} is not listed for ${audience}`);
        for (const conversation_ref of doors) {
          await assert.rejects(actions.invoke(caller({ audience, project_id, user_action: { source: "web", conversation_ref, message_ref: "web:request:1" } }), { capability_id, version: 1 }, input),
            error => error instanceof ActionError, `${capability_id} cannot be called by ${audience} through ${conversation_ref}`);
        }
      }
    }
  }
  assert.deepEqual(calls, [], "nothing reached the Runtime");
});

test("RAC-949 S-94 the installed list shows each permission the plugin asked for, with its reason, and no per-permission state", async () => {
  const { service } = fixture();
  const [view] = await service.installed("project-one");
  assert.deepEqual(view!.permissions.map(item => item.permission), ["storage:private", NETWORK]);
  assert.equal(view!.permissions[1]!.reason, "查询天气");
  for (const item of view!.permissions) assert.deepEqual(Object.keys(item).sort(), ["meaning", "permission", "reason"], `${item.permission} carries no switch state`);
});

test("RAC-949 S-94 the helper the list uses shows every Manifest permission the same way, whatever the record's grants say", () => {
  const manifest = sandboxPluginManifest({ pluginId: PACKAGE_PLUGIN_ID, version: "1.0.0", name: "Example notes", publisher: { publisher_id: "example", signature: "ed25519:sha256:aa" }, presentation: false });
  manifest.permissions = [...manifest.permissions, { permission: NETWORK, reason: "查询天气" }];
  for (const grants of [["storage:private"], ["storage:private", NETWORK]]) {
    const [view] = installedPluginViews([{ record: record(grants), manifest }], new MemoryPluginConsentLedger());
    assert.deepEqual(view!.permissions.map(item => item.permission), ["storage:private", NETWORK], JSON.stringify(grants));
  }
});

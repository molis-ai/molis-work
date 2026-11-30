// Batch 113-3A (specs/slimming-and-unified-permissions/contract-identity-design §2): the identity, permission-key and principal helpers
// every later step keys on. Behaviour only.
import assert from "node:assert/strict";
import test from "node:test";
import { isPluginUuid, pluginLibraryPath, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import {
  capability, isDirectHuman, isReservedCapability, permissionScopeKey, permissionSubjectOf, subjectKeyOf, type CallPrincipal,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { mintAssetUuid, mintPluginUuid, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";

test("a minted plugin or asset UUID is accepted; names, uppercase and other spellings are not", () => {
  const plugin = mintPluginUuid();
  assert.ok(isPluginUuid(plugin));
  assert.ok(isAssetUuid(mintAssetUuid()));
  assert.notEqual(plugin, mintPluginUuid());
  for (const value of ["io.molis.work.notes", plugin.toUpperCase(), `{${plugin}}`, plugin.replaceAll("-", ""), "", 42, null]) {
    assert.equal(isPluginUuid(value), false, String(value));
  }
  assert.equal(pluginSubjectKey(plugin), `plugin:${plugin}`);
  assert.equal(pluginLibraryPath(plugin), `libraries/${plugin}.db`);
});

test("scope and subject keys hold no run, session or install number", () => {
  assert.equal(permissionScopeKey({ kind: "home" }), "home");
  assert.equal(permissionScopeKey({ kind: "partition", partitionId: "p1" }), "partition:p1");
  const plugin = mintPluginUuid();
  assert.equal(subjectKeyOf({ kind: "plugin", pluginUuid: plugin }), `plugin:${plugin}`);
  assert.equal(subjectKeyOf({ kind: "subagent", parentRunId: "run-1" }), "subagent");
  assert.equal(subjectKeyOf({ kind: "schedule", taskId: "t1" }), "schedule:t1");
  assert.equal(subjectKeyOf({ kind: "mcp", serverId: "github" }), "mcp:github");
  assert.equal(subjectKeyOf({ kind: "mcp_client", clientId: "c1" }), "mcp_client:c1");
  assert.equal(subjectKeyOf({ kind: "browser", origin: "https://example.com" }), "browser:https://example.com");
  assert.equal(subjectKeyOf({ kind: "desktop_app", bundleId: "com.apple.Notes" }), "desktop_app:com.apple.Notes");
  assert.equal(subjectKeyOf({ kind: "system" }), "system:unbound");
});

test("only a person's own call is direct, and each principal checks as its subject", () => {
  const plugin = mintPluginUuid();
  const principals: readonly CallPrincipal[] = [
    { kind: "assistant" }, { kind: "coding" }, { kind: "subagent", parent_run_id: "r" }, { kind: "schedule", task_id: "t" },
    { kind: "workflow", workflow_id: "w" }, { kind: "plugin", plugin_uuid: plugin }, { kind: "mcp_client", client_id: "c" }, { kind: "system" },
  ];
  assert.equal(isDirectHuman({ kind: "human", entry: "workbench" }), true);
  for (const principal of principals) assert.equal(isDirectHuman(principal), false, principal.kind);
  assert.deepEqual(permissionSubjectOf({ kind: "human", entry: "cli" }), { kind: "human" });
  assert.equal(subjectKeyOf(permissionSubjectOf({ kind: "plugin", plugin_uuid: plugin })), `plugin:${plugin}`);
  assert.equal(subjectKeyOf(permissionSubjectOf({ kind: "workflow", workflow_id: "w" })), "workflow:w");
});

test("platform capabilities fall under the reserved prefixes; permissions plugins already declare do not", () => {
  for (const name of [capability.dirWrite("d1"), capability.workspaceAuto, capability.mcpTool("github", "create_issue"), capability.spaceUse("all"),
    capability.assetEdit("skill", "s1"), capability.localNetwork, capability.operateSurface]) {
    assert.ok(isReservedCapability(name), name);
  }
  for (const name of ["workspace:read", "surface:browser", "vcs:run", "review:git-worktree", "actions:invoke", "storage:private"]) {
    assert.equal(isReservedCapability(name), false, name);
  }
});

test("a Manifest keeps a well-formed local_access and refuses a malformed one", () => {
  const manifest = {
    schema_version: 1, host_api_version: 1, plugin_id: "com.example.notes", version: "1.0.0", name: "Notes", kind: "integration",
    publisher: { publisher_id: "local-developer", signature: "local-development-identity" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], permissions: [],
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  };
  const local_access = { files: true, reason_text: { key: "notes.local-access.reason" } };
  assert.deepEqual(parsePluginManifest({ ...manifest, local_access }).local_access, local_access);
  for (const bad of [{ ...local_access, files: "yes" }, { files: true }, { ...local_access, shell: true }, "files"]) {
    assert.throws(() => parsePluginManifest({ ...manifest, local_access: bad }), /local_access/u);
  }
});

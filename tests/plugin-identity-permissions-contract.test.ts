// Batch 113-3A (specs/slimming-and-unified-permissions/contract-identity-design §2): the identity, permission-key and principal helpers
// every later step keys on, the caller the permission service judges "the person acting directly" from, and the C-03 credential list.
import assert from "node:assert/strict";
import test from "node:test";
import { isPluginUuid, pluginLibraryPath, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import {
  capability, isDirectHuman, isReservedCapability, permissionScopeKey, permissionSubjectOf, subjectKeyOf, type CallPrincipal, type PermissionCaller,
  type PermissionCheckRequest, type PermissionGrantInput, type PermissionSubject,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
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
  assert.equal(subjectKeyOf({ kind: "scheduled_task", taskId: "t1" }), "scheduled_task:t1");
  assert.equal(subjectKeyOf({ kind: "workflow", workflowId: "w1" }), "workflow:w1");
  assert.equal(subjectKeyOf({ kind: "mcp", serverId: "github" }), "mcp:github");
  assert.equal(subjectKeyOf({ kind: "mcp_client", clientId: "c1" }), "mcp_client:c1");
  assert.equal(subjectKeyOf({ kind: "browser", origin: "https://example.com" }), "browser:https://example.com");
  assert.equal(subjectKeyOf({ kind: "desktop_app", bundleId: "com.apple.Notes" }), "desktop_app:com.apple.Notes");
  assert.equal(subjectKeyOf({ kind: "system" }), "system:unbound");
});

test("C-11 no principal's subject falls on a key every task, workflow or subagent would share", () => {
  const plugin = mintPluginUuid();
  const principals: readonly CallPrincipal[] = [
    { kind: "human", entry: "desktop" }, { kind: "assistant" }, { kind: "scheduled_task", task_id: "t" }, { kind: "workflow", workflow_id: "w" },
    { kind: "plugin", plugin_uuid: plugin }, { kind: "mcp_client", client_id: "c" }, { kind: "system" },
  ];
  for (const principal of principals) {
    const key = subjectKeyOf(permissionSubjectOf(principal));
    assert.ok(!["scheduled_task", "workflow", "subagent"].includes(key), `${principal.kind} → ${key}`);
  }
  // @ts-expect-error A subagent checks as whoever started it; it is no principal of its own.
  const subagentPrincipal: CallPrincipal = { kind: "subagent", parent_run_id: "r" };
  // @ts-expect-error Nor is it a permission subject.
  const subagentSubject: PermissionSubject = { kind: "subagent" };
  // @ts-expect-error A scheduled task always names itself.
  const sharedTask: PermissionSubject = { kind: "scheduled_task" };
  // @ts-expect-error So does a workflow.
  const sharedWorkflow: PermissionSubject = { kind: "workflow" };
  assert.ok([subagentPrincipal, subagentSubject, sharedTask, sharedWorkflow].length === 4);
});

test("C-05 only a person's own call is direct: not one a plugin handed in, not one a scene runs, and no other principal", () => {
  const plugin = mintPluginUuid();
  const human = { kind: "human", entry: "workbench" } as const;
  const principals: readonly CallPrincipal[] = [
    { kind: "assistant" }, { kind: "scheduled_task", task_id: "t" },
    { kind: "workflow", workflow_id: "w" }, { kind: "plugin", plugin_uuid: plugin }, { kind: "mcp_client", client_id: "c" }, { kind: "system" },
  ];
  assert.equal(isDirectHuman({ principal: human }), true);
  assert.equal(isDirectHuman({ principal: human, call_id: "call-1" }), true);
  assert.equal(isDirectHuman({ principal: human, delegated_by: "notes" }), false, "handed in by a plugin");
  assert.equal(isDirectHuman({ principal: human, scene_binding: { scene_id: "s", binding_id: "b" } }), false, "run by a scene");
  for (const principal of principals) assert.equal(isDirectHuman({ principal }), false, principal.kind);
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
    plugin_uuid: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", version: "1.0.0", name: "Notes", kind: "integration",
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

test("a check carries the signed caller, and a once grant names the call it lets through", () => {
  const caller: PermissionCaller = { principal: { kind: "assistant" }, call_id: "call-1" };
  const request: PermissionCheckRequest = { scope: { kind: "home" }, subject: { kind: "assistant" }, capability: capability.localFiles, effect: "read", caller };
  // @ts-expect-error The caller is required: no check is judged without the signed context.
  const unsigned: PermissionCheckRequest = { scope: { kind: "home" }, subject: { kind: "assistant" }, capability: capability.localFiles, effect: "read" };
  // @ts-expect-error The person's click is `isDirectHuman(caller)`, never a metadata flag.
  const flagged: PermissionCheckRequest = { ...request, metadata: { isDirectHumanUi: true } };
  const base = { scope: { kind: "home" }, subjectKey: "assistant", capability: capability.localFiles, origin: "explicit_grant" } as const;
  const once: PermissionGrantInput = { ...base, lifespan: "once", call_id: "call-1" };
  const lasting: PermissionGrantInput = { ...base, lifespan: "permanent" };
  const lastingByDefault: PermissionGrantInput = { ...base };
  // @ts-expect-error "Only this time" without the call it is for does not compile.
  const onceWithoutCall: PermissionGrantInput = { ...base, lifespan: "once" };
  // @ts-expect-error A lasting grant is not bound to one call.
  const lastingWithCall: PermissionGrantInput = { ...base, call_id: "call-1" };
  assert.equal([request, unsigned, flagged, once, lasting, lastingByDefault, onceWithoutCall, lastingWithCall].length, 8);
});

test("C-03 T-04 the credential list: 7 exact names, 4 SSH key prefixes and 4 endings, in any segment and any case, with ~ expanded", () => {
  const home = "/Users/someone";
  for (const path of [
    "~/.ssh/config", "proj/.ssh/known_hosts", "~/.aws/credentials",
    "id_rsa", "/keys/ID_ED25519", "id_ecdsa", "id_dsa", "id_rsa_work", "deploy/id_rsa_ci", "id_ed25519_github",
    ".npmrc", "/repo/.netrc", ".git-credentials", ".pypirc", ".pgpass",
    ".env", "app/.env.production", "deploy/prod.env", "config.env/settings.json",
    "key.pem", "publisher-key.pem", "republish-signing.pem", "pub-signing-key.pem", "client.P12", "a.pfx",
    "C:\\Users\\a\\.ssh\\id_rsa", "/Users/someone/./.ssh//id_ed25519",
  ]) assert.equal(isCredentialPath(path, { home }), true, path);
});

test("C-03 T-04 templates, public keys, public certificates and look-alike names are not credentials", () => {
  const home = "/Users/someone";
  for (const path of [
    ".env.example", ".env.sample", "app/.env.template",
    "~/.ssh-notes.md", "id_rsa.pub", "id_ed25519_github.pub",
    "cert.pem", "ca.pem", "chain.pem", "fullchain.pem", "server-pub.pem", "pub.pem", "key.public.pem",
    "environment.ts", "src/env/config.ts", "docs/ssh.md", "~",
  ]) assert.equal(isCredentialPath(path, { home }), false, path);
});

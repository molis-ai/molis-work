// Batch 113-3A (specs/slimming-and-unified-permissions/contract-identity-design §2): the identity, permission-key and principal helpers
// every later step keys on, the caller the permission service judges "the person acting directly" from, and the C-03 credential list.
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { isPluginUuid, pluginLibraryPath, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import {
  capability, isDirectHuman, isReservedCapability, permissionScopeKey, permissionSubjectOf, subjectKeyOf, type CallPrincipal, type PermissionCaller,
  type PermissionCheckRequest, type PermissionGrantInput, type PermissionSubject, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { CREDENTIAL_PATH_NAMES, isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { mintAssetUuid, mintPluginUuid, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";

// The vendored SDK resolves from the one package that depends on it.
const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { HARD_SENSITIVE, hitsHardSensitive } = await import(requireSdk.resolve("@prologue/sdk")) as {
  HARD_SENSITIVE: readonly string[]; hitsHardSensitive(path: string): boolean;
};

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
  const at = { project_id: "p1" } as const;
  assert.equal(isDirectHuman({ principal: human, ...at }), true);
  assert.equal(isDirectHuman({ principal: human, ...at, call_id: "call-1" }), true);
  assert.equal(isDirectHuman({ principal: human, project_id: "personal" }), true, "the personal space is a space like any other here");
  assert.equal(isDirectHuman({ principal: human, ...at, delegated_by: "notes" }), false, "handed in by a plugin");
  assert.equal(isDirectHuman({ principal: human, ...at, judgment_use: { use_id: "s" } }), false, "run by a scene");
  for (const principal of principals) assert.equal(isDirectHuman({ principal, ...at }), false, principal.kind);
  assert.deepEqual(permissionSubjectOf({ kind: "human", entry: "cli" }), { kind: "human" });
  assert.equal(subjectKeyOf(permissionSubjectOf({ kind: "plugin", plugin_uuid: plugin })), `plugin:${plugin}`);
  assert.equal(subjectKeyOf(permissionSubjectOf({ kind: "workflow", workflow_id: "w" })), "workflow:w");
});

test("platform capabilities fall under the reserved prefixes; permissions plugins already declare do not", () => {
  for (const name of [capability.dirWrite("d1"), capability.workspaceAuto, capability.mcpTool("github", "create_issue"), capability.spaceUse("all"),
    capability.assetEdit("skill", "s1"), capability.localNetwork, capability.operateSurface, "sessions:read", "sessions:manage", "sessions:control", "sessions:history:all"]) {
    assert.ok(isReservedCapability(name), name);
  }
  for (const name of ["workspace:read", "surface:browser", "vcs:run", "review:git-worktree", "actions:invoke", "storage:private", "sessions:history"]) {
    assert.equal(isReservedCapability(name), false, name);
  }
});

test("a Manifest keeps a well-formed local_access and refuses a malformed one", () => {
  const manifest = {
    plugin_uuid: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", name: "Notes",
    publisher: { publisher_id: "local-developer" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], permissions: [],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  };
  const local_access = { files: true, reason_text: { key: "notes.local-access.reason" } };
  assert.deepEqual(parsePluginManifest({ ...manifest, local_access }).local_access, local_access);
  for (const bad of [{ ...local_access, files: "yes" }, { files: true }, { ...local_access, shell: true }, "files"]) {
    assert.throws(() => parsePluginManifest({ ...manifest, local_access: bad }), declarationRefusal(/local_access/u, "plugin.manifest_invalid"));
  }
});

test("a check carries the signed caller, and a once grant names the call it lets through", () => {
  const caller: PermissionCaller = { principal: { kind: "assistant" }, project_id: "p1", call_id: "call-1" };
  const homeWide: PermissionCaller = { principal: { kind: "assistant" }, project_id: null };
  // @ts-expect-error C-11 The caller's space is part of the signed caller: no caller is judged without it.
  const nowhere: PermissionCaller = { principal: { kind: "assistant" } };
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
  assert.equal([request, unsigned, flagged, once, lasting, lastingByDefault, onceWithoutCall, lastingWithCall, homeWide, nowhere].length, 10);
});

type PermissionWriter = "recordGrant" | "recordActionGrant" | "copyGrantsFrom" | "setDirectoryAccess" | "setProjectTrustTier" | "patchToggle" | "revoke";
type WriterCaller<K extends PermissionWriter> = Parameters<NonNullable<UnifiedPermissionService[K]>>[0];
type IsCaller<T> = [T] extends [PermissionCaller] ? ([PermissionCaller] extends [T] ? true : false) : false;

test("C-05 every permission write takes the signed caller first, so the person's decisions arrive only with their own signed context", () => {
  const writersTakeCaller: { readonly [K in PermissionWriter]: IsCaller<WriterCaller<K>> } = {
    recordGrant: true, recordActionGrant: true, copyGrantsFrom: true, setDirectoryAccess: true, setProjectTrustTier: true, patchToggle: true, revoke: true,
  };
  assert.equal(Object.values(writersTakeCaller).every(Boolean), true);
  const unsignedWrites = (service: UnifiedPermissionService) => {
    // @ts-expect-error A revocation without the caller does not compile.
    void service.revoke("grant-1");
    // @ts-expect-error Nor does setting a folder read-write.
    void service.setDirectoryAccess("partition-1", "dir-1", "read-write");
    // @ts-expect-error Nor does a grant.
    void service.recordGrant({ scope: { kind: "home" }, subjectKey: "assistant", capability: capability.localFiles, origin: "explicit_grant" });
  };
  assert.equal(typeof unsignedWrites, "function");
});

test("C-03 T-04 the Work credential list preserves every SDK hard-sensitive denial", () => {
  // The vendored SDK's own export, never a copy: an entry it adds fails here until Work's list, its Rust mirror and the fixture have it.
  assert.deepEqual([...CREDENTIAL_PATH_NAMES].sort(), [...HARD_SENSITIVE, ".key"].sort());
  // Whatever the SDK refuses, Work refuses: each entry alone, as a folder, in any case, with either separator, and beside look-alikes.
  let refused = 0;
  for (const entry of HARD_SENSITIVE) {
    for (const name of [entry, `key${entry}`, `${entry}.local`, `${entry}.pub`, `${entry}.example`, `${entry}-notes.md`]) {
      for (const path of [name, `project/${name}/inner.txt`, `/Users/someone/${name}`, `./${name}`, `  ${name}  `, name.toUpperCase(),
        name.replace("/", "//"), name.replace("/", "/./"), `C:\\Users\\a\\${name.replaceAll("/", "\\")}`]) {
        if (!hitsHardSensitive(path)) continue;
        refused += 1;
        assert.equal(isCredentialPath(path), true, path);
      }
    }
    const name = entry === ".pem" || entry === ".p12" || entry === ".pfx" ? `key${entry}` : entry;
    assert.equal(hitsHardSensitive(name) && isCredentialPath(name), true, name);
    assert.equal(isCredentialPath(`project/${name}/inner.txt`), true, `${name} as a folder`);
  }
  assert.ok(refused >= HARD_SENSITIVE.length * 9, "the SDK's own judgment is exercised for every entry");
});

test("C-03 T-04 the credential list: any segment, any case, either separator; `.env` files and endings", () => {
  for (const path of [
    "/Users/someone/.ssh/config", "proj/.ssh/known_hosts", "/Users/someone/.aws/credentials",
    "/keys/ID_ED25519", ".NPMRC", "/repo/.netrc",
    "app/.env.production", "deploy/prod.env", "config.env/settings.json",
    "client.P12", "a.pfx", "private.pem",
    "C:\\Users\\a\\.ssh\\id_rsa", "./.ssh//id_ed25519", "  .env  ",
  ]) assert.equal(isCredentialPath(path), true, path);
});

test("C-03 T-04 templates, public keys, public certificates and look-alike names are not credentials", () => {
  for (const path of [
    ".env.example", ".env.sample", "app/.env.template",
    ".ssh-notes.md", "id_rsa.pub", "id_rsa_notes.md", "id_dsa_docs/readme.md",
    "cert.pem", "ca.pem", "chain.pem", "fullchain.pem", "server-pub.pem",
    "environment.ts", "src/env/config.ts", "docs/ssh.md", "src/credentials/form.ts", "",
  ]) assert.equal(isCredentialPath(path), false, path);
});

test("C-03 P1-19 shared credential-paths.json fixture stays aligned between TS isCredentialPath and Rust sensitive_path", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/credential-paths.json", import.meta.url), "utf8")) as {
    credential_path_names: string[];
    sensitive: string[];
    allowed: string[];
  };
  assert.deepEqual([...CREDENTIAL_PATH_NAMES], fixture.credential_path_names);
  for (const path of fixture.sensitive) assert.equal(isCredentialPath(path), true, `shared fixture sensitive: ${path}`);
  for (const path of fixture.allowed) assert.equal(isCredentialPath(path), false, `shared fixture allowed: ${path}`);
  for (const path of [...fixture.sensitive, ...fixture.allowed]) {
    if (hitsHardSensitive(path)) assert.equal(isCredentialPath(path), true, `the SDK refuses it, so Work does: ${path}`);
  }
});

// S-person-settings-private (specs/unified-partition-plugins §11, UPP-15, batch 106): settings that follow the person stay with the person on
// this machine and the plugin's own background; only a preference may follow them to their other devices, and never a secret, a connection
// or a path on this machine.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPersonSettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { personalConfigRegistrations, personSettingsInstallations } from "@molis-ai/molis-work-app-local-host/testing";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { ownerFilesProbe } from "./fixtures/plugin-owner-files.js";
import { partitionDeclarationProblems, type PartitionDeclarationFields } from "@molis-ai/molis-work-plugin-sdk";
import { assertPersonSettingsCaller, openPersonSettings, personSettingsConfigReplica } from "@molis-ai/molis-work-app-local-host/testing";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
const INSTALL = "images-install", PLUGIN = "9be7b865-e8f0-45b5-9a69-56d79237ad94";
const owner = { install_id: INSTALL, plugin_id: PLUGIN };
const declarations: PluginPersonSettingsDeclaration = { keys: [
  { key: "default_service", kind: "preference", portable: true },
  { key: "last_folder", kind: "local_path" },
  { key: "api_key", kind: "secret_ref" },
  { key: "connection", kind: "connection_ref" },
] };

async function withSettings(run: (settings: ReturnType<typeof openPersonSettings>, home: string) => void | Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "molis-work-person-settings-"));
  const settings = openPersonSettings(home);
  try { await run(settings, home); } finally { settings.close(); await rm(home, { recursive: true, force: true }); }
}

const caller = (fields: Partial<ActionCallContext>) => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null, ...fields }) as ActionCallContext;
const person = caller({});
const forbidden = { code: "actions.forbidden" };

test("UPP-15 S-person-settings-private only the person on this machine and the plugin's own background reach its person settings", async () => {
  const hostPlugin = { plugin_id: PLUGIN, install_id: INSTALL, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null };
  assert.doesNotThrow(() => assertPersonSettingsCaller(person, INSTALL), "the person on this machine");
  assert.doesNotThrow(() => assertPersonSettingsCaller(caller({ audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: INSTALL }), INSTALL), "its own background (plugin principal)");
  assert.doesNotThrow(() => assertPersonSettingsCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: INSTALL, permissions: [], project_id: null } as ActionCallContext, INSTALL),
    "its own activation job (plugin principal, no host_plugin)");
  const denied: ReadonlyArray<readonly [string, Partial<ActionCallContext>]> = [
    ["a project Agent", { actor_id: "agent:runtime-1", audience: "agent", principal: { kind: "assistant" }, project_id: "project-a" }],
    ["the personal assistant", { audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:work-1" }],
    ["an MCP client", { audience: "mcp", principal: { kind: "mcp_client", client_id: "test-client" } }],
    ["a workflow", { audience: "workflow", principal: { kind: "workflow", workflow_id: "test-workflow" } }],
    ["another plugin", { audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: "other-install" }],
    ["another member (non-local person)", { actor_id: "member:teammate-1" }],
    ["another member's plugin background", { actor_id: "member:teammate-1", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: INSTALL }],
    ["a person call carrying calling_plugin_uuid", { calling_plugin_uuid: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" }],
    ["a plugin dependency action call (host_plugin)", { audience: "plugin", principal: { kind: "plugin", plugin_uuid: hostPlugin.plugin_id }, host_plugin: hostPlugin as never, plugin_install_id: INSTALL }],
    ["a plugin call carrying human principal", { audience: "plugin", principal: { kind: "human", entry: "workbench" }, plugin_install_id: INSTALL }],
    ["a plugin call carrying calling_plugin_uuid", { audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, calling_plugin_uuid: PLUGIN, plugin_install_id: INSTALL }],
    ["the person's call handed on by a plugin", { delegated_by: "other-install" }],
    ["a person call from a scene binding", { judgment_use: { use_id: "s1" } } as Partial<ActionCallContext>],
    ["a person call with calling_install_id", { calling_install_id: "other-install" }],
    ["its own background handed another plugin's call", { audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: INSTALL, delegated_by: "other-install" }],
    ["a runtime under the person's name", { principal: { kind: "assistant" } }],
  ];
  for (const [label, fields] of denied) assert.throws(() => assertPersonSettingsCaller(caller(fields), INSTALL), forbidden, label);
  await withSettings(settings => {
    settings.set(person, owner, declarations, "default_service", { provider: "fal" });
    for (const [label, fields] of denied) {
      const ctx = caller(fields);
      assert.throws(() => settings.get(ctx, INSTALL, declarations, "default_service"), forbidden, `get: ${label}`);
      assert.throws(() => settings.list(ctx, INSTALL), forbidden, `list: ${label}`);
      assert.throws(() => settings.set(ctx, owner, declarations, "default_service", { provider: "x" }), forbidden, `set: ${label}`);
      assert.throws(() => settings.remove(ctx, INSTALL, declarations, "default_service"), forbidden, `remove: ${label}`);
    }
    const ownBg = caller({ audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: INSTALL });
    assert.deepEqual(settings.get(ownBg, INSTALL, declarations, "default_service")?.value, { provider: "fal" });
  });
});

test("UPP-15 S-person-settings-private the SDK refuses a secret, a connection or a path marked portable; the table refuses it too", async () => {
  // Read the way a Manifest file is read, so a key marked portable against the contract reaches the checks.
  const manifest = (keys: readonly object[]): PartitionDeclarationFields => JSON.parse(JSON.stringify({ plugin_uuid: PLUGIN, person_settings: { keys } }));
  assert.deepEqual(partitionDeclarationProblems(manifest(declarations.keys)), []);
  for (const kind of ["secret_ref", "connection_ref", "local_path"]) {
    const problems = partitionDeclarationProblems(manifest([{ key: "x", kind, portable: true }]));
    assert.equal(problems.length, 1, kind);
    assert.match(problems[0]!, /cannot be marked portable/u, kind);
  }
  await withSettings(settings => {
    const forged = JSON.parse(JSON.stringify({ keys: [{ key: "api_key", kind: "secret_ref", portable: true }] })) as PluginPersonSettingsDeclaration;
    assert.throws(() => settings.set(person, owner, forged, "api_key", "secret-value"), { code: "actions.input_invalid" }, "store refuses non-preference portable before SQLite");
    assert.throws(() => settings.db.prepare("INSERT INTO person_settings VALUES (?, ?, 'k', 'secret_ref', 1, '\"x\"', 1, ?)").run("i", "p", new Date().toISOString()),
      /CHECK constraint failed/u, "a portable secret cannot be stored");
  });
});

test("UPP-15 person settings are kept per installation and key, incrementing revision without single-user CAS refusal", async () => withSettings(settings => {
  assert.equal(settings.get(person, INSTALL, declarations, "default_service"), null);
  const first = settings.set(person, owner, declarations, "default_service", { provider: "fal" });
  assert.equal(first.revision, 1);
  assert.equal(first.portable, true);
  assert.equal(settings.set(person, owner, declarations, "default_service", { provider: "newer" }).revision, 2);
  assert.equal(settings.set(person, owner, declarations, "default_service", { provider: "other" }).revision, 3);
  assert.throws(() => settings.set(person, owner, declarations, "undeclared", 1), { code: "actions.input_invalid" }, "only a declared key");
  assert.throws(() => settings.set(person, owner, declarations, "default_service", { folder: "/Users/someone/Pictures" }), { code: "actions.input_invalid" },
    "a portable value that names a path on this machine is refused before it is kept");
  settings.set(person, owner, declarations, "last_folder", "/Users/someone/Pictures");
  assert.equal(settings.list(person, INSTALL).length, 2);
  assert.equal(settings.remove(person, INSTALL, declarations, "last_folder"), true);
  assert.equal(settings.list(person, INSTALL).length, 1);
  assert.equal(settings.clearInstall(INSTALL), 1, "an uninstall that takes its data takes its settings");
}));

test("UPP-15 S-person-settings-private two installations of one plugin id keep separate settings and sync isolates by install_id", async () => withSettings(settings => {
  const installA = "images-install-a", installB = "images-install-b";
  settings.set(person, { install_id: installA, plugin_id: PLUGIN }, declarations, "default_service", { provider: "alpha" });
  settings.set(person, { install_id: installB, plugin_id: PLUGIN }, declarations, "default_service", { provider: "beta" });
  assert.deepEqual(settings.get(person, installA, declarations, "default_service")?.value, { provider: "alpha" });
  assert.deepEqual(settings.get(person, installB, declarations, "default_service")?.value, { provider: "beta" });

  // Replica bound to installB reads only installB's row and deletes only installB's row.
  const replicaB = personSettingsConfigReplica(settings.db, "space-1", () => {}, pluginId => pluginId === PLUGIN ? { install_id: installB, declarations } : null);
  const outgoing = replicaB.next();
  assert.ok(outgoing?.value);
  assert.deepEqual((outgoing.value as { data: { value: unknown } }).data.value, { provider: "beta" }, "uploads installB's value, never installA's");
  replicaB.acknowledge(outgoing.key, outgoing.operationId, 1);
  replicaB.receive({ ...outgoing, value: null, base: 1, revision: 2, operationId: "remote-delete" });
  assert.equal(settings.get(person, installB, declarations, "default_service"), null, "installB's setting removed by remote delete");
  assert.deepEqual(settings.get(person, installA, declarations, "default_service")?.value, { provider: "alpha" }, "installA's setting untouched");

  // personSettingsInstallations ignores uninstalled entries and refuses ambiguous multi-publisher installations.
  const manifest = { plugin_uuid: PLUGIN, person_settings: declarations };
  assert.equal(personSettingsInstallations(() => [{ install_id: installA, state: "uninstalled", manifest }])(PLUGIN), null);
  assert.equal(personSettingsInstallations(() => [{ install_id: installA, state: "enabled", manifest }, { install_id: installB, state: "enabled", manifest }])(PLUGIN), null);
  assert.equal(personSettingsInstallations(() => [{ install_id: installA, state: "uninstalled", manifest }, { install_id: installB, state: "enabled", manifest }])(PLUGIN)?.install_id, installB);
}));

test("UPP-15 S-person-settings-private sync carries only the portable preferences of a plugin installed here, never a path, a secret or another plugin's key", async () => withSettings(settings => {
  settings.set(person, owner, declarations, "default_service", { provider: "fal" });
  settings.set(person, owner, declarations, "last_folder", "/Users/someone/Pictures");
  settings.set(person, owner, declarations, "api_key", { ref: "secret:images/key" });
  const installed = (pluginId: string) => pluginId === PLUGIN ? { install_id: INSTALL, declarations } : null;
  const changed = settings.db.prepare("SELECT DISTINCT key FROM person_settings_replica_changes ORDER BY key").all().map(row => String(row.key));
  assert.deepEqual(changed, [`${PLUGIN}/default_service`], "only the portable key is journaled, keyed by plugin (another device has its own install id)");
  const replica = personSettingsConfigReplica(settings.db, "space-1", () => {}, installed);
  const outgoing = JSON.stringify(replica.next());
  assert.match(outgoing, /default_service/u);
  assert.doesNotMatch(outgoing, /Pictures|secret:|api_key/u, "nothing of this machine or a secret goes out");
  for (const key of [`${PLUGIN}/api_key`, `${PLUGIN}/last_folder`, `${PLUGIN}/connection`, `${PLUGIN}/undeclared`, "aed2ddeb-fdbd-4bfb-8709-e1dc16ad96ab/default_service"]) {
    assert.throws(() => replica.authorizeKey!(key), forbidden, `an incoming ${key} is refused`);
  }
  assert.doesNotThrow(() => replica.authorizeKey!(`${PLUGIN}/default_service`));
}));

test("UPP-15 SLIM-08 SLIM-20-L1-resource S-person-settings-private large preferences round-trip; paths and credentials are refused without writes and unknown fields are ignored", async () => withSettings(settings => {
  const local = { provider: "a".repeat(64 * 1024) };
  settings.set(person, owner, declarations, "default_service", local);
  assert.deepEqual(settings.get(person, INSTALL, declarations, "default_service")?.value, local);
  const installed = (pluginId: string) => pluginId === PLUGIN ? { install_id: INSTALL, declarations } : null;
  const replica = personSettingsConfigReplica(settings.db, "space-1", () => {}, installed);
  const mutation = replica.next();
  assert.ok(mutation?.value);
  assert.deepEqual((mutation.value as { data: { value: unknown } }).data.value, local);
  const before = JSON.stringify(settings.list(person, INSTALL));
  const cases: Array<[string, (value: Record<string, unknown>) => void]> = [
    ["a secret after a long preference", value => { (value.data as { value: unknown }).value = { provider: "x".repeat(1024 * 1024), api_key: "hidden" }; }],
    ["a path on this machine", value => { (value.data as { value: unknown }).value = { provider: "/private/tmp/only-on-source" }; }],
    ["a value that looks like a credential", value => { (value.data as { value: unknown }).value = { provider: ["token", "dummy-payload-value"].join("=") }; }],
  ];
  for (const [index, [label, change]] of cases.entries()) {
    const value = structuredClone(mutation.value) as Record<string, unknown>;
    change(value);
    assert.throws(() => replica.receive({ ...mutation, value, revision: index + 2, operationId: `invalid-${index}` }), { code: "actions.input_invalid" }, label);
    assert.equal(JSON.stringify(settings.list(person, INSTALL)), before, `${label}: nothing kept`);
    assert.equal(replica.counts().conflicts, 0, `${label}: not even held as a conflict`);
  }
  // The same event with a plain preference is taken: the refusals above are about the value, not the event. A field this
  // version does not know is ignored (D-03), not a reason to refuse.
  const plain = structuredClone(mutation.value) as Record<string, unknown>;
  const remote = { provider: "b".repeat(1024 * 1024) };
  plain.foreign = "unrecognized";
  (plain.data as { value: unknown }).value = remote;
  replica.receive({ ...mutation, value: plain, revision: cases.length + 2, operationId: "plain" });
  assert.equal(replica.counts().conflicts, 1, "a plain preference meeting this device's unsent change is held as a conflict to choose");
  replica.resolve(replica.conflicts()[0]!.key, "remote");
  assert.deepEqual(settings.get(person, INSTALL, declarations, "default_service")?.value, remote);
  assert.doesNotMatch(JSON.stringify(settings.list(person, INSTALL)), /foreign|unrecognized/u, "the unknown field is not kept");
}));

test("F-horiz-runtime-36 sync apply upgrades an existing non-portable row to portable preference so read and remote delete work", async () => withSettings(async settingsA => {
  await withSettings(settingsB => {
    const legacyDecl: PluginPersonSettingsDeclaration = { keys: [{ key: "mode", kind: "local_path" }] };
    const portableDecl: PluginPersonSettingsDeclaration = { keys: [{ key: "mode", kind: "preference", portable: true }] };
    settingsA.set(person, owner, legacyDecl, "mode", "/old/local/path");
    assert.equal(settingsA.get(person, INSTALL, legacyDecl, "mode")?.portable, false);

    settingsB.set(person, owner, portableDecl, "mode", { theme: "warm" });
    const replicaB = personSettingsConfigReplica(settingsB.db, "space-1", () => {}, pluginId => pluginId === PLUGIN ? { install_id: INSTALL, declarations: portableDecl } : null);
    const outgoing = replicaB.next();
    assert.ok(outgoing?.value);

    const replicaA = personSettingsConfigReplica(settingsA.db, "space-1", () => {}, pluginId => pluginId === PLUGIN ? { install_id: INSTALL, declarations: portableDecl } : null);
    replicaA.receive({ ...outgoing, base: 0, revision: 1, operationId: "remote-upgrade" });
    const upgraded = settingsA.get(person, INSTALL, portableDecl, "mode");
    assert.equal(upgraded?.kind, "preference");
    assert.equal(upgraded?.portable, true);
    assert.deepEqual(upgraded?.value, { theme: "warm" });

    // Because portable is now 1, remote delete removes the row cleanly instead of leaving a ghost row.
    replicaA.receive({ ...outgoing, value: null, base: 1, revision: 2, operationId: "remote-delete" });
    assert.equal(settingsA.get(person, INSTALL, portableDecl, "mode"), null);
  });
}));

test("PersonSettings set succeeds without expected_revision and with stale expected_revision", async t => {
  const dir = await mkdtemp(join(tmpdir(), "person-settings-local-cas-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const personSettings = openPersonSettings(dir);
  t.after(() => personSettings.close());
  const psCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null,
  };
  const psDecl: PluginPersonSettingsDeclaration = { keys: [{ key: "theme", kind: "preference", portable: true }] };
  const psOwner = { install_id: "inst-1", plugin_id: "plugin-1" };
  assert.equal(personSettings.set(psCaller, psOwner, psDecl, "theme", "light").revision, 1);
  assert.equal(personSettings.set(psCaller, psOwner, psDecl, "theme", "dark").revision, 2);
});

test("PR-09 / P0-17: read-only, aborted, or revoked callers cannot write person settings", async t => {
  const dir = await mkdtemp(join(tmpdir(), "person-settings-pr09-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = openPersonSettings(dir);
  t.after(() => store.close());
  const baseCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null } as const;
  const aborted = new AbortController();
  aborted.abort();
  assert.throws(() => store.set({ ...baseCaller, query_only: true }, owner, declarations, "default_service", { provider: "ro" }), { code: "actions.forbidden" });
  assert.throws(() => store.setMany({ ...baseCaller, query_only: true }, owner, declarations, [{ key: "default_service", value: { provider: "ro" } }]), { code: "actions.forbidden" });
  assert.throws(() => store.remove({ ...baseCaller, query_only: true }, INSTALL, declarations, "default_service"), { code: "actions.forbidden" });
  assert.throws(() => store.set({ ...baseCaller, signal: aborted.signal }, owner, declarations, "default_service", { provider: "aborted" }), { code: "actions.cancelled" });
  assert.throws(() => store.set({ ...baseCaller, assert_authority_current: () => { throw new Error("REVOKED"); } }, owner, declarations, "default_service", { provider: "revoked" }), /REVOKED/);
  assert.equal(store.list(person, INSTALL).length, 0);
});

test("B2R-06 a setting that arrives by sync tells the plugin's running instance once it is stored, and one failing listener does not stop the others", async t => {
  const probe = ownerFilesProbe("settinglistener", "project"), definition = probe.withoutFiles(), heard: string[][] = [];
  const declaration: PluginPersonSettingsDeclaration = { keys: [{ key: "choice", kind: "preference", portable: true }] };
  probe.behavior.start = context => {
    const settings = context.services!.personSettings!;
    settings.onChange(async () => { throw new Error("listener failed"); });
    settings.onChange(() => { heard.push(settings.list().map(row => row.key)); });
  };
  // The Home belongs to the person's own space before it is opened, as one that syncs does.
  const home = await mkdtemp(join(tmpdir(), "setting-listener-"));
  const space = ensureStorageSpace(home, personalStorageSpace("https://auth.example.test", "molis-work", "setting-owner"));
  const { host, project } = await serveHomeRuntime(t, { homeDirectory: home, pluginFixtures: { project: [{ ...definition, manifest: { ...definition.manifest, person_settings: declaration } }] } });
  const { reference, project_id } = await project("Setting listener");
  await host.actionClient(reference).discover(probe.caller(project_id));
  const install = probe.contexts.at(-1); assert.ok(install, "the plugin runs in the project");
  const selections: ReturnType<typeof personalConfigRegistrations>[number]["selection"][] = [];
  const registration = personalConfigRegistrations({ home, spaceId: space.spaceId, actor: space.ownerUserId!, authorize() {},
    catalog: async () => { throw new Error("person settings do not read the project catalog"); },
    selected: () => ({ revision: 1, selections }), personSettings: () => ({ install_id: install.install_id, declarations: declaration }),
  }).find(row => row.selection.collection_id === "person_settings")!;
  selections.push(registration.selection);
  const event = { key: `${probe.id}/choice`, base: 0, revision: 1, operationId: "remote-setting-1", value: { space_id: space.spaceId, data: { value: { picked: "one" } } } };
  const store = openPersonSettings(home), told = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    store.db.exec("CREATE TRIGGER fail_settings_cursor BEFORE UPDATE OF cursor ON person_settings_replica_state BEGIN SELECT RAISE(ABORT,'rollback test'); END");
    assert.throws(() => registration.withReplica(replica => replica.receive(event)), /rollback test/u);
    await told();
    assert.deepEqual(heard, [], "nothing was stored, so nothing is told");
    store.db.exec("DROP TRIGGER fail_settings_cursor");
    registration.withReplica(replica => replica.receive(event));
    await told();
    assert.deepEqual(heard, [["choice"]]);
    assert.equal(registration.withReplica(replica => replica.cursor()), event.revision);
  } finally { store.close(); }
});

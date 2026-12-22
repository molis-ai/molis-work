import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { collectRetained, forgetHomeChoicesOf, homeAgentDefinitions, pluginImageNamespace, ProjectDeletionService } from "@molis-ai/molis-work-app-local-host";
import { mayUseInstallationSlot, pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { startService } from "./fixtures/integration-plugins.js";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";
import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";

// S-71 / SLIM-03 (Decision 70): installation slots (`plugin-installation:<uuid>`) and per-record bindings
// (`plugin-installation:<uuid>/project:<id>/record:<key>`) are lasting authorizations keyed by plugin UUID.
// Uninstall and reinstall of the same UUID never clear them; only explicit user unbind or project deletion
// (for that deleted project's `per_record` bindings) clears them.

const PROBE = "bindings", OTHER = "bindingsother";

/** A Home with a catalog of projects, the same plugin installed in as many of them as a test asks, and the accounts bound under it. */
async function world(t: TestContext, projectCount: number) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "installation-bindings-")));
  const projects = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => {
    const projects = [];
    for (let index = 0; index < projectCount; index += 1) projects.push(await catalog.createProject({ display_name: `项目 ${index}`, actor_id: "test-user" }));
    return projects;
  });
  const probe = ownerFilesProbe(PROBE, "project"), other = ownerFilesProbe(OTHER, "project");
  const opened = new Map<string, ReturnType<typeof ownerFilesProject>>();
  const closed = new Set<string>();
  const closeProject = async (projectId: string) => { if (closed.has(projectId)) return; closed.add(projectId); await opened.get(projectId)?.close(); };
  t.after(async () => {
    for (const projectId of opened.keys()) await closeProject(projectId);
    rmSync(home, { recursive: true, force: true });
  });
  await startService(home, "github");
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: randomUUID() }));
  const open = (index: number) => {
    const project = projects[index]!;
    const rig = opened.get(project.project_id) ?? ownerFilesProject(home, { file: project.database_path, projectId: project.project_id });
    opened.set(project.project_id, rig);
    return rig;
  };
  const install = async (index: number) => {
    const runtime = open(index).platform.runtime;
    const record = runtime.install({ definition: probe.withoutFiles(), deployment: "local", grants: probe.permissions }).install;
    await runtime.start(record.install_id);
    return record.install_id;
  };
  const uninstall = (index: number, installId: string, retain: boolean) => open(index).platform.runtime.uninstall(installId, { retain_private_data: retain });
  const bind = (pluginId: string, scope: string, slot: string) =>
    withConnectorConnections(home, store => store.bind({ scopeId: scope, pluginId, slotId: slot, serviceId: "github", connectionId: connection.connection_id }));
  const unbind = (pluginId: string, scope: string, slot: string) =>
    withConnectorConnections(home, store => store.unbind(scope, pluginId, slot));
  const bound = (pluginId: string, scope: string, slot: string) => withConnectorConnections(home, store => store.binding(scope, pluginId, slot)) !== null;
  const account = () => withConnectorConnections(home, store => store.get(connection.connection_id));
  /** The Runtime's records of the plugin in one project. */
  const records = (index: number) => open(index).platform.runtime.list().filter(record => record.plugin_id === probe.id);
  /** Installs the package to run in the sandbox, without starting it: its image slots are the Home's, per installation. */
  const sandboxed = (index: number) => open(index).platform.runtime.install({ definition: { ...probe.withoutFiles(), execution: "sandbox" }, deployment: "local", grants: probe.permissions }).install;
  return { home, projects, probe, sandboxed, other, install, uninstall, bind, unbind, bound, account, records, closeProject, connection };
}

test("S-71 SLIM-03 RAC-861 uninstall preserves the installation slot and record bindings under every project until explicitly unbound", { timeout: 120_000 }, async t => {
  const w = await world(t, 2), id = await w.install(0);
  assert.equal(await w.install(1), id, "the same plugin UUID is the Home's one installation in every project it runs in");
  const otherId = id + "0";
  const slot = pluginBindingScope({ install_id: id }), recordA = pluginBindingScope({ install_id: id, project_id: w.projects[0]!.project_id, record_key: "src-1" });
  const recordB = pluginBindingScope({ install_id: id, project_id: w.projects[1]!.project_id, record_key: "src-1" });
  const neighbour = [pluginBindingScope({ install_id: otherId }), pluginBindingScope({ install_id: otherId, project_id: w.projects[0]!.project_id, record_key: "src-1" })];
  const mine: Array<[string, string, string]> = [[w.probe.id, slot, "account"], [w.probe.id, recordA, "feed"], [w.probe.id, recordB, "feed"]];
  const theirs: Array<[string, string, string]> = [[w.probe.id, neighbour[0]!, "account"], [w.probe.id, neighbour[1]!, "feed"], [w.other.id, pluginBindingScope({ install_id: "plugin-install-other" }), "account"]];
  for (const [pluginId, scope, binding] of [...mine, ...theirs]) w.bind(pluginId, scope, binding);
  const state = () => [...mine, ...theirs].map(([pluginId, scope, binding]) => w.bound(pluginId, scope, binding));

  assert.deepEqual(await collectRetained(w.projects[0]!.project_id, id, async () => { await w.uninstall(0, id, false); }), []);
  assert.deepEqual(state(), [true, true, true, true, true, true], "uninstall never clears installation slot or per-record bindings");
  // Explicit user unbind clears only the unbound scopes; neighbours and account stay untouched.
  for (const [pluginId, scope, binding] of mine) w.unbind(pluginId, scope, binding);
  assert.deepEqual(state(), [false, false, false, true, true, true], "explicit unbind removes only this plugin's unbound scopes");
  assert.equal(w.account()?.connection_id, w.connection.connection_id, "the account itself stays");
});

test("S-71 SLIM-03 RAC-862 uninstall keeping private data and reinstall of the same UUID preserve the installation slot and record bindings", { timeout: 120_000 }, async t => {
  const w = await world(t, 2), id = await w.install(0);
  await w.install(1);
  const slot = pluginBindingScope({ install_id: id });
  const recordA = pluginBindingScope({ install_id: id, project_id: w.projects[0]!.project_id, record_key: "src-1" });
  w.bind(w.probe.id, slot, "account");
  w.bind(w.probe.id, recordA, "feed");

  await w.uninstall(0, id, true);
  assert.equal(w.bound(w.probe.id, slot, "account"), true, "retaining uninstall preserves the installation slot");
  assert.equal(w.bound(w.probe.id, recordA, "feed"), true, "retaining uninstall preserves the per-record binding");

  assert.equal(await w.install(0), id, "reinstalling the same UUID reuses the stable install_id");
  assert.equal(w.bound(w.probe.id, slot, "account"), true, "reinstalled same UUID retains the installation slot");
  assert.equal(w.bound(w.probe.id, recordA, "feed"), true, "reinstalled same UUID retains the per-record binding");
});

test("S-71 SLIM-03 RAC-864 deleting a project removes only that project's per_record bindings and preserves installation slots and other projects' bindings even after uninstall", { timeout: 120_000 }, async t => {
  const w = await world(t, 2), id = await w.install(0);
  await w.install(1);
  const slot = pluginBindingScope({ install_id: id });
  const uninstalledSlot = pluginBindingScope({ install_id: id + "0" });
  const record0 = pluginBindingScope({ install_id: id, project_id: w.projects[0]!.project_id, record_key: "src-1" });
  const record1 = pluginBindingScope({ install_id: id, project_id: w.projects[1]!.project_id, record_key: "src-1" });
  const uninstalledRecord1 = pluginBindingScope({ install_id: id + "0", project_id: w.projects[1]!.project_id, record_key: "src-1" });
  w.bind(w.probe.id, slot, "account");
  w.bind(w.probe.id, uninstalledSlot, "account");
  w.bind(w.probe.id, record0, "feed");
  w.bind(w.probe.id, record1, "feed");
  w.bind(w.probe.id, uninstalledRecord1, "feed");
  // Uninstall keeping data before deleting project 1: project deletion must clear project 1's per_record bindings,
  // while preserving project 0's per_record bindings and installation slots of both installed and uninstalled plugins.
  await w.uninstall(0, id, true);
  const service = new ProjectDeletionService(withMolisWorkProjectCatalog, { isPanelAlive: () => false, releaseProject: async () => {} });
  const remove = async (index: number) => {
    const project = w.projects[index]!;
    await w.closeProject(project.project_id);
    const result = await service.deleteProject(w.home, { project_id: project.project_id, actor_id: "test-user", delete_confirmed: true, idempotency_key: `delete-${project.project_id}` });
    assert.equal(result.deletion.cleanup_state, "complete");
  };
  await remove(1);
  assert.equal(w.bound(w.probe.id, record1, "feed"), false, "deleting project 1 removes its per_record binding");
  assert.equal(w.bound(w.probe.id, uninstalledRecord1, "feed"), false, "deleting project 1 removes uninstalled plugins' per_record bindings in project 1");
  assert.equal(w.bound(w.probe.id, record0, "feed"), true, "deleting project 1 leaves project 0's per_record binding intact");
  assert.equal(w.bound(w.probe.id, slot, "account"), true, "deleting project 1 preserves the uninstalled plugin's installation slot");
  assert.equal(w.bound(w.probe.id, uninstalledSlot, "account"), true, "deleting project 1 never sweeps another uninstalled plugin's installation slot");

  await remove(0);
  assert.equal(w.bound(w.probe.id, record0, "feed"), false, "deleting project 0 removes project 0's per_record binding");
  assert.equal(w.bound(w.probe.id, slot, "account"), true, "installation slot persists until explicitly unbound");
  w.unbind(w.probe.id, slot, "account");
  assert.equal(w.bound(w.probe.id, slot, "account"), false, "explicit unbind clears the installation slot");
  assert.equal(w.account()?.connection_id, w.connection.connection_id, "the account itself stays");
});

test("S-71 SLIM-03 RAC-866 reinstall of the same UUID succeeds without pre-cleanup gate and preserves existing installation and record bindings", { timeout: 120_000 }, async t => {
  const w = await world(t, 3), id = await w.install(0);
  const slot = pluginBindingScope({ install_id: id }), record = pluginBindingScope({ install_id: id, project_id: w.projects[2]!.project_id, record_key: "src-1" });
  w.bind(w.probe.id, slot, "account");
  w.bind(w.probe.id, record, "feed");
  const both = () => [w.bound(w.probe.id, slot, "account"), w.bound(w.probe.id, record, "feed")];

  // Uninstall keeping data, then reinstall in another project and again in the same project: no pre-cleanup gate blocks install or clears bindings.
  await w.uninstall(0, id, true);
  assert.deepEqual(both(), [true, true], "retaining uninstall keeps installation and per-record bindings");
  assert.equal(await w.install(1), id);
  assert.deepEqual(both(), [true, true], "reinstall in another project preserves existing bindings");

  await w.uninstall(1, id, false);
  assert.deepEqual(both(), [true, true], "non-retaining uninstall keeps installation and per-record bindings");
  assert.equal(await w.install(1), id);
  assert.deepEqual(both(), [true, true], "reinstall after non-retaining uninstall preserves existing bindings");

  assert.equal(await w.install(2), id);
  assert.deepEqual(both(), [true, true], "adding to another project preserves existing bindings");
  assert.equal(w.account()?.connection_id, w.connection.connection_id, "the account itself stays");
});


// SKC-05: batch 109-3, an installation is the Home's one row and its uninstall is Home-wide, so the installation's Skill choices go in every
// scope (the Home's own layer and every project's); another installation's choices stay, and a project library that cannot be read does not
// stop the uninstall from forgetting them (the choices live in the Home's own store, not in the project library).
test("SKC-05 an uninstall removes the installation's Skill settings in every scope, and only its own, even when a project library is unreadable", { timeout: 120_000 }, async t => {
  const w = await world(t, 2), id = await w.install(0), store = homeAgentDefinitions(w.home).skills;
  const here = w.projects[0]!, elsewhere = w.projects[1]!, neighbour = id + "0";
  for (const scope of ["home", here.project_id, elsewhere.project_id]) {
    store.set(scope, id, "review", "manual", LOCAL_PERSON_ACTOR_ID);
    store.set(scope, neighbour, "review", "manual", LOCAL_PERSON_ACTOR_ID);
  }
  const kept = ["home", here.project_id, elsewhere.project_id].map(scope => store.settings(scope).filter(row => row.install_id === neighbour));
  renameSync(elsewhere.database_path, elsewhere.database_path + ".away");
  try { await w.uninstall(0, id, true); } finally { renameSync(elsewhere.database_path + ".away", elsewhere.database_path); }
  for (const scope of ["home", here.project_id, elsewhere.project_id]) {
    assert.deepEqual(store.settings(scope).filter(row => row.install_id === id), [], `the uninstalled installation's choices are gone in ${scope}`);
  }
  assert.deepEqual(["home", here.project_id, elsewhere.project_id].map(scope => store.settings(scope).filter(row => row.install_id === neighbour)), kept,
    "an identity that only begins like it keeps its choices everywhere");
});

// S-71 (batch 108, specs/unified-partition-plugins §4.2 第 5 条): the installation slot is the person's own account, the same in every
// partition. Only the person on this machine, the personal assistant acting for them, a workflow they run and the plugin's own work use it;
// a project Agent, an MCP client, another plugin's call and a delegated call are refused before the account is read.
test("S-71 UPP-15 only the person, the personal assistant, the person's workflows and the plugin's own work use an installation slot", () => {
  const install_id = "3fd1edc6-18b4-45d3-ad89-a8c47be004b8@molis";
  const definition = { capability_id: "slots.use" } as ActionDefinition;
  const as = (caller: Partial<ActionExecutionContext>) => runInPluginAction({ install_id, installation_generation: "1",
    definition, caller: { project_id: "personal", permissions: [], ...caller } as ActionExecutionContext }, () => mayUseInstallationSlot(install_id));
  assert.equal(mayUseInstallationSlot(install_id), true, "the plugin's own work outside any call");
  assert.equal(as({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" } }), true, "the person");
  assert.equal(as({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:main" }), true, "the personal assistant");
  assert.equal(as({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "workflow", principal: { kind: "workflow", workflow_id: LOCAL_PERSON_ACTOR_ID } }), true, "the person's workflow");
  assert.equal(as({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: install_id }), true, "the plugin's own call");
  assert.equal(as({ actor_id: "agent:project-a", audience: "agent", principal: { kind: "assistant" } }), false, "a project Agent");
  assert.equal(as({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "mcp", principal: { kind: "mcp_client", client_id: LOCAL_PERSON_ACTOR_ID } }), false, "an MCP client");
  assert.equal(as({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb@molis" }), false, "another plugin's call");
  assert.equal(as({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, delegated_by: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" }), false, "a delegated call");
  assert.equal(as({ actor_id: "member:someone", audience: "user", principal: { kind: "human", entry: "workbench" } }), false, "another member");
});

test("S-71 B27-UN-02 the image slots bound for a package that an uninstall keeps because the Home could not be read are said to the person taking it off; none, nothing is said; read, they go; installed elsewhere, they stay unsaid", { timeout: 60_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "installation-image-slots-")));
  t.after(() => { rmSync(home, { recursive: true, force: true }); });
  await startService(home, "github");
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: randomUUID() }));
  const projectId = randomUUID(), scope = { home: { directory: home }, project_id: projectId };
  /** An installation with an image slot bound: what the uninstall of a package that keeps no data takes with the last place . */
  const chosen = () => {
    const id = randomUUID();
    withConnectorConnections(home, store => store.bind({ scopeId: "home", pluginId: pluginImageNamespace(id), slotId: "image", serviceId: "github", connectionId: connection.connection_id }));
    return id;
  };
  const kept = (id: string) => [withConnectorConnections(home, store => store.binding("home", pluginImageNamespace(id), "image")) !== null];
  const uninstall = (id: string, holders: Parameters<typeof forgetHomeChoicesOf>[2]) =>
    collectRetained(projectId, id, async () => { forgetHomeChoicesOf(scope, { install_id: id, plugin_id: id }, holders); });

  const unread = chosen();
  assert.deepEqual(await uninstall(unread, null), [{ kind: "image_slot", reason: "inventory_unavailable" }], "the Home could not be read: its image slots stay, and that is said");
  assert.deepEqual(kept(unread), [true]);
  assert.deepEqual(await uninstall(randomUUID(), null), [], "no image slot is bound: nothing is said");
  const read = chosen();
  assert.deepEqual(await uninstall(read, []), [], "installed nowhere, read: they go, and there is nothing to say");
  assert.deepEqual(kept(read), [false]);
  // Another place still has the installation installed (the answer read says so): they are that place's too, so they stay, and that is not said.
  const elsewhere = chosen(), at = "2026-12-02T00:00:00.000Z";
  const record: PluginInstanceRecord = { install_id: elsewhere, installation_generation: "generation-1", plugin_id: randomUUID(), 
    publisher_id: "example", manifest_digest: "digest", deployment: "local", selected_entrypoint: "main",
    grants: [], execution: "sandbox", state: "running", recovery_count: 0, last_error_code: null, installed_at: at, updated_at: at, uninstalled_at: null, retain_private_data: false };
  assert.deepEqual(await uninstall(elsewhere, [{ record, manifest: null, scope: { kind: "home" } }]), [], "still installed elsewhere: nothing is said");
  assert.deepEqual(kept(elsewhere), [true], "and it stays for the place that has it");
  // A check that cannot tell whether an image slot is bound counts as one: what stays is said, never left unsaid. The bindings' table is set aside
  // from another connection, so the Home's held one cannot read it.
  const unknown = randomUUID(), aside = (from: string, to: string) => {
    const db = new DatabaseSync(join(home, "home", "home.db"));
    try { db.exec(`ALTER TABLE ${from} RENAME TO ${to}`); } finally { db.close(); }
  };
  let unsure: unknown;
  const entries: HostLogEntry[] = [], stopLog = captureHostLog(entries);
  aside("connector_bindings", "connector_bindings_aside");
  try { unsure = await uninstall(unknown, null); } finally { stopLog(); aside("connector_bindings_aside", "connector_bindings"); }
  assert.deepEqual(unsure, [{ kind: "image_slot", reason: "inventory_unavailable" }]);
  assert.ok(entries.some(entry => entry.event === "image_slots_unreadable"), `the check that could not tell is logged: ${JSON.stringify(entries.map(entry => entry.event))}`);
});

// User 2026-12-02 chose that what an uninstall kept because the Home could not be read goes before the plugin is installed again. The Home has one
// row per installation (batch 109-3), so a reinstall anywhere is that row's: its cleanup (`keptDataDiscarded`) takes both, and one that cannot is
// refused rather than starting with them. An uninstall in one project is that row's too, so no other project still has it installed when they go.
test("S-60 S-91 B27-UN-02 the image slots an uninstall kept because the Home could not be read go before the package is installed again, anywhere; a reinstall that cannot take them is refused and leaves both; an uninstall is the Home's one row, so no project still has it when they go", { timeout: 240_000 }, async t => {
  const w = await world(t, 3), first = w.sandboxed(0), id = first.install_id, here = w.projects[0]!.project_id;
  assert.equal(first.execution, "sandbox");
  const namespace = pluginImageNamespace(first.plugin_id);
  const choose = () => { w.bind(namespace, "home", "image"); };
  const kept = () => [w.bound(namespace, "home", "image")];
  // Each running platform keeps its own connection, so the projects are opened before the Home's install table is made unreadable.
  w.records(1); w.records(2);
  const table = join(w.home, "home", "home.db");
  const unreadable = async <T>(run: () => Promise<T> | T): Promise<T> => {
    const db = new DatabaseSync(table);
    try { db.prepare("INSERT OR REPLACE INTO plugin_runtime_installs (install_id, record_json) VALUES (?, ?)").run("__corrupt__", "{not-json"); } finally { db.close(); }
    try { return await run(); } finally {
      const fix = new DatabaseSync(table);
      try { fix.prepare("DELETE FROM plugin_runtime_installs WHERE install_id = ?").run("__corrupt__"); } finally { fix.close(); }
    }
  };

  choose();
  assert.deepEqual(await collectRetained(here, id, async () => { await unreadable(() => w.uninstall(0, id, false)); }), [{ kind: "image_slot", reason: "inventory_unavailable" }],
    "the Home could not be read: its image slots stay, and the person taking it off is told");
  assert.deepEqual(kept(), [true]);

  // A reinstall whose cleanup cannot finish is refused: a BEFORE DELETE trigger on `connector_bindings` causes image-slot cleanup to fail.
  const triggerSql = "CREATE TRIGGER test_refuse_binding_delete BEFORE DELETE ON connector_bindings BEGIN SELECT RAISE(ABORT, 'cleanup_refused'); END;";
  const withTrigger = (sql: string) => { const db = new DatabaseSync(table); try { db.exec(sql); } finally { db.close(); } };
  withTrigger(triggerSql);
  try { assert.throws(() => w.sandboxed(1), { code: "plugin.executor_failed", text_key: "workbench.plugin-runtime.error.cleanup-failed" }, "the cleanup could not finish: the reinstall is refused"); }
  finally { withTrigger("DROP TRIGGER IF EXISTS test_refuse_binding_delete;"); }
  assert.deepEqual(kept(), [true], "the refused reinstall did not take it and left it for the retry");
  assert.deepEqual(w.records(1).map(row => row.state), ["uninstalled"], "the refused reinstall left the uninstalled row as it was");

  assert.equal(w.sandboxed(1).install_id, id, "installed again in another project: the Home's one row");
  assert.deepEqual(kept(), [false], "the new installation starts with no image slot of the old one's");

  // The premise: adding it to a second project is the same row, and an uninstall in either is that row's. When the image slots go, no project has it.
  assert.equal(w.sandboxed(2).install_id, id);
  choose();
  await w.uninstall(1, id, false);
  assert.deepEqual([w.records(1), w.records(2)].map(rows => rows.map(row => row.state)), [["uninstalled"], ["uninstalled"]], "the other project no longer has it either");
  assert.deepEqual(kept(), [false], "read: it went with the uninstall");
});

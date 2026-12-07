import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { captureHostLog, collectRetained, directoryForHome, forgetHomeChoicesOf, homeAgentDefinitions, mayUseInstallationSlot, pluginImageNamespace, ProjectDeletionService, withConnectorConnections, type HostLogEntry } from "@molis-ai/molis-work-app-local-host";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginBindingScope } from "@molis-ai/molis-work-app-local-host";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
// S-71 (docs/system/SECURITY-INVARIANTS.md; s57-connections-extension §4.2, BL-596): the accounts a plugin was bound to are the person's
// authorization for an installation. Batch 109-3: a plugin is installed once, in the Home's one install table, and runs in every project it
// is added to; its slots (`plugin-installation:<id>`) and its record bindings under every project go with that installation's uninstall,
// asked of `heldInstalls`, the one reading of that table: an uninstall that keeps only private data no longer counts, a table that cannot
// be read keeps the bindings, and a binding no installation holds goes when a project is deleted. A first install of an identity nobody
// has installed takes the bindings left over first (a table that still cannot be read refuses it).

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
  const bound = (pluginId: string, scope: string, slot: string) => withConnectorConnections(home, store => store.binding(scope, pluginId, slot)) !== null;
  const account = () => withConnectorConnections(home, store => store.get(connection.connection_id));
  /** Installs without starting: what the Runtime says of the install itself. */
  const attempt = (index: number) => open(index).platform.runtime.install({ definition: probe.withoutFiles(), deployment: "local", grants: probe.permissions });
  /** The Runtime's records of the plugin in one project: what a refused install left there. */
  const records = (index: number) => open(index).platform.runtime.list().filter(record => record.plugin_id === probe.id);
  /** Installs the package to run in the sandbox, without starting it: its image slots are the Home's, per installation. */
  const sandboxed = (index: number) => open(index).platform.runtime.install({ definition: { ...probe.withoutFiles(), execution: "sandbox" }, deployment: "local", grants: probe.permissions }).install;
  return { home, projects, probe, sandboxed, other, install, attempt, uninstall, bind, bound, account, records, closeProject, connection };
}

/**
 * A Home that still cannot be read refuses the install with the platform's code, and tells the person to mend the library: retrying is
 * refused the same way until it can be read (BL-596 review, #1311 comment 6408434114).
 */
const refusedUnreadable = (run: () => unknown, message?: string) => assert.throws(run, (error: { code?: string; message?: string }) => {
  assert.equal(error.code, "plugin.executor_failed");
  assert.match(error.message ?? "", /读不了.*修好/u);
  assert.doesNotMatch(error.message ?? "", /重试/u, "a retry is refused the same way: the message names what to mend instead");
  return true;
}, message);

test("S-71 RAC-861 the installation slot and its record bindings under every project go with the uninstall of the Home's one installation, never those of an identity that begins like it", { timeout: 120_000 }, async t => {
  const w = await world(t, 2), id = await w.install(0);
  assert.equal(await w.install(1), id, "the same plugin and publisher is the Home's one installation, in every project it runs in");
  const otherId = id + "0";
  const slot = pluginBindingScope({ install_id: id }), recordA = pluginBindingScope({ install_id: id, project_id: w.projects[0]!.project_id, record_key: "src-1" });
  const recordB = pluginBindingScope({ install_id: id, project_id: w.projects[1]!.project_id, record_key: "src-1" });
  // An identity that only begins like this one, and another plugin's slot, are not this installation's.
  const neighbour = [pluginBindingScope({ install_id: otherId }), pluginBindingScope({ install_id: otherId, project_id: w.projects[0]!.project_id, record_key: "src-1" })];
  const mine: Array<[string, string, string]> = [[w.probe.id, slot, "account"], [w.probe.id, recordA, "feed"], [w.probe.id, recordB, "feed"]];
  const theirs: Array<[string, string, string]> = [[w.probe.id, neighbour[0]!, "account"], [w.probe.id, neighbour[1]!, "feed"], [w.other.id, pluginBindingScope({ install_id: "plugin-install-other" }), "account"]];
  for (const [pluginId, scope, binding] of [...mine, ...theirs]) w.bind(pluginId, scope, binding);
  const state = () => [...mine, ...theirs].map(([pluginId, scope, binding]) => w.bound(pluginId, scope, binding));

  // B27-UN-02: the uninstall takes everything of the installation, so nothing stays behind to be said to the person taking it off.
  assert.deepEqual(await collectRetained(w.projects[0]!.project_id, id, async () => { await w.uninstall(0, id, false); }), []);
  assert.deepEqual(state(), [false, false, false, true, true, true], "the slot and its record bindings in both projects went; nothing of the identity next to it");
  assert.equal(w.account()?.connection_id, w.connection.connection_id, "the account itself stays");
});

test("S-71 RAC-862 an uninstall that keeps only private data takes the slot: a reinstall binds again", { timeout: 120_000 }, async t => {
  const w = await world(t, 2), id = await w.install(0);
  await w.install(1);
  const slot = pluginBindingScope({ install_id: id });
  w.bind(w.probe.id, slot, "account");
  await w.uninstall(0, id, true);
  assert.equal(w.bound(w.probe.id, slot, "account"), false,
    "the installation keeps its private data, but nothing of what the person authorized, though another project runs it too");
});

test("S-71 RAC-863 a Home that cannot be read all the way through keeps the bindings, and says so", { timeout: 120_000 }, async t => {
  const w = await world(t, 3), id = await w.install(0);
  const slot = pluginBindingScope({ install_id: id });
  w.bind(w.probe.id, slot, "account");
  // Batch 109-3: every installation is in the Home's one install table, and a partition's library holds none, so a project library gone from
  // disk hides nothing. What cannot be read is that table itself: a fresh read of it is refused (the running platform's own connection stays).
  const table = join(w.home, "home", "home.db");
  rmSync(w.projects[2]!.database_path, { force: true });
  // Under SLIM-05.4, all Home tables live in `home/home.db`; corrupting a row in `plugin_runtime_installs` makes the install table unreadable
  // without locking out `agent_definitions` or `connector_bindings` in the same file.
  const corrupt = new DatabaseSync(table);
  corrupt.prepare("INSERT OR REPLACE INTO plugin_runtime_installs (install_id, record_json) VALUES (?, ?)").run("__corrupt__", "{not-json");
  corrupt.close();
  const entries: HostLogEntry[] = [], restore = captureHostLog(entries);
  let retained: unknown;
  try { retained = await collectRetained(w.projects[0]!.project_id, id, async () => { await w.uninstall(0, id, false); }); } finally {
    restore();
    const fix = new DatabaseSync(table);
    try { fix.prepare("DELETE FROM plugin_runtime_installs WHERE install_id = ?").run("__corrupt__"); } finally { fix.close(); }
  }
  assert.equal(w.bound(w.probe.id, slot, "account"), true, "the slot is kept: a binding left is an unused row, one taken from an installation in use is not");
  assert.deepEqual(retained, [{ kind: "installation_binding", reason: "inventory_unavailable" }], "B27-UN-02: and the person taking it off is told why");
  assert.ok(entries.some(entry => entry.area === "connections" && entry.event === "installation_holders_unreadable"), JSON.stringify(entries));
});

test("S-71 RAC-863 B27-UN-02 one uninstall reads who still has the installation once: what it kept for a table it could not read, a later read in the same uninstall does not take", { timeout: 120_000 }, async t => {
  const w = await world(t, 1), id = await w.install(0);
  const slot = pluginBindingScope({ install_id: id });
  w.bind(w.probe.id, slot, "account");
  // A folder the person let this installation read from the Home: a platform record that goes with the last place the installation is in.
  const folder = join(w.home, "chosen"); mkdirSync(folder);
  const directories = directoryForHome(w.home), connected = directories.connect({ plugin_id: w.probe.id, project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID,
    install_id: id, installation_generation: "g1", name: "Bindings", assertCurrent() {} });
  t.after(() => connected.dispose());
  const grant = await directories.select({ plugin_id: w.probe.id, project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID }, async () => ({ status: "picked", path: folder }));
  assert.ok(grant);
  // The table cannot be read the first time anyone asks, and can be read again right after: every later read in the same uninstall would see
  // the installation gone and take what the first decision kept.
  const table = join(w.home, "home", "home.db"), seen: HostLogEntry[] = [];
  let readable = false;
  const mend = () => { if (!readable) { readable = true; chmodSync(table, 0o600); } };
  const stopLog = captureHostLog(Object.assign(seen, { push(entry: HostLogEntry) { if (entry.event === "installation_holders_unreadable") mend(); return Array.prototype.push.call(seen, entry); } }));
  chmodSync(table, 0o000);
  let retained: unknown;
  try { retained = await collectRetained(w.projects[0]!.project_id, id, async () => { await w.uninstall(0, id, false); }); } finally { stopLog(); mend(); }
  assert.equal(w.bound(w.probe.id, slot, "account"), true, "the binding is kept, as the person was told");
  assert.deepEqual(retained, [{ kind: "installation_binding", reason: "inventory_unavailable" }], "the person taking it off is told it was kept, and why");
  assert.ok((await directories.list()).some(item => item.grant_id === grant.grant_id), "the data goes, but the Home-level folder grant is kept on the same answer");
  // That the uninstall read once is shown by the two kept above (a later read would have found the table and taken them); this only says the
  // unreadable table is logged once.
  assert.equal(seen.filter(entry => entry.event === "installation_holders_unreadable").length, 1, `the unreadable table is logged once: ${JSON.stringify(seen.map(entry => entry.event))}`);
});

test("S-71 RAC-864 deleting the projects an installation runs in leaves its slot while the Home has it installed; a binding no installation holds goes in the same pass", { timeout: 120_000 }, async t => {
  const w = await world(t, 2), id = await w.install(0);
  await w.install(1);
  const slot = pluginBindingScope({ install_id: id }), orphan = pluginBindingScope({ install_id: id + "0" });
  w.bind(w.probe.id, slot, "account");
  w.bind(w.probe.id, orphan, "account");
  const service = new ProjectDeletionService(withMolisWorkProjectCatalog, { isPanelAlive: () => false, releaseProject: async () => {} });
  const remove = async (index: number) => {
    const project = w.projects[index]!;
    await w.closeProject(project.project_id);
    const result = await service.deleteProject(w.home, { project_id: project.project_id, actor_id: "test-user", delete_confirmed: true, idempotency_key: `delete-${project.project_id}` });
    assert.equal(result.deletion.cleanup_state, "complete");
  };
  await remove(1);
  assert.deepEqual([w.bound(w.probe.id, slot, "account"), w.bound(w.probe.id, orphan, "account")], [true, false],
    "the installation is still the Home's: its slot stays; the identity that begins like it is held by no one and goes");
  await remove(0);
  assert.equal(w.bound(w.probe.id, slot, "account"), true, "deleting a project does not uninstall the Home's installation, so its slot stays");
  assert.equal(w.account()?.connection_id, w.connection.connection_id, "the account itself stays");
});

test("S-71 RAC-866 an identity no place has installed starts again without the bindings an unreadable install table let it keep; a table that still cannot be read refuses the install; a slot the installed identity holds stays", { timeout: 240_000 }, async t => {
  const w = await world(t, 3), id = await w.install(0);
  const slot = pluginBindingScope({ install_id: id }), record = pluginBindingScope({ install_id: id, project_id: w.projects[2]!.project_id, record_key: "src-1" });
  const bindBoth = () => { w.bind(w.probe.id, slot, "account"); w.bind(w.probe.id, record, "feed"); };
  const both = () => [w.bound(w.probe.id, slot, "account"), w.bound(w.probe.id, record, "feed")];
  // The record binding sits under project 2, which never had it added, so no uninstall takes it as a project's own.
  // The Home's install table cannot be read for a moment (a fresh read of it is refused; each running platform keeps its own connection, so
  // the projects are opened first): whether the identity is installed cannot be told, so nothing is taken from anyone.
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

  bindBoth();
  await unreadable(() => w.uninstall(0, id, false));
  assert.deepEqual(both(), [true, true], "the uninstall kept the bindings: the install table could not be read");
  // A first install in another project: nobody has the identity installed, so what was kept goes before it starts.
  await unreadable(async () => refusedUnreadable(() => w.attempt(1), "a table that still cannot be read refuses the install rather than guess"));
  assert.deepEqual(both(), [true, true], "the refused install took nothing");
  assert.deepEqual(w.records(1).map(row => row.state), ["uninstalled"], "the refused install left the Home's uninstalled row as it was");
  assert.equal(await w.install(1), id);
  assert.deepEqual(both(), [false, false], "the new installation starts with no account of the old one's");

  // The same for a reinstall in the project that uninstalled it.
  bindBoth();
  await unreadable(() => w.uninstall(1, id, false));
  assert.deepEqual(both(), [true, true]);
  await unreadable(async () => refusedUnreadable(() => w.attempt(1)));
  assert.deepEqual(both(), [true, true]);
  assert.deepEqual(w.records(1).map(row => row.state), ["uninstalled"], "the refused reinstall left the uninstalled row as it was");
  assert.equal(await w.install(1), id);
  assert.deepEqual(both(), [false, false], "a reinstall binds again, whether or not the table could be read at the uninstall");

  // While the identity is installed its slots are the installation's: adding it to another project takes nothing.
  bindBoth();
  assert.equal(await w.install(2), id);
  assert.deepEqual(both(), [true, true], "the Home still has it installed");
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
  const definition = { capability_id: "slots.use", version: 1 } as ActionDefinition;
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
  try { assert.throws(() => w.sandboxed(1), { code: "plugin.executor_failed", message: /清理失败/u }, "the cleanup could not finish: the reinstall is refused"); }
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

import assert from "node:assert/strict";
import { ChildProcess, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SANDBOX_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxPluginContract } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import { SANDBOX_VALIDATE_UPGRADE, effectsFromContract, sandboxPluginManifest,sandboxRequestedPermissions, sandboxOperationPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { homeIntegrationRegistry, homeStores, connectorPluginSlotActions, CONNECTOR_MANAGEMENT_WRITE, pluginInstallActions, readSandboxPackage, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { backupSnapshotSqlite, inspectSnapshotSqlite, readStorageSpace, homeSqlitePath } from "@molis-ai/molis-work-storage";
import { newPublisher, packageFiles, payloadOf, signedPackage, type PackageFiles } from "./fixtures/sandbox-package.js";
import { fixture, mac, operate, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { projectInstallation } from "./fixtures/signed-package-host.js";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { serveTestHost } from "./fixtures/test-home.js";
import { signedResourceHttps } from "./fixtures/signed-resource-https.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";

const ID = "com.example.resources";
const SCHEMA = "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE);";
const DB = ["home-database:read", "home-database:write"], FILES = ["owner-files:read", "owner-files:write"];
const ALL = ["storage:private", ...DB, ...FILES, "connections:use", "materials:read", "materials:fetch", "materials:fetch_local", "materials:original"];
/** The optional permissions a package with owner files, a slot and materials asks for, which the person switches on in the project. */
const SERVICE_GRANTS = [...FILES, "connections:use", "materials:read", "materials:fetch", "materials:fetch_local", "materials:original"];
const CODE = `async function execute(cmd, sdk) {
  try {
    if (cmd.op === 'db.read') return await sdk.homeDatabase.all('SELECT text FROM notes ORDER BY id');
    if (cmd.op === 'db.write') return await sdk.homeDatabase.transaction(cmd.statements ?? [{ sql: 'INSERT INTO notes(text) VALUES (?)', parameters: [cmd.text] }]);
    if (cmd.op === 'files.read') return await sdk.ownerFiles.read(cmd.path ?? 'notes.txt');
    if (cmd.op === 'files.write') { await sdk.ownerFiles.write(cmd.changes); return 'written'; }
    if (cmd.op === 'connection') return await sdk.connections.request(cmd.slot ?? 'github', { url: cmd.url ?? 'https://api.github.com/user', method: cmd.method ?? 'GET', ...(cmd.record ? {record_key:cmd.record} : {}) });
    if (cmd.op === 'connection.release') { await sdk.connections.release('github', 'record'); return 'released'; }
    if (cmd.op === 'material.read') return await sdk.materials.readDocuments([{ file_name: 'note.txt', data_base64: cmd.bytes }]);
    if (cmd.op === 'material.fetch') return await sdk.materials.readSource(cmd.url);
    if (cmd.op === 'material.local') return await sdk.materials.readLocalPage(cmd.url);
    if (cmd.op === 'material.claim') { await sdk.materials.claimOriginal(cmd.key); return 'claimed'; }
    if (cmd.op === 'material.original') return Array.from((await sdk.materials.readOriginal(cmd.key)).bytes);
    return 'unknown command';
  } catch (error) { return { code: error.code ?? 'error', message: error.message }; }
}
export const operations = {
  'notes.list': async (input, sdk) => [{ id: 'result', text: input.command ? JSON.stringify(await execute(JSON.parse(input.command), sdk)) : (await sdk.storage.get('result')) ?? 'null' }],
  'notes.add': async (input, sdk) => { await sdk.storage.set('result', JSON.stringify(await execute(JSON.parse(input.text), sdk))); return true; },
};`;

function changeResources(files: PackageFiles, manifest: PluginManifest, options: { readonly?: boolean; services?: boolean; scope?: "project" | "home"; schema?: string; projectFiles?: boolean; binding?: "per_record" } = {}) {
  const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
  const read = contract.operations[0]!, write = contract.operations[1]!;
  read.input = { type: "object", properties: { command: { type: "string", maxLength: 600000 } }, required: [], additionalProperties: false };
  write.input = { type: "object", properties: { text: { type: "string", maxLength: 600000 } }, required: ["text"], additionalProperties: false };
  read.effects = { storage: ["read"], homeDatabase: ["read"], ownerFiles: ["read"] };
  write.effects = { storage: ["write"], homeDatabase: options.readonly ? ["read"] : ["read", "write"], ownerFiles: options.readonly ? ["read"] : ["read", "write"] };
  if (options.projectFiles) { delete read.effects.homeDatabase; delete write.effects.homeDatabase; }
  if (options.services) {
    read.effects.connections = ["github"]; write.effects.connections = ["github"];
    read.effects.materials = ["read"]; write.effects.materials = ["read", "fetch", "fetch_local", "original"];
    read.effects.networkDomains = write.effects.networkDomains = ["docs.t397.example"];
  }
  const rebuilt = sandboxPluginManifest({ pluginId: manifest.plugin_id, name: manifest.name, version: manifest.version, publisher: manifest.publisher, presentation: false,
    ...(options.projectFiles ? {} : { runtime: { scope: "home" } as const }), upgradesFrom: ["1.0.0"], effects: effectsFromContract(contract),
    ...(options.projectFiles ? {} : { homeDatabase: { version: 1, schema: options.schema ?? SCHEMA } }), ownerFiles: [{ name: "notes.txt", kind: "file" }, { name: "data", kind: "directory" }],
    ...(options.services ? { connections: { slots: [{ slot_id: "github", service_id: "github", reason: "查看本人账号", ...(options.binding ? { binding: options.binding } : {}) }] } } : {}) });
  Object.assign(manifest, rebuilt);
  if (options.scope === "project") delete manifest.runtime;
  files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract); files[SANDBOX_PACKAGE_FILES.entrypoint] = CODE;
}
const bundle = (publisher = newPublisher(), options: Parameters<typeof changeResources>[2] & { id?: string } = {}) =>
  signedPackage(publisher, (files, manifest) => changeResources(files, manifest, options), { pluginId: options.id ?? ID });

async function rig(t: TestContext) {
  const h = await fixture(t);
  let served = await serveTestHost(null, { home: h.home, host: h.host });
  t.after(() => served.close());
  const caller = (): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", project_id: null, permissions: ALL });
  const record = (id = ID) => h.host.homePlugins!.installation(id)!;
  const set = (permission: string, granted: boolean, id = ID) => served.web.post("/api/settings/plugin-permissions/set", { install_id: record(id).install_id, permission, granted });
  const approve = async (id = ID) => {
    const list = await served.web.post<{ plugins: Array<{ plugin_id: string; permissions: Array<{ permission: string; required: boolean; requested: boolean }> }> }>("/api/settings/plugin-permissions/list", {});
    for (const row of list.plugins.find(plugin => plugin.plugin_id === id)!.permissions) if (!row.required && row.requested) await set(row.permission, true, id);
  };
  const query = async (command?: Record<string, unknown>, id = ID, who = caller()) => {
    const client = h.homeClient(), views = await operationsOf(client, who, id);
    const [row] = await operate(client, who, views, "notes.list", command ? { command: JSON.stringify(command) } : {}) as Array<{ text: string }>;
    return JSON.parse(row!.text);
  };
  const call = async (command: Record<string, unknown>, id = ID, who = caller()) => {
    const client = h.homeClient(), views = await operationsOf(client, who, id);
    await operate(client, who, views, "notes.add", { text: JSON.stringify(command) }); return query(undefined, id);
  };
  return { h, record, set, approve, query, call, caller, origin: () => served.origin,
    project: (name: string) => served.createProject(name), projectSet: (projectId: string, input: unknown) => served.web.post(`/projects/${projectId}/api/plugin-trust/permissions/set`, input),
    install: (pkg = bundle()) => h.install(pkg),
    list: () => served.web.post<{ plugins: Array<{ plugin_id: string; permissions: Array<{ permission: string; requested: boolean; granted: boolean }> }> }>("/api/settings/plugin-permissions/list", {}),
    // An uninstall names the row's installation, as the 插件 page does (BL-915); a row whose clean-up did not finish is still listed with it.
    control: async (action: string, keep_data?: boolean, id = ID) => {
      const target = action === "uninstall" ? (await served.web.post<{ plugins: Array<{ plugin_id: string; uninstall_target?: unknown }> }>("/api/settings/plugin-permissions/list", {})).plugins.find(row => row.plugin_id === id)?.uninstall_target : undefined;
      return served.web.post(`/api/settings/plugin-permissions/${action}`, { plugin_id: id, ...(keep_data === undefined ? {} : { keep_data }), ...(target ? { target } : {}) });
    },
    async reopen() { await served.close(); await h.reopen(); served = await serveTestHost(null, { home: h.home, host: h.host }); } };
}
const writeFile = (text: string, path = "notes.txt", mode = "create") => ({ op: "files.write", changes: [{ op: "write", path, data_base64: Buffer.from(text).toString("base64"), mode }] });

test("offline inspection accepts the original signed Home library, preserves installed software and refuses substituted SQL", mac, async t => {
  const host = await fixture(t), pkg = bundle();
  await host.install(pkg);
  const home = realpathSync(host.home), registry = homeStores(home), name = pkg.payload.manifest.databases!.home!.store_name;
  assert.equal(registry.get("plugin-packages")!.snapshot.restore,"preserve");
  const options = { ...registry.get(name)!.snapshot.database!(name + ".db"), space:readStorageSpace(home)! };
  const dir = realpathSync(mkdtempSync(join(tmpdir(),"signed-library-snapshot-"))), file = join(dir,"copy.db");
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  await backupSnapshotSqlite(homeSqlitePath(home,name),file,options);
  assert.equal(inspectSnapshotSqlite(file,options).integrity_check,"ok");
  const db = new DatabaseSync(file);
  try { db.exec("ALTER TABLE notes ADD COLUMN forged TEXT"); } finally { db.close(); }
  assert.throws(() => inspectSnapshotSqlite(file,options), {code:"plugin.project_database.shape_mismatch"});
});
test("RAC2865 real signed read-only resources distinguish Declared, Requested and operation grants; shape-only Host grants and a query's writes are refused", mac, async t => {
  const r = await rig(t), pkg = bundle(newPublisher(), { readonly: true });
  const { preview } = await r.install(pkg);
  const view = preview as typeof preview & { preview: { permissions: Array<{ permission: string; required: boolean; requested: boolean }> } };
  assert.deepEqual(view.preview.permissions.filter(row => [...DB, ...FILES].includes(row.permission)).map(row => [row.permission, row.required, row.requested]),
    [[DB[0], false, true], [DB[1], false, false], [FILES[0], false, true], [FILES[1], false, false]]);
  assert.deepEqual(r.record().grants, ["storage:private"]);
  assert.equal((await r.query({ op: "db.read" })).code, "actions.forbidden");
  await r.approve();
  assert.deepEqual(await r.query({ op: "db.read" }), []);
  assert.equal(await r.query({ op: "files.read" }), null);
  for (const permission of [DB[1]!, FILES[1]!]) await assert.rejects(r.set(permission, true), { code: "plugin.grant_denied" });
  assert.equal((await r.query({ op: "db.write", text: "forbidden" })).code, "sandbox.not_authorized");
  assert.equal((await r.call(writeFile("forbidden"))).code, "sandbox.not_authorized");
  assert.deepEqual(await r.query({ op: "db.read" }), []);
  await r.reopen();
  assert.equal(r.record().grants.some(permission => permission.endsWith(":write")), false);
  const rows = (await r.list()).plugins.find(plugin => plugin.plugin_id === ID)!.permissions;
  assert.equal(rows.find(row => row.permission === DB[1])!.requested, false);
  const project = await r.project("Requested project files"), client = r.h.host.actionClient(project.reference), who = person(project.project_id);
  const projectId = "com.example.projectfiles397";
  const projectPreview = await client.invoke(who, ref(pluginInstallActions.preview), { bundle: bundle(newPublisher(), { id: projectId, readonly: true, projectFiles: true }) }) as { preview_id: string };
  await client.invoke(who, ref(pluginInstallActions.confirm), { preview_id: projectPreview.preview_id, consent: true, pin_label: "Project files" });
  const installed = await client.invoke(who, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; install_id: string }> };
  const projectInstall = installed.plugins.find(plugin => plugin.plugin_id === projectId)!;
  await r.projectSet(project.project_id, { install_id: projectInstall.install_id, permission: FILES[0], granted: true });
  const projectCaller = { ...who, permissions: ["storage:private", FILES[0]!] };
  const projectViews = await operationsOf(client, projectCaller, projectId);
  assert.deepEqual(await operate(client, projectCaller, projectViews, "notes.list", { command: JSON.stringify({ op: "files.read" }) }), [{ id: "result", text: "null" }]);
  await assert.rejects(r.projectSet(project.project_id, { install_id: projectInstall.install_id, permission: FILES[1], granted: true }), { code: "plugin.grant_denied" });
});

// Batch 109-3: a signed package's own library is per partition (`databases.partition`, `sdk.database`), the same file a built-in per-partition
// plugin opens, `<partition root>/libraries/<store>.db`; its statements run in a process the Host can kill (S-91). The package is installed into a
// project through the project's own doors, and every check below reads the real file in that project's partition.
const PARTITION_CODE = CODE.replaceAll("sdk.homeDatabase", "sdk.database");
function partitionResources(files: PackageFiles, manifest: PluginManifest, options: { schema?: string; libraryVersion?: number; upgrades?: { from: number; sql: string }[]; upgradesFrom?: string[]; migratesFrom?: string } = {}) {
  const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
  const read = contract.operations[0]!, write = contract.operations[1]!;
  read.input = { type: "object", properties: { command: { type: "string", maxLength: 600000 } }, required: [], additionalProperties: false };
  write.input = { type: "object", properties: { text: { type: "string", maxLength: 600000 } }, required: ["text"], additionalProperties: false };
  read.effects = { storage: ["read"], database: ["read"] };
  write.effects = { storage: ["write"], database: ["read", "write"] };
  // A release that moves its library declares where it migrates from and checks the earlier release's private data first (UPG-09).
  if (options.migratesFrom) contract.operations.unshift({ id: SANDBOX_VALIDATE_UPGRADE, kind: "query", input: { type: "string" }, output: { type: "boolean" },
    effects: {}, errors: [], examples: [{ input: options.migratesFrom, output: true }] });
  const rebuilt = sandboxPluginManifest({ pluginId: manifest.plugin_id, name: manifest.name, version: manifest.version, publisher: manifest.publisher, presentation: false,
    ...(options.migratesFrom ? { contract, upgradeCompatibility: { migratable_from_versions: [options.migratesFrom] } } : { upgradesFrom: options.upgradesFrom ?? ["1.0.0"] }),
    effects: effectsFromContract(contract), partitionDatabase: { version: options.libraryVersion ?? 1, schema: options.schema ?? SCHEMA, ...(options.upgrades ? { upgrades: options.upgrades } : {}) } });
  Object.assign(manifest, rebuilt);
  files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
  files[SANDBOX_PACKAGE_FILES.entrypoint] = options.migratesFrom
    ? PARTITION_CODE.replace("export const operations = {", `export const operations = {\n  validateUpgrade: async version => version === ${JSON.stringify(options.migratesFrom)},`) : PARTITION_CODE;
}
const partitionBundle = (publisher = newPublisher(), options: Parameters<typeof partitionResources>[2] & { id?: string; version?: string } = {}) =>
  signedPackage(publisher, (files, manifest) => partitionResources(files, manifest, options), { pluginId: options.id ?? ID, ...(options.version ? { version: options.version } : {}) });
const partitionStore = (id = ID) => "sbxdb-" + createHash("sha256").update(id).digest("hex").slice(0, 32);

async function partitionRig(t: TestContext) {
  const h = await fixture(t);
  let served = await serveTestHost(null, { home: h.home, host: h.host });
  t.after(() => served.close());
  const projects = [await served.createProject("Partition library"), await served.createProject("Another partition")];
  const at = (index = 0) => { const project = projects[index]!; return { project, client: h.host.actionClient(project.reference), who: { ...person(project.project_id), permissions: [...person(project.project_id).permissions, ...ALL] } as ActionCallContext }; };
  const install = async (pkg: ReturnType<typeof partitionBundle>, index = 0) => {
    const { client, who } = at(index);
    const preview = await client.invoke(who, ref(pluginInstallActions.preview), { bundle: pkg }) as { preview_id: string; runtime_scope: string };
    await client.invoke(who, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true, pin_label: "Partition publisher" });
    return preview;
  };
  const query = async (command?: Record<string, unknown>, id = ID, index = 0) => {
    const { client, who } = at(index), views = await operationsOf(client, who, id);
    const [row] = await operate(client, who, views, "notes.list", command ? { command: JSON.stringify(command) } : {}) as Array<{ text: string }>;
    return JSON.parse(row!.text);
  };
  const call = async (command: Record<string, unknown>, id = ID, index = 0, extra: Partial<ActionCallContext> = {}) => {
    const { client } = at(index), who = { ...at(index).who, ...extra }, views = await operationsOf(client, who, id);
    await operate(client, who, views, "notes.add", { text: JSON.stringify(command) }); return query(undefined, id, index);
  };
  /** The installation as the project's 插件 list shows it. */
  const installation = async (id = ID, index = 0) => {
    const { client, who } = at(index);
    const { plugins } = await client.invoke(who, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; install_id: string; installation_generation: string; state: string }> };
    return plugins.find(plugin => plugin.plugin_id === id)!;
  };
  /** The person's switch for one optional permission on the project's 插件 page. */
  const grant = async (permission: string, granted: boolean, id = ID, index = 0) =>
    served.web.post(`/projects/${projects[index]!.project_id}/api/plugin-trust/permissions/set`, { install_id: (await installation(id, index)).install_id, permission, granted });
  /** The installation's own files in a partition: `<partition root>/plugin-files/<installation>/files/`. */
  const ownerFiles = (installId: string, index = 0) => join(partitionRoot(realpathSync(h.home), projects[index]!.project_id), "plugin-files", installId);
  const base = (index = 0) => `/projects/${projects[index]!.project_id}/api/plugin-trust`;
  // An uninstall names the row's installation and an enable the row it showed, as the project's 插件 page does (BL-915, SCS-08).
  const control = async (action: string, keep_data?: boolean, id = ID, index = 0) => {
    const target = (await served.web.get<{ plugins: Array<{ plugin_id: string; uninstall_target?: Omit<SurfaceInstallationRef, "scope"> }> }>(base(index) + "/overview")).plugins.find(row => row.plugin_id === id)?.uninstall_target;
    return served.web.post(`${base(index)}/installed/${action}`, { plugin_id: id, ...(keep_data === undefined ? {} : { keep_data }),
      ...(action === "uninstall" && target ? { target } : {}), ...(action === "enable" && target ? { expected_installation: projectInstallation(target) } : {}) });
  };
  const library = (id = ID, index = 0) => join(partitionRoot(realpathSync(h.home), projects[index]!.project_id), "libraries", `${partitionStore(id)}.db`);
  /** The person deletes the project at `index` from its settings, as the 项目设置 page does. */
  const deleteProject = (index: number, idempotency_key: string) => served.web.post(`/api/settings/projects/${projects[index]!.project_id}/delete`, { delete_confirmed: true, idempotency_key });
  const pending = async (id = ID, index = 0) => (await served.web.get<{ plugins: Array<{ plugin_id: string; uninstall_target?: Omit<SurfaceInstallationRef, "scope"> }> }>(base(index) + "/overview"))
    .plugins.find(row => row.plugin_id === id)?.uninstall_target;
  return { h, install, query, call, control, library, projects, deleteProject, installation, grant, ownerFiles, pending, origin: () => served.origin,
    async reopen() { await served.close(); await h.reopen(); served = await serveTestHost(null, { home: h.home, host: h.host }); } };
}
const notesIn = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("SELECT text FROM notes ORDER BY id").all().map(row => (row as { text: string }).text); } finally { db.close(); }
};

test("RAC2866 RAC2870 real signed partition libraries persist and remain isolated by package and by partition; invalid scope/names/DDL fail at preview before any owner record (batch 109-3)", mac, async t => {
  const r = await partitionRig(t), publisher = newPublisher();
  const preview = await r.install(partitionBundle(publisher));
  assert.equal(preview.runtime_scope, "project", "a package with a partition library is installed into the partition the person installs it in");
  assert.deepEqual(await r.call({ op: "db.write", text: "one" }), [{ changes: 1 }]);
  assert.equal((await r.query({ op: "db.write", text: "query cannot borrow write" })).code, "sandbox.not_authorized");
  const { client, who } = { client: r.h.host.actionClient(r.projects[0]!.reference), who: { ...person(r.projects[0]!.project_id), permissions: [] as string[] } };
  const available = await operationsOf(client, { ...who, permissions: ["storage:private"] }, ID), write = available.find(view => view.action.local_id === "notes.add")!;
  await assert.rejects(client.invoke(who, { capability_id: write.capability_id, version: write.version, provider_id: write.provider.provider_id }, { text: JSON.stringify({ op: "db.write", text: "caller lacks write" }) }));
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "one" }]);
  const second = ID + ".second"; await r.install(partitionBundle(publisher, { id: second }));
  assert.deepEqual(await r.query({ op: "db.read" }, second), [], "another package's library is its own");
  await r.call({ op: "db.write", text: "two" }, second);
  await r.reopen();
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "one" }]);
  assert.deepEqual(await r.query({ op: "db.read" }, second), [{ text: "two" }]);
  assert.deepEqual(notesIn(r.library()), ["one"], "the rows are in the partition's own library file");
  assert.deepEqual(notesIn(r.library(second)), ["two"]);
  assert.equal(existsSync(r.library(ID, 1)), false, "another partition has no library of it");
  assert.equal(existsSync(homeSqlitePath(r.h.home, partitionStore())), false, "and the Home has none");
  await assert.rejects(r.install(partitionBundle(newPublisher())), { code: "plugin.definition_conflict" });
  const homeScoped = signedPackage(publisher, (files, manifest) => { partitionResources(files, manifest); manifest.runtime = { scope: "home" }; }, { pluginId: ID + ".home" });
  await assert.rejects(r.install(homeScoped), (error: { code?: string }) => ["plugin.declaration_invalid", "plugin.home_scope_unavailable"].includes(error.code ?? ""));
  // DDL that reaches outside its own file cannot even be packaged: the SDK refuses it before a package, a publisher or a record exists.
  assert.throws(() => partitionBundle(publisher, { id: ID + ".bad", schema: "CREATE TABLE own(id); ATTACH DATABASE '/tmp/forbidden' AS other;" }), { code: "plugin.declaration_invalid" });
  await assert.rejects(r.install(partitionBundle(publisher, { id: ID + ".foreign", schema: "CREATE TABLE own(id REFERENCES project_root(project_id));" })), { code: "plugin.project_database.declaration_invalid" });
  for (const id of [ID + ".home", ID + ".bad", ID + ".foreign"]) assert.equal(existsSync(r.library(id)), false, `${id} left no library`);
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "one" }]);
});

test("B27-UN-02 S-94 keeping data keeps the package's partition library; discarding removes it and its side files, and another package's library is untouched (batch 109-3)", mac, async t => {
  const r = await partitionRig(t), publisher = newPublisher(), pkg = partitionBundle(publisher), second = ID + ".second";
  await r.install(pkg); await r.call({ op: "db.write", text: "one" });
  await r.install(partitionBundle(publisher, { id: second })); await r.call({ op: "db.write", text: "beside" }, second);
  await r.control("uninstall", true);
  assert.equal(existsSync(r.library()), true, "an uninstall that keeps the data keeps the library");
  await r.install(pkg); assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "one" }], "a reinstall reads the kept library");
  await r.control("uninstall", false);
  for (const suffix of ["", "-wal", "-shm"]) assert.equal(existsSync(r.library() + suffix), false, `the library${suffix} is gone`);
  assert.deepEqual(await r.query({ op: "db.read" }, second), [{ text: "beside" }], "another package's library is untouched");
  await r.install(pkg); assert.deepEqual(await r.query({ op: "db.read" }), [], "a reinstall starts from an empty library");
});

test("RAC2867 a true signed partition transaction rolls back a real COMMIT refusal; losing a successful COMMIT reply remains trusted unknown and is never replayed (batch 109-3)", mac, async t => {
  const r = await partitionRig(t);
  await r.install(partitionBundle(newPublisher(), { schema: "CREATE TABLE parents(id INTEGER PRIMARY KEY); CREATE TABLE notes(id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE, parent INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED);" }));
  const refusal = await r.call({ op: "db.write", statements: [
    { sql: "INSERT INTO notes(text) VALUES ('rolled back with COMMIT')", parameters: [] },
    { sql: "INSERT INTO notes(text,parent) VALUES ('deferred refusal',42)", parameters: [] },
  ] });
  assert.equal(refusal.code, "sandbox.database_error");
  assert.match(refusal.message, /FOREIGN KEY/iu);
  assert.deepEqual(await r.query({ op: "db.read" }), [], "the successful first statement rolled back with the refused COMMIT");
  await r.control("disable"); await r.control("enable");
  const emit = ChildProcess.prototype.emit;
  let dropped = false;
  ChildProcess.prototype.emit = function(event, ...values) {
    const reply = values[0] as { id?: number; ok?: boolean };
    // The fresh actual statement process answers open/BEGIN/two INSERTs/COMMIT, in that order. The real engine has committed before this reply.
    if (!dropped && event === "message" && this.spawnargs.some(arg => arg.endsWith("/project-statement-worker.js")) && reply?.id === 5 && reply.ok) {
      dropped = true; this.kill("SIGKILL"); return true;
    }
    return emit.call(this, event, ...values);
  };
  try {
    await assert.rejects(r.call({ op: "db.write", statements: [
      { sql: "INSERT INTO notes(text) VALUES ('unknown one')", parameters: [] }, { sql: "INSERT INTO notes(text) VALUES ('unknown two')", parameters: [] },
    ] }), { code: "actions.outcome_unknown" });
  } finally { ChildProcess.prototype.emit = emit; }
  assert.equal(dropped, true);
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "unknown one" }, { text: "unknown two" }]);
  await r.call({ op: "db.write", text: "independent next" });
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "unknown one" }, { text: "unknown two" }, { text: "independent next" }]);
});

// RAC-239 under partition semantics (batch 109-3): a signed package keeps what it has in a project inside that project's own partition (its
// library file, under the partition's folder) and as that partition's membership, so deleting the project clears it without any purge of the
// package's own; the same package's library in another partition, and its one Home installation, stay.
test("RAC-239 deleting a project clears what a sandboxed package kept there without any purge of its own: its partition's library and its membership there", mac, async t => {
  const r = await partitionRig(t), publisher = newPublisher();
  await r.install(partitionBundle(publisher)); await r.call({ op: "db.write", text: "doomed" });
  await r.install(partitionBundle(publisher), 1); await r.call({ op: "db.write", text: "kept" }, ID, 1);
  const [doomed, kept] = r.projects.map(project => project.project_id) as [string, string];
  const folder = partitionRoot(realpathSync(r.h.home), doomed);
  assert.ok(existsSync(r.library()), "the package kept its rows in the project's own library before");
  assert.ok(membersOf(r.h.home, doomed).includes(ID));
  await r.deleteProject(0, "rac-239-delete-key");
  assert.equal(existsSync(folder), false, "the project's partition folder, and the library the package kept in it, is gone");
  for (const suffix of ["", "-wal", "-shm"]) assert.equal(existsSync(r.library() + suffix), false, `the library${suffix} is gone`);
  assert.deepEqual(membersOf(r.h.home, doomed), [], "no membership of the deleted partition is left behind");
  assert.ok(membersOf(r.h.home, kept).includes(ID), "the package stays enabled in the other partition");
  assert.deepEqual(await r.query({ op: "db.read" }, ID, 1), [{ text: "kept" }], "and its library there is untouched");
  assert.deepEqual(notesIn(r.library(ID, 1)), ["kept"]);
});

const membersOf = (home: string, partitionId: string) => {
  const db = new DatabaseSync(join(home, "projects", "catalog.db"), { readOnly: true });
  try { return db.prepare("SELECT plugin_id FROM partition_plugins WHERE partition_id = ? ORDER BY plugin_id").all(partitionId).map(row => (row as { plugin_id: string }).plugin_id); }
  finally { db.close(); }
};
/** Every platform supervisor that started the package, with every plugin it started: the package's own instance starts it and nothing else. */
function observeStarts(t: TestContext) {
  const starts = new Map<PluginSupervisor, Set<string>>();
  const original = PluginSupervisor.prototype.start;
  t.mock.method(PluginSupervisor.prototype, "start", function(this: PluginSupervisor, ...args: Parameters<PluginSupervisor["start"]>) {
    const seen = starts.get(this) ?? new Set<string>();
    for (const entry of args[0]) seen.add(entry.definition.manifest.plugin_id);
    starts.set(this, seen);
    return original.apply(this, args);
  });
  return (pluginId: string) => [...starts.values()].filter(ids => ids.has(pluginId));
}

test("109-3 ruling (b) item 1: a signed package with a partition library runs as its own instance per partition, is installed only where the person installed it, and enabled there", mac, async t => {
  const starts = observeStarts(t), r = await partitionRig(t), publisher = newPublisher();
  await r.install(partitionBundle(publisher));
  const [first, second] = r.projects.map(project => project.project_id) as [string, string];
  assert.ok(membersOf(r.h.home, first).includes(ID), "the partition it was installed into enables it");
  assert.equal(membersOf(r.h.home, second).includes(ID), false, "another partition does not");
  await r.call({ op: "db.write", text: "first" });
  const { client, who } = { client: r.h.host.actionClient(r.projects[1]!.reference), who: { ...person(second), permissions: [...person(second).permissions, "storage:private"] } };
  assert.deepEqual(await operationsOf(client, who, ID), [], "another partition neither lists nor runs it");
  assert.equal(existsSync(r.library(ID, 1)), false);
  for (const ids of starts(ID)) assert.deepEqual([...ids], [ID], "its instance is its own platform: no main-library member starts beside it");
  // Installed into the second partition too: the Home's one installation, enabled there, with that partition's own library and instance.
  await r.install(partitionBundle(publisher), 1);
  assert.ok(membersOf(r.h.home, second).includes(ID));
  assert.deepEqual(await r.query({ op: "db.read" }, ID, 1), [], "its library in the second partition is its own");
  await r.call({ op: "db.write", text: "second" }, ID, 1);
  assert.deepEqual(notesIn(r.library()), ["first"]);
  assert.deepEqual(notesIn(r.library(ID, 1)), ["second"]);
  assert.ok(starts(ID).length >= 2, "one instance per (package, partition)");
  for (const ids of starts(ID)) assert.deepEqual([...ids], [ID]);
  await r.reopen();
  assert.deepEqual(await r.query({ op: "db.read" }, ID, 1), [{ text: "second" }]);
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "first" }]);
});

test("109-3 item 4: a signed package's enable_with dependencies are enabled in the partition it is installed into, built-in and installed alike", mac, async t => {
  const r = await partitionRig(t), publisher = newPublisher(), dependency = ID + ".dependency";
  const [first, second] = r.projects.map(project => project.project_id) as [string, string];
  await r.install(partitionBundle(publisher, { id: dependency }), 1);
  assert.equal(membersOf(r.h.home, first).includes(dependency), false);
  const inbox = "io.molis.work.inbox";
  const withDependencies = signedPackage(publisher, (files, manifest) => {
    partitionResources(files, manifest);
    Object.assign(manifest, sandboxPluginManifest({ pluginId: manifest.plugin_id, name: manifest.name, version: manifest.version, publisher: manifest.publisher, presentation: false,
      upgradesFrom: ["1.0.0"], effects: effectsFromContract(JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!)), partitionDatabase: { version: 1, schema: SCHEMA },
      dependencies: [{ plugin_id: dependency, enable_with: true, reason: "keeps the notes it reads" }, { plugin_id: inbox, enable_with: true, reason: "puts notes in the inbox" },
        { plugin_id: ID + ".optional", optional: true, reason: "not enabled with it" }] }));
  }, { pluginId: ID });
  await r.install(withDependencies);
  const members = membersOf(r.h.home, first);
  assert.ok(members.includes(ID));
  assert.ok(members.includes(dependency), "the installed package marked enable_with is enabled in the same partition");
  assert.ok(members.includes("inbox"), "a built-in marked enable_with is enabled under its catalog key");
  assert.equal(members.includes(ID + ".optional"), false, "a dependency without enable_with is not");
  assert.deepEqual(await r.query({ op: "db.read" }, dependency), [], "the dependency now runs here, over this partition's own library");
  assert.equal(membersOf(r.h.home, second).includes(ID), false, "nothing is enabled anywhere else");
});

test("109-3 user decision (3): a signed integration package's sources belong to its installation, and each partition where it is enabled binds them through its own instance", mac, async t => {
  const r = await partitionRig(t), pkg = integrationPackage(newPublisher(), { partition: true }), pluginId = pkg.payload.manifest.plugin_id, integration = "example-feed";
  const [first, second] = r.projects.map(project => project.project_id) as [string, string];
  const registry = await homeIntegrationRegistry(realpathSync(r.h.home));
  const binds = (partition: string) => registry.bind(integration, "source", { source_id: "s1", connection_id: null, credential_ref: null, config: {} }, undefined, partition);
  await r.install(pkg);
  assert.equal(registry.integration(integration)?.plugin_id, pluginId, "the installation declares its sources once, at the Home level");
  assert.ok((await binds(first)).connector_driver, "the partition it runs in binds a source through its instance there");
  await assert.rejects(binds(second), { code: "plugin.integration_unavailable" }, "a partition where it is not enabled has no instance to pull through");
  await r.install(pkg, 1);
  assert.ok(membersOf(r.h.home, second).includes(pluginId));
  assert.ok((await binds(second)).connector_driver, "enabled in the second partition, its instance there answers for that partition's pulls");
  const declarer = registry.connectionDeclarer("example-feed");
  assert.equal(declarer?.plugin_id, pluginId, "one installation declares the service, whichever partition runs it");
  await r.control("disable", undefined, pluginId);
  await assert.rejects(binds(first), { code: "plugin.integration_unavailable" }, "switched off in the first partition, its pulls there stop");
  assert.ok((await binds(second)).connector_driver, "the second partition's instance keeps the installation's sources");
  assert.deepEqual(registry.connectionDeclarer("example-feed"), declarer, "and the installation still declares them");
});

const libraryVersion = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return { version: Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version),
    columns: db.prepare("PRAGMA table_info(notes)").all().map(row => (row as { name: string }).name) }; } finally { db.close(); }
};

test("UPG-02 UPG-03 109-3 ruling (a): a confirmed version switch upgrades the package's library in every partition at once; one that cannot be upgraded refuses the switch and changes none", mac, async t => {
  const r = await partitionRig(t), publisher = newPublisher();
  await r.install(partitionBundle(publisher)); await r.install(partitionBundle(publisher), 1);
  await r.call({ op: "db.write", text: "first" }); await r.call({ op: "db.write", text: "shared" }, ID, 1); await r.call({ op: "db.write", text: "second" }, ID, 1);
  const v2Schema = "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE, tag TEXT);";
  await r.install(partitionBundle(publisher, { version: "2.0.0", libraryVersion: 2, schema: v2Schema, migratesFrom: "1.0.0", upgrades: [{ from: 1, sql: "ALTER TABLE notes ADD COLUMN tag TEXT;" }] }));
  for (const index of [0, 1]) assert.deepEqual(libraryVersion(r.library(ID, index)), { version: 2, columns: ["id", "text", "tag"] }, `partition ${index} was upgraded on the switch, not on a later open`);
  assert.deepEqual(notesIn(r.library(ID, 1)), ["shared", "second"], "its rows came along");
  assert.deepEqual(await r.query({ op: "db.read" }, ID, 1), [{ text: "shared" }, { text: "second" }]);
  // Version 3 makes `tag` unique after copying `text` into it with a prefix that collides only in the second partition's rows.
  const v3Schema = "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE, tag TEXT); CREATE UNIQUE INDEX notes_tag ON notes(tag);";
  await r.call({ op: "db.write", statements: [{ sql: "UPDATE notes SET tag = 'same'", parameters: [] }] }, ID, 1);
  const before = [0, 1].map(index => notesIn(r.library(ID, index)));
  await assert.rejects(r.install(partitionBundle(publisher, { version: "3.0.0", libraryVersion: 3, schema: v3Schema, migratesFrom: "2.0.0",
    upgrades: [{ from: 1, sql: "ALTER TABLE notes ADD COLUMN tag TEXT; CREATE UNIQUE INDEX notes_tag ON notes(tag);" }, { from: 2, sql: "CREATE UNIQUE INDEX notes_tag ON notes(tag);" }] })),
    { code: "plugin.upgrade_validation_failed" });
  for (const index of [0, 1]) assert.deepEqual(libraryVersion(r.library(ID, index)), { version: 2, columns: ["id", "text", "tag"] }, `partition ${index} is still the earlier version`);
  assert.deepEqual([0, 1].map(index => notesIn(r.library(ID, index))), before);
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "first" }], "the installation stays at the earlier version and keeps working");
});

test("RAC2868 true signed slots use the person's existing service binding over controlled HTTPS, and materials read/fetch/local/original retain their real Host gates", mac, async t => {
  // Batch 109-3: the package is installed into a project and runs in that partition; its slot is the installation's (Home level, S-95).
  const tls = await signedResourceHttps(t), r = await partitionRig(t), publisher = newPublisher();
  const approve = async (id = ID) => { for (const permission of SERVICE_GRANTS) await r.grant(permission, true, id); };
  await r.install(bundle(publisher, { services: true, projectFiles: true })); await approve();
  const installId = (await r.installation()).install_id;
  // The person picks the account in the project the package is installed in; the binding itself is the installation's.
  const manage = { ...person(r.projects[0]!.project_id), permissions: [CONNECTOR_MANAGEMENT_WRITE] }, managing = r.h.host.actionClient(r.projects[0]!.reference);
  const connection = withConnectorConnections(r.h.home, store => store.createToken({ serviceId: "github", displayName: "Isolated GitHub", token: "dummy-t397-resource-credential" }));
  await managing.invoke(manage, ref(connectorPluginSlotActions.bind), {
    install_id: installId, plugin_id: ID, slot_id: "github", service_id: "github", connection_id: connection.connection_id });
  await assert.rejects(managing.invoke(manage, ref(connectorPluginSlotActions.bind), {
    install_id: installId, plugin_id: ID, slot_id: "github", service_id: "gmail", connection_id: connection.connection_id }), { code: "connector.plugin_slots.slot_undeclared" });
  const result = await r.query({ op: "connection" });
  assert.equal(result.authenticated, true); assert.equal(JSON.parse(result.body).login, "resource-user");
  assert.equal(tls.seen.at(-1)!.authorized, true); assert.doesNotMatch(JSON.stringify(result), /dummy-t397-resource-credential|set-cookie/u);
  const sent = tls.seen.length;
  for (const [command, code] of [[{ op: "connection", slot: "wrong" }, "sandbox.not_authorized"], [{ op: "connection", method: "POST" }, "sandbox.not_authorized"],
    [{ op: "connection", url: "https://outside.t397.example/" }, "sandbox.host_service_error"], [{ op: "connection.release" }, "sandbox.not_authorized"]] as const) {
    assert.equal((await r.query(command)).code, code); assert.equal(tls.seen.length, sent);
  }
  // The runner intentionally hides Host error details; broker-owned refusals keep their specific sandbox code.
  assert.equal((await r.query({ op: "connection", url: "https://api.github.com/large" })).code, "sandbox.host_service_error");
  const words = "Text supplied by the signed package and read by the Host's document service.";
  assert.match(JSON.stringify(await r.query({ op: "material.read", bytes: Buffer.from(words).toString("base64") })), /Text supplied by the signed package/u);
  assert.match(JSON.stringify(await r.call({ op: "material.fetch", url: "https://docs.t397.example/article" })), /real article served through TLS/u);
  assert.equal((await r.call({ op: "material.fetch", url: "https://outside.t397.example/" })).code, "sandbox.not_authorized");
  assert.equal((await r.call({ op: "material.fetch", url: "https://docs.t397.example/redirect" })).code, "sandbox.host_service_error");
  const local = createServer((_request, response) => response.end(`<article>${tls.article}</article>`));
  await new Promise<void>(resolve => local.listen(0, "127.0.0.1", resolve));
  t.after(() => { local.closeAllConnections(); return new Promise<void>(resolve => local.close(() => resolve())); });
  const address = local.address(); assert.ok(address && typeof address === "object");
  assert.match(JSON.stringify(await r.call({ op: "material.local", url: `http://127.0.0.1:${address.port}/` })), /real article served through TLS/u);
  assert.equal((await r.call({ op: "material.local", url: r.origin() + "/" })).code, "sandbox.host_service_error");
  assert.equal((await r.call({ op: "material.claim", key: "missing-offer" })).code, "sandbox.host_service_error");
  const offered = join(r.h.home, "offered.txt"); writeFileSync(offered, "original only for this installation");
  assert.equal(await r.call({ op: "material.claim", key: "original" }, ID, 0, { original_file: { path: offered, install_id: installId } } as Partial<ActionCallContext>), "claimed");
  assert.equal(Buffer.from(await r.call({ op: "material.original", key: "original" })).toString(), "original only for this installation");
  await r.grant("connections:use", false);
  const count = tls.seen.length; assert.equal((await r.query({ op: "connection" })).code, "sandbox.host_service_error"); assert.equal(tls.seen.length, count);
  await r.reopen();
  assert.equal(Buffer.from(await r.call({ op: "material.original", key: "original" })).toString(), "original only for this installation");
  const isolated = ID + ".recordslot";
  await r.install(bundle(publisher, { id: isolated, services: true, projectFiles: true, binding: "per_record" })); await approve(isolated);
  assert.equal((await r.call({ op: "connection", record: "record" }, isolated)).code, "sandbox.host_service_error");
  assert.equal((await r.call({ op: "material.original", key: "original" }, isolated)).code, "sandbox.host_service_error");
});

test("RAC2869 true signed owner files survive keep/reinstall; links, traversal and oversize never change an external file, and discard cleanup can be retried", mac, async t => {
  // Batch 109-3: installed into a project, the package's files are in that partition (`<partition root>/plugin-files/<installation>/files/`).
  const r = await partitionRig(t), publisher = newPublisher(), pkg = bundle(publisher, { projectFiles: true });
  const approve = async (id = ID) => { for (const permission of FILES) await r.grant(permission, true, id); };
  await r.install(pkg); await approve();
  assert.equal(await r.call(writeFile("kept")), "written");
  assert.equal(Buffer.from((await r.query({ op: "files.read" })).data_base64, "base64").toString(), "kept");
  const beside = ID + ".files-beside";
  await r.install(bundle(publisher, { id: beside, projectFiles: true })); await approve(beside); await r.call(writeFile("beside"), beside);
  const besideId = (await r.installation(beside)).install_id;
  const otherFile = join(r.ownerFiles(besideId), "files", "notes.txt");
  const external = mkdtempSync(join(tmpdir(), "t397-outside-")); t.after(() => rmSync(external, { recursive: true, force: true }));
  const sentinel = join(external, "sentinel"); writeFileSync(sentinel, "untouched");
  const owned = join(r.ownerFiles((await r.installation()).install_id), "files", "notes.txt");
  for (const link of [() => symlinkSync(sentinel, owned), () => linkSync(sentinel, owned)]) {
    unlinkSync(owned); link();
    assert.equal((await r.call(writeFile("forbidden", "notes.txt", "replace"))).code, "sandbox.host_service_error");
    assert.equal(readFileSync(sentinel, "utf8"), "untouched");
    unlinkSync(owned); writeFileSync(owned, "kept");
  }
  unlinkSync(owned); execFileSync("mkfifo", [owned]);
  assert.equal((await r.call(writeFile("forbidden", "notes.txt", "replace"))).code, "sandbox.host_service_error");
  unlinkSync(owned); writeFileSync(owned, "kept");
  for (const path of ["../sentinel", "/etc/hosts", "undeclared.txt", `../../${besideId}/files/notes.txt`]) assert.equal((await r.call(writeFile("forbidden", path))).code, "sandbox.host_service_error");
  assert.equal(readFileSync(otherFile, "utf8"), "beside");
  assert.equal((await r.call(writeFile("x".repeat(256 * 1024 + 1), "notes.txt", "replace"))).code, "sandbox.owner_file_too_large");
  assert.equal(readFileSync(owned, "utf8"), "kept");
  await r.control("uninstall", true); await r.install(pkg); await approve();
  assert.equal(Buffer.from((await r.query({ op: "files.read" })).data_base64, "base64").toString(), "kept");
  const installId = (await r.installation()).install_id;
  const root = r.ownerFiles(installId), parent = dirname(root), moved = parent + "-held";
  mkdirSync(join(external, installId));
  renameSync(parent, moved); symlinkSync(external, parent);
  await assert.rejects(r.control("uninstall", false), { code: "plugin.declaration_invalid" });
  // The retired row stays listed with the clean-up still to do (BL-915); it is not an ordinary package or an enable target.
  const removed = (await r.pending())!; assert.equal(removed?.install_id, installId);
  assert.equal((await r.installation()).state, "uninstalled", "the project lists it only as retired, not as a running installation");
  await assert.rejects(r.control("enable"), { code: "plugin.state_invalid" });
  assert.equal(readFileSync(sentinel, "utf8"), "untouched");
  unlinkSync(parent); renameSync(moved, parent); await r.reopen();
  assert.equal((await r.pending())?.installation_generation, removed.installation_generation, "the same retired installation is retried after a restart");
  await r.control("uninstall", false);
  assert.equal(existsSync(root), false);
  assert.equal(readFileSync(otherFile, "utf8"), "beside");
  assert.equal(readFileSync(sentinel, "utf8"), "untouched");
});

test("RAC2865 RAC2870 the SDK and saved-package reader use one deterministic resource projection and reject altered names, permissions, slots or entries", () => {
  const { files, manifest } = packageFiles(newPublisher().identity, (f, m) => changeResources(f, m, { readonly: true }), { pluginId: ID });
  const pkg = readSandboxPackage(payloadOf(manifest, files));
  assert.deepEqual(sandboxOperationPermissions(pkg.contract.operations[0]!.effects), ["storage:private", DB[0], FILES[0]]);
  assert.equal(sandboxRequestedPermissions(pkg.permissions).includes(DB[1]!), false);
  for (const mutate of [
    (m: PluginManifest) => { m.databases!.home!.store_name = "arbitrary"; },
    (m: PluginManifest) => { m.databases!.home!.write_permission = DB[0]!; },
    (m: PluginManifest) => { m.databases!.home!.partition = "project"; },
    (m: PluginManifest) => { m.owner_files = { ...m.owner_files!, store_name: "other" }; },
    (m: PluginManifest) => { m.owner_files = { ...m.owner_files!, entries: [{ name: "..", kind: "directory" }] }; },
    (m: PluginManifest) => { m.owner_files = { ...m.owner_files!, entries: [...m.owner_files!.entries, m.owner_files!.entries[0]!] }; },
  ]) { const changed = structuredClone(manifest); mutate(changed); assert.throws(() => readSandboxPackage(payloadOf(changed, files)), { code: "plugin.declaration_invalid" }); }
});

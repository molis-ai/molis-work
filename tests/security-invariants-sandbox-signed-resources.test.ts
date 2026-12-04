import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import type { ActionCallContext, ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { homeIntegrationRegistry, connectorPluginSlotActions, CONNECTOR_MANAGEMENT_WRITE, pluginInstallActions, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { newPublisher, packageFiles, payloadOf, signedPackage } from "./fixtures/code-package.js";
import { fixture, mac, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { projectInstallation } from "./fixtures/signed-package-host.js";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { serveTestHost } from "./fixtures/test-home.js";
import { signedResourceHttps } from "./fixtures/signed-resource-https.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";

// A signed code package (`manifest.json` + `index.mjs`) installed into a project's partition, run in the Home's ExtensionHost like every
// plugin, with the Host's own resources: its library in the partition (`databases.partition`), its declared files (`owner_files`), a
// connection slot (`connections`) and the material readers. Every check below reads the real file, binding or TLS request.

const ID = "a2aa1b9f-b332-47fc-8eb9-68522bd71d77";
/** Another package beside ID: a UUID of its own, derived from what it is for. */
const idFor = (name: string) => testPluginUuid(`sandbox-signed-resources.${name}`);
const SCHEMA = "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE);";
/** Each package's own two actions: two packages in one partition never offer the same capability. */
const tagOf = (id: string) => "n" + createHash("sha256").update(id).digest("hex").slice(0, 8);
const LIST = (id = ID) => `fixture.${tagOf(id)}.list`, ADD = (id = ID) => `fixture.${tagOf(id)}.add`;
const DATABASE = ["notes:read", "notes:write"], FILES = ["owner-files:read", "owner-files:write"];
const MATERIALS = ["materials:read", "materials:fetch", "materials:fetch_local", "materials:original"];
const ALL = ["storage:private", ...DATABASE, ...FILES, "connections:use", ...MATERIALS];
/** The library's store: one per package, so two packages in one partition keep two files. */
const partitionStore = (id = ID) => "sbxdb-" + createHash("sha256").update(id).digest("hex").slice(0, 32);

/**
 * The code: each action runs one command against the Host's services and keeps (or returns) what it answered, or the refusal's code.
 */
const codeFor = (id: string) => `const LIST = ${JSON.stringify(LIST(id))}, ADD = ${JSON.stringify(ADD(id))};
async function execute(cmd, services, caller) {
  try {
    const db = services.database, files = services.ownerFiles, materials = services.materials;
    if (cmd.op === 'db.read') return db.all('SELECT text FROM notes ORDER BY id');
    if (cmd.op === 'db.write') return await db.transaction(() => caller.beforeEffect(), tx =>
      (cmd.statements ?? [{ sql: 'INSERT INTO notes(text) VALUES (?)', parameters: [cmd.text] }]).map(s => ({ changes: Number(tx.run(s.sql, s.parameters).changes) })));
    if (cmd.op === 'files.read') { const bytes = files.read(cmd.path ?? 'notes.txt'); return bytes && { data_base64: Buffer.from(bytes).toString('base64') }; }
    if (cmd.op === 'files.write') {
      await files.write(writer => { for (const change of cmd.changes) writer.writeFile(change.path, Buffer.from(change.data_base64, 'base64'), change.mode); });
      return 'written';
    }
    if (cmd.op === 'connection') return await services.connections.request(cmd.slot ?? 'github', { url: cmd.url ?? 'https://api.github.com/user', method: cmd.method ?? 'GET', ...(cmd.record ? { record_key: cmd.record } : {}) });
    if (cmd.op === 'connection.release') { await services.connections.release('github', 'record'); return 'released'; }
    if (cmd.op === 'material.read') return await materials.readDocuments([{ file_name: 'note.txt', data_base64: cmd.bytes }]);
    if (cmd.op === 'material.fetch') return await materials.readSource(cmd.url);
    if (cmd.op === 'material.local') return await materials.readLocalPage(cmd.url);
    if (cmd.op === 'material.claim') { await materials.claimOriginal(cmd.key); return 'claimed'; }
    if (cmd.op === 'material.original') return Array.from((await materials.readOriginal(cmd.key)).bytes);
    return 'unknown command';
  } catch (error) { return { code: error.code ?? 'error', message: error.message }; }
}
export default {
  start(context) {
    const services = context.services;
    return { kind: "app", views: [], actions: [
      { capability_id: LIST, version: 1, handle: async (caller, input) => [{ id: 'result',
        text: input.command ? JSON.stringify(await execute(JSON.parse(input.command), services, caller)) : (services.storage.get('result') ?? 'null') }] },
      { capability_id: ADD, version: 1, handle: async (caller, input) => { services.storage.set('result', JSON.stringify(await execute(JSON.parse(input.text), services, caller))); return true; } },
    ] };
  },
};
`;

interface ResourceOptions {
  /** The package's library in each partition it is installed in. */
  database?: { schema?: string };
  /** Its declared files. */
  files?: boolean;
  /** A connection slot and the material readers. */
  services?: boolean;
  binding?: "per_record";
  dependencies?: PluginManifest["dependencies"];
}

/** The package's Manifest: one read action and one write action, each with the permissions of the resources it reaches. */
function resources(manifest: PluginManifest, options: ResourceOptions): void {
  const note = { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"] };
  const reads = ["storage:private", ...options.database ? [DATABASE[0]!] : [], ...options.files ? [FILES[0]!] : [], ...options.services ? ["connections:use", "materials:read"] : []];
  const writes = ["storage:private", ...options.database ? DATABASE : [], ...options.files ? FILES : [], ...options.services ? ["connections:use", ...MATERIALS] : []];
  // An action that uses a connection waits on an outside service, so it runs concurrently and commits after `beforeEffect()`.
  const common = { scope: "project", audiences: ["user", "agent", "workflow", "mcp"], subject_kinds: [], ...options.services ? { scheduling: "concurrent" } : {} } as const;
  Object.assign(manifest, {
    permissions: [...new Set(writes)].map(permission => ({ permission, reason: "这个测试插件用它" })),
    actions: [
      { capability_id: LIST(manifest.plugin_uuid), version: 1, operation: "query", action: { ...common, title: "List notes", description: "Read what the plugin keeps.", kind: "query", effect: "read",
        permissions: reads, input_schema: { type: "object", properties: { command: { type: "string" } } }, output_schema: { type: "array", items: note } } },
      { capability_id: ADD(manifest.plugin_uuid), version: 1, operation: "command", action: { ...common, title: "Keep a note", description: "Run one command and keep its answer.", kind: "operation",
        effect: "local_write", permissions: writes, input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, output_schema: { type: "boolean" } } },
    ],
    ...options.database ? { databases: { partition: { store_name: partitionStore(manifest.plugin_uuid), version: 1, schema: options.database.schema ?? SCHEMA,
      read_permission: DATABASE[0], write_permission: DATABASE[1] } } } : {},
    ...options.files ? { owner_files: { store_name: "files", entries: [{ name: "notes.txt", kind: "file" }, { name: "data", kind: "directory" }], read_permission: FILES[0], write_permission: FILES[1] } } : {},
    ...options.services ? { connections: { slots: [{ slot_id: "github", service_id: "github", reason: "查看本人账号", ...options.binding ? { binding: options.binding } : {} }] } } : {},
    ...options.dependencies ? { dependencies: options.dependencies } : {},
  });
}
const resourcePackage = (publisher: ReturnType<typeof newPublisher>, options: ResourceOptions & { id?: string }, change?: (manifest: PluginManifest) => void) =>
  signedPackage(publisher, (files, manifest) => { files[PLUGIN_PACKAGE_FILES.entry] = codeFor(manifest.plugin_uuid); resources(manifest, options); change?.(manifest); },
    { pluginId: options.id ?? ID });
/** A package with its own files and, with `services`, a connection slot and the material readers. */
const bundle = (publisher = newPublisher(), options: { id?: string; services?: boolean; binding?: "per_record" } = {}) =>
  resourcePackage(publisher, { files: true, services: options.services, binding: options.binding, id: options.id });
/** A package with its own library in each partition it is installed in. */
const partitionBundle = (publisher = newPublisher(), options: { id?: string; schema?: string; dependencies?: PluginManifest["dependencies"] } = {}, change?: (manifest: PluginManifest) => void) =>
  resourcePackage(publisher, { id: options.id, database: { schema: options.schema }, ...options.dependencies ? { dependencies: options.dependencies } : {} }, change);

/** The same partition package left unsigned, as a packer hands it over: nothing has parsed its Manifest before the install preview does. */
const unsignedPartitionBundle = (publisher: ReturnType<typeof newPublisher>, options: { id: string; schema: string }) => {
  const { files, manifest } = packageFiles(publisher.identity, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = codeFor(manifest.plugin_uuid); resources(manifest, { id: options.id, database: { schema: options.schema } });
  }, { pluginId: options.id });
  return { payload: payloadOf(manifest, files), signature: null, publisher_key: null };
};

const writeFile = (text: string, path = "notes.txt", mode = "create") => ({ op: "files.write", changes: [{ path, data_base64: Buffer.from(text).toString("base64"), mode }] });


/** Calls one of the package's actions the way any caller does: found in the project's action catalog. */
async function invokeAction(client: ActionClient, caller: ActionCallContext, pluginId: string, capability: string, input: unknown) {
  const view = (await operationsOf(client, caller, pluginId)).find(item => item.capability_id === capability);
  assert.ok(view, `${capability} is offered`);
  return client.invoke(caller, { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id }, input);
}

async function partitionRig(t: TestContext) {
  const h = await fixture(t);
  let served = await serveTestHost(null, { home: h.home, host: h.host });
  t.after(() => served.close());
  const projects = [await served.createProject("Partition library"), await served.createProject("Another partition")];
  const at = (index = 0) => { const project = projects[index]!; return { project, client: h.host.actionClient(project.reference), who: { ...person(project.project_id), permissions: [...person(project.project_id).permissions, ...ALL] } as ActionCallContext }; };
  const install = async (pkg: ReturnType<typeof partitionBundle>, index = 0) => {
    const { client, who } = at(index);
    const preview = await client.invoke(who, ref(pluginInstallActions.preview), { bundle: pkg }) as { preview_id: string; runtime_scope: string };
    await client.invoke(who, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
    return preview;
  };
  /** Runs a command in the package's read action, which answers with what it got. */
  const query = async (command?: Record<string, unknown>, id = ID, index = 0) => {
    const { client, who } = at(index);
    const [row] = await invokeAction(client, who, id, LIST(id), command ? { command: JSON.stringify(command) } : {}) as Array<{ text: string }>;
    return JSON.parse(row!.text);
  };
  /** Runs a command in the package's write action, then reads what it kept of the answer. */
  const call = async (command: Record<string, unknown>, id = ID, index = 0, extra: Partial<ActionCallContext> = {}) => {
    const { client } = at(index), who = { ...at(index).who, ...extra };
    await invokeAction(client, who, id, ADD(id), { text: JSON.stringify(command) }); return query(undefined, id, index);
  };
  /** The installation as the project's 插件 list shows it. */
  const installation = async (id = ID, index = 0) => {
    const { client, who } = at(index);
    const { plugins } = await client.invoke(who, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; install_id: string; installation_generation: string; state: string }> };
    return plugins.find(plugin => plugin.plugin_id === id)!;
  };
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
  return { h, install, query, call, control, library, projects, deleteProject, installation, ownerFiles, pending, origin: () => served.origin,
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
  assert.equal((await r.query({ op: "db.write", text: "query cannot borrow write" })).code, "actions.forbidden", "a read action cannot borrow the write permission");
  const { client, who } = { client: r.h.host.actionClient(r.projects[0]!.reference), who: { ...person(r.projects[0]!.project_id), permissions: [] as string[] } };
  // Found as the person who may write sees it; called by one who may not.
  const available = await operationsOf(client, { ...who, permissions: ALL }, ID), write = available.find(view => view.capability_id === ADD())!;
  await assert.rejects(client.invoke(who, { capability_id: write.capability_id, version: write.version, provider_id: write.provider.provider_id }, { text: JSON.stringify({ op: "db.write", text: "caller lacks write" }) }));
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "one" }]);
  const second = idFor("second"); await r.install(partitionBundle(publisher, { id: second }));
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
  const homeScoped = partitionBundle(publisher, { id: idFor("home") }, manifest => { manifest.runtime = { scope: "home" }; });
  await assert.rejects(r.install(homeScoped), (error: { code?: string }) => ["plugin.declaration_invalid", "plugin.home_scope_unavailable"].includes(error.code ?? ""));
  // Nor does a package get a library in the Home: its preview refuses a `databases.home` declaration, so one never installs to run nowhere
  // (user 2026-11-29).
  const homeLibrary = partitionBundle(publisher, { id: idFor("homelib") }, manifest => { manifest.databases = { home: { ...manifest.databases!.partition! } }; });
  await assert.rejects(r.install(homeLibrary), { code: "plugin.declaration_invalid" });
  assert.equal(existsSync(homeSqlitePath(r.h.home, partitionStore(idFor("homelib")))), false, "a refused Home library leaves no file");
  // DDL that reaches outside its own file is refused at preview, before any record of the package exists: the preview's Manifest parse
  // reads the DDL, so the package never gets as far as a library.
  await assert.rejects(r.install(unsignedPartitionBundle(publisher, { id: idFor("bad"), schema: "CREATE TABLE own(id); ATTACH DATABASE '/tmp/forbidden' AS other;" })), { code: "plugin.manifest_invalid", message: /ATTACH DATABASE/u });
  assert.equal(existsSync("/tmp/forbidden"), false);
  await assert.rejects(r.install(partitionBundle(publisher, { id: idFor("foreign"), schema: "CREATE TABLE own(id REFERENCES project_root(project_id));" })), { code: "plugin.project_database.declaration_invalid" });
  for (const id of [idFor("home"), idFor("bad"), idFor("foreign")]) assert.equal(existsSync(r.library(id)), false, `${id} left no library`);
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "one" }]);
});

test("B27-UN-02 S-94 keeping data keeps the package's partition library; discarding removes it and its side files, and another package's library is untouched (batch 109-3)", mac, async t => {
  const r = await partitionRig(t), publisher = newPublisher(), pkg = partitionBundle(publisher), second = idFor("second");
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

test("RAC2867 a true signed partition transaction rolls back a real COMMIT refusal, and the next transaction commits on its own (batch 109-3)", mac, async t => {
  const r = await partitionRig(t);
  await r.install(partitionBundle(newPublisher(), { schema: "CREATE TABLE parents(id INTEGER PRIMARY KEY); CREATE TABLE notes(id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE, parent INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED);" }));
  const refusal = await r.call({ op: "db.write", statements: [
    { sql: "INSERT INTO notes(text) VALUES ('rolled back with COMMIT')", parameters: [] },
    { sql: "INSERT INTO notes(text,parent) VALUES ('deferred refusal',42)", parameters: [] },
  ] });
  assert.equal(refusal.code, "ERR_SQLITE_ERROR", "the plugin is handed SQLite's own refusal of the COMMIT");
  assert.match(refusal.message, /FOREIGN KEY/iu);
  assert.deepEqual(await r.query({ op: "db.read" }), [], "the successful first statement rolled back with the refused COMMIT");
  await r.call({ op: "db.write", text: "independent next" });
  assert.deepEqual(await r.query({ op: "db.read" }), [{ text: "independent next" }]);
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
    for (const entry of args[0]) seen.add(entry.definition.manifest.plugin_uuid);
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
  const r = await partitionRig(t), publisher = newPublisher(), dependency = idFor("dependency");
  const [first, second] = r.projects.map(project => project.project_id) as [string, string];
  await r.install(partitionBundle(publisher, { id: dependency }), 1);
  assert.equal(membersOf(r.h.home, first).includes(dependency), false);
  const inbox = "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", OPTIONAL_DEPENDENCY = "5d2a9c1e-7b3f-4e8a-9c6d-2f1e0a3b4c5d";
  const withDependencies = partitionBundle(publisher, { dependencies: [{ plugin_uuid: dependency, enable_with: true, reason: "keeps the notes it reads" },
    { plugin_uuid: inbox, enable_with: true, reason: "puts notes in the inbox" }, { plugin_uuid: OPTIONAL_DEPENDENCY, optional: true, reason: "not enabled with it" }] });
  await r.install(withDependencies);
  const members = membersOf(r.h.home, first);
  assert.ok(members.includes(ID));
  assert.ok(members.includes(dependency), "the installed package marked enable_with is enabled in the same partition");
  assert.ok(members.includes("inbox"), "a built-in marked enable_with is enabled under its catalog key");
  assert.equal(members.includes(OPTIONAL_DEPENDENCY), false, "a dependency without enable_with is not");
  assert.deepEqual(await r.query({ op: "db.read" }, dependency), [], "the dependency now runs here, over this partition's own library");
  assert.equal(membersOf(r.h.home, second).includes(ID), false, "nothing is enabled anywhere else");
});

test("109-3 user decision (3): a signed integration package's sources belong to its installation, and each partition where it is enabled binds them through its own instance", mac, async t => {
  const r = await partitionRig(t), pkg = integrationPackage(newPublisher()), pluginId = pkg.payload.manifest.plugin_uuid, integration = "example-feed";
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

test("RAC2868 true signed slots use the person's existing service binding over controlled HTTPS, and materials read/fetch/local/original retain their real Host gates", mac, async t => {
  // Batch 109-3: the package is installed into a project and runs in that partition; its slot is the installation's (Home level, S-95).
  const tls = await signedResourceHttps(t), r = await partitionRig(t), publisher = newPublisher();
  // Installing granted every permission the package declares: its slot, materials and files need no further step.
  await r.install(bundle(publisher, { services: true }));
  const installId = (await r.installation()).install_id;
  // The person picks the account in the project the package is installed in; the binding itself is the installation's.
  const manage = { ...person(r.projects[0]!.project_id), permissions: [CONNECTOR_MANAGEMENT_WRITE] }, managing = r.h.host.actionClient(r.projects[0]!.reference);
  const connection = withConnectorConnections(r.h.home, store => store.createToken({ serviceId: "github", displayName: "Isolated GitHub", token: "dummy-t397-resource-credential" }));
  await managing.invoke(manage, ref(connectorPluginSlotActions.bind), {
    install_id: installId, plugin_id: ID, slot_id: "github", service_id: "github", connection_id: connection.connection_id });
  await assert.rejects(managing.invoke(manage, ref(connectorPluginSlotActions.bind), {
    install_id: installId, plugin_id: ID, slot_id: "github", service_id: "gmail", connection_id: connection.connection_id }), { code: "connector.plugin_slots.slot_undeclared" });
  const result = await r.query({ op: "connection" });
  assert.equal(result.authenticated, true, JSON.stringify(result)); assert.equal(JSON.parse(result.body).login, "resource-user");
  assert.equal(tls.seen.at(-1)!.authorized, true); assert.doesNotMatch(JSON.stringify(result), /dummy-t397-resource-credential|set-cookie/u);
  const sent = tls.seen.length;
  for (const [command, code] of [[{ op: "connection", slot: "wrong" }, "plugin.connections_slot_undeclared"], [{ op: "connection", method: "POST" }, "plugin.connections_read_only"],
    [{ op: "connection", url: "https://outside.t397.example/" }, "connector.plugin_requests.origin_refused"], [{ op: "connection.release" }, "plugin.connections_release_unsupported"]] as const) {
    assert.equal((await r.query(command)).code, code, JSON.stringify(command)); assert.equal(tls.seen.length, sent);
  }
  assert.equal((await r.query({ op: "connection", url: "https://api.github.com/large" })).code, "connector.plugin_requests.too_large", "an answer over the limit is not handed back");
  const words = "Text supplied by the signed package and read by the Host's document service.";
  assert.match(JSON.stringify(await r.query({ op: "material.read", bytes: Buffer.from(words).toString("base64") })), /Text supplied by the signed package/u);
  assert.match(JSON.stringify(await r.call({ op: "material.fetch", url: "https://docs.t397.example/article" })), /real article served through TLS/u);
  // A source is read from any public address (decision 70: no list of domains); one that does not answer, or a redirect to one, fails and hands back nothing.
  for (const url of ["https://outside.t397.example/", "https://docs.t397.example/redirect"]) {
    const failed = await r.call({ op: "material.fetch", url });
    assert.ok(failed.code, url + ": " + JSON.stringify(failed)); assert.doesNotMatch(JSON.stringify(failed), /real article served through TLS/u);
  }
  const local = createServer((_request, response) => response.end(`<article>${tls.article}</article>`));
  await new Promise<void>(resolve => local.listen(0, "127.0.0.1", resolve));
  t.after(() => { local.closeAllConnections(); return new Promise<void>(resolve => local.close(() => resolve())); });
  const address = local.address(); assert.ok(address && typeof address === "object");
  assert.match(JSON.stringify(await r.call({ op: "material.local", url: `http://127.0.0.1:${address.port}/` })), /real article served through TLS/u);
  assert.equal((await r.call({ op: "material.local", url: r.origin() + "/" })).code, "material.local_page.own_endpoint", "the Host's own address is not a local page");
  assert.equal((await r.call({ op: "material.claim", key: "missing-offer" })).code, "plugin.materials_original_not_offered");
  const offered = join(r.h.home, "offered.txt"); writeFileSync(offered, "original only for this installation");
  assert.equal(await r.call({ op: "material.claim", key: "original" }, ID, 0, { original_file: { path: offered, install_id: installId } } as Partial<ActionCallContext>), "claimed");
  assert.equal(Buffer.from(await r.call({ op: "material.original", key: "original" })).toString(), "original only for this installation");
  await r.reopen();
  assert.equal(Buffer.from(await r.call({ op: "material.original", key: "original" })).toString(), "original only for this installation");
  const isolated = idFor("recordslot");
  await r.install(bundle(publisher, { id: isolated, services: true, binding: "per_record" }));
  // Its per-record slot has no account for this record: the request goes out with none (S-71), never with the person's account bound above.
  const unbound = await r.call({ op: "connection", record: "record" }, isolated);
  assert.equal(unbound.authenticated, false); assert.equal(tls.seen.at(-1)!.authorized, false);
  assert.doesNotMatch(JSON.stringify(unbound), /dummy-t397-resource-credential/u);
  assert.equal((await r.call({ op: "material.original", key: "original" }, isolated)).code, "material.original.not_registered", "another installation cannot read this one's original");
});

test("RAC2869 true signed owner files survive keep/reinstall; links, traversal and oversize never change an external file, and discard cleanup can be retried", mac, async t => {
  // Batch 109-3: installed into a project, the package's files are in that partition (`<partition root>/plugin-files/<installation>/files/`).
  const r = await partitionRig(t), publisher = newPublisher(), pkg = bundle(publisher);
  await r.install(pkg);
  assert.equal(await r.call(writeFile("kept")), "written");
  assert.equal(Buffer.from((await r.query({ op: "files.read" })).data_base64, "base64").toString(), "kept");
  const beside = idFor("files-beside");
  await r.install(bundle(publisher, { id: beside })); await r.call(writeFile("beside"), beside);
  const besideId = (await r.installation(beside)).install_id;
  const otherFile = join(r.ownerFiles(besideId), "files", "notes.txt");
  const external = mkdtempSync(join(tmpdir(), "t397-outside-")); t.after(() => rmSync(external, { recursive: true, force: true }));
  const sentinel = join(external, "sentinel"); writeFileSync(sentinel, "untouched");
  const owned = join(r.ownerFiles((await r.installation()).install_id), "files", "notes.txt");
  for (const link of [() => symlinkSync(sentinel, owned), () => linkSync(sentinel, owned)]) {
    unlinkSync(owned); link();
    assert.equal((await r.call(writeFile("forbidden", "notes.txt", "replace"))).code, "host.owner_file_unsafe", "a link in place of the file is refused");
    assert.equal(readFileSync(sentinel, "utf8"), "untouched");
    unlinkSync(owned); writeFileSync(owned, "kept");
  }
  unlinkSync(owned); execFileSync("mkfifo", [owned]);
  assert.equal((await r.call(writeFile("forbidden", "notes.txt", "replace"))).code, "host.owner_file_unsafe", "a fifo in place of the file is refused");
  unlinkSync(owned); writeFileSync(owned, "kept");
  for (const path of ["../sentinel", "/etc/hosts", "undeclared.txt", `../../${besideId}/files/notes.txt`]) assert.equal((await r.call(writeFile("forbidden", path))).code, "host.owner_file_invalid", path);
  assert.equal(readFileSync(otherFile, "utf8"), "beside");
  // A plugin's own files have no size limit (decision 70): a large write is kept like any other.
  assert.equal(await r.call(writeFile("x".repeat(256 * 1024 + 1), "notes.txt", "replace")), "written");
  assert.equal(statSync(owned).size, 256 * 1024 + 1);
  assert.equal(await r.call(writeFile("kept", "notes.txt", "replace")), "written");
  assert.equal(readFileSync(owned, "utf8"), "kept");
  await r.control("uninstall", true); await r.install(pkg);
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


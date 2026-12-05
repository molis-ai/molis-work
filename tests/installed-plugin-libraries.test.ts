import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomePluginDatabaseDeclaration, PluginDatabase, PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, MolisWorkUninstallService, MolisWorkWebServiceManager, RuntimeIntegrationService, createHomeSnapshot, createPluginPlatform, restoreHomeSnapshot,
  seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// specs/archive/repository-anti-corruption/slices/pg022-manifest-declarations.md, P1b: a plugin the Host did not ship, run by the Host, gets the
// library its Manifest declares (`databases.home`) under a ledger in the Home. The file is `<Home>/libraries/<plugin_uuid>.db`, named by the
// UUID of the install record and nothing the plugin chooses; the Home holds one install record per UUID, so there is no name to take.

const STORAGE = { permission: "storage:private", reason: "插件把自己的数据存进 Home 里它自己的库" } as const;
const READ = { permission: "ledgerprobe:read", reason: "读自己的库" } as const;
const WRITE = { permission: "ledgerprobe:write", reason: "写自己的库" } as const;
const GRANTS = [STORAGE.permission, READ.permission, WRITE.permission];
const LIBRARY: HomePluginDatabaseDeclaration = { version: 1, read_permission: READ.permission, write_permission: WRITE.permission,
  schema: "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);" };
const LEDGER = join("plugin-libraries", "plugin-libraries.db");

interface ProbeOptions {
  name?: string;
  signature?: string;
  version?: string;
  library?: Partial<HomePluginDatabaseDeclaration>;
}

/** An installed plugin (not on any start list): one write action over its library; it keeps the services it was started with. */
function probe(options: ProbeOptions = {}) {
  const { name = "ledgerprobe", signature = "publisher-one", version = "1.1.0", library = {} } = options;
  const id = testPluginUuid(`com.example.${name}`);
  const shape = { scope: "project" as const, audiences: ["user" as const], permissions: [], subject_kinds: [] };
  const note: ActionDefinition<{ text: string }, string> = { capability_id: `${id}.note`, version: 1, operation: "command",
    action: { ...shape, title: "记一行", description: "把一行字写进插件自己的库", kind: "operation", effect: "local_write",
      input_schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } }, output_schema: { type: "string" } } };
  const started: Array<PluginHostServices | undefined> = [];
  const manifest: PluginManifest = { plugin_uuid: id, version, name: id, kind: "app",
    publisher: { publisher_id: "molis", signature }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [STORAGE, READ, WRITE], capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    actions: [note], databases: { home: { ...LIBRARY, ...library } },
    upgrade_compatibility: { compatible_from_versions: Array.from({ length: 12 }, (_, minor) => `1.${minor}.0`).filter(earlier => Number(earlier.split(".")[1]) < Number(version.split(".")[1])), migratable_from_versions: [] } };
  const definition: PluginDefinition = { manifest, async start(context) {
    started.push(context.services);
    return { kind: "app", views: [], actions: [{ ...note, handle: () => "stored" }] };
  } };
  return { definition, id, started, database: (): PluginDatabase => started.at(-1)?.database ?? assert.fail("this start was given no services.database") };
}

function withDirectory(run: (directory: string) => Promise<void>) {
  return async () => {
    // The real path: the Home snapshot refuses a Home reached through a link (macOS puts tmpdir() under /var -> /private/var).
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "installed-plugin-libraries-")));
    try { await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
  };
}

/** A project's platform over a Home directory, with the Host's own store registry: only what the test is about differs. */
function platformIn(directory: string) {
  const file = join(mkdtempSync(join(directory, "board-")), "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const platform = createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    home: { directory, completeText: () => undefined } });
  return { store, platform };
}

type Item = ReturnType<typeof platformIn>;
const install = (item: Item, definition: PluginDefinition) => item.platform.runtime.install({ definition, deployment: "local", grants: GRANTS }).install.install_id;
/** Install and start; resolves with the install id. */
async function run(item: Item, definition: PluginDefinition) {
  const installId = install(item, definition);
  await item.platform.runtime.start(installId);
  return installId;
}
/** Install and start, expecting the start to be refused; resolves with the code the Runtime's record keeps. */
async function refused(item: Item, definition: PluginDefinition) {
  const installId = install(item, definition);
  await assert.rejects(item.platform.runtime.start(installId), /启动失败/u);
  return item.platform.runtime.get(installId).last_error_code;
}

const libraryFile = (home: string, uuid: string) => join(home, "libraries", `${uuid}.db`);
function read<T>(file: string, query: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return query(db); } finally { db.close(); }
}
const ledgerRows = (home: string) => existsSync(join(home, LEDGER))
  ? read(join(home, LEDGER), db => db.prepare("SELECT plugin_id, publisher_signature, version FROM plugin_home_libraries ORDER BY plugin_id").all().map(row => ({ ...row })))
  : [];
const notes = (home: string, uuid: string) => read(libraryFile(home, uuid), db => db.prepare("SELECT text FROM notes ORDER BY id").all().map(row => (row as { text: string }).text));
const noteInto = (database: PluginDatabase, text: string) => database.transaction(async () => {}, tx => tx.run("INSERT INTO notes (text) VALUES (?)", [text]));

test("RAC-315 an installed plugin the Host runs gets the library its Manifest declares: made when it starts at libraries/<plugin_uuid>.db, recorded in the ledger under its install record's UUID, usable, and the same rows when the plugin is installed and started again", withDirectory(async directory => {
  const first = platformIn(directory), plugin = probe();
  try {
    await run(first, plugin.definition);
    assert.equal(plugin.started.length, 1);
    await noteInto(plugin.database(), "一行");
    assert.deepEqual(notes(directory, plugin.id), ["一行"]);
    assert.equal(read(libraryFile(directory, plugin.id), db => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version), 1);
    assert.deepEqual(ledgerRows(directory), [{ plugin_id: plugin.id, publisher_signature: "publisher-one", version: 1 }], "the ledger's row is the install record's UUID and publisher");
    assert.equal(statSync(join(directory, LEDGER)).mode & 0o777, 0o600);
    assert.equal(statSync(join(directory, "plugin-libraries")).mode & 0o777, 0o700);
  } finally { first.store.close(); }
  const second = platformIn(directory), again = probe();
  try {
    await run(second, again.definition);
    assert.deepEqual(again.database().all("SELECT text FROM notes").map(row => ({ ...row })), [{ text: "一行" }], "the same plugin opens the library again with its rows");
    assert.equal(ledgerRows(directory).length, 1, "one row for the plugin, not one per start");
  } finally { second.store.close(); }
}));

// A library is named for its UUID alone, so the publisher is what tells one plugin's library from a lookalike's. The Runtime refuses another
// publisher's package under a UUID while that one is installed or kept its data (S-46, S-75); one left behind by an uninstall that kept no data
// stays the first publisher's in the ledger, and opening it is refused (`publisher_mismatch`).
test("RAC-316 S-46 another publisher's plugin with the same UUID never gets the library the ledger gave the first: refused at install while the first is installed or kept its data, refused the library the first left behind; it runs nothing, and the rows and the ledger row are as they were", withDirectory(async directory => {
  const item = platformIn(directory), owner = probe(), lookalike = probe({ signature: "publisher-two" });
  try {
    const ownerInstall = await run(item, owner.definition);
    await noteInto(owner.database(), "first");
    const before = ledgerRows(directory);
    assert.throws(() => install(item, lookalike.definition), { code: "plugin.definition_conflict", message: /另一个发布者装上了/u }, "refused while the first is installed");
    await item.platform.runtime.uninstall(ownerInstall, { retain_private_data: true });
    assert.throws(() => install(item, lookalike.definition), { code: "plugin.definition_conflict", message: /卸载时保留的数据/u }, "refused while the first's kept data is there");
    assert.equal(item.platform.runtime.list().some(record => record.publisher_signature === "publisher-two"), false, "no record was written for it");
    await run(item, owner.definition);
    await noteInto(owner.database(), "second");
    // A project's uninstall does not remove a Home library, so the ledger still names the first publisher for this UUID.
    await item.platform.runtime.uninstall(ownerInstall, { retain_private_data: false });
    assert.equal(await refused(item, lookalike.definition), "plugin.home_database.publisher_mismatch");
    assert.equal(lookalike.started.length, 0, "the lookalike's code never ran, so it read and wrote nothing");
    assert.deepEqual(notes(directory, owner.id), ["first", "second"]);
    assert.deepEqual(ledgerRows(directory), before);
  } finally { item.store.close(); }
}));

// Another publisher's package under the UUID that declares no library may be installed beside the first, but a version of it that starts
// declaring one is refused while the first is installed or kept its data, and an uninstall of it that keeps nothing leaves the first's library.
test("RAC-316 S-46 another publisher's plugin with the same UUID that declares no library is refused a version that declares one, while the first is installed or kept its data, and its uninstall leaves the first's library and ledger row", withDirectory(async directory => {
  const item = platformIn(directory), owner = probe(), upgraded = probe({ signature: "publisher-two", version: "1.2.0" });
  const bare = probe({ signature: "publisher-two" }).definition;
  const lookalike: PluginDefinition = { ...bare, manifest: (({ databases: _, ...rest }) => rest)(bare.manifest) };
  try {
    const ownerInstall = await run(item, owner.definition);
    await noteInto(owner.database(), "first");
    const before = ledgerRows(directory);
    const peer = install(item, lookalike);
    assert.notEqual(peer, ownerInstall, "two signatures, two installations");
    const upgradeRefused = async (message: RegExp) => {
      const records = item.platform.runtime.list();
      await assert.rejects(item.platform.runtime.upgrade({ install_id: peer, definition: upgraded.definition, grants: GRANTS }), { code: "plugin.definition_conflict", message });
      assert.deepEqual(item.platform.runtime.list(), records, "the refused version change writes nothing");
      assert.equal(upgraded.started.length, 0, "its code never ran");
    };
    await upgradeRefused(/另一个发布者装上了/u);
    await item.platform.runtime.uninstall(ownerInstall, { retain_private_data: true });
    await upgradeRefused(/卸载时保留的数据/u);
    await item.platform.runtime.uninstall(peer, { retain_private_data: false });
    assert.deepEqual(notes(directory, owner.id), ["first"]);
    assert.deepEqual(ledgerRows(directory), before);
    await run(item, owner.definition);
    assert.deepEqual(owner.database().all("SELECT text FROM notes").map(row => ({ ...row })), [{ text: "first" }], "the first publisher opens its library again with its rows");
  } finally { item.store.close(); }
}));

test("RAC-316 S-46 a library is its install record's UUID's and nothing else's: another installed plugin that calls itself by the owner's UUID gets its own library, never the owner's rows or ledger row", withDirectory(async directory => {
  const item = platformIn(directory), owner = probe(), other = probe({ name: "otherprobe" });
  try {
    await run(item, owner.definition);
    await noteInto(owner.database(), "first");
    const spoof: PluginDefinition = { ...other.definition, manifest: { ...other.definition.manifest, name: owner.id } };
    await run(item, spoof);
    await noteInto(other.database(), "other's");
    assert.notEqual(other.id, owner.id);
    assert.deepEqual(notes(directory, owner.id), ["first"], "the owner's library holds only the owner's rows");
    assert.deepEqual(notes(directory, other.id), ["other's"], "the other plugin's rows are in the library its own UUID names");
    assert.deepEqual(ledgerRows(directory).map(row => row.plugin_id).sort(), [owner.id, other.id].sort(), "one ledger row per install record's UUID");
    await noteInto(owner.database(), "second");
    assert.deepEqual(notes(directory, owner.id), ["first", "second"]);
  } finally { item.store.close(); }
}));

test("RAC-317 the publisher of an install cannot be changed: an upgrade to another publisher's definition under the same install id is refused by the Runtime, and the ledger and the library are as they were", withDirectory(async directory => {
  const item = platformIn(directory), owner = probe();
  try {
    const installId = await run(item, owner.definition);
    await noteInto(owner.database(), "kept");
    const signature = item.platform.runtime.get(installId).publisher_signature;
    const other = probe({ signature: "publisher-two", version: "1.2.0" });
    await assert.rejects(item.platform.runtime.upgrade({ install_id: installId, definition: other.definition, grants: GRANTS }), /同一插件和发布者签名/u);
    assert.equal(other.started.length, 0);
    assert.equal(item.platform.runtime.get(installId).publisher_signature, signature);
    assert.deepEqual(ledgerRows(directory), [{ plugin_id: owner.id, publisher_signature: "publisher-one", version: 1 }]);
    assert.deepEqual(notes(directory, owner.id), ["kept"]);
  } finally { item.store.close(); }
}));

test("RAC-318 a library file at the UUID's path that no ledger row made is not taken over: the plugin is refused, its code never runs, and the file is left as it was", withDirectory(async directory => {
  const item = platformIn(directory), stray = probe({ name: "stray" });
  try {
    mkdirSync(join(directory, "libraries"), { recursive: true });
    writeFileSync(libraryFile(directory, stray.id), "somebody's file\n");
    assert.equal(await refused(item, stray.definition), "plugin.home_database.object_taken");
    assert.equal(stray.started.length, 0, "the plugin's code never ran");
    assert.equal(readFileSync(libraryFile(directory, stray.id), "utf8"), "somebody's file\n");
    assert.deepEqual(ledgerRows(directory), [], "the refusal wrote no row");
  } finally { item.store.close(); }
}));

test("RAC-319 a library is opened only as the ledger recorded it: another version or other tables is refused and the library is left as it was; a first open that fails leaves no row and no file, so the fixed plugin opens", withDirectory(async directory => {
  const item = platformIn(directory), owner = probe();
  try {
    await run(item, owner.definition);
    await noteInto(owner.database(), "kept");
    await item.platform.runtime.stop(item.platform.runtime.list()[0]!.install_id);
    let n = 0;
    for (const [label, library, code] of [
      ["version", { version: 2 }, "plugin.home_database.version_mismatch"],
      ["tables", { schema: `${LIBRARY.schema} CREATE TABLE extra (id INTEGER PRIMARY KEY);` }, "plugin.home_database.shape_mismatch"],
    ] as const) {
      const installId = item.platform.runtime.list()[0]!.install_id;
      await item.platform.runtime.uninstall(installId, { retain_private_data: true });
      n += 1;
      const changed = probe({ version: `1.${n + 1}.0`, library });
      assert.equal(await refused(item, changed.definition), code, label);
      assert.equal(changed.started.length, 0, `${label}: the plugin's code never ran`);
      assert.deepEqual(notes(directory, owner.id), ["kept"], label);
      assert.deepEqual(ledgerRows(directory), [{ plugin_id: owner.id, publisher_signature: "publisher-one", version: 1 }], label);
    }

    const broken = probe({ name: "broken", library: { schema: "CREATE TABLE (" } });
    const code = await refused(item, broken.definition);
    assert.notEqual(code, "plugin.home_database.object_taken");
    assert.equal(existsSync(libraryFile(directory, broken.id)), false, "the file the failed open made is gone");
    assert.deepEqual(ledgerRows(directory).map(row => row.plugin_id), [owner.id], "and no row was kept");
    const fixed = probe({ name: "broken", version: "1.2.0" });
    await item.platform.runtime.uninstall(item.platform.runtime.list().find(record => record.plugin_id === broken.id)!.install_id, { retain_private_data: true });
    await run(item, fixed.definition);
    await noteInto(fixed.database(), "fixed");
    assert.deepEqual(notes(directory, fixed.id), ["fixed"]);
  } finally { item.store.close(); }
}));

test("RAC-320 an installed plugin's library is declared the way a shipped one is, and the Manifest's permissions are checked before anything is made", withDirectory(async directory => {
  const item = platformIn(directory);
  try {
    assert.throws(() => install(item, { ...probe({ name: "noperm" }).definition, manifest: { ...probe({ name: "noperm" }).definition.manifest, permissions: [STORAGE, READ] } }),
      { code: "plugin.manifest_invalid" }, "a Manifest that does not list the write permission does not install");
    assert.equal(existsSync(join(directory, "libraries")), false, "nothing was made");
  } finally { item.store.close(); }
}));

test("PLIB-16 a Home snapshot carries an installed plugin's library at libraries/<plugin_uuid>.db: rows written after the snapshot are gone after the restore, and the same plugin opens the restored library with its own rows", withDirectory(async directory => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), "installed-plugin-libraries-snapshot-"))), snapshot = join(area, "snapshot");
  try {
    const first = platformIn(directory), plugin = probe();
    try {
      await run(first, plugin.definition);
      await noteInto(plugin.database(), "保留");
    } finally { first.store.close(); }
    assert.equal((await createHomeSnapshot({ homeDirectory: directory, destination: snapshot })).status, "created");
    assert.ok(existsSync(join(snapshot, "data", "libraries", `${plugin.id}.db`)), "the snapshot holds the library under its UUID");
    const later = platformIn(directory), again = probe();
    try {
      await run(later, again.definition);
      await noteInto(again.database(), "备份之后");
    } finally { later.store.close(); }
    assert.deepEqual(notes(directory, plugin.id), ["保留", "备份之后"]);
    assert.equal((await restoreHomeSnapshot({ homeDirectory: directory, source: snapshot })).status, "restored");
    assert.deepEqual(notes(directory, plugin.id), ["保留"], "the library is back as the snapshot had it");
    const restored = platformIn(directory), same = probe();
    try {
      await run(restored, same.definition);
      assert.deepEqual(same.database().all("SELECT text FROM notes").map(row => ({ ...row })), [{ text: "保留" }], "the plugin opens its restored library");
      assert.equal(ledgerRows(directory).length, 1, "the ledger came back with the library");
    } finally { restored.store.close(); }
  } finally { rmSync(area, { recursive: true, force: true }); }
}));

test("RAC-321 uninstall --purge-user-data removes every plugin library in the Home with the libraries folder, and the ledger with them", withDirectory(async directory => {
  const item = platformIn(directory), plugin = probe();
  try { await run(item, plugin.definition); } finally { item.store.close(); }
  // The person's own home is outside the Home: an entry the Home does not own stops the purge (FIX19).
  const userHome = mkdtempSync(join(tmpdir(), "installed-plugin-libraries-user-"));
  const service = new MolisWorkUninstallService({ homeDirectory: directory, projects: { inspect: async () => ({ projects: [], conflict: null }), removeDemos: async () => {} },
    runtimeIntegrationService: new RuntimeIntegrationService({ homeDirectory: directory, userHomeDirectory: userHome,
      runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null } }),
    webServiceManager: new MolisWorkWebServiceManager({ homeDirectory: directory, userHomeDirectory: userHome, platform: "linux" }) });
  const listed = (await service.prepare({ purge_user_data: true })).changes.map(change => change.target);
  assert.ok(existsSync(libraryFile(directory, plugin.id)));
  assert.ok(listed.includes(join(directory, "libraries")), "the folder every plugin library is in");
  assert.ok(listed.includes(join(directory, "plugin-libraries")), "and the ledger itself");
  rmSync(userHome, { recursive: true, force: true });
}));

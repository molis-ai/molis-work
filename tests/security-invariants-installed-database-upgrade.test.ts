import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { newPublisher, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, signedPackage } from "./fixtures/code-package.js";
import { servicesCode } from "./fixtures/code-package-services.js";
import { homeSqlitePath, openOverviewIndex } from "@molis-ai/molis-work-storage";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";

const schema1 = "CREATE TABLE upgrade_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);";
const schema2 = "CREATE TABLE upgrade_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL, format TEXT NOT NULL DEFAULT 'plain');";
const sql = "ALTER TABLE upgrade_notes ADD COLUMN format TEXT NOT NULL DEFAULT 'plain';";
const mac = { skip: process.platform !== "darwin", timeout: 90_000 };
// Batch 109-3: an installed package's own tables are either in the project library (`databases.project`) or in its own library in each
// partition it runs in (`databases.partition`). Either way the installation is one row of the Home's one install table.
type Scope = "project" | "partition";

/**
 * The installed code package at `version`, keeping notes in its declared library. `database` replaces the declaration of the edition's
 * library (by default the first structure, version 1); `from` is the edition it says it can take over, by keeping the library as it is
 * (`compatible`) or by migrating it (`migratable`). Every migration here is refused before a check of the package's would run. A `listOnly`
 * edition offers no `add` and names itself in every row it lists, so a call can tell which edition answered it.
 */
function packageAt(publisher: ReturnType<typeof newPublisher>, scope: Scope, version: string, options: {
  database?: { store_name?: string; version: number; schema: string; upgrades?: Array<{ from: number; sql: string }> };
  from?: "compatible" | "migratable";
  listOnly?: boolean;
} = {}): PluginPackageBundle {
  const handle = scope === "partition" ? "database" : "project_database";
  return signedPackage(publisher, (files, manifest) => {
    const edition = options.listOnly ? `, edition: ${JSON.stringify(version)}` : "";
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({
      [PACKAGE_ACTIONS.list]: `return services.${handle}.all("SELECT id, text FROM upgrade_notes ORDER BY id").map(row => ({ id: String(row.id), text: String(row.text)${edition} }));`,
      ...options.listOnly ? {} : { [PACKAGE_ACTIONS.add]: `await services.${handle}.transaction(() => caller.beforeEffect(), tx => { tx.run("INSERT INTO upgrade_notes (text) VALUES (?)", [input.text]); }); return true;` },
    });
    if (options.listOnly) manifest.actions = manifest.actions?.filter(row => row.capability_id !== PACKAGE_ACTIONS.add);
    const declaration = { store_name: "upgrade-notes", version: 1, schema: schema1, ...options.database,
      read_permission: "storage:private", write_permission: "storage:private" };
    (manifest as { databases?: PluginManifest["databases"] }).databases = { [scope]: declaration } as PluginManifest["databases"];
    if (options.from) manifest.upgrade_compatibility = { [`${options.from}_from_versions`]: ["1.0.0"] } as PluginManifest["upgrade_compatibility"];
  }, { version });
}

function person(project: TestProject) {
  return { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management" as const, conversation_ref: "installed-upgrade", message_ref: "confirm" } };
}

async function install(home: TestHome, project: TestProject, bundle: PluginPackageBundle) {
  const client = home.host.actionClient(project.reference);
  const caller = person(project);
  const preview = await client.invoke(caller, pluginInstallActions.preview, { bundle }) as { preview_id: string };
  return client.invoke(caller, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
}

/** The file the package's tables are in: the project library, or the package's own library in this project's partition. */
function libraryFile(home: TestHome, project: TestProject, scope: Scope) {
  return scope === "project" ? project.database_path
    : join(partitionRoot(realpathSync(home.home), project.project_id), "libraries", "upgrade-notes.db");
}

function readDatabase(home: TestHome, project: TestProject, scope: Scope, query: string) {
  const db = new DatabaseSync(libraryFile(home, project, scope), { readOnly: true });
  try { return db.prepare(query).all().map(row => ({ ...row })); }
  finally { db.close(); }
}

const columns = (home: TestHome, project: TestProject, scope: Scope) =>
  readDatabase(home, project, scope, "PRAGMA table_info(upgrade_notes)").map(row => row.name);

/** The installation as the Home's one install table holds it. */
function installRow(home: TestHome) {
  const db = new DatabaseSync(join(home.home, "plugin-runtime", "plugin-runtime.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT json_extract(record_json, '$.version') AS version, json_extract(record_json, '$.state') AS state FROM plugin_runtime_installs WHERE json_extract(record_json, '$.plugin_id') = ?").get(PACKAGE_PLUGIN_ID);
    return row ? { ...row } as { version: string; state: string } : undefined;
  } finally { db.close(); }
}

const reader = (project: TestProject) => ({ ...person(project), permissions: ["storage:private"] });

type Listed = { capability_id: string; provider: { plugin_id?: string } };

/** The package's own actions a person's listing in the project shows now, offered or not. */
async function offered(home: TestHome, project: TestProject) {
  return (await home.host.actionClient(project.reference).discover(reader(project)))
    .filter((entry: Listed) => entry.provider.plugin_id === PACKAGE_PLUGIN_ID).map((entry: Listed) => entry.capability_id).sort();
}

/**
 * The overview index's mark on the installation in this project's partition (113 item 20 S2). `clean` first puts it there as read and current,
 * so a mark the version switch leaves shows.
 */
function overviewMarked(home: TestHome, project: TestProject, clean = false) {
  const db = new DatabaseSync(join(home.home, "plugin-runtime", "plugin-runtime.db"), { readOnly: true });
  const installId = (() => {
    try { return String((db.prepare("SELECT json_extract(record_json, '$.install_id') AS id FROM plugin_runtime_installs WHERE json_extract(record_json, '$.plugin_id') = ?").get(PACKAGE_PLUGIN_ID) as { id: string }).id); }
    finally { db.close(); }
  })();
  // Opening the index makes its tables.
  openOverviewIndex({ homeDirectory: realpathSync(home.home), partitionRoot }).close();
  const search = new DatabaseSync(homeSqlitePath(realpathSync(home.home), "search"));
  try {
    if (clean) {
      search.prepare(`INSERT INTO overview_libraries (partition_id, install_id, plugin_id, dirty) VALUES (?, ?, ?, 0)
        ON CONFLICT (partition_id, install_id) DO UPDATE SET dirty = 0`).run(project.project_id, installId, PACKAGE_PLUGIN_ID);
    }
    const row = search.prepare("SELECT dirty FROM overview_libraries WHERE partition_id = ? AND install_id = ?").get(project.project_id, installId) as { dirty: number } | undefined;
    return row?.dirty === 1;
  } finally { search.close(); }
}

/** Calls one of the package's own actions in the project, as a person would. */
async function call(home: TestHome, project: TestProject, id: string, input: Record<string, unknown>) {
  const client = home.host.actionClient(project.reference), caller = reader(project);
  const view = (await client.discover(caller)).find(entry => entry.provider.plugin_id === PACKAGE_PLUGIN_ID && entry.capability_id === id);
  assert.ok(view?.availability.available, `${id} is offered in the project`);
  return client.invoke(caller, { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id }, input);
}

for (const scope of ["project", "partition"] as const) {
  test(`UPG-02 an installed ${scope} library kept as it is moves to the new edition with its data`, mac, async t => {
    const home = await openTestHome(t), project = await home.createProject("Upgrade notes");
    const publisher = newPublisher();
    await install(home, project, packageAt(publisher, scope, "1.0.0"));
    assert.equal(await call(home, project, PACKAGE_ACTIONS.add, { text: "kept" }), true);
    // AVC-6: listings warmed on the old edition keep nothing past the switch. The new edition offers one action fewer and names itself in
    // what it lists, so the listing right after the switch and the call through it can only be the new edition's.
    for (let warm = 0; warm < 2; warm += 1) assert.deepEqual(await call(home, project, PACKAGE_ACTIONS.list, {}), [{ id: "1", text: "kept" }]);
    assert.deepEqual(await offered(home, project), [PACKAGE_ACTIONS.add, PACKAGE_ACTIONS.list].sort());
    assert.equal(overviewMarked(home, project, true), false);
    assert.equal((await install(home, project, packageAt(publisher, scope, "1.2.0", { from: "compatible", listOnly: true })) as { version: string }).version, "1.2.0");
    // What the new edition wrote is read into the overview again (113 item 20 S2): the switch marks the installation in its partition.
    assert.equal(overviewMarked(home, project), true, "the switched installation is marked in its partition");
    assert.equal(installRow(home)?.version, "1.2.0", "the Home's install table names the new edition");
    assert.deepEqual(await offered(home, project), [PACKAGE_ACTIONS.list], "the old edition's add is no longer offered");
    assert.deepEqual(await call(home, project, PACKAGE_ACTIONS.list, {}), [{ id: "1", text: "kept", edition: "1.2.0" }]);
  });

  // No executor of the Host adopts a changed structure of an installed package's library: an edition that asks for one is refused before
  // the running edition stops, and the library, its rows and the installation stay exactly as they were.
  test(`UPG-04 UPG-09 an installed ${scope} library is never changed by a new edition: every structural change is refused before anything moves`, mac, async t => {
    const home = await openTestHome(t), project = await home.createProject("Refused upgrade");
    const publisher = newPublisher();
    await install(home, project, packageAt(publisher, scope, "1.0.0"));
    assert.equal(await call(home, project, PACKAGE_ACTIONS.add, { text: "kept" }), true);
    // Each refusal is its own edition: the Host keeps a verified package once per version, refused or not, and refuses other content under it.
    const refusals: Array<[string, PluginPackageBundle, { code: string; message?: RegExp }]> = [
      ["a declared migration", packageAt(publisher, scope, "1.1.0", { from: "migratable", database: { version: 2, schema: schema2, upgrades: [{ from: 1, sql }] } }), { code: "plugin.upgrade_required" }],
      ["a changed schema at the same library version", packageAt(publisher, scope, "1.1.1", { from: "migratable", database: { version: 1, schema: schema2 } }),
        // The library's version is unchanged, so the switch reports the validator's refusal as a failed upgrade, in the validator's words.
        { code: "actions.execution_failed", message: /改变已安装库的结构/u }],
      ["a migration with a gap", packageAt(publisher, scope, "1.1.2", { from: "migratable", database: { version: 3, schema: schema2, upgrades: [{ from: 2, sql }] } }), { code: "plugin.upgrade_validation_failed" }],
      ["another library", packageAt(publisher, scope, "1.1.3", { from: "migratable", database: { store_name: "other-notes", version: 2, schema: schema2, upgrades: [{ from: 1, sql }] } }), { code: "plugin.upgrade_validation_failed" }],
      ["a changed library the edition only calls compatible", packageAt(publisher, scope, "1.1.4", { from: "compatible", database: { version: 2, schema: schema2, upgrades: [{ from: 1, sql }] } }), { code: "plugin.upgrade_validation_failed" }],
    ];
    for (const [label, bundle, refused] of refusals) {
      await assert.rejects(install(home, project, bundle), refused, label);
      assert.deepEqual(columns(home, project, scope), ["id", "text"], label);
      assert.deepEqual(readDatabase(home, project, scope, "SELECT * FROM upgrade_notes"), [{ id: 1, text: "kept" }], label);
      // The kept row is unchanged (its state is `installed`: whether it runs is the project's, in memory), and the running edition answers.
      assert.deepEqual(installRow(home), { version: "1.0.0", state: "installed" }, label);
      assert.deepEqual(await call(home, project, PACKAGE_ACTIONS.list, {}), [{ id: "1", text: "kept" }], label);
    }
  });
}

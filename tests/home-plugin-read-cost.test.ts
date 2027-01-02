import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homeConsentLedger, openHomePluginStore, pluginInstallRecords, PluginPackageStore, readHomePluginInstallations, readKeptPackage, SHELF_INSTALLATION_GENERATION } from "@molis-ai/molis-work-app-local-host/testing";
import { inDirectoryPass } from "@molis-ai/molis-work-kernel";
import { pluginManifestDigest, PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { homeSqlitePath, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { codeBundle } from "./fixtures/code-package.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { assertReleaseInstallations } from "./fixtures/plugin-installations.js";

test("ASR-11 QEA-96 held RO home.db plugin reads reuse connections with zero DDL and still reject foreign space ownership intact (C-11)", async t => {
  const publishers = (home: string) => readHomePluginInstallations(home);
  const fixtures: Array<{ home: string; catalog: Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>; file: string; location: string }> = [];
  for (let i = 0; i < 3; i++) {
    const home = await mkdtemp(join(tmpdir(), "home-plugin-read-cost-"));
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    t.after(async () => { catalog.close(); releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
    const project = await catalog.createProject({ display_name: "read cost", actor_id: "test" });
    catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" });
    const opened = openHomePluginStore(home);
    const location = opened.db.location();
    assert.ok(location);
    opened.db.close();
    fixtures.push({ home, catalog, file: homeSqlitePath(home, "home"), location });
  }
  const connections = new Set<DatabaseSync>();
  const prepare = DatabaseSync.prototype.prepare;
  let liveChecks = 0, structureReads = 0;
  const checks = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    if (sql === "PRAGMA data_version" && fixtures.some(f => f.location === this.location())) { liveChecks++; connections.add(this); }
    if (/pragma_table_|table_info|table_xinfo|index_list|foreign_key_list/iu.test(sql) && fixtures.some(f => f.location === this.location())) structureReads++;
    return prepare.call(this, sql);
  });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      for (const f of fixtures) assert.ok(Array.isArray(publishers(f.home)));
    }
    assert.equal(structureReads, 0, "SLIM-05 warm and cold RO reads perform zero schema reflection");
    assert.equal(connections.size, 3, "each Home holds one read-only connection across unchanged reads");
    assert.ok(liveChecks >= 6, "every read checks live data_version on the held read-only handle");
    for (const connection of connections) assert.throws(() => connection.prepare("CREATE TABLE ro_probe(x INT)").run(), /readonly/iu, "held connections stay strictly read-only");
    const initialByLocation = new Map([...connections].map(connection => [connection.location(), connection]));

    // C-11: foreign space ownership invalidates the held RO handle and refuses without mutating the file.
    const foreignTarget = fixtures[0]!;
    const db = new DatabaseSync(foreignTarget.file);
    try {
      const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
      db.prepare("UPDATE molis_storage_space SET space_id=?, descriptor=? WHERE singleton=1").run(foreign.spaceId, JSON.stringify(foreign));
    } finally { db.close(); }
    const before = readFileSync(foreignTarget.file);
    assert.throws(() => publishers(foreignTarget.home), { code: "actions.forbidden" });
    assert.throws(() => initialByLocation.get(foreignTarget.location)!.prepare("SELECT 1"), /not open/u, "stale held handle is closed on refusal");
    assert.deepEqual(readFileSync(foreignTarget.file), before, "refusal does not repair or relabel the file");

    for (const f of fixtures) f.catalog.close();
    for (const connection of connections) assert.throws(() => connection.prepare("SELECT 1"), /not open/u, "closing each catalog releases its held RO connection");
  } finally { checks.mock.restore(); }
});

test("MEM-42 ASR-12 the next read-only read sees a Home's own installation and its removal at once, and never another Home's", async t => {
  const seed = async () => {
    const home = await mkdtemp(join(tmpdir(), "home-plugin-fresh-read-"));
    t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
    openHomePluginStore(home).db.close();
    return home;
  };
  const a = await seed(), b = await seed();
  const { manifest } = readKeptPackage(codeBundle().payload);
  const seen = (home: string) => readHomePluginInstallations(home).map(item => [item.install_id, item.state]);
  const write = (home: string, state: string) => {
    const { db } = openHomePluginStore(home);
    try {
      db.prepare("INSERT OR REPLACE INTO plugin_runtime_installs (install_id, record_json, manifest_json) VALUES (?, ?, ?)").run(manifest.plugin_uuid, JSON.stringify({
        install_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid, manifest_digest: pluginManifestDigest(manifest), execution: "sandbox", state, grants: [],
      }), JSON.stringify(manifest));
    } finally { db.close(); }
  };
  assert.deepEqual(seen(a), []);
  assert.deepEqual(seen(b), []);
  write(a, "installed");
  assert.deepEqual(seen(a), [[manifest.plugin_uuid, "installed"]], "the installation is read at once");
  assert.deepEqual(seen(b), [], "another Home sees nothing of it");
  write(a, "uninstalled");
  assert.deepEqual(seen(a), [], "the removal is read at once");
  assert.deepEqual(seen(b), []);
});

test("install reads see other connections and transaction-local changes without retaining a rollback", async t => {
  const home = await mkdtemp(join(tmpdir(), "home-plugin-transactions-"));
  const { db } = openHomePluginStore(home);
  const other = new DatabaseSync(db.location()!);
  t.after(async () => { other.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  const rows = pluginInstallRecords(db);
  const { manifest } = readKeptPackage(codeBundle().payload);
  const { install } = new PluginRuntime(rows, undefined, { owners: ISOLATED_OWNERS }).install({
    definition: { manifest, execution: "sandbox", start() { assert.fail("reading records must not start the plugin"); } },
    deployment: "local", grants: ["storage:private"],
  });
  const get = () => rows.get(install.install_id)?.grants;
  const list = () => rows.list().find(row => row.install_id === install.install_id)?.grants;
  const revoke = other.prepare("UPDATE plugin_runtime_installs SET record_json = ? WHERE install_id = ?");
  const revoked = { ...install, grants: [] };
  inDirectoryPass(() => {
    assert.deepEqual(get(), install.grants);
    assert.deepEqual(list(), install.grants);
    revoke.run(JSON.stringify(revoked), install.install_id);
    assert.deepEqual(get(), []);
    assert.deepEqual(list(), []);
    rows.save(install);
    assert.deepEqual(list(), install.grants);
    revoke.run(JSON.stringify(revoked), install.install_id);
    assert.deepEqual(list(), []);
  });
  db.exec("BEGIN");
  rows.save(install);
  assert.deepEqual(get(), install.grants);
  assert.deepEqual(list(), install.grants);
  db.exec("SAVEPOINT nested");
  rows.save(revoked);
  assert.deepEqual(list(), []);
  db.exec("ROLLBACK TO nested");
  assert.deepEqual(get(), install.grants);
  db.exec("ROLLBACK");
  assert.deepEqual(list(), []);
  assert.deepEqual(get(), []);
});

test("BLIND-28 reads a package's installed action declarations with no running project", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "home-package-declarations-")));
  t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
  const bundle = codeBundle(), pkg = readKeptPackage(bundle.payload);
  const kept = new PluginPackageStore(home).save(bundle, pkg);
  const { db } = openHomePluginStore(home);
  try {
    const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, { owners: ISOLATED_OWNERS });
    const { install } = runtime.install({
      definition: { manifest: pkg.manifest, execution: "sandbox", package_digest: kept.digest, start() { assert.fail("reading declarations must not start the plugin"); } },
      deployment: "local", grants: ["storage:private"],
    });
    const [found] = readHomePluginInstallations(home, { availableOnly: true });
    assert.ok(found);
    assert.equal(found.install_id, install.install_id);
    assert.deepEqual(found.manifest.actions, pkg.manifest.actions);
  } finally { db.close(); }
});

const SHELF = "system.shelf";
async function startShelf(home: string) {
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    await host.shelf!.ready();
    const install = host.shelf!.installation(SHELF), manifest = host.shelf!.manifestOf(SHELF);
    assert.ok(install && manifest);
    assert.equal(install.install_id, SHELF);
    assert.equal(install.installation_generation, SHELF_INSTALLATION_GENERATION);
    assert.equal(install.plugin_id, manifest.plugin_uuid);
    assert.equal(install.manifest_digest, pluginManifestDigest(manifest));
    return install;
  } finally { await host.close(); }
}

// RAC-381-T1 / 113-4 ①: Shelf is a fixed platform part (`ShelfPart`), so starting it writes no plugin-runtime install row or consent ledger row.
test("RAC-2366 RAC-381-T1 the platform part Shelf keeps a fixed identity and writes no install or consent row", async () => {
  const home = mkdtempSync(join(tmpdir(), "clean-home-runtime-trust-"));
  try {
    const shelf = await startShelf(home);
    assert.equal(existsSync(join(home, "plugin-runtime")), false, "no separate plugin-runtime directory exists under SLIM-05");
    assertReleaseInstallations(home);
    assert.equal(readHomePluginInstallations(home, { installId: SHELF }).length, 0, "Shelf writes no plugin_runtime_installs row (S-34, 113-4 ①)");
    assert.deepEqual(homeConsentLedger(home).consents(SHELF), [], "Shelf records no plugin consent grant");
    const again = await startShelf(home);
    assert.equal(again.install_id, shelf.install_id, "the next start keeps the same fixed platform identity");
    assert.equal(again.installation_generation, shelf.installation_generation);
    assertReleaseInstallations(home);
    assert.equal(readHomePluginInstallations(home, { installId: SHELF }).length, 0);
    assert.deepEqual(homeConsentLedger(home).consents(SHELF), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

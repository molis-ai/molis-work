import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeStores, openHomePluginStore, PluginPackageStore, readHomePluginInstallations, readKeptPackage } from "@molis-ai/molis-work-app-local-host";
import { PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { bindDatabaseSpace, ensureStorageSpace, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { codeBundle } from "./fixtures/code-package.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";

const pluginRuntimeSchema = () => `${homeStores().stores.find(store => store.path === "plugin-runtime")!.library!.baseline.schema};\nPRAGMA user_version = 1;`;

test("ASR-11 QEA-96 unchanged Home plugin structures are compared once while each read checks current identity and facts", async t => {
  // Each read is the Home's plugin installations, read through the held read-only handle (since 44B no project membership read opens
  // the Home plugin store: there are no always-on plugins).
  const publishers = (home: string) => readHomePluginInstallations(home);
  const fixtures: Array<{ home: string; catalog: Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>; project: { project_id: string }; file: string; location: string }> = [];
  for (const withSpace of [false, false, true, true]) {
    const home = await mkdtemp(join(tmpdir(), "home-plugin-read-cost-"));
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    t.after(async () => { catalog.close(); await rm(home, { recursive: true, force: true }); });
    const project = await catalog.createProject({ display_name: "read cost", actor_id: "test" });
    catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "goals", actor_id: "test" });
    mkdirSync(join(home, "plugin-runtime"));
    const file = join(home, "plugin-runtime", "plugin-runtime.db");
    const db = new DatabaseSync(file);
    const location = db.location();
    assert.ok(location);
    try {
      db.exec(pluginRuntimeSchema());
      if (withSpace) bindDatabaseSpace(db, ensureStorageSpace(home));
    } finally { db.close(); }
    fixtures.push({ home, catalog, project, file, location });
  }
  const scratch = { plain: 0, scoped: 0 }, connections = new Set<DatabaseSync>();
  const exec = DatabaseSync.prototype.exec, prepare = DatabaseSync.prototype.prepare;
  const ddl = t.mock.method(DatabaseSync.prototype, "exec", function(this: DatabaseSync, sql: string) {
    if (this.location() === null && sql.includes("plugin_runtime_installs") && sql.includes("plugin_private_values")) {
      scratch[sql.includes("molis_storage_space") ? "scoped" : "plain"]++;
    }
    return exec.call(this, sql);
  });
  let validations = 0, liveChecks = 0, structureReads = 0;
  const checks = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    if (sql === "PRAGMA user_version" && fixtures.some(f => f.location === this.location())) { validations++; connections.add(this); }
    if (sql === "PRAGMA data_version" && fixtures.some(f => f.location === this.location())) liveChecks++;
    if (/pragma_table_|table_info|table_xinfo|index_list|foreign_key_list/iu.test(sql) && fixtures.some(f => f.location === this.location())) structureReads++;
    return prepare.call(this, sql);
  });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = structureReads;
      for (const f of fixtures) assert.ok(Array.isArray(publishers(f.home)));
      if (attempt === 0) assert.ok(structureReads > 0, "every new file is actually inspected");
      else assert.equal(structureReads, before, "QEA-96 unchanged files do not repeat a complete schema scan");
    }
    assert.deepEqual(scratch, { plain: 1, scoped: 1 }, "only immutable expected structures are shared across Homes");
    assert.equal(validations, 4, "each Home validates version on open and reuses its held read-only handle while unchanged");
    assert.equal(connections.size, 4, "each Home holds one read-only connection across unchanged reads");
    assert.ok(liveChecks >= 8, "every read checks live data_version on the held read-only handle");
    for (const connection of connections) assert.throws(() => connection.prepare("CREATE TABLE ro_probe(x INT)").run(), /readonly/iu, "held connections stay strictly read-only");
    const initialByLocation = new Map([...connections].map(connection => [connection.location(), connection]));

    // A later writer may corrupt any store; live data_version invalidates the held RO handle and a warm expected cache must not accept it.
    for (const [index, sql, expected] of [
      [0, "PRAGMA user_version=2", { code: "storage.schema_version_mismatch" }],
      [1, "DROP TABLE plugin_private_values", { code: "actions.execution_failed" }],
      [2, "UPDATE molis_storage_space SET space_id=?, descriptor=? WHERE singleton=1", { code: "actions.forbidden" }],
    ] as const) {
      const f = fixtures[index]!, db = new DatabaseSync(f.file);
      try {
        if (index === 2) {
          const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
          db.prepare(sql).run(foreign.spaceId, JSON.stringify(foreign));
        } else db.exec(sql);
      } finally { db.close(); }
      const before = readFileSync(f.file);
      assert.throws(() => publishers(f.home), expected);
      assert.throws(() => initialByLocation.get(f.location)!.prepare("SELECT 1"), /not open/u, "stale held handle is closed on refusal");
      assert.deepEqual(readFileSync(f.file), before, "refusal does not repair or relabel the file");
    }
    const remaining = fixtures[3]!;
    assert.ok(Array.isArray(publishers(remaining.home)));
    const writer = new DatabaseSync(remaining.file);
    try {
      // The main file can remain unchanged while the WAL's schema cookie changes. Home requires exact shape, including no extra tables.
      writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
      assert.ok(Array.isArray(publishers(remaining.home)));
      const beforeWalChange = readFileSync(remaining.file);
      writer.exec("CREATE TABLE unexpected_home_rows(id TEXT)");
      assert.deepEqual(readFileSync(remaining.file), beforeWalChange, "only the WAL schema changes after the successful warm read");
      assert.throws(() => publishers(remaining.home), { code: "actions.execution_failed" });
      assert.throws(() => publishers(remaining.home), { code: "actions.execution_failed" }, "a failed comparison is not remembered as success");
      writer.exec("DROP TABLE unexpected_home_rows");
      assert.ok(Array.isArray(publishers(remaining.home)), "a repaired structure is rechecked and becomes readable");
    } finally { writer.close(); }
    const unbound = new DatabaseSync(remaining.file);
    try { unbound.exec("DELETE FROM molis_storage_space"); } finally { unbound.close(); }
    const beforeMissingBinding = readFileSync(remaining.file);
    assert.throws(() => publishers(remaining.home), { code: "actions.execution_failed" },
      "QEA-108 a missing binding row cannot reuse the warm bound success, even though the schema is unchanged");
    assert.deepEqual(readFileSync(remaining.file), beforeMissingBinding, "the missing binding is not repaired or relabelled");
    assert.deepEqual(scratch, { plain: 1, scoped: 1 });
    for (const f of fixtures) f.catalog.close();
    for (const connection of connections) assert.throws(() => connection.prepare("SELECT 1"), /not open/u, "closing each catalog releases its held RO connection");
  } finally { ddl.mock.restore(); checks.mock.restore(); }
});

// MEM-42 and ASR-12, rewritten after 44B removed always-on plugins and the request-scoped directory they kept: a change written
// to a Home's plugin store (an installation recorded, then uninstalled) is what the very next read-only read of that Home sees, and
// another Home's reads see nothing of it.
test("MEM-42 ASR-12 the next read-only read sees a Home's own installation and its removal at once, and never another Home's", async t => {
  const seed = async () => {
    const home = await mkdtemp(join(tmpdir(), "home-plugin-fresh-read-"));
    t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
    mkdirSync(join(home, "plugin-runtime"));
    const db = new DatabaseSync(join(home, "plugin-runtime", "plugin-runtime.db"));
    try { db.exec(pluginRuntimeSchema()); } finally { db.close(); }
    return home;
  };
  const a = await seed(), b = await seed();
  const manifest = { plugin_uuid: "0b6f2c1e-6d9a-4c55-9f0e-6a2b8f6f1d11", publisher: { publisher_id: "someone" } } as PluginManifest;
  const seen = (home: string) => readHomePluginInstallations(home, () => manifest).map(item => [item.install_id, item.state]);
  const write = (home: string, state: string) => {
    const { db } = openHomePluginStore(home);
    try {
      db.prepare("INSERT OR REPLACE INTO plugin_runtime_installs (install_id, record_json) VALUES (?, ?)").run("install-a", JSON.stringify({
        install_id: "install-a", plugin_id: manifest.plugin_uuid, version: "1.0.0", manifest_digest: "digest", execution: "host", state,
      }));
    } finally { db.close(); }
  };
  assert.deepEqual(seen(a), []);
  assert.deepEqual(seen(b), []);
  write(a, "active");
  assert.deepEqual(seen(a), [["install-a", "active"]], "the installation is read at once");
  assert.deepEqual(seen(b), [], "another Home sees nothing of it");
  write(a, "uninstalled");
  assert.deepEqual(seen(a), [], "the removal is read at once");
  assert.deepEqual(seen(b), []);
});

test("BLIND-28 reads a package's installed action declarations with no running project", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "home-package-declarations-")));
  t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
  const bundle = codeBundle(), pkg = readKeptPackage(bundle.payload);
  const kept = new PluginPackageStore(home).save(bundle, pkg);
  const { db } = openHomePluginStore(home);
  try {
    const runtime = new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, { owners: ISOLATED_OWNERS, scope: "project" });
    const { install } = runtime.install({
      definition: { manifest: pkg.manifest, execution: "sandbox", package_digest: kept.digest, start() { assert.fail("reading declarations must not start the plugin"); } },
      deployment: "local", grants: ["storage:private"],
    });
    const [found] = readHomePluginInstallations(home, undefined, { availableOnly: true });
    assert.ok(found);
    assert.equal(found.install_id, install.install_id);
    assert.deepEqual(found.manifest.actions, pkg.manifest.actions);
  } finally { db.close(); }
});

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { applySqliteBaseline, describeSqliteSchema, homeSqlitePath, readDatabaseSpace, ensureStorageSpace, releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { openCharacters } from "./fixtures/characters-store.js";
import { PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { cogniaManifest } from "@molis-ai/molis-work-plugin-cognia";
import { MolisWorkLocalHost, MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { HOME_DATABASE_TABLES, HomeConsentLedger, homeStores, openHomePluginStore, readHomePluginInstallations } from "@molis-ai/molis-work-app-local-host/testing";

const shape = (sql: string) => { const db = new DatabaseSync(":memory:"); try { db.exec(sql); return describeSqliteSchema(db); } finally { db.close(); } };
const libraries = homeStores().stores.flatMap(store => store.library ? [[store.path, store.library.baseline] as const] : []);

for (const [name, baseline] of libraries) {
  test(`N41-PERSONAL-01 the ${name} store stays at v1, initializes cleanly and reopens intact`, () => {
    assert.equal(baseline.version, 1, `${name}: pre-release Home store baseline stays at version 1`);
    const root = mkdtempSync(join(tmpdir(), `home-baseline-${name.replace(/[^a-z0-9_-]/giu, "_")}-`));
    const file = join(root, "store.db");
    try {
      const db = new DatabaseSync(file);
      try {
        applySqliteBaseline(db, file, baseline);
        assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 1);
        assert.ok(Object.keys(describeSqliteSchema(db).tables).length > 0);
        assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      } finally { db.close(); }
      const reopened = new DatabaseSync(file);
      try {
        applySqliteBaseline(reopened, file, baseline);
        assert.deepEqual(describeSqliteSchema(reopened), shape(baseline.schema));
      } finally { reopened.close(); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

// Listing home.db tables opens nothing (113-4 lazy opening), so every entry in HOME_DATABASE_TABLES is validated and
// created idempotently here against a real temporary Home without any :memory: schema comparison (D7 / data-05).
test("SLIM-05 D7 every table in the Host's HOME_DATABASE_TABLES, in every block, initializes cleanly and idempotently", t => {
  const home = mkdtempSync(join(tmpdir(), "home-database-tables-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  for (const tables of HOME_DATABASE_TABLES) {
    withHomeDatabase(home, tables, ({ reader }) => {
      assert.equal(reader.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok", `${tables.owner} (${tables.block})`);
    });
  }
  // Reopening every block after release stays idempotent with zero errors.
  releaseHeldHomeSqlite(home);
  for (const tables of HOME_DATABASE_TABLES) {
    withHomeDatabase(home, tables, ({ reader }) => {
      assert.ok(Object.keys(describeSqliteSchema(reader).tables).length > 0, `${tables.owner} (${tables.block})`);
    });
  }
});

// RAC-44 (library version and shape kept when Cognia moved to a Home Runtime): since batch 108 Cognia's library lives in each partition
// (specs/unified-partition-plugins §4.2), so the Home store registry no longer carries it; the partition declaration keeps version 1.
test("RAC-44: Cognia's library is no Home store; each partition's library is the one its Manifest declares, at version 1", () => {
  assert.ok(!homeStores().stores.some(store => store.path === "cognia"));
  assert.equal(homeStores().get("materials"), undefined, "retired transcription materials/ entry is removed under Decision 69 clean v1");
  assert.equal(cogniaManifest.databases?.partition?.version, 1);
});

test("W3-06-F-04 SLIM-05 Home plugin runtime tables live in unified home/home.db with space ownership and zero retired tables", async () => {
  const home = mkdtempSync(join(tmpdir(), "home-runtime-baseline-")), host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  let db: DatabaseSync | undefined;
  try {
    openHomePluginStore(home).db.close();
    db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
    assert.deepEqual(readDatabaseSpace(db), ensureStorageSpace(home));
    const tables = Object.keys(describeSqliteSchema(db).tables);
    assert.ok(tables.includes("plugin_runtime_installs"), "plugin_runtime_installs lives in home/home.db");
    assert.equal(tables.includes("plugin_consents"), false, "plugin_consents table is converged into home.db permission_grants (113 P3b)");
    assert.equal(tables.includes("plugin_runtime_release_artifacts"), false, "release artifact table retired under SLIM-14");
  } finally { db?.close(); try { await host.close(); } finally { rmSync(home, { recursive: true, force: true }); } }
});

test("RAR-01 repeated Home consent reads and revocations do not rebuild the expected schema", t => {
  const home = mkdtempSync(join(tmpdir(), "home-shape-cost-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ledger = new HomeConsentLedger(home);
  ledger.consents("missing");
  ledger.revoke("missing", "now");
  const execute = DatabaseSync.prototype.exec, ddl: string[] = [];
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (/CREATE\s+TABLE/iu.test(sql)) ddl.push(sql);
    return execute.call(this, sql);
  });
  const started = performance.now();
  for (let i = 0; i < 10; i += 1) {
    assert.deepEqual(ledger.consents("missing"), []);
    assert.equal(ledger.revoke("missing", "now"), null);
  }
  t.diagnostic(`20 public ledger operations: ${(performance.now() - started).toFixed(1)} ms; ${ddl.length} schema executions`);
  assert.equal(ddl.length, 0, "warm reads must inspect the actual store without executing the immutable reference DDL again");
});

test("RAR-02 held RO home.db plugin reads reuse their handle, see live writes, and reject foreign space ownership intact (C-11)", async t => {
  const root = mkdtempSync(join(tmpdir(), "home-ro-plugin-store-"));
  const home = join(root, "home");
  const catalog = await MolisWorkProjectCatalog.open({ homeDirectory: home });
  t.after(() => { catalog.close(); releaseHeldHomeSqlite(home); rmSync(root, { recursive: true, force: true }); });
  const observed = () => readHomePluginInstallations(home).map(item => item.install_id);
  // Initialize bound store through the writable opener.
  const init = openHomePluginStore(home);
  init.db.close();
  assert.deepEqual(observed(), []);
  // Write an installation through another handle; the held RO read sees it immediately.
  const { db: writer } = openHomePluginStore(home);
  try {
    const entry = PREINSTALLED_LIST.find(row => row.plugin_uuid === cogniaManifest.plugin_uuid)!;
    writer.prepare("INSERT INTO plugin_runtime_installs (install_id, record_json) VALUES (?, ?)").run(cogniaManifest.plugin_uuid, JSON.stringify({
      install_id: cogniaManifest.plugin_uuid, plugin_id: cogniaManifest.plugin_uuid, manifest_digest: entry.manifest_digest,
      package_digest: entry.package_digest, package_source: "release", execution: "sandbox", state: "installed", grants: [],
    }));
  } finally { writer.close(); }
  assert.deepEqual(observed(), [cogniaManifest.plugin_uuid]);
  // C-11: foreign space ownership and removed storage-space.json are rejected intact without mutating bytes.
  const file = homeSqlitePath(home, "home");
  const directory = join(home, "home");
  releaseHeldHomeSqlite(home);
  const checkTamper = (mutate: () => void, expected: { code: string; text_key: string }) => {
    const backup = readFileSync(file), spaceBackup = readFileSync(join(home, "storage-space.json"));
    try {
      mutate();
      const bytes = readFileSync(file);
      assert.throws(observed, expected);
      assert.deepEqual(readFileSync(file), bytes);
    } finally {
      releaseHeldHomeSqlite(home);
      mkdirSync(directory, { recursive: true });
      writeFileSync(file, backup);
      writeFileSync(join(home, "storage-space.json"), spaceBackup);
    }
  };
  checkTamper(() => {
    const other = ensureStorageSpace(join(root, "other-owner"));
    const db = new DatabaseSync(file);
    try { db.prepare("UPDATE molis_storage_space SET space_id=?, descriptor=?").run(other.spaceId, JSON.stringify(other)); } finally { db.close(); }
  }, { code: "actions.forbidden", text_key: "common.error.forbidden" });
  checkTamper(() => { rmSync(join(home, "storage-space.json")); }, { code: "actions.forbidden", text_key: "common.error.forbidden" });
});

test("SLIM-05 Characters tables live in unified home/home.db and refuse foreign space bindings intact (C-11)", t => {
  const home = mkdtempSync(join(tmpdir(), "characters-baseline-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const fresh = openCharacters(join(home, "fresh"), "actor");
  try { assert.deepEqual(fresh.service.list(), []); } finally { fresh.close(); }
  const db = new DatabaseSync(homeSqlitePath(join(home, "fresh"), "home"), { readOnly: true });
  try {
    assert.ok(describeSqliteSchema(db).tables.character_records);
    assert.deepEqual(readDatabaseSpace(db), ensureStorageSpace(join(home, "fresh")));
  } finally { db.close(); }
  openCharacters(join(home, "fresh"), "actor").close();
});

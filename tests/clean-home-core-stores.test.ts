import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { describeSqliteSchema, ensureStorageSpace, homeSqlitePath, openBaselineHomeSqlite, personalStorageSpace, readDatabaseSpace, registerHomeTables, releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { AssistantStore, ASSISTANT_STORE_BASELINE } from "@molis-ai/molis-work-app-local-host";
import { createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { openCharacters } from "@molis-ai/molis-work-module-characters";
import { MAINLINE_HOME_TABLES, MainlineStore } from "@molis-ai/molis-work-service-mainline";

const cases = [
  { name: "functions", table: "function_scene_bindings",
    open: (home: string) => { const service = createFunctionsService({ home, credential: () => null }); return () => service.close(); } },
  { name: "assistant", table: "assistant_settings",
    open: (home: string) => { const db = openBaselineHomeSqlite(home, "home", ASSISTANT_STORE_BASELINE); try { new AssistantStore(db); return () => db.close(); } catch (error) { db.close(); throw error; } } },
  { name: "characters", table: "character_records",
    open: (home: string) => { const store = openCharacters(home, "owner"); return () => store.close(); } },
];

for (const item of cases) {
  test(`RAC-2364 SLIM-05 ${item.name} creates and reopens its tables cleanly in unified home/home.db`, () => {
    const home = mkdtempSync(join(tmpdir(), `clean-home-${item.name}-`));
    try {
      item.open(home)(); item.open(home)();
      const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
      try {
        assert.ok(describeSqliteSchema(db).tables[item.table], `${item.table} exists in home/home.db`);
        assert.deepEqual(readDatabaseSpace(db), ensureStorageSpace(home));
        assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      } finally { db.close(); }
    } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
  });
  test(`RAC-2365 C-11 ${item.name} refuses a foreign space binding in home/home.db without altering bytes`, () => {
    const home = mkdtempSync(join(tmpdir(), `clean-home-${item.name}-refusal-`)), file = homeSqlitePath(home, "home");
    try {
      item.open(home)();
      releaseHeldHomeSqlite(home);
      const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
      const seeded = new DatabaseSync(file);
      try {
        seeded.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
        seeded.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } finally { seeded.close(); }
      const before = readFileSync(file);
      assert.throws(() => item.open(home), /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
      assert.deepEqual(readFileSync(file), before);
    } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
  });
}

test("MLC-15 mainline's tables in home.db refuse an older shape and start fresh after the old home.db is set aside", t => {
  // The mainline keeps no library of its own since 113-4 ②: its tables are in home.db, which has no version and compares each registered
  // table's structure on open (packages/storage/src/home-database.ts).
  const home = mkdtempSync(join(tmpdir(), "mainline-clean-home-db-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  registerHomeTables(MAINLINE_HOME_TABLES);
  const file = join(home, "home", "home.db");
  withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ writer }) => {
    new MainlineStore(writer, "owner", "project").createLight("保留在旧库里的事项");
    writer.exec("ALTER TABLE mainline_items DROP COLUMN revision");
  });
  releaseHeldHomeSqlite(home);

  const before = readFileSync(file);
  assert.throws(() => withHomeDatabase(home, MAINLINE_HOME_TABLES, () => undefined),
    { code: "storage.schema_structure_mismatch", details: { path: "home/home.db", table: "mainline_items", owner: "horizontal/mainline" } });
  assert.deepEqual(readFileSync(file), before);

  const backup = join(home, "home-backup");
  renameSync(dirname(file), backup);
  const itemId = withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ writer }) => {
    const store = new MainlineStore(writer, "owner", "project");
    assert.equal(writer.prepare("SELECT count(*) AS n FROM mainline_items").get()?.n, 0);
    const id = store.createLight("新事项").item_id;
    assert.equal(store.itemWithRevision(id)?.revision, "1");
    store.rename(id, "改名后的事项");
    return id;
  });
  releaseHeldHomeSqlite(home);
  withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ writer }) => {
    const item = new MainlineStore(writer, "owner", "project").itemWithRevision(itemId);
    assert.equal(item?.item.name, "改名后的事项");
    assert.equal(item?.revision, "2");
  });
  assert.deepEqual(readFileSync(join(backup, "home.db")), before);
});

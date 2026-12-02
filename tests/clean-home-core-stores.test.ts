import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { describeSqliteSchema, openBaselineHomeSqlite, registerHomeTables, releaseHeldHomeSqlite, STORAGE_SPACE_SCHEMA_SQL, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { AssistantStore, ASSISTANT_STORE_BASELINE, homeStores } from "@molis-ai/molis-work-app-local-host";
import { createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { openCharacters } from "@molis-ai/molis-work-module-characters";
import { MAINLINE_HOME_TABLES, MainlineStore } from "@molis-ai/molis-work-service-mainline";

const cases = [
  // V7 (batch 106, user 2026-11-24): functions.db was reset to its v1 baseline.
  { name: "functions", version: 1, file: "functions/functions.db", table: "function_scene_bindings",
    seed: "INSERT INTO function_scene_bindings VALUES ('scene', 'project', '{}', 'revision', 'time')",
    open: (home: string) => { const service = createFunctionsService({ home, credential: () => null }); return () => service.close(); } },
  { name: "assistant", version: 1, file: "assistant/assistant.db", table: "assistant_settings",
    seed: "INSERT INTO assistant_settings VALUES ('owner', 'setting', 1, 'retained')",
    open: (home: string) => { const db = openBaselineHomeSqlite(home, "assistant", ASSISTANT_STORE_BASELINE); try { new AssistantStore(db); return () => db.close(); } catch (error) { db.close(); throw error; } } },
  { name: "characters", version: 1, file: "characters/characters.sqlite", table: "character_drafts",
    seed: "INSERT INTO character_drafts VALUES ('draft', 'owner', 1, 'time', '{}')",
    open: (home: string) => { const store = openCharacters(home, "owner"); return () => store.close(); } },
];
const shape = (sql: string) => { const db = new DatabaseSync(":memory:"); try { db.exec(sql); return describeSqliteSchema(db); } finally { db.close(); } };
for (const item of cases) {
  const sql = homeStores().stores.find(store => store.path === item.name)!.library!.baseline.schema;
  test(`RAC-2364 ${item.name} creates and reopens current complete schema at ${item.version}`, () => {
    const home = mkdtempSync(join(tmpdir(), `clean-home-${item.name}-`));
    try {
      item.open(home)(); item.open(home)();
      const db = new DatabaseSync(join(home, item.file), { readOnly: true });
      try {
        assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, item.version);
        assert.deepEqual(describeSqliteSchema(db), shape(STORAGE_SPACE_SCHEMA_SQL + sql));
        assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      } finally { db.close(); }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  for (const version of [0, ...(item.version > 1 ? [item.version - 1] : []), item.version + 1]) test(`RAC-2365 ${item.name} refuses current nonempty schema at version ${version} without changing facts or bytes`, () => {
    const home = mkdtempSync(join(tmpdir(), `clean-home-${item.name}-refusal-`)), file = join(home, item.file);
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const seeded = new DatabaseSync(file); seeded.exec(sql); seeded.exec(item.seed); seeded.exec(`PRAGMA user_version = ${version}`); seeded.close(); chmodSync(file, 0o600);
      const before = readFileSync(file);
      assert.throws(() => item.open(home), (error: { code?: string; details?: { found?: number; expected?: number } }) =>
        error.code === (version === 0 ? "storage.schema_version_mismatch" : version < item.version ? "storage.upgrade_pending" : "storage.store_too_new") && error.details?.found === version && error.details?.expected === item.version);
      assert.deepEqual(readFileSync(file), before);
      const kept = new DatabaseSync(file, { readOnly: true });
      try {
        assert.equal(kept.prepare(`SELECT count(*) AS n FROM ${item.table}`).get()!.n, 1);
        assert.equal(kept.prepare("PRAGMA user_version").get()!.user_version, version);
        assert.deepEqual(describeSqliteSchema(kept), shape(sql));
      } finally { kept.close(); }
    } finally { rmSync(home, { recursive: true, force: true }); }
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

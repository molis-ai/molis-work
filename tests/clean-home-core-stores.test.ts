import { NO_JUDGE } from "./fixtures/judgment-provider.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { describeSqliteSchema, ensureStorageSpace, homeSqlitePath, openBaselineHomeSqlite, personalStorageSpace, readDatabaseSpace, registerHomeTables, releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { AssistantStore, ASSISTANT_STORE_BASELINE } from "@molis-ai/molis-work-app-local-host/testing";
import { createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { openCharacters } from "./fixtures/characters-store.js";
import { createItem, MAINLINE_HOME_TABLES, readItemSubject } from "@molis-ai/molis-work-service-mainline";
import { PERMISSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-permissions";
import { fakeActionClient } from "@molis-ai/molis-work-test-kit";

const cases = [
  { name: "functions", table: "judgment_slots",
    open: (home: string) => { const service = createFunctionsService({ home, provider: NO_JUDGE }); return () => service.close(); } },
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

test("D7 data-05 MLC-15 home.db runs idempotent CREATE TABLE IF NOT EXISTS on open without wiping/blocking sibling owners or permission_grants when one table drifts", async t => {
  const home = mkdtempSync(join(tmpdir(), "mainline-clean-home-db-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  registerHomeTables(MAINLINE_HOME_TABLES);
  registerHomeTables(PERMISSIONS_HOME_TABLES);
  const file = join(home, "home", "home.db");

  // Seed both a mainline row and a long-lived permission grant in home.db, then drift mainline_items.
  withHomeDatabase(home, PERMISSIONS_HOME_TABLES, ({ writer }) => {
    writer.prepare(
      `INSERT INTO permission_grants (grant_id, scope_key, subject_key, capability, effect, origin, source, created_at)
       VALUES (?, ?, ?, ?, 'allow', 'explicit_grant', 'install_consent', '2026-12-08T00:00:00.000Z')`,
    ).run("grant-d7-keep", "home", "plugin:d7-keep", "local:files");
  });
  const mainlinePorts = { homeDirectory: home, declarations: async () => [] };
  const caller: ActionExecutionContext = {
    actor_id: "owner", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: [],
    beforeEffect: async () => {},
  };
  const client = fakeActionClient({ discover: async () => [], invoke: async () => ({}) });
  const keptItemId = (await createItem(caller, client, mainlinePorts, { name: "保留在旧库里的事项" })).item.item_id;
  withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ writer }) => {
    writer.exec("ALTER TABLE mainline_items DROP COLUMN revision");
  });
  releaseHeldHomeSqlite(home);

  // Opening home.db succeeds (no :memory: schema diff, no schema_structure_mismatch, no whole-block move-and-rebuild).
  const keptGrant = withHomeDatabase(home, PERMISSIONS_HOME_TABLES, ({ reader }) => {
    const row = reader.prepare("SELECT grant_id, capability, effect FROM permission_grants WHERE grant_id = ?").get("grant-d7-keep") as { grant_id: string; capability: string; effect: string } | undefined;
    return row ? { grant_id: row.grant_id, capability: row.capability, effect: row.effect } : undefined;
  });
  assert.deepEqual(keptGrant, { grant_id: "grant-d7-keep", capability: "local:files", effect: "allow" },
    "sibling owners and long-lived permission_grants remain intact when another owner's table drifts");

  // Drifted owner surfaces SQLite's own error at its read/write site rather than locking out home.db.
  await assert.rejects(
    () => readItemSubject(caller, client, mainlinePorts, { subject_id: keptItemId }),
    /no such column: revision/iu,
  );

  // Newly registered tables are still created idempotently via CREATE TABLE IF NOT EXISTS on open.
  const freshTable = { block: "home" as const, owner: "tests/d7-fresh-owner", schema: "CREATE TABLE IF NOT EXISTS d7_fresh_owner (id TEXT PRIMARY KEY)" };
  registerHomeTables(freshTable);
  const count = withHomeDatabase(home, freshTable, ({ reader }) =>
    (reader.prepare("SELECT count(*) AS n FROM d7_fresh_owner").get() as { n: number }).n);
  assert.equal(count, 0);

  // On-disk home.db still exists in place with both the kept grant and untouched drifted table.
  const inspect = new DatabaseSync(file, { readOnly: true });
  try {
    assert.ok(describeSqliteSchema(inspect).tables.d7_fresh_owner);
    assert.ok(describeSqliteSchema(inspect).tables.permission_grants);
  } finally { inspect.close(); }
});

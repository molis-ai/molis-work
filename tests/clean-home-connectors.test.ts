import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { withConnectorConnections, withConnectorProtocols } from "@molis-ai/molis-work-service-connectors";
import { describeSqliteSchema, ensureStorageSpace, homeSqlitePath, personalStorageSpace, readDatabaseSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";

test("RAC-2382 RAC-2384 SLIM-05 both connector owner paths create and reopen tables in unified home/home.db", () => {
  const home = mkdtempSync(join(tmpdir(), "clean-home-connectors-"));
  try {
    for (let i = 0; i < 2; i++) {
      withConnectorConnections(home, () => undefined);
      withConnectorProtocols(home, () => undefined);
    }
    const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
    try {
      const schema = describeSqliteSchema(db);
      assert.ok(schema.tables.connector_authorization_results);
      assert.ok(schema.tables.connector_connections);
      assert.deepEqual(readDatabaseSpace(db), ensureStorageSpace(home));
      assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally { db.close(); }
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

test("RAC-2383 C-11 a home.db bound to another space is refused before either connector callback without changing bytes", () => {
  const home = mkdtempSync(join(tmpdir(), "clean-home-connectors-refusal-")), file = homeSqlitePath(home, "home");
  try {
    withConnectorConnections(home, () => undefined);
    releaseHeldHomeSqlite(home);
    const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
    const seeded = new DatabaseSync(file);
    try {
      seeded.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
      seeded.exec("INSERT INTO connector_authorization_results VALUES ('kept','fixture-state','fixture-connection','fixture-service','pending',100,'{}',NULL); PRAGMA wal_checkpoint(TRUNCATE);");
    } finally { seeded.close(); }
    const before = readFileSync(file); let called = false;
    for (const run of [() => withConnectorConnections(home, () => { called = true; }), () => withConnectorProtocols(home, () => { called = true; })]) {
      assert.throws(run, /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
      assert.equal(called, false);
      assert.deepEqual(readFileSync(file), before);
    }
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

import { homeSqlitePath, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openCharacters } from "@molis-ai/molis-work-module-characters";

test("W1-18-CHARACTER-SCHEMA-01 SLIM-05 an empty Character store initializes in home/home.db and current drafts reopen", () => {
  const home = mkdtempSync(join(tmpdir(), "character-baseline-"));
  try {
    const first = openCharacters(home, "owner");
    const draft = first.service.create({ title: "核对者", instructions: "", host_tools: null });
    first.close();
    const reopened = openCharacters(home, "owner");
    try { assert.deepEqual(reopened.service.get(draft.character_id), draft); }
    finally { reopened.close(); }
    const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
    try { assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'character_records'").get()); }
    finally { db.close(); }
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

test("W1-18-CHARACTER-SCHEMA-01 C-11 a foreign-space home.db refuses openCharacters without altering bytes", () => {
  const home = mkdtempSync(join(tmpdir(), "character-refused-")), filename = homeSqlitePath(home, "home");
  try {
    openCharacters(home, "owner").close();
    releaseHeldHomeSqlite(home);
    const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
    const db = new DatabaseSync(filename);
    try {
      db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } finally { db.close(); }
    const bytes = readFileSync(filename);
    assert.throws(() => openCharacters(home, "owner"), /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
    assert.deepEqual(readFileSync(filename), bytes);
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

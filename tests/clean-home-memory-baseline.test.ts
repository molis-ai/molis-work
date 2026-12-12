import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { acquireStorageOwner, describeSqliteSchema, homeSqlitePath, ensureStorageSpace, personalStorageSpace, readDatabaseSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { isMemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";
import { MemoryService, MEMORY_LEDGER_STORE, initializeMemoryForgetting, openMemoryLedger } from "@molis-ai/molis-work-service-memory";

test("RAC-2372 SLIM-05 memory ledger creates and reopens tables in unified home/home.db with zero upgrades", () => {
  const home = mkdtempSync(join(tmpdir(), "clean-memory-baseline-"));
  try {
    openMemoryLedger({ homeDirectory: home }).close(); openMemoryLedger({ homeDirectory: home }).close();
    const db = new DatabaseSync(homeSqlitePath(home, MEMORY_LEDGER_STORE), { readOnly: true });
    try {
      const schema = describeSqliteSchema(db);
      assert.ok(schema.tables.memory_markers);
      assert.ok(schema.tables.memory_prefs);
      assert.deepEqual(readDatabaseSpace(db), ensureStorageSpace(home));
      assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally { db.close(); }
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

test("RAC-2373 C-11 a foreign-space home.db refuses openMemoryLedger without altering bytes", () => {
  const home = mkdtempSync(join(tmpdir(), "clean-memory-refusal-")), file = homeSqlitePath(home, MEMORY_LEDGER_STORE);
  try {
    openMemoryLedger({ homeDirectory: home }).close();
    releaseHeldHomeSqlite(home);
    const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
    const db = new DatabaseSync(file);
    try {
      db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
      db.exec("INSERT INTO memory_markers VALUES ('owner','retained','time','{}'); PRAGMA wal_checkpoint(TRUNCATE);");
    } finally { db.close(); }
    const before = readFileSync(file);
    assert.throws(() => openMemoryLedger({ homeDirectory: home }), /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
    assert.deepEqual(readFileSync(file), before);
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

test("memory ledger v1 validates exact provider-attributed session-clear plans without legacy fallback", () => {
  const home = mkdtempSync(join(tmpdir(), "memory-ledger-v1-clean-")), file = homeSqlitePath(home, MEMORY_LEDGER_STORE);
  try {
    ensureStorageSpace(home);
    const setupOwner = acquireStorageOwner(join(home, "agent-runtime"));
    try {
      initializeMemoryForgetting({ homeDirectory: home, storageOwner: setupOwner, assertCurrent: () => {} });
      openMemoryLedger({ homeDirectory: home, storageOwner: setupOwner }).close();
    } finally { setupOwner.release(); }
    const planOf = (opId: string, scene: string, target: Record<string, unknown>) => ({
      version: 1, actor_id: "local-person", operation_id: opId,
      binding: { session: { session_id: `sess-${opId}`, runtime_id: "prologue" }, current_scene: scene, target },
      groups: [{ scope: "project", owner: "proj-1", operation_id: `grp-${opId}`, memories: [{ memory_id: `mem-${opId}`, version: 1 }], candidates: [] }],
      targets: [{ kind: "memory", id: `mem-${opId}`, scope: "project", owner: "proj-1", version: 1, operation_id: `tgt-${opId}`, learned: false }],
      started: true, complete: true, done: 1,
    });
    const db = new DatabaseSync(file);
    try {
      const insert = db.prepare("INSERT INTO memory_markers (actor_id, key, at, body) VALUES (?, ?, ?, ?)");
      insert.run("local-person", "memory-session-clear:coding-current", "2026-11-20T00:00:00.000Z", JSON.stringify(planOf("coding-current", "coding", { kind: "coding", id: "cs-1", project_id: "proj-1", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", provider_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" })));
      insert.run("local-person", "memory-session-clear:assistant-current", "2026-11-20T00:00:00.000Z", JSON.stringify(planOf("assistant-current", "assistant", { kind: "assistant", id: "w-1", project_id: "proj-1" })));
      insert.run("local-person", "memory-session-clear:unattributed-scene", "2026-11-20T00:00:00.000Z", JSON.stringify(planOf("unattributed-scene", "coding", { kind: "coding", id: "cs-2", project_id: "proj-1" })));
    } finally { db.close(); }
    const owner = acquireStorageOwner(join(home, "agent-runtime"));
    const ledger = openMemoryLedger({ homeDirectory: home, storageOwner: owner });
    try {
      const coding = ledger.marker("local-person", "memory-session-clear:coding-current")?.body as { binding?: { target?: Record<string, unknown> } };
      assert.equal(isMemorySessionTarget(coding.binding?.target), true);
      const assistant = ledger.marker("local-person", "memory-session-clear:assistant-current")?.body as { binding?: { target?: Record<string, unknown> } };
      assert.equal(isMemorySessionTarget(assistant.binding?.target), true);
      const unattributed = ledger.marker("local-person", "memory-session-clear:unattributed-scene")?.body as { binding?: { target?: Record<string, unknown> } };
      assert.equal(isMemorySessionTarget(unattributed.binding?.target), false, "non-assistant target without plugin_id/provider_id is never guessed");
      for (const opId of ["coding-current", "assistant-current", "unattributed-scene"]) {
        ledger.forgetting.accept({
          selection_mode: "exact-identities", actor_id: "local-person", operation_id: `grp-${opId}`,
          scope: "project", owner: "proj-1", memories: [{ memory_id: `mem-${opId}`, version: 1 }], candidates: [], source_event_ids: [],
        });
      }
      const service = new MemoryService({ ledger, backend: { withCaller: () => { throw new Error("unused"); } } as never });
      const page = service.listOperations({ actor_id: "local-person", project_id: "proj-1", consumer: "ui", person: true, current_scene: "common", purpose: "management" }, { scope: "project" });
      assert.deepEqual(page.items.map(item => [item.operation_id, item.cleanup]), [["grp-unattributed-scene", "needs-reconcile"]]);
    } finally { ledger.close(); owner.release(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

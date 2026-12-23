import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { MemoryChangeRecord, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import { acquireStorageOwner, homeSqlitePath } from "@molis-ai/molis-work-storage";
import { openMemoryLedger } from "@molis-ai/molis-work-service-memory";

test("W1-18-MEMORY-TX-01: a failed BEGIN leaves the ledger able to roll back and commit", () => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-memory-transaction-"));
  const ledger = openMemoryLedger({ homeDirectory });
  const other = new DatabaseSync(homeSqlitePath(homeDirectory, "home"));
  let ledgerClosed = false;
  try {
    other.exec("BEGIN IMMEDIATE");
    let workStarted = false;
    try {
      assert.throws(() => ledger.transaction(() => { workStarted = true; }), /database is locked/);
      assert.equal(workStarted, false);
    } finally {
      other.exec("ROLLBACK");
    }

    other.exec(`CREATE TRIGGER reject_second_marker BEFORE INSERT ON memory_tasks
      WHEN NEW.id = 'second' BEGIN SELECT RAISE(ABORT, 'second write failed'); END;`);
    assert.throws(() => ledger.transaction(() => {
      ledger.saveTask("tidy", "actor", "first", { value: "one" }, "2026-10-12T00:00:00Z");
      ledger.saveTask("tidy", "actor", "second", { value: "two" }, "2026-10-12T00:00:01Z");
    }), /second write failed/);
    assert.equal(ledger.task("tidy", "actor", "first"), null);
    assert.equal(ledger.task("tidy", "actor", "second"), null);
    assert.equal(other.prepare("SELECT COUNT(*) AS count FROM memory_tasks").get()?.count, 0);

    other.exec("DROP TRIGGER reject_second_marker");
    assert.equal(ledger.transaction(() => {
      ledger.saveTask("tidy", "actor", "first", { value: "one" }, "2026-10-12T00:00:00Z");
      return ledger.transaction(() => {
        ledger.saveTask("tidy", "actor", "second", { value: "two" }, "2026-10-12T00:00:01Z");
        return "committed";
      });
    }), "committed");
    ledger.close();
    ledgerClosed = true;

    const reopened = openMemoryLedger({ homeDirectory });
    try {
      assert.deepEqual(reopened.task("tidy", "actor", "first"), { id: "first", at: "2026-10-12T00:00:00Z", body: { value: "one" } });
      assert.deepEqual(reopened.task("tidy", "actor", "second"), { id: "second", at: "2026-10-12T00:00:01Z", body: { value: "two" } });
    } finally {
      reopened.close();
    }
  } finally {
    if (!ledgerClosed) ledger.close();
    other.close();
    rmSync(homeDirectory, { recursive: true, force: true });
  }
});


test("M25: ledger.changes filters by actor, authorized scopes and work before limiting visible results past >900 newer rows while scrubbing forgotten memories", t => {
  const homeDirectory = mkdtempSync(join(tmpdir(), "molis-memory-changes-sql-"));
  const storageOwner = acquireStorageOwner(join(homeDirectory, "agent-runtime"));
  const ledger = openMemoryLedger({ homeDirectory, storageOwner });
  t.after(() => { ledger.close(); storageOwner.release(); rmSync(homeDirectory, { recursive: true, force: true }); });

  const makeChange = (overrides: Partial<MemoryChangeRecord> & Pick<MemoryChangeRecord, "change_id" | "at">): MemoryChangeRecord => ({
    actor_id: "actor-main",
    owner: "project-a",
    scope: "project",
    project_id: "project-a",
    kind: "auto_kept",
    memory_id: `mem-${overrides.change_id}`,
    text: `Body for ${overrides.change_id}`,
    by: "policy",
    rule: "自动记住 · 规则 v1",
    trigger_evidence: [{ kind: "said", text: "evidence quote", at: overrides.at }],
    reason: "依据：你两次这样要求",
    work: { work_id: "work-target", title: "Target Work" },
    undoable: true,
    undo: { action: "remove" },
    state: "active",
    ...overrides,
  });

  ledger.transaction(() => {
    ledger.saveChange(makeChange({ change_id: "target-personal", scope: "personal", owner: "actor-main", project_id: null, at: "2026-10-01T00:00:01.000Z" }));
    ledger.saveChange(makeChange({ change_id: "target-project-a", scope: "project", owner: "project-a", at: "2026-10-01T00:00:02.000Z" }));
    ledger.saveChange(makeChange({ change_id: "target-char-a", scope: "character", owner: "char-a", at: "2026-10-01T00:00:03.000Z" }));
    ledger.saveChange(makeChange({ change_id: "target-forgotten", memory_id: "mem-forgotten", scope: "project", owner: "project-a", at: "2026-10-01T00:00:04.000Z" }));
    ledger.saveChange(makeChange({ change_id: "target-pending-forget", memory_id: "mem-pending-forget", scope: "project", owner: "project-a", at: "2026-10-01T00:00:05.000Z" }));
    ledger.saveChange(makeChange({ change_id: "unauthorized-project-b", scope: "project", owner: "project-b", project_id: "project-b", at: "2026-10-01T00:00:06.000Z" }));
    ledger.saveChange(makeChange({ change_id: "other-actor", actor_id: "actor-other", scope: "project", owner: "project-a", at: "2026-10-01T00:00:07.000Z" }));
    for (let i = 0; i < 960; i++) {
      const at = new Date(Date.UTC(2026, 10, 1, 0, 0, 0) + i * 1000).toISOString();
      ledger.saveChange(makeChange({
        change_id: `later-${i}`,
        at,
        work: { work_id: `work-other-${i % 30}`, title: `Other ${i % 30}` },
        undoable: false,
        undo: null,
      }));
    }
  });

  ledger.forget("mem-forgotten", "related");
  ledger.forgetting.accept({
    selection_mode: "exact-identities",
    actor_id: "actor-main",
    operation_id: "op-pending-forget",
    scope: "project",
    owner: "project-a",
    memories: [{ memory_id: "mem-pending-forget", version: 1 }],
    candidates: [],
    source_event_ids: [],
  });

  const authorizedScopes: ReadonlyArray<{ scope: MemoryScope; owner: string }> = [
    { scope: "personal", owner: "actor-main" },
    { scope: "project", owner: "project-a" },
    { scope: "character", owner: "char-a" },
  ];
  const found = ledger.changes("actor-main", 50, { scopes: authorizedScopes, work_id: "work-target" });
  assert.deepEqual(
    found.map(row => row.change_id),
    ["target-pending-forget", "target-forgotten", "target-char-a", "target-project-a", "target-personal"],
  );
  for (const id of ["target-pending-forget", "target-forgotten"]) {
    const scrubbed = found.find(row => row.change_id === id)!;
    assert.equal(scrubbed.content, undefined, "nothing left to read back");
    assert.equal(scrubbed.reason, null);
    assert.equal(scrubbed.trigger_evidence, undefined);
    assert.equal(scrubbed.undoable, false);
    assert.equal(scrubbed.undo, null);
  }
  const live = found.find(row => row.change_id === "target-project-a")!;
  assert.deepEqual([live.text, live.content, live.undoable], ["", {}, true], "the log keeps no words, only that there are some to read back");

  // Empty scope list never leaks rows, and large scope sets work via json_each without hitting SQLite bind caps.
  assert.deepEqual(ledger.changes("actor-main", 50, { scopes: [], work_id: "work-target" }), []);
  const manyScopes: Array<{ scope: MemoryScope; owner: string }> = [
    ...Array.from({ length: 270 }, (_, index) => ({ scope: "character" as const, owner: `char-extra-${index}` })),
    { scope: "project", owner: "project-a" },
  ];
  const manyFound = ledger.changes("actor-main", 2, { scopes: manyScopes, work_id: "work-target" });
  assert.deepEqual(manyFound.map(row => row.change_id), ["target-pending-forget", "target-forgotten"]);
});

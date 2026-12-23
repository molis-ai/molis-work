import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { MemoryForgettingDecision, MemoryForgettingSelection } from "@molis-ai/molis-work-contracts/services/memory";
import { acquireStorageOwner, type StorageOwner } from "@molis-ai/molis-work-storage";
import { openMemoryLedger } from "@molis-ai/molis-work-service-memory";

const accepted: MemoryForgettingDecision = { selection_mode: "related", operation_id: "person-delete", actor_id: "person-a", scope: "personal", owner: "person-a",
  accepted_at: "2026-11-04T00:00:00.000Z", memories: [{ memory_id: "canonical", version: 4 }],
  candidates: [{ candidate_id: "candidate", version: 2 }], source_event_ids: ["original-a", "original-b"] };
const selection = (change: Partial<MemoryForgettingSelection> = {}): MemoryForgettingSelection => { const { accepted_at: _time, ...fixed } = accepted; return { ...fixed, ...change }; };

function storage(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "molis-forgetting-owner-")));
  let owner: StorageOwner | undefined = acquireStorageOwner(join(home, "agent-runtime"));
  const close = () => { const held = owner; owner = undefined; held?.release(); };
  const input = () => ({ homeDirectory: home, storageOwner: owner! });
  t.after(() => { close(); fs.rmSync(home, { recursive: true, force: true }); });
  /** One row put there by something other than the ledger. */
  const row = (body: unknown, id = accepted.operation_id, actor = accepted.actor_id) => {
    openMemoryLedger({ homeDirectory: home }).close();
    const db = new DatabaseSync(join(home, "home", "home.db"));
    try { db.prepare("INSERT OR REPLACE INTO memory_tasks(kind,id,actor_id,at,body) VALUES ('forget',?,?,?,?)").run(id, actor, accepted.accepted_at, typeof body === "string" ? body : JSON.stringify(body)); }
    finally { db.close(); }
  };
  return { home, input, close, row, reopen() { close(); owner = acquireStorageOwner(join(home, "agent-runtime")); } };
}

test("an accepted decision is a row that survives reopening, is answered again unchanged, and cannot take another selection", t => {
  const f = storage(t); let ledger = openMemoryLedger(f.input());
  assert.deepEqual(ledger.forgetting.read(), { decisions: [] }, "a new Home has decided nothing");
  const result = ledger.forgetting.accept(selection({ source_event_ids: ["original-b", "original-a"] }));
  assert.deepEqual({ ...result, accepted_at: accepted.accepted_at }, accepted);
  const first = ledger;
  ledger.close(); f.reopen(); ledger = openMemoryLedger(f.input());
  t.after(() => ledger.close());
  assert.deepEqual(ledger.forgetting.read(), { decisions: [result] });
  assert.deepEqual(ledger.forgetting.accept(selection()), result, "the order the sources are given in is not a different decision");
  for (const change of [
    { scope: "project" as const, owner: "project-a" }, { memories: [{ memory_id: "canonical", version: 5 }] }, { memories: [{ memory_id: "another", version: 4 }] },
    { candidates: [] }, { source_event_ids: ["original-a"] }, { selection_mode: "exact-identities" as const, source_event_ids: [] },
  ]) assert.throws(() => ledger.forgetting.accept(selection(change)), { code: "memory.conflict" });
  assert.deepEqual(ledger.forgetting.read(), { decisions: [result] });
  assert.throws(() => first.forgetting.read(), /memory ledger .*closed/i);
});

test("decisions of other operations, spaces and people stand beside each other", t => {
  const f = storage(t), ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  for (const change of [{}, { operation_id: "later-delete", memories: [{ memory_id: "canonical", version: 8 }] },
    { operation_id: "project-delete", scope: "project" as const, owner: "project-b" }, { actor_id: "person-b", owner: "person-b" }]) ledger.forgetting.accept(selection(change));
  const { decisions } = ledger.forgetting.read();
  assert.deepEqual(decisions.map(item => [item.actor_id, item.operation_id, item.scope, item.owner, item.memories[0]!.version]), [
    ["person-a", "later-delete", "personal", "person-a", 8], ["person-a", "person-delete", "personal", "person-a", 4],
    ["person-a", "project-delete", "project", "project-b", 4], ["person-b", "person-delete", "personal", "person-b", 4]]);
});

test("only a complete fixed selection of identities is accepted, and an exact one never carries sources", t => {
  const f = storage(t), ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  for (const change of [{ selection_mode: "unknown" }, { selection_mode: "exact-identities" }, { text: "a body must never be stored here" }, { owner: "another-person" },
    { scope: "unknown" }, { operation_id: "" }, { memories: [{ memory_id: "canonical", version: 0 }] }, { candidates: [{ candidate_id: "candidate", version: 2.5 }] },
    { source_event_ids: ["original", "original"] }, { memories: [...accepted.memories, ...accepted.memories] }, { memories: [], candidates: [], source_event_ids: [] }])
    assert.throws(() => ledger.forgetting.accept({ ...selection(), ...change } as MemoryForgettingSelection), { code: "memory.forgetting_invalid" }, JSON.stringify(change));
  assert.deepEqual(ledger.forgetting.read().decisions, []);
  const exact = selection({ selection_mode: "exact-identities", source_event_ids: [] });
  assert.deepEqual(ledger.forgetting.accept(exact), { ...exact, accepted_at: ledger.forgetting.read().decisions[0]!.accepted_at });
});

const damaged = { "not JSON": "broken decision", "no selection": {}, "extra words": { ...accepted, text: "words" }, "an invalid time": { ...accepted, accepted_at: "not a date" },
  "another operation": { ...accepted, operation_id: "someone-else" }, "another person": { ...accepted, actor_id: "person-b", owner: "person-b" } };
for (const [fault, body] of Object.entries(damaged)) test(`a stored decision with ${fault} never becomes an empty decision set`, t => {
  const f = storage(t); f.row(body);
  const connections = new Set<DatabaseSync>(), exec = DatabaseSync.prototype.exec;
  const observed = t.mock.method(DatabaseSync.prototype, "exec", function(this: DatabaseSync, sql: string) { connections.add(this); return exec.call(this, sql); });
  assert.throws(() => openMemoryLedger(f.input()), { code: "memory.forgetting_invalid" });
  observed.mock.restore();
  assert.ok(connections.size > 0);
  for (const db of connections) assert.throws(() => db.prepare("SELECT 1").get(), { code: "ERR_INVALID_STATE" }, "no connection remains usable after construction failed");
});

test("a decision is its own durable commit: it is refused inside a transaction, without the storage owner, and after the owner is gone", t => {
  const f = storage(t), ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  assert.throws(() => ledger.transaction(() => ledger.forgetting.accept(selection())), { code: "memory.conflict" });
  assert.deepEqual(ledger.forgetting.read().decisions, []);
  const reader = openMemoryLedger({ homeDirectory: f.home });
  try { assert.throws(() => reader.forgetting.accept(selection()), { code: "memory.unavailable" }); } finally { reader.close(); }
  f.close();
  assert.throws(() => ledger.forgetting.accept(selection()), { code: "storage.owner.closed" });
  assert.throws(() => ledger.forgetting.read(), { code: "storage.owner.closed" });
});

test("the ledger's connection syncs every commit to the disk", t => {
  const f = storage(t), seen: string[] = [], exec = DatabaseSync.prototype.exec;
  const observed = t.mock.method(DatabaseSync.prototype, "exec", function(this: DatabaseSync, sql: string) {
    const result = exec.call(this, sql);
    if (sql.includes("fullfsync")) seen.push(...["synchronous", "fullfsync"].map(name => `${name}=${Object.values(this.prepare(`PRAGMA ${name}`).get()!)[0]}`));
    return result;
  });
  openMemoryLedger(f.input()).close(); observed.mock.restore();
  assert.deepEqual(seen, ["synchronous=2", "fullfsync=1"]);
});

test("every gate shares one frozen set of decisions until a connection writes", t => {
  const f = storage(t), ledger = openMemoryLedger(f.input()), other = openMemoryLedger({ homeDirectory: f.home });
  t.after(() => { other.close(); ledger.close(); });
  ledger.forgetting.accept(selection());
  const facts = ledger.forgetting.read();
  for (let i = 0; i < 100; i++) assert.equal(ledger.forgetting.read(), facts, "an ordinary check decodes nothing again");
  assert.ok(Object.isFrozen(facts.decisions[0]!.memories[0]));
  assert.deepEqual(other.forgetting.read(), facts, "another connection of the same Home sees the decision at once");
});

test("a removed memory and an accepted one lose their history at once, and stay so after a restart", t => {
  const f = storage(t); let ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  for (const id of ["canonical", "removed", "other"]) ledger.addRevision(id, { version: 1, change: "created", by: "person", at: "2026-11-06T00:00:00Z" });
  ledger.forget("removed", "related");
  ledger.forgetting.accept(selection());
  const left = () => ["canonical", "removed", "other"].map(id => [id, ledger.revisions(id).length, ledger.removed(id)]);
  assert.deepEqual(left(), [["canonical", 0, false], ["removed", 0, true], ["other", 1, false]]);
  ledger.close(); f.reopen(); ledger = openMemoryLedger(f.input());
  assert.deepEqual(left(), [["canonical", 0, false], ["removed", 0, true], ["other", 1, false]]);
  for (const id of ["canonical", "removed"]) assert.throws(() => ledger.addRevision(id, { version: 2, change: "edited", by: "person", at: "2026-11-06T00:00:00Z" }), { code: "memory.conflict" });
});

test("receipt batches read current facts at their boundaries and preserve all 752 identity checks and rows", t => {
  const f = storage(t);
  const ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  const original = DatabaseSync.prototype.prepare, read = ledger.forgetting.read;
  let factReads = 0;
  const markerIdentities = new Set<string>();
  t.mock.method(ledger.forgetting, "read", () => { factReads++; return read(); });
  t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    const statement = original.call(this, sql);
    if (sql.startsWith("SELECT id FROM memory_log WHERE entry='removed' AND id IN")) {
      const all = statement.all;
      t.mock.method(statement, "all", function(this: typeof statement, ...args: Parameters<typeof all>) {
        assert.ok(args.length > 0 && args.length <= 128, "the set query for removed memories stays bounded");
        for (const identity of args) markerIdentities.add(String(identity));
        return all.apply(this, args);
      });
    }
    return statement;
  });
  const uses = Array.from({ length: 752 }, (_, index) => ({ memory_id: `identity-${index}`, memory_version: 1,
    receipt_id: "complete-batch", at: "2026-11-06T00:00:00Z", consumer: "ui" as const, title: "Current recall", work_id: null,
    source: "recall" as const, state: index < 8 ? "returned" as const : "omitted" as const }));
  ledger.recordUses(uses);
  assert.equal(factReads, 1, "one fresh fact set for the whole batch");
  assert.deepEqual(markerIdentities, new Set(uses.map(use => use.memory_id)), "set queries still check every input identity");
  const persisted = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true });
  try {
    const rows = persisted.prepare("SELECT body FROM memory_log WHERE entry='use' AND receipt_id=? ORDER BY memory_id").all("complete-batch")
      .map(row => JSON.parse(String(row.body)));
    assert.deepEqual(rows, uses.toSorted((a, b) => a.memory_id.localeCompare(b.memory_id)), "all versions, states and identities actually persist");
    assert.equal(rows.filter(row => row.state === "returned").length, 8);
    assert.equal(rows.filter(row => row.state === "omitted").length, 744);
  } finally { persisted.close(); }
  ledger.recordUses([{ ...uses[0]!, receipt_id: "next-call" }]);
  assert.equal(factReads, 2, "a later batch obtains its own current facts");
  // Remove every identity across set-query and write boundaries, including returned and omitted rows.
  for (let parity = 0; parity < 2; parity++) {
    for (let index = parity; index < uses.length; index += 2)
      ledger.forget(uses[index]!.memory_id, "related");
    const receipt = `late-${parity}`;
    ledger.recordUses(uses.map(use => ({ ...use, receipt_id: receipt })));
    const persisted = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true });
    try {
      const rows = persisted.prepare("SELECT body FROM memory_log WHERE entry='use' AND receipt_id=? ORDER BY memory_id").all(receipt)
        .map(row => JSON.parse(String(row.body)));
      const survivors = parity === 0 ? uses.filter((_, index) => index % 2 === 1).map(use => ({ ...use, receipt_id: receipt })) : [];
      assert.deepEqual(rows, survivors.toSorted((a, b) => a.memory_id.localeCompare(b.memory_id)), "late batches never write a marked identity or suppress an unmarked peer");
    } finally { persisted.close(); }
  }
  ledger.forgetting.accept(selection());
  ledger.recordUses([{ ...uses[0]!, memory_id: "canonical", receipt_id: "accepted-before-batch" }]);
  const persistedAccepted = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true });
  try { assert.equal(persistedAccepted.prepare("SELECT COUNT(*) AS count FROM memory_log WHERE entry='use' AND receipt_id=?").get("accepted-before-batch")!.count, 0); }
  finally { persistedAccepted.close(); }
});

for (const fault of ["accepting", "released"] as const)
test(`receipt batch rolls back every staged row on ${fault} during synchronous SQLite execution`, t => {
  const f = storage(t);
  const ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  const prepare = DatabaseSync.prototype.prepare;
  let injected = false;
  const observe = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql);
    if (sql.startsWith("INSERT INTO memory_log")) {
      const run = statement.run;
      t.mock.method(statement, "run", function(this: typeof statement, ...args: Parameters<typeof run>) {
        const result = run.apply(this, args);
        if (!injected) { injected = true; if (fault === "accepting") ledger.forgetting.accept(selection()); else f.close(); }
        return result;
      });
    }
    return statement;
  });
  const use = { memory_id: "canonical", memory_version: 4, receipt_id: "rollback-whole-batch", at: "2026-11-06T00:00:00Z",
    consumer: "ui" as const, title: "No stale receipt", work_id: null, source: "recall" as const, state: "returned" as const };
  assert.throws(() => ledger.recordUses([use, { ...use, memory_id: "unrelated", state: "omitted" }]), { code: fault === "accepting" ? "memory.conflict" : "storage.owner.closed" });
  observe.mock.restore(); assert.equal(injected, true);
  const persisted = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true });
  try { assert.equal(persisted.prepare("SELECT (SELECT COUNT(*) FROM memory_log) + (SELECT COUNT(*) FROM memory_tasks) AS count").get()!.count, 0); }
  finally { persisted.close(); }
  if (fault === "accepting") {
    ledger.forgetting.accept(selection());
    ledger.recordUses([{ ...use, receipt_id: "late" }]);
    assert.deepEqual(ledger.uses({ memory_id: "canonical" }), [], "a receipt after the decision is fenced");
  }
});

test("catching an inner receipt refusal cannot commit what surrounds it", t => {
  const f = storage(t);
  const ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  let tried = false;
  const use = { get memory_id() { if (!tried) { tried = true; ledger.forgetting.accept(selection()); } return "canonical"; },
    receipt_id: "caught-inner", at: "2026-11-06T00:00:00Z", consumer: "ui" as const, title: "Outer caller catches refusal", work_id: null, state: "returned" as const };
  assert.throws(() => ledger.transaction(() => {
    assert.throws(() => ledger.recordUses([use]), { code: "memory.conflict" });
    ledger.saveTask("tidy", "person-a", "caught-inner", {}, use.at);
  }), { code: "memory.conflict" });
  assert.equal(tried, true);
  assert.equal(ledger.task("tidy", "person-a", "caught-inner"), null);
  assert.deepEqual([ledger.uses({}).length, ledger.forgetting.read().decisions.length], [0, 0]);
});

for (const phase of ["serialization", "sql"] as const)
test(`receipt set queries cannot revive a memory removed reentrantly during ${phase}`, t => {
  const f = storage(t);
  const ledger = openMemoryLedger(f.input()); t.after(() => ledger.close());
  ledger.addRevision("target-200", { version: 1, change: "created", by: "person", at: "2026-11-07T00:00:00Z" });
  let injected = false;
  const forget = () => { if (!injected) { injected = true; ledger.forget("target-200", "related"); } };
  const prepare = DatabaseSync.prototype.prepare;
  const observe = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql);
    if (phase === "sql" && sql.startsWith("INSERT INTO memory_log")) {
      const run = statement.run;
      t.mock.method(statement, "run", function(this: typeof statement, ...args: Parameters<typeof run>) {
        const result = run.apply(this, args); forget(); return result;
      });
    }
    return statement;
  });
  const uses = Array.from({ length: 260 }, (_, index) => ({ memory_id: `target-${index}`, receipt_id: "reentrant-set",
    at: "2026-11-07T00:00:00Z", consumer: "ui" as const, title: "Current selection", work_id: null, state: "omitted" as const }));
  const first = phase === "serialization" ? { ...uses[0]!, toJSON() { forget(); return uses[0]!; } } : uses[0]!;
  assert.throws(() => ledger.transaction(() => {
    assert.throws(() => ledger.recordUses([first, ...uses.slice(1)]), { code: "memory.conflict" });
    ledger.saveTask("tidy", "person-a", "caught-refusal", {}, uses[0]!.at);
  }), { code: "memory.conflict" });
  observe.mock.restore(); assert.equal(injected, true);
  const persisted = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true });
  try {
    assert.equal(persisted.prepare("SELECT COUNT(*) AS count FROM memory_log WHERE entry='use' AND receipt_id='reentrant-set'").get()!.count, 0,
      "neither the already-written chunk nor the later chunk survives the changed marker gate");
    assert.equal(ledger.task("tidy", "person-a", "caught-refusal"), null);
    assert.equal(ledger.revisions("target-200")[0]?.version, 1, "the enclosing SQL transaction also rolls back its reentrant cleanup");
    ledger.forget("target-200", "related");
    ledger.recordUses(uses.map(use => ({ ...use, receipt_id: "after-forgetting" })));
    const rows = persisted.prepare("SELECT memory_id FROM memory_log WHERE entry='use' AND receipt_id='after-forgetting'").all();
    assert.deepEqual(new Set(rows.map(row => String(row.memory_id))), new Set(uses.filter(use => use.memory_id !== "target-200").map(use => use.memory_id)));
    assert.deepEqual(ledger.revisions("target-200"), []);
  } finally { persisted.close(); }
});

test("receipt batches hold off a second SQLite writer and check the removal it commits on the next batch", t => {
  const f = storage(t);
  const ledger = openMemoryLedger(f.input()), writer = new DatabaseSync(join(f.home, "home", "home.db"));
  t.after(() => { writer.close(); ledger.close(); });
  writer.exec("PRAGMA busy_timeout=0");
  const mark = writer.prepare("INSERT INTO memory_log(entry,id,memory_id,at,body) VALUES ('removed',?1,?1,?2,'{}')");
  const use = { memory_id: "concurrent-marker", receipt_id: "before-marker", at: "2026-11-07T00:00:00Z", consumer: "ui" as const,
    title: "Concurrent marker", work_id: null, state: "returned" as const };
  const prepare = DatabaseSync.prototype.prepare;
  let attempted = false;
  const observe = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql);
    if (sql.startsWith("INSERT INTO memory_log")) {
      const run = statement.run;
      t.mock.method(statement, "run", function(this: typeof statement, ...args: Parameters<typeof run>) {
        if (!attempted) {
          attempted = true;
          assert.throws(() => mark.run(use.memory_id, use.at), /database is locked/,
            "BEGIN IMMEDIATE prevents another SQLite owner changing a marker between set reads and writes");
        }
        return run.apply(this, args);
      });
    }
    return statement;
  });
  ledger.recordUses([use]); observe.mock.restore();
  assert.equal(attempted, true);
  assert.equal(writer.prepare("SELECT COUNT(*) AS count FROM memory_log WHERE entry='use' AND receipt_id='before-marker'").get()!.count, 1);
  mark.run(use.memory_id, use.at);
  ledger.recordUses([{ ...use, receipt_id: "after-marker" }]);
  assert.equal(writer.prepare("SELECT COUNT(*) AS count FROM memory_log WHERE entry='use' AND receipt_id='after-marker'").get()!.count, 0);
  assert.deepEqual(ledger.uses({ memory_id: use.memory_id }), [], "the committed marker also hides the previous historical receipt");
});

test("receipt facts compare by content for the existing inspection reader without an owner", t => {
  const f = storage(t);
  const ledger = openMemoryLedger({ homeDirectory: f.home }); t.after(() => ledger.close());
  ledger.recordUses([{ memory_id: "unchanged", receipt_id: "inspection", at: "2026-11-06T00:00:00Z", consumer: "ui",
    title: "Structurally unchanged facts", work_id: null, state: "returned" }]);
  assert.equal(ledger.uses({ receipt_id: "inspection" })[0]?.memory_id, "unchanged");
});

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
  const held = f.input(); f.close();
  assert.throws(() => ledger.forgetting.accept(selection()), { code: "storage.owner.closed" });
  assert.throws(() => ledger.forgetting.read(), { code: "storage.owner.closed" });
  assert.throws(() => openMemoryLedger(held), { code: "storage.owner.closed" }, "nor does a new one open on it");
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
  assert.equal(other.forgetting.read().decisions.length, 1);
  ledger.forgetting.accept({ ...selection(), operation_id: "written-after-the-other-one-read" });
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

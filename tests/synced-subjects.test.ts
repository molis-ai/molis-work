/** Which of a plugin's things another device's records changed (120-4): told from the rows, whether a record is one thing, several or all of them. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginSyncCollection } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { CONTEXT_LEDGER_SCHEMA } from "@molis-ai/molis-work-module-context-ledger";
import { parsePluginSyncDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import type { SqliteReplica } from "@molis-ai/molis-work-sync-journal";
import { type SyncedChange, tellingReplica } from "../apps/local-host/dist/synced-subjects.js";

const collection = (subjects: PluginSyncCollection["subjects"]) => parsePluginSyncDeclaration({ protocol_version: 1, collections: [{ id: "all", title: "All", schema_version: 1, requires: [], subjects, ...({ adapter: { projection: "owner", conflict: "keep-both" }, tracking: [{ table: "goals", key: [{ literal: "goal" }, { column: "id" }] }] }) }] }).collections[0]!;

test("120-4 a record that holds many things tells only of those that are otherwise by now, with what belongs to them; one that is found by another name is told by its own", () => {
  const db = openSqliteConnection(":memory:");
  db.exec("CREATE TABLE goals (id TEXT PRIMARY KEY, title TEXT, state TEXT, version INTEGER); CREATE TABLE steps (id TEXT PRIMARY KEY, goal_id TEXT, text TEXT); INSERT INTO goals VALUES ('a','甲','open',1),('b','乙','open',1),('c','丙','open',1),('d','丁','open',7); INSERT INTO steps VALUES ('1','a','一'),('2','b','二')");
  /** Takes these in, one after the other, each as `change` has it. */
  const told = (of: PluginSyncCollection, keys: string[], change: string) => {
    const said: SyncedChange[] = [], replica = tellingReplica({ receive: () => { db.exec(change); } } as unknown as SyncReplicaAdapter, db as never, of, changes => { said.push(...changes); });
    for (const key of keys) replica.receive({ key } as never);
    return said;
  };
  const board = collection([{ kind: "goal", table: "goals", id: "id", record: "all", state: "state", revision: "version", parts: [{ table: "steps", of: "goal_id" }] }]), key = JSON.stringify(["project", "board", "project"]);
  assert.deepEqual(told(board, [key], "UPDATE goals SET title = '甲' WHERE id = 'a'; UPDATE steps SET text = '二二' WHERE id = '2'; UPDATE goals SET state = 'done', version = 2 WHERE id = 'c'; DELETE FROM goals WHERE id = 'd'; INSERT INTO goals VALUES ('e','戊',NULL,1)"), [
    { kind: "goal", id: "b", state: "open", revision: "1" }, { kind: "goal", id: "c", state: "done", revision: "2" }, { kind: "goal", id: "e", revision: "1", made: true }, { kind: "goal", id: "d", gone: true }]);
  // One that is not in it is none of this record's, whatever became of it.
  const one = collection([{ kind: "goal", table: "goals", id: "id" }]);
  assert.deepEqual(told(one, ["a"], "UPDATE goals SET title = '甲二' WHERE id = 'a'; UPDATE goals SET title = '乙二' WHERE id = 'b'"), [{ kind: "goal", id: "a" }]);
  assert.deepEqual(told(one, ["a key that is none", "[", JSON.stringify(["goal", "nobody"])], "UPDATE goals SET title = '甲三' WHERE id = 'a'"), []);
  const step = collection([{ kind: "step", table: "steps", id: "id", record: ["goal_id", "id"] }]);
  assert.deepEqual(told(step, [JSON.stringify(["goal", "a"])], "INSERT INTO steps VALUES ('3','a','三')"), [{ kind: "step", id: "3", made: true }]);
  for (const bad of [[], [{ kind: "goal" }], [{ kind: "", table: "goals", id: "id" }], [{ kind: "goal", table: "goals; --", id: "id" }], [{ kind: "goal", table: "goals", id: "id", record: "some" }], [{ kind: "goal", table: "goals", id: "id", parts: [{ table: "steps" }] }], [{ kind: "goal", table: "goals", id: "id", more: 1 }]]) assert.throws(() => collection(bad as never), { text_key: "common.error.invalid", message: /schema_declaration_invalid/u }, JSON.stringify(bad));
  db.close();
});

test("120-4 what a device counts for itself is no change, what stands in another table is told where it stands, and a row that is kept of something deleted says that it is gone", () => {
  const db = openSqliteConnection(":memory:");
  db.exec("CREATE TABLE goals (id TEXT PRIMARY KEY, title TEXT, kept TEXT, config TEXT); CREATE TABLE notes (id TEXT PRIMARY KEY, goal_id TEXT, text TEXT, place INTEGER) WITHOUT ROWID; CREATE TABLE stands (goal_id TEXT PRIMARY KEY, at TEXT); INSERT INTO goals VALUES ('a','甲','inbox','{}'),('b','乙','inbox','{}'); INSERT INTO notes VALUES ('1','a','一',1),('2','b','二',2); INSERT INTO stands VALUES ('a','open'),('b','open')");
  const sections = { kind: "board", platform: [], journal: false, business: [{ id: "goals", journalTypes: [], receiptOperations: [], sequenceFields: ["place"], tables: [{ name: "goals", columns: ["id", "title", "kept", "config"], keys: ["id"] }, { name: "notes", columns: ["id", "goal_id", "text", "place"], keys: ["id"] }, { name: "stands", columns: ["goal_id", "at"], keys: ["goal_id"] }] }] };
  const of = (gone: object) => parsePluginSyncDeclaration({ protocol_version: 1, collections: [{ id: "all", title: "All", schema_version: 1, requires: [], adapter: { projection: "owner", conflict: "keep-both" }, sections,
    subjects: [{ kind: "goal", table: "goals", id: "id", record: "all", state: { table: "stands", of: "goal_id", column: "at" }, gone, parts: [{ table: "notes", of: "goal_id" }] }] }] } as never).collections[0]!;
  const told = (gone: object, change: string, how?: string) => { const said: SyncedChange[] = []; tellingReplica({ receive: () => { db.exec(change); }, ...(how ? { inspectReceive: () => how } : {}) } as unknown as SqliteReplica, db as never, of(gone), changes => { said.push(...changes); }).receive({ key: "[\"board\"]" } as never); return said; };
  const discarded = { column: "kept", is: ["discarded"] }, retired = { column: "config", at: "/life/deleted_at" };
  assert.deepEqual(told(discarded, "UPDATE notes SET place = place + 10"), []);
  assert.deepEqual(told(discarded, "UPDATE stands SET at = 'done' WHERE goal_id = 'b'"), [{ kind: "goal", id: "b", state: "done" }]);
  assert.deepEqual(told(discarded, "UPDATE goals SET kept = 'discarded' WHERE id = 'a'"), [{ kind: "goal", id: "a", gone: true }]);
  assert.deepEqual(told(discarded, "UPDATE goals SET title = '甲二' WHERE id = 'a'"), [], "it is gone already");
  assert.deepEqual(told(retired, `UPDATE goals SET config = '{"life":{"deleted_at":"2027-01-01"}}' WHERE id = 'b'`), [{ kind: "goal", id: "b", gone: true }]);
  // Of this device's own, come back, nothing is looked at.
  for (const how of ["own", "acknowledge", "ignore", "cursor"]) assert.deepEqual(told(discarded, "UPDATE goals SET title = title || '.' WHERE id = 'b'", how), [], how);
  for (const gone of [{}, { column: "kept", is: [] }, { column: "kept", at: "life" }, { column: "kept", is: ["a"], at: "/b" }]) assert.throws(() => of(gone), { message: /schema_declaration_invalid/u }, JSON.stringify(gone));
  db.close();
});

test("120-4 a link the collection carries is a change of the plugin's thing at either end of it, and none of anybody else's", () => {
  const db = openSqliteConnection(":memory:"), own = "00000000-0000-4000-8000-00000000000a", other = "00000000-0000-4000-8000-00000000000b";
  db.exec(`${CONTEXT_LEDGER_SCHEMA}; CREATE TABLE goals (id TEXT PRIMARY KEY, title TEXT); INSERT INTO goals VALUES ('a','甲'),('b','乙'),('c','丙')`);
  const end = (plugin_id: string, id: string) => JSON.stringify({ module: "plugins", plugin_id, object_type: "goal", id, version: null, scope: { kind: "personal", id: "project" } });
  const link = (key: string, source: string, target: string) => `INSERT INTO context_edges VALUES ('personal','project','${key}',1,'uses','${source}','${target}','person','said','2027-01-02T00:00:00.000Z','active')`;
  const sections = { kind: "board", platform: ["relation-edges"], journal: false, business: [{ id: "goals", journalTypes: [], receiptOperations: [], sequenceFields: [], tables: [{ name: "goals", columns: ["id", "title"], keys: ["id"] }] }] };
  const of = parsePluginSyncDeclaration({ protocol_version: 1, collections: [{ id: "all", title: "All", schema_version: 1, requires: [], adapter: { projection: "owner", conflict: "keep-both" }, sections, subjects: [{ kind: "goal", table: "goals", id: "id", record: "all" }] }] } as never).collections[0]!;
  const told = (change: string) => { const said: SyncedChange[] = []; tellingReplica({ receive: () => { db.exec(change); } } as unknown as SyncReplicaAdapter, db as never, { ...of, plugin_uuid: own }, changes => { said.push(...changes); }).receive({ key: "[\"board\"]" } as never); return said; };
  assert.deepEqual(told(link("one", end(own, "a"), end(other, "c"))), [{ kind: "goal", id: "a" }]);
  assert.deepEqual(told(link("two", end(other, "a"), end(own, "b"))), [{ kind: "goal", id: "b" }]);
  assert.deepEqual(told(link("three", end(other, "a"), end(other, "b"))), []);
  assert.deepEqual(told("UPDATE context_edges SET state = 'removed' WHERE edge_key = 'one'"), [{ kind: "goal", id: "a" }]);
  db.close();
});

test("120-4 what comes in by the hundred is noted together and waited out once, also what came in just before the Host closes", async t => {
  const home = await mkdtemp(join(tmpdir(), "synced-")), handed: number[] = [];
  t.after(() => rm(home, { recursive: true, force: true }));
  const open = () => new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("nobody is woken"); } } });
  const services = open(), owner = { install_id: "system.listener", plugin_id: "system.listener", partition_id: "project" };
  services.subscribeDue(owner, "any", { to: "project", quiet_ms: 120_000, most_ms: 1_800_000 });
  const report = t.mock.method(services.due, "report");
  for (let n = 0; n < 300; n += 1) services.objectsSynced("project", "plugin", [{ kind: "doc", id: `d${n}`, made: true }]);
  assert.equal(report.mock.callCount(), 0);
  // What is done here meanwhile comes after it, and so does whoever begins to wait.
  services.objectsChanged("project", "plugin", [{ kind: "doc", id: "d0" }], [], { state: "done" });
  services.objectsSynced("project", "plugin", [{ kind: "doc", id: "d1" }]);
  services.subscribeDue({ ...owner, partition_id: "another" }, "any", { to: "project", quiet_ms: 120_000, most_ms: 1_800_000 });
  services.objectsSynced("project", "plugin", [{ kind: "doc", id: "d2" }]);
  // A register that is busy just then is told again with what came meanwhile.
  const busy = new PartitionPlatformServices({ home: join(home, "busy"), assembly: { acquire: async () => { throw new Error("nobody is woken"); } } }), noted = t.mock.method(busy.due, "report", () => false);
  noted.mock.mockImplementationOnce(() => { throw new Error("database is locked"); });
  busy.objectsSynced("project", "plugin", [{ kind: "doc", id: "b0" }]);
  for (const end = Date.now() + 10_000; noted.mock.callCount() < 1 && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 20));
  busy.objectsSynced("project", "plugin", [{ kind: "doc", id: "b1" }]);
  for (const end = Date.now() + 10_000; noted.mock.callCount() < 2 && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(noted.mock.calls.map(({ arguments: [, changes] }) => changes!.map(({ subject }) => subject.id)), [["b0"], ["b0", "b1"]]);
  busy.close();
  services.close();
  handed.push(...report.mock.calls.map(({ arguments: [, changes] }) => changes.length));
  assert.deepEqual(handed, [300, 1, 1, 1]);
  const again = open();
  t.after(() => { again.close(); });
  const { items } = again.due.entries({ partition_id: "project" });
  assert.deepEqual([items.length, again.due.asItStands(items[0]!).change?.changes?.length, again.due.lastOf("project", { plugin_uuid: "plugin", kind: "doc", id: "d0" })?.state], [1, 300, "done"]);
});

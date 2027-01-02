/** Which of a plugin's things another device's records changed (120-4): told from the rows, whether a record is one thing, several or all of them. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginSyncCollection } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { parsePluginSyncDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { type SyncedChange, tellingReplica } from "../apps/local-host/dist/synced-subjects.js";

const collection = (subjects: PluginSyncCollection["subjects"]) => parsePluginSyncDeclaration({ protocol_version: 1, collections: [{ id: "all", title: "All", schema_version: 1, requires: [], subjects, ...({ adapter: { projection: "owner", conflict: "keep-both" }, tracking: [{ table: "goals", key: [{ literal: "goal" }, { column: "id" }] }] }) }] }).collections[0]!;

test("120-4 a record that holds many things tells only of those that are otherwise by now, with what belongs to them; one that is found by another name is told by its own", () => {
  const db = openSqliteConnection(":memory:");
  db.exec("CREATE TABLE goals (id TEXT PRIMARY KEY, title TEXT, state TEXT, version INTEGER); CREATE TABLE steps (id TEXT PRIMARY KEY, goal_id TEXT, text TEXT); INSERT INTO goals VALUES ('a','甲','open',1),('b','乙','open',1),('c','丙','open',1),('d','丁','open',7); INSERT INTO steps VALUES ('1','a','一'),('2','b','二')");
  /** Takes these in, one after the other, each as `change` has it. */
  const told = (of: PluginSyncCollection, keys: string[], change: string) => {
    const said: SyncedChange[] = [], replica = tellingReplica({ receive: () => { db.exec(change); } } as unknown as SyncReplicaAdapter, db as never, of.subjects!, changes => { said.push(...changes); });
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

test("120-4 what comes in by the hundred is noted together and waited out once, also what came in just before the Host closes", async t => {
  const home = await mkdtemp(join(tmpdir(), "synced-")), handed: number[] = [];
  t.after(() => rm(home, { recursive: true, force: true }));
  const open = () => new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("nobody is woken"); } } });
  const services = open(), owner = { install_id: "system.listener", plugin_id: "system.listener", partition_id: "project" };
  services.subscribeDue(owner, "any", { to: "project", quiet_ms: 120_000, most_ms: 1_800_000 });
  const report = t.mock.method(services.due, "report");
  for (let n = 0; n < 300; n += 1) services.objectsSynced("project", "plugin", [{ kind: "doc", id: `d${n}`, made: true }]);
  assert.equal(report.mock.callCount(), 0);
  services.close();
  handed.push(...report.mock.calls.map(({ arguments: [, changes] }) => changes.length));
  assert.deepEqual(handed, [300]);
  const again = open();
  t.after(() => { again.close(); });
  const { items } = again.due.entries({ partition_id: "project" });
  assert.deepEqual([items.length, again.due.asItStands(items[0]!).change?.changes?.length], [1, 300]);
});

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { WORKFLOWS_DATABASE, workflowsManifest, type WorkflowsStore } from "@molis-ai/molis-work-plugin-workflows";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";

const caller: ActionExecutionContext = { actor_id: "test", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };

// W5-01-WORKFLOWS-STORE-01: the unique declaration is the library in each partition (U2), and local edits compose by field.
test("W5-01-WORKFLOWS-STORE-01: one Workflows declaration and one SQL port under the partition's library", async t => {
  assert.equal(workflowsManifest.databases?.partition, WORKFLOWS_DATABASE);
  const home = await mkdtemp(join(tmpdir(), "workflows-store-"));
  const store = openWorkflowsStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<WorkflowsStore>(run => run(store));
  const created = await stores.write(caller, current => current.create({ title: "Flow", chain: { stations: [], links: [] } }));
  assert.equal(stores.read(current => current.get(created.workflow_id)).title, "Flow");
  assert.deepEqual(stores.read(current => current.list()).map(item => item.workflow_id), [created.workflow_id]);
  const other = store.get(created.workflow_id);
  assert.equal(store.update(created.workflow_id, { title: "Flow 2" }).revision, 2);
  const merged = store.update(other.workflow_id, { revision: other.revision, chain: { stations: Array.from({ length: 13 }, (_, i) => ({ station_id: "s" + i, plugin: "feed" })), links: [] } });
  assert.equal(merged.revision, 3);
  assert.equal(store.get(created.workflow_id).stations.length, 13);
  assert.equal(store.get(created.workflow_id).title, "Flow 2");
  assert.equal(store.get(created.workflow_id).stations[0]!.plugin, "feed");
});

// W5-01-WORKFLOWS-STORE-02: the authority wait comes before the callback, so a refusal never enters the write.
test("W5-01-WORKFLOWS-STORE-02: a refused beforeEffect does not enter the write", async t => {
  const home = await mkdtemp(join(tmpdir(), "workflows-store-refused-"));
  const store = openWorkflowsStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<WorkflowsStore>(run => run(store));
  let entered = false;
  const refused: ActionExecutionContext = { ...caller, beforeEffect: async () => { throw new Error("refused"); } };
  await assert.rejects(stores.write(refused, () => { entered = true; return 0; }), /refused/u);
  assert.equal(entered, false);
  assert.deepEqual(store.list(), []);
});

// An undo does not move the run: a write that started before it is made again over the stored run with the undo kept,
// and any other change made meanwhile is still a conflict.
test("a write that started before an undo keeps the undo; a write that started before any other change is refused", async t => {
  const home = await mkdtemp(join(tmpdir(), "workflows-store-undo-"));
  const store = openWorkflowsStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const workflow = store.create({ title: "Flow", chain: { stations: [{ station_id: "s1", plugin: "feed" }, { station_id: "s2", plugin: "inbox" }], links: [] } });
  const started = store.startInstance(workflow, { plugin: "feed", item_id: "item-1", title: "Item" });
  const step = (instance: typeof started, index: number, change: object) => ({ ...instance, updated_at: new Date().toISOString(),
    steps: instance.steps.map((item, at) => at === index ? { ...item, ...change } : item) });

  const read = store.instance(started.instance_id);
  const undone = store.saveInstance(read, step(read, 0, { undone_at: "2026-12-05T00:00:00.000Z" }));
  const advanced = store.saveInstance(read, step(read, 1, { result: { ticket_id: 7 } }));
  assert.equal(advanced.steps[0]!.undone_at, "2026-12-05T00:00:00.000Z", "the undo stays");
  assert.deepEqual(advanced.steps[1]!.result, { ticket_id: 7 }, "and the stale write keeps what it brought back");
  assert.ok(advanced.updated_at > undone.updated_at);
  assert.deepEqual(store.instance(started.instance_id).steps, advanced.steps, "a reload reads the same");

  const stale = store.instance(started.instance_id);
  store.saveInstance(stale, step(stale, 1, { result: { ticket_id: 8 } }));
  assert.throws(() => store.saveInstance(stale, step(stale, 1, { result: { ticket_id: 9 } })), { code: "workflows.conflict" });
  assert.deepEqual(store.instance(started.instance_id).steps[1]!.result, { ticket_id: 8 });

  // A change to the run's chain alone is a change too: a write that started before it is refused, not made over it.
  const beforeChain = store.instance(started.instance_id);
  const rechained = store.saveInstance(beforeChain, { ...beforeChain, updated_at: new Date().toISOString(),
    chain: { ...beforeChain.chain, stations: beforeChain.chain.stations.map((station, at) => at === 1 ? { ...station, plugin: "files" } : station) } });
  assert.throws(() => store.saveInstance(beforeChain, step(beforeChain, 1, { result: { ticket_id: 10 } })), { code: "workflows.conflict" });
  assert.deepEqual(store.instance(started.instance_id).chain, rechained.chain);
});

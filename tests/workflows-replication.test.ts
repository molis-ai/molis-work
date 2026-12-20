import { emptyFixedVersions } from "./fixtures/published-object.js";
import { noWorkflowModel } from "./fixtures/workflows-actions.js";
import { syncRefusal } from './fixtures/sync-refusal.js';
import {openWorkflowsStore} from "./fixtures/plugin-sync-stores.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { type AggregateReplicaContext } from "@molis-ai/molis-work-module-sync-replication";
import type { SyncEvent, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import {createWorkflowsActionHandlers, manualLink, newStation, workflowsActions, type WorkflowsActionPorts, WORKFLOWS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-workflows";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";

const importedRun = { code: "workflows.invalid", text_key: "workflows.error.run-other-device" };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "workflows-sync-"));
  const homes = [join(root, "a"), join(root, "b")];
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  homes.forEach(home => ensureStorageSpace(home, space));
  const stores = homes.map(home => openWorkflowsStore(home, "project"));
  const replicas: SyncReplicaAdapter[] = stores.map(store => store.replica({
    spaceId: space.spaceId,
    authorize() {},
    canUploadProject: projectId => projectId === "project",
    project(projectId) { assert.equal(projectId, "project"); return { title: "测试项目" }; },
    hasArtifact: () => true,
  } satisfies AggregateReplicaContext));
  let revision = 0;
  const deliver = (event: SyncEvent, target = replicas[1]!) => target.receive(event);
  const take = () => {
    const mutation = replicas[0]!.next();
    assert.ok(mutation);
    const event = { ...mutation, revision: ++revision };
    replicas[0]!.receive(event);
    return event;
  };
  t.after(() => { stores.forEach(store => store.close()); rmSync(root, { recursive: true, force: true }); });
  return { homes, stores, replicas, take, deliver, revision: () => ++revision };
}

test("workflow definitions and instance history transfer without handing execution authority to the target", t => {
  const f = fixture(t);
  const [a, b] = f.stores;
  const flow = a!.create({ title: "写作流程", chain: {
    stations: [newStation("pages"), newStation("inbox")], links: [manualLink()],
  } });
  const instance = a!.startInstance(flow, { plugin: "pages", item_id: "document", title: "文章" });
  const definition = f.take();
  const history = f.take();
  assert.match(definition.key, /workflow/);
  assert.match(history.key, /instance/);
  f.deliver(definition);
  f.deliver(history);
  assert.deepEqual(b!.get(flow.workflow_id).stations, flow.stations);
  assert.deepEqual(b!.instance(instance.instance_id).steps, instance.steps);
  assert.throws(() => b!.assertExecutableInstance(instance.instance_id), importedRun);
  assert.throws(() => b!.stopInstance(instance.instance_id), importedRun);
  assert.throws(() => b!.saveInstance(instance, { ...instance, status: "done" }), importedRun);
  assert.equal(f.replicas[1]!.next(), null);
  const previous = b!.get(flow.workflow_id);
  a!.update(flow.workflow_id, { title: "新版流程" });
  f.deliver(f.take());
  assert.ok(b!.get(flow.workflow_id).revision > previous.revision);
  assert.equal(b!.update(flow.workflow_id, { title: "后来的编辑" }).title, "后来的编辑", "a local save after the synced one stands (D6)");
});

test("out-of-order instance waits for its definition and a local active instance is never overwritten", t => {
  const f = fixture(t);
  const [a, b] = f.stores;
  const flow = a!.create({ title: "流程", chain: {
    stations: [newStation("pages"), newStation("inbox")], links: [manualLink()],
  } });
  const instance = a!.startInstance(flow, { plugin: "pages", item_id: "document", title: "文章" });
  const definition = f.take(), history = f.take();
  f.deliver({ ...history, revision: 1 });
  assert.equal(f.replicas[1]!.conflicts()[0]?.waiting, true);
  f.deliver({ ...definition, revision: 2 });
  f.replicas[1]!.retryWaiting!();
  assert.equal(f.replicas[1]!.counts().conflicts, 0);
  assert.equal(b!.instance(instance.instance_id).title, "文章");

  const local = b!.startInstance(flow, { plugin: "pages", item_id: "local", title: "本地运行" });
  const own = f.replicas[1]!.next();
  assert.ok(own);
  f.replicas[1]!.receive({ ...own, revision: 3 });
  const sourceDb = new DatabaseSync(partitionLibraryFile(f.homes[1]!, "project", WORKFLOWS_PLUGIN_ID));
  const targetDb = new DatabaseSync(partitionLibraryFile(f.homes[0]!, "project", WORKFLOWS_PLUGIN_ID));
  try {
    const source = sourceDb.prepare("SELECT * FROM instances WHERE instance_id=?").get(local.instance_id) as Record<string, string | number>;
    const columns = Object.keys(source);
    targetDb.prepare("INSERT INTO instances (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") + ")")
      .run(...columns.map(column => column === "title" ? "远端运行" : source[column]!));
  } finally { sourceDb.close(); targetDb.close(); }
  f.deliver({ ...f.take(), revision: 4 });
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.equal(b!.instance(local.instance_id).title, "本地运行");
  assert.throws(() => f.replicas[1]!.resolve(f.replicas[1]!.conflicts()[0]!.key, "remote"), syncRefusal('workflows.error.sync_instance_running'));
});

test("workflow data is scoped to personal space and malformed payloads cannot replace a valid definition", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "安全流程", chain: {
    stations: [newStation("pages"), newStation("inbox")], links: [manualLink()],
  } });
  const event = f.take();
  f.deliver(event);
  const invalid = structuredClone(event.value) as { record: Record<string, unknown> };
  invalid.record.title = 123;
  f.deliver({ ...event, operationId: "invalid", value: invalid, revision: 2 });
  assert.equal(b.get(flow.workflow_id).title, "安全流程");
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.throws(() => b.replica({ spaceId: "wrong", authorize() {}, canUploadProject: () => true,
    project: () => ({ title: "x" }), hasArtifact: () => true }), /空间/);
});

test("imported workflow history is blocked at the public continue action before downstream dispatch", async t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "仅供查看", chain: {
    stations: [newStation("pages"), newStation("inbox")], links: [manualLink()],
  } });
  const instance = a.startInstance(flow, { plugin: "pages", item_id: "document", title: "文章" });
  f.deliver(f.take());
  f.deliver(f.take());
  let dispatched = 0;
  const ports: WorkflowsActionPorts = {
    fixedVersions: emptyFixedVersions,
    read: run => run(b),
    write: async (caller, run) => { await caller.beforeEffect(); return run(b); },
    content: () => ({}) as ReturnType<WorkflowsActionPorts["content"]>,
    actions: () => ({
      discover: async () => { dispatched++; throw new Error("action discovery must not run"); },
      invoke: async () => { dispatched++; throw new Error("action invocation must not run"); },
      check: async () => { dispatched++; throw new Error("action validation must not run"); },
    }),
    textModel: () => noWorkflowModel,
  };
  const handler = createWorkflowsActionHandlers("project", ports)
    .find(row => row.capability_id === workflowsActions.continue.capability_id);
  assert.ok(handler);
  await assert.rejects(
    handler.handle({
      actor_id: "alice", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: ["workflows:read", "workflows:write", "model:invoke"],
      beforeEffect: async () => {},
    } as never, { id: instance.instance_id }) as Promise<unknown>,
    importedRun,
  );
  assert.equal(dispatched, 0, "the handler must not dispatch downstream");
});

test("imported workflow execution marker and history survive reopening the target Home", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "可重启的历史", chain: {
    stations: [newStation("pages"), newStation("inbox")], links: [manualLink()],
  } });
  const instance = a.startInstance(flow, { plugin: "pages", item_id: "document", title: "文章" });
  a.stopInstance(instance.instance_id);
  f.deliver(f.take());
  f.deliver(f.take());
  const received = b.instance(instance.instance_id);
  assert.equal(received.status, "stopped");
  const reopened = openWorkflowsStore(f.homes[1]!, "project");
  try {
    assert.deepEqual(reopened.instance(instance.instance_id), received);
    assert.throws(() => reopened.assertExecutableInstance(instance.instance_id), importedRun);
  } finally { reopened.close(); }
});

test("F-plugins-rest-01: Workflows sync counts titles in Unicode code points and rejects whitespace-only titles", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const title = "😀".repeat(120);
  const flow = a.create({ title, chain: { stations: [newStation("pages"), newStation("inbox")], links: [manualLink()] } });
  const instance = a.startInstance(flow, { plugin: "pages", item_id: "doc", title });
  const defEvent = f.take(), instEvent = f.take();
  f.deliver(defEvent);
  f.deliver(instEvent);
  assert.equal(f.replicas[1]!.counts().conflicts, 0);
  assert.equal(b.get(flow.workflow_id).title, title);
  assert.equal(b.instance(instance.instance_id).title, title);
  const blank = structuredClone(defEvent.value) as { record: { title: string } };
  blank.record.title = "   ";
  f.deliver({ ...defEvent, operationId: "blank-title", value: blank, revision: f.revision() });
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.equal(b.get(flow.workflow_id).title, title);
});

test("Decision 105: Workflows keeps unknown extra fields on envelope, project and record across round-trip, conflicts and deletion", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "前向流程", chain: { stations: [newStation("pages"), newStation("inbox")], links: [manualLink()] } });
  const instance = a.startInstance(flow, { plugin: "pages", item_id: "doc", title: "前向运行" });
  const defEvent = f.take(), instEvent = f.take();
  const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as {
    format: number; spaceId: string; project: Record<string, unknown>; record: Record<string, unknown>;
  } & Record<string, unknown>;
  const inject = (value: unknown, tag: string) => {
    const base = wire(value);
    const rawRecord = JSON.stringify(base.record).slice(1);
    return JSON.parse(
      JSON.stringify({ envelope_tag: tag, ...base, project: { ...base.project, project_tag: tag }, record: "@" })
        .replace('"record":"@"', `"record":{"future_note":${JSON.stringify(tag)},"__proto__":{"polluted":true},${rawRecord}`),
    ) as typeof base;
  };

  f.deliver({ ...defEvent, value: inject(defEvent.value, "def-v2") });
  f.deliver({ ...instEvent, value: inject(instEvent.value, "inst-v2") });
  assert.deepEqual(f.replicas[1]!.conflicts(), []);
  assert.equal(({} as Record<string, unknown>).polluted, undefined, "__proto__ stays data, never a prototype");

  b.update(flow.workflow_id, { title: "B 修改流程" });
  const up = f.replicas[1]!.next();
  assert.ok(up);
  const sent = wire(up.value);
  assert.equal(sent.record.title, "B 修改流程");
  assert.equal(sent.envelope_tag, "def-v2");
  assert.equal(sent.project.project_tag, "def-v2");
  assert.equal(sent.record.future_note, "def-v2");
  assert.deepEqual(Object.getOwnPropertyDescriptor(sent.record, "__proto__")?.value, { polluted: true });

  // Acknowledge B's outbound edit before testing remote deletion on B.
  f.replicas[1]!.acknowledge(up.key, up.operationId, f.revision());

  // Held conflict keeps unknown fields via readReceived and applies them when remote wins.
  a.update(flow.workflow_id, { title: "A 冲突流程" });
  const conflictVal = wire(up.value);
  conflictVal.record.title = "远端胜出流程";
  conflictVal.record.future_note = "conflict-v2";
  f.deliver({ ...up, operationId: "wf-conflict-extra", revision: f.revision(), value: conflictVal }, f.replicas[0]!);
  assert.equal(f.replicas[0]!.counts().conflicts, 1);
  f.replicas[0]!.resolve(defEvent.key, "remote");
  a.update(flow.workflow_id, { title: "A 再改流程" });
  const after = wire(f.replicas[0]!.next()!.value);
  assert.equal(after.record.title, "A 再改流程");
  assert.equal(after.record.future_note, "conflict-v2");
  assert.equal(after.envelope_tag, "def-v2");

  // Remote deletion clears kept extras cleanly.
  const db = new DatabaseSync(partitionLibraryFile(f.homes[1]!, "project", WORKFLOWS_PLUGIN_ID));
  try {
    const extrasTable = `${b.namespace}_replica_extras`;
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 2);
    f.deliver({ ...instEvent, operationId: "inst-del", revision: f.revision(), value: null });
    f.deliver({ ...defEvent, operationId: "def-del", revision: f.revision(), value: null });
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 0);
  } finally { db.close(); }
  assert.throws(() => b.instance(instance.instance_id), { code: "workflows.not_found" });
});

import { workflowsTestService } from "./fixtures/workflows-actions.js";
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
import { parseSteps, workflowsActions, WORKFLOWS_PLUGIN_ID, type RunView } from "@molis-ai/molis-work-plugin-workflows";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

test.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workflows", "zh")] }));

const importedRun = { code: "workflows.invalid", text_key: "workflows.error.run-other-device" };

const STEPS = parseSteps([{ step_id: "step-write", type: "ai", instructions: "写一段", uses: [] }, { step_id: "step-look1", type: "review", uses: [{ step: "step-write", path: "text" }] }]);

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
  const flow = a!.create({ title: "写作流程", steps: STEPS });
  const run = a!.beginRun(flow);
  const definition = f.take();
  const history = f.take();
  assert.match(definition.key, /workflow/);
  assert.match(history.key, /run/);
  f.deliver(definition);
  f.deliver(history);
  assert.deepEqual(b!.get(flow.workflow_id).steps, flow.steps);
  assert.deepEqual(b!.run(run.run_id).steps, run.steps);
  assert.throws(() => b!.assertOwnRun(run.run_id), importedRun);
  assert.throws(() => b!.stopRun(run.run_id), importedRun);
  assert.throws(() => b!.saveRun(run, { ...run, state: "done" }), importedRun);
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
  const flow = a!.create({ title: "流程", steps: STEPS });
  const run = a!.beginRun(flow);
  const definition = f.take(), history = f.take();
  f.deliver({ ...history, revision: 1 });
  assert.equal(f.replicas[1]!.conflicts()[0]?.waiting, true);
  f.deliver({ ...definition, revision: 2 });
  f.replicas[1]!.retryWaiting!();
  assert.equal(f.replicas[1]!.counts().conflicts, 0);
  assert.equal(b!.run(run.run_id).title, "流程");

  const local = b!.beginRun(flow);
  const own = f.replicas[1]!.next();
  assert.ok(own);
  f.replicas[1]!.receive({ ...own, revision: 3 });
  const sourceDb = new DatabaseSync(partitionLibraryFile(f.homes[1]!, "project", WORKFLOWS_PLUGIN_ID));
  const targetDb = new DatabaseSync(partitionLibraryFile(f.homes[0]!, "project", WORKFLOWS_PLUGIN_ID));
  try {
    const source = sourceDb.prepare("SELECT * FROM workflow_runs WHERE run_id=?").get(local.run_id) as Record<string, string | number>;
    const columns = Object.keys(source);
    targetDb.prepare("INSERT INTO workflow_runs (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") + ")")
      .run(...columns.map(column => column === "title" ? "远端运行" : source[column]!));
  } finally { sourceDb.close(); targetDb.close(); }
  f.deliver({ ...f.take(), revision: 4 });
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.equal(b!.run(local.run_id).title, "流程", "this computer's own copy stays");
  assert.throws(() => f.replicas[1]!.resolve(f.replicas[1]!.conflicts()[0]!.key, "remote"), syncRefusal('workflows.error.sync_run_open'));
});

test("workflow data is scoped to personal space and malformed payloads cannot replace a valid definition", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "安全流程", steps: STEPS });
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

test("paths travel with their steps, and a run with one state for each step inside them; one whose ids were made up on the way is refused", t => {
  const f = fixture(t), [a, b] = f.stores, steps = parseSteps([STEPS[0], { step_id: "step-judge", type: "judge", uses: [{ step: "step-write", path: "text" }], test: { operator: "not_empty" }, otherwise: "show",
    paths: [{ path_id: "path-yes-1", when: ["yes"], steps: [STEPS[1]] }, { path_id: "path-no-01", when: ["no"], steps: [] }] }]);
  const flow = a!.create({ title: "分路", steps }), run = a!.beginRun(flow), definition = f.take(), history = f.take();
  f.deliver(definition); f.deliver(history);
  assert.deepEqual([b!.get(flow.workflow_id).steps, b!.run(run.run_id).steps.map(step => step.step_id)], [steps, ["step-write", "step-judge", "step-look1"]]);
  const record = structuredClone(definition.value) as { record: Record<string, unknown> };
  record.record.steps_json = JSON.stringify(steps).replace("path-yes-1", "?");
  f.deliver({ ...definition, operationId: "made-up", value: record, revision: 9 });
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.deepEqual(b!.get(flow.workflow_id).steps, steps);
});

test("what was done for each thing travels after its run, a record for each; one its run knows nothing of is refused", t => {
  const f = fixture(t), [a, b] = f.stores, steps = parseSteps([STEPS[0], { step_id: "step-each1", type: "each", uses: [{ step: "step-write", path: "text" }], steps: [STEPS[1]!] }]), each = steps[1] as Extract<(typeof steps)[number], { type: "each" }>;
  const flow = a!.create({ title: "逐条", steps }), run = a!.beginRun(flow), long = `https://example.com/${"a".repeat(300)}`;
  const thing = (id: string, state: "queued" | "done") => ({ id, title: ` ${id.slice(0, 5)} `, value: { id }, state, steps: [{ step_id: "step-look1", state: state === "done" ? "done" as const : "queued" as const }], updated_at: run.created_at });
  a!.addItems(run, each, [thing("1", "done"), thing(long, "queued")]);
  const [definition, history, first, second] = [f.take(), f.take(), f.take(), f.take()];
  f.deliver(definition);
  f.deliver(first);
  assert.deepEqual(b!.items(run.run_id, "step-each1"), [], "a thing waits for the run it was done in");
  f.deliver({ ...history, revision: 4 }); f.deliver({ ...second, revision: 5 });
  f.replicas[1]!.retryWaiting!();
  assert.deepEqual(b!.items(run.run_id, "step-each1").map(({ id, title, state, value }) => [id, title, state, value]), [["1", " 1 ", "done", { id: "1" }], [long, " https ", "queued", { id: long }]], "in their order, named as they came");
  assert.throws(() => b!.saveItem(run, each, b!.item(run.run_id, "step-each1", "1"), thing("1", "done")), importedRun);
  const strange = structuredClone(first.value) as { record: Record<string, unknown> };
  strange.record.steps_json = JSON.stringify([{ step_id: "step-other", state: "done" }]);
  f.deliver({ ...first, operationId: "strange", value: strange, revision: 6 });
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.equal(b!.item(run.run_id, "step-each1", "1").steps[0]!.step_id, "step-look1");
});

test("a run synced from another computer can be read here, but nothing here carries it on or answers for it", async t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "仅供查看", steps: STEPS }), run = a.beginRun(flow);
  f.deliver(f.take());
  f.deliver(f.take());
  const person = { actor_id: "alice", project_id: "project", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["workflows:read", "workflows:write", "model:invoke"] };
  const { service } = workflowsTestService(b, "project", () => person);
  const shown = await service.invoke(person, workflowsActions.run, { id: run.run_id }) as RunView;
  assert.deepEqual([shown.imported, shown.run.state], [true, "running"], "it is shown as the other computer has it, not as cut off here");
  await assert.rejects(service.invoke(person, workflowsActions.answer, { id: run.run_id, step: "step-write", answer: "again" }), importedRun);
  await assert.rejects(service.invoke(person, workflowsActions.stop, { id: run.run_id }), importedRun);
});

test("imported workflow execution marker and history survive reopening the target Home", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "可重启的历史", steps: STEPS });
  const run = a.beginRun(flow);
  a.stopRun(run.run_id);
  f.deliver(f.take());
  f.deliver(f.take());
  const received = b.run(run.run_id);
  assert.equal(received.state, "stopped");
  const reopened = openWorkflowsStore(f.homes[1]!, "project");
  try {
    assert.deepEqual(reopened.run(run.run_id), received);
    assert.throws(() => reopened.assertOwnRun(run.run_id), importedRun);
  } finally { reopened.close(); }
});

test("F-plugins-rest-01: Workflows sync counts titles in Unicode code points and rejects whitespace-only titles", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const title = "😀".repeat(120);
  const flow = a.create({ title, steps: STEPS });
  const run = a.beginRun(flow);
  const defEvent = f.take(), instEvent = f.take();
  f.deliver(defEvent);
  f.deliver(instEvent);
  assert.equal(f.replicas[1]!.counts().conflicts, 0);
  assert.equal(b.get(flow.workflow_id).title, title);
  assert.equal(b.run(run.run_id).title, title);
  const blank = structuredClone(defEvent.value) as { record: { title: string } };
  blank.record.title = "   ";
  f.deliver({ ...defEvent, operationId: "blank-title", value: blank, revision: f.revision() });
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.equal(b.get(flow.workflow_id).title, title);
});

test("Decision 105: Workflows keeps unknown extra fields on envelope, project and record across round-trip, conflicts and deletion", t => {
  const f = fixture(t), a = f.stores[0]!, b = f.stores[1]!;
  const flow = a.create({ title: "前向流程", steps: STEPS });
  const run = a.beginRun(flow);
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
  assert.throws(() => b.run(run.run_id), { code: "workflows.not_found" });
});

test("P2-5 C-05: synced workflow run and item steps accept internal presentation links and reject non-internal hrefs", t => {
  const f = fixture(t), [a, b] = f.stores;
  const steps = parseSteps([
    STEPS[0],
    { step_id: "step-each1", type: "each", uses: [{ step: "step-write", path: "text" }], steps: [STEPS[1]!] },
  ]);
  const each = steps[1] as Extract<(typeof steps)[number], { type: "each" }>;
  const flow = a!.create({ title: "链接校验", steps });
  const run = a!.beginRun(flow);
  const validLink = { label: "打开文档", href: "/projects/project/pages/doc-1" };
  const saved = a!.saveRun(run, {
    ...run,
    state: "done",
    steps: run.steps.map((step, index) => index === 0
      ? { ...step, state: "done" as const, presentation: { summary: "完成", link: validLink } }
      : { ...step, state: "done" as const }),
  });
  a!.addItems(saved, each, [{
    id: "item-1", title: "第一条", value: { id: "item-1" }, state: "done",
    steps: [{ step_id: "step-look1", state: "done", presentation: { summary: "完成", link: validLink } }],
    updated_at: saved.updated_at,
  }]);
  const [defEvent, runEvent, itemEvent] = [f.take(), f.take(), f.take()];
  f.deliver(defEvent);
  f.deliver(runEvent);
  f.deliver(itemEvent);
  assert.equal(f.replicas[1]!.counts().conflicts, 0);
  assert.deepEqual(b!.run(run.run_id).steps[0]!.presentation?.link, validLink);
  assert.deepEqual(b!.item(run.run_id, "step-each1", "item-1").steps[0]!.presentation?.link, validLink);

  for (const [event, key, change] of [
    [defEvent, "malformed-sources", { steps_json: JSON.stringify([{ ...steps[0], uses: {} }, steps[1]]) }],
    [runEvent, "invalid-trigger-chain", { by_json: JSON.stringify({ kind: "change", at: run.created_at, from: [7] }) }],
    [runEvent, "invalid-send", { steps_json: JSON.stringify([{ ...saved.steps[0], send: { version: 1, input: [] } }, saved.steps[1]]) }],
    [itemEvent, "non-text-item", { value_json: 1 }],
  ] as const) {
    const value = structuredClone(event.value) as { record: Record<string, unknown> };
    Object.assign(value.record, change);
    f.deliver({ ...event, operationId: key, value, revision: f.revision() });
    assert.throws(() => f.replicas[1]!.resolve(event.key, "remote"), syncRefusal("workflows.error.sync_record_invalid"), key);
  }
  assert.deepEqual(b!.get(flow.workflow_id).steps, steps);
  assert.deepEqual(b!.item(run.run_id, "step-each1", "item-1").value, { id: "item-1" });
  const unsafeHrefs = [
    "https://evil.example",
    "javascript:alert(1)",
    "//evil.example/path",
    "/\\evil.example",
    "/projects/project/has space",
    "/projects/project/has\nnewline",
  ];
  for (const href of unsafeHrefs) {
    const tamperedRun = structuredClone(runEvent.value) as { record: { steps_json: string } };
    const runSteps = JSON.parse(tamperedRun.record.steps_json) as Array<Record<string, unknown>>;
    runSteps[0]!.presentation = { summary: "完成", link: { label: "点击", href } };
    tamperedRun.record.steps_json = JSON.stringify(runSteps);
    f.deliver({ ...runEvent, operationId: `bad-run-${href}`, value: tamperedRun, revision: f.revision() });
    assert.throws(() => f.replicas[1]!.resolve(runEvent.key, "remote"), syncRefusal("workflows.error.sync_record_invalid"), `run rejects ${href}`);
    assert.deepEqual(b!.run(run.run_id).steps[0]!.presentation?.link, validLink, `run keeps valid link after rejecting ${href}`);

    const tamperedItem = structuredClone(itemEvent.value) as { record: { steps_json: string } };
    const itemSteps = JSON.parse(tamperedItem.record.steps_json) as Array<Record<string, unknown>>;
    itemSteps[0]!.presentation = { summary: "完成", link: { label: "点击", href } };
    tamperedItem.record.steps_json = JSON.stringify(itemSteps);
    f.deliver({ ...itemEvent, operationId: `bad-item-${href}`, value: tamperedItem, revision: f.revision() });
    assert.throws(() => f.replicas[1]!.resolve(itemEvent.key, "remote"), syncRefusal("workflows.error.sync_record_invalid"), `item rejects ${href}`);
    assert.deepEqual(b!.item(run.run_id, "step-each1", "item-1").steps[0]!.presentation?.link, validLink, `item keeps valid link after rejecting ${href}`);
  }
});

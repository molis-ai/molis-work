import {openTodoStore, openTodoSyncStore} from "./fixtures/plugin-sync-stores.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { type AggregateReplicaContext } from "@molis-ai/molis-work-module-sync-replication";
import type { SyncEvent } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import {type TodoAccess, createTodoActionHandlers, createTodoPlugin, todoActions, todoNudgeActions, todoManifest, TODO_ACTION_PERMISSIONS, } from "@molis-ai/molis-work-plugin-todo";

const access: TodoAccess = { actor: "user", actorId: "alice" };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "todo-sync-"));
  const homes = [join(root, "a"), join(root, "b")];
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  homes.forEach(home => ensureStorageSpace(home, space));
  const clock = { now: new Date("2026-10-22T10:00:00Z") };
  const stores = homes.map(home => openTodoStore(home, () => clock.now));
  const syncStores = homes.map(home => openTodoSyncStore(home));
  const context: AggregateReplicaContext = {
    spaceId: space.spaceId, authorize() {}, canUploadProject: () => true,
    project(id) { assert.equal(id, "personal"); return { title: "个人空间" }; },
    hasArtifact: () => true,
  };
  const replicas = syncStores.map(store => store.replica(context));
  let revision = 0;
  const take = (source = 0) => {
    const mutation = replicas[source]!.next();
    assert.ok(mutation);
    const event: SyncEvent = { ...mutation, revision: ++revision };
    replicas[source]!.acknowledge(mutation.key, mutation.operationId, event.revision);
    return event;
  };
  t.after(() => { stores.forEach(store => store.close()); syncStores.forEach(store => store.close()); rmSync(root, { recursive: true, force: true }); });
  return { homes, stores, replicas, take, clock };
}

function actionsFor(store: ReturnType<typeof openTodoStore>, permissions = TODO_ACTION_PERMISSIONS) {
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownPartitionStores(run => run(store)),
      today: () => "2026-10-22", now: () => new Date("2026-10-22T10:00:00Z") }) });
  return bindActionClient(service, () => ({ actor_id: "alice", project_id: "personal", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions }));
}

test("PCSYNC-TODO-UNDO-01: remote history is undoable through actions after reopening and syncs back", async t => {
  const f = fixture(t), [a, b] = f.stores;
  const created = a!.create({ title: "跨设备待办", request_id: "create-once" }, access).item;
  const edited = a!.update(created.id, { notes: "交付前核对" }, access);
  const event = f.take();
  const original = JSON.stringify(event);
  f.replicas[1]!.receive(event);
  assert.equal(JSON.stringify(event), original, "receiving must not mutate transport history");
  const received = b!.get(created.id, access);
  assert.equal(received.notes, "交付前核对");
  assert.ok(received.revision > a!.get(created.id, access).revision);
  const history = b!.history(created.id, access).items;
  assert.equal(history.length, 2);
  assert.equal(history[0]!.change_id, edited.change_id);
  assert.equal(history[0]!.revision_after, received.revision, "the page's undo eligibility matches the item");
  assert.equal(f.replicas[1]!.next(), null, "receiving does not echo");
  const reopened = openTodoStore(f.homes[1]!);
  try {
    const client = actionsFor(reopened);
    const result = await client.invoke(todoActions.revert, { change_id: edited.change_id! });
    assert.equal(result.items[0]?.notes, "");
    await assert.rejects(client.invoke(todoActions.revert, { change_id: edited.change_id! }), { code: "todo.conflict" });
  } finally { reopened.close(); }
  f.replicas[0]!.receive(f.take(1));
  assert.equal(a!.get(created.id, access).notes, "");
  assert.ok(a!.history(created.id, access).items.find(change => change.change_id === edited.change_id)?.reverted_by);
  assert.equal(f.replicas[0]!.next(), null);
  assert.equal(f.replicas[1]!.next(), null);
});

test("TDF-06 a delayed nudge follows the original wait when a sync conflict is resolved on another version", async t => {
  for (const changedPerson of [true, false]) {
    const f = fixture(t), [here, there] = f.stores, [local, remote] = f.replicas;
    const client = actionsFor(here!);
    const waiting = (who: string) => ({ who, what: "Budget", contact: { channel: "email" as const, address: who + "@sample.example" }, follow_up_on: "2026-10-25" });
    const { id } = here!.create({ title: "Review", waiting: waiting("Alex") }, access).item;
    const first = f.take();
    remote!.receive(first);
    here!.update(id, { notes: "Local" }, access);
    if (changedPerson) here!.update(id, { waiting: waiting("Blair") }, access);
    const person = (await client.invoke(todoActions.list, { view: "waiting" })).people[0]!.key;
    await assert.rejects(actionsFor(here!, []).invoke(todoActions.list, { person }), { code: "actions.forbidden" });
    const sent = (await client.invoke(todoActions.list, { person })).items[0]!;
    assert.ok(sent.wait_change_id);
    const record = { ids: [id], read_revisions: [{ id, wait_change_id: sent.wait_change_id }],
      address: sent.waiting!.contact!.address, follow_up_on: "2026-10-30" };
    there!.update(id, { notes: "Other device" }, access);
    local!.receive(f.take(1));
    assert.equal(local!.counts().conflicts, 1);
    local!.resolve(first.key, "remote");
    const picked = here!.get(id, access), history = here!.history(id, access);
    assert.deepEqual([picked.notes, picked.waiting!.who], ["Other device", "Alex"]);
    assert.ok(picked.revision > sent.revision);
    await assert.rejects(actionsFor(here!, ["todo:read"]).invoke(todoNudgeActions.record, record), { code: "actions.forbidden" });
    const result = await client.invoke(todoNudgeActions.record, record);
    if (changedPerson) {
      assert.deepEqual(here!.get(id, access), picked);
      assert.deepEqual(here!.history(id, access), history);
      assert.deepEqual(result, { items: [], batch_id: null });
    } else {
      assert.deepEqual(result.items.map(item => [item.id, item.notes]), [[id, "Other device"]]);
      assert.deepEqual(here!.get(id, access).waiting, { ...picked.waiting, follow_up_on: "2026-10-30", nudged_at: f.clock.now.toISOString() });
      await client.invoke(todoActions.revert, { batch_id: result.batch_id! });
      assert.deepEqual(here!.get(id, access).waiting, picked.waiting);
    }
  }
});

test("TDF-07 equal item revisions on different devices cannot identify a wait", async t => {
  const f = fixture(t), [here, there] = f.stores;
  const waiting = (who: string) => ({ who, what: "Budget", follow_up_on: "2026-10-25" });
  const { id } = here!.create({ title: "Review", waiting: waiting("Alex") }, access).item;
  f.replicas[1]!.receive(f.take());
  here!.update(id, { waiting: waiting("Blair") }, access);
  const read = actionsFor(here!), client = actionsFor(there!);
  const person = (await read.invoke(todoActions.list, { view: "waiting" })).people[0]!.key;
  const sent = (await read.invoke(todoActions.list, { person })).items[0]!;
  const before = await client.invoke(todoActions.get, { id });
  assert.deepEqual([before.item.revision, before.item.waiting!.who, sent.waiting!.who], [sent.revision, "Alex", "Blair"]);
  const receipt = { ids: [id], address: "blair@sample.example", follow_up_on: "2026-10-30" };
  for (const incomplete of [{ id, revision: sent.revision }, { id }]) {
    await assert.rejects(client.invoke(todoNudgeActions.record, { ...receipt, read_revisions: [incomplete] } as never),
      { code: "actions.input_invalid" });
  }
  assert.ok(sent.wait_change_id);
  for (const read_revisions of [[], [{ id, wait_change_id: sent.wait_change_id }]]) {
    assert.deepEqual(await client.invoke(todoNudgeActions.record, { ...receipt, read_revisions }), { items: [], batch_id: null });
  }
  assert.deepEqual(await client.invoke(todoActions.get, { id }), before);
});

test("TDF-07 a wait with no history stays visible and cannot hide an identifiable wait from the same receipt", async t => {
  const f = fixture(t), [here, there] = f.stores;
  const waiting = { who: "Alex", what: "Budget", follow_up_on: "2026-10-25" };
  const first = here!.create({ title: "Review", waiting }, access).item;
  const event = f.take();
  f.replicas[1]!.receive({ ...event, value: { ...event.value as object, changes: [] } });
  const second = here!.create({ title: "Schedule", waiting }, access).item;
  f.replicas[1]!.receive(f.take());
  const client = actionsFor(there!);
  const person = (await client.invoke(todoActions.list, { view: "waiting" })).people[0]!.key;
  const { items } = await client.invoke(todoActions.list, { person });
  const ids = [first.id, second.id];
  assert.deepEqual(items.map(item => item.id).sort(), [...ids].sort());
  const before = await client.invoke(todoActions.get, { id: first.id });
  assert.deepEqual(before.history.items, []);
  const recorded = await client.invoke(todoNudgeActions.record, { ids, follow_up_on: null,
    read_revisions: items.flatMap(({ id, wait_change_id }) => wait_change_id ? [{ id, wait_change_id }] : []) });
  assert.deepEqual(recorded.items.map(item => item.id), [second.id]);
  assert.deepEqual(await client.invoke(todoActions.get, { id: first.id }), before);
  const manual = await client.invoke(todoNudgeActions.record, { ids: [first.id], follow_up_on: null });
  assert.deepEqual(manual.items.map(item => item.id), [first.id]);
});

test("a day to follow up that came from another device rings here too, beside the person's own reminder, until the wait is over there", t => {
  const f = fixture(t), [a, b] = f.stores, nine = (day: string) => new Date(`${day}T09:00:00`).toISOString();
  t.mock.timers.enable({ apis: ["Date"], now: f.clock.now });
  const db = b!.database(), own = new Map<string, string>();
  const prepare = (sql: string) => ({ get: (...values: never[]) => db.get(sql, values), all: (...values: never[]) => db.all(sql, values), run: (...values: never[]) => db.run(sql, values) });
  const due = { register: (entry: { entry_key: string; due_at: string }) => { own.set(entry.entry_key, entry.due_at); return entry; }, cancel: (key: string) => own.delete(key) };
  const projection = createTodoPlugin().syncProjection!("todo_items", { projectId: "personal", spaceId: "", authorize() {}, database: db, due } as never);
  const receive = () => {
    const event = f.take(), { spaceId } = (event.value as { spaceId: string });
    projection.records!.create({ prepare, exec() {} } as never, { spaceId, authorize() {}, project() {} } as never).apply(event.key, event.value);
    projection.afterApply!();
  };
  const waiting = { who: "场地方", what: "", follow_up_on: "2026-10-25" };
  const alone = a!.create({ title: "露台借用时间", waiting }, access).item;
  receive();
  assert.deepEqual([b!.overviewRemindAt(alone.id), own.size], [nine("2026-10-25"), 0]);
  const both = a!.create({ title: "电源在哪一侧", waiting, remind_at: nine("2026-10-24") }, access).item;
  receive();
  assert.deepEqual([b!.overviewRemindAt(both.id), [...own]], [nine("2026-10-24"), [[`follow:${both.id}`, nine("2026-10-25")]]]);
  a!.setStatus(both.id, "done", access);
  receive();
  assert.deepEqual([b!.overviewRemindAt(both.id), own.size], [null, 0]);
});

test("PCSYNC-TODO-UNDO-01: undoing creation on another device replicates deletion", t => {
  const f = fixture(t), [a, b] = f.stores;
  const created = a!.create({ title: "误建的待办" }, access);
  f.replicas[1]!.receive(f.take());
  assert.deepEqual(b!.revert({ change_id: created.change_id }, access).removed_ids, [created.item.id]);
  f.replicas[0]!.receive(f.take(1));
  assert.deepEqual(f.replicas[0]!.conflicts(), []);
  for (const store of [a!, b!]) assert.throws(() => store.get(created.item.id, access), { code: "todo.not_found" });
});

test("PCSYNC-TODO-UNDO-02: undo keeps later edits protected across round trips, and an editor opened earlier writes onto the latest item", t => {
  const f = fixture(t), [a, b] = f.stores;
  const created = a!.create({ title: "原始标题" }, access).item;
  const remote = a!.update(created.id, { notes: "来自 A" }, access);
  f.replicas[1]!.receive(f.take());
  assert.equal(b!.get(created.id, access).notes, "来自 A", "B received A's edit");
  const local = b!.update(created.id, { title: "来自 B" }, access);
  assert.throws(() => b!.revert({ change_id: remote.change_id! }, access), { code: "todo.conflict" });
  assert.equal(b!.get(created.id, access).title, "来自 B");
  assert.equal(b!.revert({ change_id: local.change_id! }, access).items[0]?.title, "原始标题");
  f.replicas[0]!.receive(f.take(1));
  const next = a!.update(created.id, { notes: "A 后续修改" }, access);
  f.replicas[1]!.receive(f.take());
  // An editor opened before A's later edit writes onto the latest item: its title lands and A's note stays.
  const late = b!.update(created.id, { title: "旧页面" }, access);
  assert.equal(late.item.notes, "A 后续修改");
  // Undo still never reaches past a later change.
  assert.throws(() => b!.revert({ change_id: next.change_id! }, access), { code: "todo.conflict" });
  assert.throws(() => b!.revert({ change_id: remote.change_id! }, access), { code: "todo.conflict" });
  assert.equal(b!.revert({ change_id: late.change_id! }, access).items[0]?.title, "原始标题");
});

test("PCSYNC-TODO-UNDO-02: a history gap stays non-undoable and exhausted revisions reject atomically", t => {
  const f = fixture(t), [a, b] = f.stores;
  const created = a!.create({ title: "保留版本间隙" }, access);
  const first = f.take();
  const gap = structuredClone(first.value) as { item: { revision: number } };
  gap.item.revision += 4;
  f.replicas[1]!.receive({ ...first, value: gap });
  assert.throws(() => b!.revert({ change_id: created.change_id }, access), { code: "todo.conflict" });
  const before = b!.get(created.item.id, access);
  const history = b!.history(created.item.id, access);
  const exhausted = structuredClone(gap);
  exhausted.item.revision = Number.MAX_SAFE_INTEGER;
  f.replicas[1]!.receive({ ...first, operationId: "exhausted", revision: 2, value: exhausted });
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  assert.equal(f.replicas[1]!.conflicts()[0]!.reason, 'todo.error.sync_revision_limit');
  assert.deepEqual(b!.get(created.item.id, access), before);
  assert.deepEqual(b!.history(created.item.id, access), history);
});

test("PCSYNC-TODO-UNDO-02: synced history does not bypass action permissions", async t => {
  const f = fixture(t), [a, b] = f.stores;
  const created = a!.create({ title: "同步来的" }, access);
  f.replicas[1]!.receive(f.take());
  await assert.rejects(actionsFor(b!, []).invoke(todoActions.revert, { change_id: created.change_id }), { code: "actions.forbidden" });
  assert.equal(b!.get(created.item.id, access).title, "同步来的");
});

test("PCSYNC-TODO-UNDO-03: clock rollback keeps causal history order and batch undo remains atomic", t => {
  const f = fixture(t), [a, b] = f.stores;
  const first = a!.create({ title: "第一项" }, access).item;
  const second = a!.create({ title: "第二项" }, access).item;
  f.clock.now = new Date("2026-10-21T10:00:00Z");
  const batch = a!.batch([first.id, second.id], { status: "done" }, access);
  f.replicas[1]!.receive(f.take());
  f.replicas[1]!.receive(f.take());
  for (const id of [first.id, second.id]) {
    const history = b!.history(id, access).items;
    assert.equal(history[0]!.kind, "status");
    assert.ok(history[0]!.at < history[1]!.at);
  }
  assert.ok(batch.batch_id);
  assert.equal(b!.revert({ batch_id: batch.batch_id }, access).items.length, 2);
  f.replicas[0]!.receive(f.take(1));
  f.replicas[0]!.receive(f.take(1));
  for (const id of [first.id, second.id]) assert.equal(a!.get(id, access).status, "open");
  const { batch_id: nextBatchId } = a!.batch([first.id, second.id], { status: "done" }, access);
  assert.ok(nextBatchId);
  f.replicas[1]!.receive(f.take());
  f.replicas[1]!.receive(f.take());
  b!.update(second.id, { notes: "后续编辑" }, access);
  const before = [b!.get(first.id, access), b!.get(second.id, access)];
  assert.throws(() => b!.revert({ batch_id: nextBatchId }, access), { code: "todo.conflict" });
  assert.deepEqual([b!.get(first.id, access), b!.get(second.id, access)], before);
});

test("UPP-31 a Todo deletion replicates without touching another item, and the overview rows follow what arrives", t => {
  const f = fixture(t), [a, b] = f.stores;
  const overview = (store: typeof b) => (store!.database().all("SELECT row_id FROM molis_overview_rows WHERE kind = 'task' ORDER BY row_id") as { row_id: string }[]).map(row => row.row_id);
  const first = a!.create({ title: "要删的待办" }, access).item;
  const second = a!.create({ title: "留下的待办" }, access).item;
  f.replicas[1]!.receive(f.take());
  f.replicas[1]!.receive(f.take());
  assert.deepEqual(overview(b), [first.id, second.id].sort());
  a!.delete(first.id, access);
  f.replicas[1]!.receive(f.take());
  assert.deepEqual(f.replicas[1]!.conflicts(), []);
  assert.throws(() => b!.get(first.id, access), { code: "todo.not_found", text_key: "todo.error.not-found" });
  assert.equal(b!.get(second.id, access).title, "留下的待办");
  assert.deepEqual(overview(b), [second.id]);
});

test("Todo rejects broken nested records before replacing the item, history or overview", async t => {
  const f = fixture(t), [a, b] = f.stores, remote = f.replicas[1]!;
  const overview = () => b!.database().all("SELECT * FROM molis_overview_rows ORDER BY row_id");
  const cases = [
    ["sources_json", [null]], ["sources_json", [{ title: "Incomplete source" }]],
    ["links_json", [null]], ["links_json", [{ kind: "goal", title: "Missing subject" }]],
    ["waiting_json", { who: "A" }], ["edited_fields_json", ["unknown"]],
    ["waiting_json", { who: "A", what: "Review", contact: { channel: "email", address: "not an address" }, since: "2026-10-01", follow_up_on: null, nudged_at: null }],
    ["waiting_json", { who: "A", what: "Review", contact: null, since: "2026-10-01", follow_up_on: null, nudged_at: "2026-02-30T08:00:00Z" }],
    ["actor", ["user"]], ["kind", ["update"]],
    ["before_json", { link_added: { kind: "goal", subject: null } }],
  ] as const;
  for (const [field, value] of cases) {
    const first = a!.create({ title: "Original " + field }, access).item;
    remote.receive(f.take());
    const item = b!.get(first.id, access), history = b!.history(first.id, access), rows = overview();
    a!.update(first.id, { title: "Should not arrive" }, access);
    const edit = f.take();
    const bad = structuredClone(edit.value) as { item: Record<string, string>; changes: Record<string, unknown>[] };
    if (field === "before_json") bad.changes.at(-1)!.before_json = JSON.stringify(value);
    else if (field === "actor" || field === "kind") bad.changes.at(-1)![field] = value;
    else bad.item[field] = JSON.stringify(value);
    remote.receive({ ...edit, value: bad });
    assert.equal(remote.conflicts().find(conflict => conflict.key === edit.key)?.reason, "todo.error.sync_record_invalid", field);
    assert.deepEqual(b!.get(first.id, access), item);
    assert.deepEqual(b!.history(first.id, access), history);
    assert.deepEqual(overview(), rows);
  }
  const valid = a!.create({ title: "Valid item", waiting: { who: "Ada", what: "Review", follow_up_on: "2026-12-15" } }, access).item;
  a!.link(valid.id, { add: { kind: "goal", title: "Plan", subject: { kind: "goal", id: "g" }, open: null, relation: null, outcome: null } }, access);
  remote.receive(f.take());
  const found = await actionsFor(b!).invoke(todoActions.list, { view: "search", query: "Ada" });
  assert.deepEqual(found.items.map(item => [item.id, item.links[0]?.title]), [[valid.id, "Plan"]]);
});

test("Todo concurrent edits conflict and malformed payload cannot replace valid data", t => {
  const f = fixture(t), [a, b] = f.stores;
  const item = a!.create({ title: "初稿" }, access).item;
  const first = f.take();
  f.replicas[1]!.receive(first);
  a!.update(item.id, { title: "设备 A" }, access);
  b!.update(item.id, { title: "设备 B" }, access);
  f.replicas[1]!.receive(f.take());
  assert.equal(b!.get(item.id, access).title, "设备 B");
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  const bad = structuredClone(first.value) as { item: Record<string, unknown> };
  bad.item.extra = "unknown";
  f.replicas[1]!.receive({ ...first, operationId: "bad", revision: 3, value: bad });
  assert.equal(b!.get(item.id, access).title, "设备 B");
});

test("Todo titles past the former 200-character cap round-trip across actions and personal sync without conflict (decision 70)", async t => {
  const f = fixture(t), [a] = f.stores, client = actionsFor(a!);
  const title = "😀".repeat(250), updatedTitle = "😀".repeat(260), concurrentTitle = "😀".repeat(255);
  const { item } = await client.invoke(todoActions.create, { title });
  const first = f.take();
  f.replicas[1]!.receive(first);
  const reopened = openTodoStore(f.homes[1]!);
  try {
    assert.equal(f.replicas[1]!.counts().conflicts, 0);
    assert.equal(reopened.get(item.id, access).title, title);
    const updated = await client.invoke(todoActions.update, { id: item.id, title: updatedTitle });
    assert.equal(updated.item.title, updatedTitle);
    const merged = await client.invoke(todoActions.update, { id: item.id, read_revision: item.revision, read_title: title, title: concurrentTitle });
    assert.equal(merged.item.title, concurrentTitle);
    assert.equal(merged.item.other_title, updatedTitle);
    f.replicas[1]!.receive(f.take());
    assert.equal(f.replicas[1]!.counts().conflicts, 0);
    assert.equal(reopened.get(item.id, access).title, concurrentTitle);
    assert.equal(reopened.get(item.id, access).other_title, updatedTitle);
  } finally { reopened.close(); }
});

test("F-plugins-rest-02: offline cross-device deterministic request_id collision syncs both items without UNIQUE conflict", t => {
  const f = fixture(t), [a, b] = f.stores;
  const sharedRequestId = "work-event:ev-shared:due";
  const fromA = a!.create({ title: "设备 A 离线待办", request_id: sharedRequestId }, access).item;
  const fromB = b!.create({ title: "设备 B 离线待办", request_id: sharedRequestId }, access).item;
  assert.notEqual(fromA.id, fromB.id);
  const eventA = f.take(0);
  const eventB = f.take(1);
  f.replicas[1]!.receive(eventA);
  f.replicas[0]!.receive(eventB);
  assert.deepEqual(f.replicas[0]!.conflicts(), []);
  assert.deepEqual(f.replicas[1]!.conflicts(), []);
  assert.equal(b!.get(fromA.id, access).title, "设备 A 离线待办");
  assert.equal(a!.get(fromB.id, access).title, "设备 B 离线待办");
  // Local idempotent retry keeps each device's own original mapping.
  assert.equal(b!.create({ title: "设备 B 离线待办", request_id: sharedRequestId }, access).item.id, fromB.id);
  assert.equal(a!.create({ title: "设备 A 离线待办", request_id: sharedRequestId }, access).item.id, fromA.id);
});

test("Decision 105: Todo keeps unknown extra fields on envelope, item, changes and requests across round-trip, conflicts and deletion", t => {
  const f = fixture(t), [a, b] = f.stores;
  const created = a!.create({ title: "前向兼容待办", request_id: "req-extra" }, access).item;
  const first = f.take();
  const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as {
    format: number; spaceId: string; item: Record<string, unknown>; changes: Record<string, unknown>[]; requests: Record<string, unknown>[];
  } & Record<string, unknown>;
  const base = wire(first.value);
  const rawItem = JSON.stringify(base.item).slice(1);
  const enriched = JSON.parse(
    JSON.stringify({
      ...base,
      envelope_tag: "v2",
      item: "@",
      changes: base.changes.map(row => ({ ...row, change_meta: "kept-change" })),
      requests: base.requests.map(row => ({ ...row, request_meta: "kept-request" })),
    }).replace('"item":"@"', `"item":{"future_priority":7,"__proto__":{"polluted":true},${rawItem}`),
  ) as typeof base;

  f.replicas[1]!.receive({ ...first, value: enriched });
  assert.deepEqual(f.replicas[1]!.conflicts(), []);
  assert.equal(({} as Record<string, unknown>).polluted, undefined, "__proto__ stays data, never a prototype");

  b!.update(created.id, { notes: "B 补充" }, access);
  const up = f.take(1);
  const sent = wire(up.value);
  assert.equal(sent.envelope_tag, "v2");
  assert.equal(sent.item.notes, "B 补充");
  assert.equal(sent.item.future_priority, 7);
  assert.deepEqual(Object.getOwnPropertyDescriptor(sent.item, "__proto__")?.value, { polluted: true });
  assert.equal(sent.changes.find(row => row.change_id === base.changes[0]!.change_id)?.change_meta, "kept-change");
  assert.equal(sent.requests[0]!.request_meta, "kept-request");

  // Held conflict keeps unknown fields via readReceived and restores them when remote wins.
  a!.update(created.id, { title: "A 冲突版" }, access);
  const conflictVal = wire(up.value);
  conflictVal.item.title = "远端胜出版";
  conflictVal.item.future_priority = 9;
  f.replicas[0]!.receive({ ...up, operationId: "todo-conflict-extra", revision: 99, value: conflictVal });
  assert.equal(f.replicas[0]!.counts().conflicts, 1);
  f.replicas[0]!.resolve(first.key, "remote");
  a!.update(created.id, { notes: "A 再编辑" }, access);
  const after = wire(f.replicas[0]!.next()!.value);
  assert.equal(after.item.title, "远端胜出版");
  assert.equal(after.item.future_priority, 9);
  assert.equal(after.envelope_tag, "v2");

  // Remote deletion clears kept extras cleanly.
  f.replicas[1]!.receive({ ...first, operationId: "todo-delete-extra", revision: 100, value: null });
  assert.throws(() => b!.get(created.id, access), { code: "todo.not_found" });
  const extrasTable = (b!.database().get("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_replica_extras'") as { name: string }).name;
  assert.equal((b!.database().get(`SELECT COUNT(*) AS n FROM ${extrasTable}`) as { n: number }).n, 0);
});

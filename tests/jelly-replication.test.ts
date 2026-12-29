import { openJellyStore } from "./fixtures/plugin-sync-stores.js";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { type AggregateReplicaContext } from "@molis-ai/molis-work-module-sync-replication";
import type { SyncEvent } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { JellyItem, JellyNote } from "@molis-ai/molis-work-plugin-jelly";
import { JELLY_PLUGIN_ID } from "@molis-ai/molis-work-plugin-jelly";

const at = "2026-10-01T08:00:00.000Z";
const note = (id: string, title: string): JellyNote => ({ id, title, body: `${title} 的正文`, day: null, revision: 1, created_at: at, updated_at: at, other_title: null, body_marks: [] });
const item = (id: string, title: string): JellyItem => ({ id, title, kind: "event", category_id: "uncategorized", notes: "", start_date: "2026-10-20", end_date: "2026-10-20",
  start_time: null, end_time: null, time_zone: "Asia/Shanghai", reminder_minutes: null, completed_at: null, revision: 1, created_at: at, updated_at: at });

function fixture(t: TestContext, partition = "personal") {
  const root = mkdtempSync(join(tmpdir(), "jelly-sync-"));
  const homes = [join(root, "a"), join(root, "b")];
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  homes.forEach(home => ensureStorageSpace(home, space));
  const stores = homes.map(home => openJellyStore(home, partition));
  const context: AggregateReplicaContext = {
    spaceId: space.spaceId, authorize() {}, canUploadProject: id => id === partition,
    project: id => ({ title: id }), hasArtifact: () => false,
  };
  const replicas = stores.map(store => store.replica(context));
  let revision = 0;
  /** Every change Home A has to send, as the server would number them. */
  const drain = () => {
    const events: SyncEvent[] = [];
    for (let mutation = replicas[0]!.next(); mutation; mutation = replicas[0]!.next()) {
      const event: SyncEvent = { ...mutation, revision: ++revision };
      replicas[0]!.receive(event); events.push(event);
    }
    return events;
  };
  t.after(() => { stores.forEach(store => store.close()); rmSync(root, { recursive: true, force: true }); });
  return { homes, stores, replicas, drain };
}

test("Jelly syncs one row per key, a note and an entry travelling on their own, and needs no project", t => {
  const f = fixture(t), [a, b] = f.stores;
  a!.write(store => { store.insert("note", note("n1", "计划")); store.insert("item", item("i1", "评审")); });
  assert.equal(f.replicas[0]!.hasProjectChanges!("personal"), true, "pending rows belong to their own partition");
  assert.equal(f.replicas[0]!.hasProjectChanges!("unrelated-project"), false, "unrelated projects see no pending rows");
  const events = f.drain();
  assert.equal(f.replicas[0]!.hasProjectChanges!("personal"), false, "drained rows clear partition unsettled state");
  assert.deepEqual(events.map(event => event.key).sort(), ['["jelly","item","i1"]', '["jelly","note","n1"]']);
  events.forEach(event => f.replicas[1]!.receive(event));
  const received = b!.read(store => ({ note: store.get("note", "n1"), item: store.get("item", "i1") }));
  assert.equal(received.note?.title, "计划"); assert.equal(received.item?.title, "评审");
  // An arriving row is a new revision here, so a page holding the old one merges by line instead of writing over it (#75).
  assert.ok(received.note!.revision > 1);
  assert.equal(f.replicas[1]!.next(), null, "what arrived is not sent back");
  // UPP-35: an entry that arrived is in the receiving partition's overview as it would be had it been written there (batch 108).
  const overviewEvents = (home: string) => {
    const db = openPartitionLibraryDatabase(home, "personal", JELLY_PLUGIN_ID);
    try { return db.prepare("SELECT row_id, title FROM molis_overview_rows WHERE kind = 'event'").all().map(row => ({ ...row as { row_id: string; title: string } })); }
    finally { db.close(); }
  };
  assert.deepEqual(overviewEvents(f.homes[1]!), [{ row_id: "i1", title: "评审" }]);
  a!.write(store => store.delete("note", "n1", 1));
  f.drain().forEach(event => f.replicas[1]!.receive(event));
  assert.equal(b!.read(store => store.get("note", "n1")), null);
  assert.equal(b!.read(store => store.get("item", "i1"))?.title, "评审", "deleting one row leaves the others");
  a!.write(store => store.delete("item", "i1", 1));
  f.drain().forEach(event => f.replicas[1]!.receive(event));
  assert.deepEqual(overviewEvents(f.homes[1]!), [], "an entry deleted on the other device takes its overview row with it");

  // A note arriving or disappearing through sync must not consume the undo of a local calendar entry with the same ID.
  const token = b!.write(store => store.keepCreation("item.create", store.insert("item", item("shared", "周例会"))));
  a!.write(store => store.insert("note", note("shared", "周例会记录")));
  f.drain().forEach(event => f.replicas[1]!.receive(event));
  assert.equal(b!.read(store => store.get("note", "shared"))?.title, "周例会记录");
  for (const scope of ["note.create", "series.stop"] as const) {
    assert.throws(() => b!.write(store => store.discardCreated(scope, "shared", token)), { text_key: "jelly.error.undo-token-invalid" });
  }
  assert.equal(b!.read(store => store.get("note", "shared"))?.title, "周例会记录");
  assert.equal(b!.read(store => store.get("item", "shared"))?.title, "周例会");
  a!.write(store => store.delete("note", "shared", 1));
  f.drain().forEach(event => f.replicas[1]!.receive(event));
  assert.equal(b!.read(store => store.get("note", "shared")), null);
  b!.write(store => store.discardCreated("item.create", "shared", token));
  assert.equal(b!.read(store => store.get("item", "shared")), null);
});

test("concurrent edits of one note keep both sides until resolved, and a malformed or foreign row changes nothing", t => {
  const f = fixture(t), [a, b] = f.stores;
  a!.write(store => store.insert("note", note("n1", "设备 A")));
  b!.write(store => store.insert("note", note("n1", "设备 B")));
  const [event] = f.drain();
  f.replicas[1]!.receive(event!);
  assert.equal(b!.read(store => store.get("note", "n1"))?.title, "设备 B");
  assert.equal(f.replicas[1]!.counts().conflicts, 1);
  f.replicas[1]!.resolve(f.replicas[1]!.conflicts()[0]!.key, "remote");
  assert.equal(b!.read(store => store.get("note", "n1"))?.title, "设备 A");
  const before = b!.read(store => store.get("note", "n1"));
  const value = event!.value as { record: Record<string, unknown>; spaceId: string };
  for (const [operationId, bad] of [
    ["extra", { ...value, record: { ...value.record, secret: "not portable" } }],
    ["wrong-id", { ...value, record: { ...value.record, id: "n2" } }],
    ["bad-day", { ...value, record: { ...value.record, day: "2026-02-30" } }],
    ["other-space", { ...value, spaceId: "space_other" }],
  ] as const) f.replicas[1]!.receive({ ...event!, operationId, revision: 9, value: bad });
  assert.deepEqual(b!.read(store => store.get("note", "n1")), before);
});

test("SLIM-20-L1a B2R-04 all reminders sync and deleting one preserves every other reminder", t => {
  const f = fixture(t), [source] = f.stores;
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  source!.write(store => {
    for (let i = 0; i <= 500; i++) {
      const id = "slot-" + i, minutes = i === 500 ? 601 : 600;
      store.insert("item", { ...item(id, id), start_date: day, end_date: day, start_time: minutes, end_time: 660,
        time_zone: "UTC", reminder_minutes: 5 });
    }
  });
  const sync = () => f.drain().forEach(event => f.replicas[1]!.receive(event));
  sync();
  const target = openPartitionLibraryDatabase(f.homes[1]!, "personal", JELLY_PLUGIN_ID);
  try {
    const reminders = () => new Map(target.prepare<[], { row_id: string; remind_at: string }>(
      "SELECT row_id, remind_at FROM molis_overview_rows WHERE kind = 'event'").all().map(row => [row.row_id, row.remind_at]));
    const expected = new Map(Array.from({ length: 501 }, (_, i) =>
      ["slot-" + i, day + (i === 500 ? "T09:56:00.000Z" : "T09:55:00.000Z")] as const));
    assert.deepEqual(reminders(), expected);
    source!.write(store => store.delete("item", "slot-0", 1));
    sync();
    expected.delete("slot-0");
    assert.deepEqual(reminders(), expected);
  } finally { target.close(); }
});

test("PR-42 / P0-32: Jelly project partition attributes pending rows, blocks recycled upload, and rejects unauthorized project access", t => {
  const f = fixture(t, "project-jelly"), [a] = f.stores;
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  a!.write(store => store.insert("note", note("p1", "项目笔记")));
  assert.equal(f.replicas[0]!.hasProjectChanges!("project-jelly"), true);
  assert.equal(f.replicas[0]!.hasProjectChanges!("other-project"), false);

  const recycled = a!.replica({
    spaceId: space.spaceId, authorize() {}, canUploadProject: () => false,
    project: id => ({ title: id }), hasArtifact: () => false,
  });
  assert.equal(recycled.next(), null, "recycled partition must not upload queued Jelly rows");
  assert.equal(recycled.hasProjectChanges!("project-jelly"), true, "unsent row stays attributed while upload is blocked");

  const denied = a!.replica({
    spaceId: space.spaceId, authorize() {}, canUploadProject: () => true,
    project: () => { throw new Error("PROJECT_FORBIDDEN"); }, hasArtifact: () => false,
  });
  assert.throws(() => denied.authorizeKey!(JSON.stringify(["jelly", "note", "p1"])), /PROJECT_FORBIDDEN/);
  assert.throws(() => denied.receive({
    key: JSON.stringify(["jelly", "note", "p1"]), operationId: "op-denied", base: 0, revision: 1,
    value: { format: 1, spaceId: space.spaceId, kind: "note", record: note("p1", "越权笔记") },
  }), /PROJECT_FORBIDDEN/);
});

test("JPRV-06 a 200-code-point calendar ID syncs and leaves the next row readable", t => {
  const f = fixture(t), [a, b] = f.stores;
  const id = "会".repeat(199) + "𠮷", repeated = "𠮷".repeat(200);
  const { completed_at: _, ...series } = item(repeated, "系列");
  a!.write(store => {
    store.insert("item", item(id, "单次"));
    store.insert("series", { ...series, rule: { unit: "day", every: 1, count: 2 }, completions: {}, exceptions: {} });
    store.insert("note", note("next", "随后记录"));
  });
  const sync = () => f.drain().forEach(event => f.replicas[1]!.receive(event));
  sync();
  const read = () => b!.read(store => [store.get("item", id)?.title, store.get("series", repeated)?.title, store.get("note", "next")?.title]);
  assert.deepEqual(read(), ["单次", "系列", "随后记录"]);
  for (const kind of ["item", "series"]) {
    assert.throws(() => f.replicas[1]!.authorizeKey!(JSON.stringify(["jelly", kind, id + "会"])), { code: "jelly.sync_invalid" });
  }
  for (const kind of ["note", "category"]) {
    assert.throws(() => f.replicas[1]!.authorizeKey!(JSON.stringify(["jelly", kind, id])), { code: "jelly.sync_invalid" });
  }
  a!.write(store => { store.delete("item", id, 1); store.delete("series", repeated, 1); });
  sync();
  assert.deepEqual(read(), [undefined, undefined, "随后记录"]);
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { CodingSessionStore, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { createFeedPlugin, FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { FeedModule, ListenerHost, SignalsModule } from "@molis-ai/molis-work-plugin-feed/store";
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { LocalSqliteStorage, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { clearSupersededMarks, crowdedChangeJournals, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { noEffect } from "./fixtures/coding-sessions.js";
import { driverConnector } from "./fixtures/connector-control.js";
import { feedLedgerPort } from "./fixtures/feed-ledger.js";
import { partitionPluginSyncFixture } from "./fixtures/project-plugin-sync.js";

// One copy per record (`per_record`): two devices that change different messages or conversations of one project never meet, and one
// message changed on both is joined where nothing is lost by it. Before, a project's messages were one copy: keeping this device's side
// of a conflict took the messages the other device had just received off that device.

const at = "2026-12-24T00:00:00.000Z";
const space = personalStorageSpace("https://auth.example", "work", "user");

function feedDevice(t: TestContext, clock = at) {
  const owner = partitionPluginSyncFixture({ space, projectId: "project", definition: createFeedPlugin(), collectionId: "messages" });
  const storage = new LocalSqliteStorage(partitionPluginScope(owner.home, "project", FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}-test`).libraryPath());
  t.after(() => { storage.close(); owner.close(); });
  const db = storage.db, sql = fromProjectConnection(db), now = () => new Date(clock);
  const attention = { query: { list: () => [], findForSubject: () => [], seenForSubject: () => [] }, commands: { deleteSubject: () => 0 } };
  const signals = new SignalsModule(sql, now);
  const feed = new FeedModule(sql, attention as never, { ledger: feedLedgerPort(createContextLedger(db, { authorize: () => true })), now });
  const pull = (id: string, title = `Message ${id}`) => {
    const { signal } = signals.commands.submitDraft({ project_id: "project", source_id: "source", provider_dedupe_id: id, kind: "update", occurred_at: at,
      observed_at: clock, payload: { title }, content_refs: [], raw_event_id: `raw-${clock}-${id}`, adapter: { plugin_id: "fixture" }, provenance: {} });
    return feed.commands.ingest({ project_id: "project", source_id: "source", source_kind: "fixture", source_label: "Source", external_id: `source:${id}`,
      signal: { signal_id: signal.signal_id, revision: signal.revision }, title, summary: "", occurred_at: at, attention: false }).item;
  };
  const list = () => feed.query.list("project", { limit: 200, offset: 0, sort: "id" })
    .map(item => `${item.title}:${item.disposition}${item.read_at ? ":read" : ""}`).sort();
  return { ...owner, db, feed, signals, pull, list, item: (title: string) => feed.query.list("project", { limit: 200, offset: 0 }).find(row => row.title === title)! };
}

const namespacedOwner = (db: unknown) => db as ReplicaDatabase;

/** The server's part: every accepted change has the next revision and reaches the other device. */
function cloud(...devices: { replica: ReturnType<typeof feedDevice>["replica"] }[]) {
  let revision = 0;
  const heads = new Map<string, number>(), log: Parameters<(typeof devices)[number]["replica"]["receive"]>[0][] = [];
  const receive = (device: (typeof devices)[number]) => { for (const event of log) if (event.revision > device.replica.cursor()) device.replica.receive(event); };
  const send = (device: (typeof devices)[number]) => {
    receive(device);
    for (let change = device.replica.next(); change; change = device.replica.next()) {
      assert.equal(change.base, heads.get(change.key) ?? 0, "the server takes a change only on top of the head it has");
      const event = { ...change, value: structuredClone(change.value), revision: ++revision };
      log.push(event); heads.set(change.key, revision);
      device.replica.acknowledge(change.key, change.operationId, revision);
    }
  };
  /** Until nobody has anything left to say. */
  const settle = () => { for (let round = 0; round < 4; round++) devices.forEach(send); devices.forEach(receive); };
  return { send, receive, settle };
}

test("S-01 a message received on one device stays when the other changed another message", t => {
  const a = feedDevice(t), b = feedDevice(t), sync = cloud(a, b);
  a.pull("1"); a.pull("2"); sync.settle();
  a.pull("3"); sync.send(a);
  b.feed.commands.markRead("project", b.item("Message 1").item_id);
  sync.settle();
  const expected = ["Message 1:inbox:read", "Message 2:inbox", "Message 3:inbox"];
  assert.deepEqual([a.list(), b.list()], [expected, expected]);
  assert.deepEqual([a.replica.counts(), b.replica.counts()], [{ pending: 0, conflicts: 0 }, { pending: 0, conflicts: 0 }]);
});

test("S-01 the same message pulled on both devices is one message, and what each did with it is kept", t => {
  const a = feedDevice(t), b = feedDevice(t, "2026-12-24T01:00:00.000Z"), sync = cloud(a, b);
  a.pull("1"); b.pull("1");
  a.feed.commands.markRead("project", a.item("Message 1").item_id);
  b.feed.commands.setDisposition("project", b.item("Message 1").item_id, "saved");
  sync.settle();
  assert.deepEqual([a.list(), b.list()], [["Message 1:saved:read"], ["Message 1:saved:read"]]);
  assert.deepEqual(a.replica.conflicts(), []); assert.deepEqual(b.replica.conflicts(), []);
  assert.deepEqual(a.signals.query.list("project"), b.signals.query.list("project"));
  assert.deepEqual(a.feed.events.list("project").map(event => event.event_id).sort(), b.feed.events.list("project").map(event => event.event_id).sort());
});

/** One pull through the listener, the way every account source is read; each device's pull has an operation of its own. */
async function pullMail(device: ReturnType<typeof feedDevice>, operation: string, title = "Mail 1", observed = at) {
  const event = { raw_event_id: `raw-${operation}`, provider_dedupe_id: "mail-1", occurred_at: at, observed_at: observed, payload: { title, summary: "" } };
  const connector = driverConnector({ connector_id: "c", poll: async () => ({ ok: true, events: [event], cursor_after: { n: 1 }, observed_at: observed }),
    health: async () => ({ ok: true, status: "connected", message: "" }) } as never) as never;
  const host = new ListenerHost(fromProjectConnection(device.db), connector, device.signals.commands, {
    afterSignalAccepted: (_event: never, { signal }: { signal: { signal_id: string; revision: number } }) => {
      device.feed.commands.ingest({ project_id: "project", source_id: "source", source_kind: "gmail", source_label: "Mail", external_id: "source:mail-1",
        signal: { signal_id: signal.signal_id, revision: signal.revision }, title, summary: "", occurred_at: at, attention: false });
    } } as never);
  await host.run({ project_id: "project", source_id: "source", connection_id: "x", operation_id: operation, adapter: { adapter: { plugin_id: "fixture" },
    toSignalDraft: (read: typeof event) => ({ kind: "update", occurred_at: read.occurred_at, observed_at: read.observed_at, payload: read.payload, content_refs: [], provenance: { service: "mail" } }) } } as never);
}

test("S-01 the same mail read from the account on both devices is one, and so are two readings of it at different times", async t => {
  const a = feedDevice(t), b = feedDevice(t, "2026-12-24T01:00:00.000Z"), sync = cloud(a, b);
  await pullMail(a, "pull-of-a"); await pullMail(b, "pull-of-b");
  assert.notDeepEqual(a.signals.query.list("project")[0]!.provenance, b.signals.query.list("project")[0]!.provenance, "each remembers its own pull");
  sync.settle();
  assert.deepEqual([a.list(), b.list()], [["Mail 1:inbox"], ["Mail 1:inbox"]]);
  assert.deepEqual([a.replica.counts(), b.replica.counts()], [{ pending: 0, conflicts: 0 }, { pending: 0, conflicts: 0 }]);
  // Pulled again as it was, it is no new version of itself.
  await pullMail(b, "second-pull-of-b");
  assert.deepEqual([b.signals.query.list("project")[0]!.revision, b.replica.counts().pending], [1, 0]);
  // The service's text moved on between the two pulls: nobody decided anything, so nobody is asked, and the later reading stands on both.
  await pullMail(a, "later-of-a", "Mail 1, corrected", "2026-12-24T02:00:00.000Z"); await pullMail(b, "later-of-b", "Mail 1, final", "2026-12-24T03:00:00.000Z");
  sync.settle();
  assert.deepEqual([a.replica.conflicts(), b.replica.conflicts()], [[], []]);
  const titles = (device: typeof a) => [device.signals.query.list("project")[0]!.payload.title, device.signals.query.list("project")[0]!.revision];
  assert.deepEqual([titles(a), titles(b)], [["Mail 1, final", 2], ["Mail 1, final", 2]]);
  assert.deepEqual(a.list(), b.list());
});

test("S-01 the same done on both devices is no question: removed on both, or ignored on both", t => {
  const a = feedDevice(t), b = feedDevice(t), sync = cloud(a, b);
  for (const id of ["1", "2", "3"]) a.pull(id);
  sync.settle();
  a.feed.commands.setDisposition("project", a.item("Message 3").item_id, "saved");
  for (const device of [a, b]) device.feed.commands.setDisposition("project", device.item("Message 3").item_id, "archived");
  sync.settle();
  assert.deepEqual([a.replica.conflicts(), b.replica.conflicts()], [[], []], "one had saved it first");
  for (const device of [a, b]) { device.feed.commands.deleteBySource("project", "source"); device.signals.commands.deleteBySource("source"); }
  sync.settle();
  assert.deepEqual([a.list(), b.list(), a.replica.counts(), b.replica.counts()], [[], [], { pending: 0, conflicts: 0 }, { pending: 0, conflicts: 0 }]);
});

test("S-01 a message read again as it was is not sent again, and does not hold back its removal elsewhere", t => {
  const a = feedDevice(t), b = feedDevice(t), sync = cloud(a, b);
  const read = (device: typeof a, captured: string, preview = "text") => device.feed.commands.ingest({ project_id: "project", source_id: "source", source_kind: "rss", source_label: "Feed",
    external_id: "source:1", title: "Entry", summary: "", occurred_at: at, attention: false, material: { material_id: "m1", canonical_url: null, title: "Entry", source_name: "Feed", published_at: null, preview,
      content_hash: preview, content_ref: null, content_available: false, content_type: "text/plain", character_count: preview.length, captured_at: captured, provenance: {} } });
  read(a, at); sync.settle();
  read(b, "2026-12-24T05:00:00.000Z");
  assert.equal(b.replica.counts().pending, 0);
  a.feed.commands.deleteBySource("project", "source"); sync.settle();
  assert.deepEqual([b.list(), b.replica.conflicts()], [[], []]);
  read(b, "2026-12-24T06:00:00.000Z", "changed text"); assert.equal(b.replica.counts().pending, 1, "a change is one");
});

test("S-01 two different decisions about one message wait for the person, and only that message does", t => {
  const a = feedDevice(t), b = feedDevice(t), sync = cloud(a, b);
  a.pull("1"); a.pull("2"); sync.settle();
  a.feed.commands.setDisposition("project", a.item("Message 1").item_id, "archived");
  a.feed.commands.markRead("project", a.item("Message 2").item_id);
  b.feed.commands.setDisposition("project", b.item("Message 1").item_id, "saved");
  sync.send(a); sync.receive(b);
  assert.equal(b.replica.conflicts().length, 1);
  assert.deepEqual(b.list(), ["Message 1:saved", "Message 2:inbox:read"], "the other message came through");
  const [conflict] = b.replica.conflicts();
  b.replica.resolve(conflict!.key, "local");
  sync.settle();
  assert.deepEqual([a.list(), b.list()], [["Message 1:saved", "Message 2:inbox:read"], ["Message 1:saved", "Message 2:inbox:read"]]);
});

test("S-01 deleting a source's messages on one device takes them off the other, not one the other changed meanwhile", t => {
  const a = feedDevice(t), b = feedDevice(t), sync = cloud(a, b);
  a.pull("1"); a.pull("2"); sync.settle();
  b.feed.commands.setDisposition("project", b.item("Message 2").item_id, "saved");
  a.feed.commands.deleteBySource("project", "source"); a.signals.commands.deleteBySource("source");
  sync.send(a); sync.receive(b);
  assert.deepEqual(b.list(), ["Message 2:saved"]);
  assert.equal(b.replica.conflicts().length, 1, "the person decides about the one they kept");
  assert.equal((b.db.prepare("SELECT COUNT(*) AS n FROM feed_item_events").get() as { n: number }).n, 2);
});

test("S-09 a project with more messages than one copy could hold still syncs", { timeout: 60_000 }, t => {
  const a = feedDevice(t), b = feedDevice(t);
  const insert = a.db.prepare("INSERT INTO feed_items (item_id,source_id,kind,title,source_kind,source_label,provider,external_id,origin_status,priority,disposition,imported_at,updated_at) VALUES (?,'source','update',?,'fixture','S','other',?,'inbox','medium','inbox',?,?)");
  const event = a.db.prepare("INSERT INTO feed_item_events (event_id,item_id,type,payload_json,at) VALUES (?,?,'feed_item.created','{}',?)");
  a.db.exec("BEGIN");
  // 10,000 rows of one table was the most one project's copy could carry.
  for (let n = 0; n < 10_050; n++) { insert.run(`item-${n}`, `m${n}`, `source:${n}`, at, at); event.run(`event-${n}`, `item-${n}`, at); }
  a.db.exec("COMMIT");
  for (let n = 0; n < 25; n++) { const change = a.replica.next()!; b.replica.receive({ ...change, revision: n + 1 }); a.replica.acknowledge(change.key, change.operationId, n + 1); }
  assert.equal(b.list().length, 25);
});

test("S-32 a library that is not synced keeps one mark a record, and what is there still goes out once", t => {
  const a = feedDevice(t), b = feedDevice(t);
  a.pull("1"); a.pull("2");
  const db = namespacedOwner(a.db), item = a.item("Message 1").item_id;
  const touch = a.db.prepare("UPDATE feed_items SET updated_at=? WHERE item_id=?");
  for (let n = 0; n < 1_100; n++) touch.run(new Date(Date.parse(at) + n).toISOString(), item);
  const [journal] = crowdedChangeJournals(db);
  assert.ok(journal);
  const marks = () => Number((a.db.prepare(`SELECT COUNT(*) AS n FROM ${journal}_replica_changes`).get() as { n: number }).n);
  // A copy already on its way out, and a change after it.
  const frozen = a.replica.next()!;
  a.feed.commands.markRead("project", item);
  clearSupersededMarks(db, journal);
  assert.equal(marks(), 2);
  assert.deepEqual(crowdedChangeJournals(db), []);
  a.replica.acknowledge(frozen.key, frozen.operationId, 1);
  b.replica.receive({ ...frozen, revision: 1 });
  for (let change = a.replica.next(), revision = 2; change; change = a.replica.next(), revision++) { b.replica.receive({ ...change, revision }); a.replica.acknowledge(change.key, change.operationId, revision); }
  assert.deepEqual(b.list(), a.list());
  assert.equal(a.replica.counts().pending, 0);
});

test("S-01 a conversation worked on here and another one there are no conflict, and a running one holds back only itself", async t => {
  const root = mkdtempSync(join(tmpdir(), "coding-per-record-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const devices = ["a", "b"].map(name => {
    const owner = partitionPluginSyncFixture({ home: join(root, name), space, projectId: "project", definition: createCodingPlugin(), collectionId: "sessions",
      services: { savedHistory: { read: async () => { throw new Error("unused"); }, validate: () => ({ sessionId: "" }), view: () => { throw new Error("unused"); } } } as never });
    t.after(() => owner.close());
    return { ...owner, store: new CodingSessionStore(owner.client) };
  }) as [ReturnType<typeof partitionPluginSyncFixture> & { store: CodingSessionStore }, ReturnType<typeof partitionPluginSyncFixture> & { store: CodingSessionStore }];
  const [a, b] = devices, sync = cloud(a, b);
  for (const id of ["one", "two", "three"]) await a.store.create(noEffect, { project_id: "project", session_id: id, title: id, runtime_id: "runtime", at });
  sync.settle();
  await a.store.rename(noEffect, "project", "one", "Renamed on A", at);
  await a.store.rename(noEffect, "project", "three", "Also renamed on A", at);
  await b.store.rename(noEffect, "project", "two", "Renamed on B", at);
  await b.store.setState(noEffect, "project", "three", "running", at);
  sync.settle();
  const titles = (store: CodingSessionStore) => Object.fromEntries(store.list("project").map(row => [row.session_id, row.title]));
  assert.deepEqual(titles(a.store), { one: "Renamed on A", two: "Renamed on B", three: "Also renamed on A" });
  assert.deepEqual(titles(b.store), { one: "Renamed on A", two: "Renamed on B", three: "three" });
  assert.deepEqual(b.replica.conflicts().map(row => [JSON.parse(row.key)[2], row.waiting]), [["three", true]], "it waits until the run here has ended");
});

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { attentionErrors, type AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixVersionInput, PluginFixVersionResult } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { ContextEdge } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ATTENTION_ENTRIES_TABLE, type PluginAttentionClient, type PluginContextLedgerClient, type PluginDatabase, type PluginDatabaseTransaction, type PluginSqlValue, type PluginWriteOptions } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { assembleFeedApplication, createFeedRuntimePorts, createFeedWriter, FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_DATABASE, FEED_PLUGIN_ID, FeedOutRuleStore } from "@molis-ai/molis-work-plugin-feed";
import { FeedModule } from "@molis-ai/molis-work-plugin-feed/store";

/**
 * FI-6 step 2 (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §3.1, §3.2): Feed's ports over the platform's
 * services. The services are stood in for by fakes whose every write goes through the transaction handle they are given, into tables beside
 * Feed's own, so one rollback covers all of them: what these cases pin is that Feed hands every write to the transaction it is bound to.
 * The platform's own checks (grants, owner, the original caller) are `tests/security-invariants-plugin-project-services.test.ts`.
 */
const PROJECT = "project", AT = "2026-10-25T00:00:00.000Z", ACTOR = "person-1", GOALS = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";

type Params = readonly PluginSqlValue[];
type Entry = AttentionEntryRecord;

/** A stand-in for a platform handle: only the members these cases exercise, the rest absent. */
const standIn = <T extends object>(members: Partial<Record<keyof T, unknown>>): T => members as T;

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec(FEED_DATABASE.schema);
  db.exec(`CREATE TABLE fake_foreign_entries (n INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
    CREATE TABLE fake_edges (key TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE fake_journal (n INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);`);
  const fail = { attention: false, ledger: false };
  const get = (sql: string, parameters: Params = []) => (db.prepare(sql).get(...parameters as never[]) ?? null) as never;
  const all = (sql: string, parameters: Params = []) => db.prepare(sql).all(...parameters as never[]) as never[];
  const bodies = <T>(table: string) => (all(`SELECT body FROM ${table} ORDER BY rowid`) as Array<{ body: string }>).map(row => JSON.parse(row.body) as T);
  const mapOwnEntry = (row: Record<string, unknown>): Entry => ({
    project_id: PROJECT, entry_id: String(row.entry_id), owner_plugin_uuid: FEED_PLUGIN_ID,
    subject_type: String(row.subject_type) as Entry["subject_type"], subject_id: String(row.subject_id),
    status: String(row.status) as Entry["status"], reason: String(row.reason) as Entry["reason"],
    detail: JSON.parse(String(row.detail_json)) as Record<string, unknown>, revision: Number(row.revision),
    incarnation: String(row.incarnation), created_at: String(row.created_at), updated_at: String(row.updated_at),
    completed_at: row.completed_at == null ? null : String(row.completed_at),
  });
  const ownEntries = () => (all(`SELECT * FROM ${ATTENTION_ENTRIES_TABLE} ORDER BY updated_at DESC, entry_id`) as Array<Record<string, unknown>>).map(mapOwnEntry);
  const entries = () => [...ownEntries(), ...bodies<Entry>("fake_foreign_entries")];
  const edges = () => bodies<ContextEdge>("fake_edges");
  const journal = () => bodies<{ actorId: string; type: string; objectType: string; objectId: string }>("fake_journal");
  const count = (table: string) => (get(`SELECT count(*) AS n FROM ${table}`) as { n: number }).n;

  const transaction = standIn<PluginDatabaseTransaction>({
    get, all,
    run: (sql: string, parameters: Params = []) => {
      if (fail.attention && sql.includes(ATTENTION_ENTRIES_TABLE)) throw new Error("the Inbox refused the entry");
      return { changes: Number(db.prepare(sql).run(...parameters as never[]).changes) };
    },
    journal: { appendEvent: (event: unknown) => { db.prepare("INSERT INTO fake_journal (body) VALUES (?)").run(JSON.stringify(event)); return 1; } },
  });
  const transact = <T>(body: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const result = body(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; }
  };

  // Outside a write transaction Feed reads merged entries through `services.attention`; writes go directly into `molis_attention_entries`.
  const attention = standIn<PluginAttentionClient>({
    list: () => ({ items: entries(), next_cursor: null }),
    get: (ref: { owner_plugin_uuid: string; entry_id: string }) =>
      entries().find(entry => entry.owner_plugin_uuid === ref.owner_plugin_uuid && entry.entry_id === ref.entry_id) ?? (() => { throw attentionErrors.entry_not_found("no such entry", { key: "" }); })(),
    findActiveForSubject: () => null,
    findForSubject: (subject: { owner_plugin_uuid: string; subject_type: string; subject_id: string }) =>
      entries().filter(entry => entry.owner_plugin_uuid === subject.owner_plugin_uuid && entry.subject_type === subject.subject_type && entry.subject_id === subject.subject_id),
  });
  const contextLedger = standIn<PluginContextLedgerClient>({
    get: (key: string) => edges().find(edge => edge.key === key) ?? null,
    list: (query?: { type?: string }) => edges().filter(edge => !query?.type || edge.type === query.type),
    history: () => [],
    join: (joined: PluginDatabaseTransaction, write: (writer: unknown) => unknown) => write({
      put: (input: ContextEdge) => {
        if (fail.ledger) throw new Error("the ledger refused the edge");
        joined.run("INSERT OR REPLACE INTO fake_edges (key, body) VALUES (?, ?)", [input.key, JSON.stringify(input)]);
        return input;
      },
      remove: (key: string) => { joined.run("DELETE FROM fake_edges WHERE key = ?", [key]); return null; },
    }),
  });
  const database = standIn<PluginDatabase>({ get, all, transaction: async () => assert.fail("Feed opens no transaction of its own") });
  const ports = createFeedRuntimePorts({ projectId: PROJECT, database, attention, contextLedger });
  const created: string[] = [];
  const app = assembleFeedApplication({ ...ports, projectId: PROJECT, outRules: new FeedOutRuleStore(ports.sql), subscribeInboxCreated: listener => ports.subscribeInboxCreated(entry => { created.push(entry.entry_id); listener(entry); }) });
  const ingest = (module: FeedModule, externalId: string, withEntry = true) => module.commands.ingest({ project_id: PROJECT, source_id: "source", source_kind: "rss", source_label: "来源",
    external_id: externalId, title: `T ${externalId}`, summary: "", occurred_at: AT, ...withEntry ? { attention: { reason: "source_rule" as const } } : { attention: false as const } });
  const item = (module: FeedModule, externalId: string) => ingest(module, externalId, false).item;
  /** A Feed item module over the same ports, for the cases that reach below the application. */
  const module = new FeedModule(ports.sql, ports.attention({} as never), { ledger: ports.ledger,
    eventSink: event => ports.appendEvent(event.project_id, "feed_item", event.item_id, event.type, event.reason, event.payload, event.at) });
  return { db, app, ports, module, fail, transact, entries, edges, journal, count, created, ingest, item, transaction, attention };
}

const FEED_ITEMS = "feed_items";
const ingestSource = { project_id: PROJECT, source_id: "source", kind: "rss", name: "来源" } as never;
const ingestInput = (externalId: string) => ({ source: ingestSource, externalId, title: `T ${externalId}`, summary: "", occurredAt: AT, attention: { reason: "source_rule" as const } });

test("RAC-506 an item and its Inbox entry are written in the transaction Feed is bound to: one commit, or neither", t => {
  const w = world(); t.after(() => w.db.close());
  const first = w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.app.ingestItem(ingestInput("a"))));
  assert.equal(w.count(FEED_ITEMS), 1);
  const [entry] = w.entries();
  assert.equal(w.entries().length, 1);
  assert.deepEqual([entry!.owner_plugin_uuid, entry!.subject_type, entry!.subject_id, entry!.reason], [FEED_PLUGIN_ID, "feed_item", first.item.item_id, "source_rule"], "the entry is Feed's, for the item written beside it");
  assert.deepEqual(w.created, [entry!.entry_id], "and the application is told an entry was created, once");

  w.fail.attention = true;
  assert.throws(() => w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.app.ingestItem(ingestInput("b")))), /refused the entry/);
  assert.equal(w.count(FEED_ITEMS), 1, "the second item was written, then the entry failed: the item is gone with it");
  assert.equal(w.entries().length, 1);
  assert.equal(w.journal().length, 1, "and so is its event");
  assert.deepEqual(w.created, [entry!.entry_id], "nothing is queued for judgment for the entry that was never made");
});

test("RAC-506 outside a bound transaction Feed reads through the platform's readers and every write is refused before it is sent", t => {
  const w = world(); t.after(() => w.db.close());
  w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.app.ingestItem(ingestInput("a"))));
  const item = w.app.snapshot(PROJECT).feed_items[0]!;
  assert.equal(w.app.listInboxEntries(PROJECT).length, 1, "reads need no transaction");
  const before = { items: w.count(FEED_ITEMS), entries: w.entries(), journal: w.journal() };

  assert.throws(() => w.app.ingestItem(ingestInput("b")), /outside a write transaction/);
  assert.throws(() => w.ports.attention({} as never).commands.ensureFeedItem(PROJECT, item.item_id, "manual"), /outside a write transaction/);
  assert.throws(() => w.ports.ledger.put(PROJECT, {} as never), /outside a write transaction/);
  assert.throws(() => w.ports.appendEvent(PROJECT, "feed_item", item.item_id, "x", "x", {}, AT), /outside a write transaction/);
  assert.deepEqual({ items: w.count(FEED_ITEMS), entries: w.entries(), journal: w.journal() }, before, "nothing was written");

  assert.throws(() => w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.ports.within(w.transaction, ACTOR, () => {}))), /already bound/);
  w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.app.ingestItem(ingestInput("c"))));
  assert.equal(w.count(FEED_ITEMS), 2, "a bound transaction that ended, even badly, leaves the ports unbound and the next one binds again");
  const kept = w.ports.attention({} as never);
  assert.throws(() => kept.commands.ensureFeedItem(PROJECT, item.item_id, "manual"), /outside a write transaction/, "a port kept past the transaction cannot write");
});

test("RAC-506 Feed lists and finds the entries it owns, and not another plugin's", t => {
  const w = world(); t.after(() => w.db.close());
  w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.app.ingestItem(ingestInput("a"))));
  const [own] = w.entries();
  const foreign: Entry = { ...own!, entry_id: "entry-goals", owner_plugin_uuid: GOALS, subject_type: "goal_decision", subject_id: "goal-1", reason: "goal_decision" };
  w.transaction.run("INSERT INTO fake_foreign_entries (entry_id, body) VALUES (?, ?)", [foreign.entry_id, JSON.stringify(foreign)]);
  assert.deepEqual(w.app.listInboxEntries(PROJECT).map(entry => entry.entry_id), [own!.entry_id]);
  assert.equal(w.app.getInboxEntry(PROJECT, own!.entry_id).entry_id, own!.entry_id);
  assert.throws(() => w.app.getInboxEntry(PROJECT, "entry-goals"), { code: "feed.entry_not_found" });
});

test("RAC-506 the Inbox port acts for this project and for Feed's own entries only: an input naming another owner is refused, and the reads and deletes name no owner", t => {
  const w = world(), attention = w.ports.attention({} as never);
  t.after(() => w.db.close());
  const create = (input: object) => attention.commands.create({ project_id: PROJECT, subject_type: "feed_item", subject_id: "item", reason: "manual", ...input });
  assert.throws(() => create({ project_id: "another-project" }), { code: "actions.forbidden" });
  assert.throws(() => create({ owner_plugin_uuid: GOALS }), { code: "actions.forbidden" });
  assert.throws(() => create({ owner_plugin_id: GOALS }), { code: "actions.forbidden" });
  assert.throws(() => attention.query.list("another-project"), { code: "actions.forbidden" });
  assert.throws(() => attention.query.get("another-project", "entry"), { code: "actions.forbidden" });
  assert.throws(() => attention.query.findForSubject("another-project", "feed_item", "item"), { code: "actions.forbidden" });
  assert.throws(() => attention.commands.deleteSubject("another-project", "feed_item", "item"), { code: "actions.forbidden" });
  assert.throws(() => attention.commands.setStatus("another-project", "entry", "done"), { code: "actions.forbidden" });
  assert.equal(w.entries().length, 0);
});

test("RAC-507 Feed's goal edge is written with its item and under the key Feed names; the platform adds the owner", t => {
  const w = world(); t.after(() => w.db.close());
  const item = w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.item(w.module, "a")));
  w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.module.commands.linkGoal(PROJECT, item.item_id, "goal-1", "promoted")));
  assert.deepEqual(w.edges().map(edge => [edge.key, edge.type, edge.target.id]), [[`feed.goal:${item.item_id}`, "feed.goal", "goal-1"]], "the key is Feed's own, bare");
  assert.equal(w.module.query.findByLinkedGoal(PROJECT, "goal-1")?.item_id, item.item_id, "and it reads back outside a transaction");

  const other = w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.item(w.module, "b")));
  w.fail.ledger = true;
  assert.throws(() => w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.module.commands.linkGoal(PROJECT, other.item_id, "goal-2", "promoted"))), /refused the edge/);
  assert.equal(w.module.query.get(PROJECT, other.item_id).disposition, "inbox", "the ledger failed: the item's disposition is as it was");
  assert.equal(w.edges().length, 1);
  assert.throws(() => w.ports.ledger.get("another-project", "feed.goal:x"), { code: "actions.forbidden" });
  assert.throws(() => w.ports.ledger.list("another-project"), { code: "actions.forbidden" });
});

test("RAC-508 Feed's events go to the bound transaction's journal as the original caller, under Feed's own bare names", t => {
  const w = world(); t.after(() => w.db.close());
  w.transact(() => w.ports.within(w.transaction, ACTOR, () => w.item(w.module, "a")));
  const [event] = w.journal();
  assert.ok(event);
  assert.deepEqual([event.actorId, event.objectType], [ACTOR, "feed_item"], "the actor is the caller's, the object type is Feed's bare name");
  assert.equal(event.type, "feed_source.item_ingested", "and the type is the one Feed names, not prefixed here: the platform stores it under Feed's id");
  assert.equal("project_id" in event || "projectId" in event, false, "the project is the library's, not named by Feed");

  w.transact(() => w.ports.within(w.transaction, "person-2", () => w.item(w.module, "b")));
  assert.deepEqual(w.journal().map(row => row.actorId), [ACTOR, "person-2"], "each transaction records its own caller");
  assert.throws(() => w.ports.appendEvent("another-project", "feed_item", "x", "x", "x", {}, AT), { code: "actions.forbidden" });
});

test("113-6 Feed publishes each committed target once and stays quiet on replay, rollback or refusal", async t => {
  const w = world(); t.after(() => w.db.close());
  const notices: InvalidateTarget[] = [];
  let inside = false;
  const database = standIn<PluginDatabase>({
    transaction: async <T>(write: (tx: PluginDatabaseTransaction) => T, options?: PluginWriteOptions) => {
      await options?.before?.();
      inside = true;
      try { return w.transact(() => write(w.transaction)); } finally { inside = false; }
    },
  });
  const writer = createFeedWriter(database, w.ports, { invalidate(target) {
    assert.equal(inside, false, "the transaction has finished when its notice reaches the host");
    assert.ok(target);
    notices.push(target);
  } });
  const guard = { beforeEffect: async () => {} };
  const commit = <T>(body: () => T) => writer.commitAs(guard, ACTOR, body);
  const input = { ...ingestInput("new"), attention: false as const };
  const { item } = await commit(() => w.app.ingestItem(input));
  const subject = { kind: "feed_item", id: item.item_id };
  assert.deepEqual(notices, [
    { topics: ["self"], subjects: [subject, { kind: "source", id: "source" }] },
    { topics: ["search", "home", "mainline"], subjects: [subject] },
  ], "the source count changes on the page, only the new message changes the three aggregates");

  await commit(() => w.app.ingestItem(input));
  assert.equal(notices.length, 2, "a replay did not invalidate the committed message");
  await commit(() => w.app.markRead(PROJECT, item.item_id));
  assert.deepEqual(notices.slice(2).map(n => [[...n.topics!].sort(), n.subjects]), [
    [["home", "search", "self"], [{ kind: "feed_item", id: item.item_id }]],
  ]);
  await commit(() => w.app.markRead(PROJECT, item.item_id));
  assert.equal(notices.length, 3, "marking a read message again is silent");

  await assert.rejects(commit(() => { w.app.ingestItem({ ...input, externalId: "rolled-back" }); throw new Error("rollback"); }), /rollback/);
  await assert.rejects(writer.commitAs({ beforeEffect: async () => { throw new Error("revoked"); } }, ACTOR,
    () => w.app.ingestItem({ ...input, externalId: "refused" })), /revoked/);
  assert.equal(w.count(FEED_ITEMS), 1);
  assert.equal(notices.length, 3, "neither the rolled-back nor the refused transaction published");

  const controller = new AbortController();
  // The call is cancelled once its write is in: the commit stands and no notice goes out. The check is not asked again after the commit.
  const late = await writer.commitAs({ signal: controller.signal, beforeEffect: async () => controller.signal.throwIfAborted() }, ACTOR, () => {
    const written = w.app.ingestItem({ ...input, externalId: "already-committed" });
    controller.abort();
    return written;
  });
  assert.equal(w.app.getFeedItem(PROJECT, late.item.item_id).external_id, "already-committed");
  assert.equal(notices.length, 3, "cancellation after commit suppresses delivery while preserving the committed receipt");

  // Access ends after the commit: the Host refuses the notice (it checks the caller again), and the committed write is still the call's result.
  const refusing = createFeedWriter(database, w.ports, { invalidate() { throw new Error("the caller's access has ended"); } });
  const kept = await refusing.commitAs(guard, ACTOR, () => w.app.ingestItem({ ...input, externalId: "access-ended" }));
  assert.equal(w.app.getFeedItem(PROJECT, kept.item.item_id).external_id, "access-ended");
});

// What a capture rule matches is kept after Feed's own commit, as a fixed version of the message (`services.fixedVersions`, batch 111). The
// platform answers the newest version when the content is unchanged (S-fixed-versions), so Feed's part is to hand over the same content for
// the same words, and to say what became of a message that could not be kept.
function capturing(fix: (input: PluginFixVersionInput) => Promise<unknown> = async () => {}) {
  const w = world(), kept: PluginFixVersionInput[] = [];
  const database = standIn<PluginDatabase>({ transaction: async <T>(write: (tx: PluginDatabaseTransaction) => T, options?: PluginWriteOptions) => { await options?.before?.(); return w.transact(() => write(w.transaction)); } });
  const writer = createFeedWriter(database, w.ports, undefined, { feed: () => w.app, versions: { fix: async input => { kept.push(input); return await fix(input) as PluginFixVersionResult; } } });
  const commit = <T>(body: () => T) => writer.commitAs({ beforeEffect: async () => {} }, ACTOR, body);
  const rule = (name: string) => commit(() => w.app.outRules.create(PROJECT, { name, match: { contains: "launch" } }));
  const receive = (externalId: string, title: string, revision = 1) => commit(() => w.app.ingestItem({ source: ingestSource, externalId, signal: { signal_id: externalId, revision }, title, summary: "s", occurredAt: AT, attention: false }));
  const failures = () => w.entries().filter(entry => entry.reason === "artifact_out_failed").map(entry => [entry.subject_id, entry.status, entry.detail.error_codes]);
  return { ...w, kept, commit, rule, receive, failures };
}

test("FVR-01 FVR-02 a captured message is kept once for its words: two rules, a replay and a re-send hand over the same content, an edit another", async t => {
  const f = capturing(); t.after(() => f.db.close());
  await f.rule("one"); await f.rule("two");
  const { item } = await f.receive("a", "Launch notes");
  assert.equal(f.kept.length, 1, "two rules that match one message keep it once");
  assert.deepEqual([f.kept[0]!.object_kind, f.kept[0]!.object_id, f.kept[0]!.artifact_type_id, f.kept[0]!.title], ["feed_item", item.item_id, FEED_CAPTURE_ARTIFACT_TYPE_ID, "Launch notes"]);
  assert.equal((await f.receive("a", "Launch notes", 2)).updated, true);
  await f.commit(() => { void f.app.evaluateItems(PROJECT, [item.item_id]); });
  assert.equal(f.kept.length, 3, "the re-sent message and the replayed rules each handed it over again");
  for (const again of f.kept) assert.deepEqual(again, f.kept[0], "the same words are the same content, whatever revision the source gave them");
  await f.receive("a", "Launch notes revised", 3);
  assert.notDeepEqual(f.kept.at(-1)!.content, f.kept[0]!.content);
  await f.receive("b", "Nothing to keep");
  assert.equal(f.kept.at(-1)!.object_id, item.item_id, "a message no rule matches is not kept");
  assert.deepEqual(f.failures(), []);
});

test("RAC-510 a message that could not be kept stays and is reported once, with the error's code, until it is kept", async t => {
  let fault: unknown = Object.assign(new Error("injected"), { code: "artifacts.artifact.unavailable" });
  const f = capturing(async () => { if (fault) throw fault; }); t.after(() => f.db.close());
  await f.rule("one");
  const { item } = await f.receive("a", "Launch blocked");
  assert.equal(f.app.getFeedItem(PROJECT, item.item_id).title, "Launch blocked");
  assert.deepEqual(f.failures(), [[item.item_id, "open", ["artifacts.artifact.unavailable"]]]);
  fault = null;
  await f.receive("a", "Launch blocked", 2);
  assert.deepEqual(f.failures().map(([, status]) => status), ["done"], "kept on the next try, the report is closed");
  // An error without a code (a TypeError of the content, a SQLite error) is the message's failed capture too.
  fault = new TypeError("not JSON");
  const other = await f.receive("b", "Launch uncapturable");
  assert.deepEqual(f.failures().filter(([id]) => id === other.item.item_id), [[other.item.item_id, "open", ["feed_artifact_register_failed"]]]);
});

test("keeping what a rule matched asks for that message's Inbox entries and does not read everyone's", async t => {
  const f = capturing(); t.after(() => f.db.close());
  await f.rule("one");
  // `list` pages through every plugin's entries: asked once for each matching message, a pull of a hundred read them a hundred times.
  const list = f.attention.list;
  let listed = 0;
  f.attention.list = (...query) => { listed++; return list(...query); };
  await f.receive("a", "Launch notes");
  assert.equal(f.kept.length, 1);
  assert.equal(listed, 0);
});

test("a message the person ignored is not put back in the Inbox to report a failed capture", async t => {
  const f = capturing(async () => { throw Object.assign(new Error("down"), { code: "artifact_store_down" }); }); t.after(() => f.db.close());
  const { item } = await f.receive("a", "Launch notes");
  await f.commit(() => f.app.setDisposition(PROJECT, item.item_id, "archived"));
  await f.rule("one");
  assert.equal((await f.receive("a", "Launch notes v2", 2)).updated, true);
  assert.equal(f.kept.length, 1, "the rule did try");
  assert.deepEqual(f.failures(), []);
  assert.equal(f.app.getFeedItem(PROJECT, item.item_id).disposition, "archived");
});

// RAC-510, RAC-2711, RAC-2712: a refusal of the call itself (cancelled, stopped, revoked, its provider replaced) is the call's, not a failed capture.
test("RAC-510 a refusal of the call while keeping a message goes up as it is and is not recorded as a failed capture", async t => {
  const refusals = [
    ...["mcp.action_revoked", "mcp.permission_revoked", "assistant.action_revoked"].map(code => new ActionError(code, "Revoked", { text_key: "", kind: "forbidden" })),
    ...["actions.cancelled", "actions.forbidden", "actions.plugin_unavailable", "actions.expired", "plugin.grant_denied", "actions.plugin_permission", "actions.provider_changed"]
      .map(code => Object.assign(new Error("refused"), { code })),
    new DOMException("This operation was aborted", "AbortError"),
  ];
  for (const refusal of refusals) {
    const f = capturing(async () => { throw refusal; }); t.after(() => f.db.close());
    await f.rule("one");
    await assert.rejects(f.receive("a", "Launch refused"), (error: unknown) => error === refusal);
    assert.equal(f.count(FEED_ITEMS), 1, "Feed's own commit stands");
    assert.deepEqual(f.failures(), []);
  }
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { createFeedItemHandlers, feedItemActions, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { feedContentReplicationDefinition, FeedModule, type FeedAttentionPort } from "@molis-ai/molis-work-plugin-feed/store";
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { createLocalFeedApplication, feedDatabaseOf } from "./fixtures/feed-library.js";
import { undoInput } from "./fixtures/declared-undo.js";
import { ownedFeedPartitionAttention } from "./fixtures/feed-assembly.js";
import { withoutUndo } from "./fixtures/without-undo.js";

type FeedApp = ReturnType<typeof createLocalFeedApplication>;
type SourceRecord = Parameters<FeedApp["ingestItem"]>[0]["source"];

/**
 * Undoing 「忽略」 puts a message back where it was (91B-2 Feed 补齐 ①): its destination, its Goal link, and the Inbox entries ignoring
 * closed, open again with the status they had. The undo runs as Feed's `feed.items.undo_ignore` action, through an isolated host. One
 * seeded project serves every case; each case brings its own message.
 */
let shared: { feed: FeedApp; undo: (itemId: string) => Promise<{ item: { disposition: string } }>; store: LocalProjectDatabase; directory: string } | undefined;
before(() => {
  const directory = mkdtempSync(join(tmpdir(), "feed-ignore-undo-"));
  const databasePath = join(directory, "molis-work.sqlite");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const feed = createLocalFeedApplication(store.db);
  const handler = createFeedItemHandlers(feed, DEMO_PROJECT_ID, { inboxActive: () => false })
    .find(binding => binding.capability_id === feedItemActions.undoIgnore.capability_id)!;
  const id = feedManifest.plugin_uuid;
  const declared = feedManifest.actions!.find(entry => entry.capability_id === feedItemActions.undoIgnore.capability_id)!;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: declared.action.permissions },
    plugins: [{ id, actions: [{ ...withoutUndo(declared), provider: { provider_id: id, plugin_id: id, kind: "plugin", title: feedManifest.name }, availability: { available: true } }],
    invoke: (_reference, input, caller) => handler.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const undo = (itemId: string) => boundActions.invoke(feedItemActions.undoIgnore, { item_id: itemId }) as Promise<{ item: { disposition: string } }>;
  shared = { feed, undo, store, directory };
});
after(() => {
  shared?.store.close();
  if (shared) rmSync(shared.directory, { recursive: true, force: true });
});

async function withFeed(run: (feed: FeedApp, undo: (itemId: string) => Promise<{ item: { disposition: string } }>, db: LocalProjectDatabase) => Promise<void>): Promise<void> {
  await run(shared!.feed, shared!.undo, shared!.store);
}

function source(feed: FeedApp): SourceRecord {
  const now = new Date().toISOString();
  return feed.sources.upsert({
    project_id: DEMO_PROJECT_ID, source_id: "src-undo", kind: "workflow", definition_id: null, sync_kind: "manual", name: "S", description: "",
    status: "active", enabled: true, origin: "molis_work", config: {}, schedule: { mode: "manual" }, credential_ref: null,
    account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
    item_count: 0, cursor: null,
  } as SourceRecord);
}

const ingest = (feed: FeedApp, key: string) => feed.ingestItem({ source: source(feed), externalId: key, title: `Quarterly budget ${key}`, summary: "s",
  occurredAt: new Date().toISOString(), attention: false }).item;

/** The item's Inbox entries as `id:reason:status`, in a stable order. */
const entriesOf = (feed: FeedApp, itemId: string) => feed.listInboxEntries(DEMO_PROJECT_ID)
  .filter(entry => entry.subject_id === itemId).map(entry => `${entry.entry_id}:${entry.reason}:${entry.status}`).sort();
/** The same without the ids: `reason:status`, sorted. */
const reasonsOf = (rows: readonly string[]) => rows.map(row => row.split(":").slice(1).join(":")).sort();

test("undoing 「忽略」 on a message kept only in Feed brings it back to Feed, with nothing in the Inbox", async () => {
  await withFeed(async (feed, undo) => {
    const item = ingest(feed, "feed");
    assert.equal(feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived").disposition, "archived");
    assert.equal((await undo(item.item_id)).item.disposition, "inbox", "Feed's own word for kept in Feed");
    assert.deepEqual(entriesOf(feed, item.item_id), []);
  });
});

test("saving, ignoring and restoring a message are each undone to the place it was, and refused once it moved again", async () => {
  await withFeed(async feed => {
    const item = ingest(feed, "put-back"), id = item.item_id;
    const act = (action: ActionDefinition, input: object) => createFeedItemHandlers(feed, DEMO_PROJECT_ID, { inboxActive: () => false }).find(binding => binding.capability_id === action.capability_id)!
      .handle({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {},
        current_action: { capability_id: action.capability_id, provider_id: feedManifest.plugin_uuid } }, input);
    const undo = (made: ActionDefinition, output: unknown, target: ActionDefinition = feedItemActions.putBack) => act(target, undoInput(made, target, output));
    const added = await act(feedItemActions.inbox, { item_id: id });
    const waiting = entriesOf(feed, id);
    const saved = await act(feedItemActions.disposition, { item_id: id, disposition: "saved" });
    assert.deepEqual(reasonsOf(entriesOf(feed, id)), ["manual:done"]);
    await undo(feedItemActions.disposition, saved);
    assert.deepEqual([feed.place(DEMO_PROJECT_ID, id).disposition, entriesOf(feed, id)], ["inbox", waiting]);
    await assert.rejects(async () => undo(feedItemActions.inbox, added, feedItemActions.leaveInbox), { code: "feed.revision_conflict" }, "its entry was closed and opened again since");
    await act(feedItemActions.disposition, { item_id: id, disposition: "archived" });
    const ignored = feed.place(DEMO_PROJECT_ID, id), restored = await act(feedItemActions.restore, { item_id: id });
    await undo(feedItemActions.restore, restored);
    assert.deepEqual(feed.place(DEMO_PROJECT_ID, id), ignored, "ignored again, with what ignoring had kept");
    const back = await act(feedItemActions.undoIgnore, { item_id: id });
    feed.setDisposition(DEMO_PROJECT_ID, id, "saved");
    await assert.rejects(async () => undo(feedItemActions.undoIgnore, back), { code: "feed.revision_conflict" });
    const other = ingest(feed, "leave-inbox").item_id;
    await undo(feedItemActions.inbox, await act(feedItemActions.inbox, { item_id: other }), feedItemActions.leaveInbox);
    assert.deepEqual(reasonsOf(entriesOf(feed, other)), ["manual:dismissed"]);
  });
});

test("undoing 「忽略」 on a saved message brings it back saved, not to Feed", async () => {
  await withFeed(async (feed, undo) => {
    const item = ingest(feed, "saved");
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "saved");
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    assert.equal((await undo(item.item_id)).item.disposition, "saved");
    assert.equal(feed.getFeedItem(DEMO_PROJECT_ID, item.item_id).disposition, "saved");
    assert.deepEqual(entriesOf(feed, item.item_id), []);
  });
});

test("undoing 「忽略」 on a message made a Goal brings it back made a Goal, still linked to it", async () => {
  await withFeed(async (feed, undo) => {
    const item = ingest(feed, "promoted");
    feed.linkGoal(DEMO_PROJECT_ID, item.item_id, "CORE", "promoted");
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    await undo(item.item_id);
    const back = feed.getFeedItem(DEMO_PROJECT_ID, item.item_id);
    assert.equal(back.disposition, "promoted");
    assert.equal(back.linked_goal_id, "CORE");
  });
});

test("undoing 「忽略」 on a message waiting in the Inbox opens the same entries again, each with the status it had", async () => {
  await withFeed(async (feed, undo) => {
    const item = ingest(feed, "inbox");
    feed.addToInbox(DEMO_PROJECT_ID, item.item_id);
    feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, item.item_id, "source_rule", { rule_id: "rule-budget" });
    const ruled = feed.listInboxEntries(DEMO_PROJECT_ID).find(entry => entry.subject_id === item.item_id && entry.reason === "source_rule")!;
    feed.setInboxEntryStatus(DEMO_PROJECT_ID, ruled.entry_id, "in_progress");
    const before = entriesOf(feed, item.item_id);
    assert.deepEqual(reasonsOf(before), ["manual:open", "source_rule:in_progress"]);

    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    assert.deepEqual(reasonsOf(entriesOf(feed, item.item_id)), ["manual:dismissed", "source_rule:dismissed"]);
    assert.equal((await undo(item.item_id)).item.disposition, "inbox");
    assert.deepEqual(entriesOf(feed, item.item_id), before, "the same entries, not new ones, as they were");
    assert.deepEqual(feed.listInboxEntries(DEMO_PROJECT_ID).find(entry => entry.entry_id === ruled.entry_id)?.detail, { rule_id: "rule-budget" });
  });
});

test("undoing 「忽略」 on a saved message that was also in the Inbox brings back both", async () => {
  await withFeed(async (feed, undo) => {
    const item = ingest(feed, "saved-inbox");
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "saved");
    feed.addToInbox(DEMO_PROJECT_ID, item.item_id);
    const before = entriesOf(feed, item.item_id);
    assert.deepEqual(reasonsOf(before), ["manual:open"]);
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    assert.equal((await undo(item.item_id)).item.disposition, "saved");
    assert.deepEqual(entriesOf(feed, item.item_id), before);
  });
});

test("an Inbox entry that is gone when ignoring is undone comes back under its id, for the same reason and detail", async () => {
  await withFeed(async (feed, undo, store) => {
    const item = ingest(feed, "gone");
    feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, item.item_id, "source_rule", { rule_id: "rule-gone" });
    const [entry] = feed.listInboxEntries(DEMO_PROJECT_ID).filter(row => row.subject_id === item.item_id);
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    // A copy of the item that came without its entry (the Inbox entries travel on their own).
    feedDatabaseOf(store.db).prepare("DELETE FROM molis_attention_entries WHERE entry_id = ?").run(entry!.entry_id);
    await undo(item.item_id);
    const back = feed.listInboxEntries(DEMO_PROJECT_ID).filter(row => row.subject_id === item.item_id);
    assert.deepEqual(back.map(row => [row.entry_id, row.reason, row.status, row.detail]), [[entry!.entry_id, "source_rule", "open", { rule_id: "rule-gone" }]]);
  });
});

test("a promotion that lands after the message was ignored is what undoing brings back", async () => {
  await withFeed(async (feed, undo) => {
    const item = ingest(feed, "late-goal");
    feed.addToInbox(DEMO_PROJECT_ID, item.item_id);
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    // The Goal asked for before the ignoring is made meanwhile and linked; the item stays ignored (goal-promotion.ts).
    feed.attachGoal(DEMO_PROJECT_ID, item.item_id, "CORE");
    await undo(item.item_id);
    const back = feed.getFeedItem(DEMO_PROJECT_ID, item.item_id);
    assert.deepEqual([back.disposition, back.linked_goal_id], ["promoted", "CORE"]);
    assert.deepEqual(reasonsOf(entriesOf(feed, item.item_id)), ["manual:dismissed"], "a promotion closes the Inbox entry");
  });
});

test("ignoring keeps the Inbox entries as the person saw them there: one they finished in the Inbox is not brought back by undoing", async () => {
  source(shared!.feed);
  const feedDb = feedDatabaseOf(shared!.store.db);
  const own = ownedFeedPartitionAttention(feedDb);
  let finished = "";
  // The Inbox lays the person's handling over Feed's rows (the platform's merged read); here they marked one entry done there.
  const attention: FeedAttentionPort = { ...own, query: { ...own.query, seenForSubject: (projectId, type, id) => own.query.seenForSubject(projectId, type, id)
    .map(entry => entry.entry_id === finished ? { ...entry, status: "done" as const } : entry) } };
  const module = new FeedModule(fromProjectConnection(feedDb), attention, { ledger: { get: () => null, list: () => [], put: () => assert.fail("no Goal here"), remove: () => null } });
  const item = module.commands.ingest({ project_id: DEMO_PROJECT_ID, source_id: "src-undo", source_kind: "workflow", source_label: "S", external_id: "handled",
    title: "Handled in the Inbox", summary: "", occurred_at: new Date().toISOString(), attention: false }).item;
  finished = attention.commands.ensureFeedItem(DEMO_PROJECT_ID, item.item_id, "manual").entry.entry_id;
  const waiting = attention.commands.ensureFeedItem(DEMO_PROJECT_ID, item.item_id, "source_rule").entry.entry_id;
  module.commands.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
  module.commands.undoIgnore(DEMO_PROJECT_ID, item.item_id);
  const status = (entryId: string) => own.query.get(DEMO_PROJECT_ID, entryId).status;
  assert.deepEqual([status(finished), status(waiting)], ["dismissed", "open"], "the finished one stays closed; the waiting one waits again");
});

test("恢复到订阅 still brings an ignored message back to Feed, and undo leaves a message that is not ignored as it is", async () => {
  await withFeed(async (feed, undo) => {
    const item = ingest(feed, "restore");
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "saved");
    feed.addToInbox(DEMO_PROJECT_ID, item.item_id);
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    assert.equal(feed.restoreToFeed(DEMO_PROJECT_ID, item.item_id).disposition, "inbox");
    assert.deepEqual(reasonsOf(entriesOf(feed, item.item_id)), ["manual:dismissed"]);
    const revision = feed.getFeedItem(DEMO_PROJECT_ID, item.item_id).revision;
    assert.equal((await undo(item.item_id)).item.disposition, "inbox");
    assert.equal(feed.getFeedItem(DEMO_PROJECT_ID, item.item_id).revision, revision, "nothing was written");
  });
});

test("a copy of Feed's items says where an ignored item was only on an ignored item", () => {
  const definition = feedContentReplicationDefinition();
  const at = "2026-12-18T00:00:00.000Z";
  const row = (extra: ProjectReplicaRow): ProjectReplicaRow => ({ item_id: "i1", source_id: null, signal_id: null, signal_revision: null, kind: "update", title: "t", summary: "",
    body: null, source_kind: "workflow", source_label: "S", provider: "other", external_id: null, url: null, origin_status: "inbox", priority: "medium",
    tags_json: "[]", author: null, disposition: "archived", ignored_from: "saved", ignored_attention_json: "[]", body_omitted: 0, read_at: null, revision: 1,
    source_created_at: null, source_updated_at: null, imported_at: at, updated_at: at, ...extra });
  const rows = (item: ProjectReplicaRow) => ({ feed_items: [item], feed_materials: [], feed_attachments: [], feed_item_events: [] });
  const kept = JSON.stringify([{ entry_id: "e1", reason: "manual", status: "in_progress", detail: {} }]);
  definition.validate(rows(row({ ignored_attention_json: kept })), "p");
  // A copy from a device that sent no such column: ignored with nowhere recorded, which comes back to Feed.
  definition.validate(rows(row({ ignored_from: null })), "p");
  for (const wrong of [row({ ignored_from: "archived" }), row({ ignored_attention_json: "{}" }),
    row({ ignored_attention_json: JSON.stringify([{ entry_id: "e1", reason: "manual", status: "dismissed", detail: {} }]) })]) {
    assert.throws(() => definition.validate(rows(wrong), "p"), { code: "feed.request_invalid" });
  }
  // A row that is not ignored there, filled with what this device held while it was ignored here, is written saying nothing.
  const restored = definition.restore!(rows(row({ disposition: "saved", ignored_attention_json: kept })), rows(row({ ignored_attention_json: kept })), "p");
  assert.deepEqual([restored.feed_items![0]!.disposition, restored.feed_items![0]!.ignored_from, restored.feed_items![0]!.ignored_attention_json], ["saved", null, "[]"]);
});

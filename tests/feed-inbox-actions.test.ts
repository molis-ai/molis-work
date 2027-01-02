// QEA-09: these calls exercise the shared binding through real Feed actions, including owner rules and persistence.
import { judgmentContent, type InboxFeedContent } from "@molis-ai/molis-work-plugin-inbox";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { FEED_PLUGIN_ID, createFeedContentHandlers, createFeedInboxHandlers, feedContentActions, feedInboxActions, type FeedAdmission, type FeedAdmitted, type FeedBriefs, type FeedInboxActionPorts, type FeedMaterial } from "@molis-ai/molis-work-plugin-feed";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";

/**
 * FI-6 (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §1.2.6, §3.4): what Inbox asks of Feed is Feed's public
 * actions, not Feed code. These cases call the handlers Feed binds; the Manifest listing, the audiences and the platform's refusals of
 * a caller outside them are the Manifest declaration tests and the kernel's own tests.
 */
type Feed = ReturnType<typeof createLocalFeedApplication>;

async function withFeed(run: (feed: Feed) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-feed-inbox-actions-"));
  try {
    const databasePath = join(directory, "molis-work.sqlite");
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try { await run(createLocalFeedApplication(store.db)); } finally { store.close(); }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const SOURCE_ID = "src-inbox-actions";
function ingest(feed: Feed, externalId: string, extra: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  const existing = feed.snapshot(DEMO_PROJECT_ID).sources.find(row => row.source_id === SOURCE_ID);
  const stored = existing ?? feed.sources.upsert({
    project_id: DEMO_PROJECT_ID, source_id: SOURCE_ID, kind: "workflow", definition_id: null, sync_kind: "manual", name: "Reading list", description: "",
    status: "active", enabled: true, origin: "molis_work", config: {}, schedule: { mode: "manual" }, credential_ref: null,
    account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now, item_count: 0, cursor: null,
  } as never);
  return feed.ingestItem({ source: stored, externalId, title: `Article ${externalId}`, summary: "s", occurredAt: now, attention: false, ...extra } as never).item;
}

const caller = (audience: string, signal?: AbortSignal) => ({
  audience, project_id: DEMO_PROJECT_ID, ...signal ? { signal } : {},
  current_action: { capability_id: feedInboxActions.admit.capability_id, provider_id: FEED_PLUGIN_ID },
}) as never;

function handlers(feed: Feed, ports: Partial<FeedInboxActionPorts> = {}) {
  const bound = createFeedInboxHandlers(feed, DEMO_PROJECT_ID, { hydrate: item => ({ ...item, body: "the body" }), authorize: async () => ({ authorized: true }), ...ports });
  // A handler may fail before it returns anything (its binding no longer wraps it in an async function), so a failure is a rejection here.
  const call = async <Output>(definition: { capability_id: string }, input: unknown, as = caller("workflow")) =>
    await bound.find(handler => handler.capability_id === definition.capability_id)!.handle(as, input) as Output;
  return { admission: (item_id: string) => call<FeedAdmission>(feedInboxActions.admission, { item_id }),
    admit: (item_id: string, as?: never) => call<FeedAdmitted>(feedInboxActions.admit, { item_id }, as),
    material: (item_id: string, as?: never) => call<FeedMaterial>(feedInboxActions.material, { item_id }, as),
    content: (item_id: string) => call<InboxFeedContent>(feedInboxActions.content, { item_id }),
    briefs: (input: object) => call<FeedBriefs>(feedInboxActions.briefs, input) };
}

test("124-5: a judgment of an Inbox entry is told when a mail's text was too large to read, so its summary is not taken for all of it", async () => {
  await withFeed(async feed => {
    const { content } = handlers(feed, { hydrate: item => item });
    const entry = { entry_key: "e", status: "unread", reason: "rule", detail: {}, subject_type: "feed_item", subject_id: "x" };
    const large = await content(ingest(feed, "large", { body: null, bodyOmitted: true }).item_id), small = await content(ingest(feed, "small", { body: "all of it" }).item_id);
    assert.deepEqual([large.body, large.body_omitted, small.body_omitted], [null, true, false]);
    assert.match(judgmentContent(entry, large), /too large to read/u);
    assert.doesNotMatch(judgmentContent(entry, small), /too large to read/u);
  });
});

test("RAC-515: Feed says whether an item may enter the Inbox: an ignored one may not, a missing one is not found", async () => {
  await withFeed(async feed => {
    const item = ingest(feed, "a1");
    const { admission } = handlers(feed);
    assert.deepEqual(await admission(item.item_id), { item_id: item.item_id, admissible: true, reason: null });
    feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
    assert.deepEqual(await admission(item.item_id), { item_id: item.item_id, admissible: false, reason: "ignored" });
    await assert.rejects(admission("no-such-item"), { code: "feed.item_not_found" });
  });
});

test("RAC-515: admitting opens the item's entry, reopens a closed one, records who handed it in from the call's audience, and refuses an ignored item", async () => {
  await withFeed(async feed => {
    const item = ingest(feed, "b1");
    const { admit } = handlers(feed);
    const first = await admit(item.item_id);
    assert.equal(first.created, true);
    assert.equal(first.status, "open");
    assert.equal(feed.getInboxEntry(DEMO_PROJECT_ID, first.entry_id).detail?.added_by, "workflow");

    const again = await admit(item.item_id);
    assert.deepEqual([again.entry_id, again.created], [first.entry_id, false]);

    const closed = feed.setInboxEntryStatus(DEMO_PROJECT_ID, first.entry_id, "done");
    const reopened = await admit(item.item_id);
    assert.deepEqual([reopened.entry_id, reopened.status], [first.entry_id, "open"]);
    assert.ok(reopened.revision > closed.revision);

    const ignored = ingest(feed, "b2");
    feed.setDisposition(DEMO_PROJECT_ID, ignored.item_id, "archived");
    await assert.rejects(admit(ignored.item_id), { code: "feed.invalid_transition" });
    assert.deepEqual(feed.listInboxEntries(DEMO_PROJECT_ID).filter(entry => entry.subject_id === ignored.item_id), []);
  });
});

test("RAC-515: a person's own admit is recorded as web_user, as Feed's 「加入收件箱」 records it", async () => {
  await withFeed(async feed => {
    const item = ingest(feed, "c1");
    const admitted = await handlers(feed).admit(item.item_id, caller("user"));
    assert.equal(feed.getInboxEntry(DEMO_PROJECT_ID, admitted.entry_id).detail?.added_by, "web_user");
  });
});

test("RAC-515: the material is the item's body once the source is still usable, and every way it is not is a refusal that says why", async t => {
  await withFeed(async feed => {
    const item = ingest(feed, "d1");
    const read = await handlers(feed).material(item.item_id);
    assert.deepEqual([read.item_id, read.revision, read.title, read.body], [item.item_id, item.revision, item.title, "the body"]);

    await assert.rejects(handlers(feed, { authorize: async () => ({ authorized: false, reason: "Source account disconnected", text_key: "feed.error.account-disconnected" }) }).material(item.item_id),
      { code: "actions.source_unavailable", text_key: "feed.error.account-disconnected" });
    await assert.rejects(handlers(feed, { hydrate: found => ({ ...found, body: "", summary: "", materials: [] }) }).material(item.item_id),
      { code: "actions.subject_unavailable", text_key: "feed.ui.message-has-no-displayable-body" });
    await assert.rejects(handlers(feed).material(item.item_id, caller("workflow", AbortSignal.abort())), { name: "AbortError" });

    // The item being saved while its source is checked is no reason to refuse: the reader gets the item as it is now (spec slimming §5.8).
    const meanwhile = await handlers(feed, { authorize: async () => { feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "saved"); return { authorized: true }; } }).material(item.item_id);
    assert.deepEqual([meanwhile.item_id, meanwhile.revision], [item.item_id, feed.getFeedItem(DEMO_PROJECT_ID, item.item_id).revision]);
    // The source changing while it is checked is: what it allowed may no longer hold, so the reader is told to reload.
    await assert.rejects(handlers(feed, { authorize: async () => {
      const stored = feed.sources.get(DEMO_PROJECT_ID, SOURCE_ID); feed.sources.upsert({ ...stored, enabled: false }); return { authorized: true };
    } }).material(item.item_id), { code: "actions.offer_changed", text_key: "feed.error.source-changed" });
    feed.sources.upsert({ ...feed.sources.get(DEMO_PROJECT_ID, SOURCE_ID), enabled: true });
    // An item ignored while its source is checked is not read.
    const late = ingest(feed, "d3");
    await assert.rejects(handlers(feed, { authorize: async () => { feed.setDisposition(DEMO_PROJECT_ID, late.item_id, "archived"); return { authorized: true }; } }).material(late.item_id),
      { code: "actions.subject_unavailable", text_key: "feed.error.material-removed" });

    const ignored = ingest(feed, "d2");
    feed.setDisposition(DEMO_PROJECT_ID, ignored.item_id, "archived");
    await assert.rejects(handlers(feed).material(ignored.item_id), { code: "actions.subject_unavailable", text_key: "feed.error.material-removed" });
    // The source is answered for first: an ignored item whose source is gone says so, so a recheck before a paid result is kept (C-09) is not
    // told only that the item is unavailable.
    await assert.rejects(handlers(feed, { authorize: async () => ({ authorized: false, reason: "Source account disconnected", text_key: "feed.error.account-disconnected" }) }).material(ignored.item_id),
      { code: "actions.source_unavailable", text_key: "feed.error.account-disconnected" });
    const pending = ingest(feed, "d4");
    await assert.rejects(handlers(feed, { hydrate: async found => {
      feed.setDisposition(DEMO_PROJECT_ID, pending.item_id, "archived");
      return { ...found, body: "ignored while reading" };
    } }).material(pending.item_id), { code: "actions.subject_unavailable", text_key: "feed.error.material-removed" });
    await assert.rejects(handlers(feed, { hydrate: async found => {
      feed.sources.upsert({ ...feed.sources.get(DEMO_PROJECT_ID, SOURCE_ID), enabled: false });
      return { ...found, body: "source disabled while reading" };
    } }).material(item.item_id), { code: "actions.offer_changed", text_key: "feed.error.source-changed" });
    // Inbox tolerates a closed item when saving an already paid draft. The source disappearing must still stop that save.
    t.mock.method(feed, "getFeedItem", () => ({ ...item, source_id: null }));
    await assert.rejects(handlers(feed).material(item.item_id), { code: "actions.source_unavailable", text_key: "feed.error.source-not-found" });
  });
});

test("the material says when its source says it was published, and nothing where only the time it was fetched is known", async () => {
  await withFeed(async feed => {
    const fetched = "2026-12-23T08:00:00.000Z", published = "2026-11-30T09:00:00.000Z";
    const material = (id: string, published_at: string | null) => ({ material: { material_id: id, canonical_url: null, title: id, source_name: "Reading list", published_at,
      preview: "text", content_hash: null, content_ref: null, content_available: false, content_type: null, character_count: 4, captured_at: fetched, provenance: {} }, occurredAt: fetched });
    const dated = ingest(feed, "p1", material("p1", published)), undated = ingest(feed, "p2", material("p2", null)), written = ingest(feed, "p3");
    assert.equal(undated.source_created_at, fetched, "the item's own time is when it was fetched");
    const { material: read } = handlers(feed);
    assert.deepEqual(await Promise.all([dated, undated, written].map(async item => (await read(item.item_id)).published_at)), [published, null, null]);

    // The list tells the same date, so a reader picks by it without opening each item; an item without one has no such field.
    const list = createFeedContentHandlers(feed, DEMO_PROJECT_ID, item => item).find(handler => handler.capability_id === feedContentActions.list.capability_id)!;
    const listed = await list.handle({ ...caller("agent") as object, principal: { kind: "agent", session_id: "reader" } } as never, {}) as { items: { item_id: string; at: string | null; published_at?: string }[] };
    const row = (item: { item_id: string }) => listed.items.find(entry => entry.item_id === item.item_id)!;
    assert.equal(row(dated).published_at, published);
    assert.notEqual(row(dated).at, published, "the list still orders by when the item came in");
    for (const item of [undated, written]) assert.equal("published_at" in row(item), false);
  });
});

test("RAC-515: briefs give the names an entry is shown under, skip what is not there, and carry no body", async () => {
  await withFeed(async feed => {
    const item = ingest(feed, "e1", { summary: "one line", body: "never in a brief" });
    const out = await handlers(feed).briefs({ item_ids: [item.item_id, "missing"], source_ids: [SOURCE_ID, "missing"] });
    assert.deepEqual(out.items.map(brief => brief.item_id), [item.item_id]);
    assert.equal(out.items[0]?.title, item.title);
    assert.equal(out.items[0]?.summary, "one line");
    assert.equal("body" in out.items[0]!, false);
    assert.deepEqual(out.sources, [{ source_id: SOURCE_ID, name: "Reading list", category: "personal" }]);
    assert.deepEqual(await handlers(feed).briefs({}), { items: [], sources: [] });
  });
});

test("Feed uses the retained article, falls back to the preview and keeps an authored message", async () => {
  await withFeed(async feed => {
    const item = ingest(feed, "article");
    const body = "原文".repeat(2000) + "尾段";
    const read = (content: string | null, authored: string | null) => handlers(feed, {
      hydrate: row => ({ ...row, body: authored, materials: [{ content, preview: "摘要", provenance: {} }] } as never),
    }).material(item.item_id);
    assert.equal((await read(body, null)).body, body);
    assert.equal((await read(null, null)).body, "摘要");
    assert.equal((await read(body, "作者原文")).body, "作者原文");
  });
});

test("Feed sorts and filters source times by instant, including cursor ties", async () => {
  await withFeed(async feed => {
    const early = ingest(feed, "early", { occurredAt: "2026-10-15T11:00:00+08:00" });
    const tie = [ingest(feed, "late", { occurredAt: "2026-10-15T05:00:00Z" }),
      ingest(feed, "same", { occurredAt: "2026-10-15T14:00:00+09:00" })].map(item => item.item_id).sort();
    const first = feed.reads.messagePage(DEMO_PROJECT_ID, { source_id: SOURCE_ID, limit: 1, offset: 0 });
    assert.equal(first.items[0]!.item_id, tie[0]);
    const next = feed.reads.messagePage(DEMO_PROJECT_ID, { source_id: SOURCE_ID, limit: 2, offset: 0, cursor: first.next_cursor });
    assert.deepEqual(next.items.map(item => item.item_id), [tie[1], early.item_id]);
    const since = feed.reads.page(DEMO_PROJECT_ID, { source_id: SOURCE_ID, limit: 3, offset: 0, since: "2026-10-15T12:00:00+08:00" });
    assert.deepEqual(since.map(item => item.item_id), tie);
  });
});

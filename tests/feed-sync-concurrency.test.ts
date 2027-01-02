import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withMaterials, createTestSourcePull, completedSourcePull } from "./fixtures/source-pull.js";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { createFeedSourceHandlers, createFeedSourceSyncLease, feedSourceActions, feedManifest, type JudgmentAsked } from "@molis-ai/molis-work-plugin-feed";
import { DEMO_PROJECT_ID, seedDemoBoard, LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { createLocalFeedApplication, createLocalFeedSourceService, createLocalFeedConnectorSync } from "./fixtures/feed-library.js";

// FI-6: the claim on a source is Feed's own, kept in the instance.
test("RAC-512: the same source id in another project is another claim, and so is another source of the same project", () => {
  const lease = createFeedSourceSyncLease();
  const releases = [lease("project-a", "source-1"), lease("project-b", "source-1"), lease("project-a", "source-2")];
  for (const release of releases) release();
});

test("RAC-512: a pull holds its source until release and a second release cannot free the next pull", () => {
  const lease = createFeedSourceSyncLease();
  const first = lease("project-a", "source-1");
  assert.throws(() => lease("project-a", "source-1"), { code: "feed.source_sync_interrupted" });
  first();
  const second = lease("project-a", "source-1");
  first();
  assert.throws(() => lease("project-a", "source-1"), { code: "feed.source_sync_interrupted" });
  second();
  lease("project-a", "source-1")();
});

test("RAC-512: an instance's claims are its own: a replaced instance starts with none", () => {
  const old = createFeedSourceSyncLease();
  old("project-a", "source-1");
  createFeedSourceSyncLease()("project-a", "source-1")();
});

// RAC-1212 BL-801: the paths that fail before the pull commits keep their old behaviour; these cases pin it.
for (const change of ["paused", "edited", "revoked", "cancelled"] as const) test(`Feed sync ignores the stale result after ${change} and releases its source lease`, { timeout: 15_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "feed-sync-guard-")), path = join(home, "project.sqlite");
  seedDemoBoard(path);
  const host = new LocalHost({ runtimeFactory: { open: () => new LocalProjectDatabase(path), close: store => store.close() } });
  const reference = { storage_key: path, project_id: DEMO_PROJECT_ID };
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let allowed = true, wait = true, requests = 0;
  const controller = new AbortController();
  const caller = { actor_id: "owner", project_id: reference.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["feed:read", "feed:write"],
    signal: controller.signal, validate_authority: () => { if (!allowed) throw Object.assign(new Error("Revoked"), { code: "fixture.revoked" }); } };
  try {
    const runtime = await host.withRuntime(reference, value => value);
    const factory = () => {
      const client = createTestSourcePull();
      return withMaterials(client, async (request, options) => {
        requests++; if (wait) { entered.resolve(); await release.promise; }
        return completedSourcePull(client, request, options);
      });
    };
    const sources = () => createLocalFeedSourceService(runtime.db, reference.project_id, factory);
    host.actionRegistry(reference).registerProvider({ provider: { provider_id: feedManifest.plugin_uuid, plugin_id: feedManifest.plugin_uuid,
      title: "Feed", kind: "plugin", project_id: reference.project_id }, definitions: Object.values(feedSourceActions),
      handlers: createFeedSourceHandlers(reference.project_id, { feed: () => sources().feed, sources, connectorSync: () => createLocalFeedConnectorSync(runtime.db, reference.project_id, home) }) });
    const actions = bindActionClient(host.actionClient(reference), () => caller);
    const source = (await actions.invoke(feedSourceActions.register, { kind: "web_query", query: "fixture" })).source;
    const id = source.source_id;
    const pending = actions.invoke(feedSourceActions.sync, { source_id: id });
    const expectedError = change === "paused" ? { code: "feed.source_paused" } : change === "edited" ? { code: "feed.source_changed" } : change === "revoked" ? { code: "fixture.revoked" } : undefined;
    const rejected = expectedError ? assert.rejects(pending, expectedError) : assert.rejects(pending, { name: "AbortError" });
    await entered.promise;
    // Another factory and another connection to the same file must share the lease.
    const other = new LocalProjectDatabase(path);
    try { await assert.rejects(createLocalFeedSourceService(other.db, reference.project_id, factory).sync(id, { idempotencyKey: "guard-request-2" }), { code: "feed.source_sync_interrupted" }); }
    finally { other.close(); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([change === "edited" ? actions.invoke(feedSourceActions.update, { source_id: id, name: "Edited while waiting" }) : actions.invoke(feedSourceActions.register, { kind: "web_query", query: "unrelated source" }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Feed sync blocked the project queue")), 2000); })]);
      if (change === "paused") await actions.invoke(feedSourceActions.enabled, { source_id: id, enabled: false });
      if (change === "revoked") allowed = false;
      if (change === "cancelled") controller.abort();
    } finally { clearTimeout(timer); release.resolve(); }
    const before = sources().feed.snapshot(reference.project_id);
    await rejected;
    assert.deepEqual(sources().feed.snapshot(reference.project_id), before, "stale response must not write status, results, or failure bookkeeping");
    assert.equal(requests, 1);
    wait = false; allowed = true;
    if (change === "paused") sources().setEnabled(id, true);
    const recovered = await sources().sync(id, { idempotencyKey: "guard-request-1" });
    assert.equal(recovered.run.phase, "terminal");
    assert.equal(requests, 2);
  } finally { release.resolve(); await host.close(); rmSync(home, { recursive: true, force: true }); }
});

test("concurrent manual Feed evaluations consume only the Inbox events they created", async () => {
  const home = mkdtempSync(join(tmpdir(), "feed-evaluation-owner-")), path = join(home, "project.sqlite");
  seedDemoBoard(path); const store = new LocalProjectDatabase(path);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const seen: Array<{ entry: string; actor: string | undefined }> = [];
  try {
    const feed = createLocalFeedApplication(store.db, {
      captureJudgment: async (_event, caller) => { if (caller?.actor_id === "a") { entered.resolve(); await release.promise; } },
      inboxJudgment: async (entry, caller) => { seen.push({ entry: entry.entry_id, actor: caller?.actor_id }); },
    });
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "web_query", query: "ownership" })).source;
    const items = ["a", "b"].map(id => feed.ingestItem({ source, externalId: id, title: id, summary: id, occurredAt: new Date().toISOString(), attention: false }).item);
    feed.outRules.create(DEMO_PROJECT_ID, { name: "Own events", match: { source_id: source.source_id }, admission: "inbox" });
    feed.outRules.create(DEMO_PROJECT_ID, { name: "Judged", match: { source_id: source.source_id }, judgment: { capability_id: "fixture.judge", provider_id: "0803111e-18ea-497f-a431-55f2222aa5ff" } });
    const context = (actor_id: string) => ({ actor_id, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] });
    const first = feed.evaluateItems(DEMO_PROJECT_ID, [items[0]!.item_id], context("a"));
    await entered.promise;
    await feed.evaluateItems(DEMO_PROJECT_ID, [items[1]!.item_id], context("b"));
    const entries = feed.listInboxEntries(DEMO_PROJECT_ID);
    const entryFor = (index: number) => entries.find(entry => entry.subject_id === items[index]!.item_id)!.entry_id;
    assert.deepEqual(seen, [{ entry: entryFor(1), actor: "b" }]);
    release.resolve(); await first;
    assert.deepEqual(seen, [{ entry: entryFor(1), actor: "b" }, { entry: entryFor(0), actor: "a" }]);
  } finally { release.resolve(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

/** Fake judgment ports: each call is one model call; a caller named "gone" has gone away, so its calls are refused as cancelled. */
async function cancellableFeed(run: (fixture: {
  feed: import("@molis-ai/molis-work-plugin-feed").FeedApplication; calls: string[]; ingest(id: string): string;
  context(actor_id: string): Pick<ActionCallContext, "actor_id" | "project_id" | "audience" | "principal" | "permissions">;
}) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "feed-judgment-cancel-")), path = join(home, "project.sqlite");
  seedDemoBoard(path); const store = new LocalProjectDatabase(path);
  const calls: string[] = [];
  const judge = (name: string) => async (subject: { item_id?: string; entry_id?: string; id?: string }, caller?: { actor_id: string }): Promise<void> => {
    calls.push(`${name} ${subject.item_id ?? subject.entry_id ?? subject.id} ${caller?.actor_id}`);
    if (caller?.actor_id === "gone") throw new ActionError("actions.cancelled", "调用已取消", { text_key: "" });
  };
  try {
    const feed = createLocalFeedApplication(store.db, { captureJudgment: judge("capture"), homeJudgment: judge("home"), inboxJudgment: judge("inbox") });
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "web_query", query: "cancel" })).source;
    feed.outRules.create(DEMO_PROJECT_ID, { name: "Every item", match: { source_id: source.source_id }, admission: "inbox" });
    feed.outRules.create(DEMO_PROJECT_ID, { name: "Judged", match: { source_id: source.source_id }, judgment: { capability_id: "fixture.judge", provider_id: "0803111e-18ea-497f-a431-55f2222aa5ff" } });
    await run({ feed, calls, context: actor_id => ({ actor_id, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] }),
      ingest: id => feed.ingestItem({ source, externalId: id, title: id, summary: id, occurredAt: new Date().toISOString(), attention: false }).item.item_id });
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
}

test("a cancelled caller stops the Feed judgments it was making, and a flush puts back what it had not started on (D4)", async () => {
  await cancellableFeed(async ({ feed, calls, ingest, context }) => {
    const [a, b, c] = ["a", "b", "c"].map(ingest);
    const record = (item: string) => feed.listInboxEntries(DEMO_PROJECT_ID).find(entry => entry.subject_id === item)!;
    const [ea, eb, ec] = [a, b, c].map(item => record(item).entry_id);
    // The Home names an Inbox entry by its owner's key (the owner plugin's UUID and the entry's id), the Inbox by the entry's id.
    const [ka, kb, kc] = [a, b, c].map(item => attentionEntryKey(record(item)));
    await assert.rejects(feed.flushPendingInboxJudgments([ea, eb, ec], context("gone")), { code: "actions.cancelled" });
    assert.deepEqual(calls.splice(0), [`inbox ${ea} gone`], "no model call after the cancel");
    await assert.rejects(feed.flushPendingJudgments(context("gone")), { code: "actions.cancelled" });
    assert.deepEqual(calls.splice(0), [`capture ${a} gone`], "no model call after the cancel, and the entries were never taken");
    await feed.flushPendingJudgments(context("owner"));
    // Everything still waits: the question each flush was stopped on, and all it had not reached.
    assert.deepEqual(calls.splice(0), [`capture ${a} owner`, `home ${a} owner`, `capture ${b} owner`, `home ${b} owner`, `capture ${c} owner`, `home ${c} owner`,
      `inbox ${ea} owner`, `home ${ka} owner`, `inbox ${eb} owner`, `home ${kb} owner`, `inbox ${ec} owner`, `home ${kc} owner`]);
  });
});

test("what a cancelled call judging its own work leaves is not judged by it, and still waits for whoever judges next", async () => {
  await cancellableFeed(async ({ feed, calls, ingest, context }) => {
    const [p, q] = ["p", "q"].map(ingest);
    await feed.flushPendingJudgments(context("owner"));
    calls.length = 0;
    const before = feed.snapshot(DEMO_PROJECT_ID);
    await assert.rejects(feed.evaluateItems(DEMO_PROJECT_ID, [p, q], context("gone")), { code: "actions.cancelled" });
    assert.deepEqual(calls.splice(0), [`capture ${p} gone`], "no model call after the cancel");
    assert.deepEqual(feed.snapshot(DEMO_PROJECT_ID), before, "no judgment or failure is recorded for what the call left");
    // It asked for these again and queued nothing new, so nothing waits.
    await feed.flushPendingJudgments(context("other"));
    assert.deepEqual(calls.splice(0), []);
    await feed.evaluateItems(DEMO_PROJECT_ID, [p, q], context("owner"));
    assert.deepEqual(calls.splice(0), [`capture ${p} owner`, `home ${p} owner`, `capture ${q} owner`, `home ${q} owner`]);

    await assert.rejects(feed.ingestItemJudged({ source: feed.snapshot(DEMO_PROJECT_ID).sources.find(source => source.kind === "web_query")!, externalId: "r",
      title: "r", summary: "r", occurredAt: new Date().toISOString(), attention: false }, context("gone")), { code: "actions.cancelled" });
    const r = feed.snapshot(DEMO_PROJECT_ID).feed_items.find(item => item.title === "r")!.item_id;
    assert.deepEqual(calls.splice(0), [`capture ${r} gone`], "the entry its ingest created is not judged either");
    // What was kept and not judged is never lost: the next pull judges it, as the call it runs in.
    const kept = feed.listInboxEntries(DEMO_PROJECT_ID).find(entry => entry.subject_id === r)!;
    await feed.flushPendingJudgments(context("other"));
    assert.deepEqual(calls.splice(0), [`capture ${r} other`, `home ${r} other`, `inbox ${kept.entry_id} other`, `home ${attentionEntryKey(kept)} other`]);
  });
});

test("124-3a what waits is dropped only by the call that brought it or because nothing is left to ask: a caller who may not ask leaves it, each capture rule waits by itself, and a rule edited meanwhile is asked again", async () => {
  const home = mkdtempSync(join(tmpdir(), "feed-judgment-waits-")), path = join(home, "project.sqlite");
  seedDemoBoard(path); const store = new LocalProjectDatabase(path);
  let answer: Record<string, JudgmentAsked | "forbidden" | "edited"> = {};
  const asked: string[] = [];
  const say = (question: string) => async (_subject: unknown, who?: { actor_id: string }): Promise<JudgmentAsked> => {
    const result = who?.actor_id === "client" ? question === "home" ? "refused" : "forbidden" : answer[question] ?? "judged";
    if (result === "judged") asked.push(question);
    if (result === "forbidden") throw new ActionError("actions.forbidden", "not this caller's", { text_key: "" });
    if (result === "edited") throw new ActionError("actions.provider_changed", "rule edited", { text_key: "" });
    return result;
  };
  const rules = new Map<string, string>();
  const context = (actor_id: string) => ({ actor_id, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] });
  try {
    const feed = createLocalFeedApplication(store.db, { captureJudgment: (event, who) => say(rules.get(event.rule_id)!)(event, who), homeJudgment: say("home"), inboxJudgment: say("inbox") });
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "web_query", query: "waits" })).source;
    for (const name of ["one", "two"]) rules.set(feed.outRules.create(DEMO_PROJECT_ID, { name, match: { source_id: source.source_id }, admission: "suggest", judgment: { capability_id: `fixture.${name}`, provider_id: "0803111e-18ea-497f-a431-55f2222aa5ff" } }).rule_id, name);
    const ingest = (id: string) => feed.ingestItem({ source, externalId: id, title: id, summary: id, occurredAt: new Date().toISOString(), attention: false });
    const flush = async (who = "owner") => { asked.length = 0; await feed.flushPendingJudgments(context(who)); return [...asked].sort(); };
    // Only the first rule can be asked; what it answered is not asked again while the second waits for a model.
    answer = { two: "waiting", home: "waiting" };
    ingest("a");
    assert.deepEqual(await flush(), ["one"]);
    ingest("b");
    assert.deepEqual(await flush(), ["one"], "a later message's first rule is not held up by the second's missing model");
    // A client that may pull but not judge neither fails on nor empties what the person's pulls left.
    assert.deepEqual(await flush("client"), []);
    answer = { two: "edited" };
    assert.deepEqual(await flush(), ["home", "home"], "an answer given to a rule edited meanwhile is nobody's, and the question stays");
    answer = {};
    assert.deepEqual(await flush(), ["two", "two"]);
    assert.deepEqual(await flush(), []);
    // With no rule in use there is nothing to wait for.
    answer = { home: "waiting" }; ingest("c"); await flush();
    answer = { home: "nobody" }; await flush();
    answer = {}; assert.deepEqual(await flush(), []);
    // What this client brings in itself is not kept for others: nobody may ever judge it.
    ingest("d"); await assert.rejects(flush("client"), { code: "actions.forbidden" });
    assert.deepEqual(await flush(), []);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

/** The one material a pull the provider completes brings in; the judgments then run on it after the commit. */
const COMMITTED_MATERIAL = {
  id: "material:committed-then-failed",
  candidate_id: "candidate:committed-then-failed",
  canonical_url: "https://example.com/committed-then-failed",
  title: "已提交的材料",
  source_name: "Example",
  preview: "提交之后判断才失败的正文",
  content_ref: `molis-work-evidence/sha256/${"c".repeat(64)}`,
  content_hash: `sha256:${"c".repeat(64)}`,
  content_type: "text/markdown",
  character_count: 12,
  captured_at: "2026-08-29T08:00:00.000Z",
  content_available: true,
  provenance: {
    operationId: "feed-operation", providerId: "rss", providerVersion: "1.0.0", bindingRevision: 1,
    retrievedAt: "2026-08-29T08:00:00.000Z", matchedLaneIds: ["intent:exact"], rankProfile: "feed-v1",
    transportProfileFingerprint: `sha256:${"d".repeat(64)}`,
  },
};

/** A provider pull that commits one material; the judgment port then refuses, after the commit. */
async function committedPull(refuse: () => ActionError) {
  const home = mkdtempSync(join(tmpdir(), "feed-judgment-after-commit-")), path = join(home, "project.sqlite");
  seedDemoBoard(path);
  const store = new LocalProjectDatabase(path);
  const reader = createLocalFeedApplication(store.db);
  let committed: ReturnType<typeof reader.snapshot> | undefined;
  let pulls = 0;
  try {
    const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => {
      const client = createTestSourcePull();
      return withMaterials(client, async (request, options) => {
        pulls += 1;
        return completedSourcePull(client, request, options, [COMMITTED_MATERIAL]);
      });
    }, undefined, {
      captureJudgment: async () => { committed = reader.snapshot(DEMO_PROJECT_ID); throw refuse(); },
    });
    const source = (await service.register({ kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/committed-then-failed.xml" } })).source;
    service.feed.outRules.create(DEMO_PROJECT_ID, { name: "Judged", match: { source_id: source.source_id }, judgment: { capability_id: "fixture.judge", provider_id: "0803111e-18ea-497f-a431-55f2222aa5ff" } });
    return {
      service, source,
      pulls: () => pulls,
      committed: () => committed!,
      snapshot: () => service.feed.snapshot(DEMO_PROJECT_ID),
      close() { store.close(); rmSync(home, { recursive: true, force: true }); },
    };
  } catch (error) { store.close(); rmSync(home, { recursive: true, force: true }); throw error; }
}

test("RAC-1210 RAC-1211 a failed judgment keeps the committed rows and the same key replays that run", { timeout: 15_000 }, async () => {
  const pull = await committedPull(() => new ActionError("actions.execution_failed", "判断失败", { text_key: "" }));
  const sync = () => pull.service.sync(pull.source.source_id, { idempotencyKey: "committed-judgment-replay" });
  try {
    // BL-801: The pull's own source write must not mask the judgment failure as an edit.
    await assert.rejects(sync(), { code: "actions.execution_failed" });
    assert.deepEqual(pull.snapshot(), pull.committed(), "only the pull's own writes remain before replay");
    const replay = await sync();
    assert.deepEqual([replay.replayed, replay.created, pull.pulls()], [true, 0, 1]);
    assert.deepEqual(pull.snapshot(), pull.committed());
  } finally { pull.close(); }
});

// RAC-1213 BL-801: a caller cancelled while judging a committed pull gets the cancellation, and the commit is all that remains.
test("RAC-1213 a cancellation during the judgment of a committed pull reports the cancellation and writes nothing further", { timeout: 15_000 }, async () => {
  const pull = await committedPull(() => new ActionError("actions.cancelled", "调用已取消", { text_key: "" }));
  try {
    await assert.rejects(
      pull.service.sync(pull.source.source_id, { idempotencyKey: "committed-judgment-cancelled" }),
      { code: "actions.cancelled" },
    );
    assert.deepEqual(pull.snapshot(), pull.committed(), "the cancellation writes no status, result or failure bookkeeping");
  } finally { pull.close(); }
});

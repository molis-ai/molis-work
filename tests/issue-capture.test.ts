import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPartitionPluginDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { IssueStore, IssueCaptures, ISSUES_PLUGIN_ID, issuesActions, issuesManifest } from "@molis-ai/molis-work-plugin-issues";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
const openIssueDb = (home: string) => {
  const scope = partitionPluginScope(home, "personal", ISSUES_PLUGIN_ID, "issues-test");
  mkdirSync(scope.root, { recursive: true });
  return openPartitionPluginDatabase(scope, home, issuesManifest, () => {}, { install_id: "issues-test", installation_generation: "1" });
};
const caller: ActionExecutionContext = { actor_id: "owner", project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: ["issues:read", "issues:write"], beforeEffect: async () => {} };
const image = { name: "截图.png", data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7x8AAAAASUVORK5CYII=" };

test("ISSUE-14 ISSUE-15 drafts preserve six images and original words; concurrent confirmation creates exactly once", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-capture-")), db = openIssueDb(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(db.client, "owner"), drafts = new IssueCaptures(store, async () => null), draft_id = crypto.randomUUID();
  const original = { draft_id, description: "  切换页面以后，输入没了。\n", images: Array.from({ length: 6 }, (_, index) => ({ ...image, name: `${index}.png` })) };
  await drafts.prepare(original, caller); assert.equal(store.list({}).items.length, 0);
  const capture = { draft_id, title: "切换页面后输入内容丢失", type: "bug" as const };
  const result = await Promise.all([drafts.capture(capture, caller), drafts.capture(capture, caller)]);
  assert.equal(result[0]!.id, result[1]!.id); assert.equal(store.list({}).items.length, 1);
  assert.equal(typeof result[0]!.creation_token, "string", "first capture issues a one-time creation_token");
  assert.equal(result[1]!.creation_token, undefined, "concurrent replay issues no creation_token");
  const saved = store.read(draft_id); assert.deepEqual(saved.images, original.images); assert.equal(saved.description, original.description);
  assert.equal(saved.title, capture.title); assert.equal(saved.entered_via, "assistant");
  const replayed = await drafts.capture(capture, caller);
  assert.equal(replayed.version, 1);
  assert.equal(replayed.creation_token, undefined, "subsequent replay issues no creation_token");
  assert.deepEqual(await drafts.cancel(draft_id, caller), { saved_id: draft_id });
  assert.deepEqual(issuesActions.prepare.action.audiences, ["user"]); assert.deepEqual(issuesActions.cancel.action.audiences, ["user"]);
});

test("ISSUE-15 cancelling while confirmation waits or restarting an activation rejects the stale draft", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-cancel-")), db = openIssueDb(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(db.client, "owner"), drafts = new IssueCaptures(store, async () => null), draft_id = crypto.randomUUID();
  await drafts.prepare({ draft_id, description: "原文", images: [image] }, caller);
  const waiting = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const capture = { draft_id, title: "建议标题", type: "experience" as const };
  const pending = drafts.capture(capture, { ...caller, beforeEffect: async () => { entered.resolve(); await waiting.promise; } });
  const rejected = assert.rejects(pending, { code: "actions.conflict", text_key: "issues.error.capture-expired" });
  await entered.promise; await drafts.cancel(draft_id, caller); waiting.resolve(); await rejected;
  assert.equal(store.list({}).items.length, 0);
  await drafts.prepare({ draft_id: crypto.randomUUID(), description: "重新输入" }, caller);
  await assert.rejects(new IssueCaptures(store, async () => null).capture(capture, caller), { code: "actions.conflict" });
  assert.equal(db.client.get("SELECT count(*) AS n FROM issues")!.n, 0);
});

test("ISSUE-36 ISSUE-39 a capture always creates the draft's record and keeps the page the person reported", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-capture-page-")), db = openIssueDb(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const read = { url: null, title: "Issue", provenance: "client_reported" as const };
  const store = new IssueStore(db.client, "owner"), drafts = new IssueCaptures(store, async () => read);
  const { creation_token: _existingToken, ...existing } = await store.create({ title: "已有记录", type: "experience", description: "原文" }, { ...caller, audience: "user" });
  assert.equal(typeof _existingToken, "string");
  const draft_id = crypto.randomUUID(), page = { url: "/projects/p-1/?plugin=goals", title: "Goals · Molis" };
  await drafts.prepare({ draft_id, description: "点保存没反应", page }, caller);
  const saved = await drafts.capture({ draft_id, title: "Goals 里点保存没有反应", type: "bug" }, caller);
  assert.equal(saved.id, draft_id); assert.deepEqual(saved.context.page, { ...page, provenance: "client_reported" });
  assert.deepEqual(store.read(existing.id), existing, "a capture never touches another record");
  const unreported = crypto.randomUUID();
  await drafts.prepare({ draft_id: unreported, description: "没有报告页面" }, caller);
  assert.deepEqual((await drafts.capture({ draft_id: unreported, title: "没有报告页面", type: "bug" }, caller)).context.page, read, "without a reported page the platform's is kept");
  // The contract no longer carries an edit target: a draft can only become a new record, so its undo can only take that back.
  const prepare = issuesActions.prepare, schema = prepare.action.input_schema as { properties: Record<string, unknown> };
  assert.equal(prepare.capability_id, "issues.prepare"); assert.equal(schema.properties.target, undefined); assert.ok(schema.properties.page);
  await assert.rejects(drafts.prepare({ draft_id: crypto.randomUUID(), description: "x", page: { url: "x".repeat(501), title: null } }, caller), { code: "actions.input_invalid" });
});

test("ISSUE-37 Ruling A7: more than 8 drafts and drafts older than 2 hours stay preserved without silent deletion", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-drafts-")), db = openIssueDb(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(db.client, "owner"), drafts = new IssueCaptures(store, async () => null);
  const ids = Array.from({ length: 12 }, () => crypto.randomUUID());
  for (const [index, draft_id] of ids.entries()) {
    await drafts.prepare({ draft_id, description: `第 ${index + 1} 条` }, caller);
  }
  // Advance wall clock past the retired 2-hour TTL: every prepared draft must still be saveable.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 3 * 60 * 60_000 });
  for (const [index, draft_id] of ids.entries()) {
    assert.equal((await drafts.capture({ draft_id, title: `仍然可以保存 ${index + 1}`, type: "bug" }, caller)).id, draft_id);
  }
  assert.equal(store.list({}).items.length, 12);
});

test("ISSUE-38 discard takes back only a record nobody changed since it was made", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-discard-")), db = openIssueDb(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(db.client, "owner");
  const fresh = await store.create({ title: "刚记录", type: "bug", description: "原文" }, caller);
  assert.equal(typeof fresh.creation_token, "string");
  assert.ok(fresh.creation_token!.length >= 32);
  await assert.rejects(store.discard({ id: fresh.id, creation_token: "forged-token" }), { code: "actions.missing", text_key: "issues.error.undo-token-invalid" });
  assert.deepEqual(await store.discard({ id: fresh.id, creation_token: fresh.creation_token! }), { id: fresh.id, discarded: true });
  await assert.rejects(store.discard({ id: fresh.id, creation_token: fresh.creation_token! }), { code: "actions.missing" });
  const edited = await store.create({ title: "后来改过", type: "bug", description: "原文" }, caller);
  const { restore_token: _restore, ...changed } = await store.update({ id: edited.id, title: "改过的标题" });
  await assert.rejects(store.discard({ id: edited.id, creation_token: edited.creation_token! }), { code: "actions.conflict", text_key: "issues.error.undo-edited" });
  assert.deepEqual(store.read(edited.id), changed);
  // Inside an action whose caller was revoked, the database itself refuses the discard: the store hands it no check.
  const blocked = await store.create({ title: "撤权后", type: "bug", description: "原文" }, caller);
  const revoked = { ...caller, beforeEffect: async () => { throw new Error("revoked"); } };
  await assert.rejects(runInPluginAction({ install_id: "issues-test", installation_generation: "1", definition: issuesActions.discard, caller: revoked },
    () => store.discard({ id: blocked.id, creation_token: blocked.creation_token! })), /revoked/);
  assert.equal(store.read(blocked.id).version, 1);
  // Both ways of making a record say how it is taken back via one-time creation_token (Decision 88 / Ruling 28 D1, C-08).
  for (const definition of [issuesActions.capture, issuesActions.create]) {
    assert.deepEqual(definition.action.undo, { capability_id: "issues.discard", input: { id: "id", creation_token: "creation_token" } });
  }
  assert.deepEqual(issuesActions.discard.action.audiences, ["user", "agent"]); assert.equal(issuesActions.discard.action.effect, "local_write");
  assert.deepEqual(issuesActions.capture.action.audiences, ["user"], "a draft is the page's; the Assistant records with issues.create (ISSUE-53)");
});

test("RAC-1663 decision 91: a page draft's words are prepared and saved whole, however long; the page the browser reports keeps its bounds", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-capture-wide-")), db = openIssueDb(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const wide = (count: number) => "🟢".repeat(count);
  const store = new IssueStore(db.client, "owner"), drafts = new IssueCaptures(store, async () => null), draft_id = crypto.randomUUID();
  const page = { url: "/" + wide(499), title: wide(200) }, description = "原话第一行\r\n" + wide(150_000);
  await drafts.prepare({ draft_id, description, page }, caller);
  const saved = await drafts.capture({ draft_id, title: "很长的原话 " + wide(500), type: "bug" }, caller);
  assert.equal(saved.description, description, "the words are saved whole");
  assert.equal(saved.title, "很长的原话 " + wide(500), "the title is saved whole");
  assert.deepEqual(saved.context.page, { ...page, provenance: "client_reported" }, "the page is saved as the draft reported it");
  const refused = { draft_id: crypto.randomUUID(), description: "原话", page: { url: "/", title: wide(201) } };
  await assert.rejects(drafts.prepare(refused, caller), { code: "actions.input_invalid", text_key: "common.error.invalid" }, "the browser-reported page title keeps its bound");
  await assert.rejects(drafts.capture({ draft_id: refused.draft_id, title: "不该保存", type: "bug" }, caller), { code: "actions.conflict", text_key: "issues.error.capture-expired" }, "a refused draft is not held");
  assert.deepEqual(await drafts.prepare({ ...refused, page: { ...refused.page, title: wide(200) } }, caller),
    { draft_id: refused.draft_id }, "changing only the reported title to the limit admits the same draft");
  assert.equal(store.list({}).items.length, 1);
});

test("P0-10 IssueCaptures coalesces concurrent naming via createInFlightCoalescer with abort and revocation isolation", async t => {
  const home = await mkdtemp(join(tmpdir(), "issue-coalesce-")), db = openIssueDb(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(db.client, "owner"), drafts = new IssueCaptures(store, async () => null);

  // Case 1: Caller 1 aborts while Caller 2 waits -> Caller 1 exits immediately with AbortError;
  // paid model call completes ONCE and commits cleanly under surviving Caller 2's live authority & identity (realistic beforeEffect checks signal).
  const draftA = crypto.randomUUID();
  await drafts.prepare({ draft_id: draftA, description: "保存按钮卡死" }, caller);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let modelCalls = 0;
  const fakeModel = {
    choices: () => [],
    availability: () => ({ available: true as const }),
    async complete(_prompt: unknown, request?: { signal?: AbortSignal }) {
      modelCalls += 1;
      entered.resolve();
      await release.promise;
      request?.signal?.throwIfAborted();
      return { text: "", value: { status: "named", title: "保存按钮无响应", type: "bug" }, validateResult: () => {} };
    },
  };
  const abort1 = new AbortController();
  const caller1 = {
    ...caller,
    actor_id: "aborted-leader",
    signal: abort1.signal,
    beforeEffect: async () => { abort1.signal.throwIfAborted(); },
    assert_authority_current: () => { abort1.signal.throwIfAborted(); },
  };
  const caller2 = {
    ...caller,
    actor_id: "surviving-peer",
    beforeEffect: async () => {},
    assert_authority_current: () => {},
  };
  const c1 = drafts.name(draftA, caller1, fakeModel);
  await entered.promise;
  const c2 = drafts.name(draftA, caller2, fakeModel);
  abort1.abort();
  await assert.rejects(c1, { name: "AbortError" });
  release.resolve();
  const r2 = await c2;
  assert.ok("status" in r2 && r2.status === "saved");
  assert.equal(modelCalls, 1, "paid model call ran ONCE and committed under surviving waiter without re-calling model");
  assert.equal(r2.issue.context.caller.actor_id, "surviving-peer", "commit recorded surviving waiter's identity, not aborted leader");
  assert.equal(typeof r2.issue.creation_token, "string", "surviving committing waiter receives creation_token");

  // Case 2: Caller 2 aborts while Caller 1 runs -> Caller 2 exits immediately; Caller 3 revoked mid-flight is refused.
  const draftB = crypto.randomUUID();
  await drafts.prepare({ draft_id: draftB, description: "列表错位" }, caller);
  const entered2 = Promise.withResolvers<void>(), release2 = Promise.withResolvers<void>();
  const slowModel = {
    choices: () => [],
    availability: () => ({ available: true as const }),
    async complete(_prompt: unknown, request?: { signal?: AbortSignal }) {
      entered2.resolve();
      await release2.promise;
      request?.signal?.throwIfAborted();
      return { text: "", value: { status: "needs_input", question: "哪个页面？" }, validateResult: () => {} };
    },
  };
  let allowed3 = true;
  const abort2 = new AbortController();
  const p1 = drafts.name(draftB, caller, slowModel);
  await entered2.promise;
  const p2 = drafts.name(draftB, { ...caller, signal: abort2.signal }, slowModel);
  const p3 = drafts.name(draftB, { ...caller, assert_authority_current() { if (!allowed3) throw new Error("revoked-3"); } }, slowModel);
  abort2.abort();
  await assert.rejects(p2, { name: "AbortError" });
  allowed3 = false;
  release2.resolve();
  assert.deepEqual(await p1, { status: "needs_input", question: "哪个页面？" });
  await assert.rejects(p3, /revoked-3/);
});

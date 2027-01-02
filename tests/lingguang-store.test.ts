import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { LINGGUANG_DATABASE, LingguangStore, createLingguangActionHandlers, lingguangActions, lingguangManifest } from "@molis-ai/molis-work-plugin-lingguang";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";

function fixture(t: test.TestContext): LingguangStore & { home: string; in(partition: string): LingguangStore } {
  const home = mkdtempSync(join(tmpdir(), "lingguang-store-"));
  const store = openLingguangStore(home, "P"), others: LingguangStore[] = [];
  t.after(() => { store.close(); for (const other of others) other.close(); rmSync(home, { recursive: true, force: true }); });
  /** The same plugin's library in another partition (U2). */
  const inPartition = (partition: string) => { const other = openLingguangStore(home, partition); others.push(other); return other; };
  return Object.assign(store, { home, in: inPartition });
}
/** What placement does to move a spark between two partitions' libraries: export it there, put it here under its id, remove it there. */
function carry(from: LingguangStore, to: LingguangStore, id: string): void {
  const carried = from.exportRecord(id);
  to.putRecord(carried.record, "move:" + id, id);
  assert.equal(from.removeCarried(id, carried.revision), true);
}

test("a request id names one save: the same input repeats, another input under it is refused and nothing is lost", t => {
  const store = fixture(t);
  const first = store.create({ title: "A idea", body: "A body", request_id: "req-1" });
  assert.equal(store.create({ title: "A idea", body: "A body", request_id: "req-1" }).id, first.id, "the same input is the same save");
  assert.equal(store.create({ title: " A idea ", body: "A body", request_id: "req-1" }).id, first.id, "the title is compared as it is stored");
  assert.throws(() => store.create({ title: "B idea", body: "B body", request_id: "req-1" }), { code: "lingguang.request_conflict" });
  assert.throws(() => store.create({ title: "A idea", body: "another body", request_id: "req-1" }), { code: "lingguang.request_conflict" });
  assert.deepEqual(store.list().map(spark => [spark.id, spark.title, spark.summary]), [[first.id, "A idea", "A body"]], "the first save is untouched and no second one appeared");
  // Ids are independent per partition and per request; an id that merely starts with another one is another id.
  const elsewhere = store.in("Q").create({ title: "Q idea", request_id: "req-1" });
  assert.notEqual(elsewhere.id, first.id);
  const longer = store.create({ title: "B idea", body: "B body", request_id: "req-1#x" });
  assert.notEqual(longer.id, first.id);
  assert.equal(store.create({ title: "B idea", body: "B body", request_id: "req-1#x" }).id, longer.id);
  assert.equal(store.list().length, 2);
});

test("lingguang.create refuses a reused request id for different content, whoever asks", async t => {
  const store = fixture(t);
  const handlers = createLingguangActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: false, code: "actions.model_required", reason: "No text model", text_key: "common.error.model-required" }) });
  const handler = handlers.find(handler => handler.capability_id === "lingguang.create")!;
  const caller = (actor: string) => ({ actor_id: actor, project_id: "P", audience: "mcp", principal: { kind: "mcp_client", client_id: actor }, permissions: ["lingguang:write"], beforeEffect: async () => {} }) as never;
  const create = async (actor: string, input: Record<string, string>) => (await handler.handle(caller(actor), input)) as { spark: { id: string } };
  const a = await create("mcp:A", { title: "A idea", body: "A body", request_id: "req-1" });
  await assert.rejects(create("mcp:B", { title: "B idea", body: "B body", request_id: "req-1" }), { code: "lingguang.request_conflict" });
  assert.equal((await create("mcp:A", { title: "A idea", body: "A body", request_id: "req-1" })).spark.id, a.spark.id);
  assert.deepEqual(store.list().map(spark => spark.title), ["A idea"]);
});

test("a delivery retried after the person moved its spark makes no second one; a copy retry returns the same copy", t => {
  const store = fixture(t), b = store.in("B"), c = store.in("C"), d = store.in("D");
  const key = "workflow:inst-1:2";
  const delivered = store.create({ title: "delivered", body: "b", request_id: key });
  carry(store, b, delivered.id);
  assert.equal(b.get(delivered.id).project_id, "B", "it says where the spark is now");
  // The request's receipt stays where it was delivered: a retry there finds its spark gone from this partition and makes none.
  assert.throws(() => store.create({ title: "delivered", body: "b", request_id: key }), { code: "lingguang.not_found" });
  assert.equal(store.list().length, 0, "the retry made no second spark");
  assert.throws(() => store.create({ title: "other", body: "b", request_id: key }), { code: "lingguang.request_conflict" }, "moving the spark does not free the id");

  const copy = c.putRecord(b.exportRecord(delivered.id).record, "copy-req");
  assert.equal(copy.project_id, "C");
  assert.equal(c.putRecord(b.exportRecord(delivered.id).record, "copy-req").id, copy.id, "the same copy request makes the same copy");
  carry(c, d, copy.id);
  assert.equal(d.get(copy.id).project_id, "D");
  b.update(delivered.id, { body: "edited since" });
  assert.throws(() => c.putRecord(b.exportRecord(delivered.id).record, "copy-req"), { code: "lingguang.request_conflict" }, "other words under the same request are another copy");
  assert.equal(c.list().length + store.list().length, 0);
});

// A discard can say which copy of the spark it was decided on (expected_updated_at), so words another
// writer put in after that copy was read are not thrown away with the spark. (Findings 4 and 16 of the batch B compliance check.)
test("a discard that names the copy it was decided on is refused once the spark has changed, and takes nothing else in the batch", t => {
  const store = fixture(t);
  const blank = store.create({  }), other = store.create({ body: "another idea" });
  const read = blank.updated_at;
  const written = store.update(blank.id, { body: "written meanwhile by the Assistant" });
  assert.notEqual(written.updated_at, read);
  assert.throws(() => store.discard([blank.id], { [blank.id]: read }), { code: "lingguang.conflict" });
  assert.throws(() => store.discard([other.id, blank.id], { [other.id]: other.updated_at, [blank.id]: read }), { code: "lingguang.conflict" });
  assert.deepEqual(store.list().map(spark => [spark.id, spark.status, spark.summary]).sort(), [[blank.id, "inbox", "written meanwhile by the Assistant"], [other.id, "inbox", "another idea"]].sort(),
    "the changed spark stays, and so does the one that had not changed: the batch is all or nothing");
  store.discard([blank.id], { [blank.id]: written.updated_at });
  assert.deepEqual(store.list().map(spark => spark.id), [other.id], "the copy that is current goes");
});

test("a discard without a named copy goes as before, one already discarded is not a conflict, and a copy named for another id is refused", t => {
  const store = fixture(t);
  const a = store.create({ body: "a" }), b = store.create({ body: "b" });
  store.update(a.id, { body: "a, edited" });
  store.discard([a.id]);
  assert.equal(store.get(a.id).status, "discarded");
  store.discard([a.id], { [a.id]: a.updated_at });
  assert.throws(() => store.discard([b.id], { [a.id]: a.updated_at }), { code: "lingguang.invalid" });
  assert.equal(store.get(b.id).status, "inbox");
  assert.throws(() => store.in("Q").discard([a.id, b.id], { [b.id]: b.updated_at }), { code: "lingguang.not_found" }, "another partition's library has neither");
});

test("P1-23 Lingguang persists empty title instead of localized placeholder and carries structured source across store/placement", t => {
  const store = fixture(t), other = store.in("Q");
  const blank = store.create({});
  assert.equal(blank.title, "", "blank spark stores empty title, never hardcoded '未命名灵光'");
  const cleared = store.update(blank.id, { title: "   " });
  assert.equal(cleared.title, "");

  const source = { kind: "pages_document", id: "doc-42", title: "留存规划" };
  const withSource = store.create({ title: "留存要点", body: "原话不动", source });
  assert.equal(withSource.body, "原话不动");
  assert.deepEqual(withSource.source, source);
  assert.deepEqual(store.get(withSource.id).source, source);

  const carried = store.exportRecord(withSource.id);
  const moved = other.putRecord(carried.record, "carry-with-source", withSource.id);
  assert.deepEqual(moved.source, source, "structured source survives placement export/import");
  assert.equal(moved.body, "原话不动");

  const blankCarried = store.exportRecord(blank.id);
  const blankMoved = other.putRecord(blankCarried.record, "carry-blank", blank.id);
  assert.equal(blankMoved.title, "", "empty title survives placement export/import");
});

test("P1-105 putRecord refuses a carried conversation message with removed role stub", t => {
  const store = fixture(t), other = store.in("Q");
  const spark = store.create({ title: "Idea", body: "Body" });
  const talk = store.openConversation([spark.id]).conversation;
  const carried = store.exportRecord(spark.id);
  const withStub = {
    ...carried.record,
    conversations: [JSON.stringify({
      id: talk.id,
      created_at: talk.created_at,
      updated_at: talk.updated_at,
      messages: [{ id: "legacy", role: "stub", body: "Old local record", created_at: talk.created_at }],
    })],
  };
  assert.throws(() => other.putRecord(withStub, "carry-stub", spark.id), { code: "lingguang.invalid" });
  assert.deepEqual(other.list(), []);
});

test("the directory lists kept sparks in creation order, including an idle conversation", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack(new URL("../plugins/native/lingguang/locales/zh.json", import.meta.url))] }));
  const db = memoryPluginDatabase(LINGGUANG_DATABASE.schema);
  t.after(() => db.close());
  const store = new LingguangStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, "project");
  t.mock.timers.enable({ apis: ["Date"] });
  const first = store.create({ title: "Draft" });
  t.mock.timers.tick(1);
  const blank = store.create({});
  t.mock.timers.tick(1);
  store.update(first.id, { title: "Revised idea" });
  store.openConversation([first.id]);
  store.discard([store.create({ title: "Discarded" }).id]);

  const id = lingguangManifest.plugin_uuid;
  const action = lingguangManifest.actions!.find(item => item.capability_id === "lingguang.directory.list")!;
  const handlers = createLingguangActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
    id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: lingguangManifest.name }, availability: { available: true } }],
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
      .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
  }],
  });
  assert.deepEqual(await boundActions.invoke(lingguangActions.directoryList, { limit: 2 }), {
    tools: { page: "directory", search: { key: "common.directory-list.search" },
      add: { label: { key: "lingguang.intake.capture.verb" }, target: "intake", id: "capture" } },
    sections: [{ rows: [{ id: blank.id, title: "未命名想法", kind: "lingguang_spark" }, { id: first.id, title: "Revised idea", kind: "lingguang_spark" }] }], more: 0,
  });
});

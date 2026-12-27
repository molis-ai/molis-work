import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AssistantService, AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentSessionRef, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createFailClosedMemoryPermissions, createQuestionDrafts } from "../apps/local-host/dist/assistant/assistant-store.js";

const REQUIRED = ["archived", "created_at", "draft", "draft_revision", "executor", "origin", "revision", "scope", "session_id", "state", "title", "updated_at", "work_id"];

function fixture(t: test.TestContext) {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const service = new AssistantService(store, { personalSpace, host: async () => { throw new Error("no runtime in this test"); }, authority: async () => { throw new Error("no authority in this test"); } }, "web-user");
  t.after(() => db.close());
  /** Writes a work's body as an older version, or a key no version reads, could have left it. */
  const storeBody = (workId: string, extra: Record<string, unknown>) => {
    const row = db.prepare("SELECT body FROM assistant_works WHERE work_id=?").get(workId) as { body: string };
    db.prepare("UPDATE assistant_works SET body=? WHERE work_id=?").run(JSON.stringify({ ...JSON.parse(row.body), ...extra }), workId);
  };
  return { store, service, storeBody };
}

test("held messages are kept whole beside the draft by id, and leave its own text and revision alone", t => {
  const { store, service } = fixture(t);
  const work = store.create({ actor_id: "web-user", title: "整理周报", scope: "p1", origin: null, project_ref: { project_id: "p1", storage_key: "p1" } });
  const saved = service.saveDraft(work.work_id, "接着写的");
  const text = "  原话\n\n一字不改 ";
  for (const keep of [{ id: "one", text }, { id: "two", text }, { id: "one", text }]) service.changeHeldDrafts(work.work_id, { keep });
  const view = service.changeHeldDrafts(work.work_id, { drop: "gone" });
  assert.deepEqual(view.held_drafts, [{ id: "two", text }, { id: "one", text }], "asking twice keeps one");
  assert.deepEqual([view.draft, view.draft_revision], [saved.draft, saved.draft_revision]);
  service.changeHeldDrafts(work.work_id, { drop: "two" });
  assert.ok(!("held_drafts" in service.changeHeldDrafts(work.work_id, { drop: "one" })));
  for (const change of [{}, { keep: { id: "one" } }, { keep: { text } }]) assert.throws(() => service.changeHeldDrafts(work.work_id, change), { code: "assistant.invalid" });
});

// W2-18-A4-VIEW-01: the view is the contract's fields taken by name; nothing else a stored body holds reaches it.
test("W2-18-A4-VIEW-01 a work's view holds exactly the AssistantWork fields, whatever its stored body carries", t => {
  const { store, service, storeBody } = fixture(t);
  const project_ref = { project_id: "p1", storage_key: "p1" };
  const plain = store.create({ actor_id: "web-user", title: "整理周报", scope: "p1", origin: null, project_ref });
  storeBody(plain.work_id, { handed_back_run: "run-1", hand_back_held: true, some_later_key: { kept: "no" }, taskboard_id: "graph-plain",
    pending_handover: true, question_drafts: { q1: { a: 1 } }, thread_round: { provider_id: "x" } });
  const view = service.saveDraft(plain.work_id, "草稿");
  assert.deepEqual(Object.keys(view).sort(), REQUIRED, "no stored key outside the contract, and no absent optional field written as undefined");
  assert.equal(view.draft, "草稿");
  assert.equal(view.draft_revision, 2, "the first saved draft advances its own generation from 1 to 2");
  assert.equal(view.state, "idle");

  // Every optional field the contract names comes through when the work has it, a delegated part's asker read from its graph.
  const parent = store.create({ actor_id: "web-user", title: "季度计划", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  storeBody(parent.work_id, { taskboard_id: "graph-parent" });
  const part = store.create({ actor_id: "web-user", title: "查数据", scope: personalPartition.project_id, project_ref: personalPartition, origin: null,
    delegated_by: { taskboard_id: "graph-parent", node_id: "p-1", title: "季度计划", acceptance: "列出三项" } });
  const reply_target = { provider_id: "pages", subject_kind: "page", subject_id: "s1", thread_id: "t1", title: "讨论" };
  const character = { ref: { kind: "personal", character_id: "c1" }, character_id: "c1", title: "分析师" };
  // Its `delegated_by` also carries a key the current shape does not have: the asker is still the one its graph names.
  storeBody(part.work_id, { reply_target, scope_title: "个人", character, handed_back_run: "run-2",
    delegated_by: { ...store.get("web-user", part.work_id).delegated_by, work_id: "work-elsewhere", owed: 1 } });
  const full = service.saveDraft(part.work_id, "");
  assert.deepEqual(Object.keys(full).sort(), [...REQUIRED, "character", "delegated_by", "reply_target", "scope_title"].sort());
  assert.deepEqual(full.delegated_by, { work_id: parent.work_id, title: "季度计划", acceptance: "列出三项" }, "which work asked, never the graph's own ids");
  assert.deepEqual([full.reply_target, full.scope_title, full.character], [reply_target, "个人", character]);

  // B36F-02: a retired selection projects only the recovery marker.
  storeBody(part.work_id, { character: { artifact_id: "a1", version: 2, title: "分析师" } });
  const needsChoice = service.saveDraft(part.work_id, "");
  assert.deepEqual(Object.keys(needsChoice).sort(), [...REQUIRED, "character_selection_required", "delegated_by", "reply_target", "scope_title"].sort());
  assert.equal(needsChoice.character_selection_required, true);
});

// Decision 91: nothing the person did is dropped from a work. Its rounds are read a page at a time, and every half-written answer stays.
test("decision 91 a work's own rounds are paged, never dropped, and every half-written answer is kept", async t => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  t.after(() => db.close());
  const host = { adapter: () => ({
    async readSession(session: AgentSessionRef): Promise<AgentSessionView> {
      return { session, owner: { project_id: personalPartition.project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id: "web-user" },
        title: "很长的一项工作", runs: [], latest_run: null };
    },
    async read() { throw new Error("Expired run details"); },
  }), reviews: { list: () => [] } };
  const service = new AssistantService(store, { personalSpace, host: async () => host as never, authority: async () => { throw new Error("no authority in this test"); } }, "web-user");
  const work = store.create({ actor_id: "web-user", title: "很长的一项工作", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  store.update("web-user", work.work_id, null, { session_id: "session-1" }, false);
  const ids = Array.from({ length: 65 }, (_, index) => `run-${index}`);
  ids.forEach((run_id, index) => store.addRound(work.work_id, { run_id, text: `第 ${index} 轮 🟢`, materials: [], context: null, started_at: new Date(Date.UTC(2026, 11, 9, 0, index)).toISOString() }));

  const latest = await service.reads.assistantPart(store.get("web-user", work.work_id));
  const pages = [latest.rounds.map(round => round.run_id)];
  let before = latest.earlier_rounds;
  while (before) {
    const page = await service.rounds(work.work_id, before);
    pages.unshift(page.rounds.map(round => round.run_id));
    before = page.earlier_rounds;
  }
  assert.deepEqual(pages.flat(), ids, "every round, once, in order");
  assert.ok(pages.length > 1, "a long work is paged");
  await assert.rejects(service.rounds(work.work_id, "run-elsewhere"), (error: unknown) => (error as { code?: string }).code === "assistant.not_found");

  const drafts = createQuestionDrafts(store, "web-user");
  const chat = store.update("web-user", work.work_id, null, { draft: "先保留这条消息 🟢" }, false);
  const checkChat = () => {
    const current = store.get("web-user", work.work_id);
    assert.equal(current.draft, chat.draft);
    assert.equal(current.draft_revision, chat.draft_revision);
  };
  const asked = Array.from({ length: 7 }, (_, index) => [`pending-${index}`, { answer: `第 ${index} 个回答 🟢\n${"细节".repeat(100)}` }] as const);
  for (const [pendingId, values] of asked) drafts.save(work.work_id, pendingId, values);
  assert.throws(() => drafts.save(work.work_id, "pending-0", []), { code: "assistant.invalid" });
  assert.throws(() => drafts.save(work.work_id, "", { answer: "changed" }), { code: "assistant.invalid" });
  assert.deepEqual(drafts.read(work.work_id), Object.fromEntries(asked), "all of them, as written");
  checkChat();
  drafts.drop(work.work_id, "pending-0");
  assert.deepEqual(drafts.read(work.work_id), Object.fromEntries(asked.slice(1)));
  checkChat();
});

test("conversation search returns only this person's readable work IDs, rechecking access on each page", async t => {
  let denied: string | undefined;
  const home = await openTestHome(t, { host: { overviewProjectAccess: (_, id) => id !== denied } });
  const here = await home.createProject("Visible"), there = await home.createProject("Revocable");
  const store = home.host.assistantStore!();
  const create = (project: typeof here, actor_id: string = LOCAL_PERSON_ACTOR_ID, title = "June Notes") =>
    store.create({ title, actor_id, scope: project.project_id, project_ref: project.reference, origin: null }).work_id;
  const mine = Array.from({ length: 15 }, () => create(here));
  create(here, "other");
  const archived = create(here), privateDraft = create(here, LOCAL_PERSON_ACTOR_ID, "Draft");
  store.update(LOCAL_PERSON_ACTOR_ID, archived, null, { archived: true });
  store.update(LOCAL_PERSON_ACTOR_ID, privateDraft, null, { draft: "June Notes" });
  const revocable = create(there);
  const search = async (archived = false) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: string[]; next_cursor: string | null } = await home.web.post("/api/assistant/works/search",
        { query: "june", archived, cursor });
      ids.push(...page.items); cursor = page.next_cursor;
    } while (cursor);
    return ids.sort();
  };
  assert.deepEqual(await search(), [...mine, revocable].sort());
  denied = there.project_id;
  assert.deepEqual(await search(), mine.sort());
  assert.deepEqual(await search(true), [archived]);
});

test("works and their related objects can be followed past the first page, within the requesting person's scope", async t => {
  const { store, service } = fixture(t);
  const create = (title: string, actor_id = "web-user") => store.create({ actor_id, title, scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const works = Array.from({ length: 8 }, (_, i) => create(String(i)));
  create("private", "other");
  const read = store.workPage("web-user", { page_size: 3 });
  assert.ok(read.next_cursor);
  assert.throws(() => store.workPage("other", { cursor: read.next_cursor }), { code: "actions.input_invalid" });
  const found = read.items.map(row => row.work_id);
  store.update("web-user", found.at(-1)!, null, { archived: true });
  assert.throws(() => store.workPage("web-user", { archived: true, cursor: read.next_cursor }), { code: "actions.input_invalid" });
  assert.deepEqual(store.workPage("web-user", { archived: true }).items.map(work => work.work_id), [found.at(-1)]);
  assert.equal(store.workPage("other", { archived: true }).items.length, 0);
  assert.ok(!store.workPage("web-user", {}).items.some(work => work.work_id === found.at(-1)));
  let after: string | null = read.next_cursor;
  while (after) {
    const page = store.workPage("web-user", { cursor: after, page_size: 2 });
    found.push(...page.items.map(row => row.work_id));
    after = page.next_cursor;
  }
  assert.deepEqual(found.sort(), works.map(work => work.work_id).sort());

  const work = works[0]!;
  const ids = Array.from({ length: 67 }, (_, i) => "item-" + i);
  for (const id of ids) store.relations.link({ work_id: work.work_id, project_id: work.scope.project_id }, "material", { kind: "note", id, revision: "1" }, "picked");
  let page = await service.objects(work.work_id, { page_size: 4 });
  const seen = [...page.items.map(row => row.subject.id)];
  assert.ok(page.next_cursor);
  await assert.rejects(service.objects(works[1]!.work_id, { cursor: page.next_cursor }), { code: "actions.input_invalid" });
  while (page.next_cursor) {
    page = await service.objects(work.work_id, { cursor: page.next_cursor });
    seen.push(...page.items.map(row => row.subject.id));
  }
  assert.deepEqual(seen.sort(), [...ids].sort());
});

test("C1-1 in-memory fallback permissions fail closed when permissions are omitted", async t => {
  // 1. The fallback in-memory permission service itself fails closed (`enabled: () => false`, never fail-open).
  // Under the old `enabled: () => true`, a same-scope plugin read would pass Step 2 and be allowed via `scope_default`.
  const fallback = createFailClosedMemoryPermissions();
  t.after(() => fallback.close());
  const pluginReadDecision = await fallback.service.check({
    subject: { kind: "plugin", pluginUuid: "plugin-a" },
    scope: { kind: "partition", partitionId: "project-1" },
    capability: "notes:read",
    effect: "read",
    caller: { principal: { kind: "plugin", plugin_uuid: "plugin-a" }, project_id: "project-1" },
  });
  assert.deepEqual(pluginReadDecision, { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });

  const pluginWriteDecision = await fallback.service.check({
    subject: { kind: "plugin", pluginUuid: "plugin-a" },
    scope: { kind: "partition", partitionId: "project-1" },
    capability: "notes:write",
    effect: "local_write",
    caller: { principal: { kind: "plugin", plugin_uuid: "plugin-a" }, project_id: "project-1" },
  });
  assert.deepEqual(pluginWriteDecision, { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });

  const assistantDecision = await fallback.service.check({
    subject: { kind: "assistant" },
    scope: { kind: "home" },
    capability: "local:files",
    effect: "local_write",
    caller: { principal: { kind: "assistant" }, project_id: null },
  });
  assert.deepEqual(assistantDecision, { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });

  // 2. An in-memory AssistantStore without explicit permissions stays functional for policy toggles/holds and closes cleanly.
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db);
  t.after(() => store.close());
  const hold = store.policies.hold("web-user", "demo.action");
  store.setActionEnabled("web-user", "demo.action", false);
  assert.equal(store.disabledActions("web-user").has("demo.action"), true);
  assert.throws(() => hold(), { code: "assistant.action_revoked" });
  store.setConfirmAlways("web-user", "demo.confirm", true);
  assert.equal(store.confirmAlways("web-user").has("demo.confirm"), true);
});

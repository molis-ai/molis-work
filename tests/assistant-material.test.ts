import { noticeText } from "./fixtures/assistant-saved-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { defineWorkEventsAction, defineSubjectContextAction, subjectContext, type ActionCallContext, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalHost } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { AssistantService } from "@molis-ai/molis-work-app-local-host";

/**
 * A project with Goals and a Feed: items the Feed shows carry the Goals they belong to, as owners report them. The
 * Assistant needs no model for this — relevance is a shared Goal, read from the owners.
 */
test("new material that shares a Goal with a live work raises one merged notice; unrelated, repeated, its own and old items raise nothing", async () => {
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  const project = { project_id: "project", storage_key: "memory:project" };
  const goals = new Map([["g-q4", "Q4 计划"], ["g-other", "别的目标"]]);
  const notes = new Map([["n1", ["g-q4"]]]);
  const feed: Array<WorkEvent & { goal_ids: string[] }> = [];
  const onGoals = (ids: readonly string[]) => ids.map(id => ({ kind: "goal", id }));
  const goalReader = defineSubjectContextAction("fixture.goal.read", 1, "goal", "目标", []);
  const noteReader = defineSubjectContextAction("fixture.note.read", 1, "note", "笔记", []);
  const itemReader = defineSubjectContextAction("fixture.item.read", 1, "feed_item", "Feed 条目", []);
  const events = defineWorkEventsAction("fixture.feed.events", 1, ["feed_item"], "Feed 首页事项", []);
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "be12dc48-72ad-4a8e-a0ad-13586feddc6c", kind: "plugin", title: "Feed" }, definitions: [goalReader, noteReader, itemReader, events], handlers: [
    { ...goalReader, handle: (_c, input) => { const id = (input as { subject_id: string }).subject_id; return subjectContext({ subject: { kind: "goal", id }, revision: "1", title: goals.get(id)!, content: "", attached_to: onGoals([id]) }); } },
    { ...noteReader, handle: (_c, input) => { const id = (input as { subject_id: string }).subject_id; return subjectContext({ subject: { kind: "note", id }, revision: "1", title: id, content: "", attached_to: onGoals(notes.get(id) ?? []) }); } },
    { ...itemReader, handle: (_c, input) => { const id = (input as { subject_id: string }).subject_id; const item = feed.find(row => row.subject.id === id)!; return subjectContext({ subject: { kind: "feed_item", id }, revision: "1", title: item.title, content: "", attached_to: onGoals(item.goal_ids) }); } },
    { ...events, handle: (_c, input) => { const window = input as { from: string; to: string };
      return { source: { surface: "feed", title: "Feed", icon: "rss" }, events: feed.filter(item => item.occurred_at >= window.from && item.occurred_at < window.to).map(({ goal_ids: _goals, ...event }) => event) }; } },
  ] });
  const person: ActionCallContext = { actor_id: "web-user", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  let clock = new Date("2026-09-29T09:00:00.000Z");
  const store = new AssistantStore(new DatabaseSync(":memory:"), () => clock);
  const service = new AssistantService(store, { pages: async () => ["home"], host: async () => { throw new Error("no rounds here"); }, authority: async () => { throw new Error("no rounds here"); },
    scopeActions: async () => ({ discover: async () => local.actionClient(project).discover(person), invoke: (action, input) => local.actionClient(project).invoke(person, action, input) }) }, "web-user", () => clock);
  const item = (id: string, title: string, at: string, goalIds: string[]): WorkEvent & { goal_ids: string[] } => ({ event_id: `feed:${id}`, subject: { kind: "feed_item", id }, occurred_at: at,
    placement: "occurred", category: "personal", title, summary: "", content: "", facts: [], needs_attention: false, open: null, goal_ids: goalIds });
  try {
    // A live work about note n1, which belongs to the Q4 goal.
    const work = store.create({ actor_id: "web-user", title: "整理 Q4 计划", scope: { kind: "project", project_id: "project" }, origin: null, project_ref: project });
    store.relations.link({ work_id: work.work_id, project_id: "project" }, "material", { kind: "note", id: "n1", revision: "1" }, "测试");
    // What was already there when the Assistant first looks is not news.
    feed.push(item("old", "早就在的 Q4 旧文", "2026-09-29T08:30:00.000Z", ["g-q4"]));
    assert.equal(await service.notices.scanNewMaterial(), 0, "the first look only learns what is there");

    clock = new Date("2026-09-29T09:05:00.000Z");
    feed.push(item("a", "竞品发布了 Q4 路线图", "2026-09-29T09:01:00.000Z", ["g-q4"]), item("b", "午餐菜单", "2026-09-29T09:02:00.000Z", []),
      item("c", "另一个项目的周报", "2026-09-29T09:03:00.000Z", ["g-other"]));
    assert.equal(await service.notices.scanNewMaterial(), 1, "only the item that shares the work's Goal");
    // Each look leaves a record of how far it got in each project, for diagnostics; looks never overlap.
    const record = JSON.parse(store.setting("web-user", "material_scan") ?? "{}");
    assert.equal(record.raised, 1);
    assert.ok(record.finished_at && record.projects[0].sources >= 1 && record.projects[0].goals >= 1 && record.projects[0].events >= 1, JSON.stringify(record));
    const overlapping = [service.notices.scanNewMaterial(), service.notices.scanNewMaterial()];
    assert.equal((await Promise.all(overlapping))[1], 0, "a look already running is not joined by another");
    const [notice] = service.notices.notices(null);
    assert.equal(notice!.kind, "material");
    assert.match(noticeText(notice!), /Feed 有新内容「竞品发布了 Q4 路线图」，和这项工作关注的「Q4 计划」有关/);

    // Looked at again: the same items raise nothing; a second relevant one merges into the same notice.
    clock = new Date("2026-09-29T09:10:00.000Z");
    assert.equal(await service.notices.scanNewMaterial(), 0, "already seen");
    // Dated before the last look but turning up only now (its source is slow): still new.
    feed.push(item("d", "Q4 预算调整", "2026-09-29T09:06:00.000Z", ["g-q4"]));
    clock = new Date("2026-09-29T09:15:00.000Z");
    assert.equal(await service.notices.scanNewMaterial(), 1);
    const merged = service.notices.notices(null);
    assert.equal(merged.length, 1, "one notice per work");
    assert.equal(merged[0]!.additional_count, 1);
    assert.match(noticeText(merged[0]!), /Q4 预算调整.*另有 1 条/);
    assert.match(noticeText(merged[0]!, "en"), /There is 1 more item\./u);

    // What the Assistant produced itself is not news to it.
    store.relations.link({ work_id: work.work_id, project_id: "project" }, "result", { kind: "feed_item", id: "e", revision: "1" }, "助理产出");
    feed.push(item("e", "助理自己写的 Q4 摘要", "2026-09-29T09:16:00.000Z", ["g-q4"]));
    clock = new Date("2026-09-29T09:20:00.000Z");
    assert.equal(await service.notices.scanNewMaterial(), 0, "its own result raises nothing");

    // Settling the merged notice settles all of that work's; a rule can keep new material quiet.
    assert.equal(service.notices.settleNotices({ notice_id: merged[0]!.notice_id }, "seen"), 2);
    assert.deepEqual(service.notices.notices(null), []);
    service.followUps.saveRule({ kind: "quiet", surfaces: ["pages"], except: [], label: "写文档时不要提醒" });
    feed.push(item("f", "Q4 客户反馈", "2026-09-29T09:21:00.000Z", ["g-q4"]));
    clock = new Date("2026-09-29T09:25:00.000Z");
    await service.notices.scanNewMaterial();
    assert.equal(service.notices.notices("pages")[0]!.held?.reason, "写文档时不要提醒");

    // A work idle for more than a week is not watched; the Host being away for long does not replay the backlog.
    clock = new Date("2026-10-07T09:30:00.000Z");
    feed.push(item("g", "Q4 迟到的消息", "2026-10-07T09:29:00.000Z", ["g-q4"]));
    assert.equal(await service.notices.scanNewMaterial(), 0);

    // PWA-36: widening the actual scan finds earlier evidence, while shortening it leaves the work and its history intact.
    store.setSetting("web-user", "lookback", JSON.stringify({ count: 2, unit: "weeks" }));
    feed.push(item("early", "上周的 Q4 结论", "2026-09-26T08:30:00.000Z", ["g-q4"]));
    assert.equal(await service.notices.scanNewMaterial(), 2, "both the earlier evidence and the recent item for the older work are found");
    store.setSetting("web-user", "lookback", JSON.stringify({ count: 2, unit: "hours" }));
    feed.push(item("outside", "昨天的记录", "2026-10-06T07:30:00.000Z", ["g-q4"]));
    assert.equal(await service.notices.scanNewMaterial(), 0);
    assert.equal(store.get("web-user", work.work_id).archived, false);
  } finally { await local.close(); }
});

test("F-host-subsystems-07 ambiguous subject readers across multiple plugins are treated as unavailable rather than missing", async () => {
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  const project = { project_id: "project-ambiguous", storage_key: "memory:project-ambiguous" };
  let readerCalls = 0;
  const noteReaderA = defineSubjectContextAction("fixture.notes_a.read", 1, "note", "笔记 A", []);
  const noteReaderB = defineSubjectContextAction("fixture.notes_b.read", 1, "note", "笔记 B", []);
  local.actionRegistry(project).registerProvider({
    provider: { provider_id: "daf89e6f-7119-4b0c-84e2-6ccae64852e5", kind: "plugin", title: "Notes A" },
    definitions: [noteReaderA],
    handlers: [{
      ...noteReaderA,
      handle: () => {
        readerCalls += 1;
        throw Object.assign(new Error("not found in plugin A"), { code: "notes_a.not_found" });
      },
    }],
  });
  local.actionRegistry(project).registerProvider({
    provider: { provider_id: "a646f043-3206-4169-9db1-0bc6816cba31", kind: "plugin", title: "Notes B" },
    definitions: [noteReaderB],
    handlers: [{
      ...noteReaderB,
      handle: (_c, input) => {
        readerCalls += 1;
        return subjectContext({ subject: { kind: "note", id: (input as { subject_id: string }).subject_id }, revision: "1", title: "B Note", content: "body" });
      },
    }],
  });
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, {
    pages: async () => ["home"],
    host: async () => { throw new Error("no rounds here"); },
    authority: async () => { throw new Error("no rounds here"); },
    scopeActions: async () => ({
      discover: async () => local.actionClient(project).discover(person),
      invoke: (action, input) => local.actionClient(project).invoke(person, action, input),
    }),
  }, "web-user");
  try {
    const work = store.create({ actor_id: "web-user", title: "多插件同名对象", scope: { kind: "project", project_id: project.project_id }, origin: null, project_ref: project });
    store.relations.link({ work_id: work.work_id, project_id: project.project_id }, "material", { kind: "note", id: "n1", revision: "1" }, "测试");
    const objects = await service.reads.workObjects(work);
    assert.equal(objects.length, 1);
    assert.equal(objects[0]!.state, "unavailable", "ambiguous readers must not pick the wrong plugin and report missing");
    assert.equal(await service.notices.scanNewMaterial(), 0);
    store.addCard({
      card_id: "card-ambiguous-1",
      work_id: work.work_id,
      run_id: null,
      revision: 1,
      title: "Update note",
      summary: "Update note",
      provider: "Notes B",
      capability_title: "Update",
      effect: "local_write",
      reference: { capability_id: "fixture.notes_b.update", version: 1, provider_id: "a646f043-3206-4169-9db1-0bc6816cba31" },
      input: {},
      input_schema: { type: "object" },
      editable: [],
      missing: [],
      status: "ready",
      target: { kind: "note", id: "n1", revision: "1", title: "B Note" },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await service.offers.sweep(work);
    assert.equal(store.card(work.work_id, "card-ambiguous-1").status, "ready", "ambiguous reader must not falsely mark card target deleted/stale");
    assert.equal(readerCalls, 0, "ambiguous subject_kind must not invoke either competing reader");
  } finally {
    service.continuations.close();
    await local.close();
  }
});

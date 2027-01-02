import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, actionFieldOptions, isIrreversible, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInvalidateTarget } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest, ownPartitionStores, readPresentationOverview } from "@molis-ai/molis-work-plugin-sdk";
import { presentationFormFields, presentationOverviewProblems, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { installTextForTest, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { TODO_DATABASE, TODO_ACTIONS as TODO_ALL_ACTIONS, TODO_PLUGIN_ID, TODO_ACTION_PERMISSIONS, createTodoActionHandlers, readQuickDates, resolveTodoDate, todoDateActions, todoDateExpression, todoActions as actions, todoDue, todoManifest, todoPresentationActions, todoSearchActions, type TodoListResult } from "@molis-ai/molis-work-plugin-todo";
import { openTodoStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";

import { simulatedPrincipal } from "./fixtures/principals.js";

// Work events use Todo's own pack. A language-specific test releases the default before installing another provider.
const todoPack = (locale: string) => JSON.parse(readFileSync(new URL(`../plugins/native/todo/locales/${locale}.json`, import.meta.url), "utf8"));
const installDefaultText = () => installTextForTest({ locale: "zh", packs: [todoPack("zh"), todoPack("en")], owners: [pluginTextOwner(todoManifest)] });
let removeDefaultText = installDefaultText();
after(() => removeDefaultText());
const TODAY = "2026-09-28";

/**
 * Todo in one partition (batch 108): its own library, its own instance. Callers name that partition as their project; the person's page and
 * an Agent are the two audiences.
 */
function partition(t: { after(fn: () => void): void }, home: string, project_id: string, now: () => Date) {
  const store = openTodoStore(home, now, project_id);
  const service = new ActionService();
  const notices: PluginInvalidateTarget[] = [];
  service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownPartitionStores(run => run(store)), today: () => TODAY, now,
      ui: { invalidate: target => notices.push(target ?? {}) } }) });
  t.after(() => store.close());
  const as = (audience: ActionCallContext["audience"]) =>
    bindActionClient(service, () => ({ actor_id: audience === "user" ? "web-user" : "assistant", project_id, audience, principal: simulatedPrincipal(audience), permissions: TODO_ACTION_PERMISSIONS }));
  return { store, service, notices, me: as("user"), agent: as("agent") };
}

/** The personal space and project A of one Home. */
function fixture(t: { after(fn: () => void): void }, now = () => new Date("2026-09-28T10:30:00+08:00")) {
  const home = mkdtempSync(join(tmpdir(), "todo-actions-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const personal = partition(t, home, PERSONAL_SPACE_PROJECT_ID, now), a = partition(t, home, "project-a", now);
  return { home, notices: personal.notices, store: personal.store, service: personal.service, me: personal.me, agent: personal.agent, storeA: a.store, inA: a.me, agentA: a.agent };
}

const titles = (result: TodoListResult) => result.items.map(item => item.title).sort();

test("Todo compares the last update with local midnight fourteen days before TODAY", async t => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  let now = new Date("2026-09-14T06:59:59.999Z");
  const f = fixture(t, () => now);
  const earlier = await f.me.invoke(actions.create, { title: "Before local midnight" });
  now = new Date("2026-09-14T07:00:00.000Z");
  const boundary = await f.me.invoke(actions.create, { title: "At local midnight" });
  const list = await f.me.invoke(actions.list, { view: "all" });
  assert.deepEqual(list.items.filter(row => row.flags.includes("stale")).map(row => row.id), [earlier.item.id]);
  assert.deepEqual((await f.me.invoke(actions.get, { id: boundary.item.id })).flags, []);
});

test("manifest parses, every action runs in its partition and none is irreversible", () => {
  const manifest = parsePluginManifest(JSON.parse(JSON.stringify(todoManifest)));
  assert.equal(manifest.plugin_uuid, "e09bb1cc-e709-492a-a1f8-b27ed89514c8");
  assert.equal(manifest.databases?.partition?.schema, TODO_DATABASE.schema);
  assert.deepEqual(manifest.overview_projection, { kinds: ["task"], refresh: { revalidate_on_visible: true } });
  // Taking part is declared on the actions (C3): the listing action carries the search policy, the work-events type tags the mainline source.
  assert.deepEqual(manifest.actions?.find(definition => definition.capability_id === actions.searchEntries.capability_id)?.action.search_source?.refresh, { revalidate_on_visible: true });
  assert.deepEqual(manifest.mainline, { refresh: { interval_ms: 60_000, revalidate_on_visible: true } });
  // The open todo lists the Assistant's related works, so the view also rereads when the Host says one of them changed.
  assert.deepEqual(manifest.ui.views?.find(view => view.view_id === "todo")?.refresh, { revalidate_on_visible: true, triggers: [HOST_ASSISTANT_WORK_CHANGED_EVENT] });
  assert.deepEqual(manifest.events?.subscribes, [{ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }]);
  assert.deepEqual(actions.remove.action.invalidates, ["self", "search"]);
  for (const definition of todoManifest.actions!) assert.equal(definition.action.scope, "project", definition.capability_id);
  const irreversible = todoManifest.actions!.filter(definition => isIrreversible(definition.action.effect)).map(definition => definition.capability_id);
  assert.deepEqual(irreversible, []);
  assert.deepEqual(actions.create.action.result_subject, { id: "item.id", revision: "item.revision", state: "item.status", made: { unless: "replayed" } });
});

test("113-B2 Todo publishes only committed changes, with their subjects and affected projections", async t => {
  const f = fixture(t);
  const remind_at = "2026-09-28T01:00:00.000Z";
  const create = { title: "回信", request_id: "follow-up", remind_at };
  const { item } = await f.me.invoke(actions.create, create);
  const subject = { kind: "todo_item", id: item.id };
  // One notice for the pages; what became of each item goes beside it, for whoever waits for one (`services.due.watch`).
  let became: unknown[] = [];
  const take = () => {
    const all = f.notices.splice(0);
    became = all.filter(({ topics }) => !topics!.length).map(({ subjects, objects }) => [objects ?? "changed", subjects!.map(({ id }) => id)]);
    return all.filter(({ topics }) => topics!.length).map(({ topics, subjects }) => ({ topics: [...topics!].sort(), subjects }));
  };
  assert.deepEqual(take(), [{ topics: ["home", "mainline", "overview", "search", "self"], subjects: [subject] }]);

  await f.me.invoke(actions.create, create);
  await f.me.invoke(actions.status, { id: item.id, status: "open" });
  assert.deepEqual(take(), []);
  await f.me.invoke(actions.acknowledgeReminder, { id: item.id, remind_at });
  assert.deepEqual(take(), [{ topics: ["mainline", "overview", "self"], subjects: [subject] }]);
  assert.deepEqual(became, [], "seeing a reminder does not change the item");
  await f.me.invoke(actions.acknowledgeReminder, { id: item.id, remind_at });
  assert.deepEqual(take(), []);

  const other = (await f.me.invoke(actions.create, { title: "等回复" })).item;
  const otherSubject = { kind: "todo_item", id: other.id };
  assert.deepEqual(take(), [{ topics: ["home", "overview", "search", "self"], subjects: [otherSubject] }]);
  await assert.rejects(f.me.invoke(actions.batch, { ids: [item.id, "missing"], change: { status: "done" } }), { code: "todo.not_found" });
  assert.equal((await f.me.invoke(actions.get, { id: item.id })).item.status, "open");
  assert.deepEqual(take(), []);
  await f.me.invoke(actions.link, { id: item.id, add: { kind: "todo", subject: otherSubject, title: other.title, relation: "related", open: null, outcome: null } });
  assert.deepEqual(take(), [{ topics: ["home", "overview", "search", "self"], subjects: [subject, otherSubject] }]);
  assert.deepEqual(became, [["changed", [item.id]]], "the one linked to is shown anew and did not change");
  await f.me.invoke(actions.batch, { ids: [item.id, other.id], change: { status: "done" } });
  assert.deepEqual(take(), [{ topics: ["home", "overview", "search", "self"], subjects: [subject, otherSubject] }]);
  await f.inA.invoke(actions.create, { title: "另一个分区" });
  assert.deepEqual(take(), []);
  const dated = (await f.me.invoke(actions.create, { title: "撤掉日期项", planned_date: TODAY })).item;
  take();
  await f.me.invoke(actions.remove, { id: dated.id });
  assert.deepEqual(take(), [{ topics: ["home", "mainline", "overview"], subjects: [{ kind: "todo_item", id: dated.id }] }]);
  assert.deepEqual(became, [["gone", [dated.id]]]);
  await f.me.invoke(actions.remove, { id: other.id });
  assert.deepEqual(take(), [], "for a closed item the delete action's declared self and search topics suffice");
});

test("113-B2 Todo pages keep their successors when the last item read has gone", async t => {
  const f = fixture(t);
  const a = (await f.me.invoke(actions.create, { title: "回信 A", due_date: "2026-09-26" })).item;
  const b = (await f.me.invoke(actions.create, { title: "回信 B", due_date: TODAY })).item;
  const c = (await f.me.invoke(actions.create, { title: "回信 C", status: "done" })).item;
  await f.me.invoke(actions.create, { title: "取快递" });
  const query = { view: "search" as const, query: "回信", page_size: 1 };
  const first = await f.me.invoke(actions.list, query);
  assert.deepEqual(first.items.map(item => item.id), [a.id]);
  assert.deepEqual([first.total, first.counts.all, first.counts.closed], [3, 2, 1]);
  assert.ok(first.next_cursor);
  await f.me.invoke(actions.remove, { id: a.id });
  const rest = await f.me.invoke(actions.list, { ...query, page_size: 2, cursor: first.next_cursor });
  assert.deepEqual(rest.items.map(item => item.id), [b.id, c.id]);
  assert.equal(rest.next_cursor, null);
});

test("113-B2 Todo change history continues past the old cut and keeps its order across a newer edit", async t => {
  const f = fixture(t);
  const created = await f.me.invoke(actions.create, { title: "校对" });
  const expected = [created.change_id];
  for (let i = 1; i <= 104; i++) expected.unshift((await f.me.invoke(actions.update, { id: created.item.id, notes: String(i) })).change_id!);
  const first = (await f.me.invoke(actions.get, { id: created.item.id, page_size: 100 })).history;
  assert.deepEqual(first.items.map(change => change.change_id), expected.slice(0, 100));
  assert.ok(first.next_cursor);
  await f.me.invoke(actions.update, { id: created.item.id, notes: "最新一版" });
  const rest = (await f.me.invoke(actions.get, { id: created.item.id, cursor: first.next_cursor })).history;
  assert.deepEqual(rest.items.map(change => change.change_id), expected.slice(100));
  assert.equal(rest.next_cursor, null);
});

test("each partition keeps its own todos: a list holds only its own, another partition's id is not found here, and a call outside a partition is refused", async t => {
  const f = fixture(t);
  await f.me.invoke(actions.create, { title: "个人的事", planned_date: TODAY });
  const inA = (await f.inA.invoke(actions.create, { title: "A 项目的事", planned_date: TODAY })).item;
  assert.equal("placement" in inA, false);
  assert.equal("project_id" in inA, false);
  assert.deepEqual(titles(await f.me.invoke(actions.list, {})), ["个人的事"]);
  assert.deepEqual(titles(await f.agent.invoke(actions.list, {})), ["个人的事"]);
  assert.deepEqual(titles(await f.inA.invoke(actions.list, {})), ["A 项目的事"]);
  await assert.rejects(f.me.invoke(actions.get, { id: inA.id }), { code: "todo.not_found" });
  await assert.rejects(f.agent.invoke(actions.update, { id: inA.id, read_revision: inA.revision, title: "越界修改" }), { code: "todo.not_found" });
  const outside = bindActionClient(f.service, () => ({ actor_id: "web-user", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: TODO_ACTION_PERMISSIONS }));
  await assert.rejects(outside.invoke(actions.list, {}), { code: "actions.project_required" });
});

test("fields land on the todo as it is now; the person's edits are recorded and the Assistant cannot set importance", async t => {
  const f = fixture(t);
  const created = await f.agent.invoke(actions.create, { title: "发送新版方案", due_date: "2026-10-02" });
  assert.deepEqual(created.item.sources[0]!.label_ref, { owner: todoManifest.plugin_uuid, key: "todo.source.assistant" });
  assert.deepEqual(created.item.edited_fields, []);
  // An Agent's save names no version it must match (D-29): Todo merges what changed since instead of refusing (roadmap item 75).
  const byAgent = await f.agent.invoke(actions.update, { id: created.item.id, notes: "预算等小李确认" });
  assert.deepEqual(byAgent.item.edited_fields, []);
  // Other fields land on the todo as it is now, whatever revision was read.
  const byMe = await f.me.invoke(actions.update, { id: created.item.id, read_revision: 1, due_date: "2026-10-05", important: true });
  assert.deepEqual([...byMe.item.edited_fields].sort(), ["due_date", "important"]);
  assert.equal(byMe.item.notes, "预算等小李确认");
  await assert.rejects(f.agent.invoke(actions.update, { id: created.item.id, read_revision: byMe.item.revision, important: false }),
    { code: "todo.forbidden", text_key: "todo.error.importance-user-only" });
  const unchanged = await f.me.invoke(actions.update, { id: created.item.id, due_date: "2026-10-05" });
  assert.equal(unchanged.change_id, null);
  assert.equal(unchanged.item.revision, 3);
  // A day that does not exist and a reminder without its time zone fail the declared formats before Todo sees them.
  await assert.rejects(f.me.invoke(actions.update, { id: created.item.id, due_date: "2026-02-30" }), { code: "actions.input_invalid" });
  await assert.rejects(f.me.invoke(actions.update, { id: created.item.id, due_date: null, due_time: "10:00" }),
    { code: "todo.invalid", text_key: "todo.error.due-date-required" });
  await assert.rejects(f.me.invoke(actions.update, { id: created.item.id, remind_at: "2026-10-01T09:00:00" }), { code: "actions.input_invalid" });
  const history = await f.me.invoke(actions.get, { id: created.item.id });
  assert.deepEqual(history.history.items.map(change => [change.kind, change.actor]), [["update", "user"], ["update", "assistant"], ["create", "assistant"]]);
});

// Roadmap item 75 (保存合并): was "a title or notes rewrite from an older read is refused" (todo.conflict).
test("保存合并: a title or notes written from an older read merges by line with what changed since, and both versions of the same part are kept and marked", async t => {
  const f = fixture(t);
  const { item } = await f.me.invoke(actions.create, { title: "发送新版方案", notes: "第一行\n第二行" });
  const read = { read_revision: item.revision, read_title: item.title, read_notes: item.notes };
  await f.agent.invoke(actions.update, { id: item.id, notes: "第一行\n第二行\n预算等小李确认" });
  // A different line changed on each side: both land, nothing is marked.
  const apart = await f.me.invoke(actions.update, { id: item.id, ...read, title: "发送新版方案给小李", notes: "第一行（改）\n第二行" });
  assert.equal(apart.item.title, "发送新版方案给小李");
  assert.equal(apart.item.notes, "第一行（改）\n第二行\n预算等小李确认");
  assert.deepEqual(apart.item.notes_marks, []);
  assert.equal(apart.item.other_title, null);
  // The same line changed differently: mine stays, theirs follows it and is marked; the other title is kept beside mine.
  const again = { read_revision: apart.item.revision, read_title: apart.item.title, read_notes: apart.item.notes };
  await f.agent.invoke(actions.update, { id: item.id, title: "发送方案终版", notes: "第一行（改）\n第二行（助理）\n预算等小李确认" });
  const both = await f.me.invoke(actions.update, { id: item.id, ...again, title: "发送方案给小李", notes: "第一行（改）\n第二行（我）\n预算等小李确认" });
  assert.equal(both.item.title, "发送方案给小李");
  assert.equal(both.item.other_title, "发送方案终版");
  assert.equal(both.item.notes, "第一行（改）\n第二行（我）\n第二行（助理）\n预算等小李确认");
  assert.deepEqual(both.item.notes_marks, [{ start: 2, text: "第二行（助理）\n" }]);
  assert.deepEqual([...both.item.edited_fields].sort(), ["notes", "title"]);
  // Editing the marked line away drops its mark; saving the title again from what is now there clears the other title.
  const settled = await f.me.invoke(actions.update, { id: item.id, read_revision: both.item.revision, read_notes: both.item.notes,
    notes: "第一行（改）\n第二行（我）\n预算等小李确认" });
  assert.deepEqual(settled.item.notes_marks, []);
  assert.equal(settled.item.other_title, "发送方案终版");
  const retitled = await f.me.invoke(actions.update, { id: item.id, read_revision: settled.item.revision, read_title: settled.item.title, title: "发送方案给小李（定）" });
  assert.equal(retitled.item.other_title, null);
  // Without read_revision the text is a whole replacement, as given.
  const whole = await f.agent.invoke(actions.update, { id: item.id, notes: "只剩这一行" });
  assert.equal(whole.item.notes, "只剩这一行");
});

test("D-29 an Agent may change a todo without the revision it read; a revision it does give is merged over, not refused", async t => {
  const f = fixture(t);
  const { item } = await f.agent.invoke(actions.create, { title: "约设计评审" });
  // The platform no longer requires a read version of anyone (D-29), and Todo no longer refuses an older one (roadmap item 75).
  const unread = await f.agent.invoke(actions.update, { id: item.id, notes: "没带版本也能改" });
  assert.equal(unread.item.notes, "没带版本也能改");
  // Status and batch land on the todo as it is (decision 70).
  const moved = await f.agent.invoke(actions.status, { id: item.id, status: "doing" });
  const batched = await f.agent.invoke(actions.batch, { ids: [item.id], change: { status: "open" } });
  assert.equal(batched.changed_count, 1);
  // A save from the revision read before those writes lands, merged over the notes written since.
  const stale = await f.agent.invoke(actions.update, { id: item.id, read_revision: item.revision, read_notes: item.notes, notes: "按旧版本改" });
  assert.equal(stale.item.revision, moved.item.revision + 2);
  assert.equal(stale.item.notes, "按旧版本改\n没带版本也能改");
  assert.deepEqual(stale.item.notes_marks, [{ start: 1, text: "没带版本也能改" }]);
  const mine = await f.me.invoke(actions.update, { id: item.id, notes: "我自己改的" });
  assert.equal(mine.item.notes, "我自己改的");
});

test("status, completion and archiving; archiving needs a closed todo and reopening brings it back", async t => {
  const f = fixture(t);
  const { item } = await f.me.invoke(actions.create, { title: "交季度报告" });
  await assert.rejects(f.me.invoke(actions.archive, { id: item.id, archived: true }), { code: "todo.invalid" });
  const done = await f.me.invoke(actions.status, { id: item.id, status: "done" });
  assert.ok(done.item.completed_at);
  const archived = await f.me.invoke(actions.archive, { id: item.id, archived: true });
  assert.ok(archived.item.archived_at);
  assert.equal((await f.me.invoke(actions.list, { view: "closed" })).items.length, 0);
  assert.equal((await f.me.invoke(actions.list, { archived: true })).items.length, 1);
  const reopened = await f.me.invoke(actions.status, { id: item.id, status: "open" });
  assert.equal(reopened.item.archived_at, null);
  assert.equal(reopened.item.completed_at, null);
});

test("batches apply all or nothing and undo together; an undo never discards a later edit", async t => {
  const f = fixture(t);
  const a = (await f.me.invoke(actions.create, { title: "甲", planned_date: TODAY })).item;
  const b = (await f.me.invoke(actions.create, { title: "乙", due_date: TODAY })).item;
  const c = (await f.me.invoke(actions.create, { title: "丙" })).item;
  const shifted = await f.me.invoke(actions.batch, { ids: [a.id, b.id, c.id], change: { shift_days: 1 } });
  assert.deepEqual(shifted.items.map(item => [item.planned_date, item.due_date]), [["2026-09-29", null], [null, "2026-09-29"], [null, null]]);
  await f.me.invoke(actions.revert, { batch_id: shifted.batch_id! });
  const back = await f.me.invoke(actions.list, { view: "all" });
  assert.deepEqual(back.items.map(item => [item.title, item.planned_date, item.due_date]).sort(), [["丙", null, null], ["乙", null, TODAY], ["甲", TODAY, null]]);
  await assert.rejects(f.me.invoke(actions.revert, { batch_id: shifted.batch_id! }), { code: "todo.conflict" });

  await assert.rejects(f.me.invoke(actions.batch, { ids: [a.id, b.id], change: { archive: true } }), { code: "todo.invalid" });
  assert.equal((await f.me.invoke(actions.get, { id: a.id })).item.archived_at, null);

  const completed = await f.me.invoke(actions.batch, { ids: [a.id, b.id], change: { status: "done" } });
  await f.me.invoke(actions.update, { id: a.id, notes: "完成后又补了说明" });
  await assert.rejects(f.me.invoke(actions.revert, { batch_id: completed.batch_id! }),
    { code: "todo.conflict", text_key: "todo.error.undo-later-edits", text_args: { title: a.title } });
  assert.equal((await f.me.invoke(actions.get, { id: b.id })).item.status, "done", "a refused batch undo changes nothing");

  const status = await f.me.invoke(actions.status, { id: c.id, status: "done" });
  const undone = await f.me.invoke(actions.revert, { change_id: status.change_id! });
  assert.equal(undone.items[0]!.status, "open");
  assert.equal(undone.items[0]!.completed_at, null);

  // B2 T2: a batch holds as many todos as the person selected; nothing caps it at 200.
  const many: string[] = [];
  for (let i = 0; i < 201; i++) many.push((await f.me.invoke(actions.create, { title: "批量 " + i })).item.id);
  const all = await f.me.invoke(actions.batch, { ids: many, change: { status: "doing" } });
  assert.equal(all.changed_count, 201);
});

test("undoing a create removes it; request_id replays instead of creating twice; delete removes history", async t => {
  const f = fixture(t);
  const first = await f.me.invoke(actions.create, { title: "记一下", request_id: "req-1" });
  const again = await f.me.invoke(actions.create, { title: "记一下", request_id: "req-1" });
  assert.equal(again.item.id, first.item.id);
  assert.equal(again.replayed, true);
  const removed = await f.me.invoke(actions.revert, { change_id: first.change_id });
  assert.deepEqual(removed.removed_ids, [first.item.id]);
  await assert.rejects(f.me.invoke(actions.get, { id: first.item.id }), { code: "todo.not_found" });

  const other = await f.me.invoke(actions.create, { title: "要删掉的" });
  const gone = await f.me.invoke(actions.remove, { id: other.item.id });
  assert.deepEqual(gone, { deleted: true, id: other.item.id, removal_id: gone.removal_id, title: "要删掉的" });
  await assert.rejects(f.me.invoke(actions.revert, { change_id: other.change_id }), { code: "todo.not_found" });
});

test("a request id belongs to the caller and partition that chose it: another caller's identical id is another request, never a replay of someone else's todo", async t => {
  const f = fixture(t);
  const inA = await f.inA.invoke(actions.create, { title: "A 项目的事", request_id: "todo-req-1" });
  // The same id in another partition is another library's request.
  const home = await f.me.invoke(actions.create, { title: "个人空间里的另一件", request_id: "todo-req-1" });
  assert.deepEqual([home.replayed, home.item.title], [false, "个人空间里的另一件"]);
  // Another caller reusing the person's id here used to get the person's todo back as a replay.
  const mine = await f.me.invoke(actions.create, { title: "我的个人事", request_id: "todo-req-2" });
  const assistant = await f.agent.invoke(actions.create, { title: "助理另记的事", request_id: "todo-req-2" });
  assert.equal(assistant.replayed, false);
  assert.equal(assistant.item.title, "助理另记的事");
  assert.notEqual(assistant.item.id, mine.item.id);
  // Each caller's own retry still finds its own todo.
  const retried = [
    [await f.inA.invoke(actions.create, { title: "A 项目的事", request_id: "todo-req-1" }), inA],
    [await f.me.invoke(actions.create, { title: "个人空间里的另一件", request_id: "todo-req-1" }), home],
    [await f.me.invoke(actions.create, { title: "我的个人事", request_id: "todo-req-2" }), mine],
    [await f.agent.invoke(actions.create, { title: "助理另记的事", request_id: "todo-req-2" }), assistant],
  ] as const;
  for (const [retry, first] of retried) assert.deepEqual([retry.replayed, retry.item.id], [true, first.item.id], first.item.title);
});

test("a request row written before ids were kept per caller holds the raw id: it no longer matches (a retry makes a new todo) and nothing fails on it", async t => {
  const f = fixture(t);
  const before = (await f.me.invoke(actions.create, { title: "之前转过的收件" })).item;
  const rows = f.store.database();
  // How an Inbox conversion looks in a Home that kept the caller's id as it came.
  rows.run("INSERT INTO todo_requests (request_id, item_id, created_at) VALUES (?, ?, ?)", ["inbox:entry-1", before.id, "2026-09-01T00:00:00.000Z"]);
  const again = await f.me.invoke(actions.create, { title: "之前转过的收件", request_id: "inbox:entry-1" });
  assert.deepEqual([again.replayed, again.item.id === before.id], [false, false], "an old retry is a new request: it does not dedupe");
  const retry = await f.me.invoke(actions.create, { title: "之前转过的收件", request_id: "inbox:entry-1" });
  assert.deepEqual([retry.replayed, retry.item.id], [true, again.item.id], "and from then on it is kept under the caller's key");
  // The old row is still a plain row of its todo: deleting or undoing that todo takes it away, and the id is free again.
  assert.equal((rows.get("SELECT COUNT(*) AS n FROM todo_requests WHERE item_id = ?", [before.id]) as { n: number }).n, 1);
  await f.me.invoke(actions.remove, { id: before.id });
  assert.equal((rows.get("SELECT COUNT(*) AS n FROM todo_requests WHERE item_id = ?", [before.id]) as { n: number }).n, 0);
  assert.deepEqual((await f.me.invoke(actions.list, { view: "all" })).items.map(item => item.id), [again.item.id]);
});

test("links: todo relations read from both ends; unreachable todos cannot be linked; unlinking undoes", async t => {
  const f = fixture(t);
  const send = (await f.me.invoke(actions.create, { title: "发送新版方案", due_date: "2026-10-02" })).item;
  const wait = (await f.me.invoke(actions.create, { title: "等待小李确认预算", status: "waiting", waiting: { who: "小李", what: "确认预算", follow_up_on: null } })).item;
  assert.equal(wait.status, "waiting");
  const linked = await f.me.invoke(actions.link, { id: send.id, add: { kind: "todo", subject: { kind: "todo_item", id: wait.id }, title: wait.title, relation: "blocked_by" } as never });
  assert.equal(linked.item.links[0]!.relation, "blocked_by");
  const back = await f.me.invoke(actions.get, { id: wait.id });
  assert.deepEqual(back.backlinks, [{ item_id: send.id, title: send.title, relation: "blocked_by" }]);
  await assert.rejects(f.me.invoke(actions.link, { id: send.id, add: { kind: "todo", subject: { kind: "todo_item", id: wait.id }, title: "重复" } as never }), { code: "todo.invalid" });
  // A todo of another partition is not here to link to.
  const other = (await f.inA.invoke(actions.create, { title: "A 的事" })).item;
  await assert.rejects(f.agent.invoke(actions.link, { id: send.id, add: { kind: "todo", subject: { kind: "todo_item", id: other.id }, title: "A 的事", relation: "related", open: null, outcome: null } }), { code: "todo.not_found" });
  const outcome = await f.me.invoke(actions.link, { id: send.id, add: { kind: "outcome", subject: { kind: "page", id: "doc-1" }, title: "回复张总的草稿", outcome: "draft", open: { surface: builtinPluginUuid("pages"), id: "doc-1" } } as never });
  assert.equal(outcome.item.links.length, 2);
  const undone = await f.me.invoke(actions.revert, { change_id: outcome.change_id });
  assert.equal(undone.items[0]!.links.length, 1);
});

test("views answer their questions with the pinned day, and flags do not change status", async t => {
  const f = fixture(t);
  const make = (input: Record<string, unknown>) => f.me.invoke(actions.create, input as { title: string });
  await make({ title: "逾期", due_date: "2026-09-25" });
  await make({ title: "今天截止", due_date: TODAY, due_time: "18:00" });
  await make({ title: "计划今天", planned_date: TODAY });
  await make({ title: "计划日已过", planned_date: "2026-09-20" });
  await make({ title: "进行中", status: "doing" });
  await make({ title: "三天后截止", due_date: "2026-10-01" });
  await make({ title: "没安排" });
  await make({ title: "等小李", status: "waiting", waiting: { who: "小李", what: "预算", follow_up_on: "2026-09-30" } });
  const today = await f.me.invoke(actions.list, { view: "today" });
  assert.deepEqual(today.items.map(item => item.title), ["逾期", "今天截止", "计划日已过", "计划今天", "进行中"]);
  assert.deepEqual(today.items[0]!.flags, ["overdue"]);
  assert.equal(today.items[0]!.status, "open");
  assert.deepEqual(titles(await f.me.invoke(actions.list, { view: "waiting" })), ["等小李"]);
  assert.deepEqual(titles(await f.me.invoke(actions.list, { view: "unscheduled" })), ["没安排"]);
  assert.deepEqual(titles(await f.me.invoke(actions.list, { view: "upcoming" })), ["三天后截止"]);
  assert.deepEqual(today.counts, { today: 5, waiting: 1, unscheduled: 1, upcoming: 1, all: 8, closed: 0 });
  assert.deepEqual(titles(await f.me.invoke(actions.list, { view: "all", query: "小李" })), ["等小李"]);
});

test("ARF-6: a corrupt row of one partition leaves the other partition's list alone, and its reader surfaces the decoding failure", async t => {
  const f = fixture(t);
  await f.me.invoke(actions.create, { title: "个人的事" });
  const { item } = await f.inA.invoke(actions.create, { title: "项目 A 的事" });
  const db = openSqliteConnection(partitionLibraryFile(f.home, "project-a", todoManifest.plugin_uuid), { fileMustExist: true });
  try {
    db.prepare("UPDATE todo_items SET sources_json = ? WHERE id = ?").run("{broken", item.id);
  } finally { db.close(); }
  assert.deepEqual(titles(await f.agent.invoke(actions.list, { view: "all" })), ["个人的事"]);
  await assert.rejects(f.agent.invoke(todoSearchActions.subject, { subject_id: item.id }), { code: "todo.not_found" });
  await assert.rejects(f.agentA.invoke(todoSearchActions.subject, { subject_id: item.id }), SyntaxError);
});

test("search entries and the object reader read this partition's todos", async t => {
  const f = fixture(t);
  const mine = (await f.me.invoke(actions.create, { title: "个人的事", notes: "带说明" })).item;
  const inA = (await f.inA.invoke(actions.create, { title: "A 项目的事" })).item;
  assert.deepEqual((await f.agent.invoke(todoSearchActions.entries, { cursor: null, limit: 50 })).entries.map(entry => entry.title), ["个人的事"]);
  assert.deepEqual((await f.agentA.invoke(todoSearchActions.entries, { cursor: null, limit: 50 })).entries.map(entry => entry.title), ["A 项目的事"]);
  const context = await f.agent.invoke(todoSearchActions.subject, { subject_id: mine.id });
  assert.equal(context.subject.kind, "todo_item");
  assert.equal(context.revision, "1");
  assert.match(context.content, /状态：待处理/u);
  assert.deepEqual(context.open, { surface: builtinPluginUuid("todo"), id: mine.id });
  await assert.rejects(f.agent.invoke(todoSearchActions.subject, { subject_id: inA.id }), { code: "todo.not_found" });
  assert.equal((await f.agentA.invoke(todoSearchActions.subject, { subject_id: inA.id })).title, "A 项目的事");
  // What the person changed is said in the page's words, not as stored field names (search shows this text).
  await f.me.invoke(actions.update, { id: mine.id, due_date: "2026-10-05", planned_date: "2026-10-02" });
  const edited = (await f.agent.invoke(todoSearchActions.subject, { subject_id: mine.id })).content;
  assert.match(edited, /已手动修改：(截止日期、计划处理日期|计划处理日期、截止日期)/u);
  assert.doesNotMatch(edited, /due_date|planned_date/u);
  // Archived reads as gone from use (the readers' shared convention), though Todo still lists it under 已归档.
  await f.me.invoke(actions.status, { id: mine.id, status: "done" });
  await f.me.invoke(actions.archive, { id: mine.id, archived: true });
  await assert.rejects(f.agent.invoke(todoSearchActions.subject, { subject_id: mine.id }), { code: "todo.not_found", text_key: "todo.error.archived" });
});

/** What a model would answer for one quick-entry line: the date words it found and what they mean. */
type DateEntry = Parameters<typeof readQuickDates>[0]["dates"][number];
const datesReply = (...dates: DateEntry[]) => ({ dates });

test("quick entry: the model says what the date words mean in any language and Todo counts the day; the line itself is left as typed", () => {
  const now = new Date(2026, 8, 28, 10, 30); // Monday 2026-09-28 10:30 on the person's wall clock
  const read = (line: string, ...dates: DateEntry[]) => readQuickDates(datesReply(...dates), line, now);
  const zh = read("周四前给王总回电话", { phrase: "周四前", when: { kind: "weekday", weekday: 4, time: null }, by: true });
  assert.deepEqual(zh, { parts: [{ field: "due_date", phrase: "周四前", date: "2026-10-01", time: null, note: null }] }, "only the dates come back: nothing to rewrite the line with");
  const en = read("Call Lee back by next Friday 3pm", { phrase: "by next Friday 3pm", when: { kind: "week", offset: 1, weekday: 5, time: "15:00" }, by: true });
  assert.deepEqual([en.parts[0]!.field, en.parts[0]!.date, en.parts[0]!.time], ["due_date", "2026-10-09", "15:00"]);
  const ja = read("明日 経費精算を出す", { phrase: "明日", when: { kind: "days", offset: 1, time: null } });
  assert.deepEqual([ja.parts[0]!.field, ja.parts[0]!.date], ["planned_date", "2026-09-29"]);
  // A time alone is a reminder's: the next time the clock shows it (09:00 has passed today).
  const remind = read("9時にリマインドして 定例会議", { phrase: "9時にリマインドして", when: { kind: "time", time: "09:00" }, remind: true });
  assert.deepEqual([remind.parts[0]!.field, remind.parts[0]!.date, remind.parts[0]!.time], ["remind_at", "2026-09-29", "09:00"]);
  // A reminder without a time rings in the morning.
  assert.equal(read("明天提醒我交报销单", { phrase: "明天提醒我", when: { kind: "days", offset: 1, time: null }, remind: true }).parts[0]!.time, "09:00");
  // The model's ambiguity note goes with the chip, as it said it.
  assert.equal(read("next Monday review", { phrase: "next Monday", when: { kind: "week", offset: 1, weekday: 1, time: null }, ambiguity: "Could also be the 5th." }).parts[0]!.note, "Could also be the 5th.");
});

test("quick entry keeps only dates that hold up: words really in the line, a day that exists, one per field", () => {
  const now = new Date(2026, 8, 28, 10, 30);
  const line = "2月30日前交材料";
  const none = (reply: ReturnType<typeof datesReply>, text = line) => assert.deepEqual(readQuickDates(reply, text, now), { parts: [] });
  none(datesReply({ phrase: "2月30日前", when: { kind: "date", year: null, month: 2, day: 30, time: null }, by: true }));
  none(datesReply({ phrase: "周四前", when: { kind: "weekday", weekday: 4, time: null }, by: true }), "给王总回电话");
  none(datesReply({ phrase: "35号", when: { kind: "month_day", day: 35, time: null } }), "35号会议室开会");
  none(datesReply({ phrase: "9点", when: { kind: "time", time: "09:00" }, by: true }), "9点开会");
  none(datesReply());
  const twoDeadlines = datesReply({ phrase: "10月2日截止", when: { kind: "date", year: null, month: 10, day: 2, time: null }, by: true },
    { phrase: "周五", when: { kind: "weekday", weekday: 5, time: null }, by: true });
  const read = readQuickDates(twoDeadlines, "10月2日截止 发新版方案 周五", now);
  assert.deepEqual(read.parts.map(part => [part.field, part.date]), [["due_date", "2026-10-02"]]);
});

test("125-5 quick entry takes an hour as models write it, and shows the answer instead of making up nine o'clock when it cannot be read", () => {
  const now = new Date(2026, 8, 28, 10, 30), line = "明天早上8点半提醒我交费";
  const read = (time: string) => readQuickDates(datesReply({ phrase: "明天早上8点半提醒我", when: { kind: "days", offset: 1, time }, remind: true }), line, now, "as it came");
  for (const time of ["08:30", "8:30", "08:30:00"]) assert.deepEqual(read(time).parts.map(part => [part.date, part.time]), [["2026-09-29", "08:30"]], time);
  for (const time of ["早上八点半", "25:00"]) assert.deepEqual(read(time), { parts: [], raw_reply: "as it came" }, time);
});

test("date arithmetic: each kind of expression counted from the anchor's wall clock, with no calendar overflow", () => {
  const monday = new Date(2026, 8, 28, 10, 30), sunday = new Date(2026, 8, 27, 16, 0);
  const day = (when: Record<string, unknown>, anchor = monday) => {
    const expression = todoDateExpression({ time: null, ...when });
    return expression ? resolveTodoDate(expression, anchor)?.date ?? null : "invalid";
  };
  assert.equal(day({ kind: "days", offset: 0 }), "2026-09-28");
  assert.equal(day({ kind: "days", offset: 5 }), "2026-10-03");
  assert.equal(day({ kind: "week", offset: 0, weekday: 4 }), "2026-10-01");
  assert.equal(day({ kind: "week", offset: 2, weekday: 1 }), "2026-10-12");
  assert.equal(day({ kind: "week", offset: 1, weekday: 1 }, sunday), "2026-09-28", "weeks run Monday to Sunday");
  assert.equal(day({ kind: "weekday", weekday: 1 }), "2026-10-05", "a bare weekday said on that weekday is the next one");
  assert.equal(day({ kind: "weekday", weekday: 3 }), "2026-09-30");
  assert.equal(day({ kind: "month", offset: 0, day: "last" }), "2026-09-30");
  assert.equal(day({ kind: "month", offset: 4, day: 31 }), "2027-01-31", "months run past December");
  assert.equal(day({ kind: "month", offset: 2, day: 31 }), null, "November has no 31st");
  assert.equal(day({ kind: "month_day", day: 30 }), "2026-09-30");
  assert.equal(day({ kind: "month_day", day: 5 }), "2026-10-05");
  assert.equal(day({ kind: "month_day", day: 30 }, new Date(2026, 1, 15)), null, "no 30th in February");
  assert.equal(day({ kind: "month_day", day: 31 }, new Date(2026, 2, 5)), "2026-03-31");
  assert.equal(day({ kind: "month_day", day: 31 }, new Date(2026, 3, 5)), null, "no 31st in April");
  assert.equal(day({ kind: "date", year: null, month: 3, day: 1 }, new Date(2026, 11, 20)), "2027-03-01", "a date long past is next year's");
  assert.equal(day({ kind: "date", year: null, month: 9, day: 20 }), "2026-09-20", "a recent date stays this year's");
  assert.equal(day({ kind: "date", year: 2025, month: 3, day: 1 }), "2025-03-01");
  assert.equal(day({ kind: "date", year: 2026, month: 2, day: 29 }), null);
  assert.equal(day({ kind: "time", time: "18:00" }), "2026-09-28");
  assert.equal(day({ kind: "time", time: "08:00" }), "2026-09-29");
  for (const bad of [{ kind: "soon" }, { kind: "week", offset: 1 }, { kind: "weekday", weekday: 8 }, { kind: "days", offset: 1.5 }, { kind: "time" }]) assert.equal(day(bad), "invalid", JSON.stringify(bad));
});

test("todo.dates.read asks the registered instruction with the page's wall clock, writes nothing, and needs a model", async t => {
  const home = mkdtempSync(join(tmpdir(), "todo-dates-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openTodoStore(home, undefined, PERSONAL_SPACE_PROJECT_ID);
  t.after(() => store.close());
  const asked: { prompt_id: string; data: string }[] = [];
  const service = (model: boolean, raw?: string) => {
    const value = new ActionService();
    value.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
      definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownPartitionStores(run => run(store)), today: () => TODAY,
        ...(model ? { complete: async (prompt, { output }) => {
          assert.ok(output.name);
          assert.equal(prompt.data, "");
          const data = promptCallData(prompt);
          assert.deepEqual(data.material_notice_offsets, [0]);
          asked.push({ prompt_id: prompt.prompt_id, data: data.text });
          return raw === undefined ? { value: datesReply({ phrase: "tomorrow", when: { kind: "days", offset: 1, time: null } }), text: "" } : { text: raw, json_invalid: true as const };
        } } : {}) }) });
    return bindActionClient(value, () => ({ actor_id: "web-user", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user", principal: simulatedPrincipal("user"), permissions: TODO_ACTION_PERMISSIONS }));
  };
  const read = await service(true).invoke(todoDateActions.read, { text: "tomorrow send the deck", now: "2026-12-31T23:10" });
  assert.deepEqual([read.parts[0]!.field, read.parts[0]!.date], ["planned_date", "2027-01-01"]);
  assert.equal(asked[0]!.prompt_id, "todo.dates.read");
  assert.deepEqual(JSON.parse(asked[0]!.data.split("\n")[2]!), { source: "todo.quick-entry", now: "2026-12-31 23:10", weekday: "Thursday", text: "tomorrow send the deck" });
  assert.equal(store.list({ actor: "user", actorId: "web-user" }).length, 0);
  const raw = '  Here are the dates.\n{"dates":[]}\nThat is all.  ';
  assert.deepEqual(await service(true, raw).invoke(todoDateActions.read, { text: "tomorrow send the deck" }), { parts: [], raw_reply: raw, json_invalid: true });
  await assert.rejects(service(false).invoke(todoDateActions.read, { text: "tomorrow send the deck" }),
    { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
});

test("reminders: due once, late when missed, still delivered days later (B2 T1), gone once acknowledged or done", async t => {
  let clock = new Date("2026-09-28T10:30:00+08:00");
  const f = fixture(t, () => clock);
  const soon = (await f.me.invoke(actions.create, { title: "交报销单", remind_at: "2026-09-28T10:00:00+08:00" })).item;
  const missed = (await f.me.invoke(actions.create, { title: "给妈妈打电话", remind_at: "2026-09-27T20:00:00+08:00" })).item;
  const old = (await f.me.invoke(actions.create, { title: "三天前", remind_at: "2026-09-25T09:00:00+08:00" })).item;
  await f.me.invoke(actions.create, { title: "还没到", remind_at: "2026-09-28T18:00:00+08:00" });
  const due = await f.me.invoke(actions.dueReminders, {});
  assert.deepEqual(due.items.map(entry => [entry.item.title, entry.late]), [["三天前", true], ["给妈妈打电话", true], ["交报销单", false]]);
  clock = new Date("2026-09-28T10:30:00.001+08:00");
  const later = await f.me.invoke(actions.dueReminders, {});
  assert.equal(later.items.find(entry => entry.item.id === soon.id)?.late, true, "only more than 30 minutes counts as late");
  const first = await f.me.invoke(actions.dueReminders, { page_size: 1 });
  assert.deepEqual(first.items.map(entry => entry.item.id), [old.id]);
  assert.ok(first.next_cursor);
  await f.me.invoke(actions.acknowledgeReminder, { id: old.id, remind_at: old.remind_at! });
  const rest = await f.me.invoke(actions.dueReminders, { cursor: first.next_cursor });
  assert.deepEqual(rest.items.map(entry => entry.item.id), [missed.id, soon.id]);
  assert.equal(rest.next_cursor, null);
  const acked = await f.me.invoke(actions.acknowledgeReminder, { id: soon.id, remind_at: soon.remind_at! });
  assert.ok(acked.item.reminder_acknowledged_at);
  assert.equal(acked.item.revision, soon.revision, "知道了不改待办本身");
  await f.me.invoke(actions.status, { id: missed.id, status: "done" });
  assert.deepEqual((await f.me.invoke(actions.dueReminders, {})).items, []);
  // Later: a new time is a new reminder, shown again when it comes.
  await f.me.invoke(actions.update, { id: soon.id, remind_at: "2026-09-28T10:45:00+08:00" });
  assert.equal((await f.me.invoke(actions.dueReminders, {})).items.length, 0);
  clock = new Date("2026-09-28T10:50:00+08:00");
  assert.deepEqual((await f.me.invoke(actions.dueReminders, {})).items.map(entry => entry.item.title), ["交报销单"]);
  // Another partition's reminders are that partition's own.
  await f.inA.invoke(actions.create, { title: "A 的提醒", remind_at: "2026-09-28T10:40:00+08:00" });
  assert.deepEqual((await f.agent.invoke(actions.dueReminders, {})).items.map(entry => entry.item.title), ["交报销单"]);
});

test("work events: due reminders and overdue need attention; due, planned and follow-up days show for today; this partition's only", async t => {
  // Local wall-clock times: "today" and the shown clock follow this computer's time zone.
  const local = (hours: number, minutes = 0) => new Date(2026, 8, 28, hours, minutes);
  const f = fixture(t, () => local(10, 30));
  await f.me.invoke(actions.create, { title: "逾期的", due_date: "2026-09-26" });
  await f.me.invoke(actions.create, { title: "今天截止", due_date: TODAY, status: "waiting", waiting: { who: "小李", what: "预算", follow_up_on: null } });
  await f.me.invoke(actions.create, { title: "计划今天", planned_date: TODAY });
  await f.me.invoke(actions.create, { title: "约好今天问", status: "waiting", waiting: { who: "王总", what: "回复", follow_up_on: TODAY } });
  await f.me.invoke(actions.create, { title: "提醒到了", remind_at: local(10, 15).toISOString() });
  await f.inA.invoke(actions.create, { title: "A 项目逾期", due_date: "2026-09-20" });
  await f.me.invoke(actions.create, { title: "完成了的", due_date: "2026-09-20", status: "done" });
  const window = { from: local(0).toISOString(), to: new Date(2026, 8, 29).toISOString(), now: local(10, 30).toISOString() };
  const collection = await f.agent.invoke(actions.workEvents, window);
  assert.equal(collection.source.surface, builtinPluginUuid("todo"));
  assert.deepEqual(collection.events.map(event => [event.title, event.placement, event.needs_attention, event.summary]), [
    ["提醒到了", "today", true, "提醒 · 10:15"],
    ["逾期的", "today", true, "已逾期，原定截止 2026年9月26日"],
    ["今天截止", "today", false, "今天截止，仍在等待 小李 回复"],
    ["计划今天", "today", false, "计划今天处理"],
    ["约好今天问", "today", false, "已到找 王总 跟进的日期"],
  ]);
  assert.deepEqual(collection.events[0]!.open, { kind: "item", surface: builtinPluginUuid("todo"), id: collection.events[0]!.subject.id, title: "提醒到了", label: "打开待办" });
});

test("113-B2 mainline includes every due reminder and the planned item after them", async t => {
  const now = new Date(2026, 8, 28, 10);
  const f = fixture(t, () => now);
  const ids: string[] = [];
  for (let i = 0; i < 51; i++) ids.push((await f.me.invoke(actions.create, { title: `确认 ${i}`, remind_at: now.toISOString() })).item.id);
  const planned = (await f.me.invoke(actions.create, { title: "今天还要做", planned_date: TODAY })).item;
  const { events } = await f.agent.invoke(actions.workEvents, { from: new Date(2026, 8, 28).toISOString(), to: new Date(2026, 8, 29).toISOString(), now: now.toISOString() });
  assert.deepEqual(events.filter(event => event.needs_attention).map(event => event.subject.id).sort(), ids.sort());
  assert.deepEqual(events.filter(event => !event.needs_attention).map(event => event.subject.id), [planned.id]);
});

test("placement rejects damaged nested values without claiming the target or the retry", async t => {
  const f = fixture(t);
  const { item } = await f.inA.invoke(actions.create, { title: "Verify transfer" });
  const { record } = await f.inA.invoke(actions.placementExport, { subject: { kind: "todo_item", id: item.id } });
  const move = { kind: "todo_item", request_id: "carry-verified", target_id: item.id };
  const source = JSON.parse(String(record.sources_json))[0];
  const changes = JSON.parse(String(record.changes_json));
  for (const invalid of [
    { sources_json: "[null]" }, { sources_json: JSON.stringify([{ ...source, label_ref: null }]) },
    { links_json: "[null]" }, { links_json: JSON.stringify([{ kind: "todo", title: "No subject" }]) },
    { edited_fields_json: "[null]" }, { waiting_json: "[]" },
    { changes_json: JSON.stringify([{ ...changes[0], before: { sources: [null] } }]) },
  ]) {
    await assert.rejects(f.me.invoke(actions.placementPut, { ...move, record: { ...record, ...invalid } }),
      { code: "todo.invalid", text_key: "common.error.invalid" });
  }
  assert.deepEqual(f.store.database().all("SELECT row_id FROM molis_overview_rows"), []);
  assert.deepEqual(f.store.database().all("SELECT item_id FROM todo_changes"), []);
  assert.deepEqual(titles(await f.me.invoke(actions.list, { view: "all" })), []);
  await f.me.invoke(actions.placementPut, { ...move, record });
  assert.deepEqual(titles(await f.me.invoke(actions.list, { view: "search", query: source.title })), [item.title]);
  const details = await f.agent.invoke(todoSearchActions.subject, { subject_id: item.id });
  assert.ok(details.content.includes(source.title));
});

test("placement carries a todo between partitions: a move keeps its id, dates and history; a copy is a new todo; links to todos here stay behind", async t => {
  const f = fixture(t);
  const other = (await f.inA.invoke(actions.create, { title: "留在 A 的事" })).item;
  const made = (await f.inA.invoke(actions.create, { title: "A 项目的事", due_date: "2026-10-02", remind_at: "2026-10-01T09:00:00+08:00" })).item;
  const linked = (await f.inA.invoke(actions.link, { id: made.id, add: { kind: "todo", subject: { kind: "todo_item", id: other.id }, title: other.title, relation: "related", open: null, outcome: null } })).item;
  const subject = { kind: "todo_item", id: made.id };
  const exported = await f.inA.invoke(actions.placementExport, { subject });
  assert.equal(exported.revision, String(linked.revision));
  // A move: put under the same id, then let it go from A while it is still the revision carried.
  const put = await f.me.invoke(actions.placementPut, { kind: "todo_item", record: exported.record, request_id: "move-1", target_id: made.id });
  assert.deepEqual([put.subject.id, put.project_id], [made.id, PERSONAL_SPACE_PROJECT_ID]);
  assert.deepEqual(await f.me.invoke(actions.placementPut, { kind: "todo_item", record: exported.record, request_id: "move-1", target_id: made.id }), put, "the same put again is a replay");
  const here = await f.me.invoke(actions.get, { id: made.id });
  assert.deepEqual([here.item.title, here.item.due_date, here.item.remind_at, here.item.links.length], ["A 项目的事", "2026-10-02", made.remind_at, 0]);
  assert.deepEqual(here.history.items.map(change => change.kind), ["create"], "the link to a todo left in A stays behind with its change");
  await assert.rejects(f.inA.invoke(actions.placementRemove, { subject, revision: "1" }), { code: "todo.conflict" });
  assert.deepEqual(await f.inA.invoke(actions.placementRemove, { subject, revision: exported.revision }), { subject, removed: true });
  assert.deepEqual(titles(await f.inA.invoke(actions.list, { view: "all" })), ["留在 A 的事"]);
  // What was written here since is never replaced by a later put of the old record.
  await f.me.invoke(actions.update, { id: made.id, notes: "到了个人空间后补的" });
  await assert.rejects(f.me.invoke(actions.placementPut, { kind: "todo_item", record: exported.record, request_id: "move-1", target_id: made.id }), { code: "todo.conflict" });
  // A copy is a new todo; the same request makes the same copy.
  const copied = await f.inA.invoke(actions.placementPut, { kind: "todo_item", record: (await f.me.invoke(actions.placementExport, { subject })).record, request_id: "copy-1" });
  assert.notEqual(copied.subject.id, made.id);
  assert.deepEqual((await f.inA.invoke(actions.placementPut, { kind: "todo_item", record: exported.record, request_id: "copy-1" })).subject, copied.subject);
  await assert.rejects(f.me.invoke(actions.placementPut, { kind: "todo_item", record: { title: "缺字段" }, request_id: "bad" }), { code: "todo.invalid" });
  await assert.rejects(f.me.invoke(actions.placementPut, { kind: "page", record: exported.record, request_id: "bad-kind" }), { code: "todo.invalid" });
  // Placement is the person's: an Agent does not carry todos.
  await assert.rejects(f.agent.invoke(actions.placementExport, { subject }), { code: "actions.forbidden" });
});

test("every change the Assistant may make without asking says how it is undone, from its own output", () => {
  const byId = new Map(TODO_ALL_ACTIONS.map(definition => [definition.capability_id, definition]));
  const reversible = ["todo.items.create", "todo.items.update", "todo.items.status", "todo.items.archive", "todo.items.batch", "todo.items.link", "todo.items.delete", "todo.organize.extract", "todo.organize.apply", "todo.organize.close", "todo.work-item.create", "todo.work-item.complete"];
  for (const id of reversible) {
    const definition = byId.get(id)!;
    const undo = definition.action.undo;
    assert.ok(undo, id);
    assert.ok(byId.has(undo.capability_id), `${id} → ${undo.capability_id}`);
    const properties = (definition.action.output_schema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
    for (const path of Object.values(undo.input)) {
      const [head, next] = String(Array.isArray(path) ? path[0] : path).split(".");
      assert.ok(next ? properties[head!]?.properties?.[next] : properties[head!], `${id}: ${String(path)}`);
    }
  }
});

test("S-agent-undo a deleted to-do comes back once, with its history, and a change made before can still be undone", async t => {
  const f = fixture(t), { item } = await f.me.invoke(actions.create, { title: "订场地", notes: "三十人", remind_at: "2026-09-28T02:00:00.000Z", request_id: "keep-1" });
  const renamed = await f.agent.invoke(actions.update, { id: item.id, title: "订会场" });
  const before = await f.me.invoke(actions.get, { id: item.id }), { removal_id } = await f.agent.invoke(actions.remove, { id: item.id });
  await assert.rejects(f.me.invoke(actions.get, { id: item.id }), { code: "todo.not_found" });
  await f.me.invoke(actions.restore, { removal_id });
  assert.deepEqual(await f.me.invoke(actions.get, { id: item.id }), before);
  await assert.rejects(f.me.invoke(actions.restore, { removal_id }), { code: "todo.not_found" });
  await f.me.invoke(actions.revert, { change_id: renamed.change_id! });
  assert.equal((await f.me.invoke(actions.create, { title: "订场地", notes: "三十人", request_id: "keep-1" })).replayed, true);
  assert.equal((await f.me.invoke(actions.get, { id: item.id })).item.title, "订场地");
});

test("S-agent-undo what the Assistant makes, finishes or opens again from a work item names the change that undoes it", async t => {
  const f = fixture(t), action = (id: string) => TODO_ALL_ACTIONS.find(one => one.capability_id === id)! as never;
  const made = await f.agent.invoke(action("todo.work-item.create"), { name: "订场地", request_id: "r-1" } as never) as { subject: { kind: string; id: string }; change_id: string };
  const mark = (completed: boolean) => f.agent.invoke(action("todo.work-item.complete"), { subject: made.subject, completed } as never) as Promise<{ change_id: string | null }>;
  const status = async () => (await f.me.invoke(actions.get, { id: made.subject.id })).item.status;
  await mark(true);
  const reopened = await mark(false);
  assert.equal(await status(), "open");
  await f.me.invoke(actions.revert, { change_id: reopened.change_id! });
  assert.equal(await status(), "done");
  assert.equal((await mark(true)).change_id, null, "nothing changed, nothing to undo");
  await assert.rejects(f.me.invoke(actions.revert, { change_id: made.change_id }), { code: "todo.conflict" });
});

test("UPP-31 a todo's reminder is its overview row: the platform reads it into the due registry and a fallen-due entry names the todo while it still stands", async t => {
  const f = fixture(t);
  const overview = () => f.store.database().all("SELECT row_id, title, remind_at, priority FROM molis_overview_rows WHERE kind = 'task' ORDER BY row_id") as { row_id: string; remind_at: string | null }[];
  const item = (await f.me.invoke(actions.create, { title: "交电费", remind_at: "2026-09-28T02:00:00.000Z", important: true })).item;
  assert.deepEqual(overview().map(row => [row.row_id, row.remind_at]), [[item.id, item.remind_at]]);
  assert.deepEqual(todoDue(`task:${item.id}`, item.remind_at!, f.store), { reminder: { title: "交电费", open: { surface: builtinPluginUuid("todo"), id: item.id } } });
  // A time that has changed since, a reminder seen, a todo done: nothing rings, and done todos leave the overview.
  assert.deepEqual(todoDue(`task:${item.id}`, "2026-09-28T01:00:00.000Z", f.store), { reminder: null });
  await f.me.invoke(actions.acknowledgeReminder, { id: item.id, remind_at: item.remind_at! });
  assert.equal(overview()[0]!.remind_at, null);
  assert.deepEqual(todoDue(`task:${item.id}`, item.remind_at!, f.store), { reminder: null });
  await f.me.invoke(actions.status, { id: item.id, status: "done" });
  assert.deepEqual(overview(), []);
  assert.deepEqual(todoDue("event:x", item.remind_at!, f.store), { reminder: null });
});

test("113-B2 every active todo keeps its own overview row when a new reminder is added", async t => {
  const f = fixture(t);
  const access = { actor: "user" as const, actorId: "test" };
  const existing = f.store.inTransaction(() => Array.from({ length: 500 }, (_, i) => f.store.create({ title: `待办 ${i}` }, access).item.id));
  const remind_at = "2026-09-28T02:00:00.000Z";
  const { item } = await f.me.invoke(actions.create, { title: "新到的提醒", remind_at });
  const rows = f.store.database().all("SELECT row_id, remind_at FROM molis_overview_rows WHERE kind = 'task'");
  assert.deepEqual(new Set(rows.map(row => row.row_id)), new Set([...existing, item.id]));
  assert.equal(rows.find(row => row.row_id === item.id)?.remind_at, remind_at);
});

test("choices a card may show carry the names a person reads, and still validate by their values", async t => {
  const props = (definition: { action: { input_schema: unknown } }) => (definition.action.input_schema as { properties: Record<string, unknown> }).properties;
  assert.deepEqual(actionFieldOptions(props(actions.status).status), [
    { value: "open", label: "Not started" }, { value: "doing", label: "In progress" }, { value: "waiting", label: "Waiting on others" }, { value: "done", label: "Completed" }, { value: "cancelled", label: "Canceled" }]);
  assert.equal(props(actions.update).placement, undefined);
  assert.deepEqual(actionFieldOptions(props(actions.list).view)?.map(option => option.value), ["today", "waiting", "unscheduled", "upcoming", "all", "closed", "search"]);
  const f = fixture(t);
  const made = (await f.inA.invoke(actions.create, { title: "按名称选", status: "doing" })).item;
  assert.equal(made.status, "doing");
  await assert.rejects(f.inA.invoke(actions.create, { title: "不认识的值", status: "进行中" as never }), { code: "actions.input_invalid" });
});
test("RAC-1655: a todo keeps full titles and waiting content past the former 200-character cap (decision 70)", async t => {
  // Decisions 70 and 90: title, notes and waiting.what are kept whole, however long; waiting.who allows 80.
  const f = fixture(t);
  const wide = (count: number) => "🟢".repeat(count);
  const longTitle = wide(250), longerTitle = wide(260), longWhat = wide(240);
  const { item } = await f.me.invoke(actions.create, { title: longTitle });
  assert.equal(item.title, longTitle, "create keeps a title longer than 200 characters");
  await assert.rejects(f.me.invoke(actions.archive, { id: item.id, archived: true }),
    { code: "todo.invalid", text_key: "todo.error.archive-active", text_args: { title: longTitle } });
  const longNotes = `第一行\n\n  缩进的第二行\t带制表符\n${wide(30_000)}`;
  const noted = (await f.me.invoke(actions.update, { id: item.id, notes: longNotes })).item;
  assert.equal(noted.notes, longNotes, "update keeps notes far past the former 10000 cap, line breaks and inner spaces as typed");
  const waited = (await f.me.invoke(actions.update, { id: item.id, waiting: { who: wide(80), what: longWhat, follow_up_on: null } })).item;
  assert.deepEqual([waited.waiting!.who, waited.waiting!.what], [wide(80), longWhat], "update keeps an 80-character who and >200-character what");
  const renamed = (await f.me.invoke(actions.update, { id: item.id, title: longerTitle })).item;
  assert.equal(renamed.title, longerTitle, "update keeps a title longer than 200 characters without rejecting");
  // Placement carry preserves long titles and long other_title without rejecting.
  const concurrent = (await f.agent.invoke(actions.update, { id: item.id, read_revision: item.revision, read_title: longTitle, title: wide(255) })).item;
  assert.equal(concurrent.title, wide(255));
  assert.equal(concurrent.other_title, longerTitle);
  const carried = await f.me.invoke(actions.placementExport, { subject: { kind: "todo_item", id: item.id } });
  const put = await f.inA.invoke(actions.placementPut, { kind: "todo_item", record: carried.record, request_id: "carry-long-title", target_id: item.id });
  const moved = (await f.inA.invoke(actions.get, { id: put.subject.id })).item;
  assert.equal(moved.title, wide(255));
  assert.equal(moved.other_title, longerTitle);
});

test("RAC-1656: a todo's sources keep names, excerpts and reasons whole, however long (decision 91)", async t => {
  const f = fixture(t);
  const wide = (count: number) => "🟢".repeat(count);
  const { item } = await f.me.invoke(actions.create, { title: "有来源", sources: [{ plugin_id: todoManifest.plugin_uuid, label_ref: { literal: "Material" }, title: wide(300), excerpt: `摘录\n${wide(5000)}`, reason: wide(800) }] as never });
  assert.deepEqual(item.sources.map(source => [source.title, source.excerpt, source.reason]), [[wide(300), `摘录\n${wide(5000)}`, wide(800)]], "create keeps the source as given");
});

test("a typed title is kept as typed: line breaks and inner spaces stay, only the edges are trimmed (decision 91)", async t => {
  const f = fixture(t);
  const { item } = await f.me.invoke(actions.create, { title: "  周四前，给王总回电话\n  问  报价  " });
  assert.equal(item.title, "周四前，给王总回电话\n  问  报价");
});

test("RAC-1657: a link's name keeps full todo titles past 200 characters (decision 70)", async t => {
  // Links carry another todo's title, which can now exceed 200 characters.
  const f = fixture(t);
  const wide = (count: number) => "🟢".repeat(count);
  const { item } = await f.me.invoke(actions.create, { title: "有关联" });
  const linked = (await f.me.invoke(actions.link, { id: item.id, add: { kind: "material", subject: { kind: "page", id: "doc-1" }, title: wide(250) } as never })).item;
  assert.deepEqual(linked.links.map(link => link.title), [wide(250)], "link keeps a >200-character name whole");
});

test("RAC-1679: a fallen-due reminder names its todo by its whole title, never half a character", async t => {
  const f = fixture(t);
  const title = "a" + "🟢".repeat(250);
  const { item } = await f.me.invoke(actions.create, { title, remind_at: "2026-09-28T02:00:00.000Z" });
  assert.equal(todoDue(`task:${item.id}`, item.remind_at!, f.store).reminder?.title, title, "a >200-character title is named whole");
});

test("ARF-2 old dismissal cannot acknowledge a rescheduled reminder; title edits preserve the occurrence", async t => {
  const f = fixture(t, () => new Date("2026-09-28T12:00:00Z"));
  const first = "2026-09-28T09:00:00.000Z", next = "2026-09-28T11:00:00.000Z";
  const { item } = await f.me.invoke(actions.create, { title: "Pay invoice", remind_at: first });
  await f.me.invoke(actions.update, { id: item.id, remind_at: next });
  await assert.rejects(f.me.invoke(actions.acknowledgeReminder, { id: item.id, remind_at: first }), { code: "todo.conflict" });
  assert.deepEqual((await f.me.invoke(actions.dueReminders, {})).items.map(row => row.item.remind_at), [next]);
  await f.me.invoke(actions.update, { id: item.id, title: "Pay revised invoice" });
  const current = { id: item.id, remind_at: next };
  const acknowledged = await f.me.invoke(actions.acknowledgeReminder, current);
  assert.deepEqual(await f.me.invoke(actions.acknowledgeReminder, current), acknowledged);
  assert.deepEqual((await f.me.invoke(actions.dueReminders, {})).items, []);
});

test("ARF-5 mixed and empty batches count only recorded changes and stale observations roll back", async t => {
  const f = fixture(t);
  const { item: undated } = await f.me.invoke(actions.create, { title: "Unscheduled" });
  const { item: dated } = await f.me.invoke(actions.create, { title: "Scheduled", planned_date: TODAY });
  const shift = { shift_days: 1 };
  const empty = await f.me.invoke(actions.batch, { ids: [undated.id], change: shift });
  assert.equal(empty.batch_id, null);
  assert.equal(empty.changed_count, 0);
  const unchanged = await f.me.invoke(actions.batch, { ids: [dated.id, undated.id], change: { status: "open" } });
  assert.equal(unchanged.batch_id, null);
  const mixed = await f.me.invoke(actions.batch, { ids: [dated.id, undated.id], change: shift });
  assert.equal(mixed.changed_count, 1);
  assert.ok(mixed.batch_id);
  assert.deepEqual((await f.me.invoke(actions.revert, { batch_id: mixed.batch_id })).items.map(item => item.id), [dated.id]);
});

test("F-plugins-rest-04: waiting todos whose follow_up_on is today or past appear in today view and counts", async t => {
  const f = fixture(t);
  await f.me.invoke(actions.create, { title: "昨天该问", status: "waiting", waiting: { who: "小张", what: "合同", follow_up_on: "2026-09-27" } });
  await f.me.invoke(actions.create, { title: "今天该问", status: "waiting", waiting: { who: "王总", what: "回复", follow_up_on: TODAY } });
  await f.me.invoke(actions.create, { title: "后天再问", status: "waiting", waiting: { who: "小李", what: "预算", follow_up_on: "2026-09-30" } });
  const today = await f.me.invoke(actions.list, { view: "today" });
  assert.deepEqual(today.items.map(item => item.title), ["昨天该问", "今天该问"]);
  assert.equal(today.counts.today, 2);
  assert.equal(today.counts.waiting, 3);
});


test("copying a todo carries all its sources, including those beyond the former create and append cutoffs", async t => {
  const f = fixture(t);
  const sources = Array.from({ length: 51 }, (_, i) => ({ title: "记录 " + i, plugin_id: todoManifest.plugin_uuid,
    label_ref: { owner: todoManifest.plugin_uuid, key: "todo.source.manual" }, excerpt: "", reason: "", subject: null, open: null }));
  const { item } = await f.inA.invoke(actions.create, { title: "核对所有记录", sources });
  const { record } = await f.inA.invoke(actions.placementExport, { subject: { kind: "todo_item", id: item.id } });
  const request = { kind: "todo_item", record, request_id: "copy-many" };
  const { subject } = await f.me.invoke(actions.placementPut, request);
  assert.notEqual(subject.id, item.id);
  assert.deepEqual((await f.me.invoke(actions.placementPut, request)).subject, subject);
  for (const { client, id } of [{ client: f.me, id: subject.id }, { client: f.inA, id: item.id }]) {
    assert.deepEqual((await client.invoke(actions.get, { id })).item.sources.map(source => source.title), sources.map(source => source.title));
  }
});

test("the active calendar sets week boundaries and keeps automatically created sources locale-independent", async t => {
  const f = fixture(t);
  for (const [locale, expectedText, date] of [["ja", "手動で追加", "2026-10-09"], ["zh", "手动添加", "2026-10-02"], ["en", "Added manually", "2026-10-09"]] as const) {
    removeDefaultText();
    const restore = installTextForTest({ locale, packs: [todoPack(locale)], owners: [pluginTextOwner(todoManifest)] });
    let id: string;
    try {
      const expression = todoDateExpression({ kind: "week", offset: 0, weekday: 5, time: null })!;
      assert.equal(resolveTodoDate(expression, new Date(2026, 9, 4, 12))?.date, date);
      id = (await f.me.invoke(actions.create, { title: "作業" })).item.id;
      const subject = await f.agent.invoke(todoSearchActions.subject, { subject_id: id });
      assert.ok(subject.content.includes(expectedText), `${locale} renders automatic source dynamically`);
    } finally {
      restore();
      removeDefaultText = installDefaultText();
    }
    const source = (await f.me.invoke(actions.get, { id })).item.sources[0]!;
    assert.equal(source.title, "", "creator locale is never frozen into stored source.title");
    assert.deepEqual(source.label_ref, { owner: todoManifest.plugin_uuid, key: "todo.source.manual" });
  }
});

/** Todo alone in one project, read the way the home reads it: every page of the overview, checked against what the Manifest declares. */
function todoOnHome(t: { after(fn: () => void): void }) {
  let at = Date.parse("2026-09-28T10:30:00+08:00");
  const f = fixture(t, () => new Date(at += 1000)), handlers = createTodoActionHandlers({ ...ownPartitionStores(run => run(f.storeA)), today: () => TODAY });
  const reader: ActionCallContext = { actor_id: "web-user", project_id: "project-a", audience: "user", principal: simulatedPrincipal("user"), permissions: ["todo:read"] };
  const { actions: client, boundActions } = createIsolatedPluginHarness({ defaultCaller: reader, plugins: [{ id: TODO_PLUGIN_ID,
    actions: TODO_ALL_ACTIONS.map(action => ({ ...action, provider: { provider_id: TODO_PLUGIN_ID, plugin_id: TODO_PLUGIN_ID, kind: "plugin", title: "Todo" }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input) }] });
  const titleOf = new Map<string, string>();
  return { client, reader, boundActions,
    async add(title: string, fields: Omit<Parameters<typeof f.storeA.create>[0], "title"> = {}) {
      const { item } = await f.inA.invoke(actions.create, { ...fields, title } as never);
      titleOf.set(item.id, title);
      return item;
    },
    change: f.inA,
    async home() {
      const answer = await readPresentationOverview(page => boundActions.invoke(todoPresentationActions.overview, page), new AbortController().signal);
      assert.deepEqual(presentationOverviewProblems(todoManifest.presentation!.overview!, answer), []);
      return { answer, titles: answer.subjects.map(subject => titleOf.get(subject.id)) };
    } };
}

test("118-3 the home gets today's to-dos, then those due within a week, then undated ones, with the page's own counts", async t => {
  const f = todoOnHome(t);
  assert.deepEqual(validatePresentationDeclaration(todoManifest), []);
  await f.add("undated"); await f.add("undated, important", { important: true });
  // None of these is for now: planned later, due further off, or with someone else and no day to follow up.
  await f.add("planned later", { planned_date: "2026-10-02" }); await f.add("due next month", { due_date: "2026-10-20" });
  await f.add("their turn", { waiting: { who: "Lee", what: "the list", follow_up_on: null } });
  await f.add("closed", { due_date: TODAY, status: "done" });
  await f.add("due Thursday", { due_date: "2026-10-01" });
  assert.deepEqual((await f.home()).titles, ["due Thursday", "undated, important", "undated"], "the three views follow each other");
  await f.add("due today", { due_date: TODAY }); await f.add("overdue", { due_date: "2026-09-25" });
  // Under way and due soon answers two views and is listed once.
  const both = await f.add("under way", { status: "doing", due_date: "2026-09-30" });
  const { answer, titles: shown } = await f.home();
  assert.deepEqual(shown, ["overdue", "due today", "under way", "due Thursday", "undated, important", "undated"]);
  const { counts } = await f.change.invoke(actions.list, { view: "today" });
  assert.deepEqual(answer.summary, { key: "todo.presentation.summary", args: [["today", counts.today], ["overdue", 1], ["upcoming", counts.upcoming]].map(([name, number]) => ({ name, kind: "number", number })) });
  assert.deepEqual(answer.start, [], "a to-do needs its title, so nothing starts from empty input");
  await f.change.invoke(actions.status, { id: both.id, status: "done" });
  assert.equal((await f.home()).titles.includes("under way"), false);
  // The page draws its overdue group first, so however many important ones are planned for today, the home does not hide what is late.
  for (const n of [1, 2, 3, 4, 5]) await f.add(`important ${n}`, { important: true, planned_date: TODAY });
  assert.deepEqual((await f.home()).titles.slice(0, 6), ["overdue", "important 1", "important 2", "important 3", "important 4", "important 5"]);
});

test("118-3 a space that sets no dates still shows its to-dos; with none to do now the home gets nothing", async t => {
  const f = todoOnHome(t);
  const nothing = await f.home();
  assert.deepEqual([nothing.titles, nothing.answer.summary], [[], { key: "todo.empty.today-title" }]);
  await f.add("later", { planned_date: "2026-10-02" });
  assert.deepEqual(await f.home(), nothing);
  await f.add("one"); await f.add("two");
  const { titles: shown, answer } = await f.home();
  assert.deepEqual([shown, answer.summary], [["one", "two"], { key: "todo.summary.unscheduled", args: [{ name: "count", kind: "number", number: 2 }] }]);
});

test("118-3 a to-do's row carries its title, status and due time, never its notes; without todo:read there is neither row nor overview", async t => {
  const f = todoOnHome(t);
  const timed = await f.add("call back", { due_date: TODAY, due_time: "16:30", notes: "secret", status: "doing" }), dated = await f.add("send it", { due_date: TODAY });
  const undated = await f.add("someday"), gone = await f.add("gone", { status: "done" });
  await f.change.invoke(actions.archive, { id: gone.id, archived: true });
  const subjects = [timed, dated, undated, gone, { id: "missing" }].map(({ id }) => ({ kind: "todo_item", id }));
  const { fields } = presentationFormFields(todoManifest.presentation!.objects[0]!, "row")!;
  const { items } = await f.boundActions.invoke(todoPresentationActions.presentation, { subjects, fields: [...fields, "notes"] });
  assert.deepEqual(items.map(item => [item.state, item.values]), [["ok", { title: "call back", status: "doing", due_at: `${TODAY}T16:30` }],
    ["ok", { title: "send it", status: "open", due_at: TODAY }], ["ok", { title: "someday", status: "open" }], ["deleted", undefined], ["deleted", undefined]]);
  assert.deepEqual(items.map(item => item.revision), ["1", "1", "1", "0", "0"]);
  const many = Array.from({ length: 51 }, (_, at) => ({ kind: "todo_item", id: `t${at}` }));
  await assert.rejects(f.change.invoke(todoPresentationActions.presentation, { subjects: many, fields: ["title"] }), { code: "actions.input_invalid" });
  const stranger = { ...f.reader, permissions: ["todo:write"] };
  await assert.rejects(f.client.invoke(stranger, todoPresentationActions.overview, {}), { code: "actions.forbidden" });
  await assert.rejects(f.client.invoke(stranger, todoPresentationActions.presentation, { subjects: [subjects[0]!], fields: ["title"] }), { code: "actions.forbidden" });
});

test("122-2 the days ahead are told as far as the window goes, each to-do once by its nearest day; a window of today says nothing of tomorrow", async t => {
  const local = (day: number, hours = 0) => new Date(2026, 8, day, hours);
  const f = fixture(t, () => local(28, 10));
  await f.me.invoke(actions.create, { title: "周五交", due_date: "2026-10-02" });
  await f.me.invoke(actions.create, { title: "明天做，下周交", planned_date: "2026-09-29", due_date: "2026-10-05" });
  await f.me.invoke(actions.create, { title: "问王总", status: "waiting", waiting: { who: "王总", what: "回复", follow_up_on: "2026-09-30" } });
  await f.me.invoke(actions.create, { title: "下个月的", due_date: "2026-10-28" });
  await f.me.invoke(actions.create, { title: "没有日子" });
  const read = async (to: Date) => (await f.agent.invoke(actions.workEvents, { from: local(28).toISOString(), to: to.toISOString(), now: local(28, 10).toISOString() })).events;
  assert.deepEqual((await read(local(29))).map(event => event.title), []);
  const ahead = (await read(new Date(2026, 9, 12))).sort((a, b) => a.scheduled_at! < b.scheduled_at! ? -1 : 1);
  assert.deepEqual(ahead.map(event => [event.title, event.placement, event.needs_attention, new Date(event.scheduled_at!).getDate(), event.planned]), [["明天做，下周交", "today", false, 29, true], ["问王总", "today", false, 30, true], ["周五交", "today", false, 2, undefined]], "and whether that day is the one it is due");
});

test("122-2 a to-do is made from a work item with a day only when one was given, once a request, and is marked done and opened again from outside", async t => {
  const f = fixture(t), action = (id: string) => TODO_ALL_ACTIONS.find(one => one.capability_id === id)! as never;
  const make = (input: object) => f.me.invoke(action("todo.work-item.create"), input as never) as Promise<{ subject: { kind: string; id: string } }>;
  const plain = await make({ name: "订场地", request_id: "r-1" }), again = await make({ name: "订场地", request_id: "r-1" }), dated = await make({ name: "交押金", request_id: "r-2", date: "2026-10-02" });
  assert.deepEqual(again, plain);
  const item = async (id: string) => (await f.me.invoke(actions.get, { id })).item;
  assert.deepEqual([(await item(plain.subject.id)).due_date, (await item(dated.subject.id)).due_date], [null, "2026-10-02"], "no day given, none made up");
  const done = (completed: boolean) => f.me.invoke(action("todo.work-item.complete"), { subject: plain.subject, completed } as never);
  await done(true); assert.equal((await item(plain.subject.id)).status, "done");
  await done(false); assert.equal((await item(plain.subject.id)).status, "open");
  // Taken back, it is as it was: under way, repeating, and the next one it made is gone.
  const weekly = (await f.me.invoke(actions.create, { title: "周报", status: "doing", due_date: "2026-09-28", repeat: { every: 1, unit: "month", day: { on: "date", date: 28 } } })).item;
  const mark = (completed: boolean) => f.me.invoke(action("todo.work-item.complete"), { subject: { kind: "todo_item", id: weekly.id }, completed } as never), named = async () => (await f.me.invoke(actions.list, { view: "all" })).items.filter(one => one.title === "周报");
  await mark(true); assert.ok((await named()).every(one => one.id !== weekly.id) && (await named()).length === 1, "the next one was made");
  await mark(false); assert.deepEqual((await named()).map(one => [one.id, one.status]), [[weekly.id, "doing"]]);
  assert.deepEqual((await item(weekly.id)).repeat, weekly.repeat);
});

// specs/unified-input-voice K5 (UIV-13): what Todo's composer source (`todo.composer.pick@1`) offers for what was typed.
test("UIV-13 K5: ＋ offers only todos still to do, by title in any case, the ones due first, each pinned to the revision read", async t => {
  let at = Date.parse("2026-11-01T00:00:00Z");
  const f = fixture(t, () => new Date(at));
  const other = (await f.me.invoke(actions.create, { title: "Book the room" })).item;
  assert.ok(other.id);
  const done = (await f.me.invoke(actions.create, { title: "Review done", status: "done" })).item;
  assert.ok(done.id);
  await f.me.invoke(actions.create, { title: "Review cancelled", status: "cancelled" });
  const archived = (await f.me.invoke(actions.create, { title: "Review archived", status: "done" })).item;
  await f.me.invoke(actions.archive, { id: archived.id, archived: true });
  let soon = (await f.me.invoke(actions.create, { title: "review budget", due_date: "2026-11-12", due_time: "09:30" })).item;
  for (const notes of ["v2", "v3", "v4"]) soon = (await f.me.invoke(actions.update, { id: soon.id, notes })).item;
  assert.equal(soon.revision, 4);
  const sooner = (await f.me.invoke(actions.create, { title: "Reviewing plan", due_date: "2026-11-11", status: "doing" })).item;
  at = Date.parse("2026-11-05T00:00:00Z");
  const later = (await f.me.invoke(actions.create, { title: "Review the release notes" })).item;

  const found = (await f.me.invoke(actions.composerPick, { query: "  REVIEW ", limit: 10 })).items;
  assert.deepEqual(found.map(one => one.ref.subject.id), [sooner.id, soon.id, later.id], "finished, cancelled and archived ones are not offered; due first");
  assert.deepEqual(found[1], {
    ref: { subject: { kind: "todo_item", id: soon.id }, pin: { mode: "current", read_revision: "4" } },
    title: "review budget", hint: "2026-11-12 09:30",
  });
  assert.equal("hint" in found[2]!, false, "no due date, no hint");
  assert.equal((await f.me.invoke(actions.composerPick, { query: "", limit: 2 })).items.length, 2, "nothing typed: all still to do, up to the limit");
  assert.deepEqual((await f.me.invoke(actions.composerPick, { query: "nothing like it", limit: 10 })).items, []);
});

test("the directory lists active to-dos in the all view's order and never asks the person to act on someone else's turn", async t => {
  const home = mkdtempSync(join(tmpdir(), "todo-directory-"));
  const store = openTodoStore(home);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const handlers = createTodoActionHandlers(ownPartitionStores(run => run(store)));
  const id = todoManifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(todoManifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
      id, actions: todoManifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "todo", provider_id: id }, availability: { available: true } })),
      invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
    }],
  });
  const later = await boundActions.invoke(actions.create, { title: "Plan", due_date: "2026-09-13" });
  const waiting = await boundActions.invoke(actions.create, { title: "Reply", status: "waiting", due_date: "2026-09-12",
    waiting: { who: "Sam", what: "Review", follow_up_on: null } });
  const first = await boundActions.invoke(actions.create, { title: "Draft", important: true, status: "doing" });
  const done = await boundActions.invoke(actions.create, { title: "Done", status: "done" });
  await boundActions.invoke(actions.archive, { id: done.item.id, archived: true });
  await boundActions.invoke(actions.create, { title: "Cancelled", status: "cancelled" });
  await boundActions.invoke(actions.create, { title: "Sent", status: "done" });
  assert.deepEqual(await boundActions.invoke(actions.directoryList, { limit: 10 }), { tools: { page: "all", search: { key: "todo.chrome.search" },
      filters: [{ id: "view", label: { key: "todo.chrome.views-label" }, choices: [
        { value: "all", label: { key: "todo.view.all" } }, { value: "today", label: { key: "todo.date.today" } },
        { value: "waiting", label: { key: "todo.view.waiting" } }, { value: "unscheduled", label: { key: "todo.view.unscheduled" } },
        { value: "upcoming", label: { key: "todo.view.upcoming" } }, { value: "closed", label: { key: "todo.view.closed" } },
      ] }],
      add: { label: { key: "todo.intake.todo.verb" }, target: "intake", id: "todo" } },
    sections: [{ rows: [
      { id: first.item.id, title: "Draft", kind: "todo_item", state: "running" }, { id: later.item.id, title: "Plan", kind: "todo_item" }, { id: waiting.item.id, title: "Reply", kind: "todo_item" },
    ] }], more: 0 });
  const preview = await boundActions.invoke(actions.directoryList, { limit: 1 });
  assert.equal(preview.sections[0]?.rows.length, 1);
  assert.equal(preview.more, 2);
  const match = (view: string) => boundActions.invoke(actions.directoryList, { limit: 1, search: "Sam", filters: [{ id: "view", value: view }] });
  assert.deepEqual((await match("waiting")).sections.flatMap(group => group.rows.map(row => row.id)), [waiting.item.id]);
  assert.deepEqual((await match("closed")).sections, []);
});

test("Todo work events speak the reader's language and keep the person's own words", async t => {
  const HAN = /\p{Script=Han}/u;
  removeDefaultText();
  const restore = installTextForTest({ locale: "en", packs: [todoPack("zh"), todoPack("en")], owners: [pluginTextOwner(todoManifest)] });
  t.after(() => { restore(); removeDefaultText = installDefaultText(); });
  const now = new Date(2026, 8, 28, 10, 30);
  const f = fixture(t, () => now);
  const who = "王老师 <team> & co";
  const waiting = (await f.me.invoke(actions.create, { title: "Contract", due_date: "2026-09-28", status: "waiting", waiting: { who, what: "signature", follow_up_on: null } })).item;
  const overdue = (await f.me.invoke(actions.create, { title: "Report", due_date: "2026-09-20", due_time: "09:00" })).item;
  const planned = (await f.me.invoke(actions.create, { title: "Plan", planned_date: "2026-09-28" })).item;
  // Looks like an event, is not one: the words say "due today, still waiting", the fields carry no date and no waiting.
  const lookalike = (await f.me.invoke(actions.create, { title: "今天截止，还在等别人", notes: "约定今天跟进 张三" })).item;

  const { events } = await f.agent.invoke(actions.workEvents, { from: new Date(2026, 8, 28, 0, 0).toISOString(), to: new Date(2026, 8, 29, 0, 0).toISOString(), now: now.toISOString() });
  const byId = new Map(events.map(event => [event.subject.id, event]));
  assert.deepEqual([...byId.keys()].sort(), [waiting.id, overdue.id, planned.id].sort());
  assert.equal(byId.has(lookalike.id), false);

  const waitingEvent = byId.get(waiting.id)!;
  assert.ok(waitingEvent.summary.includes(who), `the person's words go in unchanged: ${waitingEvent.summary}`);
  for (const event of [byId.get(overdue.id)!, byId.get(planned.id)!]) {
    for (const words of [event.summary, event.content, event.open?.label ?? "", ...event.facts.flat()]) assert.equal(HAN.test(words), false, words);
  }
  assert.equal(byId.get(overdue.id)!.needs_attention, true);
  assert.notEqual(byId.get(overdue.id)!.summary, byId.get(planned.id)!.summary);
});

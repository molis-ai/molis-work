import { undoInput } from "./fixtures/declared-undo.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, bindActionClient, defineSubjectContextAction, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAINLINE_ARRANGE_PERMISSION, MAINLINE_CONTROL_PERMISSION, MAINLINE_PLACE_PERMISSION, MAINLINE_READ_PERMISSION, WORK_ITEM_KIND, mainlineActions, mainlineItemActions, type Mainline, type MainlineResult,
  type WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import { MAINLINE_HOME_TABLES, createItem, holdsBind } from "@molis-ai/molis-work-service-mainline";
import { fakeActionClient } from "@molis-ai/molis-work-test-kit";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { observationKeys, readRecords, snapshotText } from "@molis-ai/molis-work-service-observation";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { projectDeletedHooksFor } from "@molis-ai/molis-work-app-local-host/testing";
import { createLazyFileSecretStore, releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { BACKGROUND_PLUGIN_ID, backgroundPlugin, type BackgroundPlugin } from "./fixtures/home-background-plugin.js";
import { mainlineRig, notesPlugin } from "./fixtures/mainline-items-plugin.js";
import { observationBlock, observed } from "./fixtures/observation-block.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/*
 * Work items on the mainline (specs/work-mainline/contract-design.md §9, MLC-01–MLC-14): one person's container of work in one
 * project. The page, the Assistant and MCP call the same actions; a source is any plugin that declares `item` on a kind, here an
 * installed-style notes plugin the Host has never heard of.
 * QEA-148 checks the current public actions and the same store used by the merged Host.
 * QEA-194 covers default and explicit groups in create, convert, and complete/reopen.
 */

const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const person = (projectId: string, change: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId,
  permissions: [MAINLINE_READ_PERMISSION, MAINLINE_ARRANGE_PERMISSION, MAINLINE_PLACE_PERMISSION, "notes:read", "notes:write", "goals:read", "goals:write", "homebg:read"], ...change });
const noteSubjectView: ActionView = {
  ...defineSubjectContextAction("fixture.note.subject", "note", "Read note", []),
  provider: { provider_id: "fixture.notes", title: "Notes", kind: "plugin" },
  availability: { available: true },
};
const noteReaderClient = fakeActionClient({
  discover: async () => [noteSubjectView],
  invoke: async (_caller, _action, input) => {
    const id = (input as { subject_id: string }).subject_id;
    return { subject: { kind: "note", id }, revision: "1", title: id, content: "" };
  },
});
const executionCaller = (actorId: string, projectId: string): ActionExecutionContext => ({
  ...person(projectId, { actor_id: actorId }),
  beforeEffect: async () => {},
});

const groupOf = (mainline: Mainline, itemId: string) => mainline.groups.find(group => group.items.some(entry => entry.item_id === itemId))?.group_id;
const order = (mainline: Mainline, groupId: string) => mainline.groups.find(group => group.group_id === groupId)!.items.map(entry => [entry.item_id, entry.pinned]);

async function rigged(t: import("node:test").TestContext, background?: BackgroundPlugin) {
  const notes = notesPlugin();
  const rig = await mainlineRig(t, { notes, ...(background ? { background } : {}) }, ["A", "B"]);
  const a = rig.project("A"), client: ActionClient = rig.host.actionClient(a);
  const as = (caller: ActionCallContext) => bindActionClient(client, () => caller);
  return { ...rig, notes, client, me: as(person(a.project_id)), as, projectId: a.project_id };
}

test("MLC-01 the first read gives the three default groups and no items; a named item goes to the end of the first group", { timeout: 60_000 }, async t => {
  const { me } = await rigged(t);
  const first = await me.invoke(mainlineItemActions.read, {});
  assert.deepEqual(first.mainline.groups.map(group => [group.group_id, group.default, group.items.length]), [["now", "now", 0], ["next", "next", 0], ["waiting", "waiting", 0]]);
  assert.deepEqual([first.mainline.items, first.mainline.current, first.mainline.recent, first.mainline.completed_total], [[], null, [], 0]);
  assert.ok(first.mainline.groups.every(group => group.name === undefined), "a default group is named by its key, never by stored words");
  const one = await me.invoke(mainlineItemActions.create, { name: "  发布周报  " }), two = await me.invoke(mainlineItemActions.create, { name: "整理反馈" });
  assert.equal(one.item.name, "发布周报");
  assert.deepEqual(order(two.mainline, "now"), [[one.item.item_id, false], [two.item.item_id, false]]);
  const into = await me.invoke(mainlineItemActions.create, { name: "等回复", group_id: "waiting" });
  assert.equal(groupOf(into.mainline, into.item.item_id), "waiting");
  await assert.rejects(me.invoke(mainlineItemActions.create, { name: "x", from: { kind: "note", id: "n" } } as never), code("actions.input_invalid"), "one way of making an item at a time");
});

test("BL-b36-review-followups item revisions follow renames and conversion; empty names and repeated completion leave the line alone", { timeout: 60_000 }, async t => {
  const { me, notes } = await rigged(t);
  const { item } = await me.invoke(mainlineItemActions.create, { name: "初稿" });
  const item_id = item.item_id, read = () => me.invoke(mainlineItemActions.subject, { subject_id: item_id });
  const first = await read();
  for (const action of [
    () => me.invoke(mainlineItemActions.create, { name: "  " }),
    () => me.invoke(mainlineItemActions.create, { create_as: { kind: "note", name: "  " } }),
    () => me.invoke(mainlineItemActions.rename, { item_id, name: "  " }),
    () => me.invoke(mainlineItemActions.groups, { op: "add", name: "  " }),
  ]) await assert.rejects(action(), code("actions.input_invalid"));
  assert.deepEqual(notes.state.creates, []);
  assert.deepEqual(await read(), first);
  const other = await me.invoke(mainlineItemActions.create, { name: "另一件事项" });
  const moved = await me.invoke(mainlineItemActions.move, { item_id: other.item.item_id, group_id: "next", index: 0 });
  const unchanged = await me.invoke(mainlineItemActions.rename, { item_id, name: " 初稿 " });
  assert.equal(unchanged.mainline.revision, moved.mainline.revision, "AP-15: a trimmed, unchanged name does not bump the mainline arrangement revision");
  assert.deepEqual(await read(), first, "unrelated changes and a trimmed, unchanged name preserve this item's revision");
  await me.invoke(mainlineItemActions.rename, { item_id, name: "定稿" });
  const second = await read();
  assert.equal(second.title, "定稿");
  await me.invoke(mainlineItemActions.rename, { item_id, name: first.title });
  const third = await read();
  const converted = await me.invoke(mainlineItemActions.convert, { item_id, kind: "note" });
  const fourth = await read();
  assert.equal(fourth.title, first.title);
  assert.equal(new Set([first, second, third, fourth].map(subject => subject.revision)).size, 4);
  assert.deepEqual(await read(), fourth);
  const note = notes.state.notes.get(converted.item.source!.id)!;
  notes.state.notes.set(note.id, { ...note, title: "笔记里的新标题", revision: "2" });
  const editedSource = await read();
  assert.equal(editedSource.title, "笔记里的新标题");
  assert.notEqual(editedSource.revision, fourth.revision);
  const complete = (completed: boolean, id = item_id) => me.invoke(mainlineItemActions.complete, { item_id: id, completed });
  const done = (await complete(true)).mainline;
  assert.deepEqual(done.completed, [item_id]);
  assert.deepEqual((await complete(true)).mainline, done);
  const open = (await complete(false)).mainline;
  assert.deepEqual(open.completed, []);
  assert.deepEqual((await complete(false)).mainline, open);
  assert.deepEqual((await complete(true, "missing")).mainline, open);
  assert.deepEqual((await me.invoke(mainlineItemActions.read, {})).mainline, open);
});

test("MLC-02 MLC-03 moving, pinning and regrouping take effect at once and are kept; deleting a group gives its items to the one before it, none lost", { timeout: 60_000 }, async t => {
  const { me } = await rigged(t);
  const ids: string[] = [];
  for (const name of ["一", "二", "三"]) ids.push((await me.invoke(mainlineItemActions.create, { name })).item.item_id);
  let mainline = (await me.invoke(mainlineItemActions.read, {})).mainline;
  mainline = (await me.invoke(mainlineItemActions.move, { item_id: ids[2]!, group_id: "now", index: 0, pinned: true })).mainline;
  assert.deepEqual(order(mainline, "now"), [[ids[2], true], [ids[0], false], [ids[1], false]], "pinned first");
  mainline = (await me.invoke(mainlineItemActions.move, { item_id: ids[1]!, group_id: "now", index: 0 })).mainline;
  assert.deepEqual(order(mainline, "now"), [[ids[2], true], [ids[1], false], [ids[0], false]], "an unpinned item moves only among the unpinned");
  // `index` is the place in the group as it is listed, pinned ones and all.
  mainline = (await me.invoke(mainlineItemActions.move, { item_id: ids[1]!, group_id: "now", index: 2 })).mainline;
  assert.deepEqual(order(mainline, "now"), [[ids[2], true], [ids[0], false], [ids[1], false]]);
  mainline = (await me.invoke(mainlineItemActions.move, { item_id: ids[1]!, group_id: "now", index: 1 })).mainline;
  assert.deepEqual(order(mainline, "now"), [[ids[2], true], [ids[1], false], [ids[0], false]]);
  mainline = (await me.invoke(mainlineItemActions.move, { item_id: ids[0]!, group_id: "next", index: 5 })).mainline;
  assert.equal(groupOf(mainline, ids[0]!), "next");
  // Read again from the store: the order holds.
  assert.deepEqual((await me.invoke(mainlineItemActions.read, {})).mainline.groups, mainline.groups);

  // A group of the person's own, renamed, moved and deleted: its items go to the group before it.
  mainline = (await me.invoke(mainlineItemActions.groups, { op: "add", name: "本周", index: 1 })).mainline;
  const mine = mainline.groups[1]!.group_id;
  mainline = (await me.invoke(mainlineItemActions.groups, { op: "rename", group_id: mine, name: "这周" })).mainline;
  assert.deepEqual([mainline.groups[1]!.name, mainline.groups[1]!.default], ["这周", undefined]);
  mainline = (await me.invoke(mainlineItemActions.move, { item_id: ids[1]!, group_id: mine, index: 0 })).mainline;
  mainline = (await me.invoke(mainlineItemActions.groups, { op: "move", group_id: mine, index: 3 })).mainline;
  assert.equal(mainline.groups.at(-1)!.group_id, mine);
  mainline = (await me.invoke(mainlineItemActions.groups, { op: "delete", group_id: mine })).mainline;
  assert.equal(groupOf(mainline, ids[1]!), "waiting", "to the group before it");
  assert.equal(mainline.groups.flatMap(group => group.items).length, 3, "none lost");
  mainline = (await me.invoke(mainlineItemActions.groups, { op: "delete", group_id: "now" })).mainline;
  assert.equal(groupOf(mainline, ids[2]!), "next", "the first group's items go to the one after it");
  assert.deepEqual(order(mainline, "next")[0], [ids[2], true], "a pinned item stays ahead");
});

test("MLC-04 113 a write lands on the mainline as it stands: none asks for the revision read before, and an old one sent along refuses nothing", { timeout: 60_000 }, async t => {
  const { me } = await rigged(t);
  const { item, mainline: old } = await me.invoke(mainlineItemActions.create, { name: "一" });
  await me.invoke(mainlineItemActions.switch, { item_id: item.item_id });
  assert.notEqual((await me.invoke(mainlineItemActions.read, {})).mainline.revision, old.revision, "the line changed after it was read");
  // A caller still sending the revision it read earlier is not refused: the field is dropped before the handler (batch 113 W1-b).
  const moved = await me.invoke(mainlineItemActions.move, { expected_revision: old.revision, item_id: item.item_id, group_id: "next", index: 0 } as never) as MainlineResult;
  assert.equal(groupOf(moved.mainline, item.item_id), "next");
  const renamed = await me.invoke(mainlineItemActions.rename, { item_id: item.item_id, name: "二" });
  const added = await me.invoke(mainlineItemActions.groups, { op: "add", name: "x" });
  assert.equal(added.mainline.groups.at(-1)!.name, "x");
  const done = await me.invoke(mainlineItemActions.complete, { item_id: item.item_id, completed: true });
  assert.deepEqual(done.mainline.completed, [item.item_id]);
  assert.equal((await me.invoke(mainlineItemActions.subject, { subject_id: item.item_id })).title, "二");
  assert.notEqual(renamed.mainline.revision, done.mainline.revision, "each write still moves the revision a reader can compare");
  assert.deepEqual((await me.invoke(mainlineItemActions.read, {})).mainline, done.mainline);
});

test("QEA-149 113 a conversion takes the item as it stands: renamed in between, the Goal is made once under the current name and keeps what it held", { timeout: 60_000 }, async t => {
  const { me, notes } = await rigged(t);
  const original = await me.invoke(mainlineItemActions.create, { name: "旧名字" });
  notes.state.notes.set("held-note", { id: "held-note", title: "相关笔记", status: "open" });
  const held = { kind: "note", id: "held-note" };
  await me.invoke(mainlineItemActions.holdsBind, { subject: held, target: { kind: WORK_ITEM_KIND, id: original.item.item_id } });
  await me.invoke(mainlineItemActions.rename, { item_id: original.item.item_id, name: "当前事项的名字" });
  const request = { item_id: original.item.item_id, kind: "goal", request_id: "qea149-same-conversion" };
  const before = (await me.invoke(goalsActions.list, {})).goals;
  const converted = await me.invoke(mainlineItemActions.convert, request);
  assert.equal(converted.item.item_id, original.item.item_id);
  assert.equal(converted.item.source?.kind, "goal");
  const after = (await me.invoke(goalsActions.list, {})).goals;
  assert.equal(after.length, before.length + 1);
  assert.equal(after.find(goal => goal.goal_id === converted.item.source?.id)?.title, "当前事项的名字");
  assert.deepEqual((await me.invoke(mainlineItemActions.contents, { item_id: original.item.item_id })).held, [held]);
});

test("MLC-05 an object becomes an item read as the caller, once; 「建成」 asks its source; a kind without a declared source offers neither", { timeout: 60_000 }, async t => {
  const { me, as, projectId, notes } = await rigged(t);
  notes.state.notes.set("n1", { id: "n1", title: "笔记一", status: "open" });
  notes.state.memos.add("m1");
  const read = await me.invoke(mainlineItemActions.read, {});
  // In the order the project lists its installations (by install key, which is every plugin's UUID since decision 70).
  assert.deepEqual(read.sources, [{ kind: "goal", owner: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", create: true, next: true, complete: false }, { kind: "note", owner: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", create: true, next: true, complete: false }],
    "each declared kind, with what its source offers; Goals is one source among others");
  const reader = as(person(projectId, { permissions: [MAINLINE_READ_PERMISSION, MAINLINE_ARRANGE_PERMISSION, "notes:read"] }));
  assert.deepEqual((await reader.invoke(mainlineItemActions.read, {})).sources, [{ kind: "goal", owner: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", create: false, next: false, complete: false },
    { kind: "note", owner: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", create: false, next: true, complete: false }], "a part the caller cannot call is not offered; the kind still takes an existing object");
  const made = await me.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n1" } });
  assert.deepEqual([made.item.source, made.item.name], [{ kind: "note", id: "n1" }, undefined], "an object's item has no name of its own");
  const again = await me.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n1" }, group_id: "next" });
  assert.equal(again.item.item_id, made.item.item_id, "the same object gives back its item");
  assert.equal(again.mainline.groups.flatMap(group => group.items).length, 1);
  await assert.rejects(me.invoke(mainlineItemActions.create, { from: { kind: "note", id: "missing" } }), code("mainline.subject_unreadable"));
  await assert.rejects(me.invoke(mainlineItemActions.create, { from: { kind: "memo", id: "m1" } }), code("mainline.source_unavailable"), "a kind with no item source");
  await assert.rejects(me.invoke(mainlineItemActions.create, { create_as: { kind: "memo", name: "x" } }), code("mainline.source_unavailable"));
  // 「建成笔记」: the source makes the note as the caller, then it is an item.
  const built = await me.invoke(mainlineItemActions.create, { create_as: { kind: "note", name: "新笔记" } });
  assert.deepEqual(notes.state.creates.map(call => [call.name, call.audience]), [["新笔记", "user"]]);
  assert.deepEqual(built.item.source, { kind: "note", id: "note-1" });
  // 「变成笔记」: a light item becomes a note under its name and keeps what it holds.
  const light = await me.invoke(mainlineItemActions.create, { name: "先记下" });
  await me.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id: "n1" }, target: { kind: WORK_ITEM_KIND, id: light.item.item_id } });
  const converted = await me.invoke(mainlineItemActions.convert, { item_id: light.item.item_id, kind: "note" });
  assert.deepEqual([converted.item.name, converted.item.source, notes.state.notes.get(converted.item.source!.id)?.title], [undefined, { kind: "note", id: "note-2" }, "先记下"]);
  assert.deepEqual((await me.invoke(mainlineItemActions.contents, { item_id: light.item.item_id })).held, [{ kind: "note", id: "n1" }]);
});

const WINDOW = { from: "2026-11-14T00:00:00.000Z", to: "2026-11-21T00:00:00.000Z", now: "2026-11-15T10:00:00.000Z" };
const SOURCE = { surface: BACKGROUND_PLUGIN_ID, title: "示例", icon: "list" };
const task = (id: string, extra: Record<string, unknown> = {}) => ({ subject: { kind: "homebg_task", id }, title: `任务 ${id}`, state: "running", details: [], waiting: false,
  updated_at: "2026-11-15T08:00:00.000Z", executor: { kind: "plugin", label: "示例" }, serves: [], scope: "project", commands: [], decisions: [], open: null, ...extra });
const N1 = { kind: "note", id: "n1" }, T1 = { kind: "homebg_task", id: "t1" }, T2 = { kind: "homebg_task", id: "t2" };

test("every arranging change is put back exactly by the undo it gives, and refused once what it changed stands otherwise", { timeout: 60_000 }, async t => {
  const { me, as, notes, projectId } = await rigged(t), A = mainlineItemActions;
  for (const id of ["n1", "n2"]) notes.state.notes.set(id, { id, title: `笔记 ${id}`, status: "open" });
  // `was`: how an item was turned back is remembered apart from how the line stands.
  const shown = async () => { const { revision: _revision, ...mainline } = (await me.invoke(A.read, {})).mainline; return mainline; };
  const item = async (name: string) => (await me.invoke(A.create, { name })).item.item_id;
  const one = await item("一"), two = await item("二"), bound = (await me.invoke(A.create, { from: { kind: "note", id: "n2" } })).item.item_id;
  await me.invoke(A.move, { item_id: two, group_id: "next", index: 0, pinned: true });
  await me.invoke(A.switch, { item_id: two });
  await me.invoke(A.complete, { item_id: bound, completed: true });
  const group = (await me.invoke(A.groups, { op: "add", name: "以后" })).mainline.groups.at(-1)!.group_id, at = { kind: WORK_ITEM_KIND, id: one };
  const changes: Array<[string, () => Promise<{ undo?: unknown }>, () => Promise<unknown>]> = [
    ["create", () => me.invoke(A.create, { name: "三" }), async () => { const made = (await shown()).items.find(entry => entry.name === "三")!; await me.invoke(A.rename, { item_id: made.item_id, name: "四" }); }],
    ["rename", () => me.invoke(A.rename, { item_id: one, name: "改名" }), () => me.invoke(A.rename, { item_id: one, name: "又改" })],
    ["move", () => me.invoke(A.move, { item_id: two, group_id: "waiting", index: 0, pinned: false }), () => me.invoke(A.move, { item_id: two, group_id: "now", index: 0 })],
    ["done", () => me.invoke(A.complete, { item_id: two, completed: true }), () => me.invoke(A.complete, { item_id: two, completed: false })],
    ["reopened", () => me.invoke(A.complete, { item_id: bound, completed: false }), () => me.invoke(A.move, { item_id: bound, group_id: "waiting", index: 0 })],
    ["first", () => me.invoke(A.first, { subject: at }), () => me.invoke(A.first, { subject: { kind: WORK_ITEM_KIND, id: two } })],
    ["current", () => me.invoke(A.switch, { item_id: one }), () => me.invoke(A.switch, { item_id: null })],
    ["group added", () => me.invoke(A.groups, { op: "add", name: "新组" }), async () => me.invoke(A.groups, { op: "rename", group_id: (await shown()).groups.at(-1)!.group_id, name: "旧组" })],
    ["group renamed", () => me.invoke(A.groups, { op: "rename", group_id: "now", name: "手上" }), () => me.invoke(A.groups, { op: "rename", group_id: "now", name: "眼前" })],
    ["group moved", () => me.invoke(A.groups, { op: "move", group_id: group, index: 0 }), () => me.invoke(A.groups, { op: "move", group_id: group, index: 1 })],
    ["group deleted", () => me.invoke(A.groups, { op: "delete", group_id: "now" }), () => me.invoke(A.move, { item_id: two, group_id: "waiting", index: 0 })],
    ["put in", () => me.invoke(A.holdsBind, { subject: N1, target: at }), () => me.invoke(A.holdsRelease, { subject: N1, target: at })],
    ["detached", () => me.invoke(A.detach, { item_id: bound }), () => me.invoke(A.rename, { item_id: bound, name: "别的" })],
  ];
  for (const [what, change, later] of changes) {
    const before = await shown(), heldBefore = (await me.invoke(A.holdsList, { subject: N1 })).targets;
    const { undo } = await change();
    assert.ok(undo, `${what} says how it is put back`);
    assert.notDeepEqual([await shown(), (await me.invoke(A.holdsList, { subject: N1 })).targets], [before, heldBefore], what);
    await me.invoke(A.revert, { changes: undo as never });
    assert.deepEqual([await shown(), (await me.invoke(A.holdsList, { subject: N1 })).targets], [before, heldBefore], `${what} is put back`);
    const again = (await change()).undo;
    await later();
    const stands = await shown();
    await assert.rejects(me.invoke(A.revert, { changes: again as never }), code("mainline.conflict"), `${what} changed since`);
    assert.deepEqual(await shown(), stands, `${what}: a refused undo leaves the later change`);
  }
  assert.equal((await me.invoke(A.rename, { item_id: one, name: (await shown()).items.find(entry => entry.item_id === one)!.name! })).undo, undefined, "nothing changed, nothing to put back");
  // What a source would make with the item is not the mainline's to take back: an Agent asks for that by itself.
  const agent = as(person(projectId, { audience: "agent", principal: { kind: "assistant" } }));
  await assert.rejects(agent.invoke(A.create, { create_as: { kind: "note", name: "新笔记" } }), code("actions.input_invalid"));
});

test("MLC-06 putting in and taking out change only the relation; removing an item deletes neither what it held nor its source", { timeout: 60_000 }, async t => {
  const { me, notes } = await rigged(t);
  for (const id of ["n1", "n2"]) notes.state.notes.set(id, { id, title: `笔记 ${id}`, status: "open" });
  const light = (await me.invoke(mainlineItemActions.create, { name: "收拾" })).item, from = (await me.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n2" } })).item;
  const at = { kind: WORK_ITEM_KIND, id: light.item_id };
  const before = (await me.invoke(mainlineItemActions.read, {})).mainline.revision;
  assert.deepEqual((await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: at })).targets, [at]);
  const held = (await me.invoke(mainlineItemActions.read, {})).mainline.revision;
  assert.notEqual(held, before, "a page that shows what it holds learns that it changed");
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: at }), { targets: [at] }, "twice is once");
  assert.equal((await me.invoke(mainlineItemActions.read, {})).mainline.revision, held, "and the second time nothing changed");
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsList, { subject: N1 }), { targets: [at] });
  assert.deepEqual((await me.invoke(mainlineItemActions.holdsRelease, { subject: N1, target: at })).targets, []);
  assert.ok(notes.state.notes.has("n1"), "taken out, not deleted");
  await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: at });
  // A removal is taken back whole: the item, its place, its pin and what it held; its undo is the one it declares.
  await me.invoke(mainlineItemActions.move, { item_id: light.item_id, group_id: "waiting", index: 0, pinned: true });
  const arranged = (await me.invoke(mainlineItemActions.read, {})).mainline, removed = await me.invoke(mainlineItemActions.remove, { item_id: light.item_id });
  assert.equal(removed.mainline.items.some(item => item.item_id === light.item_id), false);
  const back = (await me.invoke(mainlineItemActions.restore, undoInput(mainlineItemActions.remove, mainlineItemActions.restore, removed))).mainline;
  assert.deepEqual([back.items, back.groups], [arranged.items, arranged.groups]);
  assert.deepEqual((await me.invoke(mainlineItemActions.contents, { item_id: light.item_id })).held, [N1]);
  await assert.rejects(me.invoke(mainlineItemActions.restore, { item_id: light.item_id }), code("mainline.item_missing"), "nothing is taken back twice");
  // An object that became another item meanwhile stays that item.
  await me.invoke(mainlineItemActions.remove, { item_id: from.item_id });
  const again = (await me.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n2" } })).item;
  await assert.rejects(me.invoke(mainlineItemActions.restore, { item_id: from.item_id }), code("mainline.conflict"));
  await me.invoke(mainlineItemActions.remove, { item_id: again.item_id });
  await me.invoke(mainlineItemActions.remove, { item_id: light.item_id });
  assert.deepEqual([notes.state.notes.has("n1"), notes.state.notes.has("n2")], [true, true], "neither what it held nor its source");
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsList, { subject: N1 }), { targets: [] }, "the relation went with the item");
  await assert.rejects(me.invoke(mainlineItemActions.contents, { item_id: light.item_id }), code("mainline.item_missing"));
  // 「新建一件放进去」: a light item made around the object.
  const made = await me.invoke(mainlineItemActions.holdsCreate, { subject: N1, name: "新的一件" });
  assert.equal(made.targets.length, 1);
  assert.deepEqual((await me.invoke(mainlineItemActions.contents, { item_id: made.targets[0]!.id })).held, [N1]);
  // 「转成别的…」 pressed again after a lost answer is the same request: one item. Another request makes another.
  const ask = (request_id: string) => me.invoke(mainlineItemActions.holdsCreate, { subject: N1, name: "转成的一件", request_id });
  const first = (await ask("r-1")).targets[0]!.id;
  assert.equal((await ask("r-1")).targets[0]!.id, first);
  assert.notEqual((await ask("r-2")).targets[0]!.id, first);
  assert.equal((await me.invoke(mainlineItemActions.holdsList, { subject: N1 })).targets.length, 3);
});

test("MLC-07 the store keeps names, references and the arrangement only: no object's title, state or body", { timeout: 60_000 }, async t => {
  const { me, notes, home } = await rigged(t);
  notes.state.notes.set("n1", { id: "n1", title: "只在插件里的标题", status: "review", due_at: "2027-03-09T09:00:00.000Z" });
  notes.state.related.set("n1", [{ kind: "memo", id: "m1" }]);
  const { item } = await me.invoke(mainlineItemActions.create, { from: N1 });
  const light = (await me.invoke(mainlineItemActions.create, { name: "我自己起的名字" })).item;
  await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: { kind: WORK_ITEM_KIND, id: light.item_id } });
  await me.invoke(mainlineActions.line, { ...WINDOW, item: item.item_id });
  withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ writer: db }) => {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'mainline_%' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name);
    assert.deepEqual(tables, ["mainline_arrangements", "mainline_holds", "mainline_intents", "mainline_items", "mainline_links", "mainline_suggestions"]);
    const columns = tables.flatMap(table => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(column => column.name));
    assert.deepEqual(columns.filter(name => /title|status|state|body|content|summary|due|next/u.test(name)), [], "no column for anything the owner keeps");
    const dump = JSON.stringify(tables.map(table => db.prepare(`SELECT * FROM ${table}`).all()));
    assert.ok(dump.includes("我自己起的名字") && dump.includes("\"n1\""), "a light item's name and the references are there");
    for (const words of ["只在插件里的标题", "正文", "review", "2027-03-09", "m1"]) assert.ok(!dump.includes(words), `nothing of the object: ${words}`);
  });
});

test("MLC-08 another person's item, another project's item and an object the caller cannot read are refused, each with a diagnostic row", { timeout: 60_000 }, async t => {
  const { me, as, host, projectId, project, notes } = await rigged(t);
  notes.state.notes.set("n1", { id: "n1", title: "笔记一", status: "open" });
  const { item, mainline } = await me.invoke(mainlineItemActions.create, { name: "我的" });
  const at = { kind: WORK_ITEM_KIND, id: item.item_id };
  const someone = as(person(projectId, { actor_id: "someone-else" }));
  assert.deepEqual((await someone.invoke(mainlineItemActions.read, {})).mainline.items, [], "each person has a mainline of their own");
  await assert.rejects(someone.invoke(mainlineItemActions.contents, { item_id: item.item_id }), code("mainline.item_missing"));
  await assert.rejects(someone.invoke(mainlineItemActions.holdsBind, { subject: N1, target: at }), code("mainline.item_missing"));
  await assert.rejects(someone.invoke(mainlineItemActions.switch, { item_id: item.item_id }), code("mainline.item_missing"));
  await assert.rejects(someone.invoke(mainlineItemActions.subject, { subject_id: item.item_id }), code("mainline.item_missing"));
  const b = project("B"), there = bindActionClient(host.actionClient(b), () => person(b.project_id));
  await assert.rejects(there.invoke(mainlineItemActions.contents, { item_id: item.item_id }), code("mainline.item_missing"));
  await assert.rejects(there.invoke(mainlineItemActions.rename, { item_id: item.item_id, name: "改" }), code("mainline.item_missing"));
  await assert.rejects(me.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id: "nobody-reads-this" }, target: at }), code("mainline.subject_unreadable"));
  await assert.rejects(me.invoke(mainlineItemActions.holdsBind, { subject: at, target: at }), code("actions.input_invalid"), "an item does not hold an item");
  const unread = as(person(projectId, { permissions: [MAINLINE_READ_PERMISSION, MAINLINE_ARRANGE_PERMISSION] }));
  await assert.rejects(unread.invoke(mainlineItemActions.create, { from: N1 }), code("mainline.subject_unreadable"), "a caller without the owner's grant reads nothing");
  await assert.rejects(as(person(projectId, { audience: "workflow", principal: { kind: "workflow", workflow_id: "test-workflow" } })).invoke(mainlineItemActions.move, { item_id: item.item_id, group_id: "next", index: 0 }),
    code("actions.forbidden"), "a workflow does not arrange anyone's mainline");
  assert.deepEqual((await me.invoke(mainlineItemActions.read, {})).mainline, mainline, "nothing changed");
  const rows = host.callLog!.list(projectId).filter(row => row.capability_id.startsWith("mainline."));
  for (const [capability, expected] of [["mainline.items.contents", "mainline.item_missing"], ["mainline.holds.bind", "mainline.item_missing"], ["mainline.switch", "mainline.item_missing"],
    ["mainline.holds.bind", "mainline.subject_unreadable"], ["mainline.items.create", "mainline.subject_unreadable"], ["mainline.items.move", "actions.forbidden"]] as const) {
    assert.ok(rows.some(row => row.capability_id === capability && !row.ok && row.code === expected), `a row for ${capability} refused with ${expected}: ${JSON.stringify(rows.map(row => [row.capability_id, row.code, row.actor_id]))}`);
  }
  assert.ok(host.callLog!.list(b.project_id).some(row => row.capability_id === "mainline.items.rename" && row.code === "mainline.item_missing"), "and in the other project");
  assert.ok(!JSON.stringify(host.callLog!.list(projectId)).includes("笔记一"));
});

test("MLC-09 MLC-10 an installed plugin's object is an item with its next step; a line read for the item gives its events, held objects with a time role and the step first ahead", { timeout: 60_000 }, async t => {
  const background = backgroundPlugin(() => ({ source: SOURCE, tasks: [] }));
  const { me, notes } = await rigged(t, background);
  notes.state.notes.set("n1", { id: "n1", title: "发布说明", status: "open" });
  notes.state.notes.set("n2", { id: "n2", title: "要交的稿", status: "open", due_at: "2026-11-17T09:00:00.000Z" });
  notes.state.notes.set("n3", { id: "n3", title: "开过的会", status: "done", happened_at: "2026-11-14T15:00:00.000Z" });
  notes.state.notes.set("n4", { id: "n4", title: "等你验收", status: "review" });
  notes.state.notes.set("n5", { id: "n5", title: "没有时间的", status: "open" });
  notes.state.next.set("n1", { text: "写完第二节", waiting_on: "等设计稿" });
  notes.state.related.set("n1", [{ kind: "homebg_item", id: "release" }]);
  background.state.events = () => ({ source: SOURCE, events: [
    { event_id: "e-in", subject: { kind: "homebg_item", id: "release" }, title: "说明上线", summary: "", content: "", facts: [], category: "personal", placement: "active", occurred_at: "2026-11-15T09:00:00.000Z", needs_attention: false, open: null },
    { event_id: "e-out", subject: { kind: "homebg_item", id: "elsewhere" }, title: "别的事", summary: "", content: "", facts: [], category: "personal", placement: "active", occurred_at: "2026-11-15T09:00:00.000Z", needs_attention: false, open: null },
  ] });
  const { item } = await me.invoke(mainlineItemActions.create, { from: N1 });
  for (const id of ["n2", "n3", "n4", "n5"]) await me.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id }, target: { kind: WORK_ITEM_KIND, id: item.item_id } });
  const values = notes.state.valuesCalls;
  const line = await me.invoke(mainlineActions.line, { ...WINDOW, item: item.item_id });
  const shown = (event: WorkLineEvent) => [event.wing, event.subject.id, event.suggestion ? "suggestion" : event.title, event.waiting];
  assert.deepEqual(line.events.map(shown), [
    ["done", "n3", "开过的会", false],
    ["now", "n4", "等你验收", true], ["now", "release", "说明上线", false],
    ["next", "n1", "suggestion", false], ["next", "n2", "要交的稿", false],
  ], "the event of what the source relates, three held objects by their time roles, the source's next step first ahead; nothing outside the item, nothing without a time");
  assert.deepEqual(line.events.find(event => event.suggestion)!.suggestion, { text: "写完第二节", waiting_on: "等设计稿" });
  assert.equal(notes.state.valuesCalls - values, 1, "held objects read once per kind");
  assert.equal(notes.state.nextCalls, 1);
  assert.deepEqual(line.issues, []);
  // The whole line has no item to scope it: the other event is there, the held objects and the suggestion are not.
  const whole = await me.invoke(mainlineActions.line, WINDOW);
  assert.deepEqual(whole.events.map(event => event.subject.id).sort(), ["elsewhere", "release"]);
  // A light item has no source to ask; its line is what it holds. None of this asked Goals for anything.
  const light = (await me.invoke(mainlineItemActions.create, { name: "空的" })).item;
  assert.deepEqual((await me.invoke(mainlineActions.line, { ...WINDOW, item: light.item_id })).events, []);
  await assert.rejects(me.invoke(mainlineActions.line, { ...WINDOW, item: "no-such-item" }), code("mainline.item_missing"));
});

test("MLC-11 MLC-14 placing a task into an item, into another, or into none changes only what holds it; the task runs on; an item reads by its name", { timeout: 60_000 }, async t => {
  const background = backgroundPlugin(() => ({ source: SOURCE, tasks: [task("t1", { serves: [N1] })] }));
  background.state.serves.set("t1", [N1]);
  const { me, notes, client, projectId } = await rigged(t, background);
  notes.state.notes.set("n1", { id: "n1", title: "笔记一", status: "open" });
  const one = (await me.invoke(mainlineItemActions.create, { name: "第一件" })).item, two = (await me.invoke(mainlineItemActions.create, { from: N1 })).item;
  const place = async (item: unknown) => { const { undo: _undo, ...placed } = await me.invoke(mainlineActions.place, { task: T1, item } as never) as { undo?: unknown }; return placed; };
  assert.deepEqual(await place({ kind: "item", item_id: one.item_id }), { task: T1, serves: [N1], items: [{ kind: WORK_ITEM_KIND, id: one.item_id }] });
  assert.deepEqual(await place({ kind: "item", item_id: two.item_id }), { task: T1, serves: [N1], items: [{ kind: WORK_ITEM_KIND, id: two.item_id }] }, "into another: only that one");
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsList, { subject: T1 }), { targets: [{ kind: WORK_ITEM_KIND, id: two.item_id }] });
  assert.deepEqual((await me.invoke(mainlineItemActions.contents, { item_id: one.item_id })).held, []);
  assert.deepEqual(await place({ kind: "none" }), { task: T1, serves: [N1], items: [] });
  assert.deepEqual([background.state.stops, background.state.servesCalls.filter(call => call.role !== "list")], [[], []], "the task was not stopped, redone or re-placed");
  assert.deepEqual((await typedActionClient(client).invoke(person(projectId), mainlineActions.tasks, {})).tasks.map(row => [row.subject.id, row.state]), [["t1", "running"]]);
  // Placed elsewhere after its item was removed, the task has that one place: undoing the removal does not give it a second one.
  await place({ kind: "item", item_id: one.item_id });
  const removed = await me.invoke(mainlineItemActions.remove, { item_id: one.item_id });
  await place({ kind: "item", item_id: two.item_id });
  await me.invoke(mainlineItemActions.restore, undoInput(mainlineItemActions.remove, mainlineItemActions.restore, removed));
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsList, { subject: T1 }), { targets: [{ kind: WORK_ITEM_KIND, id: two.item_id }] });
  await assert.rejects(place({ kind: "item" }), code("actions.input_invalid"));
  await assert.rejects(place({ kind: "item", item_id: "nope" }), code("mainline.item_missing"));
  await assert.rejects(me.invoke(mainlineActions.place, { task: { kind: "homebg_task", id: "not-on-my-table" }, item: { kind: "none" } } as never), { code: "homebg.task_missing" });
  // MLC-14: an item as a subject reads by its name; one an object became, by the object's title as the caller reads it.
  assert.equal((await me.invoke(mainlineItemActions.subject, { subject_id: one.item_id })).title, "第一件");
  assert.equal((await me.invoke(mainlineItemActions.subject, { subject_id: two.item_id })).title, "笔记一");
  assert.equal((await me.invoke(mainlineActions.open, { subject: { kind: WORK_ITEM_KIND, id: one.item_id } })).title, "第一件", "found by kind like any object");
});

test("B36F-06 S-mainline-own-line: failed or unauthorized task placement retains the original item", { timeout: 60_000 }, async t => {
  const background = backgroundPlugin(() => ({ source: SOURCE, tasks: [task(T1.id, { serves: [N1] })] }));
  background.state.serves.set(T1.id, [N1]);
  const { me, as, home, projectId } = await rigged(t, background);
  const { item: from } = await me.invoke(mainlineItemActions.create, { name: "原事项" });
  const { item: destination } = await me.invoke(mainlineItemActions.create, { name: "目标事项" });
  await me.invoke(mainlineActions.place, { task: T1, item: { kind: "item", item_id: from.item_id } });
  // MR21-04: an unavailable destination is refused before the task's owner records the event.
  await assert.rejects(me.invoke(mainlineActions.place, { task: T1, to: { kind: "none" }, item: { kind: "item", item_id: "missing" } }), code("mainline.item_missing"));
  assert.deepEqual(background.state.serves.get(T1.id), [N1], "a combined request the item refuses leaves the task's event as it was");
  const onlyEvent = as(person(projectId, { permissions: [MAINLINE_PLACE_PERMISSION, "homebg:read"] }));
  await assert.rejects(onlyEvent.invoke(mainlineActions.place, { task: T1, to: { kind: "none" }, item: { kind: "none" } }), code("actions.forbidden"));
  assert.deepEqual(background.state.serves.get(T1.id), [N1], "the denied combined request never changes the task owner's relation");
  const withdrawn = as(person(projectId, { validate_permissions: permissions => {
    if (permissions.includes(MAINLINE_ARRANGE_PERMISSION)) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" });
  } }));
  await assert.rejects(withdrawn.invoke(mainlineActions.place, { task: T1, item: { kind: "none" } }), code("actions.forbidden"));
  const combined = { task: T1, to: { kind: "none" }, item: { kind: "none" } } as const;
  await assert.rejects(withdrawn.invoke(mainlineActions.place, combined), code("actions.forbidden"));
  const withdrawnAtOwner = as(person(projectId, { assert_authority_current: (ref, permissions) => {
    if (ref?.capability_id === "homebg.serves.release" && permissions?.includes(MAINLINE_ARRANGE_PERMISSION)) {
      throw new ActionError("actions.forbidden", "withdrawn at owner", { text_key: "" });
    }
  } }));
  await assert.rejects(withdrawnAtOwner.invoke(mainlineActions.place, combined), code("actions.forbidden"));
  await assert.rejects(me.invoke(mainlineActions.place, { ...combined, item: { kind: "item" } }), code("actions.input_invalid"));
  assert.ok(background.state.servesCalls.every(call => call.role === "list"), "the owner never handles a denied write");
  assert.deepEqual(background.state.serves.get(T1.id), [N1], "the original event is kept");
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsList, { subject: T1 }), { targets: [{ kind: WORK_ITEM_KIND, id: from.item_id }] });
  assert.deepEqual((await onlyEvent.invoke(mainlineActions.place, { task: T1, to: { kind: "none" } })).serves, []);

  // SLIM-20-L1-held: both placement forms accept the 501st distinct object.
  const seeded = Array.from({ length: 500 }, (_, i) => ({ kind: "note", id: `fixture-${String(i).padStart(3, "0")}` }));
  const seededPorts = { homeDirectory: home, declarations: async () => [], now: () => "2000-01-01T00:00:00.000Z" };
  const seededCaller = executionCaller(LOCAL_PERSON_ACTOR_ID, projectId);
  const destinationTarget = { kind: WORK_ITEM_KIND, id: destination.item_id };
  for (const subject of seeded) await holdsBind(seededCaller, noteReaderClient, seededPorts, { subject, target: destinationTarget });
  const item = { kind: "item", item_id: destination.item_id } as const;
  const target = { kind: WORK_ITEM_KIND, id: destination.item_id };
  const { undo: placedBack, ...placed } = await me.invoke(mainlineActions.place, { task: T1, item });
  assert.deepEqual(placed, { task: T1, serves: [], items: [target] });
  assert.equal(placedBack?.length, 1);
  await me.invoke(mainlineActions.place, { task: T1, item: { kind: "item", item_id: from.item_id } });
  const event = { kind: "homebg_item", id: `from-${T1.id}` };
  const both = await me.invoke(mainlineActions.place, { task: T1, to: { kind: "new_event" }, item });
  assert.deepEqual([both.serves, both.items], [[event], [target]]);
  assert.deepEqual(background.state.serves.get(T1.id), [event]);
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsList, { subject: T1 }), { targets: [target] });

  const query = { item_id: destination.item_id, page_size: 250 };
  const first = await me.invoke(mainlineItemActions.contents, query);
  assert.deepEqual(first.held, seeded.slice(0, 250));
  assert.ok(first.next_cursor);
  const next = { ...query, cursor: first.next_cursor, page_size: 251 };
  const other = as(person(projectId, { actor_id: "someone-else" }));
  await assert.rejects(other.invoke(mainlineItemActions.contents, next), code("mainline.item_missing"));
  const last = await me.invoke(mainlineItemActions.contents, next);
  assert.deepEqual(last.held, [...seeded.slice(250), T1]);
  assert.equal(last.next_cursor, null);
  const whole = await me.invoke(mainlineItemActions.contents, { ...query, page_size: 501 });
  assert.deepEqual(whole.held, [...seeded, T1]);
  assert.equal(whole.next_cursor, null);
});

test("MLC-12 putting in, moving, switching and completing each leave one work record with the actor and the item, and no object's body; the contract has no status flow, assignee, due or comment", { timeout: 60_000 }, async t => {
  const { me, host, home, notes, projectId } = await rigged(t);
  notes.state.notes.set("n1", { id: "n1", title: "只在插件里的标题", status: "open" });
  const { item } = await me.invoke(mainlineItemActions.create, { name: "一件" });
  await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: { kind: WORK_ITEM_KIND, id: item.item_id } });
  const moved = await me.invoke(mainlineItemActions.move, { item_id: item.item_id, group_id: "next", index: 0 });
  await me.invoke(mainlineItemActions.switch, { item_id: item.item_id });
  await me.invoke(mainlineItemActions.complete, { item_id: item.item_id, completed: true });
  assert.ok(moved);
  const layer = host.observation!.layer; layer.flush();
  const keys = observationKeys(createLazyFileSecretStore(home), () => true), db = observationBlock(t, home, () => layer)();
  const kept = (record: { evidence: readonly { role: string; ref: { kind: string; digest?: string } }[] }) => record.evidence
    .map(entry => entry.ref.kind === "snapshot" ? snapshotText(db, keys, entry.ref.digest!) ?? "" : "").join("\n");
  const records = observed(layer, db => readRecords(db, { limit: 5000 }))!.value.filter(record => record.fact === "action.call" && String(record.detail.action).startsWith("mainline.")
    && record.project_id === projectId);
  for (const action of ["mainline.holds.bind", "mainline.items.move", "mainline.switch", "mainline.items.complete"]) {
    const mine = records.filter(record => record.detail.action === action);
    assert.equal(mine.length, 1, `one record for ${action}`);
    assert.equal(mine[0]!.actor.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal(mine[0]!.outcome, "succeeded");
    assert.ok(kept(mine[0]!).includes(item.item_id), `${action} names the item`);
  }
  const all = JSON.stringify(records) + records.map(kept).join("\n");
  assert.ok(!all.includes("只在插件里的标题") && !all.includes("正文"), "no object's title or body");
  // MLN-22: the contract carries no status flow, assignee, due date or comments.
  const shapes = JSON.stringify(Object.values(mainlineItemActions).map(definition => [definition.action.input_schema, definition.action.output_schema]));
  for (const field of ["status", "assignee", "owner_id", "due", "deadline", "comment", "priority"]) assert.ok(!shapes.includes(`"${field}`), `no ${field}`);
});

test("MLC-13 a 「建成」 retried under the same request makes one object; two asked in one operation make two; a next step that starts another provider's action is refused; counts come from one task read", { timeout: 60_000 }, async t => {
  const background = backgroundPlugin(() => ({ source: SOURCE, tasks: [task("t1", { serves: [N1], waiting: true, state: "waiting" }), task("t2"), task("t3")] }));
  for (const id of ["t1", "t2", "t3"]) background.state.serves.set(id, id === "t1" ? [N1] : []);
  const { me, as, notes, projectId } = await rigged(t, background);
  notes.state.notes.set("n1", { id: "n1", title: "笔记一", status: "open" });
  // The @1 source schema counts Unicode code points; these 63 fit its 120-character limit.
  const name = " " + "𠮷".repeat(61) + " ";
  // A source may have committed under the original @1 key before the caller received its reply.
  const originalKey = "mainline:" + createHash("sha256").update(JSON.stringify([LOCAL_PERSON_ACTOR_ID, projectId, "r-1", "note", "name", name])).digest("hex").slice(0, 40);
  const request = { create_as: { kind: "note", name }, request_id: "r-1" };
  notes.state.failAfterCreate = true;
  await assert.rejects(me.invoke(mainlineItemActions.create, request), code("notes.lost"));
  assert.equal((await me.invoke(mainlineItemActions.read, {})).mainline.items.length, 0, "nothing on the mainline after the lost answer");
  const retried = await me.invoke(mainlineItemActions.create, request);
  assert.deepEqual([retried.item.source, notes.state.made.size], [{ kind: "note", id: "note-1" }, 1], "the same object, made once");
  assert.deepEqual(notes.state.creates.map(call => [call.name, call.request_id]), [[name, originalKey], [name, originalKey]]);
  // One operation (one call id) asking for two different objects gets two.
  const operation = as(person(projectId, { call_id: "one-operation" }));
  const a = await operation.invoke(mainlineItemActions.create, { create_as: { kind: "note", name: "甲" } }), b = await operation.invoke(mainlineItemActions.create, { create_as: { kind: "note", name: "乙" } });
  assert.notEqual(a.item.source!.id, b.item.source!.id);
  // A conversion whose source has already committed can race a later arrangement edit.
  const light = await me.invoke(mainlineItemActions.create, { name: "先记下" });
  const beforeConversion = notes.state.made.size;
  const created = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  notes.state.afterCreate = () => { created.resolve(); return finish.promise; };
  const pending = me.invoke(mainlineItemActions.convert, { item_id: light.item.item_id, kind: "note", request_id: "c-1" });
  try {
    await Promise.race([created.promise, pending.then(() => assert.fail("the source must be held before the arrangement changes"))]);
    assert.equal(notes.state.made.size, beforeConversion + 1);
    await assert.rejects(me.invoke(mainlineItemActions.rename, { item_id: light.item.item_id, name: "不能假称已保存" }), code("mainline.conflict"));
    await assert.rejects(me.invoke(mainlineItemActions.convert, { item_id: light.item.item_id, kind: "goal" }), code("mainline.conflict"));
    assert.equal((await me.invoke(goalsActions.list, {})).goals.length, 0);
    await me.invoke(mainlineItemActions.move, { item_id: light.item.item_id, group_id: "next", index: 0 });
  } finally {
    notes.state.afterCreate = undefined;
    finish.resolve();
  }
  // Batch 113: the move made meanwhile no longer refuses the conversion; both land, and the source made the one note.
  const converted = await pending;
  assert.equal(notes.state.made.size, beforeConversion + 1, "the note made while the line moved is the one the item became");
  assert.equal(notes.state.notes.get(converted.item.source!.id)!.title, "先记下");
  assert.equal(groupOf(converted.mainline, light.item.item_id), "next", "the move made meanwhile stands");

  for (const nextKey of ["retry", "other"]) {
    const candidate = await me.invoke(mainlineItemActions.create, { name: "回执丢失" });
    const before = notes.state.made.size;
    notes.state.failAfterCreate = true;
    const request = { kind: "note", item_id: candidate.item.item_id, request_id: "retry" };
    await assert.rejects(me.invoke(mainlineItemActions.convert, request), code("notes.lost"));
    const result = await me.invoke(mainlineItemActions.convert, { ...request, request_id: nextKey });
    assert.equal(notes.state.made.size, before + 1);
    assert.equal(notes.state.notes.get(result.item.source!.id)?.title, "回执丢失");
  }

  // A next step whose `start` names another provider's action is not shown; the line says so.
  const n1 = (await me.invoke(mainlineItemActions.create, { from: N1 })).item;
  notes.state.next.set("n1", { text: "去别处开工", start: { action: { capability_id: "goals.list", provider_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" }, input: {} } });
  const line = await me.invoke(mainlineActions.line, { ...WINDOW, item: n1.item_id });
  assert.deepEqual(line.events.filter(event => event.suggestion), []);
  assert.deepEqual(line.issues.map(issue => [issue.source.capability_id, issue.code]), [["notes.items.next", "mainline.owner_answer_invalid"]]);

  // Counts: t1 serves the note an item became, t2 is held by it, t3 by nothing; one read of the task table for all of it.
  await me.invoke(mainlineActions.place, { task: T2, item: { kind: "item", item_id: n1.item_id } } as never);
  const calls = background.state.calls.length;
  const read = await me.invoke(mainlineItemActions.read, { counts: true });
  assert.equal(background.state.calls.length - calls, 1, "the task table read once");
  assert.deepEqual(read.counts!.items[n1.item_id], { waiting: 1, running: 1 });
  const group = read.mainline.groups.find(entry => entry.items.some(item => item.item_id === n1.item_id))!.group_id;
  assert.deepEqual(read.counts!.groups[group], { waiting: 1, running: 1 });
  assert.equal((await me.invoke(mainlineItemActions.read, {})).counts, undefined, "no counts unless asked");

  // MLN-09: what its own plugin calls done is said with the counts, until the person puts the matter away; nothing else about it changes.
  assert.deepEqual(read.counts!.done, []);
  notes.state.notes.get("n1")!.status = "done";
  const finished = await me.invoke(mainlineItemActions.read, { counts: true });
  assert.deepEqual([finished.counts!.done, finished.mainline.completed.includes(n1.item_id)], [[n1.item_id], false]);
  await me.invoke(mainlineItemActions.complete, { item_id: n1.item_id, completed: true });
  assert.deepEqual((await me.invoke(mainlineItemActions.read, { counts: true })).counts!.done, []);
});

test("MLN-09 what plugins call done is known of every open item, however many there are, and nobody is asked about those put away", { timeout: 90_000 }, async t => {
  const { me, notes } = await rigged(t);
  const count = 60, away = 8, ids: string[] = [];
  for (let n = 0; n < count; n++) {
    notes.state.notes.set(`many-${n}`, { id: `many-${n}`, title: `第 ${n} 件`, status: n % 2 ? "done" : "open" });
    ids.push((await me.invoke(mainlineItemActions.create, { from: { kind: "note", id: `many-${n}` } })).item.item_id);
  }
  for (const item_id of ids.slice(0, away)) await me.invoke(mainlineItemActions.complete, { item_id, completed: true });
  const before = notes.state.valuesAsked.length, { counts, mainline } = await me.invoke(mainlineItemActions.read, { counts: true });
  assert.deepEqual([mainline.items.length, mainline.completed_total], [count, away]);
  assert.deepEqual(counts!.done!.toSorted(), ids.filter((_, n) => n >= away && n % 2).toSorted());
  assert.deepEqual(notes.state.valuesAsked.slice(before).map(asked => asked.length).toSorted((a, b) => a - b), [count - away - 50, 50]);
});

test("MLC-10 the line of one item has every dated thing put in it, also where there are more than its plugin answers for at once", { timeout: 90_000 }, async t => {
  const { me, notes } = await rigged(t), { item } = await me.invoke(mainlineItemActions.create, { name: "开放日" }), count = 60;
  for (let n = 0; n < count; n++) {
    notes.state.notes.set(`held-${n}`, { id: `held-${n}`, title: `第 ${n} 样`, status: "open", happened_at: WINDOW.now });
    await me.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id: `held-${n}` }, target: { kind: WORK_ITEM_KIND, id: item.item_id } });
  }
  const before = notes.state.valuesAsked.length, { events } = await me.invoke(mainlineActions.line, { ...WINDOW, item: item.item_id });
  assert.equal(events.filter(event => event.subject.kind === "note").length, count);
  assert.deepEqual(notes.state.valuesAsked.slice(before).map(asked => asked.length).toSorted((a, b) => a - b), [count - 50, 50]);
  // Not read, they are not simply gone: whose things are missing is said, once however many reads it took.
  notes.state.valuesUnread = true;
  const unread = await me.invoke(mainlineActions.line, { ...WINDOW, item: item.item_id });
  assert.deepEqual(unread.events.filter(event => event.subject.kind === "note"), []);
  assert.deepEqual(unread.issues.map(issue => issue.code), ["notes.unread"]);
});

test("MLC-13 after a refusal or a lost answer, restart without the note provider and rename or choose another kind", { timeout: 60_000 }, async t => {
  const { me, as, projectId, notes, host, home, project } = await rigged(t);
  const refused = (await me.invoke(mainlineItemActions.create, { name: "被拒绝" })).item.item_id;
  const uncertain = (await me.invoke(mainlineItemActions.create, { name: "已写入笔记" })).item.item_id;
  const blocked = as(person(projectId, { validate_authority: target => {
    if (target.capability_id === "goals.items.create") throw new ActionError("actions.forbidden", "Creation refused before dispatch", { text_key: "" });
  } }));
  await assert.rejects(blocked.invoke(mainlineItemActions.convert, { item_id: refused, kind: "goal" }), code("actions.forbidden"));
  assert.equal((await me.invoke(goalsActions.list, {})).goals.length, 0);
  const confirmed = (await me.invoke(mainlineItemActions.create, { name: "已写入目标" })).item.item_id;
  notes.state.notes.set(N1.id, { id: N1.id, title: "放进去的笔记", status: "open" });
  await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: { kind: WORK_ITEM_KIND, id: confirmed } });
  let dispatched = false;
  const revoked = as(person(projectId, { validate_authority: target => {
    if (target.capability_id === "goals.items.create") dispatched = true;
    if (dispatched && target.capability_id === "mainline.items.convert") throw new ActionError("actions.forbidden", "Final mainline write refused", { text_key: "" });
  } }));
  await assert.rejects(revoked.invoke(mainlineItemActions.convert, { item_id: confirmed, kind: "goal" }), code("actions.forbidden"));
  const saved = (await me.invoke(goalsActions.list, {})).goals;
  assert.equal(saved.length, 1);
  notes.state.failAfterCreate = true;
  await assert.rejects(me.invoke(mainlineItemActions.convert, { item_id: uncertain, kind: "note" }), code("notes.lost"));
  await host.close();

  const reopened = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    reopened.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    const again = bindActionClient(reopened.actionClient(project("A")), () => person(projectId));
    await assert.rejects(again.invoke(mainlineItemActions.convert, { item_id: uncertain, kind: "note" }), code("mainline.source_unavailable"));
    await again.invoke(mainlineItemActions.rename, { item_id: confirmed, name: "暂时保留" });
    await assert.rejects(again.invoke(mainlineItemActions.convert, { item_id: confirmed, kind: "goal" }), code("mainline.conflict"));
    await again.invoke(mainlineItemActions.rename, { item_id: confirmed, name: "已写入目标" });
    const recovered = await again.invoke(mainlineItemActions.convert, { item_id: confirmed, kind: "goal", request_id: "after-restart" });
    assert.equal(recovered.item.source?.id, saved[0]!.goal_id);
    assert.deepEqual((await again.invoke(mainlineItemActions.contents, { item_id: confirmed })).held, [N1]);
    for (const [item_id, name] of [[refused, "改过的目标"], [uncertain, "另选目标"]] as const) {
      await again.invoke(mainlineItemActions.rename, { item_id, name });
      assert.equal((await again.invoke(mainlineItemActions.subject, { subject_id: item_id })).title, name);
      const converted = await again.invoke(mainlineItemActions.convert, { item_id, kind: "goal" });
      assert.equal(converted.item.source?.kind, "goal");
      assert.equal((await again.invoke(mainlineItemActions.subject, { subject_id: item_id })).title, name);
    }
    assert.equal((await again.invoke(goalsActions.list, {})).goals.length, 3);
    assert.equal(notes.state.creates.length, 1);
  } finally { await reopened.close(); }
});

test("MLC-13 a later refusal cannot erase a lost receipt, and a replay cannot overwrite a rename", { timeout: 60_000 }, async t => {
  const { me, as, projectId, notes } = await rigged(t);
  const name = "原始请求的名字";
  const { item_id } = (await me.invoke(mainlineItemActions.create, { name })).item;
  const convert = { item_id, kind: "note", request_id: "first" };
  notes.state.failAfterCreate = true;
  await assert.rejects(me.invoke(mainlineItemActions.convert, convert), code("notes.lost"));
  const original = notes.state.creates[0]!;
  const denied = as(person(projectId, { validate_authority: target => {
    if (target.capability_id === "notes.items.create") throw new ActionError("actions.forbidden", "Retry refused before dispatch", { text_key: "" });
  } }));
  await assert.rejects(denied.invoke(mainlineItemActions.convert, convert), code("actions.forbidden"));
  await me.invoke(mainlineItemActions.rename, { item_id, name: "保留这个名字" });
  await assert.rejects(me.invoke(mainlineItemActions.convert, convert), (error: unknown) =>
    error instanceof ActionError && error.code === "mainline.conflict" && error.details?.original_name === name
      && error.text_key === "workbench.mainline.error.conversion-renamed" && error.text_args?.name === name);
  assert.equal((await me.invoke(mainlineItemActions.subject, { subject_id: item_id })).title, "保留这个名字");
  assert.equal(notes.state.creates.length, 1, "no source call with the wrong name");
  await me.invoke(mainlineItemActions.rename, { item_id, name });
  const result = await me.invoke(mainlineItemActions.convert, { ...convert, request_id: "retry" });
  assert.deepEqual(notes.state.creates, [original, original]);
  assert.equal(notes.state.made.size, 1);
  assert.equal(result.item.source?.id, notes.state.made.get(original.request_id));
});

test("MLC-05 MLC-13 Goals is a source like any other: 「建成目标」 under one request makes one goal, and its next step is read as the caller", { timeout: 60_000 }, async t => {
  const { me } = await rigged(t);
  const first = await me.invoke(mainlineItemActions.create, { create_as: { kind: "goal", name: "发布 1.0" }, request_id: "g-1" });
  const again = await me.invoke(mainlineItemActions.create, { create_as: { kind: "goal", name: "发布 1.0" }, request_id: "g-1" });
  assert.equal(first.item.source!.kind, "goal");
  assert.deepEqual([again.item.item_id, again.mainline.items.length], [first.item.item_id, 1], "the same goal, one item");
  assert.equal((await me.invoke(mainlineItemActions.subject, { subject_id: first.item.item_id })).title, "发布 1.0", "named by the goal as Goals reads it");
  const line = await me.invoke(mainlineActions.line, { ...WINDOW, item: first.item.item_id });
  assert.deepEqual(line.issues, []);
  assert.ok(line.events.filter(event => event.suggestion).every(event => event.wing === "next" && event.rank === 0 && event.source.capability_id === "goals.items.next"));
});

test("MLC-16 deleting a project clears every person's mainline rows in that project, in one home.db transaction, and leaves other projects and the personal space", async t => {
  const home = mkdtempSync(join(tmpdir(), "mainline-project-deleted-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const counts = () => withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ reader }) => Object.fromEntries(["mainline_items", "mainline_arrangements", "mainline_holds"]
    .map(table => [table, Object.fromEntries((reader.prepare(`SELECT project_id, count(*) AS n FROM ${table} GROUP BY project_id ORDER BY project_id`).all() as { project_id: string; n: number }[])
      .map(row => [row.project_id, row.n]))])));
  const mainlinePorts = { homeDirectory: home, declarations: async () => [] };
  for (const [owner, project] of [["me", "p-gone"], ["someone", "p-gone"], ["me", "p-kept"], ["me", "personal"]] as const) {
    const caller = executionCaller(owner, project);
    const { item } = await createItem(caller, noteReaderClient, mainlinePorts, { name: `${owner} 在 ${project} 的事项` });
    await holdsBind(caller, noteReaderClient, mainlinePorts, { subject: { kind: "note", id: `${owner}-${project}` }, target: { kind: WORK_ITEM_KIND, id: item.item_id } });
  }
  const before = counts();
  assert.deepEqual(before.mainline_items, { "p-gone": 2, "p-kept": 1, personal: 1 });
  for (const table of ["mainline_arrangements", "mainline_holds"] as const) for (const project of ["p-gone", "p-kept", "personal"]) {
    assert.ok((before[table]![project] ?? 0) > 0, `${table}: ${project} has rows before the deletion, so what follows is about rows that were there`);
  }
  const owner = projectDeletedHooksFor(home).owners().find(item => item.id === "mainline");
  assert.ok(owner, "the mainline is a project-deleted owner");
  owner.clear("p-gone");
  const after = counts();
  for (const table of ["mainline_items", "mainline_arrangements", "mainline_holds"] as const) {
    assert.equal(after[table]!["p-gone"], undefined, `${table}: nothing of the deleted project, whoever's it was`);
    assert.equal(after[table]!["p-kept"], before[table]!["p-kept"], `${table}: the other project is kept`);
    assert.equal(after[table]!.personal, before[table]!.personal, `${table}: the personal space is kept`);
  }
  assert.equal(withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ writer }) => writer.isTransaction), false, "the purge's transaction ended");
});

test("P1-15 holdsCandidates preserves user mainline ordering, marks current from actual holds (not mainline.current), and paginates stably", { timeout: 60_000 }, async t => {
  const { me, notes } = await rigged(t);
  notes.state.notes.set("n1", { id: "n1", title: "笔记一", status: "open" });
  const a = (await me.invoke(mainlineItemActions.create, { name: "甲" })).item.item_id;
  const b = (await me.invoke(mainlineItemActions.create, { name: "乙" })).item.item_id;
  const c = (await me.invoke(mainlineItemActions.create, { name: "丙" })).item.item_id;
  const d = (await me.invoke(mainlineItemActions.create, { name: "丁", group_id: "next" })).item.item_id;
  // Arrange user's custom mainline order: now=[c(pinned), b, a], next=[d], and switch focus to `a` (mainline.current !== held).
  await me.invoke(mainlineItemActions.move, { item_id: c, group_id: "now", index: 0, pinned: true });
  await me.invoke(mainlineItemActions.move, { item_id: b, group_id: "now", index: 0 });
  await me.invoke(mainlineItemActions.switch, { item_id: a });
  // Only `d` (in next) and `b` (in now) actually hold N1.
  await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: { kind: WORK_ITEM_KIND, id: d } });
  await me.invoke(mainlineItemActions.holdsBind, { subject: N1, target: { kind: WORK_ITEM_KIND, id: b } });

  const all = await me.invoke(mainlineItemActions.holdsCandidates, { subject: N1, page_size: 10 });
  assert.deepEqual(
    all.items.map(row => [row.subject.id, row.current]),
    [[b, true], [d, true], [c, false], [a, false]],
    "currently holding items come first in mainline order, followed by remaining open items in mainline order; mainline.current is not confused with held",
  );
  assert.equal(all.next_cursor, null);

  // Cursor pagination across pages preserves exact mainline order and survives deletion of the anchor item.
  const page1 = await me.invoke(mainlineItemActions.holdsCandidates, { subject: N1, page_size: 2 });
  assert.deepEqual(page1.items.map(row => [row.subject.id, row.current]), [[b, true], [d, true]]);
  assert.ok(page1.next_cursor);
  const page2 = await me.invoke(mainlineItemActions.holdsCandidates, { subject: N1, page_size: 2, cursor: page1.next_cursor });
  assert.deepEqual(page2.items.map(row => [row.subject.id, row.current]), [[c, false], [a, false]]);
  assert.equal(page2.next_cursor, null);

  // Remove the anchor item `d` before requesting page 2: cursor recovers cleanly without duplicating or failing.
  await me.invoke(mainlineItemActions.remove, { item_id: d });
  const afterDelete = await me.invoke(mainlineItemActions.holdsCandidates, { subject: N1, page_size: 10, cursor: page1.next_cursor });
  assert.deepEqual(afterDelete.items.map(row => [row.subject.id, row.current]), [[c, false], [a, false]]);
});

test("122-2 an item turns back into a lightweight one and keeps the object; converting it again finds that object, and nothing is made twice", { timeout: 60_000 }, async t => {
  const { me, notes } = await rigged(t);
  const { item_id } = (await me.invoke(mainlineItemActions.create, { name: "订场地" })).item;
  await assert.rejects(me.invoke(mainlineItemActions.detach, { item_id }), code("actions.input_invalid"), "a lightweight item has nothing to unbind");
  const source = (await me.invoke(mainlineItemActions.convert, { item_id, kind: "note", request_id: "r-1" })).item.source!;
  notes.state.notes.get(source.id)!.title = "订好场地";
  const light = (await me.invoke(mainlineItemActions.detach, { item_id })).item;
  assert.deepEqual([light.item_id, light.source, light.name], [item_id, undefined, "订好场地"], "it keeps the name the person saw");
  assert.deepEqual((await me.invoke(mainlineItemActions.contents, { item_id })).held, [source], "and still holds the object");
  assert.ok(notes.state.notes.has(source.id), "the object is its plugin's");
  const again = (await me.invoke(mainlineItemActions.convert, { item_id, kind: "note", request_id: "r-2" })).item;
  assert.deepEqual([again.source, notes.state.creates.length], [source, 1]);
});

test("122-2 what the person wants to do first is kept with their mainline until they take it back", { timeout: 60_000 }, async t => {
  const { me } = await rigged(t), subject = { kind: "note", id: "n1" };
  assert.equal((await me.invoke(mainlineItemActions.read, {})).mainline.first, null);
  assert.deepEqual((await me.invoke(mainlineItemActions.first, { subject })).mainline.first, subject);
  assert.deepEqual((await me.invoke(mainlineItemActions.read, {})).mainline.first, subject);
  assert.equal((await me.invoke(mainlineItemActions.first, { subject: null })).mainline.first, null);
});

test("122-2 marking done goes to the owner that declares it, as the caller; a kind that declares none is refused and nothing is said to be done", { timeout: 60_000 }, async t => {
  const { me: without, as, projectId, notes } = await rigged(t), me = as(person(projectId, { permissions: [...person(projectId).permissions, MAINLINE_CONTROL_PERMISSION] }));
  notes.state.notes.set("n1", { id: "n1", title: "笔记一", status: "open" });
  const done = { subject: { kind: "note", id: "n1" }, completed: true };
  await assert.rejects(without.invoke(mainlineItemActions.completeObject, done), code("actions.forbidden"), "arranging matters is not yet control of what is in them");
  await assert.rejects(me.invoke(mainlineItemActions.completeObject, done), code("mainline.source_unavailable"));
  assert.equal(notes.state.notes.get("n1")!.status, "open");
});

import assert from "node:assert/strict";
import test from "node:test";
import { placedWorkLineEvent, waitingMark, workPathOf, type WorkPathInput } from "@molis-ai/molis-work-contracts/services/work-line";
import type { BackgroundTaskRow, WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";

/*
 * The order of the person's line of matters (specs/work-mainline §4.1): facts alone put one step before another, and the page and the
 * service run this one function. Nothing here reads a word to decide what is more important.
 */

const NOW = "2026-12-24T02:00:00.000Z";
const at = (hours: number) => new Date(Date.parse(NOW) + hours * 3_600_000).toISOString();
const subject = (id: string, kind = "chat") => ({ kind, id });
const event = (id: string, more: Partial<WorkLineEvent> = {}): WorkLineEvent => ({ event_id: id, id, subject: subject(id), title: id, summary: "", content: "", facts: [], category: "personal", placement: "active",
  occurred_at: at(-1), needs_attention: false, open: null, source: { capability_id: "x.events", provider_id: "x" }, origin: { surface: "x", title: "X", icon: "x" }, wing: "now", rank: 0, waiting: false,
  tasks: { running: 0, waiting: 0, refs: [] }, ...more });
const task = (id: string, more: Partial<BackgroundTaskRow> = {}): BackgroundTaskRow => ({ id, source: { capability_id: "x.tasks", provider_id: "x" }, origin: { surface: "x", title: "X", icon: "x" }, subject: subject(id), title: id,
  state: "running", details: [], waiting: false, updated_at: at(-1), executor: { kind: "assistant", label: "编辑" }, serves: [subject(id)], scope: "project", commands: [], decisions: [], open: null, ...more });
const asks = (id: string, hours: number, more: Partial<BackgroundTaskRow> = {}) => task(id, { state: "approval", waiting: true, updated_at: at(hours), ...more });
const read = (more: Partial<WorkPathInput>) => workPathOf({ events: [], tasks: [], mainline: { groups: [], first: null }, itemOf: () => undefined, completes: new Set(["todo"]), putOffs: [], now: NOW,
  // UTC days, so the test says the same everywhere.
  dayOf: value => new Date(value).toISOString().slice(0, 10), ...more });
const now = (path: ReturnType<typeof read>) => path.now.map(step => [step.subject.id, step.reason.code]);

test("who stopped for the person comes first, longest wait first; then what went wrong, then what is due, then what arrived in the order of their matters", () => {
  const path = read({
    events: [event("mail-b", { needs_attention: true }), event("mail-a", { needs_attention: true }), event("due", { subject: subject("due", "todo"), scheduled_at: at(3), wing: "next" }),
      event("late", { subject: subject("late", "todo"), scheduled_at: at(-30), wing: "next" })],
    tasks: [asks("new", -1), asks("old", -5), task("broken", { state: "failed" })],
    mainline: { first: null, groups: [{ group_id: "now", items: [{ item_id: "A", pinned: false }, { item_id: "B", pinned: false }] }] },
    itemOf: one => ({ "mail-a": "A", "mail-b": "B" } as Record<string, string>)[one.id],
  });
  assert.deepEqual(now(path), [["old", "asked"], ["new", "asked"], ["broken", "stuck"], ["late", "overdue"], ["due", "due"], ["mail-a", "arrived"], ["mail-b", "arrived"]]);
  assert.deepEqual(path.idle, [], "both matters are on the line");
});

test("what the person chose goes first and says so; it changes nothing once it is no longer there", () => {
  const tasks = [asks("old", -5), asks("new", -1)], groups: never[] = [];
  assert.deepEqual(now(read({ tasks, mainline: { groups, first: subject("new") } })), [["new", "chosen"], ["old", "asked"]]);
  assert.deepEqual(now(read({ tasks, mainline: { groups, first: subject("gone") } })), [["old", "asked"], ["new", "asked"]]);
});

test("what comes by itself is ahead: a day, whoever is on it, a conversation that stopped with steps left; a day of a kind nothing can complete is never something to do", () => {
  const path = read({
    events: [event("friday", { subject: subject("friday", "todo"), scheduled_at: at(48), wing: "next" }), event("today-meeting", { subject: subject("today-meeting", "calendar"), scheduled_at: at(2), wing: "next" }),
      event("past-meeting", { subject: subject("past-meeting", "calendar"), scheduled_at: at(-2), wing: "next" }), event("half", { line_state: "paused", state: "paused" })],
    tasks: [task("going")],
  });
  assert.deepEqual(path.now, []);
  assert.deepEqual(path.ahead.map(step => [step.subject.id, step.way.code]), [["today-meeting", "dated"], ["friday", "dated"], ["going", "running"], ["half", "paused"]]);
});

test("put off means put off as it stood: it goes ahead until its time and is back as soon as it asks something else", () => {
  const asked = (decision: string) => [asks("one", -1, { decisions: [{ id: decision, ask: "可以吗", changes: [], answers: [] }] })];
  const putOffs = [{ object_id: "one", mark: waitingMark(asked("d1")), until: at(20) }];
  const off = read({ tasks: asked("d1"), putOffs });
  assert.deepEqual([off.now, off.ahead.map(step => step.way)], [[], [{ code: "put_off", at: at(20) }]]);
  assert.deepEqual(now(read({ tasks: asked("d2"), putOffs })), [["one", "asked"]]);
  assert.deepEqual(read({ tasks: asked("d1"), putOffs: [{ ...putOffs[0]!, until: "changed" }] }).ahead[0]!.way, { code: "put_off", at: null }, "until it changes: no time to say");
});

test("what was settled in a conversation is behind now and hides nothing the conversation still asks or does", () => {
  const note = event("chat:n1", { subject: subject("chat"), title: "你同意了：改到东门", placement: "occurred", along_the_way: true });
  const table = new Map([[JSON.stringify(["chat", "chat"]), [task("chat")]]]);
  const placed = placedWorkLineEvent(note, table, ["running"]);
  assert.deepEqual([placed.wing, placed.tasks.running, placed.waiting], ["done", 0, false], "the conversation runs; the note does not");
  const path = read({ events: [placed], tasks: [asks("chat", -1)] });
  assert.deepEqual([path.done.map(one => one.id), now(path)], [["chat:n1"], [["chat", "asked"]]]);
});

test("a matter nothing on the line belongs to has not started; one behind a task that serves something else is found through it", () => {
  const path = read({ tasks: [asks("part", -1, { serves: [subject("chat")] })], itemOf: one => one.id === "chat" ? "A" : undefined,
    mainline: { first: null, groups: [{ group_id: "now", items: [{ item_id: "A", pinned: false }, { item_id: "B", pinned: false }] }] } });
  assert.equal(path.now[0]!.item_id, "A");
  assert.deepEqual(path.idle, ["B"]);
});

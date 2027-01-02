import assert from "node:assert/strict";
import test from "node:test";
import { placedWorkLineEvent, toldOnce, waitingMark, workPathOf, type WorkPathInput } from "@molis-ai/molis-work-contracts/services/work-line";
import { turnedSince } from "../apps/workbench/src/browser/mainline-ui.js";
import type { AttentionRead } from "../apps/workbench/src/browser/shell/attention.js";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { setImmediate } from "node:timers/promises";
import { browserModule } from "./fixtures/workbench-browser-module.js";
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
const read = (more: Partial<WorkPathInput>) => workPathOf({ events: [], tasks: [], mainline: { groups: [], first: null, orders: [] }, itemOf: () => undefined, completes: new Set(["todo"]), putOffs: [], now: NOW,
  // UTC days, so the test says the same everywhere.
  dayOf: value => new Date(value).toISOString().slice(0, 10), ...more });
const now = (path: ReturnType<typeof read>) => path.now.map(step => [step.subject.id, step.reason.code]);

test("MLN-33 what a plugin does for whoever handed it over is told once, though its own row can be ended with its tab; a command of its own still shows", () => {
  const teller = task("work", { carried_in: { ...subject("talk"), plugin_id: "x" } }), command = (role: "end" | "stop") => ({ role, action: { capability_id: "x.stop" }, input: {}, summary: role });
  const told = (roles: readonly ("end" | "stop")[]) => toldOnce({ tasks: [teller, task("talk", { commands: roles.map(command) })], events: [] }).tasks.map(({ id }) => id);
  assert.deepEqual([told([]), told(["end"]), told(["stop", "end"])], [["work"], ["work"], ["work", "talk"]]);
});

test("who stopped for the person comes first, longest wait first; then what went wrong, then what is due, then what arrived in the order of their matters", () => {
  const path = read({
    events: [event("mail-b", { needs_attention: true }), event("mail-a", { needs_attention: true }), event("due", { subject: subject("due", "todo"), scheduled_at: at(3), wing: "next" }),
      event("late", { subject: subject("late", "todo"), scheduled_at: at(-30), wing: "next" })],
    tasks: [asks("new", -1), asks("old", -5), task("broken", { state: "failed" })],
    mainline: { first: null, orders: [], groups: [{ group_id: "now", items: [{ item_id: "A", pinned: false }, { item_id: "B", pinned: false }] }] },
    itemOf: one => ({ "mail-a": "A", "mail-b": "B" } as Record<string, string>)[one.id],
  });
  assert.deepEqual(now(path), [["old", "asked"], ["new", "asked"], ["broken", "stuck"], ["late", "overdue"], ["due", "due"], ["mail-a", "arrived"], ["mail-b", "arrived"]]);
  assert.deepEqual(path.idle, [], "both matters are on the line");
});

test("what the person chose goes first and says so; it changes nothing once it is no longer there", () => {
  const tasks = [asks("old", -5), asks("new", -1)], groups: never[] = [];
  assert.deepEqual(now(read({ tasks, mainline: { groups, orders: [], first: subject("new") } })), [["new", "chosen"], ["old", "asked"]]);
  assert.deepEqual(now(read({ tasks, mainline: { groups, orders: [], first: subject("gone") } })), [["old", "asked"], ["new", "asked"]]);
});

test("122-3 what waits for another matter stands ahead until that one is done, then it is its turn and says so; the person's own choice goes before both", () => {
  const groups = [{ group_id: "now", items: ["A", "B", "C"].map(item_id => ({ item_id, pinned: false })) }], orders = [{ first: "A", then: "B" }], itemOf = (one: { id: string }) => ({ old: "C", dep: "B", gate: "A" } as Record<string, string>)[one.id];
  const tasks = [asks("old", -5), asks("gate", -2), asks("dep", -1)], mainline = { first: null, orders, groups }, done = { ...mainline, groups: [{ group_id: "now", items: groups[0]!.items.slice(1) }] };
  const behind = read({ tasks, mainline, itemOf });
  assert.deepEqual([now(behind), behind.ahead.map(step => [step.subject.id, step.way])], [[["old", "asked"], ["gate", "asked"]], [["dep", { code: "after", first: "A" }]]]);
  assert.deepEqual(now(read({ tasks, mainline: { ...mainline, first: subject("dep") }, itemOf })), [["dep", "chosen"], ["old", "asked"], ["gate", "asked"]]);
  const turn = read({ tasks: [tasks[0]!, tasks[2]!], mainline: done, itemOf });
  assert.deepEqual([now(turn), turn.now[0]!.reason], [[["dep", "turn"], ["old", "asked"]], { code: "turn", after: "A", of: { code: "asked", who: "编辑", since: at(-1) } }], "before what has waited longer");
  assert.deepEqual(now(read({ tasks, mainline: { ...mainline, orders: [{ first: "A", then: "B", first_done: true }] }, itemOf }))[0], ["dep", "turn"], "its own plugin calls the first one done");

  const nothing = { mainline, itemOf, nameOf: (id: string) => `matter ${id}` }, idle = read(nothing), up = read({ ...nothing, mainline: done });
  assert.deepEqual([idle.idle, idle.ahead.map(step => [step.item_id, step.title, step.way.code]), idle.now.map(step => [step.item_id, step.title, step.reason])], [["C"], [["B", "matter B", "after"]], [["A", "matter A", { code: "waited", by: "B" }]]], "with nothing on the line it is said to wait, and what it waits for comes up: only the person can say that is done");
  assert.deepEqual(read({ ...nothing, tasks: [task("gate")] }).now, [], "somebody is on it, so it ends by itself");
  assert.deepEqual(read({ ...nothing, mainline: { ...mainline, orders: [...orders, { first: "C", then: "A" }] } }).now.map(step => step.item_id), ["C"], "in a chain only the head of it");
  assert.deepEqual([up.now.map(step => [step.subject.id, step.title, step.reason]), up.idle], [[["B", "matter B", { code: "turn", after: "A" }]], ["C"]], "and comes up by its name");
  assert.deepEqual(read({ ...nothing, mainline: done, putOffs: [{ object_id: "B", mark: waitingMark([]), until: "changed" }] }).ahead[0]?.way.code, "put_off");
  assert.deepEqual(read({ ...nothing, mainline: done, tasks: [task("dep")] }).now, [], "somebody is on it: it comes by itself");
  const three = [...orders, { first: "C", then: "B" }];
  assert.equal(read({ ...nothing, mainline: { ...done, orders: three } }).ahead[0]?.way.code, "after", "behind two, it waits for both");

  // Nobody is on what stopped half way, or on what the person passed over until something changes: with another one waiting for it, it comes up.
  const half = [event("gate", { line_state: "paused", state: "paused" })], passed = [{ object_id: "gate", mark: waitingMark([tasks[1]!]), until: "changed" }], tomorrow = [{ ...passed[0]!, until: at(20) }];
  assert.deepEqual(read({ ...nothing, events: half }).now.map(step => [step.subject.id, step.reason]), [["gate", { code: "waited", by: "B" }]], "the first one stopped half way");
  assert.deepEqual(read({ ...nothing, tasks: [tasks[1]!], putOffs: passed }).now.map(step => [step.title, step.reason.code]), [["matter A", "waited"]], "the first one was passed over");
  assert.deepEqual(read({ ...nothing, tasks: [tasks[1]!], putOffs: tomorrow }).now, [], "put off until a time, it comes back by itself");
  const later = [event("dep", { line_state: "paused", state: "paused" })];
  assert.deepEqual(read({ ...nothing, events: later }).ahead.map(step => [step.subject.id, step.way.code]), [["dep", "after"]], "the later one stopped half way: it waits");
  assert.deepEqual(read({ ...nothing, mainline: done, events: later }).now.map(step => [step.subject.id, step.reason]), [["dep", { code: "turn", after: "A" }]], "and has its turn as well");
  assert.deepEqual(read({ events: later }).ahead.map(step => step.way.code), ["paused"], "in no order it stays as it was");
  // The middle one of three has had its turn and was passed over: the last one still waits for it, so it comes up again.
  const chain = { ...done, orders: [...orders, { first: "B", then: "C" }] };
  assert.deepEqual(read({ ...nothing, mainline: chain, tasks: [asks("dep", -1)], putOffs: [{ object_id: "dep", mark: waitingMark([asks("dep", -1)]), until: "changed" }] }).now.map(step => [step.title, step.reason.code]), [["matter B", "turn"]]);
});

test("122-3 a matter's turn is news once: when the one it waited for is done, not when the order is taken away or it was so already", () => {
  const group = (...ids: string[]) => [{ group_id: "now", items: ids.map(item_id => ({ item_id, pinned: false })) }], at_ = (orders: { first: string; then: string; first_done?: true }[], ...ids: string[]) => ({ mainline: { orders, groups: group(...ids) } }) as never;
  const waits = at_([{ first: "A", then: "B" }], "A", "B"), turn = at_([{ first: "A", then: "B", first_done: true }], "B");
  assert.deepEqual(turnedSince(waits, turn), [{ first: "A", then: "B" }]);
  assert.deepEqual([turnedSince(turn, turn), turnedSince(waits, at_([], "A", "B")), turnedSince(waits, waits)], [[], [], []]);
});

test("what comes by itself is ahead: a day, whoever is on it, a conversation that stopped with steps left; a day of a kind nothing can complete is never something to do", () => {
  const path = read({
    events: [event("friday", { subject: subject("friday", "todo"), scheduled_at: at(48), wing: "next" }), event("today-meeting", { subject: subject("today-meeting", "calendar"), scheduled_at: at(2), wing: "next" }),
      event("past-meeting", { subject: subject("past-meeting", "calendar"), scheduled_at: at(-2), wing: "next" }), event("half", { line_state: "paused", state: "paused" })],
    tasks: [task("going")],
  });
  assert.deepEqual(path.now, []);
  assert.deepEqual(path.ahead.map(step => [step.subject.id, step.way.code]), [["today-meeting", "dated"], ["friday", "dated"], ["going", "running"], ["half", "paused"]]);
  assert.deepEqual(path.ahead.map(step => step.then), [undefined, { code: "due", at: at(48) }, undefined, undefined], "only what can be done falls due");
  const meant = read({ events: [event("today", { subject: subject("today", "todo"), scheduled_at: at(3), planned: true, wing: "next" }), event("later", { subject: subject("later", "todo"), scheduled_at: at(48), planned: true, wing: "next" })] });
  assert.deepEqual([meant.now[0]!.reason, meant.ahead[0]!.then], [{ code: "due", at: at(3), planned: true }, { code: "due", at: at(48), planned: true }], "a day they mean to do it on is told as that");
});

test("put off means put off as it stood: it goes ahead until its time and is back as soon as it asks something else", () => {
  const asked = (decision: string) => [asks("one", -1, { decisions: [{ id: decision, ask: "可以吗", changes: [], answers: [] }] })];
  const putOffs = [{ object_id: "one", mark: waitingMark(asked("d1")), until: at(20) }];
  const off = read({ tasks: asked("d1"), putOffs });
  assert.deepEqual([off.now, off.ahead.map(step => step.way)], [[], [{ code: "put_off", at: at(20) }]]);
  assert.deepEqual(now(read({ tasks: asked("d2"), putOffs })), [["one", "asked"]]);
  assert.deepEqual(read({ tasks: asked("d1"), putOffs: [{ ...putOffs[0]!, until: "changed" }] }).ahead[0]!.way, { code: "put_off", at: null }, "until it changes: no time to say");
  assert.deepEqual(off.ahead[0]!.then, { code: "asked", who: "编辑", since: at(-1) }, "and what it is once that time has come");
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
    mainline: { first: null, orders: [], groups: [{ group_id: "now", items: [{ item_id: "A", pinned: false }, { item_id: "B", pinned: false }] }] } });
  assert.equal(path.now[0]!.item_id, "A");
  assert.deepEqual(path.idle, ["B"]);
});

test("122-4 what was left open rests by itself however old it is; in a matter it is behind now, asked something it is asked, and finished it is done", () => {
  const over = (id: string, hours: number, left_open: boolean) => event(id, { wing: "done", placement: "occurred", occurred_at: at(hours), left_open });
  const mainline = { first: null, orders: [], groups: [{ group_id: "now", items: [{ item_id: "A", pinned: false }] }] };
  const path = read({ mainline, events: [over("old", -900, true), over("new", -2, true), { ...over("asked", -3, true), wing: "now", waiting: true }, over("inside", -4, true), over("ended", -5, false)], tasks: [asks("asked", -1)], itemOf: one => one.id === "inside" ? "A" : undefined });
  assert.deepEqual([path.resting.map(step => step.subject.id), path.done.map(one => one.id), now(path)], [["new", "old"], ["inside", "ended"], [["asked", "asked"]]]);
});

test("MLN-09 a matter its own plugin calls done has nothing left to begin, for the page and for the Assistant alike", () => {
  const mainline = { first: null, orders: [], groups: [{ group_id: "now", items: [{ item_id: "A", pinned: false }, { item_id: "B", pinned: false }] }] };
  assert.deepEqual([read({ mainline }).idle, read({ mainline, finished: ["A"] }).idle], [["A", "B"], ["B"]]);
  assert.deepEqual(read({ mainline, finished: ["A"], tasks: [asks("chat", -1)], itemOf: () => "A" }).now.map(step => step.item_id), ["A"], "what still asks in it is asked all the same");
});

test("MLN-33 what a plugin does for whoever handed it over is told once, by the one who did, and nothing it alone says is lost", () => {
  const carried = { ...subject("there", "session"), plugin_id: "coder" }, there = subject("there", "session");
  const theirs = (more: Partial<BackgroundTaskRow> = {}) => task("their-row", { subject: there, serves: [there], ...more }), ours = (more: Partial<BackgroundTaskRow> = {}) => task("handed", { carried_in: carried, ...more });
  const event_ = (more: Partial<WorkLineEvent> = {}) => event("their-event", { subject: there, ...more }), waits = { state: "approval", waiting: true } as const;
  const left = (tasks: BackgroundTaskRow[], events: WorkLineEvent[] = []) => { const told = toldOnce({ tasks, events }); return [...told.tasks.map(one => one.id), ...told.events.map(one => one.id)]; };

  assert.deepEqual(left([ours(waits), theirs(waits)], [event("handed"), event_({ line_state: "answer" })]), ["handed", "handed"], "one question, one row and one event");
  assert.deepEqual(left([ours(), theirs()], [event_()]), ["handed"], "what only runs is one thing as well");
  assert.deepEqual(left([ours(), theirs(waits)], [event_({ line_state: "answer" })]), ["handed", "their-row", "their-event"], "it asks what the other does not know of yet");
  assert.deepEqual(left([ours()], [event_({ line_state: "approval" })]), ["handed", "their-event"], "also when its own row could not be read");
  const stop = { role: "stop", action: { capability_id: "x.stop", provider_id: "x" }, input: {}, summary: "停下" } as const;
  assert.deepEqual(left([ours(), theirs({ commands: [stop] })], [event_()]), ["handed", "their-row", "their-event"], "a command of its own can still be stopped");
  assert.deepEqual(left([ours(waits), theirs({ ...waits, commands: [stop] })]), ["handed"]);
  assert.deepEqual(left([theirs(waits)], [event_()]), ["their-row", "their-event"], "nobody else says it: the person began it there, or whoever handed it over is through");
  assert.deepEqual(left([ours()], [event_({ wing: "done" })]), ["handed", "their-event"], "what is behind now stays");

  const path = read({ tasks: [ours(waits), theirs(waits)], events: [event("handed"), event_({ line_state: "answer" })], itemOf: one => one.kind === "session" ? "M" : undefined });
  assert.deepEqual([now(path), path.now[0]!.item_id], [[["handed", "asked"]], "M"], "and it is in the matter the other object was put into");
});

test("MLN-33 a part read of one source goes into the read as it came: Coding's own row is back once the Assistant's is gone, and folded again beside it", async () => {
  const carried = { ...subject("there", "session"), plugin_id: "coder" }, there = subject("there", "session");
  const ours = task("handed", { source: { capability_id: "ours", provider_id: "a" }, carried_in: carried, state: "approval", waiting: true }), theirs = task("their-row", { source: { capability_id: "theirs", provider_id: "b" }, subject: there, serves: [there], state: "approval", waiting: true });
  const read = (sources: BackgroundTaskRow[], tasks = sources): AttentionRead => ({
    line: { read_at: NOW, events: [], issues: [], table: { tasks, issues: [] },
      slices: sources.map(({ source }) => ({ ...source, plugin_uuid: source.provider_id, partition_id: null })) },
  });
  const readers = new Set<{ frame(frame: ShellEventFrame): void }>(), requests: string[] = [], rows: string[][] = [];
  const document = Object.assign(new EventTarget(), { body: { dataset: {} }, querySelector: () => null, createElement: () => ({ dataset: {} }) });
  document.addEventListener("molis-work:attention", event => rows.push(Array.from((event as CustomEvent<AttentionRead>).detail.line.table.tasks, row => row.id)));
  const held = Promise.withResolvers<never>();
  const replies = [held.promise, read([ours], []), read([ours]), read([theirs])];
  const { mountAttention } = browserModule("shell/attention", {
    window: { molisShellStreams: { get: () => ({ readers, start() {} }) } }, document, AbortController, CustomEvent, performance,
    setTimeout() {}, clearTimeout() {},
    molisWorkRequest(path: string) {
      const plugin = new URL(path, "http://localhost").searchParams.get("line_source");
      if (!plugin) return read([ours, theirs]);
      requests.push(plugin);
      return replies.shift();
    },
  });
  mountAttention({ projectId: null, route: (path: string) => path });
  const invalidate = (plugin_uuid: string, seq: number) => readers.forEach(reader =>
    reader.frame({ kind: "invalidate", topics: ["mainline"], partition_id: null, seq, plugin_uuid }));
  await setImmediate();
  assert.deepEqual(rows, [["handed"]]);
  invalidate("b", 1);
  invalidate("a", 2);
  assert.deepEqual(requests, ["b"]);
  held.reject(new Error("Coding offline"));
  await setImmediate();
  assert.deepEqual(requests, ["b", "a"], "a failed source does not strand the next one");
  assert.deepEqual(rows.at(-1), ["their-row"], "the Assistant is through, and what runs there is Coding's to say");
  invalidate("a", 3);
  await setImmediate();
  invalidate("b", 4);
  await setImmediate();
  assert.deepEqual(requests, ["b", "a", "a", "b"]);
  assert.deepEqual(rows, [["handed"], ["their-row"], ["handed"], ["handed"]]);
});

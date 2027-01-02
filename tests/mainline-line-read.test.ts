import assert from "node:assert/strict";
import test from "node:test";
// WLHR-04: load the mainline contract first, before any other import initializes the action schemas.
import { MAINLINE_READ_PERMISSION, mainlineActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { ActionError, LOCAL_PERSON_ACTOR_ID, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type ActionCallContext, type ActionView, type WorkEventCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { gatherWorkEvents, isWorkEventSource, readWaiting, workLineContains, type MainlineClient } from "@molis-ai/molis-work-service-mainline";
import { BACKGROUND_PLUGIN_ID, backgroundPlugin, backgroundRig } from "./fixtures/home-background-plugin.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/*
 * The line of one project (specs/work-line §5, WLN-37, WLN-38): `mainline.line.read@1` asks every event registrant of the caller's
 * project once, reads the task table in the same call, and places and orders each event. The fixture plugin stands for an installed
 * plugin the Host has never heard of: it is on the line by the same registration as the built-in ones.
 */

const SOURCE = { surface: BACKGROUND_PLUGIN_ID, title: "示例", icon: "list" };
const WINDOW = { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z", now: "2026-11-14T10:00:00.000Z" };
const at = (hour: number) => `2026-11-14T${String(hour).padStart(2, "0")}:00:00.000Z`;
const event = (id: string, placement: "occurred" | "active" | "today", hour: number, extra: Record<string, unknown> = {}) => ({ event_id: id, subject: { kind: "homebg_item", id }, title: `事件 ${id}`, summary: "", content: "",
  facts: [], category: "personal", placement, occurred_at: at(hour), needs_attention: false, open: null, ...extra });
const task = (id: string, serves: string[], extra: Record<string, unknown> = {}) => ({ subject: { kind: "homebg_task", id }, title: `任务 ${id}`, state: "running", details: [], waiting: false,
  updated_at: at(9), executor: { kind: "plugin", label: "示例" }, serves: serves.map(item => ({ kind: "homebg_item", id: item })), scope: "project", commands: [], decisions: [], open: null, ...extra });
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const person = (projectId: string, permissions: readonly string[] = [MAINLINE_READ_PERMISSION, "homebg:read"], change: Partial<ActionCallContext> = {}): ActionCallContext =>
  ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId, permissions: [...permissions], ...change });

test("WLN-37, WLN-38 mainline.line.read puts an installed plugin's events on the line by its registration: each is placed by its owner, moved beside now while a task behind it is under way or waits, and ordered within its wing", { timeout: 60_000 }, async t => {
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [
    task("t-run", ["done-old"]), task("t-wait", ["due-late"], { waiting: true, state: "answer" }), task("t-ended", ["done-new"], { state: "round-ended" }), task("t-free", []), task("t-two", ["done-old"], { state: "queued" }),
  ] }));
  plugin.state.events = () => ({ source: SOURCE, events: [
    event("done-old", "occurred", 6), event("done-new", "occurred", 9, { state: "done" }), event("done-mid", "occurred", 8),
    event("active", "active", 7, { state: "doing" }),
    event("due-late", "today", 5, { scheduled_at: at(18) }), event("due-soon", "today", 9, { scheduled_at: at(12), needs_attention: true }), event("due-none", "today", 15),
  ] });
  const rig = await backgroundRig(t, plugin, ["A"]);
  const a = rig.project("A"), client = typedActionClient(rig.host.actionClient(a));
  const line = await client.invoke(person(a.project_id), mainlineActions.line, WINDOW);
  assert.deepEqual(line.issues, []);
  assert.deepEqual(line.events.map(row => [row.event_id, row.wing, row.rank]), [
    ["done-new", "done", 0], ["done-mid", "done", 1],                    // what is done, newest nearest to now
    ["due-late", "now", 0], ["active", "now", 1], ["done-old", "now", 2], // beside now: what waits first, then the newest
    ["due-soon", "next", 0], ["due-none", "next", 1],                     // ahead: by when it starts or falls due
  ]);
  const by = (id: string) => line.events.find(row => row.event_id === id)!;
  // A task under way behind a finished event shows it in progress; a waiting one shows it waiting on the person (WLN-38).
  assert.deepEqual(by("done-old").tasks, { running: 2, waiting: 0, refs: [{ kind: "homebg_task", id: "t-run" }, { kind: "homebg_task", id: "t-two" }] });
  assert.equal(by("done-old").line_state, "running"); assert.equal(by("done-old").waiting, false);
  assert.deepEqual(by("due-late").tasks, { running: 0, waiting: 1, refs: [{ kind: "homebg_task", id: "t-wait" }] });
  assert.equal(by("due-late").line_state, "answer"); assert.equal(by("due-late").waiting, true);
  // A task that ended leaves the event where its owner put it, in its owner's state; the task is still named behind it.
  assert.deepEqual([by("done-new").wing, by("done-new").line_state, by("done-new").tasks], ["done", "done", { running: 0, waiting: 0, refs: [{ kind: "homebg_task", id: "t-ended" }] }]);
  assert.equal(by("active").line_state, "doing");
  assert.equal(by("due-none").line_state, undefined, "an event with no state and nothing behind it shows none");
  assert.deepEqual([by("due-soon").waiting, by("due-soon").needs_attention], [false, true], "worth a look is the owner's own word, and is not counted as stopped");
  // Who registered it rides with the event; no progress of a task is copied into the line.
  assert.equal(by("active").source.capability_id, "homebg.events"); assert.deepEqual(by("active").origin, SOURCE);
  assert.doesNotMatch(JSON.stringify(line.events), /任务 t-run|updated_at/);
  // The task table the line was placed with comes beside it, the same rows a read of the table gives (N42: one read for both).
  assert.deepEqual(line.table, await client.invoke(person(a.project_id), mainlineActions.tasks, {}), "the table beside the line is the task table itself");
  assert.deepEqual(plugin.state.eventCalls.at(-1), { project: a.project_id, query_only: true }, "the registrant is asked read-only, in the caller's project");

  // An Agent reads the same registrants through its own client (the Assistant's read of the line). A task provider answers only the
  // person (S-49), so what is behind an event is not in an Agent's answer: every event sits where its owner put it.
  const agent = await client.invoke(person(a.project_id, undefined, { audience: "agent", principal: { kind: "assistant" }, actor_id: "agent:test" }), mainlineActions.line, WINDOW);
  assert.deepEqual(agent.events.map(row => row.id).sort(), line.events.map(row => row.id).sort());
  assert.deepEqual(agent.events.map(row => [row.event_id, row.wing, row.tasks.refs.length]).filter(row => row[0] === "done-old" || row[0] === "due-late"), [["done-old", "done", 0], ["due-late", "next", 0]]);
});

test("WLN-37 a registrant that is off says nothing, one that cannot answer or answers out of its declaration is an issue by its code, and the rest of the line stands; a caller that may not read a registrant does not have it asked", { timeout: 60_000 }, async t => {
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [task("t1", ["e1"])] }));
  plugin.state.events = () => ({ source: SOURCE, events: [event("e1", "active", 9)] });
  const rig = await backgroundRig(t, plugin, ["A", "Off"], { off: ["Off"] });
  const a = rig.project("A"), client = typedActionClient(rig.host.actionClient(a)), me = person(a.project_id);

  const off = rig.project("Off"), before = plugin.state.eventCalls.length;
  assert.deepEqual(await rig.host.actionClient(off).invoke(person(off.project_id), mainlineActions.line, WINDOW), { events: [], table: { tasks: [], issues: [] }, issues: [] });
  assert.equal(plugin.state.eventCalls.length, before, "a registrant that is off is not called");

  const issuesOf = async () => (await client.invoke(me, mainlineActions.line, WINDOW)).issues.map(issue => [issue.source.capability_id, issue.code]);
  plugin.state.events = () => { throw new ActionError("homebg.broken", "secret detail the registrant wrote", { text_key: "" }); };
  const failed = await client.invoke(me, mainlineActions.line, WINDOW);
  assert.deepEqual(failed.events, []);
  assert.deepEqual(failed.issues.map(issue => [issue.source.capability_id, issue.code]), [["homebg.events", "homebg.broken"]]);
  assert.doesNotMatch(JSON.stringify(failed), /secret detail/, "what a registrant says in its error stays out");
  plugin.state.events = () => ({ source: SOURCE, events: [event("e1", "active", 9), event("e1", "active", 8)] });
  assert.deepEqual(await issuesOf(), [["homebg.events", "actions.event_invalid"]], "an event id said twice voids the answer");
  plugin.state.events = () => ({ source: SOURCE, events: [event("e1", "active", 9, { subject: { kind: "someone_elses", id: "x" } })] });
  assert.deepEqual(await issuesOf(), [["homebg.events", "actions.event_invalid"]], "an object kind it did not declare voids the answer");
  // The task table failing is its own issue; the events still stand.
  plugin.state.events = () => ({ source: SOURCE, events: [event("e1", "active", 9)] });
  plugin.state.answer = () => ({ tasks: "none" });
  const half = await client.invoke(me, mainlineActions.line, WINDOW);
  assert.deepEqual(half.events.map(row => [row.event_id, row.tasks.running]), [["e1", 0]]);
  assert.deepEqual(half.issues.map(issue => [issue.source.capability_id, issue.code]), [["homebg.tasks", "actions.output_invalid"]]);

  // The refusals.
  const asked = plugin.state.eventCalls.length;
  assert.deepEqual(await client.invoke(person(a.project_id, [MAINLINE_READ_PERMISSION]), mainlineActions.line, WINDOW), { events: [], table: { tasks: [], issues: [] }, issues: [] });
  assert.equal(plugin.state.eventCalls.length, asked, "the registrant was not asked on behalf of a caller that may not read it");
  await assert.rejects(client.invoke(person(a.project_id, ["homebg:read"]), mainlineActions.line, WINDOW), code("actions.forbidden"), "the read itself needs its own permission");
  await assert.rejects(client.invoke(me, mainlineActions.line, { ...WINDOW, now: "2026-11-16T00:00:00.000Z" }), code("actions.input_invalid"), "a window that does not hold its own now");
  assert.equal(plugin.state.eventCalls.length, asked);
});

test("WLN-08 N42 event membership asks only the matching registrants as the reader, on every call", { timeout: 60_000 }, async t => {
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [] }));
  const subject = { kind: "homebg_item", id: "e1" };
  plugin.state.events = () => ({ source: SOURCE, events: [event(subject.id, "active", 7)] });
  const rig = await backgroundRig(t, plugin, ["A"]);
  const project = rig.project("A"), client = rig.host.actionClient(project);
  const me = person(project.project_id);
  const lookup = (wanted = subject, caller = me) => client.invoke(caller, mainlineActions.contains, { subject: wanted, window: WINDOW });
  assert.deepEqual(await lookup({ ...subject, kind: "homebg_task" }), { on_line: false });
  assert.equal(plugin.state.eventCalls.length, 0, "a different kind with the same id does not query this registrant");
  assert.deepEqual(await lookup(), { on_line: true });
  assert.deepEqual(plugin.state.eventCalls, [{ project: project.project_id, query_only: true }]);
  assert.deepEqual(await lookup(subject, person(project.project_id, [MAINLINE_READ_PERMISSION])), { on_line: false });
  assert.equal(plugin.state.eventCalls.length, 1, "the registrant may not be read with these grants");
  for (const events of [[], [event("other", "active", 7)], [event("e1", "active", 7), event("e1", "active", 7)]]) {
    plugin.state.events = () => ({ source: SOURCE, events });
    assert.deepEqual(await lookup(), { on_line: false });
  }
  assert.equal(plugin.state.eventCalls.length, 4, "disappeared and invalid reports are checked anew");
  assert.equal(plugin.state.calls.length, 0, "no membership lookup needs a task provider");
  await assert.rejects(lookup(subject, person(project.project_id, ["homebg:read"])), code("actions.forbidden"));
  const discover = t.mock.method(client, "discover"), matching = t.mock.method(client as Required<typeof client>, "discoverMatching"), invoke = t.mock.method(client, "invoke");
  plugin.state.events = () => ({ source: SOURCE, events: [event(subject.id, "active", 7)] });
  assert.deepEqual(await workLineContains(me, client, { subject, window: WINDOW }), { on_line: true });
  assert.deepEqual([discover.mock.callCount(), matching.mock.callCount()], [0, 1], "one read, of the registrants alone");
  assert.deepEqual(invoke.mock.calls.map(call => call.arguments[1].capability_id), ["homebg.events"]);
});

test("reading what waits on the person asks a Host's client only for what tells events or tasks, never for the whole directory", async () => {
  const view = (capability_id: string, action: Partial<ActionView["action"]>) => ({ capability_id, operation: "query", provider: { provider_id: "p", title: "P", kind: "plugin" },
    action: { title: capability_id, subject_kinds: ["note"], ...action }, availability: { available: true } }) as unknown as ActionView;
  const events = view("p.events", { input_type: WORK_EVENTS_INPUT_TYPE, output_type: WORK_EVENTS_OUTPUT_TYPE }), other = view("p.other", { input_type: "p.in", output_type: "p.out" });
  const now = "2026-12-30T10:00:00.000Z", asked: string[] = [];
  const client: MainlineClient = {
    discover: () => { throw new Error("the whole directory was read"); },
    discoverOne: () => undefined,
    discoverMatching: (_caller, select) => [events, other].filter(one => { const kept = select(one); if (kept) asked.push(one.capability_id); return kept; }),
    invoke: async () => ({ source: { surface: "notes", title: "Notes", icon: "note" }, events: [{ event_id: "e1", subject: { kind: "note", id: "n1" }, title: "Read me", summary: "", content: "", facts: [],
      category: "personal", placement: "active", occurred_at: now, state: "answer", needs_attention: true, open: null }] }),
  };
  const caller = { actor_id: "me", project_id: "project", audience: "user", permissions: [] } as unknown as ActionCallContext;
  const read = await readWaiting(caller, client, { now, from: "2026-12-30T00:00:00.000Z", to: "2026-12-31T00:00:00.000Z" });
  assert.deepEqual(asked, ["p.events"]);
  assert.deepEqual(read.items.map(item => item.subject), [{ kind: "note", id: "n1" }]);
});

// PWA-138: the head, the marks and the panel count from one read of the same facts.
test("WLN-39 attention.waiting.read counts what waits on the person once per object, from the same line and task table: the number at the head of the line, the marks on events and the panel's waiting rows agree", { timeout: 60_000 }, async t => {
  const plugin = backgroundPlugin(() => ({ source: SOURCE, tasks: [
    task("t-wait", ["e-task"], { waiting: true, state: "answer", updated_at: at(9) }), task("t-wait-2", ["e-task"], { waiting: true, state: "approval", updated_at: at(8) }),
    task("t-free", [], { waiting: true, state: "answer", updated_at: at(7), open: { kind: "item", surface: BACKGROUND_PLUGIN_ID, id: "t-free", title: "任务", label: "打开" } }),
    task("t-off-line", ["not-on-the-line"], { waiting: true, state: "answer", updated_at: at(6) }), task("t-run", ["e-own"]),
  ] }));
  plugin.state.events = () => ({ source: SOURCE, events: [event("e-task", "occurred", 5), event("e-own", "today", 4, { state: "approval", needs_attention: true }), event("e-both", "active", 3, { state: "approval", needs_attention: true }), event("e-quiet", "active", 2), event("e-look", "today", 1, { needs_attention: true })] });
  const rig = await backgroundRig(t, plugin, ["A"]);
  const a = rig.project("A"), client = typedActionClient(rig.host.actionClient(a)), me = person(a.project_id, [MAINLINE_READ_PERMISSION, "homebg:read"]);
  const waiting = await client.invoke(me, mainlineActions.waiting, WINDOW);
  assert.deepEqual(waiting.items.map(item => [item.subject.id, item.source, item.task?.id]), [
    ["e-task", "task", "t-wait"],        // an event with two tasks waiting behind it is one item
    ["t-free", "task", "t-free"],        // a waiting task that serves no event
    ["t-off-line", "task", "t-off-line"], // one whose event is not on this line
    ["e-own", "event", undefined], ["e-both", "event", undefined],  // events their owner says wait
  ]);
  assert.deepEqual(waiting.counts, { total: 5 });
  assert.deepEqual(waiting.items[1]!.open, { kind: "item", surface: BACKGROUND_PLUGIN_ID, id: "t-free", title: "任务", label: "打开" });
  // The same call's line and table say the same: every waiting event of the line is in it, and every waiting row of the panel is behind one of its items.
  const line = await client.invoke(me, mainlineActions.line, WINDOW), table = await client.invoke(me, mainlineActions.tasks, {});
  assert.deepEqual(line.events.filter(row => row.waiting).map(row => row.id).sort(), waiting.items.flatMap(item => item.event_id ? [item.event_id] : []).sort());
  const covered = new Set(waiting.items.flatMap(item => [item.subject.id, ...(item.task ? [item.task.id] : [])]));
  for (const row of table.tasks.filter(task => task.waiting)) assert.ok(covered.has(row.subject.id) || row.serves.some(served => covered.has(served.id)), row.subject.id);
  const longId = "x".repeat(201);
  plugin.state.answer = () => ({ source: SOURCE, tasks: [
    task(longId, [], { waiting: true, state: "answer", updated_at: "2026-11-14T01:30:00-08:00" }),
    task("earlier", [], { waiting: true, state: "answer", updated_at: at(8) }),
  ] });
  plugin.state.events = () => ({ source: SOURCE, events: [
    event("first", "active", 4, { state: "approval", needs_attention: true }),
    event("other", "active", 7, { state: "approval", needs_attention: true }),
    event("last", "active", 1, { subject: { kind: "homebg_item", id: "first" }, state: "approval", needs_attention: true, occurred_at: "2026-11-14T01:00:00-08:00" }),
  ] });
  const updatedLine = await client.invoke(me, mainlineActions.line, WINDOW);
  assert.deepEqual(updatedLine.events.map(row => row.title), ["事件 last", "事件 other", "事件 first"]);
  assert.deepEqual(updatedLine.table.tasks.map(row => row.subject.id), [longId, "earlier"]);
  const updated = await client.invoke(me, mainlineActions.waiting, WINDOW);
  assert.deepEqual(updated.items.map(item => item.subject.id), [longId, "first", "earlier", "other"]);
  assert.equal(updated.items[1]!.event_id, updatedLine.events[0]!.id);
  assert.equal(updated.counts.total, 4);
  // A task that was cut off, or whose end nobody knows, stops for the person as one that asks does, also behind an event; one that ended badly says so itself.
  plugin.state.answer = () => ({ source: SOURCE, tasks: [task("t-cut", ["e-cut"], { state: "interrupted", updated_at: at(9) }), task("t-check", [], { state: "verify", updated_at: at(8) }), task("t-failed", [], { state: "failed", updated_at: at(7) })] });
  plugin.state.events = () => ({ source: SOURCE, events: [event("e-cut", "today", 4), event("e-seen", "occurred", 3, { state: "failed" })] });
  const stopped = await client.invoke(me, mainlineActions.waiting, WINDOW), shown = (await client.invoke(me, mainlineActions.line, WINDOW)).events;
  assert.deepEqual([stopped.items.map(item => item.subject.id), stopped.counts.total], [["e-cut", "t-check"], 2]);
  assert.deepEqual(shown.map(row => [row.id.includes("e-cut"), row.waiting, row.line_state]).sort(), [[false, false, "failed"], [true, true, "interrupted"]]);
  // Nothing waits: an empty answer, not an error.
  plugin.state.answer = () => ({ source: SOURCE, tasks: [] }); plugin.state.events = () => ({ source: SOURCE, events: [event("e-quiet", "active", 2)] });
  assert.deepEqual(await client.invoke(me, mainlineActions.waiting, WINDOW), { items: [], counts: { total: 0 }, issues: [] });
  await assert.rejects(client.invoke(person(a.project_id, ["homebg:read"]), mainlineActions.waiting, WINDOW), code("actions.forbidden"));
});

test("X1-09 D8: gatherWorkEvents has no 5s wall-clock cutoff and preserves an authorized late result after caller cancellation", async t => {
  const provider = backgroundPlugin(() => ({ source: SOURCE, tasks: [] }));
  const rig = await backgroundRig(t, provider, ["Late line"]), project = rig.project("Late line");
  const caller = person(project.project_id), client = rig.host.actionClient(project);
  const views = (await client.discover(caller)).filter(view => view.provider.plugin_id === provider.definition.manifest.plugin_uuid && isWorkEventSource(view));
  assert.equal(views.length, 1); const view = views[0]!;
  const pages = pluginPagesFor(rig.home), owner = pages.refreshOwner(provider.definition.manifest.plugin_uuid, project.project_id)!.owner;
  const reader = new AbortController();
  t.after(() => reader.abort());
  t.mock.timers.enable({ apis: ["setTimeout"] });

  // 1. A slow healthy provider taking >5s (10s) completes cleanly on the first read without a wall-clock cutoff.
  const slowEntered = Promise.withResolvers<void>(), slowFinished = Promise.withResolvers<WorkEventCollection>();
  const slowRead = gatherWorkEvents(caller, client, WINDOW, views, (_view, _window, _read, late) =>
    pages.events.slices.read(owner, "mainline", reader.signal, view.capability_id, JSON.stringify({ ...WINDOW, now: "2026-11-14T10:00:01.000Z" }), () => {},
      () => { slowEntered.resolve(); return slowFinished.promise; }, late, revision => pages.events.late(owner, "mainline", reader.signal, owner.partition_id, revision)));
  await slowEntered.promise;
  t.mock.timers.tick(10_000);
  slowFinished.resolve({ source: SOURCE, events: [], revision: "slow-line-1" });
  const slowAnswers = await slowRead;
  assert.deepEqual(slowAnswers.map(answer => [answer.failure, answer.revision]), [[undefined, "slow-line-1"]]);

  // 2. When the caller explicitly cancels while the provider finishes, the authorized late result is still preserved via slice cache + invalidate.
  const entered = Promise.withResolvers<void>(), finished = Promise.withResolvers<WorkEventCollection>(), signalled = Promise.withResolvers<void>();
  t.after(pages.events.subscribe(pages.events.cursor, frame => { if (frame.kind === "invalidate" && frame.partition_id === project.project_id && frame.plugin_uuid === owner.plugin_uuid && frame.topics.includes("mainline")) signalled.resolve(); }, reader.signal));
  const cancel = new AbortController();
  const cancelledRead = gatherWorkEvents({ ...caller, signal: cancel.signal }, client, WINDOW, views, (_view, _window, _read, late) =>
    pages.events.slices.read(owner, "mainline", reader.signal, view.capability_id, JSON.stringify(WINDOW), () => {},
      () => { entered.resolve(); return finished.promise; }, late, revision => pages.events.late(owner, "mainline", reader.signal, owner.partition_id, revision)));
  await entered.promise;
  cancel.abort(new Error("line read cancelled"));
  await assert.rejects(cancelledRead, /line read cancelled/);
  finished.resolve({ source: SOURCE, events: [], revision: "line-1" }); await signalled.promise;
  const restored = await gatherWorkEvents(caller, client, WINDOW, views, () => pages.events.slices.read(owner, "mainline", reader.signal,
    view.capability_id, JSON.stringify(WINDOW), () => {}, () => assert.fail("the late answer is reused"), () => false, () => assert.fail("already delivered")));
  assert.deepEqual(restored.map(answer => [answer.revision, answer.events]), [["line-1", []]]);
});

test("a long text of an event is not carried to the line: its summary stands there, and the whole is read from its owner", async () => {
  const about = (event_id: string, content: string) => ({ event_id, subject: { kind: "note", id: event_id }, title: event_id, summary: "一句话", content, facts: [], category: "personal", placement: "occurred",
    occurred_at: WINDOW.now, needs_attention: false, open: null });
  const view = { capability_id: "notes.events", provider: { provider_id: "notes", title: "Notes", kind: "plugin" }, availability: { available: true }, action: { subject_kinds: ["note"] } } as unknown as Parameters<typeof gatherWorkEvents>[3][number];
  const client = { invoke: async () => ({ source: SOURCE, events: [about("short", "字".repeat(2_000)), about("mail", "字".repeat(2_001))] }) } as unknown as Parameters<typeof gatherWorkEvents>[1];
  const [answer] = await gatherWorkEvents(person("p"), client, WINDOW, [view]);
  assert.deepEqual(answer!.events!.map(event => event.content), ["字".repeat(2_000), "一句话"]);
});

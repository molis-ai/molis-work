import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_LINE_ACTIONS, ASSISTANT_TASK_TABLE_ACTION, ASSISTANT_WORK_KIND, assistantLineRegistration, type AssistantLineSource } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { BACKGROUND_TASKS_OUTPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, TASK_SERVES_RELATION, ActionError, type ActionCallContext, type BackgroundTaskCollection, type TaskServesResult, type WorkEventCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { assistantLineSource } from "../horizontal/assistant/dist/assistant-line-actions.js";
import type { BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { workPathOf } from "@molis-ai/molis-work-contracts/services/work-line";
import { isWorkEventSource } from "@molis-ai/molis-work-service-mainline";
import { isProjectReadQuery } from "@molis-ai/molis-work-plugin-sdk";

// specs/work-line §5, §6 (WLN-37, WLN-38, WLN-39): the Assistant reports its works on the line like any registrant and any
// task provider, through actions found by their types; which event a background task is done for is kept on the task. There is
// no main conversation (user decision 2026-12-01): a conversation is on the line while something in it goes on, and leaves it after.

type Works = Awaited<ReturnType<AssistantLineSource["works"]>>;
type Work = Works[number]["work"];
const at = (minute: number) => `2026-11-14T08:${String(minute).padStart(2, "0")}:00.000Z`;
const WINDOW = { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z", now: "2026-11-14T09:00:00.000Z" };

function harness() {
  const base = (id: string, title: string, minute: number, more: Partial<Work> = {}): Work => ({ work_id: id, revision: 1, title, scope: { kind: "project", project_id: "p1" }, origin: null,
    executor: { kind: "assistant" }, session_id: `s-${id}`, draft: "", draft_revision: 1, created_at: at(0), updated_at: at(minute), archived: false, actor_id: "local-person",
    project_ref: { project_id: "p1", storage_key: "memory:p1" }, ...more });
  const delegated = (node: string) => ({ delegated_by: { taskboard_id: "g-chat", node_id: node, title: "起草通知", acceptance: "完成" } });
  const works: Works = [
    // A question asked and answered: the completed conversation is a recent event while it falls within the window.
    { work: base("chat", "今天周几", 50), state: "completed" },
    // A reply into someone's comment thread: never an event or a task.
    { work: base("thread", "评论里的讨论", 51, { reply_target: { provider_id: "docs", subject_kind: "doc", subject_id: "d1", thread_id: "th1", title: "方案文档" } }), state: "running" },
    { work: base("report", "季度报告", 40), state: "completed" },
    { work: base("plan", "发布计划", 45), state: "waiting-input" },
    { work: base("errand", "查一下汇率", 46, { ...delegated("p-1"), character: { character_id: "editor", ref: { kind: "project", member_id: "editor" }, title: "严格的编辑" } }), state: "running" },
    { work: base("tracked", "整理访谈", 47, { ...delegated("p-2"), line_event: true }), state: "waiting-review",
      reviews: [{ review_id: "r1", version: "v-r1", decisions: { approve: { available: true }, reject: { available: true } }, kind: "operation", run_id: "run-1", summary: "把访谈整理成三段", fields: [{ label: "标题", value: "访谈纪要" }, { label: "正文", value: "三段" }], requested_at: at(47) },
        { review_id: "r2", version: "v-r2", decisions: { approve: { available: true }, reject: { available: true } }, kind: "text-edit", run_id: "run-1", summary: "改 notes.md", fields: [], requested_at: at(47) }] },
    { work: base("for-plan", "补发布说明", 48, { ...delegated("p-3"), serves: [{ kind: ASSISTANT_WORK_KIND, id: "plan" }] }), state: "running" },
    { work: base("done-errand", "查了天气", 30, delegated("p-4")), state: "completed" },
    // Said by the person in a plugin event's tab (specs/work-line §4.4): a work done for that event, not an event of its own.
    { work: base("about-todo", "先问预算", 49, { serves: [{ kind: "todo_item", id: "t1" }] }), state: "running" },
    // A conversation that has paused while a part it handed out still goes on: on the line until that part ends.
    { work: base("drafting", "起草通知", 41), state: "completed" },
    { work: base("for-drafting", "核对名单", 42, { ...delegated("p-5"), serves: [{ kind: ASSISTANT_WORK_KIND, id: "drafting" }] }), state: "running" },
  ];
  const quiet = new Set<string>();
  const settled: ReturnType<AssistantLineSource["settled"]> = [
    { work: works.find(one => one.work.work_id === "plan")!.work, note: { note_id: "n1", at: at(44), by: "person", text: "几点开放？", said: ["18:30"] } },
    { work: works.find(one => one.work.work_id === "plan")!.work, note: { note_id: "n2", at: at(45), by: "person", text: "给场地方发信", decision: "approve" } },
    { work: works.find(one => one.work.work_id === "plan")!.work, note: { note_id: "n3", at: at(46), by: "assistant", text: "场地方周五回信" } },
  ];
  const placed: Array<{ work_id: string; to: { serves: unknown[]; line_event: boolean } }> = [], stopped: string[] = [], asked: string[] = [], tables: string[] = [], decided: Array<{ work_id: string; review_id: string; version: string; decision: string; note?: string }> = [];
  const source: AssistantLineSource = {
    works: async project => { asked.push(project); return project === "p1" ? works : []; },
    place: (workId, to) => {
      placed.push({ work_id: workId, to });
      const found = works.find(one => one.work.work_id === workId)!;
      const { serves: _serves, line_event: _event, ...rest } = found.work;
      found.work = { ...rest, ...(to.serves.length ? { serves: to.serves.map(one => ({ kind: one.kind, id: one.id })) } : {}), ...(to.line_event ? { line_event: true as const } : {}) };
      return found.work;
    },
    stop: async workId => { stopped.push(workId); },
    incognito: id => quiet.has(id),
    titles: async (_project, ids) => ({ names: new Map(ids.map(id => [id, id])), unread: false }),
    decide: async (workId, input) => { decided.push({ work_id: workId, ...input }); },
    // The project's whole table as the person reads it: the Assistant's rows and another provider's, with what can be done to them.
    line: async (project, plugin) => { tables.push(plugin ? project + " for a plugin" : project); const table: BackgroundTasksReadResult = { issues: [{ source: { capability_id: "broken.tasks", provider_id: "broken" }, title: "坏掉的提供方", code: "broken.secret_detail" }], tasks: [
      { id: "row-1", source: { capability_id: "coding.background.tasks", provider_id: "coding" }, origin: { surface: builtinPluginUuid("coding"), title: "Coding", icon: "code" }, subject: { kind: "coding_session", id: "s1" }, title: "修登录",
        state: "running", step: { text: "跑了 3 项" }, details: [], waiting: false, updated_at: at(48), executor: { kind: "plugin", label: "Coding" }, serves: [{ kind: "coding_session", id: "s1" }], scope: "project",
        commands: [{ role: "stop", action: { capability_id: "coding.background.stop", provider_id: "coding" }, input: { session_id: "s1", task_id: "t1" }, summary: "停止 dev server" }], decisions: [], open: null },
      { id: "row-2", source: { capability_id: "assistant.background.tasks", provider_id: "system.assistant.rules" }, origin: { surface: "assistant", title: "助理", icon: "assistant" }, subject: subject("tracked"), title: "整理访谈",
        state: "approval", details: [], waiting: true, updated_at: at(47), executor: { kind: "assistant", label: "助理" }, serves: [subject("tracked")], scope: "project", commands: [],
        decisions: [{ id: "r1", ask: "把访谈整理成三段", changes: [{ label: "标题", value: "访谈纪要" }], answers: [{ role: "approve", action: { capability_id: "assistant.background.decide", provider_id: "system.assistant.rules" }, input: { work_id: "tracked", review_id: "r1", version: "v-r1", decision: "approve" }, summary: "同意" }] }], open: null }] };
      return { table, issues: table.issues, path: workPathOf({ events: [], tasks: table.tasks, mainline: { groups: [{ group_id: "now", items: [{ item_id: "it-1", pinned: false }, { item_id: "it-2", pinned: false }] }], first: null, orders: [] },
        itemOf: one => one.id === "tracked" ? "it-1" : undefined, completes: new Set(), putOffs: [], now: WINDOW.now, dayOf: value => value.slice(0, 10) }) }; },
    settled: project => project === "p1" ? settled : [],
  };
  const registration = assistantLineRegistration(() => source);
  let effects = 0;
  const actions = new ActionService(undefined, { beforeEffect: async () => { effects++; } });
  actions.registerProvider({
    provider: { provider_id: "system.assistant.rules", title: "Assistant", kind: "system" },
    definitions: registration.definitions,
    handlers: registration.handlers,
  });
  const person: ActionCallContext = { actor_id: "local-person", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const invoke = <T>(capability: string, input: unknown, caller: ActionCallContext = person) =>
    actions.invoke(caller, { capability_id: capability, provider_id: "system.assistant.rules" }, input) as Promise<T>;
  return { registration, actions, invoke, works, quiet, settled, placed, stopped, asked, decided, tables, effects: () => effects };
}
const subject = (id: string) => ({ kind: ASSISTANT_WORK_KIND, id });
installHostUiText();

// Text on the line and in the table is said in the reader's language when it is read; nothing of it is kept (AGENTS.md 界面文字).
test("WLN-37 WLN-39: the Assistant's events and task rows are worded in the reader's language", async () => {
  const { invoke } = harness();
  const read = (locale: "zh" | "en") => runWithLocale(locale, async () => ({
    events: await invoke<WorkEventCollection>(ASSISTANT_LINE_ACTIONS.events.capability_id, WINDOW),
    tasks: await invoke<BackgroundTaskCollection>(ASSISTANT_LINE_ACTIONS.tasks.capability_id, {}),
  }));
  const zh = await read("zh"), en = await read("en");
  assert.equal(zh.events.source.title, "助理"); assert.equal(en.events.source.title, "Assistant");
  const step = (answer: typeof en, id: string) => answer.tasks.tasks.find(task => task.subject.id === id)!;
  assert.equal(step(zh, "errand").step?.text, "进行中"); assert.equal(step(en, "errand").step?.text, "In progress");
  assert.equal(step(en, "tracked").decisions[0]!.why, "Your settings require confirmation before this step.");
  assert.equal(step(en, "errand").commands[0]!.summary, "Stop “查一下汇率”", "the person's own words stay as written");
  const text = JSON.stringify(en);
  for (const own of ["查一下汇率", "整理访谈", "发布计划", "补发布说明", "先问预算", "把访谈整理成三段", "访谈纪要", "三段", "改 notes.md", "标题", "正文", "严格的编辑", "起草通知", "核对名单"]) assert.ok(text.includes(own) || !own, own);
  assert.doesNotMatch(text.replace(/今天周几|查一下汇率|整理访谈|季度报告|发布计划|补发布说明|先问预算|把访谈整理成三段|访谈纪要|三段|改 notes\.md|标题|正文|严格的编辑|查了天气|起草通知|核对名单|几点开放？|给场地方发信|场地方周五回信/g, ""), /[\u4e00-\u9fff]/, "nothing the Host words is left in Chinese");
});

test("WLN-37: the Assistant registers its events and tasks by the same typed actions as any plugin, on its own provider", () => {
  const A = ASSISTANT_LINE_ACTIONS;
  assert.equal(A.events.action.output_type, WORK_EVENTS_OUTPUT_TYPE);
  assert.ok(isWorkEventSource({ ...A.events, provider: { provider_id: A.events.provider_id!, title: "助理", kind: "system" } } as Parameters<typeof isWorkEventSource>[0]), "found by the event registry's two types");
  assert.equal(A.tasks.action.output_type, BACKGROUND_TASKS_OUTPUT_TYPE);
  assert.ok(isProjectReadQuery(A.tasks), "the project's panel may read it: a read-only project query (S-49)");
  assert.deepEqual(A.tasks.action.audiences, ["user"], "S-49: a task table answers the person only");
  assert.deepEqual([A.servesList, A.servesBind, A.servesRelease, A.servesCreate].map(one => [one.action.placement_relation?.relation, one.action.placement_relation?.role]),
    [[TASK_SERVES_RELATION, "list"], [TASK_SERVES_RELATION, "bind"], [TASK_SERVES_RELATION, "release"], [TASK_SERVES_RELATION, "create"]]);
  for (const one of Object.values(A)) assert.deepEqual(one.action.subject_kinds, [ASSISTANT_WORK_KIND]);
  assert.equal(harness().registration.definitions.length, Object.keys(A).length + 1, "and the reading copy of the task table for its own Agent");
});

test("WLN-37 WLN-38: a conversation is on the line while something in it is under way, waits on the person, or a part it handed out goes on; completed conversations in the window are recent events, while passing errands stay off the line", async () => {
  const { invoke } = harness();
  const answer = await invoke<WorkEventCollection>("assistant.events", WINDOW);
  assert.equal(answer.source.surface, "assistant");
  assert.deepEqual(answer.events.filter(event => !event.along_the_way).map(event => [event.subject.id, event.placement, event.state, event.needs_attention]),
    [["chat", "occurred", "done", false], ["report", "occurred", "done", false], ["plan", "active", "answer", false], ["tracked", "active", "approval", false], ["drafting", "active", "done", false]]);
  assert.deepEqual(answer.events.filter(event => event.event_kind === "work-finished").map(event => event.subject.id), ["chat", "report", "drafting"]);
  // Later windows keep ongoing work, but leave completed conversations behind.
  const later = await invoke<WorkEventCollection>("assistant.events", { from: "2026-11-15T00:00:00.000Z", to: "2026-11-16T00:00:00.000Z", now: "2026-11-15T09:00:00.000Z" });
  assert.deepEqual(later.events.filter(event => !event.along_the_way).map(event => event.subject.id), ["plan", "tracked", "drafting"]);
});

// Decision 78 / specs/work-mainline §4.1: the project's board says which conversations still have steps left.
test("a conversation whose round ended with steps left on its board stays on the line, stopped; one that only chatted does not", async () => {
  const { invoke, works } = harness();
  Object.assign(works.find(one => one.work.work_id === "report")!, { in_hand: true });
  const { events } = await runWithLocale("zh", () => invoke<WorkEventCollection>("assistant.events", { from: "2026-11-15T00:00:00.000Z", to: "2026-11-16T00:00:00.000Z", now: "2026-11-15T09:00:00.000Z" }));
  const report = events.find(event => event.subject.id === "report")!;
  assert.deepEqual([report.placement, report.state, report.event_kind, report.needs_attention, report.summary], ["active", "paused", undefined, false, "仍有步骤未完成"]);
  assert.equal(events.some(event => event.subject.id === "chat"), false);
});

test("122-4 a conversation the person goes on with is told of however long ago it was, until it is finished; it counts as nothing that waits", async () => {
  const { invoke, works, quiet } = harness(), later = { from: "2026-12-15T00:00:00.000Z", to: "2026-12-16T00:00:00.000Z", now: "2026-12-15T09:00:00.000Z" };
  const said = async (window = later) => (await invoke<WorkEventCollection>("assistant.events", window)).events.filter(event => event.left_open !== undefined).map(event => [event.subject.id, event.placement, event.needs_attention, event.left_open]);
  const report = works.find(one => one.work.work_id === "report")!;
  assert.deepEqual([await said(), await said(WINDOW)], [[], [["chat", "occurred", false, false], ["report", "occurred", false, false]]], "nobody said so: it goes with its window");
  report.work = { ...report.work, goes_on: true };
  for (const state of ["completed", "failed", "stopped"] as const) { report.state = state; assert.deepEqual(await said(), [["report", "occurred", false, true]], state); }
  report.state = "running";
  assert.deepEqual(await said(), [], "under way it stands as what is under way");
  Object.assign(report, { state: "completed", work: { ...report.work, archived: true } });
  assert.deepEqual(await said(), [], "put away it is over");
  Object.assign(report, { state: "completed", work: { ...report.work, archived: false } });
  const read = (audience: "user" | "agent", window = later) => invoke<WorkEventCollection>("assistant.events", window, { actor_id: "local-person", project_id: "p1", audience, principal: audience === "user" ? { kind: "human", entry: "workbench" } : { kind: "assistant" }, permissions: [] });
  const names = async (...asked: Parameters<typeof read>) => (await read(...asked)).events.filter(event => event.left_open !== undefined).map(event => event.subject.id);
  assert.deepEqual([await names("user"), await names("agent"), await names("agent", WINDOW)], [["report"], [], []], "only the person's own line is told what they left open");
  // To anyone else a conversation that is or was incognito stands there without its name; one that stopped or failed is not there, as before.
  const told = async (audience: "user" | "agent") => (await read(audience, WINDOW)).events.filter(event => event.subject.id === "report").map(event => [event.title === "季度报告", event.open?.title === "季度报告"]);
  assert.deepEqual([await told("user"), await told("agent")], [[[true, true]], [[true, true]]]);
  quiet.add("report");
  assert.deepEqual([await told("user"), await told("agent")], [[[true, true]], [[false, false]]]);
  quiet.clear(); report.state = "failed";
  assert.deepEqual([(await told("user")).length, (await told("agent")).length], [1, 0]);
  report.state = "completed";
  // Finished, it is among what was done when that was said, so that it can be put back, however its last round ended and however long ago.
  for (const state of ["completed", "failed", "stopped"] as const) {
    Object.assign(report, { state, work: { ...report.work, goes_on: false, finished_at: "2026-12-15T08:00:00.000Z" } });
    assert.equal((await names("user", WINDOW)).includes("report"), false, "its old reply date does not also get the later finish");
    assert.equal((await names("user", { ...later, to: "2026-12-15T08:00:00.000Z", now: "2026-12-15T07:00:00.000Z" })).includes("report"), false);
    assert.equal((await names("user", { ...later, from: "2026-12-15T08:00:00.000Z" })).includes("report"), true);
    assert.deepEqual([await said(), (await read("user")).events.find(event => event.subject.id === "report")!.occurred_at], [[["report", "occurred", false, false]], "2026-12-15T08:00:00.000Z"], state);
    assert.equal((await names("user", { from: "2026-12-16T00:00:00.000Z", to: "2026-12-17T00:00:00.000Z", now: "2026-12-16T09:00:00.000Z" })).includes("report"), false, "it goes with its window then");
  }
  const next = { from: "2026-12-16T00:00:00.000Z", to: "2026-12-17T00:00:00.000Z", now: "2026-12-16T09:00:00.000Z" };
  const times = async (window: typeof later) => (await read("user", window)).events.filter(event => event.subject.id === "report").map(event => event.occurred_at);
  report.work = { ...report.work, title: "改名后的报告", updated_at: next.now };
  report.state = "completed";
  for (const since of [undefined, at(40)]) {
    report.since = since;
    assert.deepEqual([await times(later), await times(next)], [["2026-12-15T08:00:00.000Z"], []], "renaming alone does not move a finish");
  }
  report.since = "2026-12-16T07:00:00.000Z";
  assert.deepEqual([await times(later), await times(next)], [[], ["2026-12-16T07:00:00.000Z"]], "a new reply moves it to that reply, even after another rename");
  Object.assign(report, { state: "completed", work: { ...report.work, archived: true } });
  // A reply into a thread and a part that was handed out are no work of the person's own.
  for (const id of ["thread", "done-errand"]) { const one = works.find(({ work }) => work.work_id === id)!; Object.assign(one, { state: "completed", work: { ...one.work, goes_on: true } }); }
  assert.deepEqual(await said(), []);
});

test("S-49 what the person answered and decided is told to the person alone, about the conversation, as something behind now", async () => {
  const { invoke } = harness();
  const passed = async (caller?: Partial<ActionCallContext>) => (await runWithLocale("zh", () => invoke<WorkEventCollection>("assistant.events", WINDOW, { actor_id: "local-person", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], ...caller })))
    .events.filter(event => event.along_the_way);
  assert.deepEqual((await passed()).map(event => [event.event_id, event.subject.id, event.placement, event.title, event.summary]), [
    ["plan:n1", "plan", "occurred", "几点开放？ 已选择：18:30", ""], ["plan:n2", "plan", "occurred", "已批准：给场地方发信", ""], ["plan:n3", "plan", "occurred", "场地方周五回信", "助理的记录"]]);
  for (const [audience, principal] of [["agent", { kind: "assistant" }], ["mcp", { kind: "mcp_client", client_id: "test-client" }], ["workflow", { kind: "workflow", workflow_id: "test-workflow" }]] as const)
    assert.deepEqual(await passed({ audience, principal }), [], audience);
});

// PWA-138: task rows are the real works, with the owner's own controls.
test("WLN-39: every work under way is a row of the task table with whom it serves and its stop; a reply into a thread and ended works are not", async () => {
  const { invoke } = harness();
  const table = await invoke<BackgroundTaskCollection>("assistant.background.tasks", {});
  assert.deepEqual(table.tasks.map(task => [task.subject.id, task.state, task.waiting, task.serves.map(one => one.id)]), [
    ["plan", "answer", true, ["plan"]], ["errand", "running", false, []], ["tracked", "approval", true, ["tracked"]], ["for-plan", "running", false, ["plan"]], ["about-todo", "running", false, ["t1"]], ["for-drafting", "running", false, ["drafting"]]]);
  for (const task of table.tasks) {
    assert.deepEqual(task.commands.map(command => [command.role, command.action.capability_id, command.input]), [["stop", "assistant.background.stop", { work_id: task.subject.id }]]);
    // WLN-40: a task a Character carries says so; the rest are the Assistant's.
    assert.deepEqual(task.executor, task.subject.id === "errand" ? { kind: "character", label: "严格的编辑" } : { kind: "assistant", label: "助理" });
  }
});

test("WLN-34 WLN-38: which event a task is done for is kept on the task; a work that is an event itself, another project's task and an unknown one are refused and nothing is written", async () => {
  const { invoke, placed, effects } = harness();
  assert.deepEqual(await invoke<TaskServesResult>("assistant.serves.list", { task: subject("for-plan") }), { serves: [subject("plan")] });
  assert.deepEqual((await invoke<TaskServesResult>("assistant.serves.bind", { task: subject("errand"), event: { kind: "todo_item", id: "t1" } })).serves, [{ kind: "todo_item", id: "t1" }]);
  assert.deepEqual((await invoke<TaskServesResult>("assistant.serves.create", { task: subject("errand") })).serves, [subject("errand")]);
  assert.deepEqual((await invoke<TaskServesResult>("assistant.serves.release", { task: subject("errand") })).serves, []);
  // A work said in an event's tab can be taken off its event by registering it: it then stands on the line as its own event.
  assert.deepEqual((await invoke<TaskServesResult>("assistant.serves.create", { task: subject("about-todo") })).serves, [subject("about-todo")]);
  // …and, an event itself now, it can be hung on another event again: a task behind that one.
  assert.deepEqual((await invoke<TaskServesResult>("assistant.serves.bind", { task: subject("about-todo"), event: { kind: "todo_item", id: "t1" } })).serves, [{ kind: "todo_item", id: "t1" }]);
  assert.equal(placed.length, 5);
  // Each change says how it is put back; one made since is kept.
  type Changed = TaskServesResult & { undo: { work_id: string; before: unknown; after: unknown } };
  const first = await invoke<Changed>("assistant.serves.bind", { task: subject("errand"), event: { kind: "todo_item", id: "t1" } });
  assert.deepEqual(await invoke("assistant.serves.restore", first.undo), { serves: [] });
  await invoke("assistant.serves.create", { task: subject("errand") });
  await assert.rejects(invoke("assistant.serves.restore", first.undo), { code: "assistant.conflict" });
  await invoke("assistant.serves.release", { task: subject("errand") });
  const before = effects(), kept = placed.length;
  // It cannot belong to no event at all: only a task the Assistant sent out can.
  await assert.rejects(invoke("assistant.serves.release", { task: subject("about-todo") }), (error: unknown) => (error as { code?: string }).code === "assistant.invalid");
  // The refusals: each is checked before the effect gate, and writes nothing.
  await assert.rejects(invoke("assistant.serves.release", { task: subject("plan") }), (error: unknown) => (error as { code?: string }).code === "assistant.invalid");
  await assert.rejects(invoke("assistant.serves.bind", { task: subject("errand"), event: subject("errand") }), (error: unknown) => (error as { code?: string }).code === "assistant.invalid");
  await assert.rejects(invoke("assistant.serves.bind", { task: subject("thread"), event: subject("plan") }), (error: unknown) => (error as { code?: string }).code === "assistant.not_found");
  await assert.rejects(invoke("assistant.serves.list", { task: subject("nowhere") }), (error: unknown) => (error as { code?: string }).code === "assistant.not_found");
  await assert.rejects(invoke("assistant.serves.list", { task: { kind: "coding_session", id: "errand" } }), (error: unknown) => (error as { code?: string }).code === "assistant.not_found");
  const elsewhere: ActionCallContext = { actor_id: "local-person", project_id: "p2", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  await assert.rejects(invoke("assistant.serves.release", { task: subject("errand") }, elsewhere), (error: unknown) => (error as { code?: string }).code === "assistant.not_found");
  await assert.rejects(invoke("assistant.events", WINDOW, { ...elsewhere, project_id: null }), { code: "actions.project_required" });
  await assert.rejects(invoke("assistant.background.tasks", {}, { ...elsewhere, project_id: "p1", audience: "mcp", principal: { kind: "mcp_client", client_id: "test-client" } }), { code: "actions.forbidden" });
  await assert.rejects(invoke("assistant.background.decide", { work_id: "tracked", review_id: "r1", version: "v-r1", decision: "approve" }, { ...elsewhere, project_id: "p1", audience: "agent", principal: { kind: "assistant" } }), { code: "actions.forbidden" });
  assert.equal(placed.length, kept, "a refused call keeps nothing");
  assert.equal(effects(), before, "and passes no effect gate");
});

// PWA-134: a row's stop stops that work only.
test("WLN-39: the stop on a row stops that work; a work of another project is not found and nothing is stopped", async () => {
  const { invoke, stopped } = harness();
  assert.deepEqual(await invoke("assistant.background.stop", { work_id: "errand" }), { stopped: true });
  await assert.rejects(invoke("assistant.background.stop", { work_id: "errand" }, { actor_id: "local-person", project_id: "p2", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }), (error: unknown) => (error as { code?: string }).code === "assistant.not_found");
  await assert.rejects(invoke("assistant.background.stop", { work_id: "thread" }), (error: unknown) => (error as { code?: string }).code === "assistant.not_found");
  assert.deepEqual(stopped, ["errand"]);
});

test("WLN-10, PWA-135: a work that waits on a confirmation lists each held effect as a decision of its row, by the review's own id; an answer reaches that effect of the caller's own work only, and a work of another project or a reply into a thread is refused with nothing recorded", async () => {
  const { invoke, decided, effects } = harness();
  const tasks = (await invoke<BackgroundTaskCollection>("assistant.background.tasks", {})).tasks;
  const tracked = tasks.find(task => task.subject.id === "tracked")!;
  assert.deepEqual(tracked.decisions.map(one => [one.id, one.ask, one.changes, one.answers.map(answer => [answer.role, answer.action.capability_id, answer.input])]), [
    ["r1", "把访谈整理成三段", [{ label: "标题", value: "访谈纪要" }, { label: "正文", value: "三段" }], [["approve", "assistant.background.decide", { work_id: "tracked", review_id: "r1", version: "v-r1", decision: "approve" }],
      ["revise", "assistant.background.decide", { work_id: "tracked", review_id: "r1", version: "v-r1", decision: "reject" }], ["reject", "assistant.background.decide", { work_id: "tracked", review_id: "r1", version: "v-r1", decision: "reject" }]]],
    ["r2", "改 notes.md", [], [["approve", "assistant.background.decide", { work_id: "tracked", review_id: "r2", version: "v-r2", decision: "approve" }],
      ["revise", "assistant.background.decide", { work_id: "tracked", review_id: "r2", version: "v-r2", decision: "reject" }], ["reject", "assistant.background.decide", { work_id: "tracked", review_id: "r2", version: "v-r2", decision: "reject" }]]]]);
  assert.ok(tasks.filter(task => task.subject.id !== "tracked").every(task => task.decisions.length === 0), "a work that waits on nothing held asks nothing");
  assert.deepEqual(ASSISTANT_LINE_ACTIONS.decide.action.audiences, ["user"], "only the person answers");

  const before = effects();
  assert.deepEqual(await invoke("assistant.background.decide", { work_id: "tracked", review_id: "r1", version: "v-r1", decision: "approve" }), { decided: "approve" });
  assert.deepEqual(await invoke("assistant.background.decide", { work_id: "tracked", review_id: "r2", version: "v-r2", decision: "reject", note: "别动这个文件" }), { decided: "reject" });
  assert.equal(effects(), before + 2, "each answer passes beforeEffect");
  const missing = (error: unknown) => (error as { code?: string }).code === "assistant.not_found";
  await assert.rejects(invoke("assistant.background.decide", { work_id: "tracked", review_id: "r1", version: "v-r1", decision: "approve" }, { actor_id: "local-person", project_id: "p2", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }), missing);
  await assert.rejects(invoke("assistant.background.decide", { work_id: "thread", review_id: "r1", version: "v-r1", decision: "approve" }), missing);
  await assert.rejects(invoke("assistant.background.decide", { work_id: "nope", review_id: "r1", version: "v-r1", decision: "approve" }), missing);
  assert.deepEqual(decided, [{ work_id: "tracked", review_id: "r1", version: "v-r1", decision: "approve" }, { work_id: "tracked", review_id: "r2", version: "v-r2", decision: "reject", note: "别动这个文件" }]);
});

test("a held effect that cannot be read says so once on its row and offers no approval", async () => {
  const { works, invoke } = harness();
  const tracked = works.find(row => row.work.work_id === "tracked")!, sample = tracked.reviews![0]!;
  const refused = (key: string) => ({ approve: { available: false as const, code: "agent.review_not_permitted", reason: { owner: "workbench", key } }, reject: { available: true as const } });
  tracked.reviews = [{ ...sample, review_id: "unreadable", decisions: refused("workbench.agent-review.unreadable") }, { ...sample, review_id: "ended", decisions: refused("workbench.agent-review.authority-ended") }];
  const { tasks } = await invoke<BackgroundTaskCollection>("assistant.background.tasks", {});
  const [unreadable, ended] = tasks.find(row => row.subject.id === "tracked")!.decisions;
  assert.equal(unreadable!.why, undefined);
  assert.ok(ended!.why, "any other reason is still told");
  for (const decision of [unreadable!, ended!]) assert.deepEqual(decision.answers.map(answer => answer.role), ["revise", "reject"]);
});

test("SUP-09 the Assistant lists the last held decision and outstanding acceptance together", async () => {
  const { works, invoke } = harness();
  const tracked = works.find(row => row.work.work_id === "tracked")!;
  const sample = tracked.reviews![0]!, summary = "The complete proposal. ".repeat(100);
  const fields = Array.from({ length: 22 }, (_, i) => ({ label: "Change " + i, value: summary }));
  tracked.reviews = Array.from({ length: 12 }, (_, i) => ({ ...sample, review_id: "pending-" + i, summary: i + summary, fields }));
  const target = { owner: { kind: "system", scope: "project", project_id: "p1", provider_id: "system.assistant" },
    subject: subject(tracked.work.work_id), version: "v1" } as const;
  const requirements = fields.map(field => ({ id: field.label, statement: field.value, target, version: "v1", requires_person: true, evidence: [] }));
  tracked.acceptance = { reference: { owner: { kind: "trusted-decision", project_id: "p1", scope: "project", provider_id: "system.acceptance" }, id: "accept", version: "v1" },
    target, summary, requirements, approver: { kind: "person" }, choices: [{ id: "accept_all", label: { owner: "test", key: "test.accept" },
      availability: { available: true }, accepts: requirements.map(req => req.id), returns: [] }], expires_at: null };
  const { tasks } = await invoke<BackgroundTaskCollection>("assistant.background.tasks", {});
  const decisions = tasks.find(row => row.subject.id === "tracked")!.decisions;
  assert.deepEqual(decisions.map(row => row.id), [...tracked.reviews.map(row => row.review_id), "acceptance:tracked:v1"]);
  assert.equal(decisions.at(-2)!.ask, "11" + summary);
  assert.deepEqual(decisions.at(-2)!.changes, fields);
  assert.equal(decisions.at(-1)!.why, summary);
  assert.deepEqual(decisions.at(-1)!.changes, fields);
});

test("S-49 WLN-39: the Assistant's own round reads its project's task table as a copy with no command and no answer in it; another Agent, a call a plugin handed on, a workflow, an MCP client, the page and a personal round are refused and the table is not read", async () => {
  const { invoke, tables } = harness();
  const T = ASSISTANT_TASK_TABLE_ACTION;
  assert.deepEqual([T.action.audiences, T.action.kind, T.action.effect, T.action.scope], [["agent"], "query", "read", "project"], "offered to Agents only, a read, in a project");
  const round = (more: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: "local-person", project_id: "p1", audience: "agent", principal: { kind: "assistant" }, permissions: [], skill_round: { consumer: "assistant", named: [] }, ...more });
  const table = await invoke<{ tasks: Array<Record<string, unknown>>; unreadable: string[] }>(T.capability_id, {}, round());
  assert.deepEqual(table, { unreadable: ["坏掉的提供方"], line: { now: [{ subject: subject("tracked"), title: "整理访谈", work_item_id: "it-1", why: "asked" }],
    ahead: [{ subject: { kind: "coding_session", id: "s1" }, title: "修登录", how: "running" }], quiet: ["it-2"], resting: [] }, tasks: [
    { subject: { kind: "coding_session", id: "s1" }, title: "修登录", state: "running", step: "跑了 3 项", waiting: false, who: "Coding", from: "Coding", serves: [{ kind: "coding_session", id: "s1" }], asks: [], updated_at: at(48) },
    { subject: subject("tracked"), title: "整理访谈", state: "approval", waiting: true, who: "助理", from: "助理", serves: [subject("tracked")], asks: ["把访谈整理成三段"], updated_at: at(47) }] });
  const copy = JSON.stringify(table);
  for (const kept of ["commands", "decisions", "answers", "coding.background.stop", "assistant.background.decide", "review_id", "task_id", "broken.secret_detail", "source"]) assert.ok(!copy.includes(kept), `the copy carries no ${kept}`);
  assert.deepEqual(tables, ["p1"], "read once, in the round's own project");

  const refused = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;
  for (const [why, caller, expected] of [
    ["another plugin's Agent", round({ skill_round: { consumer: "coding", named: [] } }), "assistant.scope"], ["an Agent that is not the Assistant's round", round({ skill_round: { consumer: "agent", named: [] } }), "assistant.scope"],
    ["an Agent call with no round", round({ skill_round: undefined }), "assistant.scope"], ["a call a plugin handed on", round({ host_plugin: { plugin_id: "x", install_id: "i", project_id: "p1" } as never }), "assistant.scope"],
    ["a delegated call", round({ delegated_by: "someone" as never }), "actions.forbidden"], ["a workflow", round({ audience: "workflow", principal: { kind: "workflow", workflow_id: "test-workflow" } }), "actions.forbidden"], ["an MCP client", round({ audience: "mcp", principal: { kind: "mcp_client", client_id: "test-client" } }), "actions.forbidden"], ["the page", round({ audience: "user", principal: { kind: "human", entry: "workbench" } }), "actions.forbidden"],
    ["a personal round, which has no project", round({ project_id: null }), "actions.project_required"]] as const) await assert.rejects(invoke(T.capability_id, {}, caller as ActionCallContext), refused(expected), why);
  assert.deepEqual(tables, ["p1"], "no refused call read the table");
  await invoke(T.capability_id, {}, round({ answers_plugins: ["other"] }));
  assert.deepEqual(tables, ["p1", "p1 for a plugin"], "a round whose answer goes to a plugin reads the line without the person's orders");
});

test("S-49 the names of the conversations the person goes on with are read by the Assistant's own round, as a search tells them: none that may not be told, and none for a plugin", async () => {
  const names = ["speaker", "secret"].map(id => ({ key: id, subject: subject(id), title: `${id} name`, asks: [], event: { summary: "What was said", content: "Every word of it" } as never }));
  const path = { done: [], now: [], ahead: [], idle: [], resting: names };
  const issues: BackgroundTasksReadResult["issues"] = [];
  let unread = false, late = "";
  const registration = assistantLineRegistration(() => ({ line: async () => ({ table: { tasks: [], issues: [] }, issues, path: issues.length ? { ...path, resting: [] } : path }), titles: async (_project, ids) => ({ names: new Map(ids.filter(id => id !== "secret").map(id => [id, `${id} as told`])), unread }), incognito: id => id === late }) as Partial<AssistantLineSource> as AssistantLineSource);
  const actions = new ActionService(undefined, { beforeEffect: async () => {} });
  actions.registerProvider({ provider: { provider_id: "system.assistant.rules", title: "Assistant", kind: "system" }, definitions: registration.definitions, handlers: registration.handlers });
  const table = async (more: Partial<ActionCallContext> = {}) => await actions.invoke({ actor_id: "local-person", project_id: "p1", audience: "agent", principal: { kind: "assistant" }, permissions: [], skill_round: { consumer: "assistant", named: [] }, ...more },
    { capability_id: ASSISTANT_TASK_TABLE_ACTION.capability_id, provider_id: "system.assistant.rules" }, {}) as { line: { resting: unknown[] }; unreadable: string[] };
  const read = async (more: Partial<ActionCallContext> = {}) => (await table(more)).line.resting;
  assert.deepEqual(await read(), [{ subject: subject("speaker"), title: "speaker as told" }], "its name, and nothing that was said in it");
  assert.deepEqual(await read({ answers_plugins: ["other"] }), []);
  // One it may not be told of is no gap that anyone hears about; one that could not be looked at is.
  assert.deepEqual((await table()).unreadable, []);
  issues.push({ source: { provider_id: "system.assistant.rules", capability_id: "assistant.events" }, title: "Assistant events", code: "actions.execution_failed" });
  const missing = await table();
  assert.deepEqual([missing.line.resting, missing.unreadable], [[], ["Assistant events"]], "an event source failed even though the task table was read");
  issues.pop();
  unread = true;
  const { line, unreadable } = await table();
  assert.deepEqual([line.resting.length, unreadable.length], [1, 1], "what there is, and that there may be more");
  assert.deepEqual((await table({ answers_plugins: ["other"] })).unreadable, []);
  late = "speaker";
  assert.deepEqual(await read(), [], "made incognito while the names were looked up, it is not told");
  // Which one is incognito, by what its memory setting says: now, or before, when it got its name. Where that cannot be told it is.
  const states: Record<string, { incognito: boolean; ended_at?: string } | undefined> = { open: { incognito: false }, now: { incognito: true }, before: { incognito: false, ended_at: at(1) }, unset: undefined };
  let lists = 0;
  const asked: string[] = [], listed = [{ work_id: "a", session_id: "s-a" }, { work_id: "words", session_id: "s-w", title_is_words: true }, { work_id: "new", session_id: null }];
  const source = assistantLineSource({ list: () => { lists++; return listed; }, get: (_actor: string, id: string) => { if (id === "gone") throw new ActionError("assistant.not_found", "Work missing", { text_key: "common.error.not-found" }); return { work_id: id }; } } as never, (async () => ({})) as never,
    { memory: { rememberingState: (work: Work) => states[work.work_id] } } as never, "local-person", undefined, undefined, undefined, async (_project, sessions) => { asked.push(...sessions); return { names: new Map(sessions.map(id => [id, `name of ${id}`])), unread: true }; });
  assert.deepEqual(["open", "now", "before", "unset", "gone"].map(id => source.incognito(id)), [false, true, true, true, true]);
  const told = await source.titles("p1", ["a", "words", "new", "gone"], {} as never);
  assert.deepEqual([[...told.names], told.unread, asked, lists], [[["a", "name of s-a"]], true, ["s-a"], 1], "one that goes by the person's own words has no name to tell; the conversations are read once for all of them");
});

test("the Host's entries read one state table: resume, hand over, follow up, archive, notify and count a work agree for every work state", async () => {
  const { ASSISTANT_WORK_STATE_TRAITS, assistantAsksPerson, assistantCanStop, assistantRoundOpen, assistantStateResumes, assistantStateUnknown, assistantUnderWay, assistantWaitsOnPerson } = await import("@molis-ai/molis-work-contracts/services/assistant");
  const states = Object.keys(ASSISTANT_WORK_STATE_TRAITS);
  assert.deepEqual(states.toSorted(), ["completed", "failed", "idle", "needs-check", "paused", "queued", "running", "stopped", "unreadable", "waiting", "waiting-input", "waiting-review"]);
  const which = (predicate: (state: string) => boolean) => states.filter(predicate).toSorted();
  // Restart recovers the original queued assignment, which still needs a slot before it may run.
  assert.deepEqual(which(assistantStateResumes), ["queued", "running", "waiting", "waiting-input", "waiting-review"]);
  // A scheduled follow-up is skipped as busy while a round is open. One that only waits for something has none: a follow-up runs beside the wait.
  assert.deepEqual(which(assistantRoundOpen), ["paused", "queued", "running", "waiting-input", "waiting-review"]);
  // It can be stopped all the same, and its end is told: it would go on by itself.
  assert.deepEqual(which(assistantCanStop), ["paused", "queued", "running", "waiting", "waiting-input", "waiting-review"]);
  // A hand-over is refused, the line shows active and the task table lists what is under way; the person still owes a check of needs-check,
  // and a state that could not be read is not taken for settled.
  assert.deepEqual(which(assistantUnderWay), ["needs-check", "paused", "queued", "running", "unreadable", "waiting", "waiting-input", "waiting-review"]);
  // Only a failed read is unknown: it is no check the person owes, and a follow-up, a hand-over and archive wait for a real state.
  assert.deepEqual(which(assistantStateUnknown), ["unreadable"]);
  assert.deepEqual(which(assistantWaitsOnPerson), ["needs-check", "waiting-input", "waiting-review"]);
  // A decision notice stays up, and a delegated work reaches the person, only while the round asks them something.
  assert.deepEqual(which(assistantAsksPerson), ["waiting-input", "waiting-review"]);
  for (const unknown of ["", "archived", "__proto__", null, undefined]) {
    assert.equal([assistantStateResumes, assistantRoundOpen, assistantCanStop, assistantUnderWay, assistantWaitsOnPerson, assistantAsksPerson, assistantStateUnknown].some(read => read(unknown)), false, `${String(unknown)} is no state`);
  }
});

import {
  ActionError, bindActionHandler, defineSearchEntriesAction, defineSubjectContextAction, searchText,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { assertDirectLocalPerson, bindSearchEntriesHandler, collectPagesSync, createActionDefinition, objectSchema as object, pageCaller, pageInOrder, subjectContextPage, type ActionShape, type InferActionInput, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { recurrenceTimingText, t, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cancelOperationInput, createTaskInput, id, listInput, operationInput, recoverOperationInput, text, timing, updateTaskInput, wakeInput, type ScheduleListRequest } from "./action-schema.js";
import { assertProject, SCHEDULE_PLUGIN_ID, scheduleErrors, timingOf, type ScheduleTiming } from "./shared.js";
import {
  dropRetries, getOperation, insertOperation, insertTask, latestRuns, listOperations, listTasks, mustOperation, mustTask, saveTask, setOperationEnabled, unknownRuns,
  type ScheduleOperation, type ScheduleProblem, type ScheduleRun, type ScheduleTask,
} from "./store.js";
import { authorityOf, type ScheduleRuntime } from "./runtime.js";

/** One time of a task or operation, as a page shows it. A missed one was never started. `reply`: the conversation's last answer, when asked for. */
export interface ScheduleRunView {
  due_at: string; state: "running" | "waiting" | "succeeded" | "failed" | "unknown" | "skipped" | "missed" | "gone";
  work_id: string | null; result: string | null; problem: ScheduleProblem | null; reply: string | null;
}
/** A row of the one table: what is to be done, when, and how the last time went. */
export interface ScheduleItem extends ScheduleTiming {
  kind: "task" | "operation"; id: string; title: string; next_at: string | null;
  /** `review`: an operation's last run may or may not have taken effect, and it waits for the person. `ended`: no time is left. */
  state: "on" | "paused" | "review" | "ended"; updated_at: string;
  instructions: string | null; subject: { kind: string; id: string } | null;
  /** The plugin that set the task for the person; null when the person or an AI did, and for an operation, which names its plugin itself. */
  set_by: string | null;
  operation: { plugin_id: string; plugin_title: string; input: unknown; notify_done: boolean } | null;
  runs: ScheduleRunView[];
}

const nullable = <S extends ActionSchema>(schema: S) => ({ anyOf: [schema, { type: "null" }] }) as const;
const problem = nullable({ type: "object" });
const run = object({ due_at: text, state: { enum: ["running", "waiting", "succeeded", "failed", "unknown", "skipped", "missed", "gone"] }, work_id: nullable(text), result: nullable(text), problem, reply: nullable(text) });
const item = object({ kind: { enum: ["task", "operation"] }, id, title: text, run_at: nullable(text), repeat: nullable(timing.repeat), next_at: nullable(text), state: { enum: ["on", "paused", "review", "ended"] }, updated_at: text,
  instructions: nullable(text), subject: nullable(object({ kind: id, id })), set_by: nullable(id), operation: nullable(object({ plugin_id: id, plugin_title: text, input: {}, notify_done: { type: "boolean" } })), runs: { type: "array", items: run } });

const READ = ["schedule:read"], WRITE = ["schedule:write"];
const upcoming = { invalidates: ["self", "search", "overview"], result_subject: { id: "item.id", revision: "item.updated_at" } } as const;
/** Its times ran, or one was decided about: the task is what it was, so its answer names it without a new version. */
const ran = { invalidates: upcoming.invalidates, result_subject: { id: "item.id" } } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  options: Pick<Partial<ActionDefinition["action"]>, "audiences" | "plugin" | "invalidates" | "result_subject" | "removes_subject" | "input_subject" | "scheduling" | "execution"> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`schedule.${name}`, operation, { title, description, audiences: ["user", "workflow", "agent", "mcp"],
    permissions: operation === "query" ? READ : WRITE, subject_kinds: ["schedule_task"], input_schema: input, output_schema: output, ...options });

const subjectReader = defineSubjectContextAction("schedule.subject.read", "schedule_task", "scheduled task", READ);
export const scheduleActions = {
  list: withResultItems(define<{ items: readonly ScheduleItem[]; next_cursor: string | null; model_ready: boolean }>()("tasks.list", "定时列表",
    "List what is set to run in this project: the person's tasks for the Assistant and other plugins' timed operations, the soonest first, each with its last run. With subject, list only the tasks about that object, with their recent runs and the last reply.", "query",
    listInput, object({ items: { type: "array", items: item }, next_cursor: nullable(text), model_ready: { type: "boolean" } })), { list: "items", id: "id", title: "title" }),
  get: define<{ item: ScheduleItem }>()("tasks.get", "查看一个定时", "Read one scheduled task or operation by ID with its recent runs, missed ones included, and the last conversation's reply.", "query", object({ id }), object({ item })),
  create: define<{ item: ScheduleItem }>()("tasks.create", "新建定时",
    "Have the Assistant do something at a time. Each time opens a conversation of its own in this project, whose unattended round only reads. Give at to run once or repeat to run by a rule. Missed times are not made up. To come back to the conversation you are in, use assistant.followups.add instead.", "local_write", createTaskInput, object({ item }), upcoming),
  update: define<{ item: ScheduleItem }>()("tasks.update", "修改定时", "Change only the given fields of a scheduled task. A new time or rule also turns a paused or ended one on.", "local_write", updateTaskInput, object({ item }), { ...upcoming, input_subject: { id: "task_id" } }),
  setEnabled: define<{ item: ScheduleItem }>()("tasks.enabled", "停用或启用定时", "Turn a scheduled task or a plugin's timed operation off or on again. One whose single time has passed needs a new time first.", "local_write",
    object({ id, enabled: { type: "boolean" } }), object({ item }), upcoming),
  run: define<{ item: ScheduleItem }>()("tasks.run", "现在跑一次", "Carry out a scheduled task once now, in a conversation of its own. Its schedule stays as it is.", "local_write", object({ id }), object({ item }), { ...ran, scheduling: "concurrent", execution: { cost: "metered" } }),
  remove: define<{ deleted: true }>()("tasks.delete", "删除定时", "Permanently delete a scheduled task or timed operation and the list of its runs. The conversations it opened stay. This cannot be undone.", "destructive",
    object({ id }), object({ deleted: { const: true } }), { invalidates: upcoming.invalidates, removes_subject: true }),
  // C-08 / C-11: only the person says what to do about a run whose outcome is unknown.
  recover: define<{ item: ScheduleItem }>()("operations.recover", "核对定时操作",
    "Record the person's choice about a timed operation's run whose outcome is unknown: retry runs that time again now and can repeat what it already did, skip leaves it. Pass the reviewed due_at so that a different run is left alone.", "local_write", recoverOperationInput, object({ item }), { ...ran, audiences: ["user"], plugin: false }),
  entries: defineSearchEntriesAction("schedule.search.entries", [{ kind: "schedule_task", title: "定时任务", surface: SCHEDULE_PLUGIN_ID, glyph: "workflow", watchable: true }], "scheduled tasks", READ),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

const pluginAction = <O>() => <const S extends ActionSchema>(capability: string, title: string, description: string, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(capability, "local_write", { title, description, audiences: ["plugin"], permissions: [], subject_kinds: [], execution: { cost: "none" }, invalidates: ["self", "overview"], input_schema: input, output_schema: output });
/** What another plugin calls to have one of its own actions run at a time, where the person sees it, can pause it and is told of a failure. */
export const scheduledOperationActions = {
  add: pluginAction<{ scheduleId: string }>()("schedules.add", "定时执行", "Run one of the calling plugin's own actions at a time, once or by a repeat rule. The person sees it in Schedule and can turn it off. A time its plugin was not running for is tried for ten minutes and then missed. A run with an unknown outcome is never repeated on its own.",
    operationInput, object({ scheduleId: { type: "string" } })),
  cancel: pluginAction<{ cancelled: boolean }>()("schedules.cancel", "取消定时", "Cancel an operation the calling plugin scheduled. False when there is none under that ID or it belongs to another plugin.", cancelOperationInput, object({ cancelled: { type: "boolean" } })),
};
/** A time came: the platform wakes Schedule, and Schedule does what is due inside an action of its own, so that it is recorded and may call others. */
export const scheduleWakeAction = createActionDefinition<InferActionInput<typeof wakeInput>, { taken: true }>("schedule.times.wake", "local_write", { title: "到点办事", description: "The platform woke Schedule for one of its times: carry out what is due then.",
  audiences: ["plugin"], permissions: [...WRITE, "notifications:write"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, invalidates: ["self", "overview"], input_schema: wakeInput, output_schema: object({ taken: { const: true } }) });
export const SCHEDULE_ACTIONS: readonly ActionDefinition[] = [...Object.values(scheduleActions), ...Object.values(scheduledOperationActions), scheduleWakeAction];

/** "Every Monday, 09:00" or one time, in the reader's language: for search and for whoever asks when it runs. */
export function whenText(timing: ScheduleTiming): string {
  if (!timing.repeat) return t.text("common.generated.formatted", { value: dateArg(timing.run_at!, "datetime") });
  return recurrenceTimingText(timing.repeat);
}

const RECENT = 20;

export function createScheduleHandlers(runtime: ScheduleRuntime, services: { readonly due: PluginDueClient; modelReady(): boolean }): ActionHandlerBinding[] {
  const { projectId } = runtime;
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>) =>
    bindActionHandler(definition, (input, caller) => { assertProject(caller, projectId); return handle(input, caller); });

  type Listed = { kind: "task"; value: ScheduleTask } | { kind: "operation"; value: ScheduleOperation };
  const idOf = (entry: Listed) => entry.kind === "task" ? entry.value.task_id : entry.value.operation_id;

  /** Rows as pages show them. How a conversation stands is the Assistant's to say, asked once for all of them. */
  async function views(entries: readonly Listed[], caller: ActionExecutionContext, options: { runs: number; reply?: true }): Promise<ScheduleItem[]> {
    const kept = latestRuns(runtime.db, entries.map(idOf), options.runs), unknown = runtime.unknownIds();
    const missed = new Map<string, ScheduleRunView[]>();
    if (entries.length) for (const entry of collectPagesSync(cursor => services.due.missed({ cursor }))) {
      const timer = entry.entry_key.slice(entry.entry_key.indexOf(":") + 1);
      // One that was begun and cut off says itself what became of it.
      if (kept.get(timer)?.some(run => run.due_at === entry.due_at)) continue;
      missed.set(timer, [{ due_at: entry.due_at, state: "missed", work_id: null, result: null, problem: null, reply: null }, ...(missed.get(timer) ?? [])]);
    }
    const opened = [...kept.values()].flat().filter(run => run.state === "opened").map(run => run.work_id!);
    const works = new Map(opened.length ? (await runtime.assistant(assistantScheduledActions.read, { work_ids: [...new Set(opened)], ...(options.reply ? { with_reply: true } : {}) }, authorityOf(caller))).works.map(work => [work.work_id, work] as const) : []);
    const runView = (run: ScheduleRun): ScheduleRunView => {
      const work = run.work_id === null ? undefined : works.get(run.work_id);
      return { due_at: run.due_at, state: run.state === "opened" ? work?.state ?? "gone" : run.state === "starting" || run.state === "retry" ? "running" : run.state, work_id: run.work_id, result: run.result, problem: run.problem, reply: work?.reply ?? null };
    };
    return entries.map(entry => {
      const { value } = entry, key = idOf(entry), next = runtime.next(key, value, unknown);
      const runs = [...(kept.get(key) ?? []).map(runView), ...(missed.get(key) ?? [])].sort((a, b) => b.due_at.localeCompare(a.due_at)).slice(0, options.runs);
      return { kind: entry.kind, id: key, title: value.title, run_at: value.run_at, repeat: value.repeat, next_at: next, state: unknown.has(key) ? "review" : next ? "on" : value.enabled ? "ended" : "paused", updated_at: value.updated_at, runs,
        ...(entry.kind === "task" ? { instructions: entry.value.instructions, subject: entry.value.subject, set_by: entry.value.set_by, operation: null }
          : { instructions: null, subject: null, set_by: null, operation: { plugin_id: entry.value.plugin_id, plugin_title: entry.value.plugin_title, input: entry.value.input, notify_done: entry.value.notify_done } }) };
    });
  }
  const find = (key: string): Listed => {
    const operation = getOperation(runtime.db, key);
    return operation ? { kind: "operation", value: operation } : { kind: "task", value: mustTask(runtime.db, key) };
  };
  const one = async (key: string, caller: ActionExecutionContext) => ({ item: (await views([find(key)], caller, { runs: RECENT, reply: true }))[0]! });
  // What needs the person first, then the soonest, then what is off or over by its last change.
  const RANK = { review: 0, on: 1, paused: 2, ended: 2 } as const;
  const order = (a: ScheduleItem, b: ScheduleItem) => RANK[a.state] - RANK[b.state] || (a.next_at && b.next_at ? a.next_at.localeCompare(b.next_at) : b.updated_at.localeCompare(a.updated_at)) || a.id.localeCompare(b.id);
  const nowIso = () => new Date(runtime.clock()).toISOString();

  return [
    bind(scheduleActions.list, async (input: ScheduleListRequest, caller) => {
      const model_ready = services.modelReady();
      if (input.subject) return { items: (await views(listTasks(runtime.db, input.subject).map(value => ({ kind: "task" as const, value })), caller, { runs: RECENT, reply: true })).sort(order), next_cursor: null, model_ready };
      const entries: Listed[] = [...listTasks(runtime.db).map(value => ({ kind: "task" as const, value })), ...listOperations(runtime.db).map(value => ({ kind: "operation" as const, value }))];
      return { ...pageInOrder((await views(entries, caller, { runs: 1 })).sort(order), input, 100, pageCaller(caller), ["schedule.list"]), model_ready };
    }),
    bind(scheduleActions.get, (input, caller) => one(input.id, caller)),
    bind(scheduleActions.create, async (input, caller) => {
      const timing = timingOf(input, runtime.clock());
      if (!timing) throw scheduleErrors.invalid("Say when it runs", { key: "schedule.error.timing-missing" });
      const task = await runtime.write(caller, (tx, touched) => {
        const made = insertTask(tx, { title: input.title, instructions: input.instructions, subject: input.subject ?? null, set_by: caller.delegated_by ?? null, ...timing }, nowIso());
        touched("task", made.task_id);
        return made;
      });
      return one(task.task_id, caller);
    }),
    bind(scheduleActions.update, async (input, caller) => {
      const timing = timingOf(input, runtime.clock());
      await runtime.write(caller, (tx, touched) => {
        const before = mustTask(tx, input.task_id);
        saveTask(tx, { ...before, ...(input.title === undefined ? {} : { title: input.title }), ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
          ...(input.subject === undefined ? {} : { subject: input.subject }), ...(timing ? { ...timing, enabled: true } : {}) }, nowIso());
        touched("task", before.task_id);
      });
      return one(input.task_id, caller);
    }),
    bind(scheduleActions.setEnabled, async (input, caller) => {
      await runtime.write(caller, (tx, touched) => {
        const operation = getOperation(tx, input.id), value = operation ?? mustTask(tx, input.id);
        if (input.enabled && !value.enabled && !runtime.next(input.id, { ...value, enabled: true }, new Set())) throw scheduleErrors.invalid("Its time has passed", { key: "schedule.error.time-past" });
        if (operation) {
          setOperationEnabled(tx, input.id, input.enabled, nowIso());
          // One waiting to be tried again waits for the person again.
          if (!input.enabled) dropRetries(tx, input.id);
        } else saveTask(tx, { ...(value as ScheduleTask), enabled: input.enabled }, nowIso());
        touched(operation ? "operation" : "task", input.id);
      });
      if (!input.enabled) runtime.stopOperation(input.id);
      return one(input.id, caller);
    }),
    bind(scheduleActions.run, async (input, caller) => {
      await runtime.runNow(mustTask(runtime.db, input.id), authorityOf(caller));
      return one(input.id, caller);
    }),
    bind(scheduleActions.remove, async (input, caller) => {
      const operation = getOperation(runtime.db, input.id);
      await runtime.remove(operation ? "operation" : "task", operation ? input.id : mustTask(runtime.db, input.id).task_id, caller);
      return { deleted: true as const };
    }),
    bind(scheduleActions.recover, async (input, caller) => {
      assertDirectLocalPerson(caller);
      const operation = mustOperation(runtime.db, input.operation_id);
      const waiting = unknownRuns(runtime.db).find(run => run.timer_id === operation.operation_id && (input.due_at === undefined || run.due_at === input.due_at));
      // Already decided, or about another run than the one waiting now: nothing changes.
      if (waiting) await runtime.recover(operation, waiting.due_at, input.decision, authorityOf(caller));
      return one(operation.operation_id, caller);
    }),
    bindSearchEntriesHandler(scheduleActions.entries, caller => {
      assertProject(caller, projectId);
      return listTasks(runtime.db).map(task => ({ subject: { kind: "schedule_task", id: task.task_id }, revision: task.updated_at, title: task.title,
        summary: searchText(`${whenText(task)} ${task.instructions}`, 600), updated_at: task.updated_at, content: "context" as const, open: { surface: SCHEDULE_PLUGIN_ID, id: task.task_id } }));
    }),
    bind(scheduleActions.subject, (input, caller) => {
      // Another plugin's timed operation is a row of the same list: turned off or on in a conversation, it is read back and opened like a task.
      const { kind, value } = find(input.subject_id);
      return subjectContextPage({ subject: { kind: "schedule_task", id: input.subject_id }, revision: value.updated_at, title: value.title,
        content: [whenText(value), kind === "task" ? value.instructions : value.plugin_title].join("\n\n"), open: { surface: SCHEDULE_PLUGIN_ID, id: input.subject_id } }, input, caller);
    }),
    bind(scheduleWakeAction, async (input, caller) => {
      if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== SCHEDULE_PLUGIN_ID) throw new ActionError("actions.forbidden", "Only Schedule takes its own times", { text_key: "common.error.forbidden" });
      await runtime.due(input, authorityOf(caller));
      return { taken: true as const };
    }),
    bind(scheduledOperationActions.add, async (input, caller) => {
      const installation = runtime.callingPlugin(caller), action = runtime.action(installation, input.operation, await runtime.offered(installation.plugin_id));
      if (!action) throw scheduleErrors.invalid("Plugin does not provide the requested operation", { key: "schedule.error.operation-not-own", args: { operation: input.operation } });
      const timing = timingOf(input, runtime.clock());
      if (!timing) throw scheduleErrors.invalid("Say when it runs", { key: "schedule.error.timing-missing" });
      // The input it will be given is checked now, while the plugin can still hear of it.
      await runtime.check(action, input.input ?? {});
      const operation = await runtime.write(caller, (tx, touched) => {
        const made = insertOperation(tx, { plugin_id: installation.plugin_id, installation_id: installation.install_id, plugin_title: installation.name, action: input.operation, title: action.action.title,
          input: (input.input ?? {}) as ScheduleOperation["input"], notify_done: input.notify_done === true, ...timing }, nowIso());
        touched("operation", made.operation_id);
        return made;
      });
      return { scheduleId: operation.operation_id };
    }),
    bind(scheduledOperationActions.cancel, async (input, caller) => {
      const { plugin_id } = runtime.callingPlugin(caller);
      if (getOperation(runtime.db, input.scheduleId)?.plugin_id !== plugin_id) return { cancelled: false };
      await runtime.remove("operation", input.scheduleId, caller);
      return { cancelled: true };
    }),
  ];
}

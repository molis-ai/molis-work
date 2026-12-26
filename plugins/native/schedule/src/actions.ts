import {
  ActionError, bindActionHandler, defineSearchEntriesAction, defineSubjectContextAction, searchText,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type SelfRunning,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { automaticActions, MAINLINE_PROVIDER_ID, type AutomaticReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { bindSearchEntriesHandler, collectPagesSync, createActionDefinition, defineSelfRunningAction, objectSchema as object, pageCaller, pageInOrder, subjectContextPage, type ActionShape, type InferActionInput, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { recurrenceTimingText, t, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createTaskInput, id, listInput, text, timing, updateTaskInput, wakeInput, type ScheduleListRequest } from "./action-schema.js";
import { assertProject, SCHEDULE_PLUGIN_ID, scheduleErrors, timingOf, type ScheduleTiming } from "./shared.js";
import { insertTask, latestRuns, listTasks, mustTask, saveTask, type ScheduleProblem, type ScheduleRun, type ScheduleTask } from "./store.js";
import { authorityOf, type ScheduleRuntime } from "./runtime.js";

/** One time of a task, as a page shows it. A missed one was never started. `reply`: the conversation's last answer, when asked for. */
export interface ScheduleRunView {
  due_at: string; state: "running" | "waiting" | "succeeded" | "failed" | "missed" | "gone";
  work_id: string | null; problem: ScheduleProblem | null; reply: string | null;
}
/** A row of the one table: what is to be done, when, and how the last time went. */
export interface ScheduleItem extends ScheduleTiming {
  id: string; title: string; next_at: string | null;
  /** `ended`: no time is left. */
  state: "on" | "paused" | "ended"; updated_at: string;
  instructions: string; subject: { kind: string; id: string } | null;
  /** The plugin that set the task for the person; null when the person or an AI did. */
  set_by: string | null;
  runs: ScheduleRunView[];
}

const nullable = <S extends ActionSchema>(schema: S) => ({ anyOf: [schema, { type: "null" }] }) as const;
const problem = nullable({ type: "object" });
const run = object({ due_at: text, state: { enum: ["running", "waiting", "succeeded", "failed", "missed", "gone"] }, work_id: nullable(text), problem, reply: nullable(text) });
const item = object({ id, title: text, run_at: nullable(text), repeat: nullable(timing.repeat), next_at: nullable(text), state: { enum: ["on", "paused", "ended"] }, updated_at: text,
  instructions: text, subject: nullable(object({ kind: id, id })), set_by: nullable(id), runs: { type: "array", items: run } });

const READ = ["schedule:read"], WRITE = ["schedule:write"];
const upcoming = { invalidates: ["self", "search", "overview"], result_subject: { id: "item.id", revision: "item.updated_at" } } as const;
/** Its times ran, or one was decided about: the task is what it was, so its answer names it without a new version. */
const ran = { invalidates: upcoming.invalidates, result_subject: { id: "item.id" } } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  options: Pick<Partial<ActionDefinition["action"]>, "audiences" | "plugin" | "invalidates" | "result_subject" | "removes_subject" | "input_subject" | "scheduling" | "execution"> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`schedule.${name}`, operation, { title, description, audiences: ["user", "workflow", "agent", "mcp"],
    permissions: operation === "query" ? READ : WRITE, subject_kinds: ["schedule_task"], input_schema: input, output_schema: output, ...options });

const PAGE_ONLY = { audiences: ["user"], plugin: false, scheduling: "concurrent", execution: { cost: "none" } } as const satisfies Parameters<ReturnType<typeof define>>[6];

const subjectReader = defineSubjectContextAction("schedule.subject.read", "schedule_task", "scheduled task", READ);
export const scheduleActions = {
  list: withResultItems(define<{ items: readonly ScheduleItem[]; next_cursor: string | null; model_ready: boolean }>()("tasks.list", "定时列表",
    "List what is set to run in this project: the person's tasks for the Assistant, the soonest first, each with its last run. With subject, list only the tasks about that object, with their recent runs and the last reply.", "query",
    listInput, object({ items: { type: "array", items: item }, next_cursor: nullable(text), model_ready: { type: "boolean" } })), { list: "items", id: "id", title: "title" }),
  // The page's way to what the others run: the platform's one table, asked as the person (`actions:delegate`). Anyone but the page asks the platform.
  others: define<AutomaticReadResult>()("others.read", "别处会自己跑的事", "Read what everyone else in this project runs by itself, for the Schedule page.", "query", automaticActions.read.action.input_schema!, automaticActions.read.action.output_schema!, PAGE_ONLY),
  stopOther: define<{ stopped: true }>()("others.stop", "停下别处的一件", "Stop one of them from running by itself, for the Schedule page. Its owner turns it on again.", "local_write", automaticActions.stop.action.input_schema!, automaticActions.stop.action.output_schema!, PAGE_ONLY),
  hold: define<{ held_until: string | null }>()("others.hold", "一起停一阵", "Hold back all this project does by itself until a time, or let it go on, for the Schedule page.", "local_write", automaticActions.hold.action.input_schema!, automaticActions.hold.action.output_schema!, { ...PAGE_ONLY, invalidates: upcoming.invalidates }),
  running: defineSelfRunningAction("schedule.tasks.running", "会自己跑的定时", READ),
  get: define<{ item: ScheduleItem }>()("tasks.get", "查看一个定时", "Read one scheduled task by ID with its recent runs, missed ones included, and the last conversation's reply.", "query", object({ id }), object({ item })),
  create: define<{ item: ScheduleItem }>()("tasks.create", "新建定时",
    "Have the Assistant do something at a time. Each time opens a conversation of its own in this project, whose unattended round only reads. Give at to run once or repeat to run by a rule. Missed times are not made up. To come back to the conversation you are in, use assistant.followups.add instead.", "local_write", createTaskInput, object({ item }), upcoming),
  update: define<{ item: ScheduleItem }>()("tasks.update", "修改定时", "Change only the given fields of a scheduled task. A new time or rule also turns a paused or ended one on.", "local_write", updateTaskInput, object({ item }), { ...upcoming, input_subject: { id: "task_id" } }),
  setEnabled: define<{ item: ScheduleItem }>()("tasks.enabled", "停用或启用定时", "Turn a scheduled task off or on again. One whose single time has passed needs a new time first.", "local_write",
    object({ id, enabled: { type: "boolean" } }), object({ item }), upcoming),
  run: define<{ item: ScheduleItem }>()("tasks.run", "现在跑一次", "Carry out a scheduled task once now, in a conversation of its own. Its schedule stays as it is.", "local_write", object({ id }), object({ item }), { ...ran, scheduling: "concurrent", execution: { cost: "metered" } }),
  remove: define<{ deleted: true }>()("tasks.delete", "删除定时", "Permanently delete a scheduled task and the list of its runs. The conversations it opened stay. This cannot be undone.", "destructive",
    object({ id }), object({ deleted: { const: true } }), { invalidates: upcoming.invalidates, removes_subject: true }),
  entries: defineSearchEntriesAction("schedule.search.entries", [{ kind: "schedule_task", title: "定时任务", surface: SCHEDULE_PLUGIN_ID, glyph: "workflow", watchable: true }], "scheduled tasks", READ),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

/** A time came: the platform wakes Schedule, and Schedule does what is due inside an action of its own, so that it is recorded and may call others. */
export const scheduleWakeAction = createActionDefinition<InferActionInput<typeof wakeInput>, { taken: true }>("schedule.times.wake", "local_write", { title: "到点办事", description: "The platform woke Schedule for one of its times: carry out what is due then.",
  audiences: ["plugin"], permissions: [...WRITE, "notifications:write"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, invalidates: ["self", "overview"], input_schema: wakeInput, output_schema: object({ taken: { const: true } }) });
export const SCHEDULE_ACTIONS: readonly ActionDefinition[] = [...Object.values(scheduleActions), scheduleWakeAction];

/** "Every Monday, 09:00" or one time, in the reader's language: for search and for whoever asks when it runs. */
export function whenText(timing: ScheduleTiming): string {
  if (!timing.repeat) return t.text("common.generated.formatted", { value: dateArg(timing.run_at!, "datetime") });
  return recurrenceTimingText(timing.repeat);
}

const RECENT = 20;

export function createScheduleHandlers(runtime: ScheduleRuntime, services: { readonly due: PluginDueClient; readonly directory?: PluginActionDirectory; modelReady(): boolean }): ActionHandlerBinding[] {
  const { projectId } = runtime;
  // What came of a run, as the platform's one table says it.
  const HOW: Partial<Record<ScheduleRunView["state"], NonNullable<SelfRunning["last"]>["state"]>> = { running: "running", waiting: "waiting", succeeded: "done", gone: "done", failed: "failed", missed: "failed" };
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>) =>
    bindActionHandler(definition, (input, caller) => { assertProject(caller, projectId); return handle(input, caller); });

  /** Rows as pages show them. How a conversation stands is the Assistant's to say, asked once for all of them. */
  async function views(tasks: readonly ScheduleTask[], caller: ActionExecutionContext, options: { runs: number; reply?: true }): Promise<ScheduleItem[]> {
    const kept = latestRuns(runtime.db, tasks.map(task => task.task_id), options.runs), coming = runtime.coming();
    const missed = new Map<string, ScheduleRunView[]>();
    if (tasks.length) for (const entry of collectPagesSync(cursor => services.due.missed({ cursor }))) {
      const id = entry.entry_key.slice(entry.entry_key.indexOf(":") + 1);
      // One that was begun and cut off says itself what became of it.
      if (kept.get(id)?.some(run => run.due_at === entry.due_at)) continue;
      missed.set(id, [{ due_at: entry.due_at, state: "missed", work_id: null, problem: null, reply: null }, ...(missed.get(id) ?? [])]);
    }
    const opened = [...kept.values()].flat().filter(run => run.state === "opened").map(run => run.work_id!);
    const works = new Map(opened.length ? (await runtime.assistant(assistantScheduledActions.read, { work_ids: [...new Set(opened)], ...(options.reply ? { with_reply: true } : {}) }, authorityOf(caller))).works.map(work => [work.work_id, work] as const) : []);
    const runView = (run: ScheduleRun): ScheduleRunView => {
      const work = run.work_id === null ? undefined : works.get(run.work_id);
      return { due_at: run.due_at, state: run.state === "opened" ? work?.state ?? "gone" : run.state === "starting" ? "running" : run.state, work_id: run.work_id, problem: run.problem, reply: work?.reply ?? null };
    };
    return tasks.map(task => {
      const { task_id: id, enabled, title, run_at, repeat, updated_at, instructions, subject, set_by } = task, next_at = coming(task);
      const runs = [...(kept.get(id) ?? []).map(runView), ...(missed.get(id) ?? [])].sort((a, b) => b.due_at.localeCompare(a.due_at)).slice(0, options.runs);
      return { id, title, run_at, repeat, next_at, state: next_at ? "on" : enabled ? "ended" : "paused", updated_at, instructions, subject, set_by, runs };
    });
  }
  const one = async (key: string, caller: ActionExecutionContext) => ({ item: (await views([mustTask(runtime.db, key)], caller, { runs: RECENT, reply: true }))[0]! });
  // The soonest first, then what is off or over by its last change.
  const order = (a: ScheduleItem, b: ScheduleItem) => Number(!a.next_at) - Number(!b.next_at) || (a.next_at && b.next_at ? a.next_at.localeCompare(b.next_at) : b.updated_at.localeCompare(a.updated_at)) || a.id.localeCompare(b.id);
  /** The platform's own checks apply to the person who asked; without `actions:delegate` given there is nobody to ask for. */
  const delegated = <O>(action: { readonly capability_id: string }, input: unknown): Promise<O> => {
    if (!services.directory) throw new ActionError("actions.unavailable", "Schedule cannot reach the action directory", { text_key: "common.error.unavailable" });
    return services.directory.invoke<O>({ capability_id: action.capability_id, provider_id: MAINLINE_PROVIDER_ID }, input);
  };
  const nowIso = () => new Date(runtime.clock()).toISOString();

  return [
    bind(scheduleActions.list, async (input: ScheduleListRequest, caller) => {
      const model_ready = services.modelReady();
      if (input.subject) return { items: (await views(listTasks(runtime.db, input.subject), caller, { runs: RECENT, reply: true })).sort(order), next_cursor: null, model_ready };
      return { ...pageInOrder((await views(listTasks(runtime.db), caller, { runs: 1 })).sort(order), input, 100, pageCaller(caller), ["schedule.list"]), model_ready };
    }),
    bind(scheduleActions.others, async () => {
      const read = await delegated<AutomaticReadResult>(automaticActions.read, {}), own = (source: { provider_id: string; capability_id: string }) => source.capability_id === scheduleActions.running.capability_id;
      return { ...read, items: read.items.filter(row => !own(row.source)), issues: read.issues.filter(issue => !own(issue.source)) };
    }),
    bind(scheduleActions.stopOther, input => delegated<{ stopped: true }>(automaticActions.stop, input)),
    bind(scheduleActions.hold, input => delegated<{ held_until: string | null }>(automaticActions.hold, input)),
    bind(scheduleActions.running, async (_input, caller) => ({
      items: (await views(listTasks(runtime.db), caller, { runs: 1 })).filter(item => item.state === "on").map((item): SelfRunning => {
        const [last] = item.runs, how = last && HOW[last.state];
        return { id: item.id, title: item.title, when: item.repeat ? { rule: item.repeat } : { at: item.run_at! }, next_at: item.next_at, state: how === "waiting" ? "waiting" : "on",
          ...(last && how ? { last: { at: last.due_at, state: how } } : {}), open: { kind: "item", surface: SCHEDULE_PLUGIN_ID, id: item.id, title: item.title, label: t.text("schedule.directory.name") },
          stop: { action: { capability_id: scheduleActions.setEnabled.capability_id }, input: { id: item.id, enabled: false } } };
      }) })),
    bind(scheduleActions.get, (input, caller) => one(input.id, caller)),
    bind(scheduleActions.create, async (input, caller) => {
      const timing = timingOf(input, runtime.clock());
      if (!timing) throw scheduleErrors.invalid("Say when it runs", { key: "schedule.error.timing-missing" });
      const task = await runtime.write(caller, (tx, touched) => {
        const made = insertTask(tx, { title: input.title, instructions: input.instructions, subject: input.subject ?? null, set_by: caller.delegated_by ?? null, ...timing }, nowIso());
        touched(made.task_id);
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
        touched(before.task_id);
      });
      return one(input.task_id, caller);
    }),
    bind(scheduleActions.setEnabled, async (input, caller) => {
      await runtime.write(caller, (tx, touched) => {
        const task = mustTask(tx, input.id);
        if (input.enabled && !task.enabled && !runtime.next({ ...task, enabled: true })) throw scheduleErrors.invalid("Its time has passed", { key: "schedule.error.time-past" });
        saveTask(tx, { ...task, enabled: input.enabled }, nowIso());
        touched(input.id);
      });
      return one(input.id, caller);
    }),
    bind(scheduleActions.run, async (input, caller) => {
      await runtime.runNow(mustTask(runtime.db, input.id), authorityOf(caller));
      return one(input.id, caller);
    }),
    bind(scheduleActions.remove, async (input, caller) => {
      await runtime.remove(mustTask(runtime.db, input.id).task_id, caller);
      return { deleted: true as const };
    }),
    bindSearchEntriesHandler(scheduleActions.entries, caller => {
      assertProject(caller, projectId);
      return listTasks(runtime.db).map(task => ({ subject: { kind: "schedule_task", id: task.task_id }, revision: task.updated_at, title: task.title,
        summary: searchText(`${whenText(task)} ${task.instructions}`, 600), updated_at: task.updated_at, content: "context" as const, open: { surface: SCHEDULE_PLUGIN_ID, id: task.task_id } }));
    }),
    bind(scheduleActions.subject, (input, caller) => {
      const task = mustTask(runtime.db, input.subject_id);
      return subjectContextPage({ subject: { kind: "schedule_task", id: task.task_id }, revision: task.updated_at, title: task.title,
        content: [whenText(task), task.instructions].join("\n\n"), open: { surface: SCHEDULE_PLUGIN_ID, id: task.task_id } }, input, caller);
    }),
    bind(scheduleWakeAction, async (input, caller) => {
      if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== SCHEDULE_PLUGIN_ID) throw new ActionError("actions.forbidden", "Only Schedule takes its own times", { text_key: "common.error.forbidden" });
      await runtime.due(input, authorityOf(caller));
      return { taken: true as const };
    }),
  ];
}

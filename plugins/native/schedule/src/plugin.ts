import {
  ActionError, assertRunsWindow, bindActionHandler, searchText, withinRunsWindow,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ScheduledRun,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { assertDirectLocalPerson, bindDirectoryListHandler, bindSearchEntriesHandler, collectPagesSync, pageCaller, pageInOrder, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, recurrenceTimingText, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scheduleActions, scheduledOperationActions, scheduleManifest, scheduleUiContribution, scheduleWakeAction, type ScheduleItem, type ScheduleRunView } from "./manifest.js";
import { scheduleCollection } from "./replication.js";
import { authorityOf, ScheduleRuntime } from "./runtime.js";
import { assertProject, SCHEDULE_PLUGIN_ID, SCHEDULE_RECONCILE_JOB, scheduleErrors, scheduleRunsActions, timingOf, type ScheduleListRequest, type ScheduleTiming } from "./shared.js";
import {
  dropRetries, getOperation, insertOperation, insertTask, latestRuns, listOperations, listTasks, mustOperation, mustTask, saveTask, setOperationEnabled, unknownRuns,
  type ScheduleOperation, type ScheduleRun, type ScheduleTask,
} from "./store.js";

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
        ...(entry.kind === "task" ? { instructions: entry.value.instructions, subject: entry.value.subject, operation: null }
          : { instructions: null, subject: null, operation: { plugin_id: entry.value.plugin_id, plugin_title: entry.value.plugin_title, input: entry.value.input, notify_done: entry.value.notify_done } }) };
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
        const made = insertTask(tx, { title: input.title, instructions: input.instructions, subject: input.subject ?? null, ...timing }, nowIso());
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

/** What comes next in this project, for the platform's lists: the directory beside the page, and the runs of every owner. */
export function createScheduleRunsHandlers(runtime: ScheduleRuntime, actions: typeof scheduleRunsActions): ActionHandlerBinding[] {
  const { projectId } = runtime;
  const coming = () => {
    const unknown = runtime.unknownIds();
    return [...listTasks(runtime.db).map(task => ({ id: task.task_id, title: task.title, kind: "task", next: runtime.next(task.task_id, task, unknown) })),
      ...listOperations(runtime.db).map(operation => ({ id: operation.operation_id, title: operation.title, kind: "operation", next: runtime.next(operation.operation_id, operation, unknown) }))]
      .filter((entry): entry is typeof entry & { next: string } => entry.next !== null).sort((a, b) => a.next.localeCompare(b.next));
  };
  return [
    bindDirectoryListHandler(actions.directoryList, caller => { assertProject(caller, projectId); return [{ rows: coming().map(({ id, title }) => ({ id, title, ...(runtime.isRunning(id) ? { state: "running" as const } : {}) })) }]; }),
    bindActionHandler(actions.overview, (input, caller) => {
      assertProject(caller, projectId);
      assertRunsWindow(input);
      const upcoming: ScheduledRun[] = coming().filter(entry => withinRunsWindow(entry.next, input)).map(entry => ({ run_id: `${entry.kind}:${entry.id}:${entry.next}`, title: entry.title, due_at: entry.next,
        project_id: projectId, open: { surface: SCHEDULE_PLUGIN_ID, id: entry.id }, needs: entry.kind === "task" ? ["model"] : [] }));
      return { source: { surface: SCHEDULE_PLUGIN_ID, title: t.text("schedule.runs.source-title") }, upcoming, missed: [], expired: 0 };
    }),
    // Missed times are never made up (user decision 2026-12-06 §5.3), so there is nothing to decide about one.
    bindActionHandler(actions.decide, (_input, caller) => { assertProject(caller, projectId); return { state: "gone" as const }; }),
  ];
}

/** One instance per partition keeps that partition's schedule. It runs no clock: the platform wakes it for each time (`services.due`). */
export function createSchedulePlugin(): PluginDefinition {
  let active: ScheduleRuntime | undefined;
  return {
    manifest: scheduleManifest,
    syncProjection: (_id, scope) => ({ records: scheduleCollection(scope.projectId) }),
    async start(context) {
      const { project_id: projectId, services } = context;
      if (!projectId || !services?.actions?.dependencies || !services.database || !services.due || !services.installations || !services.notifications || !services.background) {
        throw new ActionError("actions.unredeemed", "Schedule requires a project, action dependencies, a database, due entries, installations, notifications and background services", { text_key: "common.error.unavailable" });
      }
      const runtime = active = new ScheduleRuntime(services, projectId);
      services.background.keep(SCHEDULE_RECONCILE_JOB, async control => {
        const changed = await runtime.reconcile({ signal: control.signal, beforeEffect: control.beforeEffect, assertCurrent: control.assert_authority_current });
        if (changed) services.ui.invalidate({ topics: ["self", "overview"] });
      });
      return {
        views: [scheduleUiContribution],
        onDue: async (entry, delivery) => {
          if (entry.source === "plugin") {
            await services.actions!.invoke(scheduleWakeAction, { entry_key: entry.entry_key, due_at: entry.due_at },
              { signal: delivery.signal, beforeEffect: async () => { delivery.beforeEffect(); }, assert_authority_current: delivery.beforeEffect });
          }
          return {};
        },
        actions: [
          ...createScheduleHandlers(runtime, { due: services.due, modelReady: () => services.model?.availability().available === true }),
          ...createScheduleRunsHandlers(runtime, scheduleRunsActions),
        ],
      };
    },
    async stop() {
      active?.stopAll();
      active = undefined;
    },
  };
}

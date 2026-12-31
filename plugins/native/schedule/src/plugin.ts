import { ActionError, bindActionHandler, searchText, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginActionDirectory, PluginDefinition, PluginDueClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assistantScheduledActions, type AssistantScheduledAnswer } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { MAINLINE_PROVIDER_ID, automaticActions, type AutomaticReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { bindSearchEntriesHandler, canonicalJsonText, collectPagesSync, modelAvailabilityOf, pageCaller, pageInOrder, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, recurrenceTimingText, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scheduleDirectoryHandler } from "./directory.js";
import { scheduleActions, scheduleManifest, scheduleUiContribution, scheduleWakeAction, type ScheduleItem, type ScheduleRunView } from "./manifest.js";
import { promptBodies } from "./native-markdown.js";
import { scheduleCollection } from "./replication.js";
import { ScheduleRuntime, authorityOf } from "./runtime.js";
import { scheduleSentenceHandler } from "./sentence.js";
import { SCHEDULE_PLUGIN_ID, SCHEDULE_RECONCILE_JOB, assertProject, scheduleErrors, timingOf, type CreateTaskInput, type ScheduleHand, type ScheduleListRequest, type UpdateTaskInput, type ScheduleTiming } from "./shared.js";
import { discardCreation, getTask, insertTask, keepCreation, latestRuns, listTasks, mustTask, saveTask, taskRevision, type ScheduleRun, type ScheduleTask } from "./store.js";

/** "Every Monday, 09:00" or one time, in the reader's language: for search and for whoever asks when it runs. */
export function whenText(timing: ScheduleTiming): string {
  if (!timing.repeat) return t.text("common.generated.formatted", { value: dateArg(timing.run_at!, "datetime") });
  return recurrenceTimingText(timing.repeat);
}

const RECENT = 20;
const NOTHING_SAID: AssistantScheduledAnswer = { works: [], arranged: [] };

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
    // How each conversation went, and whom the person chose for the changes, are the Assistant's to say.
    const said = tasks.length ? await runtime.assistant(assistantScheduledActions.read, { work_ids: [...new Set(opened)], lines: tasks.map(task => task.task_id), ...(options.reply ? { with_reply: true } : {}) }, authorityOf(caller))
      // Where the Host runs no Assistant nobody can have chosen anyone, and a task without a run is written and read all the same. How a run went is still to be asked.
      .catch((error: unknown) => { if (opened.length || !(error instanceof ActionError) || error.code !== "actions.dependency_missing") throw error; return NOTHING_SAID; }) : NOTHING_SAID;
    const works = new Map(said.works.map(work => [work.work_id, work] as const)), hands = new Map(said.arranged.map(one => [one.line, one.hand_to] as const));
    const runView = (run: ScheduleRun): ScheduleRunView => {
      const work = run.work_id === null ? undefined : works.get(run.work_id);
      return { due_at: run.due_at, state: run.state === "opened" ? work?.state ?? "gone" : run.state === "starting" ? "running" : run.state, work_id: run.work_id, problem: run.problem, reply: work?.reply ?? null };
    };
    return tasks.map(task => {
      const { task_id: id, enabled, title, run_at, repeat, updated_at, instructions, subject, set_by } = task, next_at = coming(task);
      const runs = [...(kept.get(id) ?? []).map(runView), ...(missed.get(id) ?? [])].sort((a, b) => b.due_at.localeCompare(a.due_at)).slice(0, options.runs);
      return { id, revision: taskRevision(task), title, run_at, repeat, next_at, state: next_at ? "on" : enabled ? "ended" : "paused", updated_at, instructions, subject, set_by, hand_to: hands.get(id) ?? null, runs };
    });
  }
  /**
   * Whom the person chose to make the changes goes to the Assistant, with the words it was chosen for: other words are another request, so a task whose words
   * change keeps its plugin only where whoever changes them may choose one. `lets`: whether work may go there now.
   */
  async function arrange(task: ScheduleTask, before: Pick<ScheduleItem, "instructions" | "hand_to"> | null, wanted: ScheduleHand | null | undefined, caller: ActionExecutionContext): Promise<{ lets?: boolean }> {
    const hand_to = wanted === undefined ? before?.hand_to ?? null : wanted, authority = authorityOf(caller), line = task.task_id;
    if (wanted === undefined && (!hand_to || before!.instructions === task.instructions)) return {};
    if (!hand_to) { if (before?.hand_to) await runtime.assistant(assistantScheduledActions.arrange, { line, text: task.instructions, hand_to: null }, authority); return {}; }
    return runtime.assistant(assistantScheduledActions.arrange, { line, text: task.instructions, hand_to }, authority);
  }
  /**
   * An Agent's call asks the person at once whether work may go to the plugin just chosen; the page does by itself (`schedule.tasks.let`), as nothing is to be kept
   * waiting there. Asked last, like a follow-up (S-agent-handover): the task and its plugin are written by then, and stand whatever comes of the card, a stop
   * included. Until they let it, its times only look.
   */
  async function askToLet(chosen: { lets?: boolean }, id: string, caller: ActionExecutionContext): Promise<{ lets?: boolean }> {
    if (chosen.lets !== false || caller.audience !== "agent") return chosen;
    return runtime.assistant(assistantScheduledActions.let, { line: id, title: mustTask(runtime.db, id).title }, authorityOf(caller)).catch(() => { caller.signal?.throwIfAborted(); return chosen; });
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
  const requirePerson = (caller: ActionExecutionContext) => {
    if (!isDirectPerson(caller)) throw new ActionError("actions.forbidden", "Schedule creation receipts are for the person at the workbench", { text_key: "common.error.forbidden" });
  };
  async function forgetChoice(line: string, text: string, caller: ActionExecutionContext) {
    await runtime.assistant(assistantScheduledActions.arrange, { line, text, hand_to: null }, authorityOf(caller)).catch(() => undefined);
  }
  function checkReviewed(before: ScheduleTask, reviewed: UpdateTaskInput["reviewed"]) {
    if (reviewed && ((reviewed.title !== undefined && reviewed.title !== before.title)
      || (reviewed.instructions !== undefined && reviewed.instructions !== before.instructions)
      || (reviewed.enabled !== undefined && (before.enabled !== reviewed.enabled || before.run_at !== (reviewed.at ?? null)
        || canonicalJsonText(before.repeat) !== canonicalJsonText(reviewed.repeat ?? null))))) {
      throw new ActionError("actions.conflict", "The reviewed task has changed", { text_key: "schedule.error.task-changed", recovery: "retry" });
    }
  }
  const create = async (input: CreateTaskInput, caller: ActionExecutionContext, requestId?: string) => {
    let creationToken: string | undefined;
    const id = await runtime.write(caller, (tx, touched) => {
      const make = () => {
        const timing = timingOf(input, runtime.clock());
        if (!timing) throw scheduleErrors.invalid("Say when it runs", { key: "schedule.error.timing-missing" });
        const made = insertTask(tx, { title: input.title, instructions: input.instructions, subject: input.subject ?? null, set_by: caller.delegated_by ?? null, ...timing }, nowIso());
        if (requestId !== undefined) creationToken = keepCreation(tx, made, caller.actor_id);
        touched(made.task_id, creationToken !== undefined);
        return made.task_id;
      };
      // Keep only the task id for a retry. Reading back the latest task never issues another receipt.
      if (requestId === undefined) return make();
      return tx.requests.once({ operation: "schedule.tasks.create_on_page", key: requestId, input: { actor: caller.actor_id, task: input } }, make).value;
    });
    if (requestId !== undefined && !creationToken) return one(id, caller);
    let chosen: { lets?: boolean };
    try { chosen = await arrange(mustTask(runtime.db, id), null, input.hand_to, caller); }
    catch (error) { await runtime.remove(id, caller); throw error; }
    const lets = await askToLet(chosen, id, caller);
    const saved = await one(id, caller);
    return creationToken ? { ...saved, creation_token: creationToken } : { ...saved, ...lets };
  };

  return [
    bind(scheduleActions.list, async (input: ScheduleListRequest, caller) => {
      const model_ready = services.modelReady();
      if (input.subject) {
        const items = (await views(listTasks(runtime.db, input.subject), caller, { runs: RECENT, reply: true })).sort(order);
        // Review owners need every task for an object unless they explicitly request pages.
        return { ...pageInOrder(items, input, Math.max(1, items.length), pageCaller(caller), ["schedule.list", input.subject.kind, input.subject.id]), model_ready };
      }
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
    bind(scheduleActions.takers, (_input, caller) => runtime.assistant(assistantScheduledActions.takers, {}, authorityOf(caller))),
    bind(scheduleActions.create, (input, caller) => create(input, caller)),
    bind(scheduleActions.createOnPage, ({ request_id, ...input }, caller) => {
      requirePerson(caller);
      return create(input, caller, request_id);
    }),
    bind(scheduleActions.discard, async ({ id, creation_token }, caller) => {
      requirePerson(caller);
      const words = await runtime.write(caller, (tx, touched) => {
        const words = getTask(tx, id)?.instructions;
        discardCreation(tx, id, creation_token, caller.actor_id, () => services.due.confirmUnmissed("task:" + id));
        touched(id);
        return words;
      });
      if (words) await forgetChoice(id, words, caller);
      return { discarded: true as const };
    }),
    bind(scheduleActions.update, async (input, caller) => {
      const timing = timingOf(input, runtime.clock()), { item: before } = await one(input.task_id, caller);
      const current = mustTask(runtime.db, input.task_id);
      checkReviewed(current, input.reviewed);
      const words = input.instructions === undefined ? before.instructions : input.instructions.trim();
      // Chosen before the task is written: a refusal leaves both as they were. Whoever may not choose leaves nobody chosen for the new words.
      const chosen = await arrange({ ...current, instructions: words, title: input.title?.trim() ?? before.title }, before, input.hand_to, caller).catch(async (error: unknown) => {
        if (input.hand_to !== undefined || !(error instanceof ActionError) || error.code !== "actions.forbidden") throw error;
        await runtime.assistant(assistantScheduledActions.arrange, { line: input.task_id, text: words, hand_to: null }, authorityOf(caller));
        return {};
      });
      await runtime.write(caller, (tx, touched) => {
        const kept = mustTask(tx, input.task_id);
        checkReviewed(kept, input.reviewed);
        saveTask(tx, { ...kept, ...(input.title === undefined ? {} : { title: input.title }), ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
          ...(input.subject === undefined ? {} : { subject: input.subject }), ...(timing ? { ...timing, enabled: true } : {}) }, nowIso());
        touched(kept.task_id);
      });
      const lets = await askToLet(chosen, input.task_id, caller);
      return { ...await one(input.task_id, caller), ...lets };
    }),
    bind(scheduleActions.let, async (input, caller) => {
      const { title } = mustTask(runtime.db, input.id), { lets } = await runtime.assistant(assistantScheduledActions.let, { line: input.id, title }, authorityOf(caller));
      return { ...await one(input.id, caller), lets };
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
      const { instructions } = mustTask(runtime.db, input.id);
      await runtime.remove(input.id, caller, input.expected_revision);
      await forgetChoice(input.id, instructions, caller);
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

/** One instance per partition keeps that partition's schedule. It runs no clock: the platform wakes it for each time (`services.due`). */
export function createSchedulePlugin(): PluginDefinition {
  return {
    manifest: scheduleManifest, prompt_bodies: promptBodies,
    syncProjection: (_id, scope) => ({ records: scheduleCollection(scope.projectId) }),
    async start(context) {
      const { project_id: projectId, services } = context;
      if (!projectId || !services?.actions || !services.database || !services.due || !services.notifications || !services.background) {
        throw new ActionError("actions.unredeemed", "Schedule requires a project, actions, a database, due entries, notifications and background services", { text_key: "common.error.unavailable" });
      }
      const runtime = new ScheduleRuntime(services, projectId);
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
          ...createScheduleHandlers(runtime, { due: services.due, ...(services.actions.directory ? { directory: services.actions.directory } : {}), modelReady: () => services.model?.availability().available === true }),
          scheduleDirectoryHandler(runtime),
          scheduleSentenceHandler({ now: () => runtime.clock(), takers: async caller => (await runtime.assistant(assistantScheduledActions.takers, {}, authorityOf(caller))).takers, availability: () => modelAvailabilityOf(services.model, "Schedule needs a configured text model"), ...(services.model ? { complete: (prompt, options) => services.model!.complete(prompt, options) } : {}) }),
        ],
      };
    },
  };
}

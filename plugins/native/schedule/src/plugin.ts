import { ActionError, bindActionHandler, searchText, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginActionDirectory, PluginDefinition, PluginDueClient, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assistantScheduledActions, type AssistantScheduledAnswer } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { MAINLINE_PROVIDER_ID, automaticActions, type AutomaticReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { actionErrorKind, bindSearchEntriesHandler, canonicalJsonText, collectPagesSync, modelAvailabilityOf, pageCaller, pageInOrder, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, recurrenceTimingText, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scheduleDirectoryHandler } from "./directory.js";
import { scheduleActions, scheduleManifest, scheduleUiContribution, scheduleWakeAction, type ScheduleItem, type ScheduleRunView } from "./manifest.js";
import { promptBodies } from "./native-markdown.js";
import { scheduleCollection } from "./replication.js";
import { ScheduleRuntime, authorityOf } from "./runtime.js";
import { scheduleSentenceHandler } from "./sentence.js";
import { SCHEDULE_PLUGIN_ID, SCHEDULE_RECONCILE_JOB, assertProject, reviewFirst, scheduleErrors, timingOf, type ScheduleHand, type ScheduleListRequest, type ScheduleTiming, type UpdateTaskInput } from "./shared.js";
import { changeToRevert, deleteTask, insertTask, keepChange, latestRuns, listTasks, mustTask, revertChange, saveTask, taskRevision, type ScheduleRun, type ScheduleTask } from "./store.js";

/** "Every Monday, 09:00" or one time, in the reader's language: for search and for whoever asks when it runs. */
export function whenText(timing: ScheduleTiming): string {
  if (!timing.repeat) return t.text("common.generated.formatted", { value: dateArg(timing.run_at!, "datetime") });
  return recurrenceTimingText(timing.repeat);
}

const RECENT = 20;
type Creation = { id: string; actor: string; set_by: string | null };
const NOTHING_SAID: AssistantScheduledAnswer = { works: [], arranged: [] };

export function createScheduleHandlers(runtime: ScheduleRuntime, services: { readonly due: PluginDueClient; readonly directory?: PluginActionDirectory; readonly ui: Pick<PluginUiClient, "invalidate">; modelReady(): boolean }): ActionHandlerBinding[] {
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
      return { id, revision: taskRevision(task), title, run_at, repeat, next_at, needs_review: task.needs_review, state: next_at ? "on" : enabled ? "ended" : "paused", updated_at, instructions, subject, set_by, hand_to: hands.get(id) ?? null, runs };
    });
  }
  /**
   * Whom the person chose to make the changes goes to the Assistant, with the words it was chosen for: other words are another request, so a task whose words
   * change keeps its plugin only where whoever changes them may choose one. `lets`: whether work may go there now.
   */
  async function arrange(task: Pick<ScheduleTask, "task_id" | "title" | "instructions">, before: Pick<ScheduleItem, "instructions" | "hand_to"> | null, wanted: ScheduleHand | null | undefined, caller: ActionExecutionContext): Promise<{ lets?: boolean }> {
    const hand_to = wanted === undefined ? before?.hand_to ?? null : wanted, authority = authorityOf(caller), line = task.task_id;
    if (wanted === undefined && (!hand_to || before!.instructions === task.instructions)) return {};
    if (!hand_to) { if (before?.hand_to) await runtime.assistant(assistantScheduledActions.arrange, { line, text: task.instructions, hand_to: null }, authority); return {}; }
    return runtime.assistant(assistantScheduledActions.arrange, { line, text: task.instructions, hand_to }, authority);
  }
  /**
   * An Agent's call asks the person at once whether work may go to the plugin just chosen, and out from there; nothing is asked that they answered before; the page does by itself (`schedule.tasks.let`), as nothing is to be kept
   * waiting there. Asked last, like a follow-up (S-agent-handover): the task and its plugin are written by then, and stand whatever comes of the card, a stop
   * included. Until they let it, its times only look.
   */
  async function askToLet(chosen: { lets?: boolean }, id: string, caller: ActionExecutionContext): Promise<{ lets?: boolean }> {
    if (chosen.lets === undefined || caller.audience !== "agent") return chosen;
    return runtime.assistant(assistantScheduledActions.let, { line: id, title: mustTask(runtime.db, id).title }, authorityOf(caller)).catch(() => { caller.signal?.throwIfAborted(); return chosen; });
  }
  const one = async (key: string, caller: ActionExecutionContext) => ({ item: (await views([mustTask(runtime.db, key)], caller, { runs: RECENT, reply: true }))[0]! });
  // A page can check the receipt while the Assistant is still accepting the choice. A refusal removes the task.
  const arranging = new Map<string, Promise<unknown>>();
  const sameHand = (a?: ScheduleHand | null, b?: ScheduleHand | null) => a?.plugin_id === b?.plugin_id && a?.folder === b?.folder;
  async function created(id: string, caller: ActionExecutionContext) {
    // A stopped call may leave a paused task. Check what stands after it, including a deletion on refusal.
    await arranging.get(id)?.catch(() => undefined);
    return one(id, caller);
  }
  /** Save the choice before allowing the task to wake up. A stop on either side of that choice leaves it paused. */
  async function choose(task: ScheduleTask, hand: ScheduleHand, caller: ActionExecutionContext, createdBy: string | null) {
    const { task_id: id } = task;
    const finish = (accepted: boolean) => runtime.write(caller, (tx, touched) => {
      const kept = mustTask(tx, id);
      if (!kept.needs_review || kept.updated_at !== task.updated_at) throw reviewFirst();
      if (!accepted) { deleteTask(tx, id); return; }
      const saved = saveTask(tx, { ...kept, enabled: true, needs_review: false }, nowIso());
      touched(id, true);
      return keepChange(tx, { task_id: id, before: null, after: saved, hand_to: hand }, nowIso(), createdBy);
    });
    const chosen = await arrange(task, null, hand, caller).catch(async (error: unknown) => {
      // Only a definite refusal undoes the unstarted task. A stop or a lost reply leaves it for review.
      if (error instanceof ActionError && error.recovery !== "check_result" &&
        (error.code === "actions.dependency_missing" || ["invalid", "forbidden"].includes(actionErrorKind(error)))) {
        authorityOf(caller).signal.throwIfAborted();
        await finish(false);
      }
      throw error;
    });
    return { ...chosen, change_id: await finish(true) };
  }
  // The soonest first, then what is off or over by its last change.
  const order = (a: ScheduleItem, b: ScheduleItem) => Number(!a.next_at) - Number(!b.next_at) || (a.next_at && b.next_at ? a.next_at.localeCompare(b.next_at) : b.updated_at.localeCompare(a.updated_at)) || a.id.localeCompare(b.id);
  /** The platform's own checks apply to the person who asked; without `actions:delegate` given there is nobody to ask for. */
  const delegated = <O>(action: { readonly capability_id: string }, input: unknown): Promise<O> => {
    if (!services.directory) throw new ActionError("actions.unavailable", "Schedule cannot reach the action directory", { text_key: "common.error.unavailable" });
    return services.directory.invoke<O>({ capability_id: action.capability_id, provider_id: MAINLINE_PROVIDER_ID }, input);
  };
  const nowIso = () => new Date(runtime.clock()).toISOString();
  function checkReviewed(before: ScheduleTask, reviewed: UpdateTaskInput["reviewed"]) {
    if (reviewed && ((reviewed.title !== undefined && reviewed.title !== before.title)
      || (reviewed.instructions !== undefined && reviewed.instructions !== before.instructions)
      || (reviewed.enabled !== undefined && (before.enabled !== reviewed.enabled || before.run_at !== (reviewed.at ?? null)
        || canonicalJsonText(before.repeat) !== canonicalJsonText(reviewed.repeat ?? null))))) {
      throw new ActionError("actions.conflict", "The reviewed task has changed", { text_key: "schedule.error.task-changed", recovery: "retry" });
    }
  }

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
    bind(scheduleActions.created, ({ request_id }, caller) => {
      if (!isDirectPerson(caller)) return { item: null };
      const receipt = runtime.db.requests.done<Creation>(scheduleActions.create.capability_id, request_id)?.value;
      if (!receipt || receipt.actor !== caller.actor_id || receipt.set_by !== (caller.delegated_by ?? null)) return { item: null };
      return created(receipt.id, caller);
    }),
    bind(scheduleActions.takers, (_input, caller) => runtime.assistant(assistantScheduledActions.takers, {}, authorityOf(caller))),
    bind(scheduleActions.create, async ({ request_id, ...input }, caller) => {
      const set_by = caller.delegated_by ?? null, createdBy = request_id && isDirectPerson(caller) ? caller.actor_id : null;
      let change_id: string | undefined;
      const result = await runtime.write(caller, (tx, touched) => {
        const create = () => {
          const timing = timingOf(input, runtime.clock());
          if (!timing) throw scheduleErrors.invalid("Say when it runs", { key: "schedule.error.timing-missing" });
          const task = insertTask(tx, { title: input.title, instructions: input.instructions, subject: input.subject ?? null, set_by, needs_review: !!input.hand_to, ...timing }, nowIso());
          if (task.enabled) {
            touched(task.task_id, true);
            change_id = keepChange(tx, { task_id: task.task_id, before: null, after: task, hand_to: null }, nowIso(), createdBy);
          }
          return { id: task.task_id, actor: caller.actor_id, set_by } satisfies Creation;
        };
        return request_id ? tx.requests.once({
          operation: scheduleActions.create.capability_id, key: request_id, input: { actor: caller.actor_id, set_by, task: input },
        }, create) : { value: create(), again: false };
      });
      const { id } = result.value;
      if (result.again) return { ...await created(id, caller), replayed: true };
      if (!input.hand_to) return { ...await one(id, caller), change_id };
      const choosing = choose(mustTask(runtime.db, id), input.hand_to, caller, createdBy);
      arranging.set(id, choosing);
      let chosen;
      try { chosen = await choosing; } finally { arranging.delete(id); }
      const lets = await askToLet(chosen, id, caller);
      return { ...await one(id, caller), ...lets, change_id: chosen.change_id };
    }),
    bind(scheduleActions.update, async (input, caller) => {
      if (arranging.has(input.task_id)) throw reviewFirst();
      const timing = timingOf(input, runtime.clock()), { item: before } = await one(input.task_id, caller);
      const current = mustTask(runtime.db, input.task_id);
      checkReviewed(current, input.reviewed);
      if (input.reviewed_at && (input.reviewed_at !== before.updated_at || !sameHand(input.reviewed_hand, before.hand_to)))
        throw scheduleErrors.invalid("The reviewed task changed", { key: "schedule.setup.changed" });
      const words = input.instructions === undefined ? before.instructions : input.instructions.trim();
      const changesHand = input.hand_to !== undefined ? Boolean(input.hand_to || before.hand_to) : Boolean(before.hand_to && before.instructions !== words);
      // Chosen before the task is written: a refusal leaves both as they were. Whoever may not choose leaves nobody chosen for the new words.
      const chosen = await arrange({ ...current, instructions: words, title: input.title?.trim() ?? before.title }, before, input.hand_to, caller).catch(async (error: unknown) => {
        if (input.hand_to !== undefined || !(error instanceof ActionError) || error.code !== "actions.forbidden") throw error;
        await runtime.assistant(assistantScheduledActions.arrange, { line: input.task_id, text: words, hand_to: null }, authorityOf(caller));
        return {};
      });
      let change_id: string;
      try {
        change_id = await runtime.write(caller, (tx, touched) => {
          const kept = mustTask(tx, input.task_id);
          checkReviewed(kept, input.reviewed);
          const saved = saveTask(tx, { ...kept, ...(input.title === undefined ? {} : { title: input.title }), ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
            ...(input.subject === undefined ? {} : { subject: input.subject }), ...(timing ? { ...timing, enabled: !kept.needs_review } : {}) }, nowIso());
          touched(kept.task_id);
          return keepChange(tx, { task_id: kept.task_id, before: kept, after: saved, hand_to: before.hand_to }, nowIso());
        });
      } catch (error) {
        if (changesHand) {
          const gone = error instanceof ActionError && error.code === "schedule.not_found";
          const authority = authorityOf(caller);
          await authority.beforeEffect().then(() => runtime.assistant(assistantScheduledActions.arrange,
            { line: input.task_id, text: before.instructions, hand_to: gone ? null : before.hand_to }, authority)).catch(() => undefined);
        }
        throw error;
      }
      const lets = before.needs_review ? chosen : await askToLet(chosen, input.task_id, caller);
      return { ...await one(input.task_id, caller), ...lets, change_id };
    }),
    bind(scheduleActions.let, async (input, caller) => {
      const { title, needs_review } = mustTask(runtime.db, input.id);
      if (needs_review) throw reviewFirst();
      const { lets } = await runtime.assistant(assistantScheduledActions.let, { line: input.id, title }, authorityOf(caller));
      return { ...await one(input.id, caller), lets };
    }),
    bind(scheduleActions.setEnabled, async (input, caller) => {
      const before = mustTask(runtime.db, input.id);
      const checking = input.enabled && input.reviewed_at !== undefined && before.needs_review;
      let hand_to: ScheduleHand | null;
      if (checking) {
        if (input.reviewed_hand === undefined || !isDirectPerson(caller)) throw reviewFirst();
        const { arranged } = await runtime.assistant(assistantScheduledActions.read, { work_ids: [], lines: [input.id] }, authorityOf(caller));
        hand_to = arranged[0]?.hand_to ?? null;
        if (!sameHand(input.reviewed_hand, hand_to)) throw reviewFirst();
      } else hand_to = (await one(input.id, caller)).item.hand_to;
      const changed = await runtime.write(caller, (tx, touched) => {
        const task = mustTask(tx, input.id);
        if (arranging.has(input.id)) throw reviewFirst();
        // Replaying a completed review must not re-enable a task somebody has since paused.
        if (input.reviewed_at !== undefined && !task.needs_review) return;
        if (input.enabled && task.needs_review && (!checking || input.reviewed_at !== task.updated_at)) throw reviewFirst();
        if (input.enabled && !task.enabled && !runtime.next({ ...task, enabled: true })) throw scheduleErrors.invalid("Its time has passed", { key: "schedule.error.time-past" });
        if (task.enabled === input.enabled) return;
        const saved = saveTask(tx, { ...task, enabled: input.enabled, needs_review: false }, nowIso());
        touched(input.id);
        const change_id = keepChange(tx, { task_id: input.id, before: task, after: saved, hand_to }, nowIso());
        return { change_id, ...(checking ? { reviewed: true as const } : {}) };
      });
      return { ...await one(input.id, caller), ...changed };
    }),
    bind(scheduleActions.run, async (input, caller) => {
      await runtime.runNow(input.id, authorityOf(caller));
      return one(input.id, caller);
    }),
    bind(scheduleActions.remove, async (input, caller) => {
      if (arranging.has(input.id)) throw reviewFirst();
      const { task_id, instructions } = mustTask(runtime.db, input.id), { hand_to, title } = (await one(input.id, caller)).item;
      const change_id = await runtime.remove(task_id, caller, hand_to, input.expected_revision);
      // Nobody is chosen for a task that is gone. Its times came to an end with it, whatever becomes of this.
      await runtime.assistant(assistantScheduledActions.arrange, { line: task_id, text: instructions, hand_to: null }, authorityOf(caller)).catch(() => undefined);
      return { deleted: true as const, change_id, title };
    }),
    bind(scheduleActions.revert, async (input, caller) => {
      const person = isDirectPerson(caller) ? caller.actor_id : null;
      const { task_id, before, after, hand_to } = changeToRevert(runtime.db, input.change_id, person);
      const now = after && (await one(task_id, caller)).item;
      // As with an edit, whom the person chose goes back first: refused, the task stays as it is.
      if (before && (!now || before.instructions !== now.instructions || !sameHand(hand_to, now.hand_to))) await arrange(before, now, hand_to, caller);
      await runtime.write(caller, (tx, touched) => {
        if (!before && (!sameHand(hand_to, now?.hand_to) || !services.due.confirmUnmissed("task:" + task_id)))
          throw scheduleErrors.conflict("Scheduled task changed or missed a time", { key: "schedule.error.changed-since" });
        revertChange(tx, input.change_id, nowIso(), person);
        touched(task_id);
      });
      // Which task it was is in no answer: an edit taken back, a deletion, or the making of it.
      try { services.ui.invalidate({ topics: [], subjects: [{ kind: "schedule_task", id: task_id }], ...(before && after ? {} : { objects: before ? "made" : "gone" }) }); }
      catch { /* No notice for a caller whose access ended: what was taken back stays so. */ }
      if (!before && now?.hand_to) await arrange({ ...now, task_id }, now, null, caller).catch(() => undefined);
      return { reverted: true as const };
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
          ...createScheduleHandlers(runtime, { due: services.due, ui: services.ui, ...(services.actions.directory ? { directory: services.actions.directory } : {}), modelReady: () => services.model?.availability().available === true }),
          scheduleDirectoryHandler(runtime),
          scheduleSentenceHandler({ now: () => runtime.clock(), takers: async caller => (await runtime.assistant(assistantScheduledActions.takers, {}, authorityOf(caller))).takers, availability: () => modelAvailabilityOf(services.model, "Schedule needs a configured text model"), ...(services.model ? { complete: (prompt, options) => services.model!.complete(prompt, options) } : {}) }),
        ],
      };
    },
  };
}

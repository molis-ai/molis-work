import { ActionError, pluginMayNameTextKey, requireSynchronous, RUN_MISSED_GRACE_MS, runIsMissed, type ActionDefinition, type ActionExecutionContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, OVERVIEW_TABLE, type OverviewScheduledRunRow, type PluginDatabaseTransaction, type PluginDueDelivery, type PluginHostServices, type PluginInstallationView, type PluginNotificationPost } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { collectPagesSync, overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { dateArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { nextAt, SCHEDULE_PLUGIN_ID, scheduleErrors, type ScheduleReader, type ScheduleTiming } from "./shared.js";
import {
  beginRun, deleteOperation, deleteTask, endRun, getOperation, getRun, getTask, latestRuns, listOperations, listTasks, retryRun, unfinishedRuns, unknownRuns, type ScheduleOperation, type ScheduleProblem, type ScheduleRun, type ScheduleTask,
} from "./store.js";

/** What a call or a due time lets Schedule do: it is asked right before every write and every call out (C-09). */
export interface ScheduleAuthority { readonly signal: AbortSignal; beforeEffect(): Promise<void>; assertCurrent(): void }
export const authorityOf = (caller: { readonly signal?: AbortSignal; readonly execution_signal?: AbortSignal; beforeEffect(): Promise<void>; assert_authority_current?(): void }): ScheduleAuthority => ({
  signal: caller.execution_signal ?? caller.signal ?? new AbortController().signal, beforeEffect: () => caller.beforeEffect(), assertCurrent: () => caller.assert_authority_current?.() });

/**
 * Entries in the platform's due registry: `task:<id>` and `operation:<id>` for their own times; `run:<id>:<time>` to settle a task run now
 * that was cut off; `retry:<id>:<time>` for a run the person has tried again; and the platform's reserved refresh.
 */
type TimerKind = "task" | "operation";
const keyOf = (kind: TimerKind, id: string): string => `${kind}:${id}`;
/** A call that ended without an answer of its own: the platform says to look first, or it was cut off on the way. */
const noAnswer = ({ code, recovery }: ActionError): boolean => recovery === "check_result" || code === "actions.cancelled";
/** What the platform says when a plugin was stopped: the one that ran the operation, or only one it asked for something. */
const PLUGIN_STOPPED: ReadonlySet<string> = new Set(["actions.plugin_unavailable", "actions.plugin_disabled", "actions.provider_changed"]);
/** One minute, so that what is waited for has been dealt with by the time it is looked at. */
const MARGIN_MS = 60_000;

/** Why something failed, when Schedule may say it: its own words or a shared refusal. Any other owner's is left out, and the conversation or the plugin has it. */
export function problemOf(error: unknown): ScheduleProblem | undefined {
  if (!(error instanceof ActionError) || !error.text_key || !pluginMayNameTextKey(error.text_key, "schedule")) return undefined;
  const args = Object.entries(error.text_args ?? {}).filter((entry): entry is [string, string | number] => typeof entry[1] === "string" || typeof entry[1] === "number");
  return { text_key: error.text_key, ...(args.length ? { text_args: Object.fromEntries(args) } : {}) };
}

/** Why, in Schedule's own words; nothing when the reason is another's to say. */
const why = (problem?: ScheduleProblem): { body?: TextRef } => problem ? { body: { key: problem.text_key, ...(problem.text_args ? { args: textArgs(problem.text_args) } : {}) } } : {};
/** The Assistant tells how a conversation ended; one that never opened is for Schedule to tell. */
const notOpened = (task: ScheduleTask, dueAt: string, problem?: ScheduleProblem): PluginNotificationPost => ({ channel_id: "failed", key: `${task.task_id}:${dueAt}`,
  title: { key: "schedule.notification.task-failed", args: textArgs({ title: task.title }) }, ...why(problem), open: { surface: SCHEDULE_PLUGIN_ID, id: task.task_id, title: task.title } });
function operationEnded(operation: ScheduleOperation, dueAt: string, end: { state: string; result?: string; problem?: ScheduleProblem }): PluginNotificationPost {
  const args = textArgs({ plugin: operation.plugin_title, title: operation.title }), common = { key: `${operation.operation_id}:${dueAt}`, open: { surface: SCHEDULE_PLUGIN_ID, id: operation.operation_id, title: operation.title } };
  return end.state === "succeeded"
    ? { ...common, channel_id: "done", title: { key: "schedule.notification.operation-succeeded", args }, body: end.result?.trim() ? end.result : { key: "schedule.notification.operation-ended" } }
    : { ...common, channel_id: "failed", title: { key: "schedule.notification.operation-failed", args }, ...why(end.problem) };
}
const unsureKey = (operation: ScheduleOperation, dueAt: string) => `unsure:${operation.operation_id}:${dueAt}:`;
/** Whether it took effect is not known, and its times wait until the person says. `at`: each time it comes to this is told, a retry's too. */
const operationUnsure = (operation: ScheduleOperation, dueAt: string, at: string): PluginNotificationPost => ({ channel_id: "failed", key: unsureKey(operation, dueAt) + at,
  title: { key: "schedule.notification.operation-unsure", args: textArgs({ plugin: operation.plugin_title, title: operation.title }) }, body: { key: "schedule.notification.operation-unsure-body" },
  open: { surface: SCHEDULE_PLUGIN_ID, id: operation.operation_id, title: operation.title } });

/** An operation's answer as the person reads it: its text, or the value as it came. */
function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["text", "summary", "message"]) if (typeof record[key] === "string" && record[key]) return record[key];
  }
  return JSON.stringify(value) ?? "";
}

/**
 * Schedule at work in one partition. It keeps what is to be done and what came of each time; the platform keeps the times (`services.due`)
 * and wakes it for each. A task opens a conversation with the Assistant and is done; an operation runs its plugin's own action and is
 * written down whatever came of it. A time that came and was not carried out within the platform's grace is missed, never made up.
 */
export class ScheduleRuntime {
  /** Operations running in this process, by id: pausing or cancelling one stops it. */
  readonly #running = new Map<string, AbortController>();
  /** Task runs whose conversation is being opened in this process, by id and time. */
  readonly #opening = new Set<string>();
  /** What a "run now" had come to when its caller was gone and could write nothing more. */
  readonly #cutOff = new Map<string, Parameters<typeof endRun>[3]>();
  /** When the platform is to wake Schedule should nothing else happen first; undefined until it was looked at. */
  #refreshAt: string | null | undefined;

  constructor(private readonly services: Pick<PluginHostServices, "database" | "due" | "actions" | "installations" | "notifications" | "ui" | "model">, readonly projectId: string, private readonly now: () => number = Date.now) {}

  get db(): ScheduleReader { return this.services.database!; }
  clock(): number { return this.now(); }

  /** One Schedule write. The upcoming runs in the overview follow in the same transaction; the due entries of `touched` and the notices follow it. */
  async write<T>(authority: Pick<ScheduleAuthority, "beforeEffect">, run: (tx: PluginDatabaseTransaction, touched: (kind: TimerKind, id: string) => void, notify: (input: PluginNotificationPost) => void) => T): Promise<T> {
    const touched: [TimerKind, string][] = [];
    const notices: PluginNotificationPost[] = [];
    const value = await this.services.database!.transaction(tx => {
      const answer = run(tx, (kind, id) => { touched.push([kind, id]); }, input => {
        tx.run("INSERT OR IGNORE INTO schedule_pending_notifications (key, payload_json, created_at) VALUES (?, ?, ?)", [input.key, JSON.stringify(input), new Date(this.now()).toISOString()]);
        notices.push(input);
      });
      requireSynchronous(answer);
      this.#writeUpcoming(tx);
      return answer;
    }, { before: () => authority.beforeEffect() });
    for (const [kind, id] of touched) this.#keepTime(kind, id);
    this.#keepRefresh();
    await this.#deliver(authority, notices);
    return value;
  }

  // ---- Times -----------------------------------------------------------------------------------------------------------------

  /** Whether it still has a time to wait for: on, not waiting for the person, and not a single time that already ran. */
  #waits(db: ScheduleReader, id: string, item: ScheduleTiming & { readonly enabled: boolean }, unknown: ReadonlySet<string>): string | null {
    if (!item.enabled || unknown.has(id) || (item.run_at !== null && getRun(db, id, item.run_at))) return null;
    return nextAt(item, this.now());
  }
  next(id: string, item: ScheduleTiming & { readonly enabled: boolean }, unknown: ReadonlySet<string>): string | null { return this.#waits(this.db, id, item, unknown); }
  unknownIds(db: ScheduleReader = this.db): Set<string> { return new Set(unknownRuns(db).map(run => run.timer_id)); }

  /** Puts one timer's entry in the registry as it stands now, or takes it out. The same time or rule again changes nothing there. */
  #keepTime(kind: TimerKind, id: string): void {
    const due = this.services.due!, item = kind === "task" ? getTask(this.db, id) : getOperation(this.db, id), key = keyOf(kind, id);
    // A rule is over when the registry says so: its last time may be due and not handed out yet.
    if (item?.repeat && item.enabled && !this.unknownIds().has(id)) due.repeat(key, item.repeat);
    else if (item?.run_at && item.enabled) {
      const run = getRun(this.db, id, item.run_at);
      // Under way, its entry stays, so that one cut off is asked for again. Past the grace the registry itself notes it as missed.
      if (run && run.state !== "starting") due.cancel(key);
      else if (!runIsMissed(item.run_at, this.now())) due.register({ entry_key: key, due_at: item.run_at });
    } else due.cancel(key);
    if (kind === "operation") for (const run of unfinishedRuns(this.db)) {
      if (run.timer_id === id && run.state === "retry") due.register({ entry_key: `retry:${id}:${run.due_at}`, due_at: run.started_at });
    }
  }

  /**
   * The platform's reserved refresh (`OVERVIEW_REFRESH_ENTRY_KEY`), kept for just after the first thing Schedule would otherwise not hear of:
   * a time nobody was running for, or a run that was cut off. Anything that happens before then moves it on.
   */
  #keepRefresh(): void {
    const next = this.db.get(`SELECT min(due_at) AS at FROM ${OVERVIEW_TABLE} WHERE kind = 'scheduled_run'`)?.at;
    const waits = [...(next ? [Date.parse(String(next))] : []), ...unfinishedRuns(this.db).map(run => this.#underWay(run) ? this.now() : Date.parse(run.started_at))];
    const at = waits.length ? new Date(Math.min(...waits) + RUN_MISSED_GRACE_MS + MARGIN_MS).toISOString() : null;
    if (at === this.#refreshAt) return;
    if (at === null) this.services.due!.cancel(OVERVIEW_REFRESH_ENTRY_KEY);
    else this.services.due!.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: at });
    this.#refreshAt = at;
  }

  #writeUpcoming(tx: PluginDatabaseTransaction): void {
    const unknown = this.unknownIds(tx), at = new Date(this.now()).toISOString(), desired = new Map<string, OverviewScheduledRunRow>();
    const add = (kind: TimerKind, id: string, title: string, due: string | null) => {
      if (due) desired.set(`${kind}:${id}:${due}`, { row_id: `${kind}:${id}:${due}`, title, due_at: due, updated_at: at, open: { surface: SCHEDULE_PLUGIN_ID, id }, ...(kind === "task" ? { needs: ["model"] } : {}) });
    };
    for (const task of listTasks(tx)) add("task", task.task_id, task.title, this.#waits(tx, task.task_id, task, unknown));
    for (const operation of listOperations(tx)) add("operation", operation.operation_id, operation.title, this.#waits(tx, operation.operation_id, operation, unknown));
    const rows = overviewRows(tx);
    // Only what changed is written: a write that moved no time leaves the Home's list alone.
    for (const row of tx.all(`SELECT row_id, title FROM ${OVERVIEW_TABLE} WHERE kind = 'scheduled_run'`)) {
      if (desired.get(String(row.row_id))?.title === row.title) desired.delete(String(row.row_id));
      else if (!desired.has(String(row.row_id))) rows.remove("scheduled_run", String(row.row_id));
    }
    for (const row of desired.values()) rows.upsert("scheduled_run", row);
  }

  /** A time came. What is to be done is read again as it is written down, so one turned off, moved or removed since is let go. */
  async due(entry: Pick<PluginDueDelivery, "entry_key" | "due_at">, authority: ScheduleAuthority): Promise<void> {
    if (entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) { this.#refreshAt = undefined; await this.reconcile(authority); return; }
    const [kind = "", id = "", ...rest] = entry.entry_key.split(":"), named = rest.join(":");
    if (kind === "task") await this.#openRun(id, entry.due_at, authority, "due");
    else if (kind === "run") await this.#settleRun(id, named, authority);
    else await this.#runOperation(id, kind === "retry" ? named : entry.due_at, authority, kind === "retry");
  }

  // ---- Tasks -----------------------------------------------------------------------------------------------------------------

  /** Carries out a task once now, beside its own times. */
  runNow(task: ScheduleTask, authority: ScheduleAuthority): Promise<void> { return this.#openRun(task.task_id, new Date(this.now()).toISOString(), authority, "now"); }

  /** A "run now" that was cut off: what it had come to is written down. It is never asked for again: its caller may have called it off (C-09). */
  async #settleRun(id: string, dueAt: string, authority: ScheduleAuthority): Promise<void> {
    const run = JSON.stringify([id, dueAt]);
    if (this.#opening.has(run)) throw new ActionError("actions.unavailable", "The run is still under way", { text_key: "common.error.unavailable" });
    const end = this.#cutOff.get(run) ?? { state: "failed", problem: { text_key: "schedule.run.interrupted" } };
    await this.write(authority, (tx, touched) => {
      if (getRun(tx, id, dueAt)?.state === "starting") endRun(tx, id, dueAt, end, new Date(this.now()).toISOString());
      touched("task", id);
    });
    this.#cutOff.delete(run);
  }

  /**
   * Opens this time's conversation. What it answers and how it ends are the conversation's; a time that could not open one says why. One of
   * the task's own times cut off part way (the Host stopped, the plugin started again) is asked for again within the grace under the same
   * request, which answers the conversation already opened, if there is one.
   */
  async #openRun(id: string, dueAt: string, authority: ScheduleAuthority, asked: "due" | "now"): Promise<void> {
    const stamp = () => new Date(this.now()).toISOString(), run = JSON.stringify([id, dueAt]), settle = `run:${id}:${dueAt}`;
    if (this.#opening.has(run)) return;
    this.#opening.add(run);
    try {
      const task = await this.write(authority, (tx, touched) => {
        const now = getTask(tx, id);
        if (now && (asked === "now" || (now.enabled && (now.run_at === null || now.run_at === dueAt)))
          && (beginRun(tx, id, dueAt, stamp()) || getRun(tx, id, dueAt)?.state === "starting")) return now;
        touched("task", id);
        return null;
      });
      if (!task) return;
      if (asked === "now") this.services.due!.register({ entry_key: settle, due_at: new Date(this.now() + MARGIN_MS).toISOString() });
      let end: Parameters<typeof endRun>[3];
      try {
        const { work_id } = await this.assistant(assistantScheduledActions.run, { request_id: `${id}:${dueAt}`, title: task.title, text: task.instructions, tell: { done: "done", failed: "failed" }, ...(task.subject ? { about: task.subject } : {}) }, authority);
        end = { state: "opened", work_id };
        if (asked === "now") this.#cutOff.set(run, end);
      } catch (error) {
        authority.signal.throwIfAborted();
        authority.assertCurrent();
        const problem = problemOf(error);
        end = { state: "failed", ...(problem ? { problem } : {}) };
      }
      await this.write(authority, (tx, touched, notify) => {
        touched("task", id); endRun(tx, id, dueAt, end, stamp());
        // Who runs it now is there, and sees why; and theirs is no call that may tell.
        if (end.state === "failed" && asked !== "now") notify(notOpened(task, dueAt, end.problem));
      });
      if (asked === "now") { this.#cutOff.delete(run); this.services.due!.cancel(settle); }
    } finally { this.#opening.delete(run); }
  }

  // ---- Other plugins' operations -----------------------------------------------------------------------------------------------

  /** Asks the Assistant's own provider, as this plugin. */
  assistant<I, O>(action: ActionDefinition<I, O>, input: I, authority: ScheduleAuthority): Promise<O> {
    return this.services.actions!.invoke(action, input, { signal: authority.signal, beforeEffect: () => authority.beforeEffect(), assert_authority_current: () => authority.assertCurrent() });
  }

  /** The installation a plugin's call came from: the Host's stamp, never the call's word. */
  callingPlugin(caller: Pick<ActionExecutionContext, "audience" | "plugin_install_id">): PluginInstallationView {
    const found = caller.audience === "plugin" && caller.plugin_install_id ? this.services.installations!.get(caller.plugin_install_id) : null;
    if (!found || found.state !== "running") throw new ActionError("actions.forbidden", "Scheduled operation requires a running plugin installation", { text_key: "common.error.forbidden" });
    return found;
  }
  check(view: ActionView, input: unknown): Promise<void> { return this.services.actions!.dependencies!.check({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, input); }

  /** The running installation of a plugin, when there is exactly one. */
  installation(pluginId: string): PluginInstallationView | null {
    const found = this.services.installations!.list().filter(item => item.plugin_id === pluginId && item.state === "running");
    return found.length === 1 ? found[0]! : null;
  }
  offered(pluginId: string): Promise<readonly ActionView[]> { return this.services.actions!.dependencies!.discover({ plugin_id: pluginId }); }
  /** The one action an installation offers under this local name now; a name two different actions share names none. */
  action(installation: PluginInstallationView, name: string, offered: readonly ActionView[]): ActionView | null {
    const views = offered.filter(view => view.provider.plugin_install_id === installation.install_id && view.availability.available && (view.action.local_id ?? view.capability_id) === name);
    return new Set(views.map(view => JSON.stringify([view.capability_id, view.provider.provider_id]))).size === 1 ? views[0]! : null;
  }

  /** Whether the plugin can be asked for this operation now. Asked by its id, one that is asleep here is started for it. */
  async #target(operation: ScheduleOperation): Promise<{ installation: PluginInstallationView; view: ActionView }> {
    const offered = await this.offered(operation.plugin_id);
    const installation = this.installation(operation.plugin_id), view = installation && this.action(installation, operation.action, offered);
    if (!view) throw scheduleErrors.plugin_unavailable("Scheduled operation has no running provider", { key: "schedule.error.plugin-not-running" });
    return { installation, view };
  }

  /** Whether the plugin still offers this very action: one being stopped withdraws it first, while one that merely needed another plugin does not. */
  async #answers(view: ActionView): Promise<boolean> {
    try { return (await this.services.actions!.dependencies!.discoverOne({ capability_id: view.capability_id, provider_id: view.provider.provider_id }))?.availability.available === true; } catch { return false; }
  }

  async #runOperation(id: string, dueAt: string, authority: ScheduleAuthority, retry: boolean): Promise<void> {
    const stamp = () => new Date(this.now()).toISOString(), known = getOperation(this.db, id);
    // Its last time is still at it: this one is tried again within the grace, and then missed.
    if (this.#running.has(id)) throw new ActionError("actions.unavailable", "The operation's last run is still under way", { text_key: "common.error.unavailable" });
    if (!known) { this.#keepTime("operation", id); return; }
    // Removed for good: nothing of it is left to run. Only stopped for now: thrown, so the platform tries this time again within the grace.
    if (this.services.installations!.get(known.installation_id)?.state === "uninstalled" && !this.services.installations!.list().some(item => item.plugin_id === known.plugin_id && item.state !== "uninstalled")) {
      await this.remove("operation", id, authority);
      return;
    }
    const { installation, view } = await this.#target(known);
    const own = new AbortController(), signal = AbortSignal.any([authority.signal, own.signal]);
    this.#running.set(id, own);
    try {
      const operation = await this.write(authority, (tx, touched, notify) => {
        const now = getOperation(tx, id), run = now && getRun(tx, id, dueAt), at = stamp();
        if (now && retry && run?.state === "retry") { endRun(tx, id, dueAt, { state: "starting" }, stamp()); return now; }
        if (now?.enabled && !retry && !this.unknownIds(tx).has(id) && beginRun(tx, id, dueAt, stamp())) return now;
        // Begun before and cut off: it may have taken effect.
        if (now && run?.state === "starting") {
          endRun(tx, id, dueAt, { state: "unknown", problem: { text_key: "schedule.run.interrupted" } }, at);
          notify(operationUnsure(now, dueAt, at));
        }
        touched("operation", id);
        return null;
      });
      if (!operation) return;
      const provided = () => this.installation(operation.plugin_id)?.install_id === installation.install_id;
      const assertCurrent = () => {
        signal.throwIfAborted();
        authority.assertCurrent();
        if (!provided()) throw scheduleErrors.plugin_unavailable("Scheduled operation provider stopped", { key: "schedule.error.plugin-not-running" });
      };
      let end: Parameters<typeof endRun>[3];
      try {
        const value = await this.services.actions!.dependencies!.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, operation.input,
          { signal, beforeEffect: async () => { await authority.beforeEffect(); assertCurrent(); }, assert_authority_current: assertCurrent });
        end = { state: "succeeded", result: resultText(value) };
      } catch (error) {
        authority.signal.throwIfAborted();
        authority.assertCurrent();
        // Cut off part way (paused, cancelled, its plugin turned off or replaced) or a provider that cannot say: whether it took effect is not known, and it is never replayed on its own.
        const unsure = own.signal.aborted || !provided() || (error instanceof Error && error.name === "AbortError")
          || (error instanceof ActionError && (noAnswer(error) || (PLUGIN_STOPPED.has(error.code) && !await this.#answers(view))));
        const problem = problemOf(error);
        end = { state: unsure ? "unknown" : "failed", ...(problem ? { problem } : {}) };
      }
      await this.write(authority, (tx, touched, notify) => {
        touched("operation", id);
        if (!getOperation(tx, id)) return;
        const at = stamp();
        endRun(tx, id, dueAt, end, at);
        if (end.state === "unknown") notify(operationUnsure(operation, dueAt, at));
        else if (end.state === "failed" || operation.notify_done) notify(operationEnded(operation, dueAt, end));
      });
    } finally { this.#running.delete(id); }
  }

  /** Deleted, with the run under way and what was said about it. */
  async remove(kind: TimerKind, id: string, authority: Pick<ScheduleAuthority, "beforeEffect">): Promise<void> {
    await this.write(authority, (tx, touched) => { touched(kind, id); if (kind === "operation") deleteOperation(tx, id); else deleteTask(tx, id); });
    this.stopOperation(id);
    // It is deleted, also when taking down what was said does not work.
    await this.services.notifications!.settle({ id }).catch(() => undefined);
  }

  isRunning(id: string): boolean { return this.#running.has(id); }
  #underWay(run: ScheduleRun): boolean { return run.state === "starting" && (this.#running.has(run.timer_id) || this.#opening.has(JSON.stringify([run.timer_id, run.due_at]))); }
  stopOperation(id: string): void { this.#running.get(id)?.abort(new DOMException("Schedule changed", "AbortError")); }
  stopAll(): void { for (const id of this.#running.keys()) this.stopOperation(id); }

  /**
   * The person had one unknown run looked at: try that time again now, or let it be. Either way the schedule goes on. A plugin that cannot be
   * asked now is said so before anything changes; one that goes before the retry leaves the run as unknown as it was.
   */
  async recover(operation: ScheduleOperation, dueAt: string, decision: "retry" | "skip", authority: ScheduleAuthority): Promise<void> {
    if (decision === "retry") await this.#target(operation);
    await this.write(authority, (tx, touched) => {
      if (getRun(tx, operation.operation_id, dueAt)?.state !== "unknown") return;
      const at = new Date(this.now()).toISOString();
      if (decision === "retry") retryRun(tx, operation.operation_id, dueAt, at);
      else endRun(tx, operation.operation_id, dueAt, { state: "skipped" }, at);
      touched("operation", operation.operation_id);
    });
    // Decided: that it waits for the person is over, also when taking it down does not work. What other times came to stands.
    await this.services.notifications!.settle({ id: operation.operation_id, key_prefix: unsureKey(operation, dueAt) }).catch(() => undefined);
  }

  // ---- Notices and starting again ----------------------------------------------------------------------------------------------

  async #deliver(authority: Pick<ScheduleAuthority, "beforeEffect">, notices: readonly PluginNotificationPost[]): Promise<void> {
    for (const input of notices) {
      await authority.beforeEffect();
      await this.services.notifications!.send(input);
      // The same key again says nothing twice, so a stop between the two costs nothing.
      await this.services.database!.transaction(tx => { tx.run("DELETE FROM schedule_pending_notifications WHERE key = ?", [input.key]); }, { before: () => authority.beforeEffect() }).catch(() => undefined);
    }
  }

  /**
   * What a stop left behind, or nobody was there for: runs that never ended, notices not sent, and the registry's entries. True when a page
   * would show something else now.
   */
  async reconcile(authority: ScheduleAuthority): Promise<boolean> {
    const changed = await this.write(authority, (tx, touched, notify) => {
      const now = this.now(), at = new Date(now).toISOString();
      let ended = 0;
      for (const run of unfinishedRuns(tx)) {
        if (this.#underWay(run)) continue;
        // Within the grace a conversation is asked for again, and a retry still waits for its turn. An operation cut off is never asked again.
        const operation = getOperation(tx, run.timer_id), waits = !operation || run.state === "retry";
        if (waits && now - Date.parse(run.started_at) <= RUN_MISSED_GRACE_MS) continue;
        const problem = { text_key: run.state === "retry" ? "schedule.error.plugin-not-running" : "schedule.run.interrupted" };
        endRun(tx, run.timer_id, run.due_at, { state: operation ? "unknown" : "failed", problem }, at);
        const task = operation ? null : getTask(tx, run.timer_id);
        if (task) notify(notOpened(task, run.due_at, problem));
        if (operation) notify(operationUnsure(operation, run.due_at, at));
        ended++;
      }
      for (const task of listTasks(tx)) touched("task", task.task_id);
      for (const operation of listOperations(tx)) touched("operation", operation.operation_id);
      return ended > 0;
    });
    const pending = this.db.all("SELECT payload_json FROM schedule_pending_notifications ORDER BY created_at, key").map(row => JSON.parse(String(row.payload_json)) as PluginNotificationPost);
    await this.#deliver(authority, [...pending, ...this.#missed()]);
    return changed;
  }

  /**
   * The times nobody was running for, one notice for each timer since it last ran: one more missed says so again under the same key, and
   * the same ones say nothing twice. They are the registry's own record, so nothing is kept here to say them from.
   */
  #missed(): PluginNotificationPost[] {
    const times = new Map<string, string[]>();
    for (const { entry_key, due_at } of collectPagesSync(cursor => this.services.due!.missed({ cursor }))) {
      const [kind, id = ""] = entry_key.split(":");
      if (kind === "task" || kind === "operation") times.set(id, [...times.get(id) ?? [], due_at]);
    }
    return [...times].flatMap(([id, all]) => {
      const item = getTask(this.db, id) ?? getOperation(this.db, id), ran = latestRuns(this.db, [id], 1).get(id)?.[0]?.due_at ?? "", since = all.filter(at => at > ran).sort();
      return item?.enabled && since.length ? [{ channel_id: "failed", key: `missed:${id}:${since[0]}`, title: { key: "schedule.notification.missed", args: textArgs({ title: item.title }) },
        body: { key: "schedule.notification.missed-last", args: textArgs({ count: since.length, at: dateArg(since.at(-1)!, "month-day-time") }) }, open: { surface: SCHEDULE_PLUGIN_ID, id, title: item.title } }] : [];
    });
  }
}

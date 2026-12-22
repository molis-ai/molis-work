import { ActionError, pluginMayNameTextKey, requireSynchronous, type ActionDefinition, type ActionExecutionContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { OVERVIEW_TABLE, type OverviewScheduledRunRow, type PluginDatabaseTransaction, type PluginDueDelivery, type PluginHostServices, type PluginInstallationView, type PluginNotificationInput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { nextAt, SCHEDULE_PLUGIN_ID, scheduleErrors, type ScheduleReader, type ScheduleTiming } from "./shared.js";
import {
  beginRun, deleteOperation, endRun, getOperation, getRun, getTask, listOperations, listTasks, startingRuns, unknownRuns, type ScheduleOperation, type ScheduleProblem, type ScheduleTask,
} from "./store.js";

/** What a call or a due time lets Schedule do: it is asked right before every write and every call out (C-09). */
export interface ScheduleAuthority { readonly signal: AbortSignal; beforeEffect(): Promise<void>; assertCurrent(): void }
export const authorityOf = (caller: { readonly signal?: AbortSignal; readonly execution_signal?: AbortSignal; beforeEffect(): Promise<void>; assert_authority_current?(): void }): ScheduleAuthority => ({
  signal: caller.execution_signal ?? caller.signal ?? new AbortController().signal, beforeEffect: () => caller.beforeEffect(), assertCurrent: () => caller.assert_authority_current?.() });

/** Entries in the platform's due registry: `task:<id>`, `operation:<id>` and, for a run the person chose to try again, `retry:<id>:<due time>`. */
type TimerKind = "task" | "operation";
const keyOf = (kind: TimerKind, id: string): string => `${kind}:${id}`;

/** Why something failed, when Schedule may say it: its own words or a shared refusal. Any other owner's is left out, and the conversation or the plugin has it. */
export function problemOf(error: unknown): ScheduleProblem | undefined {
  if (!(error instanceof ActionError) || !error.text_key || !pluginMayNameTextKey(error.text_key, "schedule")) return undefined;
  const args = Object.entries(error.text_args ?? {}).filter((entry): entry is [string, string | number] => typeof entry[1] === "string" || typeof entry[1] === "number");
  return { key: error.text_key, ...(args.length ? { args: Object.fromEntries(args) } : {}) };
}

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

  constructor(private readonly services: Pick<PluginHostServices, "database" | "due" | "actions" | "installations" | "notifications" | "ui" | "model">, readonly projectId: string, private readonly now: () => number = Date.now) {}

  get db(): ScheduleReader { return this.services.database!; }
  clock(): number { return this.now(); }

  /** One Schedule write. The upcoming runs in the overview follow in the same transaction; the due entries of `touched` and the notices follow it. */
  async write<T>(authority: Pick<ScheduleAuthority, "beforeEffect">, run: (tx: PluginDatabaseTransaction, touched: (kind: TimerKind, id: string) => void, notify: (input: PluginNotificationInput) => void) => T): Promise<T> {
    const touched: [TimerKind, string][] = [];
    const notices: PluginNotificationInput[] = [];
    const value = await this.services.database!.transaction(() => authority.beforeEffect(), tx => {
      const answer = run(tx, (kind, id) => { touched.push([kind, id]); }, input => {
        tx.run("INSERT OR IGNORE INTO schedule_pending_notifications (key, payload_json, created_at) VALUES (?, ?, ?)", [input.key, JSON.stringify(input), new Date(this.now()).toISOString()]);
        notices.push(input);
      });
      requireSynchronous(answer);
      this.#writeUpcoming(tx);
      return answer;
    });
    for (const [kind, id] of touched) this.#keepTime(kind, id);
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
    if (!item || !this.#waits(this.db, id, item, this.unknownIds())) { due.cancel(key); return; }
    if (item.repeat) due.repeat(key, item.repeat);
    else due.register({ entry_key: key, due_at: item.run_at! });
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

  /** A time came. One for something since paused, removed or already carried out is let go. */
  async due(entry: PluginDueDelivery, authority: ScheduleAuthority): Promise<void> {
    const [kind = "", id = "", ...rest] = entry.entry_key.split(":"), retried = rest.join(":");
    if (kind === "task") {
      const task = getTask(this.db, id);
      if (task?.enabled) await this.runTask(task, entry.due_at, authority);
      else this.services.due!.cancel(entry.entry_key);
    } else {
      const operation = getOperation(this.db, id);
      if (operation && (kind === "retry" || (operation.enabled && !this.unknownIds().has(id)))) await this.#runOperation(operation, kind === "retry" ? retried : entry.due_at, authority);
      else this.services.due!.cancel(entry.entry_key);
    }
    this.services.ui.invalidate({ topics: ["self", "overview"] });
  }

  // ---- Tasks -----------------------------------------------------------------------------------------------------------------

  /** Opens this time's conversation. What it answers and how it ends are the conversation's; a time that could not open one says why. */
  async runTask(task: ScheduleTask, dueAt: string, authority: ScheduleAuthority): Promise<void> {
    const stamp = () => new Date(this.now()).toISOString();
    if (!await this.write(authority, (tx, touched) => { touched("task", task.task_id); return beginRun(tx, task.task_id, dueAt, stamp()); })) return;
    const execution = { signal: authority.signal, beforeEffect: () => authority.beforeEffect(), assert_authority_current: () => authority.assertCurrent() };
    let end: Parameters<typeof endRun>[3];
    try {
      // It reads files in the project's default folder; a project without one, or a Host without folders, has it read none.
      const folders = await this.services.actions!.invoke(projectDirectoryActions.get, {}, execution).catch(error => {
        if (error instanceof ActionError && (error.code === "actions.dependency_missing" || error.code === "actions.missing")) return null;
        throw error;
      });
      const folder = folders?.directories.find(item => item.default && item.realpath_verified)?.workspace_id;
      const { work_id } = await this.assistant(assistantScheduledActions.run, { request_id: `${task.task_id}:${dueAt}`, title: task.title, text: task.instructions, ...(folder ? { folder_id: folder } : {}), ...(task.subject ? { about: task.subject } : {}) }, authority);
      end = { state: "opened", work_id };
    } catch (error) {
      // Stopped or stripped of its authority: nothing is written, and the time is put right when Schedule starts again.
      authority.signal.throwIfAborted();
      authority.assertCurrent();
      const problem = problemOf(error);
      end = { state: "failed", ...(problem ? { problem } : {}) };
    }
    await this.write(authority, (tx, touched) => { touched("task", task.task_id); endRun(tx, task.task_id, dueAt, end, stamp()); });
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
  /** The one action an installation offers under this local name now; a name two different actions share names none. */
  async action(installation: PluginInstallationView, name: string): Promise<ActionView | null> {
    const views = (await this.services.actions!.dependencies!.discover()).filter(view => view.provider.plugin_install_id === installation.install_id && view.availability.available && (view.action.local_id ?? view.capability_id) === name);
    return new Set(views.map(view => JSON.stringify([view.capability_id, view.provider.provider_id]))).size === 1 ? views[0]! : null;
  }

  async #runOperation(operation: ScheduleOperation, dueAt: string, authority: ScheduleAuthority): Promise<void> {
    const { operation_id: id } = operation, stamp = () => new Date(this.now()).toISOString();
    if (this.#running.has(id)) return;
    // Removed for good: nothing of it is left to run. Only stopped for now: thrown, so the platform tries this time again within the grace.
    if (this.services.installations!.get(operation.installation_id)?.state === "uninstalled" && !this.services.installations!.list().some(item => item.plugin_id === operation.plugin_id && item.state !== "uninstalled")) {
      await this.write(authority, (tx, touched) => { touched("operation", id); deleteOperation(tx, id); });
      return;
    }
    const installation = this.installation(operation.plugin_id), target = installation && await this.action(installation, operation.action);
    if (!target) throw scheduleErrors.plugin_unavailable("Scheduled operation has no running provider", { key: "schedule.error.plugin-not-running" });
    const own = new AbortController(), signal = AbortSignal.any([authority.signal, own.signal]);
    this.#running.set(id, own);
    try {
      if (!await this.write(authority, tx => beginRun(tx, id, dueAt, stamp()))) return;
      const assertCurrent = () => {
        signal.throwIfAborted();
        authority.assertCurrent();
        if (this.installation(operation.plugin_id)?.install_id !== installation!.install_id) throw scheduleErrors.plugin_unavailable("Scheduled operation provider stopped", { key: "schedule.error.plugin-not-running" });
      };
      let end: Parameters<typeof endRun>[3];
      try {
        const value = await this.services.actions!.dependencies!.invoke({ capability_id: target.capability_id, provider_id: target.provider.provider_id }, operation.input,
          { signal, beforeEffect: async () => { await authority.beforeEffect(); assertCurrent(); }, assert_authority_current: assertCurrent });
        end = { state: "succeeded", result: resultText(value) };
      } catch (error) {
        authority.signal.throwIfAborted();
        authority.assertCurrent();
        // Stopped by a pause or a cancellation part way, or a provider that cannot say: whether it took effect is not known, and it is never replayed on its own.
        const unsure = own.signal.aborted || (error instanceof ActionError && error.code === "actions.outcome_unknown");
        const problem = problemOf(error);
        end = { state: unsure ? "unknown" : "failed", ...(problem ? { problem } : {}) };
      }
      await this.write(authority, (tx, touched, notify) => {
        touched("operation", id);
        if (!getOperation(tx, id)) return;
        endRun(tx, id, dueAt, end, stamp());
        if (end.state === "failed" || end.state === "succeeded" && operation.inbox) notify(this.#notice(operation, dueAt, end));
      });
    } finally { this.#running.delete(id); }
  }

  #notice(operation: ScheduleOperation, dueAt: string, end: { state: string; result?: string; problem?: ScheduleProblem }): PluginNotificationInput {
    const said = end.result ?? (end.problem ? tryUiText(end.problem.key, end.problem.args) ?? "" : "");
    const title = t.text(end.state === "succeeded" ? "schedule.notification.operation-succeeded" : "schedule.notification.operation-failed", { plugin: operation.plugin_title, title: operation.title });
    const body = said.trim() || t.text("schedule.notification.operation-ended");
    // The notification service bounds a title; a longer one goes whole at the head of the body (decision 91).
    const long = title.length > 200;
    return { key: `${operation.operation_id}:${dueAt}`, title: long ? t.text("schedule.notification.operation-short", { plugin: operation.plugin_title }) : title, summary: long ? title : body, body: long ? `${title}\n\n${body}` : body, open_plugin_id: operation.plugin_id };
  }

  isRunning(id: string): boolean { return this.#running.has(id); }
  stopOperation(id: string): void { this.#running.get(id)?.abort(new DOMException("Schedule changed", "AbortError")); }
  stopAll(): void { for (const id of this.#running.keys()) this.stopOperation(id); }

  /** The person had one unknown run looked at: try that time again now, or let it be. Either way the schedule goes on. */
  async recover(operation: ScheduleOperation, dueAt: string, decision: "retry" | "skip", authority: ScheduleAuthority): Promise<void> {
    await this.write(authority, (tx, touched) => {
      if (decision === "retry") tx.run("DELETE FROM schedule_runs WHERE timer_id = ? AND due_at = ? AND state = 'unknown'", [operation.operation_id, dueAt]);
      else endRun(tx, operation.operation_id, dueAt, { state: "skipped" }, new Date(this.now()).toISOString());
      // A single time that is to be tried again waits under its retry entry, not under its own time, which has passed.
      if (decision === "skip" || operation.repeat) touched("operation", operation.operation_id);
    });
    if (decision === "retry") this.services.due!.register({ entry_key: `retry:${operation.operation_id}:${dueAt}`, due_at: new Date(this.now()).toISOString() });
  }

  // ---- Notices and starting again ----------------------------------------------------------------------------------------------

  async #deliver(authority: Pick<ScheduleAuthority, "beforeEffect">, notices: readonly PluginNotificationInput[]): Promise<void> {
    for (const input of notices) {
      await authority.beforeEffect();
      await this.services.notifications!.send(input);
      // The queue drops a second send of the same key, so a stop between the two costs nothing.
      await this.services.database!.transaction(() => authority.beforeEffect(), tx => { tx.run("DELETE FROM schedule_pending_notifications WHERE key = ?", [input.key]); }).catch(() => undefined);
    }
  }

  /** What a stop left behind: runs that never ended, notices not sent, and the registry's entries. */
  async reconcile(authority: ScheduleAuthority): Promise<void> {
    await this.write(authority, (tx, touched) => {
      const at = new Date(this.now()).toISOString();
      for (const run of startingRuns(tx)) {
        if (this.#running.has(run.timer_id)) continue;
        // A conversation is opened at most once for a time, so asking again would be safe, but its time is over: it is said as it is.
        const task = getTask(tx, run.timer_id);
        endRun(tx, run.timer_id, run.due_at, { state: task ? "failed" : "unknown", problem: { key: "schedule.run.interrupted" } }, at);
      }
      for (const task of listTasks(tx)) touched("task", task.task_id);
      for (const operation of listOperations(tx)) touched("operation", operation.operation_id);
    });
    const pending = this.db.all("SELECT payload_json FROM schedule_pending_notifications ORDER BY created_at, key").map(row => JSON.parse(String(row.payload_json)) as PluginNotificationInput);
    await this.#deliver(authority, pending);
  }
}

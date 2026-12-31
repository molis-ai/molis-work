import { ActionError, pluginMayNameTextKey, requireSynchronous, RUN_MISSED_GRACE_MS, runIsMissed, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDatabase, type PluginDatabaseTransaction, type PluginDueDelivery, type PluginHostServices, type PluginNotificationPost } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { collectPagesSync } from "@molis-ai/molis-work-plugin-sdk";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { dateArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { nextAt, reviewFirst, SCHEDULE_PLUGIN_ID, type ScheduleHand } from "./shared.js";
import { beginRun, deleteTask, endRun, getRun, getTask, keepChange, latestRuns, listTasks, mustTask, unfinishedRuns, type RunEnd, type ScheduleProblem, type ScheduleRun, type ScheduleTask } from "./store.js";

/** What a call or a due time lets Schedule do: it is asked right before every write and every call out (C-09). */
export interface ScheduleAuthority { readonly signal: AbortSignal; beforeEffect(): Promise<void>; assertCurrent(): void }
export const authorityOf = (caller: { readonly signal?: AbortSignal; readonly execution_signal?: AbortSignal; beforeEffect(): Promise<void>; assert_authority_current?(): void }): ScheduleAuthority => ({
  signal: caller.execution_signal ?? caller.signal ?? new AbortController().signal, beforeEffect: () => caller.beforeEffect(), assertCurrent: () => caller.assert_authority_current?.() });

/**
 * Entries in the platform's due registry: `task:<id>` for its own times; `run:<id>:<time>` to settle a task run now that was cut off; and
 * the platform's reserved refresh.
 */
const keyOf = (id: string): string => `task:${id}`;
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
/**
 * Schedule at work in one partition. It keeps what is to be done and what came of each time; the platform keeps the times (`services.due`)
 * and wakes it for each. A task opens a conversation with the Assistant and is done. A time that came and was not carried out within the
 * platform's grace is missed, never made up.
 */
export class ScheduleRuntime {
  /** Task runs whose conversation is being opened in this process, by id and time. */
  readonly #opening = new Set<string>();
  /** What a "run now" had come to when its caller was gone and could write nothing more. */
  readonly #cutOff = new Map<string, RunEnd>();
  /** When the platform is to wake Schedule should nothing else happen first; undefined until it was looked at. */
  #refreshAt: string | null | undefined;

  constructor(private readonly services: Pick<PluginHostServices, "database" | "due" | "actions" | "notifications">, readonly projectId: string, private readonly now: () => number = Date.now) {}

  get db(): Pick<PluginDatabase, "get" | "all" | "requests"> { return this.services.database!; }
  clock(): number { return this.now(); }

  /** One Schedule write. The due entries of `touched` and the notices follow it. */
  async write<T>(authority: Pick<ScheduleAuthority, "beforeEffect">, run: (tx: PluginDatabaseTransaction, touched: (id: string, undoableCreation?: boolean) => void, notify: (input: PluginNotificationPost) => void) => T): Promise<T> {
    const touched: { id: string; undoableCreation: boolean }[] = [];
    const notices: PluginNotificationPost[] = [];
    const value = await this.services.database!.transaction(tx => {
      const answer = run(tx, (id, undoableCreation = false) => { touched.push({ id, undoableCreation }); }, input => {
        tx.run("INSERT OR IGNORE INTO schedule_pending_notifications (key, payload_json, created_at) VALUES (?, ?, ?)", [input.key, JSON.stringify(input), new Date(this.now()).toISOString()]);
        notices.push(input);
      });
      requireSynchronous(answer);
      return answer;
    }, { before: () => authority.beforeEffect() });
    for (const { id, undoableCreation } of touched) {
      // Start once after the creation committed, before the first wake. Reconcile and request replay never reset the mark.
      if (undoableCreation) this.services.due!.trackUntilMissed(keyOf(id));
      this.#keepTime(id);
    }
    this.#keepRefresh();
    await this.#deliver(authority, notices);
    return value;
  }

  // ---- Times -----------------------------------------------------------------------------------------------------------------

  /** The time it still waits for: on, and not a single time that already ran. */
  next(item: ScheduleTask): string | null {
    if (!item.enabled || (item.run_at !== null && getRun(this.db, item.task_id, item.run_at))) return null;
    return nextAt(item, this.now());
  }
  /** What the registry waits for, by its task: a time the person held back (`automatic.hold`) is later there than its own rule says. */
  waiting(): Map<string, string> {
    return new Map(collectPagesSync(cursor => this.services.due!.list({ cursor })).flatMap(({ entry_key, due_at, held_until }) => entry_key.startsWith("task:") ? [[entry_key.slice("task:".length), held_until ?? due_at] as const] : []));
  }
  /** When each comes next, read once for a whole list: its own time or rule, or the later time it waits for in the registry. */
  coming(): (item: ScheduleTask) => string | null {
    const waiting = this.waiting(), now = new Date(this.now()).toISOString();
    return item => {
      const own = this.next(item), waits = waiting.get(item.task_id);
      return waits !== undefined && item.enabled && waits > (own ?? now) ? waits : own;
    };
  }

  /** Puts one task's entry in the registry as it stands now, or takes it out. The same time or rule again changes nothing there. */
  #keepTime(id: string): void {
    const due = this.services.due!, item = getTask(this.db, id), key = keyOf(id);
    // A rule is over when the registry says so: its last time may be due and not handed out yet.
    if (item?.repeat && item.enabled) due.repeat(key, item.repeat);
    else if (item?.run_at && item.enabled) {
      const run = getRun(this.db, id, item.run_at);
      // Under way, its entry stays, so that one cut off is asked for again. Past the grace the registry itself notes it as missed.
      if (run && run.state !== "starting") due.cancel(key);
      else if (!runIsMissed(item.run_at, this.now())) due.register({ entry_key: key, due_at: item.run_at, work: true });
    } else due.cancel(key);
  }

  /**
   * The platform's reserved refresh (`OVERVIEW_REFRESH_ENTRY_KEY`), kept for just after the first thing Schedule would otherwise not hear of:
   * a time nobody was running for, or a run that was cut off. Anything that happens before then moves it on.
   */
  #keepRefresh(): void {
    const comes = listTasks(this.db).map(task => this.next(task));
    const waits = [...comes.flatMap(at => at ? [Date.parse(at)] : []), ...unfinishedRuns(this.db).map(run => this.#underWay(run) ? this.now() : Date.parse(run.started_at))];
    const at = waits.length ? new Date(Math.min(...waits) + RUN_MISSED_GRACE_MS + MARGIN_MS).toISOString() : null;
    if (at === this.#refreshAt) return;
    if (at === null) this.services.due!.cancel(OVERVIEW_REFRESH_ENTRY_KEY);
    else this.services.due!.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: at });
    this.#refreshAt = at;
  }

  /** A time came. What is to be done is read again as it is written down, so one turned off, moved or removed since is let go. */
  async due(entry: Pick<PluginDueDelivery, "entry_key" | "due_at">, authority: ScheduleAuthority): Promise<void> {
    if (entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY) { this.#refreshAt = undefined; await this.reconcile(authority); return; }
    if (entry.entry_key.startsWith("task:")) await this.#openRun(entry.entry_key.slice("task:".length), entry.due_at, authority, "due");
    else if (entry.entry_key.startsWith("run:")) {
      // The last three components form the UTC timestamp. A task ID from sync may contain colons.
      const parts = entry.entry_key.split(":");
      await this.#settleRun(parts.slice(1, -3).join(":"), parts.slice(-3).join(":"), authority);
    }
  }

  // ---- Tasks -----------------------------------------------------------------------------------------------------------------

  /** Carries out a task once now, beside its own times. */
  runNow(id: string, authority: ScheduleAuthority): Promise<void> { return this.#openRun(id, new Date(this.now()).toISOString(), authority, "now"); }

  /** A "run now" that was cut off: what it had come to is written down. It is never asked for again: its caller may have called it off (C-09). */
  async #settleRun(id: string, dueAt: string, authority: ScheduleAuthority): Promise<void> {
    const run = JSON.stringify([id, dueAt]);
    if (this.#opening.has(run)) throw new ActionError("actions.unavailable", "The run is still under way", { text_key: "common.error.unavailable" });
    const end: RunEnd = this.#cutOff.get(run) ?? { state: "failed", problem: { text_key: "schedule.run.interrupted" } };
    await this.write(authority, (tx, touched) => {
      if (getRun(tx, id, dueAt)?.state === "starting") endRun(tx, id, dueAt, end, new Date(this.now()).toISOString());
      touched(id);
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
        // An undo may have put the task back under review while the manual request was waiting to write.
        if (asked === "now" && now?.needs_review) throw reviewFirst();
        // A new repeat can replace this slot while the wake waits for authority. Keep times the registry already
        // handed out under this rule, including a time due before the computer changed its time zone.
        if (now && (asked === "now" || (now.enabled && (now.run_at === null ? this.waiting().get(id) === dueAt : now.run_at === dueAt)))
          && (beginRun(tx, id, dueAt, stamp()) || getRun(tx, id, dueAt)?.state === "starting")) return now;
        touched(id);
        return null;
      });
      if (!task) return;
      if (asked === "now") this.services.due!.register({ entry_key: settle, due_at: new Date(this.now() + MARGIN_MS).toISOString() });
      let end: RunEnd;
      try {
        const { work_id } = await this.assistant(assistantScheduledActions.run, { request_id: `${id}:${dueAt}`, title: task.title, text: task.instructions, line: id, tell: { done: "done", failed: "failed" }, ...(task.subject ? { about: task.subject } : {}) }, authority);
        end = { state: "opened", work_id };
        if (asked === "now") this.#cutOff.set(run, end);
      } catch (error) {
        authority.signal.throwIfAborted();
        authority.assertCurrent();
        const problem = problemOf(error);
        end = { state: "failed", ...(problem ? { problem } : {}) };
      }
      await this.write(authority, (tx, touched, notify) => {
        touched(id);
        if (!endRun(tx, id, dueAt, end, stamp())) return; // Deleted while the conversation was opening.
        // Who runs it now is there, and sees why; and theirs is no call that may tell.
        if (end.state === "failed" && asked !== "now") notify(notOpened(task, dueAt, end.problem));
      });
      if (asked === "now") { this.#cutOff.delete(run); this.services.due!.cancel(settle); }
    } finally { this.#opening.delete(run); }
  }

  /** Asks the Assistant's own provider, as this plugin. */
  assistant<I, O>(action: ActionDefinition<I, O>, input: I, authority: ScheduleAuthority): Promise<O> {
    return this.services.actions!.invoke(action, input, { signal: authority.signal, beforeEffect: () => authority.beforeEffect(), assert_authority_current: () => authority.assertCurrent() });
  }

  /** Deleted, with its runs and what was said about it. What it was is kept a while, to be put back by the id answered. */
  async remove(id: string, authority: Pick<ScheduleAuthority, "beforeEffect">, hand_to: ScheduleHand | null = null, expectedRevision?: string): Promise<string> {
    const change_id = await this.write(authority, (tx, touched) => {
      const kept = keepChange(tx, { task_id: id, before: mustTask(tx, id), after: null, hand_to }, new Date(this.now()).toISOString());
      touched(id);
      deleteTask(tx, id, expectedRevision);
      return kept;
    });
    // It is deleted, also when taking down what was said does not work.
    await this.services.notifications!.settle({ id }).catch(() => undefined);
    return change_id;
  }

  #underWay(run: ScheduleRun): boolean { return this.#opening.has(JSON.stringify([run.timer_id, run.due_at])); }

  // ---- Notices and starting again ----------------------------------------------------------------------------------------------

  async #deliver(authority: Pick<ScheduleAuthority, "beforeEffect">, notices: readonly PluginNotificationPost[]): Promise<void> {
    for (const input of notices) {
      await authority.beforeEffect();
      const id = input.open?.id;
      if (id && !getTask(this.db, id)) continue;
      await this.services.notifications!.send(input);
      if (id && !getTask(this.db, id)) {
        await authority.beforeEffect();
        await this.services.notifications!.settle({ id });
      }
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
        // Within the grace its conversation is asked for again.
        if (now - Date.parse(run.started_at) <= RUN_MISSED_GRACE_MS) continue;
        const problem = { text_key: "schedule.run.interrupted" }, task = getTask(tx, run.timer_id);
        endRun(tx, run.timer_id, run.due_at, { state: "failed", problem }, at);
        if (task) notify(notOpened(task, run.due_at, problem));
        ended++;
      }
      for (const task of listTasks(tx)) touched(task.task_id);
      return ended > 0;
    });
    const pending = this.db.all("SELECT payload_json FROM schedule_pending_notifications ORDER BY created_at, key").map(row => JSON.parse(String(row.payload_json)) as PluginNotificationPost);
    await this.#deliver(authority, [...pending, ...this.#missed()]);
    return changed;
  }

  /**
   * The times nobody was running for, one notice for each task since it last ran: one more missed says so again under the same key, and
   * the same ones say nothing twice. They are the registry's own record, so nothing is kept here to say them from.
   */
  #missed(): PluginNotificationPost[] {
    const times = new Map<string, string[]>();
    for (const { entry_key, due_at } of collectPagesSync(cursor => this.services.due!.missed({ cursor }))) {
      if (!entry_key.startsWith("task:")) continue;
      const id = entry_key.slice("task:".length);
      times.set(id, [...times.get(id) ?? [], due_at]);
    }
    return [...times].flatMap(([id, all]) => {
      const item = getTask(this.db, id), ran = latestRuns(this.db, [id], 1).get(id)?.[0]?.due_at ?? "", since = all.filter(at => at > ran).sort();
      return item?.enabled && since.length ? [{ channel_id: "failed", key: `missed:${id}:${since[0]}`, title: { key: "schedule.notification.missed", args: textArgs({ title: item.title }) },
        body: { key: "schedule.notification.missed-last", args: textArgs({ count: since.length, at: dateArg(since.at(-1)!, "month-day-time") }) }, open: { surface: SCHEDULE_PLUGIN_ID, id, title: item.title } }] : [];
    });
  }
}

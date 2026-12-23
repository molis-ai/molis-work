import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { nextRecurrenceTimes, recurrenceProblem, wallClockIn, type RecurrenceTiming } from "@molis-ai/molis-work-plugin-sdk";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { AgentActionReviewControl, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { RUN_MISSED_GRACE_MS, assertRunsWindow, withinRunsWindow, type RunDecided, type RunDecision, type RunsOverview, type RunsWindow, type ScheduledRun } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantRoundOpen, assistantStateUnknown, type AssistantFollowUp, type AssistantNotice, type AssistantNoticeKind, type AssistantRule, type AssistantRuleInput, type AssistantSavedText, type AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { dateArg, t as uiText, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AddFollowUpInput } from "./assistant-service-shared.js";
import { assistantErrors, whenThere, assistantWords, savedFailure } from "./assistant-errors.js";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import type { PlatformDueEntries, PlatformDueOwner } from "../partition-platform-services.js";
import type { DueEntryRecord, DueExpiredRecord } from "@molis-ai/molis-work-contracts/services/scheduler";

async function inFollowUpWorkEffect<T>(adapter: AgentRuntimeAdapter, control: AgentActionReviewControl, operation: () => Promise<T>): Promise<T> {
  await control.beforeEffect(); control.assertCurrent();
  return adapter.withEffect ? adapter.withEffect({ beforeEffect: async () => { await control.beforeEffect(); }, assert_current: control.assertCurrent }, operation) : operation();
}

/**
 * The Assistant's reminders and follow-ups (W4-05, the first collaborator split out of `AssistantService` along a
 * package-shaped boundary): the reminders the person set in Plugins, told once each as they come due; the timed rounds
 * the person asked for on a work (kept in the platform's one due registry, which also works out when each comes next); and the person's attention rules. It reaches the rest
 * of the Assistant only through `AssistantFollowUpPorts` and owns its own table (`AssistantFollowUpRecords`), so moving the
 * Assistant into its own package moves this file as it is.
 */

/** Whose the timed rounds are in the due registry. */
export const ASSISTANT_DUE_OWNER = "system.assistant";

/** The schedule label belongs to the work view. Only the request is the task. */
type ScheduledRequest = Pick<AssistantFollowUp, "text" | "label">;

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

/** The rows of `assistant_followups`: one standing request each, read and written only here. */
export class AssistantFollowUpRecords {
  constructor(private readonly db: DatabaseSync, private readonly changed: (workId: string) => void) {}

  list(actorId: string, workId?: string): AssistantFollowUp[] {
    const rows = workId ? this.db.prepare("SELECT body FROM assistant_followups WHERE actor_id=? AND work_id=?").all(actorId, workId)
      : this.db.prepare("SELECT body FROM assistant_followups WHERE actor_id=?").all(actorId);
    return rows.map(row => JSON.parse(String(row.body)) as AssistantFollowUp).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  /** With `expected`, a running callback updates the row it read and never inserts a removed or changed standing request. */
  save(actorId: string, followUp: AssistantFollowUp, expected?: AssistantFollowUp): boolean {
    const saved = expected
      ? Number(this.db.prepare("UPDATE assistant_followups SET body=? WHERE actor_id=? AND followup_id=? AND body=?")
        .run(JSON.stringify(followUp), actorId, followUp.followup_id, JSON.stringify(expected)).changes) > 0
      : (this.db.prepare("INSERT INTO assistant_followups(followup_id,actor_id,work_id,body) VALUES (?,?,?,?) ON CONFLICT(followup_id) DO UPDATE SET body=excluded.body")
        .run(followUp.followup_id, actorId, followUp.work_id, JSON.stringify(followUp)), true);
    if (saved) this.changed(followUp.work_id);
    return saved;
  }

  remove(actorId: string, followupId: string): boolean {
    return Number(this.db.prepare("DELETE FROM assistant_followups WHERE actor_id=? AND followup_id=?").run(actorId, followupId).changes) > 0;
  }
}

/** A work as the follow-ups see it. */
interface FollowUpWork {
  work_id: string;
  title: string;
  session_id: string | null;
  archived: boolean;
  reply_target?: unknown;
  scope: { readonly kind: "project"; readonly project_id: string };
}

/** Everything the follow-ups need from the Assistant, for one person. Nothing else of the service. */
export interface AssistantFollowUpPorts<W extends FollowUpWork> {
  readonly actorId: string;
  readonly records: AssistantFollowUpRecords;
  now(): Date;
  /** The longest a Send's words may be: a timed round's words longer than that are refused when it is set, never cut. */
  readonly textLimit?: number;
  /** IANA zone the person works in, for a follow-up's default zone and a reminder's shown time. */
  readonly timeZone?: string;
  /** The work by id; throws when it no longer exists. */
  work(workId: string): W;
  holdWork?(work: W): Promise<{ assertCurrent(): void; release(): void } | undefined>;
  /** Tells the person one time was missed, once. */
  tellMissed(work: W, text: AssistantNotice["text"], key: string): void;
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
  rules(): AssistantRule[];
  setRules(rules: readonly AssistantRule[]): void;
  /** The page ids a rule may name now, read from the catalog when a rule is written (PG-036). */
  pages(): Promise<readonly string[]>;
  host(): Promise<AgentHost>;
  state(host: AgentHost, work: W): Promise<AssistantWorkState>;
  /** The state could not be read because the work's executor plugin is no longer there: the round goes ahead and is refused as such (S-51). */
  executorGone(work: W): Promise<boolean>;
  /** Check `stillCurrent` again at dispatch. Never reconstruct the task from rendered text. */
  send(work: W, request: ScheduledRequest, requestId: string, stillCurrent: () => boolean): Promise<unknown>;
  /** The due registry's entries of the Assistant, and being handed the ones that come due. */
  readonly due: PlatformDueEntries & { attach(owner: PlatformDueOwner): () => void };
}

/** A follow-up's rule as the platform's clock takes it: from its first day on, at that clock time in its zone. */
function timingOf(rule: RecurrenceTiming["rule"], first: string, timeZone: string): RecurrenceTiming {
  const { day, time } = wallClockIn(Date.parse(first), timeZone);
  return { rule, start: day, time, time_zone: timeZone };
}
const nextOf = (followUp: AssistantFollowUp, after: number): string | undefined => followUp.repeat ? nextRecurrenceTimes(followUp.repeat, after)[0]?.at : undefined;

export class AssistantFollowUps<W extends FollowUpWork> {
  /** A timed round whose work cannot be read when the Host starts, by the follow-up: written when it starts failing. */
  #unreadableWorks = repeatingFailure("assistant", "followup_work_unreadable");

  constructor(private readonly ports: AssistantFollowUpPorts<W>) {}

  list(workId?: string): AssistantFollowUp[] { return this.ports.records.list(this.ports.actorId, workId); }

  /** Whether a follow-up waits for its next time. */
  pending(): boolean { return this.list().some(item => item.enabled && item.next_at); }

  /**
   * A standing request on a work: at `at`, and then by its rule, start a round of it with these words. The time is kept in the
   * platform's due registry (it survives a restart), not by a timer of the Assistant's own.
   */
  async save(input: AddFollowUpInput & { work_id: string; time_zone?: string }, control?: AgentActionReviewControl): Promise<AssistantFollowUp> {
    const { ports } = this, work = ports.work(String(input?.work_id ?? ""));
    if (work.reply_target || work.archived) throw assistantErrors.state("Cannot schedule an archived work or a thread reply", { key: "workbench.assistant.error.schedule-closed" });
    // Kept as written (decision 91). What the round is asked goes as one Send, so it keeps a Send's own length.
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const label = typeof input.label === "string" ? input.label.trim() : "";
    if (!text || !label) throw assistantErrors.invalid("Follow-up needs instructions and a label", { key: "workbench.assistant.error.schedule-fields" });
    if (ports.textLimit !== undefined && text.length > ports.textLimit) throw assistantErrors.invalid("Follow-up instructions exceed the text limit", { key: "workbench.assistant.error.schedule-limit", args: { limit: ports.textLimit } });
    const at = new Date(String(input.at)), now = ports.now().getTime();
    if (Number.isNaN(at.getTime()) || at.getTime() <= now) throw assistantErrors.invalid("Follow-up must have a future date and time", { key: "workbench.assistant.error.schedule-time" });
    const time_zone = input.time_zone || ports.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    // A rule keeps time by the minute: a first time with seconds goes to the next whole one, so that it is not past already.
    const repeat = input.repeat ? timingOf(input.repeat, new Date(Math.ceil(at.getTime() / 60_000) * 60_000).toISOString(), time_zone) : null;
    if (repeat && recurrenceProblem(repeat.rule, repeat.start)) throw assistantErrors.invalid("Follow-up has an unusable repeat rule", { key: "workbench.assistant.error.schedule-repeat" });
    if (!work.session_id) throw assistantErrors.state("Scheduling requires a previous turn", { key: "workbench.assistant.error.schedule-first" });
    const held = await ports.holdWork?.(work);
    try {
      const assertCurrent = () => {
        control?.assertCurrent(); held?.assertCurrent();
        const current = ports.work(work.work_id);
        if (current.archived || current.session_id !== work.session_id) throw assistantErrors.state("Work changed before scheduling", { key: "workbench.assistant.error.schedule-changed" });
      };
      await control?.beforeEffect(); assertCurrent();
      const followUp: AssistantFollowUp = { followup_id: randomUUID(), work_id: work.work_id, label, text, repeat, time_zone, enabled: true, created_at: ports.now().toISOString() };
      const next = repeat ? nextOf(followUp, now) : at.toISOString();
      if (!next) throw assistantErrors.invalid("Follow-up rule has no time ahead", { key: "workbench.assistant.error.schedule-repeat" });
      const saved = { ...followUp, next_at: next };
      // The record, then its entry in the registry: one without its entry is given it again when the Assistant starts (`attach`).
      ports.records.save(ports.actorId, saved);
      this.#keep(saved, work);
      return saved;
    } finally { held?.release(); }
  }

  /** Its entry in the registry, set again harmlessly: the same time or rule stays as it is. */
  #keep(followUp: AssistantFollowUp, work: Pick<W, "scope">): void {
    const partition = work.scope.project_id;
    if (followUp.repeat) this.ports.due.repeat(partition, followUp.followup_id, followUp.repeat);
    else this.ports.due.register(partition, { entry_key: followUp.followup_id, due_at: followUp.next_at! });
  }

  #drop(followUp: AssistantFollowUp): void {
    const work = whenThere(() => this.ports.work(followUp.work_id));
    // A deleted work's entry finds no follow-up when it comes and goes then.
    if (work) this.ports.due.cancel(work.scope.project_id, followUp.followup_id);
  }

  async remove(followupId: string): Promise<boolean> {
    const followUp = this.list().find(item => item.followup_id === followupId);
    if (followUp) this.#drop(followUp);
    return this.ports.records.remove(this.ports.actorId, followupId);
  }

  /** The work is put away: its timed rounds stop with it, each saying why. */
  async stopForArchive(workId: string, original?: { adapter: AgentRuntimeAdapter; control: AgentActionReviewControl }): Promise<void> {
    const { ports } = this, at = ports.now().toISOString();
    for (const followUp of this.list(workId).filter(item => item.enabled)) {
      const { next_at, ...rest } = followUp;
      const stop = async () => {
        ports.records.save(ports.actorId, { ...rest, enabled: false, last: { due_at: next_at ?? at, at, outcome: "skipped", detail: assistantWords("workbench.assistant-followup.archived") } }, followUp);
        this.#drop(followUp);
      };
      if (original) await inFollowUpWorkEffect(original.adapter, original.control, stop);
      else await stop();
    }
  }

  /**
   * Take the timed rounds that come due from now on, and see that each standing one has its entry. One whose time passed while Molis Work
   * was not running is told as missed and goes on to its next time.
   */
  attach(): () => void {
    const detach = this.ports.due.attach({ due: entry => this.#due(entry), missed: entries => this.#missed(entries) });
    const now = this.ports.now().getTime();
    for (const followUp of this.list().filter(item => item.enabled && item.next_at)) {
      // A work that is gone has nothing to keep; one that cannot be read is written and left for the next start (its entry, if any, stays).
      let work: W | null;
      try { work = whenThere(() => this.ports.work(followUp.work_id)); this.#unreadableWorks.worked(followUp.followup_id); }
      catch (error) { this.#unreadableWorks.failed(followUp.followup_id, error, { followup_id: followUp.followup_id }); continue; }
      if (!work) continue;
      if (now - Date.parse(followUp.next_at!) > RUN_MISSED_GRACE_MS) this.#miss(followUp, work, followUp.next_at!);
      const current = this.list().find(item => item.followup_id === followUp.followup_id);
      if (current?.enabled && current.next_at) this.#keep(current, work);
    }
    return detach;
  }

  /** Times the registry passed over: each follow-up is told once, by the last time it missed. */
  #missed(entries: readonly DueExpiredRecord[]): void {
    for (const [id, entry] of new Map(entries.map(item => [item.entry_key, item]))) {
      const followUp = this.list().find(item => item.followup_id === id && item.enabled);
      const work = followUp && whenThere(() => this.ports.work(followUp.work_id));
      if (followUp && work) this.#miss(followUp, work, entry.due_at);
    }
  }

  #miss(followUp: AssistantFollowUp, work: W, due: string): void {
    const { ports } = this;
    ports.tellMissed(work, assistantWords("workbench.assistant-notice.followup-missed", { label: followUp.label, at: dateArg(due, "datetime", { time_zone: followUp.time_zone }) }), `followup:${followUp.followup_id}:${due}:missed`);
    this.#settle(followUp, due, "missed", assistantWords("workbench.assistant-followup.missed"));
  }

  /** What became of one time, and when the next is. False when the follow-up was changed or removed meanwhile. */
  #settle(followUp: AssistantFollowUp, due: string, outcome: NonNullable<AssistantFollowUp["last"]>["outcome"], detail?: AssistantSavedText, ended = false): boolean {
    const now = this.ports.now(), next = ended ? undefined : nextOf(followUp, Math.max(now.getTime(), Date.parse(due)));
    const { next_at: _next, ...rest } = followUp;
    return this.ports.records.save(this.ports.actorId, { ...rest, ...(next ? { next_at: next } : {}), enabled: next !== undefined,
      last: { due_at: due, at: now.toISOString(), outcome, ...(detail ? { detail } : {}) } }, followUp);
  }

  #isCurrent(expected: AssistantFollowUp): boolean {
    return isDeepStrictEqual(this.list().find(item => item.followup_id === expected.followup_id), expected);
  }

  /** One time of one follow-up came. An entry for one since removed or stopped does nothing. */
  async #due(entry: DueEntryRecord): Promise<void> {
    const followUp = this.list().find(item => item.followup_id === entry.entry_key);
    if (followUp?.enabled) await this.#run(followUp, entry.due_at);
    else this.ports.due.cancel(entry.partition_id, entry.entry_key);
  }

  /**
   * A time came: a work still busy is skipped; otherwise one round starts (its request id is the due time, so it cannot start twice). The
   * standing request is read again across every await: deletion stops future work and its final write.
   */
  async #run(followUp: AssistantFollowUp, due: string): Promise<void> {
    const { ports } = this;
    if (!this.#isCurrent(followUp)) return;
    let outcome: NonNullable<AssistantFollowUp["last"]>["outcome"] = "started", detail: AssistantSavedText | undefined;
    // Gone is said so. A store that cannot be read writes nothing to the follow-up: it is written to the Host log (once, the same key as at
    // start) and thrown, so the registry keeps this time and tries it again within the grace.
    let work: W | undefined;
    try { work = whenThere(() => ports.work(followUp.work_id)) ?? undefined; this.#unreadableWorks.worked(followUp.followup_id); }
    catch (error) { this.#unreadableWorks.failed(followUp.followup_id, error, { followup_id: followUp.followup_id }); throw error; }
    const held = work && !work.archived ? await ports.holdWork?.(work).catch(() => undefined) : undefined;
    // The Host is letting go of its works (it is stopping): the registry keeps this time for the next start.
    if (work && !work.archived && ports.holdWork && !held) throw assistantErrors.state("Work cannot be held now", { key: "common.error.unavailable" });
    const current = () => {
      try { held?.assertCurrent(); return this.#isCurrent(followUp); }
      catch { return false; }
    };
    try {
      if (!current()) return;
      if (!work) { outcome = "failed"; detail = assistantWords("workbench.assistant-followup.missing"); }
      else if (work.archived) { outcome = "skipped"; detail = assistantWords("workbench.assistant-followup.archived-skip"); }
      else {
        const host = await ports.host();
        if (!current()) return;
        const state = await ports.state(host, work);
        const unreadable = assistantStateUnknown(state) && !await ports.executorGone(work);
        if (!current()) return;
        // A round under way, an interrupted round the person has not checked, or a state that could not be read: a new round would bury what they owe.
        const skipped = assistantRoundOpen(state) ? "workbench.assistant-followup.busy"
          : state === "needs-check" ? "workbench.assistant-followup.needs-check"
            : unreadable ? "workbench.assistant-followup.unreadable" : null;
        if (skipped) {
          outcome = "skipped";
          detail = assistantWords(skipped);
        } else {
          try { await ports.send(work, { label: followUp.label, text: followUp.text }, `fu-${followUp.followup_id}-${Date.parse(due)}`, current); }
          catch (error) {
            // A human Send may have won the race between the state read and the actual start.
            const code = (error as { code?: string })?.code;
            if (code === "assistant.busy" || code === "assistant.needs_check") {
              outcome = "skipped";
              detail = assistantWords(code === "assistant.busy" ? "workbench.assistant-followup.busy" : "workbench.assistant-followup.needs-check");
            } else { outcome = "failed"; detail = savedFailure(error); }
          }
        }
      }
      if (!current()) return;
      this.#settle(followUp, due, outcome, detail, !work || work.archived);
    } finally { held?.release(); }
  }

  /**
   * The follow-ups as an owner of runs (specs/proactive-assistant/resident-runtime-design.md §2.1): the times queued in the window, each
   * carrying its work's partition (`project_id` or `PERSONAL_SPACE_PROJECT_ID`).
   */
  runsOverview(window: RunsWindow): RunsOverview {
    return followUpRuns(this.list(), window, workId => whenThere(() => this.ports.work(workId))?.scope.project_id);
  }

  /** Missed follow-ups are never backfilled (User 2026-12-06 §5.3); any decision finds them gone. */
  async decideMissed(_decision: RunDecision): Promise<RunDecided> {
    return { state: "gone" };
  }

  rules(): AssistantRule[];
  setRules(rules: readonly AssistantRule[]): void;
  /** The page ids a rule may name now, read from the catalog when a rule is written (PG-036). */
  pages(): Promise<readonly string[]>;
  host(): Promise<AgentHost>;
  state(host: AgentHost, work: W): Promise<AssistantWorkState>;
  /** The state could not be read because the work's executor plugin is no longer there: the round goes ahead and is refused as such (S-51). */
  executorGone(work: W): Promise<boolean>;
  /** Check `stillCurrent` again at dispatch. Never reconstruct the task from rendered text. */
  send(work: W, request: ScheduledRequest, requestId: string, stillCurrent: () => boolean): Promise<unknown>;
  /** The due registry's entries of the Assistant, and being handed the ones that come due. */
  readonly due: PlatformDueEntries & { attach(owner: PlatformDueOwner): () => void };
}

/** A follow-up's rule as the platform's clock takes it: from its first day on, at that clock time in its zone. */
function timingOf(rule: RecurrenceTiming["rule"], first: string, timeZone: string): RecurrenceTiming {
  const { day, time } = wallClockIn(Date.parse(first), timeZone);
  return { rule, start: day, time, time_zone: timeZone };
}
const nextOf = (followUp: AssistantFollowUp, after: number): string | undefined => followUp.repeat ? nextRecurrenceTimes(followUp.repeat, after)[0]?.at : undefined;

export class AssistantFollowUps<W extends FollowUpWork> {
  /** A timed round whose work cannot be read when the Host starts, by the follow-up: written when it starts failing. */
  #unreadableWorks = repeatingFailure("assistant", "followup_work_unreadable");

  constructor(private readonly ports: AssistantFollowUpPorts<W>) {}

  list(workId?: string): AssistantFollowUp[] { return this.ports.records.list(this.ports.actorId, workId); }

  /** Whether a follow-up waits for its next time. */
  pending(): boolean { return this.list().some(item => item.enabled && item.next_at); }

  /**
   * A standing request on a work: at `at`, and then by its rule, start a round of it with these words. The time is kept in the
   * platform's due registry (it survives a restart), not by a timer of the Assistant's own.
   */
  async save(input: AddFollowUpInput & { work_id: string; time_zone?: string }, control?: AgentActionReviewControl): Promise<AssistantFollowUp> {
    const { ports } = this, work = ports.work(String(input?.work_id ?? ""));
    if (work.reply_target || work.archived) throw assistantErrors.state("Cannot schedule an archived work or a thread reply", { key: "workbench.assistant.error.schedule-closed" });
    // Kept as written (decision 91). What the round is asked goes as one Send, so it keeps a Send's own length.
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const label = typeof input.label === "string" ? input.label.trim() : "";
    if (!text || !label) throw assistantErrors.invalid("Follow-up needs instructions and a label", { key: "workbench.assistant.error.schedule-fields" });
    if (ports.textLimit !== undefined && text.length > ports.textLimit) throw assistantErrors.invalid("Follow-up instructions exceed the text limit", { key: "workbench.assistant.error.schedule-limit", args: { limit: ports.textLimit } });
    const at = new Date(String(input.at)), now = ports.now().getTime();
    if (Number.isNaN(at.getTime()) || at.getTime() <= now) throw assistantErrors.invalid("Follow-up must have a future date and time", { key: "workbench.assistant.error.schedule-time" });
    const time_zone = input.time_zone || ports.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    // A rule keeps time by the minute: a first time with seconds goes to the next whole one, so that it is not past already.
    const repeat = input.repeat ? timingOf(input.repeat, new Date(Math.ceil(at.getTime() / 60_000) * 60_000).toISOString(), time_zone) : null;
    if (repeat && recurrenceProblem(repeat.rule, repeat.start)) throw assistantErrors.invalid("Follow-up has an unusable repeat rule", { key: "workbench.assistant.error.schedule-repeat" });
    if (!work.session_id) throw assistantErrors.state("Scheduling requires a previous turn", { key: "workbench.assistant.error.schedule-first" });
    const held = await ports.holdWork?.(work);
    try {
      const assertCurrent = () => {
        control?.assertCurrent(); held?.assertCurrent();
        const current = ports.work(work.work_id);
        if (current.archived || current.session_id !== work.session_id) throw assistantErrors.state("Work changed before scheduling", { key: "workbench.assistant.error.schedule-changed" });
      };
      await control?.beforeEffect(); assertCurrent();
      const followUp: AssistantFollowUp = { followup_id: randomUUID(), work_id: work.work_id, label, text, repeat, time_zone, enabled: true, created_at: ports.now().toISOString() };
      const next = repeat ? nextOf(followUp, now) : at.toISOString();
      if (!next) throw assistantErrors.invalid("Follow-up rule has no time ahead", { key: "workbench.assistant.error.schedule-repeat" });
      const saved = { ...followUp, next_at: next };
      // The record, then its entry in the registry: one without its entry is given it again when the Assistant starts (`attach`).
      ports.records.save(ports.actorId, saved);
      this.#keep(saved, work);
      return saved;
    } finally { held?.release(); }
  }

  /** Its entry in the registry, set again harmlessly: the same time or rule stays as it is. */
  #keep(followUp: AssistantFollowUp, work: Pick<W, "scope">): void {
    const partition = work.scope.project_id;
    if (followUp.repeat) this.ports.due.repeat(partition, followUp.followup_id, followUp.repeat);
    else this.ports.due.register(partition, { entry_key: followUp.followup_id, due_at: followUp.next_at! });
  }

  #drop(followUp: AssistantFollowUp): void {
    const work = whenThere(() => this.ports.work(followUp.work_id));
    // A deleted work's entry finds no follow-up when it comes and goes then.
    if (work) this.ports.due.cancel(work.scope.project_id, followUp.followup_id);
  }

  async remove(followupId: string): Promise<boolean> {
    const followUp = this.list().find(item => item.followup_id === followupId);
    if (followUp) this.#drop(followUp);
    return this.ports.records.remove(this.ports.actorId, followupId);
  }

  /** The work is put away: its timed rounds stop with it, each saying why. */
  async stopForArchive(workId: string, original?: { adapter: AgentRuntimeAdapter; control: AgentActionReviewControl }): Promise<void> {
    const { ports } = this, at = ports.now().toISOString();
    for (const followUp of this.list(workId).filter(item => item.enabled)) {
      const { next_at, ...rest } = followUp;
      const stop = async () => {
        ports.records.save(ports.actorId, { ...rest, enabled: false, last: { due_at: next_at ?? at, at, outcome: "skipped", detail: assistantWords("workbench.assistant-followup.archived") } }, followUp);
        this.#drop(followUp);
      };
      if (original) await inFollowUpWorkEffect(original.adapter, original.control, stop);
      else await stop();
    }
  }

  /**
   * Take the timed rounds that come due from now on, and see that each standing one has its entry. One whose time passed while Molis Work
   * was not running is told as missed and goes on to its next time.
   */
  attach(): () => void {
    const detach = this.ports.due.attach({ due: entry => this.#due(entry), missed: entries => this.#missed(entries) });
    const now = this.ports.now().getTime();
    for (const followUp of this.list().filter(item => item.enabled && item.next_at)) {
      // A work that is gone has nothing to keep; one that cannot be read is written and left for the next start (its entry, if any, stays).
      let work: W | null;
      try { work = whenThere(() => this.ports.work(followUp.work_id)); this.#unreadableWorks.worked(followUp.followup_id); }
      catch (error) { this.#unreadableWorks.failed(followUp.followup_id, error, { followup_id: followUp.followup_id }); continue; }
      if (!work) continue;
      if (now - Date.parse(followUp.next_at!) > RUN_MISSED_GRACE_MS) this.#miss(followUp, work, followUp.next_at!);
      const current = this.list().find(item => item.followup_id === followUp.followup_id);
      if (current?.enabled && current.next_at) this.#keep(current, work);
    }
    return detach;
  }

  /** Times the registry passed over: each follow-up is told once, by the last time it missed. */
  #missed(entries: readonly DueExpiredRecord[]): void {
    for (const [id, entry] of new Map(entries.map(item => [item.entry_key, item]))) {
      const followUp = this.list().find(item => item.followup_id === id && item.enabled);
      const work = followUp && whenThere(() => this.ports.work(followUp.work_id));
      if (followUp && work) this.#miss(followUp, work, entry.due_at);
    }
  }

  #miss(followUp: AssistantFollowUp, work: W, due: string): void {
    const { ports } = this;
    ports.tellMissed(work, assistantWords("workbench.assistant-notice.followup-missed", { label: followUp.label, at: dateArg(due, "datetime", { time_zone: followUp.time_zone }) }), `followup:${followUp.followup_id}:${due}:missed`);
    this.#settle(followUp, due, "missed", assistantWords("workbench.assistant-followup.missed"));
  }

  /** What became of one time, and when the next is. False when the follow-up was changed or removed meanwhile. */
  #settle(followUp: AssistantFollowUp, due: string, outcome: NonNullable<AssistantFollowUp["last"]>["outcome"], detail?: AssistantSavedText, ended = false): boolean {
    const now = this.ports.now(), next = ended ? undefined : nextOf(followUp, Math.max(now.getTime(), Date.parse(due)));
    const { next_at: _next, ...rest } = followUp;
    return this.ports.records.save(this.ports.actorId, { ...rest, ...(next ? { next_at: next } : {}), enabled: next !== undefined,
      last: { due_at: due, at: now.toISOString(), outcome, ...(detail ? { detail } : {}) } }, followUp);
  }

  #isCurrent(expected: AssistantFollowUp): boolean {
    return isDeepStrictEqual(this.list().find(item => item.followup_id === expected.followup_id), expected);
  }

  /** One time of one follow-up came. An entry for one since removed or stopped does nothing. */
  async #due(entry: DueEntryRecord): Promise<void> {
    const followUp = this.list().find(item => item.followup_id === entry.entry_key);
    if (followUp?.enabled) await this.#run(followUp, entry.due_at);
    else this.ports.due.cancel(entry.partition_id, entry.entry_key);
  }

  /**
   * A time came: a work still busy is skipped; otherwise one round starts (its request id is the due time, so it cannot start twice). The
   * standing request is read again across every await: deletion stops future work and its final write.
   */
  async #run(followUp: AssistantFollowUp, due: string): Promise<void> {
    const { ports } = this;
    if (!this.#isCurrent(followUp)) return;
    let outcome: NonNullable<AssistantFollowUp["last"]>["outcome"] = "started", detail: AssistantSavedText | undefined;
    // Gone is said so. A store that cannot be read writes nothing to the follow-up: it is written to the Host log (once, the same key as at
    // start) and thrown, so the registry keeps this time and tries it again within the grace.
    let work: W | undefined;
    try { work = whenThere(() => ports.work(followUp.work_id)) ?? undefined; this.#unreadableWorks.worked(followUp.followup_id); }
    catch (error) { this.#unreadableWorks.failed(followUp.followup_id, error, { followup_id: followUp.followup_id }); throw error; }
    const held = work && !work.archived ? await ports.holdWork?.(work).catch(() => undefined) : undefined;
    // The Host is letting go of its works (it is stopping): the registry keeps this time for the next start.
    if (work && !work.archived && ports.holdWork && !held) throw assistantErrors.state("Work cannot be held now", { key: "common.error.unavailable" });
    const current = () => {
      try { held?.assertCurrent(); return this.#isCurrent(followUp); }
      catch { return false; }
    };
    try {
      if (!current()) return;
      if (!work) { outcome = "failed"; detail = assistantWords("workbench.assistant-followup.missing"); }
      else if (work.archived) { outcome = "skipped"; detail = assistantWords("workbench.assistant-followup.archived-skip"); }
      else {
        const host = await ports.host();
        if (!current()) return;
        const state = await ports.state(host, work);
        const unreadable = assistantStateUnknown(state) && !await ports.executorGone(work);
        if (!current()) return;
        // A round under way, an interrupted round the person has not checked, or a state that could not be read: a new round would bury what they owe.
        const skipped = assistantRoundOpen(state) ? "workbench.assistant-followup.busy"
          : state === "needs-check" ? "workbench.assistant-followup.needs-check"
            : unreadable ? "workbench.assistant-followup.unreadable" : null;
        if (skipped) {
          outcome = "skipped";
          detail = assistantWords(skipped);
        } else {
          try { await ports.send(work, { label: followUp.label, text: followUp.text }, `fu-${followUp.followup_id}-${Date.parse(due)}`, current); }
          catch (error) {
            // A human Send may have won the race between the state read and the actual start.
            const code = (error as { code?: string })?.code;
            if (code === "assistant.busy" || code === "assistant.needs_check") {
              outcome = "skipped";
              detail = assistantWords(code === "assistant.busy" ? "workbench.assistant-followup.busy" : "workbench.assistant-followup.needs-check");
            } else { outcome = "failed"; detail = savedFailure(error); }
          }
        }
      }
      if (!current()) return;
      this.#settle(followUp, due, outcome, detail, !work || work.archived);
    } finally { held?.release(); }
  }

  /**
   * The follow-ups as an owner of runs (specs/proactive-assistant/resident-runtime-design.md §2.1): the times queued in the window, each
   * carrying its work's partition (`project_id` or `PERSONAL_SPACE_PROJECT_ID`).
   */
  runsOverview(window: RunsWindow): RunsOverview {
    return followUpRuns(this.list(), window, workId => whenThere(() => this.ports.work(workId))?.scope.project_id);
  }

  /** Missed follow-ups are never backfilled (User 2026-12-06 §5.3); any decision finds them gone. */
  async decideMissed(_decision: RunDecision): Promise<RunDecided> {
    return { state: "gone" };
  }

  /**
   * A reminder a plugin raised when its due entry fell due in one partition (batch 108, `partition-reminders.ts`): told once, as a notice
   * subject to the person's rules like any other. The same entry at the same time is told once, whichever device or wake raised it.
   */
  tellReminder(reminder: PartitionReminder): boolean {
    const time_zone = this.ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    // The entry's name as the person wrote it, kept and sent whole (decision 91); a page shortens a long one on screen only.
    const title = reminder.title;
    const key = reminder.interrupted
      ? (reminder.late ? "workbench.assistant-notice.reminder-interrupted-missed" : "workbench.assistant-notice.reminder-interrupted")
      : (reminder.late ? "workbench.assistant-notice.reminder-missed" : "workbench.assistant-notice.reminder");
    return this.ports.notify({ kind: "reminder", work_title: reminder.source_title,
      reminder_source: { plugin_id: reminder.plugin_id, install_id: reminder.install_id },
      text: assistantWords(key, { source: reminder.source_title, at: dateArg(reminder.due_at, "time", { time_zone }), title }),
      ...(reminder.open ? { open: { surface: reminder.open.surface, id: reminder.open.id, title, project_id: reminder.partition_id } } : {}) },
      `reminder:${reminder.install_id}:${reminder.partition_id}:${reminder.entry_key}@${reminder.due_at}`);
  }

  rules(): AssistantRule[] { return this.ports.rules(); }

  /**
   * Add or change a rule on the person's word (PG-036). A page it names has to be one that is installed, read from the
   * catalog now, so the Host keeps no list of plugin names; one that is not is refused with the pages there are. Pages the
   * rule being changed already names stay, so turning it on or off still works after a plugin was taken out.
   * Reading the pages waits, so the original call is checked again after it, right before the rule is written (C-09).
   */
  async addRule(input: AssistantRuleInput, control: AgentActionReviewControl, ruleId?: string): Promise<AssistantRule[]> {
    const installed = new Set(await this.ports.pages());
    await control.beforeEffect(); control.assertCurrent();
    if (input && input.kind !== "pause" && Array.isArray(input.surfaces)) {
      const named = new Set(ruleId ? this.ports.rules().find(rule => rule.rule_id === ruleId)?.surfaces : []);
      const missing = [...new Set(input.surfaces)].filter((page): page is string => typeof page === "string" && !installed.has(page) && !named.has(page));
      if (missing.length) throw assistantErrors.invalid("Rule refers to unavailable pages", { key: "workbench.assistant.error.pages-missing", args: { missing: listArg(missing), pages: listArg([...installed].sort()) } });
    }
    return this.saveRule(input, ruleId);
  }

  /**
   * Add or change one of the person's attention rules; checked strictly, since the Host applies them exactly as written.
   * It does not check that a page the rule names is installed (that needs the catalog, so `addRule` does it): a new entry
   * point calls `addRule`, and only the tests and `addRule` itself call this.
   */
  saveRule(input: AssistantRuleInput, ruleId?: string): AssistantRule[] {
    const kinds: readonly AssistantNoticeKind[] = ["failed", "needs-decision", "completed", "result", "material", "reminder", "connection", "plugin"];
    if (!input || !["quiet", "pause"].includes(input.kind)) throw assistantErrors.invalid("Unknown reminder rule", { key: "workbench.assistant.error.rule-kind" });
    const surfaces = Array.isArray(input.surfaces) ? [...new Set(input.surfaces.filter(value => typeof value === "string" && /^(?:[a-z0-9][a-z0-9-]{0,80}|system\.[a-z][a-z0-9-]{0,73})$/.test(value)))] : [];
    const except = Array.isArray(input.except) ? [...new Set(input.except.filter(kind => kinds.includes(kind)))] : [];
    // How the person put it, kept as they wrote it (only the outer blanks go); a rule without one is named from its kind.
    const label = typeof input.label === "string" ? input.label.trim() : "";
    const until = input.until === undefined || input.until === null || input.until === "" ? undefined : new Date(String(input.until));
    if (until && (Number.isNaN(until.getTime()) || until.getTime() <= this.ports.now().getTime())) throw assistantErrors.invalid("Reminder pause must end in the future", { key: "workbench.assistant.error.pause-future" });
    if (input.kind === "pause" && !until) throw assistantErrors.invalid("Missing reminder pause end time", { key: "workbench.assistant.error.pause-until" });
    const rules = this.ports.rules();
    const existing = ruleId ? rules.find(rule => rule.rule_id === ruleId) : undefined;
    if (ruleId && !existing) throw assistantErrors.not_found("Reminder rule missing", { key: "workbench.assistant.error.rule-gone" });
    const rule: AssistantRule = { rule_id: existing?.rule_id ?? randomUUID(), kind: input.kind, surfaces: input.kind === "pause" ? [] : surfaces, except, ...(label ? { label } : {}),
      ...(until ? { until: until.toISOString() } : {}), enabled: input.enabled ?? true, created_at: existing?.created_at ?? this.ports.now().toISOString() };
    const next = existing ? rules.map(item => item.rule_id === rule.rule_id ? rule : item) : [...rules, rule];
    this.ports.setRules(next);
    return next;
  }

  removeRule(ruleId: string): AssistantRule[] {
    const next = this.ports.rules().filter(rule => rule.rule_id !== ruleId);
    this.ports.setRules(next);
    return next;
  }
}

/** The follow-ups' runs in a window: queued upcoming times only (missed follow-ups are never backfilled, User 2026-12-06 §5.3). */
function followUpRuns(all: readonly AssistantFollowUp[], window: RunsWindow, projectOf: (workId: string) => string | undefined): RunsOverview {
  assertRunsWindow(window);
  const run = (followUp: AssistantFollowUp, dueAt: string, projectId: string): ScheduledRun => ({ run_id: missedRunId(followUp.followup_id, dueAt), title: followUp.label,
    due_at: dueAt, project_id: projectId, open: { surface: "assistant", id: followUp.work_id }, needs: ["model"] });
  const upcoming = all.flatMap(item => {
    if (!item.enabled || !item.next_at || !withinRunsWindow(item.next_at, window)) return [];
    const projectId = projectOf(item.work_id);
    return projectId ? [run(item, item.next_at, projectId)] : [];
  }).sort((a, b) => a.due_at.localeCompare(b.due_at));
  // The host page shows this label in the caller's language; a direct call with no text context keeps the Chinese word.
  let title = "助理定时";
  try { const word = uiText.text("workbench.runtime-panel.assistant-source"); if (word !== "workbench.runtime-panel.assistant-source") title = word; } catch { /* no text context */ }
  return { source: { surface: "assistant", title }, upcoming, missed: [], expired: 0 };
}

/** `followup:<followup id>:<due time in ms>`: stable for one occurrence of one follow-up. */
function missedRunId(followupId: string, dueAt: string): string { return `followup:${followupId}:${Date.parse(dueAt)}`; }

import type { PluginDueEntry } from "@molis-ai/molis-work-contracts/platform/plugin";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isTimeZone, nextRecurrenceTimes, recurrenceProblem, wallClockIn, type RecurrenceTiming, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { AgentActionReviewControl, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { RUN_MISSED_GRACE_MS } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantRoundOpen, assistantStateUnknown, type AssistantFollowUp, type AssistantSavedText, type AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AddFollowUpInput } from "./assistant-service-shared.js";
import { assistantErrors, whenThere, assistantWords, savedFailure } from "./assistant-errors.js";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import type { DueEntryRecord, DueExpiredRecord } from "@molis-ai/molis-work-contracts/services/scheduler";

async function inFollowUpWorkEffect<T>(adapter: AgentRuntimeAdapter, control: AgentActionReviewControl, operation: () => Promise<T>): Promise<T> {
  await control.beforeEffect(); control.assertCurrent();
  return adapter.withEffect ? adapter.withEffect({ beforeEffect: async () => { await control.beforeEffect(); }, assert_current: control.assertCurrent }, operation) : operation();
}

/**
 * The Assistant's reminders and follow-ups (W4-05, the first collaborator split out of `AssistantService` along a
 * package-shaped boundary): the reminders the person set in Plugins, told once each as they come due; and the timed rounds
 * the person asked for on a work (kept in the platform's one due registry, which also works out when each comes next). It reaches the rest
 * of the Assistant only through `AssistantFollowUpPorts` and owns its own table (`FollowUpRecords`), so moving the
 * Assistant into its own package moves this file as it is.
 */

/** Whose the timed rounds are in the due registry. */
export const ASSISTANT_DUE_OWNER = "system.assistant";

/** The schedule label belongs to the work view. Only the request is the task. */
type ScheduledRequest = Pick<AssistantFollowUp, "text" | "label">;

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

/** Why a time that came has to wait, as the person is told. */
const HELD_UP = {
  busy: "workbench.assistant-followup.busy", "needs-check": "workbench.assistant-followup.needs-check", unreadable: "workbench.assistant-followup.unreadable",
} as const;

export interface FollowUpRecords {
  list(actorId: string, workId?: string): AssistantFollowUp[];
  /** With `expected`, a running callback updates the row it read and never inserts a removed or changed standing request. */
  save(actorId: string, followUp: AssistantFollowUp, expected?: AssistantFollowUp): boolean;
  /** Out of every list at once; kept for `REMOVED_KEPT_MS` so it can be taken back (`removed`). */
  remove(actorId: string, followupId: string, at: string): boolean;
  removed(actorId: string, followupId: string): AssistantFollowUp | undefined;
  /** Lets go for good of what was removed before then. */
  prune(actorId: string, before: string): void;
}
const REMOVED_KEPT_MS = 30 * 24 * 3_600_000;

/** The rows of `assistant_followups`: one standing request each, read and written only here. */
export function createFollowUpRecords(db: DatabaseSync, changed: (workId: string) => void): FollowUpRecords {
  type Row = AssistantFollowUp & { removed_at?: string };
  const read = (actorId: string, followupId: string): Row | undefined => {
    const row = db.prepare("SELECT body FROM assistant_followups WHERE actor_id=? AND followup_id=?").get(actorId, followupId);
    return row && JSON.parse(String(row.body)) as Row;
  };
  return {
    list(actorId: string, workId?: string): AssistantFollowUp[] {
      const rows = workId ? db.prepare("SELECT body FROM assistant_followups WHERE actor_id=? AND work_id=?").all(actorId, workId)
        : db.prepare("SELECT body FROM assistant_followups WHERE actor_id=?").all(actorId);
      return rows.map(row => JSON.parse(String(row.body)) as Row).filter(row => !row.removed_at).sort((a, b) => a.created_at.localeCompare(b.created_at));
    },

    save(actorId: string, followUp: AssistantFollowUp, expected?: AssistantFollowUp): boolean {
      const saved = expected
        ? Number(db.prepare("UPDATE assistant_followups SET body=? WHERE actor_id=? AND followup_id=? AND body=?")
          .run(JSON.stringify(followUp), actorId, followUp.followup_id, JSON.stringify(expected)).changes) > 0
        : (db.prepare("INSERT INTO assistant_followups(followup_id,actor_id,work_id,body) VALUES (?,?,?,?) ON CONFLICT(followup_id) DO UPDATE SET body=excluded.body")
          .run(followUp.followup_id, actorId, followUp.work_id, JSON.stringify(followUp)), true);
      if (saved) changed(followUp.work_id);
      return saved;
    },

    remove(actorId: string, followupId: string, at: string): boolean {
      const row = read(actorId, followupId);
      if (!row || row.removed_at) return false;
      return Number(db.prepare("UPDATE assistant_followups SET body=? WHERE actor_id=? AND followup_id=?").run(JSON.stringify({ ...row, removed_at: at }), actorId, followupId).changes) > 0;
    },
    removed(actorId: string, followupId: string): AssistantFollowUp | undefined {
      const { removed_at, ...followUp } = read(actorId, followupId) ?? {};
      return removed_at ? followUp as AssistantFollowUp : undefined;
    },
    prune(actorId: string, before: string): void {
      db.prepare("DELETE FROM assistant_followups WHERE actor_id=? AND json_extract(body,'$.removed_at') < ?").run(actorId, before);
    },
  };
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

/** The Assistant's own entries in the platform's one due registry, by the partition each belongs to, and who takes them as they come due. */
export interface AssistantDueEntries {
  register(partitionId: string, entry: PluginDueEntry): void;
  repeat(partitionId: string, key: string, timing: RecurrenceTiming): void;
  next(partitionId: string, key: string): string | null;
  /** Whether this time was let go by unrun. */
  missedAt(partitionId: string, key: string, dueAt: string): boolean;
  cancel(partitionId: string, key: string): void;
  attach(owner: { due(entry: DueEntryRecord): Promise<void>; /** Times passed while nothing ran; none is run now. */ missed(entries: readonly DueExpiredRecord[]): void }): () => void;
}

/** Everything the follow-ups need from the Assistant, for one person. Nothing else of the service. */
export interface AssistantFollowUpPorts<W extends FollowUpWork> {
  readonly actorId: string;
  readonly records: FollowUpRecords;
  now(): Date;
  /** The longest a Send's words may be: a timed round's words longer than that are refused when it is set, never cut. */
  readonly textLimit?: number;
  /** IANA zone the person works in, for a follow-up's default zone and a reminder's shown time. */
  readonly timeZone?: string;
  /** The work by id; throws when it no longer exists. */
  work(workId: string): W;
  holdWork?(work: W): Promise<{ assertCurrent(): void; release(): void } | undefined>;
  /** Tells the person what one time did not come to, once. */
  tell(work: W, text: OwnedTextRef, key: string): void;
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
  host(): Promise<AgentHost>;
  state(host: AgentHost, work: W): Promise<AssistantWorkState>;
  /** Check `stillCurrent` again at dispatch. Never reconstruct the task from rendered text. */
  send(work: W, request: ScheduledRequest, requestId: string, stillCurrent: () => boolean): Promise<unknown>;
  /** The due registry's entries of the Assistant, and being handed the ones that come due. */
  readonly due: AssistantDueEntries;
}

/** A follow-up's rule as the platform's clock takes it: from its first day on, at that clock time in its zone. */
function timingOf(rule: RecurrenceTiming["rule"], first: string, timeZone: string): RecurrenceTiming {
  const { day, time } = wallClockIn(Date.parse(first), timeZone);
  return { rule, start: day, time, time_zone: timeZone };
}
const nextOf = (followUp: AssistantFollowUp, after: number): string | undefined => followUp.repeat ? nextRecurrenceTimes(followUp.repeat, after)[0]?.at : undefined;

const changedSince = () => assistantErrors.conflict("The follow-up ran or changed since", { key: "common.error.conflict" });

export class AssistantFollowUps<W extends FollowUpWork> {
  /** A timed round whose work cannot be read when the Host starts, by the follow-up: written when it starts failing. */
  #unreadableWorks = repeatingFailure("assistant", "followup_work_unreadable");
  /** Why a time that came has not begun yet, by the follow-up: the registry tries it again, and it is said if it has to be passed over. */
  readonly #heldUp = new Map<string, AssistantSavedText>();

  constructor(private readonly ports: AssistantFollowUpPorts<W>) {}

  list(workId?: string): AssistantFollowUp[] { return this.ports.records.list(this.ports.actorId, workId); }

  /** As the person and an Agent read them: the time each really comes next, which a pause of the whole project moves on in the registry alone. */
  shown(workId?: string): AssistantFollowUp[] {
    return this.list(workId).map(followUp => {
      const work = followUp.enabled && followUp.next_at ? whenThere(() => this.ports.work(followUp.work_id)) : null;
      const next_at = work && this.ports.due.next(work.scope.project_id, followUp.followup_id);
      return next_at ? { ...followUp, next_at } : followUp;
    });
  }

  /** What of them runs by itself in one project, as `automatic.read` lists it. */
  running(partitionId: string): Array<{ followUp: AssistantFollowUp; work: W; next: string | null }> {
    return this.list().flatMap(followUp => {
      const work = followUp.enabled && followUp.next_at ? whenThere(() => this.ports.work(followUp.work_id)) : null;
      return work && work.scope.project_id === partitionId ? [{ followUp, work, next: this.ports.due.next(partitionId, followUp.followup_id) ?? followUp.next_at! }] : [];
    });
  }

  /** Whether a follow-up waits for its next time. */
  pending(): boolean { return this.list().some(item => item.enabled && item.next_at); }

  /**
   * A delay becomes one instant when the request takes effect. The platform's due registry keeps that instant across restarts.
   */
  async save(input: AddFollowUpInput & { work_id: string; time_zone?: string }, control?: AgentActionReviewControl): Promise<AssistantFollowUp> {
    const { ports } = this, work = ports.work(String(input?.work_id ?? ""));
    if (work.reply_target || work.archived) throw assistantErrors.state("Cannot schedule an archived work or a thread reply", { key: "workbench.assistant.error.schedule-closed" });
    // Kept as written (decision 91). What the round is asked goes as one Send, so it keeps a Send's own length.
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const label = typeof input.label === "string" ? input.label.trim() : "";
    if (!text || !label) throw assistantErrors.invalid("Follow-up needs instructions and a label", { key: "workbench.assistant.error.schedule-fields" });
    if (ports.textLimit !== undefined && text.length > ports.textLimit) throw assistantErrors.invalid("Follow-up instructions exceed the text limit", { key: "workbench.assistant.error.schedule-limit", args: { limit: ports.textLimit } });
    const time_zone = input.time_zone || ports.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof time_zone !== "string" || !isTimeZone(time_zone)) throw assistantErrors.invalid("Follow-up has an unrecognized time zone", { key: "workbench.assistant.error.report-zone" });
    if (!work.session_id) throw assistantErrors.state("Scheduling requires a previous turn", { key: "workbench.assistant.error.schedule-first" });
    const held = await ports.holdWork?.(work);
    try {
      const assertCurrent = () => {
        control?.assertCurrent(); held?.assertCurrent();
        const current = ports.work(work.work_id);
        if (current.archived || current.session_id !== work.session_id) throw assistantErrors.state("Work changed before scheduling", { key: "workbench.assistant.error.schedule-changed" });
      };
      await control?.beforeEffect(); assertCurrent();
      const now = ports.now();
      const at = input.after_seconds === undefined ? new Date(input.at ?? "") : new Date(now.getTime() + input.after_seconds * 1_000);
      // DueRegistry.register accepts four-digit years. A longer delay can still be a valid JS Date, but cannot be reattached.
      if (Number.isNaN(at.getTime()) || at <= now || at.getUTCFullYear() > 9999) throw assistantErrors.invalid("Follow-up needs a future time with a four-digit UTC year", { key: "workbench.assistant.error.schedule-time" });
      // Only repeating rules keep time by the minute. Round up so the first occurrence is still ahead.
      const repeat = input.repeat ? timingOf(input.repeat, new Date(Math.ceil(at.getTime() / 60_000) * 60_000).toISOString(), time_zone) : null;
      if (repeat && recurrenceProblem(repeat.rule, repeat.start)) throw assistantErrors.invalid("Follow-up has an unusable repeat rule", { key: "workbench.assistant.error.schedule-repeat" });
      const followUp: AssistantFollowUp = { followup_id: randomUUID(), work_id: work.work_id, label, text, repeat, time_zone, enabled: true, created_at: now.toISOString() };
      const next = repeat ? nextOf(followUp, now.getTime()) : at.toISOString();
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
    else this.ports.due.register(partition, { entry_key: followUp.followup_id, due_at: followUp.next_at!, work: true });
  }

  #drop(followUp: AssistantFollowUp): void {
    const work = whenThere(() => this.ports.work(followUp.work_id));
    // A deleted work's entry finds no follow-up when it comes and goes then.
    if (work) this.ports.due.cancel(work.scope.project_id, followUp.followup_id);
  }

  /** `next_at`: only while that is still its next time, so one that has run since is not taken for the one just set. */
  async remove(followupId: string, next_at?: string): Promise<boolean> {
    const followUp = this.list().find(item => item.followup_id === followupId);
    if (next_at !== undefined && followUp?.next_at !== next_at) throw changedSince();
    if (followUp) this.#drop(followUp);
    return this.ports.records.remove(this.ports.actorId, followupId, this.ports.now().toISOString());
  }

  /** The removed one, while its conversation is still there. */
  removed(followupId: string): AssistantFollowUp | undefined { return this.ports.records.removed(this.ports.actorId, followupId); }

  /** The project a removed one belonged to. */
  removedIn(followupId: string): string | undefined {
    const followUp = this.removed(followupId), work = followUp && whenThere(() => this.ports.work(followUp.work_id));
    return work?.scope.project_id;
  }

  /** Takes a removal back: it comes at its time again, a repeating one at the next there is. One whose only time has passed stays removed. */
  restore(followupId: string): AssistantFollowUp {
    const { ports } = this, followUp = this.removed(followupId), work = followUp && whenThere(() => ports.work(followUp.work_id));
    if (!followUp || !work || work.archived) throw assistantErrors.not_found("No removed follow-up to put back", { key: "workbench.assistant.error.schedule-gone" });
    const now = ports.now().getTime(), next_at = !followUp.next_at || Date.parse(followUp.next_at) > now ? followUp.next_at : nextOf(followUp, now);
    if (followUp.enabled && !next_at) throw changedSince();
    const restored = { ...followUp, ...(next_at ? { next_at } : {}) };
    ports.records.save(ports.actorId, restored);
    if (restored.enabled) this.#keep(restored, work);
    return restored;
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
    this.ports.records.prune(this.ports.actorId, new Date(now - REMOVED_KEPT_MS).toISOString());
    for (const followUp of this.list().filter(item => item.enabled && item.next_at)) {
      // A work that is gone has nothing to keep; one that cannot be read is written and left for the next start (its entry, if any, stays).
      let work: W | null;
      try { work = whenThere(() => this.ports.work(followUp.work_id)); this.#unreadableWorks.worked(followUp.followup_id); }
      catch (error) { this.#unreadableWorks.failed(followUp.followup_id, error, { followup_id: followUp.followup_id }); continue; }
      if (!work) continue;
      if (now - Date.parse(followUp.next_at!) > RUN_MISSED_GRACE_MS && this.ports.due.missedAt(work.scope.project_id, followUp.followup_id, followUp.next_at!)) this.#miss(followUp, work, followUp.next_at!);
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
    const heldUp = this.#heldUp.get(followUp.followup_id);
    this.#heldUp.delete(followUp.followup_id);
    this.#tell(followUp, work, due, heldUp ? "held-up" : "missed");
    this.#settle(followUp, due, heldUp ? "skipped" : "missed", heldUp ?? assistantWords("workbench.assistant-followup.missed"));
  }

  #tell(followUp: AssistantFollowUp, work: W, due: string, end: "missed" | "held-up" | "failed"): void {
    const key = ({ missed: "workbench.assistant-notice.followup-missed", "held-up": "workbench.assistant-notice.followup-held-up", failed: "workbench.assistant-notice.followup-failed" } as const)[end];
    this.ports.tell(work, assistantWords(key, { label: followUp.label, at: dateArg(due, "datetime-with-seconds", { time_zone: followUp.time_zone }) }), `followup:${followUp.followup_id}:${due}:missed`);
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
   * A time came: one round starts (its request id is the due time, so it cannot start twice). While the work is busy, or its state cannot be
   * read, the registry keeps the time and tries again for as long as it gives a late one (`RUN_MISSED_GRACE_MS`); passed over after that, or
   * not to be started at all, the person is told. The standing request is read again across every await: deletion stops future work and its final write.
   */
  async #run(followUp: AssistantFollowUp, due: string): Promise<void> {
    const { ports } = this;
    if (!this.#isCurrent(followUp)) return;
    const waits = (why: keyof typeof HELD_UP): never => {
      const words = assistantWords(HELD_UP[why]);
      this.#heldUp.set(followUp.followup_id, words);
      throw assistantErrors.state("Follow-up waits for the conversation", { key: HELD_UP[why] });
    };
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
        const unreadable = assistantStateUnknown(state);
        // A round under way, an interrupted round the person has not checked, or a state that could not be read: a new round would bury what they owe.
        if (assistantRoundOpen(state)) waits("busy");
        if (state === "needs-check") waits("needs-check");
        if (unreadable) waits("unreadable");
        try { await ports.send(work, { label: followUp.label, text: followUp.text }, `fu-${followUp.followup_id}-${Date.parse(due)}`, current); }
        catch (error) {
          if (!current()) return;
          // A human Send may have won the race between the state read and the actual start.
          const code = errorCode(error);
          if (code === "assistant.busy") waits("busy");
          if (code === "assistant.needs_check") waits("needs-check");
          outcome = "failed"; detail = savedFailure(error);
        }
      }
      if (!current()) return;
      this.#heldUp.delete(followUp.followup_id);
      if (work && outcome === "failed") this.#tell(followUp, work, due, "failed");
      this.#settle(followUp, due, outcome, detail, !work || work.archived);
    } finally { held?.release(); }
  }

}

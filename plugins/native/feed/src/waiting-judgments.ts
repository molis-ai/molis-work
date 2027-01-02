import { randomUUID } from "node:crypto";
import { ActionError, platformErrorKind, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { FeedItemRecord, InboxEntryRecord } from "./projection.js";
import type { FeedSql } from "./store/sql.js";

/**
 * The judgments a message or an Inbox entry of Feed's still has coming (124-3a), written with the message itself, so one that was kept
 * and not judged yet is never lost: a pull judges what waits, a restart changes nothing, and what no model could judge stays until one can.
 */
export const FEED_JUDGMENTS_WAITING_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS feed_judgments_waiting (
      question TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      rule_id TEXT NOT NULL DEFAULT '',
      ticket TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      PRIMARY KEY (question, subject_id, rule_id)
    );
`;

/**
 * What came of asking: judged, nothing to ask about this one, no rule in use for its kind, not this caller's to ask, no model to ask yet,
 * or a rule edited while it answered, which is asked again.
 */
export type JudgmentAsked = "judged" | "skipped" | "nobody" | "refused" | "waiting" | "again";
/** `capture`: a message one capture rule judges; `home_*`: the home page's next step; `inbox`: Inbox's. */
type Question = "capture" | "home_item" | "inbox" | "home_entry";
const ITEM_QUESTIONS: readonly Question[] = ["capture", "home_item"];

/** `rule_id` names the capture rule, and is empty for the other questions. */
interface Waiting { readonly question: Question; readonly subject_id: string; readonly rule_id: string; readonly ticket: string | null }
interface EntryReference { readonly project_id: string; readonly owner_plugin_uuid: string; readonly entry_id: string }

export interface FeedJudgmentPorts {
  /** Judges one message by one capture rule. Absent where Feed runs without judgments. */
  readonly captureJudgment?: (event: { project_id: string; item_id: string; rule_id: string }, caller?: ActionCallContext) => Promise<JudgmentAsked | void>;
  readonly homeJudgment?: (subject: { kind: "feed_item" | "inbox_entry"; id: string; project_id: string }, caller?: ActionCallContext) => Promise<JudgmentAsked | void>;
  readonly inboxJudgment?: (entry: EntryReference, caller?: ActionCallContext) => Promise<JudgmentAsked | void>;
  /** One write of Feed's own, made after the wait. */
  readonly commitJudged?: (body: () => void, caller?: ActionCallContext) => Promise<void>;
}
export interface FeedJudgmentReads {
  item(itemId: string): FeedItemRecord;
  entry(entryId: string): InboxEntryRecord;
  /** The capture rules that judge this message now. */
  judgedRuleIds(item: FeedItemRecord): readonly string[];
}

/** Errors that say this question has lapsed (its rule or its subject changed meanwhile); a message already kept does not fail for them. */
const LAPSED_CODES: readonly string[] = ["actions.binding_changed", "actions.binding_missing", "actions.binding_invalid", "actions.judgment_incompatible", "actions.judgment_deleted",
  "actions.subject_changed", "actions.subject_unavailable", "actions.subject_incompatible"];
export const hasLapsed = (error: unknown) => error instanceof ActionError && LAPSED_CODES.includes(error.code);
const codeOf = (error: unknown) => error instanceof ActionError ? error.code : null;
/** Errors that may only mean this caller may not ask; whoever queued the question, or a later pull, still might. */
const CALLER_CODES: readonly string[] = ["actions.forbidden", "actions.judgment_incompatible", "actions.binding_invalid"];
export const callerMayNot = (error: unknown) => error instanceof ActionError && CALLER_CODES.includes(error.code);
const isCancelled = (error: unknown): boolean => error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "cancelled";
const orMissing = <T>(read: () => T): T | null => {
  try { return read(); }
  catch (error) { if (codeOf(error) === "feed.item_not_found" || codeOf(error) === "feed.entry_not_found") return null; throw error; }
};

export class WaitingJudgments {
  /** Tickets some call is judging now, so two calls never pay for the same one. */
  private readonly taken = new Set<string>();
  /** Tickets nobody has tried yet. The first call to try one decides whether it is asked at all; one kept after that is not another caller's to drop. */
  private readonly untried = new Set<string>();
  /** What the step running now has queued; a step is synchronous. */
  private queued: Set<string> | null = null;

  constructor(private readonly sql: FeedSql, private readonly ports: FeedJudgmentPorts, private readonly reads: FeedJudgmentReads) {}

  queueItem(item: FeedItemRecord): void {
    if (this.ports.captureJudgment) for (const rule_id of this.reads.judgedRuleIds(item)) this.add("capture", item.item_id, rule_id);
    if (this.ports.homeJudgment) this.add("home_item", item.item_id);
  }

  queueEntry({ entry_id }: EntryReference): void {
    if (this.ports.inboxJudgment) this.add("inbox", entry_id);
    if (this.ports.homeJudgment) this.add("home_entry", entry_id);
  }

  /** Judges everything that waits, messages before the entries they may have made. */
  async all(caller?: ActionCallContext, itemIds?: ReadonlySet<string>): Promise<void> {
    await this.inOrder([() => this.judge(this.waiting().filter(row => ITEM_QUESTIONS.includes(row.question) && (!itemIds || itemIds.has(row.subject_id))), caller),
      () => this.judge(this.waiting().filter(row => !ITEM_QUESTIONS.includes(row.question) && (!itemIds || this.isEntryOf(row.subject_id, itemIds))), caller)]);
  }

  async entries(entryIds: readonly string[], caller?: ActionCallContext): Promise<void> {
    await this.judge(this.waiting().filter(row => !ITEM_QUESTIONS.includes(row.question) && entryIds.includes(row.subject_id)), caller);
  }

  /**
   * Runs a step and judges what it queued and the messages in `also`, nothing another call left waiting: that one is not this caller's to
   * pay for. The step runs inside the write it is part of; the judging starts after that write, and finds nothing if it was undone.
   */
  own<T>(step: () => T, caller?: ActionCallContext, also: readonly FeedItemRecord[] = []): Promise<T> {
    const mine = new Set<string>(), earlier = new Set(this.waiting().map(row => row.ticket));
    this.queued = mine;
    let result: T;
    try { result = step(); } finally { this.queued = null; }
    return Promise.resolve().then(async () => {
      const waiting = this.waiting(), asked = also.flatMap(({ item_id }) => this.itemQuestions(item_id).map(({ question, rule_id }): Waiting =>
        waiting.find(row => row.question === question && row.subject_id === item_id && row.rule_id === rule_id) ?? { question, subject_id: item_id, rule_id, ticket: null }));
      const items = [...asked, ...waiting.filter(row => ITEM_QUESTIONS.includes(row.question) && mine.has(row.ticket!) && !asked.includes(row))];
      const judged = new Set(items.map(row => row.subject_id));
      let missing = false;
      await this.inOrder([
        async () => { missing = await this.judge(items, caller, also.length > 0); },
        () => this.judge(this.waiting().filter(row => !ITEM_QUESTIONS.includes(row.question) && !earlier.has(row.ticket)
          && (mine.has(row.ticket!) || this.isEntryOf(row.subject_id, judged))), caller),
      ]);
      if (missing && also.length) throw new ActionError("actions.model_required", "No model to judge these messages with", { text_key: "common.error.model-required" });
      return result;
    });
  }

  private itemQuestions(itemId: string): Pick<Waiting, "question" | "rule_id">[] {
    const item = orMissing(() => this.reads.item(itemId));
    return [...(item ? this.reads.judgedRuleIds(item) : []).map(rule_id => ({ question: "capture" as const, rule_id })), { question: "home_item", rule_id: "" }];
  }

  private isEntryOf(entryId: string, itemIds: ReadonlySet<string>): boolean {
    const entry = orMissing(() => this.reads.entry(entryId));
    return entry?.subject_type === "feed_item" && itemIds.has(entry.subject_id);
  }

  private add(question: Question, subjectId: string, ruleId = ""): void {
    const ticket = randomUUID();
    this.sql.run(`INSERT INTO feed_judgments_waiting (question, subject_id, rule_id, ticket, queued_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(question, subject_id, rule_id) DO UPDATE SET ticket = excluded.ticket, queued_at = excluded.queued_at`, question, subjectId, ruleId, ticket, new Date().toISOString());
    this.untried.add(ticket);
    this.queued?.add(ticket);
  }

  private waiting(): (Waiting & { ticket: string })[] {
    return this.sql.all<Waiting & { ticket: string }>("SELECT question, subject_id, rule_id, ticket FROM feed_judgments_waiting ORDER BY queued_at, rowid");
  }

  private async inOrder(steps: readonly (() => Promise<unknown>)[]): Promise<void> {
    let failed: { error: unknown } | undefined;
    for (const step of steps) {
      try { await step(); } catch (error) { if (isCancelled(error)) throw error; failed ??= { error }; }
    }
    if (failed) throw failed.error;
  }

  /**
   * One question at a time. One that was answered, has nothing to ask or failed is taken off; one with no model to ask or whose rule was
   * edited while it answered stays, and so does everything not reached when the call was cancelled. One kept from an earlier try stays
   * too when this caller may not ask it. The first failure is thrown once the rest had their turn. Returns whether a capture rule had no
   * model to ask.
   */
  private async judge(rows: readonly Waiting[], caller: ActionCallContext | undefined, strict = false): Promise<boolean> {
    let failed: { error: unknown } | undefined, done: string[] = [], missing = false;
    const settled = new Map<string, JudgmentAsked>(), first = new Set(rows.filter(row => row.ticket === null || this.untried.delete(row.ticket)));
    const settle = async () => {
      const tickets = done;
      done = [];
      if (!tickets.length) return;
      const remove = () => { for (const ticket of tickets) this.sql.run("DELETE FROM feed_judgments_waiting WHERE ticket = ?", ticket); };
      await (this.ports.commitJudged ? this.ports.commitJudged(remove, caller) : this.sql.transaction(remove));
    };
    for (const row of rows) {
      if (row.ticket !== null && this.taken.has(row.ticket)) continue;
      if (row.ticket !== null) this.taken.add(row.ticket);
      try {
        // No model, no rule in use or no leave to ask holds for the next one of its kind too: a pull of many messages looks once.
        const kind = `${row.question}:${row.rule_id}`;
        let asked = settled.get(kind);
        if (!asked) {
          try { asked = await this.ask(row, caller, strict); }
          catch (error) {
            if (isCancelled(error)) throw error;
            if (callerMayNot(error) && !first.has(row)) asked = "refused";
            else { failed ??= { error }; asked = "judged"; }
          }
          if (asked === "waiting" || asked === "nobody" || asked === "refused") settled.set(kind, asked);
        }
        if (asked === "waiting") { missing ||= row.question === "capture"; continue; }
        if (asked === "again" || asked === "refused" && !first.has(row)) continue;
        if (row.ticket !== null) done.push(row.ticket);
        if (asked === "judged") await settle();
      } finally { if (row.ticket !== null) this.taken.delete(row.ticket); }
    }
    await settle();
    if (failed) throw failed.error;
    return missing;
  }

  private async ask({ question, subject_id, rule_id }: Waiting, caller: ActionCallContext | undefined, strict: boolean): Promise<JudgmentAsked> {
    try {
      if (question === "capture" || question === "home_item") {
        const item = orMissing(() => this.reads.item(subject_id));
        if (!item) return "skipped";
        if (question === "home_item") return await this.ports.homeJudgment?.({ kind: "feed_item", id: item.item_id, project_id: item.project_id }, caller) ?? "judged";
        if (!this.ports.captureJudgment || !this.reads.judgedRuleIds(item).includes(rule_id)) return "skipped";
        return await this.ports.captureJudgment({ project_id: item.project_id, item_id: item.item_id, rule_id }, caller) ?? "judged";
      }
      const entry = orMissing(() => this.reads.entry(subject_id));
      if (!entry || entry.status !== "open" && entry.status !== "in_progress") return "skipped";
      return (question === "inbox" ? await this.ports.inboxJudgment?.(entry, caller)
        : await this.ports.homeJudgment?.({ kind: "inbox_entry", id: attentionEntryKey(entry), project_id: entry.project_id }, caller)) ?? "judged";
    } catch (error) {
      if (codeOf(error) === "actions.model_required") return "waiting";
      // The person who asked for these messages is told; a pull goes on.
      if (strict && question === "capture") throw error;
      if (codeOf(error) === "actions.provider_changed") return "again";
      if (codeOf(error) !== "actions.forbidden" && callerMayNot(error)) return "refused";
      if (hasLapsed(error)) return "skipped";
      throw error;
    }
  }
}

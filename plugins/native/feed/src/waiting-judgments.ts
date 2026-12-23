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
      ticket TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      PRIMARY KEY (question, subject_id)
    );
`;

/** What came of asking: judged, nothing to ask about this one, nobody here who judges its kind, or no model to ask yet. */
export type JudgmentAsked = "judged" | "skipped" | "nobody" | "waiting";
/** `capture`: a message its capture rules judge; `home_*`: the home page's next step; `inbox`: Inbox's. */
type Question = "capture" | "home_item" | "inbox" | "home_entry";
const ITEM_QUESTIONS: readonly Question[] = ["capture", "home_item"];

interface Waiting { readonly question: Question; readonly subject_id: string; readonly ticket: string | null }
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
  "actions.provider_changed", "actions.subject_changed", "actions.subject_unavailable", "actions.subject_incompatible"];
export const hasLapsed = (error: unknown) => error instanceof ActionError && LAPSED_CODES.includes(error.code);
const codeOf = (error: unknown) => error instanceof ActionError ? error.code : null;
const isCancelled = (error: unknown): boolean => error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "cancelled";
const orMissing = <T>(read: () => T): T | null => {
  try { return read(); }
  catch (error) { if (codeOf(error) === "feed.item_not_found" || codeOf(error) === "feed.entry_not_found") return null; throw error; }
};

export class WaitingJudgments {
  /** Tickets some call is judging now, so two calls never pay for the same one. */
  private readonly taken = new Set<string>();
  /** What the step running now has queued; a step is synchronous. */
  private queued: Set<string> | null = null;

  constructor(private readonly sql: FeedSql, private readonly ports: FeedJudgmentPorts, private readonly reads: FeedJudgmentReads) {}

  queueItem(item: FeedItemRecord): void {
    if (this.ports.captureJudgment && this.reads.judgedRuleIds(item).length) this.add("capture", item.item_id);
    if (this.ports.homeJudgment) this.add("home_item", item.item_id);
  }

  queueEntry({ entry_id }: EntryReference): void {
    if (this.ports.inboxJudgment) this.add("inbox", entry_id);
    if (this.ports.homeJudgment) this.add("home_entry", entry_id);
  }

  /** Judges everything that waits, messages before the entries they may have made. */
  async all(caller?: ActionCallContext): Promise<void> {
    await this.inOrder([() => this.judge(this.waiting().filter(row => ITEM_QUESTIONS.includes(row.question)), caller),
      () => this.judge(this.waiting().filter(row => !ITEM_QUESTIONS.includes(row.question)), caller)]);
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
      const waiting = this.waiting(), asked = also.flatMap(item => ITEM_QUESTIONS.map((question): Waiting =>
        waiting.find(row => row.question === question && row.subject_id === item.item_id) ?? { question, subject_id: item.item_id, ticket: null }));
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

  private isEntryOf(entryId: string, itemIds: ReadonlySet<string>): boolean {
    const entry = orMissing(() => this.reads.entry(entryId));
    return entry?.subject_type === "feed_item" && itemIds.has(entry.subject_id);
  }

  private add(question: Question, subjectId: string): void {
    const ticket = randomUUID();
    this.sql.run(`INSERT INTO feed_judgments_waiting (question, subject_id, ticket, queued_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(question, subject_id) DO UPDATE SET ticket = excluded.ticket, queued_at = excluded.queued_at`, question, subjectId, ticket, new Date().toISOString());
    this.queued?.add(ticket);
  }

  private waiting(): (Waiting & { ticket: string })[] {
    return this.sql.all<Waiting & { ticket: string }>("SELECT question, subject_id, ticket FROM feed_judgments_waiting ORDER BY queued_at, rowid");
  }

  private async inOrder(steps: readonly (() => Promise<unknown>)[]): Promise<void> {
    let failed: { error: unknown } | undefined;
    for (const step of steps) {
      try { await step(); } catch (error) { if (isCancelled(error)) throw error; failed ??= { error }; }
    }
    if (failed) throw failed.error;
  }

  /**
   * One question at a time. One that was answered, has nothing to ask or failed is taken off; one with no model to ask stays, and so does
   * everything not reached when the call was cancelled. The first failure is thrown once the rest had their turn. Returns whether a
   * capture rule had no model to ask.
   */
  private async judge(rows: readonly Waiting[], caller: ActionCallContext | undefined, strict = false): Promise<boolean> {
    let failed: { error: unknown } | undefined, done: string[] = [];
    const unanswered = new Set<Question>(), nobody = new Set<Question>();
    const settle = async () => {
      const tickets = done;
      done = [];
      if (!tickets.length) return;
      const remove = () => { for (const ticket of tickets) this.sql.run("DELETE FROM feed_judgments_waiting WHERE ticket = ?", ticket); };
      await (this.ports.commitJudged ? this.ports.commitJudged(remove, caller) : this.sql.transaction(remove));
    };
    for (const row of rows) {
      // With no model for one of a kind there is none for the next.
      if (unanswered.has(row.question) || row.ticket !== null && this.taken.has(row.ticket)) continue;
      if (row.ticket !== null) this.taken.add(row.ticket);
      try {
        let asked: JudgmentAsked = "judged";
        // Nobody judges one of a kind for this caller, so nobody the next: a pull of many messages looks once.
        try { asked = nobody.has(row.question) ? "nobody" : await this.ask(row, caller, strict); }
        catch (error) { if (isCancelled(error)) throw error; failed ??= { error }; }
        if (asked === "waiting") { unanswered.add(row.question); continue; }
        if (asked === "nobody") nobody.add(row.question);
        if (row.ticket !== null) done.push(row.ticket);
        if (asked === "judged") await settle();
      } finally { if (row.ticket !== null) this.taken.delete(row.ticket); }
    }
    await settle();
    if (failed) throw failed.error;
    return unanswered.has("capture");
  }

  private async ask({ question, subject_id }: Waiting, caller: ActionCallContext | undefined, strict: boolean): Promise<JudgmentAsked> {
    try {
      if (question === "capture" || question === "home_item") {
        const item = orMissing(() => this.reads.item(subject_id));
        if (!item) return "skipped";
        if (question === "home_item") return await this.ports.homeJudgment?.({ kind: "feed_item", id: item.item_id, project_id: item.project_id }, caller) ?? "judged";
        return await this.capture(item, caller, strict);
      }
      const entry = orMissing(() => this.reads.entry(subject_id));
      if (!entry || entry.status !== "open" && entry.status !== "in_progress") return "skipped";
      return (question === "inbox" ? await this.ports.inboxJudgment?.(entry, caller)
        : await this.ports.homeJudgment?.({ kind: "inbox_entry", id: attentionEntryKey(entry), project_id: entry.project_id }, caller)) ?? "judged";
    } catch (error) {
      if (codeOf(error) === "actions.model_required") return "waiting";
      throw error;
    }
  }

  private async capture(item: FeedItemRecord, caller: ActionCallContext | undefined, strict: boolean): Promise<JudgmentAsked> {
    let asked: JudgmentAsked = "skipped", failed: { error: unknown } | undefined;
    for (const rule_id of this.ports.captureJudgment ? this.reads.judgedRuleIds(item) : []) {
      try {
        const one = await this.ports.captureJudgment!({ project_id: item.project_id, item_id: item.item_id, rule_id }, caller) ?? "judged";
        if (one === "waiting") return "waiting";
        if (one === "judged") asked = "judged";
      } catch (error) {
        if (isCancelled(error) || codeOf(error) === "actions.model_required") throw error;
        if (strict || !hasLapsed(error)) failed ??= { error };
      }
    }
    if (failed) throw failed.error;
    return asked;
  }
}

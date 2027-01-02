import { randomUUID } from "node:crypto";
import type { AssistantProactive, LookOutcome, ProactiveHold } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { localDate } from "@molis-ai/molis-work-plugin-sdk";
import { homeTransaction, type openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

/** Decision 141 ①: a project is looked over when it is first opened in a day, and once more when this much later something changed. */
const LOOKS_A_DAY = 2, AGAIN_AFTER_MS = 4 * 3_600_000;
/** How long one waits to be answered. What was worth saying then says less each day, and the next look may say it again. */
const STANDS_MS = 3 * 86_400_000;

/** One time the Assistant looked a project over by itself. `day`: the person's own, when it began; what it used and said counts there. */
export interface ProactiveLook { readonly look_id: string; readonly project_id: string; readonly day: string; readonly nth: number; readonly started_at: string; readonly ended_at: string | null; readonly work_id: string | null; readonly outcome: LookOutcome | null }
export type SuggestionAnswer = "started" | "declined" | "withdrawn";
export interface StoredSuggestion<Body = unknown> {
  readonly suggestion_id: string; readonly project_id: string; readonly look_id: string; readonly said_at: string;
  /** When it spoke up above the composer: once, whichever window did. */
  readonly spoken_at: string | null;
  readonly answer: SuggestionAnswer | null; readonly answered_at: string | null; readonly body: Body;
}
/** What the looks of one day used. `tokens`: read at full price and written; none when a round did not say. */
export interface ProactiveUse { readonly tokens: number | null; readonly looks: number; readonly projects: number }

/** What the gate is asked with, besides what it keeps itself. */
export interface ProactiveAsk {
  readonly project_id: string;
  readonly preference: AssistantProactive;
  /** Whether a Skill that may be used proactively is on. */
  readonly skills: boolean;
  /** Until when the person holds back everything that runs by itself in the project (`automatic.hold`). */
  readonly held_until: string | null;
  /** Whether something in the project changed since then, leaving out what a look did itself. Null: the records cannot tell. */
  changedSince(at: string): Promise<boolean | null>;
}
export type ProactiveAnswer = { readonly look: ProactiveLook; readonly previous: string | null } | { readonly hold: ProactiveHold };

const COLUMNS = "look_id, project_id, day, nth, started_at, ended_at, work_id, outcome";
// Only the round that opened the look belongs here. The conversation can later have ordinary rounds.
const LOOK_USAGE = "assistant_looks l LEFT JOIN assistant_usage u ON u.run_id=l.run_id AND u.actor_id=l.actor_id AND u.work_id=l.work_id";
const LOOK_TOKENS = "CASE WHEN u.input_source IN ('reported','estimated') AND u.output_source IN ('reported','estimated') THEN u.fresh + u.output END";
const SAID = "suggestion_id, project_id, look_id, said_at, spoken_at, answer, answered_at, body";
const stored = <Body>(row: Readonly<Record<string, unknown>>): StoredSuggestion<Body> => ({ ...row, body: JSON.parse(String(row.body)) as Body }) as unknown as StoredSuggestion<Body>;
const pauseKey = "proactive/paused-until", leftOutKey = (project: string) => `proactive/left-out/${project}`;
/** Which card of the project's own suggestions has spoken up. */
export const offerSaidKey = (project: string): string => `proactive/offer-said/${project}`;
type Settings = { get(actor: string, key: string): string | null; set(actor: string, key: string, value: string): void };

/** A deleted project takes along when it was looked over, what was said there and the person's choice about it. */
export function forgetProactiveProject(db: DatabaseSync, project: string): void {
  for (const table of ["assistant_suggestions", "assistant_looks"] as const) db.prepare(`DELETE FROM ${table} WHERE project_id=?`).run(project);
  db.prepare("DELETE FROM assistant_settings WHERE key IN (?,?)").run(leftOutKey(project), offerSaidKey(project));
}

/**
 * The one gate for work the Assistant begins with nobody asking (decision 141; 117-7 goes through it too): whether it may look now, and what
 * it may still say today. What the person asked for goes on once what it waits for is here, and is none of this (decision 153). Asked again inside the write that begins a look, so two windows or two projects at once never begin one too many.
 */
export class ProactiveGate {
  constructor(private readonly db: DatabaseSync, private readonly settings: Settings, private readonly actorId: string, private readonly now: () => Date, private readonly zone: () => string) {}

  private today(): string { return localDate(this.now(), this.zone()); }

  /** Holds everything back until then; an instant that has passed holds nothing. */
  pause(until: string | null): void { this.settings.set(this.actorId, pauseKey, until ?? ""); }
  pausedUntil(): string | null { const until = this.settings.get(this.actorId, pauseKey); return until && until > this.now().toISOString() ? until : null; }
  /** Whether the person said this project is not to be looked over. */
  leaveOut(project: string, out: boolean): void { this.settings.set(this.actorId, leftOutKey(project), out ? "1" : ""); }
  leftOut(project: string): boolean { return this.settings.get(this.actorId, leftOutKey(project)) === "1"; }

  private looksOf(project: string, day: string): ProactiveLook[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM assistant_looks WHERE actor_id=? AND project_id=? AND day=? ORDER BY nth`).all(this.actorId, project, day) as unknown as ProactiveLook[];
  }
  /** The last time each project was looked over, the latest first. */
  latest(): ProactiveLook[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM assistant_looks a WHERE actor_id=? AND started_at=(SELECT MAX(started_at) FROM assistant_looks b WHERE b.actor_id=a.actor_id AND b.project_id=a.project_id) ORDER BY started_at DESC`)
      .all(this.actorId) as unknown as ProactiveLook[];
  }
  /** Only a look that reached a round counts. The one just reserved has no work yet. */
  lastRun(project: string): string | null {
    return this.db.prepare("SELECT MAX(started_at) AS at FROM assistant_looks WHERE actor_id=? AND project_id=? AND work_id IS NOT NULL").get(this.actorId, project)!.at as string | null;
  }
  said(day = this.today()): number {
    return Number(this.db.prepare("SELECT COUNT(*) AS n FROM assistant_suggestions WHERE actor_id=? AND day=?").get(this.actorId, day)!.n);
  }
  /** Only a day of completed reports can be described as having nothing to say. */
  progress(): "running" | LookOutcome | null {
    const rows = this.db.prepare("SELECT outcome FROM assistant_looks WHERE actor_id=? AND day=?").all(this.actorId, this.today());
    const states = new Set(rows.map(row => row.outcome ?? "running"));
    return (["running", "failed", "unknown", "stopped", "done"] as const).find(state => states.has(state)) ?? null;
  }
  /** Rounds that ended are settled into the usage table first by whoever asks (`UsageStats`). */
  used(day = this.today()): ProactiveUse {
    const row = this.db.prepare(`SELECT COUNT(*) AS looks, COUNT(DISTINCT l.project_id) AS projects, COALESCE(SUM(${LOOK_TOKENS}), 0) AS tokens,
      COUNT(*) FILTER (WHERE l.ended_at IS NOT NULL AND l.work_id IS NOT NULL AND (${LOOK_TOKENS}) IS NULL) AS untold
      FROM ${LOOK_USAGE} WHERE l.actor_id=? AND l.day=?`).get(this.actorId, day)!;
    return { looks: Number(row.looks), projects: Number(row.projects), tokens: Number(row.untold) ? null : Number(row.tokens) };
  }
  /** What one of the latest looks used on average; none before any said. */
  perLook(): number | null {
    const { tokens } = this.db.prepare(`SELECT AVG(used) AS tokens FROM (SELECT ${LOOK_TOKENS} AS used FROM ${LOOK_USAGE}
      WHERE l.actor_id=? AND l.ended_at IS NOT NULL ORDER BY l.started_at DESC LIMIT 10)`).get(this.actorId)!;
    return tokens === null ? null : Math.round(Number(tokens));
  }
  /** Whether the limit on use the person set stops it for today. */
  spent({ daily_tokens }: AssistantProactive): "used_enough" | "use_unknown" | null {
    if (daily_tokens === null) return null;
    const { tokens } = this.used();
    return tokens === null ? "use_unknown" : tokens >= daily_tokens ? "used_enough" : null;
  }

  /** What holds it back by what stands in the records, in the order a person would ask. `again`: it looked already and may only for a change. */
  private standing({ project_id, preference, skills, held_until }: ProactiveAsk): { hold: ProactiveHold } | { again?: ProactiveLook; nth: number } {
    const now = this.now();
    if (!preference.enabled) return { hold: "off" };
    if (!skills) return { hold: "no_skill" };
    if (this.pausedUntil()) return { hold: "paused" };
    if (held_until !== null && Date.parse(held_until) > now.getTime()) return { hold: "held" };
    if (this.leftOut(project_id)) return { hold: "left_out" };
    if (this.db.prepare("SELECT 1 FROM assistant_looks WHERE actor_id=? AND ended_at IS NULL LIMIT 1").get(this.actorId)) return { hold: "looking" };
    const looks = this.looksOf(project_id, this.today()), last = looks.at(-1);
    if (looks.length >= LOOKS_A_DAY) return { hold: "looked" };
    if (last && now.getTime() - Date.parse(last.started_at) < AGAIN_AFTER_MS) return { hold: "looked" };
    if (this.said() >= preference.daily_suggestions) return { hold: "said_enough" };
    const spent = this.spent(preference);
    if (spent) return { hold: spent };
    return { ...(last ? { again: last } : {}), nth: looks.length + 1 };
  }

  /** Begins a look, or says why not. */
  async begin(ask: ProactiveAsk): Promise<ProactiveAnswer> {
    const first = this.standing(ask);
    if ("hold" in first) return first;
    if (first.again && await ask.changedSince(first.again.started_at) !== true) return { hold: "unchanged" };
    return homeTransaction(this.db, () => {
      const now = this.standing(ask);
      if ("hold" in now) return now;
      // Another window began the first one meanwhile: this was asked about that one, not about a change since.
      if (now.nth !== first.nth) return { hold: "looked" as const };
      const previous = this.lastRun(ask.project_id);
      const look: ProactiveLook = { outcome: null, look_id: randomUUID(), project_id: ask.project_id, day: this.today(), nth: now.nth, started_at: this.now().toISOString(), ended_at: null, work_id: null };
      this.db.prepare("INSERT INTO assistant_looks(look_id,actor_id,project_id,day,nth,started_at) VALUES (?,?,?,?,?,?)").run(look.look_id, this.actorId, look.project_id, look.day, look.nth, look.started_at);
      return { look, previous };
    });
  }
  /** Keep the original round even after the person takes over the conversation. */
  runsIn(lookId: string, workId: string, runId: string | null): void {
    this.db.prepare("UPDATE assistant_looks SET work_id=?, run_id=? WHERE actor_id=? AND look_id=?").run(workId, runId, this.actorId, lookId);
  }
  /** Those begun and not over yet. */
  underWay(): ProactiveLook[] { return this.db.prepare(`SELECT ${COLUMNS} FROM assistant_looks WHERE actor_id=? AND ended_at IS NULL`).all(this.actorId) as unknown as ProactiveLook[]; }
  end(lookId: string, outcome: LookOutcome): void {
    this.db.prepare(`UPDATE assistant_looks SET ended_at=?, outcome=CASE WHEN ?='done' AND NOT handed_in THEN 'unknown' ELSE ? END
      WHERE actor_id=? AND look_id=? AND ended_at IS NULL`).run(this.now().toISOString(), outcome, outcome, this.actorId, lookId);
  }
  /** A look that never reached the model did not take place. */
  drop(lookId: string): void { this.db.prepare("DELETE FROM assistant_looks WHERE actor_id=? AND look_id=? AND work_id IS NULL").run(this.actorId, lookId); }
  /** The looks under way are over, of one project or of all: the person said so, or an earlier Host left them open. They are not made up for. */
  endOpen(project: string | null = null, outcome: "unknown" | "stopped" = "unknown"): void {
    this.db.prepare("UPDATE assistant_looks SET ended_at=?, outcome=? WHERE actor_id=? AND ended_at IS NULL AND (? IS NULL OR project_id=?)").run(this.now().toISOString(), outcome, this.actorId, project, project);
  }

  /** Keeps what a look hands in, as many as the day still has room for. Nothing from a look that is over, or once the person switched it off. */
  keep<Body>(lookId: string, bodies: readonly Body[], preference: AssistantProactive): StoredSuggestion<Body>[] {
    return homeTransaction(this.db, () => {
      const look = this.db.prepare(`SELECT ${COLUMNS} FROM assistant_looks WHERE actor_id=? AND look_id=? AND ended_at IS NULL`).get(this.actorId, lookId) as unknown as ProactiveLook | undefined;
      if (!look || !preference.enabled || this.pausedUntil() || this.leftOut(look.project_id)) return [];
      this.db.prepare("UPDATE assistant_looks SET handed_in=1 WHERE actor_id=? AND look_id=?").run(this.actorId, lookId);
      const said_at = this.now().toISOString(), room = Math.max(0, preference.daily_suggestions - this.said(look.day));
      return bodies.slice(0, room).map(body => {
        const suggestion_id = randomUUID();
        this.db.prepare("INSERT INTO assistant_suggestions(suggestion_id,actor_id,project_id,look_id,day,said_at,body) VALUES (?,?,?,?,?,?,?)")
          .run(suggestion_id, this.actorId, look.project_id, look.look_id, look.day, said_at, JSON.stringify(body));
        return { suggestion_id, project_id: look.project_id, look_id: look.look_id, said_at, spoken_at: null, answer: null, answered_at: null, body };
      });
    });
  }
  private standsSince(): string { return new Date(this.now().getTime() - STANDS_MS).toISOString(); }
  /** Nobody answered it in its time: it is gone from the list, and may be said again. */
  lapsed({ answer, said_at }: Pick<StoredSuggestion, "answer" | "said_at">): boolean { return answer === null && said_at <= this.standsSince(); }
  /** What was said in a project, the oldest first; `open`: only what still stands there for the person to answer. */
  suggestions<Body>(project: string, open = true): StoredSuggestion<Body>[] {
    return this.db.prepare(`SELECT ${SAID} FROM assistant_suggestions WHERE actor_id=? AND project_id=? AND (? OR answer IS NULL AND said_at > ?) ORDER BY said_at, rowid`)
      .all(this.actorId, project, open ? 0 : 1, this.standsSince()).map(row => stored<Body>(row));
  }
  /** One of them, answered or not; none when it was not said in this project. */
  suggestion<Body>(project: string, id: string): StoredSuggestion<Body> | undefined {
    const row = this.db.prepare(`SELECT ${SAID} FROM assistant_suggestions WHERE actor_id=? AND project_id=? AND suggestion_id=?`).get(this.actorId, project, id);
    return row && stored<Body>(row);
  }
  /** Whether this one may speak up now: the first to ask, and only while the person has not answered it. */
  speak(id: string): boolean {
    if (this.pausedUntil()) return false;
    return Number(this.db.prepare("UPDATE assistant_suggestions SET spoken_at=? WHERE actor_id=? AND suggestion_id=? AND spoken_at IS NULL AND answer IS NULL AND said_at>?")
      .run(this.now().toISOString(), this.actorId, id, this.standsSince()).changes) > 0;
  }
  /** False when it was answered before. */
  answer(id: string, answer: SuggestionAnswer): boolean {
    return Number(this.db.prepare("UPDATE assistant_suggestions SET answer=?, answered_at=? WHERE actor_id=? AND suggestion_id=? AND answer IS NULL").run(answer, this.now().toISOString(), this.actorId, id).changes) > 0;
  }
  /** Takes back an answer the person gave, as their undo. */
  reopen(id: string): boolean {
    return Number(this.db.prepare("UPDATE assistant_suggestions SET answer=NULL, answered_at=NULL WHERE actor_id=? AND suggestion_id=? AND answer='declined'").run(this.actorId, id).changes) > 0;
  }
}

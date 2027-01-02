import { randomUUID } from "node:crypto";
import type { AssistantProactive, LookOutcome, ProactiveHold, ProactiveQuiet } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { addLocalDays, localDate } from "@molis-ai/molis-work-plugin-sdk";
import { GLANCE_USE } from "./assistant-usage-ledger.js";
import { homeTransaction, type openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

/**
 * Decision 161 ①: a project is looked over when it is first opened in a day. After that it is looked at again once what changed there has rested this long,
 * or has gone on for so long, and never sooner than an hour after the look before.
 */
const SETTLED_MS = 10 * 60_000, SETTLES_AT_MOST_MS = 30 * 60_000, AGAIN_AFTER_MS = 3_600_000;
/** Another project is being looked over: the page asks again this much later. */
const LOOKING_MS = 2 * 60_000;
/** What changed could not be read or judged just now: the page asks again this much later, for so long, and a model that took it up without an answer is asked so often about the same. */
const UNREAD_MS = 10 * 60_000, UNREAD_AT_MOST_MS = 3_600_000, ASKED_AT_MOST = 2;
/** How long one waits to be answered. What was worth saying then says less each day, and the next look may say it again. */
const STANDS_DAYS = 3, DAY_MS = 86_400_000, STANDS_MS = STANDS_DAYS * DAY_MS;

/** One time the Assistant looked a project over by itself. `day`: the person's own, when it began; what it used and said counts there. */
export interface ProactiveLook { readonly look_id: string; readonly project_id: string; readonly day: string; readonly nth: number; readonly started_at: string; readonly ended_at: string | null; readonly work_id: string | null; readonly outcome: LookOutcome | null; /** Why it had nothing to say, as it handed in. */ readonly quiet: ProactiveQuiet | null }
/** `later`: put off by the person. On the day it is back it stands again as one nobody answered (`put_off`). */
export type SuggestionAnswer = "started" | "declined" | "withdrawn" | "later";
export interface StoredSuggestion<Body = unknown> {
  readonly suggestion_id: string; readonly project_id: string; readonly look_id: string; readonly said_at: string;
  /** When it spoke up above the composer: once, whichever window did. */
  readonly spoken_at: string | null;
  /** When it first stood before the person in the open list. One never seen was not turned down. */
  readonly seen_at: string | null;
  readonly answer: SuggestionAnswer | null; readonly answered_at: string | null; readonly body: Body;
  /** The day the person put it off to, once that has come: it stands from then on. */
  readonly put_off?: string;
}
/** What the Assistant wrote ahead for one that stands (decision 163). It holds words of the project's, so it is kept apart and goes for good with what it was written for. */
export interface StoredDraft<Body = unknown> { readonly suggestion_id: string; readonly written_at: string; readonly body: Body }
/** What changed in a project since a time, as the host tells it: what it was is the host's and the look's business, when it was is the gate's. */
export interface SettlingChanges { readonly first_at: string; readonly last_at: string }
/** One short judgment of whether what changed is worth a look. `run_id`: under which its use is kept; none where the model was not reached. */
export interface ProactiveGlance { readonly answer: "worth" | "not_worth" | "cannot_tell"; readonly run_id: string | null }
/** What the looks of one day used. `tokens`: read at full price and written; none when a round did not say. */
export interface ProactiveUse { readonly tokens: number | null; readonly looks: number; readonly projects: number }

/** What the gate is asked with, besides what it keeps itself. What the person may change meanwhile (`preference`, `held_until`) is read from it again each time it is asked. */
export interface ProactiveAsk<Changes extends SettlingChanges = SettlingChanges> {
  readonly project_id: string;
  /** The person opened the project or came back to it. Otherwise it stands open and something changed. */
  readonly opened: boolean;
  /** How far back the person lets it look at most. */
  readonly from: string;
  readonly preference: AssistantProactive;
  /** Whether a Skill that may be used proactively is on. */
  readonly skills: boolean;
  /** Until when the person holds back everything that runs by itself in the project (`automatic.hold`). */
  readonly held_until: string | null;
  /** What changed in the project since then, leaving out what the Assistant did itself. Null: nothing, or the records cannot tell. */
  changes(since: string): Promise<Changes | null>;
  /** Whether that is worth a look, by one short judgment; null where none can be had, and it is looked at then. `unread`: it could not be read or judged just now. `asked`: the model has it, under that run. */
  glance(changes: Changes, asked: (run_id: string) => void): Promise<ProactiveGlance | "unread" | null>;
}
export type ProactiveAnswer<Changes = SettlingChanges> = { readonly look: ProactiveLook; readonly previous: string | null; /** What set it off, where a change did. */ readonly changes?: Changes } | { readonly hold: ProactiveHold; /** It may look then, if nothing changes until then. */ readonly again_at?: string };

const COLUMNS = "look_id, project_id, day, nth, started_at, ended_at, work_id, outcome, quiet";
// Only the round that opened the look belongs here. The conversation can later have ordinary rounds.
const LOOK_USAGE = "assistant_looks l LEFT JOIN assistant_usage u ON u.run_id=l.run_id AND u.actor_id=l.actor_id AND u.work_id=l.work_id";
const LOOK_TOKENS = "CASE WHEN u.input_source IN ('reported','estimated') AND u.output_source IN ('reported','estimated') THEN u.fresh + u.output END";
const SAID = "suggestion_id, project_id, look_id, said_at, spoken_at, seen_at, answer, answered_at, back_on, body";
/** One put off is, from its day on, as if nobody had answered it. */
const stored = <Body>({ back_on, ...row }: Readonly<Record<string, unknown>>, today: string): StoredSuggestion<Body> =>
  ({ ...row, ...(row.answer === "later" && String(back_on) <= today ? { answer: null, put_off: String(back_on) } : {}), body: JSON.parse(String(row.body)) as Body }) as unknown as StoredSuggestion<Body>;
/** Nobody answered it, or it was put off and its day has come; one parameter: today. */
const UNANSWERED = "(answer IS NULL OR answer='later' AND back_on <= ?)";
/** A look came to its hand-in, also an empty one, or the person stopped it: neither is made up for. */
const SETTLED = "(handed_in=1 OR COALESCE(outcome='stopped', 0))";
const pauseKey = "proactive/paused-until", leftOutKey = (project: string) => `proactive/left-out/${project}`;
/** Which card of the project's own suggestions has spoken up. */
export const offerSaidKey = (project: string): string => `proactive/offer-said/${project}`;
type Settings = { get(actor: string, key: string): string | null; set(actor: string, key: string, value: string): void };
/** Whether the person said that the Assistant is not to look at this project by itself, from there or from anywhere else. */
export const isLeftOut = (settings: Pick<Settings, "get">, actor: string, project: string): boolean => settings.get(actor, leftOutKey(project)) === "1";

/** A deleted project takes along when it was looked over, what was said there and the person's choice about it. */
export function forgetProactiveProject(db: DatabaseSync, project: string): void {
  for (const table of ["assistant_suggestions", "assistant_drafts", "assistant_looks", "assistant_glances"] as const) db.prepare(`DELETE FROM ${table} WHERE project_id=?`).run(project);
  db.prepare("DELETE FROM assistant_settings WHERE key IN (?,?)").run(leftOutKey(project), offerSaidKey(project));
}

/**
 * The one gate for work the Assistant begins with nobody asking (decisions 141 and 161): whether it may look now, and what
 * it may still say today. What the person asked for goes on once what it waits for is here, and is none of this (decision 153). Asked again inside the write that begins a look, so two windows or two projects at once never begin one too many.
 */
export class ProactiveGate {
  constructor(private readonly db: DatabaseSync, private readonly settings: Settings, private readonly actorId: string, private readonly now: () => Date, private readonly zone: () => string) {}

  private today(): string { return localDate(this.now(), this.zone()); }
  /** The person's day so many days from now. */
  private day(from_now: number): string { return addLocalDays(this.today(), from_now); }

  /** Holds everything back until then; an instant that has passed holds nothing. */
  pause(until: string | null): void { this.settings.set(this.actorId, pauseKey, until ?? ""); }
  pausedUntil(): string | null { const until = this.settings.get(this.actorId, pauseKey); return until && until > this.now().toISOString() ? until : null; }
  /** Whether the person said this project is not to be looked over. */
  leaveOut(project: string, out: boolean): void { this.settings.set(this.actorId, leftOutKey(project), out ? "1" : ""); }
  leftOut(project: string): boolean { return isLeftOut(this.settings, this.actorId, project); }

  /** Today's looks of a project in their order: whether that was the end of it. One that failed saw nothing. */
  private settledToday(project: string): boolean[] {
    return this.db.prepare(`SELECT ${SETTLED} AS settled FROM assistant_looks WHERE actor_id=? AND project_id=? AND day=? ORDER BY nth`).all(this.actorId, project, this.today()).map(row => !!row.settled);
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
  /** The conversation of the last look that reached a round there, whoever goes on in it by now. */
  lastWork(project: string): string | null {
    return (this.db.prepare("SELECT work_id FROM assistant_looks WHERE actor_id=? AND project_id=? AND work_id IS NOT NULL ORDER BY started_at DESC LIMIT 1").get(this.actorId, project)?.work_id ?? null) as string | null;
  }
  /**
   * Up to when the project has been looked over. What changed before a look that failed is still to be told, and is looked at once more: after two of
   * those in a row today it is not, or a look that cannot succeed would be paid for every hour.
   */
  private seenUpTo(project: string): string | null {
    const latest = this.settledToday(project).slice(-2);
    if (latest.length === 2 && !latest.includes(true)) return this.lastRun(project);
    return this.db.prepare(`SELECT MAX(started_at) AS at FROM assistant_looks WHERE actor_id=? AND project_id=? AND ${SETTLED}`).get(this.actorId, project)!.at as string | null;
  }
  said(day = this.today()): number {
    return Number(this.db.prepare("SELECT COUNT(*) AS n FROM assistant_suggestions WHERE actor_id=? AND day=?").get(this.actorId, day)!.n);
  }
  /** By the last look of each project, as `lastToday`. Only a day of completed reports can be described as having nothing to say. */
  progress(): "running" | LookOutcome | null {
    const rows = this.db.prepare(`SELECT outcome FROM assistant_looks l WHERE actor_id=? AND day=? AND nth=(SELECT MAX(nth) FROM assistant_looks m WHERE m.actor_id=l.actor_id AND m.project_id=l.project_id AND m.day=l.day)`).all(this.actorId, this.today());
    const states = new Set(rows.map(row => row.outcome ?? "running"));
    return (["running", "failed", "unknown", "stopped", "done"] as const).find(state => states.has(state)) ?? null;
  }
  /** What came of today's looks and glances, the last one of each project, the latest first. */
  lastToday(): { readonly project_id: string; readonly at: string; readonly said: number; readonly quiet: ProactiveQuiet | "not_worth" | null; readonly outcome: LookOutcome | "running" }[] {
    const day = this.today(), glances = this.db.prepare("SELECT project_id, MAX(at) AS at FROM assistant_glances WHERE actor_id=? AND day=? AND answer='not_worth' GROUP BY project_id").all(this.actorId, day) as { project_id: string; at: string }[];
    const looks = this.db.prepare(`SELECT project_id, started_at AS at, outcome, quiet, (SELECT COUNT(*) FROM assistant_suggestions s WHERE s.look_id=l.look_id) AS said FROM assistant_looks l
      WHERE actor_id=? AND day=? AND nth=(SELECT MAX(nth) FROM assistant_looks m WHERE m.actor_id=l.actor_id AND m.project_id=l.project_id AND m.day=l.day)`).all(this.actorId, day) as { project_id: string; at: string; outcome: LookOutcome | null; quiet: ProactiveQuiet | null; said: number }[];
    const last = new Map<string, ReturnType<ProactiveGate["lastToday"]>[number]>(looks.map(look => [look.project_id, { ...look, said: Number(look.said), outcome: look.outcome ?? "running" }]));
    // What a look said today is what came of the day there, whatever was glanced at since.
    for (const { project_id, at } of glances) { const look = last.get(project_id); if (!look || look.at < at && !look.said) last.set(project_id, { project_id, at, said: 0, quiet: "not_worth", outcome: "done" }); }
    return [...last.values()].sort((a, b) => a.at < b.at ? 1 : -1);
  }
  /** Rounds that ended are settled into the usage table first by whoever asks (`UsageStats`). */
  used(day = this.today()): ProactiveUse {
    const row = this.db.prepare(`SELECT COUNT(*) AS looks, COALESCE(SUM(${LOOK_TOKENS}), 0) AS tokens,
      COUNT(*) FILTER (WHERE l.ended_at IS NOT NULL AND l.work_id IS NOT NULL AND (${LOOK_TOKENS}) IS NULL) AS untold
      FROM ${LOOK_USAGE} WHERE l.actor_id=? AND l.day=?`).get(this.actorId, day)!;
    // A glance is no look, but what it used counts against the same limit. One that failed and told of no use is not waited for to tell.
    const glances = this.db.prepare(`SELECT COALESCE(SUM(u.fresh + u.output), 0) AS tokens, COUNT(*) FILTER (WHERE g.run_id IS NOT NULL AND g.answer<>'cannot_tell' AND (u.fresh IS NULL OR u.output IS NULL)) AS untold
      FROM assistant_glances g LEFT JOIN assistant_usage u ON u.actor_id=g.actor_id AND u.run_id='${GLANCE_USE}' || g.run_id WHERE g.actor_id=? AND g.day=?`).get(this.actorId, day)!;
    // Glanced at only, as where it stood open overnight, a project was still seen to.
    const { projects } = this.db.prepare(`SELECT COUNT(*) AS projects FROM (SELECT project_id FROM assistant_looks WHERE actor_id=? AND day=? UNION SELECT project_id FROM assistant_glances WHERE actor_id=? AND day=? AND answer='not_worth')`).get(this.actorId, day, this.actorId, day)!;
    return { looks: Number(row.looks), projects: Number(projects), tokens: Number(row.untold) || Number(glances.untold) ? null : Number(row.tokens) + Number(glances.tokens) };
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

  /** Up to when what changed there was found not worth a look. */
  private glancedUpTo(project: string): string | null {
    return this.db.prepare("SELECT MAX(upto) AS upto FROM assistant_glances WHERE actor_id=? AND project_id=? AND answer='not_worth'").get(this.actorId, project)!.upto as string | null;
  }

  /** What holds it back by what stands in the records, in the order a person would ask. `since`: it may only for what changed after that. */
  private standing({ project_id, opened, from, preference, skills, held_until }: Omit<ProactiveAsk, "changes" | "glance">): { hold: ProactiveHold; again_at?: string } | { since: string | null; nth: number } {
    const now = this.now();
    if (!preference.enabled) return { hold: "off" };
    if (!skills) return { hold: "no_skill" };
    if (this.pausedUntil()) return { hold: "paused" };
    if (held_until !== null && Date.parse(held_until) > now.getTime()) return { hold: "held" };
    if (this.leftOut(project_id)) return { hold: "left_out" };
    if (this.db.prepare("SELECT 1 FROM assistant_looks WHERE actor_id=? AND ended_at IS NULL LIMIT 1").get(this.actorId)) return { hold: "looking", again_at: new Date(now.getTime() + LOOKING_MS).toISOString() };
    const settled = this.settledToday(project_id);
    if (this.said() >= preference.daily_suggestions) return { hold: "said_enough" };
    const spent = this.spent(preference);
    if (spent) return { hold: spent };
    // The day's first look needs no change. One that failed is made up for once the person is there again, no sooner than any other.
    const first = opened && settled.length < 2 && !settled.includes(true) && now.getTime() >= this.again(project_id);
    return { since: first ? null : [from, this.seenUpTo(project_id) ?? "", this.glancedUpTo(project_id) ?? ""].sort().at(-1)!, nth: settled.length + 1 };
  }
  /** An hour after the look before, however that ended. */
  private again(project: string): number { const last = this.lastRun(project); return last === null ? 0 : Date.parse(last) + AGAIN_AFTER_MS; }
  /** When what changed has settled and an hour has passed since the look before. */
  private ready(project: string, { first_at, last_at }: SettlingChanges): number {
    return Math.max(Math.min(Date.parse(last_at) + SETTLED_MS, Date.parse(first_at) + SETTLES_AT_MOST_MS), this.again(project));
  }

  /** Begins a look, or says why not. */
  async begin<Changes extends SettlingChanges>(ask: ProactiveAsk<Changes>): Promise<ProactiveAnswer<Changes>> {
    const first = this.standing(ask);
    if ("hold" in first) return first;
    let changes: Changes | null = null;
    if (first.since !== null) {
      changes = await ask.changes(first.since);
      if (!changes) return { hold: "unchanged" };
      const ready = this.ready(ask.project_id, changes);
      if (this.now().getTime() < ready) return { hold: "settling", again_at: new Date(ready).toISOString() };
      const glance_id = randomUUID(), { last_at } = changes, asked = () => Number(this.db.prepare("SELECT COUNT(*) AS n FROM assistant_glances WHERE actor_id=? AND project_id=? AND upto=? AND answer='cannot_tell'").get(this.actorId, ask.project_id, last_at)!.n);
      // Paid for and never answered, it is left until something else changes or the next day.
      if (asked() >= ASKED_AT_MOST) return { hold: "unread" };
      const keep = ({ answer, run_id }: ProactiveGlance) => { this.db.prepare("INSERT INTO assistant_glances(glance_id,actor_id,project_id,day,at,upto,run_id,answer) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(glance_id) DO UPDATE SET answer=excluded.answer, run_id=excluded.run_id")
        .run(glance_id, this.actorId, ask.project_id, this.today(), this.now().toISOString(), last_at, run_id, answer); };
      // Kept as the model is asked: what it used counts also where no answer comes back.
      const glance = await ask.glance(changes, run_id => keep({ answer: "cannot_tell", run_id }));
      if (glance === "unread") { const now = this.now().getTime(); return { hold: "unread", ...(asked() < ASKED_AT_MOST && now < ready + UNREAD_AT_MOST_MS ? { again_at: new Date(now + UNREAD_MS).toISOString() } : {}) }; }
      if (glance) keep(glance);
      if (glance?.answer === "not_worth") return { hold: "not_worth" };
    }
    // What the person chose is read as the write begins, and not inside it: it is in the same library.
    const { project_id, opened, from, preference, skills, held_until } = ask;
    return homeTransaction(this.db, () => {
      const now = this.standing({ project_id, opened, from, preference, skills, held_until });
      if ("hold" in now) return now;
      this.tidyDrafts();
      // Another window began the first one meanwhile: this was asked about that one, not about a change since.
      if (now.nth !== first.nth) return { hold: "looked" as const };
      const previous = this.seenUpTo(ask.project_id);
      const look: ProactiveLook = { outcome: null, quiet: null, look_id: randomUUID(), project_id: ask.project_id, day: this.today(), nth: now.nth, started_at: this.now().toISOString(), ended_at: null, work_id: null };
      this.db.prepare("INSERT INTO assistant_looks(look_id,actor_id,project_id,day,nth,started_at) VALUES (?,?,?,?,?,?)").run(look.look_id, this.actorId, look.project_id, look.day, look.nth, look.started_at);
      return { look, previous, ...(changes ? { changes } : {}) };
    });
  }
  /** Keep the original round even after the person takes over the conversation. */
  runsIn(lookId: string, workId: string, runId: string | null): void {
    this.db.prepare("UPDATE assistant_looks SET work_id=?, run_id=? WHERE actor_id=? AND look_id=?").run(workId, runId, this.actorId, lookId);
  }
  /** Those begun and not over yet. */
  underWay(): ProactiveLook[] { return this.db.prepare(`SELECT ${COLUMNS} FROM assistant_looks WHERE actor_id=? AND ended_at IS NULL`).all(this.actorId) as unknown as ProactiveLook[]; }
  /** Once it has handed in, the look is done, whatever becomes of the drafts it goes on to write. */
  end(lookId: string, outcome: LookOutcome): void {
    this.db.prepare(`UPDATE assistant_looks SET ended_at=?, outcome=CASE WHEN handed_in THEN 'done' WHEN ?='done' THEN 'unknown' ELSE ? END
      WHERE actor_id=? AND look_id=? AND ended_at IS NULL`).run(this.now().toISOString(), outcome, outcome, this.actorId, lookId);
  }
  /** A look that never reached the model did not take place. */
  drop(lookId: string): void { this.db.prepare("DELETE FROM assistant_looks WHERE actor_id=? AND look_id=? AND work_id IS NULL").run(this.actorId, lookId); }
  /** The looks under way are over, of one project or of all: the person said so, or an earlier Host left them open. They are not made up for. */
  endOpen(project: string | null = null, outcome: "unknown" | "stopped" = "unknown"): void {
    this.db.prepare("UPDATE assistant_looks SET ended_at=?, outcome=CASE WHEN handed_in THEN 'done' ELSE ? END WHERE actor_id=? AND ended_at IS NULL AND (? IS NULL OR project_id=?)").run(this.now().toISOString(), outcome, this.actorId, project, project);
  }

  /** Keeps what a look hands in, as many as the day still has room for; `quiet`: why it is nothing. Nothing from a look that is over, or once the person switched it off. */
  keep<Body>(lookId: string, bodies: readonly Body[], preference: AssistantProactive, quiet: ProactiveQuiet | null = null): StoredSuggestion<Body>[] {
    return homeTransaction(this.db, () => {
      const look = this.db.prepare(`SELECT ${COLUMNS} FROM assistant_looks WHERE actor_id=? AND look_id=? AND ended_at IS NULL`).get(this.actorId, lookId) as unknown as ProactiveLook | undefined;
      if (!look || !preference.enabled || this.pausedUntil() || this.leftOut(look.project_id)) return [];
      this.db.prepare("UPDATE assistant_looks SET handed_in=1, quiet=? WHERE actor_id=? AND look_id=?").run(quiet, this.actorId, lookId);
      const said_at = this.now().toISOString(), room = Math.max(0, preference.daily_suggestions - this.said(look.day));
      return bodies.slice(0, room).map(body => {
        const suggestion_id = randomUUID();
        this.db.prepare("INSERT INTO assistant_suggestions(suggestion_id,actor_id,project_id,look_id,day,said_at,body) VALUES (?,?,?,?,?,?,?)")
          .run(suggestion_id, this.actorId, look.project_id, look.look_id, look.day, said_at, JSON.stringify(body));
        return { suggestion_id, project_id: look.project_id, look_id: look.look_id, said_at, spoken_at: null, seen_at: null, answer: null, answered_at: null, body };
      });
    });
  }

  /** Whether that look is under way and the person has not stopped it meanwhile. */
  private goesOn(lookId: string, preference: AssistantProactive): string | undefined {
    const look = this.db.prepare("SELECT project_id FROM assistant_looks WHERE actor_id=? AND look_id=? AND ended_at IS NULL").get(this.actorId, lookId);
    return look && preference.enabled && !this.pausedUntil() && !this.leftOut(String(look.project_id)) ? String(look.project_id) : undefined;
  }
  /** Keeps what a look wrote ahead for one that stands in its project and that nobody has answered; a later one takes the place of the one before. False: it is not wanted any more. */
  keepDraft<Body>(lookId: string, suggestionId: string, body: Body, preference: AssistantProactive): boolean {
    return homeTransaction(this.db, () => {
      const project = this.goesOn(lookId, preference);
      if (project === undefined || !this.suggestions(project).some(one => one.suggestion_id === suggestionId)) return false;
      this.db.prepare("INSERT INTO assistant_drafts(suggestion_id,actor_id,project_id,written_at,body) VALUES (?,?,?,?,?) ON CONFLICT(suggestion_id) DO UPDATE SET written_at=excluded.written_at, body=excluded.body")
        .run(suggestionId, this.actorId, project, this.now().toISOString(), JSON.stringify(body));
      return true;
    });
  }
  draft<Body>(suggestionId: string): StoredDraft<Body> | undefined {
    const row = this.db.prepare("SELECT suggestion_id, written_at, body FROM assistant_drafts WHERE actor_id=? AND suggestion_id=?").get(this.actorId, suggestionId);
    return row && { suggestion_id: String(row.suggestion_id), written_at: String(row.written_at), body: JSON.parse(String(row.body)) as Body };
  }
  /** `written_at`: only that one, where it was read a while ago and a new one may stand in its place by now. */
  dropDraft(suggestionId: string, written_at: string | null = null): void { this.db.prepare("DELETE FROM assistant_drafts WHERE actor_id=? AND suggestion_id=? AND (? IS NULL OR written_at=?)").run(this.actorId, suggestionId, written_at, written_at); }
  /**
   * Erases the drafts of those that stand nowhere any more, in every project. One the person dismissed keeps its draft until the next look begins or the
   * Host starts, so that their undo brings it back whole; `answered`: false leaves those be.
   */
  tidyDrafts(answered = true): void {
    const today = this.today();
    for (const row of this.db.prepare(`SELECT d.suggestion_id AS id, ${SAID.split(", ").map(name => `s.${name}`).join(", ")} FROM assistant_drafts d LEFT JOIN assistant_suggestions s ON s.suggestion_id=d.suggestion_id AND s.actor_id=d.actor_id WHERE d.actor_id=?`).all(this.actorId)) {
      const { id, ...said } = row, one = said.suggestion_id === null ? undefined : stored(said, today);
      if (!one || one.answer === "started" || one.answer === "withdrawn" || answered && one.answer === "declined" || this.lapsed(one)) this.dropDraft(String(id));
    }
  }
  private standsSince(): string { return new Date(this.now().getTime() - STANDS_MS).toISOString(); }
  /** Nobody answered it in its time, counted from the day it was put off to where it was: it is gone from the list, and may be said again. */
  lapsed({ answer, said_at, put_off }: Pick<StoredSuggestion, "answer" | "said_at" | "put_off">): boolean { return answer === null && (put_off === undefined ? said_at <= this.standsSince() : put_off <= this.day(-STANDS_DAYS)); }
  /** What was said in a project, the oldest first; `open`: only what still stands there for the person to answer. */
  suggestions<Body>(project: string, open = true): StoredSuggestion<Body>[] {
    const today = this.today(), rows = this.db.prepare(`SELECT ${SAID} FROM assistant_suggestions WHERE actor_id=? AND project_id=? AND (? OR ${UNANSWERED}) ORDER BY said_at, rowid`).all(this.actorId, project, open ? 0 : 1, today).map(row => stored<Body>(row, today));
    return open ? rows.filter(one => !this.lapsed(one)) : rows;
  }
  /** One of them, answered or not; none when it was not said in this project. */
  suggestion<Body>(project: string, id: string): StoredSuggestion<Body> | undefined {
    const row = this.db.prepare(`SELECT ${SAID} FROM assistant_suggestions WHERE actor_id=? AND project_id=? AND suggestion_id=?`).get(this.actorId, project, id);
    return row && stored<Body>(row, this.today());
  }
  /** Whether this one may speak up now: the first to ask, and only while the person has not answered it. */
  speak(id: string): boolean {
    if (this.pausedUntil()) return false;
    return homeTransaction(this.db, () => {
      const row = this.db.prepare(`SELECT ${SAID} FROM assistant_suggestions WHERE actor_id=? AND suggestion_id=?`).get(this.actorId, id), one = row && stored(row, this.today());
      if (!one || one.answer !== null || one.spoken_at !== null || this.lapsed(one)) return false;
      this.db.prepare("UPDATE assistant_suggestions SET spoken_at=? WHERE actor_id=? AND suggestion_id=?").run(this.now().toISOString(), this.actorId, id);
      return true;
    });
  }
  /** The person has the list open and these stand in it: they need no announcing after that, nor once what was being written ahead is there. */
  seen(project: string, ids: readonly string[]): void {
    const mark = this.db.prepare("UPDATE assistant_suggestions SET seen_at=?, spoken_at=COALESCE(spoken_at, ?) WHERE actor_id=? AND project_id=? AND suggestion_id=? AND seen_at IS NULL"), now = this.now().toISOString();
    for (const id of ids) mark.run(now, now, this.actorId, project, id);
  }
  /** False when it was answered before. The day it was back stays with it: taken back, it stands from then as before. What was started has its draft in its conversation, and what is withdrawn takes it along. */
  answer(id: string, answer: SuggestionAnswer): boolean {
    const answered = Number(this.db.prepare(`UPDATE assistant_suggestions SET answer=?, answered_at=? WHERE actor_id=? AND suggestion_id=? AND ${UNANSWERED}`).run(answer, this.now().toISOString(), this.actorId, id, this.today()).changes) > 0;
    if (answered && (answer === "started" || answer === "withdrawn")) this.dropDraft(id);
    return answered;
  }
  /** Puts one off until tomorrow, also one just dismissed: then it stands again, and may speak up once more. */
  putOff(id: string): boolean {
    return Number(this.db.prepare(`UPDATE assistant_suggestions SET answer='later', answered_at=?, back_on=?, spoken_at=NULL WHERE actor_id=? AND suggestion_id=? AND (answer='declined' OR ${UNANSWERED})`)
      .run(this.now().toISOString(), this.day(1), this.actorId, id, this.today()).changes) > 0;
  }
  /** Takes back an answer the person gave, as their undo: it stands as it did. One that had been put off before and was again stands from today, as its first day back is not kept. */
  reopen(id: string): boolean {
    return Number(this.db.prepare(`UPDATE assistant_suggestions SET answered_at=NULL, spoken_at=COALESCE(spoken_at, ?),
      answer=CASE WHEN answer='declined' AND back_on IS NOT NULL OR answer='later' AND said_at <= ? THEN 'later' END,
      back_on=CASE WHEN answer='declined' THEN back_on WHEN said_at <= ? THEN ? END WHERE actor_id=? AND suggestion_id=? AND answer IN ('declined','later')`)
      .run(this.now().toISOString(), this.standsSince(), this.standsSince(), this.today(), this.actorId, id).changes) > 0;
  }
}

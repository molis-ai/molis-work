import type { PluginDatabase, PluginDatabaseTransaction, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { IssueHandedIn } from "./issue-actions.js";
import type { IssueLength, IssueRun, PrivateRead, Rhythm } from "./model.js";
import { issueTitle } from "./rhythm.js";

/** When issues are written, and those under way or not written, on this computer only. A written one is a brief (`briefs`, by the run's id). */
export const ISSUE_TABLES = `CREATE TABLE brief_rhythms (
    id TEXT PRIMARY KEY,
    timing_json TEXT NOT NULL,
    length TEXT NOT NULL CHECK (length IN ('three', 'page')),
    focus TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    for_plugins_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE brief_runs (
    id TEXT PRIMARY KEY,
    rhythm_id TEXT NOT NULL,
    due_at TEXT NOT NULL,
    asked TEXT NOT NULL CHECK (asked IN ('due', 'now')),
    state TEXT NOT NULL CHECK (state IN ('writing', 'written', 'failed')),
    facts_json TEXT NOT NULL,
    for_plugins_json TEXT NOT NULL,
    work_id TEXT,
    draft_json TEXT,
    problem_json TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    UNIQUE (rhythm_id, due_at)
  );
  CREATE UNIQUE INDEX brief_runs_writing ON brief_runs (rhythm_id) WHERE state = 'writing';
  CREATE TABLE brief_reads_off (permission TEXT PRIMARY KEY);`;

const text = (value: unknown): string | null => value === null || value === undefined ? null : String(value);
const rhythmOf = (row: PluginSqlRow): Rhythm => ({ rhythm_id: String(row.id), timing: JSON.parse(String(row.timing_json)) as RecurrenceTiming, length: String(row.length) as IssueLength, focus: String(row.focus),
  enabled: row.enabled === 1, for_plugins: JSON.parse(String(row.for_plugins_json)) as string[], created_at: String(row.created_at), updated_at: String(row.updated_at) });
const runOf = (row: PluginSqlRow): IssueRun => {
  const facts = JSON.parse(String(row.facts_json)) as IssueRun["facts"];
  return { run_id: String(row.id), rhythm_id: String(row.rhythm_id), due_at: String(row.due_at), asked: String(row.asked) as IssueRun["asked"], state: String(row.state) as IssueRun["state"],
    get title() { return issueTitle(facts); }, facts, for_plugins: JSON.parse(String(row.for_plugins_json)) as string[], work_id: text(row.work_id), problem: row.problem_json === null ? null : JSON.parse(String(row.problem_json)) as IssueRun["problem"],
    started_at: String(row.started_at), finished_at: text(row.finished_at) };
};

export class IssueRows {
  constructor(private readonly db: Pick<PluginDatabase, "get" | "all">, private readonly tx: () => PluginDatabaseTransaction) {}

  rhythms(): Rhythm[] { return this.db.all("SELECT * FROM brief_rhythms ORDER BY created_at, id").map(rhythmOf); }
  rhythm(id: string): Rhythm | null { const row = this.db.get("SELECT * FROM brief_rhythms WHERE id = ?", [id]); return row ? rhythmOf(row) : null; }
  keepRhythm({ rhythm_id, timing, length, focus, enabled, for_plugins, created_at, updated_at }: Rhythm): void {
    this.tx().run(`INSERT INTO brief_rhythms (id, timing_json, length, focus, enabled, for_plugins_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET timing_json = excluded.timing_json, length = excluded.length, focus = excluded.focus, enabled = excluded.enabled, for_plugins_json = excluded.for_plugins_json, updated_at = excluded.updated_at`,
    [rhythm_id, JSON.stringify(timing), length, focus, enabled ? 1 : 0, JSON.stringify(for_plugins), created_at, updated_at]);
  }
  /** Its issues stay, and so does what is known of those that were not written. */
  dropRhythm(id: string): void { this.tx().run("DELETE FROM brief_rhythms WHERE id = ?", [id]); }

  /** The kinds of the person's own content that are left alone in every issue here. */
  readsOff(): PrivateRead[] { return this.db.all("SELECT permission FROM brief_reads_off ORDER BY permission").map(row => String(row.permission) as PrivateRead); }
  /** False when it was so before. */
  setRead(permission: PrivateRead, on: boolean): boolean { return Number(this.tx().run(on ? "DELETE FROM brief_reads_off WHERE permission = ?" : "INSERT OR IGNORE INTO brief_reads_off (permission) VALUES (?)", [permission]).changes) === 1; }

  run(id: string): IssueRun | null { const row = this.db.get("SELECT * FROM brief_runs WHERE id = ?", [id]); return row ? runOf(row) : null; }
  runAt(rhythmId: string, dueAt: string): IssueRun | null { const row = this.db.get("SELECT * FROM brief_runs WHERE rhythm_id = ? AND due_at = ?", [rhythmId, dueAt]); return row ? runOf(row) : null; }
  writing(rhythmId?: string): IssueRun[] {
    return (rhythmId === undefined ? this.db.all("SELECT * FROM brief_runs WHERE state = 'writing' ORDER BY started_at") : this.db.all("SELECT * FROM brief_runs WHERE state = 'writing' AND rhythm_id = ?", [rhythmId])).map(runOf);
  }
  /** Those that were not written, the newest first. */
  failed(limit = 100): IssueRun[] { return this.db.all("SELECT * FROM brief_runs WHERE state = 'failed' ORDER BY due_at DESC LIMIT ?", [limit]).map(runOf); }
  lastDue(rhythmId: string): string | null { return text(this.db.get("SELECT MAX(due_at) AS at FROM brief_runs WHERE rhythm_id = ?", [rhythmId])?.at); }
  begin(run: Pick<IssueRun, "run_id" | "rhythm_id" | "due_at" | "asked" | "facts" | "for_plugins" | "started_at">): void {
    this.tx().run("INSERT INTO brief_runs (id, rhythm_id, due_at, asked, state, facts_json, for_plugins_json, started_at) VALUES (?, ?, ?, ?, 'writing', ?, ?, ?)", [run.run_id, run.rhythm_id, run.due_at, run.asked, JSON.stringify(run.facts), JSON.stringify(run.for_plugins), run.started_at]);
  }
  /** Its conversation, which may have handed the issue in already by the time that is known here. False when it was stopped while its conversation was being opened: nothing waits for that one. */
  opened(id: string, workId: string): boolean { return Number(this.tx().run("UPDATE brief_runs SET work_id = ? WHERE id = ?", [workId, id]).changes) === 1; }
  /** False when it is not being written any more: it was stopped, or ended before. */
  end(id: string, state: "written" | "failed", at: string, problem: IssueRun["problem"] = null): boolean {
    return Number(this.tx().run("UPDATE brief_runs SET state = ?, problem_json = ?, finished_at = ?, draft_json = NULL WHERE id = ? AND state = 'writing'", [state, problem ? JSON.stringify(problem) : null, at, id]).changes) === 1;
  }
  /** What the round handed in, kept until it is over. False when it is not wanted any more, or came before. */
  handIn(id: string, draft: IssueHandedIn): boolean { return Number(this.tx().run("UPDATE brief_runs SET draft_json = ? WHERE id = ? AND state = 'writing' AND draft_json IS NULL", [JSON.stringify(draft), id]).changes) === 1; }
  handedIn(id: string): IssueHandedIn | null { const draft = text(this.db.get("SELECT draft_json FROM brief_runs WHERE id = ?", [id])?.draft_json); return draft === null ? null : JSON.parse(draft) as IssueHandedIn; }
  /** Those of a rhythm that is turned off or deleted, or all when a kind of content is left alone from now on, in the same transaction: nothing can come of them any more. */
  dropWriting(rhythmId?: string): IssueRun[] { return this.writing(rhythmId).filter(run => this.drop(run.run_id)); }
  /** One that was stopped leaves nothing: what comes of it later is not taken. */
  drop(id: string): boolean { return Number(this.tx().run("DELETE FROM brief_runs WHERE id = ? AND state = 'writing'", [id]).changes) === 1; }
}

import {CODING_HISTORY_SCHEMA_SQL,readCodingSavedHistory} from './saved-history.js';
import type { PluginDatabase, PluginDatabaseReader, PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { codingOverviewRow } from "./home-background.js";
import { codingStoreErrors } from "./store-errors.js";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { codingErrors } from "./words.js";
import { CodingInputStore, CODING_INPUTS_SCHEMA_SQL, type codingInputPatch, writeInputsIn } from "./inputs.js";
import type { CodingSessionEntry, CodingSessionState } from "./projection.js";
import type { CodingPlanDraft } from "./plans.js";
import type { nextConfiguration } from "./run-inputs.js";

/**
 * Coding's own table in the project database.
 *
 * It stores what Coding owns and nothing else. In particular it keeps a Goal's
 * **id but never its title**: the title belongs to Goals, and a copy here would
 * drift the moment someone renames the Goal. Titles are resolved at read time
 * from Goals, through the Capabilities that Plugin already registers.
 */

export interface CodingSessionRecord {
  project_id: string;
  session_id: string;
  title: string;
  untitled: boolean;
  /** Made to take on another session's delegation: shown with a delegation mark beside its title, never written into it. */
  delegated: boolean;
  state: CodingSessionState;
  archived: boolean;
  /** Null when the user did not attach a Goal. Attaching one is optional by design. */
  goal_id: string | null;
  runtime_id: string;
  /** The Runtime's own session id, once one exists. */
  runtime_session_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Unfinished plan steps by who holds them: the person, subtasks, no one. */
export interface CodingStepHolders { mine: number; subtasks: number; unowned: number }

export interface CreateCodingSessionInput {
  project_id: string;
  session_id: string;
  title: string;
  runtime_id: string;
  goal_id?: string | null;
  untitled?: boolean;
  /** Made for a delegation (`delegation-dispatch.ts`). */
  delegated?: boolean;
  at: string;
}

/** The Coding session tables, as one current schema; Coding declares them, with the overview table, as its partition library (`CODING_DATABASE`). */
export const CODING_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS coding_sessions (
      session_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      untitled INTEGER NOT NULL DEFAULT 0 CHECK (untitled IN (0, 1)),
      -- Made to take on another session's delegation: a fact of its own, so the title stays the untitled marker or the name it was given.
      delegated INTEGER NOT NULL DEFAULT 0 CHECK (delegated IN (0, 1)),
      state TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      goal_id TEXT,
      runtime_id TEXT NOT NULL,
      runtime_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      -- Who holds the unfinished plan steps, as last read: lets a list across projects show what waits on the person.
      steps_json TEXT,
      -- Background commands the session left running, as last read: lets the list across projects show and stop them.
      background_json TEXT
    );
    CREATE INDEX IF NOT EXISTS coding_sessions_updated_idx
      ON coding_sessions(updated_at DESC, session_id);
    CREATE TABLE IF NOT EXISTS coding_plan_drafts (
      session_id TEXT PRIMARY KEY REFERENCES coding_sessions(session_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      draft_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coding_plan_versions (
      session_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL CHECK (revision > 0)
    );
    -- The settings the session's next round starts with (intent, model, workspace), as JSON. They are this Home's own: the table is not
    -- among the synced ones (session-replication.ts), and it has no foreign key, so a session row a sync restore rewrites keeps them.
    CREATE TABLE IF NOT EXISTS coding_next_configuration (
      session_id TEXT PRIMARY KEY,
      configuration_json TEXT NOT NULL
    );



${CODING_INPUTS_SCHEMA_SQL}
${CODING_HISTORY_SCHEMA_SQL}
`;

type Row = Record<string, unknown>;

/** A background command a session left running. */
interface CodingRunningCommand { task_id: string; summary: string; started_at_ms: number }

function mapSession(row: Row, projectId: string): CodingSessionRecord {
  return {
    project_id: projectId,
    session_id: String(row.session_id),
    title: String(row.title),
    untitled: Number(row.untitled) === 1,
    delegated: Number(row.delegated) === 1,
    state: String(row.state) as CodingSessionState,
    archived: Number(row.archived) === 1,
    goal_id: row.goal_id === null || row.goal_id === undefined ? null : String(row.goal_id),
    runtime_id: String(row.runtime_id),
    runtime_session_id: row.runtime_session_id === null || row.runtime_session_id === undefined
      ? null
      : String(row.runtime_session_id),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/** What a write waits for before it begins: the original call is still current. The platform asks again at the transaction itself. */
export type CodingBeforeEffect = () => Promise<void>;

/**
 * A check of the plugin's own that must hold when the write lands (no round is starting on the session): it runs first in the
 * transaction body, after `BEGIN` and in the same turn as `COMMIT`, so nothing that happened while `beforeEffect` waited slips past
 * it. A throw writes nothing.
 */
export type CodingWriteGuard = (tx: PluginDatabaseTransaction) => void;

/** The session's next-round settings as saved (JSON), or null when none were chosen. */
const configurationIn = (reader: PluginDatabaseReader, sessionId: string): string | null => {
  const row = reader.get("SELECT configuration_json FROM coding_next_configuration WHERE session_id = ?", [sessionId]);
  return row ? String(row.configuration_json) : null;
};

/** Saves the session's next-round settings in the caller's transaction, so they land with (or roll back with) the rest of its write. */
const writeConfigurationIn = (tx: PluginDatabaseTransaction, sessionId: string, configuration: string): void => {
  tx.run("INSERT INTO coding_next_configuration (session_id, configuration_json) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET configuration_json = excluded.configuration_json",
    [sessionId, configuration]);
};

/** Advance a session's `updated_at` monotonically so distinct business writes within the same millisecond still move the clock. */
export function nextUpdatedAt(previous: string): string {
  const parsed = Date.parse(previous);
  return new Date(Number.isFinite(parsed) ? Math.max(Date.now(), parsed + 1) : Date.now()).toISOString();
}

const sessionIn = (reader: PluginDatabaseReader, projectId: string, sessionId: string): CodingSessionRecord => {
  const row = reader.get("SELECT * FROM coding_sessions WHERE session_id = ?", [sessionId]);
  if (!row) throw codingStoreErrors.session_unknown(`Session not found: ${sessionId}`, { key: "coding.error.session-missing" });
  return mapSession(row, projectId);
};

const planIn = (reader: PluginDatabaseReader, projectId: string, sessionId: string): CodingPlanDraft | null => {
  sessionIn(reader, projectId, sessionId);
  const row = reader.get("SELECT draft_json FROM coding_plan_drafts WHERE session_id = ?", [sessionId]);
  return row ? JSON.parse(String(row.draft_json)) as CodingPlanDraft : null;
};

/**
 * The session tables, over the partition library the platform lends the plugin (`services.database`). Reads are
 * synchronous. Every write is one transaction that first waits for `beforeEffect`; the platform checks the original call again at
 * its start, before each statement and at the commit, so a call cancelled or revoked before the commit writes nothing. A write
 * that touches several rows or tables (a plan with its session, a round's name with its state) is one transaction.
 */
export class CodingSessionStore {
  readonly inputs: CodingInputStore;
  /**
   * `changed` hears of each committed change to a session's row, whichever call or background job made it; `indexed` says the change
   * reaches what search holds (its entry's revision is the row's time and state, session-source.ts).
   */
  constructor(private readonly db: PluginDatabase, private readonly changed: (sessionId: string, indexed: boolean) => void = () => {}) {
    this.inputs = new CodingInputStore(db);
  }

  private async told<T>(sessionId: string, write: Promise<T>, indexed = true): Promise<T> {
    const result = await write;
    this.changed(sessionId, indexed);
    return result;
  }

  /** Writes the session's overview row, or removes it when the list of background work has nothing to show for it, in the session's transaction. */
  private summed(tx: PluginDatabaseTransaction, sessionId: string): void {
    // The library holds this one partition, so the session id alone finds the row.
    const row = tx.get("SELECT session_id, runtime_session_id, title, untitled, delegated, state, updated_at, steps_json, background_json, archived FROM coding_sessions WHERE session_id = ?", [sessionId]);
    const session = row && Number(row.archived) === 0 ? backgroundSessionsOf([row])[0] : undefined;
    const rows = overviewRows(tx);
    if (!session) {
      rows.remove("background_task", sessionId);
      return;
    }
    rows.upsert("background_task", codingOverviewRow(session));
  }

  /** The session's next-round settings as saved (JSON), or null when none were chosen. */
  configuration(sessionId: string): string | null {
    return configurationIn(this.db, sessionId);
  }

  /** The draft, next intent and title from a single edit either all land or all roll back. */
  async saveEdit(beforeEffect: CodingBeforeEffect, record: CodingSessionRecord, edit: {
    inputs: ReturnType<typeof codingInputPatch>;
    configuration: ReturnType<typeof nextConfiguration> | undefined;
    title: string | undefined;
  }) {
    const { inputs, configuration, title } = edit;
    if (!inputs && !configuration && title === undefined) return { session: record, savedInputs: null };
    const { session_id: id, project_id: projectId } = record;
    const previous = configuration ? this.configuration(id) : null;
    const intentChanged = configuration && configuration.intent !== (previous ? JSON.parse(previous).intent : undefined);
    const indexed = intentChanged || title !== undefined;
    const result = await this.db.transaction(beforeEffect, tx => {
      const current = sessionIn(tx, projectId, id);
      if (current.archived || intentChanged && (current.updated_at !== record.updated_at || current.runtime_id !== record.runtime_id
        || current.runtime_session_id !== record.runtime_session_id || configurationIn(tx, id) !== previous)) {
        throw codingStoreErrors.session_busy("Session changed while saving the next mode", { key: "coding.error.session-changed" });
      }
      const savedInputs = inputs && writeInputsIn(tx, id, inputs.expected, inputs.value);
      if (configuration) writeConfigurationIn(tx, id, JSON.stringify(configuration));
      if (!indexed) return { session: current, savedInputs };
      tx.run("UPDATE coding_sessions SET title = ?, untitled = ?, updated_at = ? WHERE session_id = ?", [title ?? current.title, title === undefined && current.untitled ? 1 : 0, nextUpdatedAt(current.updated_at), id]);
      this.summed(tx, id);
      return { session: sessionIn(tx, projectId, id), savedInputs };
    });
    if (indexed) this.changed(id, true);
    return result;
  }

  /** Saves the session's next-round settings on their own (no other row changes with them). */
  async saveConfiguration(beforeEffect: CodingBeforeEffect, sessionId: string, configuration: string): Promise<void> {
    await this.db.transaction(beforeEffect, tx => writeConfigurationIn(tx, sessionId, configuration));
  }

  savedHistory(projectId:string,sessionId:string):string[] {const record=this.get(projectId,sessionId);return readCodingSavedHistory(this.db,sessionId,record.runtime_session_id);}

  plan(projectId: string, sessionId: string): CodingPlanDraft | null {
    return planIn(this.db, projectId, sessionId);
  }

  planRevision(projectId: string, sessionId: string): number {
    this.get(projectId, sessionId);
    const row=this.db.get("SELECT revision FROM coding_plan_versions WHERE session_id=?", [sessionId]) as Row|undefined;
    return row?Number(row.revision):0;
  }

  async savePlan(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, expected: number | undefined, draft: CodingPlanDraft,
    guard?: CodingWriteGuard): Promise<CodingPlanDraft> {
    return this.db.transaction(beforeEffect, tx => {
      guard?.(tx);
      sessionIn(tx, projectId, sessionId);
      const clock = tx.get("SELECT revision FROM coding_plan_versions WHERE session_id=?", [sessionId]);
      if (expected !== undefined) {
        if (!Number.isSafeInteger(expected) || expected < 0 || draft.revision !== expected + 1) throw codingErrors.invalid("Invalid plan revision", { key: "common.error.invalid" });
        if (Number(clock?.revision ?? 0) !== expected) throw codingStoreErrors.plan_conflict("Plan revision changed", { key: "coding.server.plan-changed-view" });
        const exists = planIn(tx, projectId, sessionId);
        const result = !exists
          ? tx.run("INSERT OR IGNORE INTO coding_plan_drafts (session_id, revision, draft_json) VALUES (?, ?, ?)",
            [sessionId, draft.revision, JSON.stringify(draft)])
          : tx.run("UPDATE coding_plan_drafts SET revision = ?, draft_json = ? WHERE session_id = ? AND revision = ?",
            [draft.revision, JSON.stringify(draft), sessionId, expected]);
        if (Number(result.changes) !== 1) throw codingStoreErrors.plan_conflict("Plan revision changed", { key: "coding.server.plan-changed-view" });
        tx.run("INSERT INTO coding_plan_versions VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision", [sessionId, draft.revision]);
        return planIn(tx, projectId, sessionId)!;
      }
      const nextRevision = Number(clock?.revision ?? 0) + 1;
      const nextDraft: CodingPlanDraft = { ...draft, revision: nextRevision };
      tx.run("INSERT INTO coding_plan_drafts (session_id, revision, draft_json) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET revision = excluded.revision, draft_json = excluded.draft_json",
        [sessionId, nextRevision, JSON.stringify(nextDraft)]);
      tx.run("INSERT INTO coding_plan_versions VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision", [sessionId, nextRevision]);
      return planIn(tx, projectId, sessionId)!;
    });
  }

  async confirmPlan(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, draft: CodingPlanDraft,
    guard?: CodingWriteGuard): Promise<CodingPlanDraft> {
    return this.db.transaction(beforeEffect, tx => {
      guard?.(tx);
      const result = tx.run("UPDATE coding_plan_drafts SET draft_json = ? WHERE session_id = ? AND revision = ?",
        [JSON.stringify(draft), sessionId, draft.revision]);
      if (Number(result.changes) !== 1) throw codingStoreErrors.plan_conflict("Plan revision changed before confirmation", { key: "coding.server.plan-changed-confirm" });
      return planIn(tx, projectId, sessionId)!;
    });
  }

  async create(beforeEffect: CodingBeforeEffect, input: CreateCodingSessionInput): Promise<CodingSessionRecord> {
    return this.told(input.session_id, this.db.transaction(beforeEffect, tx => {
      if (tx.get("SELECT session_id FROM coding_sessions WHERE session_id = ?", [input.session_id])) {
        throw codingStoreErrors.session_duplicate(`Duplicate session: ${input.session_id}`, { key: "common.error.invalid" });
      }
      tx.run(`
        INSERT INTO coding_sessions
          (session_id, title, untitled, delegated, state, goal_id, runtime_id, runtime_session_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'idle', ?, ?, NULL, ?, ?)
      `, [input.session_id, input.title, input.untitled ? 1 : 0, input.delegated ? 1 : 0, input.goal_id ?? null, input.runtime_id, input.at, input.at]);
      return sessionIn(tx, input.project_id, input.session_id);
    }));
  }

  get(projectId: string, sessionId: string): CodingSessionRecord {
    return sessionIn(this.db, projectId, sessionId);
  }

  /** The session behind a runtime session, archived or not. */
  byRuntimeSession(projectId: string, runtimeSessionId: string): CodingSessionRecord | null {
    const row = this.db.get("SELECT * FROM coding_sessions WHERE runtime_session_id = ?", [runtimeSessionId]);
    return row ? mapSession(row, projectId) : null;
  }

  /** Newest first, which is the order the directory shows. */
  list(projectId: string): CodingSessionRecord[] {
    return this.db.all("SELECT * FROM coding_sessions WHERE archived = 0 ORDER BY updated_at DESC, session_id").map(row => mapSession(row, projectId));
  }

  /** The owner's directory one page at a time (50 unless asked); its cursor binds scope, archive choice and the ordering position. */
  page(projectId: string, archived: boolean, request: PageRequest): Page<CodingSessionRecord> {
    const asked = request.page_size ?? 50;
    if (!Number.isSafeInteger(asked) || asked < 1) throw codingStoreErrors.session_unknown("Invalid session page size", { key: "common.error.not-found" });
    // One row past the page says whether another follows; the largest size still leaves room for it.
    const size = Math.min(asked, Number.MAX_SAFE_INTEGER - 1);
    let position: [string, string] | undefined;
    if (request.cursor != null) {
      try {
        const value: unknown = JSON.parse(decodeURIComponent(request.cursor));
        if (!Array.isArray(value) || value.length !== 4 || value[0] !== projectId || value[1] !== archived
          || typeof value[2] !== "string" || typeof value[3] !== "string" || !value[2] || !value[3]) throw new Error("cursor");
        position = [value[2], value[3]];
      } catch { throw codingStoreErrors.session_unknown("Invalid session directory cursor", { key: "common.error.not-found" }); }
    }
    const rows = this.db.all(`SELECT * FROM coding_sessions WHERE archived = ?
      ${position ? "AND (updated_at < ? OR (updated_at = ? AND session_id > ?))" : ""}
      ORDER BY updated_at DESC, session_id LIMIT ?`, [archived ? 1 : 0,
      ...(position ? [position[0], position[0], position[1]] : []), size + 1]).map(row => mapSession(row, projectId));
    const items = rows.slice(0, size), last = items.at(-1);
    return { items, next_cursor: rows.length > size && last ? encodeURIComponent(JSON.stringify([projectId, archived, last.updated_at, last.session_id])) : null };
  }

  /** The sessions the person may have to come back to, newest first (the Home's background tasks, `home-background.ts`). */
  backgroundSessions(): CodingBackgroundSession[] {
    return backgroundSessionsOf(this.db.all(`SELECT session_id, runtime_session_id, title, untitled, delegated, state, updated_at, steps_json, background_json FROM coding_sessions
      WHERE archived = 0 AND (state IN (${CODING_ACTIVE_STATES.map(() => "?").join(", ")}) OR steps_json IS NOT NULL OR background_json IS NOT NULL)
      ORDER BY updated_at DESC, session_id`, [...CODING_ACTIVE_STATES]));
  }

  /** Record who holds the session's unfinished plan steps; null when none are open. Not a change to the session. */
  async setSteps(beforeEffect: CodingBeforeEffect, sessionId: string, steps: CodingStepHolders | null): Promise<void> {
    await this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      tx.run("UPDATE coding_sessions SET steps_json = ? WHERE session_id = ?", [steps ? JSON.stringify(steps) : null, sessionId]);
      this.summed(tx, sessionId);
    }), false);
  }

  /** Record the background commands the session has running; null when none. Not a change to the session. */
  async setBackground(beforeEffect: CodingBeforeEffect, sessionId: string, running: CodingRunningCommand[] | null): Promise<void> {
    await this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      tx.run("UPDATE coding_sessions SET background_json = ? WHERE session_id = ?", [running?.length ? JSON.stringify(running) : null, sessionId]);
      this.summed(tx, sessionId);
    }), false);
  }

  backgroundOf(sessionId: string): CodingRunningCommand[] | null {
    const row = this.db.get("SELECT background_json FROM coding_sessions WHERE session_id = ?", [sessionId]);
    return typeof row?.background_json === "string" ? JSON.parse(row.background_json) as CodingRunningCommand[] : null;
  }

  stepsOf(sessionId: string): CodingStepHolders | null {
    const row = this.db.get("SELECT steps_json FROM coding_sessions WHERE session_id = ?", [sessionId]);
    return typeof row?.steps_json === "string" ? JSON.parse(row.steps_json) as CodingStepHolders : null;
  }

  async setState(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, state: CodingSessionState, at: string, guard?: CodingWriteGuard): Promise<CodingSessionRecord> {
    return this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      guard?.(tx);
      sessionIn(tx, projectId, sessionId);
      tx.run("UPDATE coding_sessions SET state = ?, updated_at = ? WHERE session_id = ?", [state, at, sessionId]);
      this.summed(tx, sessionId);
      return sessionIn(tx, projectId, sessionId);
    }));
  }

  /** Record a passive projection of the session's state without altering `updated_at`. Skips when `shouldWrite` returns false or the state already matches. */
  async setObservedState(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, state: CodingSessionState,
    shouldWrite?: (current: CodingSessionRecord) => boolean): Promise<CodingSessionRecord> {
    let wrote = false;
    const result = await this.db.transaction(beforeEffect, tx => {
      const current = sessionIn(tx, projectId, sessionId);
      if (current.state === state || shouldWrite && !shouldWrite(current)) return current;
      tx.run("UPDATE coding_sessions SET state = ? WHERE session_id = ?", [state, sessionId]);
      this.summed(tx, sessionId);
      wrote = true;
      return sessionIn(tx, projectId, sessionId);
    });
    if (wrote) this.changed(sessionId, true);
    return result;
  }

  /**
   * A round has started: the session shows as running, and if still untitled takes `renameTo` as its name. One
   * transaction, so the directory never shows the new name beside the old state.
   */
  async roundStarted(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, at: string,
    renameTo: string | null): Promise<CodingSessionRecord> {
    return this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      const record = sessionIn(tx, projectId, sessionId);
      if (renameTo !== null && record.untitled) tx.run("UPDATE coding_sessions SET title = ?, untitled = 0 WHERE session_id = ?", [renameTo, sessionId]);
      tx.run("UPDATE coding_sessions SET state = 'running', updated_at = ? WHERE session_id = ?", [at, sessionId]);
      this.summed(tx, sessionId);
      return sessionIn(tx, projectId, sessionId);
    }));
  }

  /** Names the session; with `onlyIfUntitled`, only while it is still untitled (checked in the write's own transaction), else it is left as it is. */
  async rename(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, title: string, at: string,
    options?: { readonly onlyIfUntitled?: boolean }): Promise<CodingSessionRecord> {
    return this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      const record = sessionIn(tx, projectId, sessionId);
      if (options?.onlyIfUntitled && !record.untitled) return record;
      tx.run("UPDATE coding_sessions SET title = ?, untitled = 0, updated_at = ? WHERE session_id = ?", [title, at, sessionId]);
      this.summed(tx, sessionId);
      return sessionIn(tx, projectId, sessionId);
    }));
  }

  async archive(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, at: string, guard?: CodingWriteGuard, archived = true): Promise<CodingSessionRecord> {
    return this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      guard?.(tx);
      // Archiving an archived session (or restoring an active one) is refused, never a silent success.
      if (sessionIn(tx, projectId, sessionId).archived === archived) throw codingStoreErrors.session_unknown("Session already has the requested archive state", { key: archived ? "coding.error.already-archived" : "coding.error.not-archived" });
      tx.run("UPDATE coding_sessions SET archived = ?, updated_at = ? WHERE session_id = ?", [archived ? 1 : 0, at, sessionId]);
      this.summed(tx, sessionId);
      return sessionIn(tx, projectId, sessionId);
    }));
  }

  /** Attaching a Goal is optional and reversible; passing null detaches. */
  async setGoal(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, goalId: string | null, at: string,
    guard?: CodingWriteGuard): Promise<CodingSessionRecord> {
    return this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      guard?.(tx);
      sessionIn(tx, projectId, sessionId);
      tx.run("UPDATE coding_sessions SET goal_id = ?, updated_at = ? WHERE session_id = ?", [goalId, at, sessionId]);
      this.summed(tx, sessionId);
      return sessionIn(tx, projectId, sessionId);
    }));
  }

  async setRuntimeSession(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, runtimeSessionId: string, at: string): Promise<CodingSessionRecord> {
    return this.told(sessionId, this.db.transaction(beforeEffect, tx => {
      const current = sessionIn(tx, projectId, sessionId);
      if (typeof runtimeSessionId !== "string" || !runtimeSessionId.trim() || current.runtime_session_id !== null && current.runtime_session_id !== runtimeSessionId)
        throw codingStoreErrors.session_binding_conflict("Runtime session binding is immutable", { key: "common.error.conflict" });
      if (current.runtime_session_id === runtimeSessionId) return current;
      tx.run("UPDATE coding_sessions SET runtime_session_id = ?, updated_at = ? WHERE session_id = ?", [runtimeSessionId, at, sessionId]);
      this.summed(tx, sessionId);
      return sessionIn(tx, projectId, sessionId);
    }));
  }
}

/** Session states in which a round is under way or waits on the person. */
export const CODING_ACTIVE_STATES = ["running", "paused", "waiting-answer", "waiting-approval", "reconcile-required", "queued"] as const satisfies readonly CodingSessionState[];

/** A session the person may have to come back to, as the list of background work shows it. */
export interface CodingBackgroundSession {
  session_id: string;
  runtime_session_id?: string;
  title: string;
  untitled?: true;
  delegated?: true;
  state: CodingSessionState;
  updated_at: string;
  /** A round is under way or waiting (the state is one of CODING_ACTIVE_STATES). */
  active: boolean;
  steps?: CodingStepHolders;
  commands?: CodingRunningCommand[];
}

/**
 * The sessions of a project that are active, or whose round has ended while the person holds one of the open plan steps (or a
 * background command is left running), newest first. Reads the recorded states Coding keeps current while a round runs: nothing
 * here opens a runtime, writes or creates anything. A column that does not parse reads as absent: the list shows less rather than a guess.
 */
function backgroundSessionsOf(rows: readonly Row[]): CodingBackgroundSession[] {
  const sessions: CodingBackgroundSession[] = [];
  for (const row of rows) {
    const parse = <T>(value: unknown): T | undefined => {
      try { return typeof value === "string" ? JSON.parse(value) as T : undefined; } catch { return undefined; }
    };
    const steps = parse<CodingStepHolders>(row.steps_json), commands = parse<CodingRunningCommand[]>(row.background_json);
    const state = String(row.state) as CodingSessionState;
    const active = (CODING_ACTIVE_STATES as readonly string[]).includes(state);
    if (!active && !steps?.mine && !commands?.length) continue;
    sessions.push({ session_id: String(row.session_id), title: String(row.title), ...(Number(row.untitled) === 1 ? { untitled: true as const } : {}), ...(Number(row.delegated) === 1 ? { delegated: true as const } : {}), state, updated_at: String(row.updated_at), active,
      ...(typeof row.runtime_session_id === "string" ? { runtime_session_id: row.runtime_session_id } : {}),
      ...(steps ? { steps } : {}), ...(commands?.length ? { commands } : {}) });
  }
  return sessions;
}

/**
 * Turn stored rows into what the directory renders.
 *
 * `goalTitle` resolves a Goal's current title. A Goal that cannot be resolved
 * keeps its id as the label rather than vanishing: the session is still real,
 * and hiding it would lose the user's work.
 */
export function toDirectoryEntries(
  records: readonly CodingSessionRecord[],
  goalTitle: (goalId: string) => string | undefined,
): CodingSessionEntry[] {
  return records.map((record) => ({
    session_id: record.session_id,
    title: record.title,
    ...(record.untitled ? { untitled: true } : {}),
    ...(record.delegated ? { delegated: true } : {}),
    state: record.state,
    updated_at: record.updated_at,
    ...(record.goal_id === null
      ? {}
      : { goal_id: record.goal_id, goal_title: goalTitle(record.goal_id) ?? record.goal_id }),
  }));
}

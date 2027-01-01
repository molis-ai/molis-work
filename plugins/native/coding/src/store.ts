import { type PluginDatabase, type PluginDatabaseReader, type PluginDatabaseTransaction, type PluginActionClient, type PluginStartContext, OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration, type OverviewBackgroundTaskRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { finishCursorPage, type Page, type PageRequest, type InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { overviewRows, bindOwnerPluginAction, defineBackgroundTasksAction, pageWindow, sqlPlaceholders, type ActionHandlerBinding, type BackgroundTask, type BackgroundTaskCollection, type BackgroundTaskCommand, type BackgroundTaskPhrase } from "@molis-ai/molis-work-plugin-sdk";
import { codingErrors, sessionTitleFor } from "./words.js";
import { createCodingInputs, type CodingInputStore, CODING_INPUTS_SCHEMA_SQL, type codingInputPatch, writeInputsIn } from "./inputs.js";
import { stateFromStatus, type CodingSessionEntry, type CodingSessionState } from "./projection.js";
import type { CodingPlanDraft } from "./plans.js";
import type { nextConfiguration } from "./run-inputs.js";
import { defineErrorCodes, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_PLUGIN_ID } from "./contract.js";
import { t as uiText, tryUiText, type StateRingState, runStateText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";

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
  at: string;
}

/** The Coding session tables, as one current schema; Coding declares them, with the overview table, as its partition library (`CODING_DATABASE`). */
// Merged from saved-history.ts
export const codingStoreErrors = defineErrorCodes("coding", {
  session_busy: "conflict",
  session_unknown: "not_found",
  session_duplicate: "invalid",
  session_binding_conflict: "conflict",
  session_begun: "conflict",
  plan_conflict: "conflict",
  history_invalid: "invalid",
  history_changed: "conflict",
});
export const CODING_HISTORY_SCHEMA_SQL=`CREATE TABLE IF NOT EXISTS coding_saved_history (
 session_id TEXT NOT NULL REFERENCES coding_sessions(session_id) ON DELETE CASCADE,source_id TEXT NOT NULL,archive_json TEXT NOT NULL,
 PRIMARY KEY(session_id,source_id));`;
export function readCodingSavedHistory(db:PluginDatabaseReader,sessionId:string,localSource:string|null=null):string[] {
 return db.all('SELECT archive_json FROM coding_saved_history WHERE session_id=? AND (? IS NULL OR source_id<>?) ORDER BY source_id',[sessionId,localSource,localSource]).map(row=>String(row.archive_json));
}
/** A fresh branch already has completed rounds, even while its own first round is still to come.
 * The local flag says only that a snapshot is required. Only the runtime knows the source and the anchor. */
export function needsCodingHistory(row: Record<string, unknown>): boolean {
  return row.runtime_session_id != null && (row.state === "idle" ? row.has_inherited_rounds === 1 : ["done", "failed", "stopped", "cancelled"].includes(String(row.state)));
}
const historySources = (db: PluginDatabase, only?: string) => db.all(
  `SELECT session_id,runtime_id,runtime_session_id,state,has_inherited_rounds FROM coding_sessions WHERE runtime_session_id IS NOT NULL${only === undefined ? "" : " AND session_id=?"}`,
  only === undefined ? [] : [only]).filter(needsCodingHistory);

export const codingHistorySessions = (db: PluginDatabase): string[] => historySources(db).map(row => String(row.session_id));
/** Refresh derived exports through the execution owner, then recheck the original binding before storing. */
export async function refreshCodingSavedHistory(db:PluginDatabase,read:(runtimeId:string,runtimeSessionId:string)=>Promise<string>,authorize:()=>void,validate:(json:string)=>{sessionId:string},only?:string):Promise<void> {
 authorize();const rows=historySources(db,only);
 for(const row of rows){
  authorize();
  const json=await read(String(row.runtime_id),String(row.runtime_session_id));authorize();const source=validate(json).sessionId;
  if(source!==row.runtime_session_id)throw codingStoreErrors.history_invalid("Saved history source mismatch", { key: "common.error.invalid" });
  await db.transaction(transaction=>{
   authorize();const current=transaction.get('SELECT runtime_id,runtime_session_id FROM coding_sessions WHERE session_id=?',[row.session_id!]);
   if(!current||current.runtime_id!==row.runtime_id||current.runtime_session_id!==row.runtime_session_id)throw codingStoreErrors.history_changed("Session binding changed during export", { key: "coding.error.session-changed" });
   const old=transaction.get('SELECT archive_json FROM coding_saved_history WHERE session_id=? AND source_id=?',[row.session_id!,source]);
   if(old?.archive_json!==json)transaction.run('INSERT INTO coding_saved_history VALUES(?,?,?) ON CONFLICT(session_id,source_id) DO UPDATE SET archive_json=excluded.archive_json',[row.session_id!,source,json]);
   authorize();
  }, { before: async()=>authorize() });
 }
}

export const CODING_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS coding_sessions (
      session_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      untitled INTEGER NOT NULL DEFAULT 0 CHECK (untitled IN (0, 1)),
      state TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      goal_id TEXT,
      runtime_id TEXT NOT NULL,
      runtime_session_id TEXT,
      has_inherited_rounds INTEGER NOT NULL DEFAULT 0 CHECK (has_inherited_rounds IN (0, 1)),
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

export const sessionBegun = () => codingStoreErrors.session_begun("The session was used after it was made", { key: "coding.error.session-begun" });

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
async function notifyAfterWrite<T>(changed: (sessionId: string, indexed: boolean) => void, sessionId: string, write: Promise<T>, indexed = true): Promise<T> {
  const result = await write;
  changed(sessionId, indexed);
  return result;
}

/** Writes the session's overview row, or removes it when the list of background work has nothing to show for it, in the session's transaction. */
function syncOverviewRow(tx: PluginDatabaseTransaction, sessionId: string): void {
  const row = tx.get("SELECT session_id, runtime_session_id, title, untitled, state, updated_at, steps_json, background_json, archived FROM coding_sessions WHERE session_id = ?", [sessionId]);
  const session = row && Number(row.archived) === 0 ? backgroundSessionsOf([row])[0] : undefined;
  const rows = overviewRows(tx);
  if (!session) {
    rows.remove("background_task", sessionId);
    return;
  }
  rows.upsert("background_task", codingOverviewRow(session));
}

const UNSTARTED = `s.untitled = 1 AND s.state = 'idle' AND s.runtime_session_id IS NULL AND s.goal_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM coding_saved_history h WHERE h.session_id = s.session_id)`;

export class CodingSessionStore {
  readonly inputs: CodingInputStore;
  /**
   * `changed` hears of each committed change to a session's row, whichever call or background job made it; `indexed` says the change
   * reaches what search holds (its entry's revision is the row's time and state, session-source.ts).
   */
  constructor(private readonly db: PluginDatabase, private readonly changed: (sessionId: string, indexed: boolean) => void = () => {}) {
    this.inputs = createCodingInputs(db);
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
    const result = await this.db.transaction(tx => {
      const current = sessionIn(tx, projectId, id);
      if (current.archived || intentChanged && (current.updated_at !== record.updated_at || current.runtime_id !== record.runtime_id
        || current.runtime_session_id !== record.runtime_session_id || configurationIn(tx, id) !== previous)) {
        throw codingStoreErrors.session_busy("Session changed while saving the next mode", { key: "coding.error.session-changed" });
      }
      const savedInputs = inputs && writeInputsIn(tx, id, inputs.expected, inputs.value);
      if (configuration) writeConfigurationIn(tx, id, JSON.stringify(configuration));
      if (!indexed) return { session: current, savedInputs };
      tx.run("UPDATE coding_sessions SET title = ?, untitled = ?, updated_at = ? WHERE session_id = ?", [title ?? current.title, title === undefined && current.untitled ? 1 : 0, nextUpdatedAt(current.updated_at), id]);
      syncOverviewRow(tx, id);
      return { session: sessionIn(tx, projectId, id), savedInputs };
    }, { before: beforeEffect });
    if (indexed) this.changed(id, true);
    return result;
  }

  /** Saves the session's next-round settings on their own (no other row changes with them). */
  async saveConfiguration(beforeEffect: CodingBeforeEffect, sessionId: string, configuration: string): Promise<void> {
    await this.db.transaction(tx => writeConfigurationIn(tx, sessionId, configuration), { before: beforeEffect });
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
    return this.db.transaction(tx => {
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
    }, { before: beforeEffect });
  }

  async confirmPlan(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, draft: CodingPlanDraft,
    guard?: CodingWriteGuard): Promise<CodingPlanDraft> {
    return this.db.transaction(tx => {
      guard?.(tx);
      const result = tx.run("UPDATE coding_plan_drafts SET draft_json = ? WHERE session_id = ? AND revision = ?",
        [JSON.stringify(draft), sessionId, draft.revision]);
      if (Number(result.changes) !== 1) throw codingStoreErrors.plan_conflict("Plan revision changed before confirmation", { key: "coding.server.plan-changed-confirm" });
      return planIn(tx, projectId, sessionId)!;
    }, { before: beforeEffect });
  }

  async create(beforeEffect: CodingBeforeEffect, input: CreateCodingSessionInput): Promise<CodingSessionRecord> {
    return notifyAfterWrite(this.changed,input.session_id, this.db.transaction(tx => {
      if (tx.get("SELECT session_id FROM coding_sessions WHERE session_id = ?", [input.session_id])) {
        throw codingStoreErrors.session_duplicate(`Duplicate session: ${input.session_id}`, { key: "common.error.invalid" });
      }
      tx.run(`
        INSERT INTO coding_sessions
          (session_id, title, untitled, state, goal_id, runtime_id, runtime_session_id, created_at, updated_at)
        VALUES (?, ?, ?, 'idle', ?, ?, NULL, ?, ?)
      `, [input.session_id, input.title, input.untitled ? 1 : 0, input.goal_id ?? null, input.runtime_id, input.at, input.at]);
      return sessionIn(tx, input.project_id, input.session_id);
    }, { before: beforeEffect }));
  }

  /**
   * The row of a branch of `from`, under the runtime session it was made with: the same Goal and next-round settings, and a name of its own once it
   * has a round of its own. Where it came from is the platform's to say (`forked_from`), not kept here.
   */
  async branch(beforeEffect: CodingBeforeEffect, projectId: string, from: string, made: { session_id: string; runtime_session_id: string; at: string }): Promise<CodingSessionRecord> {
    return notifyAfterWrite(this.changed, made.session_id, this.db.transaction(tx => {
      const source = sessionIn(tx, projectId, from), configuration = configurationIn(tx, from);
      tx.run(`
        INSERT INTO coding_sessions
          (session_id, title, untitled, state, goal_id, runtime_id, runtime_session_id, has_inherited_rounds, created_at, updated_at)
        VALUES (?, '', 1, 'idle', ?, ?, ?, 1, ?, ?)
      `, [made.session_id, source.goal_id, source.runtime_id, made.runtime_session_id, made.at, made.at]);
      if (configuration !== null) writeConfigurationIn(tx, made.session_id, configuration);
      return sessionIn(tx, projectId, made.session_id);
    }, { before: beforeEffect }));
  }

  /** Takes back a session just made: only while its row is as it was made and nothing was written, planned or set in it. */
  async discard(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, updatedAt: string, guard: CodingWriteGuard): Promise<void> {
    await notifyAfterWrite(this.changed, sessionId, this.db.transaction(tx => {
      guard(tx);
      const record = sessionIn(tx, projectId, sessionId);
      const kept = ["coding_inputs", "coding_held_messages", "coding_plan_versions", "coding_next_configuration", "coding_saved_history"]
        .some(table => tx.get(`SELECT 1 FROM ${table} WHERE session_id = ?`, [sessionId]));
      if (kept || record.updated_at !== updatedAt || record.updated_at !== record.created_at || record.runtime_session_id !== null) throw sessionBegun();
      tx.run("DELETE FROM coding_sessions WHERE session_id = ?", [sessionId]);
      syncOverviewRow(tx, sessionId);
    }, { before: beforeEffect }));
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

  /** The conversations somebody began, newest first: what a list of them shows. */
  begun(projectId: string): CodingSessionRecord[] {
    return this.db.all(`SELECT s.* FROM coding_sessions s WHERE s.archived = 0 AND NOT (${UNSTARTED})
      ORDER BY s.updated_at DESC, s.session_id`).map(row => mapSession(row, projectId));
  }

  /** The ones nobody has begun: no name, no round, no goal. `words`: there is something written in it that was never sent. */
  unstarted(): Map<string, "empty" | "words"> {
    return new Map(this.db.all(`SELECT s.session_id, i.draft FROM coding_sessions s LEFT JOIN coding_inputs i ON i.session_id = s.session_id
      WHERE s.archived = 0 AND ${UNSTARTED}`)
      .map(row => [String(row.session_id), String(row.draft ?? "").trim() ? "words" : "empty"]));
  }

  /** The owner's directory one page at a time (50 unless asked); its cursor binds scope, archive choice and the ordering position. */
  page(projectId: string, archived: boolean, request: PageRequest): Page<CodingSessionRecord> {
    const invalidPage = (reason: "page_size" | "cursor"): never => {
      throw codingStoreErrors.session_unknown(
        reason === "page_size" ? "Invalid session page size" : "Invalid session directory cursor",
        { key: "common.error.not-found" },
      );
    };
    let decodedCursor: string | null | undefined = request.cursor;
    if (typeof decodedCursor === "string") {
      try { decodedCursor = decodeURIComponent(decodedCursor); } catch { invalidPage("cursor"); }
    }
    const { size, after } = pageWindow(
      decodedCursor === request.cursor ? request : { ...request, cursor: decodedCursor },
      50,
      (raw): [string, string] | null => Array.isArray(raw) && raw.length === 4 && raw[0] === projectId && raw[1] === archived
        && typeof raw[2] === "string" && typeof raw[3] === "string" && raw[2] && raw[3]
        ? [raw[2], raw[3]] : null,
      invalidPage,
    );
    const rows = this.db.all(`SELECT * FROM coding_sessions WHERE archived = ?
      ${after ? "AND (updated_at < ? OR (updated_at = ? AND session_id > ?))" : ""}
      ORDER BY updated_at DESC, session_id LIMIT ?`, [archived ? 1 : 0,
      ...(after ? [after[0], after[0], after[1]] : []), size + 1]).map(row => mapSession(row, projectId));
    return finishCursorPage(rows, size, last => encodeURIComponent(JSON.stringify([projectId, archived, last.updated_at, last.session_id])));
  }

  /** The sessions the person may have to come back to, newest first (the Home's background tasks, `home-background.ts`). */
  backgroundSessions(): CodingBackgroundSession[] {
    return backgroundSessionsOf(this.db.all(`SELECT session_id, runtime_id, runtime_session_id, title, untitled, state, updated_at, steps_json, background_json FROM coding_sessions
      WHERE archived = 0 AND (state IN (${sqlPlaceholders(CODING_ACTIVE_STATES.length)}) OR steps_json IS NOT NULL OR background_json IS NOT NULL)
      ORDER BY updated_at DESC, session_id`, [...CODING_ACTIVE_STATES]));
  }

  /** Record who holds the session's unfinished plan steps; null when none are open. Not a change to the session. */
  async setSteps(beforeEffect: CodingBeforeEffect, sessionId: string, steps: CodingStepHolders | null): Promise<void> {
    await notifyAfterWrite(this.changed,sessionId, this.db.transaction(tx => {
      tx.run("UPDATE coding_sessions SET steps_json = ? WHERE session_id = ?", [steps ? JSON.stringify(steps) : null, sessionId]);
      syncOverviewRow(tx, sessionId);
    }, { before: beforeEffect }), false);
  }

  /** Record the background commands the session has running; null when none. Not a change to the session. */
  async setBackground(beforeEffect: CodingBeforeEffect, sessionId: string, running: CodingRunningCommand[] | null): Promise<void> {
    await notifyAfterWrite(this.changed,sessionId, this.db.transaction(tx => {
      tx.run("UPDATE coding_sessions SET background_json = ? WHERE session_id = ?", [running?.length ? JSON.stringify(running) : null, sessionId]);
      syncOverviewRow(tx, sessionId);
    }, { before: beforeEffect }), false);
  }

  backgroundOf(sessionId: string): CodingRunningCommand[] | null {
    const row = this.db.get("SELECT background_json FROM coding_sessions WHERE session_id = ?", [sessionId]);
    return typeof row?.background_json === "string" ? JSON.parse(row.background_json) as CodingRunningCommand[] : null;
  }

  stepsOf(sessionId: string): CodingStepHolders | null {
    const row = this.db.get("SELECT steps_json FROM coding_sessions WHERE session_id = ?", [sessionId]);
    return typeof row?.steps_json === "string" ? JSON.parse(row.steps_json) as CodingStepHolders : null;
  }

  /** Returning the current record skips the row writes. The committed call still notifies its listeners. */
  private updateSession(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string,
    change: (tx: PluginDatabaseTransaction, record: CodingSessionRecord) => CodingSessionRecord | void,
    guard?: CodingWriteGuard): Promise<CodingSessionRecord> {
    return notifyAfterWrite(this.changed, sessionId, this.db.transaction(tx => {
      guard?.(tx);
      const record = sessionIn(tx, projectId, sessionId);
      const unchanged = change(tx, record);
      if (unchanged) return unchanged;
      syncOverviewRow(tx, sessionId);
      return sessionIn(tx, projectId, sessionId);
    }, { before: beforeEffect }));
  }

  async setState(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, state: CodingSessionState, at: string, guard?: CodingWriteGuard): Promise<CodingSessionRecord> {
    return this.updateSession(beforeEffect, projectId, sessionId, tx => {
      tx.run("UPDATE coding_sessions SET state = ?, updated_at = ? WHERE session_id = ?", [state, at, sessionId]);
    }, guard);
  }

  /** Record a passive projection of the session's state without altering `updated_at`. Skips when `shouldWrite` returns false or the state already matches. */
  async setObservedState(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, state: CodingSessionState,
    shouldWrite?: (current: CodingSessionRecord) => boolean): Promise<CodingSessionRecord> {
    let wrote = false;
    const result = await this.db.transaction(tx => {
      const current = sessionIn(tx, projectId, sessionId);
      if (current.state === state || shouldWrite && !shouldWrite(current)) return current;
      tx.run("UPDATE coding_sessions SET state = ? WHERE session_id = ?", [state, sessionId]);
      syncOverviewRow(tx, sessionId);
      wrote = true;
      return sessionIn(tx, projectId, sessionId);
    }, { before: beforeEffect });
    if (wrote) this.changed(sessionId, true);
    return result;
  }

  /**
   * A round has started: the session shows as running, and if still untitled takes `renameTo` as its name. One
   * transaction, so the directory never shows the new name beside the old state.
   */
  async roundStarted(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, at: string,
    renameTo: string | null): Promise<CodingSessionRecord> {
    return this.updateSession(beforeEffect, projectId, sessionId, (tx, record) => {
      if (renameTo !== null && record.untitled) tx.run("UPDATE coding_sessions SET title = ?, untitled = 0 WHERE session_id = ?", [renameTo, sessionId]);
      tx.run("UPDATE coding_sessions SET state = 'running', updated_at = ? WHERE session_id = ?", [at, sessionId]);
    });
  }

  /** Names the session; with `onlyIfUntitled`, only while it is still untitled (checked in the write's own transaction), else it is left as it is. */
  async rename(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, title: string, at: string,
    options?: { readonly onlyIfUntitled?: boolean }): Promise<CodingSessionRecord> {
    return this.updateSession(beforeEffect, projectId, sessionId, (tx, record) => {
      if (options?.onlyIfUntitled && !record.untitled) return record;
      tx.run("UPDATE coding_sessions SET title = ?, untitled = 0, updated_at = ? WHERE session_id = ?", [title, at, sessionId]);
    });
  }

  async archive(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, at: string, guard?: CodingWriteGuard, archived = true): Promise<CodingSessionRecord> {
    return this.updateSession(beforeEffect, projectId, sessionId, (tx, record) => {
      // Archiving an archived session (or restoring an active one) is refused, never a silent success.
      if (record.archived === archived) throw codingStoreErrors.session_unknown("Session already has the requested archive state", { key: archived ? "coding.error.already-archived" : "coding.error.not-archived" });
      tx.run("UPDATE coding_sessions SET archived = ?, updated_at = ? WHERE session_id = ?", [archived ? 1 : 0, at, sessionId]);
    }, guard);
  }

  /** Attaching a Goal is optional and reversible; passing null detaches. */
  async setGoal(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, goalId: string | null, at: string,
    guard?: CodingWriteGuard): Promise<CodingSessionRecord> {
    return this.updateSession(beforeEffect, projectId, sessionId, tx => {
      tx.run("UPDATE coding_sessions SET goal_id = ?, updated_at = ? WHERE session_id = ?", [goalId, at, sessionId]);
    }, guard);
  }

  async setRuntimeSession(beforeEffect: CodingBeforeEffect, projectId: string, sessionId: string, runtimeSessionId: string, at: string): Promise<CodingSessionRecord> {
    return this.updateSession(beforeEffect, projectId, sessionId, (tx, record) => {
      if (typeof runtimeSessionId !== "string" || !runtimeSessionId.trim() || record.runtime_session_id !== null && record.runtime_session_id !== runtimeSessionId)
        throw codingStoreErrors.session_binding_conflict("Runtime session binding is immutable", { key: "common.error.conflict" });
      if (record.runtime_session_id === runtimeSessionId) return record;
      tx.run("UPDATE coding_sessions SET runtime_session_id = ?, updated_at = ? WHERE session_id = ?", [runtimeSessionId, at, sessionId]);
    });
  }
}

/** Session states in which a round is under way or waits on the person. */
export const CODING_ACTIVE_STATES = ["running", "paused", "waiting-answer", "waiting-approval", "reconcile-required", "queued"] as const satisfies readonly CodingSessionState[];

/** A session the person may have to come back to, as the list of background work shows it. */
export interface CodingBackgroundSession {
  session_id: string;
  runtime_id: string;
  runtime_session_id?: string;
  title: string;
  untitled?: true;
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
    sessions.push({ session_id: String(row.session_id), runtime_id: String(row.runtime_id), title: String(row.title), ...(Number(row.untitled) === 1 ? { untitled: true as const } : {}), state, updated_at: String(row.updated_at), active,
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
    state: record.state,
    updated_at: record.updated_at,
    ...(record.goal_id === null
      ? {}
      : { goal_id: record.goal_id, goal_title: goalTitle(record.goal_id) ?? record.goal_id }),
  }));
}

// Merged from session-notice.ts
/**
 * Tells open Coding pages that one session changed (and, when named, the background-work overview and search): its row was written,
 * or its round or a subagent of it moved in the Agent Host. After a stop or revocation the service refuses, and no page reads again (C-09).
 */
export function tellSessionChanged(context: Pick<PluginStartContext, "services">, sessionId: string, topics: readonly InvalidateTopic[] = ["self"]): void {
  try { context.services?.ui.invalidate({ topics, subjects: [{ kind: "coding_session", id: sessionId }] }); }
  catch { /* No page of a stopped installation reads again. */ }
}

// Merged from database.ts
/**
 * Coding's own library in each partition (`<partition>/libraries/<plugin_uuid>.db`, `databases.partition`): the sessions, their plan drafts,
 * saved histories and open questions. Only this plugin reads and writes them; deleting a project takes the whole file. The platform's
 * overview table sits beside the sessions and is written in the same transaction as the session it sums up (`store.ts`).
 */
export const CODING_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "coding.project-deletion.data" }, order: 75 },
  version: 1,
  schema: `${CODING_SCHEMA_SQL}
    -- The platform's overview table (specs/unified-partition-plugins §6.1): one background_task row per session with work to show.
    ${OVERVIEW_TABLE_SQL}
  `,
  read_permission: "storage:private",
  write_permission: "storage:private",
};

// Merged from home-background.ts
const PENDING_REVIEW_SESSIONS_PER_QUERY = 500;

/**
 * Coding's part of the table of background tasks (PG-043, S-49, specs/work-line §6): the Host asks this query in every open
 * project and shows what it answers; it knows nothing about Coding. The sessions come from the recorded states Coding keeps
 * current while a round runs, so nothing here calls a model or writes, and only a session to be checked first is asked for at its
 * runtime (`stillToCheck`). A session is the event its rounds are done for, so each row serves its own session.
 */
const rawCodingBackgroundTasks = defineBackgroundTasksAction("coding.background.tasks", ["coding_session"], "Coding 后台任务", ["artifact:read"]);
export const codingBackgroundTasks = { ...rawCodingBackgroundTasks, action: { ...rawCodingBackgroundTasks.action, owner_only: true as const, title_text: { key: "coding.action.background-tasks.title" }, description: "Read active or waiting Coding session states in this project for the background tasks list.", description_text: { key: "coding.action.background-tasks.description" } } };

/** The states of a session whose round is under way or waiting. */
const STANDING: ReadonlySet<string> = new Set(["running", "paused", "waiting-answer", "waiting-approval", "reconcile-required", "queued"]);
export const codingStanding = (state: string) => STANDING.has(state) ? runStateText(state) : undefined;
/** The standings in which the session waits on the person, not on the model. */
const WAITING = new Set(["paused", "waiting-answer", "waiting-approval", "reconcile-required", "queued"]);
/** The standings in which a round would go on by itself or once the person answers. One whose write is to be checked has come to its end. */
const UNDER_WAY: ReadonlySet<string> = new Set(["running", "paused", "waiting-answer", "waiting-approval", "queued"]);
/** The state ring's value for each standing; a round that ended with steps still held shows as ended. */
export const CODING_RING: Readonly<Record<string, StateRingState>> = { running: "running", paused: "paused", "waiting-answer": "answer", "waiting-approval": "approval", "reconcile-required": "verify", queued: "queued" };

/**
 * The session's row in the partition's overview (specs/unified-partition-plugins §6.1「主库摘要表」, V17, batch 108), written by the store in
 * the same transaction as the session: the ring's state, whether it waits on the person, and where it opens. The step words, the stop
 * commands and the held reviews are not in it; opening the row reads them in the project. A round recorded as under way before the Home
 * started again was cut off: the overview reads that from the row's time, as it does for every plugin's rows.
 */
export function codingOverviewRow(session: CodingBackgroundSession): OverviewBackgroundTaskRow {
  const mine = session.steps?.mine ?? 0;
  const title = (session.untitled ? tryUiText("coding.session.new-title") : session.title.trim() || tryUiText("coding.session.untitled")) || session.session_id;
  return { row_id: session.session_id, title, state: mine && session.state !== "running" ? "answer" : CODING_RING[session.state] ?? "round-ended",
    waiting: WAITING.has(session.state) || mine > 0, updated_at: session.updated_at,
    ...(/^[A-Za-z0-9._:-]{1,200}$/.test(session.session_id) ? { open: { surface: CODING_PLUGIN_ID, id: session.session_id } } : {}) };
}

/**
 * `startedAt` is when the Home process started. A round does not survive that: one recorded as under way before then was cut off, so
 * its session is really waiting to be checked, and opening it shows what happened. Stopping and starting Coding again does not cut a
 * round: that stops only this activation's background jobs (a round's follower among them, PG-038, S-52) while the round stays in the
 * Home-level agent host, so an activation that started later says nothing about a round (plugin.ts takes the process's start). A queued
 * round has not started, so it was not cut off.
 */
function codingBackgroundTasksOf(sessions: readonly CodingBackgroundSession[], startedAt: string, reviewIds: ReadonlyMap<string, string[]>): BackgroundTask[] {
  return sessions.map(session => {
    const beforeRestart = session.active && !["reconcile-required", "queued"].includes(session.state) && session.updated_at < startedAt;
    const mine = session.steps?.mine ?? 0, subtasks = session.steps?.subtasks ?? 0, unowned = session.steps?.unowned ?? 0;
    // A step the person holds waits on them even after the round ended.
    const shown = beforeRestart ? "reconcile-required" : session.state;
    const holders: BackgroundTaskPhrase[] = [...mine ? [{ text: uiText.text("coding.home-background.n-steps-with-you", { n: mine }) }] : [], ...subtasks ? [{ text: uiText.text("coding.home-background.n-steps-with-subtasks", { n: subtasks }) }] : [],
      ...unowned ? [{ text: uiText.text("coding.home-background.n-unclaimed-steps", { n: unowned }) }] : []];
    const ended = holders.length || session.commands?.length ? uiText.text("coding.home-background.the-round-ended") : session.state;
    const subject = { kind: "coding_session", id: session.session_id };
    const agentSession = shown === "waiting-approval" ? session.runtime_session_id : undefined;
    const ids = agentSession ? reviewIds.get(agentSession) : undefined;
    const title = sessionTitleFor(session);
    return { subject, title, state: mine && shown !== "running" ? "answer" : CODING_RING[shown] ?? "round-ended", updated_at: session.updated_at,
      waiting: !beforeRestart && (WAITING.has(session.state) || mine > 0),
      step: { text: beforeRestart ? uiText.text("coding.home-background.this-did-not-finish-before-the-service") : codingStanding(session.state) ?? ended }, details: holders,
      executor: { kind: "plugin", label: uiText.text("coding.directory.name") }, serves: [subject], scope: "project",
      // Stopping one is the same reviewed stop the session's own panel offers, as Coding's own action.
      commands: (session.commands ?? []).map(command => ({ role: "stop", action: { capability_id: "coding.background.stop" },
        input: { session_id: session.session_id, task_id: command.task_id }, summary: command.summary }) as BackgroundTaskCommand).concat(
        // Steps that are only left over are not under way: the session keeps them for when the person goes on.
        !beforeRestart && UNDER_WAY.has(session.state) || session.updated_at >= startedAt && (session.commands?.length || subtasks)
          ? [{ role: "end", action: { capability_id: "coding.sessions.end" }, input: { session_id: session.session_id }, summary: uiText.text("coding.action.sessions-end.title") }] : []),
      decisions: [],
      ...(agentSession && ids?.length ? { held_reviews: { session_id: agentSession, ids } } : {}),
      open: { kind: "item", surface: CODING_PLUGIN_ID, id: session.session_id, title: title || uiText.text("coding.home-background.open-session"), label: uiText.text("coding.home-background.open-session") } };
  });
}

/** Read all waiting sessions through the review owner's batched lookup. */
export async function pendingReviewsBySession(waiting: readonly string[], read: (sessions: string[]) => Promise<{ session_id: string; ids: string[] }[]>) {
  const reviews = new Map<string, string[]>();
  for (let first = 0; first < waiting.length; first += PENDING_REVIEW_SESSIONS_PER_QUERY) {
    const batch = await read(waiting.slice(first, first + PENDING_REVIEW_SESSIONS_PER_QUERY));
    for (const { session_id, ids } of batch) reviews.set(session_id, ids);
  }
  return reviews;
}

/**
 * What became of a write nobody knew the outcome of is said on a card of the Host's, and the recorded state follows within seconds. The person has
 * just answered: such a session is asked for as it stands now, so that it stops waiting for them with the answer. Unread, it keeps what is recorded.
 */
async function stillToCheck(rows: CodingBackgroundSession[], actions: PluginActionClient | undefined): Promise<CodingBackgroundSession[]> {
  const toCheck = rows.filter(row => row.state === "reconcile-required" && row.runtime_session_id), now = new Map<string, CodingSessionState>();
  for (const runtime_id of actions ? new Set(toCheck.map(row => row.runtime_id)) : []) {
    const ids = toCheck.flatMap(row => row.runtime_id === runtime_id ? [row.runtime_session_id!] : []);
    const read = await actions!.invoke(agentHostCapabilities.readSessionStatuses, [runtime_id, ids]).catch(() => []);
    for (const status of read) now.set(status.session_id, stateFromStatus(status));
  }
  return rows.flatMap(row => {
    const state = toCheck.includes(row) && now.get(row.runtime_session_id!) || row.state, active = (CODING_ACTIVE_STATES as readonly string[]).includes(state);
    return active || row.steps?.mine || row.commands?.length ? [{ ...row, state, active }] : [];
  });
}

export function codingBackgroundTasksHandler(context: PluginStartContext, sessions: CodingSessionStore, startedAt: string): ActionHandlerBinding {
  return bindOwnerPluginAction(context, codingBackgroundTasks, async (): Promise<BackgroundTaskCollection> => {
    const actions = context.services?.actions, rows = await stillToCheck(sessions.backgroundSessions(), actions);
    const waiting = rows.flatMap(row => row.state === "waiting-approval" && row.updated_at >= startedAt && row.runtime_session_id ? [row.runtime_session_id] : []);
    if (waiting.length && !actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
    const reviews = actions
      ? await pendingReviewsBySession(waiting, batch => actions.invoke(agentHostCapabilities.listPendingReviewIds, [batch]))
      : new Map<string, string[]>();
    return { source: { surface: CODING_PLUGIN_ID, title: uiText.text("coding.directory.name"), icon: "code" },
      tasks: codingBackgroundTasksOf(rows, startedAt, reviews) };
  });
}

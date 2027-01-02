import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataDeclaration } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type {
  ExternalSessionActivity,
  ExternalSessionControlMessage,
  ExternalSessionFollowView,
  ExternalSessionHandoffView,
  ExternalSessionListInput,
  ExternalSessionSourceReason,
  ExternalSessionSourceState,
} from "@molis-ai/molis-work-contracts/services/sessions";
import {
  homeSqlitePath, openHomeBlockDatabase, homeTransaction, type HomeTables, type HomeDatabaseResult,
} from "@molis-ai/molis-work-storage";
import {
  expandHomeRelativePath,
  normalizeHomeRelativePath,
  workspaceDirectoryKeyForPath,
  type DerivedDirectoryEvaluation,
  type SessionDirectoryIdentity,
} from "./attribution.js";
import type { SessionPermissionsPort, SessionProjectSnapshot } from "./ports.js";
import { SessionsDecisionStore, parseStringArray } from "./store-decisions.js";

export {
  SESSIONS_SCOPE_CAPABILITY_PREFIX,
  SessionsDecisionStore,
  materializeSuggestion,
  parseSessionScopeCapability,
  sessionScopeCapability,
  type AggregatedProjectSessionGroup,
  type StoredProjectAiReadRow,
  type StoredSuggestionRow,
} from "./store-decisions.js";

/** The Home store of external AI tool sessions in the unified `home` block (`<Home>/home/home.db`, SLIM-05). */

const EXTERNAL_SESSIONS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS external_sessions (
    session_key TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL,
    location_key TEXT NOT NULL,
    native_id TEXT NOT NULL,
    seen_via TEXT NOT NULL,
    title TEXT,
    directory_key TEXT,
    directory_path TEXT,
    activity TEXT NOT NULL DEFAULT 'unknown',
    return_target_kind TEXT,
    return_target_label TEXT,
    reported_project_id TEXT,
    last_activity_at TEXT NOT NULL,
    forked_from TEXT,
    gone_at TEXT,
    seen_in_scan INTEGER NOT NULL DEFAULT 0,
    subagent INTEGER NOT NULL DEFAULT 0,
    record_revision INTEGER NOT NULL DEFAULT 0,
    passed_at TEXT,
    UNIQUE (entry_id, location_key, native_id)
  );
  CREATE INDEX IF NOT EXISTS external_sessions_activity_idx
    ON external_sessions (last_activity_at DESC, session_key ASC);
  CREATE INDEX IF NOT EXISTS external_sessions_directory_idx
    ON external_sessions (directory_key, last_activity_at DESC, session_key ASC);
  CREATE INDEX IF NOT EXISTS external_sessions_reported_idx
    ON external_sessions (reported_project_id, last_activity_at DESC, session_key ASC);
  CREATE INDEX IF NOT EXISTS external_sessions_source_idx
    ON external_sessions (entry_id, location_key);
  CREATE TABLE IF NOT EXISTS session_folders (
    directory_key TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    kind TEXT NOT NULL,
    realpath_verified INTEGER NOT NULL,
    repository_key TEXT,
    worktree_relative TEXT,
    derived_project_id TEXT,
    evidence_kind TEXT,
    evidence_path TEXT,
    candidates TEXT NOT NULL,
    directory_digest TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS session_folders_project_idx
    ON session_folders (derived_project_id);
  CREATE TABLE IF NOT EXISTS session_sources (
    entry_id TEXT NOT NULL,
    location_key TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    progress_cursor TEXT,
    progress_read INTEGER NOT NULL DEFAULT 0,
    progress_total INTEGER,
    session_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    checked_at TEXT NOT NULL,
    PRIMARY KEY (entry_id, location_key)
  );
  CREATE TABLE IF NOT EXISTS session_attributions (
    session_key TEXT PRIMARY KEY,
    decision TEXT NOT NULL,
    project_id TEXT,
    previous_decision TEXT NOT NULL DEFAULT 'clear',
    previous_project_id TEXT,
    revision INTEGER NOT NULL,
    decided_by TEXT NOT NULL,
    decided_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS session_attributions_project_idx
    ON session_attributions (project_id);
  CREATE TABLE IF NOT EXISTS session_filing_suggestions (
    session_key TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    project_id TEXT,
    alternatives TEXT NOT NULL,
    reason TEXT NOT NULL,
    reason_code TEXT,
    evidence TEXT NOT NULL,
    input_digest TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_control_messages (
    message_id TEXT PRIMARY KEY,
    session_key TEXT NOT NULL,
    text TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS session_control_messages_session_idx
    ON session_control_messages (session_key, created_at);
  CREATE TABLE IF NOT EXISTS session_handoffs (
    handoff_id TEXT PRIMARY KEY,
    session_key TEXT NOT NULL,
    stage TEXT NOT NULL,
    record TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS session_handoffs_session_idx
    ON session_handoffs (session_key, created_at DESC);
  CREATE TABLE IF NOT EXISTS session_follows (
    project_id TEXT PRIMARY KEY,
    following INTEGER NOT NULL,
    since TEXT NOT NULL,
    checked_at TEXT
  );
  CREATE TABLE IF NOT EXISTS session_news (
    session_key TEXT PRIMARY KEY,
    skipped INTEGER NOT NULL,
    cursor TEXT,
    read_revision INTEGER,
    read_at TEXT,
    total INTEGER NOT NULL,
    new_count INTEGER NOT NULL,
    new_from TEXT,
    last_position TEXT,
    changed_at TEXT,
    ended INTEGER,
    lost_at TEXT
  );
  CREATE TABLE IF NOT EXISTS session_sent_messages (
    message_id TEXT PRIMARY KEY,
    session_key TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

export const EXTERNAL_SESSIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/sessions",
  schema: EXTERNAL_SESSIONS_SCHEMA,
  forgetProject: {
    id: "external-sessions",
    label: { key: "workbench.project-deletion.external-sessions" },
    forget: (db, projectId) => clearExternalSessionsProjectRows(db, projectId),
  },
};

/**
 * Deletes suggestions pointing at a removed project (contract-design §8.5), the handoffs made in it, with what they carried, and
 * the word that its sessions are followed.
 * Project AI read grants live in `UnifiedPermissionService` (`permission_grants`, cleared via UPS); `session_attributions` is
 * deliberately preserved so a session the person filed there waits for them to file it again, and no rule does it.
 * Callers must invoke inside an active transaction (`store.inTransaction` or `clearExternalSessionsProjectFile`).
 */
export function clearExternalSessionsProjectRows(db: DatabaseSync, projectId: string): void {
  db.prepare("DELETE FROM session_handoffs WHERE json_extract(record, '$.project_id') = ?").run(projectId);
  db.prepare("DELETE FROM session_follows WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM session_filing_suggestions WHERE project_id = ?").run(projectId);
  const rows = db.prepare("SELECT session_key, alternatives FROM session_filing_suggestions").all() as Array<{ session_key: string; alternatives: string }>;
  const remove = db.prepare("DELETE FROM session_filing_suggestions WHERE session_key = ?");
  for (const row of rows) {
    try {
      const alternatives = JSON.parse(row.alternatives) as unknown;
      if (Array.isArray(alternatives) && alternatives.includes(projectId)) remove.run(row.session_key);
    } catch {
      remove.run(row.session_key);
    }
  }
}

export function clearExternalSessionsProjectFile(home: string, projectId: string): void {
  if (!existsSync(homeSqlitePath(home, EXTERNAL_SESSIONS_HOME_TABLES.block))) return;
  const db = openHomeBlockDatabase(home, EXTERNAL_SESSIONS_HOME_TABLES);
  try {
    homeTransaction(db, () => clearExternalSessionsProjectRows(db, projectId), EXTERNAL_SESSIONS_HOME_TABLES.owner);
  } finally {
    db.close();
  }
}

export const sessionsProjectData: ProjectDataDeclaration = {
  label: { key: "workbench.project-deletion.external-sessions" },
  purge(home, projectId) {
    clearExternalSessionsProjectFile(home, projectId);
  },
};

export interface StoredExternalSessionRow {
  session_key: string;
  entry_id: ExternalToolId;
  location_key: string;
  native_id: string;
  seen_via: ExternalToolId[];
  title: string | null;
  directory_key: string | null;
  directory_path: string | null;
  activity: ExternalSessionActivity;
  return_target: { kind: "command" | "url"; label: string } | null;
  reported_project_id: string | null;
  last_activity_at: string;
  forked_from: string | null;
  /** A subagent's trajectory, kept with the session it belongs to (`forked_from`); the list and the search leave it out. */
  subagent?: true;
  gone_at: string | null;
  /** Grows whenever its record was found changed. */
  record_revision?: number;
  /** When a pass over its source last came by it; its activity and `last_activity_at` are as of then. */
  passed_at?: string | null;
}

export interface StoredDirectoryRow {
  directory_key: string;
  path: string;
  kind: "session" | "workspace";
  realpath_verified: boolean;
  repository_key: string | null;
  worktree_relative: string | null;
  derived_project_id: string | null;
  evidence_kind: "directory" | "repository" | null;
  evidence_path: string | null;
  candidates: string[];
  directory_digest: string;
}

export interface StoredSourceRow {
  entry_id: ExternalToolId;
  location_key: string;
  state: ExternalSessionSourceState;
  reason: ExternalSessionSourceReason | null;
  progress_cursor: string | null;
  progress_read: number;
  progress_total: number | null;
  session_count: number;
  skipped_count: number;
  completed_at: string | null;
  checked_at: string;
}

/** A project whose sessions the person follows, or followed until they stopped. */
export interface StoredFollow {
  project_id: string;
  following: boolean;
  /** When they first turned it on: a session first read later is news from there. */
  since: string;
  /** When the sessions were last looked at. */
  checked_at: string | null;
}

/** How far a session has been read for news, and how much of it the person has not seen. Counts and places, never what was said. */
export interface StoredNews {
  session_key: string;
  skipped: boolean;
  /** The adapter's own word for how far it read; null before the first read. */
  cursor: string | null;
  /** The session's `record_revision` when it was read, and when that was. */
  read_revision: number | null;
  read_at: string | null;
  /** Every message counted since it is followed. It only grows, so a wait can tell what came after it began. */
  total: number;
  new_count: number;
  new_from: string | null;
  last_position: string | null;
  /** When the last of them was said. */
  changed_at: string | null;
  /** Whether the record says its last turn is over; null when it cannot say. */
  ended: boolean | null;
  lost_at: string | null;
}

const parseNews = (raw: Record<string, unknown>): StoredNews => ({ ...raw, skipped: raw.skipped === 1, ended: raw.ended === null ? null : raw.ended === 1 }) as StoredNews;

export function parseSessionRow(raw: Record<string, unknown>): StoredExternalSessionRow {
  const rtKind = raw.return_target_kind;
  const rtLabel = raw.return_target_label;
  return {
    session_key: String(raw.session_key),
    entry_id: String(raw.entry_id) as ExternalToolId,
    location_key: String(raw.location_key),
    native_id: String(raw.native_id),
    seen_via: parseStringArray(raw.seen_via) as ExternalToolId[],
    title: typeof raw.title === "string" ? raw.title : null,
    directory_key: typeof raw.directory_key === "string" ? raw.directory_key : null,
    directory_path: typeof raw.directory_path === "string" ? raw.directory_path : null,
    activity: raw.activity === "running" || raw.activity === "idle" ? raw.activity : "unknown",
    return_target: (rtKind === "command" || rtKind === "url") && typeof rtLabel === "string" ? { kind: rtKind, label: rtLabel } : null,
    reported_project_id: typeof raw.reported_project_id === "string" ? raw.reported_project_id : null,
    last_activity_at: String(raw.last_activity_at),
    forked_from: typeof raw.forked_from === "string" ? raw.forked_from : null,
    ...(raw.subagent === 1 ? { subagent: true as const } : {}),
    gone_at: typeof raw.gone_at === "string" ? raw.gone_at : null,
    record_revision: Number(raw.record_revision),
    passed_at: typeof raw.passed_at === "string" ? raw.passed_at : null,
  };
}

function parseDirectoryRow(raw: Record<string, unknown>): StoredDirectoryRow {
  return {
    directory_key: String(raw.directory_key),
    path: String(raw.path),
    kind: raw.kind === "workspace" ? "workspace" : "session",
    realpath_verified: Number(raw.realpath_verified) === 1,
    repository_key: typeof raw.repository_key === "string" ? raw.repository_key : null,
    worktree_relative: typeof raw.worktree_relative === "string" ? raw.worktree_relative : null,
    derived_project_id: typeof raw.derived_project_id === "string" ? raw.derived_project_id : null,
    evidence_kind: raw.evidence_kind === "directory" || raw.evidence_kind === "repository" ? raw.evidence_kind : null,
    evidence_path: typeof raw.evidence_path === "string" ? raw.evidence_path : null,
    candidates: parseStringArray(raw.candidates),
    directory_digest: String(raw.directory_digest ?? ""),
  };
}

function parseSourceRow(raw: Record<string, unknown>): StoredSourceRow {
  return {
    entry_id: String(raw.entry_id) as ExternalToolId,
    location_key: String(raw.location_key),
    state: String(raw.state) as ExternalSessionSourceState,
    reason: typeof raw.reason === "string" ? (raw.reason as ExternalSessionSourceReason) : null,
    progress_cursor: typeof raw.progress_cursor === "string" ? raw.progress_cursor : null,
    progress_read: Number(raw.progress_read ?? 0),
    progress_total: typeof raw.progress_total === "number" ? raw.progress_total : null,
    session_count: Number(raw.session_count ?? 0),
    skipped_count: Number(raw.skipped_count ?? 0),
    completed_at: typeof raw.completed_at === "string" ? raw.completed_at : null,
    checked_at: String(raw.checked_at),
  };
}

function normalizeWorkspacePath(filePath: string, normHome: string, realHome: string): string {
  const viaNorm = normalizeHomeRelativePath(filePath, normHome);
  return viaNorm !== filePath || realHome === normHome ? viaNorm : normalizeHomeRelativePath(filePath, realHome);
}

function readWorkspaceCache(db: DatabaseSync, normHome: string, realHome: string): Map<string, SessionDirectoryIdentity | null> {
  const rows = db.prepare("SELECT * FROM session_folders WHERE kind = 'workspace'").all() as Record<string, unknown>[];
  const map = new Map<string, SessionDirectoryIdentity | null>();
  for (const raw of rows) {
    const parsed = parseDirectoryRow(raw);
    const storedCanonical = parsed.evidence_path ?? parsed.path;
    const identity: SessionDirectoryIdentity | null = parsed.realpath_verified
      ? {
          real_path: expandHomeRelativePath(parsed.path, realHome),
          repository_key: parsed.repository_key,
          worktree_relative: parsed.worktree_relative,
        }
      : null;
    map.set(expandHomeRelativePath(storedCanonical, normHome), identity);
    if (storedCanonical.startsWith("$MOLIS_HOME") && realHome !== normHome) {
      map.set(expandHomeRelativePath(storedCanonical, realHome), identity);
    }
  }
  return map;
}

/** Runtime bindings are advisory. A native id seen at two local locations cannot identify either session. */
const ATTRIBUTION_CTE = `
  catalog_project_ids(id) AS (SELECT value FROM json_each($projects)),
  bindings AS MATERIALIZED (
    SELECT value->>'stable_work_context_id' AS native_id, value->>'runtime_id' AS runtime_id,
      value->>'project_id' AS project_id, value->>'updated_at' AS updated_at, key AS ordinal
    FROM json_each($bindings) WHERE value->>'project_id' IN catalog_project_ids
  ),
  attributed AS (
    SELECT s.*, CASE WHEN a.decision = 'project' THEN (SELECT id FROM catalog_project_ids WHERE id = a.project_id)
      WHEN a.decision = 'leave_unfiled' THEN NULL
      WHEN d.derived_project_id IS NOT NULL THEN (SELECT id FROM catalog_project_ids WHERE id = d.derived_project_id) END AS filed,
      CASE WHEN COALESCE(a.decision, 'clear') = 'clear' AND json_array_length(COALESCE(d.candidates, '[]')) < 2
        AND s.location_key GLOB 'local:*' THEN (
        SELECT b.project_id FROM bindings b WHERE b.native_id = s.native_id
          AND (b.runtime_id = s.entry_id OR b.runtime_id IN (SELECT value FROM json_each(s.seen_via)))
          AND NOT EXISTS (SELECT 1 FROM external_sessions other WHERE other.entry_id = s.entry_id
            AND other.native_id = s.native_id AND other.gone_at IS NULL AND other.location_key GLOB 'local:*'
            AND other.location_key <> s.location_key)
        ORDER BY b.updated_at DESC, b.ordinal LIMIT 1
      ) END AS binding_project
    FROM external_sessions s LEFT JOIN session_attributions a USING (session_key)
      LEFT JOIN session_folders d USING (directory_key)
    WHERE s.gone_at IS NULL
  )`;

function attributionParams(snapshot: SessionProjectSnapshot) {
  return {
    $projects: JSON.stringify(snapshot.projects.map(project => project.project_id)),
    $bindings: JSON.stringify(snapshot.bindings.map(({ stable_work_context_id, runtime_id, project_id, updated_at }) =>
      ({ stable_work_context_id, runtime_id, project_id, updated_at }))),
  };
}

/** Refresh the scope summary's cached reported ids after a catalog change, without loading session bodies. */
export function refreshReportedProjects(db: DatabaseSync, snapshot: SessionProjectSnapshot): void {
  db.prepare(`WITH ${ATTRIBUTION_CTE}, reported AS MATERIALIZED (
      SELECT session_key, CASE WHEN filed IS NULL THEN binding_project END AS id FROM attributed)
    UPDATE external_sessions SET reported_project_id = r.id FROM reported r
    WHERE external_sessions.session_key = r.session_key AND reported_project_id IS NOT r.id`).run(attributionParams(snapshot));
}

export interface AllowedListSource {
  entry: string;
  location: string;
  allDirectories: boolean;
  matchesTool: boolean;
}

/** SQLite lower() only folds ASCII. Both session databases compare the Unicode lowercase of the text and the query. */
export function registerSessionLower(db: DatabaseSync): void {
  db.function("session_lower", { deterministic: true }, value => (typeof value === "string" ? value.toLowerCase() : null));
}

type ListScope = { sources: AllowedListSource[]; linkedDirectories: string[] };

function visibleSessions(snapshot: SessionProjectSnapshot, options: ListScope) {
  const visible = `WITH ${ATTRIBUTION_CTE},
    allowed AS MATERIALIZED (SELECT value->>'entry' AS entry, value->>'location' AS location,
      value->>'allDirectories' AS all_dirs, value->>'matchesTool' AS matches_tool FROM json_each($sources)),
    visible AS (SELECT a.*, allowed.matches_tool FROM attributed a CROSS JOIN allowed
      WHERE allowed.entry = a.entry_id AND allowed.location = a.location_key AND a.subagent = 0 AND (allowed.all_dirs OR a.directory_key IN (SELECT value FROM json_each($directories))))`;
  const params = { ...attributionParams(snapshot), $sources: JSON.stringify(options.sources), $directories: JSON.stringify(options.linkedDirectories) };
  return { visible, params };
}

export function readFollowCounts(db: DatabaseSync, snapshot: SessionProjectSnapshot, scope: ListScope, project: string) {
  const { visible, params } = visibleSessions(snapshot, scope);
  return db.prepare(`${visible} SELECT
    count(*) FILTER (WHERE filed = $project AND skipped IS NOT 1) AS sessions,
    count(*) FILTER (WHERE filed = $project AND skipped = 1) AS skipped,
    count(*) FILTER (WHERE filed IS NULL) AS unfiled
    FROM visible LEFT JOIN session_news USING (session_key)`)
    .get({ ...params, $project: project }) as Pick<ExternalSessionFollowView, "sessions" | "skipped" | "unfiled">;
}

const sessionOrder = "ORDER BY last_activity_at DESC, session_key ASC";

export function readFiledSessions(db: DatabaseSync, snapshot: SessionProjectSnapshot, scope: ListScope, project: string) {
  const { visible, params } = visibleSessions(snapshot, scope);
  return db.prepare(`${visible} SELECT * FROM visible WHERE filed = $project ${sessionOrder}`)
    .all({ ...params, $project: project }).map(parseSessionRow);
}

export function readSessionPage(db: DatabaseSync, snapshot: SessionProjectSnapshot, options: ListScope & {
  project: string | null;
  view: ExternalSessionListInput["view"]; entries: readonly string[]; needle: string;
  position: readonly [string, string] | null; limit: number;
}) {
  const { visible, params } = visibleSessions(snapshot, options);
  const counts = db.prepare(`${visible} SELECT entry_id, location_key, count(*) AS total,
    count(*) FILTER (WHERE filed IS NULL) AS unfiled,
    count(*) FILTER (WHERE filed = $project) AS own FROM visible GROUP BY entry_id, location_key`)
    .all({ ...params, $project: options.project }) as { entry_id: string; location_key: string; total: number; unfiled: number; own: number }[];
  const where: string[] = [];
  const filters: Record<string, string | number | null> = {};
  if (options.view === "project") {
    where.push("filed = $project");
    filters.$project = options.project;
  }
  if (options.view === "unfiled") where.push("filed IS NULL");
  if (options.entries.length) {
    where.push("(entry_id IN (SELECT value FROM json_each($entries)) OR EXISTS (SELECT 1 FROM json_each(seen_via) WHERE value IN (SELECT value FROM json_each($entries))))");
    filters.$entries = JSON.stringify(options.entries);
  }
  if (options.needle) {
    where.push("(matches_tool OR instr(session_lower(title), $needle) OR instr(session_lower(directory_path), $needle))");
    filters.$needle = options.needle;
  }
  const { total } = db.prepare(`${visible} SELECT count(*) AS total FROM visible ${where.length ? "WHERE " + where.join(" AND ") : ""}`)
    .get({ ...params, ...filters }) as { total: number };
  if (options.position) {
    where.push("last_activity_at <= $at AND (last_activity_at < $at OR session_key > $key)");
    [filters.$at, filters.$key] = options.position;
  }
  const rows = db.prepare(`${visible} SELECT * FROM visible ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ${sessionOrder} LIMIT $take`).all({ ...params, ...filters, $take: options.limit + 1 });
  return { counts, total, more: rows.length > options.limit, sessions: rows.slice(0, options.limit).map(parseSessionRow) };
}

/**
 * Internal SQLite repository over `home/home.db` (`external_sessions*` tables). Not exported from the package root.
 */
export class SessionsStore {
  readonly homeDirectory: string;
  private readonly normHomeDirectory: string;
  private readonly realHomeDirectory: string;
  readonly db: DatabaseSync;
  readonly decisions: SessionsDecisionStore;
  private workspaceIdentities = new Map<string, SessionDirectoryIdentity | null>();
  private workspaceCacheLoaded = false;
  private closed = false;

  constructor(homeDirectory: string, permissions: SessionPermissionsPort) {
    if (!permissions) throw new ActionError("actions.unavailable", "Session store requires the permissions service", { kind: "unavailable", text_key: "common.error.unavailable" });
    this.homeDirectory = homeDirectory;
    this.normHomeDirectory = path.resolve(homeDirectory);
    this.realHomeDirectory = (() => {
      try { return realpathSync(this.normHomeDirectory); } catch { return this.normHomeDirectory; }
    })();
    this.db = openHomeBlockDatabase(homeDirectory, EXTERNAL_SESSIONS_HOME_TABLES);
    registerSessionLower(this.db);
    this.decisions = new SessionsDecisionStore(this.db, permissions);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  inTransaction<T>(fn: () => T): T {
    try {
      return homeTransaction(this.db, fn as () => HomeDatabaseResult<T>, EXTERNAL_SESSIONS_HOME_TABLES.owner);
    } catch (error) {
      this.workspaceCacheLoaded = false;
      throw error;
    }
  }

  /** What the person sent that the tool's own record does not show yet. A delivered message is the tool's to keep, so its row goes. */
  controlMessages(sessionKey: string): ExternalSessionControlMessage[] {
    return this.db.prepare("SELECT message_id, text, state, created_at FROM session_control_messages WHERE session_key = ? ORDER BY created_at, rowid").all(sessionKey) as unknown as ExternalSessionControlMessage[];
  }

  addControlMessage(sessionKey: string, message: ExternalSessionControlMessage): void {
    this.db.prepare("INSERT INTO session_control_messages (message_id, session_key, text, state, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(message.message_id, sessionKey, message.text, message.state, message.created_at);
  }

  setControlMessage(messageId: string, state: ExternalSessionControlMessage["state"]): void {
    this.db.prepare("UPDATE session_control_messages SET state = ? WHERE message_id = ?").run(state, messageId);
  }

  removeControlMessage(messageId: string): void {
    this.db.prepare("DELETE FROM session_control_messages WHERE message_id = ?").run(messageId);
  }

  /** A message sent from here is no news of the session's when its record comes to be read, which only happens while something is followed. */
  addSentMessage(sessionKey: string, messageId: string): void {
    if (!this.followed().length) return;
    this.db.prepare("INSERT OR IGNORE INTO session_sent_messages (message_id, session_key) VALUES (?, ?)").run(messageId, sessionKey);
  }

  /** Whether the message was sent from here. It is asked once, when it is read. */
  takeSentMessage(messageId: string): boolean {
    return this.db.prepare("DELETE FROM session_sent_messages WHERE message_id = ?").run(messageId).changes > 0;
  }

  follow(projectId: string): StoredFollow | null {
    const row = this.db.prepare("SELECT * FROM session_follows WHERE project_id = ?").get(projectId) as Record<string, unknown> | undefined;
    return row ? { ...row, following: row.following === 1 } as StoredFollow : null;
  }

  followed(): StoredFollow[] {
    const rows = this.db.prepare("SELECT * FROM session_follows WHERE following = 1").all() as Record<string, unknown>[];
    return rows.map(row => ({ ...row, following: true }) as StoredFollow);
  }

  setFollow(projectId: string, following: boolean, now: string): void {
    this.db.prepare("INSERT INTO session_follows (project_id, following, since) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET following = excluded.following")
      .run(projectId, following ? 1 : 0, now);
  }

  followChecked(projectId: string, now: string): void {
    this.db.prepare("UPDATE session_follows SET checked_at = ? WHERE project_id = ?").run(now, projectId);
  }

  news(sessionKey: string): StoredNews | null {
    const row = this.db.prepare("SELECT * FROM session_news WHERE session_key = ?").get(sessionKey) as Record<string, unknown> | undefined;
    return row ? parseNews(row) : null;
  }

  saveNews(news: StoredNews): void {
    this.db.prepare(`INSERT OR REPLACE INTO session_news (session_key, skipped, cursor, read_revision, read_at, total, new_count, new_from, last_position, changed_at, ended, lost_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(news.session_key, news.skipped ? 1 : 0, news.cursor, news.read_revision, news.read_at, news.total, news.new_count,
      news.new_from, news.last_position, news.changed_at, news.ended === null ? null : news.ended ? 1 : 0, news.lost_at);
  }

  handoff(handoffId: string): ExternalSessionHandoffView | null {
    const row = this.db.prepare("SELECT stage, record FROM session_handoffs WHERE handoff_id = ?").get(handoffId) as { stage: string; record: string } | undefined;
    return row ? { ...JSON.parse(row.record), stage: row.stage } as ExternalSessionHandoffView : null;
  }

  handoffs(): ExternalSessionHandoffView[] {
    const rows = this.db.prepare("SELECT stage, record FROM session_handoffs").all() as Array<{ stage: string; record: string }>;
    return rows.map(row => ({ ...JSON.parse(row.record), stage: row.stage }) as ExternalSessionHandoffView);
  }

  latestHandoff(sessionKey: string): ExternalSessionHandoffView | null {
    const row = this.db.prepare("SELECT handoff_id FROM session_handoffs WHERE session_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(sessionKey) as { handoff_id: string } | undefined;
    return row ? this.handoff(row.handoff_id) : null;
  }

  saveHandoff(handoff: ExternalSessionHandoffView): void {
    const { stage, ...record } = handoff;
    this.db.prepare("INSERT INTO session_handoffs (handoff_id, session_key, stage, record, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(handoff_id) DO UPDATE SET stage = excluded.stage, record = excluded.record")
      .run(handoff.handoff_id, handoff.session_key, stage, JSON.stringify(record), handoff.created_at);
  }

  removeHandoff(handoffId: string): void {
    this.db.prepare("DELETE FROM session_handoffs WHERE handoff_id = ?").run(handoffId);
  }

  /** Whatever was on its way when the last Host stopped lost its receipt: it is checked, never sent again on its own. */
  loseControlReceipts(): void {
    this.db.prepare("UPDATE session_control_messages SET state = 'unconfirmed' WHERE state = 'sending'").run();
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM session_meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO session_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  scopeRevision(): number {
    const value = this.getMeta("scope_revision");
    return value === null ? 0 : Number(value);
  }

  bumpScopeRevision(): number {
    const next = this.scopeRevision() + 1;
    this.setMeta("scope_revision", String(next));
    return next;
  }

  sources(): Map<string, StoredSourceRow> {
    const map = new Map<string, StoredSourceRow>();
    for (const raw of this.db.prepare("SELECT * FROM session_sources").all() as Record<string, unknown>[]) {
      const item = parseSourceRow(raw);
      map.set(`${item.entry_id}\0${item.location_key}`, item);
    }
    return map;
  }

  getSource(entryId: ExternalToolId, locationKey: string): StoredSourceRow | null {
    const raw = this.db.prepare("SELECT * FROM session_sources WHERE entry_id = ? AND location_key = ?").get(entryId, locationKey) as Record<string, unknown> | undefined;
    return raw ? parseSourceRow(raw) : null;
  }

  upsertSource(row: StoredSourceRow): void {
    this.db.prepare(`
      INSERT INTO session_sources (
        entry_id, location_key, state, reason, progress_cursor, progress_read, progress_total,
        session_count, skipped_count, completed_at, checked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entry_id, location_key) DO UPDATE SET
        state = excluded.state, reason = excluded.reason, progress_cursor = excluded.progress_cursor,
        progress_read = excluded.progress_read, progress_total = excluded.progress_total,
        session_count = excluded.session_count, skipped_count = excluded.skipped_count,
        completed_at = excluded.completed_at, checked_at = excluded.checked_at
    `).run(
      row.entry_id, row.location_key, row.state, row.reason, row.progress_cursor, row.progress_read,
      row.progress_total, row.session_count, row.skipped_count, row.completed_at, row.checked_at,
    );
  }

  getDirectory(directoryKey: string): StoredDirectoryRow | null {
    const raw = this.db.prepare("SELECT * FROM session_folders WHERE directory_key = ?").get(directoryKey) as Record<string, unknown> | undefined;
    return raw ? parseDirectoryRow(raw) : null;
  }

  allDirectories(): Map<string, StoredDirectoryRow> {
    const map = new Map<string, StoredDirectoryRow>();
    for (const raw of this.db.prepare("SELECT * FROM session_folders").all() as Record<string, unknown>[]) {
      const parsed = parseDirectoryRow(raw);
      map.set(parsed.directory_key, parsed);
    }
    return map;
  }

  workspaceCache(): ReadonlyMap<string, SessionDirectoryIdentity | null> {
    if (!this.workspaceCacheLoaded) {
      this.workspaceIdentities = readWorkspaceCache(this.db, this.normHomeDirectory, this.realHomeDirectory);
      this.workspaceCacheLoaded = true;
    }
    return this.workspaceIdentities;
  }

  setWorkspaceCache(entries: ReadonlyMap<string, SessionDirectoryIdentity | null>, directoryDigest = ""): void {
    const apply = () => {
      const keepKeys = new Set<string>();
      for (const [canonicalPath, identity] of entries.entries()) {
        const storedCanonical = normalizeWorkspacePath(canonicalPath, this.normHomeDirectory, this.realHomeDirectory);
        const storedReal = identity ? normalizeWorkspacePath(identity.real_path, this.normHomeDirectory, this.realHomeDirectory) : storedCanonical;
        const directoryKey = workspaceDirectoryKeyForPath(storedCanonical);
        keepKeys.add(directoryKey);
        this.upsertDirectory({
          directory_key: directoryKey, path: storedReal, kind: "workspace",
          identity: identity ? { ...identity, real_path: storedReal } : null,
          derived: { derived_project_id: null, evidence_kind: null, evidence_path: storedCanonical, candidates: [] },
          directory_digest: directoryDigest,
        });
      }
      const remove = this.db.prepare("DELETE FROM session_folders WHERE directory_key = ? AND kind = 'workspace'");
      for (const row of this.db.prepare("SELECT directory_key FROM session_folders WHERE kind = 'workspace'").all() as Array<{ directory_key: string }>) {
        if (!keepKeys.has(row.directory_key)) remove.run(row.directory_key);
      }
    };
    if (this.db.isTransaction) apply();
    else this.inTransaction(apply);
    this.workspaceIdentities = new Map(entries);
    this.workspaceCacheLoaded = true;
  }

  upsertDirectory(input: {
    directory_key: string; path: string; kind: "session" | "workspace";
    identity: SessionDirectoryIdentity | null; derived: DerivedDirectoryEvaluation; directory_digest: string;
  }): void {
    this.db.prepare(`
      INSERT INTO session_folders (
        directory_key, path, kind, realpath_verified, repository_key, worktree_relative,
        derived_project_id, evidence_kind, evidence_path, candidates, directory_digest
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(directory_key) DO UPDATE SET
        path = excluded.path, kind = excluded.kind, realpath_verified = excluded.realpath_verified,
        repository_key = excluded.repository_key, worktree_relative = excluded.worktree_relative,
        derived_project_id = excluded.derived_project_id,
        evidence_kind = excluded.evidence_kind, evidence_path = excluded.evidence_path,
        candidates = excluded.candidates, directory_digest = excluded.directory_digest
    `).run(
      input.directory_key, input.identity?.real_path ?? input.path, input.kind,
      input.identity ? 1 : 0, input.identity?.repository_key ?? null, input.identity?.worktree_relative ?? null,
      input.derived.derived_project_id, input.derived.evidence_kind,
      input.derived.evidence_path, JSON.stringify(input.derived.candidates), input.directory_digest,
    );
  }

  /** `changed`: its record is known to have changed, or known not to; left out, a new `last_activity_at` tells. */
  upsertSession(row: StoredExternalSessionRow, changed?: boolean): void {
    const existingRaw = this.db.prepare("SELECT * FROM external_sessions WHERE session_key = ?").get(row.session_key) as Record<string, unknown> | undefined;
    const existing = existingRaw ? parseSessionRow(existingRaw) : null;
    const mergedSeen = existing ? [...new Set([...existing.seen_via, ...row.seen_via])] : [...new Set(row.seen_via)];
    this.db.prepare(`
      INSERT INTO external_sessions (
        session_key, entry_id, location_key, native_id, seen_via, title, directory_key, directory_path,
        activity, return_target_kind, return_target_label, reported_project_id, last_activity_at, forked_from, subagent, gone_at, seen_in_scan, record_revision, passed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET
        seen_via = excluded.seen_via, title = excluded.title, directory_key = excluded.directory_key,
        directory_path = excluded.directory_path, activity = excluded.activity,
        return_target_kind = excluded.return_target_kind, return_target_label = excluded.return_target_label,
        reported_project_id = excluded.reported_project_id, last_activity_at = excluded.last_activity_at,
        forked_from = COALESCE(excluded.forked_from, external_sessions.forked_from),
        subagent = excluded.subagent, gone_at = NULL, seen_in_scan = 1, record_revision = excluded.record_revision,
        passed_at = COALESCE(excluded.passed_at, external_sessions.passed_at)
    `).run(
      row.session_key, row.entry_id, row.location_key, row.native_id, JSON.stringify(mergedSeen),
      row.title, row.directory_key, row.directory_path, row.activity,
      row.return_target?.kind ?? null, row.return_target?.label ?? null,
      row.reported_project_id, row.last_activity_at, row.forked_from, row.subagent ? 1 : 0,
      (existing?.record_revision ?? 0) + (changed ?? existing?.last_activity_at !== row.last_activity_at ? 1 : 0), row.passed_at ?? null,
    );
  }

  /** A session a pass came by whose record has not changed. False when it is not here yet, or no longer. */
  passSession(sessionKey: string, activity: ExternalSessionActivity, now: string): { there: boolean; changed: boolean } {
    if (!this.db.prepare("UPDATE external_sessions SET seen_in_scan = 1, passed_at = ? WHERE session_key = ? AND gone_at IS NULL").run(now, sessionKey).changes) return { there: false, changed: false };
    return { there: true, changed: this.db.prepare("UPDATE external_sessions SET activity = ? WHERE session_key = ? AND activity <> ?").run(activity, sessionKey, activity).changes > 0 };
  }

  /** When anything was last written of a session, by it or by a sub-task of its own. */
  lastActivity(sessionKey: string): string | null {
    const { at } = this.db.prepare("SELECT MAX(last_activity_at) AS at FROM external_sessions WHERE session_key = ? OR (subagent = 1 AND forked_from = ?)").get(sessionKey, sessionKey) as { at: string | null };
    return at;
  }

  // Persist the coverage of each source in the same transaction as its cursor, including across a restart.
  beginSourceScan(entryId: ExternalToolId, locationKey: string): void {
    this.db.prepare("UPDATE external_sessions SET seen_in_scan = 0 WHERE entry_id = ? AND location_key = ? AND gone_at IS NULL")
      .run(entryId, locationKey);
  }

  finishSourceScan(entryId: ExternalToolId, locationKey: string, skipped: number, now: string): { complete: boolean; gone: boolean } {
    const where = "entry_id = ? AND location_key = ? AND seen_in_scan = 0 AND gone_at IS NULL";
    // A skipped file can be the only record of an existing session. Keep it visible and offer a retry.
    if (skipped > 0) return { complete: !this.db.prepare(`SELECT 1 FROM external_sessions WHERE ${where} LIMIT 1`).get(entryId, locationKey), gone: false };
    const { changes } = this.db.prepare(`UPDATE external_sessions SET gone_at = ? WHERE ${where}`).run(now, entryId, locationKey);
    return { complete: true, gone: changes > 0 };
  }

  countActiveSessionsForSource(entryId: ExternalToolId, locationKey: string): number {
    const row = this.db.prepare(
      "SELECT COUNT(*) AS count FROM external_sessions WHERE entry_id = ? AND location_key = ? AND gone_at IS NULL AND subagent = 0",
    ).get(entryId, locationKey) as { count: number };
    return Number(row.count);
  }

  getSession(sessionKey: string): StoredExternalSessionRow | null {
    const raw = this.db.prepare("SELECT * FROM external_sessions WHERE session_key = ? AND gone_at IS NULL").get(sessionKey) as Record<string, unknown> | undefined;
    return raw ? parseSessionRow(raw) : null;
  }

  activeSessionsOrdered({ subagents = false }: { subagents?: boolean } = {}): StoredExternalSessionRow[] {
    const rows = this.db.prepare(subagents
      ? "SELECT * FROM external_sessions WHERE gone_at IS NULL ORDER BY last_activity_at DESC, session_key ASC"
      : "SELECT * FROM external_sessions WHERE gone_at IS NULL AND subagent = 0 ORDER BY last_activity_at DESC, session_key ASC",
    ).all() as Record<string, unknown>[];
    return rows.map(parseSessionRow);
  }

  duplicateLocalNativeKeys(nativeIds?: readonly string[]): Set<string> {
    const rows = this.db.prepare(`
      SELECT entry_id, native_id FROM external_sessions
      WHERE gone_at IS NULL AND location_key LIKE 'local:%'
        ${nativeIds ? "AND native_id IN (SELECT value FROM json_each(?))" : ""}
      GROUP BY entry_id, native_id HAVING COUNT(DISTINCT location_key) > 1
    `).all(...(nativeIds ? [JSON.stringify(nativeIds)] : [])) as Array<{ entry_id: string; native_id: string }>;
    return new Set(rows.map(r => `${r.entry_id}\0${r.native_id}`));
  }

  updateReportedProjectId(sessionKey: string, reportedProjectId: string | null): void {
    this.db.prepare("UPDATE external_sessions SET reported_project_id = ? WHERE session_key = ?").run(reportedProjectId, sessionKey);
  }

  purgeProject(projectId: string): void {
    this.decisions.clearProjectAiRead(projectId);
    this.inTransaction(() => clearExternalSessionsProjectRows(this.db, projectId));
  }
}

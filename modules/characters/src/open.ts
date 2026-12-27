import { ensureStorageSpace, openHomeBlockDatabase, type HomeTables, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import { replicaSchemaSql } from "@molis-ai/molis-work-sync-journal";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { DatabaseSync } from "node:sqlite";
import { CHARACTER_TEXTS_OWNER, CharactersRepository, CharactersService } from "./service.js";
import { characterErrors } from "@molis-ai/molis-work-contracts/modules/characters";
import type { OpenOwnPromptTexts } from "@molis-ai/molis-work-contracts/services/prompts";
import { createCharactersReplica, initializeCharactersReplication, CHARACTERS_SYNC_TRIGGERS } from "./replication.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { CharacterRoles, purgeRoleProjectRows, type PluginRoleSource } from "./roles.js";

/** Where a native launch stands: written before the terminal is asked for a process, then whether it took the request. */
type CharacterRunStatus = "starting" | "dispatched" | "failed";

/** One native launch of a saved Character as the page lists it. The terminal's output is not kept: the terminal shows it while the process runs. */
export interface CharacterNativeRun {
  run_id: string; panel_id: string; title: string; created_at: string; character_id: string;
  workspace_path: string; status: CharacterRunStatus; status_message: string | null;
}

/** A run with the request it answers (who, which project and Character, which task and folder), so a repeated request can be told from another one. */
export interface CharacterRunRecord {
  run: CharacterNativeRun;
  owner_actor_id: string; project_id: string; character_id: string; task: string; workspace_id: string; runtime_id: string; bundle_path: string;
}

/** What a launch writes before it asks for a process; the store adds the id, the time, the owner, the project and the first status. */
interface CharacterRunStart {
  panel_id: string; title: string; workspace_path: string;
  character_id: string; task: string; workspace_id: string; runtime_id: string; bundle_path: string;
}

/** The native runs Characters keeps for one person in one project (`character_runs`). */
export interface CharacterRuns {
  /** This person's runs of a Character in this project, newest first. */
  list(characterId: string): CharacterNativeRun[];
  /** The run a terminal panel belongs to, whoever launched it: a panel id is taken once, so the caller compares the request. */
  byPanel(panelId: string): CharacterRunRecord | null;
  start(run: CharacterRunStart): CharacterRunRecord;
  /** Records whether the terminal took the request and returns the run as it now reads. */
  settle(run: CharacterNativeRun, status: Exclude<CharacterRunStatus, "starting">, message: string | null): CharacterNativeRun;
}

/** A type literal, not an interface, so a row SQLite returns can be read as one. */
type RunRow = {
  run_id: string; panel_id: string; owner_actor_id: string; project_id: string; character_id: string;
  title: string; task: string; workspace_id: string; workspace_path: string; runtime_id: string; bundle_path: string;
  status: CharacterRunStatus; status_message: string | null; created_at: string; updated_at: string;
};

const toRunRecord = (row: RunRow): CharacterRunRecord => ({
  run: { run_id: row.run_id, panel_id: row.panel_id, title: row.title, created_at: row.created_at, character_id: row.character_id,
    workspace_path: row.workspace_path, status: row.status, status_message: row.status_message },
  owner_actor_id: row.owner_actor_id, project_id: row.project_id, character_id: row.character_id, task: row.task, workspace_id: row.workspace_id,
  runtime_id: row.runtime_id, bundle_path: row.bundle_path });

function createCharacterRuns(db: DatabaseSync, actorId: string, projectId: string): CharacterRuns {
  const now = () => new Date().toISOString();
  return {
    list(characterId) {
      return (db.prepare("SELECT * FROM character_runs WHERE owner_actor_id = ? AND project_id = ? AND character_id = ? ORDER BY created_at DESC, run_id")
        .all(actorId, projectId, characterId) as RunRow[]).map(row => toRunRecord(row).run);
    },
    byPanel(panelId) {
      const row = db.prepare("SELECT * FROM character_runs WHERE panel_id = ?").get(panelId) as RunRow | undefined;
      return row ? toRunRecord(row) : null;
    },
    start(start) {
      const at = now(), runId = crypto.randomUUID();
      db.prepare(`INSERT INTO character_runs (run_id, panel_id, owner_actor_id, project_id, character_id, title, task,
        workspace_id, workspace_path, runtime_id, bundle_path, status, status_message, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', NULL, ?, ?)`)
        .run(runId, start.panel_id, actorId, projectId, start.character_id, start.title, start.task,
          start.workspace_id, start.workspace_path, start.runtime_id, start.bundle_path, at, at);
      return toRunRecord({ run_id: runId, ...start, owner_actor_id: actorId, project_id: projectId, status: "starting", status_message: null, created_at: at, updated_at: at });
    },
    settle(run, status, message) {
      db.prepare("UPDATE character_runs SET status = ?, status_message = ?, updated_at = ? WHERE run_id = ? AND owner_actor_id = ? AND project_id = ?")
        .run(status, message, now(), run.run_id, actorId, projectId);
      return { ...run, status, status_message: message };
    },
  };
}

const CHARACTERS_SCHEMA = `CREATE TABLE IF NOT EXISTS character_records (
  character_id TEXT PRIMARY KEY,
  owner_actor_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  record TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS character_runs (
  run_id TEXT PRIMARY KEY,
  panel_id TEXT NOT NULL UNIQUE,
  owner_actor_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  title TEXT NOT NULL,
  task TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  runtime_id TEXT NOT NULL,
  bundle_path TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('starting', 'dispatched', 'failed')),
  status_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS character_runs_by_character ON character_runs (owner_actor_id, project_id, character_id, created_at);
CREATE TABLE IF NOT EXISTS character_origins (
  character_id TEXT PRIMARY KEY, owner_actor_id TEXT NOT NULL, origin TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS character_members (
  member_id TEXT PRIMARY KEY, owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, character_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'disabled', 'removed')),
  sections TEXT NOT NULL, origin TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS character_members_live ON character_members (owner_actor_id, project_id, character_id) WHERE state != 'removed';
CREATE TABLE IF NOT EXISTS character_plugin_roles_off (
  owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, plugin_id TEXT NOT NULL, role_id TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id, plugin_id, role_id)
);
CREATE TABLE IF NOT EXISTS character_defaults (
  owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, selection TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id)
);
-- As in character_defaults.project_id, the empty key belongs to the person and every partition uses its id.
CREATE TABLE IF NOT EXISTS character_adoptions (
  owner_actor_id TEXT NOT NULL, scope TEXT NOT NULL, request_id TEXT NOT NULL, request_digest TEXT NOT NULL, receipt TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, scope, request_id)
);` + replicaSchemaSql("characters") + CHARACTERS_SYNC_TRIGGERS;

/** Current personal originals, project memberships, native runs and sync records in `home/home.db` (`SLIM-05`). */
export const CHARACTERS_STORE_BASELINE: SqliteBaseline = { version: 1, schema: CHARACTERS_SCHEMA };

/** What opens the Characters service: its tables for the Host's list, and one way in for each use. */
export interface CharactersOwner {
  readonly tables: HomeTables;
  /** The person's current original roles and their project memberships, with the roles one project's Plugins bring when the caller has them. */
  open(homeDirectory: string, actorId: string, pluginRoles?: PluginRoleSource): { service: CharactersService; close(): void };
  /** One person's native Character runs in a project. */
  openRuns(homeDirectory: string, actorId: string, projectId: string): { runs: CharacterRuns; close(): void };
  /** Trusted sync composition; ordinary Character actions do not get this adapter. */
  replication(homeDirectory: string, userId: string): { replica(context: AggregateReplicaContext): ReturnType<typeof createCharactersReplica>; close(): void };
}

/**
 * The Host makes the store once, with the keeper of the roles' instructions (`openTexts`): their text is the person's own prompt, kept in the same
 * file beside these tables, so a role and its text are saved, synced and forgotten in one transaction.
 */
export function createCharactersOwner(openTexts: OpenOwnPromptTexts): CharactersOwner {
  const textsOn = (db: Parameters<OpenOwnPromptTexts>[0]) => openTexts(db, CHARACTER_TEXTS_OWNER);
  const tables: HomeTables = {
    block: "home",
    owner: "modules/characters",
    schema: CHARACTERS_SCHEMA,
    forgetProject: {
      id: "characters",
      label: { key: "workbench.project-deletion.character-runs" },
      forget(db, projectId) {
        db.prepare("DELETE FROM character_runs WHERE project_id = ?").run(projectId);
        purgeRoleProjectRows(db, projectId, textsOn(db));
      },
    },
  };
  const openStore = (homeDirectory: string, actorId: string): DatabaseSync => {
    if (!actorId.trim() || actorId.length > 200) throw characterErrors.invalid("Missing or invalid character library owner", { key: "common.error.invalid" });
    const db = openHomeBlockDatabase(homeDirectory, tables);
    try {
      const space = ensureStorageSpace(homeDirectory);
      if (space.kind === "personal") initializeCharactersReplication(db);
      return db;
    } catch (error) { db.close(); throw error; }
  };
  return {
    tables,
    open(homeDirectory, actorId, pluginRoles) {
      const db = openStore(homeDirectory, actorId), texts = textsOn(db), repository = new CharactersRepository(db, actorId, texts);
      return { service: new CharactersService(repository, actorId, new CharacterRoles(db, actorId, repository, texts, pluginRoles)), close: () => db.close() };
    },
    openRuns(homeDirectory, actorId, projectId) {
      if (!projectId.trim()) throw characterErrors.invalid("Character run lacks a project", { key: "common.error.invalid" });
      const db = openStore(homeDirectory, actorId);
      return { runs: createCharacterRuns(db, actorId, projectId), close: () => db.close() };
    },
    replication(homeDirectory, userId) {
      const space = ensureStorageSpace(homeDirectory);
      if (space.kind !== "personal" || space.ownerUserId !== userId) throw new ActionError("characters.space_ownership_mismatch", "SYNC_PERSONAL_SPACE_REQUIRED", { kind: "forbidden", text_key: "common.error.forbidden" });
      const db = openStore(homeDirectory, LOCAL_PERSON_ACTOR_ID);
      return { replica: context => createCharactersReplica(db, LOCAL_PERSON_ACTOR_ID, textsOn(db), context), close: () => db.close() };
    },
  };
}

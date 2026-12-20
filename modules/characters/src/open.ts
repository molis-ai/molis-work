import { ensureStorageSpace, openHomeBlockDatabase, type HomeTables, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import { replicaSchemaSql } from "@molis-ai/molis-work-sync-journal";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { DatabaseSync } from "node:sqlite";
import { CharactersService } from "./service.js";
import { characterErrors } from "@molis-ai/molis-work-contracts/modules/characters";
import type { OpenOwnPromptTexts } from "@molis-ai/molis-work-contracts/services/prompts";
import { CHARACTER_TEXTS_OWNER, CharactersRepository } from "./repository.js";
import { createCharactersReplica, initializeCharactersReplication, CHARACTERS_SYNC_TRIGGERS } from "./replication.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";

import { CharacterRunsRepository, type CharacterRuns } from "./runs.js";
import { CHARACTER_ROLE_TABLES_SQL } from "./role-schema.js";
import { CharacterRoles, purgeRoleProjectRows } from "./roles.js";

const CHARACTERS_SCHEMA = (`CREATE TABLE IF NOT EXISTS character_records (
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
CREATE INDEX IF NOT EXISTS character_runs_by_character ON character_runs (owner_actor_id, project_id, character_id, created_at);`) + CHARACTER_ROLE_TABLES_SQL + replicaSchemaSql('characters') + CHARACTERS_SYNC_TRIGGERS;

/** Current personal originals, project memberships, native runs and sync records in `home/home.db` (`SLIM-05`). */
export const CHARACTERS_STORE_BASELINE: SqliteBaseline = { version: 1, schema: CHARACTERS_SCHEMA };

/** What opens the Characters store: its tables for the Host's list, and one way in for each use. */
export interface CharactersStore {
  readonly tables: HomeTables;
  /** The person's current original roles and their project memberships. */
  open(homeDirectory: string, actorId: string): { service: CharactersService; close(): void };
  /** One person's native Character runs in a project. */
  openRuns(homeDirectory: string, actorId: string, projectId: string): { runs: CharacterRuns; close(): void };
  /** Trusted sync composition; ordinary Character actions do not get this adapter. */
  replication(homeDirectory: string, userId: string): { replica(context: AggregateReplicaContext): ReturnType<typeof createCharactersReplica>; close(): void };
}

/**
 * The Host makes the store once, with the keeper of the roles' instructions (`openTexts`): their text is the person's own prompt, kept in the same
 * file beside these tables, so a role and its text are saved, synced and forgotten in one transaction.
 */
export function createCharactersStore(openTexts: OpenOwnPromptTexts): CharactersStore {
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
    open(homeDirectory, actorId) {
      const db = openStore(homeDirectory, actorId), texts = textsOn(db), repository = new CharactersRepository(db, actorId, texts);
      return { service: new CharactersService(repository, actorId, new CharacterRoles(db, actorId, repository, texts)), close: () => db.close() };
    },
    openRuns(homeDirectory, actorId, projectId) {
      if (!projectId.trim()) throw characterErrors.invalid("Character run lacks a project", { key: "common.error.invalid" });
      const db = openStore(homeDirectory, actorId);
      return { runs: new CharacterRunsRepository(db, actorId, projectId), close: () => db.close() };
    },
    replication(homeDirectory, userId) {
      const space = ensureStorageSpace(homeDirectory);
      if (space.kind !== "personal" || space.ownerUserId !== userId) throw new ActionError("characters.space_ownership_mismatch", "SYNC_PERSONAL_SPACE_REQUIRED", { kind: "forbidden", text_key: "common.error.forbidden" });
      const db = openStore(homeDirectory, LOCAL_PERSON_ACTOR_ID);
      return { replica: context => createCharactersReplica(db, LOCAL_PERSON_ACTOR_ID, textsOn(db), context), close: () => db.close() };
    },
  };
}

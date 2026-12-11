import { ensureStorageSpace, openHomeBlockDatabase, registerHomeTables, type HomeTables, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import { replicaSchemaSql } from "@molis-ai/molis-work-sync-journal";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { DatabaseSync } from "node:sqlite";
import { CharactersService } from "./service.js";
import { characterErrors } from "@molis-ai/molis-work-contracts/modules/characters";
import { PROMPT_HOME_TABLES } from "@molis-ai/molis-work-service-prompts";
import { CharactersRepository } from "./repository.js";
import { createCharactersReplica, initializeCharactersReplication, CHARACTERS_SYNC_TRIGGERS } from "./replication.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";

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

export const CHARACTERS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "modules/characters",
  schema: CHARACTERS_SCHEMA,
  forgetProject: {
    id: "characters",
    label: { key: "workbench.project-deletion.character-runs" },
    forget(db, projectId) {
      db.prepare("DELETE FROM character_runs WHERE project_id = ?").run(projectId);
      purgeRoleProjectRows(db, projectId);
    },
  },
};

/** Trusted sync composition; ordinary Character actions do not get this adapter. */
export function createCharactersReplicationBinding(homeDirectory: string, userId: string) {
  const space = ensureStorageSpace(homeDirectory);
  if (space.kind !== "personal" || space.ownerUserId !== userId) {
    throw new Error("SYNC_PERSONAL_SPACE_REQUIRED");
  }
  const actorId = LOCAL_PERSON_ACTOR_ID;
  const db = openStore(homeDirectory, actorId);
  return {
    replica(context: AggregateReplicaContext) { return createCharactersReplica(db, actorId, context); },
    close() { db.close(); },
  };
}

function openStore(homeDirectory: string, actorId: string): DatabaseSync {
  if (!actorId.trim() || actorId.length > 200) throw characterErrors.invalid("角色库缺少有效所有者");
  // The roles' instructions live in the prompt package's tables of the same file, so a role and its text are one transaction.
  registerHomeTables(PROMPT_HOME_TABLES);
  const db = openHomeBlockDatabase(homeDirectory, CHARACTERS_HOME_TABLES);
  try {
    const space = ensureStorageSpace(homeDirectory);
    if (space.kind === "personal") initializeCharactersReplication(db);
    return db;
  } catch (error) { db.close(); throw error; }
}

/** Open the person's current original roles and their project memberships. */
export function openCharacters(homeDirectory: string, actorId: string): { service: CharactersService; close(): void } {
  const db = openStore(homeDirectory, actorId), repository = new CharactersRepository(db, actorId);
  return { service: new CharactersService(repository, actorId, new CharacterRoles(db, actorId, repository)), close: () => db.close() };
}

/** Open one person's native Character runs in a project. */
export function openCharacterRuns(homeDirectory: string, actorId: string, projectId: string): { runs: CharacterRuns; close(): void } {
  if (!projectId.trim()) throw characterErrors.invalid("角色执行记录缺少项目");
  const db = openStore(homeDirectory, actorId);
  return { runs: new CharacterRunsRepository(db, actorId, projectId), close: () => db.close() };
}

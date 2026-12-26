import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { applySqliteBaseline, LocalSqliteStorage, type SqliteBaseline, type SqliteDatabase } from "@molis-ai/molis-work-storage";

export type ServerDatabase = SqliteDatabase;
const SERVER_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS mw_server_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), cookie_suffix TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mw_members(id TEXT PRIMARY KEY, display_name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mw_sessions(id TEXT PRIMARY KEY, member_id TEXT REFERENCES mw_members(id),
      token_hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS mw_projects(id TEXT PRIMARY KEY, title TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES mw_members(id), scope_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mw_access(project_id TEXT NOT NULL REFERENCES mw_projects(id), member_id TEXT NOT NULL REFERENCES mw_members(id),
      role TEXT NOT NULL CHECK(role IN ('owner','editor','viewer')), PRIMARY KEY(project_id,member_id));
    CREATE TABLE IF NOT EXISTS mw_codes(hash TEXT PRIMARY KEY, kind TEXT NOT NULL, member_id TEXT NOT NULL REFERENCES mw_members(id),
      project_id TEXT REFERENCES mw_projects(id), role TEXT, creator_session TEXT REFERENCES mw_sessions(id), expires_at INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS mw_events(cursor INTEGER PRIMARY KEY AUTOINCREMENT, scope_kind TEXT NOT NULL,
      scope_id TEXT NOT NULL, kind TEXT NOT NULL, entity_id TEXT NOT NULL, thread_id TEXT);
    CREATE INDEX IF NOT EXISTS mw_events_scope ON mw_events(scope_kind,scope_id,cursor);
`;
/** The IM tables, as one current schema; the server database baseline composes them after its own tables. */
export const IM_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS im_rooms (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES mw_members(id),
      invite_token_hash TEXT UNIQUE CHECK (invite_token_hash IS NULL OR
        (length(invite_token_hash) = 64 AND invite_token_hash NOT GLOB '*[^0-9a-f]*')),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      project_id TEXT REFERENCES mw_projects(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS im_project_room ON im_rooms(project_id) WHERE project_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS im_members (
      room_id TEXT NOT NULL REFERENCES im_rooms(id), member_id TEXT NOT NULL REFERENCES mw_members(id),
      joined_at TEXT NOT NULL, PRIMARY KEY(room_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS im_threads (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES im_rooms(id), title TEXT NOT NULL,
      source_message_id TEXT REFERENCES im_messages(id),
      created_by TEXT NOT NULL REFERENCES mw_members(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS im_threads_by_name ON im_threads(room_id, title, created_at);
    CREATE TABLE IF NOT EXISTS im_messages (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      room_id TEXT NOT NULL REFERENCES im_rooms(id), thread_id TEXT REFERENCES im_threads(id),
      author_id TEXT NOT NULL REFERENCES mw_members(id), body TEXT NOT NULL,
      shared_message_id TEXT REFERENCES im_messages(id), created_at TEXT NOT NULL,
      quote_id TEXT REFERENCES im_messages(id), subjects_json TEXT NOT NULL DEFAULT '[]',
      edited_at TEXT, deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS im_messages_stream ON im_messages(room_id, thread_id, sequence);
    CREATE TABLE IF NOT EXISTS im_thread_context (
      thread_id TEXT NOT NULL REFERENCES im_threads(id), message_id TEXT NOT NULL REFERENCES im_messages(id),
      position INTEGER NOT NULL, PRIMARY KEY(thread_id, message_id)
    );
    CREATE TABLE IF NOT EXISTS im_conclusions (
      message_id TEXT PRIMARY KEY REFERENCES im_messages(id), conclusion_id TEXT NOT NULL REFERENCES im_messages(id),
      version INTEGER NOT NULL, open INTEGER NOT NULL CHECK(open IN (0,1)), revises_id TEXT REFERENCES im_conclusions(message_id),
      UNIQUE(conclusion_id, version)
    );
    CREATE TABLE IF NOT EXISTS im_conclusion_sources (
      message_id TEXT NOT NULL REFERENCES im_conclusions(message_id), source_id TEXT NOT NULL REFERENCES im_messages(id),
      position INTEGER NOT NULL, PRIMARY KEY(message_id, source_id)
    );
    CREATE TABLE IF NOT EXISTS im_message_excerpts (
      message_id TEXT NOT NULL REFERENCES im_messages(id), position INTEGER NOT NULL, text TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('object','assistant','none')), subject_kind TEXT, subject_id TEXT,
      CHECK((source='object')=(subject_kind IS NOT NULL AND subject_id IS NOT NULL)), PRIMARY KEY(message_id, position)
    );
    CREATE TABLE IF NOT EXISTS im_receipts (
      session_id TEXT NOT NULL REFERENCES mw_sessions(id), client_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL, result_json TEXT NOT NULL,
      PRIMARY KEY(session_id, client_id)
    );
    CREATE TABLE IF NOT EXISTS im_read_positions (
      member_id TEXT NOT NULL REFERENCES mw_members(id), room_id TEXT NOT NULL REFERENCES im_rooms(id),
      target TEXT NOT NULL, sequence INTEGER NOT NULL, PRIMARY KEY(member_id,room_id,target)
    );
`;
/**
 * The server database as one current schema (repository-anti-corruption §4.1): identity and transport tables, then IM's.
 * A new database gets it with the version; one at another version is refused, never upgraded in place.
 */
export const SERVER_DATABASE_BASELINE: SqliteBaseline = { version: 1, schema: SERVER_SCHEMA_SQL + IM_SCHEMA_SQL };
/** Shared identity and event tables must already exist; IM never creates them. */
export function createImSchema(db: Pick<SqliteDatabase, "exec">): void { db.exec(IM_SCHEMA_SQL); }
export const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");
export const serverDatabaseFile = (directory: string): string => join(directory, "server.sqlite");
/** Public identity and transport facts only; never a replica of a private Home. */
export function openServerDatabase(directory: string): LocalSqliteStorage {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const storage = new LocalSqliteStorage(serverDatabaseFile(directory));
  try {
    chmodSync(storage.path, 0o600);
    applySqliteBaseline(storage.db, storage.path, SERVER_DATABASE_BASELINE);
    storage.db.exec("INSERT OR IGNORE INTO mw_server_identity VALUES (1,lower(hex(randomblob(8))))");
    return storage;
  } catch (error) { storage.close(); throw error; }
}
export function transaction<T>(db: ServerDatabase, operation: () => T): T { return db.transaction(operation).immediate(); }

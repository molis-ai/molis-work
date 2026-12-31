import { ASSISTANT_TABLES_SCHEMA, CHANGE_UNDOS_HOME_TABLES } from "@molis-ai/molis-work-service-assistant";
import { NOTIFICATION_HOME_TABLES } from "@molis-ai/molis-work-service-notifications";
import { lstatSync, readdirSync } from "node:fs";
import { isPrefixedUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONTEXT_LEDGER_SCHEMA } from "@molis-ai/molis-work-module-context-ledger";
import { SERVER_DATABASE_BASELINE } from "@molis-ai/molis-work-module-local-collab";
import {
  PermissionConsentLedger, PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL,
  SqlitePluginPrivateStorage,
} from "@molis-ai/molis-work-plugin-runtime";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import {
  applySqliteBaseline, homeSqlitePath, idempotentSqliteSchema,
  openExistingHomeBlockDatabase, openHomeBlockDatabase, openSqliteConnection, readHomeSqliteSnapshot,
  type HomeStoreDeclaration, type HomeTables, type SqliteBaseline, type SqliteDatabase,
} from "@molis-ai/molis-work-storage";
import { SKILL_TABLES_SQL, SKILL_WORK_TABLES_SQL } from "./agent-definitions/skill-settings.js";
import { sqliteTableExists, errorCode } from "@molis-ai/molis-work-plugin-sdk";

/**
 * Pure leaf Home table/store declarations and Home plugin store helpers (`SLIM-05`).
 * Kept free of runtime service imports so `home-stores.ts` never participates in an ESM circular TDZ.
 */

export const HOME_RESTORE_STAGE_PREFIX = "restore-stage-";
export const HOME_RESTORE_ORIGINALS_PREFIX = "restore-originals-";
export const isHomeRestoreName = (name: string): boolean =>
  isPrefixedUuid(name, HOME_RESTORE_STAGE_PREFIX) || isPrefixedUuid(name, HOME_RESTORE_ORIGINALS_PREFIX);

export function homeRestoreLeftovers(home: string): string[] {
  try {
    return readdirSync(home, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && isHomeRestoreName(entry.name)).map(entry => entry.name).sort();
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
}

export const DISCUSSION_HOME_STORE: HomeStoreDeclaration = {
  path: "server",
  library: { baseline: SERVER_DATABASE_BASELINE, file: "server.sqlite" },
};

const HOME_PLUGIN_RUNTIME_SCHEMA = PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL + PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL;
export const HOME_PLUGIN_RUNTIME_BASELINE: SqliteBaseline = { version: 1, schema: HOME_PLUGIN_RUNTIME_SCHEMA };
export const HOME_PLUGIN_RUNTIME_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "packages/plugin-runtime",
  schema: HOME_PLUGIN_RUNTIME_SCHEMA,
};

const AGENT_DEFINITIONS_SCHEMA = idempotentSqliteSchema(`${SKILL_TABLES_SQL}${SKILL_WORK_TABLES_SQL}`);

/** Skill settings and activity in `home/home.db` (`SLIM-05`). Prompts have their own tables (`PROMPT_HOME_TABLES`, horizontal/prompts). */
export const AGENT_DEFINITIONS_BASELINE: SqliteBaseline = { version: 1, schema: AGENT_DEFINITIONS_SCHEMA };
export const AGENT_DEFINITIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: AGENT_DEFINITIONS_SCHEMA,
  forgetProject: {
    id: "skill-settings",
    label: null,
    forget(db, projectId) {
      if (!projectId || projectId === "home") return;
      for (const table of ["skill_scene_bindings", "skill_settings", "skill_uses", "skill_lineage"] as const) {
        db.prepare(`DELETE FROM ${table} WHERE scope_ref = ? AND scope_ref <> 'home'`).run(projectId);
      }
      const prefix = `skill:${projectId}/`;
      db.prepare("DELETE FROM skill_cases WHERE substr(owner_ref, 1, length(?)) = ?").run(prefix, prefix);
    },
  },
};

/** Full standalone baseline (including `CONTEXT_LEDGER_SCHEMA` and the notifications) for `:memory:` / direct-DB AssistantStore construction. */
export const ASSISTANT_STORE_BASELINE: SqliteBaseline = { version: 1, schema: `${ASSISTANT_TABLES_SCHEMA}${CONTEXT_LEDGER_SCHEMA}${NOTIFICATION_HOME_TABLES.schema}${CHANGE_UNDOS_HOME_TABLES.schema}` };

/**
 * The install table of a platform without a Home (a test's standalone library, a generated plugin's trial): in a file of its own
 * beside that library (in memory for an in-memory one), so it never mixes into the project library.
 */
export function openHomelessInstallStore(libraryFile: string | undefined): SqliteDatabase {
  const file = libraryFile ? `${libraryFile}-plugin-installs` : ":memory:";
  const db = openSqliteConnection(file);
  try {
    applySqliteBaseline(db, file, HOME_PLUGIN_RUNTIME_BASELINE);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const homeStoreRefusal = Symbol("Home plugin store refusal");
const refusedHomeStore = <T extends Error>(error: T): T => Object.assign(error, { [homeStoreRefusal]: true });
export const isHomePluginStoreRefusal = (error: unknown): error is ActionError =>
  error instanceof Error && Reflect.get(error, homeStoreRefusal) === true;
const foreignHomeStoreSpace = () => refusedHomeStore(new ActionError("actions.forbidden", "Plugin store belongs to a different space", { text_key: "common.error.forbidden" }));

function namedOpenRefusal(error: unknown): unknown {
  if (error instanceof ActionError && error.code === "storage.space_ownership_mismatch") {
    return foreignHomeStoreSpace();
  }
  return error;
}

const hasInstallsTable = (db: { prepare(sql: string): { get(): unknown } }): boolean =>
  sqliteTableExists(db, "plugin_runtime_installs");

/** Opens the Home's installation records table inside `home/home.db` (`SLIM-05`), preserving `C-11` space ownership. */
export function openHomePluginStore(home: string) {
  let db: ReturnType<typeof openHomeBlockDatabase>;
  try { db = openHomeBlockDatabase(home, HOME_PLUGIN_RUNTIME_HOME_TABLES); }
  catch (error) {
    // Binding a writable store can fail without a code. Ask the read-only ownership check for its typed refusal.
    if (error instanceof Error && !("code" in error)) {
      try { openReadOnlyHomePluginStore(home)?.close(); }
      catch (refusal) { if (isHomePluginStoreRefusal(refusal)) throw refusal; }
    }
    throw namedOpenRefusal(error);
  }
  return { db, storage: new SqlitePluginPrivateStorage(db) };
}

/** An absent store or one that has not created `plugin_runtime_installs` yet returns `undefined`; `C-11` space mismatch is refused. */
export function openReadOnlyHomePluginStore(home: string) {
  let db: ReturnType<typeof openExistingHomeBlockDatabase>;
  try { db = openExistingHomeBlockDatabase(home, HOME_PLUGIN_RUNTIME_HOME_TABLES, { allowUnbound: true }); }
  catch (error) { throw namedOpenRefusal(error); }
  if (!db) return undefined;
  try {
    if (!hasInstallsTable(db)) { db.close(); return undefined; }
    return db;
  } catch (error) { db.close(); throw namedOpenRefusal(error); }
}

type HomePluginDatabase = NonNullable<ReturnType<typeof openExistingHomeBlockDatabase>>;

/** Borrows the Home's held read-only connection to `home/home.db` (`C-11` checked); returns `undefined` if absent or missing `plugin_runtime_installs`. */
export function withReadOnlyHomePluginStore<T>(
  home: string,
  work: (db: HomePluginDatabase, stamp: string) => T,
): T | undefined {
  const file = homeSqlitePath(home, HOME_PLUGIN_RUNTIME_HOME_TABLES.block);
  try { lstatSync(file); }
  catch (error) {
    if (errorCode(error) === "ENOENT") {
      readHomeSqliteSnapshot(home, HOME_PLUGIN_RUNTIME_HOME_TABLES.block, HOME_PLUGIN_RUNTIME_BASELINE, () => undefined, { allowUnbound: true });
      return undefined;
    }
    throw error;
  }
  let opened = false;
  try {
    return readHomeSqliteSnapshot(home, HOME_PLUGIN_RUNTIME_HOME_TABLES.block, HOME_PLUGIN_RUNTIME_BASELINE, (db, stamp) => {
      if (!hasInstallsTable(db)) return undefined;
      opened = true;
      return work(db, stamp);
    }, { allowUnbound: true });
  } catch (error) {
    throw opened ? error : namedOpenRefusal(error);
  }
}

let readHomePermissions: ((home: string) => LocalPermissionService) | undefined;

/** The Host supplies the same resolver for live and standalone calls, keeping this storage module acyclic. */
export function registerHomePermissionServiceReader(reader: (home: string) => LocalPermissionService): void {
  readHomePermissions = reader;
}

/** Opens a `PermissionConsentLedger` backed by this Home's Unified Permission Service (S-77). */
export function homeConsentLedger(home: string): PermissionConsentLedger {
  return new PermissionConsentLedger(() => {
    if (!readHomePermissions) throw new Error("Home permission service is not registered");
    return readHomePermissions(home);
  });
}

import { lstatSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONTEXT_LEDGER_SCHEMA } from "@molis-ai/molis-work-module-context-ledger";
import { SERVER_DATABASE_BASELINE } from "@molis-ai/molis-work-module-local-collab";
import {
  PermissionConsentLedger, PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL,
  SqlitePluginPrivateStorage, type PluginConsentLedger,
} from "@molis-ai/molis-work-plugin-runtime";
import { createPermissionService, PERMISSIONS_HOME_TABLES, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import {
  applySqliteBaseline, homeKey, homeSqlitePath, idempotentSqliteSchema, onHeldHomeSqliteReleased,
  openExistingHomeBlockDatabase, openHomeBlockDatabase, openSqliteConnection, readHomeSqliteSnapshot,
  withHomeDatabase, type HomeStoreDeclaration, type HomeTables, type SqliteBaseline, type SqliteDatabase,
} from "@molis-ai/molis-work-storage";
import { SKILL_TABLES_SQL, SKILL_WORK_TABLES_SQL } from "./agent-definitions/skill-settings.js";

/**
 * Pure leaf Home table/store declarations and Home plugin store helpers (`SLIM-05`).
 * Kept free of runtime service imports so `home-stores.ts` never participates in an ESM circular TDZ.
 */

export const HOME_RESTORE_STAGE_PREFIX = "restore-stage-";
export const HOME_RESTORE_ORIGINALS_PREFIX = "restore-originals-";
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export function homeRestoreLeftovers(home: string): string[] {
  let names: string[];
  try { names = readdirSync(home); } catch { return []; }
  return names.filter(name => new RegExp(`^(?:${escapeRegExp(HOME_RESTORE_STAGE_PREFIX)}|${escapeRegExp(HOME_RESTORE_ORIGINALS_PREFIX)})[0-9a-f-]+$`, "u").test(name)).sort();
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
};

const ASSISTANT_TABLES_SCHEMA = `
CREATE TABLE IF NOT EXISTS assistant_works (
  work_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, predecessor_id TEXT, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_works_by_actor ON assistant_works(actor_id, archived, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS assistant_works_by_predecessor ON assistant_works(actor_id, predecessor_id) WHERE predecessor_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS assistant_rounds (
  work_id TEXT NOT NULL, run_id TEXT NOT NULL, position INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(work_id, run_id)
);
CREATE TABLE IF NOT EXISTS assistant_cards (
  card_id TEXT PRIMARY KEY, work_id TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_cards_by_work ON assistant_cards(work_id, created_at);
CREATE TABLE IF NOT EXISTS assistant_settings (
  actor_id TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(actor_id, key)
);
CREATE TABLE IF NOT EXISTS assistant_notices (
  notice_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT, kind TEXT NOT NULL, state TEXT NOT NULL,
  dedupe TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(actor_id, dedupe)
);
CREATE INDEX IF NOT EXISTS assistant_notices_open ON assistant_notices(actor_id, state, created_at);
CREATE TABLE IF NOT EXISTS assistant_followups (
  followup_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_undos (
  undo_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_usage (
  run_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, ended_at TEXT NOT NULL, input INTEGER, output INTEGER, cached INTEGER,
  input_source TEXT NOT NULL, output_source TEXT NOT NULL, cached_source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_usage_by_day ON assistant_usage(actor_id, ended_at);
CREATE TABLE IF NOT EXISTS assistant_unsettled (
  change_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, told INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_observed (
  actor_id TEXT NOT NULL, work_id TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(actor_id, work_id)
);
CREATE TABLE IF NOT EXISTS assistant_requests (
  actor_id TEXT NOT NULL, request_id TEXT NOT NULL, work_id TEXT, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(actor_id, request_id)
);
CREATE INDEX IF NOT EXISTS assistant_requests_by_work ON assistant_requests(actor_id, work_id, created_at, request_id);
`;

export const ASSISTANT_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: ASSISTANT_TABLES_SCHEMA,
};

/** Full standalone baseline (including `CONTEXT_LEDGER_SCHEMA`) for `:memory:` / direct-DB AssistantStore construction. */
export const ASSISTANT_STORE_BASELINE: SqliteBaseline = { version: 1, schema: `${ASSISTANT_TABLES_SCHEMA}${CONTEXT_LEDGER_SCHEMA}` };

/** Plain folder for content-addressed attachment blobs (`conversation-attachments/blobs/`); metadata rows live in `home/home.db` (`SLIM-05`). */
export const CONVERSATION_ATTACHMENTS_HOME_STORE: HomeStoreDeclaration = { path: "conversation-attachments" };

const ATTACHMENTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS attachments (
    plugin_id TEXT NOT NULL, install_id TEXT NOT NULL, project_id TEXT NOT NULL, sha256 TEXT NOT NULL,
    title TEXT NOT NULL, kind TEXT NOT NULL, media_type TEXT NOT NULL, byte_length INTEGER NOT NULL,
    text TEXT, text_meta TEXT, attached_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, install_id, project_id, sha256));
  CREATE INDEX IF NOT EXISTS attachments_by_content ON attachments (sha256);
`;

export const CONVERSATION_ATTACHMENTS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: ATTACHMENTS_SCHEMA,
  forgetProject: {
    id: "conversation-attachments",
    label: null,
    forget(db, projectId, home) {
      if (!projectId) return;
      const shas = (db.prepare("SELECT DISTINCT sha256 FROM attachments WHERE project_id = ?").all(projectId) as Array<{ sha256: string }>).map(row => row.sha256);
      db.prepare("DELETE FROM attachments WHERE project_id = ?").run(projectId);
      if (!home) return;
      const blobs = path.join(home, CONVERSATION_ATTACHMENTS_HOME_STORE.path, "blobs");
      const named = db.prepare("SELECT 1 FROM attachments WHERE sha256 = ? LIMIT 1");
      for (const sha of shas) if (!named.get(sha)) rmSync(path.join(blobs, sha), { force: true });
    },
  },
};

const PLACEMENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS placement_titles (kind TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (kind, id));
`;
export const PLACEMENT_BASELINE: SqliteBaseline = { version: 1, schema: `${CONTEXT_LEDGER_SCHEMA}${PLACEMENT_SCHEMA}` };
export const PLACEMENT_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: PLACEMENT_SCHEMA,
};

const OUTBOUND_MCP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS outbound_mcp_state (
    kind TEXT NOT NULL CHECK (kind IN ('connector_seen', 'external_seen')),
    scope_key TEXT NOT NULL,
    project_id TEXT,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (kind, scope_key)
  );
  CREATE INDEX IF NOT EXISTS idx_outbound_mcp_state_project
    ON outbound_mcp_state (project_id)
    WHERE project_id IS NOT NULL;
`;

/** Unified outbound MCP discovery cache in `home/home.db` (`SLIM-09`). */
export const OUTBOUND_MCP_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: OUTBOUND_MCP_SCHEMA,
  forgetProject: {
    id: "outbound-mcp",
    label: null,
    forget(db, projectId) {
      db.prepare("DELETE FROM outbound_mcp_state WHERE project_id = ?").run(projectId);
    },
  },
};

/**
 * The install table of a platform without a Home (a test's standalone library, a generated plugin's trial): in a file of its own
 * beside that library (in memory for an in-memory one), so it never mixes into the project library.
 */
export function openHomelessInstallStore(libraryFile: string | undefined): SqliteDatabase {
  const file = libraryFile && libraryFile !== ":memory:" ? `${libraryFile}-plugin-installs` : ":memory:";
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
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_installs'").get());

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
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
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

const standaloneConsentServices = new Map<string, { readonly service: LocalPermissionService; readonly stop: () => void }>();
let readActivePermissionService: ((home: string) => LocalPermissionService | undefined) | undefined;

/** Registered by `permission-host.ts` so `home-plugin-store.ts` stays an acyclic storage leaf. */
export function registerActivePermissionServiceReader(reader: (home: string) => LocalPermissionService | undefined): void {
  readActivePermissionService = reader;
}

function resolveConsentPermissionService(home: string): LocalPermissionService {
  const key = homeKey(home);
  const live = readActivePermissionService?.(home);
  if (live) {
    const stale = standaloneConsentServices.get(key);
    if (stale) { stale.stop(); standaloneConsentServices.delete(key); }
    return live;
  }
  const existing = standaloneConsentServices.get(key);
  if (existing) return existing.service;
  let stopInvalidation: (() => void) | undefined;
  const service = createPermissionService({
    database: work => withHomeDatabase(home, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined },
    invalidations: stale => {
      stopInvalidation = onHeldHomeSqliteReleased(covers => {
        if (!covers(home)) return;
        stale();
        const entry = standaloneConsentServices.get(key);
        if (entry?.service === service) {
          standaloneConsentServices.delete(key);
          entry.stop();
        }
      });
      return stopInvalidation;
    },
  });
  standaloneConsentServices.set(key, { service, stop: () => stopInvalidation?.() });
  while (standaloneConsentServices.size > 64) {
    const firstKey = standaloneConsentServices.keys().next().value!;
    const removed = standaloneConsentServices.get(firstKey);
    standaloneConsentServices.delete(firstKey);
    removed?.stop();
  }
  return service;
}

/**
 * The Home's consent ledger, converged onto `UnifiedPermissionService` (`permission_grants` in `home.db`, batch 113 P3b).
 * When a Host is active for this Home, uses its live `LocalPermissionService` directly so revocations immediately notify
 * `onRevoked` (`C-09`); when invoked standalone against a Home directory, reads and writes the same `permission_grants` table.
 */
export class HomeConsentLedger implements PluginConsentLedger {
  private readonly ledger: PermissionConsentLedger;
  constructor(private readonly home: string) {
    this.ledger = new PermissionConsentLedger(() => resolveConsentPermissionService(this.home));
  }
  record: PluginConsentLedger["record"] = entry => this.ledger.record(entry);
  consents: PluginConsentLedger["consents"] = pluginId => this.ledger.consents(pluginId);
  consent: PluginConsentLedger["consent"] = consentId => this.ledger.consent(consentId);
  revoke: PluginConsentLedger["revoke"] = (consentId, at) => this.ledger.revoke(consentId, at);
}

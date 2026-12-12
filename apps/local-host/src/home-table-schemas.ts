import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { CONTEXT_LEDGER_SCHEMA } from "@molis-ai/molis-work-module-context-ledger";
import { SERVER_DATABASE_BASELINE } from "@molis-ai/molis-work-module-local-collab";
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-runtime";
import { idempotentSqliteSchema, type HomeStoreDeclaration, type HomeTables, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import { promptConfigJournal } from "./agent-definitions/prompt-overrides-replica.js";
import { SKILL_WORK_TABLES_SQL } from "./agent-definitions/skill-cases.js";
import { SKILL_TABLES_SQL } from "./agent-definitions/skill-settings.js";

/**
 * Pure leaf Home table and store declarations for `apps/local-host` (`SLIM-05`).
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

const AGENT_DEFINITIONS_SCHEMA = idempotentSqliteSchema(`
CREATE TABLE IF NOT EXISTS prompt_overrides (
  key TEXT PRIMARY KEY, revision INTEGER NOT NULL, base_version INTEGER NOT NULL, body TEXT NOT NULL, updated_at TEXT NOT NULL, actor_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prompt_history (
  key TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL, body TEXT, base_version INTEGER NOT NULL, at TEXT NOT NULL, actor_id TEXT NOT NULL,
  PRIMARY KEY (key, revision)
);
CREATE TABLE IF NOT EXISTS prompt_uses (
  key TEXT NOT NULL, at TEXT NOT NULL, version INTEGER NOT NULL, user_revision INTEGER, caller TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prompt_uses_by_key ON prompt_uses(key, at);${SKILL_TABLES_SQL}${SKILL_WORK_TABLES_SQL}` + promptConfigJournal.schema);

/** The current schema covers prompt definitions, Skill settings and activity, and the prompt override sync journal in `home/home.db` (`SLIM-05`). */
export const AGENT_DEFINITIONS_BASELINE: SqliteBaseline = { version: 1, schema: AGENT_DEFINITIONS_SCHEMA };
export const AGENT_DEFINITIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: AGENT_DEFINITIONS_SCHEMA,
};

const ASSISTANT_TABLES_SCHEMA = `
CREATE TABLE IF NOT EXISTS assistant_works (
  work_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_works_by_actor ON assistant_works(actor_id, archived, updated_at);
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
  run_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, work_id TEXT NOT NULL, ended_at TEXT NOT NULL, input INTEGER, output INTEGER, cached INTEGER, complete INTEGER NOT NULL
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

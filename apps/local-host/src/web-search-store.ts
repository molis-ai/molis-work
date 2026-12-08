import { openExistingHomeBlockDatabase, openHomeBlockDatabase, type HomeStoreDeclaration, type HomeTables, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import { WEB_SEARCH_BUILTIN_SOURCE, type WebSearchUse } from "@molis-ai/molis-work-contracts/services/web-search";

const WEB_SEARCH_SCHEMA = `
  CREATE TABLE IF NOT EXISTS web_search_default (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source_id TEXT NOT NULL,
    updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS web_search_last_use (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    account_label TEXT,
    audience TEXT NOT NULL,
    used_at TEXT NOT NULL);
`;

/** The Home's web search settings in `home/home.db` (`SLIM-05`): the default source and last search used. */
export const WEB_SEARCH_BASELINE: SqliteBaseline = { version: 1, schema: WEB_SEARCH_SCHEMA };

export const WEB_SEARCH_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: WEB_SEARCH_SCHEMA,
};

export const WEB_SEARCH_HOME_STORE: HomeStoreDeclaration = { path: "home", library: { baseline: WEB_SEARCH_BASELINE } };

const hasTable = (db: ReturnType<typeof openHomeBlockDatabase>, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

/** The default source; the built-in one when the person never chose. Reading never creates the store. */
export function readWebSearchDefault(home: string): string {
  const db = openExistingHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  if (!db) return WEB_SEARCH_BUILTIN_SOURCE;
  try {
    if (!hasTable(db, "web_search_default")) return WEB_SEARCH_BUILTIN_SOURCE;
    return (db.prepare("SELECT source_id FROM web_search_default WHERE id = 1").get() as { source_id?: string } | undefined)?.source_id ?? WEB_SEARCH_BUILTIN_SOURCE;
  } finally { db.close(); }
}

export function writeWebSearchDefault(home: string, sourceId: string, at = new Date().toISOString()): void {
  const db = openHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  try {
    db.prepare("INSERT INTO web_search_default (id, source_id, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET source_id = excluded.source_id, updated_at = excluded.updated_at")
      .run(sourceId, at);
  } finally { db.close(); }
}

export function readWebSearchLastUse(home: string): WebSearchUse | null {
  const db = openExistingHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  if (!db) return null;
  try {
    if (!hasTable(db, "web_search_last_use")) return null;
    const row = db.prepare("SELECT source_id, title, account_label, audience, used_at FROM web_search_last_use WHERE id = 1").get() as WebSearchUse | undefined;
    return row ? { source_id: row.source_id, title: row.title, account_label: row.account_label ?? null, audience: row.audience, used_at: row.used_at } : null;
  } finally { db.close(); }
}

export function writeWebSearchLastUse(home: string, use: WebSearchUse): void {
  const db = openHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  try {
    db.prepare(`INSERT INTO web_search_last_use (id, source_id, title, account_label, audience, used_at) VALUES (1, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET source_id = excluded.source_id, title = excluded.title, account_label = excluded.account_label,
      audience = excluded.audience, used_at = excluded.used_at`).run(use.source_id, use.title, use.account_label ?? null, use.audience, use.used_at);
  } finally { db.close(); }
}

import { openExistingHomeBlockDatabase, openHomeBlockDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { WEB_SEARCH_BUILTIN_SOURCE, type WebSearchUse } from "@molis-ai/molis-work-contracts/services/web-search";

const WEB_SEARCH_SCHEMA = `
  CREATE TABLE IF NOT EXISTS web_search_default (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source_id TEXT NOT NULL,
    install_id TEXT,
    updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS web_search_last_use (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    account_label TEXT,
    audience TEXT NOT NULL,
    used_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS web_search_quota_refusal (
    source_id TEXT PRIMARY KEY,
    refused_at TEXT NOT NULL);
`;

export const WEB_SEARCH_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/connectors",
  schema: WEB_SEARCH_SCHEMA,
};

const hasTable = (db: ReturnType<typeof openHomeBlockDatabase>, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

/** Choosing an account for one search provider does not authorize its replacement. */
export interface WebSearchDefault {
  source_id: string;
  install_id: string | null;
}

const builtin = { source_id: WEB_SEARCH_BUILTIN_SOURCE, install_id: null };

/** The default source; the built-in one when the person never chose. Reading never creates the store. */
export function readWebSearchDefault(home: string): WebSearchDefault {
  const db = openExistingHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  if (!db) return builtin;
  try {
    if (!hasTable(db, "web_search_default")) return builtin;
    return db.prepare("SELECT source_id, install_id FROM web_search_default WHERE id = 1").get() as WebSearchDefault | undefined ?? builtin;
  } finally { db.close(); }
}

export function writeWebSearchDefault(home: string, choice: WebSearchDefault, at = new Date().toISOString()): void {
  const db = openHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  try {
    db.prepare(`INSERT INTO web_search_default (id, source_id, install_id, updated_at) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET source_id = excluded.source_id, install_id = excluded.install_id, updated_at = excluded.updated_at`)
      .run(choice.source_id, choice.install_id, at);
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

/** When each source last said its quota is used up. Kept until that source answers a search again or the person chooses another. */
export function readWebSearchQuotaRefusals(home: string): ReadonlyMap<string, string> {
  const db = openExistingHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  if (!db) return new Map();
  try {
    if (!hasTable(db, "web_search_quota_refusal")) return new Map();
    const rows = db.prepare("SELECT source_id, refused_at FROM web_search_quota_refusal").all() as { source_id: string; refused_at: string }[];
    return new Map(rows.map(row => [row.source_id, row.refused_at]));
  } finally { db.close(); }
}

/** `null` clears it: the source answered. */
export function writeWebSearchQuotaRefusal(home: string, sourceId: string, refusedAt: string | null): void {
  const db = openHomeBlockDatabase(home, WEB_SEARCH_HOME_TABLES);
  try {
    if (refusedAt === null) db.prepare("DELETE FROM web_search_quota_refusal WHERE source_id = ?").run(sourceId);
    else db.prepare(`INSERT INTO web_search_quota_refusal (source_id, refused_at) VALUES (?, ?)
      ON CONFLICT(source_id) DO UPDATE SET refused_at = excluded.refused_at`).run(sourceId, refusedAt);
  } finally { db.close(); }
}

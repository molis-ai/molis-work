import { personalConfigJournal } from "@molis-ai/molis-work-sync-journal";
import type { HomeTables, SqliteBaseline } from "@molis-ai/molis-work-storage";

/** The person's edits are one of their own settings: each change is journalled for their other devices. */
export const PROMPT_EDITS_NAMESPACE = "personal_prompt_edits";
export const promptEditsJournal = personalConfigJournal(PROMPT_EDITS_NAMESPACE, "prompt_edits", row => `${row}.key`);

/**
 * What the prompt register keeps in `home/home.db`: the person's current version of each prompt, every version they saved, each prompt's
 * recent uses, and the texts the person wrote themselves (`openOwnPromptTexts`). Shipped bodies are never stored: they are read from the code and the packages that ship them.
 */
export const PROMPT_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS prompt_edits (
  key TEXT PRIMARY KEY, revision INTEGER NOT NULL, base_hash TEXT NOT NULL, body TEXT NOT NULL, updated_at TEXT NOT NULL, actor_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prompt_edit_history (
  key TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL, body TEXT, base_hash TEXT NOT NULL, at TEXT NOT NULL, actor_id TEXT NOT NULL,
  PRIMARY KEY (key, revision)
);
CREATE TABLE IF NOT EXISTS prompt_calls (
  key TEXT NOT NULL, at TEXT NOT NULL, hash TEXT NOT NULL, user_revision INTEGER, caller TEXT NOT NULL, call_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prompt_calls_by_key ON prompt_calls(key, at);
CREATE TABLE IF NOT EXISTS prompt_own_texts (
  owner_id TEXT NOT NULL, prompt_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (owner_id, prompt_id)
);
${promptEditsJournal.schema}`;

export const PROMPT_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/prompts", schema: PROMPT_TABLES_SQL };
export const PROMPT_BASELINE: SqliteBaseline = { version: 1, schema: PROMPT_TABLES_SQL };

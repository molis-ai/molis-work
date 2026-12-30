import { promptErrors, type OpenOwnPromptTexts, type PromptOverridesFile, type PromptSyncBlock } from "@molis-ai/molis-work-contracts/services/prompts";
import type { HomeTables, SqliteBaseline } from "@molis-ai/molis-work-storage";
import { personalConfigJournal, portableConfigProblem, replicaTransaction, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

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

/** The texts a person wrote themselves, as they were written (decision 91), on the connection and in the transaction of the module that owns the record. */
export const openOwnPromptTexts: OpenOwnPromptTexts = (db, ownerId) => ({
  read(promptId) {
    const row = db.prepare("SELECT body FROM prompt_own_texts WHERE owner_id = ? AND prompt_id = ?").get(ownerId, promptId);
    return row ? String(row.body) : "";
  },
  write(promptId, body) {
    db.prepare("INSERT INTO prompt_own_texts(owner_id, prompt_id, body) VALUES (?, ?, ?) ON CONFLICT(owner_id, prompt_id) DO UPDATE SET body = excluded.body")
      .run(ownerId, promptId, body);
  },
  remove(promptId) {
    db.prepare("DELETE FROM prompt_own_texts WHERE owner_id = ? AND prompt_id = ?").run(ownerId, promptId);
  },
});

/** The person's own version of a prompt, as it was saved. `base_hash` is the default it was written against. */
export interface PromptEdit { key: string; revision: number; base_hash: string; body: string; updated_at: string; actor_id: string }

/** Only test for content. The spaces around it are part of the person's edit. */
export function isPromptEditBody(body: unknown): body is string {
  return typeof body === "string" && body.trim().length > 0;
}

/** Read the person's saved edit on `db` (which may belong to a caller's transaction). */
export function readPromptEdit(db: ReplicaDatabase, key: string): PromptEdit | null {
  return (db.prepare("SELECT * FROM prompt_edits WHERE key = ?").get(key) as unknown as PromptEdit | undefined) ?? null;
}

/** Save a version, or with `body: null` go back to the default; either is a row of the history. */
export function writePromptEdit(
  db: ReplicaDatabase,
  key: string,
  edit: { body: string | null; base_hash: string; actor_id: string },
  now: () => Date = () => new Date(),
): number {
  const at = now().toISOString();
  // One savepoint: a transaction by itself, and part of the caller's when it holds one.
  return replicaTransaction(db, () => {
    const { next } = db.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM prompt_edit_history WHERE key = ?").get(key) as unknown as { next: number };
    if (edit.body === null) db.prepare("DELETE FROM prompt_edits WHERE key = ?").run(key);
    else {
      db.prepare(`INSERT INTO prompt_edits(key,revision,base_hash,body,updated_at,actor_id) VALUES (?,?,?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, base_hash=excluded.base_hash, body=excluded.body, updated_at=excluded.updated_at, actor_id=excluded.actor_id`)
        .run(key, next, edit.base_hash, edit.body, at, edit.actor_id);
    }
    db.prepare("INSERT INTO prompt_edit_history(key,revision,action,body,base_hash,at,actor_id) VALUES (?,?,?,?,?,?,?)")
      .run(key, next, edit.body === null ? "reset" : "save", edit.body, edit.base_hash, at, edit.actor_id);
    return Number(next);
  });
}

/** The physical budget for one portable sync record, independent of local editing and model delivery. */
export const PROMPT_RECORD_BYTES = 384 * 1024;
// A copy is checked together with the id of the space it goes to. The register does not know that id, so room is kept for one.
const SPACE_ROOM = "x".repeat(200);

/** One saved edit as a copy of it travels. */
export function promptRecord(prompt: { owner_id: string; prompt_id: string; title: string }, edit: PromptEdit): PromptOverridesFile {
  const { owner_id, prompt_id, title } = prompt;
  return { format: "molis.prompt-overrides", format_version: 1, exported_at: edit.updated_at,
    overrides: [{ owner_id, prompt_id, title, base_hash: edit.base_hash, body: edit.body }] };
}

/** Why this record may not leave the device, or null. Settings show it and sync skips the key by the same answer. */
export function promptSyncBlock(record: PromptOverridesFile): PromptSyncBlock | null {
  const problem = portableConfigProblem({ space_id: SPACE_ROOM, data: record }, PROMPT_RECORD_BYTES);
  // The record's shape is fixed by `promptRecord`, so this is a mistake in building it, not something the person wrote.
  if (problem === "shape") throw promptErrors.invalid("The prompt sync record is not plain data", { key: "common.error.invalid" });
  return problem;
}

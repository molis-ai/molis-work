import { UI_FILE_PATTERNS, type UiAppearanceSelection, type UiDefinitionRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { withHomeDatabase, withHomeTransaction, type HomeTables } from "@molis-ai/molis-work-storage";

/**
 * The Home's appearance choice in `home.db` (113 ⑩): one row, written by `horizontal/appearance` only. `selection_json` is the chosen
 * selection (no row, or a null one, means none was chosen and the baseline is used); `sync_json` is the personal space's sync journal for it,
 * kept beside the value so one conditional replacement covers both. No revision and no application ledger: setting a value is idempotent and
 * the last one written wins. No version, no upgrade step.
 */
export const APPEARANCE_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/appearance", schema: `
CREATE TABLE IF NOT EXISTS appearance_selection (id INTEGER PRIMARY KEY CHECK (id = 1), selection_json TEXT, sync_json TEXT, updated_at TEXT NOT NULL);
` };

function hasFields(value: unknown, required: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key));
}

const positiveRevision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function isRef(value: unknown): value is UiDefinitionRef {
  return hasFields(value, ["id", "revision"]) && typeof value.id === "string"
    && UI_FILE_PATTERNS.definition_id.test(value.id) && positiveRevision(value.revision);
}

export function isSelection(value: unknown): value is UiAppearanceSelection {
  if (!hasFields(value, ["skin", "font", "mono"]) || !isRef(value.skin) || (value.mono !== null && !isRef(value.mono))) return false;
  const { font } = value;
  return (hasFields(font, ["policy"]) && font.policy === "follow-skin")
    || (hasFields(font, ["policy", "scheme"]) && font.policy === "pinned" && isRef(font.scheme));
}

/** The row as stored: the chosen selection (null when none) and the sync journal (null until the personal space first syncs it). */
export interface AppearanceRow { readonly selection: UiAppearanceSelection | null; readonly sync: string | null }

const EMPTY: AppearanceRow = { selection: null, sync: null };

function parseSelection(text: string | null): UiAppearanceSelection | null {
  if (text === null) return null;
  const value: unknown = JSON.parse(text);
  if (!isSelection(value)) throw new Error("appearance_selection holds no appearance selection");
  return value;
}

function readableSelection(text: string | null): UiAppearanceSelection | null {
  try { return parseSelection(text); } catch { return null; }
}

type Row = { selection_json: string | null; sync_json: string | null };

/** Reads the row; a Home that never chose has none. Throws when the block cannot be read or the stored value is not a selection. */
export function readAppearanceRow(home: string): AppearanceRow {
  const row = withHomeDatabase(home, APPEARANCE_HOME_TABLES, ({ reader }) =>
    reader.prepare("SELECT selection_json, sync_json FROM appearance_selection WHERE id = 1").get() as Row | undefined);
  return row ? { selection: parseSelection(row.selection_json), sync: row.sync_json } : EMPTY;
}

/**
 * What the personal space's sync status keys its cached conflict pages on: the row exactly as stored, so it changes when the choice or its
 * sync journal does and never otherwise. Throws only when the block cannot be read.
 */
export function appearanceSyncRevision(home: string): string {
  const row = withHomeDatabase(home, APPEARANCE_HOME_TABLES, ({ reader }) =>
    reader.prepare("SELECT selection_json, sync_json FROM appearance_selection WHERE id = 1").get() as Row | undefined);
  return JSON.stringify(row ? [row.selection_json, row.sync_json] : null);
}

/**
 * Reads the row for a writer: a stored selection that is not one reads as none, so the next write replaces it instead of failing on it.
 * `sync` is returned as stored; its owner decides whether it is readable. Throws only when the block cannot be read.
 */
export function readAppearanceRowForWrite(home: string): AppearanceRow {
  const row = withHomeDatabase(home, APPEARANCE_HOME_TABLES, ({ reader }) =>
    reader.prepare("SELECT selection_json, sync_json FROM appearance_selection WHERE id = 1").get() as Row | undefined);
  return row ? { selection: readableSelection(row.selection_json), sync: row.sync_json } : EMPTY;
}

/**
 * Replaces the row in one transaction. `check` runs inside it, after the current row is read and before anything is written, so a call
 * cancelled or revoked by then writes nothing (C-09); `next` returns the row to write, or null to leave it (false is returned then).
 */
export function writeAppearanceRow(home: string, check: () => void, next: (current: AppearanceRow) => AppearanceRow | null): boolean {
  return withHomeTransaction(home, APPEARANCE_HOME_TABLES, db => {
    const row = db.prepare("SELECT selection_json, sync_json FROM appearance_selection WHERE id = 1").get() as Row | undefined;
    // A stored value that is not a selection is replaced like any other: the write is what repairs it.
    const current = row ? { selection: readableSelection(row.selection_json), sync: row.sync_json } : EMPTY;
    check();
    const written = next(current);
    if (!written) return false;
    db.prepare(`INSERT INTO appearance_selection (id, selection_json, sync_json, updated_at) VALUES (1, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET selection_json = excluded.selection_json, sync_json = excluded.sync_json, updated_at = excluded.updated_at`)
      .run(written.selection === null ? null : JSON.stringify(written.selection), written.sync, new Date().toISOString());
    return true;
  });
}

import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { UI_FILE_PATTERNS, type UiAppearanceSelection, type UiDefinitionRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { createSyncDocument, isRecord, parseSyncDocumentValue, readFields } from "@molis-ai/molis-work-plugin-sdk";
import { readStorageSpace, withHomeDatabase, withHomeTransaction, type HomeTables } from "@molis-ai/molis-work-storage";
import { assertPortableConfig } from "@molis-ai/molis-work-sync-journal";
import { builtinAppearance } from "./builtins.js";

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
  return isRecord(value) && required.every(key => Object.hasOwn(value, key));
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
type Row = { selection_json: string | null; sync_json: string | null };

function parseSelection(text: string | null): UiAppearanceSelection | null {
  if (text === null) return null;
  const value: unknown = JSON.parse(text);
  if (!isSelection(value)) throw new Error("appearance_selection holds no appearance selection");
  return value;
}

function readableSelection(text: string | null): UiAppearanceSelection | null {
  try { return parseSelection(text); } catch { return null; }
}

const readRawRow = (home: string): Row | undefined =>
  withHomeDatabase(home, APPEARANCE_HOME_TABLES, ({ reader }) =>
    reader.prepare("SELECT selection_json, sync_json FROM appearance_selection WHERE id = 1").get() as Row | undefined);

/** Reads the row; a Home that never chose has none. Throws when the block cannot be read or the stored value is not a selection. */
export function readAppearanceRow(home: string): AppearanceRow {
  const row = readRawRow(home);
  return row ? { selection: parseSelection(row.selection_json), sync: row.sync_json } : EMPTY;
}

/**
 * What the personal space's sync status keys its cached conflict pages on: the row exactly as stored, so it changes when the choice or its
 * sync journal does and never otherwise. Throws only when the block cannot be read.
 */
export function appearanceSyncRevision(home: string): string {
  const row = readRawRow(home);
  return JSON.stringify(row ? [row.selection_json, row.sync_json] : null);
}

/**
 * Reads the row for a writer: a stored selection that is not one reads as none, so the next write replaces it instead of failing on it.
 * `sync` is returned as stored; its owner decides whether it is readable. Throws only when the block cannot be read.
 */
export function readAppearanceRowForWrite(home: string): AppearanceRow {
  const row = readRawRow(home);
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

const appearanceKey = "appearance";
const invalid = () => new ActionError("actions.input_invalid", "Invalid synced appearance selection", { text_key: "common.error.invalid" });
const refuse = (): never => { throw invalid(); };

/** What the personal space syncs: the chosen selection, null while none was chosen. */
interface AppearanceValues { selection: UiAppearanceSelection | null }

function parseValues(value: unknown): AppearanceValues {
  const row = readFields(value, ["selection"], refuse);
  if (row.selection !== null && !isSelection(row.selection)) throw invalid();
  return { selection: row.selection };
}

function readEnvelope(value: unknown): { space_id: unknown; selection: unknown } {
  assertPortableConfig(value, 4096);
  const row = readFields(value, ["space_id", "selection"], refuse);
  return { space_id: row.space_id, selection: row.selection };
}

/**
 * The personal space's sync document over the `appearance_selection` row: `sync_json` holds the whole document (journal and value) and is
 * replaced together with `selection_json` in one transaction, so the value the Home uses and the value it syncs are never apart.
 */
export function appearanceDocument(home: string, spaceId: string, actor: string, authorize: () => void, changed: () => void) {
  const check = () => {
    authorize();
    const space = readStorageSpace(home);
    if (space?.kind !== "personal" || space.spaceId !== spaceId || space.ownerUserId !== actor) throw new ActionError("actions.forbidden", "Appearance selection belongs to another personal space", { text_key: "common.error.forbidden" });
  };
  const received = (value: unknown) => {
    const row = readEnvelope(value);
    if (row.space_id !== spaceId || !isSelection(row.selection)) throw invalid();
    return row.selection;
  };
  // A journal that cannot be read reads as none, so the next write starts a fresh one over it instead of failing on it for good;
  // compareAndSet compares against the same reading.
  const readableSync = (text: string | null) => {
    if (text === null) return null;
    try {
      parseSyncDocumentValue(JSON.parse(text), spaceId, parseValues);
      return text;
    } catch { return null; }
  };
  const document = createSyncDocument<AppearanceValues>({
    spaceId, authorize: check, initial: () => ({ selection: null }), validate: parseValues,
    storage: {
      read: () => readableSync(readAppearanceRowForWrite(home).sync),
      compareAndSet(expected, value) {
        const { data } = parseSyncDocumentValue(JSON.parse(value), spaceId, parseValues);
        let before: UiAppearanceSelection | null = null;
        const written = writeAppearanceRow(home, check, current => {
          before = current.selection;
          return readableSync(current.sync) === expected ? { selection: data.selection, sync: value } : null;
        });
        if (written && !isDeepStrictEqual(before, data.selection)) changed();
        return written;
      },
    },
    authorizeKey(_data, key, value) {
      check();
      if (key !== appearanceKey) throw invalid();
      if (value !== undefined && value !== null) received(value);
    },
    readReceived: (_key, value) => readEnvelope(value),
    observe: data => data.selection ? new Map([[appearanceKey, JSON.stringify(data.selection)]]) : new Map(),
    read: data => data.selection ? { space_id: spaceId, selection: data.selection } : null,
    belongsToProject: () => false,
    apply(data, _key, value) {
      const chosen = value === null ? builtinAppearance().baselineSelection : received(value);
      if (builtinAppearance().resolve(chosen).problems.length) throw new ActionError("actions.unavailable", "Synced appearance unavailable on this device", { text_key: "workbench.appearance.error.device-unavailable", details: { sync_waiting: true } });
      data.selection = chosen;
    },
  });
  // A choice made before the personal space synced it joins the document once, as this device's change.
  const seed = () => {
    const row = readAppearanceRowForWrite(home);
    if (readableSync(row.sync) !== null || row.selection === null) return;
    const chosen = row.selection;
    document.update(data => { data.selection = chosen; });
  };
  return {
    update(selection: UiAppearanceSelection) {
      seed();
      document.update(data => { data.selection = selection; });
      // The journal already holding this choice writes nothing, so a stored value that could not be read is repaired here.
      writeAppearanceRow(home, check, current => isDeepStrictEqual(current.selection, selection) ? null : { selection, sync: current.sync });
    },
    replica: {
      ...document.replica, maintain: seed,
      next: options => {
        seed();
        return document.replica.next(options);
      },
      receive: (event, options) => {
        seed();
        document.replica.receive(event, options);
      },
    } satisfies SyncReplicaAdapter,
  };
}

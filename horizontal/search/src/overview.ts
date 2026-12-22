import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  OVERVIEW_KINDS, OVERVIEW_SUMMARY_FIELDS, OVERVIEW_TABLE, type OverviewIndexRow, type OverviewKind, type OverviewReadRequest,
  type OverviewReadResult, type OverviewSummaryField,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OverviewIndexLibrary, OverviewIndexPort, OverviewIndexStage, OverviewIndexStoredRow, OverviewTableRow } from "@molis-ai/molis-work-contracts/services/search";
import { checkOverviewRow } from "@molis-ai/molis-work-plugin-sdk";
import { openHomeSqliteFile, openSearchStoreDatabase, readSqliteKeysetPage } from "@molis-ai/molis-work-storage";

// The Home's overview index (specs/unified-partition-plugins §6.1, batch 106): two rebuildable tables beside the search index in
// `search/search.db`. Plugins' overview tables are read on SQLITE_OPEN_READONLY without waking any plugin or supervisor.

export type OverviewLibrary = OverviewIndexLibrary;
export type OverviewReach = readonly { readonly partition_id: string; readonly fields: readonly OverviewSummaryField[] }[];
export interface OverviewGrant {
  readonly partition_id: string;
  readonly fields: readonly OverviewSummaryField[];
}
export type PartitionRootOf = (homeDirectory: string, partitionId: string) => string;

type OverviewCaller = Pick<ActionCallContext, "actor_id" | "audience" | "principal" | "delegated_by" | "scene_binding" | "host_plugin" | "calling_plugin_uuid" | "audit_actor_id">
  & Partial<Pick<ActionCallContext, "project_id">>;

export function overviewReaderKind(caller: OverviewCaller): "person" | "assistant" | null {
  if (caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.delegated_by !== undefined || caller.scene_binding !== undefined || caller.host_plugin || caller.calling_plugin_uuid) return null;
  if (caller.audience === "user" && isDirectHuman({ ...caller, project_id: caller.project_id ?? null })) return "person";
  if (caller.audience === "agent" && caller.principal.kind === "assistant"
    && typeof caller.audit_actor_id === "string" && caller.audit_actor_id.startsWith("assistant:") && caller.audit_actor_id.length > "assistant:".length) {
    return "assistant";
  }
  return null;
}

export function overviewReach(caller: OverviewCaller,
  now: { readonly readable: readonly string[]; readonly grants: readonly OverviewGrant[] }): OverviewReach {
  const kind = overviewReaderKind(caller);
  if (kind === null) throw new ActionError("actions.forbidden", "Overview read denied for this caller", { text_key: "common.error.forbidden" });
  const readable = new Set(now.readable);
  if (kind === "person") return [...readable].map(partition_id => ({ partition_id, fields: OVERVIEW_SUMMARY_FIELDS }));
  const fields = new Map<string, Set<OverviewSummaryField>>();
  for (const grant of now.grants) {
    if (!readable.has(grant.partition_id)) continue;
    const kept = fields.get(grant.partition_id) ?? new Set<OverviewSummaryField>();
    for (const field of grant.fields) if ((OVERVIEW_SUMMARY_FIELDS as readonly string[]).includes(field)) kept.add(field);
    fields.set(grant.partition_id, kept);
  }
  return [...fields].filter(([, kept]) => kept.size > 0).map(([partition_id, kept]) => ({ partition_id, fields: [...kept] }));
}

export interface OverviewServiceOptions {
  readonly invalidated?: (partition: string, install?: string) => void;
  readonly reminders?: (library: OverviewLibrary, stage: Pick<OverviewIndexStage, "reminders" | "reminder">) => Generator<void>;
  readonly readAttention?: (library: OverviewLibrary, request: PageRequest) => Page<OverviewTableRow> | null;
}

export class OverviewService {
  constructor(private readonly port: OverviewIndexPort, private readonly options: OverviewServiceOptions = {}) {}

  markDirty(partitionId: string, installId?: string): void {
    this.options.invalidated?.(partitionId, installId);
    this.port.markDirty(partitionId, installId);
  }

  stale(library: OverviewLibrary): boolean {
    const state = this.port.state(library.partition_id, library.install_id);
    return state === null || state.dirty;
  }

  *refresh(library: OverviewLibrary): Generator<void, number | null> {
    const pages = library.table === "attention" ? this.attentionPages(library) : this.port.readLibrary(library);
    if (!pages) { this.port.track(library); return null; }
    let part = pages.next();
    if (part.done && !part.value) { this.port.track(library); return null; }
    let stage: OverviewIndexStage, count = 0;
    try {
      stage = this.port.stage(library);
      yield* stage.clear();
      while (!part.done) {
        const page = part.value;
        const rows = page.items.flatMap(raw => {
          const parsed = checkedColumns(raw);
          return parsed ? [{ row: storedRow(library, parsed), sortAt: sortAt(parsed.columns) }] : [];
        });
        stage.write(rows);
        count += rows.length;
        if (page.next_cursor !== null) yield;
        part = pages.next();
      }
      if (!part.value) return null;
    } finally { pages.return(false); }
    if (this.options.reminders) yield* this.options.reminders(library, stage);
    stage.publish();
    yield* stage.discardPrevious();
    return count;
  }

  private *attentionPages(library: OverviewLibrary): Generator<Page<OverviewTableRow>, boolean> {
    let cursor: string | null = null;
    do {
      const page: Page<OverviewTableRow> | null | undefined = this.options.readAttention?.(library, { cursor });
      if (!page) return false;
      yield page;
      cursor = page.next_cursor;
    } while (cursor !== null);
    return true;
  }

  row(library: OverviewLibrary, kind: string, rowId: string): OverviewIndexStoredRow | null {
    if (!(OVERVIEW_KINDS as readonly string[]).includes(kind)) return null;
    const { partition_id, install_id } = library;
    return this.port.rows({ partitions: [partition_id], kinds: [kind], ownerRow: { install_id, row_id: rowId }, page_size: 1 }).items[0] ?? null;
  }

  removeInstall(installId: string, partitionId?: string): void { this.port.removeInstall(installId, partitionId); }
  removePartition(partitionId: string): void { this.port.removePartition(partitionId); }

  read(reach: () => OverviewReach, query: OverviewReadRequest = {}, reader?: string): OverviewReadResult {
    const before = reachMap(reach());
    const kinds = (query.kinds ?? OVERVIEW_KINDS).filter(kind => (OVERVIEW_KINDS as readonly string[]).includes(kind));
    const page = this.port.rows({ ...query, reader, partitions: [...before.keys()], kinds });
    const after = reachMap(reach());
    if (!after.size) return { items: [], next_cursor: null };
    const items = page.items.flatMap(row => {
      const first = before.get(row.partition_id), second = after.get(row.partition_id);
      if (!first || !second) return [];
      const fields = Object.fromEntries(Object.entries(row.fields).filter(([field]) => first.has(field) && second.has(field)));
      if (Object.keys(fields).length === 0) return [];
      return [{ partition_id: row.partition_id, install_id: row.install_id, plugin_id: row.plugin_id, kind: row.kind, row_id: row.row_id,
        fields: fields as OverviewIndexRow["fields"] }];
    });
    return { items, next_cursor: page.next_cursor };
  }

  close(): void { this.port.close(); }
}

function reachMap(reach: OverviewReach): Map<string, Set<string>> {
  return new Map(reach.map(entry => [entry.partition_id, new Set<string>(entry.fields)]));
}

interface ParsedOverviewRow { columns: OverviewTableRow; tags: unknown; needs: unknown }

function checkedColumns(row: OverviewTableRow): ParsedOverviewRow | null {
  let tags: unknown, needs: unknown;
  try {
    if (typeof row.tags_json === "string") tags = JSON.parse(row.tags_json);
    if (typeof row.needs_json === "string") needs = JSON.parse(row.needs_json);
  } catch {
    return null;
  }
  const flag = (value: unknown) => value === null || value === undefined ? undefined : value === 1 ? true : value === 0 ? false : value;
  const open = typeof row.open_surface === "string" || typeof row.open_id === "string" ? { surface: row.open_surface, id: row.open_id } : null;
  const checked = checkOverviewRow(row.kind, { ...row, tags: tags ?? undefined, needs: needs ?? undefined, all_day: flag(row.all_day), waiting: flag(row.waiting), open });
  if ("problem" in checked) return null;
  const columns: Record<string, string | number | null> = {};
  for (const [column, value] of Object.entries(checked.columns)) if (typeof value === "string" || typeof value === "number" || value === null) columns[column] = value;
  return { columns, tags: tags ?? null, needs: needs ?? null };
}

function storedRow(library: OverviewLibrary, { columns: row, tags, needs }: ParsedOverviewRow): OverviewIndexStoredRow {
  const fields: Record<string, unknown> = {};
  for (const field of OVERVIEW_SUMMARY_FIELDS) {
    const value = field === "tags" ? tags
      : field === "needs" ? needs
        : field === "all_day" || field === "waiting" ? (row[field] === null || row[field] === undefined ? null : Number(row[field]) === 1)
          : field === "open" ? (typeof row.open_surface === "string" && typeof row.open_id === "string" ? { surface: row.open_surface, id: row.open_id } : null)
            : row[field];
    if (value !== null && value !== undefined) fields[field] = value;
  }
  return { partition_id: library.partition_id, install_id: library.install_id, plugin_id: library.plugin_id, kind: String(row.kind) as OverviewKind,
    row_id: String(row.row_id), fields };
}

function sortAt(row: OverviewTableRow): string | null {
  for (const field of ["due_at", "starts_at", "occurred_at", "updated_at"]) {
    const value = row[field];
    if (typeof value === "string") {
      const parsed = Date.parse(value);
      return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
    }
  }
  return null;
}

// ---- overview index storage -------------------------------------------------------------------------------------------------------

const OVERVIEW_INDEX_VERSION = "1";
type Row = Record<string, unknown>;

function isPartitionLibraryConfined(homeDirectory: string, partitionRoot: PartitionRootOf, partitionId: string, candidate: string): boolean {
  if (!partitionId || partitionId.includes("/") || partitionId.includes("\\") || partitionId === "." || partitionId === "..") return false;
  const rawHome = path.resolve(homeDirectory);
  let realHome: string;
  try { realHome = realpathSync(rawHome); } catch { return false; }
  let normalized = path.resolve(candidate);
  if (normalized.startsWith(rawHome + path.sep)) normalized = path.join(realHome, path.relative(rawHome, normalized));
  let expectedRoot: string;
  try { expectedRoot = partitionRoot(realHome, partitionId); } catch { return false; }
  if (normalized !== expectedRoot && !normalized.startsWith(expectedRoot + path.sep)) return false;
  const relative = path.relative(realHome, normalized);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
  let current = realHome;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    try { if (lstatSync(current).isSymbolicLink()) return false; }
    catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") break;
      return false;
    }
  }
  const rest: string[] = [];
  let at = normalized, resolved = normalized;
  for (;;) {
    try { resolved = path.join(realpathSync(at), ...rest.reverse()); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") return false;
      const parent = path.dirname(at);
      if (parent === at) break;
      rest.push(path.basename(at));
      at = parent;
    }
  }
  return resolved === expectedRoot || resolved.startsWith(expectedRoot + path.sep);
}

function inTransaction(db: DatabaseSync, run: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try { run(); db.exec("COMMIT"); }
  catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw error;
  }
}

function initOverviewSchema(db: DatabaseSync): Buffer {
  try {
    inTransaction(db, () => {
      db.exec("CREATE TABLE IF NOT EXISTS overview_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      db.exec("INSERT OR IGNORE INTO overview_meta (key, value) VALUES ('cursor-key', hex(randomblob(32)))");
      const version = (db.prepare("SELECT value FROM overview_meta WHERE key = 'schema'").get() as Row | undefined)?.value;
      if (version !== OVERVIEW_INDEX_VERSION) {
        db.exec(`DROP TABLE IF EXISTS overview_rows; DROP TABLE IF EXISTS overview_libraries;
        CREATE TABLE overview_libraries (partition_id TEXT NOT NULL, install_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
          dirty INTEGER NOT NULL CHECK (dirty IN (0, 1)), generation INTEGER NOT NULL DEFAULT 0, refreshed_at TEXT, PRIMARY KEY (partition_id, install_id));
        CREATE TABLE overview_rows (partition_id TEXT NOT NULL, install_id TEXT NOT NULL, plugin_id TEXT NOT NULL, kind TEXT NOT NULL,
          row_id TEXT NOT NULL, fields_json TEXT NOT NULL, sort_at TEXT, generation INTEGER NOT NULL, remind_at TEXT, PRIMARY KEY (partition_id, install_id, generation, kind, row_id));
        CREATE INDEX overview_row_reminders ON overview_rows (partition_id, install_id, generation, kind, row_id) WHERE remind_at IS NOT NULL;
        CREATE INDEX overview_rows_kind ON overview_rows (kind, sort_at);
        CREATE INDEX overview_rows_page ON overview_rows (coalesce(sort_at, '~'), partition_id, row_id, install_id, kind);`);
        db.prepare("INSERT OR REPLACE INTO overview_meta (key, value) VALUES ('schema', ?)").run(OVERVIEW_INDEX_VERSION);
      }
    });
  } catch (error) {
    try { db.close(); } catch { /* closing failed handle */ }
    throw error;
  }
  return Buffer.from(String(db.prepare("SELECT value FROM overview_meta WHERE key = 'cursor-key'").get()!.value), "hex");
}

function readOverviewLibrary(options: { readonly homeDirectory: string; readonly partitionRoot: PartitionRootOf }, library: OverviewIndexLibrary) {
  if (library.table === "attention") return null;
  if (!isPartitionLibraryConfined(options.homeDirectory, options.partitionRoot, library.partition_id, library.path)) return null;
  const kinds = library.kinds.filter(kind => (OVERVIEW_KINDS as readonly string[]).includes(kind));
  return (function* () {
    let source: DatabaseSync | undefined;
    try {
      let stat: ReturnType<typeof lstatSync>;
      try { stat = lstatSync(library.path); }
      catch (error) { return (error as NodeJS.ErrnoException | null)?.code === "ENOENT"; }
      if (stat.isSymbolicLink() || !stat.isFile()) return false;
      source = openHomeSqliteFile(library.path, { readOnly: true });
      const wal = source.prepare("PRAGMA journal_mode").get()?.journal_mode === "wal";
      if (wal) source.exec("BEGIN");
      const revision = source.prepare("PRAGMA data_version");
      const initial = wal ? undefined : revision.get()?.data_version;
      if (!source.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(OVERVIEW_TABLE)) return true;
      let cursor: string | null = null;
      do {
        const page = readSqliteKeysetPage(source, { cursor }, `SELECT * FROM ${OVERVIEW_TABLE} WHERE kind IN (SELECT value FROM json_each(?))`,
          [JSON.stringify(kinds)], ["kind", "row_id"], "overview.rebuild", [library.path, library.install_id, kinds]);
        yield { ...page, items: page.items.map(columns => columns as OverviewTableRow) };
        cursor = page.next_cursor;
      } while (cursor !== null);
      return wal || revision.get()?.data_version === initial;
    } catch { return false; }
    finally { source?.close(); }
  })();
}

function createOverviewStage(db: DatabaseSync, library: OverviewIndexLibrary, track: (library: OverviewIndexLibrary) => void): OverviewIndexStage {
  track(library);
  const { partition_id, install_id, plugin_id } = library;
  const scope = "partition_id = ? AND install_id = ?";
  const previous = Number(db.prepare(`SELECT generation FROM overview_libraries WHERE ${scope}`).get(partition_id, install_id)!.generation);
  const generation = 1 - previous;
  const clear = function* (slot: number) {
    const remove = db.prepare(`DELETE FROM overview_rows WHERE rowid IN (SELECT rowid FROM overview_rows WHERE ${scope} AND generation = ? LIMIT ?)`);
    while (Number(remove.run(partition_id, install_id, slot, 200).changes) === 200) yield;
  };
  const put = db.prepare("INSERT OR REPLACE INTO overview_rows VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const find = db.prepare(`SELECT remind_at FROM overview_rows WHERE ${scope} AND generation = ? AND kind = ? AND row_id = ?`);
  return {
    clear: () => clear(generation),
    write(rows) {
      inTransaction(db, () => {
        for (const { row, sortAt: sort } of rows) put.run(partition_id, install_id, plugin_id, row.kind, row.row_id,
          JSON.stringify(row.fields), sort, generation, typeof row.fields.remind_at === "string" ? row.fields.remind_at : null);
      });
    },
    reminder(entryKey) {
      const split = entryKey.indexOf(":");
      const time = find.get(partition_id, install_id, generation, entryKey.slice(0, split), entryKey.slice(split + 1))?.remind_at;
      return typeof time === "string" ? time : null;
    },
    *reminders() {
      let cursor: string | null = null;
      do {
        const page = readSqliteKeysetPage(db, { cursor }, `SELECT kind, row_id, remind_at FROM overview_rows
          WHERE ${scope} AND generation = ? AND remind_at IS NOT NULL`, [partition_id, install_id, generation], ["kind", "row_id"], "overview.reminders");
        if (page.items.length) yield page.items.map(row => ({ entry_key: `${row.kind}:${row.row_id}`, due_at: String(row.remind_at) }));
        cursor = page.next_cursor;
      } while (cursor !== null);
    },
    publish() {
      db.prepare(`UPDATE overview_libraries SET generation = ?, dirty = 0, refreshed_at = ? WHERE ${scope}`)
        .run(generation, new Date().toISOString(), partition_id, install_id);
    },
    discardPrevious: () => clear(previous),
  };
}

export function openOverviewIndex(options: { readonly homeDirectory: string; readonly partitionRoot: PartitionRootOf }): OverviewIndexPort {
  const db = openSearchStoreDatabase(options.homeDirectory, "overview index");
  const cursorKey = initOverviewSchema(db);
  const removeWhere = (where: string, parameters: readonly string[]) => inTransaction(db, () => {
    for (const table of ["overview_rows", "overview_libraries"]) db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...parameters);
  });
  const track = (library: OverviewIndexLibrary) => {
    db.prepare(`INSERT INTO overview_libraries (partition_id, install_id, plugin_id, dirty) VALUES (?, ?, ?, 1)
      ON CONFLICT (partition_id, install_id) DO UPDATE SET plugin_id = excluded.plugin_id`).run(library.partition_id, library.install_id, library.plugin_id);
  };
  return {
    state(partitionId, installId) {
      const row = db.prepare("SELECT dirty FROM overview_libraries WHERE partition_id = ? AND install_id = ?").get(partitionId, installId) as Row | undefined;
      return row ? { dirty: Number(row.dirty) === 1 } : null;
    },
    track,
    markDirty(partitionId, installId) {
      if (installId === undefined) db.prepare("UPDATE overview_libraries SET dirty = 1 WHERE partition_id = ?").run(partitionId);
      else db.prepare("UPDATE overview_libraries SET dirty = 1 WHERE partition_id = ? AND install_id = ?").run(partitionId, installId);
    },
    readLibrary: library => readOverviewLibrary(options, library),
    stage: library => createOverviewStage(db, library, track),
    removeInstall(installId, partitionId) {
      if (partitionId === undefined) removeWhere("install_id = ?", [installId]);
      else removeWhere("install_id = ? AND partition_id = ?", [installId, partitionId]);
    },
    removePartition(partitionId) { removeWhere("partition_id = ?", [partitionId]); },
    rows(query) {
      if (!query.partitions.length || !query.kinds.length) return { items: [], next_cursor: null };
      const owner = query.ownerRow;
      const page = readSqliteKeysetPage(db, query, `SELECT overview_rows.*, coalesce(sort_at, '~') AS sort_key
        FROM overview_rows JOIN overview_libraries USING (partition_id, install_id)
        WHERE overview_rows.generation = overview_libraries.generation AND dirty = 0 AND partition_id IN (SELECT value FROM json_each(?)) AND kind IN (SELECT value FROM json_each(?))
        ${owner ? "AND overview_rows.install_id = ? AND row_id = ?" : ""}`,
        [JSON.stringify(query.partitions), JSON.stringify(query.kinds), ...(owner ? [owner.install_id, owner.row_id] : [])],
        ["sort_key", "partition_id", "row_id", "install_id", "kind"], query.reader ?? "overview.index", ["overview", [...query.kinds].sort(), owner], cursorKey);
      const items = page.items.map((row): OverviewIndexStoredRow => ({ partition_id: String(row.partition_id), install_id: String(row.install_id),
        plugin_id: String(row.plugin_id), kind: row.kind as OverviewKind, row_id: String(row.row_id), fields: JSON.parse(String(row.fields_json)) }));
      return { items, next_cursor: page.next_cursor };
    },
    close() { db.close(); },
  };
}

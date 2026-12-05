import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { openLocalAead, sealLocalAead } from "./local-aead.js";
import { readSqliteKeysetPage } from "../sqlite-keyset-page.js";
import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { OVERVIEW_KINDS, OVERVIEW_MAIN_TABLE, OVERVIEW_TABLE, type OverviewKind } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OverviewIndexLibrary, OverviewIndexPort, OverviewIndexStoredRow, OverviewTableRow } from "@molis-ai/molis-work-contracts/services/search";
import { homeSqlitePath, openHomeSqliteDatabase, openHomeSqliteFile } from "../home-sqlite.js";
import { isRebuildableSearchDbError, searchIndexIntegrityError, TEXT_SEARCH_STORE } from "./text-search-index.js";

/**
 * Where a partition's files live in a Home: the Home's layout has one owner (`modules/projects`' `partitionRoot`), which the Host passes in;
 * storage does not spell it again.
 */
export type PartitionRootOf = (homeDirectory: string, partitionId: string) => string;

/** Verifies `candidate` stays strictly inside `partitionId`'s root under `homeDirectory` with no symlink segment. */
function isPartitionLibraryConfined(homeDirectory: string, partitionRoot: PartitionRootOf, partitionId: string, candidate: string): boolean {
  if (!partitionId || partitionId.includes("/") || partitionId.includes("\\") || partitionId === "." || partitionId === "..") return false;
  const rawHome = path.resolve(homeDirectory);
  let realHome: string;
  try { realHome = realpathSync(rawHome); } catch { return false; }
  let normalized = path.resolve(candidate);
  if (normalized.startsWith(rawHome + path.sep)) {
    normalized = path.join(realHome, path.relative(rawHome, normalized));
  }
  let expectedRoot: string;
  try { expectedRoot = partitionRoot(realHome, partitionId); } catch { return false; }
  if (normalized !== expectedRoot && !normalized.startsWith(expectedRoot + path.sep)) return false;
  const relative = path.relative(realHome, normalized);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
  let current = realHome;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") break;
      return false;
    }
  }
  const rest: string[] = [];
  let at = normalized;
  let resolved = normalized;
  for (;;) {
    try {
      resolved = path.join(realpathSync(at), ...rest.reverse());
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") return false;
      const parent = path.dirname(at);
      if (parent === at) break;
      rest.push(path.basename(at));
      at = parent;
    }
  }
  return resolved === expectedRoot || resolved.startsWith(expectedRoot + path.sep);
}

/**
 * The overview index's storage (specs/unified-partition-plugins §6.1, batch 106): two tables beside the search index in the Home's
 * rebuildable `search/search.db`, with their own version in `overview_meta`, so an outdated layout is dropped and every library read
 * again. Like the search index it is a cache, never a second copy of a fact: the plugins' overview tables are the owners, read here on a
 * read-only connection (`SQLITE_OPEN_READONLY`) that runs nothing of the plugin.
 */
const OVERVIEW_INDEX_VERSION = "1";
type Row = Record<string, unknown>;

export function openOverviewIndex(options: { readonly homeDirectory: string; readonly partitionRoot: PartitionRootOf }): OverviewIndexPort {
  const dbPath = homeSqlitePath(options.homeDirectory, TEXT_SEARCH_STORE);
  const open = (): DatabaseSync => {
    const handle = openHomeSqliteDatabase(options.homeDirectory, TEXT_SEARCH_STORE, undefined, {
      busyTimeoutMs: 5000,
      journalMode: "wal",
      synchronous: "NORMAL",
    });
    try {
      const check = handle.prepare("PRAGMA quick_check").all() as Row[];
      if (!check.every(row => Object.values(row).every(value => value === "ok"))) {
        throw searchIndexIntegrityError("overview index failed integrity check");
      }
      return handle;
    } catch (error) {
      try { handle.close(); } catch { /* closing failed handle */ }
      throw error;
    }
  };
  let db: DatabaseSync;
  try {
    db = open();
  } catch (error) {
    if (!isRebuildableSearchDbError(error)) throw error;
    for (const suffix of ["", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) rmSync(dbPath + suffix, { force: true });
    db = open();
  }
  const transaction = (run: () => void) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      run();
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
      throw error;
    }
  };
  try {
    transaction(() => {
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
  // A position can contain an installation or ordering time outside the reader's grants. Keep it opaque across reads and restarts.
  const cursorKey = { key: Buffer.from(String(db.prepare("SELECT value FROM overview_meta WHERE key = 'cursor-key'").get()!.value), "hex"), aad: Buffer.from("overview.read") };
  const removeWhere = (where: string, parameters: readonly string[]) => transaction(() => {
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
    readLibrary(library) {
      // The attention projection is its owner module's read (OverviewService's `readAttention`), never a table this index names.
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
          // WAL readers keep a snapshot without blocking a writer. A rollback-journal source releases
          // its read lock between pages and rejects the generation if a writer committed meanwhile.
          const wal = source.prepare("PRAGMA journal_mode").get()?.journal_mode === "wal";
          if (wal) source.exec("BEGIN");
          const revision = source.prepare("PRAGMA data_version");
          const initial = wal ? undefined : revision.get()?.data_version;
          const main = library.table === "main", name = main ? OVERVIEW_MAIN_TABLE : OVERVIEW_TABLE;
          if (!source.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name)) return true;
          let cursor: string | null = null;
          do {
            const page = readSqliteKeysetPage(source, { cursor }, `SELECT * FROM ${name} WHERE ${main ? "install_id = ? AND " : ""}kind IN (SELECT value FROM json_each(?))`,
              [...(main ? [library.install_id] : []), JSON.stringify(kinds)], ["kind", "row_id"]);
            yield { ...page, items: page.items.map(({ install_id: _install, ...columns }) => columns as OverviewTableRow) };
            cursor = page.next_cursor;
          } while (cursor !== null);
          return wal || revision.get()?.data_version === initial;
        } catch { return false; }
        finally { source?.close(); }
      })();
    },
    stage(library) {
      track(library);
      const { partition_id, install_id, plugin_id } = library;
      const scope = "partition_id = ? AND install_id = ?";
      const previous = Number(db.prepare(`SELECT generation FROM overview_libraries WHERE ${scope}`).get(partition_id, install_id)!.generation);
      const generation = 1 - previous;
      const clear = function* (slot: number) {
        const remove = db.prepare(`DELETE FROM overview_rows WHERE rowid IN
          (SELECT rowid FROM overview_rows WHERE ${scope} AND generation = ? LIMIT ?)`);
        while (Number(remove.run(partition_id, install_id, slot, 200).changes) === 200) yield;
      };
      const put = db.prepare("INSERT OR REPLACE INTO overview_rows VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
      const find = db.prepare(`SELECT remind_at FROM overview_rows WHERE ${scope} AND generation = ? AND kind = ? AND row_id = ?`);
      return {
        clear: () => clear(generation),
        write(rows) {
          transaction(() => {
            for (const { row, sortAt } of rows) put.run(partition_id, install_id, plugin_id, row.kind, row.row_id,
              JSON.stringify(row.fields), sortAt, generation, typeof row.fields.remind_at === "string" ? row.fields.remind_at : null);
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
              WHERE ${scope} AND generation = ? AND remind_at IS NOT NULL`, [partition_id, install_id, generation], ["kind", "row_id"]);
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
    },
    removeInstall(installId, partitionId) {
      if (partitionId === undefined) removeWhere("install_id = ?", [installId]);
      else removeWhere("install_id = ? AND partition_id = ?", [installId, partitionId]);
    },
    removePartition(partitionId) {
      removeWhere("partition_id = ?", [partitionId]);
    },
    rows(query) {
      if (!query.partitions.length || !query.kinds.length) return { items: [], next_cursor: null };
      let cursor = query.cursor;
      if (cursor != null) {
        try { cursor = Buffer.from(openLocalAead("overview", { ...cursorKey, encrypted: cursor })).toString("utf8"); }
        catch { throw new ActionError("actions.input_invalid", "总览分页游标无效"); }
      }
      const owner = query.ownerRow;
      const page = readSqliteKeysetPage(db, { ...query, cursor }, `SELECT overview_rows.*, coalesce(sort_at, '~') AS sort_key
        FROM overview_rows JOIN overview_libraries USING (partition_id, install_id)
        WHERE overview_rows.generation = overview_libraries.generation AND dirty = 0 AND partition_id IN (SELECT value FROM json_each(?)) AND kind IN (SELECT value FROM json_each(?))
        ${owner ? "AND overview_rows.install_id = ? AND row_id = ?" : ""}`,
        [JSON.stringify(query.partitions), JSON.stringify(query.kinds), ...(owner ? [owner.install_id, owner.row_id] : [])],
        ["sort_key", "partition_id", "row_id", "install_id", "kind"]);
      const items = page.items.map((row): OverviewIndexStoredRow => ({ partition_id: String(row.partition_id), install_id: String(row.install_id),
        plugin_id: String(row.plugin_id), kind: row.kind as OverviewKind, row_id: String(row.row_id), fields: JSON.parse(String(row.fields_json)) }));
      return { items, next_cursor: page.next_cursor === null ? null : sealLocalAead("overview", { ...cursorKey, plaintext: Buffer.from(page.next_cursor) }) };
    },
    close() {
      db.close();
    },
  };
}

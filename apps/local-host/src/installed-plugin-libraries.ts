import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomePluginDatabaseDeclaration, HomeStoreDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { inspectPluginHomeSchema, type PluginProjectSchemaInspector } from "@molis-ai/molis-work-plugin-runtime";
import { checkSqliteBaselineVersion, readStorageSpace, readDatabaseSpace, STORAGE_SPACE_SCHEMA_SQL, describeSqliteBaseline, describeSqliteSchema, homeSqlitePath, listSqliteObjects, snapshotFileStat, openBaselineHomeSqlite, openHomeSqliteFile, pluginLibraryFile, type SqliteBaseline, type SqliteBaselineDatabase } from "@molis-ai/molis-work-storage";

// A library in the Home for a plugin the Host did not ship (PG-022 P1b, specs/archive/repository-anti-corruption/slices/pg022-manifest-declarations.md).
// The plugin declares it in its Manifest (`databases.home`), like a shipped one, and it is where every plugin library is: `<Home>/libraries/<plugin_uuid>.db`
// (`pluginLibraryFile`), so the file's name is its owner and no other plugin can reach it. The Home holds one install record per UUID, and the UUID
// is the install record's, never the Manifest's word. This ledger keeps, per plugin, the publisher that made the library and the version and schema
// it was made at: another publisher's package with the same UUID never opens or removes it, and a release that declares another version or schema
// is refused instead of opening the old tables under a new declaration. Purge and export read the same rows.

export const installedLibraryErrors = defineErrorCodes("plugin.home_database", {
  /** A library file is in the Home with no ledger row: this installation did not make it. */
  object_taken: "conflict",
  /** The library was made under another publisher's signature for the same UUID. */
  publisher_mismatch: "forbidden",
  version_mismatch: "conflict",
  shape_mismatch: "conflict",
});

const LEDGER_BASELINE: SqliteBaseline = {
  version: 1,
  schema: `
    CREATE TABLE IF NOT EXISTS plugin_home_libraries (
      plugin_id TEXT PRIMARY KEY,
      publisher_signature TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      schema_digest TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `,
};

/** The ledger's own store in the Home's registry: removed with the others by `uninstall --purge-user-data`. */
export const INSTALLED_LIBRARIES_HOME_STORE: HomeStoreDeclaration = { path: "plugin-libraries", library: { baseline: LEDGER_BASELINE } };

/** The installation a library is claimed for: the UUID and publisher its install record holds, not what the Manifest says now. */
export interface InstalledLibraryOwner {
  readonly plugin_id: string;
  readonly publisher_signature: string;
}

interface LedgerRow { plugin_id: string; publisher_signature: string; version: number; schema_digest: string }

const LEDGER_COLUMNS = "plugin_id, publisher_signature, version, schema_digest";

/** Whether a library is bound to this Home's storage space with exactly the baseline's tables. */
function matchesScopedLibrary(db: SqliteBaselineDatabase, baseline: SqliteBaseline, home: string): boolean {
  const expected = readStorageSpace(home), actual = readDatabaseSpace(db);
  return expected !== null && JSON.stringify(expected) === JSON.stringify(actual)
    && JSON.stringify(describeSqliteSchema(db)) === JSON.stringify(describeSqliteBaseline({ ...baseline, schema: STORAGE_SPACE_SCHEMA_SQL + baseline.schema }));
}

/** The ledger's rows, read without writing: which installed plugins have a library in the Home, at which version and schema. */
export function installedLibrarySnapshots(home: string): readonly LedgerRow[] {
  const file = homeSqlitePath(home, INSTALLED_LIBRARIES_HOME_STORE.path);
  if (!existsSync(file)) return [];
  snapshotFileStat(file);
  const ledger = openHomeSqliteFile(file, { readOnly: true });
  try {
    if (!checkSqliteBaselineVersion(ledger, file, LEDGER_BASELINE, home) || !matchesScopedLibrary(ledger, LEDGER_BASELINE, home)) {
      throw installedLibraryErrors.shape_mismatch("安装库账本不是现行版本或完整结构，未枚举快照");
    }
    const rows: LedgerRow[] = [];
    for (const row of ledger.prepare(`SELECT ${LEDGER_COLUMNS} FROM plugin_home_libraries ORDER BY plugin_id`).all()) {
      if (typeof row.plugin_id !== "string" || !isPluginUuid(row.plugin_id) || typeof row.publisher_signature !== "string" || !row.publisher_signature || typeof row.version !== "number" || typeof row.schema_digest !== "string"
        || !Number.isSafeInteger(row.version) || row.version < 1 || !/^[0-9a-f]{64}$/u.test(row.schema_digest)) {
        throw installedLibraryErrors.shape_mismatch("安装库账本含无效归属或版本，未枚举快照");
      }
      rows.push({ plugin_id: row.plugin_id, publisher_signature: row.publisher_signature, version: row.version, schema_digest: row.schema_digest });
    }
    return rows;
  } finally { ledger.close(); }
}

const digestOf = (declaration: HomePluginDatabaseDeclaration) => createHash("sha256").update(declaration.schema).digest("hex");

const homeInspector: PluginProjectSchemaInspector = {
  scratch: () => openHomeSqliteFile(":memory:"),
  objects: db => listSqliteObjects(db),
  shape: db => describeSqliteSchema(db),
};

/** A partition library's schema as a package declares it, checked at install against the shared DDL rules on a scratch database in memory. */
export function validateInstalledHomeSchema(declaration: HomePluginDatabaseDeclaration): void {
  inspectPluginHomeSchema(declaration, homeInspector);
}

/**
 * Open an installed plugin's library, making it the first time. In one ledger transaction: with no row for the plugin, there must be no
 * library file at its UUID's path and `open` makes the library and the row is written with it; with a row, the publisher must be the one
 * that made it, and the version and schema the ones recorded. A refusal opens nothing and changes nothing: a library `open` made for a row that was not kept is closed and removed again.
 */
export function openInstalledPluginLibrary<Opened extends { close(): void }>(home: string, owner: InstalledLibraryOwner,
  declaration: HomePluginDatabaseDeclaration, open: (created: boolean) => Opened, now: () => Date = () => new Date()): Opened {
  const file = pluginLibraryFile(realpathSync(home), owner.plugin_id), who = `插件 ${owner.plugin_id} 的 Home 库`;
  const ledger = openBaselineHomeSqlite(home, INSTALLED_LIBRARIES_HOME_STORE.path, LEDGER_BASELINE);
  let opened: Opened | undefined, made = false;
  try {
    ledger.exec("PRAGMA busy_timeout = 5000");
    ledger.exec("BEGIN IMMEDIATE");
    const digest = digestOf(declaration);
    const row = ledger.prepare(`SELECT ${LEDGER_COLUMNS} FROM plugin_home_libraries WHERE plugin_id = ?`)
      .get(owner.plugin_id) as LedgerRow | undefined;
    if (row) {
      if (row.publisher_signature !== owner.publisher_signature) throw installedLibraryErrors.publisher_mismatch(`${who}：这个插件 ID 的库是另一个发布者建的，换了发布者不能打开`);
      if (Number(row.version) !== declaration.version) {
        throw installedLibraryErrors.version_mismatch(`${who}：账本记的是第 ${row.version} 版，这次声明的是第 ${declaration.version} 版`);
      }
      if (row.schema_digest !== digest) throw installedLibraryErrors.shape_mismatch(`${who}：声明的表与账本记下的不同`);
    } else {
      if (lstatSync(file, { throwIfNoEntry: false })) throw installedLibraryErrors.object_taken(`${who}：Home 里已经有这个库的文件，账本里却没有它`);
      made = true;
    }
    opened = open(made);
    if (made) {
      ledger.prepare("INSERT INTO plugin_home_libraries (plugin_id, publisher_signature, version, schema_digest, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(owner.plugin_id, owner.publisher_signature, declaration.version, digest, now().toISOString());
    }
    ledger.exec("COMMIT");
    return opened;
  } catch (error) {
    // SQLite may already have ended the transaction (SQLITE_FULL, SQLITE_IOERR); keep the original error rather than a second one.
    try { ledger.exec("ROLLBACK"); } catch { /* the transaction is already gone */ }
    try { opened?.close(); } catch { /* the library never opened for this call */ }
    if (made) removeLibraryFile(file);
    throw error;
  } finally {
    ledger.close();
  }
}

/**
 * Why a library an uninstall would have removed is kept (BL-915): another publisher made it (`other_holder`), or no verified Manifest or
 * ledger row to match, or not the plain file the Host made (`ownership_unverified`).
 */
export type InstalledLibraryKept = { readonly reason: "ownership_unverified" | "other_holder"; readonly plugin_id: string };

/**
 * Removes the library of an installed plugin taken off without its data (BL-915 A, BL-628 §3.7), under the same ledger lock as opening it. Only
 * when the ledger row is the installation's (UUID, publisher) and the installation's own verified Manifest (`declaration`, from its release snapshot)
 * declares the same version and schema; the library must be the plain file the Host made. The file and its SQLite sidecars go first, then the
 * row: a retry after a failure finds the row and a missing file and finishes. Anything else is kept and said so. The library's process has exited by then.
 */
export function removeInstalledPluginLibrary(home: string, owner: InstalledLibraryOwner, declaration: HomePluginDatabaseDeclaration | undefined): InstalledLibraryKept | undefined {
  if (!existsSync(homeSqlitePath(home, INSTALLED_LIBRARIES_HOME_STORE.path))) return undefined;
  const ledger = openBaselineHomeSqlite(home, INSTALLED_LIBRARIES_HOME_STORE.path, LEDGER_BASELINE);
  try {
    ledger.exec("PRAGMA busy_timeout = 5000");
    ledger.exec("BEGIN IMMEDIATE");
    const row = ledger.prepare(`SELECT ${LEDGER_COLUMNS} FROM plugin_home_libraries WHERE plugin_id = ?`)
      .get(owner.plugin_id) as LedgerRow | undefined;
    const file = pluginLibraryFile(realpathSync(home), owner.plugin_id);
    const kept = row && libraryKept(file, row, owner, declaration);
    if (row && !kept) {
      removeLibraryFile(file);
      ledger.prepare("DELETE FROM plugin_home_libraries WHERE plugin_id = ? AND publisher_signature = ?").run(row.plugin_id, row.publisher_signature);
    }
    ledger.exec("COMMIT");
    return kept;
  } catch (error) {
    try { ledger.exec("ROLLBACK"); } catch { /* the transaction is already gone */ }
    throw error;
  } finally { ledger.close(); }
}

function libraryKept(file: string, row: LedgerRow, owner: InstalledLibraryOwner, declaration: HomePluginDatabaseDeclaration | undefined): InstalledLibraryKept | undefined {
  const keep = (reason: InstalledLibraryKept["reason"] = "ownership_unverified"): InstalledLibraryKept => ({ reason, plugin_id: row.plugin_id });
  if (row.publisher_signature !== owner.publisher_signature) return keep("other_holder");
  if (!declaration || declaration.version !== Number(row.version) || digestOf(declaration) !== row.schema_digest) return keep();
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (found && (!found.isFile() || found.isSymbolicLink())) return keep();
  return undefined;
}

/** The library's file and SQLite's sidecars, by name; nothing else in `libraries/` is touched. */
function removeLibraryFile(file: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(file + suffix, { force: true });
}

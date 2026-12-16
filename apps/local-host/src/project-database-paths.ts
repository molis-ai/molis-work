import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { listProjectDatabasePaths } from "@molis-ai/molis-work-module-projects";
import {
  catalogOwner, catalogSchemaVersion, entryAt, readDatabaseSpace, readSqliteStore, snapshotFileStat, storageErrors, type StorageSpace,
} from "@molis-ai/molis-work-storage";
import { assertCatalogOwner, CATALOG_BASELINE } from "./catalog-schema.js";

const CATALOG = join("projects", "catalog.db");

function assertPlainDatabaseFiles(file: string): void {
  const dir = dirname(file);
  const dirStat = lstatSync(dir, { throwIfNoEntry: false });
  if (!dirStat) return;
  if (!dirStat.isDirectory() || realpathSync(dir) !== dir) {
    throw storageErrors.space_ownership_mismatch("Database directory points outside storage", { key: "common.error.forbidden" }, { path: dir });
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const candidate = file + suffix;
    if (lstatSync(candidate, { throwIfNoEntry: false })) snapshotFileStat(candidate);
  }
}

/**
 * Every project's library, recycled ones too, since they can come back: `listProjects` leaves those out. Read only, and without leaving side
 * files on a closed catalog, because this also runs before anything opens the catalog to write. Nothing here reads a path from the catalog:
 * each is worked out from the project's id.
 */
export function projectDatabases(home: string, space?: StorageSpace): readonly string[] {
  const file = join(home, CATALOG);
  if (!entryAt(file)) return [];
  assertPlainDatabaseFiles(file);
  const paths = readSqliteStore(file, db => {
    const found = catalogSchemaVersion(db);
    if (found !== CATALOG_BASELINE.version) {
      throw storageErrors.schema_version_mismatch(
        "Catalog schema version mismatch", { key: "common.error.invalid" }, { path: CATALOG, found: found ?? 0, expected: CATALOG_BASELINE.version },
      );
    }
    assertCatalogOwner(catalogOwner(db), file);
    if (space && JSON.stringify(readDatabaseSpace(db)) !== JSON.stringify(space)) {
      throw storageErrors.space_ownership_mismatch("Catalog belongs to another space", { key: "common.error.forbidden" }, { path: CATALOG });
    }
    return listProjectDatabasePaths(db, join(home, "projects"));
  });
  for (const path of paths) assertPlainDatabaseFiles(path);
  return paths.map(path => relative(home, path));
}

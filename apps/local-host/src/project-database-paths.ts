import { join, relative } from "node:path";
import { listProjectDatabasePaths } from "@molis-ai/molis-work-module-projects";
import {
  assertSqliteDatabaseFiles, catalogOwner, catalogSchemaVersion, entryAt, readDatabaseSpace, readSqliteStore, storageErrors, type StorageSpace,
} from "@molis-ai/molis-work-storage";
import { assertCatalogOwner, CATALOG_BASELINE } from "./catalog-schema.js";

const CATALOG = join("projects", "catalog.db");

/**
 * Every project's library, recycled ones too, since they can come back: `listProjects` leaves those out. Read only, and without leaving side
 * files on a closed catalog, because this also runs before anything opens the catalog to write. A catalog at another version lists nothing:
 * the open that follows refuses it. Nothing here reads a path from the catalog: each is worked out from the project's id.
 */
export function projectDatabases(home: string, space?: StorageSpace): readonly string[] {
  const file = join(home, CATALOG);
  if (!entryAt(file)) return [];
  assertSqliteDatabaseFiles(file);
  const paths = readSqliteStore(file, db => {
    if (catalogSchemaVersion(db) !== CATALOG_BASELINE.version) return [];
    assertCatalogOwner(catalogOwner(db), file);
    if (space && JSON.stringify(readDatabaseSpace(db)) !== JSON.stringify(space)) {
      throw storageErrors.space_ownership_mismatch("目录库的空间与当前 Home 不一致", { path: CATALOG });
    }
    return listProjectDatabasePaths(db, join(home, "projects"));
  });
  for (const path of paths) assertSqliteDatabaseFiles(path);
  return paths.map(path => relative(home, path));
}

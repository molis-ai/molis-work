import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import {
  assertStorageOwner, pluginLibraryFile, readDatabaseSpace, readStorageSpace, recoverSqliteRollbackJournals, sqliteRollbackSidecars,
  type RollbackLibrary, type SqliteDatabase, type StorageOwner, type StorageSpace,
} from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { partitionOfDatabasePath, partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { artifactRowLibraryDeclarations, type ArtifactRowLibraryDeclaration } from "./artifact-row-library-declarations.js";
import { projectRollbackSidecars, assertArtifactProjectIdentity, wrongArtifactSpace } from "./artifact-row-storage-policy.js";
import { pendingSqliteRecovery } from "@molis-ai/molis-work-storage";
import { openReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { projectDatabases } from "./project-database-paths.js";
import { PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";

/** A partition's own library file that pins artifacts (`databases.partition`), with the partition it belongs to when known. */
interface PinnedLibraryFile { readonly declaration: ArtifactRowLibraryDeclaration; readonly path: string; readonly partitionId?: string }

/** Each partition's own pinning library in the partition roots given (`<root>/libraries/<plugin_uuid>.db`). */
function pinnedLibraryFiles(declarations: readonly ArtifactRowLibraryDeclaration[], partitions: readonly { root: string; id?: string }[]): PinnedLibraryFile[] {
  return declarations.flatMap(declaration => partitions.map(partition => ({ declaration, path: pluginLibraryFile(partition.root, declaration.manifest.plugin_uuid),
    ...partition.id === undefined ? {} : { partitionId: partition.id } })));
}

/** The Home owner's first step after taking the lock, before opening any business database (C-12 crash recovery). */
export function recoverHomeLibraryTransactions(home: string, owner: StorageOwner, expected?: StorageSpace): void {
  const declarations = artifactRowLibraryDeclarations();
  const root = realpathSync(home), lock = { home: root, lockDirectory: agentRuntimeDirectory(root), owner };
  assertStorageOwner(lock.lockDirectory, owner);
  const catalogProjects = projectDatabases(root);
  // Only the catalog's partitions: a partition's library pairs with its own partition's main database and nothing else.
  const partitions = catalogProjects.flatMap(relative => {
    const named = partitionOfDatabasePath(join(root, relative));
    return named ? [{ root: dirname(join(root, relative)), id: named.partitionId }] : [];
  });
  const files = pinnedLibraryFiles(declarations, partitions);
  const sidecars = [...projectRollbackSidecars(root, catalogProjects), ...files.flatMap(file => sqliteRollbackSidecars(file.path))];
  if (sidecars.length === 0) { recoverSqliteRollbackJournals(lock, [], []); return; }
  const space = readStorageSpace(root);
  if (!space || expected && JSON.stringify(space) !== JSON.stringify(expected)) throw wrongArtifactSpace();
  const inspectSpace = (db: SqliteDatabase) => {
    if (JSON.stringify(readDatabaseSpace(db)) !== JSON.stringify(space)) throw wrongArtifactSpace();
  };
  const owners = new Map(files.map(file => [file.path, file]));
  let installs: readonly PluginInstanceRecord[] | undefined;
  const homeInstallRecords = () => installs ??= (() => {
    const store = openReadOnlyHomePluginStore(root);
    if (!store) return [];
    try { return readPluginRuntimeRecords(store); } finally { store.close(); }
  })();
  const libraries: RollbackLibrary[] = files.map(({ declaration: { library }, path }) => {
    const baseline = { version: library.version, schema: library.schema };
    return { path, kind: "home", version: library.version, baseline, initialSpace: space, inspect: inspectSpace };
  });
  const projects: RollbackLibrary[] = projectDatabases(root, space).map(relative => {
    const path = join(root, relative), id = partitionOfDatabasePath(path)?.partitionId;
    if (!id) throw pendingSqliteRecovery();
    return { path, kind: "project", version: PROJECT_DATABASE_BASELINE.version, baseline: PROJECT_DATABASE_BASELINE, inspect(db: SqliteDatabase, peer?: RollbackLibrary) {
      assertArtifactProjectIdentity(db, space, id);
      if (!peer) return;
      const file = owners.get(peer.path), manifest = file?.declaration.manifest;
      if (!manifest || file.partitionId !== id
        // A per-partition plugin's installation is the Home's (batch 107): its record is in the Home install table, not the project's.
        || !homeInstallRecords().some(record => record.execution === "host" && record.state !== "uninstalled"
        && record.plugin_id === manifest.plugin_uuid && record.publisher_id === manifest.publisher.publisher_id
        && record.publisher_signature === manifest.publisher.signature)) throw pendingSqliteRecovery();
    } };
  });
  recoverSqliteRollbackJournals(lock, [...projects, ...libraries], sidecars);
}

/** Offline snapshot and restore can detect pending recovery without interpreting either target database. */
export function assertHomeLibrarySnapshotReady(home: string, owner: StorageOwner): void {
  const declarations = artifactRowLibraryDeclarations();
  const root = realpathSync(home);
  assertStorageOwner(agentRuntimeDirectory(root), owner);
  const partitionFiles = pinnedLibraryFiles(declarations, partitionRootsOnDisk(root).map(partition => ({ root: partition })));
  if (projectRollbackSidecars(root).length > 0 || partitionFiles.some(file => sqliteRollbackSidecars(file.path).length > 0)) throw pendingSqliteRecovery();
}

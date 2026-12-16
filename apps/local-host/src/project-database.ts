import { projectReplicationTriggers } from './project-replication-triggers.js';
import type { ReplicaInputValue, ReplicaOutputValue, ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { catalogErrors } from "./project-catalog-contract.js";
import { applySqliteBaseline, LocalSqliteStorage, ensureStorageSpace, bindDatabaseSpace, readDatabaseSpace, type StorageOwner } from "@molis-ai/molis-work-storage";
import { shareReplicaTriggerDefinitions } from "@molis-ai/molis-work-module-sync-replication";
import pathUtil from 'node:path';
import fs from 'node:fs';
import { existsSync } from "node:fs";
import { PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";
import { partitionDatabasePath, partitionOfDatabasePath } from "@molis-ai/molis-work-module-projects";

/**
 * One local connection at the project database baseline, running in WAL + synchronous=NORMAL.
 * Recovery (`existingOnly`) opens an existing library without rewriting baseline tables.
 */
export class LocalProjectDatabase extends LocalSqliteStorage {
  readonly replicationDatabase: ReplicaDatabase;

  constructor(path: string, options: { existingOnly?: boolean; homeStorage?: { home: string; owner: StorageOwner } } = {}) {
    const home = managedProjectHome(path);
    const partition = home ? partitionOfDatabasePath(path) : undefined;
    const candidateHome = home && partition ? fs.realpathSync(home) : undefined;
    if (candidateHome && partition) {
      path = partitionDatabasePath(candidateHome, partition.partitionId);
    }
    super(inspectDatabase(path, options.existingOnly ?? false, home),
      { fileMustExist: options.existingOnly });
    this.replicationDatabase = { exec: sql => this.db.exec(sql), prepare: sql => this.db.prepare<ReplicaInputValue[], Record<string, ReplicaOutputValue>>(sql) };
    shareReplicaTriggerDefinitions(this.db, this.replicationDatabase);
    try {
      if (!options.existingOnly) applySqliteBaseline(this.db, path, PROJECT_DATABASE_BASELINE);
      projectReplicationTriggers(this.db);
      if (home) bindDatabaseSpace(this.db, ensureStorageSpace(home));
    } catch (error) { this.close(); throw error; }
  }
}

function managedProjectHome(path: string): string | undefined {
  const partition = partitionOfDatabasePath(pathUtil.resolve(path));
  // Standalone libraries never borrow the process default Home.
  return partition && fs.existsSync(pathUtil.join(partition.homeDirectory, 'storage-space.json')) ? partition.homeDirectory : undefined;
}

/** Reject foreign space binding or incompatible existing schema before a writable connection opens the database. */
function inspectDatabase(path: string, existingOnly: boolean, home?: string): string {
  if (!existingOnly && !existsSync(path)) return path;
  const inspection = new LocalSqliteStorage(path, { readonly: true });
  try {
    // Reject an existing foreign binding before the writable connection can touch WAL or schema.
    if (home && readDatabaseSpace(inspection.db)) bindDatabaseSpace(inspection.db, ensureStorageSpace(home));
    const { user_version: version } = inspection.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (existingOnly && version !== PROJECT_DATABASE_BASELINE.version) throw catalogErrors.project_recovery_unsupported_schema("Unsupported project recovery schema", { key: "common.error.invalid" });
    if (version === PROJECT_DATABASE_BASELINE.version) projectReplicationTriggers(inspection.db);
    return path;
  } catch (error) {
    // A hot rollback journal left by an interrupted crash cannot be replayed on a read-only handle (`SQLITE_READONLY_RECOVERY`, 776);
    // allow the writable connection to replay the journal, after which `bindDatabaseSpace` enforces `C-11` space ownership.
    if (!existingOnly && (error as { errcode?: unknown }).errcode === 776 && existsSync(`${path}-journal`)) return path;
    throw error;
  } finally { inspection.close(); }
}

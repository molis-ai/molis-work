import { projectReplicationTriggers } from './project-replication-triggers.js';
import type {ReplicaInputValue,ReplicaOutputValue} from "@molis-ai/molis-work-storage";
import type {ReplicaDatabase} from "@molis-ai/molis-work-storage";
import { catalogErrors } from "./project-catalog-contract.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from './personal-space.js';
import { PROJECT_GUIDANCE_JOURNAL } from '@molis-ai/molis-work-module-projects';
import { restrictTeamReplicaQueues, sqliteErrorName, shareReplicaTriggerDefinitions, applySqliteBaseline, LocalSqliteStorage, checkSqliteBaselineVersion, ensureStorageSpace, bindDatabaseSpace, readDatabaseSpace, readStorageSpace, assertStorageOwner, type StorageOwner, type StorageSpace } from "@molis-ai/molis-work-storage";
import pathUtil from 'node:path';
import fs from 'node:fs';
import { existsSync } from "node:fs";
import { PROJECT_DATABASE_BASELINE } from "./project-database-schema.js";
import { openProjectPluginDatabases, type ProjectPluginDatabaseOutcome } from "./project-plugin-databases.js";
import { assertArtifactProjectRoot } from "./artifact-row-storage-policy.js";
import { assertSqliteLibraryReady } from "@molis-ai/molis-work-storage";
import { projectDatabases } from "./platform-upgrade-stores.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { partitionDatabasePath, partitionOfDatabasePath } from "@molis-ai/molis-work-module-projects";

/** A project database recovery cannot open: gone, or at another schema version than this build's baseline. */


/**
 * One local connection at the project database baseline, with the built-in plugins' own tables opened on it. Goals' facts are not
 * read through it: they are Goals' own, asked of its actions. Recovery (`existingOnly`) opens a library already at this version and leaves its plugins' tables as
 * they are.
 */
export class LocalProjectDatabase extends LocalSqliteStorage {
  readonly replicationDatabase:ReplicaDatabase;
  /** What happened to each built-in plugin's tables when this library opened; a refused one stops only that plugin. */
  readonly pluginDatabases: ReadonlyMap<string, ProjectPluginDatabaseOutcome>;

  constructor(path: string, options: { existingOnly?: boolean; homeStorage?: { home: string; owner: StorageOwner } } = {}) {
    const home = managedProjectHome(path);
    const partition = home ? partitionOfDatabasePath(path) : undefined;
    const candidateHome = home && partition ? fs.realpathSync(home) : undefined;
    if (candidateHome && partition) {
      path = partitionDatabasePath(candidateHome, partition.partitionId);
      assertSqliteLibraryReady(path);
    }
    const existing = existsSync(path), held = options.homeStorage;
    const project = candidateHome && existing && held?.home === candidateHome ? catalogOwnedProject(path, held) : undefined;
    // Existing candidate files retain their current mode even when opened by an independent Goals or catalog entry.
    super(inspectDatabase(path, options.existingOnly ?? false, home, project),
      { fileMustExist: options.existingOnly, journalMode: candidateHome && existing ? "preserve" : undefined });
    this.replicationDatabase = {exec: sql => this.db.exec(sql), prepare: sql => this.db.prepare<ReplicaInputValue[], Record<string, ReplicaOutputValue>>(sql)};
    shareReplicaTriggerDefinitions(this.db, this.replicationDatabase);
    try {
      if (!options.existingOnly) applySqliteBaseline(this.db, path, PROJECT_DATABASE_BASELINE);
      projectReplicationTriggers(this.db);
      this.pluginDatabases = options.existingOnly ? new Map() : openProjectPluginDatabases(this.db, path);
      if (home) {
        const space = ensureStorageSpace(home);
        bindDatabaseSpace(this.db, space);
        if (space.kind === 'team') restrictTeamReplicaQueues(this.db,
          partition && partition.partitionId !== PERSONAL_SPACE_PROJECT_ID ? [PROJECT_GUIDANCE_JOURNAL] : []);
      }
      if (project) {
        this.db.pragma("synchronous=EXTRA");
        // Leaving WAL needs the file to itself. While another connection still holds it (an independent Goals or catalog entry opened
        // first) the project opens as it is: joint Home writes need the rollback journal, and it checks the mode before every transaction.
        let mode: unknown;
        try { mode = this.db.pragma("journal_mode=DELETE", { simple: true }); }
        catch (error) { if (sqliteErrorName(error) !== "SQLITE_BUSY") throw error; mode = "wal"; }
        if (mode !== "delete" && mode !== "wal") throw new ActionError("actions.service_unavailable", "项目库的回滚日志模式暂不可用");
      }
    } catch (error) { this.close(); throw error; }
  }
}

function managedProjectHome(path: string): string | undefined {
  const partition = partitionOfDatabasePath(pathUtil.resolve(path));
  // Standalone libraries never borrow the process default Home.
  return partition && fs.existsSync(pathUtil.join(partition.homeDirectory, 'storage-space.json')) ? partition.homeDirectory : undefined;
}

/** Only a project this Home actually owns can change its journal mode. */
function catalogOwnedProject(path: string, held: { home: string; owner: StorageOwner }): { space: StorageSpace; id: string } | undefined {
  assertStorageOwner(agentRuntimeDirectory(held.home), held.owner);
  const space = readStorageSpace(held.home);
  const partition = partitionOfDatabasePath(path);
  if (space && partition && projectDatabases(held.home, space).includes(pathUtil.relative(held.home, path))) return { space, id: partition.partitionId };
  return undefined;
}

/** Reject before a writable connection can change journal mode; the normal baseline still rechecks after opening. */
function inspectDatabase(path: string, existingOnly: boolean, home?: string, project?: { readonly id: string }): string {
  if (!existingOnly && !existsSync(path)) return path;
  const inspection = new LocalSqliteStorage(path, { readonly: true });
  try {
    // Reject an existing foreign binding before the writable connection can change WAL or schema, at any version.
    // Reading validates the row and its descriptor; with an existing row the shared binding check performs no write.
    if (home && readDatabaseSpace(inspection.db)) bindDatabaseSpace(inspection.db, ensureStorageSpace(home));
    // Inspect through the project owner's driver so closing another SQLite engine cannot release its locks.
    const { user_version: version } = inspection.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (existingOnly && version !== PROJECT_DATABASE_BASELINE.version) throw catalogErrors.project_recovery_unsupported_schema("catalog.project_recovery_unsupported_schema");
    if (!existingOnly) checkSqliteBaselineVersion(inspection.db, path, PROJECT_DATABASE_BASELINE, home);
    // The binding check above already refuses another Home's space; an unbound copy (a restored or imported file) is bound on open.
    if (project) assertArtifactProjectRoot(inspection.db, project.id);
    if (version === PROJECT_DATABASE_BASELINE.version) projectReplicationTriggers(inspection.db);
    return path;
  } finally { inspection.close(); }
}

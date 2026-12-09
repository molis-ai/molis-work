/** Local SQLite technical owner. */
export { openSqliteConnection, sqliteErrorName, sqliteRowAuthorizerCodes, type SqliteAuthorizer } from "./sqlite-connection.js";
export { readSqlStatementShape } from "./sqlite-statement-shape.js";
export { LocalSqliteJournal, LocalSqliteStorage, LOCAL_JOURNAL_SCHEMA_SQL, onEventAppended, type SqliteDatabase } from "./sqlite.js";

export { LOCAL_OPAQUE_BLOB_SCHEMA_SQL } from "./schema.js";
export { CATALOG_VERSION_ACCESS,LocalCatalogMetadata,catalogOwner,inspectCatalogFile } from "./catalog-metadata.js";

export { atomicWriteFileSync, syncPath } from "./adapters/atomic-write.js";
export { parseMemoryForgetting, serializeMemoryForgetting, mergeMemoryForgetting, inspectMemoryForgetting,
  initializeMemoryForgetting, memoryHomeBusinessEntries, openMemoryForgetting, MEMORY_FORGETTING_HOME_STORE } from "./adapters/memory-forgetting.js";
export { createAtomicFileDocument } from './adapters/file-document.js';
export { assertPortableConfig, personalConfigJournal, personalConfigReplica } from './personal-config-replica.js';
export { ensureStorageSpace, readStorageSpace, personalStorageSpace, teamStorageSpace, bindDatabaseSpace, readDatabaseSpace, spaceAssetRef, STORAGE_SPACE_SCHEMA_SQL, type StorageSpace, type SpaceAssetRef } from './space.js';
export { restrictTeamReplicaQueues } from './team-replica-queue.js';
export { snapshotFileStat, isSnapshotSqlite, readSnapshotFile, snapshotFileDigest } from "./snapshot-files.js";
export { backupSnapshotSqlite, type SqliteSnapshotOptions, type SqliteSnapshotInfo } from "./snapshot-sqlite.js";
export { acquireStorageOwner, acquireStorageOwnerForRecovery, assertStorageOwner, onStorageOwnerRelease, storageOwnerHeldHere, retainStorageOwner, borrowStorageOwner, hasOnlyStorageOwnerFiles, hasStorageBusinessFiles, type StorageOwner, type StorageOwnerBorrow } from "./adapters/storage-owner.js";
export { HOME_RESTORE_JOURNAL, assertNoPendingHomeRestore } from "./adapters/home-restore-guard.js";

export {
  homeSqlitePath,
  openHomeSqliteDatabase,
  openHomeSqliteFile,
  openReadOnlyHomeSqlite,
  type HomeSqliteOpenOptions,
} from "./home-sqlite.js";
export { HOME_BLOCKS, forgetHomeProject, homeDatabaseMismatch, openHomeDatabase, registerHomeTables, homeTransaction, withHomeDatabase, withHomeTransaction,
  type HomeBlock, type HomeDatabaseResult, type HomeProjectForgetting, type HomeTables } from "./home-database.js";
export { checkedOwnerFilesBase, ensureOwnerFilesBase, ensurePlatformOwnerFilesBase, isOwnerFilesSegment, OWNER_FILES_DIRECTORY, ownerFilesBase, preparedOwnerFilesBase, removeOwnerFiles, stageOwnerFiles } from "./owner-files.js";
export { isPathInsideRoot } from "./path-containment.js";
export { derivedIndex, type DerivedIndex, type DerivedIndexOptions, type DerivedIndexRegistration, type DerivedResult } from "./derived-index.js";
export { runLibraryTransaction, type AfterCommit, type LibraryCommitConnection, type LibraryTransactionHooks, type LibraryTransactionOptions, type LibraryTransactionResult } from "./library-commit.js";
export {
  createLibraryPool,
  openLibraryFile,
  partitionHasPendingPluginSync,
  openPartitionLibrary,
  pluginLibraryFile,
  type LibraryLease,
  type LibraryPool,
  type LibraryPoolOptions,
  type PartitionLibrary,
  type PartitionLibraryOpenInput,
} from "./partition-library.js";
export { runSqliteUpgrade, upgradeStepsProblem, type SqliteUpgradeResult } from "./sqlite-upgrade.js";
export { readUpgradeStore, readUpgradeStoreSpace, readUpgradeStoreVersion, upgradeFailedRefusal, upgradeInProgressRefusal, upgradeNoSpaceRefusal, type UpgradeStoreVersion } from "./upgrade-inspection.js";
export {
  assertUpgradeDiskSpace,
  captureUpgradeFileSnapshot,
  captureUpgradeSnapshot,
  discardUpgradeSnapshot,
  discardUnarmedInstalledUpgradeSnapshot,
  pruneUpgradeSnapshots,
  restoreUpgradeSnapshot,
  upgradeSnapshotListed,
  verifyUpgradeSnapshot,
  type UpgradeHomeLock,
  type UpgradeSnapshotEntry,
  type UpgradeSnapshotKeyDependency,
  type UpgradeSnapshotUnit,
  type UpgradeSqliteConnection,
} from "./upgrade-snapshot.js";
export { recoverSqliteRollbackJournals, type RollbackLibrary } from "./rollback-journal.js";
export { assertSqliteDatabaseFiles, assertSqliteLibraryReady, sqliteLibraryDirectoryExists, sqliteRollbackSidecars, pendingSqliteRecovery } from "./sqlite-rollback-policy.js";
export { withSqliteLibraryTransaction } from "./sqlite-library-transaction.js";
export { homeStoreRegistry, type HomeStore, type HomeStoreDeclaration, type HomeStoreRegistry } from "./home-stores.js";
export {
  assertSqliteBaselineShape,
  isSqliteSchemaStructureMismatch,
  isSqliteVersionRefusal,
  onUpgradePending,
  sqliteStoreLabel,
  sqliteVersionRefusal,
  storageErrors,
  USER_VERSION_ACCESS,
  versionRefusalAfterSignal,
  type SqliteVersionAccess,
  checkSqliteBaselineVersion,
  applySqliteBaseline,
  clearInExistingHomeSqlite,
  describeSqliteBaseline,
  describeSqliteSchema,
  listSqliteObjects,
  openBaselineHomeSqlite,
  type SqliteBaseline,
  type SqliteBaselineDatabase,
  type SqliteSchemaObject,
  type SqliteUpgradeStep,
  type SqliteSchemaShape,
  type UpgradePendingListener,
} from "./sqlite-baseline.js";

export {
  runWithMolisWorkHome,
  scopedMolisWorkHome,
  resolveMolisWorkHome,
  resolveHomeDirectory,
  resolveHomeSecurityDirectory,
  HOME_SECURITY_DIRNAME,
  readProductEnv,
  resolveProjectDatabaseFile,
  DEFAULT_HOME_DIRNAME,
  PROJECT_DATABASE_FILENAME,
} from "./adapters/local-security-paths.js";

export { type SecretStore, type SecretStoreAccess, type SecretStoreBackendKind, type SecretStoreBackendInfo, KeychainUnavailableError, holdSecretsLockForTest, createFileSecretStore,
  SECRET_STORE_FILE, assertSecretStoreWritable, createLazyFileSecretStore, resetSecretStoreCache, peekSealedEntry, deleteSecretEntriesWithPrefix, readSecretsFileMeta } from "./adapters/file-secret-store.js";
export { inspectSealedSecretsSnapshot, readSealedSecretSnapshotEntry, readExistingSecret, type SealedSecretsSnapshotInspection } from "./adapters/file-secret-store.js";

export * from "./adapters/search-storage.js";

export { createEvidenceContentStore, evidenceContentRef, type EvidenceContentKeyStatus, type EvidenceContentStore } from "./adapters/evidence-content.js";
export { createLocalPayloadProtection } from './adapters/local-payload-protection.js';
export { replicaSerialization as createSyncBodySerialization } from './replica-serialization.js';
export { installReplicaTrigger, replicaTriggerDefinitions, shareReplicaTriggerDefinitions } from './replica-triggers.js';
export {borrowedReplicaDatabase,hasReplicaBodies} from './borrowed-replica.js';
export { forwardConflictPages, stableScopeConflictPages, registerPartitionConflictPages, readReplicaConflictPage, type ReplicaConflictCursor, type ReplicaConflictPage } from './replica-conflict-page.js';
export { openMemoryLedger, inspectMemoryLedger, type MemoryLedgerInspection, MEMORY_LEDGER_STORE, MEMORY_LEDGER_BASELINE, MEMORY_LEDGER_HOME_STORE } from "./adapters/memory-ledger.js";
export { openKnowledgeCards, clearKnowledgeProject, KNOWLEDGE_CARDS_STORE, KNOWLEDGE_CARDS_BASELINE, KNOWLEDGE_CARDS_HOME_STORE } from "./adapters/knowledge-cards.js";
export { openOverviewIndex, type PartitionRootOf } from "./adapters/overview-index.js";
export { openTextSearchIndex, normalizeSearchText, searchTokens, searchQueryPlan, TEXT_SEARCH_STORE, TEXT_SEARCH_HOME_STORE, type TextSearchIndexOptions } from "./adapters/text-search-index.js";
export { hasReplicaHistory,replicaApplyingSql, replicaSchemaSql, initializeReplica, replicaMarkSql, replicaMarkRowsSql, queueReplicaChange, readReplicaExtras, writeReplicaExtras, replicaTransaction, createSqliteReplica, namespacedReplicaDatabase, type ReplicaInputValue,type ReplicaOutputValue,type ReplicaDatabase, type SqliteReplica, type ReplicaReceiveDisposition } from './replica.js';
export { AGGREGATE_REPLICA_SCHEMA_SQL, initializeAggregateReplication, createAggregateReplica, type AggregateDefinition, type AggregateRecords, type AggregateReplicaContext, type PortableRow } from './aggregate-replica.js';
export { createProjectReplicaSection, installProjectReplicaJournal, receiveProjectReplicaRows, validateProjectReplicaRows, withProjectReplicaExtras, type ProjectReplicaExtras } from './project-replica.js';
export { PROJECT_SECTIONS_INLINE_ENCODING, createProjectContentReplicaFactory, emptyProjectReplicaRows, receiveProjectSections, validateProjectContentReplication, withProjectSectionsExtras, type ProjectSectionsExtras } from './project-replica-content.js';
export { createProjectReplicaJournal, validateProjectReplicaJournal } from './project-replica-journal.js';
export { mapReplicaSequences } from './replica-sequences.js';

export {retainLocalReplicaSnapshot} from './replica.js';

export {createAggregateCopy} from './aggregate-copy.js';
export type {AggregateCopyContext} from './aggregate-copy.js';

export { compileSyncTrackingSql, syncTrackingSeedSql } from './sync-tracking.js';

export { compileAggregateTrackingSql, aggregateTrackingSeedSql } from './aggregate-tracking.js';
export { createCollectionCopy } from './collection-copy.js';

export { nativeSqliteOwnerBoundary, nativeSqliteSchemaBoundary, type PluginSqlExecution } from './sqlite-owner-boundary.js';
export { sqliteBaselineTriggers, assertSqliteBaselineTriggers } from './sqlite-baseline-inspection.js';
export { dumpSqliteText, countSqliteRows, SQLITE_DUMP_NORMALIZED_COLUMNS, type SqliteTextDump } from './sqlite-text-dump.js';
export { inspectEvidenceContentSnapshot } from "./evidence-snapshot.js";
export {
  assertVersionedFileWritable,
  entryAt,
  readVersionedFile,
  readVersionedFileVersion,
  upgradeVersionedFile,
  upgradeVersionedFileInPlace,
  versionedFileStepsProblem,
  type VersionedFile,
  type VersionedFileRead,
  type VersionedFileStep,
} from "./versioned-file.js";
export { rollbackPreservingError } from "./transaction-errors.js";

export { openExistingBaselineHomeSqlite, openExistingBaselineSqliteFile } from "./sqlite-baseline.js";
export { heldHomeSqlite, onHeldHomeSqliteReleased, releaseHeldHomeSqlite, withHeldHomeSqlite, type ReleasedHomes } from "./sqlite-baseline.js";

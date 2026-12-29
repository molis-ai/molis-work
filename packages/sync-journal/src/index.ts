/**
 * The local change journal every synced store writes through (110-2 ⑥): the replica tables, conflict pages, protected bodies and
 * the person's own configuration journal. A foundation package so Horizontal Services (appearance, blueprints) and modules can
 * share it without depending on `modules/sync-replication`, which holds the sync engine itself.
 */
export { hasReplicaBodies, hasReplicaHistory, hasReplicaStateRow, hasUnsettledReplicaJournals, hasUnsentReplicaChange, dueLocalDeletions, crowdedChangeJournals, clearSupersededMarks, replicaDeletionSchemaSql, replicaSchemaSql, seedReplicaStateSql, sweepLocalDeletions, initializeReplica, replicaMarkSql, replicaMarkRowsSql, queueReplicaChange, readReplicaExtras, writeReplicaExtras, replicaTransaction, withoutReplicaEcho, createSqliteReplica, namespacedReplicaDatabase, rewrittenReplicaDatabase, retainLocalReplicaSnapshot, replicaSerialization as createSyncBodySerialization, syncError, syncErrorKey, syncFailureCode, syncActionError, type ReplicaInputValue, type ReplicaOutputValue, type ReplicaDatabase, type SqliteReplica, type ReplicaReceiveDisposition } from './replica.js';
export { forwardConflictPages, stableScopeConflictPages, registerPartitionConflictPages, readReplicaConflictPage, replicaConflictPage, visibleConflicts, type ReplicaConflictCursor, type ReplicaConflictPage } from './replica-conflict-page.js';
export { assertPortableConfig, portableConfigProblem, personalConfigJournal, personalConfigReplica, type PortableConfigProblem } from './personal-config-replica.js';

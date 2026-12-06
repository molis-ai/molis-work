import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { realpathSync } from "node:fs";
import { LocalSqliteJournal, nativeSqliteOwnerBoundary, snapshotFileStat, sqliteBaselineTriggers, type LibraryTransactionHooks, type SqliteDatabase } from '@molis-ai/molis-work-storage';
import { pluginSyncLibraryManifest, pluginSyncBusinessRecord, pluginSyncDatabaseDeclaration, pluginSyncTriggers, bindPluginSyncProject } from './plugin-sync-database.js';
import { pluginSyncForVerifiedLibrary } from './plugin-sync-verified-library.js';
import type { ReplicaDatabase } from '@molis-ai/molis-work-storage';
import {
  PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION, PROJECT_JOURNAL_PERMISSION,
  type PluginDatabase, type PluginDatabaseDeclaration, type PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { decisionOwnerMatches, projectApprovalRules, projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { openReadOnlyHomeSqlite } from "@molis-ai/molis-work-storage";
import { assertPluginReadCurrent, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { pluginDatabaseClient } from "./plugin-database-client.js";
import { projectJournalBinding } from "./plugin-project-journal.js";
import { readPluginApprovalOutcomeRecord } from "./project-approval-sync-links.js";
import { persistProjectReview, prepareProjectReview, recordConsumedDecision } from "./project-review-commit.js";
import { pinnedArtifactRoot, type ProjectArtifactRoot } from "./plugin-artifact-root.js";
import type { ArtifactHomeLibrary } from "./plugin-artifact-row-library.js";
import { artifactRowReplication } from "./plugin-artifact-row-sql.js";
import { openHomePluginLibrary } from "./plugin-database.js";
import { openPartitionPluginLibrary, type PartitionPluginScope } from "./partition-plugin-assembly.js";
import { overviewWriteJoiner, partitionOverviewLibraries } from "./partition-platform-services.js";
import { attentionChanged } from "./attention-changes.js";

/** A plugin library the Host opened, with the services it gives: the client every call goes through, its sync and its pins, if any. */
export interface OpenedPluginDatabase {
  client: PluginDatabase;
  sync?: ReturnType<typeof pluginSyncForVerifiedLibrary>;
  artifactRows?: ArtifactHomeLibrary;
  contextLedger?: { readonly reader: ContextLedgerDatabase; readonly writer: ContextLedgerDatabase };
  close(): void;
}

/**
 * A Home-level plugin's library, `<Home>/libraries/<plugin_uuid>.db`. The Host owns both connections; read calls use SQLite read-only
 * enforcement, not only a SQL keyword filter. The UUID is the one the Host started the plugin under. The rules every call follows are the
 * client's (`pluginDatabaseClient`), the same as in a partition's library.
 */
export function openPluginDatabase(home: string, pluginUuid: string, declaration: PluginDatabaseDeclaration, authorize: (permission: string) => void,
  instance: PluginInstance, manifest?: PluginManifest): OpenedPluginDatabase {
  authorize("storage:private");
  const business = manifest?.databases?.home;
  const connections = openHomePluginLibrary(home, pluginUuid, declaration);
  try { connections.writer.exec("PRAGMA busy_timeout = 1000;"); } catch (error) { connections.close(); throw error; }
  return libraryServices({ home, declaration, business, writer: connections.writer, reader: connections.reader, root: undefined, manifest, authorize, instance,
    close: connections.close });
}

/**
 * `services.database` of a plugin that declares a library in each partition (`databases.partition`, U2): its own partition's library,
 * `<partition root>/libraries/<plugin_uuid>.db`, and nothing else (S-partition-isolation). The partition comes from the scope the Host derived from
 * the call's trusted project, never from the plugin; its sync collections are bound to that partition, and its pins join that partition's
 * main database (`pinned_rows`).
 */
export function openPartitionPluginDatabase(scope: PartitionPluginScope, home: string, manifest: PluginManifest, authorize: (permission: string) => void,
  instance: PluginInstance, borrow?: (path: string, open: () => ReturnType<typeof openPartitionPluginLibrary>) =>
    { db: ReturnType<typeof openPartitionPluginLibrary>; release(): void }, actorId = "", projectDb?: SqliteDatabase): OpenedPluginDatabase {
  const business = manifest.databases?.partition;
  if (!business) throw new Error(`插件 ${manifest.plugin_uuid} 没有申报分区独立库`);
  authorize("storage:private");
  const realHome = realpathSync(home);
  const root = pinnedArtifactRoot(business, business.pinned_rows, manifest.plugin_uuid);
  const declaration = pluginSyncDatabaseDeclaration(manifest, business);
  const path = scope.libraryPath();
  scope.assertOwnPath(path);
  const open = () => openPartitionPluginLibrary(scope, realHome, declaration);
  const lease = borrow?.(path, open);
  const connections = lease ? { ...lease.db, close: lease.release } : open();
  // A write of a plugin with an overview table, whatever made it (a command, a due handler, its own background work), joins the overview
  // index: the library is marked before the write commits and read again right after, read-only and waking nothing, so a reminder time it
  // just wrote arms the timer. Its writes through the project's journal (`events`, `idempotency_records`) touch no overview row and do not.
  const overviewChanged = manifest.overview_projection?.kinds.length ? overviewWriteJoiner(realHome, scope.partition_id, scope.install_id,
    () => partitionOverviewLibraries(realHome, [{ partition_id: scope.partition_id, plugins: [{ install_id: scope.install_id, manifest }] }])[0]) : undefined;
  // An Attention owner's entries are in this library (batch 113 item 20): a committed write says the partition's Attention may have
  // changed, and the next read reads it again. Saying it for a write that touched no entry costs one read.
  const attentionOwner = (manifest.attention?.subjects.length ?? 0) > 0;
  const changed = overviewChanged || attentionOwner ? (hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">) => {
    overviewChanged?.(hooks);
    if (attentionOwner) hooks.afterCommit(() => attentionChanged(scope.partition_id));
  } : undefined;
  return libraryServices({ home: realHome, declaration, business, writer: connections.writer, reader: connections.reader, root, path,
    partitionId: scope.partition_id, actorId, projectDb, manifest, authorize, instance, close: connections.close, ...(changed ? { changed } : {}) });
}

function ledgerDatabaseAdapter(db: ReturnType<typeof openReadOnlyHomeSqlite>): ContextLedgerDatabase {
  return {
    exec: sql => db.exec(sql),
    prepare: sql => db.prepare(sql) as ReturnType<ContextLedgerDatabase["prepare"]>,
    transaction: <T>(operation: () => T) => {
      const run = () => operation();
      return Object.assign(run, { immediate: run });
    },
  };
}

function libraryServices(options: {
  home: string; declaration: PluginDatabaseDeclaration; business: PluginDatabaseDeclaration | undefined;
  writer: ReturnType<typeof openReadOnlyHomeSqlite>; reader: ReturnType<typeof openReadOnlyHomeSqlite>;
  root: ProjectArtifactRoot | undefined; path?: string; partitionId?: string; actorId?: string; projectDb?: SqliteDatabase; manifest: PluginManifest | undefined;
  authorize: (permission: string) => void; instance: PluginInstance; close(): void;
  /** Told of every statement that changed rows, inside the transaction, with its hooks; never fails the write. */
  changed?(hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">): void;
}): OpenedPluginDatabase {
  const { home, declaration, business, writer, reader, root, manifest, authorize, instance } = options;
  let closed = false;
  try {
    const triggers = manifest && business ? pluginSyncTriggers(writer as ReplicaDatabase, pluginSyncDatabaseDeclaration(manifest, business), manifest, business.schema) : new Map<string, string>();
    if (manifest && business) bindPluginSyncProject(writer as ReplicaDatabase, pluginSyncLibraryManifest(manifest, business), options.partitionId);
    const record = manifest && business ? pluginSyncBusinessRecord(manifest, business) : undefined;
    const businessTriggers = business ? sqliteBaselineTriggers(business.schema) : new Map<string,string>();
    const reads = record ? nativeSqliteOwnerBoundary(reader, new Set(record.objects), triggers, businessTriggers) : undefined;
    const writes = record ? nativeSqliteOwnerBoundary(writer, new Set(record.objects), triggers, businessTriggers) : undefined;
    const journal = manifest && options.partitionId !== undefined && manifest.permissions.some(entry => entry.permission === PROJECT_JOURNAL_PERMISSION)
      ? projectJournalBinding({ project_id: options.partitionId, actor_id: options.actorId ?? "", writer: new LocalSqliteJournal(writer), reader: new LocalSqliteJournal(reader) }, authorize, instance, manifest.plugin_uuid)
      : undefined;
    const hasContextLedger = manifest && options.partitionId !== undefined && (
      manifest.permissions.some(entry => entry.permission === PLUGIN_CONTEXT_LEDGER_READ_PERMISSION || entry.permission === PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION)
      || (manifest.sync?.collections ?? []).some(collection => collection.sections?.platform.includes("relation-edges"))
    );
    const contextLedger = hasContextLedger ? { reader: ledgerDatabaseAdapter(reader), writer: ledgerDatabaseAdapter(writer) } : undefined;
    const projectDb = options.projectDb;
    const partitionId = options.partitionId;
    const hasApprovalTables = Boolean(manifest && partitionId && projectDb && projectDb.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='project_approval_rules'").get());
    const rules = hasApprovalTables ? projectApprovalRules(projectDb!, partitionId!) : undefined;
    const decisions = hasApprovalTables ? projectReviewDecisions(projectDb!, partitionId!) : undefined;
    const ruleOwner = manifest ? ({ kind: "plugin", plugin_id: manifest.plugin_uuid } as const) : undefined;
    const checkRead = () => {
      if (closed) throw new ActionError("actions.plugin_unavailable", "插件数据库已关闭");
      authorize("storage:private"); authorize(declaration.read_permission); assertPluginReadCurrent(instance);
    };
    const approvalRules = rules && ruleOwner ? Object.freeze({
      read(history = false) { checkRead(); return rules.read(history, ruleOwner); },
    }) : undefined;
    const approvalHistory = decisions && ruleOwner ? Object.freeze({
      read(id: string) {
        checkRead();
        if (pendingDecisionRecord && pendingDecisionRecord.decision_id === id && decisionOwnerMatches(pendingDecisionRecord, ruleOwner)) {
          return structuredClone(pendingDecisionRecord);
        }
        const entry = decisions.read(id, ruleOwner);
        return entry && decisionOwnerMatches(entry, ruleOwner) ? entry : null;
      },
    }) : undefined;
    const supportsDecisions = Boolean(hasApprovalTables && manifest && (
      (manifest.actions ?? []).some(entry => entry.action.requires_trusted_decision === true)
      || (manifest.sync?.collections ?? []).some(collection => Boolean(collection.approval_outcomes?.length))
    ));
    let pendingDecisionRecord: ProjectTrustedDecision | undefined;
    const client = pluginDatabaseClient({ reader, writer, inTransaction: () => writer.isTransaction, ...(partitionId ? { projectId: partitionId } : {}),
      ...(options.changed ? { changed: options.changed } : {}),
      ...(approvalRules ? { approvalRules } : {}),
      ...(approvalHistory ? { approvalHistory } : {}),
      ...(supportsDecisions && projectDb && manifest ? {
        joinProjectDecision: (decision, check) => {
          const prepared = prepareProjectReview(projectDb, decision, check);
          recordConsumedDecision(writer, prepared);
          pendingDecisionRecord = prepared;
          return prepared;
        },
        freezeProjectOutcome: outcome => {
          const finalized = readPluginApprovalOutcomeRecord(writer as unknown as { prepare(sql: string): { all(...params: string[]): unknown[] } }, manifest, outcome);
          pendingDecisionRecord = finalized;
          return finalized;
        },
        commitProjectOutcome: outcome => {
          persistProjectReview(projectDb, outcome);
        },
        transactionEnded: () => { pendingDecisionRecord = undefined; },
      } : {}),
      ...(reads && writes ? {perform: <T>(connection: typeof writer, sql: string, parameters: readonly import("@molis-ai/molis-work-contracts/platform/plugin").PluginSqlValue[], mode: 'read' | 'write', run: () => T) => (connection === reader ? reads : writes)(sql, parameters, mode, run)} : {}),
    }, declaration, authorize, instance, () => closed, journal);
    const assertActive = () => { if (closed) throw new Error('PLUGIN_LIBRARY_CLOSED'); authorize('storage:private'); };
    const sync = manifest && business && writes ? pluginSyncForVerifiedLibrary({home, manifest, declaration: business, db: writer, client, databasePath: writer.location() ?? undefined,
      ...(options.partitionId === undefined ? {} : { projectId: options.partitionId }),
      ...(projectDb ? { approvalDb: projectDb as unknown as ReplicaDatabase } : {}),
      inTransaction: () => writer.isTransaction, assertActive, authorize, guard: () => {}, perform: writes}) : undefined;
    const artifactRows = root && manifest && business && options.path !== undefined && options.partitionId !== undefined
      ? artifactRowLibrary(home, options.path, business, root, triggers, manifest, options.partitionId) : undefined;
    return { client, ...(sync ? {sync} : {}), ...(artifactRows ? { artifactRows } : {}), ...(contextLedger ? { contextLedger } : {}),
      close() { if (!closed) { closed = true; options.close(); } },
    };
  } catch (error) { options.close(); throw error; }
}

function artifactRowLibrary(home: string, path: string, declaration: PluginDatabaseDeclaration, root: ProjectArtifactRoot,
  triggers: ReadonlyMap<string, string>, manifest: PluginManifest, partitionId: string): ArtifactHomeLibrary {
  return { home, path, pluginUuid: manifest.plugin_uuid, identity: snapshotFileStat(path), root, triggers, version: declaration.version,
    readPermission: declaration.read_permission, writePermission: declaration.write_permission, partition_id: partitionId,
    replication: artifactRowReplication(manifest, declaration, root.declaration.table) };
}

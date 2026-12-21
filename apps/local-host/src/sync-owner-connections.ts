import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncDocumentStorage } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { partitionedReplica, type SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncConflictIndex } from "@molis-ai/molis-work-plugin-sdk";
import { onHeldHomeSqliteReleased } from "@molis-ai/molis-work-storage";
import { forwardConflictPages, registerPartitionConflictPages } from "@molis-ai/molis-work-sync-journal";
import { openPluginOwnerFiles, ownerFileHasCode, ownerFileNode, ownerFilePaths } from "./plugin-owner-files.js";

// ── Owner database connection pool per sync cycle ────────────────────────────────────────────────────────────────────

type Connection = { close(): void };
interface Scope { connections: Set<Connection>; closed: boolean }
const current = new AsyncLocalStorage<Scope>();

/** A queued cycle (including its concurrent collection pulls) owns only raw storage handles.
 * Replicas, grants and policy revisions are acquired again by each operation. */
export async function withSyncOwnerConnections<T>(home: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const scope: Scope = { connections: new Set(), closed: false };
  const closeErrors: unknown[] = [];
  const close = () => {
    if (scope.closed) return;
    scope.closed = true;
    for (const db of scope.connections) {
      try { db.close(); } catch (error) { closeErrors.push(error); }
    }
    scope.connections.clear();
  };
  const release = onHeldHomeSqliteReleased(covers => { if (covers(home)) close(); });
  const abort = () => queueMicrotask(close);
  signal.addEventListener("abort", abort, { once: true });
  try { return await current.run(scope, run); }
  finally {
    signal.removeEventListener("abort", abort); release(); close();
    if (closeErrors.length) throw new AggregateError(closeErrors, "Closing sync owner databases failed");
  }
}

/** Each factory belongs to a specific trusted owner. Outside a cycle the caller releases its own borrow. */
export function syncOwnerConnection<T extends Connection>() {
  const entries = new WeakMap<Scope, Map<string, { db: T; identity?: string }>>();
  return (key: string, open: () => T, file?: string) => {
    const scope = current.getStore();
    if (!scope) {
      const db = open();
      return { db, release: () => db.close() };
    }
    if (scope.closed) throw new Error("SYNC_CYCLE_CLOSED");
    let byKey = entries.get(scope);
    if (!byKey) entries.set(scope, byKey = new Map());
    const identity = () => {
      const stat = file && statSync(file, { throwIfNoEntry: false });
      return stat ? stat.dev + "/" + stat.ino : undefined;
    };
    let entry = byKey.get(key);
    if (entry && file && (!entry.identity || entry.identity !== identity())) throw new Error("SYNC_OWNER_DATABASE_CHANGED");
    if (!entry) {
      const db = open();
      scope.connections.add(db);
      entry = { db, identity: identity() };
      byKey.set(key, entry);
    }
    return { db: entry.db, release() {} };
  };
}

// ── Document files, conflict partition paging, and status revision stamps ────────────────────────────────────────────

/** Reuse the owner-file boundary; a document binding never accepts an absolute destination. */
export function syncDocumentFiles(base: string, declaration: PluginOwnerFilesDeclaration, read: () => void, write: () => void): NonNullable<SyncDocumentStorage["files"]> {
  const paths = ownerFilePaths(base, declaration), files = openPluginOwnerFiles(base, declaration);
  return Object.freeze({
    stat(relative: string) { read(); const { stat } = paths.inspect(relative); return stat ? { kind: stat.isFile() ? "file" as const : "directory" as const, size: stat.size, modifiedAt: stat.mtimeMs } : null; },
    read(relative: string) { read(); return files.read(relative); },
    list(relative: string) {
      read(); const target = paths.inspect(relative, "directory"); if (!target.stat) return [];
      return readdirSync(target.path).sort().map(name => {
        read();
        try { const stat = ownerFileNode(join(target.path, name)); return { name, kind: stat?.isDirectory() ? "directory" as const : stat?.isFile() ? "file" as const : "unsafe" as const }; }
        catch (error) { if (ownerFileHasCode(error, "host.owner_file_unsafe")) return { name, kind: "unsafe" as const }; throw error; }
      });
    },
    create(relative: string, bytes: Uint8Array) { write(); files.writeFile(relative, bytes, "create"); },
    removeFile(relative: string) { write(); const target = paths.inspect(relative, "file"); if (target.stat) { write(); unlinkSync(paths.inspect(relative, "file").path); } },
  });
}

const conflictPartitionFilter = new AsyncLocalStorage<string>();
export function withConflictPartition<T>(id: string | null, run: () => T): T {
  return id === null ? run() : conflictPartitionFilter.run(id, run);
}
export function pagedPartitionedReplica(options: Parameters<typeof partitionedReplica>[0] & { singlePartitionBinaryOrder?: boolean; partitionTitle?(id: string): string }) {
  return registerPartitionConflictPages(partitionedReplica(options), {
    ...options,
    partitions() {
      const allowed = options.partitions(), id = conflictPartitionFilter.getStore();
      if (id === undefined) return allowed;
      if (!allowed.includes(id)) throw new ActionError("actions.forbidden", "Project sync collection unavailable", { text_key: "common.error.forbidden" });
      return [id];
    },
  });
}

export function fileStamp(path: string, database = false) {
  const file = statSync(path, { bigint: true, throwIfNoEntry: false });
  return file ? [file.dev, file.ino, file.mode, file.uid, file.gid, file.size, database ? "" : file.ctimeNs, file.mtimeNs].join("/") : "-";
}
// SQLite opens reapply the same file mode. ctime changes even when content and access do not.
export const databaseStamp = (path: string) => [path, ...["", "-wal", "-journal"].map(suffix => fileStamp(path + suffix, true))];

/** Only verified library bindings supply detached observers. They contain file/permission
 * identities and an optional owner token, never a callable business adapter or a database lease. */
export const passiveSyncRevisions = new WeakMap<SyncReplicaAdapter, (check: (permission: string) => void) => string | null>();

/** One metadata index per registration. Its reader uses the current borrow, never a retained handle. */
export function versionedSyncRegistration(registration: SyncRegistration, settingsRevision: () => string | null, check: () => void): SyncRegistration & { settingsRevision(): string | null } {
  const read = createSyncConflictIndex(settingsRevision);
  return { ...registration, settingsRevision,
    withReplica<T>(run: (replica: SyncReplicaAdapter) => T) {
      return registration.withReplica(replica => {
        let active = true;
        try {
          return run(forwardConflictPages(replica, { ...replica, conflictWindow(query) {
            if (!active) throw new Error("SYNC_OWNER_BORROW_CLOSED");
            check();
            const result = read(query, () => replica.conflicts());
            check();
            return result;
          } }));
        } finally { active = false; }
      });
    },
  };
}

// ── Sync & journal error text key map ────────────────────────────────────────────────────────────────────────────────

/** Sync and journal refusals use the workbench pack, including when a saved status is read in a new language. */
const SYNC_ERROR_KEYS: Readonly<Record<string, string>> = {
  "catalog.sync_enablement_invalid": "workbench.sync-error.enablement-invalid",
  "catalog.sync_enablement_scope": "workbench.sync-error.enablement-scope",
  "catalog.sync_enablement_waiting": "workbench.sync-error.enablement-waiting",
  "catalog.sync_enablement_unavailable": "workbench.sync-error.enablement-unavailable",
  "catalog.sync_catalog_unavailable": "workbench.sync-error.catalog-unavailable",
  "catalog.sync_project_scope": "workbench.sync-error.project-scope",
  "storage.local_payload_invalid": "workbench.sync-error.body-protection-invalid",
  "storage.local_payload_key_unavailable": "workbench.sync-error.key-unavailable",
  "storage.replica_columns_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_identifier_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_identity_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_identity_scope_mismatch": "workbench.sync-error.project-data-invalid",
  "storage.replica_journal_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_json_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_root_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_rows_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_scope_mismatch": "workbench.sync-error.project-data-invalid",
  "storage.replica_sequence_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_sequence_missing": "workbench.sync-error.project-data-invalid",
  "storage.replica_tables_invalid": "workbench.sync-error.project-data-invalid",
  "storage.replica_value_invalid": "workbench.sync-error.project-data-invalid",
  "sync_journal.sync_invalid": "workbench.sync-error.journal-invalid",
  "sync_journal.sync_unsupported": "workbench.sync-error.journal-unsupported",
  "sync_journal.sync_scope": "workbench.sync-error.journal-scope",
  "sync_journal.sync_conflict": "workbench.sync-error.journal-conflict",
  "sync_journal.sync_dependencies": "workbench.sync-error.journal-dependencies",
  "sync_journal.sync_busy": "workbench.sync-error.journal-busy",
  "sync_journal.sync_limit": "workbench.sync-error.journal-limit",
  "sync_journal.sync_unavailable": "workbench.sync-error.journal-unavailable",
  "sync.apply_failed": "workbench.sync-error.apply-failed",
  "sync.approval_declaration_invalid": "workbench.sync-error.approval-declaration-invalid",
  "sync.asset_format_invalid": "workbench.sync-error.asset-format-invalid",
  "sync.asset_invalid": "workbench.sync-error.asset-invalid",
  "sync.asset_key_invalid": "workbench.sync-error.asset-key-invalid",
  "sync.asset_partition_mismatch": "workbench.sync-error.asset-partition-mismatch",
  "sync.asset_project_mismatch": "workbench.sync-error.asset-project-mismatch",
  "sync.asset_revision_invalid": "workbench.sync-error.asset-revision-invalid",
  "sync.asset_size_limit": "workbench.sync-error.asset-size-limit",
  "sync.asset_unavailable": "workbench.sync-error.asset-unavailable",
  "sync.asset_version_invalid": "workbench.sync-error.asset-version-invalid",
  "sync.async_commit_invalid": "workbench.sync-error.async-commit-invalid",
  "sync.atomic_write_unsupported": "workbench.sync-error.atomic-write-unsupported",
  "sync.attachment_checksum_failed": "workbench.sync-error.attachment-checksum-failed",
  "sync.attachment_digest_invalid": "workbench.sync-error.attachment-digest-invalid",
  "sync.attachment_not_ready": "workbench.sync-error.attachment-not-ready",
  "sync.attachment_part_conflict": "workbench.sync-error.attachment-part-conflict",
  "sync.attachment_part_too_large": "workbench.sync-error.attachment-part-too-large",
  "sync.attachment_pending": "workbench.sync-error.attachment-pending",
  "sync.attachment_reference_invalid": "workbench.sync-error.attachment-reference-invalid",
  "sync.attachment_response_invalid": "workbench.sync-error.attachment-response-invalid",
  "sync.attachment_transfer_failed": "workbench.sync-error.attachment-transfer-failed",
  "sync.attachment_undeclared": "workbench.sync-error.attachment-undeclared",
  "sync.attachments_unsupported": "workbench.sync-error.attachments-unsupported",
  "sync.automatic_choice_required": "workbench.sync-error.automatic-choice-required",
  "sync.batch_too_large": "workbench.sync-error.batch-too-large",
  "sync.body_protection_failed": "workbench.sync-error.body-protection-failed",
  "sync.body_protection_invalid": "workbench.sync-error.body-protection-invalid",
  "sync.body_unprotected": "workbench.sync-error.body-unprotected",
  "sync.body_unsavable": "workbench.sync-error.body-unsavable",
  "sync.cache_checksum_failed": "workbench.sync-error.cache-checksum-failed",
  "sync.cache_directory_invalid": "workbench.sync-error.cache-directory-invalid",
  "sync.cache_format_invalid": "workbench.sync-error.cache-format-invalid",
  "sync.cache_protection_failed": "workbench.sync-error.cache-protection-failed",
  "sync.catalog_duplicate_record": "workbench.sync-error.catalog-duplicate-record",
  "sync.catalog_format_invalid": "workbench.sync-error.catalog-format-invalid",
  "sync.catalog_json_invalid": "workbench.sync-error.catalog-json-invalid",
  "sync.catalog_records_limit": "workbench.sync-error.catalog-records-limit",
  "sync.catalog_size_limit": "workbench.sync-error.catalog-size-limit",
  "sync.catalog_space_mismatch": "workbench.sync-error.catalog-space-mismatch",
  "sync.catalog_unknown_field": "workbench.sync-error.catalog-unknown-field",
  "sync.catalog_version_invalid": "workbench.sync-error.catalog-version-invalid",
  "sync.change_sequence_invalid": "workbench.sync-error.change-sequence-invalid",
  "sync.character_draft_invalid": "workbench.sync-error.character-draft-invalid",
  "sync.character_owner_mismatch": "workbench.sync-error.character-owner-mismatch",
  "sync.character_space_mismatch": "workbench.sync-error.character-space-mismatch",
  "sync.child_asset_mismatch": "workbench.sync-error.child-asset-mismatch",
  "sync.chunk_manifest_invalid": "workbench.sync-error.chunk-manifest-invalid",
  "sync.chunk_manifest_missing": "workbench.sync-error.chunk-manifest-missing",
  "sync.chunk_size_invalid": "workbench.sync-error.chunk-size-invalid",
  "sync.collection_count_invalid": "workbench.sync-error.collection-count-invalid",
  "sync.collection_declaration_invalid": "workbench.sync-error.collection-declaration-invalid",
  "sync.collection_disabled": "workbench.sync-error.collection-disabled",
  "sync.collection_unknown": "workbench.sync-error.collection-unknown",
  "sync.comparison_changed": "workbench.sync-error.comparison-changed",
  "sync.comparison_invalid": "workbench.sync-error.comparison-invalid",
  "sync.comparison_revision_invalid": "workbench.sync-error.comparison-revision-invalid",
  "sync.comparison_unsupported": "workbench.sync-error.comparison-unsupported",
  "sync.compression_format_invalid": "workbench.sync-error.compression-format-invalid",
  "sync.concurrent_edits": "workbench.sync-error.concurrent-edits",
  "sync.config_content_invalid": "workbench.sync-error.config-content-invalid",
  "sync.config_space_mismatch": "workbench.sync-error.config-space-mismatch",
  "sync.config_too_large": "workbench.sync-error.config-too-large",
  "sync.confirm_purge": "common.error.sync-confirm-purge",
  "sync.conflict_changed": "workbench.sync-error.conflict-changed",
  "sync.conflict_choice_invalid": "workbench.sync-error.conflict-choice-invalid",
  "sync.conflict_index_changed": "workbench.sync-error.conflict-index-changed",
  "sync.conflict_page_state_missing": "workbench.sync-error.conflict-page-state-missing",
  "sync.conflict_record_invalid": "workbench.sync-error.conflict-record-invalid",
  "sync.conflict_scope_changed": "workbench.sync-error.conflict-scope-changed",
  "sync.conflict_version_changed": "workbench.sync-error.conflict-version-changed",
  "sync.conflict_version_or_dependency_changed": "workbench.sync-error.conflict-version-or-dependency-changed",
  "sync.content_binding_mismatch": "workbench.sync-error.content-binding-mismatch",
  "sync.content_checksum_failed": "workbench.sync-error.content-checksum-failed",
  "sync.content_empty": "workbench.sync-error.content-empty",
  "sync.content_format_invalid": "workbench.sync-error.content-format-invalid",
  "sync.content_reference_invalid": "workbench.sync-error.content-reference-invalid",
  "sync.content_space_mismatch": "workbench.sync-error.content-space-mismatch",
  "sync.copy_asset_id_invalid": "workbench.sync-error.copy-asset-id-invalid",
  "sync.copy_asset_mismatch": "workbench.sync-error.copy-asset-mismatch",
  "sync.copy_child_mismatch": "workbench.sync-error.copy-child-mismatch",
  "sync.copy_children_invalid": "workbench.sync-error.copy-children-invalid",
  "sync.copy_direction_invalid": "workbench.sync-error.copy-direction-invalid",
  "sync.copy_endpoints_invalid": "workbench.sync-error.copy-endpoints-invalid",
  "sync.copy_identity_reused": "workbench.sync-error.copy-identity-reused",
  "sync.copy_key_check_missing": "workbench.sync-error.copy-key-check-missing",
  "sync.copy_mapping_mismatch": "workbench.sync-error.copy-mapping-mismatch",
  "sync.copy_project_changed": "workbench.sync-error.copy-project-changed",
  "sync.copy_reference_mismatch": "workbench.sync-error.copy-reference-mismatch",
  "sync.copy_source_required": "workbench.sync-error.copy-source-required",
  "sync.copy_space_changed": "workbench.sync-error.copy-space-changed",
  "sync.copy_space_mismatch": "workbench.sync-error.copy-space-mismatch",
  "sync.copy_target_changed": "workbench.sync-error.copy-target-changed",
  "sync.copy_target_history": "workbench.sync-error.copy-target-history",
  "sync.copy_target_personal": "workbench.sync-error.copy-target-personal",
  "sync.copy_unsupported": "workbench.sync-error.copy-unsupported",
  "sync.cycle_closed": "workbench.sync-error.cycle-closed",
  "sync.declaration_field_unknown": "workbench.sync-error.declaration-field-unknown",
  "sync.declaration_object_required": "workbench.sync-error.declaration-object-required",
  "sync.declaration_outside_plugin": "workbench.sync-error.declaration-outside-plugin",
  "sync.decompression_failed": "workbench.sync-error.decompression-failed",
  "sync.deletion_snapshot_invalid": "workbench.sync-error.deletion-snapshot-invalid",
  "sync.deletion_snapshot_too_large": "workbench.sync-error.deletion-snapshot-too-large",
  "sync.dependency_cycle": "workbench.sync-error.dependency-cycle",
  "sync.dependency_pending": "workbench.sync-error.dependency-pending",
  "sync.dependency_required": "workbench.sync-error.dependency-required",
  "sync.device_settings_invalid": "workbench.sync-error.device-settings-invalid",
  "sync.device_settings_unreadable": "workbench.sync-error.device-settings-unreadable",
  "sync.document_project_undeclared": "workbench.sync-error.document-project-undeclared",
  "sync.document_read_failed": "workbench.sync-error.document-read-failed",
  "sync.document_read_forbidden": "workbench.sync-error.document-read-forbidden",
  "sync.duplicate_collection": "workbench.sync-error.duplicate-collection",
  "sync.empty_page": "workbench.sync-error.empty-page",
  "sync.endpoint_invalid": "workbench.sync-error.endpoint-invalid",
  "sync.endpoint_local_disabled": "workbench.sync-error.endpoint-local-disabled",
  "sync.endpoint_modes_conflict": "workbench.sync-error.endpoint-modes-conflict",
  "sync.endpoint_origin_required": "workbench.sync-error.endpoint-origin-required",
  "sync.event_revision_invalid": "workbench.sync-error.event-revision-invalid",
  "sync.export_unavailable": "workbench.sync-error.export-unavailable",
  "sync.fingerprint_invalid": "workbench.sync-error.fingerprint-invalid",
  "sync.fingerprint_unsupported": "workbench.sync-error.fingerprint-unsupported",
  "sync.format_unsupported": "workbench.sync-error.format-unsupported",
  "sync.frozen_range_invalid": "workbench.sync-error.frozen-range-invalid",
  "sync.frozen_upload_missing": "workbench.sync-error.frozen-upload-missing",
  "sync.history_changed": "workbench.sync-error.history-changed",
  "sync.history_choice_invalid": "workbench.sync-error.history-choice-invalid",
  "sync.history_receipt_invalid": "workbench.sync-error.history-receipt-invalid",
  "sync.history_response_invalid": "workbench.sync-error.history-response-invalid",
  "sync.installation_changed": "workbench.sync-error.installation-changed",
  "sync.installation_revoked": "workbench.sync-error.installation-revoked",
  "sync.instance_replaced": "workbench.sync-error.instance-replaced",
  "sync.invalid_aggregate_identifier": "workbench.sync-error.invalid-aggregate-identifier",
  "sync.invalid_aggregate_scope": "workbench.sync-error.invalid-aggregate-scope",
  "sync.invalid_batch": "workbench.sync-error.invalid-batch",
  "sync.invalid_cursor": "workbench.sync-error.invalid-cursor",
  "sync.invalid_event": "workbench.sync-error.invalid-event",
  "sync.invalid_replica_namespace": "workbench.sync-error.invalid-replica-namespace",
  "sync.invalid_sync_identifier": "workbench.sync-error.invalid-sync-identifier",
  "sync.invalid_sync_literal": "workbench.sync-error.invalid-sync-literal",
  "sync.item_purged": "workbench.sync-error.item-purged",
  "sync.item_too_large": "workbench.sync-error.item-too-large",
  "sync.items_need_attention": "workbench.sync-error.items-need-attention",
  "sync.journal_row_invalid": "workbench.sync-error.journal-row-invalid",
  "sync.journal_state_missing": "workbench.sync-error.journal-state-missing",
  "sync.json_value_invalid": "workbench.sync-error.json-value-invalid",
  "sync.key_check_missing": "workbench.sync-error.key-check-missing",
  "sync.local_document_changed": "workbench.sync-error.local-document-changed",
  "sync.local_revision_limit": "workbench.sync-error.local-revision-limit",
  "sync.maintenance": "workbench.sync-error.maintenance",
  "sync.mutation_scope_closed": "workbench.sync-error.mutation-scope-closed",
  "sync.mutation_scope_not_committed": "workbench.sync-error.mutation-scope-not-committed",
  "sync.mutation_scope_reused": "workbench.sync-error.mutation-scope-reused",
  "sync.offline": "workbench.sync-error.offline",
  "sync.operation_format_invalid": "workbench.sync-error.operation-format-invalid",
  "sync.owner_validation_failed": "workbench.sync-error.owner-validation-failed",
  "sync.ownership_result_invalid": "workbench.sync-error.ownership-result-invalid",
  "sync.part_checksum_failed": "workbench.sync-error.part-checksum-failed",
  "sync.partition_check_unsupported": "workbench.sync-error.partition-check-unsupported",
  "sync.partition_unavailable": "workbench.sync-error.partition-unavailable",
  "sync.partition_unbound": "workbench.sync-error.partition-unbound",
  "sync.policy_invalid": "workbench.sync-error.policy-invalid",
  "sync.policy_space_mismatch": "workbench.sync-error.policy-space-mismatch",
  "sync.project_asset_mismatch": "workbench.sync-error.project-asset-mismatch",
  "sync.project_check_invalid": "workbench.sync-error.project-check-invalid",
  "sync.project_check_unsupported": "workbench.sync-error.project-check-unsupported",
  "sync.project_copy_unsupported": "workbench.sync-error.project-copy-unsupported",
  "sync.project_scope_invalid": "workbench.sync-error.project-scope-invalid",
  "sync.project_sections_invalid": "workbench.sync-error.project-sections-invalid",
  "sync.protection_changed": "workbench.sync-error.protection-changed",
  "sync.publication_pending": "workbench.sync-error.publication-pending",
  "sync.purge_disabled": "common.error.sync-purge-disabled",
  "sync.quota_full": "workbench.sync-error.quota-full",
  "sync.quota_response_invalid": "workbench.sync-error.quota-response-invalid",
  "sync.rate_limited": "common.error.sync-rate-limited",
  "sync.read_permission_changed": "workbench.sync-error.read-permission-changed",
  "sync.receipt_content_mismatch": "workbench.sync-error.receipt-content-mismatch",
  "sync.receipt_mismatch": "workbench.sync-error.receipt-mismatch",
  "sync.receipt_revision_invalid": "workbench.sync-error.receipt-revision-invalid",
  "sync.receipt_stale": "workbench.sync-error.receipt-stale",
  "sync.recovery_choice_invalid": "workbench.sync-error.recovery-choice-invalid",
  "sync.recovery_id_invalid": "workbench.sync-error.recovery-id-invalid",
  "sync.recovery_pending_changes": "workbench.sync-error.recovery-pending-changes",
  "sync.recovery_record_invalid": "workbench.sync-error.recovery-record-invalid",
  "sync.reference_id_invalid": "workbench.sync-error.reference-id-invalid",
  "sync.reference_result_invalid": "workbench.sync-error.reference-result-invalid",
  "sync.registration_changed": "workbench.sync-error.registration-changed",
  "sync.remote_rollback": "workbench.sync-error.remote-rollback",
  "sync.response_invalid": "workbench.sync-error.response-invalid",
  "sync.response_too_large": "workbench.sync-error.response-too-large",
  "sync.restore_unsupported": "workbench.sync-error.restore-unsupported",
  "sync.retained_content_invalid": "workbench.sync-error.retained-content-invalid",
  "sync.retry_item_missing": "workbench.sync-error.retry-item-missing",
  "sync.round_incomplete": "workbench.sync-error.round-incomplete",
  "sync.round_invalid": "workbench.sync-error.round-invalid",
  "sync.schema_declaration_invalid": "workbench.sync-error.schema-declaration-invalid",
  "sync.schema_mismatch": "workbench.sync-error.schema-mismatch",
  "sync.section_declaration_invalid": "workbench.sync-error.section-declaration-invalid",
  "sync.section_ownership_missing": "workbench.sync-error.section-ownership-missing",
  "sync.sections_outside_plugin": "workbench.sync-error.sections-outside-plugin",
  "sync.selections_unavailable": "workbench.sync-error.selections-unavailable",
  "sync.service_config_invalid": "workbench.sync-error.service-config-invalid",
  "sync.settings_busy": "workbench.sync-error.settings-busy",
  "sync.space_mismatch": "workbench.sync-error.space-mismatch",
  "sync.state_changed": "workbench.sync-error.state-changed",
  "sync.stopped": "workbench.sync-error.stopped",
  "sync.structure_limit": "workbench.sync-error.structure-limit",
  "sync.tracking_outside_plugin": "workbench.sync-error.tracking-outside-plugin",
  "sync.unavailable": "common.error.sync-unavailable",
  "sync.version_changed": "workbench.sync-error.version-changed",
};

export function syncErrorKey(code: unknown, collectionId?: unknown): string | undefined {
  if (typeof collectionId === "string") {
    if (code === "sync.collection_unknown") return "workbench.sync-error.collection-unknown-id";
    if (code === "sync.dependency_cycle") return "workbench.sync-error.dependency-cycle-id";
  }
  return typeof code === "string" && Object.hasOwn(SYNC_ERROR_KEYS, code) ? SYNC_ERROR_KEYS[code] : undefined;
}

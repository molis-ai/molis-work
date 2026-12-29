/** Opaque, owner-validated item replication. Versions are server-issued, not timestamps. */
export interface SyncMutation {
  operationId: string;
  key: string;
  base: number;
  value: unknown | null;
}
export interface SyncEvent extends SyncMutation {
  revision: number;
  /** Server-authoritative unix epoch (ms) when a tombstone head was permanently purged (>30d expiry or explicit trash purge). */
  server_purged_at?: number;
}
/** Trusted comparison primitive supplied by composition; no dependency on a particular storage implementation. */
export type SyncConflictState = (event: SyncEvent, local: unknown, localRevision: number) => string;
/** Physical per-object limit of blob_store. */
export const SYNC_BLOB_CHUNK_BYTES = 4 * 1024 * 1024;
export const SYNC_BLOB_MAX_PARTS = 24;
export const SYNC_BLOB_MAX_BYTES = SYNC_BLOB_MAX_PARTS * SYNC_BLOB_CHUNK_BYTES;
/** Private, account-scoped content. Digest is SHA-256 of the exact bytes, never a local path. */
export interface SyncBlobReference { digest:string; size:number }
export interface SyncBlobSource extends SyncBlobReference { bytes:Uint8Array }
/** Owner-defined projection only; the common transport never inspects plugin payload fields. */
export interface SyncContentCodec {
  /** Materialize immutable owner assets before applying an already decoded retained value. SQL remains synchronous. */
  prepare?(key:string,value:unknown):Promise<void>;
  encode(key:string,value:unknown):{value:unknown;blobs:SyncBlobSource[]};
  /** Asynchronous projection for compression. Synchronous owners can keep implementing encode alone. */
  encodeAsync?(key:string,value:unknown):Promise<{value:unknown;blobs:SyncBlobSource[]}>;
  decode(key:string,value:unknown,read:(reference:SyncBlobReference)=>Promise<Uint8Array>):Promise<unknown>;
}
export interface SyncConflictInspection {key:string;revision:number;state:string;reason:string;local:unknown;remote:unknown;
  /** With no local content, keeping this side sends a deletion only if this device actually made one. */
  local_deletion?:true;
  /** `local` may be shown and kept here but never leaves this device (C-02): resolving must not preserve a copy of it elsewhere. */
  local_unsendable?:true}
export interface SyncRecoveryRecord {id:string;key:string;choice:string;revision:number}
export interface SyncRecoveryInspection extends SyncRecoveryRecord {
  local: unknown;
  /** Only a retained remote event can be chosen. With such an event, null means an explicit deletion. */
  hasRemote: boolean;
  remote: unknown;
}
export interface SyncConflictPosition { key: string; waiting: boolean }
/** A partition prefix is only a wire-key encoding. It never selects the owner's authority. */
export interface SyncConflictQuery {
  after?: SyncConflictPosition;
  partition?: string | null;
  /** Additional invalidation supplied by the enclosing Runtime. Never a grant. */
  permissionRevision?: string;
}
export interface SyncConflictWindow {
  conflicts: { key: string; reason: string; waiting?: boolean }[];
  decisionCount: number;
  waitingCount: number;
  snapshot: string;
}
export interface SyncReplicaAdapter {
  /** Cheap local token for all status data, including pending, per-value grants and protection.
   * Recheck current authority on every call. Change the token before changed facts are observable.
   * Return null when any dependency cannot be versioned. Never include credentials. */
  statusRevision?(): string | null;
  /** Up to 101 currently visible rows, ordered by waiting and then UTF-16 wire key. */
  conflictWindow?(query: SyncConflictQuery): SyncConflictWindow;
  /** Pure owner key/scope check; no snapshot, external files or mutation. Runtime content requires this port. */
  authorizeKey?(key:string,value?:unknown):void;
  /** Under a full account, keep positive uploads queued but allow independent tombstones. */
  next(options?:{deletionsOnly?:boolean;excludeKeys?:readonly string[]}): SyncMutation | null;
  /** A verified server receipt settles only its frozen prefix; it never advances the download cursor. */
  acknowledge(key:string,operationId:string,revision:number):void;
  /** Explicit retry may revisit an older collection cursor, never a newer head of this same asset. */
  receive(event: SyncEvent,options?:{retry?:boolean}): void;
  cursor(): number;
  /** Bounded owner cleanup only; retain unique originals and all current/recovery references, never execute tasks. */
  maintain?():void;
  counts(): { pending: number; conflicts: number };
  /** Owner-scoped observation of pending writes, frozen uploads and retained conflicts, including deleted records.
   * Absence is unsupported, never evidence that a project is settled. Does not acknowledge or authorize deletion. */
  hasProjectChanges?(projectId:string):boolean;
  /** Owner-declared local navigation only; never a path or authority received from the wire. */
  locate?(key:string):string|null;
  conflicts(): { key: string; reason: string; waiting?: boolean }[];
  /** The number of the last change of `key` its latest attempt to be sent covered, or of its last change when no copy was frozen; 0 when none waits. */
  uploadMark?(key: string): number;
  /** For an upload the service refused: true when this device changed `key` again after `mark`. The refused copy is let go, so what is there now is sent. */
  renewUpload?(key: string, mark: number): boolean;
  /** Retry unapplied records whose owner reported missing dependencies, without overwriting local edits. */
  retryWaiting?(): void;
  /** User confirmations must pass the inspected state; trusted owner reconciliation may omit it. */
  resolve(key: string, choice: 'local' | 'remote', expectedRevision?:number, expectedState?:string): void;
  inspectConflict?(key:string):SyncConflictInspection|null;
  recoveries?():SyncRecoveryRecord[];
  inspectRecovery?(id:string):SyncRecoveryInspection|null;
  restoreRecovery?(id:string,choice:'local'|'remote',expectedRevision:number):void;
}

/** Local-only authenticated protection supplied by trusted composition. Keys never enter transport or owner payloads. */
export interface SyncLocalProtection {
  /** Verify live read access and identify the current key generation without disclosing key material. */
  accessRevision?(): string;
  seal(plaintext: Uint8Array, binding: string): Uint8Array;
  open(sealed: Uint8Array, binding: string): Uint8Array;
}

/** Trusted owner declarations for a project-consistent replication unit. Never supplied over the wire. */
export type ProjectReplicaRow = Record<string, string | number | null>;
export type ProjectReplicaRows = Record<string, ProjectReplicaRow[]>;
export interface ProjectReplicaTable {
  name: string;
  columns: readonly string[];
  keys: readonly string[];
  /** Owner-defined selection. Parameters are always the trusted project identity. */
  where?: string;
  projectColumn?: string;
  projectExpression?: string;
  journalCondition?: string;
  /** Only owner-declared portable columns wake UPDATE journaling; local execution caches need not enqueue uploads. */
  journalColumns?: readonly string[];
  /** Trusted UPDATE-only predicate; $old/$new refer to the owner row. Other operations retain their own condition. */
  journalUpdateCondition?: string;
  keepRoot?: boolean;
  /** Units of one record (`per_record`): see `SyncSectionTable.record` and `parent`. */
  record?: readonly string[];
  parent?: { table: string; column: string; key: string };
}
export interface ProjectReplicaDefinition {
  id: string;
  /** Exact aggregate identity chosen by the owner/composition root, not by wire data. */
  assetKind: string;
  tables: readonly ProjectReplicaTable[];
  journalTypes: readonly string[];
  receiptOperations: readonly string[];
  /** Local sequence fields, including fields nested in owner JSON, are encoded as stable event anchors. */
  sequenceFields: readonly string[];
  validate(rows: ProjectReplicaRows, projectId: string): void;
  /** Owner-selected projection, e.g. redact local connection state before export. */
  project?(rows: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  /** Owner checks fresh target facts inside the transaction, including tombstones, before any rows are removed. */
  beforeClear?(local: ProjectReplicaRows, projectId: string): void;
  /** Merge trusted target-only state before replacement. Local rows never enter the wire representation. */
  restore?(rows: ProjectReplicaRows, local: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  /**
   * Joins another device's copy of one record with a change of this device's that was not sent yet, losing nothing of either, or null
   * where both cannot stand: the person then chooses. Pure and the same on both devices, so that the two end alike. With one declared,
   * only a real clash becomes a conflict; without one, every concurrent change of the same record does.
   */
  merge?(local: ProjectReplicaRows, incoming: ProjectReplicaRows, projectId: string): ProjectReplicaRows | null;
  /**
   * Exact content-addressed evidence references chosen by this owner, not arbitrary JSON discovery. On receive it reads the copy as
   * it came, before `validate` (decision 105): every declared table is there, but a row may lack a column another version did not
   * send, and such a cell keeps this device's value on apply. Read only cells that are present; the platform checks each reference's form.
   */
  contentRefs?(rows: ProjectReplicaRows, projectId: string): readonly string[];
}
export interface ProjectReplicaSection {
  read(): ProjectReplicaRows;
  /**
   * Fills what a received copy lacks (decision 105) from `current`, this device's rows as it would send them (default `read()`): a
   * declared table the copy lacks keeps these rows; a declared column a row lacks keeps this device's value for that key, else the
   * column's DEFAULT, else null (a NOT NULL column with no default then refuses the write and the copy is held as a conflict).
   */
  fillFrom(rows: ProjectReplicaRows, current?: ProjectReplicaRows): ProjectReplicaRows;
  validate(value: unknown): ProjectReplicaRows;
  /**
   * Brings this partition's rows to `rows` in place: rows it lacks are deleted, changed rows updated, new rows inserted, unchanged
   * rows left alone (so no cascade reaches what the copy keeps). Every table empty removes the section (a deletion; a kept root stays).
   * `beforeClear` and `restore` run first, on this device's rows as they stood.
   */
  write(rows: ProjectReplicaRows): void;
  installJournal(mark: (keyExpression: string) => string): void;
}

/**
 * Single authoritative mapping from sync/journal refusal codes to workbench/common UI text keys.
 * Shared by `packages/host-base`, `packages/sync-journal`, and `modules/sync-replication` so every exit localizes identically.
 */
export const SYNC_ERROR_TEXT_KEYS = {
  "artifacts.sync_local_versions": "workbench.artifacts.error.sync-local-versions",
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
} as const;

/** Collection-scoped variants used when a specific `collectionId` argument is available. */
const SYNC_COLLECTION_ERROR_TEXT_KEYS = {
  "sync.collection_unknown": "workbench.sync-error.collection-unknown-id",
  "sync.dependency_cycle": "workbench.sync-error.dependency-cycle-id",
} as const;

/** Server/transport response codes the sync service can report on a request, rejected item, or backoff. */
export const SYNC_RESPONSE_ERROR_TEXT_KEYS = {
  "account.login_required": "common.error.account-session-expired",
  "sync.attachment_checksum_failed": SYNC_ERROR_TEXT_KEYS["sync.attachment_checksum_failed"],
  "sync.attachment_not_ready": SYNC_ERROR_TEXT_KEYS["sync.attachment_not_ready"],
  "sync.item_too_large": SYNC_ERROR_TEXT_KEYS["sync.item_too_large"],
  "sync.maintenance": SYNC_ERROR_TEXT_KEYS["sync.maintenance"],
  "sync.offline": SYNC_ERROR_TEXT_KEYS["sync.offline"],
  "sync.purge_disabled": SYNC_ERROR_TEXT_KEYS["sync.purge_disabled"],
  "sync.quota_full": SYNC_ERROR_TEXT_KEYS["sync.quota_full"],
  "sync.rate_limited": SYNC_ERROR_TEXT_KEYS["sync.rate_limited"],
  "sync.recovery_choice_invalid": SYNC_ERROR_TEXT_KEYS["sync.recovery_choice_invalid"],
  "sync.schema_mismatch": SYNC_ERROR_TEXT_KEYS["sync.schema_mismatch"],
  "sync.service_config_invalid": SYNC_ERROR_TEXT_KEYS["sync.service_config_invalid"],
  "sync.unavailable": SYNC_ERROR_TEXT_KEYS["sync.unavailable"],
  "sync.version_changed": SYNC_ERROR_TEXT_KEYS["sync.version_changed"],
} as const;

export type SyncErrorCode = keyof typeof SYNC_ERROR_TEXT_KEYS;
export type SyncErrorTextKey =
  | (typeof SYNC_ERROR_TEXT_KEYS)[keyof typeof SYNC_ERROR_TEXT_KEYS]
  | (typeof SYNC_COLLECTION_ERROR_TEXT_KEYS)[keyof typeof SYNC_COLLECTION_ERROR_TEXT_KEYS];

export function syncErrorTextKey(code: unknown, collectionId?: unknown): SyncErrorTextKey | undefined {
  return typeof collectionId === "string" && typeof code === "string" && Object.hasOwn(SYNC_COLLECTION_ERROR_TEXT_KEYS, code)
    ? SYNC_COLLECTION_ERROR_TEXT_KEYS[code as keyof typeof SYNC_COLLECTION_ERROR_TEXT_KEYS]
    : typeof code === "string" && Object.hasOwn(SYNC_ERROR_TEXT_KEYS, code)
      ? SYNC_ERROR_TEXT_KEYS[code as SyncErrorCode]
      : undefined;
}

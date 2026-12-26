import type { SpaceSyncPolicy, SyncQuotaStatus, SyncSelectionIdentity } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_KINDS, syncWaitsForDependencies, type SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
import { syncFailureCode } from '@molis-ai/molis-work-sync-journal';

export type SyncSelection = SpaceSyncPolicy['selections'][number];

/** Exact owner and collection identity; no display-name, format-version or array-position inference. */
export const syncNamespace = (s: SyncSelectionIdentity) => JSON.stringify([s.plugin_uuid, s.collection_id]);

const errors = defineErrorCodes('sync_replication', SYNC_ERROR_KINDS);

// The service can report the same reason on a request, a rejected item or a transport backoff.
export const syncResponseKeys = {
  'account.login_required': 'common.error.account-session-expired',
  'sync.attachment_checksum_failed': 'workbench.sync-error.attachment-checksum-failed',
  'sync.attachment_not_ready': 'workbench.sync-error.attachment-not-ready',
  'sync.item_too_large': 'workbench.sync-error.item-too-large',
  'sync.maintenance': 'workbench.sync-error.maintenance',
  'sync.offline': 'workbench.sync-error.offline',
  'sync.purge_disabled': 'common.error.sync-purge-disabled',
  'sync.quota_full': 'workbench.sync-error.quota-full',
  'sync.rate_limited': 'common.error.sync-rate-limited',
  'sync.recovery_choice_invalid': 'workbench.sync-error.recovery-choice-invalid',
  'sync.schema_mismatch': 'workbench.sync-error.schema-mismatch',
  'sync.service_config_invalid': 'workbench.sync-error.service-config-invalid',
  'sync.unavailable': 'common.error.sync-unavailable',
  'sync.version_changed': 'workbench.sync-error.version-changed',
} as const;

const keys = {
  ...syncResponseKeys,
  'sync.attachment_digest_invalid': 'common.error.invalid',
  'sync.attachment_part_conflict': 'common.error.conflict',
  'sync.attachment_part_too_large': 'common.error.too-large',
  'sync.attachment_pending': 'workbench.sync-error.attachment-pending',
  'sync.attachment_reference_invalid': 'common.error.invalid',
  'sync.attachment_response_invalid': 'common.error.invalid',
  'sync.attachment_transfer_failed': 'workbench.sync-error.attachment-transfer-failed',
  'sync.attachment_undeclared': 'common.error.forbidden',
  'sync.attachments_unsupported': 'workbench.sync-error.attachments-unsupported',
  'sync.automatic_choice_required': 'workbench.sync-error.automatic-choice-required',
  'sync.batch_too_large': 'workbench.sync-error.batch-too-large',
  'sync.cache_checksum_failed': 'common.error.invalid',
  'sync.cache_directory_invalid': 'common.error.forbidden',
  'sync.cache_format_invalid': 'common.error.invalid',
  'sync.cache_protection_failed': 'common.error.invalid',
  'sync.collection_disabled': 'workbench.sync-error.collection-disabled',
  'sync.comparison_changed': 'workbench.sync-error.comparison-changed',
  'sync.comparison_invalid': 'common.error.invalid',
  'sync.comparison_unsupported': 'workbench.sync-error.comparison-unsupported',
  'sync.confirm_purge': 'common.error.sync-confirm-purge',
  'sync.conflict_changed': 'workbench.sync-error.conflict-changed',
  'sync.conflict_choice_invalid': 'workbench.sync-error.conflict-choice-invalid',
  'sync.conflict_version_changed': 'workbench.sync-error.conflict-version-changed',
  'sync.content_format_invalid': 'common.error.invalid',
  'sync.dependency_cycle': 'common.error.conflict',
  'sync.dependency_pending': 'workbench.sync-error.dependency-pending',
  'sync.dependency_required': 'workbench.sync-error.dependency-required',
  'sync.device_settings_invalid': 'workbench.sync-error.device-settings-invalid',
  'sync.device_settings_unreadable': 'workbench.sync-error.device-settings-unreadable',
  'sync.duplicate_collection': 'common.error.invalid',
  'sync.endpoint_invalid': 'workbench.sync-error.endpoint-invalid',
  'sync.endpoint_origin_required': 'workbench.sync-error.endpoint-origin-required',
  'sync.format_unsupported': 'workbench.sync-error.format-unsupported',
  'sync.history_changed': 'workbench.sync-error.history-changed',
  'sync.history_choice_invalid': 'workbench.sync-error.history-choice-invalid',
  'sync.history_receipt_invalid': 'common.error.invalid',
  'sync.history_response_invalid': 'common.error.invalid',
  'sync.item_purged': 'workbench.sync-error.item-purged',
  'sync.partition_check_unsupported': 'common.error.invalid',
  'sync.partition_unavailable': 'workbench.sync-error.partition-unavailable',
  'sync.policy_invalid': 'common.error.invalid',
  'sync.policy_space_mismatch': 'workbench.sync-error.policy-space-mismatch',
  'sync.protection_changed': 'workbench.sync-error.protection-changed',
  'sync.quota_response_invalid': 'common.error.invalid',
  'sync.receipt_revision_invalid': 'common.error.invalid',
  'sync.registration_changed': 'workbench.sync-error.registration-changed',
  'sync.remote_rollback': 'workbench.sync-error.remote-rollback',
  'sync.response_invalid': 'common.error.invalid',
  'sync.restore_unsupported': 'workbench.sync-error.restore-unsupported',
  'sync.retry_item_missing': 'workbench.sync-error.retry-item-missing',
  'sync.round_invalid': 'common.error.invalid',
  'sync.settings_busy': 'workbench.sync-error.settings-busy',
  'sync.state_changed': 'workbench.sync-error.state-changed',
  'sync.stopped': 'workbench.sync-error.stopped',
} as const;

export function syncError(kind: SyncFailureReason, reason: keyof typeof keys, details?: Readonly<Record<string, unknown>>): ActionError {
  return errors[`sync_${kind}`]('Sync operation refused: ' + reason, { key: keys[reason] },
    { ...details, reason, sync_waiting: syncWaitsForDependencies(kind) });
}

/** A cycle may fail for several independent collections. Only presentation data travels with a status. */
export interface SyncProblem {
  code: string;
  collection?: string;
  namespace?: string;
  /** `automatic`: how many of the failed items are tried again by themselves. */
  details?: { count?: number; automatic?: number; collection_id?: string; reasons?: string[]; status?: number; server_code?: string };
}

export function syncProblem(error: unknown, fallback: string, collection?: string, namespace?: string): SyncProblem {
  const code = syncFailureCode(error, fallback);
  const data = error instanceof ActionError ? error.details : undefined;
  const details = {
    ...(typeof data?.collection_id === 'string' ? { collection_id: data.collection_id } : {}),
    ...(typeof data?.status === 'number' ? { status: data.status } : {}),
    ...(typeof data?.server_code === 'string' ? { server_code: data.server_code } : {}),
  };
  return { code, collection, ...(namespace ? { namespace } : {}), ...(Object.keys(details).length ? { details } : {}) };
}

export function parseSyncQuota(value: unknown): SyncQuotaStatus {
  // The server owns the capacity (operator- or plan-configured); the client only checks the shape.
  if (!value || typeof value !== 'object' || !('limitBytes' in value) || !Number.isSafeInteger(value.limitBytes) || Number(value.limitBytes) < 0
    || !('usedBytes' in value) || !Number.isSafeInteger(value.usedBytes) || Number(value.usedBytes) < 0) throw syncError('invalid', 'sync.quota_response_invalid');
  return { limitBytes: Number(value.limitBytes), usedBytes: Number(value.usedBytes) };
}

// Only the Worker's bounded protocol identifier is diagnostic data. A proxy may return arbitrary text instead.
export function syncResponseDetails(code: unknown, status: number) {
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(code)
    ? { status, server_code: code } : { status };
}

export function syncResponseCode(code: unknown, status?: number) {
  if (status === 401) return 'account.login_required';
  switch (code) {
    case 'SYNC_READ_ONLY': return 'sync.maintenance';
    case 'SYNC_INVALID_QUOTA':
    case 'SYNC_INVALID_WRITE_MODE': return 'sync.service_config_invalid';
    case 'SYNC_QUOTA_EXCEEDED': return 'sync.quota_full';
    case 'SYNC_SCHEMA_MISMATCH': return 'sync.schema_mismatch';
    case 'ITEM_TOO_LARGE': return 'sync.item_too_large';
    case 'SYNC_PURGE_DISABLED': return 'sync.purge_disabled';
    case 'SYNC_BLOB_CORRUPT': return 'sync.attachment_checksum_failed';
    case 'SYNC_BLOB_MISSING': return 'sync.attachment_not_ready';
    case 'SYNC_RATE_LIMITED': return 'sync.rate_limited';
    default: return status === 409 ? 'sync.version_changed' : 'sync.unavailable';
  }
}

export function syncQuotaError(status: number) {
  return syncError('limit', 'sync.quota_full', { sync_quota: true, ...syncResponseDetails('SYNC_QUOTA_EXCEEDED', status) });
}

export function isSyncQuotaError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'details' in error && !!error.details && typeof error.details === 'object' && 'sync_quota' in error.details && error.details.sync_quota === true;
}

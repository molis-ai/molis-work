import type { SpaceSyncPolicy, SyncQuotaStatus, SyncSelectionIdentity } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_KINDS, syncWaitsForDependencies, type SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
import { SYNC_RESPONSE_ERROR_TEXT_KEYS, syncErrorTextKey, type SyncErrorCode } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { syncFailureCode } from '@molis-ai/molis-work-sync-journal';

export type SyncSelection = SpaceSyncPolicy['selections'][number];

/** Exact owner and collection identity; no display-name, format-version or array-position inference. */
export const syncNamespace = (s: SyncSelectionIdentity) => JSON.stringify([s.plugin_uuid, s.collection_id]);

const errors = defineErrorCodes('sync_replication', SYNC_ERROR_KINDS);
const shared = {
  invalid: 'common.error.invalid',
  forbidden: 'common.error.forbidden',
  conflict: 'common.error.conflict',
  too_large: 'common.error.too-large',
  unavailable: 'common.error.unavailable',
} as const satisfies Record<(typeof SYNC_ERROR_KINDS)[keyof typeof SYNC_ERROR_KINDS], string>;

// The service can report the same reason on a request, a rejected item or a transport backoff.
export const syncResponseKeys = SYNC_RESPONSE_ERROR_TEXT_KEYS;

export type SyncReplicationErrorReason = SyncErrorCode | keyof typeof SYNC_RESPONSE_ERROR_TEXT_KEYS;

export function syncError(kind: SyncFailureReason, reason: SyncReplicationErrorReason, details?: Readonly<Record<string, unknown>>): ActionError {
  const code = `sync_${kind}` as const;
  const key = Object.hasOwn(SYNC_RESPONSE_ERROR_TEXT_KEYS, reason)
    ? SYNC_RESPONSE_ERROR_TEXT_KEYS[reason as keyof typeof SYNC_RESPONSE_ERROR_TEXT_KEYS]
    : syncErrorTextKey(reason) ?? shared[SYNC_ERROR_KINDS[code]];
  return errors[code]('Sync operation refused: ' + reason, { key },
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

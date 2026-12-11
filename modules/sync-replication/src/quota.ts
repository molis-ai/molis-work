import type { SyncQuotaStatus } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { syncError } from './sync-errors.js';

export function parseSyncQuota(value:unknown):SyncQuotaStatus {
  // The server owns the capacity (operator- or plan-configured); the client only checks the shape.
  if(!value||typeof value!=='object'||!('limitBytes' in value)||!Number.isSafeInteger(value.limitBytes)||Number(value.limitBytes)<0
    ||!('usedBytes' in value)||!Number.isSafeInteger(value.usedBytes)||Number(value.usedBytes)<0)throw syncError('invalid','sync.quota_response_invalid');
  return {limitBytes:Number(value.limitBytes),usedBytes:Number(value.usedBytes)};
}

// Only the Worker's bounded protocol identifier is diagnostic data. A proxy may return arbitrary text instead.
export function syncResponseDetails(code: unknown, status: number) {
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(code)
    ? {status, server_code:code} : {status};
}

export function syncResponseCode(code: unknown, status?: number): string {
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

export function syncQuotaError(status:number){return syncError('limit','sync.quota_full',{sync_quota:true, ...syncResponseDetails('SYNC_QUOTA_EXCEEDED',status)});}
export function isSyncQuotaError(error:unknown):boolean {
  return !!error&&typeof error==='object'&&'details' in error&&!!error.details&&typeof error.details==='object'&&'sync_quota' in error.details&&error.details.sync_quota===true;
}

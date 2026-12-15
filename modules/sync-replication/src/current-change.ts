import type { SyncEvent } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { syncError } from './sync-errors.js';

/**
 * Validate optional `server_purged_at` proof on a wire event.
 * Absent (`undefined`) means not purged; malformed values or non-tombstone values fail closed.
 */
export function parseServerPurgedAt(event: { value: unknown; server_purged_at?: unknown }): number | undefined {
  if (!('server_purged_at' in event) || event.server_purged_at === undefined) return undefined;
  if (event.value !== null || typeof event.server_purged_at !== 'number'
    || !Number.isSafeInteger(event.server_purged_at) || event.server_purged_at <= 0) {
    throw syncError('invalid', 'sync.response_invalid');
  }
  return event.server_purged_at;
}

function parseCurrentChangeRaw(value: unknown, spaceId: string, namespace: string, key: string, allowValueAttachments: boolean): { event: SyncEvent; serverPurgedAt?: number } | null {
  const invalid = () => syncError('invalid', 'sync.response_invalid');
  if (!value || typeof value !== 'object' || !('spaceId' in value) || value.spaceId !== spaceId
    || !('namespace' in value) || value.namespace !== namespace || !('key' in value) || value.key !== key || !('event' in value)) throw invalid();
  const raw = value.event;
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || !('key' in raw) || raw.key !== key || !('value' in raw)
    || !('operationId' in raw) || typeof raw.operationId !== 'string' || !raw.operationId
    || !('revision' in raw) || typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision)
    || !('base' in raw) || typeof raw.base !== 'number' || !Number.isSafeInteger(raw.base) || raw.base < 0 || raw.revision <= raw.base
    || !('attachments' in raw) || !Array.isArray(raw.attachments)
    || ((!allowValueAttachments || raw.value === null) && raw.attachments.length !== 0)) throw invalid();
  const serverPurgedAt = parseServerPurgedAt(raw as { value: unknown; server_purged_at?: unknown });
  const event: SyncEvent = { key, operationId: raw.operationId, revision: raw.revision, base: raw.base, value: raw.value };
  return serverPurgedAt !== undefined ? { event, serverPurgedAt } : { event };
}

/** Only an explicit absence within the expected tenant, collection, and key is a missing head. Live heads may carry blob attachments; tombstones never do. */
export function parseCurrentChangeWithPurge(value: unknown, spaceId: string, namespace: string, key: string): { event: SyncEvent; serverPurgedAt?: number } | null {
  return parseCurrentChangeRaw(value, spaceId, namespace, key, true);
}

/** Pure current-head parser without wire-only purge metadata attached to replica comparisons. */
export function parseCurrentChange(value: unknown, spaceId: string, namespace: string, key: string): SyncEvent | null {
  return parseCurrentChangeRaw(value, spaceId, namespace, key, false)?.event ?? null;
}

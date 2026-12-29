import { SYNC_NAMESPACE_BYTES, type SpaceSyncPolicy, type SyncDevicePreference } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { DEFAULT_LOCAL_SERVICE_PORTS, isLocalServiceOrigin, isLoopbackHostname, loopbackOrigin } from '@molis-ai/molis-work-contracts/platform/loopback';
import type { SyncEvent } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { splitFields } from '@molis-ai/molis-work-plugin-sdk';
import { atomicWriteFileSync } from '@molis-ai/molis-work-storage';
import fs from 'node:fs';
import path from 'node:path';
import { parseSyncQuota, syncError, syncNamespace } from './sync-errors.js';

const POLICY_KEYS = ['spaceId', 'revision', 'selections'] as const;
const SELECTION_KEYS = ['plugin_uuid', 'collection_id', 'cascade_children'] as const;
function invalidPolicy(): never { throw syncError('invalid', 'sync.policy_invalid'); }

function extractPolicySource(raw: unknown) {
  const top = raw && typeof raw === 'object' && !Array.isArray(raw) ? splitFields(raw, POLICY_KEYS, invalidPolicy) : undefined;
  const selections = new Map<string, Record<string, unknown>>();
  if (Array.isArray(top?.fields.selections)) {
    for (const item of top.fields.selections) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const { fields: row, rest } = splitFields(item, SELECTION_KEYS, invalidPolicy);
      if (typeof row.plugin_uuid === 'string' && typeof row.collection_id === 'string') {
        selections.set(syncNamespace({ plugin_uuid: row.plugin_uuid, collection_id: row.collection_id }), rest);
      }
    }
  }
  return { rest: top?.rest ?? {}, selections };
}

/** Wire validation with unknown fields preserved verbatim for round-trip caching & save (P1-09 / Decision 105). */
export function preserveSpaceSyncPolicy(input: unknown, expectedSpaceId: string): { policy: SpaceSyncPolicy; wire: Record<string, unknown> } {
  const { fields: value, rest: topRest } = splitFields(input, POLICY_KEYS, invalidPolicy);
  if (!('spaceId' in value) || !('revision' in value) || !('selections' in value)) invalidPolicy();
  if (typeof value.spaceId !== 'string' || !value.spaceId || value.spaceId !== expectedSpaceId) {
    throw syncError('scope', 'sync.policy_space_mismatch');
  }
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || !Array.isArray(value.selections)) invalidPolicy();
  const keys = new Set<string>();
  const wireSelections: Record<string, unknown>[] = [];
  const selections = value.selections.map(item => {
    const { fields: row, rest: itemRest } = splitFields(item, SELECTION_KEYS, invalidPolicy);
    const fields = ['plugin_uuid', 'collection_id'] as const;
    for (const field of fields) if (typeof row[field] !== 'string' || !row[field].trim() || row[field] !== row[field].trim()) invalidPolicy();
    if (row.cascade_children !== undefined && row.cascade_children !== true) invalidPolicy();
    // One selection per owner and collection.
    const key = JSON.stringify(fields.map(field => row[field]));
    if (Buffer.byteLength(key, 'utf8') > SYNC_NAMESPACE_BYTES || keys.has(key)) invalidPolicy();
    keys.add(key);
    const known = Object.freeze({
      plugin_uuid: row.plugin_uuid as string,
      collection_id: row.collection_id as string,
      ...(row.cascade_children === true ? { cascade_children: true as const } : {}),
    });
    wireSelections.push({ ...itemRest, ...known });
    return known;
  });
  const policy = Object.freeze({ spaceId: value.spaceId, revision: Number(value.revision), selections: Object.freeze(selections) });
  return { policy, wire: { ...topRest, spaceId: policy.spaceId, revision: policy.revision, selections: wireSelections } };
}

/**
 * Rebuilds a `PUT /v1/policy` body from validated host-declared selections while preserving any unknown
 * top-level or per-selection fields from the previously cached server policy and the caller's input.
 * Known fields (`plugin_uuid`, `collection_id`, `cascade_children`) always come from host registrations / cached policy.
 */
export function buildSpaceSyncPolicyWire(known: SpaceSyncPolicy, rawInput: unknown, previousRaw?: unknown): Record<string, unknown> {
  const prev = extractPolicySource(previousRaw);
  const input = extractPolicySource(rawInput);
  const selections = known.selections.map(selection => {
    const ns = syncNamespace(selection);
    return {
      ...(prev.selections.get(ns) ?? {}),
      ...(input.selections.get(ns) ?? {}),
      plugin_uuid: selection.plugin_uuid,
      collection_id: selection.collection_id,
      ...(selection.cascade_children === true ? { cascade_children: true as const } : {}),
    };
  });
  return { ...prev.rest, ...input.rest, spaceId: known.spaceId, revision: known.revision, selections };
}

/** Wire validation only, not authorization or persistence. Known fields are read; any other field is ignored. */
export function parseSpaceSyncPolicy(input: unknown, expectedSpaceId: string): SpaceSyncPolicy {
  return preserveSpaceSyncPolicy(input, expectedSpaceId).policy;
}

/** Never interpret a malformed/missing head as a successful empty collection. Unknown extra fields are ignored (Postel / P1-09). */
export function parseSyncRound(value: unknown, spaceId: string, team = false, includeQuota = true) {
  const fail = (): never => { throw syncError('invalid', 'sync.round_invalid'); };
  const { fields } = splitFields(value, ['format', 'policy', 'quota', 'heads', 'readOnly', 'projectScope'], fail);
  if (!('policy' in fields) || !('quota' in fields) || !Array.isArray(fields.heads)) return fail();
  if ('format' in fields && (typeof fields.format !== 'number' || !Number.isSafeInteger(fields.format) || fields.format < 1)) return fail();
  if (team && typeof fields.readOnly !== 'boolean') return fail();
  const projectScope = fields.projectScope;
  if (team && projectScope !== undefined && (typeof projectScope !== 'string' || !/^[a-f0-9]{64}$/u.test(projectScope))) return fail();
  const { policy, wire: rawPolicy } = preserveSpaceSyncPolicy(fields.policy, spaceId);
  const quota = !includeQuota && fields.quota === null ? null : parseSyncQuota(fields.quota);
  const selected = new Set(policy.selections.map(syncNamespace)), heads = new Map<string, number>(), purgedCounts = new Map<string, number>();
  if (fields.heads.length !== selected.size) return fail();
  for (const head of fields.heads) {
    const { fields: entry } = splitFields(head, ['namespace', 'revision', 'purgedCount'], fail);
    if (typeof entry.namespace !== 'string' || !selected.has(entry.namespace) || heads.has(entry.namespace)
      || typeof entry.revision !== 'number' || !Number.isSafeInteger(entry.revision) || entry.revision < 0) return fail();
    if ('purgedCount' in entry && entry.purgedCount !== undefined) {
      if (typeof entry.purgedCount !== 'number' || !Number.isSafeInteger(entry.purgedCount) || entry.purgedCount < 0) return fail();
      if (entry.purgedCount > 0) purgedCounts.set(entry.namespace, entry.purgedCount);
    }
    heads.set(entry.namespace, entry.revision);
  }
  return { policy, rawPolicy, quota, heads, purgedCounts, ...(team && { readOnly: fields.readOnly === true }), ...(team && typeof projectScope === 'string' && { projectScope }) };
}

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

const defaultLocalOrigin = loopbackOrigin(DEFAULT_LOCAL_SERVICE_PORTS.sync);
const defaultLocalHost = new URL(defaultLocalOrigin).host;

function cloudOrigin(input: string): string {
  const url = URL.parse(input);
  if (!url) throw syncError('invalid', 'sync.endpoint_invalid');
  if (input !== url.origin || url.protocol !== 'https:' || isLoopbackHostname(url.hostname)) {
    throw syncError('invalid', 'sync.endpoint_origin_required', { local_host: defaultLocalHost });
  }
  return input;
}

/** S-125: HTTP is allowed only for the one numeric listener selected by trusted Host configuration. */
export function validateSyncEndpoint(input: string, localOrigin = defaultLocalOrigin): string {
  if (input === localOrigin && isLocalServiceOrigin(input)) return input;
  return cloudOrigin(input);
}

/** Only a trusted Host configuration selects a destination; never a browser request. */
export function resolveSyncEndpoint(config: { origin?: string; local: boolean }): string | null {
  if (!config.local) return config.origin ? cloudOrigin(config.origin) : null;
  const origin = config.origin ?? defaultLocalOrigin;
  if (!isLocalServiceOrigin(origin)) throw syncError('invalid', 'sync.endpoint_origin_required', { local_host: defaultLocalHost });
  return origin;
}

/** Device-local, account-partitioned preference. Never sent to the sync Worker. */
export function syncDevicePreference(home: string, spaceId: string) {
  const file = path.join(home, 'sync', 'device.json');
  const read = (): SyncDevicePreference => {
    if (!fs.existsSync(file)) return { automatic: null };
    if (!fs.lstatSync(file).isFile()) throw syncError('invalid', 'sync.device_settings_unreadable');
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 || !('spaceId' in value) || value.spaceId !== spaceId || !('automatic' in value) || typeof value.automatic !== 'boolean') {
      throw syncError('invalid', 'sync.device_settings_invalid');
    }
    return { automatic: value.automatic };
  };
  const write = (automatic: boolean) => {
    read();
    atomicWriteFileSync(file, JSON.stringify({ version: 1, spaceId, automatic }), { mode: 0o600 });
  };
  return { read, write };
}

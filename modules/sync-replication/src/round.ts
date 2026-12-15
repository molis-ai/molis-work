import { splitFields } from '@molis-ai/molis-work-plugin-sdk';
import { preserveSpaceSyncPolicy } from './policy.js';
import { parseSyncQuota } from './quota.js';
import { syncNamespace } from './namespace.js';
import { syncError } from './sync-errors.js';

/** Never interpret a malformed/missing head as a successful empty collection. Unknown extra fields are ignored (Postel / P1-09). */
export function parseSyncRound(value: unknown, spaceId: string, team = false) {
  const fail = (): never => { throw syncError('invalid', 'sync.round_invalid'); };
  const { fields } = splitFields(value, ['format', 'policy', 'quota', 'heads', 'readOnly'], fail);
  if (!('policy' in fields) || !('quota' in fields) || !Array.isArray(fields.heads)) return fail();
  if ('format' in fields && (typeof fields.format !== 'number' || !Number.isSafeInteger(fields.format) || fields.format < 1)) return fail();
  if (team && typeof fields.readOnly !== 'boolean') return fail();
  const { policy, wire: rawPolicy } = preserveSpaceSyncPolicy(fields.policy, spaceId);
  const quota = parseSyncQuota(fields.quota);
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
  return { policy, rawPolicy, quota, heads, purgedCounts, ...(team && { readOnly: fields.readOnly === true }) };
}

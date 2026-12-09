import { parseSpaceSyncPolicy } from './policy.js';
import { parseSyncQuota } from './quota.js';
import { syncNamespace } from './namespace.js';
import { syncError } from './sync-errors.js';

/** Never interpret a malformed/missing head as a successful empty collection. */
export function parseSyncRound(value: unknown, spaceId: string, includeQuota = true, team = false) {
  const invalid = () => syncError('invalid', 'Invalid sync round summary');
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== (team ? 5 : 4)
    || team && (!('readOnly' in value) || typeof value.readOnly !== 'boolean') || !('format' in value) || value.format !== 1
    || !('policy' in value) || !('quota' in value) || !('heads' in value) || !Array.isArray(value.heads)) throw invalid();
  const policy = parseSpaceSyncPolicy(value.policy, spaceId);
  const quota = !includeQuota && value.quota === null ? null : parseSyncQuota(value.quota);
  const selected = new Set(policy.selections.map(syncNamespace)), heads = new Map<string, number>();
  if (value.heads.length !== selected.size) throw invalid();
  for (const head of value.heads) {
    if (!head || typeof head !== 'object' || Array.isArray(head) || Object.keys(head).length !== 2
      || typeof head.namespace !== 'string' || !selected.has(head.namespace) || heads.has(head.namespace)
      || !Number.isSafeInteger(head.revision) || head.revision < 0) throw invalid();
    heads.set(head.namespace, head.revision);
  }
  return { policy, quota, heads, readOnly: team && 'readOnly' in value && value.readOnly === true };
}

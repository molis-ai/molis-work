import { ACTION_ERROR_TEXT_KEYS, ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { actionErrorKind } from '@molis-ai/molis-work-plugin-sdk';
import type { SyncMutation, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';

export interface RuntimeSyncScope { spaceId: string; projectId: string | null }
const invalid = () => new ActionError('actions.input_invalid', 'Sync content belongs to another space or project', { text_key: 'common.error.invalid' });
export function runtimeSyncKey(key: string): { projectId: string | null; key: string } {
  let value: unknown;
  try { value = JSON.parse(key); } catch { throw invalid(); }
  if (!Array.isArray(value) || value.length !== 2 || (value[0] !== null && (typeof value[0] !== 'string' || !value[0] || value[0].length > 80))
    || typeof value[1] !== 'string' || !value[1] || key.length > 500 || JSON.stringify(value) !== key) throw invalid();
  return { projectId: value[0], key: value[1] };
}
export function runtimeSyncValue(scope: RuntimeSyncScope, value: unknown): unknown {
  if (value === null) return null;
  return { sync_runtime: 1, spaceId: scope.spaceId, projectId: scope.projectId, value };
}
export function readRuntimeSyncValue(scope: RuntimeSyncScope, value: unknown): unknown {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'projectId,spaceId,sync_runtime,value'
    || !('sync_runtime' in value) || value.sync_runtime !== 1 || !('spaceId' in value) || value.spaceId !== scope.spaceId
    || !('projectId' in value) || value.projectId !== scope.projectId || !('value' in value) || value.value === null) throw invalid();
  return value.value;
}

function scopeLocation(target: string | null, projectId: string | null): string | null {
  if (!target || !projectId) return target;
  return target.startsWith('/?') ? `/projects/${encodeURIComponent(projectId)}${target}` : target;
}

/** Host-only namespacing. The owner receives its original key/value and never a request-selected project identity. */
export function scopeRuntimeReplica(source: SyncReplicaAdapter, scope: RuntimeSyncScope, committed?: () => void): SyncReplicaAdapter {
  const change = <T>(run: () => T): T => {
    const result = run();
    committed?.();
    return result;
  };
  const waitingCount = () => {
    try { return source.conflicts().filter(row => row.waiting).length; }
    catch { return undefined; }
  };
  const wrapKey = (key: string) => { const wire = JSON.stringify([scope.projectId, key]); runtimeSyncKey(wire); return wire; };
  const localKey = (key: string) => { const parsed = runtimeSyncKey(key); if (parsed.projectId !== scope.projectId) throw invalid(); return parsed.key; };
  const mutation = (value: SyncMutation) => ({ ...value, key: wrapKey(value.key), value: runtimeSyncValue(scope, value.value) });
  return {
    ...(source.conflictWindow ? { conflictWindow(query) {
      const result = source.conflictWindow!({ after: query.after, partition: scope.projectId });
      for (const row of result.conflicts) localKey(row.key);
      return result;
    } } : {}),
    ...(source.statusRevision ? { statusRevision: () => source.statusRevision!() } : {}),
    authorizeKey(key,value){if(!source.authorizeKey)throw invalid();source.authorizeKey(localKey(key),value===undefined?undefined:readRuntimeSyncValue(scope,value));},
    next(options) {
      const excludeKeys = options?.excludeKeys?.flatMap(key => { const parsed = runtimeSyncKey(key); return parsed.projectId === scope.projectId ? [parsed.key] : []; });
      try { const next = source.next({ ...options, excludeKeys }); return next ? mutation(next) : null; }
      catch(error) {
        if(error instanceof ActionError && typeof error.details?.sync_key==='string')
          throw new ActionError(error.code, "Failed to read next scoped sync mutation", { kind: error.kind,
            text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)], text_args: error.text_args,
            recovery: error.recovery, details: { ...error.details, sync_key: wrapKey(error.details.sync_key) }, cause: error });
        throw error;
      }
    },
    ...(source.maintain?{maintain:()=>source.maintain!()}:{}),
    ...(source.locate?{locate:(key:string)=>scopeLocation(source.locate!(localKey(key)),scope.projectId)}:{}),
    acknowledge: (key, id, revision) => source.acknowledge(localKey(key), id, revision),
    receive: (event, options) => change(() => source.receive({ ...event, key: localKey(event.key), value: readRuntimeSyncValue(scope, event.value) }, options)),
    cursor: () => source.cursor(), counts: () => source.counts(), conflicts: () => source.conflicts().map(row => ({ ...row, key: wrapKey(row.key) })),
    resolve: (key, choice, revision, state) => change(() => source.resolve(localKey(key), choice, revision, state)),
    ...(source.retryWaiting ? { retryWaiting() {
      const waiting = waitingCount();
      source.retryWaiting!();
      if (waiting && (waitingCount() ?? waiting) < waiting) committed?.();
    } } : {}),
    ...(source.inspectConflict ? { inspectConflict(key: string) { const value = source.inspectConflict!(localKey(key)); return value ? { ...value, key, local:runtimeSyncValue(scope,value.local),remote:runtimeSyncValue(scope,value.remote) } : null; } } : {}),
    ...(source.recoveries ? { recoveries: () => source.recoveries!().map(row => ({ ...row, key: wrapKey(row.key) })) } : {}),
    ...(source.inspectRecovery ? { inspectRecovery(id: string) { const value = source.inspectRecovery!(id); return value ? { ...value, key: wrapKey(value.key),local:runtimeSyncValue(scope,value.local),remote:runtimeSyncValue(scope,value.remote) } : null; } } : {}),
    ...(source.restoreRecovery ? { restoreRecovery: (id: string, choice: 'local' | 'remote', revision: number) => change(() => source.restoreRecovery!(id, choice, revision)) } : {}),
  };
}

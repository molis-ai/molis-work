import { defineErrorCodes, type ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_KINDS, syncWaitsForDependencies, type SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('characters', SYNC_ERROR_KINDS);
export function syncError(kind: SyncFailureReason, reason: `sync.${string}`): ActionError {
  return errors[`sync_${kind}`](reason, undefined, {reason, sync_waiting: syncWaitsForDependencies(kind)});
}

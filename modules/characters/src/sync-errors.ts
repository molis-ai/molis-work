import { defineErrorCodes, type ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('characters', {
 sync_invalid:'invalid',sync_unsupported:'invalid',sync_scope:'forbidden',sync_conflict:'conflict',
 sync_dependencies:'conflict',sync_busy:'conflict',sync_limit:'too_large',sync_unavailable:'unavailable',
});
export function syncError(kind: SyncFailureReason, reason: `sync.${string}`): ActionError {
  return errors[`sync_${kind}`](reason, {reason, sync_waiting: kind === 'dependencies'});
}

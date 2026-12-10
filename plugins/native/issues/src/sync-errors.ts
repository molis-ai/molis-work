import { defineErrorCodes, type ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('issues', {
 sync_invalid:'invalid',sync_unsupported:'invalid',sync_scope:'forbidden',sync_conflict:'conflict',
 sync_dependencies:'conflict',sync_busy:'conflict',sync_limit:'too_large',sync_unavailable:'unavailable',
});
export function syncError(reason:SyncFailureReason,key:string):ActionError {
 return errors[`sync_${reason}`](key,{sync_waiting:reason==='dependencies'},{key});
}

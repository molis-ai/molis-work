import { ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('sync_journal', {
 sync_invalid:'invalid',sync_unsupported:'invalid',sync_scope:'forbidden',sync_conflict:'conflict',
 sync_dependencies:'conflict',sync_busy:'conflict',sync_limit:'too_large',sync_unavailable:'unavailable',
});
export function syncError(reason:SyncFailureReason,code:string,details?:Readonly<Record<string,unknown>>):ActionError {
 return errors[`sync_${reason}`](code,{...details,reason:code,sync_waiting:reason==='dependencies'});
}

export { syncFailureCode } from "@molis-ai/molis-work-plugin-sdk";

export function syncActionError(code: string, reason: string): ActionError {
  return new ActionError(code, reason, { details: { reason } });
}

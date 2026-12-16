import { ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_KINDS, syncWaitsForDependencies, type SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('sync_journal', SYNC_ERROR_KINDS);
export function syncError(reason:SyncFailureReason,code:string,details?:Readonly<Record<string,unknown>>):ActionError {
 return errors[`sync_${reason}`](code,undefined, {...details,reason:code,sync_waiting:syncWaitsForDependencies(reason)});
}

export { syncFailureCode } from "@molis-ai/molis-work-plugin-sdk";

export function syncActionError(code: string, reason: string): ActionError {
  return new ActionError(code, reason, { details: { reason } });
}

import { defineErrorCodes, ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('sync_replication', {
 sync_invalid:'invalid',sync_unsupported:'invalid',sync_scope:'forbidden',sync_conflict:'conflict',
 sync_dependencies:'conflict',sync_busy:'conflict',sync_limit:'too_large',sync_unavailable:'unavailable',
});
export function syncError(reason:SyncFailureReason,message:string,details?:Readonly<Record<string,unknown>>):ActionError {
 return errors[`sync_${reason}`](message,{...details,sync_waiting:reason==='dependencies'});
}


/** The Worker applies this bound to the encoded mutation value, irrespective of the HTTP batch size. */
export const SYNC_ITEM_LIMIT_BYTES=512*1024;
export function syncItemTooLarge(sizeBytes?:number):ActionError {
 return syncError('limit','Sync item exceeds the 512 KiB limit',{sync_item_too_large:true,sizeBytes});
}
export function isSyncItemTooLarge(error:unknown):error is ActionError {
 return error instanceof ActionError&&error.code==='sync_replication.sync_limit'&&error.details?.sync_item_too_large===true;
}

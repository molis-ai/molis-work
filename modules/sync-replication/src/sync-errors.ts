import { syncFailureCode } from '@molis-ai/molis-work-sync-journal';
import { defineErrorCodes, ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('sync_replication', {
 sync_invalid:'invalid',sync_unsupported:'invalid',sync_scope:'forbidden',sync_conflict:'conflict',
 sync_dependencies:'conflict',sync_busy:'conflict',sync_limit:'too_large',sync_unavailable:'unavailable',
});
export function syncError(reason:SyncFailureReason,code:string,details?:Readonly<Record<string,unknown>>):ActionError {
 return errors[`sync_${reason}`](code,{...details,reason:code,sync_waiting:reason==='dependencies'});
}

/** A cycle may fail for several independent collections. Only presentation data travels with a status. */
export interface SyncProblem {
  code: string;
  collection?: string;
  namespace?: string;
  details?: { count?: number; collection_id?: string; reasons?: string[]; status?: number; server_code?: string };
}

export function syncProblem(error: unknown, fallback: string, collection?: string, namespace?: string): SyncProblem {
  const code = syncFailureCode(error, fallback);
  const data = error instanceof ActionError ? error.details : undefined;
  const details = {
    ...(typeof data?.collection_id === 'string' ? {collection_id:data.collection_id} : {}),
    ...(typeof data?.status === 'number' ? {status:data.status} : {}),
    ...(typeof data?.server_code === 'string' ? {server_code:data.server_code} : {}),
  };
  return {code, collection, ...(namespace ? {namespace} : {}), ...(Object.keys(details).length ? {details} : {})};
}

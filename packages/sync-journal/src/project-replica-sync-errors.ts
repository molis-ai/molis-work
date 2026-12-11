import { ACTION_ERROR_CODE, ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
const errors=defineErrorCodes('storage', {
 sync_invalid:'invalid',sync_unsupported:'invalid',sync_scope:'forbidden',sync_conflict:'conflict',
 sync_dependencies:'conflict',sync_busy:'conflict',sync_limit:'too_large',sync_unavailable:'unavailable',
});
export function syncError(reason:SyncFailureReason,code:string,details?:Readonly<Record<string,unknown>>):ActionError {
 return errors[`sync_${reason}`](code,{...details,reason:code,sync_waiting:reason==='dependencies'});
}

/** Persist only a structured refusal. Parser and third-party messages can contain the original content or local paths. */
export function syncFailureCode(error: unknown, fallback: string): string {
  if (error instanceof SyntaxError) return 'sync.content_format_invalid';
  if (error instanceof ActionError) {
    const reason = error.details?.reason;
    if (typeof reason === 'string' && ACTION_ERROR_CODE.test(reason)) return reason;
    if (ACTION_ERROR_CODE.test(error.code)) return error.code;
  }
  return fallback;
}

export function syncActionError(code: string, reason: string): ActionError {
  return new ActionError(code, reason, { details: { reason } });
}

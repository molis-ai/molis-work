import { ACTION_ERROR_CODE, ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_KINDS, syncWaitsForDependencies, type SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';

const errors = defineErrorCodes("plugin", SYNC_ERROR_KINDS);

export function syncError(kind: SyncFailureReason, reason: `${string}.${string}`, details?: Readonly<Record<string, unknown>>): ActionError {
  return errors[`sync_${kind}`](reason, {...details, reason, sync_waiting: syncWaitsForDependencies(kind)});
}

export function syncRefusalReason(error: unknown): `${string}.${string}` | undefined {
  const reason = error instanceof ActionError ? error.details?.reason : undefined;
  return typeof reason === 'string' && ACTION_ERROR_CODE.test(reason) ? reason as `${string}.${string}` : undefined;
}

/** Persist only a structured refusal. Parser and third-party messages can contain the original content or local paths. */
export function syncFailureCode(error: unknown, fallback: string): string {
  if (error instanceof SyntaxError) return 'sync.content_format_invalid';
  return syncRefusalReason(error) ?? (error instanceof ActionError && ACTION_ERROR_CODE.test(error.code) ? error.code : fallback);
}

/** Each plugin keeps its error words under its own locale prefix. The reason is also safe to keep in a journal. */
export function definePluginSyncErrors<Owner extends string>(owner: Owner) {
  const errors = defineErrorCodes(owner, SYNC_ERROR_KINDS);
  return (kind: SyncFailureReason, reason: `${Owner}.error.${string}`): ActionError =>
    errors[`sync_${kind}`](reason, {reason, sync_waiting: syncWaitsForDependencies(kind)}, {key: syncReasonTextKey(reason)});
}

export function syncReasonTextKey(reason: string): string {
  return reason.replaceAll("_", "-");
}

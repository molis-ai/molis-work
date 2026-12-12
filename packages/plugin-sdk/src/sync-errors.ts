import { ACTION_ERROR_CODE, ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';

const kinds = {
  sync_invalid: 'invalid', sync_unsupported: 'invalid', sync_scope: 'forbidden', sync_conflict: 'conflict',
  sync_dependencies: 'conflict', sync_busy: 'conflict', sync_limit: 'too_large', sync_unavailable: 'unavailable',
} as const;
const errors = defineErrorCodes("plugin", kinds);

export function syncError(kind: SyncFailureReason, reason: `${string}.${string}`, details?: Readonly<Record<string, unknown>>): ActionError {
  return errors[`sync_${kind}`](reason, {...details, reason, sync_waiting: kind === 'dependencies'});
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

/** The journal keeps the reason code. Each owner's table spells out the keys the journal reads through syncReasonTextKey. */
export function definePluginSyncErrors<Owner extends string, Reason extends `${Owner}.error.${string}`>(
  owner: Owner, words: Readonly<Record<Reason, `${Owner}.error.${string}`>>,
) {
  const errors = defineErrorCodes(owner, kinds);
  return (kind: SyncFailureReason, reason: Reason): ActionError =>
    errors[`sync_${kind}`](reason, {reason, sync_waiting: kind === "dependencies"}, {key: words[reason]});
}

export function syncReasonTextKey(reason: string): string {
  return reason.replaceAll("_", "-");
}

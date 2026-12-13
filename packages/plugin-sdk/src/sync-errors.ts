import { ACTION_ERROR_CODE, ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { STABLE_KEY } from './ui/text-keys.js';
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

type SyncWord<Code extends string> = Code extends `${infer Head}_${infer Tail}` ? `${Head}-${SyncWord<Tail>}` : Code;

/** The journal keeps the reason code. Each owner's table names the corresponding word in its pack. */
export function definePluginSyncErrors<Owner extends string, const Words extends Readonly<Record<string, string>>>(
  owner: Owner, words: Words & { readonly [Code in keyof Words]: Code extends `${Owner}.error.${string}` ? SyncWord<Code> : never },
) {
  const errors = defineErrorCodes(owner, kinds);
  return (kind: SyncFailureReason, reason: keyof Words & string): ActionError =>
    errors[`sync_${kind}`](reason, {reason, sync_waiting: kind === "dependencies"}, {key: words[reason]});
}

/** Only a full key from this plugin's dictionary can be read back from a journal code. */
export function syncReasonText(reason: string, messages: Readonly<Record<string, unknown>>) {
  return Object.keys(messages).reduce<{ text_key: string } | undefined>((found, text_key) => {
    if (found || text_key.includes("_") || text_key.replaceAll("-", "_") !== reason) return found;
    return STABLE_KEY.test(text_key) ? { text_key } : undefined;
  }, undefined);
}

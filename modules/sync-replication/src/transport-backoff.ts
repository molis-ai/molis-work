import {ActionError, defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';
import {parseRetryAfter} from '@molis-ai/molis-work-plugin-sdk';
import {syncResponseCode,syncResponseDetails} from './quota.js';
import {syncError, syncResponseKeys} from './sync-errors.js';

const errors = defineErrorCodes('sync_replication', {transport_backoff: 'unavailable'});
export const isTransportBackoff = (error: unknown): boolean =>
  error instanceof ActionError && error.code === 'sync_replication.transport_backoff';


export function syncTransportBackoff() {
  let failures = 0;
  let retryAt = 0;
  let notBefore = 0;
  let reason: keyof typeof syncResponseKeys = 'sync.unavailable';
  let responseDetails: ReturnType<typeof syncResponseDetails> | undefined;
  const failure = () => errors.transport_backoff('Sync transport backed off: ' + reason, { key: syncResponseKeys[reason] }, {...responseDetails, reason});
  const delay = (header: string | null) => {
    const now = Date.now();
    const exponential = 15_000 * 2 ** Math.min(failures++, 5);
    notBefore = Math.max(notBefore, now, parseRetryAfter(header, now) ?? now);
    retryAt = Math.max(retryAt, now + Math.min(300_000, exponential * (1 + Math.random() / 4)), notBefore);
  };
  return {
    delay: () => retryAt - Date.now(),
    assertReady() {
      if (Date.now() < notBefore) throw failure();
    },
    currentError() {
      return failure();
    },
    offline() {
      delay(null);
      reason = 'sync.offline';
      responseDetails = undefined;
      return failure();
    },
    async check(response: Response, authorize: () => void, observeCode?: (code: unknown) => void) {
      if (response.status !== 429 && response.status < 500) return;
      const header = response.headers.get('Retry-After');
      let code: unknown;
      try {
        code = (await response.json() as {error?: unknown} | null)?.error;
      } catch {
        // Gateway errors may be HTML. Keep the retry deadline and generic status message.
      }
      authorize();
      observeCode?.(code);
      // A corrupt part belongs to one item. Preserve isolation even when the server reports it as 503.
      if (response.status !== 429 && code === 'SYNC_BLOB_CORRUPT') throw syncError('invalid', syncResponseCode(code), syncResponseDetails(code,response.status));
      delay(header);
      responseDetails = syncResponseDetails(code,response.status);
      reason = response.status === 429 ? 'sync.rate_limited' : syncResponseCode(code);
      throw failure();
    },
    succeeded() {
      if (Date.now() < notBefore) return;
      failures = 0;
      retryAt = 0;
      notBefore = 0;
    },
  };
}

import assert from 'node:assert/strict';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';

/** Match the specific sync refusal even where callers also branch on a broader ActionError code. */
export function syncRefusal(reason: string) {
  return (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.details?.reason ?? error.code, reason);
    return true;
  };
}

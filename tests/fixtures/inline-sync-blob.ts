import assert from 'node:assert/strict';
import type { SyncBlobSource } from '@molis-ai/molis-work-contracts/platform/sync-transport';

/** Inline codec fixtures deliberately exercise the in-memory branch, including empty bytes. */
export function inlineSyncBytes(source: SyncBlobSource | undefined): Uint8Array {
  assert.ok(source?.bytes, 'expected an inline sync attachment');
  return source.bytes;
}

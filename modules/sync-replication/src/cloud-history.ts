import type { SyncHistoryProjection, SyncHistoryRetention } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { isPositiveSafeInteger as positive } from '@molis-ai/molis-work-contracts/platform/json';
import type { SyncBlobReference, SyncConflictInspection, SyncEvent } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { sha256Json } from '@molis-ai/molis-work-plugin-sdk';
import { setImmediate } from 'node:timers/promises';
import { blobReference, blobTransfer, decodeContent, isBlobBudgetExhausted, type BlobChannel } from './blob-transfer.js';
import { pinSyncProtection } from './database.js';
import type { SyncRegistration } from './index.js';
import { syncError } from './sync-errors.js';

interface Page<T, C> { items: T[]; more: boolean; next: C | null }
interface HistoryKey { key: string; currentRevision: number; versions: number; retainedAt: number }
interface HistoryVersion extends Partial<SyncHistoryRetention> { revision: number; createdAt: number; action: 'write' | 'restore' | 'archive'; retained: boolean; current: boolean }
interface Inspection extends Partial<SyncHistoryRetention> { event: SyncEvent & { attachments?: SyncBlobReference[] }; createdAt: number; currentRevision: number; retained: boolean }
interface Scope { registration: SyncRegistration & SyncHistoryProjection; policyRevision: number; channel: BlobChannel }
interface Ports { home: string; scope(namespace: string): Scope; run(): Promise<void> }

const keyValid = (key: unknown) => typeof key === 'string' && key.length > 0 && key.length <= 500;
const invalid = () => syncError('invalid', 'sync.history_response_invalid');

function validRetention(item: Partial<SyncHistoryRetention>, current: boolean, required: boolean) {
  if (item.pinned === undefined && item.retainedUntil === undefined) return !required;
  return typeof item.pinned === 'boolean' && (item.pinned || current
    ? item.retainedUntil === null
    : positive(item.retainedUntil) && item.retainedUntil <= 8640000000000000);
}

function historyFailure(error: unknown): never {
  if (error instanceof ActionError) {
    const code = error.details?.server_code;
    if (code === 'SYNC_CONFLICT') throw syncError('conflict', 'sync.recovery_pending_changes', error.details);
    if (code === 'SYNC_RECOVERY_MISSING' || code === 'SYNC_ITEM_EXPIRED' || code === 'SYNC_ITEM_PURGED')
      throw syncError('conflict', 'sync.history_changed', error.details);
  }
  throw error;
}

function page<T, C>(value: Page<T, C>, valid: (item: T) => boolean, cursor: (value: unknown) => boolean): Page<T, C> {
  if (!value || !Array.isArray(value.items) || value.items.length > 20 || typeof value.more !== 'boolean' || value.items.some(item => !item || !valid(item)) || value.more && (!value.items.length || !cursor(value.next))) throw invalid();
  return value;
}

function identity(key: string, source: number, current: number) {
  if (!keyValid(key) || !positive(source) || !positive(current) || source === current) throw syncError('invalid', 'sync.history_choice_invalid');
}

/** Account-scoped history is read without owner preparation, business writes or a new synchronization engine. */
export function cloudHistory(ports: Ports) {
  return {
    async keys(namespace: string, after?: string) {
      if (after !== undefined && !keyValid(after)) throw invalid();
      const { channel, registration } = ports.scope(namespace);
      const query = new URLSearchParams({ namespace, ...(after === undefined ? {} : { after }) });
      const result = await channel.json<Page<HistoryKey, string>>('/v1/history/keys?' + query);
      channel.assert();
      const parsed = page(result, item => keyValid(item.key) && positive(item.currentRevision) && positive(item.versions) && positive(item.retainedAt), keyValid);
      let previous = after ?? '';
      for (const item of parsed.items) { if (Buffer.compare(Buffer.from(item.key), Buffer.from(previous)) <= 0) throw invalid(); previous = item.key; }
      if (parsed.more && parsed.next !== previous) throw invalid();
      return { ...parsed, items: parsed.items.map(item => ({ ...item, canPreview: !!registration.historyPreview })) };
    },
    async versions(namespace: string, key: string, before?: number) {
      if (!keyValid(key) || before !== undefined && !positive(before)) throw invalid();
      const { channel, registration } = ports.scope(namespace);
      const query = new URLSearchParams({ namespace, key, ...(before === undefined ? {} : { before: String(before) }) });
      const result = await channel.json<Page<HistoryVersion, number> & { currentRevision: number }>('/v1/history?' + query);
      channel.assert();
      page(result, item => positive(item.revision) && positive(item.createdAt) && ['write', 'restore', 'archive'].includes(item.action) && typeof item.retained === 'boolean' && typeof item.current === 'boolean' && validRetention(item, item.current, !!registration.historyPreview), positive);
      if (!positive(result.currentRevision)) throw invalid();
      let previous = before ?? Number.MAX_SAFE_INTEGER;
      for (const item of result.items) { if (item.revision >= previous || item.current !== (item.revision === result.currentRevision)) throw invalid(); previous = item.revision; }
      if (result.more && result.next !== previous) throw invalid();
      return result;
    },
    async inspect(namespace: string, key: string, revision: number, inlineOnly = false) {
      if (!keyValid(key) || !positive(revision)) throw invalid();
      const { channel, registration } = ports.scope(namespace);
      const result = await channel.json<Inspection & { permanentCleanup?: boolean }>('/v1/history/version?' + new URLSearchParams({ namespace, key, revision: String(revision) })).catch(historyFailure);
      channel.assert();
      if (!result || !result.event || result.event.key !== key || result.event.revision !== revision || !positive(result.currentRevision) || !positive(result.createdAt) || typeof result.retained !== 'boolean' || typeof result.event.operationId !== 'string' || !result.event.operationId || !Number.isSafeInteger(result.event.base) || result.event.base < 0 || result.event.base >= revision || !Object.hasOwn(result.event, 'value')) throw invalid();
      if (!validRetention(result, result.currentRevision === revision, !!registration.historyPreview)) throw invalid();
      const details = { key, revision, createdAt: result.createdAt, currentRevision: result.currentRevision,
        retained: result.retained, pinned: result.pinned, retainedUntil: result.retainedUntil,
        ...(result.permanentCleanup === true ? { permanentCleanup: true } : {}) };
      // A list label must never cause an attachment download.
      if (inlineOnly && result.event.attachments?.length) return { ...details, value: undefined, preview: null };
      pinSyncProtection(ports.home, namespace, () => channel.assert(), registration.protection);
      const transfer = blobTransfer(ports.home, channel), event = await decodeContent(registration, result.event, ref => transfer.download(namespace, ref, registration.protection));
      channel.assert();
      transfer.release(namespace, result.event.attachments ?? []);
      const product = event.value === null ? null : registration.historyPreview?.(key, event.value);
      channel.assert();
      const preview = product && typeof product.title === 'string' && typeof product.content === 'string'
        ? { title: product.title, content: product.content } : null;
      return { ...details, value: event.value, preview };
    },
    async restore(namespace: string, key: string, sourceRevision: number, revision: number, operationId: string) {
      identity(key, sourceRevision, revision);
      if (typeof operationId !== 'string' || !operationId || operationId.length > 150) throw invalid();
      const { channel, policyRevision } = ports.scope(namespace);
      const receipt = await channel.json<{ accepted: boolean; revision: number }>('/v1/history/restore', { namespace, key, sourceRevision, revision, operationId, policyRevision }).catch(historyFailure);
      channel.assert();
      if (receipt.accepted !== true || !positive(receipt.revision) || receipt.revision <= revision) throw invalid();
      await ports.run();
      channel.assert();
      return receipt;
    },
    async purge(namespace: string, key: string, sourceRevision: number, revision: number, confirm: boolean) {
      identity(key, sourceRevision, revision);
      if (confirm !== true) throw syncError('invalid', 'sync.confirm_purge');
      const { channel } = ports.scope(namespace), receipt = await channel.json<{ accepted: boolean }>('/v1/history/purge', { namespace, key, sourceRevision, revision, confirm }).catch(historyFailure);
      channel.assert();
      if (receipt.accepted !== true) throw invalid();
      await ports.run();
      channel.assert();
    },
  };
}

/** Preserve the losing branch before the owner's original compare-and-swap resolves it. */
export async function retainConflict(options: { home: string; namespace: string; key: string; choice: 'local' | 'remote'; revision?: number; state?: string; policyRevision: number; registration: SyncRegistration; channel: BlobChannel }): Promise<SyncConflictInspection> {
  const { home, namespace, key, choice, registration, channel } = options;
  channel.assert();
  if (choice !== 'local' && choice !== 'remote') throw syncError('invalid', 'sync.conflict_choice_invalid');
  const inspection = registration.withReplica(replica => {
    if (replica.conflicts().find(conflict => conflict.key === key)?.waiting) throw syncError('conflict', 'sync.dependency_pending');
    if (!replica.inspectConflict) throw syncError('unsupported', 'sync.comparison_unsupported');
    return replica.inspectConflict(key);
  });
  if (!inspection) throw syncError('conflict', 'sync.conflict_changed');
  if (inspection.key !== key || !Number.isSafeInteger(inspection.revision) || inspection.revision < 1 || typeof inspection.state !== 'string' || !inspection.state) throw syncError('invalid', 'sync.comparison_invalid');
  if (options.revision !== undefined && options.revision !== inspection.revision) throw syncError('conflict', 'sync.conflict_version_changed');
  if (options.state !== undefined && options.state !== inspection.state) throw syncError('conflict', 'sync.comparison_changed');
  if (choice === 'local') {
    const receipt = await channel.json<{ accepted: boolean; revision: number }>('/v1/history/pin', { namespace, key, revision: inspection.revision, policyRevision: options.policyRevision });
    channel.assert();
    if (receipt.accepted !== true || receipt.revision !== inspection.revision) throw syncError('invalid', 'sync.history_receipt_invalid');
  } else if (!inspection.local_unsendable) {
    // An unsendable losing branch stays in this device's recovery copy only.
    pinSyncProtection(home, namespace, () => channel.assert(), registration.protection);
    const encoded = registration.content && inspection.local !== null
      ? await (registration.content.encodeAsync?.(key, inspection.local) ?? registration.content.encode(key, inspection.local))
      : { value: inspection.local, blobs: [] };
    channel.assert();
    const operationId = 'conflict-' + sha256Json([namespace, key, inspection.revision, inspection.state, choice]);
    const attachments = encoded.blobs.map(blobReference);
    channel.onProgress?.({ done: 0, total: attachments.reduce((sum, attachment) => sum + attachment.size, 0) });
    let received = 0, reported = 0;
    const report = (done: number) => { if (done <= reported) return; channel.onProgress?.({ done: done - reported, total: 0 }); reported = done; };
    const trackedChannel: BlobChannel = { ...channel, onProgress: ({ done }) => { received += done; report(received); } };
    let transfer = blobTransfer(home, trackedChannel);
    for (const source of encoded.blobs) {
      received = 0;
      reported = 0;
      try {
        await transfer.upload(namespace, operationId, source);
      } catch (error) {
        if (!isBlobBudgetExhausted(error)) throw error;
        await setImmediate();
        channel.assert();
        received = 0;
        // A full window fits any single blob. Resume only this blob using its cloud receipt.
        transfer = blobTransfer(home, trackedChannel);
        await transfer.upload(namespace, operationId, source);
      }
      report(source.size);
    }
    try {
      const receipt = await channel.json<{ accepted: boolean; revision: number }>('/v1/history/archive', { namespace, policyRevision: options.policyRevision, mutation: { operationId, key, base: inspection.revision, value: encoded.value }, attachments });
      channel.assert();
      if (receipt.accepted !== true || !Number.isSafeInteger(receipt.revision) || receipt.revision <= inspection.revision) throw syncError('invalid', 'sync.history_receipt_invalid');
    } finally { transfer.forget(namespace, operationId); }
  }
  channel.assert();
  return inspection;
}

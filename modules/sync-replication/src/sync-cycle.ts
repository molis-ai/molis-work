import type { SpaceSyncPolicy, SyncQuotaStatus } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { ActionError, platformErrorKind } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncBlobReference, SyncContentCodec, SyncEvent, SyncLocalProtection, SyncMutation, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { MAX_TIMER_MS } from '@molis-ai/molis-work-contracts/platform/timer';
import { homeTransaction } from '@molis-ai/molis-work-storage';
import { createSyncBodySerialization, syncFailureCode, type SqliteReplica } from '@molis-ai/molis-work-sync-journal';
import { blobReference, blobTransfer, decodeContent, type BlobChannel } from './blob-transfer.js';
import { pinSyncProtection, withSyncDatabase } from './database.js';
import type { SyncRegistration, SyncRestoreTier } from './index.js';
import { parseCurrentChange, parseCurrentChangeWithPurge, parseServerPurgedAt, parseSyncRound } from './protocol.js';
import { assertSyncDependencies, assertSyncRegistration, unavailableSyncSelections, withSyncMutation } from './registrations.js';
import { isSyncQuotaError, parseSyncQuota, syncError, syncNamespace, syncProblem, type SyncProblem } from './sync-errors.js';
import { isTransportBackoff, RejectedChangeBatch, TeamPolicyDenied, type syncTransport } from './transport.js';

const IDLE_INTERVALS = [15_000, 30_000, 60_000, 120_000] as const;

/** Opt-in scheduling only. Explicit runs can execute without creating an automatic timer. */
export function syncScheduler(run: () => void, inflight: () => boolean, retryDelay: () => number, revoked: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let enabled = false;
  let emptyRounds = 0;
  let wakeAt = 0;
  const clear = () => { if (timer) clearTimeout(timer); timer = null; };
  const schedule = () => {
    if (!enabled || revoked() || timer || inflight()) return;
    const retryAfter = retryDelay();
    const next = wakeAt ? Math.max(0, wakeAt - Date.now()) : IDLE_INTERVALS[emptyRounds]!;
    timer = setTimeout(() => {
      timer = null;
      if (retryDelay() > 0) schedule();
      else if (!revoked()) run();
    }, retryAfter > 0 ? Math.min(MAX_TIMER_MS, retryAfter) : next);
    timer.unref();
  };
  return {
    start() {
      if (enabled) return;
      enabled = true;
      emptyRounds = 0;
      if (retryDelay() > 0) schedule();
      else run();
    },
    stop() { enabled = false; wakeAt = 0; clear(); },
    notifyLocalChange(delayMs = 1500) {
      const nextWake = Date.now() + delayMs;
      if (!enabled || (wakeAt && wakeAt <= nextWake)) return;
      emptyRounds = 0;
      wakeAt = nextWake;
      clear();
      schedule();
    },
    running() { wakeAt = 0; clear(); },
    completed(active: boolean) { emptyRounds = active ? 0 : Math.min(emptyRounds + 1, IDLE_INTERVALS.length - 1); },
    resume: schedule,
  };
}

export interface SyncItemFailure { key: string; direction: 'upload' | 'download'; reason: string; revision: number; automatic: boolean }

/** A received copy whose attachments did not all fit in one round. The next round goes on with them, so nobody has to look at it. */
const STILL_TRANSFERRING = "(automatic=1 AND reason='sync.attachment_pending')";

/** Settings needs metadata only, grouped by the exact selected, available identities. */
export function readSyncFailures(connection: import('node:sqlite').DatabaseSync, namespaces: readonly string[]) {
  const groups = new Map<string, SyncItemFailure[]>();
  if (!namespaces.length) return groups;
  const rows = connection.prepare(`SELECT namespace,key,direction,reason,revision,automatic FROM sync_failures
    WHERE namespace IN (SELECT value FROM json_each(?)) AND NOT ${STILL_TRANSFERRING} ORDER BY namespace,key,direction`).iterate(JSON.stringify(namespaces));
  for (const row of rows) {
    const namespace = String(row.namespace);
    let items = groups.get(namespace);
    if (!items) { items = []; groups.set(namespace, items); }
    items.push({ key: String(row.key), direction: row.direction as SyncItemFailure['direction'], reason: String(row.reason), revision: Number(row.revision), automatic: row.automatic === 1 });
  }
  return groups;
}

const RETRY_DELAYS = [15_000, 60_000, 300_000, 1_800_000] as const;

export function syncItemFailures(home: string, authorize: () => void, protection?: SyncLocalProtection) {
  const serialization = createSyncBodySerialization(authorize, protection), binding = (namespace: string, key: string) => JSON.stringify([namespace, key]);
  const pin = (namespace: string) => pinSyncProtection(home, namespace, authorize, protection);
  const db = <T>(run: (connection: import('node:sqlite').DatabaseSync) => T) => { authorize(); return withSyncDatabase(home, run); };
  const advance = (connection: import('node:sqlite').DatabaseSync, namespace: string, revision: number) =>
    connection.prepare('INSERT INTO sync_stream_cursors VALUES (?,?) ON CONFLICT(namespace) DO UPDATE SET cursor=MAX(cursor,excluded.cursor)').run(namespace, revision);
  return {
    cursor: (namespace: string) => db(c => Number(c.prepare('SELECT cursor FROM sync_stream_cursors WHERE namespace=?').get(namespace)?.cursor ?? 0)),
    keys: (namespace: string) => db(c => c.prepare('SELECT DISTINCT key FROM sync_failures WHERE namespace=?').all(namespace).map(row => String(row.key))),
    summary: (namespace: string) => db(c => {
      const count = (which: string) => Number(c.prepare(`SELECT COUNT(*) AS n FROM sync_failures WHERE namespace=? AND ${which}`).get(namespace)!.n);
      const failed = `NOT ${STILL_TRANSFERRING}`, automatic = count(`${failed} AND automatic=1`);
      const reasons = c.prepare(`SELECT reason FROM sync_failures WHERE namespace=? AND ${failed} ORDER BY key,direction LIMIT 3`).all(namespace).map(row => String(row.reason));
      return { transferring: count(STILL_TRANSFERRING), failed: { count: count(failed), reasons, ...(automatic ? { automatic } : {}) } };
    }),
    deferred: (namespace: string, dependencyChanged = false): SyncEvent[] => {
      pin(namespace);
      // Bound the work per collection and round. Read in queue order, not revision order: a parked item
      // that still needs its dependency goes to the back, even when the next round is after a restart.
      return db(c => c.prepare("SELECT key,event FROM sync_failures WHERE namespace=? AND direction='download' AND automatic=1 AND (? OR next_retry_at<=?) ORDER BY rowid LIMIT 20").all(namespace, dependencyChanged ? 1 : 0, Date.now()).map(row => serialization.read(row.event, binding(namespace, String(row.key)), 'deferred_event') as SyncEvent));
    },
    /** Uploads the service or their owner refused, with the change each one covered (`revision` of an upload row). */
    refused: (namespace: string) => db(c => c.prepare("SELECT key,revision FROM sync_failures WHERE namespace=? AND direction='upload'").all(namespace)
      .map(row => ({ key: String(row.key), mark: Number(row.revision) }))),
    refuse(namespace: string, key: string, error: unknown, mark: number) { this.save(namespace, key, 'upload', error, undefined, false, mark); },
    save(namespace: string, key: string, direction: 'upload' | 'download', error: unknown, event?: SyncEvent, automatic = false, mark = 0) {
      pin(namespace);
      db(c => {
        homeTransaction(c, () => {
          const reason = protection ? 'sync.asset_unavailable' : syncFailureCode(error, 'sync.asset_invalid');
          const revision = event?.revision ?? mark;
          const delaysRetry = automatic && !(error instanceof ActionError && (error.details?.sync_resume === true || error.details?.sync_waiting === true));
          const previous = delaysRetry ? c.prepare('SELECT attempts FROM sync_failures WHERE namespace=? AND key=? AND direction=? AND revision=? AND automatic=1').get(namespace, key, direction, revision) : undefined;
          const attempts = delaysRetry ? Math.min(Number(previous?.attempts ?? 0) + 1, RETRY_DELAYS.length) : 0;
          const next = attempts ? Date.now() + RETRY_DELAYS[attempts - 1]! : 0;
          // Use the new insertion position on requeue. The key and revision, never rowid, identify the copy.
          c.prepare(`INSERT INTO sync_failures(namespace,key,direction,event,reason,revision,automatic,attempts,next_retry_at)
            VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(namespace,key,direction) DO UPDATE SET
            rowid=excluded.rowid,event=excluded.event,reason=excluded.reason,revision=excluded.revision,
            automatic=excluded.automatic,attempts=excluded.attempts,next_retry_at=excluded.next_retry_at
            WHERE excluded.revision>=sync_failures.revision`).run(namespace, key, direction,
            event ? serialization.write(event, binding(namespace, key), 'deferred_event') : null, reason, revision, automatic ? 1 : 0, attempts, next);
          if (event) advance(c, namespace, event.revision);
          authorize();
        }, 'Sync');
      });
    },
    acknowledge(namespace: string, event: SyncEvent) {
      db(c => {
        homeTransaction(c, () => {
          advance(c, namespace, event.revision);
          c.prepare("DELETE FROM sync_failures WHERE namespace=? AND key=? AND (direction='upload' OR revision<=?)").run(namespace, event.key, event.revision);
          authorize();
        }, 'Sync');
      });
    },
    event: (namespace: string, key: string) => {
      pin(namespace);
      return db(c => {
        const row = c.prepare("SELECT event FROM sync_failures WHERE namespace=? AND key=? AND direction='download'").get(namespace, key);
        return row?.event ? serialization.read(row.event, binding(namespace, key), 'deferred_event') as SyncEvent : null;
      });
    },
    clear: (namespace: string, key: string, direction: 'upload' | 'download') => db(c => c.prepare('DELETE FROM sync_failures WHERE namespace=? AND key=? AND direction=?').run(namespace, key, direction)),
  };
}

export function itemFailureKey(error: unknown): string | null {
  if (error && typeof error === 'object' && 'details' in error && error.details && typeof error.details === 'object' && 'sync_key' in error.details && typeof error.details.sync_key === 'string') return error.details.sync_key;
  return null;
}

function errorKind(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const kind = ('kind' in error ? error.kind : undefined) ?? ('code' in error && typeof error.code === 'string' ? platformErrorKind(error.code) : undefined);
  return kind === undefined ? undefined : String(kind);
}

export function isPermanentItemFailure(error: unknown): boolean {
  if (error instanceof SyntaxError) return true;
  const kind = errorKind(error);
  return kind === 'invalid' || kind === 'forbidden' || kind === 'too_large';
}

/** Only an owner's explicit availability refusal, not arbitrary transport/network failures. */
export function isTemporaryOwnerFailure(error: unknown): boolean {
  return errorKind(error) === 'unavailable';
}

/** Which change a refused upload covered. An owner that can no longer say (its project is gone) leaves the item to the person's retry. */
export function uploadMark(registration: SyncRegistration, key: string, check: () => void): number {
  try { return registration.withReplica(r => r.uploadMark?.(key) ?? 0); }
  catch { check(); return 0; }
}
/** Whether the person changed a refused item again; its refused copy is then let go. */
function changedSince(registration: SyncRegistration, key: string, mark: number, check: () => void): boolean {
  try { return registration.withReplica(r => r.renewUpload?.(key, mark) ?? false); }
  catch { check(); return false; }
}

type ChangePage = { events: SyncEvent[]; more: boolean };
type WriteReceipt = { accepted: boolean; revision: number; followup?: { after: number; page: ChangePage; quota: SyncQuotaStatus } };
type PreparedChange = Pick<SyncMutation, 'key' | 'operationId' | 'base'> & { body: string; attached: boolean };
type PurgedItem = { event: SyncEvent; serverPurgedAt: number };
type WireEvent = SyncEvent & { attachments?: SyncBlobReference[]; server_purged_at?: unknown };

const BATCH_PREFIX = '{"changes":[';
const BATCH_SUFFIX = ']}';
const MAX_BATCH_BYTES = 2 * 1024 * 1024;
const RESTORE_TIER_RANK: Record<SyncRestoreTier, number> = { catalog: 0, 'version-store': 1, 'reference-owner': 2, default: 3 };

const restoreTierOf = (registration: SyncRegistration): SyncRestoreTier =>
  registration.restoreTier ?? (typeof registration.hasReference === 'function' ? 'reference-owner' : 'default');

/** Shared receive path for regular sync events and manual download retries. */
export async function commitIncomingEvent(
  registration: SyncRegistration,
  wire: WireEvent,
  retry: boolean,
  check: () => void,
  download: (ref: SyncBlobReference) => Promise<Uint8Array>,
): Promise<SyncEvent> {
  const event = await decodeContent(registration, wire, download);
  check();
  await registration.prepare(event, { retry });
  await registration.refresh();
  check();
  await withSyncMutation(registration, { kind: 'receive', event, retry }, check, r => r.receive(event, { retry }));
  check();
  return event;
}

function inspectWire(replica: SyncReplicaAdapter & Partial<Pick<SqliteReplica, 'inspectReceive'>>, wire: SyncEvent, retry: boolean, codec?: SyncContentCodec) {
  try { return replica.inspectReceive?.(wire, { retry }); }
  catch (error) {
    // The JSON codec can wrap the owner's entire value. A replica that validates its business envelope cannot
    // inspect that wire representation. Check the key before fetching, then inspect and commit the decoded value
    // through normal receive. Returning "decode" also prevents the attachment-receipt shortcut in this case.
    if (codec && replica.authorizeKey && wire.value && typeof wire.value === 'object' && 'sync_content' in wire.value
      && wire.value.sync_content === 1 && error && typeof error === 'object' && 'code' in error && error.code === 'actions.input_invalid') {
      replica.authorizeKey(wire.key);
      return 'decode';
    }
    // After a lost POST receipt the owner compares its frozen value with the event.
    // A codec can change that representation. The decoded receive repeats the exact comparison.
    if (codec && error && typeof error === 'object' && 'code' in error
      && error.code === 'sync_journal.sync_invalid' && itemFailureKey(error) === wire.key) return undefined;
    throw error;
  }
}

async function replayDeferred(namespace: string, failures: ReturnType<typeof syncItemFailures>, receive: (event: SyncEvent) => Promise<void>, assert: () => void, dependencyChanged: boolean) {
  for (const wire of failures.deferred(namespace, dependencyChanged)) {
    assert();
    try { await receive(wire); }
    catch (error) {
      assert();
      if (isTransportBackoff(error)) throw error;
      failures.save(namespace, wire.key, 'download', error, wire, !isPermanentItemFailure(error) || isSyncQuotaError(error));
    }
  }
}

/** Group selected registrations into topological layers by declared `restoreTier` and explicit `dependencies` so independent collections sync in parallel. */
function partitionSyncLayers(registrations: readonly SyncRegistration[]): SyncRegistration[][] {
  if (registrations.length <= 1) return registrations.length ? [[...registrations]] : [];
  const byNs = new Map(registrations.map(r => [syncNamespace(r.selection), r]));
  const tierRank = new Map(registrations.map(r => [syncNamespace(r.selection), RESTORE_TIER_RANK[restoreTierOf(r)]]));
  const deps = new Map<string, Set<string>>();
  for (const r of registrations) {
    const ns = syncNamespace(r.selection), rank = tierRank.get(ns)!, set = new Set<string>();
    for (const dep of r.dependencies ?? []) { const d = syncNamespace(dep); if (d !== ns && byNs.has(d)) set.add(d); }
    for (const [otherNs, otherRank] of tierRank) if (otherNs !== ns && otherRank < rank) set.add(otherNs);
    deps.set(ns, set);
  }
  const layers: SyncRegistration[][] = [], done = new Set<string>(), remaining = new Set(byNs.keys());
  while (remaining.size) {
    const ready = [...remaining].filter(ns => [...deps.get(ns)!].every(d => done.has(d)));
    if (!ready.length) { layers.push([...remaining].map(ns => byNs.get(ns)!)); break; }
    layers.push(ready.map(ns => byNs.get(ns)!));
    for (const ns of ready) { done.add(ns); remaining.delete(ns); }
  }
  return layers;
}

async function runBounded<T>(items: readonly T[], concurrency: number, work: (item: T) => Promise<void>, onBackoff?: () => void) {
  if (items.length <= 1) { if (items[0]) await work(items[0]); return; }
  let index = 0, failure: unknown = null, failed = false;
  const worker = async () => {
    while (!failed && index < items.length) {
      const item = items[index++]!;
      try { await work(item); }
      catch (error) {
        if (!failed) { failed = true; failure = error; if (isTransportBackoff(error)) onBackoff?.(); }
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failed) throw failure;
}

export interface SyncCycleState {
  home: string;
  spaceId: string;
  team: boolean;
  transport: ReturnType<typeof syncTransport>;
  writes: number;
  pendingWrites: number;
  quota: SyncQuotaStatus | null;
  localChangePending: boolean;
  cycleAbort: AbortController | null;
  settledPurged: Map<string, { readonly count: number; readonly pendingStamp: string }>;
  deferredPurges: Map<string, Map<string, PurgedItem>>;
  assert(): void;
  refreshRegistry(): Promise<void>;
  registrations(): SyncRegistration[];
  withFollowers(policy: SpaceSyncPolicy): SpaceSyncPolicy;
  shown(policy: SpaceSyncPolicy, available: ReadonlySet<string>): SpaceSyncPolicy;
  cache(policy: SpaceSyncPolicy, wire?: Record<string, unknown>): SpaceSyncPolicy;
  storePolicy(parsed: SpaceSyncPolicy, input: unknown, previousRaw: unknown): Promise<SpaceSyncPolicy>;
  createBlobChannel(check: () => void, onProgress?: BlobChannel['onProgress']): BlobChannel;
  trackCycleTransfer(): { onProgress: NonNullable<BlobChannel['onProgress']>; finish(): void };
}

interface CycleContext {
  state: SyncCycleState;
  policy: SpaceSyncPolicy;
  readOnly: boolean;
  heads: Map<string, number>;
  projectScope?: string;
  budget: { remaining: number };
  onProgress: NonNullable<BlobChannel['onProgress']>;
  problems: SyncProblem[];
  purgedCandidates: Map<string, Map<string, PurgedItem>>;
  quotaFull: boolean;
  quotaAtWrite: number;
  pulled: boolean;
  received: boolean;
}

function recordPurged(map: Map<string, Map<string, PurgedItem>>, namespace: string, event: SyncEvent, serverPurgedAt: number) {
  let items = map.get(namespace);
  if (!items) { items = new Map(); map.set(namespace, items); }
  const prior = items.get(event.key);
  if (!prior || event.revision >= prior.event.revision) items.set(event.key, { event, serverPurgedAt });
}

async function prepareUploadBatch(
  registration: SyncRegistration, namespace: string, policyRevision: number, pushes: number,
  singleWrites: boolean, quotaFull: boolean, exclude: Set<string>, check: () => void,
  blobs: ReturnType<typeof blobTransfer>, handleUploadError: (key: string, error: unknown) => void,
) {
  let bytes = BATCH_PREFIX.length + BATCH_SUFFIX.length, exhausted = false;
  const batch: PreparedChange[] = [];
  while (pushes > 0 && batch.length < (singleWrites ? 1 : 20)) {
    let next: SyncMutation | null;
    try { next = registration.withReplica(r => r.next({ deletionsOnly: quotaFull, excludeKeys: [...exclude] })); }
    catch (error) {
      const key = itemFailureKey(error);
      if (!key) throw error;
      handleUploadError(key, error);
      pushes--;
      exclude.add(key);
      continue;
    }
    if (!next) { exhausted = true; break; }
    // Some owner adapters expose only their first unsettled mutation.
    if (exclude.has(next.key)) { exhausted = batch.length === 0 || registration.withReplica(r => r.counts().pending) <= batch.length; break; }
    const { key, base, operationId } = next;
    exclude.add(key);
    try {
      const encoded = registration.content && next.value !== null
        ? await (registration.content.encodeAsync?.(key, next.value) ?? registration.content.encode(key, next.value))
        : { value: next.value, blobs: [] };
      check();
      const attachments = encoded.blobs.map(blobReference);
      const body = JSON.stringify({ namespace, policyRevision, mutation: { ...next, value: encoded.value }, attachments });
      const size = Buffer.byteLength(body) + (batch.length ? 1 : 0);
      if (bytes + size > MAX_BATCH_BYTES) { if (batch.length) break; throw syncError('limit', 'sync.batch_too_large'); }
      await blobs.uploadAll(namespace, operationId, encoded.blobs);
      batch.push({ key, base, operationId, body, attached: attachments.length > 0 });
      bytes += size;
    } catch (error) { handleUploadError(key, error); pushes--; }
  }
  // One request is one step, however many items it carries: a collection of many small records is not held to 40 of them a round.
  return { batch, pushes: batch.length ? pushes - 1 : pushes, exhausted };
}

async function sendUploadBatch(
  ctx: CycleContext, registration: SyncRegistration, namespace: string, batch: PreparedChange[],
  returnAfter: number | undefined, check: () => void, blobs: ReturnType<typeof blobTransfer>,
  attachmentReceipts: Map<number, { key: string; operationId: string }>,
  reconcileDenied: ((key: string, operationId: string) => Promise<void>) | undefined | '' | false,
  receiveSkippedHead: (change: PreparedChange) => Promise<boolean>,
  handleUploadError: (key: string, error: unknown) => void,
): Promise<{ retrySingle: boolean; prefetched?: WriteReceipt['followup'] }> {
  const firstChange = batch[0]!;
  const grouped = batch.length > 1 || Buffer.byteLength(firstChange.body) > 530_000;
  const body = grouped ? BATCH_PREFIX + batch.map(item => item.body).join(',') + BATCH_SUFFIX : firstChange.body;
  const beforeWrite = ctx.state.writes, overlaps = ctx.state.pendingWrites > 0;
  let receipts: WriteReceipt[];
  try {
    receipts = grouped
      ? (await ctx.state.transport.postChanges<{ receipts: WriteReceipt[] }>(body, batch.length > 1, check)).receipts
      : [await ctx.state.transport.postChanges<WriteReceipt>(body, false, check, returnAfter)];
  } catch (error) {
    for (const item of batch) blobs.forget(namespace, item.operationId);
    if (error instanceof RejectedChangeBatch && batch.length > 1) return { retrySingle: true };
    if (batch.length !== 1) throw error;
    if (error instanceof TeamPolicyDenied && reconcileDenied) { await reconcileDenied(firstChange.key, firstChange.operationId); return { retrySingle: false }; }
    if (error instanceof ActionError && error.details?.server_code === 'SYNC_CONFLICT' && await receiveSkippedHead(firstChange)) return { retrySingle: false };
    handleUploadError(firstChange.key, error);
    return { retrySingle: false };
  }
  if (!Array.isArray(receipts) || receipts.length !== batch.length || batch.some((item, i) => {
    const receipt = receipts[i];
    return receipt?.accepted !== true || !Number.isSafeInteger(receipt.revision) || receipt.revision <= item.base;
  })) throw syncError('invalid', 'sync.receipt_revision_invalid');
  for (const [i, item] of batch.entries()) {
    const revision = receipts[i]!.revision;
    check();
    registration.withReplica(r => r.acknowledge(item.key, item.operationId, revision));
    blobs.forget(namespace, item.operationId);
    if (item.attached) attachmentReceipts.set(revision, { key: item.key, operationId: item.operationId });
  }
  const followup = receipts[0]?.followup;
  if (returnAfter !== undefined && followup?.after === returnAfter) {
    if (!overlaps && ctx.state.writes === beforeWrite + 1) { ctx.state.quota = parseSyncQuota(followup.quota); ctx.quotaAtWrite = ctx.state.writes; }
    return { retrySingle: false, prefetched: followup };
  }
  // Receipts settle frozen prefixes, but every remote event is still consumed in log order.
  return { retrySingle: false };
}

async function reconcileConflictedUploads(
  ctx: CycleContext, registration: SyncRegistration, namespace: string, pushes: number,
  checked: Set<string>, check: () => void, reconcileDenied: (key: string, operationId: string) => Promise<void>,
) {
  while (pushes > 0) {
    check();
    const mutation = registration.nextConflictedUpload!([...checked]);
    if (!mutation) break;
    checked.add(mutation.key);
    pushes--;
    try {
      const result = await ctx.state.transport.checkChangePolicy({ namespace, policyRevision: ctx.policy.revision, mutation, attachments: [] }, check);
      if (result.allowed !== true) throw syncError('invalid', 'sync.response_invalid');
    } catch (error) {
      check();
      if (isTransportBackoff(error)) throw error;
      if (error instanceof TeamPolicyDenied) await reconcileDenied(mutation.key, mutation.operationId);
      else if (!(error instanceof ActionError && error.details?.status === 409 && error.details?.server_code === 'SYNC_CONFLICT')) {
        ctx.problems.push(syncProblem(error, 'sync.asset_unavailable', registration.title, namespace));
      }
    }
  }
}

async function syncCollection(ctx: CycleContext, registration: SyncRegistration) {
  const { state, problems } = ctx, namespace = syncNamespace(registration.selection);
  const check = () => assertSyncRegistration(registration, () => state.assert());
  const blobs = blobTransfer(state.home, state.createBlobChannel(check, ctx.onProgress), ctx.budget);
  const itemFailures = syncItemFailures(state.home, check, registration.protection);
  try {
    assertSyncDependencies(registration, state.registrations(), ctx.policy);
    pinSyncProtection(state.home, namespace, check, registration.protection);
    await registration.refresh();
    check();
    const transientKeys = new Set<string>(), attachmentReceipts = new Map<number, { key: string; operationId: string }>();
    await withSyncMutation(registration, { kind: 'retry-waiting' }, check, r => r.retryWaiting?.());
    const incoming = async (wire: WireEvent, retry = false) => {
      check();
      const serverPurgedAt = parseServerPurgedAt(wire);
      const pureEvent: SyncEvent = { operationId: wire.operationId, key: wire.key, base: wire.base, revision: wire.revision, value: wire.value };
      const receipt = attachmentReceipts.get(wire.revision);
      const consume = (replica: SyncReplicaAdapter, commit: boolean) => {
        const disposition = inspectWire(replica, pureEvent, retry, registration.content);
        if (disposition === 'ignore' || disposition === 'cursor') { if (commit) replica.receive(pureEvent, { retry }); return true; }
        return disposition === undefined && !!receipt && receipt.operationId === wire.operationId && receipt.key === wire.key;
      };
      let consumed = registration.withReplica(r => consume(r, !registration.withMutation));
      if (consumed && registration.withMutation) consumed = await withSyncMutation(registration, { kind: 'receive', event: pureEvent, retry }, check, r => consume(r, true));
      if (consumed) {
        check();
        if (serverPurgedAt !== undefined && registration.finalizePurged) recordPurged(ctx.purgedCandidates, namespace, pureEvent, serverPurgedAt);
        itemFailures.acknowledge(namespace, pureEvent);
        attachmentReceipts.delete(wire.revision);
        if (retry) blobs.release(namespace, wire.attachments ?? []);
        return;
      }
      const event = await commitIncomingEvent(registration, wire, retry, check, ref => blobs.download(namespace, ref, registration.protection));
      if (serverPurgedAt !== undefined && registration.finalizePurged) recordPurged(ctx.purgedCandidates, namespace, event, serverPurgedAt);
      itemFailures.acknowledge(namespace, event);
      blobs.forget(namespace, event.operationId);
      blobs.release(namespace, wire.attachments ?? []);
      ctx.received = true;
    };
    await replayDeferred(namespace, itemFailures, wire => incoming(wire, true), check, ctx.received);
    const preparation = ctx.readOnly ? [] : await registration.prepareUploads?.() ?? [];
    check();
    for (const failed of preparation) { transientKeys.add(failed.key); problems.push(syncProblem(failed.error, 'sync.export_unavailable', registration.title, namespace)); }
    // A refused item the person has changed since goes out again by itself, as it is now; one not changed waits for them.
    if (!ctx.readOnly) for (const { key, mark } of itemFailures.refused(namespace)) if (changedSince(registration, key, mark, check)) itemFailures.clear(namespace, key, 'upload');
    let drained = false, awaited = false, prefetched: WriteReceipt['followup'];
    let pulls = 40, pushes = ctx.readOnly ? 0 : 40, first = true, more = false, singleWrites = false;
    const { reconcileRejectedUpload, nextConflictedUpload } = registration;
    const reconcileDenied = state.team && !registration.content && reconcileRejectedUpload && (async (key: string, operationId: string) => {
      try {
        const response = await state.transport.request(`/v1/changes?${new URLSearchParams({ namespace, key })}`, undefined, 'GET', check);
        if (await reconcileRejectedUpload(key, operationId, parseCurrentChange(response, state.spaceId, namespace, key), check)) ctx.received = true;
        check();
      } catch (error) {
        check();
        if (isTransportBackoff(error)) throw error;
        transientKeys.add(key);
        problems.push(syncProblem(error, 'sync.asset_unavailable', registration.title, namespace));
      }
    });
    // A grant can expose a key older than this device's cursor. Scan again after a scope
    // change. Per-key heads still suppress echoes and protect uncommitted local changes.
    const scope = ctx.projectScope;
    let scoped = scope ? withSyncDatabase(state.home, db => Number(db.prepare(
      'SELECT cursor FROM sync_project_cursors WHERE namespace=? AND scope=?').get(namespace, scope)?.cursor ?? 0)) : undefined;
    const streamCursor = () => scoped ?? Math.max(registration.withReplica(r => r.cursor()), itemFailures.cursor(namespace));
    /** One received copy: applied or held as a conflict by its owner, or parked here with its reason. False while it waits for another copy. */
    const take = async (wire: WireEvent, retry = false) => {
      try { await incoming(wire, retry); return true; }
      catch (error) {
        check();
        if (isTransportBackoff(error)) throw error;
        itemFailures.save(namespace, wire.key, 'download', error, wire, !isPermanentItemFailure(error) || isSyncQuotaError(error));
        return syncFailureCode(error, '') !== 'sync.dependency_pending';
      }
    };
    /**
     * A restored Home goes back to older revisions while this device's stream cursor stays (HOME-DATA §7), so no pull brings the newer
     * copy the server refuses this upload for. Read that one copy: the owner then holds both sides for the person to choose. A copy the
     * cursor has not reached yet is left to the next pull, which must see every event before it.
     */
    const receiveSkippedHead = async (change: PreparedChange) => {
      check();
      const response = await state.transport.request<{ event: WireEvent }>(`/v1/changes?${new URLSearchParams({ namespace, key: change.key })}`, undefined, 'GET', check);
      const current = parseCurrentChangeWithPurge(response, state.spaceId, namespace, change.key);
      check();
      if (!current || current.event.revision <= change.base || current.event.revision > streamCursor()) return false;
      await take(response.event, true);
      return true;
    };
    const handleUploadError = (key: string, error: unknown) => {
      check();
      if (isTransportBackoff(error)) throw error;
      if (isSyncQuotaError(error)) { ctx.quotaFull = true; return; }
      if (isPermanentItemFailure(error)) { itemFailures.refuse(namespace, key, error, uploadMark(registration, key, check)); return; }
      if (itemFailureKey(error) !== key && !isTemporaryOwnerFailure(error)) throw error;
      transientKeys.add(key);
      problems.push(syncProblem(error, 'sync.asset_unavailable', registration.title, namespace));
    };
    while (pulls > 0 || pushes > 0) {
      const after = streamCursor();
      if (first && ctx.heads.get(namespace)! < after) throw syncError('conflict', 'sync.remote_rollback');
      const pull = pulls > 0 && (!first || ctx.heads.get(namespace)! > after);
      first = false;
      let result: ChangePage = { events: [], more };
      if (pull) result = prefetched?.after === after ? prefetched.page : await state.transport.request<ChangePage>(`/v1/changes?namespace=${encodeURIComponent(namespace)}&after=${after}`, undefined, 'GET', check);
      prefetched = undefined;
      if (pull) pulls--;
      more = result.more;
      if (typeof result.more !== 'boolean' || !Array.isArray(result.events) || result.events.length > 20) throw new ActionError('sync.invalid_batch', 'Invalid sync change batch', { kind: 'internal', text_key: 'common.error.internal' });
      ctx.pulled ||= result.events.length > 0;
      let previous = after;
      for (const wire of result.events as WireEvent[]) {
        if (!Number.isSafeInteger(wire.revision) || wire.revision <= previous || typeof wire.key !== 'string' || !wire.key || wire.key.length > 500) throw new ActionError('sync.invalid_cursor', 'Invalid key or revision in sync change batch', { kind: 'internal', text_key: 'common.error.internal' });
        if (!await take(wire, !!scope)) awaited = true;
        previous = wire.revision;
      }
      if (scope && previous > after) {
        check();
        withSyncDatabase(state.home, db => db.prepare(
          'INSERT INTO sync_project_cursors(namespace,scope,cursor) VALUES(?,?,?) ON CONFLICT(namespace) DO UPDATE SET scope=excluded.scope,cursor=excluded.cursor'
        ).run(namespace, scope, previous));
        scoped = previous;
      }
      if (awaited && !more) { awaited = false; await replayDeferred(namespace, itemFailures, wire => incoming(wire, true), check, true); }
      if (pull && more && !result.events.length) throw new ActionError('sync.empty_page', 'Sync service returned an empty nonfinal page', { kind: 'internal', text_key: 'common.error.internal' });
      if (pushes === 0) { if (!more || pulls === 0) { drained = ctx.readOnly && !more; break; } continue; }
      await registration.refresh();
      check();
      await withSyncMutation(registration, { kind: 'retry-waiting' }, check, r => r.retryWaiting?.());
      const prepared = await prepareUploadBatch(registration, namespace, ctx.policy.revision, pushes, singleWrites, ctx.quotaFull, new Set([...itemFailures.keys(namespace), ...transientKeys]), check, blobs, handleUploadError);
      pushes = prepared.pushes;
      if (!prepared.batch.length) { if (!prepared.exhausted && pushes > 0) continue; if (more && pulls > 0) continue; drained = prepared.exhausted && !more; break; }
      const grouped = prepared.batch.length > 1 || Buffer.byteLength(prepared.batch[0]!.body) > 530_000;
      const returnAfter = !grouped && pulls > 0 && (prepared.exhausted || pushes === 0) ? previous : undefined;
      const sent = await sendUploadBatch(ctx, registration, namespace, prepared.batch, returnAfter, check, blobs, attachmentReceipts, reconcileDenied, receiveSkippedHead, handleUploadError);
      if (sent.retrySingle) { singleWrites = true; pushes++; continue; }
      prefetched = sent.prefetched;
    }
    if (reconcileDenied && nextConflictedUpload) await reconcileConflictedUploads(ctx, registration, namespace, pushes, new Set([...transientKeys, ...itemFailures.keys(namespace)]), check, reconcileDenied);
    check();
    registration.withReplica(r => r.maintain?.());
    check();
    if (!drained) problems.push({ collection: registration.title, namespace, code: 'sync.round_incomplete' });
    if (ctx.quotaFull && !ctx.readOnly && registration.withReplica(r => r.counts().pending) > 0) problems.push({ collection: registration.title, namespace, code: 'sync.quota_full' });
    const { transferring, failed } = itemFailures.summary(namespace);
    if (transferring && !problems.some(problem => problem.namespace === namespace && problem.code === 'sync.attachment_pending')) problems.push({ collection: registration.title, namespace, code: 'sync.attachment_pending' });
    if (failed.count) problems.push({ collection: registration.title, namespace, code: 'sync.items_need_attention', details: failed });
  } catch (error) {
    state.assert(); // Revocation aborts the whole cycle; an owner format error does not block unrelated collections.
    if (isTransportBackoff(error)) throw error;
    problems.push(syncProblem(error, 'sync.unavailable', registration.title, namespace));
  }
}

async function finalizePurgedCollection(
  state: SyncCycleState, registration: SyncRegistration, serverPurgedCount: number,
  pulledPurges: Map<string, PurgedItem> | undefined, problems: SyncProblem[],
): Promise<boolean> {
  const namespace = syncNamespace(registration.selection);
  const check = () => assertSyncRegistration(registration, () => state.assert());
  let finalizedAny = false;
  try {
    check();
    const candidates = new Map<string, PurgedItem>();
    const deferred = state.deferredPurges.get(namespace);
    if (deferred) for (const [key, item] of deferred) candidates.set(key, item);
    if (pulledPurges) for (const [key, item] of pulledPurges) {
      const existing = candidates.get(key);
      if (!existing || item.event.revision >= existing.event.revision) candidates.set(key, item);
    }
    let lookupFailed = false, pendingStamp = '[]';
    if (serverPurgedCount > 0 && registration.pendingPurgeKeys) {
      const keys = [...await registration.pendingPurgeKeys()].sort((a, b) => a.localeCompare(b));
      check();
      pendingStamp = JSON.stringify(keys);
      const settled = state.settledPurged.get(namespace);
      if (!settled || settled.count !== serverPurgedCount || settled.pendingStamp !== pendingStamp) {
        for (const key of keys) {
          if (candidates.has(key)) continue;
          check();
          try {
            const response = await state.transport.request(`/v1/changes?${new URLSearchParams({ namespace, key })}`, undefined, 'GET', check);
            const current = parseCurrentChangeWithPurge(response, state.spaceId, namespace, key);
            check();
            if (current && current.event.value === null && current.serverPurgedAt !== undefined) candidates.set(key, { event: current.event, serverPurgedAt: current.serverPurgedAt });
          } catch (error) {
            check();
            if (isTransportBackoff(error)) throw error;
            lookupFailed = true;
            problems.push(syncProblem(error, 'sync.asset_unavailable', registration.title, namespace));
          }
        }
      }
    }
    let finalizedFailed = false;
    const nextDeferred = new Map<string, PurgedItem>();
    for (const key of [...candidates.keys()].sort((a, b) => a.localeCompare(b))) {
      const item = candidates.get(key)!;
      check();
      try { if (await registration.finalizePurged!(item.event, item.serverPurgedAt, check)) finalizedAny = true; check(); }
      catch (error) {
        check();
        if (isTransportBackoff(error)) throw error;
        finalizedFailed = true;
        if (!isPermanentItemFailure(error)) nextDeferred.set(key, item);
        problems.push(syncProblem(error, 'sync.asset_unavailable', registration.title, namespace));
      }
    }
    if (nextDeferred.size) state.deferredPurges.set(namespace, nextDeferred);
    else state.deferredPurges.delete(namespace);
    if (!lookupFailed && !finalizedFailed && serverPurgedCount > 0) state.settledPurged.set(namespace, { count: serverPurgedCount, pendingStamp });
  } catch (error) {
    state.assert();
    if (isTransportBackoff(error)) throw error;
    problems.push(syncProblem(error, 'sync.unavailable', registration.title, namespace));
  }
  return finalizedAny;
}

export async function runSyncCycle(state: SyncCycleState, refreshQuota = true): Promise<{ errors: SyncProblem[]; active: boolean }> {
  await state.refreshRegistry();
  const startedWrites = state.writes;
  const includeQuota = refreshQuota || state.team || state.quota === null || state.localChangePending || state.registrations().some(registration => {
    try { return registration.withReplica(replica => replica.counts().pending) > 0; }
    catch { return true; }
  });
  const round = async () => parseSyncRound(await state.transport.request(includeQuota ? '/v1/round' : '/v1/round?quota=0'), state.spaceId, state.team, includeQuota);
  let summary = await round(), policy = state.cache(summary.policy, summary.rawPolicy);
  // A plugin added since the choice was saved: its follower is written first, then this round covers it.
  const followed = state.team || summary.readOnly ? policy : state.withFollowers(policy);
  if (followed !== policy) {
    await state.storePolicy(followed, followed, summary.rawPolicy);
    summary = await round();
    policy = state.cache(summary.policy, summary.rawPolicy);
  }
  if (summary.quota) state.quota = summary.quota;
  const received = state.localChangePending;
  state.localChangePending = false;
  const registrations = state.registrations();
  const { onProgress, finish } = state.trackCycleTransfer();
  const ctx: CycleContext = {
    state, policy, ...(summary.projectScope && { projectScope: summary.projectScope }), readOnly: summary.readOnly === true, heads: summary.heads, budget: { remaining: 32 }, onProgress,
    problems: unavailableSyncSelections(registrations, state.shown(policy, new Set(registrations.map(r => syncNamespace(r.selection))))),
    purgedCandidates: new Map(), quotaFull: summary.quota !== null && summary.quota.usedBytes >= summary.quota.limitBytes,
    quotaAtWrite: startedWrites, pulled: false, received,
  };
  const selectedRegistrations = registrations.filter(r => summary.heads.has(syncNamespace(r.selection)));
  const cycleAbort = new AbortController();
  state.cycleAbort = cycleAbort;
  try {
    for (const layer of partitionSyncLayers(selectedRegistrations)) {
      await runBounded(layer, 3, registration => syncCollection(ctx, registration), () => cycleAbort.abort());
    }
    for (const registration of selectedRegistrations) {
      if (!registration.finalizePurged) continue;
      const namespace = syncNamespace(registration.selection);
      if (await finalizePurgedCollection(state, registration, summary.purgedCounts.get(namespace) ?? 0, ctx.purgedCandidates.get(namespace), ctx.problems)) ctx.pulled = true;
    }
  } finally {
    if (state.cycleAbort === cycleAbort) state.cycleAbort = null;
    finish();
  }
  if (state.writes !== ctx.quotaAtWrite) state.quota = parseSyncQuota(await state.transport.request('/v1/quota'));
  return { errors: ctx.problems, active: ctx.pulled || state.writes !== startedWrites };
}

import type { SpaceSyncPolicy } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import type { TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import type { SyncBlobReference, SyncContentCodec, SyncEvent, SyncLocalProtection, SyncMutation, SyncRecoveryInspection, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { DatabaseSync } from 'node:sqlite';
import { blobTransfer, type BlobChannel } from './blob-transfer.js';
import { cloudHistory, retainConflict } from './cloud-history.js';
import { pinSyncProtection, withSyncCycleDatabase, withSyncDatabase } from './database.js';
import { readOwnerConflictPage } from './partitioned-replica.js';
import { conflictPage, syncProgress, type ConflictCursor } from './progress.js';
import { buildSpaceSyncPolicyWire, parseServerPurgedAt, parseSpaceSyncPolicy, preserveSpaceSyncPolicy, syncDevicePreference, validateSyncEndpoint } from './protocol.js';
import { assertSyncDependencies, assertSyncRegistration, syncRegistrations, withSyncMutation, type SyncMutationScope } from './registrations.js';
import { commitIncomingEvent, readSyncFailures, runSyncCycle, syncItemFailures, syncScheduler, type SyncCycleState } from './sync-cycle.js';
import { syncError, syncNamespace, syncProblem, type SyncProblem } from './sync-errors.js';
import { syncTransport, syncTransportBackoff } from './transport.js';

export { blobReference } from './blob-transfer.js';
export { forgetPluginSyncProgress, hasProtectedSyncPayloads, SYNC_HOME_TABLES } from './database.js';
export { partitionedReplica } from './partitioned-replica.js';
export { parseSpaceSyncPolicy, parseSyncRound, resolveSyncEndpoint } from './protocol.js';
export { syncNamespace } from './sync-errors.js';

/** Problems of a round that nothing but the person changes. */
const WAITS_FOR_PERSON: ReadonlySet<string> = new Set(['sync.items_need_attention', 'sync.quota_full']);

export type SyncSelection = SpaceSyncPolicy['selections'][number];
export type SyncRestoreTier = 'catalog' | 'version-store' | 'reference-owner' | 'default';

export interface SyncRegistration {
  selection: SyncSelection;
  title: string;
  /** Host-declared collection group used by settings UI without prefix guessing. */
  group?: 'platform' | 'plugin';
  /** Declarative restore ordering tier (`catalog` -> `version-store` -> `reference-owner` -> `default`). Defaults to `reference-owner` when `hasReference` is provided, else `default`. */
  restoreTier?: SyncRestoreTier;
  /** Passive current owner reference check; separate from cloud selection. */
  hasReference?(projectId: string, assetId: string, version?: number): boolean;
  /** Synchronous lifecycle projection only; false is unavailable, never a successful empty replica. */
  available?(): boolean;
  /** Trusted exact identities from the same declaration; never inferred from network payloads. */
  dependencies?: readonly SyncSelection[];
  content?: SyncContentCodec;
  /** Owner-declared local navigation, never inferred from remote content. */
  locate?(key: string): string | null;
  /** Trusted local-only protection, fixed by the owner's current baseline and composition. */
  protection?: SyncLocalProtection;
  refresh(): Promise<void>;
  /** Trusted derived exports prepared before freezing upload values. Failed keys remain queued independently. */
  prepareUploads?(): Promise<readonly { key: string; error: unknown }[]>;
  withReplica<T>(run: (replica: SyncReplicaAdapter) => T): T;
  prepare(event: SyncEvent, options?: { retry?: boolean }): Promise<void>;
  /** Hold owner lifecycle admission across asynchronous waits; invoke commit exactly once under that reservation. */
  withMutation?<T>(scope: SyncMutationScope, commit: () => T): Promise<T>;
  /** Trusted opt-in for inline team collections whose local owner can reconcile a refused upload. */
  reconcileRejectedUpload?(key: string, operationId: string, current: SyncEvent | null, check: () => void): Promise<boolean>;
  /** Conflict-held operations are eligible only for cloud policy inspection, never for ordinary uploads. */
  nextConflictedUpload?(excludeKeys: readonly string[]): SyncMutation | null;
  /**
   * Optional owner hook for a tombstone event carrying a verified server-side purge timestamp (`server_purged_at`).
   * Invoked after collection layers settle (or when checking previously-recycled keys against server heads).
   * Returns true if a local finalization committed (as opposed to an idempotent replay or no-op skip).
   */
  finalizePurged?(event: SyncEvent, serverPurgedAt: number, check: () => void): Promise<boolean>;
  /**
   * Locally retained (recycled) keys waiting for verified server purge proof. Consulted only when `/v1/round`
   * reports purged tombstones in this namespace, keeping settled idle rounds at one request.
   */
  pendingPurgeKeys?(): Promise<readonly string[]>;
}

export interface SyncAuthority {
  signal: AbortSignal;
  assertCurrent(): void;
  /** On a 401, rotate only if the rejected credential is still current. */
  accessToken(rejectedToken?: string): Promise<string>;
  /** Provided by the trusted Host only for its authenticated team replica. */
  team?: {
    id: string;
    readOnly?(): void;
    projectEpoch?(): string;
    revoke(reason: TeamRevocationCode): void | Promise<void>;
  };
}

interface TransferEntry { kind: 'cycle' | 'conflict'; done: number; total: number }

const readRawPolicyRow = (db: DatabaseSync): unknown => {
  const json = db.prepare('SELECT json FROM sync_policy WHERE id=1').get()?.json;
  return json ? JSON.parse(String(json)) : undefined;
};
const parsePolicyRow = (db: DatabaseSync, spaceId: string): SpaceSyncPolicy => {
  const raw = readRawPolicyRow(db);
  return raw !== undefined ? parseSpaceSyncPolicy(raw, spaceId) : { spaceId, revision: 0, selections: [] };
};
/** A kept version by its id. One no longer here (an original is cleared 30 days after its deletion) says so. */
function keptRecovery(replica: SyncReplicaAdapter, id: string): SyncRecoveryInspection {
  const view = replica.inspectRecovery?.(id);
  if (!view) throw syncError('invalid', 'sync.recovery_choice_invalid');
  return view;
}
const locateKey = (registration: SyncRegistration, key: string) =>
  registration.locate?.(key) ?? registration.withReplica(r => r.locate?.(key) ?? null);

/**
 * Collections the person never chooses one by one: each follows another choice (`follows`). Where that choice is on, every one this
 * device has is on too, a plugin added later included; where it is off none is. The server sends only what the stored policy selects,
 * so they are written into it, and one only another device has is kept.
 */
function applyFollowers(policy: SpaceSyncPolicy, registrations: readonly SyncRegistration[], follows?: (selection: SyncSelection) => SyncSelection | null): SpaceSyncPolicy {
  if (!follows) return policy;
  const chosen = new Set(policy.selections.filter(s => !follows(s)).map(syncNamespace));
  const on = (s: SyncSelection) => { const target = follows(s); return !target || chosen.has(syncNamespace(target)); };
  const kept = policy.selections.filter(on), have = new Set(kept.map(syncNamespace));
  const added = registrations.map(r => r.selection).filter(s => follows(s) && on(s) && !have.has(syncNamespace(s)));
  return added.length || kept.length !== policy.selections.length ? { ...policy, selections: [...kept, ...added] } : policy;
}

/** What the person is told about: a follower this device has no plugin for is not something missing here. */
const shownPolicy = (policy: SpaceSyncPolicy, available: ReadonlySet<string>, follows?: (selection: SyncSelection) => SyncSelection | null): SpaceSyncPolicy =>
  ({ ...policy, selections: policy.selections.filter(s => available.has(syncNamespace(s)) || !follows?.(s)) });

function createTransferTracker(transfers: Set<TransferEntry>, onTransfer?: () => void) {
  const tell = () => { try { onTransfer?.(); } catch { /* telling never fails a transfer */ } };
  return {
    track(kind: 'cycle' | 'conflict') {
      const progress: TransferEntry = { kind, done: 0, total: 0 };
      transfers.add(progress);
      tell();
      const onProgress: NonNullable<BlobChannel['onProgress']> = delta => {
        progress.total += delta.total;
        progress.done = Math.min(progress.total, progress.done + delta.done);
        tell();
      };
      return { onProgress, finish: () => { if (transfers.delete(progress)) tell(); } };
    },
    bytes() {
      const total = { done: 0, total: 0 };
      const conflicts = [...transfers].filter(progress => progress.kind === 'conflict');
      for (const progress of conflicts.length ? conflicts : transfers) { total.done += progress.done; total.total += progress.total; }
      return total.total > 0 ? total : null;
    },
  };
}

function createOpLock() {
  let chain: Promise<void> = Promise.resolve();
  return async <T>(work: () => Promise<T>): Promise<T> => {
    const prev = chain;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    chain = prev.then(() => gate, () => gate);
    await prev;
    try { return await work(); } finally { release(); }
  };
}

function createBlobChannelFor(transport: ReturnType<typeof syncTransport>, check: () => void, onProgress?: BlobChannel['onProgress']): BlobChannel {
  return {
    assert: check,
    ...(onProgress ? { onProgress } : {}),
    json: <T>(route: string, body?: unknown, signal?: AbortSignal) => transport.request<T>(route, body, body === undefined ? 'GET' : 'POST', check, undefined, signal),
    binary: (route, body, signal) => transport.binary(route, body === undefined ? undefined : Buffer.from(body.buffer, body.byteOffset, body.byteLength), check, signal),
  };
}

export class PersonalSync {
  private running: Promise<void> | null = null;
  private hintLifetime?: AbortSignal;
  private exclusive = createOpLock();
  private controller = new AbortController();
  private error: SyncProblem[] | null = null;
  private lastSuccess: string | null = null;
  private lastProgress: ReturnType<typeof syncProgress> | null = null;
  private indicatorDirty = false;
  private transfers = new Set<TransferEntry>();
  private transferTracker: ReturnType<typeof createTransferTracker>;
  private closed = false;
  private changingDevice = false;
  private backoff = syncTransportBackoff();
  private cycle: SyncCycleState;
  private transport: ReturnType<typeof syncTransport>;
  private scheduler: ReturnType<typeof syncScheduler>;
  private device: ReturnType<typeof syncDevicePreference>;
  private registry: ReturnType<typeof syncRegistrations>;
  readonly history: ReturnType<typeof cloudHistory>;

  /** `onTransfer`: bytes of a cycle or a conflict moved, or a transfer began or ended; the indicator's status changed with them. */
  constructor(private options: {
    home: string; spaceId: string; endpoint: string; localOrigin?: string; authority: SyncAuthority;
    registrations: SyncRegistration[]; discover?: () => Promise<readonly SyncRegistration[]>;
    follows?: (selection: SyncSelection) => SyncSelection | null; fetch?: typeof fetch;
    /** Team-only saved work is committed under the same device opt-in and cancellation fence. */
    syncWorkbench?(signal: AbortSignal): Promise<void>;
    onTransfer?: () => void; subscribeChanges?(signal: AbortSignal, wake: () => void): void;
  }) {
    validateSyncEndpoint(options.endpoint, options.localOrigin);
    withSyncDatabase(options.home, () => {});
    this.transferTracker = createTransferTracker(this.transfers, options.onTransfer);
    this.device = syncDevicePreference(options.home, options.spaceId);
    this.device.read();
    const assert = () => this.assert();
    this.registry = syncRegistrations(options.registrations, options.discover, assert);
    this.transport = syncTransport({
      endpoint: () => this.options.endpoint, fetch: () => this.options.fetch ?? fetch,
      abort: () => this.controller.signal, cycleAbort: () => this.cycle.cycleAbort?.signal,
      onBackoff: () => { this.cycle.cycleAbort?.abort(); }, authority: () => this.options.authority,
      assert, backoff: this.backoff,
      onWrite: () => { this.cycle.writes++; this.cycle.pendingWrites++; return () => { this.cycle.pendingWrites--; }; },
    });
    this.scheduler = syncScheduler(() => void this.run(false), () => !!this.running, () => this.backoff.delay(), () => this.options.authority.signal.aborted);
    const cache = (policy: SpaceSyncPolicy, wire?: Record<string, unknown>) => {
      assert();
      const saved = withSyncDatabase(options.home, db => db.prepare('INSERT INTO sync_policy VALUES (1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json WHERE json<>excluded.json').run(JSON.stringify(wire ?? policy)));
      if (saved.changes) { this.lastSuccess = null; this.indicatorDirty = true; }
      return policy;
    };
    const storePolicy = async (parsed: SpaceSyncPolicy, input: unknown, previousRaw: unknown) => {
      const saved = preserveSpaceSyncPolicy(await this.transport.request('/v1/policy', buildSpaceSyncPolicyWire(parsed, input, previousRaw), 'PUT'), options.spaceId);
      return cache(saved.policy, saved.wire);
    };
    this.cycle = {
      home: options.home, spaceId: options.spaceId, team: options.authority.team !== undefined,
      transport: this.transport, writes: 0, pendingWrites: 0, quota: null, localChangePending: false,
      cycleAbort: null, settledPurged: new Map(), deferredPurges: new Map(),
      assert, refreshRegistry: () => this.registry.refresh(), registrations: () => this.registry.current(),
      withFollowers: p => applyFollowers(p, this.registry.current(), options.follows),
      shown: (p, available) => shownPolicy(p, available, options.follows), cache, storePolicy,
      createBlobChannel: (check, onProgress) => createBlobChannelFor(this.transport, check, onProgress),
      trackCycleTransfer: () => this.transferTracker.track('cycle'),
    };
    this.history = cloudHistory({
      home: options.home, run: () => this.run(),
      scope: namespace => {
        const { registration, policyRevision, check } = this.pinSelection(namespace);
        return { registration, policyRevision, channel: createBlobChannelFor(this.transport, check) };
      },
    });
  }

  private assert() { this.options.authority.assertCurrent(); if (this.closed || this.controller.signal.aborted) throw syncError('scope', 'sync.stopped'); }
  private selected(namespace: string) {
    this.assert();
    const registration = this.registry.current().find(r => syncNamespace(r.selection) === namespace);
    if (!registration || !this.policy().selections.some(s => syncNamespace(s) === namespace)) throw syncError('scope', 'sync.collection_disabled');
    return registration;
  }
  private pinSelection(namespace: string) {
    const registration = this.selected(namespace), policyRevision = this.policy().revision, signal = this.controller.signal;
    // An operation started before a stop or policy change reports its original was kept before the generic stop.
    const check = () => { if (signal.aborted || this.policy().revision !== policyRevision) throw syncError('scope', 'sync.state_changed'); assertSyncRegistration(registration, () => this.assert()); this.selected(namespace); };
    return { registration, policyRevision, check };
  }

  policy(): SpaceSyncPolicy { this.assert(); return withSyncDatabase(this.options.home, db => parsePolicyRow(db, this.options.spaceId)); }

  async save(policy: unknown) {
    const result = await this.exclusive(async () => {
      this.assert();
      await this.registry.refresh();
      const input = parseSpaceSyncPolicy(policy, this.options.spaceId), current = this.registry.current();
      const known = new Map(current.map(r => [syncNamespace(r.selection), r.selection]));
      const previousRaw = withSyncDatabase(this.options.home, readRawPolicyRow);
      const oldPolicy = previousRaw !== undefined ? parseSpaceSyncPolicy(previousRaw, this.options.spaceId) : { spaceId: this.options.spaceId, revision: 0, selections: [] };
      const old = new Map(oldPolicy.selections.map(s => [syncNamespace(s), s]));
      if (input.selections.some(s => !known.has(syncNamespace(s)) && !old.has(syncNamespace(s)))) throw syncError('unsupported', 'sync.format_unsupported');
      // Host-declared properties (cascade_children) come from the registration; unknown fields stay verbatim (P1-09 / Decision 105).
      const given = new Set(input.selections.map(syncNamespace)), follows = this.options.follows;
      const parsed = applyFollowers({
        ...input,
        selections: [...input.selections.map(s => known.get(syncNamespace(s)) ?? old.get(syncNamespace(s))!), ...[...old].filter(([ns, s]) => follows?.(s) && !given.has(ns)).map(([, s]) => s)],
      }, current, follows);
      for (const registration of current) if (parsed.selections.some(s => syncNamespace(s) === syncNamespace(registration.selection))) assertSyncDependencies(registration, current, parsed);
      return this.cycle.storePolicy(parsed, policy, previousRaw);
    });
    if (this.device.read().automatic === true) await this.run();
    return result;
  }

  async refreshCatalog() { await this.registry.refresh(); this.assert(); }

  start() {
    this.assert();
    if (this.device.read().automatic !== true || this.changingDevice) return;
    this.scheduler.start();
    if (this.options.subscribeChanges && (!this.hintLifetime || this.hintLifetime.aborted)) {
      const signal = AbortSignal.any([this.options.authority.signal, this.controller.signal]);
      this.hintLifetime = signal;
      this.options.subscribeChanges(signal, () => { if (!signal.aborted) this.scheduler.notifyLocalChange(250); });
    }
  }

  notifyLocalChange() {
    try { this.assert(); } catch { return; }
    this.cycle.localChangePending = true;
    this.indicatorDirty = true;
    this.scheduler.notifyLocalChange();
  }

  close() { this.closed = true; this.scheduler.stop(); this.controller.abort(); }

  async setDevice(automatic: unknown) {
    this.assert();
    if (typeof automatic !== 'boolean') throw syncError('invalid', 'sync.automatic_choice_required');
    if (this.changingDevice) throw syncError('busy', 'sync.settings_busy');
    this.changingDevice = true;
    this.scheduler.stop();
    this.controller.abort();
    try {
      await this.exclusive(async () => { this.options.authority.assertCurrent(); if (this.closed) throw syncError('scope', 'sync.stopped'); this.controller = new AbortController(); this.device.write(automatic); });
    } finally {
      this.changingDevice = false;
      if (!this.controller.signal.aborted && !this.options.authority.signal.aborted) this.start();
    }
  }

  run(refreshQuota = true): Promise<void> {
    if (this.running) return this.running;
    this.scheduler.running();
    let self!: Promise<void>;
    self = this.exclusive(async () => {
      const signal = AbortSignal.any([this.options.authority.signal, this.controller.signal]);
      try {
        const { active, errors } = await withSyncCycleDatabase(this.options.home, signal, async () => {
          try { return await runSyncCycle(this.cycle, refreshQuota); }
          finally { if (!signal.aborted) try { this.status(); } catch { this.lastProgress = null; } }
        });
        // What only the person can settle (a refused item, a full account) is no reason to ask again every 15 seconds: it waits like a quiet round.
        if (errors.length) { this.scheduler.completed(active || errors.some(problem => !WAITS_FOR_PERSON.has(problem.code) || problem.details?.automatic)); this.error = errors; return; }
        if (this.options.authority.team) await this.options.syncWorkbench?.(signal);
        this.backoff.succeeded();
        this.scheduler.completed(active);
        this.error = null;
        this.lastSuccess = new Date().toISOString();
      } catch (error) {
        this.scheduler.completed(true);
        if (!this.controller.signal.aborted) this.error = [syncProblem(error, 'sync.unavailable')];
      } finally { if (this.running === self) this.running = null; }
    }).finally(() => { if (this.running === self) this.running = null; this.scheduler.resume(); });
    return (this.running = self);
  }

  status() {
    this.assert();
    const registrations = this.registry.current(), available = new Set(registrations.map(r => syncNamespace(r.selection)));
    const { policy, selected, failuresByNamespace } = withSyncDatabase(this.options.home, db => {
      const policy = parsePolicyRow(db, this.options.spaceId), selected = new Set(policy.selections.map(syncNamespace));
      return { policy, selected, failuresByNamespace: readSyncFailures(db, [...selected].filter(ns => available.has(ns))) };
    });
    const followed = (selection: SyncSelection) => { const follows = this.options.follows?.(selection); return follows ? { follows } : {}; };
    const collections = registrations.map(r => {
      const namespace = syncNamespace(r.selection), group = r.group ?? 'plugin';
      return selected.has(namespace)
        ? { selection: r.selection, title: r.title, group, ...followed(r.selection), ...r.withReplica(a => ({ pending: a.counts().pending, ...(readOwnerConflictPage(a) ?? conflictPage(a.conflicts())) })), failures: failuresByNamespace.get(namespace) ?? [] }
        : { selection: r.selection, title: r.title, group, ...followed(r.selection), pending: 0, ...conflictPage([]), failures: [] };
    });
    const running = !!this.running || this.transfers.size > 0;
    const progress = syncProgress({ policy: shownPolicy(policy, available, this.options.follows), collections, running, error: this.error, lastSuccess: this.lastSuccess });
    this.lastProgress = progress;
    this.indicatorDirty = false;
    return { policy, device: this.device.read(), quota: this.cycle.quota, running, error: this.error, lastSuccess: this.lastSuccess, collections, progress, transfer: this.transferTracker.bytes(), unavailable: policy.selections.filter(s => !available.has(syncNamespace(s)) && !this.options.follows?.(s)) };
  }

  indicatorStatus() {
    this.assert();
    const running = !!this.running || this.transfers.size > 0;
    const snapshot = (this.indicatorDirty && !running) ? this.status().progress : (this.lastProgress ?? this.status().progress);
    const progress = { ...snapshot, complete: !running && !this.error && !!this.lastSuccess && snapshot.selected > 0 && !snapshot.pending && !snapshot.conflicts && !snapshot.waiting && !snapshot.failures && !snapshot.unavailable };
    return { running, error: this.error, lastSuccess: this.lastSuccess, progress, transfer: this.transferTracker.bytes() };
  }

  async retryItem(namespace: string, key: string, direction: 'upload' | 'download') {
    await this.exclusive(async () => {
      this.assert();
      await this.registry.refresh();
      this.assert();
      const policy = this.policy(), current = this.registry.current();
      const registration = current.find(r => syncNamespace(r.selection) === namespace);
      if (!registration || !policy.selections.some(s => syncNamespace(s) === namespace) || !['upload', 'download'].includes(direction)) throw syncError('scope', 'sync.collection_disabled');
      assertSyncDependencies(registration, current, policy);
      const check = () => assertSyncRegistration(registration, () => this.assert()), failures = syncItemFailures(this.options.home, check, registration.protection);
      pinSyncProtection(this.options.home, namespace, check, registration.protection);
      if (direction === 'download') {
        const wire = failures.event(namespace, key);
        if (!wire) throw syncError('invalid', 'sync.retry_item_missing');
        const serverPurgedAt = parseServerPurgedAt(wire as SyncEvent & { server_purged_at?: unknown });
        const attachments = (wire as SyncEvent & { attachments?: SyncBlobReference[] }).attachments ?? [];
        const { onProgress, finish } = this.transferTracker.track('conflict');
        const transfer = blobTransfer(this.options.home, createBlobChannelFor(this.transport, check, onProgress));
        try {
          const event = await commitIncomingEvent(registration, wire, true, check, ref => transfer.download(namespace, ref, registration.protection));
          if (serverPurgedAt !== undefined && registration.finalizePurged) { await registration.finalizePurged(event, serverPurgedAt, check); check(); }
          try { transfer.release(namespace, attachments); } catch { /* best-effort cleanup after commit */ }
        } finally { finish(); }
      } else registration.withReplica(r => r.renewUpload?.(key, r.uploadMark?.(key) ?? 0)); // Send the item as it is now, not the copy that was refused.
      failures.clear(namespace, key, direction);
      this.cycle.settledPurged.clear();
    });
    await this.run();
  }

  async resolve(namespace: string, key: string, choice: 'local' | 'remote', revision?: number, state?: string) {
    await this.exclusive(async () => {
      const { registration, policyRevision, check } = this.pinSelection(namespace);
      await registration.refresh();
      check();
      const { onProgress, finish } = this.transferTracker.track('conflict');
      try {
        const inspection = await retainConflict({ home: this.options.home, namespace, key, choice, revision, state, policyRevision, registration, channel: createBlobChannelFor(this.transport, check, onProgress) });
        if (choice === 'remote') await registration.content?.prepare?.(key, inspection.remote);
        check();
        await withSyncMutation(registration, { kind: 'resolve', key, choice, revision: inspection.revision, state: inspection.state }, check, r => r.resolve(key, choice, inspection.revision, inspection.state));
        this.cycle.settledPurged.clear();
      } finally { finish(); }
    });
    await this.run();
  }

  listConflicts(namespace: string, after?: ConflictCursor) {
    return this.selected(namespace).withReplica(replica => readOwnerConflictPage(replica, after) ?? conflictPage(replica.conflicts(), after));
  }
  inspectConflict(namespace: string, key: string) {
    const registration = this.selected(namespace), view = registration.withReplica(r => r.inspectConflict?.(key) ?? null);
    return view ? { ...view, location: locateKey(registration, key) } : null;
  }
  recoveries(namespace: string) { return this.selected(namespace).withReplica(r => r.recoveries?.() ?? []); }
  inspectRecovery(namespace: string, id: string) {
    const registration = this.selected(namespace), view = registration.withReplica(r => keptRecovery(r, id));
    return { ...view, location: locateKey(registration, view.key) };
  }

  async restoreRecovery(namespace: string, id: string, choice: 'local' | 'remote', revision: number) {
    await this.exclusive(async () => {
      const { registration, check } = this.pinSelection(namespace);
      await registration.refresh();
      check();
      const inspection = registration.withReplica(r => keptRecovery(r, id));
      if (choice !== 'local' && (choice !== 'remote' || inspection.hasRemote !== true)) throw syncError('invalid', 'sync.recovery_choice_invalid');
      if (inspection.revision !== revision) throw syncError('conflict', 'sync.history_changed');
      await registration.content?.prepare?.(inspection.key, choice === 'local' ? inspection.local : inspection.remote);
      check();
      await withSyncMutation(registration, { kind: 'restore-recovery', id, choice, revision }, check, r => { if (!r.restoreRecovery) throw syncError('unsupported', 'sync.restore_unsupported'); r.restoreRecovery(id, choice, revision); });
      this.cycle.settledPurged.clear();
    });
    await this.run();
  }

  async trash(before?: number) {
    this.assert();
    return this.transport.request<{ items: { namespace: string; key: string; revision: number; deletedAt: number; expiresAt: number }[]; more: boolean; next: number | null }>('/v1/trash' + (before === undefined ? '' : '?before=' + encodeURIComponent(String(before))));
  }
  subscriptionLifecycle(noticeId?: string) {
    this.assert();
    return noticeId === undefined
      ? this.transport.request('/v1/subscription/lifecycle')
      : this.transport.request('/v1/subscription/lifecycle/ack', { noticeId }, 'POST');
  }
  quotaBreakdown = () => this.transport.request('/v1/quota/breakdown');
  async restoreTrash(namespace: string, key: string, revision: number, operationId: string) {
    await this.exclusive(async () => {
      const registration = this.selected(namespace);
      await this.transport.request('/v1/trash/restore', { namespace, key, revision, operationId, policyRevision: this.policy().revision }, 'POST', () => assertSyncRegistration(registration, () => this.assert()));
    });
    await this.run();
  }
  async purgeTrash(namespace: string, key: string, revision: number, confirm: boolean) {
    await this.exclusive(async () => {
      const registration = this.selected(namespace);
      await this.transport.request('/v1/trash/purge', { namespace, key, revision, confirm }, 'POST', () => assertSyncRegistration(registration, () => this.assert()));
      this.cycle.settledPurged.clear();
    });
    await this.run();
  }
}

// The sync engine's replica sections, aggregates, copies and runtime binding, moved here from packages/storage and plugin-runtime (110-2 ⑥).
export { bindSyncCollectionProject, collectionContextProjectSql, collectionJournalSchemaSql, compileAggregateTrackingSql, createAggregateCopy, createAggregateReplica, createWorkbenchExport, type AggregateCopyContext, type AggregateDefinition, type AggregateRecords, type AggregateReplicaContext, type PortableRow } from './aggregate-replica.js';
export { assertPluginSyncDeclarations, compileSyncTrackingSql, createCollectionCopy, createPluginSyncService, firstColumn, validateSyncSections, type PluginSyncServicePort } from './plugin-sync-service.js';
export { createProjectContentReplicaFactory, createProjectReplicaJournal, createProjectReplicaSection, emptyProjectReplicaRows, PROJECT_SECTIONS_INLINE_ENCODING, receiveProjectReplicaRows, receiveProjectSections, validateProjectContentReplication, validateProjectReplicaJournal, validateProjectReplicaRows, withProjectReplicaExtras, withProjectSectionsExtras, type ProjectReplicaExtras, type ProjectSectionsExtras } from './project-replica.js';
export { borrowedReplicaDatabase, installReplicaTrigger, mapReplicaSequences, replicaTriggerDefinitions, shareReplicaTriggerDefinitions } from './replica-primitives.js';
export { bindRuntimeSyncCollection, type RuntimeSyncAuthority, type RuntimeSyncCollection } from './sync-binding.js';

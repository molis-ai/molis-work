import type { ExternalToolEntry, ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { getSessionAdapter } from "./adapters/index.js";
import { isValidDiscoveryCursor, type SeenFiles } from "./adapters/shared.js";
import {
  computeBindingSnapshotDigest,
  directoryKeyForPath,
  evaluateDerivedDirectory,
  isSessionDirectoryAllowedByScope,
  matchRuntimeBindingForSession,
  resolveSessionAttribution,
  sessionKeyForIdentity,
  type SessionDirectoryIdentity,
} from "./attribution.js";
import {
  sessionSourceFailure,
  sourceStatusFromFailure,
  type AdapterDiscoveryBatch,
  type AdapterSourceContext,
  type SessionsPorts,
} from "./ports.js";
import { findTopLevelTool, isLocationActiveForTool, nowIso, resolveDerivedSnapshot, resolveLocalToolRoot, sourceKey } from "./runtime-view.js";
import type { SessionsStore, StoredSourceRow } from "./store.js";

const MAX_CONCURRENT_DISCOVERY = 2;

interface QueuedDiscoveryJob {
  entry_id: ExternalToolId;
  location_key: string;
  from_start: boolean;
}

interface DiscoveryStartState {
  cursor: string | null;
  progressRead: number;
  skippedCount: number;
  connectionId: string | null;
  previousCompletedAt: string | null;
  root: string | null;
  rootExists: boolean;
  /** Its folder is gone, and sessions with it. */
  emptied?: boolean;
}

function assertCloudConnectionActive(connectionId: string | null, ports: SessionsPorts): void {
  if (!connectionId) throw sessionSourceFailure("connection_removed", "Missing cloud connection", false);
  const currentConn = ports.connections.current(connectionId);
  if (!currentConn) throw sessionSourceFailure("connection_removed", "Cloud connection removed", false);
  if (!currentConn.enabled) throw sessionSourceFailure("login_expired", "Cloud connection disabled or expired", false);
}

function writeSourceRow(
  store: SessionsStore,
  entryId: ExternalToolId,
  locationKey: string,
  checkedAt: string,
  existing: StoredSourceRow | null,
  overrides: Partial<Omit<StoredSourceRow, "entry_id" | "location_key" | "checked_at">> & Pick<StoredSourceRow, "state" | "reason">,
): void {
  store.upsertSource({
    entry_id: entryId,
    location_key: locationKey,
    progress_cursor: null,
    progress_read: existing?.progress_read ?? 0,
    progress_total: existing?.progress_total ?? null,
    session_count: existing?.session_count ?? 0,
    skipped_count: existing?.skipped_count ?? 0,
    completed_at: existing?.completed_at ?? null,
    ...overrides,
    checked_at: checkedAt,
  });
}

function prepareDiscoveryStart(
  tool: ExternalToolEntry,
  entryId: ExternalToolId,
  locationKey: string,
  fromStart: boolean,
  store: SessionsStore,
  ports: SessionsPorts,
  now: string,
  isCancelled: () => boolean,
): Promise<DiscoveryStartState | null> {
  return ports.projects.read(() => {
    if (isCancelled()) return null;
    const scope = store.decisions.getReadScope(entryId, locationKey);
    if (!scope?.allowed || !isLocationActiveForTool(tool, locationKey, ports)) return null;
    if (tool.surface === "cloud") assertCloudConnectionActive(scope.connection_id, ports);

    const localInfo = tool.surface === "cloud" ? { root: null, exists: true } : resolveLocalToolRoot(tool, ports);
    const existingSource = store.getSource(entryId, locationKey);
    const rawResumeCursor = !fromStart && existingSource?.state === "reading" ? existingSource.progress_cursor : null;
    const resumeCursor = rawResumeCursor !== null && tool.sessions.discover.via === "local_record" && !isValidDiscoveryCursor(rawResumeCursor)
      ? null
      : rawResumeCursor;
    const startedFromNull = resumeCursor === null;
    const progressRead = startedFromNull ? 0 : (existingSource?.progress_read ?? 0);
    const skippedCount = startedFromNull ? 0 : (existingSource?.skipped_count ?? 0);

    if (!localInfo.exists && tool.sessions.discover.via === "local_record") {
      let emptied = false;
      store.inTransaction(() => {
        store.beginSourceScan(entryId, locationKey);
        emptied = store.finishSourceScan(entryId, locationKey, 0, now).gone;
        writeSourceRow(store, entryId, locationKey, now, existingSource, {
          state: "complete", reason: null, progress_cursor: null, progress_read: 0, progress_total: 0,
          session_count: 0, skipped_count: 0, completed_at: now,
        });
      });
      return {
        cursor: null, progressRead: 0, skippedCount: 0, connectionId: scope.connection_id,
        previousCompletedAt: existingSource?.completed_at ?? null, root: localInfo.root, rootExists: false, emptied,
      };
    }

    store.inTransaction(() => {
      if (startedFromNull) store.beginSourceScan(entryId, locationKey);
      writeSourceRow(store, entryId, locationKey, now, existingSource, {
        state: "reading", reason: null, progress_cursor: resumeCursor, progress_read: progressRead, skipped_count: skippedCount,
      });
    });
    return {
      cursor: resumeCursor, progressRead, skippedCount, connectionId: scope.connection_id,
      previousCompletedAt: existingSource?.completed_at ?? null, root: localInfo.root, rootExists: true,
    };
  });
}

function commitDiscoveredBatch(params: {
  tool: ExternalToolEntry;
  entryId: ExternalToolId;
  locationKey: string;
  startState: DiscoveryStartState;
  batch: AdapterDiscoveryBatch;
  identifiedByPath: ReadonlyMap<string, SessionDirectoryIdentity | null>;
  counters: { progressRead: number; skippedCount: number };
  store: SessionsStore;
  ports: SessionsPorts;
  now: string;
  isCancelled: () => boolean;
}): Promise<{ committed: boolean; changed: boolean }> {
  const { tool, entryId, locationKey, startState, batch, identifiedByPath, counters, store, ports, now, isCancelled } = params;
  return ports.projects.read(snapshot => {
    if (isCancelled()) return { committed: false, changed: false };
    const currentScope = store.decisions.getReadScope(entryId, locationKey);
    if (!currentScope?.allowed || currentScope.connection_id !== startState.connectionId || !isLocationActiveForTool(tool, locationKey, ports)) {
      return { committed: false, changed: false };
    }
    if (tool.surface === "cloud") assertCloudConnectionActive(currentScope.connection_id, ports);

    const { workspaces, dirDigest, projectMap } = resolveDerivedSnapshot(snapshot, store, ports);
    const bindingDigest = computeBindingSnapshotDigest(snapshot);
    const duplicateLocal = store.duplicateLocalNativeKeys();
    const decisionMap = store.decisions.allAttributionDecisions();
    let batchChanged = false;

    store.inTransaction(() => {
      for (const candidate of batch.sessions) {
        const identity = candidate.directory ? (identifiedByPath.get(candidate.directory) ?? null) : null;
        if (!isSessionDirectoryAllowedByScope(currentScope.directories, identity, workspaces)) continue;
        const canonicalPath = identity?.real_path ?? candidate.directory;
        const dirKey = canonicalPath ? directoryKeyForPath(canonicalPath) : null;
        const derived = evaluateDerivedDirectory(identity, workspaces);
        if (dirKey && canonicalPath) store.upsertDirectory({ directory_key: dirKey, path: canonicalPath, kind: "session", identity, derived, directory_digest: dirDigest });
        const sessionKey = sessionKeyForIdentity({ entry_id: entryId, location_key: locationKey, native_id: candidate.native_id });
        // One whose record has not changed is already filed as it should be.
        const passed = candidate.same ? store.passSession(sessionKey, candidate.activity, now) : null;
        if (passed?.there) { batchChanged ||= passed.changed; continue; }
        const forkedFromKey = candidate.forked_from_native_id
          ? sessionKeyForIdentity({ entry_id: entryId, location_key: locationKey, native_id: candidate.forked_from_native_id })
          : null;
        const seenVia = candidate.seen_via ? [entryId, candidate.seen_via] : [entryId];
        const binding = matchRuntimeBindingForSession(
          { entry_id: entryId, location_key: locationKey, native_id: candidate.native_id, seen_via: seenVia },
          snapshot.bindings, projectMap, duplicateLocal,
        );
        const resolved = resolveSessionAttribution({ decision: decisionMap.get(sessionKey) ?? null, derived, binding, suggestion: null, projectMap });
        store.upsertSession({
          session_key: sessionKey, entry_id: entryId, location_key: locationKey, native_id: candidate.native_id,
          // One made from here has the title of its work, which its first message (all that was told to the tool) does not replace.
          seen_via: seenVia, title: (candidate.unnamed ? store.getSession(sessionKey)?.title : null) ?? candidate.title, directory_key: dirKey, directory_path: canonicalPath,
          activity: candidate.activity, return_target: candidate.return_target, reported_project_id: resolved.reported_project_id,
          last_activity_at: candidate.last_activity_at, forked_from: forkedFromKey,
          ...(candidate.subagent ? { subagent: true as const } : {}), gone_at: null, passed_at: now,
        }, candidate.same === undefined ? undefined : !candidate.same);
        batchChanged = true;
      }

      counters.progressRead += batch.sessions.length;
      counters.skippedCount += batch.skipped_count;
      const sessionCount = store.countActiveSessionsForSource(entryId, locationKey);

      if (batch.next_cursor !== null) {
        writeSourceRow(store, entryId, locationKey, now, null, {
          state: "reading", reason: null, progress_cursor: batch.next_cursor, progress_read: counters.progressRead,
          progress_total: batch.total ?? null, session_count: sessionCount, skipped_count: counters.skippedCount,
          completed_at: startState.previousCompletedAt,
        });
      } else {
        const { complete, gone } = store.finishSourceScan(entryId, locationKey, counters.skippedCount, now);
        batchChanged ||= gone;
        writeSourceRow(store, entryId, locationKey, now, null, {
          ...(complete ? { state: "complete" as const, reason: null } : { state: "failed" as const, reason: "read_error" as const }),
          progress_cursor: null, progress_read: counters.progressRead, progress_total: batch.total ?? counters.progressRead,
          session_count: sessionCount, skipped_count: counters.skippedCount, completed_at: complete ? now : startState.previousCompletedAt,
        });
        store.setMeta("directory_snapshot_digest", dirDigest);
        store.setMeta("binding_snapshot_digest", bindingDigest);
      }
    });
    return { committed: true, changed: batchChanged };
  });
}

async function recordFailureIfStillAllowed(
  tool: ExternalToolEntry,
  entryId: ExternalToolId,
  locationKey: string,
  store: SessionsStore,
  ports: SessionsPorts,
  isCancelled: () => boolean,
  error: unknown,
): Promise<void> {
  if (isCancelled()) return;
  try {
    await ports.projects.read(() => {
      if (isCancelled()) return;
      const currentScope = store.decisions.getReadScope(entryId, locationKey);
      if (!currentScope?.allowed || !isLocationActiveForTool(tool, locationKey, ports)) return;
      const existing = store.getSource(entryId, locationKey);
      writeSourceRow(store, entryId, locationKey, nowIso(ports), existing, {
        ...sourceStatusFromFailure(error),
        progress_cursor: null,
        session_count: existing?.session_count ?? store.countActiveSessionsForSource(entryId, locationKey),
      });
    });
  } catch {
    // Host closing; never update progress rows on shutdown.
  }
}

async function executeDiscoveryJob(params: {
  entryId: ExternalToolId;
  locationKey: string;
  fromStart: boolean;
  signal: AbortSignal;
  isClosed: () => boolean;
  store: SessionsStore;
  ports: SessionsPorts;
  files: SeenFiles;
}): Promise<void> {
  const { entryId, locationKey, fromStart, signal, isClosed, store, ports, files } = params;
  const isCancelled = () => signal.aborted || isClosed();
  const tool = findTopLevelTool(entryId);
  const adapter = getSessionAdapter(entryId);
  if (!tool || !adapter) return;

  let startState: DiscoveryStartState | null = null;
  try {
    startState = await prepareDiscoveryStart(tool, entryId, locationKey, fromStart, store, ports, nowIso(ports), isCancelled);
  } catch (error) {
    await recordFailureIfStillAllowed(tool, entryId, locationKey, store, ports, isCancelled, error);
    return;
  }
  if (!startState) return;
  if (!startState.rootExists) { if (startState.emptied) ports.searchChanged(); return; }

  const counters = { progressRead: startState.progressRead, skippedCount: startState.skippedCount };
  let cursor = startState.cursor;
  const adapterContext: AdapterSourceContext = {
    tool, entry_id: entryId, location_key: locationKey, root: startState.root, connection_id: startState.connectionId, ports, files,
  };
  try {
    while (!isCancelled()) {
      const batch = await adapter.discoverPage(adapterContext, cursor, signal, counters.progressRead);
      if (isCancelled()) return;
      const identifiedByPath = new Map<string, SessionDirectoryIdentity | null>();
      for (const candidate of batch.sessions) {
        if (candidate.directory && !identifiedByPath.has(candidate.directory)) {
          identifiedByPath.set(candidate.directory, await (ports.directories.identifyAsync?.(candidate.directory) ?? ports.directories.identify(candidate.directory)));
        }
      }
      const outcome = await commitDiscoveredBatch({ tool, entryId, locationKey, startState, batch, identifiedByPath, counters, store, ports, now: nowIso(ports), isCancelled });
      if (!outcome.committed) return;
      if (outcome.changed) ports.searchChanged();
      if (batch.next_cursor === null) {
        for (const key of files.whole.keys()) if (!files.met.has(key)) files.whole.delete(key);
        break;
      }
      cursor = batch.next_cursor;
    }
  } catch (error) {
    await recordFailureIfStillAllowed(tool, entryId, locationKey, store, ports, isCancelled, error);
  } finally {
    files.walked = null;
    files.met.clear();
    delete files.open;
  }
}

export class DiscoveryCoordinator {
  private readonly running = new Map<string, AbortController>();
  private readonly queue: QueuedDiscoveryJob[] = [];
  private readonly files = new Map<string, SeenFiles>();
  private readonly passes = new Map<string, Array<() => void>>();
  private activeWorkers = 0;
  private closed = false;
  private idleResolvers: Array<() => void> = [];
  private read: (entryId: ExternalToolId, locationKey: string) => void = () => {};

  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts) {}

  /** Heard after a source was read, in whole or in part. */
  onRead(listener: (entryId: ExternalToolId, locationKey: string) => void): void { this.read = listener; }

  /** Reads a source now, or lets the pass already under way go on, and settles once it is read or nobody waits for it any more (`signal`). */
  async pass(entryId: ExternalToolId, locationKey: string, signal: AbortSignal): Promise<void> {
    this.enqueue(entryId, locationKey);
    const key = sourceKey(entryId, locationKey);
    if (signal.aborted || !this.isActiveOrQueued(entryId, locationKey)) return;
    await new Promise<void>(resolve => {
      const done = () => { signal.removeEventListener("abort", done); resolve(); };
      signal.addEventListener("abort", done);
      this.passes.set(key, [...this.passes.get(key) ?? [], done]);
    });
  }

  private passed(key: string): void {
    const waiting = this.passes.get(key);
    this.passes.delete(key);
    for (const resolve of waiting ?? []) resolve();
  }

  isRunning(entryId: ExternalToolId, locationKey: string): boolean {
    return this.running.has(sourceKey(entryId, locationKey));
  }

  isActiveOrQueued(entryId: ExternalToolId, locationKey: string): boolean {
    const key = sourceKey(entryId, locationKey);
    return this.running.has(key) || this.queue.some(item => sourceKey(item.entry_id, item.location_key) === key);
  }

  resumeInterrupted(): void {
    if (this.closed) return;
    const sources = this.store.sources();
    for (const scope of this.store.decisions.readScopes()) {
      if (!scope.allowed) continue;
      const tool = findTopLevelTool(scope.entry_id);
      if (!tool || !isLocationActiveForTool(tool, scope.location_key, this.ports)) continue;
      if (sources.get(sourceKey(scope.entry_id, scope.location_key))?.state === "reading") {
        this.enqueue(scope.entry_id, scope.location_key, false);
      }
    }
  }

  enqueue(entryId: ExternalToolId, locationKey: string, fromStart = true): boolean {
    if (this.closed || !getSessionAdapter(entryId)) return false;
    const key = sourceKey(entryId, locationKey);
    if (this.running.has(key)) return false;
    const existingQueued = this.queue.find(item => sourceKey(item.entry_id, item.location_key) === key);
    if (existingQueued) {
      if (fromStart) existingQueued.from_start = true;
      return false;
    }
    this.queue.push({ entry_id: entryId, location_key: locationKey, from_start: fromStart });
    this.pump();
    return true;
  }

  cancelSource(entryId: ExternalToolId, locationKey: string): void {
    const key = sourceKey(entryId, locationKey);
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (sourceKey(this.queue[i]!.entry_id, this.queue[i]!.location_key) === key) this.queue.splice(i, 1);
    }
    this.passed(key);
    this.files.delete(key);
    const controller = this.running.get(key);
    if (controller) {
      controller.abort(new Error("Scope narrowed or source stopped"));
      this.running.delete(key);
    }
  }

  cancelAll(): void {
    this.closed = true;
    this.queue.length = 0;
    for (const key of [...this.passes.keys()]) this.passed(key);
    for (const controller of this.running.values()) controller.abort(new Error("SessionsService closed"));
    this.running.clear();
    this.notifyIfIdle();
  }

  cancelLinkedProjectsJobs(): void {
    for (const scope of this.store.decisions.readScopes()) {
      if (!scope.allowed || scope.directories.mode === "linked_projects") this.cancelSource(scope.entry_id, scope.location_key);
    }
  }

  waitForIdle(): Promise<void> {
    return this.activeWorkers === 0 && this.queue.length === 0 ? Promise.resolve() : new Promise(resolve => { this.idleResolvers.push(resolve); });
  }

  private notifyIfIdle(): void {
    if (this.activeWorkers === 0 && this.queue.length === 0 && this.idleResolvers.length > 0) {
      for (const resolve of this.idleResolvers.splice(0, this.idleResolvers.length)) resolve();
    }
  }

  private pump(): void {
    while (!this.closed && this.activeWorkers < MAX_CONCURRENT_DISCOVERY && this.queue.length > 0) {
      const next = this.queue.shift()!;
      const key = sourceKey(next.entry_id, next.location_key);
      if (this.running.has(key)) continue;
      const controller = new AbortController();
      this.running.set(key, controller);
      this.activeWorkers++;
      const files = this.files.get(key) ?? { byPath: new Map(), whole: new Map(), met: new Set(), walked: null };
      this.files.set(key, files);
      void executeDiscoveryJob({
        entryId: next.entry_id, locationKey: next.location_key, fromStart: next.from_start,
        signal: controller.signal, isClosed: () => this.closed, store: this.store, ports: this.ports, files,
      }).finally(() => {
        if (this.running.get(key) === controller) this.running.delete(key);
        this.activeWorkers--;
        if (!this.closed) this.read(next.entry_id, next.location_key);
        if (!this.isActiveOrQueued(next.entry_id, next.location_key)) this.passed(key);
        this.pump();
        this.notifyIfIdle();
      });
    }
  }
}

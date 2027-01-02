import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCaller, resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import {
  ActionError, retainActionAuthority, requireSynchronous,
  type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionSubject,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  SEARCH_PROVIDER_ID, searchActions,
  type SearchIndexSourceRecord, type SearchOpenRequest, type SearchOpenResponse, type SearchQueryRequest, type SearchQueryResponse,
  type SearchRebuildRequest, type SearchRebuildResponse, type SearchReferenceCandidate, type SearchReferencesRequest,
  type SearchReferencesResponse, type SearchScope, type SearchStatusResponse,
} from "@molis-ai/molis-work-contracts/services/search";
import {
  authorizedSearchCatalog, callerSources, clearProviderSources, clearedSequence, decodeSearchHitId, disabledSearchSources, encodeSearchHitId,
  hasPendingDocuments, indexDirectory, indexOwner, openSearchHit, queryAuthority, queueScopeRefresh, raceWithAbort,
  refreshScopes, registrationAfter, searchHits, searchScope, searchStatuses, setProviderSequence, sourceNeedsSync,
  syncSearchSource, type IndexDirectory, type Owner, type ProviderSequences, type RefreshNotice, type Scoped,
  type SearchAccess, type SearchServiceOptions, type SourceView,
} from "./search-sync.js";

export { decodeSearchHitId, encodeSearchHitId, type SearchAccess, type SearchServiceOptions };
export { searchActions, SEARCH_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/search";
export { OverviewService, overviewReach, overviewReaderKind, openOverviewIndex, type OverviewGrant, type OverviewLibrary, type OverviewReach, type OverviewServiceOptions, type PartitionRootOf } from "./overview.js";
export { openTextSearchIndex, type TextSearchIndexOptions } from "./text-index-store.js";

const DEFAULT_LIMIT = 20;
const DEFAULT_REF_LIMIT = 8;

/**
 * The system search (specs/archive/system-search): discovers sources through the shared action directory, keeps the index
 * current against each owner's own versions, and answers queries with only what the caller may read.
 */
export class SearchService {
  private readonly clock: () => number;
  private readonly budgetMs: number;
  private readonly refreshDelayMs: number;
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly queuedSync = new Map<string, { source: SourceView; owner: () => Promise<Owner>; notice: RefreshNotice; promise: Promise<void> }>();
  private changeSeq = 0;
  private readonly changed = new Map<string, number>();
  private readonly cleared = new Map<string, number>();
  private readonly syncedSeq = new Map<string, number>();
  private readonly pendingSources = new Map<string, boolean>();
  private readonly registrations: ProviderSequences = new Map();
  private pendingRefreshes: ProviderSequences = new Map();
  private readonly refreshTimers = new Map<string | null, ReturnType<typeof setTimeout>>();
  private readonly refreshingScopes = new Map<string | null, Promise<void>>();
  private readonly reconciled = new Map<string, number>();
  private closed = false;

  constructor(private readonly options: SearchServiceOptions) {
    this.clock = options.clock ?? Date.now;
    this.budgetMs = options.budgetMs ?? 1_500;
    this.refreshDelayMs = options.refreshDelayMs ?? 800;
  }

  markChanged(providerId: string, projectId: string | null, revision?: string): void {
    if (revision !== undefined) {
      const records = this.options.index.sources({ provider_id: providerId, project_id: projectId }).filter(record => record.provider_id === providerId && record.project_id === projectId);
      if (records.length && records.every(record => record.state === "ready" && !record.error && record.collection_revision === revision && !this.sourceHasPending(record.source_key))) return;
    }
    this.announce(providerId, projectId, false);
  }

  clearProvider(providerId: string, projectId: string | null): void {
    clearProviderSources(this.options.index, this.cleared, this.syncedSeq, this.pendingSources, this.closed, providerId, projectId, this.changeSeq + 1);
    this.announce(providerId, projectId, false);
  }

  markRegistration(providerId: string, projectId: string | null): void { this.announce(providerId, projectId, true); }

  private announce(providerId: string, projectId: string | null, registration: boolean): void {
    if (this.closed || providerId === SEARCH_PROVIDER_ID) return;
    const seq = ++this.changeSeq;
    if (registration) setProviderSequence(this.registrations, projectId, providerId, seq);
    this.changed.set(`${projectId ?? ""}|${providerId}`, seq);
    if (registration && projectId === null) {
      for (const record of this.options.index.sources({ provider_id: providerId })) if (record.provider_id === providerId && record.project_id !== null) {
        this.changed.set(`${record.project_id}|${providerId}`, seq);
        this.scheduleRefresh(providerId, record.project_id, seq);
      }
    }
    this.reconciled.delete(projectId ?? "");
    this.reconciled.delete("");
    this.scheduleRefresh(providerId, projectId, seq);
  }

  async query(access: SearchAccess, input: SearchQueryRequest): Promise<SearchQueryResponse> {
    const query = input.query.trim();
    if (!query) throw new ActionError("actions.input_invalid", "Search query is empty", { text_key: "workbench.knowledge.error.query-required" });
    const limit = pageSize(input.limit, DEFAULT_LIMIT);
    const scoped = searchScope(access.caller, input.scope);
    const { before, authority } = await this.bringCurrent(access, scoped, input);
    const catalog = await this.options.projects?.() ?? [];
    const { views, all, visible: current } = await this.sourcesInScope(access, scoped, input, catalog);
    authority.assertCurrent();
    const projects = before.projects ? { projects: before.projects } : {};
    if (!all.length) return { status: "empty_scope", hits: [], next_cursor: null, sources: [], ...projects };
    const visible = current.filter(source => before.visible.some(original => original.key === source.key));
    const allowed = visible.map(source => ({ source_key: source.key,
      readable_kinds: [...source.kinds.keys()].filter(kind => authority.canRead(source, kind, views)) }));
    const { goesWithout } = this.options, without = goesWithout && access.caller.reads_without?.length
      ? ({ kind, object_id, project_id }: { kind: string; object_id: string; project_id: string | null }) => kind === ARTIFACT_SUBJECT_KIND && project_id !== null && goesWithout(access.caller, project_id, object_id) : undefined;
    const found = this.options.index.search({ ...(without ? { without } : {}), query, reader: pageCaller(access.caller), selection: [scoped, [...(input.plugins ?? [])].sort()], sources: allowed, ...(input.kinds?.length ? { kinds: input.kinds } : {}), cursor: input.cursor, limit });
    const hits = searchHits(found.matches, visible, new Map(catalog.map(project => [project.project_id, project.title])));
    const sources = searchStatuses(this.options, all);
    const pending = sources.some(source => source.state === "indexing");
    const degraded = sources.some(source => ["failed", "stale", "unavailable", "indexing"].includes(source.state));
    return { status: !hits.length && pending ? "indexing" : degraded ? "partial" : "complete", hits: hits.slice(0, limit),
      next_cursor: found.next_cursor, sources, ...projects };
  }

  /**
   * What a search does before it looks: the caller's sources are brought current, and each says how it stands. Nothing is looked up.
   * `unfinished`: the passes of the sources that took longer than a search waits for them. None rejects.
   */
  async refresh(access: SearchAccess, input: { scope?: SearchScope }): Promise<SearchStatusResponse & { unfinished: Promise<void>[] }> {
    const { before } = await this.bringCurrent(access, searchScope(access.caller, input.scope));
    return { sources: searchStatuses(this.options, before.all),
      unfinished: before.visible.flatMap(({ key }) => this.queuedSync.get(key)?.promise ?? this.inflight.get(key) ?? []) };
  }

  private async bringCurrent(access: SearchAccess, scoped: Scoped, input?: SearchQueryRequest) {
    const observedAt = this.changeSeq;
    const before = await this.sourcesInScope(access, scoped, input);
    const authority = queryAuthority(access.caller, before.visible, before.views, before.reached, input?.kinds,
      (error, where) => this.options.onError?.(error, where));
    await this.removeSources(disabledSearchSources(this.options.index, before.all), observedAt);
    await this.catchUp(before.visible, scoped, access.caller, false, before.reached.map(other => other.project_id));
    await authority.validate();
    return { before, authority };
  }

  open(access: SearchAccess, input: SearchOpenRequest): Promise<SearchOpenResponse> {
    return openSearchHit(this.options, projectId => indexOwner(this.options, projectId, () => this.changeSeq)(), access, input, sourceKey => this.pendingSources.delete(sourceKey));
  }

  indexedCatalog(access: SearchAccess) {
    const observedAt = this.changeSeq, revisions = new Map(this.changed);
    return authorizedSearchCatalog(this.options.index, access, this.options.onError, source => {
      const projectId = source.view.provider.project_id ?? null, providerId = source.reference.provider_id;
      const key = `${projectId ?? ""}|${providerId}`, revision = revisions.get(key);
      return () => {
        if (this.closed || registrationAfter(this.registrations, projectId, providerId, observedAt) || clearedSequence(this.cleared, projectId, providerId) > observedAt) {
          throw new ActionError("actions.forbidden", "Source changed during organization", { text_key: "workbench.knowledge.error.source-changed" });
        }
        if (this.changed.get(key) !== revision) {
          throw new ActionError("knowledge.source_changed", "Source changed during organization", { kind: "conflict", text_key: "workbench.knowledge.error.source-changed" });
        }
      };
    });
  }

  async status(access: SearchAccess, input: { scope?: SearchScope }): Promise<SearchStatusResponse> {
    return { sources: searchStatuses(this.options, (await this.sourcesInScope(access, searchScope(access.caller, input.scope))).all) };
  }

  async rebuild(access: SearchAccess, input: SearchRebuildRequest): Promise<SearchRebuildResponse> {
    const caller = access.caller;
    const rebuildRef = { capability_id: searchActions.rebuild.capability_id, provider_id: SEARCH_PROVIDER_ID };
    const beforeEffect = (caller as Partial<ActionExecutionContext>).beforeEffect;
    const assertCurrent = () => {
      if (this.closed) throw new ActionError("search.closed", "Search service closed", { text_key: "workbench.global-search.search-unavailable-right-now-try-again-shortly" });
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
    };
    const validate = async () => { assertCurrent(); if (beforeEffect) await beforeEffect(); else await caller.validate_authority?.(rebuildRef); assertCurrent(); };
    assertCurrent();
    const scoped = searchScope(caller, input.scope);
    const { all: sources, visible, reached } = await this.sourcesInScope(access, scoped);
    await validate();
    const pending = sources.flatMap(source => { const running = this.inflight.get(source.key); return running ? [running.catch(() => undefined)] : []; });
    if (pending.length) await raceWithAbort(Promise.all(pending), caller.signal);
    await validate();
    let cleared = 0;
    for (const source of sources) {
      const running = this.inflight.get(source.key);
      if (running) await raceWithAbort(running.catch(() => undefined), caller.signal);
      assertCurrent();
      this.pendingSources.delete(source.key);
      cleared += this.options.index.removeSource(source.key);
    }
    await this.catchUp(visible, scoped, caller, true, reached.map(other => other.project_id));
    assertCurrent();
    return { cleared, sources: searchStatuses(this.options, sources) };
  }

  removeProject(projectId: string): number {
    this.pendingRefreshes.delete(projectId);
    const timer = this.refreshTimers.get(projectId);
    if (timer) { clearTimeout(timer); this.refreshTimers.delete(projectId); }
    for (const record of this.options.index.sources({ project_id: projectId })) this.pendingSources.delete(record.source_key);
    return this.options.index.removeProject(projectId);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const timer of this.refreshTimers.values()) clearTimeout(timer);
    this.refreshTimers.clear();
    this.pendingRefreshes.clear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...this.inflight.values()]), new Promise<void>(resolve => { timer = setTimeout(resolve, 3_000); })]);
    clearTimeout(timer);
  }

  private sourcesInScope(access: SearchAccess, scoped: Scoped, input?: SearchQueryRequest, catalog?: Parameters<typeof callerSources>[5]) {
    return callerSources(this.options, projectId => indexOwner(this.options, projectId, () => this.changeSeq)(), access, scoped, input, catalog);
  }

  private async removeSources(records: readonly SearchIndexSourceRecord[], observedAt: number): Promise<void> {
    for (const record of records) {
      const replaced = () => registrationAfter(this.registrations, record.project_id, record.provider_id, observedAt);
      if (replaced()) continue;
      await this.inflight.get(record.source_key)?.catch(() => undefined);
      if (this.closed) return;
      if (!replaced()) { this.pendingSources.delete(record.source_key); this.options.index.removeSource(record.source_key); }
    }
  }

  private async reconcile(projectId: string | null, directory?: IndexDirectory): Promise<void> {
    const scope = projectId ?? "", last = this.reconciled.get(scope) ?? 0;
    if (!directory && this.clock() - last < 30_000) return;
    this.reconciled.set(scope, this.clock());
    directory ??= indexDirectory(await indexOwner(this.options, projectId, () => this.changeSeq)(), projectId);
    const current = new Set(directory.sources.map(source => source.key));
    await this.removeSources(this.options.index.sources({ project_id: projectId }).filter(record => record.project_id === projectId && !current.has(record.source_key)), directory.observedAt);
    if (this.closed || projectId !== null) return;
    const projects = await this.options.knownProjects?.();
    if (this.closed || !projects) return;
    const existing = new Set(projects);
    for (const stale of new Set(this.options.index.sources().map(record => record.project_id).filter((id): id is string => !!id && !existing.has(id)))) {
      this.removeProject(stale);
    }
  }

  private sourceHasPending(sourceKey: string): boolean {
    const cached = this.pendingSources.get(sourceKey);
    if (cached !== undefined) return cached;
    const pending = hasPendingDocuments(this.options.index, sourceKey);
    this.pendingSources.set(sourceKey, pending);
    return pending;
  }

  private async catchUp(sources: readonly SourceView[], scoped: Scoped, caller: ActionCallContext, force = false, alsoProjects: readonly string[] = []): Promise<void> {
    caller.signal?.throwIfAborted();
    const reconciling = [
      ...(scoped.project && caller.project_id ? [this.reconcile(caller.project_id)] : []),
      ...(scoped.personal ? [this.reconcile(null)] : []),
      ...alsoProjects.map(projectId => this.reconcile(projectId)),
    ].map(promise => promise.catch(error => this.options.onError?.(error, "search.reconcile")));
    const owners = new Map<string, () => Promise<Owner>>();
    const ownerFor = (projectId: string | null) => {
      const key = projectId ?? "";
      if (!owners.has(key)) owners.set(key, indexOwner(this.options, projectId, () => this.changeSeq));
      return owners.get(key)!;
    };
    const work = sources.filter(source => force || sourceNeedsSync(source, this.options.index.source(source.key),
      this.changed.get(`${source.project_id ?? ""}|${source.reference.provider_id}`), this.syncedSeq.get(source.key) ?? 0,
      this.clock(), () => this.sourceHasPending(source.key))).map(source => this.sync(source, ownerFor(source.project_id), undefined, force));
    if (!work.length && !reconciling.length) return;
    await raceWithAbort(Promise.allSettled([...work, ...reconciling]), caller.signal, this.budgetMs);
  }

  private scheduleRefresh(providerId: string, projectId: string | null, sequence: number): void {
    if (this.options.canBackgroundRefresh?.(projectId) === false) return;
    setProviderSequence(this.pendingRefreshes, projectId, providerId, sequence);
    const existing = this.refreshTimers.get(projectId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.refreshTimers.delete(projectId);
      const providers = this.pendingRefreshes.get(projectId);
      if (!providers) return;
      this.pendingRefreshes.delete(projectId);
      const pending: ProviderSequences = new Map([[projectId, providers]]);
      void (this.options.background?.(() => this.refreshKnown(pending)) ?? this.refreshKnown(pending)).catch(error => this.options.onError?.(error, "search.refresh"));
    }, this.refreshDelayMs);
    (timer as { unref?: () => void }).unref?.();
    this.refreshTimers.set(projectId, timer);
  }

  private async refreshKnown(pending: ProviderSequences): Promise<void> {
    const candidates = [...pending.keys()].flatMap(scope => this.closed || this.options.canBackgroundRefresh?.(scope) === false
      ? [] : this.options.index.sources({ project_id: scope }));
    const scopes = refreshScopes(candidates, pending);
    await Promise.all([...scopes].map(([scope, providers]) => queueScopeRefresh(this.refreshingScopes, scope, async () => {
      const allowed = () => !this.closed && (this.options.canBackgroundRefresh?.(scope) ?? true);
      if (!allowed()) return;
      try {
        const observedAt = this.changeSeq, access = await this.options.indexer(scope);
        if (!allowed()) return;
        const views = await access.client.discover(access.caller);
        if (!allowed()) return;
        const snapshot = { access, views, observedAt }, owner = async () => snapshot;
        const directory = indexDirectory(snapshot, scope);
        const dirty = directory.sources.filter(source => providers.has(source.reference.provider_id));
        await this.removeSources(disabledSearchSources(this.options.index, dirty), directory.observedAt);
        await this.reconcile(scope, directory);
        await Promise.allSettled(dirty.filter(source => source.view.availability.available).map(source => this.sync(source, owner, {
          sequence: providers.get(source.reference.provider_id)!, observedAt: directory.observedAt,
        })));
      } catch (error) { this.options.onError?.(error, "search.refresh"); }
    })));
  }

  private sync(source: SourceView, owner: () => Promise<Owner>, notice?: RefreshNotice, force = false): Promise<void> {
    if (this.closed || notice && registrationAfter(this.registrations, source.project_id, source.reference.provider_id, notice.observedAt)) return Promise.resolve();
    const running = this.inflight.get(source.key), changed = this.changed.get(`${source.project_id ?? ""}|${source.reference.provider_id}`);
    // A pass that began before the latest change may have read its list without it: whoever wants the source current waits for the next one.
    const wanted = Math.max(notice?.sequence ?? changed ?? 0, clearedSequence(this.cleared, source.project_id, source.reference.provider_id));
    if (running) {
      if (!wanted || (this.syncedSeq.get(source.key) ?? 0) >= wanted) return running;
      // By its turn the source may be registered anew: what it was told by now is then not what it is.
      notice ??= { sequence: wanted, observedAt: this.changeSeq };
      const queued = this.queuedSync.get(source.key);
      if (queued) {
        if (notice.sequence > queued.notice.sequence) {
          queued.source = source; queued.owner = owner; queued.notice = notice;
        }
        return queued.promise;
      }
      const entry: { source: SourceView; owner: () => Promise<Owner>; notice: RefreshNotice; promise: Promise<void> } = { source, owner, notice, promise: Promise.resolve() };
      entry.promise = running.catch(() => undefined).then(() => {
        if (this.queuedSync.get(source.key) === entry) this.queuedSync.delete(source.key);
        return this.sync(entry.source, entry.owner, entry.notice);
      });
      this.queuedSync.set(source.key, entry);
      return entry.promise;
    }
    const retryPendingNow = force || Boolean(notice) || (changed !== undefined && changed > (this.syncedSeq.get(source.key) ?? 0));
    const task = this.runSync(source, owner, retryPendingNow).catch(error => this.options.onError?.(error, "search.sync")).finally(() => {
      if (this.inflight.get(source.key) === task) this.inflight.delete(source.key);
    });
    this.inflight.set(source.key, task);
    return task;
  }

  private runSync(source: SourceView, owner: () => Promise<Owner>, retryPendingNow: boolean): Promise<void> {
    return syncSearchSource(this.options, {
      syncedSeq: this.syncedSeq, changeSeq: () => this.changeSeq, isClosed: () => this.closed,
      clearedAfter: (projectId, providerId, seq) => clearedSequence(this.cleared, projectId, providerId) > seq,
      setPending: (sourceKey, pending) => { if (pending === null) this.pendingSources.delete(sourceKey); else this.pendingSources.set(sourceKey, pending); },
    }, () => this.clock(), source, owner, retryPendingNow);
  }
}

// ---- object references ------------------------------------------------------------------------------------------------------------

export interface ReferenceAccess {
  client: ActionClient;
  caller: ActionCallContext;
}

async function ownerRead(access: ReferenceAccess, subject: ActionSubject): Promise<{ label: string; revision: string } | null> {
  const nested = retainActionAuthority(access.caller, { ...searchActions.references, provider_id: SEARCH_PROVIDER_ID });
  try {
    const { context } = await resolveActionSubject(access.client, nested, subject, undefined, undefined, "header");
    return { label: context.title || subject.id, revision: context.revision };
  } catch {
    access.caller.signal?.throwIfAborted();
    return null;
  }
}

export async function findReferenceCandidates(search: { query(access: ReferenceAccess, input: SearchQueryRequest): Promise<SearchQueryResponse> },
  access: ReferenceAccess, input: SearchReferencesRequest): Promise<SearchReferencesResponse> {
  const kinds = [...new Set(input.kinds)];
  const seen = new Set<string>();
  const candidates: SearchReferenceCandidate[] = [];
  let cursor: string | null = null;
  let status: SearchReferencesResponse["status"];
  do {
    const found: SearchQueryResponse = await search.query(access, { query: input.query, kinds, scope: "project", limit: input.limit ?? DEFAULT_REF_LIMIT, cursor });
    status = found.status;
    cursor = found.next_cursor;
    const hits = found.hits.filter(hit => {
      const key = `${hit.subject.kind}\u0000${hit.subject.id}`;
      if (seen.has(key) || !kinds.includes(hit.subject.kind) || (hit.project_id !== null && hit.project_id !== access.caller.project_id)) return false;
      seen.add(key);
      return true;
    });
    const read = await Promise.all(hits.map(hit => ownerRead(access, hit.subject)));
    hits.forEach((hit, index) => {
      const now = read[index];
      if (now) candidates.push({ kind: hit.subject.kind, id: hit.subject.id, label: now.label, revision: now.revision, plugin_title: hit.plugin_title, snippet: hit.snippet });
    });
  } while (cursor && (input.limit === undefined || candidates.length < input.limit));
  return { status, candidates: input.limit === undefined ? candidates : candidates.slice(0, input.limit) };
}

export async function readReferences(access: ReferenceAccess, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<({ label: string; revision: string } | null)[]> {
  return Promise.all(picked.map(subject => !kinds || kinds.includes(subject.kind) ? ownerRead(access, subject) : null));
}

export async function confirmReferences(access: ReferenceAccess, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<boolean[]> {
  return (await readReferences(access, picked, kinds)).map(read => read !== null);
}

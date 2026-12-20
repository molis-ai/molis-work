import { PERSONAL_SPACE_PROJECT_ID, type PartitionLabel } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readSubjectContext, pageCaller, actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import {
  ACTION_ERROR_TEXT_KEYS,
  ActionError,
  actionErrorFromAvailability,
  isSharedRefusalTextKey,
  SUBJECT_CONTEXT_TYPE,
  SUBJECT_REFERENCE_TYPE,
  isSearchEntriesSource,
  platformErrorKind,
  retainActionAuthority,
  requireSynchronous,
  type ActionCallContext,
  type ActionClient,
  type ActionExecutionContext,
  type ActionReference,
  type ActionSubjectContext,
  type ActionView,
  type SearchEntriesPage,
  type SearchEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  SEARCH_PROVIDER_ID,
  searchActions,
  searchSourceKey,
  type SearchHit,
  type SearchIndexDocument,
  type SearchIndexMatch,
  type SearchIndexPort,
  type SearchIndexSourceRecord,
  type SearchOpenRequest,
  type SearchOpenResponse,
  type SearchQueryRequest,
  type SearchQueryResponse,
  type SearchRebuildRequest,
  type SearchRebuildResponse,
  type SearchProjectReach,
  type SearchScope,
  type SearchSourceStatus,
  type SearchStatusResponse,
} from "@molis-ai/molis-work-contracts/services/search";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";

/** One trusted way to reach a scope's sources: the calling client and the context to call it with. */
export interface SearchAccess { client: ActionClient; caller: ActionCallContext }
export interface SearchServiceOptions {
  index: SearchIndexPort;
  /**
   * The local person's own access to one scope (a partition, or null for Home-level content such as Shelf). Only the Host supplies it;
   * indexing reads with it, so the index is independent of whoever asks. Throws when the scope is not open.
   */
  indexer(projectId: string | null): Promise<SearchAccess>;
  /** Sources the caller may see as disabled in search status. They provide no readers or indexing authority. */
  disabledSources?(caller: ActionCallContext): readonly (ActionView & { availability: { available: false } })[];
  clock?: () => number;
  /** How long a query waits for sources to catch up before answering with what is indexed. */
  budgetMs?: number;
  /** Delay before a changed source is refreshed in the background. */
  refreshDelayMs?: number;
  /** Scope a scheduled refresh under the same Home as its index, starting at the timer. */
  background?(refresh: () => Promise<void>): Promise<void>;
  /** Whether background refreshes may touch `projectId` now (skips sleeping or single-plugin due-woken partitions). */
  canBackgroundRefresh?(projectId: string | null): boolean;
  /** Projects that still exist in this Home; index rows of any other project are dropped. Null while unknown. */
  knownProjects?(): Promise<readonly string[] | null>;
  /**
   * The project partition that is the person's own space (specs/archive/work-placement): what is in it is personal, so the local
   * person finds it from any project. Only a caller acting as that person (audience `user`) reaches it from elsewhere;
   * agents, workflows and MCP clients of another project do not.
   */
  personalSpace?: typeof PERSONAL_SPACE_PROJECT_ID;
  /**
   * This Home's projects by name, for the local person's `everywhere` scope (BLIND-21). `open`: its partition is open for ordinary work
   * now (not asleep, not woken only for one due entry). Only open ones are searched, each read with the person's own access to it; a
   * closed one is named as not searched and is never opened for a keystroke. The personal space is reached as above, not through this.
   */
  projects?(): Promise<readonly { project_id: string; title: string; open: boolean }[]>;
  onError?(error: unknown, where: string): void;
}

type ProjectCatalog = Awaited<ReturnType<NonNullable<SearchServiceOptions["projects"]>>>;

interface SourceView {
  key: string;
  project_id: string | null;
  view: ActionView;
  reference: ActionReference & { provider_id: string };
  kinds: Map<string, { title: string; surface: string }>;
  announcesChanges: boolean;
}
/** `home`: Home-level content (project_id null: Shelf and the other Home modules), which is in no partition (batch 110).
 *  `elsewhere`: the person's other projects too (`everywhere`). */
type Scoped = { project: boolean; personal: boolean; home: boolean; elsewhere: boolean };
/** Another partition the local person reaches from where they are, read with their own access to it. */
type Reached = { project_id: string; access: SearchAccess; views: readonly ActionView[]; sources: SourceView[] };
/** The local person's access to one scope and its directory, read once per round of syncs. */
type Owner = { access: SearchAccess; views: readonly ActionView[]; observedAt: number };
type IndexDirectory = { sources: readonly SourceView[]; observedAt: number };
type RefreshNotice = { sequence: number; observedAt: number };
const DEFAULT_LIMIT = 20;
const CONTEXT_BATCH = 25;
const SYNC_RESTARTS = 2;
const RETRY_MS = 10_000;

const referenceOf = (view: ActionView) => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
const sameReference = (a: ActionReference, b: ActionReference) => a.capability_id === b.capability_id && a.provider_id === b.provider_id;
const isReader = (view: ActionView) => view.action.input_type === SUBJECT_REFERENCE_TYPE && view.action.output_type === SUBJECT_CONTEXT_TYPE;
const entryKey = (kind: string, id: string) => `${kind}\u0000${id}`;
type SearchFailure = Pick<ActionError, "code" | "text_key" | "text_args">;

/** Indexing runs in the background. Keep the refusal without the source's diagnostic or translated text. */
function searchFailure(error: unknown): SearchFailure {
  if (!(error instanceof ActionError)) return { code: "actions.execution_failed", text_key: "common.error.internal" };
  return { code: error.code, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)], text_args: error.text_args };
}

function failureReason(failure: SearchFailure): string {
  // Search can read its own and shared words. A source's private keys belong to its own dictionary.
  if (failure.text_key && (isSharedRefusalTextKey(failure.text_key) || failure.text_key.startsWith("workbench.search.")
    || failure.text_key.startsWith("workbench.global-search."))) {
    return tryUiText(failure.text_key, failure.text_args) ?? failure.code;
  }
  return tryUiText("workbench.search.error.source-unavailable") ?? failure.code;
}

function hasPendingDocuments(index: SearchIndexPort, sourceKey: string): boolean {
  for (const revision of index.revisions(sourceKey).values()) if (revision === null) return true;
  return false;
}

async function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal | undefined, budgetMs?: number): Promise<T | undefined> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const racers: Promise<T | undefined>[] = [work];
  if (budgetMs !== undefined) {
    racers.push(new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), budgetMs); }));
  }
  if (signal) {
    racers.push(new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    }));
  }
  try {
    const result = await Promise.race(racers);
    signal?.throwIfAborted();
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

function queryAuthority(caller: ActionCallContext, sources: readonly SourceView[], views: readonly ActionView[],
  reached: readonly Reached[], kinds: readonly string[] | undefined,
  report: (error: unknown, where: string) => void) {
  const checks = sources.map(source => {
    // A source of a partition reached from here is checked against that partition's own readers, with the person's access to it.
    const own = reached.find(other => other.sources.some(candidate => candidate.key === source.key)) ?? null;
    const candidates = own ? own.views : views.filter(view => !reached.some(other => other.views.includes(view)));
    const readers = candidates.filter(view => isReader(view) && view.availability.available && view.provider.provider_id === source.reference.provider_id
      && view.action.subject_kinds.some(kind => source.kinds.has(kind) && (!kinds?.length || kinds.includes(kind))))
      .map(view => ({ view, valid: true }));
    return { caller: own?.access.caller ?? caller, source, readers };
  });
  // A reader this caller may not use (any more) is left out of the query: told by the refusal's kind (its own, or the platform table's for a
  // platform code), never by an owner's code. Anything else its check throws ends the query.
  const revokedReader = (error: unknown): error is ActionError => error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "forbidden";
  // Keep only the code from the refusal. The shared key is fixed: no source message, arguments, query or object reaches the outlet.
  const discard = (reader: { view: ActionView; valid: boolean }, error: ActionError) => {
    reader.valid = false;
    report(new ActionError(error.code, "", { text_key: "common.error.forbidden" }), "search.reader:" + (reader.view.provider.plugin_id ?? reader.view.provider.provider_id));
  };
  return {
    validate: async () => {
      for (const check of checks) {
        check.caller.signal?.throwIfAborted(); await check.caller.validate_authority?.(check.source.reference);
        for (const reader of check.readers) {
          try { await check.caller.validate_authority?.(referenceOf(reader.view)); }
          catch (error) { if (!revokedReader(error)) throw error; discard(reader, error); }
        }
      }
    },
    assertCurrent: () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
      for (const check of checks) {
        check.caller.signal?.throwIfAborted(); requireSynchronous(check.caller.assert_authority_current?.(check.source.reference));
        for (const reader of check.readers.filter(reader => reader.valid)) {
          try { requireSynchronous(check.caller.assert_authority_current?.(referenceOf(reader.view))); }
          catch (error) { if (!revokedReader(error)) throw error; discard(reader, error); }
        }
      }
    },
    canRead: (source: SourceView, kind: string, current: readonly ActionView[]) => checks.find(check => check.source.key === source.key)?.readers
      .some(reader => reader.valid && reader.view.action.subject_kinds.includes(kind) && current.some(view => isReader(view)
        && view.action.subject_kinds.includes(kind) && view.availability.available
        && sameReference(referenceOf(view), referenceOf(reader.view)) && view.provider.project_id === reader.view.provider.project_id)) ?? false,
  };
}

function defaultOpen(source: SourceView, kind: string, id: string) {
  const surface = source.kinds.get(kind)?.surface;
  return surface ? { surface, id } : null;
}

function searchHits(matches: readonly SearchIndexMatch[], sources: readonly SourceView[], titles: ReadonlyMap<string, string>): SearchHit[] {
  const byKey = new Map(sources.map(source => [source.key, source]));
  return matches.flatMap(match => {
    const source = byKey.get(match.source_key);
    if (!source) return [];
    const id = source.project_id;
    const partition_label: PartitionLabel | null = id === null ? null : id === PERSONAL_SPACE_PROJECT_ID
      ? { kind: "personal", partition_id: id } : { kind: "project", partition_id: id, title: titles.get(id) ?? id };
    return [{ partition_label, hit_id: encodeSearchHitId({ project_id: source.project_id, provider_id: source.reference.provider_id, capability_id: source.reference.capability_id,
      kind: match.kind, id: match.object_id }), subject: { kind: match.kind, id: match.object_id }, project_id: source.project_id,
      plugin_id: source.view.provider.plugin_id ?? source.reference.provider_id, plugin_title: source.view.provider.title, source: source.reference,
      title: match.title, snippet: match.snippet, highlights: match.highlights, revision: match.revision, updated_at: match.updated_at,
      open: match.open ?? defaultOpen(source, match.kind, match.object_id), locator: match.locator }];
  });
}

/** The owner's complete listing of one entries source, searched for one object; null when the owner no longer lists it. */
async function findEntry(client: ActionClient, caller: ActionCallContext, source: SourceView, kind: string, id: string): Promise<SearchEntry | null> {
  let cursor: string | null = null;
  do {
    const page = await client.invoke(caller, source.reference, { cursor, limit: 500 }) as SearchEntriesPage;
    const found = page.entries.find(entry => entry.subject.kind === kind && entry.subject.id === id);
    if (found) return found;
    cursor = page.next_cursor;
  } while (cursor);
  return null;
}

/** hit_id carries only public identity: scope, provider, source version, kind and object id. */
export function encodeSearchHitId(input: { project_id: string | null; provider_id: string; capability_id: string; kind: string; id: string }): string {
  return JSON.stringify(["search-hit-v1", input.project_id ?? "", input.provider_id, input.capability_id, input.kind, input.id]);
}
export function decodeSearchHitId(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown[];
    if (!Array.isArray(parsed) || parsed.length !== 6 || parsed[0] !== "search-hit-v1" || !parsed.slice(1).every(part => typeof part === "string")) throw new Error();
    const [, project, provider_id, capability_id, kind, id] = parsed as [string, string, string, string, string, string];
    if (!provider_id || !capability_id || !kind || !id) throw new Error();
    return { project_id: project || null, provider_id, capability_id, kind, id };
  } catch { throw new ActionError("actions.input_invalid", "Invalid search hit ID", { text_key: "workbench.search.error.hit-stale" }); }
}


/**
 * The system search (specs/archive/system-search): discovers sources through the shared action directory, keeps the index
 * current against each owner's own versions, and answers queries with only what the caller may read.
 * It never reads a plugin's store; everything goes through the plugin's declared actions.
 */
export class SearchService {
  private readonly clock: () => number;
  private readonly budgetMs: number;
  private readonly refreshDelayMs: number;
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly queuedSync = new Map<string, { source: SourceView; owner: () => Promise<Owner>; notice: RefreshNotice | undefined; promise: Promise<void> }>();
  /** Every announced change gets the next number; a source synced from an earlier number is out of date. */
  private changeSeq = 0;
  /** `${project}|${provider}` → number of the provider's last announced change. */
  private readonly changed = new Map<string, number>();
  private readonly cleared = new Map<string, number>();
  /** source_key → change number current when its last sync started. */
  private readonly syncedSeq = new Map<string, number>();
  /** source_key → whether the index still holds any document awaiting a context retry. */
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

  /** A search invalidation names exactly one provider partition. An equal collection revision already describes the indexed rows. */
  markChanged(providerId: string, projectId: string | null, revision?: string): void {
    if (revision !== undefined) {
      const records = this.options.index.sources({ provider_id: providerId, project_id: projectId }).filter(record => record.provider_id === providerId && record.project_id === projectId);
      if (records.length && records.every(record => record.state === "ready" && !record.error && record.collection_revision === revision && !this.sourceHasPending(record.source_key))) return;
    }
    this.announce(providerId, projectId, false);
  }

  /** Drop indexed entries for a provider immediately when its read scope may have narrowed, then refresh in the background. */
  clearProvider(providerId: string, projectId: string | null): void {
    clearProviderSources(this.options.index, this.cleared, this.syncedSeq, this.pendingSources, this.closed, providerId, projectId, this.changeSeq + 1);
    this.announce(providerId, projectId, false);
  }

  /** Called by the Host when a provider is registered or withdrawn; known sources refresh and gone ones are dropped. */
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
    const observedAt = this.changeSeq;
    const before = await this.callerSources(access, scoped, input);
    const authority = queryAuthority(access.caller, before.visible, before.views, before.reached, input.kinds,
      (error, where) => this.options.onError?.(error, where));
    await this.removeSources(disabledSearchSources(this.options.index, before.all), observedAt);
    await this.catchUp(before.visible, scoped, access.caller, false, before.reached.map(other => other.project_id));
    await authority.validate();
    const catalog = await this.options.projects?.() ?? [];
    const { views, all, visible: current } = await this.callerSources(access, scoped, input, catalog);
    // No await between this original-authority fence and disclosing indexed content/locators (ACA005).
    authority.assertCurrent();
    const projects = before.projects ? { projects: before.projects } : {};
    if (!all.length) return { status: "empty_scope", hits: [], next_cursor: null, sources: [], ...projects };
    const visible = current.filter(source => before.visible.some(original => original.key === source.key));
    const allowed = visible.map(source => ({ source_key: source.key,
      readable_kinds: [...source.kinds.keys()].filter(kind => authority.canRead(source, kind, views)) }));
    const found = this.options.index.search({ query, reader: pageCaller(access.caller), selection: [scoped, [...(input.plugins ?? [])].sort()], sources: allowed, ...(input.kinds?.length ? { kinds: input.kinds } : {}), cursor: input.cursor, limit });
    const hits = searchHits(found.matches, visible, new Map(catalog.map(project => [project.project_id, project.title])));
    const sources = searchStatuses(this.options, all);
    const pending = sources.some(source => source.state === "indexing");
    const degraded = sources.some(source => ["failed", "stale", "unavailable", "indexing"].includes(source.state));
    return { status: !hits.length && pending ? "indexing" : degraded ? "partial" : "complete", hits: hits.slice(0, limit),
      next_cursor: found.next_cursor, sources, ...projects };
  }

  open(access: SearchAccess, input: SearchOpenRequest): Promise<SearchOpenResponse> {
    return openSearchHit(this.options, projectId => this.owner(projectId)(), access, input, sourceKey => this.pendingSources.delete(sourceKey));
  }

  /** Indexed material for a trusted consumer, retaining the original provider revision across its waits. */
  indexedCatalog(access: SearchAccess) {
    const observedAt = this.changeSeq;
    const revisions = new Map(this.changed);
    return authorizedSearchCatalog(this.options.index, access, this.options.onError, source => {
      const projectId = source.view.provider.project_id ?? null, providerId = source.reference.provider_id;
      const key = `${projectId ?? ""}|${providerId}`, revision = revisions.get(key);
      return () => {
        if (this.closed
          || registrationAfter(this.registrations, projectId, providerId, observedAt)
          || clearedSequence(this.cleared, projectId, providerId) > observedAt) {
          throw new ActionError("actions.forbidden", "Source changed during organization", { text_key: "workbench.knowledge.error.source-changed" });
        }
        if (this.changed.get(key) !== revision) {
          throw new ActionError("knowledge.source_changed", "Source changed during organization", { kind: "conflict", text_key: "workbench.knowledge.error.source-changed" });
        }
      };
    });
  }

  async status(access: SearchAccess, input: { scope?: SearchScope }): Promise<SearchStatusResponse> {
    return { sources: searchStatuses(this.options, (await this.callerSources(access, searchScope(access.caller, input.scope))).all) };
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
    const validate = async () => {
      assertCurrent();
      if (beforeEffect) await beforeEffect();
      else await caller.validate_authority?.(rebuildRef);
      assertCurrent();
    };
    assertCurrent();
    const scoped = searchScope(caller, input.scope);
    const { all: sources, visible, reached } = await this.callerSources(access, scoped);
    await validate();
    const pending = sources.flatMap(source => {
      const running = this.inflight.get(source.key);
      return running ? [running.catch(() => undefined)] : [];
    });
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

  /** Project deletion: the index keeps nothing of it. */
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
    // A sync waiting on a closing project must not hold the Host's shutdown; its next write fails and is dropped.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...this.inflight.values()]), new Promise<void>(resolve => { timer = setTimeout(resolve, 3_000); })]);
    clearTimeout(timer);
  }

  private sourcesForStatus(views: readonly ActionView[], caller: ActionCallContext): SourceView[] {
    return entrySources([...views, ...(this.options.disabledSources?.(caller) ?? [])], caller);
  }

  /** Another partition read with the local person's own access to it; null when it cannot be reached now. */
  private async reach(projectId: string): Promise<Reached | null> {
    try {
      const { access: own, views } = await this.owner(projectId)();
      return { project_id: projectId, access: own, views, sources: this.sourcesForStatus(views, own.caller).filter(source => source.project_id === projectId) };
    } catch { return null; }
  }

  /**
   * The partitions the caller reaches beyond its own, for the local person only: the personal space when personal content is in scope, and
   * with `everywhere` each other open project (a closed one is listed as not searched, never opened for this). `projects` names every
   * other project for `everywhere`, and is absent otherwise.
   */
  private async reachedFrom(access: SearchAccess, scoped: Scoped, catalog?: ProjectCatalog): Promise<{ reached: Reached[]; projects?: SearchProjectReach[] }> {
    const space = this.options.personalSpace, caller = access.caller;
    const personal = space && scoped.personal && caller.project_id !== space && caller.audience === "user" && isDirectHuman(caller) ? await this.reach(space) : null;
    const reached = personal ? [personal] : [];
    if (!scoped.elsewhere) return { reached };
    const others = (catalog ?? await this.options.projects?.() ?? []).filter(project => project.project_id !== caller.project_id && project.project_id !== space);
    const found = await Promise.all(others.map(project => project.open ? this.reach(project.project_id) : null));
    for (const other of found) if (other) reached.push(other);
    return { reached, projects: others.map((project, at) => ({ project_id: project.project_id, title: project.title, searched: Boolean(found[at]) })) };
  }

  /** The caller's sources in scope, from its catalog as it is now (with the partitions it reaches, for the local person), narrowed by a query's filters. */
  private async callerSources(access: SearchAccess, scoped: Scoped, input?: SearchQueryRequest, catalog?: ProjectCatalog) {
    const views = await access.client.discover(access.caller), { reached, projects } = await this.reachedFrom(access, scoped, catalog);
    const all = [...this.sourcesForStatus(views, access.caller), ...reached.flatMap(other => other.sources)].filter(source => inSearchScope(source, scoped, this.options.personalSpace)
      && (!input?.plugins?.length || input.plugins.includes(source.view.provider.plugin_id ?? source.reference.provider_id))
      && (!input?.kinds?.length || [...source.kinds.keys()].some(kind => input.kinds!.includes(kind))));
    return { views: [...views, ...reached.flatMap(other => other.views)], reached, ...(projects ? { projects } : {}), all,
      visible: all.filter(source => source.view.availability.available) };
  }

  /** A directory may retire a source only while its registration is still the one it observed. */
  private async removeSources(records: readonly SearchIndexSourceRecord[], observedAt: number): Promise<void> {
    for (const record of records) {
      const replaced = () => registrationAfter(this.registrations, record.project_id, record.provider_id, observedAt);
      if (replaced()) continue;
      await this.inflight.get(record.source_key)?.catch(() => undefined);
      if (this.closed) return;
      if (!replaced()) {
        this.pendingSources.delete(record.source_key);
        this.options.index.removeSource(record.source_key);
      }
    }
  }

  /** Sources the owner no longer has (uninstalled, upgraded to another version) leave the index. */
  private async reconcile(projectId: string | null, directory?: IndexDirectory): Promise<void> {
    const scope = projectId ?? "";
    const last = this.reconciled.get(scope) ?? 0;
    if (!directory && this.clock() - last < 30_000) return;
    this.reconciled.set(scope, this.clock());
    directory ??= indexDirectory(await this.owner(projectId)(), projectId);
    const current = new Set(directory.sources.map(source => source.key));
    await this.removeSources(this.options.index.sources({ project_id: projectId }).filter(record => record.project_id === projectId && !current.has(record.source_key)), directory.observedAt);
    if (this.closed || projectId !== null) return;
    // A deleted project leaves nothing behind, whichever entry deleted it.
    const projects = await this.options.knownProjects?.();
    if (this.closed || !projects) return;
    const existing = new Set(projects);
    for (const stale of new Set(this.options.index.sources().map(record => record.project_id).filter((id): id is string => !!id && !existing.has(id)))) {
      this.removeProject(stale);
    }
  }

  /* ---------------- freshness ---------------- */

  private sourceHasPending(sourceKey: string): boolean {
    const cached = this.pendingSources.get(sourceKey);
    if (cached !== undefined) return cached;
    const pending = hasPendingDocuments(this.options.index, sourceKey);
    this.pendingSources.set(sourceKey, pending);
    return pending;
  }

  private needsSync(source: SourceView, record: SearchIndexSourceRecord | null): boolean {
    if (!record) return true;
    const changed = this.changed.get(`${source.project_id ?? ""}|${source.reference.provider_id}`);
    if (changed !== undefined && changed > (this.syncedSeq.get(source.key) ?? 0)) return true;
    const checked = record.checked_at ?? 0;
    if (record.error) return this.clock() - checked >= RETRY_MS;
    if (record.state !== "ready" || record.collection_revision === null || !source.announcesChanges) return true;
    return this.sourceHasPending(source.key) && this.clock() - checked >= RETRY_MS;
  }

  private owner(projectId: string | null): () => Promise<Owner> {
    return indexOwner(this.options, projectId, () => this.changeSeq);
  }

  /** Bring the caller's sources current within the query's budget; what does not finish continues in the background. */
  private async catchUp(sources: readonly SourceView[], scoped: Scoped, caller: ActionCallContext, force = false, alsoProjects: readonly string[] = []): Promise<void> {
    caller.signal?.throwIfAborted();
    const reconciling = [
      ...(scoped.project && caller.project_id ? [this.reconcile(caller.project_id)] : []),
      ...(scoped.personal ? [this.reconcile(null)] : []),
      ...alsoProjects.map(projectId => this.reconcile(projectId)),
    ].map(promise => promise.catch(error => this.options.onError?.(error, "search.reconcile")));
    const owners = new Map<string, () => Promise<Owner>>();
    const ownerFor = (projectId: string | null) => { const key = projectId ?? ""; if (!owners.has(key)) owners.set(key, this.owner(projectId)); return owners.get(key)!; };
    const work = sources.filter(source => force || this.needsSync(source, this.options.index.source(source.key))).map(source => this.sync(source, ownerFor(source.project_id), undefined, force));
    if (!work.length && !reconciling.length) return;
    await raceWithAbort(Promise.allSettled([...work, ...reconciling]), caller.signal, this.budgetMs);
  }

  private scheduleRefresh(providerId: string, projectId: string | null, sequence: number): void {
    // The dirty sequence survives sleep. Opening the project will perform the pending refresh.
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

  /** Only providers already represented in the index are refreshed in the background. */
  private async refreshKnown(pending: ProviderSequences): Promise<void> {
    const candidates = [...pending.keys()].flatMap(scope => this.closed || this.options.canBackgroundRefresh?.(scope) === false
      ? [] : this.options.index.sources({ project_id: scope }));
    const scopes = refreshScopes(candidates, pending);
    await Promise.all([...scopes].map(([scope, providers]) => queueScopeRefresh(this.refreshingScopes, scope, async () => {
      const allowed = () => !this.closed && (this.options.canBackgroundRefresh?.(scope) ?? true);
      if (!allowed()) return;
      try {
        const observedAt = this.changeSeq;
        const access = await this.options.indexer(scope);
        // Discovery can start providers. The project may have gone idle while obtaining the caller.
        if (!allowed()) return;
        const views = await access.client.discover(access.caller);
        if (!allowed()) return;
        const snapshot = { access, views, observedAt };
        const owner = async () => snapshot;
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
    if (notice && (this.closed || registrationAfter(this.registrations, source.project_id, source.reference.provider_id, notice.observedAt))) return Promise.resolve();
    const running = this.inflight.get(source.key);
    const wanted = Math.max(notice?.sequence ?? 0, clearedSequence(this.cleared, source.project_id, source.reference.provider_id));
    if (running) {
      if (!wanted || (this.syncedSeq.get(source.key) ?? 0) >= wanted) return running;
      const queued = this.queuedSync.get(source.key);
      if (queued) {
        if (!queued.notice || (notice && notice.sequence > queued.notice.sequence)) {
          queued.source = source;
          queued.owner = owner;
          queued.notice = notice;
        }
        return queued.promise;
      }
      const entry: { source: SourceView; owner: () => Promise<Owner>; notice: RefreshNotice | undefined; promise: Promise<void> } = {
        source, owner, notice, promise: Promise.resolve(),
      };
      entry.promise = running.catch(() => undefined).then(() => {
        if (this.queuedSync.get(source.key) === entry) this.queuedSync.delete(source.key);
        return this.sync(entry.source, entry.owner, entry.notice);
      });
      this.queuedSync.set(source.key, entry);
      return entry.promise;
    }
    const changed = this.changed.get(`${source.project_id ?? ""}|${source.reference.provider_id}`);
    const retryPendingNow = force || Boolean(notice) || (changed !== undefined && changed > (this.syncedSeq.get(source.key) ?? 0));
    const task = this.runSync(source, owner, retryPendingNow).catch(error => this.options.onError?.(error, "search.sync")).finally(() => {
      if (this.inflight.get(source.key) === task) this.inflight.delete(source.key);
    });
    this.inflight.set(source.key, task);
    return task;
  }

  private runSync(source: SourceView, ownerOf: () => Promise<Owner>, retryPendingNow: boolean): Promise<void> {
    return syncSearchSource(this.options, {
      syncedSeq: this.syncedSeq, changeSeq: () => this.changeSeq, isClosed: () => this.closed,
      clearedAfter: (projectId, providerId, seq) => clearedSequence(this.cleared, projectId, providerId) > seq,
      setPending: (sourceKey, pending) => {
        if (pending === null) this.pendingSources.delete(sourceKey);
        else this.pendingSources.set(sourceKey, pending);
      },
    }, () => this.clock(), source, ownerOf, retryPendingNow);
  }
}

/** Open a hit against its current owner; an unavailable reader is not proof that the object is gone. */
async function openSearchHit(options: Pick<SearchServiceOptions, "index" | "personalSpace">, owner: (projectId: string) => Promise<Owner>,
  access: SearchAccess, input: SearchOpenRequest, onRemove?: (sourceKey: string) => void): Promise<SearchOpenResponse> {
  const hit = decodeSearchHitId(input.hit_id);
  const hit_id = input.hit_id;
  const otherProject = (): SearchOpenResponse => ({ state: "unavailable", hit_id, reason: tryUiText("workbench.search.error.other-project") ?? "actions.forbidden" });
  // A plugin opens only what its own space holds (batch 113 P3), as `searchScope` keeps its query there.
  if (access.caller.audience === "plugin" && hit.project_id !== access.caller.project_id) return otherProject();
  if (hit.project_id && hit.project_id !== access.caller.project_id) {
    // The person's own space answers them from any project, and so does every other project of this Home when the person acts directly
    // (BLIND-21), each read with the person's own access to it (its owner refuses a project that is not open). Nothing of another project
    // answers anyone else.
    const reachable = access.caller.audience === "user" && isDirectHuman(access.caller);
    if (!reachable) return otherProject();
    const signal = access.caller.signal;
    try {
      const own = (await owner(hit.project_id)).access;
      access = { ...own, caller: { ...own.caller, signal: signal && own.caller.signal ? AbortSignal.any([signal, own.caller.signal]) : signal ?? own.caller.signal } };
    } catch (error) { signal?.throwIfAborted(); return { state: "unavailable", hit_id, reason: failureReason(searchFailure(error)) }; }
  }
  const views = await access.client.discover(access.caller);
  const source = entrySources(views, access.caller).find(candidate => candidate.project_id === hit.project_id && sameReference(candidate.reference, hit));
  if (!source) return { state: "unavailable", hit_id, reason: tryUiText("workbench.search.error.source-unavailable") ?? "actions.source_unavailable" };
  if (!source.view.availability.available) return { state: "unavailable", hit_id, reason: failureReason(source.view.availability) };
  if (!source.kinds.has(hit.kind)) return { state: "unavailable", hit_id, reason: tryUiText("workbench.search.error.kind-removed") ?? "actions.subject_unavailable" };
  const origin = { ...searchActions.open, provider_id: SEARCH_PROVIDER_ID };
  const nested = retainActionAuthority(access.caller, origin);
  const reader = views.find(view => isReader(view) && view.availability.available && view.provider.provider_id === hit.provider_id && view.action.subject_kinds.includes(hit.kind));
  const indexed = options.index.document(source.key, hit.kind, hit.id);
  // Set when the reader failed. Whatever the error was (its code, a plugin's plain Error, its wording), that alone does not say the
  // object is gone: a locked document or a version kept only as a file is refused too while the owner still lists it.
  let refusal: string | null = null;
  if (reader) {
    try {
      const context = await access.client.invoke(nested, referenceOf(reader), { subject_id: hit.id }) as ActionSubjectContext & { open?: { surface: string; id: string } };
      if (context.subject.kind !== hit.kind || context.subject.id !== hit.id) return { state: "unavailable", hit_id, reason: tryUiText("workbench.search.error.result-changed") ?? "actions.subject_mismatch" };
      return { state: "ok", hit_id, subject: context.subject, open: context.open ?? indexed?.open ?? defaultOpen(source, hit.kind, hit.id), title: context.title, revision: context.revision };
    } catch (error) {
      access.caller.signal?.throwIfAborted();
      refusal = failureReason(searchFailure(error));
      // A permission/forbidden refusal never means the object was deleted:
      // never fall through to findEntry and prune the shared index or falsely report "missing".
      if (isPermissionRefusal(error)) return { state: "unavailable", hit_id, reason: refusal };
    }
  }
  // Gone is decided by the owner's own complete listing (the caller's authority), the same rule indexing follows.
  let entry: SearchEntry | null;
  try { entry = await findEntry(access.client, nested, source, hit.kind, hit.id); }
  catch (error) {
    access.caller.signal?.throwIfAborted();
    if (refusal === null) throw error;
    return { state: "unavailable", hit_id, reason: refusal };
  }
  access.caller.signal?.throwIfAborted();
  if (!entry) {
    options.index.remove(source.key, [{ kind: hit.kind, object_id: hit.id }]);
    onRemove?.(source.key);
    return { state: "missing", hit_id, reason: refusal === null
      ? tryUiText("workbench.search.error.deleted") ?? "actions.missing"
      : tryUiText("workbench.search.error.deleted-or-archived") ?? "actions.subject_unavailable" };
  }
  if (refusal !== null) return { state: "unavailable", hit_id, reason: refusal };
  return { state: "ok", hit_id, subject: entry.subject, open: entry.open ?? defaultOpen(source, hit.kind, hit.id), title: entry.title, revision: entry.revision };
}

function isPermissionRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { kind?: unknown; code?: unknown };
  if (candidate.kind === "forbidden") return true;
  if (typeof candidate.code !== "string") return false;
  if (platformErrorKind(candidate.code) === "forbidden") return true;
  return candidate.code.endsWith(".forbidden") || candidate.code.endsWith(".denied") || candidate.code.endsWith(".unauthorized");
}

type ProviderSequences = Map<string | null, Map<string, number>>;

function clearedSequence(cleared: ReadonlyMap<string, number>, projectId: string | null, providerId: string): number {
  return Math.max(cleared.get(`${projectId ?? ""}|${providerId}`) ?? 0, cleared.get(`|${providerId}`) ?? 0);
}

function clearProviderSources(index: SearchIndexPort, cleared: Map<string, number>, syncedSeq: Map<string, number>,
  pendingSources: Map<string, boolean>, closed: boolean, providerId: string, projectId: string | null, sequence: number): void {
  if (closed || providerId === SEARCH_PROVIDER_ID) return;
  cleared.set(`${projectId ?? ""}|${providerId}`, sequence);
  for (const record of index.sources({ provider_id: providerId })) {
    if (record.provider_id === providerId && (projectId === null || record.project_id === projectId)) {
      index.removeSource(record.source_key);
      syncedSeq.delete(record.source_key);
      pendingSources.delete(record.source_key);
    }
  }
}

function setProviderSequence(scopes: ProviderSequences, scope: string | null, provider: string, sequence: number): void {
  const providers = scopes.get(scope) ?? new Map<string, number>();
  providers.set(provider, sequence);
  scopes.set(scope, providers);
}

function registrationAfter(registrations: ProviderSequences, scope: string | null, provider: string, observedAt: number): boolean {
  return (registrations.get(scope)?.get(provider) ?? 0) > observedAt || (registrations.get(null)?.get(provider) ?? 0) > observedAt;
}

function indexOwner(options: SearchServiceOptions, scope: string | null, sequence: () => number): () => Promise<Owner> {
  let pending: Promise<Owner> | undefined;
  return () => pending ??= (async () => {
    const observedAt = sequence();
    const access = await options.indexer(scope);
    return { access, views: await access.client.discover(access.caller), observedAt };
  })();
}

function indexDirectory(owner: Owner, scope: string | null): IndexDirectory {
  const sources = entrySources(owner.views, owner.access.caller).filter(source => source.project_id === scope);
  return { sources, observedAt: owner.observedAt };
}

/** A plugin turned off in this project keeps nothing in the index; turned back on, it is indexed again. */
function disabledSearchSources(index: SearchIndexPort, sources: readonly SourceView[]): SearchIndexSourceRecord[] {
  return sources.flatMap(source => {
    const state = source.view.availability;
    if (state.available || state.code !== "actions.plugin_disabled") return [];
    const record = index.source(source.key);
    return record ? [record] : [];
  });
}

/** Independent scopes can proceed while the next window for the same scope waits for its prior sync and cleanup. */
function queueScopeRefresh(active: Map<string | null, Promise<void>>, scope: string | null, run: () => Promise<void>): Promise<void> {
  const prior = active.get(scope);
  const task = (prior ? prior.then(run, run) : run()).finally(() => {
    if (active.get(scope) === task) active.delete(scope);
  });
  active.set(scope, task);
  return task;
}

/** Refresh only already indexed slices in the partition named by the event. */
function refreshScopes(records: readonly SearchIndexSourceRecord[], pending: ProviderSequences): ProviderSequences {
  const scopes: ProviderSequences = new Map();
  for (const { project_id: project, provider_id: provider } of records) {
    const sequence = pending.get(project)?.get(provider);
    if (sequence) setProviderSequence(scopes, project, provider, sequence);
  }
  return scopes;
}

export { searchActions, SEARCH_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/search";
export { confirmReferences, findReferenceCandidates, readReferences, type ReferenceAccess } from "./references.js";

/** A project-only view of indexed material under the caller's original source and reader authority. */
async function authorizedSearchCatalog(index: Pick<SearchIndexPort, "sources" | "catalog" | "document">, access: SearchAccess,
  onError: SearchServiceOptions["onError"], capture: (source: SourceView) => () => void) {
  const project = access.caller.project_id;
  if (!project) throw new ActionError("actions.scope_mismatch", "Search catalog requires a project", { text_key: "common.error.forbidden" });
  const views = await access.client.discover(access.caller);
  const before = entrySources(views, access.caller).filter(source => source.project_id === project && source.view.availability.available);
  const authority = queryAuthority(access.caller, before, views, [], undefined, (error, where) => onError?.(error, where));
  const fences = before.map(capture);
  const assertCurrent = () => { authority.assertCurrent(); for (const fence of fences) fence(); };
  await authority.validate();
  const currentViews = await access.client.discover(access.caller);
  assertCurrent();
  const current = entrySources(currentViews, access.caller).filter(source => source.project_id === project && source.view.availability.available
    && before.some(original => original.key === source.key));
  // A completed listing sets synced_at even when one unreadable body keeps the collection revision null for retry.
  const sources = index.sources({ project_id: project }).filter(source => source.project_id === project && source.state === "ready" && !source.error
    && source.synced_at !== null && current.some(live => live.key === source.source_key));
  const readable = (sourceKey: string, kind: string) => {
    const source = current.find(source => source.key === sourceKey);
    return source && sources.some(record => record.source_key === source.key) && source.kinds.has(kind) ? source : null;
  };
  // Metadata pages keep the raw cursor even when every entry on a page is hidden.
  return { sources: () => { assertCurrent(); return sources; }, assertCurrent,
    /**
     * Sources the owner lists now whose complete pass the index does not hold: never listed yet (an empty index after a Home
     * restore or a rebuild), still on their first pass, or failed since. What the catalog lacks from them says nothing about
     * what their owner removed.
     */
    unsettled: () => { assertCurrent(); return current.filter(live => !sources.some(record => record.source_key === live.key)).map(live => live.key); },
    get views() { assertCurrent(); return currentViews; },
    catalog: (projectId: string, cursor?: string) => {
      assertCurrent();
      if (projectId !== project) return { entries: [], next_cursor: null };
      const page = index.catalog(projectId, cursor, pageCaller(access.caller));
      return { ...page, entries: page.entries.flatMap(document => {
        const source = readable(document.source_key, document.kind);
        if (!source) return [];
        return [{ ...document, ...(authority.canRead(source, document.kind, currentViews) ? {} : { content_chars: 0, has_content: false, content_policy: "summary" as const }) }];
      }) };
    },
    document: (sourceKey: string, kind: string, objectId: string) => {
      assertCurrent();
      const source = readable(sourceKey, kind);
      if (!source || !authority.canRead(source, kind, currentViews)) return null;
      const document = index.document(sourceKey, kind, objectId); assertCurrent(); return document;
    },
  };
}

function entrySources(views: readonly ActionView[], caller: ActionCallContext): SourceView[] {
  return views.filter(view => isSearchEntriesSource(view.action) && view.action.search_source?.kinds.length).map(view => {
    // A registration bound to a project serves that project; a Home registration of a project action serves the caller's project.
    const project_id = view.provider.project_id ?? (view.action.scope === "project" ? caller.project_id : null);
    const reference = referenceOf(view);
    return { key: searchSourceKey({ project_id, ...reference }), project_id, view, reference,
      // A Home registration projecting a project action has no installation in that partition to announce a change.
      announcesChanges: (view.provider.project_id ?? null) === project_id && Boolean(view.action.search_source?.refresh
        || views.some(action => action.provider.provider_id === view.provider.provider_id && action.provider.project_id === view.provider.project_id
          && action.operation === "command" && action.action.invalidates?.includes("search"))),
      kinds: new Map(view.action.search_source!.kinds.map(entry => [entry.kind, { title: entry.title, surface: entry.surface }])) };
  });
}

/* ---------------- sources ---------------- */
function searchScope(caller: ActionCallContext, scope: SearchScope | undefined): Scoped {
  const chosen = scope ?? "all";
  if (chosen === "project" && !caller.project_id) throw new ActionError("actions.project_required", "Project search requires an open project", { text_key: "workbench.search.error.project-required" });
  // Every project of this Home is the person's own reach from ⌘K, and only theirs: an agent, workflow, MCP client, plugin page or
  // background task keeps the scopes it had (C-11).
  if (chosen === "everywhere" && !(caller.audience === "user" && isDirectHuman(caller))) throw new ActionError("actions.forbidden", "Cross-project search requires the direct user", { text_key: "workbench.search.error.person-only" });
  // A plugin works in the one space it runs in: it searches that space only, never the person's Home-wide content (batch 113 P3).
  const own = chosen !== "project" && caller.audience !== "plugin";
  return { project: chosen !== "personal" && !!caller.project_id, personal: own, home: own, elsewhere: chosen === "everywhere" };
}

function inSearchScope(source: SourceView, scoped: Scoped, personalSpace: string | undefined): boolean {
  // The personal space is a project partition, but what is in it is the person's own.
  if (source.project_id && source.project_id === personalSpace) return scoped.personal || scoped.project;
  // Home-level content (null) is in no partition: it is searched under its own `home` flag, never read as "personal".
  if (source.project_id === null) return scoped.home;
  // Another project's sources are only listed at all when the person reached it (`everywhere`).
  return scoped.project || scoped.elsewhere;
}


async function readSearchDocument(source: SourceView, entry: SearchEntry, reader: ActionReference | undefined, owner: SearchAccess, nested: ActionCallContext): Promise<SearchIndexDocument> {
  const base: SearchIndexDocument = { source_key: source.key, kind: entry.subject.kind, object_id: entry.subject.id, project_id: source.project_id, revision: entry.revision,
    title: entry.title, summary: entry.summary, content: "", updated_at: entry.updated_at, open: entry.open ?? defaultOpen(source, entry.subject.kind, entry.subject.id),
    content_policy: "summary" };
  if (entry.content !== "context" || !reader) return base;
  try {
    const context = await readSubjectContext(owner.client, nested, entry.subject, reader);
    return { ...base, content: context.content, content_policy: "context", ...(context.truncated ? { content_truncated: true } : {}) };
  } catch {
    // Unreadable now (archived, locked): index what the listing allowed; the object stays findable by title.
    return { ...base, context_pending: true };
  }
}


function searchStatuses(options: SearchServiceOptions, sources: readonly SourceView[]): SearchSourceStatus[] {
  return sources.map(source => {
    const record = options.index.source(source.key);
    const base = { plugin_id: source.view.provider.plugin_id ?? source.reference.provider_id, title: source.view.provider.title,
      // Each source names where its content lives (batch 110): the personal space is a partition of its own, and Home-level content
      // (null) is the Home's, never "personal".
      scope: source.project_id === null ? "home" as const : source.project_id === options.personalSpace ? "personal" as const : "project" as const, indexed_at: record?.synced_at ? new Date(record.synced_at).toISOString() : null,
      entries: record ? options.index.count(source.key) : 0 };
    const availability = source.view.availability;
    if (!availability.available) return { ...base, state: availability.code === "actions.plugin_disabled" ? "disabled" as const : "unavailable" as const, reason: failureReason(availability), entries: 0 };
    const reason = record?.error ? failureReason(JSON.parse(record.error)) : null;
    if (!record || record.state !== "ready") return { ...base, state: record?.state === "failed" ? "failed" as const : "indexing" as const, reason };
    if (record.error) return { ...base, state: "stale" as const, reason };
    return { ...base, state: "ready" as const, reason: null };
  });
}


async function syncSearchSource(
  options: SearchServiceOptions,
  state: {
    syncedSeq: Map<string, number>;
    changeSeq(): number;
    isClosed(): boolean;
    clearedAfter(projectId: string | null, providerId: string, seq: number): boolean;
    setPending(sourceKey: string, pending: boolean | null): void;
  },
  clock: () => number,
  source: SourceView,
  ownerOf: () => Promise<Owner>,
  retryPendingNow: boolean,
): Promise<void> {
  const index = options.index;
  const previous = index.source(source.key);
  const base: SearchIndexSourceRecord = previous ?? { source_key: source.key, project_id: source.project_id, provider_id: source.reference.provider_id,
    capability_id: source.reference.capability_id, plugin_id: source.view.provider.plugin_id ?? source.reference.provider_id,
    title: source.view.provider.title, collection_revision: null, state: "indexing", error: null, synced_at: null, checked_at: null };
  const startedAt = clock();
  const beganSeq = state.changeSeq();
  state.syncedSeq.set(source.key, beganSeq);
  const isCleared = () => state.clearedAfter(source.project_id, source.reference.provider_id, beganSeq);
  const save = (patch: Partial<SearchIndexSourceRecord>) => index.saveSource({ ...base, plugin_id: source.view.provider.plugin_id ?? source.reference.provider_id,
    title: source.view.provider.title, ...patch });
  if (!previous) save({});
  try {
    const { access: owner, views } = await ownerOf();
    const live = views.find(view => sameReference(referenceOf(view), source.reference) && (view.provider.project_id ?? null) === (source.view.provider.project_id ?? null));
    if (!live) throw new ActionError("actions.missing", "Source withdrawn from this project", { text_key: "workbench.search.error.source-removed" });
    if (!live.availability.available) throw actionErrorFromAvailability(live.availability);
    const nested = retainActionAuthority(owner.caller, source.reference);
    const readers = new Map<string, ActionReference>();
    for (const view of views) if (isReader(view) && view.availability.available && view.provider.provider_id === source.reference.provider_id) {
      for (const kind of view.action.subject_kinds) if (!readers.has(kind)) readers.set(kind, referenceOf(view));
    }
    const list = (cursor: string | null) => owner.client.invoke(nested, source.reference, { cursor, limit: 500 }) as Promise<SearchEntriesPage>;
    let first = await list(null);
    if (isCleared()) return;
    if (first.collection_revision !== undefined && previous?.state === "ready" && !previous.error && previous.collection_revision === first.collection_revision) {
      const known = index.revisions(source.key);
      const pendingKeys = [...known.entries()].filter(([, revision]) => revision === null).map(([key]) => key);
      if (!pendingKeys.length) {
        state.setPending(source.key, false);
        save({ checked_at: startedAt });
        return;
      }
      const due = retryPendingNow || previous.checked_at == null || startedAt - previous.checked_at >= RETRY_MS;
      if (!due) {
        // Keep previous.checked_at so non-announcing sources still reach RETRY_MS instead of sliding backoff forever.
        state.setPending(source.key, true);
        return;
      }
      let stillPending = false;
      for (let at = 0; at < pendingKeys.length; at += CONTEXT_BATCH) {
        if (state.isClosed()) throw new ActionError("search.closed", "Search service closed", { text_key: "workbench.global-search.search-unavailable-right-now-try-again-shortly" });
        if (isCleared()) return;
        const batch = pendingKeys.slice(at, at + CONTEXT_BATCH);
        const documents = (await Promise.all(batch.map(async key => {
          const [kind, object_id] = key.split("\u0000") as [string, string];
          const stored = index.document(source.key, kind, object_id);
          if (!stored) return null;
          const reader = readers.get(kind);
          if (!reader) return { ...stored, content: "", content_policy: "summary" as const };
          try {
            const context = await readSubjectContext(owner.client, nested, { kind, id: object_id }, reader);
            return { ...stored, content: context.content, content_policy: "context" as const, ...(context.truncated ? { content_truncated: true as const } : {}) };
          } catch {
            return { ...stored, content: "", content_policy: "summary" as const, context_pending: true as const };
          }
        }))).filter((doc): doc is SearchIndexDocument => doc !== null);
        if (isCleared()) return;
        if (documents.some(document => document.context_pending)) stillPending = true;
        if (documents.length) index.upsert(documents);
      }
      if (isCleared()) return;
      state.setPending(source.key, stillPending);
      save({ checked_at: startedAt, ...(stillPending ? {} : { synced_at: clock() }) });
      return;
    }
    let entries: SearchEntry[] = [];
    for (let attempt = 0; ; attempt += 1) {
      entries = [...first.entries];
      let page = first, moved = false;
      while (page.next_cursor) {
        page = await list(page.next_cursor);
        if (isCleared()) return;
        if (page.collection_revision !== first.collection_revision) { moved = true; break; }
        entries.push(...page.entries);
      }
      if (!moved) break;
      // The collection changed while it was being listed: start over from the new revision.
      if (attempt >= SYNC_RESTARTS) throw new ActionError("search.source_moving", "Source kept changing during indexing", { text_key: "workbench.search.error.source-changing" });
      first = await list(null);
      if (isCleared()) return;
    }
    const seen = new Map<string, SearchEntry>();
    for (const entry of entries) {
      if (!source.kinds.has(entry.subject.kind)) throw new ActionError("search.entry_invalid", "Search source returned an undeclared subject kind", { text_key: "common.error.invalid" });
      const key = entryKey(entry.subject.kind, entry.subject.id);
      if (seen.has(key)) throw new ActionError("search.entry_invalid", "Search source returned a duplicate entry", { text_key: "common.error.invalid" });
      seen.set(key, entry);
    }
    const known = index.revisions(source.key);
    const changed = [...seen.values()].filter(entry => known.get(entryKey(entry.subject.kind, entry.subject.id)) !== entry.revision);
    let pending = false;
    for (let at = 0; at < changed.length; at += CONTEXT_BATCH) {
      if (state.isClosed()) throw new ActionError("search.closed", "Search service closed", { text_key: "workbench.global-search.search-unavailable-right-now-try-again-shortly" });
      if (isCleared()) return;
      const batch = changed.slice(at, at + CONTEXT_BATCH);
      const documents = await Promise.all(batch.map(entry => readSearchDocument(source, entry, readers.get(entry.subject.kind), owner, nested)));
      if (isCleared()) return;
      if (documents.some(document => document.context_pending)) pending = true;
      index.upsert(documents);
    }
    if (isCleared()) return;
    const removed = [...known.keys()].filter(key => !seen.has(key)).map(key => {
      const [kind, object_id] = key.split("\u0000") as [string, string];
      return { kind, object_id };
    });
    if (removed.length) index.remove(source.key, removed);
    state.setPending(source.key, pending);
    // Keep collection_revision even when individual documents are context-pending, so healthy siblings stay visible in catalog() and Knowledge organizing.
    save({ collection_revision: first.collection_revision ?? null, state: "ready", error: null, synced_at: clock(), checked_at: startedAt });
  } catch (error) {
    if (isCleared()) return;
    state.setPending(source.key, null);
    // Keep what was indexed; removals wait for a complete pass. The next query retries after a pause.
    save({ state: previous?.collection_revision ? "ready" : "failed", error: JSON.stringify(searchFailure(error)), checked_at: startedAt });
    throw error;
  }
}

export { OverviewService, overviewReach, overviewReaderKind, type OverviewGrant, type OverviewLibrary, type OverviewReach, type OverviewServiceOptions } from "./overview.js";
export { openTextSearchIndex, type TextSearchIndexOptions } from "./text-index-store.js";
export { openOverviewIndex, type PartitionRootOf } from "./overview-index.js";

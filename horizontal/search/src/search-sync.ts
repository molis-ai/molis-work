import { PERSONAL_SPACE_PROJECT_ID, type PartitionLabel } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionErrorKind, actionReferenceOf, pageCaller, readSubjectContext, sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import {
  ACTION_ERROR_TEXT_KEYS, ActionError, actionErrorFromAvailability, answersModel, isSharedRefusalTextKey, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE,
  isSearchEntriesSource, platformErrorKind, retainActionAuthority, requireSynchronous,
  type ActionCallContext, type ActionClient, type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView,
  type SearchEntriesPage, type SearchEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  SEARCH_PROVIDER_ID, searchActions, searchSourceKey,
  type SearchHit, type SearchIndexDocument, type SearchIndexMatch, type SearchIndexPort, type SearchIndexSourceRecord,
  type SearchOpenRequest, type SearchOpenResponse, type SearchProjectReach, type SearchQueryRequest, type SearchScope, type SearchSourceStatus,
} from "@molis-ai/molis-work-contracts/services/search";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";

export interface SearchAccess { client: ActionClient; caller: ActionCallContext }
export interface SearchServiceOptions {
  index: SearchIndexPort;
  indexer(projectId: string | null): Promise<SearchAccess>;
  disabledSources?(caller: ActionCallContext): readonly (ActionView & { availability: { available: false } })[];
  clock?: () => number;
  budgetMs?: number;
  refreshDelayMs?: number;
  background?(refresh: () => Promise<void>): Promise<void>;
  canBackgroundRefresh?(projectId: string | null): boolean;
  knownProjects?(): Promise<readonly string[] | null>;
  personalSpace?: typeof PERSONAL_SPACE_PROJECT_ID;
  projects?(): Promise<readonly { project_id: string; title: string; open: boolean }[]>;
  /** Whether a fixed version tells of something this caller goes without (`reads_without`). */
  goesWithout?(caller: Pick<ActionCallContext, "reads_without">, projectId: string, versionUuid: string): boolean;
  onError?(error: unknown, where: string): void;
}

export type ProjectCatalog = Awaited<ReturnType<NonNullable<SearchServiceOptions["projects"]>>>;
export interface SourceView {
  key: string;
  project_id: string | null;
  view: ActionView;
  reference: ActionReference & { provider_id: string };
  kinds: Map<string, { title: string; surface: string }>;
  announcesChanges: boolean;
}
export type Scoped = { project: boolean; personal: boolean; home: boolean; elsewhere: boolean };
export type Reached = { project_id: string; access: SearchAccess; views: readonly ActionView[]; sources: SourceView[] };
export type Owner = { access: SearchAccess; views: readonly ActionView[]; observedAt: number };
export type IndexDirectory = { sources: readonly SourceView[]; observedAt: number };
export type RefreshNotice = { sequence: number; observedAt: number };
export type ProviderSequences = Map<string | null, Map<string, number>>;

const CONTEXT_BATCH = 25;
const SYNC_RESTARTS = 2;
export const RETRY_MS = 10_000;

export const referenceOf = actionReferenceOf;
const sameReference = sameActionReference;
const isReader = (view: ActionView) => view.action.input_type === SUBJECT_REFERENCE_TYPE && view.action.output_type === SUBJECT_CONTEXT_TYPE;
const entryKey = (kind: string, id: string) => `${kind}\u0000${id}`;
type SearchFailure = Pick<ActionError, "code" | "text_key" | "text_args">;

function searchFailure(error: unknown): SearchFailure {
  if (!(error instanceof ActionError)) return { code: "actions.execution_failed", text_key: "common.error.internal" };
  return { code: error.code, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)], text_args: error.text_args };
}

function failureReason(failure: SearchFailure): string {
  if (failure.text_key && (isSharedRefusalTextKey(failure.text_key) || failure.text_key.startsWith("workbench.search.")
    || failure.text_key.startsWith("workbench.global-search."))) {
    return tryUiText(failure.text_key, failure.text_args) ?? failure.code;
  }
  return tryUiText("workbench.search.error.source-unavailable") ?? failure.code;
}

export function hasPendingDocuments(index: SearchIndexPort, sourceKey: string): boolean {
  for (const revision of index.revisions(sourceKey).values()) if (revision === null) return true;
  return false;
}

export async function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal | undefined, budgetMs?: number): Promise<T | undefined> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const racers: Promise<T | undefined>[] = [work];
  if (budgetMs !== undefined) racers.push(new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), budgetMs); }));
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

export function queryAuthority(caller: ActionCallContext, sources: readonly SourceView[], views: readonly ActionView[],
  reached: readonly Reached[], kinds: readonly string[] | undefined, report: (error: unknown, where: string) => void) {
  const checks = sources.map(source => {
    const own = reached.find(other => other.sources.some(candidate => candidate.key === source.key)) ?? null;
    const candidates = own ? own.views : views.filter(view => !reached.some(other => other.views.includes(view)));
    const readers = candidates.filter(view => isReader(view) && view.availability.available && view.provider.provider_id === source.reference.provider_id
      && view.action.subject_kinds.some(kind => source.kinds.has(kind) && (!kinds?.length || kinds.includes(kind))))
      .map(view => ({ view, valid: true }));
    return { caller: own?.access.caller ?? caller, source, readers };
  });
  const revokedReader = (error: unknown): error is ActionError => error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "forbidden";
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

export function searchHits(matches: readonly SearchIndexMatch[], sources: readonly SourceView[], titles: ReadonlyMap<string, string>): SearchHit[] {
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

function isPermissionRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { kind?: unknown; code?: unknown };
  if (candidate.kind === "forbidden") return true;
  if (typeof candidate.code !== "string") return false;
  if (platformErrorKind(candidate.code) === "forbidden") return true;
  return candidate.code.endsWith(".forbidden") || candidate.code.endsWith(".denied") || candidate.code.endsWith(".unauthorized");
}

export async function openSearchHit(options: Pick<SearchServiceOptions, "index">, owner: (projectId: string) => Promise<Owner>,
  access: SearchAccess, input: SearchOpenRequest, onRemove?: (sourceKey: string) => void): Promise<SearchOpenResponse> {
  const hit = decodeSearchHitId(input.hit_id);
  const hit_id = input.hit_id;
  const otherProject = (): SearchOpenResponse => ({ state: "unavailable", hit_id, reason: tryUiText("workbench.search.error.other-project") ?? "actions.forbidden" });
  if (access.caller.audience === "plugin" && hit.project_id !== access.caller.project_id) return otherProject();
  if (hit.project_id && hit.project_id !== access.caller.project_id) {
    const reachable = access.caller.audience === "user" && isDirectHuman(access.caller);
    if (!reachable) return otherProject();
    const signal = access.caller.signal;
    try {
      const own = (await owner(hit.project_id)).access;
      access = {
        ...own,
        caller: {
          ...own.caller,
          ...(access.caller.for_model ? { for_model: true as const } : {}),
          ...(access.caller.audit_actor_id ? { audit_actor_id: access.caller.audit_actor_id } : {}),
          signal: signal && own.caller.signal ? AbortSignal.any([signal, own.caller.signal]) : signal ?? own.caller.signal,
        },
      };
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
  let refusal: string | null = null;
  if (reader) {
    try {
      const context = await access.client.invoke(nested, referenceOf(reader), { subject_id: hit.id }) as ActionSubjectContext & { open?: { surface: string; id: string } };
      if (context.subject.kind !== hit.kind || context.subject.id !== hit.id) return { state: "unavailable", hit_id, reason: tryUiText("workbench.search.error.result-changed") ?? "actions.subject_mismatch" };
      return { state: "ok", hit_id, subject: context.subject, open: context.open ?? indexed?.open ?? defaultOpen(source, hit.kind, hit.id), title: context.title, revision: context.revision };
    } catch (error) {
      access.caller.signal?.throwIfAborted();
      refusal = failureReason(searchFailure(error));
      if (isPermissionRefusal(error)) return { state: "unavailable", hit_id, reason: refusal };
    }
  }
  let entry: SearchEntry | null;
  try { entry = await findEntry(access.client, nested, source, hit.kind, hit.id); }
  catch (error) {
    access.caller.signal?.throwIfAborted();
    if (refusal === null) throw error;
    return { state: "unavailable", hit_id, reason: refusal };
  }
  access.caller.signal?.throwIfAborted();
  // What is not there for a model may only be kept from it. The index is the person's: it lets go of a piece when their own reading finds it gone.
  if (!entry && answersModel(access.caller)) return { state: "missing", hit_id, reason: tryUiText("workbench.search.error.deleted-or-archived") ?? "actions.subject_unavailable" };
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

export function clearedSequence(cleared: ReadonlyMap<string, number>, projectId: string | null, providerId: string): number {
  return Math.max(cleared.get(`${projectId ?? ""}|${providerId}`) ?? 0, cleared.get(`|${providerId}`) ?? 0);
}
export function clearProviderSources(index: SearchIndexPort, cleared: Map<string, number>, syncedSeq: Map<string, number>,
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
export function setProviderSequence(scopes: ProviderSequences, scope: string | null, provider: string, sequence: number): void {
  const providers = scopes.get(scope) ?? new Map<string, number>();
  providers.set(provider, sequence);
  scopes.set(scope, providers);
}
export function registrationAfter(registrations: ProviderSequences, scope: string | null, provider: string, observedAt: number): boolean {
  return (registrations.get(scope)?.get(provider) ?? 0) > observedAt || (registrations.get(null)?.get(provider) ?? 0) > observedAt;
}
export function indexOwner(options: SearchServiceOptions, scope: string | null, sequence: () => number): () => Promise<Owner> {
  let pending: Promise<Owner> | undefined;
  return () => pending ??= (async () => {
    const observedAt = sequence();
    const access = await options.indexer(scope);
    return { access, views: await access.client.discover(access.caller), observedAt };
  })();
}
export function indexDirectory(owner: Owner, scope: string | null): IndexDirectory {
  const sources = entrySources(owner.views, owner.access.caller).filter(source => source.project_id === scope);
  return { sources, observedAt: owner.observedAt };
}
export function disabledSearchSources(index: SearchIndexPort, sources: readonly SourceView[]): SearchIndexSourceRecord[] {
  return sources.flatMap(source => {
    const state = source.view.availability;
    if (state.available || state.code !== "actions.plugin_disabled") return [];
    const record = index.source(source.key);
    return record ? [record] : [];
  });
}
export function queueScopeRefresh(active: Map<string | null, Promise<void>>, scope: string | null, run: () => Promise<void>): Promise<void> {
  const prior = active.get(scope);
  const task = (prior ? prior.then(run, run) : run()).finally(() => {
    if (active.get(scope) === task) active.delete(scope);
  });
  active.set(scope, task);
  return task;
}
export function refreshScopes(records: readonly SearchIndexSourceRecord[], pending: ProviderSequences): ProviderSequences {
  const scopes: ProviderSequences = new Map();
  for (const { project_id: project, provider_id: provider } of records) {
    const sequence = pending.get(project)?.get(provider);
    if (sequence) setProviderSequence(scopes, project, provider, sequence);
  }
  return scopes;
}

export async function authorizedSearchCatalog(index: Pick<SearchIndexPort, "sources" | "catalog" | "document">, access: SearchAccess,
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
  const sources = index.sources({ project_id: project }).filter(source => source.project_id === project && source.state === "ready" && !source.error
    && source.synced_at !== null && current.some(live => live.key === source.source_key));
  const readable = (sourceKey: string, kind: string) => {
    const source = current.find(source => source.key === sourceKey);
    return source && sources.some(record => record.source_key === source.key) && source.kinds.has(kind) ? source : null;
  };
  return {
    sources: () => { assertCurrent(); return sources; },
    assertCurrent,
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

export function entrySources(views: readonly ActionView[], caller: ActionCallContext): SourceView[] {
  return views.filter(view => isSearchEntriesSource(view.action) && view.action.search_source?.kinds.length).map(view => {
    const project_id = view.provider.project_id ?? (view.action.scope === "project" ? caller.project_id : null);
    const reference = referenceOf(view);
    return { key: searchSourceKey({ project_id, ...reference }), project_id, view, reference,
      announcesChanges: (view.provider.project_id ?? null) === project_id && Boolean(view.action.search_source?.refresh
        || views.some(action => action.provider.provider_id === view.provider.provider_id && action.provider.project_id === view.provider.project_id
          && action.operation === "command" && action.action.invalidates?.includes("search"))),
      kinds: new Map(view.action.search_source!.kinds.map(entry => [entry.kind, { title: entry.title, surface: entry.surface }])) };
  });
}

export function searchScope(caller: ActionCallContext, scope: SearchScope | undefined): Scoped {
  const chosen = scope ?? "all";
  if (chosen === "project" && !caller.project_id) throw new ActionError("actions.project_required", "Project search requires an open project", { text_key: "workbench.search.error.project-required" });
  if (chosen === "everywhere" && !(caller.audience === "user" && isDirectHuman(caller))) throw new ActionError("actions.forbidden", "Cross-project search requires the direct user", { text_key: "workbench.search.error.person-only" });
  const own = chosen !== "project" && caller.audience !== "plugin";
  return { project: chosen !== "personal" && !!caller.project_id, personal: own, home: own, elsewhere: chosen === "everywhere" };
}

export function inSearchScope(source: SourceView, scoped: Scoped, personalSpace: string | undefined): boolean {
  if (source.project_id && source.project_id === personalSpace) return scoped.personal || scoped.project;
  if (source.project_id === null) return scoped.home;
  return scoped.project || scoped.elsewhere;
}

export function searchStatuses(options: SearchServiceOptions, sources: readonly SourceView[]): SearchSourceStatus[] {
  return sources.map(source => {
    const record = options.index.source(source.key);
    const base = { plugin_id: source.view.provider.plugin_id ?? source.reference.provider_id, title: source.view.provider.title,
      scope: source.project_id === null ? "home" as const : source.project_id === options.personalSpace ? "personal" as const : "project" as const,
      indexed_at: record?.synced_at ? new Date(record.synced_at).toISOString() : null,
      entries: record ? options.index.count(source.key) : 0 };
    const availability = source.view.availability;
    if (!availability.available) return { ...base, state: availability.code === "actions.plugin_disabled" ? "disabled" as const : "unavailable" as const, reason: failureReason(availability), entries: 0 };
    const reason = record?.error ? failureReason(JSON.parse(record.error)) : null;
    if (!record || record.state !== "ready") return { ...base, state: record?.state === "failed" ? "failed" as const : "indexing" as const, reason };
    if (record.error) return { ...base, state: "stale" as const, reason };
    return { ...base, state: "ready" as const, reason: null };
  });
}

export async function callerSources(options: SearchServiceOptions, owner: (projectId: string) => Promise<Owner>,
  access: SearchAccess, scoped: Scoped, input?: SearchQueryRequest, catalog?: ProjectCatalog) {
  const views = await access.client.discover(access.caller);
  const { reached, projects } = await reachedFromScopes(options, owner, access, scoped, catalog);
  const ownSources = entrySources([...views, ...(options.disabledSources?.(access.caller) ?? [])], access.caller);
  const all = [...ownSources, ...reached.flatMap(other => other.sources)].filter(source => inSearchScope(source, scoped, options.personalSpace)
    && (!input?.plugins?.length || input.plugins.includes(source.view.provider.plugin_id ?? source.reference.provider_id))
    && (!input?.kinds?.length || [...source.kinds.keys()].some(kind => input.kinds!.includes(kind))));
  return { views: [...views, ...reached.flatMap(other => other.views)], reached, ...(projects ? { projects } : {}), all,
    visible: all.filter(source => source.view.availability.available) };
}

export function sourceNeedsSync(source: SourceView, record: SearchIndexSourceRecord | null, changedSeq: number | undefined,
  syncedSeq: number, nowMs: number, hasPending: () => boolean): boolean {
  if (!record) return true;
  if (changedSeq !== undefined && changedSeq > syncedSeq) return true;
  const checked = record.checked_at ?? 0;
  if (record.error) return nowMs - checked >= RETRY_MS;
  if (record.state !== "ready" || record.collection_revision === null || !source.announcesChanges) return true;
  return hasPending() && nowMs - checked >= RETRY_MS;
}

export async function reachedFromScopes(options: SearchServiceOptions, owner: (projectId: string) => Promise<Owner>,
  access: SearchAccess, scoped: Scoped, catalog?: ProjectCatalog): Promise<{ reached: Reached[]; projects?: SearchProjectReach[] }> {
  const space = options.personalSpace, caller = access.caller;
  const reach = async (projectId: string): Promise<Reached | null> => {
    try {
      const { access: own, views } = await owner(projectId);
      const allViews = [...views, ...(options.disabledSources?.(own.caller) ?? [])];
      return { project_id: projectId, access: own, views, sources: entrySources(allViews, own.caller).filter(source => source.project_id === projectId) };
    } catch { return null; }
  };
  const personal = space && scoped.personal && caller.project_id !== space && caller.audience === "user" && isDirectHuman(caller) ? await reach(space) : null;
  const reached = personal ? [personal] : [];
  if (!scoped.elsewhere) return { reached };
  const others = (catalog ?? await options.projects?.() ?? []).filter(project => project.project_id !== caller.project_id && project.project_id !== space);
  const found = await Promise.all(others.map(project => project.open ? reach(project.project_id) : null));
  for (const other of found) if (other) reached.push(other);
  return { reached, projects: others.map((project, at) => ({ project_id: project.project_id, title: project.title, searched: Boolean(found[at]) })) };
}

export interface SyncState {
  syncedSeq: Map<string, number>;
  changeSeq(): number;
  isClosed(): boolean;
  clearedAfter(projectId: string | null, providerId: string, seq: number): boolean;
  setPending(sourceKey: string, pending: boolean | null): void;
}

async function hydrateContext(document: SearchIndexDocument, subject: ActionSubject, reader: ActionReference | undefined,
  owner: SearchAccess, nested: ActionCallContext): Promise<SearchIndexDocument> {
  if (!reader) return { ...document, content: "", content_policy: "summary" };
  try {
    const context = await readSubjectContext(owner.client, nested, subject, reader);
    return { ...document, content: context.content, content_policy: "context", ...(context.truncated ? { content_truncated: true } : {}) };
  } catch {
    return { ...document, content: "", content_policy: "summary", context_pending: true };
  }
}

async function readSearchDocument(source: SourceView, entry: SearchEntry, reader: ActionReference | undefined, owner: SearchAccess, nested: ActionCallContext): Promise<SearchIndexDocument> {
  const base: SearchIndexDocument = { source_key: source.key, kind: entry.subject.kind, object_id: entry.subject.id, project_id: source.project_id, revision: entry.revision,
    title: entry.title, summary: entry.summary, content: "", updated_at: entry.updated_at, open: entry.open ?? defaultOpen(source, entry.subject.kind, entry.subject.id),
    content_policy: "summary" };
  return entry.content !== "context" || !reader ? base : hydrateContext(base, entry.subject, reader, owner, nested);
}

async function retryPendingDocuments(index: SearchIndexPort, state: SyncState, clock: () => number, source: SourceView,
  previous: SearchIndexSourceRecord, owner: SearchAccess, nested: ActionCallContext, readers: ReadonlyMap<string, ActionReference>,
  startedAt: number, retryPendingNow: boolean, isCleared: () => boolean, save: (patch: Partial<SearchIndexSourceRecord>) => void): Promise<void> {
  const pendingKeys = [...index.revisions(source.key).entries()].filter(([, revision]) => revision === null).map(([key]) => key);
  if (!pendingKeys.length) {
    state.setPending(source.key, false);
    save({ checked_at: startedAt });
    return;
  }
  if (!retryPendingNow && previous.checked_at != null && startedAt - previous.checked_at < RETRY_MS) {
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
      return stored ? hydrateContext(stored, { kind, id: object_id }, readers.get(kind), owner, nested) : null;
    }))).filter((doc): doc is SearchIndexDocument => doc !== null);
    if (isCleared()) return;
    if (documents.some(document => document.context_pending)) stillPending = true;
    if (documents.length) index.upsert(documents);
  }
  if (isCleared()) return;
  state.setPending(source.key, stillPending);
  save({ checked_at: startedAt, ...(stillPending ? {} : { synced_at: clock() }) });
}

export async function syncSearchSource(options: SearchServiceOptions, state: SyncState, clock: () => number,
  source: SourceView, ownerOf: () => Promise<Owner>, retryPendingNow: boolean): Promise<void> {
  const index = options.index, previous = index.source(source.key);
  const base: SearchIndexSourceRecord = previous ?? { source_key: source.key, project_id: source.project_id, provider_id: source.reference.provider_id,
    capability_id: source.reference.capability_id, plugin_id: source.view.provider.plugin_id ?? source.reference.provider_id,
    title: source.view.provider.title, collection_revision: null, state: "indexing", error: null, synced_at: null, checked_at: null };
  const startedAt = clock(), beganSeq = state.changeSeq();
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
      await retryPendingDocuments(index, state, clock, source, previous, owner, nested, readers, startedAt, retryPendingNow, isCleared, save);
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
    save({ collection_revision: first.collection_revision ?? null, state: "ready", error: null, synced_at: clock(), checked_at: startedAt });
  } catch (error) {
    if (isCleared()) return;
    state.setPending(source.key, null);
    save({ state: previous?.collection_revision ? "ready" : "failed", error: JSON.stringify(searchFailure(error)), checked_at: startedAt });
    throw error;
  }
}

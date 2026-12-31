import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { EXTERNAL_TOOLS, type ExternalToolEntry, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type {
  ExternalSessionNews,
  ExternalSessionNextStep,
  ExternalSessionReadScope,
  ExternalSessionRow,
  ExternalSessionSource,
  ExternalSessionSourceStatus,
  ExternalSessionSourceSummary,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { hasSessionAdapter } from "./adapters/index.js";
import {
  computeBindingSnapshotDigest,
  computeDirectorySnapshotDigest,
  evaluateDerivedDirectory,
  isSessionDirectoryAllowedByScope,
  localLocationKey,
  matchRuntimeBindingForSession,
  prepareLinkedWorkspaces,
  resolveSessionAttribution,
  type PreparedLinkedWorkspace,
  type ResolvedAttribution,
  type SessionDirectoryIdentity,
  type StoredAttributionDecision,
} from "./attribution.js";
import type { DiscoveryCoordinator } from "./discovery.js";
import { readSessionSourceFailure, type SessionProjectSnapshot, type SessionsPorts } from "./ports.js";
import {
  materializeSuggestion,
  refreshReportedProjects,
  type SessionsStore,
  type StoredDirectoryRow,
  type StoredExternalSessionRow,
  type StoredSourceRow,
  type StoredSuggestionRow,
} from "./store.js";

export type SessionsCaller = ActionCallContext & Partial<Pick<ActionExecutionContext, "beforeEffect">>;
export type RegisteredToolEntry = ExternalToolEntry & { id: ExternalToolId };

const STALE_DISCOVERY_MS = 5 * 60 * 1000;
const REGISTERED_TOOLS: readonly RegisteredToolEntry[] = EXTERNAL_TOOLS;

export const sourceKey = (entryId: string, locationKey: string): string => `${entryId}\0${locationKey}`;
export const scopeMapOf = (scopes: readonly ExternalSessionReadScope[]): Map<string, ExternalSessionReadScope> =>
  new Map(scopes.map(s => [sourceKey(s.entry_id, s.location_key), s]));

/** One line to call a session by: a tool that names one after its first message hands over the whole message, which the store and its rows keep as it was said (decision 91). */
export const titleLine = (title: string | null): string | null => title?.trim().split(/\r?\n/u, 1)[0]!.trim() || null;

export function groupScopesByEntry(scopes: readonly ExternalSessionReadScope[]): Map<ExternalToolId, ExternalSessionReadScope[]> {
  const map = new Map<ExternalToolId, ExternalSessionReadScope[]>();
  for (const scope of scopes) {
    const list = map.get(scope.entry_id) ?? [];
    list.push(scope);
    map.set(scope.entry_id, list);
  }
  return map;
}

export function directoryIdentityFromRow(dirRow: StoredDirectoryRow | undefined): SessionDirectoryIdentity | null {
  return dirRow?.realpath_verified
    ? { real_path: dirRow.path, repository_key: dirRow.repository_key, worktree_relative: dirRow.worktree_relative }
    : null;
}

export function collectProjectDirectories(workspaces: readonly PreparedLinkedWorkspace[]): Map<string, string[]> {
  const dirsByProject = new Map<string, string[]>();
  for (const ws of workspaces) {
    for (const pid of ws.project_ids) {
      const list = dirsByProject.get(pid) ?? [];
      list.push(ws.canonical_path);
      dirsByProject.set(pid, list);
    }
  }
  return dirsByProject;
}

export function topLevelTools(): readonly RegisteredToolEntry[] {
  return REGISTERED_TOOLS.filter(tool => tool.shares_sessions_with === undefined);
}

export function findTopLevelTool(entryId: string): RegisteredToolEntry | undefined {
  return REGISTERED_TOOLS.find(tool => tool.id === entryId && tool.shares_sessions_with === undefined);
}

export function isPersonalCaller(caller: SessionsCaller): boolean {
  return isDirectPerson(caller);
}

export function assertPersonalCaller(caller: SessionsCaller): void {
  if (!isPersonalCaller(caller)) {
    throw new ActionError("actions.forbidden", "Session operation requires a direct human caller", { text_key: "workbench.sessions.error.person-only" });
  }
}

export const nowDate = (ports: SessionsPorts): Date => (ports.clock ?? (() => new Date()))();
export const nowIso = (ports: SessionsPorts): string => nowDate(ports).toISOString();

export function toSummarySource(source: ExternalSessionSource): ExternalSessionSourceSummary {
  const { location_key: _loc, skipped_count: _skip, progress: _prog, login_command: _command, ...summary } = source;
  return summary;
}

export function resolveLocalToolRoot(tool: ExternalToolEntry, ports: SessionsPorts): { root: string | null; exists: boolean; locationKey: string } {
  const discover = tool.sessions.discover;
  const pathSpec = discover.via === "local_record" ? discover.root : (tool.data_root ?? null);
  if (!pathSpec) return { root: null, exists: true, locationKey: localLocationKey(null) };
  const resolved = ports.files.resolveRoot(pathSpec);
  return { root: resolved.root, exists: resolved.exists, locationKey: localLocationKey(resolved.root) };
}

export function isLocationActiveForTool(tool: ExternalToolEntry, locationKey: string, ports: SessionsPorts): boolean {
  return tool.surface === "cloud" || resolveLocalToolRoot(tool, ports).locationKey === locationKey;
}

export function isSourceCurrentlyAllowed(scope: ExternalSessionReadScope | undefined, tool: ExternalToolEntry, ports: SessionsPorts): boolean {
  if (!scope?.allowed) return false;
  if (tool.surface === "cloud") {
    const conn = scope.connection_id ? ports.connections.current(scope.connection_id) : null;
    return Boolean(scope.connection_id && conn?.enabled);
  }
  return isLocationActiveForTool(tool, scope.location_key, ports);
}

export function isSessionInScopeWithMaps(
  session: StoredExternalSessionRow,
  scopeMap: ReadonlyMap<string, ExternalSessionReadScope>,
  dirMap: ReadonlyMap<string, StoredDirectoryRow>,
  workspaces: readonly PreparedLinkedWorkspace[],
  ports: SessionsPorts,
  allowDiskIdentify = true,
): boolean {
  const tool = findTopLevelTool(session.entry_id);
  if (!tool || !hasSessionAdapter(session.entry_id) || !isLocationActiveForTool(tool, session.location_key, ports)) return false;
  const scope = scopeMap.get(sourceKey(session.entry_id, session.location_key));
  if (!isSourceCurrentlyAllowed(scope, tool, ports)) return false;
  if (scope!.directories.mode === "all") return true;
  const dirRow = session.directory_key ? dirMap.get(session.directory_key) : undefined;
  const identity = dirRow
    ? directoryIdentityFromRow(dirRow)
    : (allowDiskIdentify && session.directory_path ? ports.directories.identify(session.directory_path) : null);
  return isSessionDirectoryAllowedByScope(scope!.directories, identity, workspaces);
}

export interface ResolvedDerivedSnapshot {
  dirDigest: string;
  projectMap: Map<string, { project_id: string; display_name: string }>;
  workspaces: PreparedLinkedWorkspace[];
  dirMap: Map<string, StoredDirectoryRow>;
}

export function resolveDerivedSnapshot(
  snapshot: SessionProjectSnapshot,
  store: SessionsStore,
  ports: SessionsPorts,
  options?: { allowDiskIdentify?: boolean },
): ResolvedDerivedSnapshot {
  const allowDisk = options?.allowDiskIdentify !== false;
  const dirDigest = computeDirectorySnapshotDigest(snapshot, store.homeDirectory);
  const bindingDigest = computeBindingSnapshotDigest(snapshot);
  const storedDirDigest = store.getMeta("directory_snapshot_digest");
  const storedBindingDigest = store.getMeta("binding_snapshot_digest");
  const initialDirs = store.allDirectories();

  const prepareCachedWorkspaces = () => {
    const wsCache = store.workspaceCache();
    let missingCache = false;
    const prepared = prepareLinkedWorkspaces(snapshot, pathValue => {
      const identity = wsCache.get(pathValue);
      if (identity === undefined) missingCache = true;
      return identity ?? null;
    });
    return { ...prepared, missingCache };
  };

  if (!allowDisk) {
    const { workspaces, projectMap } = prepareCachedWorkspaces();
    if (storedDirDigest === dirDigest) return { dirDigest, projectMap, workspaces, dirMap: initialDirs };
    const recomputed = new Map<string, StoredDirectoryRow>();
    for (const [key, dirRow] of initialDirs.entries()) {
      if (dirRow.kind !== "session") { recomputed.set(key, dirRow); continue; }
      const derived = evaluateDerivedDirectory(directoryIdentityFromRow(dirRow), workspaces);
      recomputed.set(key, { ...dirRow, ...derived, directory_digest: dirDigest });
    }
    return { dirDigest, projectMap, workspaces, dirMap: recomputed };
  }

  if (storedDirDigest === dirDigest) {
    const { workspaces, projectMap, missingCache } = prepareCachedWorkspaces();
    if (!missingCache) {
      if (storedBindingDigest !== bindingDigest) {
        store.inTransaction(() => {
          refreshReportedProjects(store.db, snapshot);
          store.setMeta("binding_snapshot_digest", bindingDigest);
        });
      }
      return { dirDigest, projectMap, workspaces, dirMap: initialDirs };
    }
  }

  const prepared = prepareLinkedWorkspaces(snapshot, pathValue => ports.directories.identify(pathValue));
  const byCanonical = new Map(prepared.workspaces.map(ws => [ws.canonical_path, ws]));
  const wsEntries = new Map<string, SessionDirectoryIdentity | null>();
  for (const record of snapshot.directories) {
    if (!record.realpath_verified) continue;
    const ws = byCanonical.get(record.canonical_path);
    wsEntries.set(record.canonical_path, ws ? { real_path: ws.real_path, repository_key: ws.repository_key, worktree_relative: ws.worktree_relative } : null);
  }
  store.inTransaction(() => {
    store.setWorkspaceCache(wsEntries, dirDigest);
    for (const dirRow of initialDirs.values()) {
      if (dirRow.kind !== "session") continue;
      const identity = ports.directories.identify(dirRow.path);
      const derived = evaluateDerivedDirectory(identity, prepared.workspaces);
      store.upsertDirectory({ directory_key: dirRow.directory_key, path: identity?.real_path ?? dirRow.path, kind: "session", identity, derived, directory_digest: dirDigest });
    }
    store.setMeta("directory_snapshot_digest", dirDigest);
    refreshReportedProjects(store.db, snapshot);
    store.setMeta("binding_snapshot_digest", bindingDigest);
  });
  return { dirDigest, projectMap: prepared.projectMap, workspaces: prepared.workspaces, dirMap: store.allDirectories() };
}

/** Whether the read scope, as it is now, covers a session. */
export function coveredSessions(store: SessionsStore, ports: SessionsPorts): Promise<(session: StoredExternalSessionRow) => boolean> {
  return ports.projects.read(snapshot => {
    const { dirMap, workspaces } = resolveDerivedSnapshot(snapshot, store, ports), scopes = scopeMapOf(store.decisions.readScopes());
    return session => isSessionInScopeWithMaps(session, scopes, dirMap, workspaces, ports);
  });
}

/** The project a session that may be read is in; none for one out of scope. */
export function filedProject(session: StoredExternalSessionRow, store: SessionsStore, ports: SessionsPorts): Promise<string | null> {
  return ports.projects.read(snapshot => {
    const { dirMap, workspaces, projectMap } = resolveDerivedSnapshot(snapshot, store, ports);
    if (!isSessionInScopeWithMaps(session, scopeMapOf(store.decisions.readScopes()), dirMap, workspaces, ports)) return null;
    return materializeFullRow(session, dirMap, store.decisions.allAttributionDecisions(), store.decisions.allSuggestions(), snapshot.bindings, projectMap,
      store.duplicateLocalNativeKeys()).resolved.effective_project_id;
  });
}

export function materializeFullRow(
  session: StoredExternalSessionRow,
  dirMap: ReadonlyMap<string, StoredDirectoryRow>,
  decisionMap: Pick<ReadonlyMap<string, StoredAttributionDecision>, "get">,
  suggestionMap: Pick<ReadonlyMap<string, StoredSuggestionRow>, "get">,
  bindings: SessionProjectSnapshot["bindings"],
  projectMap: ReadonlyMap<string, { project_id: string; display_name: string }>,
  duplicateLocal: ReadonlySet<string>,
): { row: ExternalSessionRow; resolved: ResolvedAttribution } {
  const tool = findTopLevelTool(session.entry_id)!;
  const dirRow = session.directory_key ? dirMap.get(session.directory_key) : undefined;
  const derived = dirRow
    ? { derived_project_id: dirRow.derived_project_id, evidence_kind: dirRow.evidence_kind, evidence_path: dirRow.evidence_path, candidates: dirRow.candidates }
    : { derived_project_id: null, evidence_kind: null, evidence_path: null, candidates: [] };
  const decision = decisionMap.get(session.session_key) ?? null;
  const suggestion = materializeSuggestion(suggestionMap.get(session.session_key), projectMap);
  const binding = matchRuntimeBindingForSession(session, bindings, projectMap, duplicateLocal);
  const resolved = resolveSessionAttribution({ decision, derived, binding, suggestion, projectMap });
  return {
    row: {
      session_key: session.session_key,
      identity: { entry_id: session.entry_id, location_key: session.location_key, native_id: session.native_id },
      tool: { entry_id: session.entry_id, display_name: tool.display_name, surface: tool.surface, region: tool.region },
      seen_via: session.seen_via, title: session.title, directory: session.directory_path,
      last_activity_at: session.last_activity_at, activity: session.activity,
      attribution: resolved.attribution, attribution_revision: decision?.revision ?? 0,
      forked_from: session.forked_from, return_target: session.return_target,
    },
    resolved,
  };
}

/** What the person's rows say of a session's news, while its project is followed. */
function newsOf(store: SessionsStore, session: Pick<StoredExternalSessionRow, "session_key" | "entry_id" | "location_key">, project_id: string | null): ExternalSessionNews | undefined {
  if (!project_id || !store.follow(project_id)?.following) return undefined;
  const news = store.news(session.session_key);
  return {
    skipped: news?.skipped ?? false, new_count: news?.new_count ?? 0, new_from: news?.new_from ?? null, total: news?.total ?? 0,
    checked_at: store.getSource(session.entry_id, session.location_key)?.completed_at ?? null, lost_at: news?.lost_at ?? null,
  };
}

export function withNews<Row extends Pick<ExternalSessionRow, "session_key" | "attribution">>(store: SessionsStore, session: StoredExternalSessionRow, row: Row): Row & { news?: ExternalSessionNews } {
  const news = newsOf(store, session, row.attribution.state === "unfiled" ? null : row.attribution.project.project_id);
  return news ? { ...row, news } : row;
}

function nextStepForStatus(tool: ExternalToolEntry, status: ExternalSessionSourceStatus): ExternalSessionNextStep | null {
  switch (status.state) {
    case "complete":
    case "reading":
      return null;
    case "not_allowed":
      return "open_scope";
    case "needs_login":
      return status.reason === "login_expired" ? "sign_in" : "open_scope";
    case "version_unreadable":
      return "update_tool";
    case "failed":
      return "retry";
    case "unsupported":
      return tool.sessions.discover.via === "gap" && tool.sessions.discover.fallback === "export" ? "export" : "return_to_tool";
  }
}

function storedStatus(stored: StoredSourceRow): ExternalSessionSourceStatus {
  switch (stored.state) {
    case "needs_login":
      return { state: "needs_login", reason: stored.reason === "connection_removed" || stored.reason === "account_changed" ? stored.reason : "login_expired" };
    case "version_unreadable":
      return { state: "version_unreadable", reason: stored.reason === "parse_error" ? "parse_error" : "version_mismatch" };
    case "failed":
      return { state: "failed", reason: stored.reason === "tool_missing" || stored.reason === "timed_out" || stored.reason === "file_too_large" ? stored.reason : "read_error" };
    case "unsupported":
      return { state: "unsupported", reason: stored.reason === "tool_gap" ? "tool_gap" : "adapter_pending" };
    default:
      return { state: "complete", reason: null };
  }
}

function buildSingleSourceView(
  tool: RegisteredToolEntry,
  locationKey: string,
  scope: ExternalSessionReadScope | undefined,
  sourceRows: ReadonlyMap<string, StoredSourceRow>,
  inScopeCountsBySource: ReadonlyMap<string, number>,
  discovery: DiscoveryCoordinator,
  ports: SessionsPorts,
): ExternalSessionSource {
  const key = sourceKey(tool.id, locationKey);
  const stored = sourceRows.get(key);
  const liveCount = inScopeCountsBySource.get(key) ?? 0;
  const base = { entry_id: tool.id, display_name: tool.display_name, location_key: locationKey, completed_at: stored?.completed_at ?? null };

  if (!scope?.allowed) {
    return { ...base, state: "not_allowed", reason: null, session_count: 0, next_step: "open_scope", skipped_count: 0, progress: null };
  }
  if (tool.surface === "cloud") {
    const conn = scope.connection_id ? ports.connections.current(scope.connection_id) : null;
    if (!scope.connection_id || !conn?.enabled) {
      const status: ExternalSessionSourceStatus = { state: "needs_login", reason: !scope.connection_id || !conn ? "connection_removed" : "login_expired" };
      return {
        ...base, ...status, session_count: liveCount, next_step: nextStepForStatus(tool, status),
        ...(status.reason === "login_expired" && tool.login_command ? { login_command: tool.login_command } : {}),
        skipped_count: stored?.skipped_count ?? 0, progress: null,
      };
    }
  }
  if (discovery.isRunning(tool.id, locationKey) || !stored || stored.state === "reading") {
    return {
      ...base, state: "reading", reason: null, session_count: liveCount, next_step: null,
      skipped_count: stored?.skipped_count ?? 0, progress: { read: stored?.progress_read ?? 0, total: stored?.progress_total ?? null },
    };
  }
  const status = storedStatus(stored);
  return {
    ...base, ...status, session_count: liveCount, next_step: nextStepForStatus(tool, status),
    ...(status.reason === "login_expired" && tool.login_command ? { login_command: tool.login_command } : {}),
    skipped_count: stored.skipped_count, progress: null,
  };
}

export function buildPersonSources(
  scopes: readonly ExternalSessionReadScope[],
  sourceRows: ReadonlyMap<string, StoredSourceRow>,
  inScopeCountsBySource: ReadonlyMap<string, number>,
  discovery: DiscoveryCoordinator,
  ports: SessionsPorts,
): ExternalSessionSource[] {
  const scopesByEntry = groupScopesByEntry(scopes);
  const result: ExternalSessionSource[] = [];
  for (const tool of topLevelTools()) {
    if (!hasSessionAdapter(tool.id)) {
      const status: ExternalSessionSourceStatus = tool.sessions.discover.via === "gap" && tool.sessions.list.via === "gap"
        ? { state: "unsupported", reason: "tool_gap" } : { state: "unsupported", reason: "adapter_pending" };
      result.push({
        entry_id: tool.id, display_name: tool.display_name, ...status, session_count: 0, completed_at: null,
        next_step: nextStepForStatus(tool, status), location_key: tool.surface === "cloud" ? null : resolveLocalToolRoot(tool, ports).locationKey,
        skipped_count: 0, progress: null,
      });
      continue;
    }
    if (tool.surface === "cloud") {
      const cloudScopes = scopesByEntry.get(tool.id) ?? [];
      if (cloudScopes.length === 0) {
        result.push({
          entry_id: tool.id, display_name: tool.display_name, state: "not_allowed", reason: null,
          session_count: 0, completed_at: null, next_step: "open_scope", location_key: null, skipped_count: 0, progress: null,
        });
      } else {
        for (const scope of cloudScopes) result.push(buildSingleSourceView(tool, scope.location_key, scope, sourceRows, inScopeCountsBySource, discovery, ports));
      }
      continue;
    }
    const { locationKey } = resolveLocalToolRoot(tool, ports);
    const scope = (scopesByEntry.get(tool.id) ?? []).find(s => s.location_key === locationKey);
    result.push(buildSingleSourceView(tool, locationKey, scope, sourceRows, inScopeCountsBySource, discovery, ports));
  }
  return result;
}

export function maybeTriggerStaleDiscovery(
  scopes: readonly ExternalSessionReadScope[],
  sourceRows: ReadonlyMap<string, StoredSourceRow>,
  discovery: DiscoveryCoordinator,
  ports: SessionsPorts,
): void {
  const nowMs = nowDate(ports).getTime();
  for (const scope of scopes) {
    const tool = findTopLevelTool(scope.entry_id);
    if (!tool || !hasSessionAdapter(scope.entry_id) || !isSourceCurrentlyAllowed(scope, tool, ports)) continue;
    if (discovery.isActiveOrQueued(scope.entry_id, scope.location_key)) continue;
    const stored = sourceRows.get(sourceKey(scope.entry_id, scope.location_key));
    const checkedMs = stored ? Date.parse(stored.checked_at) : NaN;
    if (!stored || stored.state === "reading" || !Number.isFinite(checkedMs) || nowMs - checkedMs >= STALE_DISCOVERY_MS) {
      discovery.enqueue(scope.entry_id, scope.location_key, true);
    }
  }
}

export function rethrowAdapterError(
  error: unknown,
  entryId: ExternalToolId,
  locationKey: string,
  store: SessionsStore,
  ports: SessionsPorts,
  signal?: AbortSignal,
): never {
  const failure = readSessionSourceFailure(error);
  if (!signal?.aborted && (failure?.kind === "account_changed" || failure?.kind === "login_expired")) {
    const existing = store.getSource(entryId, locationKey);
    store.upsertSource({
      entry_id: entryId, location_key: locationKey, state: "needs_login", reason: failure.kind,
      progress_cursor: null, progress_read: existing?.progress_read ?? 0, progress_total: existing?.progress_total ?? null,
      session_count: existing?.session_count ?? 0, skipped_count: existing?.skipped_count ?? 0,
      completed_at: existing?.completed_at ?? null, checked_at: nowIso(ports),
    });
  }
  throw error;
}

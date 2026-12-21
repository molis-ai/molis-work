import { createHash } from "node:crypto";
import {
  ActionError,
  type ActionSubjectContext,
  type SearchEntriesInput,
  type SearchEntriesPage,
  type SearchEntry,
  type SubjectContextRequest,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  EXTERNAL_SESSION_HISTORY_DEFAULT,
  EXTERNAL_SESSION_HISTORY_MAX,
  EXTERNAL_SESSION_LIST_DEFAULT,
  EXTERNAL_SESSION_LIST_MAX,
  EXTERNAL_SESSION_SUBJECT_KIND,
  externalSessionSearchEntry,
  sessionsErrors as errors,
  type ExternalSessionHistoryAuthorization,
  type ExternalSessionHistoryAuthorizeInput,
  type ExternalSessionHistoryInput,
  type ExternalSessionHistoryOutput,
  type ExternalSessionListInput,
  type ExternalSessionListOutput,
  type ExternalSessionRow,
  type ExternalSessionRowSummary,
  type ExternalSessionSourceSummary,
  type ExternalSessionToolSearchInput,
  type ExternalSessionToolSearchOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { pageCaller, pageCursor, searchEntriesPage, subjectContextPage, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { getSessionAdapter, hasSessionAdapter } from "./adapters/index.js";
import { readSessionPage } from "./session-list-store.js";
import { isDirectoryInLinkedProjectsScope, sessionKeyForIdentity, toRowSummary } from "./attribution.js";
import type { DiscoveryCoordinator } from "./discovery.js";
import type { AdapterSourceContext, ExternalSessionSourceAdapter, SessionsPorts } from "./ports.js";
import {
  assertPersonalCaller,
  buildPersonSources,
  findTopLevelTool,
  isLocationActiveForTool,
  isPersonalCaller,
  isSessionInScopeWithMaps,
  isSourceCurrentlyAllowed,
  materializeFullRow,
  maybeTriggerStaleDiscovery,
  resolveDerivedSnapshot,
  resolveLocalToolRoot,
  rethrowAdapterError,
  toSummarySource,
  type RegisteredToolEntry,
  type SessionsCaller,
} from "./runtime-view.js";
import { sessionScopeCapability, type SessionsStore, type StoredExternalSessionRow } from "./store.js";

export interface ActiveSessionOperationTarget {
  readonly entry_id: ExternalToolId | null;
  readonly location_key: string | null;
  readonly project_id: string | null;
}

/** Tracks in-flight session reads/searches/suggestions so `onRevoked` and `close()` abort their I/O immediately (C-09). */
export class ActiveSessionOperations {
  private readonly active = new Set<ActiveSessionOperationTarget & { readonly controller: AbortController }>();

  track(target: ActiveSessionOperationTarget, callerSignal?: AbortSignal): {
    readonly signal: AbortSignal;
    readonly revocationSignal: AbortSignal;
    readonly release: () => void;
  } {
    const controller = new AbortController();
    const entry = { ...target, controller };
    this.active.add(entry);
    const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    return {
      signal,
      revocationSignal: controller.signal,
      release: () => { this.active.delete(entry); },
    };
  }

  abortSource(entryId: ExternalToolId, locationKey: string, reason: unknown): void {
    for (const op of [...this.active]) {
      if (op.entry_id === null || (op.entry_id === entryId && op.location_key === locationKey)) {
        this.active.delete(op);
        op.controller.abort(reason);
      }
    }
  }

  abortProjectAiRead(scopeKey: string, reason: unknown): void {
    for (const op of [...this.active]) {
      if (op.project_id !== null && permissionScopeKey({ kind: "partition", partitionId: op.project_id }) === scopeKey) {
        this.active.delete(op);
        op.controller.abort(reason);
      }
    }
  }

  abortAll(reason: unknown): void {
    for (const op of [...this.active]) {
      this.active.delete(op);
      op.controller.abort(reason);
    }
  }
}

function requireProjectAiRead(caller: SessionsCaller, store: SessionsStore) {
  if (!caller.project_id) throw errors.project_required("Reading project sessions requires a current project", { key: "workbench.sessions.error.project-required" });
  const permit = store.decisions.getProjectAiRead(caller.project_id);
  if (!permit?.allowed) {
    throw errors.project_ai_read_off("Project AI access to external sessions is disabled", { key: "workbench.sessions.error.ai-read-off" }, { next_step: "open_project_ai_read" });
  }
  return permit;
}

export async function runHistoryAuthorize(
  input: ExternalSessionHistoryAuthorizeInput,
  caller: SessionsCaller,
  store: SessionsStore,
  ports: SessionsPorts,
): Promise<ExternalSessionHistoryAuthorization> {
  await caller.beforeEffect?.();
  return ports.projects.read(snapshot => {
    caller.signal?.throwIfAborted();
    caller.assert_authority_current?.();
    const permit = requireProjectAiRead(caller, store);
    const { expected } = input, scope = store.scopeRevision();
    if (expected && (expected.scope_revision !== scope || expected.permit_revision !== permit.revision ||
      expected.attribution_revisions.length !== input.session_keys.length)) {
      throw errors.scope_changed("Session selection changed before authorization", { key: "workbench.sessions.error.scope-changed" });
    }
    const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const { dirDigest, dirMap, workspaces, projectMap } = resolveDerivedSnapshot(snapshot, store, ports, { allowDiskIdentify: false });
    const scope_revision = digest([caller.project_id, permit.revision, scope, dirDigest]);
    if (!input.session_keys.length) return { scope_revision, revision: scope_revision };

    const scopes = new Map(store.decisions.readScopes().map(scope => [`${scope.entry_id}\0${scope.location_key}`, scope]));
    const decisions = store.decisions.allAttributionDecisions();
    const suggestions = store.decisions.allSuggestions();
    const duplicates = store.duplicateLocalNativeKeys();
    const sessions = input.session_keys.map((key, index) => {
      const session = store.getSession(key);
      if (!session || !getSessionAdapter(session.entry_id)?.readHistory || !isSessionInScopeWithMaps(session, scopes, dirMap, workspaces, ports, false)) {
        throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
      }
      const { resolved } = materializeFullRow(session, dirMap, decisions, suggestions, snapshot.bindings, projectMap, duplicates);
      if (resolved.effective_project_id !== caller.project_id) {
        throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
      }
      const revision = decisions.get(key)?.revision ?? 0;
      if (expected && expected.attribution_revisions[index] !== revision) {
        throw errors.scope_changed("Session filing changed before authorization", { key: "workbench.sessions.error.project-changed" });
      }
      return [key, revision, session.directory_key] as const;
    });
    // Compare against the picker's row order first. The authorization itself is independent of selection order.
    sessions.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return { scope_revision, revision: digest([scope_revision, sessions]) };
  });
}

export async function runSessionList(
  input: ExternalSessionListInput,
  caller: SessionsCaller,
  store: SessionsStore,
  discovery: DiscoveryCoordinator,
  ports: SessionsPorts,
): Promise<ExternalSessionListOutput> {
  const isPerson = isPersonalCaller(caller);
  const needle = input.query?.trim().toLowerCase();
  if (!isPerson && input.view !== "project") {
    throw new ActionError("actions.forbidden", "Non-human callers can only read current project sessions", { text_key: "workbench.sessions.error.current-project-only" });
  }
  if (input.view === "project" && !caller.project_id) {
    throw errors.project_required("Reading project sessions requires a current project", { key: "workbench.sessions.error.project-required" });
  }

  const limit = Math.min(Math.max(1, input.limit ?? EXTERNAL_SESSION_LIST_DEFAULT), EXTERNAL_SESSION_LIST_MAX);
  const entryFilter = input.entry_ids && input.entry_ids.length > 0 ? new Set(input.entry_ids) : null;

  return ports.projects.read(snapshot => {
    if (!isPerson) requireProjectAiRead(caller, store);

    const cursor = pageCursor(["text", "text"], pageCaller(caller), ["sessions.list", input.view, needle, entryFilter && [...entryFilter].sort()]);
    const position = cursor.decode(input.cursor, () => errors.cursor_invalid("Invalid session list cursor", { key: "common.error.invalid" }));
    const { dirMap, workspaces, projectMap } = resolveDerivedSnapshot(snapshot, store, ports);
    const scopes = store.decisions.readScopes();
    const sourceRows = store.sources();
    if (isPerson) maybeTriggerStaleDiscovery(scopes, sourceRows, discovery, ports);
    const freshSourceRows = isPerson ? store.sources() : sourceRows;
    const allowed = scopes.flatMap(scope => {
      const tool = findTopLevelTool(scope.entry_id);
      if (!tool || !hasSessionAdapter(scope.entry_id) || !isSourceCurrentlyAllowed(scope, tool, ports)) return [];
      return [{ entry: scope.entry_id, location: scope.location_key, allDirectories: scope.directories.mode === "all",
        matchesTool: Boolean(needle && [tool.display_name, tool.display_name_en].some(name => name?.toLowerCase().includes(needle))) }];
    });
    const linkedDirectories = allowed.some(source => !source.allDirectories) ? [...dirMap.values()].filter(dir =>
      dir.realpath_verified && isDirectoryInLinkedProjectsScope({
        real_path: dir.path, repository_key: dir.repository_key, worktree_relative: dir.worktree_relative,
      }, workspaces)).map(dir => dir.directory_key) : [];
    const result = readSessionPage(store.db, snapshot, { sources: allowed, linkedDirectories, person: isPerson, project: caller.project_id,
      view: input.view, entries: [...entryFilter ?? []], needle: needle ?? "", position, limit });
    const decisions = { get: (key: string) => store.decisions.getAttributionDecision(key) ?? undefined };
    const suggestions = { get: (key: string) => store.decisions.getSuggestion(key) };
    const duplicates = store.duplicateLocalNativeKeys(result.sessions.map(session => session.native_id));
    const page = result.sessions.map(session => materializeFullRow(session, dirMap, decisions, suggestions, snapshot.bindings, projectMap, duplicates).row);
    const last = page.at(-1);
    const nextCursor = result.more && last ? cursor.encode(last.last_activity_at, last.session_key) : null;
    const inScopeCountsBySource = new Map<string, number>();
    const projectCountsBySource = new Map<string, number>();
    let unfiledCount = 0;
    for (const count of result.counts) {
      const key = `${count.entry_id}\0${count.location_key}`;
      inScopeCountsBySource.set(key, count.total);
      projectCountsBySource.set(key, count.own);
      unfiledCount += count.unfiled;
    }
    const personSources = buildPersonSources(scopes, freshSourceRows, inScopeCountsBySource, discovery, ports);

    if (isPerson) {
      return {
        sessions: page, sources: personSources, unfiled_count: unfiledCount, total: result.total,
        next_cursor: nextCursor, scope_revision: store.scopeRevision(), trust: "untrusted",
      };
    }

    const summaries: ExternalSessionRowSummary[] = page.map(toRowSummary);
    const projectSources: ExternalSessionSourceSummary[] = personSources
      .filter(src => src.location_key !== null && (projectCountsBySource.get(`${src.entry_id}\0${src.location_key}`) ?? 0) > 0)
      .map(src => ({
        ...toSummarySource(src),
        session_count: projectCountsBySource.get(`${src.entry_id}\0${src.location_key}`) ?? 0,
      }));
    return {
      sessions: summaries, sources: projectSources, unfiled_count: null, total: result.total,
      next_cursor: nextCursor, scope_revision: store.scopeRevision(), trust: "untrusted",
    };
  });
}

function precheckHistoryRead(
  input: ExternalSessionHistoryInput,
  caller: SessionsCaller,
  isPerson: boolean,
  store: SessionsStore,
  ports: SessionsPorts,
): Promise<{
  session: StoredExternalSessionRow;
  tool: RegisteredToolEntry;
  adapter: ExternalSessionSourceAdapter;
  root: string | null;
  connectionId: string | null;
  scopeRevision: number;
  scopeRevocations: number;
  permitRevision: number | undefined;
  permitRevocations: number;
  attributionRevision: number;
}> {
  return ports.projects.read(snapshot => {
    const permit = isPerson ? undefined : requireProjectAiRead(caller, store);

    const session = store.getSession(input.session_key);
    if (!session) throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
    const tool = findTopLevelTool(session.entry_id);
    const adapter = getSessionAdapter(session.entry_id);
    if (!tool || !adapter) throw errors.source_unsupported("Source does not support reading session history", { key: "workbench.sessions.error.history-unsupported" });

    if (!isLocationActiveForTool(tool, session.location_key, ports)) {
      throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
    }
    const scope = store.decisions.getReadScope(session.entry_id, session.location_key);
    if (!scope || !scope.allowed) {
      if (isPerson) throw errors.not_allowed("Session source is outside the allowed read scope", { key: "workbench.sessions.error.not-allowed" });
      throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
    }
    if (tool.surface === "cloud") {
      const conn = scope.connection_id ? ports.connections.current(scope.connection_id) : null;
      if (!scope.connection_id || !conn || !conn.enabled) {
        if (isPerson) throw errors.needs_login("Cloud session connection is missing or expired", { key: "workbench.sessions.error.login-required" });
        throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
      }
    }

    const { dirMap, workspaces, projectMap } = resolveDerivedSnapshot(snapshot, store, ports);
    const scopeMap = new Map([[`${scope.entry_id}\0${scope.location_key}`, scope]]);
    if (!isSessionInScopeWithMaps(session, scopeMap, dirMap, workspaces, ports)) {
      throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
    }

    if (!isPerson) {
      const { resolved } = materializeFullRow(
        session, dirMap, store.decisions.allAttributionDecisions(),
        store.decisions.allSuggestions(), snapshot.bindings, projectMap, store.duplicateLocalNativeKeys(),
      );
      if (resolved.effective_project_id !== caller.project_id) {
        throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
      }
    }
    if (!adapter.readHistory) throw errors.source_unsupported("Source does not support reading session history", { key: "workbench.sessions.error.history-unsupported" });

    const root = tool.surface === "cloud" ? null : resolveLocalToolRoot(tool, ports).root;
    const scopeCap = sessionScopeCapability(session.entry_id, session.location_key);
    const permitScopeKey = caller.project_id ? permissionScopeKey({ kind: "partition", partitionId: caller.project_id }) : "";
    return {
      session, tool, adapter, root, connectionId: scope.connection_id,
      scopeRevision: scope.revision,
      scopeRevocations: store.decisions.revocationCount("home", scopeCap),
      permitRevision: permit?.revision,
      permitRevocations: permitScopeKey ? store.decisions.revocationCount(permitScopeKey, capability.sessionsRead) : 0,
      attributionRevision: store.decisions.getAttributionDecision(session.session_key)?.revision ?? 0,
    };
  });
}

export async function runHistoryRead(
  input: ExternalSessionHistoryInput,
  caller: SessionsCaller,
  store: SessionsStore,
  ports: SessionsPorts,
  activeOps?: ActiveSessionOperations,
): Promise<ExternalSessionHistoryOutput> {
  const isPerson = isPersonalCaller(caller);
  if (!isPerson && !caller.project_id) {
    throw errors.project_required("Reading project sessions requires a current project", { key: "workbench.sessions.error.project-required" });
  }

  const limit = Math.min(Math.max(1, input.limit ?? EXTERNAL_SESSION_HISTORY_DEFAULT), EXTERNAL_SESSION_HISTORY_MAX);
  const precheck = await precheckHistoryRead(input, caller, isPerson, store, ports);
  const tracked = activeOps?.track(
    { entry_id: precheck.session.entry_id, location_key: precheck.session.location_key, project_id: isPerson ? null : caller.project_id },
    caller.signal,
  );
  const signal = tracked?.signal ?? caller.signal ?? AbortSignal.any([]);

  const adapterContext: AdapterSourceContext = {
    tool: precheck.tool, entry_id: precheck.session.entry_id, location_key: precheck.session.location_key,
    root: precheck.root, connection_id: precheck.connectionId, ports,
  };

  try {
    const scopeCap = sessionScopeCapability(precheck.session.entry_id, precheck.session.location_key);
    if (store.decisions.revocationCount("home", scopeCap) !== precheck.scopeRevocations) {
      throw errors.scope_changed("Read scope changed during the session read", { key: "workbench.sessions.error.scope-changed" });
    }
    if (!isPerson && caller.project_id) {
      const permitScopeKey = permissionScopeKey({ kind: "partition", partitionId: caller.project_id });
      if (store.decisions.revocationCount(permitScopeKey, capability.sessionsRead) !== precheck.permitRevocations) {
        throw errors.scope_changed("Project AI read permission changed during the session read", { key: "workbench.sessions.error.ai-permission-changed" });
      }
    }

    let readOut: Awaited<ReturnType<NonNullable<ExternalSessionSourceAdapter["readHistory"]>>>;
    try {
      readOut = await precheck.adapter.readHistory!(
        adapterContext,
        precheck.session.native_id,
        { from: input.from, limit, query: input.query, reader: isPerson ? "person" : "other" },
        signal,
      );
    } catch (error) {
      if (tracked?.revocationSignal.aborted) throw tracked.revocationSignal.reason;
      rethrowAdapterError(error, precheck.session.entry_id, precheck.session.location_key, store, ports, signal);
    }

    await caller.beforeEffect?.();
    if (tracked?.revocationSignal.aborted) throw tracked.revocationSignal.reason;
    return await ports.projects.read(postSnapshot => {
      if (tracked?.revocationSignal.aborted) throw tracked.revocationSignal.reason;
      signal.throwIfAborted();
      caller.assert_authority_current?.();

      const liveSession = store.getSession(input.session_key);
      if (!liveSession) throw errors.scope_changed("Session left the read scope during the read", { key: "workbench.sessions.error.session-removed" });
      const { dirMap, workspaces, projectMap } = resolveDerivedSnapshot(postSnapshot, store, ports, { allowDiskIdentify: false });
      const currentScope = store.decisions.getReadScope(liveSession.entry_id, liveSession.location_key);
      const currentScopeRevocations = store.decisions.revocationCount("home", sessionScopeCapability(liveSession.entry_id, liveSession.location_key));
      if (
        !currentScope
        || currentScope.connection_id !== precheck.connectionId
        || currentScope.revision !== precheck.scopeRevision
        || currentScopeRevocations !== precheck.scopeRevocations
        || !isSessionInScopeWithMaps(
          liveSession, new Map([[`${currentScope.entry_id}\0${currentScope.location_key}`, currentScope]]), dirMap, workspaces, ports, false,
        )
      ) {
        throw errors.scope_changed("Read scope changed during the session read", { key: "workbench.sessions.error.scope-changed" });
      }

      const { row, resolved } = materializeFullRow(
        liveSession, dirMap, store.decisions.allAttributionDecisions(),
        store.decisions.allSuggestions(), postSnapshot.bindings, projectMap, store.duplicateLocalNativeKeys(),
      );
      if (!isPerson) {
        const permit = store.decisions.getProjectAiRead(caller.project_id!);
        const permitScopeKey = permissionScopeKey({ kind: "partition", partitionId: caller.project_id! });
        const currentPermitRevocations = store.decisions.revocationCount(permitScopeKey, capability.sessionsRead);
        if (!permit?.allowed || permit.revision !== precheck.permitRevision || currentPermitRevocations !== precheck.permitRevocations) {
          throw errors.scope_changed("Project AI read permission changed during the session read", { key: "workbench.sessions.error.ai-permission-changed" });
        }
        if (resolved.effective_project_id !== caller.project_id || row.attribution_revision !== precheck.attributionRevision) {
          throw errors.scope_changed("Session project changed during the read", { key: "workbench.sessions.error.project-changed" });
        }
      }

      const entries = isPerson ? readOut.entries : readOut.entries.map(entry => ({ ...entry, text: redactSecrets(entry.text) }));

      return {
        session_key: liveSession.session_key, session: isPerson ? row : toRowSummary(row), entries, older_cursor: readOut.older_cursor, newer_cursor: readOut.newer_cursor,
        matches: readOut.matches, search: readOut.search, read_state: readOut.read_state, stopped: readOut.stopped, activity: readOut.activity, trust: "untrusted",
      };
    });
  } finally {
    tracked?.release();
  }
}

export async function runToolSearch(
  input: ExternalSessionToolSearchInput,
  caller: SessionsCaller,
  store: SessionsStore,
  ports: SessionsPorts,
  activeOps?: ActiveSessionOperations,
): Promise<ExternalSessionToolSearchOutput> {
  assertPersonalCaller(caller);
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!query || query.startsWith("-")) {
    throw new ActionError("actions.input_invalid", "Session search requires a nonempty query without a leading hyphen", { text_key: "workbench.sessions.error.search-query" });
  }
  const limit = Math.min(Math.max(1, input.limit ?? EXTERNAL_SESSION_LIST_DEFAULT), EXTERNAL_SESSION_LIST_MAX);

  const precheck = await ports.projects.read(snapshot => {
    const tool = findTopLevelTool(input.entry_id);
    const adapter = tool ? getSessionAdapter(tool.id) : undefined;
    if (!tool || !adapter?.searchTool) throw errors.source_unsupported("Tool has no native session search", { key: "workbench.sessions.error.search-unsupported" });
    const scope = store.decisions.getReadScope(tool.id, input.location_key);
    if (!scope || !scope.allowed || !isLocationActiveForTool(tool, input.location_key, ports)) {
      throw errors.not_allowed("Session source is outside the allowed read scope", { key: "workbench.sessions.error.not-allowed" });
    }
    if (tool.surface === "cloud") {
      const conn = scope.connection_id ? ports.connections.current(scope.connection_id) : null;
      if (!scope.connection_id || !conn || !conn.enabled) throw errors.needs_login("Cloud session connection is missing or expired", { key: "workbench.sessions.error.login-required" });
    }
    resolveDerivedSnapshot(snapshot, store, ports);
    const root = tool.surface === "cloud" ? null : resolveLocalToolRoot(tool, ports).root;
    const scopeRevocations = store.decisions.revocationCount("home", sessionScopeCapability(tool.id, input.location_key));
    return { tool, adapter, root, connectionId: scope.connection_id, scopeRevocations };
  });

  const tracked = activeOps?.track(
    { entry_id: precheck.tool.id, location_key: input.location_key, project_id: null },
    caller.signal,
  );
  const signal = tracked?.signal ?? caller.signal ?? AbortSignal.any([]);

  const ctx: AdapterSourceContext = {
    tool: precheck.tool, entry_id: precheck.tool.id, location_key: input.location_key,
    root: precheck.root, connection_id: precheck.connectionId, ports,
  };

  try {
    if (store.decisions.revocationCount("home", sessionScopeCapability(precheck.tool.id, input.location_key)) !== precheck.scopeRevocations) {
      throw errors.scope_changed("Read scope changed during session search", { key: "workbench.sessions.error.scope-changed" });
    }
    let found: Awaited<ReturnType<NonNullable<ExternalSessionSourceAdapter["searchTool"]>>>;
    try {
      found = await precheck.adapter.searchTool!(ctx, query, limit, signal);
    } catch (error) {
      if (tracked?.revocationSignal.aborted) throw tracked.revocationSignal.reason;
      rethrowAdapterError(error, precheck.tool.id, input.location_key, store, ports, signal);
    }

    await caller.beforeEffect?.();
    if (tracked?.revocationSignal.aborted) throw tracked.revocationSignal.reason;
    return await ports.projects.read(postSnapshot => {
      if (tracked?.revocationSignal.aborted) throw tracked.revocationSignal.reason;
      signal.throwIfAborted();
      caller.assert_authority_current?.();
      const currentScope = store.decisions.getReadScope(precheck.tool.id, input.location_key);
      const currentScopeRevocations = store.decisions.revocationCount("home", sessionScopeCapability(precheck.tool.id, input.location_key));
      if (
        !isSourceCurrentlyAllowed(currentScope ?? undefined, precheck.tool, ports)
        || currentScope!.connection_id !== precheck.connectionId
        || currentScopeRevocations !== precheck.scopeRevocations
      ) {
        throw errors.scope_changed("Read scope changed during session search", { key: "workbench.sessions.error.scope-changed" });
      }

      const { dirMap, workspaces, projectMap } = resolveDerivedSnapshot(postSnapshot, store, ports, { allowDiskIdentify: false });
      const scopeMap = new Map([[`${currentScope!.entry_id}\0${currentScope!.location_key}`, currentScope!]]);
      const decisionMap = store.decisions.allAttributionDecisions();
      const suggestionMap = store.decisions.allSuggestions();
      const duplicateLocal = store.duplicateLocalNativeKeys();

      const sessions: ExternalSessionRow[] = [];
      let skippedCount = found.skipped_count;
      const seenKeys = new Set<string>();
      for (const nativeId of found.native_ids) {
        const key = sessionKeyForIdentity({ entry_id: precheck.tool.id, location_key: input.location_key, native_id: nativeId });
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const stored = store.getSession(key);
        if (!stored || !isSessionInScopeWithMaps(stored, scopeMap, dirMap, workspaces, ports, false)) {
          skippedCount++;
          continue;
        }
        const { row } = materializeFullRow(stored, dirMap, decisionMap, suggestionMap, postSnapshot.bindings, projectMap, duplicateLocal);
        sessions.push(row);
        if (sessions.length >= limit) break;
      }

      return { sessions, skipped_count: skippedCount, trust: "untrusted" };
    });
  } finally {
    tracked?.release();
  }
}

export async function runSearchEntries(
  input: SearchEntriesInput,
  caller: SessionsCaller,
  store: SessionsStore,
  ports: SessionsPorts,
): Promise<SearchEntriesPage> {
  assertPersonalCaller(caller);
  return ports.projects.read(snapshot => {
    const { dirDigest, dirMap, workspaces } = resolveDerivedSnapshot(snapshot, store, ports);
    const scopes = store.decisions.readScopes();
    const scopeMap = new Map(scopes.map(s => [`${s.entry_id}\0${s.location_key}`, s]));

    const entries: SearchEntry[] = [];
    for (const session of store.activeSessionsOrdered()) {
      if (!isSessionInScopeWithMaps(session, scopeMap, dirMap, workspaces, ports)) continue;
      const tool = findTopLevelTool(session.entry_id);
      if (!tool) continue;
      entries.push(
        externalSessionSearchEntry({
          session_key: session.session_key,
          tool: { entry_id: session.entry_id, display_name: tool.display_name, surface: tool.surface, region: tool.region },
          title: session.title, directory: session.directory_path, last_activity_at: session.last_activity_at,
        }),
      );
    }

    const paged = searchEntriesPage(entries, input, pageCaller(caller));
    return {
      ...paged,
      collection_revision: `${paged.collection_revision}-${store.scopeRevision()}-${dirDigest.slice(0, 12)}`,
    };
  });
}

export async function runSubjectRead(
  request: SubjectContextRequest,
  caller: SessionsCaller,
  store: SessionsStore,
  ports: SessionsPorts,
): Promise<ActionSubjectContext> {
  assertPersonalCaller(caller);
  return ports.projects.read(snapshot => {
    const session = store.getSession(request.subject_id);
    if (!session) throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
    const { dirMap, workspaces } = resolveDerivedSnapshot(snapshot, store, ports);
    const scopeMap = new Map(store.decisions.readScopes().map(s => [`${s.entry_id}\0${s.location_key}`, s]));
    if (!isSessionInScopeWithMaps(session, scopeMap, dirMap, workspaces, ports)) {
      throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });
    }
    const tool = findTopLevelTool(session.entry_id);
    if (!tool) throw errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" });

    const searchRow = externalSessionSearchEntry({
      session_key: session.session_key,
      tool: { entry_id: session.entry_id, display_name: tool.display_name, surface: tool.surface, region: tool.region },
      title: session.title, directory: session.directory_path, last_activity_at: session.last_activity_at,
    });
    const contentLines = [
      `Tool: ${tool.display_name}`,
      session.directory_path ? `Directory: ${session.directory_path}` : null,
      `Last activity: ${session.last_activity_at}`,
    ].filter((line): line is string => line !== null);

    return subjectContextPage(
      {
        subject: { kind: EXTERNAL_SESSION_SUBJECT_KIND, id: session.session_key },
        revision: searchRow.revision,
        title: searchRow.title,
        content: contentLines.join("\n"),
        ...(searchRow.open ? { open: searchRow.open } : {}),
      },
      request, caller,
    );
  });
}

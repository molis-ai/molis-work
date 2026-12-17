import { createHash } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_TOOLS, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import {
  EXTERNAL_SESSION_SUGGEST_MAX_GROUPS,
  sessionsErrors as errors,
  type ExternalSessionAttributionSuggestInput,
  type ExternalSessionAttributionSuggestOutput,
  type ExternalSessionReadScope,
  type ExternalSessionSuggestion,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { canonicalJsonText, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { getSessionAdapter } from "./adapters/index.js";
import { canonicalEntryId, type PreparedLinkedWorkspace } from "./attribution.js";
import type {
  AdapterSourceContext,
  SessionAttributionSuggester,
  SessionProjectSnapshot,
  SessionSuggestDraftItem,
  SessionSuggestGroupMaterial,
  SessionSuggestProjectMaterial,
  SessionsPorts,
} from "./ports.js";
import { isLocationActiveForTool, isSessionInScopeWithMaps, resolveDerivedSnapshot, resolveLocalToolRoot } from "./runtime-view.js";
import type { ActiveSessionOperations } from "./session-queries.js";
import { suggestBatches } from "./suggest-input.js";
import { materializeSuggestion, sessionScopeCapability, type SessionsStore, type StoredExternalSessionRow } from "./store.js";

// R8 external model-context budget: attribution uses the first person messages in the representative session.
const OPENING_MAX_MESSAGES = 3;

interface PreparedGroup {
  group_id: string;
  directory: string | null;
  sessions: StoredExternalSessionRow[];
  tools: string[];
  titles: string[];
  input_digest: string;
}

interface SourceRevocationBaseline {
  readonly entry_id: ExternalToolId;
  readonly location_key: string;
  readonly revocations: number;
}

interface InitialSuggestionPlan {
  inScopeOrder: string[];
  uncachedGroups: PreparedGroup[];
  cachedKeys: Set<string>;
  projectMaterials: SessionSuggestProjectMaterial[];
  projectIdsByRef: string[];
  scopeMap: Map<string, ExternalSessionReadScope>;
  sourceRevocations: readonly SourceRevocationBaseline[];
}

function computeGroupInputDigest(
  directory: string | null,
  tools: readonly string[],
  titles: readonly string[],
  projects: readonly SessionSuggestProjectMaterial[],
  promptFingerprint: string,
): string {
  return createHash("sha256")
    .update(
      canonicalJsonText({
        directory,
        tools: [...tools].sort(),
        titles,
        // Invalidate suggestions made from the old newest-page sample without rereading transcripts on every cache hit.
        opening_sample: "first-user-messages",
        projects: projects.map(p => ({ name: p.name, directories: [...p.directories].sort() })),
        prompt_fingerprint: promptFingerprint,
      }, "null"),
    )
    .digest("hex")
    .slice(0, 32);
}

function buildProjectMaterials(
  snapshot: SessionProjectSnapshot,
  workspaces: readonly PreparedLinkedWorkspace[],
): { materials: SessionSuggestProjectMaterial[]; projectIdsByRef: string[] } {
  const dirsByProject = new Map<string, string[]>();
  for (const ws of workspaces) {
    for (const pid of ws.person_project_ids) {
      const list = dirsByProject.get(pid) ?? [];
      list.push(ws.canonical_path);
      dirsByProject.set(pid, list);
    }
  }
  const materials: SessionSuggestProjectMaterial[] = [];
  const projectIdsByRef: string[] = [];
  snapshot.projects.forEach((proj, idx) => {
    materials.push({
      ref: idx,
      // C-02: secrets become placeholders on the outgoing copy; the stored name is the original.
      name: redactSecrets(proj.display_name),
      directories: dirsByProject.get(proj.project_id) ?? [],
    });
    projectIdsByRef.push(proj.project_id);
  });
  return { materials, projectIdsByRef };
}

async function readOpeningMessages(
  session: StoredExternalSessionRow,
  scopeConnectionId: string | null,
  ports: SessionsPorts,
  signal: AbortSignal,
): Promise<string[] | null> {
  const adapter = getSessionAdapter(session.entry_id);
  if (!adapter?.readHistory) return [];
  const tool = EXTERNAL_TOOLS.find(
    item => canonicalEntryId(item) === session.entry_id && !item.shares_sessions_with,
  );
  if (!tool || !isLocationActiveForTool(tool, session.location_key, ports)) return [];
  const root = tool.surface === "cloud" ? null : resolveLocalToolRoot(tool, ports).root;
  const ctx: AdapterSourceContext = {
    tool, entry_id: session.entry_id, location_key: session.location_key, root, connection_id: scopeConnectionId, ports,
  };
  try {
    const out = await adapter.readHistory(ctx, session.native_id, { opening: true, limit: OPENING_MAX_MESSAGES }, signal);
    const messages: string[] = [];
    for (const entry of out.entries) {
      if (entry.role !== "you") continue;
      // C-02: secrets become placeholders on the outgoing copy; the person's message is otherwise sent whole, as written.
      const message = redactSecrets(entry.text);
      if (message.trim()) messages.push(message);
      if (messages.length >= OPENING_MAX_MESSAGES) break;
    }
    return messages;
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof ActionError && (error.code === "sessions.material_too_large" || error.code === "sessions.file_too_large")) return null;
    return [];
  }
}

function prepareSuggestionGroups(
  input: ExternalSessionAttributionSuggestInput,
  promptFingerprint: string,
  store: SessionsStore,
  ports: SessionsPorts,
): Promise<InitialSuggestionPlan> {
  return ports.projects.read(snapshot => {
    const { dirMap, workspaces } = resolveDerivedSnapshot(snapshot, store, ports);
    const { materials: projectMaterials, projectIdsByRef } = buildProjectMaterials(snapshot, workspaces);
    const scopeMap = new Map(store.decisions.readScopes().map(s => [`${s.entry_id}\0${s.location_key}`, s]));

    const inScopeRows: StoredExternalSessionRow[] = [];
    for (const key of input.session_keys) {
      const row = store.getSession(key);
      if (row && isSessionInScopeWithMaps(row, scopeMap, dirMap, workspaces, ports)) inScopeRows.push(row);
    }

    const groupMap = new Map<string, StoredExternalSessionRow[]>();
    for (const row of inScopeRows) {
      const groupKey = row.directory_key ?? `single:${row.session_key}`;
      const bucket = groupMap.get(groupKey) ?? [];
      bucket.push(row);
      groupMap.set(groupKey, bucket);
    }

    if (groupMap.size > EXTERNAL_SESSION_SUGGEST_MAX_GROUPS) {
      throw errors.too_many_groups("Too many directory groups for session filing suggestions", { key: "workbench.sessions.error.too-many-groups", args: { limit: EXTERNAL_SESSION_SUGGEST_MAX_GROUPS } });
    }

    const cachedKeys = new Set<string>();
    const uncachedGroups: PreparedGroup[] = [];
    for (const [groupKey, rows] of groupMap.entries()) {
      rows.sort((a, b) => (a.last_activity_at > b.last_activity_at ? -1 : a.last_activity_at < b.last_activity_at ? 1 : 0));
      const directory = rows[0]?.directory_path ?? null;
      const tools = [...new Set(rows.map(r => r.entry_id))];
      const titles: string[] = [];
      for (const r of rows) {
        if (!r.title) continue;
        // C-02: secrets become placeholders on the outgoing copy.
        const title = redactSecrets(r.title);
        if (title && !titles.includes(title)) titles.push(title);
      }
      const digest = computeGroupInputDigest(directory, tools, titles, projectMaterials, promptFingerprint);
      const group: PreparedGroup = { group_id: groupKey, directory, sessions: rows, tools, titles, input_digest: digest };

      if (!input.retry && rows.every(row => {
        const existing = store.decisions.getSuggestion(row.session_key);
        return Boolean(existing && existing.status !== "failed" && existing.input_digest === digest && existing.prompt_fingerprint === promptFingerprint);
      })) {
        for (const row of rows) cachedKeys.add(row.session_key);
        continue;
      }
      uncachedGroups.push(group);
    }

    const sourceRevocations = [...new Map(
      uncachedGroups
        .flatMap(group => group.sessions)
        .map(row => [`${row.entry_id}\0${row.location_key}`, {
          entry_id: row.entry_id,
          location_key: row.location_key,
          revocations: store.decisions.revocationCount("home", sessionScopeCapability(row.entry_id, row.location_key)),
        }] as const),
    ).values()];

    return { inScopeOrder: inScopeRows.map(r => r.session_key), uncachedGroups, cachedKeys, projectMaterials, projectIdsByRef, scopeMap, sourceRevocations };
  });
}

async function* readGroupMaterials(initial: InitialSuggestionPlan, ports: SessionsPorts, signal: AbortSignal, failed: SuggestFailures): AsyncGenerator<SessionSuggestGroupMaterial> {
  for (let idx = 0; idx < initial.uncachedGroups.length; idx++) {
    signal.throwIfAborted();
    const group = initial.uncachedGroups[idx]!;
    const lead = group.sessions[0]!;
    const scopeRow = initial.scopeMap.get(`${lead.entry_id}\0${lead.location_key}`);
    const opening = await readOpeningMessages(lead, scopeRow?.connection_id ?? null, ports, signal);
    if (opening === null) { failed.set(idx, "material_too_large"); continue; }
    yield {
      ref: idx,
      tools: group.tools,
      // C-02: secrets become placeholders on the outgoing copy.
      directory: group.directory ? redactSecrets(group.directory) : null,
      titles: group.titles,
      opening,
    };
  }
}

type SuggestFailures = Map<number, NonNullable<ExternalSessionSuggestion["reason_code"]> | null>;

async function queryModelForGroups(
  suggester: SessionAttributionSuggester | null,
  initial: InitialSuggestionPlan,
  ports: SessionsPorts,
  signal: AbortSignal,
  beforeDispatch: () => void | Promise<void>,
): Promise<{ items: Map<number, SessionSuggestDraftItem>; failed: SuggestFailures }> {
  const items = new Map<number, SessionSuggestDraftItem>();
  const failed: SuggestFailures = new Map();
  if (!initial.uncachedGroups.length) return { items, failed };
  if (!suggester) {
    for (const ref of initial.uncachedGroups.keys()) failed.set(ref, null);
    return { items, failed };
  }
  // Nothing of a group is dropped to fit: past the budget the groups go in several calls, each numbered from 0 as the model reads it.
  for await (const batch of suggestBatches(readGroupMaterials(initial, ports, signal, failed), initial.projectMaterials)) {
    if ("tooLarge" in batch) {
      failed.set(batch.tooLarge, "material_too_large");
      continue;
    }
    const { input, refs } = batch;
    try {
      const draft = await suggester.suggest(input, signal, beforeDispatch);
      for (const item of Array.isArray(draft?.items) ? draft.items : []) {
        if (typeof item.group === "number" && Number.isInteger(item.group) && item.group >= 0 && item.group < refs.length) items.set(refs[item.group]!, item);
      }
    } catch (error) {
      if (signal.aborted || (error instanceof ActionError && error.code === "sessions.scope_changed")) throw error;
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const reason = code === "RESOURCE_CAPACITY_FULL" || code === "agent.material_capacity_full" ? "material_capacity_full"
        : code === "agent.material_too_large" || code === "agent.material_batch_too_large" || code === "RESOURCE_LIMIT_EXCEEDED" ? "material_too_large"
        : null;
      for (const ref of refs) failed.set(ref, reason);
    }
  }
  return { items, failed };
}

function sanitizeDraftItem(
  rawItem: SessionSuggestDraftItem | undefined,
  modelFailed: boolean,
  projectIdsByRef: readonly string[],
  projectMap: ReadonlyMap<string, { project_id: string; display_name: string }>,
): {
  status: "ready" | "no_match" | "failed";
  chosenProjectId: string | null;
  alternativeIds: string[];
  reason: string;
  evidence: Array<{ kind: "directory" | "title" | "message"; text: string }>;
} {
  let chosenProjectId: string | null = null;
  const alternativeIds: string[] = [];
  let reason = "";
  const evidence: Array<{ kind: "directory" | "title" | "message"; text: string }> = [];
  let status: "ready" | "no_match" | "failed" = modelFailed ? "failed" : "no_match";
  if (modelFailed || !rawItem) return { status, chosenProjectId, alternativeIds, reason, evidence };

  if (typeof rawItem.project === "number" && Number.isInteger(rawItem.project) && rawItem.project >= 0 && rawItem.project < projectIdsByRef.length) {
    const pid = projectIdsByRef[rawItem.project]!;
    if (projectMap.has(pid)) {
      chosenProjectId = pid;
      status = "ready";
    }
  }
  if (Array.isArray(rawItem.alternatives)) {
    for (const altRef of rawItem.alternatives) {
      if (typeof altRef === "number" && Number.isInteger(altRef) && altRef >= 0 && altRef < projectIdsByRef.length) {
        const pid = projectIdsByRef[altRef]!;
        if (pid !== chosenProjectId && projectMap.has(pid) && !alternativeIds.includes(pid)) alternativeIds.push(pid);
      }
    }
  }
  if (typeof rawItem.reason === "string") {
    reason = redactSecrets(rawItem.reason).replace(/\s+/gu, " ").trim();
  }
  if (Array.isArray(rawItem.evidence)) {
    for (const ev of rawItem.evidence) {
      if (ev && (ev.kind === "directory" || ev.kind === "title" || ev.kind === "message") && typeof ev.text === "string" && ev.text.trim()) {
        evidence.push({ kind: ev.kind, text: redactSecrets(ev.text).replace(/\s+/gu, " ").trim() });
      }
    }
  }
  return { status, chosenProjectId, alternativeIds, reason, evidence };
}

export async function runAttributionSuggest(
  input: ExternalSessionAttributionSuggestInput,
  caller: ActionCallContext & Partial<Pick<ActionExecutionContext, "beforeEffect">>,
  store: SessionsStore,
  ports: SessionsPorts,
  activeOps?: ActiveSessionOperations,
): Promise<ExternalSessionAttributionSuggestOutput> {
  const signal = caller.signal ?? AbortSignal.any([]);
  const suggester = typeof ports.suggester === "function" ? ports.suggester() : ports.suggester;
  const promptFingerprint = suggester ? suggester.promptFingerprint() : "";

  const initial = await prepareSuggestionGroups(input, promptFingerprint, store, ports);
  if (initial.inScopeOrder.length === 0) return { suggestions: [] };

  const tracked = activeOps && initial.sourceRevocations.length > 0
    ? initial.sourceRevocations.map(target => activeOps.track({ entry_id: target.entry_id, location_key: target.location_key, project_id: null }, signal))
    : [];
  const querySignal = tracked.length > 0 ? AbortSignal.any([signal, ...tracked.map(item => item.revocationSignal)]) : signal;
  const assertSuggestScopesCurrent = () => {
    const revoked = tracked.find(item => item.revocationSignal.aborted);
    if (revoked) throw revoked.revocationSignal.reason;
    for (const target of initial.sourceRevocations) {
      if (store.decisions.revocationCount("home", sessionScopeCapability(target.entry_id, target.location_key)) !== target.revocations) {
        throw errors.scope_changed("Read scope changed during filing suggestions", { key: "workbench.sessions.error.scope-changed" });
      }
    }
  };

  const beforeDispatch = async () => {
    assertSuggestScopesCurrent();
    await caller.beforeEffect?.();
    assertSuggestScopesCurrent();
    await ports.projects.read(snapshot => {
      assertSuggestScopesCurrent();
      querySignal.throwIfAborted();
      caller.assert_authority_current?.();
      const { dirMap, workspaces } = resolveDerivedSnapshot(snapshot, store, ports, { allowDiskIdentify: false });
      const scopes = new Map(store.decisions.readScopes().map(scope => [`${scope.entry_id}\0${scope.location_key}`, scope]));
      for (const group of initial.uncachedGroups) for (const row of group.sessions) {
        const live = store.getSession(row.session_key);
        if (!live || !isSessionInScopeWithMaps(live, scopes, dirMap, workspaces, ports, false)) {
          throw errors.scope_changed("Read scope changed before filing suggestions", { key: "workbench.sessions.error.scope-changed" });
        }
      }
    });
  };
  try {
    if (initial.sourceRevocations.length > 0) {
      assertSuggestScopesCurrent();
      const liveScopes = new Map(store.decisions.readScopes().map(scope => [`${scope.entry_id}\0${scope.location_key}`, scope]));
      for (const target of initial.sourceRevocations) {
        if (!liveScopes.get(`${target.entry_id}\0${target.location_key}`)?.allowed) {
          throw errors.scope_changed("Read scope changed before filing suggestions", { key: "workbench.sessions.error.scope-changed" });
        }
      }
    }
    const { items: draftByGroup, failed } = await queryModelForGroups(suggester ?? null, initial, ports, querySignal, beforeDispatch);
    assertSuggestScopesCurrent();

    await caller.beforeEffect?.();
    assertSuggestScopesCurrent();
    const nowIso = (ports.clock ?? (() => new Date()))().toISOString();

    return await ports.projects.read(postSnapshot => {
      assertSuggestScopesCurrent();
      querySignal.throwIfAborted();
      caller.assert_authority_current?.();
      const { dirMap, workspaces, projectMap } = resolveDerivedSnapshot(postSnapshot, store, ports, { allowDiskIdentify: false });
      const postScopeMap = new Map(store.decisions.readScopes().map(s => [`${s.entry_id}\0${s.location_key}`, s]));

      const freshByKey = new Map<string, ExternalSessionSuggestion>();
      for (const key of initial.cachedKeys) {
        const suggestion = materializeSuggestion(store.decisions.getSuggestion(key), projectMap);
        if (suggestion) freshByKey.set(key, suggestion);
      }
      store.inTransaction(() => {
        for (let idx = 0; idx < initial.uncachedGroups.length; idx++) {
          const group = initial.uncachedGroups[idx]!;
          const reason_code = failed.get(idx);
          const sanitized = sanitizeDraftItem(draftByGroup.get(idx), failed.has(idx), initial.projectIdsByRef, projectMap);
          for (const sessionRow of group.sessions) {
            const liveRow = store.getSession(sessionRow.session_key);
            if (!liveRow || !isSessionInScopeWithMaps(liveRow, postScopeMap, dirMap, workspaces, ports, false)) {
              freshByKey.delete(sessionRow.session_key);
              continue;
            }
            const stored = {
              session_key: liveRow.session_key,
              status: sanitized.status,
              project_id: sanitized.status === "ready" ? sanitized.chosenProjectId : null,
              alternatives: sanitized.alternativeIds,
              reason: sanitized.reason,
              ...(reason_code ? { reason_code } : {}),
              evidence: sanitized.evidence,
              input_digest: group.input_digest,
              prompt_fingerprint: promptFingerprint,
              created_at: nowIso,
            };
            store.decisions.upsertSuggestion(stored);
            const materialized = materializeSuggestion(stored, projectMap);
            if (materialized) freshByKey.set(liveRow.session_key, materialized);
          }
        }

        for (const [sessionKey] of [...freshByKey.entries()]) {
          const liveRow = store.getSession(sessionKey);
          if (!liveRow || !isSessionInScopeWithMaps(liveRow, postScopeMap, dirMap, workspaces, ports, false)) {
            freshByKey.delete(sessionKey);
          }
        }
      });

      return {
        suggestions: initial.inScopeOrder
          .map(key => ({ session_key: key, suggestion: freshByKey.get(key) }))
          .filter((item): item is { session_key: string; suggestion: ExternalSessionSuggestion } => item.suggestion !== undefined),
      };
    });
  } catch (error) {
    const revoked = tracked.find(item => item.revocationSignal.aborted);
    if (revoked) throw revoked.revocationSignal.reason;
    throw error;
  } finally {
    for (const item of tracked) item.release();
  }
}

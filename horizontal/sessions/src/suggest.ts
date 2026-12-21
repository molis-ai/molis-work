import { createHash, randomUUID } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { RUN_MATERIAL_BYTES, type AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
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
import type {
  AdapterSourceContext,
  SessionAttributionSuggester,
  SessionSuggestDraftItem,
  SessionSuggestGroupMaterial,
  SessionSuggestInput,
  SessionSuggestProjectMaterial,
  SessionsPorts,
} from "./ports.js";
import {
  collectProjectDirectories,
  findTopLevelTool,
  isLocationActiveForTool,
  isSessionInScopeWithMaps,
  nowIso,
  resolveDerivedSnapshot,
  resolveLocalToolRoot,
  scopeMapOf,
  sourceKey,
} from "./runtime-view.js";
import type { ActiveSessionOperations } from "./session-queries.js";
import { materializeSuggestion, sessionScopeCapability, type SessionsStore, type StoredExternalSessionRow } from "./store.js";

// R8 external model-context budget: UTF-16 units in the serialized groups and project catalog of one attribution request.
export const SUGGEST_INPUT_BUDGET_CHARS = 160_000;
// R8 external model-context budget: attribution uses the first person messages in the representative session.
const OPENING_MAX_MESSAGES = 3;

const material = (title: string, text: string): AgentOnDemandTextMaterial => ({
  material_id: `material:${randomUUID()}`, title, text, delivery: "on-demand",
});
const isValidRef = (value: unknown, length: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < length;

type CatalogRef = NonNullable<SessionSuggestInput["project_catalog"]>;
type Batch = { input: SessionSuggestInput; refs: number[] };

/** Reserve space for short references, then use the remaining space for whole strings in opening order. */
function prepareGroup(source: SessionSuggestGroupMaterial, projects: SessionSuggestProjectMaterial[], catalog: AgentOnDemandTextMaterial) {
  const candidates = new Map<string, { material: AgentOnDemandTextMaterial; occurrences: number }>();
  const reserve = (value: string, title: string): string => {
    let candidate = candidates.get(value);
    if (!candidate) {
      const attachment = material(title, value);
      if (value.length <= attachment.material_id.length && JSON.stringify(value).length <= JSON.stringify(attachment.material_id).length) return value;
      candidate = { material: attachment, occurrences: 0 };
      candidates.set(value, candidate);
    }
    candidate.occurrences++;
    return candidate.material.material_id;
  };
  const group = {
    ref: 0, tools: source.tools,
    opening: source.opening.map(text => reserve(text, "Opening message")),
    titles: source.titles.map(text => reserve(text, "Session title")),
    directory: source.directory === null ? null : reserve(source.directory, "Session directory"),
  };
  const catalogRef: CatalogRef | undefined =
    catalog.text.length > SUGGEST_INPUT_BUDGET_CHARS || JSON.stringify({ groups: [group], projects }).length > SUGGEST_INPUT_BUDGET_CHARS
      ? { material_id: catalog.material_id, count: projects.length }
      : undefined;
  let remaining = SUGGEST_INPUT_BUDGET_CHARS - JSON.stringify({ groups: [group], projects: catalogRef ?? projects }).length;
  let bytes = 0;
  for (const [value, candidate] of candidates) {
    const refSize = JSON.stringify(candidate.material.material_id).length;
    const extra = value.length <= remaining + refSize ? (JSON.stringify(value).length - refSize) * candidate.occurrences : Infinity;
    if (extra <= remaining) { remaining -= extra; candidates.delete(value); continue; }
    const size = Buffer.byteLength(value);
    if (size > RUN_MATERIAL_BYTES.item) return undefined;
    bytes += Math.max(RUN_MATERIAL_BYTES.minimumPerResource, size);
  }
  const deliver = (value: string) => candidates.get(value)?.material.material_id ?? value;
  return {
    group: { ...group, opening: source.opening.map(deliver), titles: source.titles.map(deliver), directory: source.directory === null ? null : deliver(source.directory) },
    materials: Array.from(candidates.values(), item => item.material), bytes, catalogRef,
  };
}

/** Keep only the in-flight batch and next group in memory. Number refs locally for dispatch and map results back to the caller. */
async function* suggestBatches(groups: AsyncIterable<SessionSuggestGroupMaterial>, projects: SessionSuggestProjectMaterial[]): AsyncGenerator<Batch | { tooLarge: number }> {
  const catalog = material("Candidate projects (JSON)", JSON.stringify(projects));
  const catalogSize = Buffer.byteLength(catalog.text);
  let batch: Batch | undefined;
  let bytes = 0;
  for await (const source of groups) {
    const packed = prepareGroup(source, projects, catalog);
    const catalogBytes = packed?.catalogRef ? Math.max(RUN_MATERIAL_BYTES.minimumPerResource, catalogSize) : 0;
    if (!packed || (packed.catalogRef && catalogSize > RUN_MATERIAL_BYTES.item) || catalogBytes + packed.bytes > RUN_MATERIAL_BYTES.batch) {
      yield { tooLarge: source.ref };
      continue;
    }
    const { group, catalogRef } = packed;
    if (batch && (Boolean(batch.input.project_catalog) !== Boolean(catalogRef) || bytes + packed.bytes > RUN_MATERIAL_BYTES.batch
      || JSON.stringify({ groups: [...batch.input.groups, { ...group, ref: batch.refs.length }], projects: catalogRef ?? projects }).length > SUGGEST_INPUT_BUDGET_CHARS)) {
      yield batch;
      batch = undefined;
    }
    if (!batch) {
      batch = { refs: [], input: { groups: [], projects: catalogRef ? [] : projects, ...(catalogRef ? { project_catalog: catalogRef, text_materials: [catalog] } : {}) } };
      bytes = catalogBytes;
    }
    batch.input.groups.push({ ...group, ref: batch.refs.length });
    batch.refs.push(source.ref);
    if (packed.materials.length) (batch.input.text_materials ??= []).push(...packed.materials);
    bytes += packed.bytes;
  }
  if (batch) yield batch;
}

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

type SuggestFailures = Map<number, NonNullable<ExternalSessionSuggestion["reason_code"]> | null>;

function computeGroupInputDigest(
  directory: string | null,
  tools: readonly string[],
  titles: readonly string[],
  projects: readonly SessionSuggestProjectMaterial[],
  promptFingerprint: string,
): string {
  return createHash("sha256").update(canonicalJsonText({
    directory, tools: [...tools].sort(), titles, opening_sample: "first-user-messages",
    projects: projects.map(p => ({ name: p.name, directories: [...p.directories].sort() })),
    prompt_fingerprint: promptFingerprint,
  }, "null")).digest("hex").slice(0, 32);
}

async function readOpeningMessages(session: StoredExternalSessionRow, scopeConnectionId: string | null, ports: SessionsPorts, signal: AbortSignal): Promise<string[] | null> {
  const adapter = getSessionAdapter(session.entry_id);
  const tool = findTopLevelTool(session.entry_id);
  if (!adapter?.readHistory || !tool || !isLocationActiveForTool(tool, session.location_key, ports)) return [];
  const ctx: AdapterSourceContext = {
    tool, entry_id: session.entry_id, location_key: session.location_key,
    root: tool.surface === "cloud" ? null : resolveLocalToolRoot(tool, ports).root,
    connection_id: scopeConnectionId, ports,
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
    const dirsByProject = collectProjectDirectories(workspaces);
    const projectMaterials: SessionSuggestProjectMaterial[] = [];
    const projectIdsByRef: string[] = [];
    snapshot.projects.forEach((proj, idx) => {
      // C-02: secrets become placeholders on the outgoing copy; the stored name is the original.
      projectMaterials.push({ ref: idx, name: redactSecrets(proj.display_name), directories: dirsByProject.get(proj.project_id) ?? [] });
      projectIdsByRef.push(proj.project_id);
    });
    const scopeMap = scopeMapOf(store.decisions.readScopes());
    const inScopeRows = input.session_keys.flatMap(key => {
      const row = store.getSession(key);
      return row && isSessionInScopeWithMaps(row, scopeMap, dirMap, workspaces, ports) ? [row] : [];
    });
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
        const title = redactSecrets(r.title);
        if (title && !titles.includes(title)) titles.push(title);
      }
      const digest = computeGroupInputDigest(directory, tools, titles, projectMaterials, promptFingerprint);
      if (!input.retry && rows.every(row => {
        const existing = store.decisions.getSuggestion(row.session_key);
        return Boolean(existing && existing.status !== "failed" && existing.input_digest === digest && existing.prompt_fingerprint === promptFingerprint);
      })) {
        for (const row of rows) cachedKeys.add(row.session_key);
        continue;
      }
      uncachedGroups.push({ group_id: groupKey, directory, sessions: rows, tools, titles, input_digest: digest });
    }
    const sourceRevocations = [...new Map(
      uncachedGroups.flatMap(g => g.sessions).map(row => [sourceKey(row.entry_id, row.location_key), {
        entry_id: row.entry_id, location_key: row.location_key,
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
    const opening = await readOpeningMessages(lead, initial.scopeMap.get(sourceKey(lead.entry_id, lead.location_key))?.connection_id ?? null, ports, signal);
    if (opening === null) { failed.set(idx, "material_too_large"); continue; }
    yield { ref: idx, tools: group.tools, directory: group.directory ? redactSecrets(group.directory) : null, titles: group.titles, opening };
  }
}

async function queryModelForGroups(
  suggester: SessionAttributionSuggester | null,
  initial: InitialSuggestionPlan,
  ports: SessionsPorts,
  signal: AbortSignal,
  beforeDispatch: () => void | Promise<void>,
) {
  const items = new Map<number, SessionSuggestDraftItem>();
  const failed: SuggestFailures = new Map();
  if (!initial.uncachedGroups.length) return { items, failed };
  if (!suggester) { for (const ref of initial.uncachedGroups.keys()) failed.set(ref, null); return { items, failed }; }
  for await (const batch of suggestBatches(readGroupMaterials(initial, ports, signal, failed), initial.projectMaterials)) {
    if ("tooLarge" in batch) { failed.set(batch.tooLarge, "material_too_large"); continue; }
    try {
      const draft = await suggester.suggest(batch.input, signal, beforeDispatch);
      for (const item of Array.isArray(draft?.items) ? draft.items : []) {
        if (isValidRef(item.group, batch.refs.length)) items.set(batch.refs[item.group]!, item);
      }
    } catch (error) {
      if (signal.aborted || (error instanceof ActionError && error.code === "sessions.scope_changed")) throw error;
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const reason = code === "RESOURCE_CAPACITY_FULL" || code === "agent.material_capacity_full" ? "material_capacity_full"
        : code === "agent.material_too_large" || code === "agent.material_batch_too_large" || code === "RESOURCE_LIMIT_EXCEEDED" ? "material_too_large"
        : null;
      for (const ref of batch.refs) failed.set(ref, reason);
    }
  }
  return { items, failed };
}

function sanitizeDraftItem(
  rawItem: SessionSuggestDraftItem | undefined,
  modelFailed: boolean,
  projectIdsByRef: readonly string[],
  projectMap: ReadonlyMap<string, { project_id: string; display_name: string }>,
) {
  let chosenProjectId: string | null = null;
  const alternativeIds: string[] = [];
  let reason = "";
  const evidence: Array<{ kind: "directory" | "title" | "message"; text: string }> = [];
  let status: "ready" | "no_match" | "failed" = modelFailed ? "failed" : "no_match";
  if (modelFailed || !rawItem) return { status, chosenProjectId, alternativeIds, reason, evidence };

  if (isValidRef(rawItem.project, projectIdsByRef.length)) {
    const pid = projectIdsByRef[rawItem.project]!;
    if (projectMap.has(pid)) { chosenProjectId = pid; status = "ready"; }
  }
  for (const altRef of Array.isArray(rawItem.alternatives) ? rawItem.alternatives : []) {
    if (!isValidRef(altRef, projectIdsByRef.length)) continue;
    const pid = projectIdsByRef[altRef]!;
    if (pid !== chosenProjectId && projectMap.has(pid) && !alternativeIds.includes(pid)) alternativeIds.push(pid);
  }
  if (typeof rawItem.reason === "string") reason = redactSecrets(rawItem.reason).replace(/\s+/gu, " ").trim();
  for (const ev of Array.isArray(rawItem.evidence) ? rawItem.evidence : []) {
    if (ev && (ev.kind === "directory" || ev.kind === "title" || ev.kind === "message") && typeof ev.text === "string" && ev.text.trim()) {
      evidence.push({ kind: ev.kind, text: redactSecrets(ev.text).replace(/\s+/gu, " ").trim() });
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
      const scopes = scopeMapOf(store.decisions.readScopes());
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
      const liveScopes = scopeMapOf(store.decisions.readScopes());
      for (const target of initial.sourceRevocations) {
        if (!liveScopes.get(sourceKey(target.entry_id, target.location_key))?.allowed) {
          throw errors.scope_changed("Read scope changed before filing suggestions", { key: "workbench.sessions.error.scope-changed" });
        }
      }
    }
    const { items: draftByGroup, failed } = await queryModelForGroups(suggester ?? null, initial, ports, querySignal, beforeDispatch);
    assertSuggestScopesCurrent();
    await caller.beforeEffect?.();
    assertSuggestScopesCurrent();
    const createdAt = nowIso(ports);

    return await ports.projects.read(postSnapshot => {
      assertSuggestScopesCurrent();
      querySignal.throwIfAborted();
      caller.assert_authority_current?.();
      const { dirMap, workspaces, projectMap } = resolveDerivedSnapshot(postSnapshot, store, ports, { allowDiskIdentify: false });
      const postScopeMap = scopeMapOf(store.decisions.readScopes());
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
              session_key: liveRow.session_key, status: sanitized.status,
              project_id: sanitized.status === "ready" ? sanitized.chosenProjectId : null,
              alternatives: sanitized.alternativeIds, reason: sanitized.reason,
              ...(reason_code ? { reason_code } : {}), evidence: sanitized.evidence,
              input_digest: group.input_digest, prompt_fingerprint: promptFingerprint, created_at: createdAt,
            };
            store.decisions.upsertSuggestion(stored);
            const materialized = materializeSuggestion(stored, projectMap);
            if (materialized) freshByKey.set(liveRow.session_key, materialized);
          }
        }
        for (const [sessionKey] of [...freshByKey.entries()]) {
          const liveRow = store.getSession(sessionKey);
          if (!liveRow || !isSessionInScopeWithMaps(liveRow, postScopeMap, dirMap, workspaces, ports, false)) freshByKey.delete(sessionKey);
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

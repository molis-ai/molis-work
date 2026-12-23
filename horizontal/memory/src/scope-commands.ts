import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentMemoryScopePreview, AgentRecalledMemory } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_KINDS, MEMORY_SOURCES, memorySceneOfCaller,
  type MemoryChange, type MemoryClearResult, type MemoryExportPackage, type MemoryHistoryResponse,
  type MemoryItem, type MemoryLedgerPort, type MemoryListRequest, type MemoryListResponse,
  type MemoryManagementItem, type MemoryManagementKind, type MemoryMetaRecord,
  type MemoryPageRequest, type MemoryPageResponse, type MemoryPrefs, type MemoryRecallRequest,
  type MemoryRecallResponse, type MemoryRecalled, type MemoryScope, type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { isDeepStrictEqual } from "node:util";
import { readChangeContent } from "./change-content.js";
import { memoryActor, applies, changeView, EXPLICIT_SOURCES, fromEntryMeta, isExpired, isMergedAway, MEMORY_PACKAGE_VERSION, mergedInto, packageFingerprint, readPackage, revisionView, useTitle, visibleTo } from "./facts.js";
import { learnedInSession, type MemoryForgettingApi } from "./forgetting.js";
import type { MemoryOperations } from "./operations.js";
import { belongsToMemorySession, callerClassAllowed, memoryClassReadPossible } from "./policy.js";
import { consumerAccess, consumerLabel, type MemoryPreferencesApi } from "./preferences.js";
import { formatMemoryDate, freezeCaller, memoryErrors, optSignal, personOnly, placeOf, projectOf, refusedAsNothing, sdkScope, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryPageLimits, type MemorySourceSession } from "./support.js";
import { isMemoryClearPlan, saveTask, type MemoryClearPlan } from "./tasks.js";

export interface Located { scope: MemoryScope; owner: string; entry: MemoryBackendEntry; meta: MemoryMetaRecord; project?: string | null }
const DEFAULT_PAGE_LIMITS: MemoryPageLimits = { defaultLimit: 40, scanLimit: 200 };

export type MemoryRunRecipe = AgentRecalledMemory;

export interface ScopeCommandsPorts {
  beforeEffect?(): void | Promise<void>;
  assertCurrent?(): void;
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  preferences: MemoryPreferencesApi;
  operations: MemoryOperations;
  forgetting: MemoryForgettingApi;
  now: () => Date;
  newId: () => string;
  timeZone?: string;
  locale?: string | (() => string | undefined);
  limits?: Partial<MemoryPageLimits>;
  sourceSession?: MemorySourceSession;
  importEntry(caller: MemoryCaller, scope: MemoryScope, entry: MemoryExportPackage["entries"][number], origin: string): Promise<MemoryWriteResult>;
  recordClear(caller: MemoryCaller, scope: MemoryScope, owner: string, removed: number, complete: boolean): void;
  countPending(caller: MemoryCaller, scope: MemoryScope | "all"): Promise<number>;
}

function pageFilter(input: MemoryPageRequest["filter"] = {}): NonNullable<MemoryPageRequest["filter"]> {
  const out: NonNullable<MemoryPageRequest["filter"]> = {};
  for (const key of ["scenes", "kinds", "lifecycles", "states", "sources"] as const) {
    const values = input[key];
    if (values !== undefined) {
      if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !value))
        throw memoryErrors.invalid("Memory filter requires a nonempty string", { key: "common.error.invalid" });
      Object.assign(out, { [key]: [...new Set(values)].sort() });
    }
  }
  for (const key of ["expired", "unclassified"] as const) if (input[key] !== undefined) {
    if (typeof input[key] !== "boolean") throw memoryErrors.invalid("Memory filter requires a boolean", { key: "common.error.invalid" });
    out[key] = input[key];
  }
  return out;
}

export interface MemoryScopeCommandsApi {
  prefsAt(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): MemoryPrefs;
  prefsPhase(): { at(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): MemoryPrefs; assertCurrent(): void };
  scopesFor(caller: MemoryCaller, requested?: readonly MemoryScope[], lenient?: boolean): Array<{ scope: MemoryScope; owner: string; project: string | null }>;
  /** `anySession`: a session's caller also reads what belongs to no session. `merged`: with the duplicates merged away, which nothing shows. */
  located(caller: MemoryCaller, scope: MemoryScope, owner: string, also?: { anySession?: boolean; merged?: boolean }): Promise<Located[]>;
  find(caller: MemoryCaller, memoryId: string, allowNonSession?: boolean): Promise<Located>;
  item(located: Located): MemoryItem;
  list(caller: MemoryCaller, request?: MemoryListRequest): Promise<MemoryListResponse>;
  recall(caller: MemoryCaller, request?: MemoryRecallRequest, options?: { beforeEffect?: () => void | Promise<void>; readMode?: "explicit" | "task" }): Promise<MemoryRecallResponse>;
  forRun(caller: MemoryCaller, request: MemoryRecallRequest, options?: { skip?: boolean; budgetTokens?: number }): MemoryRunRecipe;
  changes(caller: MemoryCaller, filter?: { scope?: MemoryScope | "all"; work_id?: string; limit?: number }): Promise<MemoryChange[]>;
  history(caller: MemoryCaller, memoryId: string): Promise<MemoryHistoryResponse>;
  page(caller: MemoryCaller, request?: MemoryPageRequest): Promise<MemoryPageResponse>;
  clearScope(caller: MemoryCaller, scope: MemoryScope): Promise<MemoryClearResult>;
  exportScope(caller: MemoryCaller, scope: MemoryScope): Promise<MemoryExportPackage>;
  importScope(caller: MemoryCaller, scope: MemoryScope, pack: unknown): Promise<{ written: number; skipped: number; refused: number }>;
}

/** Scope reads, management pages, recall orchestration, run recipe, clearing, export and import. */
export function createMemoryScopeCommands(ports: ScopeCommandsPorts): MemoryScopeCommandsApi {
  const limits: MemoryPageLimits = { ...DEFAULT_PAGE_LIMITS, ...ports.limits };
  if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1))
    throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" });

  const prefsAt = (actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): MemoryPrefs =>
    ports.preferences.prefsAt(actorId, where);

  const prefsPhase = () => {
    const profiles = new Map<string, { actorId: string; scope: MemoryScope; owner: string; project: string | null; prefs: MemoryPrefs }>();
    return {
      at: (actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): MemoryPrefs => {
        const project = where.project ?? null, key = JSON.stringify([actorId, where.scope, where.owner, project]);
        let profile = profiles.get(key);
        if (!profile) { profile = { actorId, scope: where.scope, owner: where.owner, project, prefs: prefsAt(actorId, where) }; profiles.set(key, profile); }
        return profile.prefs;
      },
      assertCurrent: () => {
        for (const profile of profiles.values()) if (!isDeepStrictEqual(profile.prefs, prefsAt(profile.actorId, profile)))
          throw memoryErrors.off("Memory settings changed during read", { key: "workbench.memory.error.settings-changed" });
      },
    };
  };

  const scopesFor = (caller: MemoryCaller, requested?: readonly MemoryScope[], lenient = false) => {
    const wanted = requested?.length ? requested : (["personal", "project", "character"] as MemoryScope[]);
    const out: Array<{ scope: MemoryScope; owner: string; project: string | null }> = [];
    for (const scope of new Set(wanted)) {
      if (scope === "project" && !caller.project_id) {
        if (lenient || !requested?.length) continue;
        throw memoryErrors.scope("Project memory requires a project", { key: "workbench.memory.error.no-project" });
      }
      if (scope === "character" && !caller.character) {
        if (caller.person && caller.project_id) {
          for (const owner of ports.ledger.owners(caller.project_id).filter(entry => entry.scope === "character"))
            out.push({ scope: "character", owner: owner.owner, project: caller.project_id });
          continue;
        }
        if (lenient || !requested?.length) continue;
        throw memoryErrors.scope("Character memory requires a character in this run", { key: "workbench.memory.error.no-character" });
      }
      out.push(placeOf(caller, scope));
    }
    return out;
  };

  const located = async (caller: MemoryCaller, scope: MemoryScope, owner: string, also: { anySession?: boolean; merged?: boolean } = {}): Promise<Located[]> => {
    const entries = await ports.backend.withCaller(caller).list(scope, owner);
    const project = projectOf(scope, owner, caller.project_id);
    const forgetting = ports.forgetting.readPhase(), prefs = prefsPhase();
    const result = entries.flatMap(entry => {
      if (forgetting.hidden({ scope, owner }, "memory", entry.memory_id) || isMergedAway(entry) && !also.merged) return [];
      if (!belongsToMemorySession(caller, entry.meta) && !(also.anySession && !entry.meta.session_ref && entry.meta.classification?.lifecycle !== "session")) return [];
      const meta = fromEntryMeta({ memory_id: entry.memory_id, scope, owner, meta: entry.meta, ...(entry.disabled ? { disabled: entry.disabled } : {}),
        created_at_ms: entry.created_at_ms, updated_at_ms: entry.updated_at_ms });
      return meta && callerClassAllowed(prefs.at(caller.actor_id, { scope, owner, project }), caller, scope, entry.meta,
        caller.context_selection ? "explicit" : caller.purpose === "task" ? "task" : "explicit") ? [{ scope, owner, entry, project, meta }] : [];
    });
    prefs.assertCurrent(); forgetting.assertCurrent();
    return result;
  };

  const find = async (caller: MemoryCaller, memoryId: string, allowNonSession = false): Promise<Located> => {
    for (const where of scopesFor(caller, undefined, true)) {
      const reading = located(caller, where.scope, where.owner, { anySession: allowNonSession });
      const found = (await (caller.person ? reading : refusedAsNothing(reading))).find(entry => entry.entry.memory_id === memoryId);
      if (found && visibleTo(caller, found.meta)) return found;
    }
    throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
  };

  const item = (one: Located): MemoryItem => {
    const meta = one.meta, use = ports.ledger.lastUse(one.entry.memory_id);
    const expired = meta.state === "active" && isExpired(meta, ports.now());
    const character = one.scope === "character" ? ports.ledger.owners(one.project ?? "").find(owner => owner.scope === "character" && owner.owner === one.owner) : undefined;
    return { memory_id: one.entry.memory_id, version: one.entry.version, scope: one.scope,
      project_id: projectOf(one.scope, one.owner, one.project), character_id: character?.subject ?? null, character_title: character?.title ?? null,
      kind: meta.kind, text: one.entry.text, source: meta.source, basis: meta.basis, origin: one.entry.origin, evidence: meta.evidence, applies: meta.applies,
      state: expired ? "disabled" : meta.state, state_reason: expired ? "expired" : meta.state_reason, expires_at: meta.expires_at,
      approved_by: meta.approved_by, plugin_id: meta.plugin_id, created_at: meta.created_at, updated_at: meta.updated_at,
      last_used: use ? { at: use.at, consumer: use.consumer, title: use.title, ...(use.work_id ? { work_id: use.work_id } : {}) } : null };
  };

  const clearPreviews = async (caller: MemoryCaller, scope: MemoryScope): Promise<Array<{ scope: MemoryScope; owner: string } & AgentMemoryScopePreview>> => {
    const where = placeOf(caller, scope);
    const targets: Array<{ scope: MemoryScope; owner: string }> = [{ scope, owner: where.owner }, ...(scope === "project"
      ? ports.ledger.owners(where.owner).filter(owner => owner.scope === "character").map(owner => ({ scope: "character" as const, owner: owner.owner })) : [])];
    const parts = [];
    for (const target of targets) parts.push({ ...target, ...await ports.backend.withCaller(caller).previewScope(target.scope, target.owner) });
    return parts;
  };

  return {
    prefsAt,
    prefsPhase,
    scopesFor,
    located,
    find,
    item,

    list: async (caller, request = {}) => {
      const scopes = scopesFor(caller, request.scope === "all" || !request.scope ? undefined : [request.scope]);
      const items: MemoryItem[] = [], readScopes: typeof scopes = [], readEntries: Located[] = [];
      let personal = 0, project = 0;
      for (const where of scopes) {
        if (!caller.person && !consumerAccess(prefsAt(caller.actor_id, where), caller.consumer, caller.plugin_id, caller.context_selection ? "explicit" : undefined).allowed) continue;
        readScopes.push(where);
        const reading = located(caller, where.scope, where.owner);
        for (const entry of await (caller.person ? reading : refusedAsNothing(reading))) {
          if (!visibleTo(caller, entry.meta)) continue;
          if (where.scope === "personal") personal += 1; else project += 1;
          readEntries.push(entry);
          const view = item(entry);
          if (request.kinds?.length && !request.kinds.some(kind => kind === view.kind)) continue;
          if (request.sources?.length && !request.sources.includes(view.source)) continue;
          if (request.states?.length && !request.states.includes(view.state)) continue;
          if (request.query?.trim() && !view.text.toLowerCase().includes(request.query.trim().toLowerCase())) continue;
          items.push(view);
        }
      }
      items.sort((a, b) => compareCodeUnits(b.updated_at ?? "", a.updated_at ?? ""));
      const weekAgo = ports.now().getTime() - 7 * 24 * 60 * 60 * 1000;
      const owners = new Set(readScopes.map(where => `${where.scope}:${where.owner}`));
      const auto_this_week = ports.ledger.changes(caller.actor_id, 500).filter(change => change.kind === "auto_kept" && change.state === "active"
        && owners.has(`${change.scope}:${change.owner}`) && Date.parse(change.at) >= weekAgo).length;
      const pending = await ports.countPending(caller, request.scope ?? "all");
      caller.signal?.throwIfAborted();
      const finalForgetting = ports.forgetting.readPhase(), finalPrefs = prefsPhase();
      if (!caller.person && readScopes.some(where => !consumerAccess(finalPrefs.at(caller.actor_id, where), caller.consumer, caller.plugin_id, caller.context_selection ? "explicit" : undefined).allowed))
        throw memoryErrors.forbidden("Memory access changed during read", { key: "workbench.memory.error.access-changed" });
      if (!caller.person && readEntries.some(row => !callerClassAllowed(finalPrefs.at(caller.actor_id, row), caller, row.scope,
        row.entry.meta, caller.context_selection ? "explicit" : caller.purpose === "task" ? "task" : "explicit")))
        throw memoryErrors.forbidden("Memory class permissions changed during read", { key: "workbench.memory.error.access-changed" });
      if (items.some(one => scopes.some(where => where.scope === one.scope && finalForgetting.hidden(where, "memory", one.memory_id))))
        throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
      finalPrefs.assertCurrent(); finalForgetting.assertCurrent();
      return { items, counts: { personal, project, auto_this_week, pending } };
    },

    recall: async (caller, request = {}, options = {}) => {
      const receipt_id = `recall-${ports.newId()}`;
      if (caller.context_selection) options = { ...options, readMode: "explicit" };
      const limit = request.limit ?? Infinity, budget = request.budget_chars ?? Infinity;
      const scopes = scopesFor(caller, request.scopes);
      const query = [request.query, request.situation?.task].filter(Boolean).join(" ").trim();
      const method = query ? "full-text" : "unfiltered";
      const now = ports.now(), offScopes: MemoryScope[] = [], candidates: Located[] = [];
      for (const where of scopes) {
        const access = consumerAccess(prefsAt(caller.actor_id, where), caller.consumer, caller.plugin_id, options.readMode, where.scope);
        if (!access.allowed) { offScopes.push(where.scope); continue; }
        for (const entry of await refusedAsNothing(located(caller, where.scope, where.owner))) {
          const meta = entry.meta;
          if (meta.state !== "active" || isExpired(meta, now) || !visibleTo(caller, meta)) continue;
          if (access.kinds && !access.kinds.some(kind => kind === meta.kind)) continue;
          if (request.kinds?.length && !request.kinds.some(kind => kind === meta.kind)) continue;
          if (!applies(meta.applies, request.situation, now)) continue;
          candidates.push(entry);
        }
      }
      const scopeLabel = (scope: MemoryScope) => scope === "personal"
        ? tryUiText("workbench.memory.scope.personal") ?? "personal memory"
        : scope === "character"
          ? tryUiText("workbench.memory.scope.character") ?? "role memory"
          : tryUiText("workbench.memory.scope.project") ?? "project memory";
      const scopeJoiner = tryUiText("workbench.memory.scope.joiner") ?? " and ";
      const reason = !offScopes.length ? null : caller.consumer === "mcp" ? `memory.off: ${offScopes.join(", ")}`
        : tryUiText("workbench.memory.off.consumer-scopes", { consumer: consumerLabel(caller.consumer), scopes: offScopes.map(scopeLabel).join(scopeJoiner) })
          ?? `You turned off ${consumerLabel(caller.consumer)} access to ${offScopes.map(scopeLabel).join(" and ")}`;
      if (!candidates.length && offScopes.length && offScopes.length === scopes.length)
        return { state: "off", reason, items: [], omitted: [], method, receipt_id };
      await options.beforeEffect?.();
      caller.signal?.throwIfAborted();
      const delivered = ports.now();
      const eligible = candidates.filter(one => !isExpired(one.meta, delivered) && applies(one.meta.applies, request.situation, delivered));
      const matches = query ? ports.backend.rank(query, eligible.map(({ entry, meta }) => [entry.text, meta.applies.task].filter(Boolean).join("\n")))
        .map(position => eligible[position]!) : eligible;
      const ranked = [...matches], items: MemoryRecalled[] = [], omitted: MemoryRecallResponse["omitted"] = [];
      const explicit = (one: Located) => EXPLICIT_SOURCES.includes(one.meta.source) ? 1 : 0;
      for (const pair of ports.ledger.pairs(caller.actor_id).filter(entry => entry.state === "pending" && entry.kind === "conflict")) {
        const a = ranked.find(one => one.entry.memory_id === pair.a.memory_id), b = ranked.find(one => one.entry.memory_id === pair.b.memory_id);
        if (!a || !b) continue;
        const loser = explicit(a) !== explicit(b) ? (explicit(a) > explicit(b) ? b : a) : ((a.meta.updated_at ?? "") >= (b.meta.updated_at ?? "") ? b : a);
        ranked.splice(ranked.indexOf(loser), 1);
        omitted.push({ memory_id: loser.entry.memory_id, scope: loser.scope, reason: "conflict" });
      }
      let used = 0;
      for (const entry of ranked) {
        if (items.length >= limit) { omitted.push({ memory_id: entry.entry.memory_id, scope: entry.scope, reason: "limit" }); continue; }
        const cost = entry.entry.text.length + entry.entry.origin.length;
        if (used + cost > budget) { omitted.push({ memory_id: entry.entry.memory_id, scope: entry.scope, reason: "budget" }); continue; }
        used += cost;
        items.push({ memory_id: entry.entry.memory_id, version: entry.entry.version, scope: entry.scope, kind: entry.meta.kind,
          text: entry.entry.text, source: entry.meta.source, origin: entry.entry.origin, applies: entry.meta.applies });
      }
      const finalForgetting = ports.forgetting.readPhase(), finalPrefs = prefsPhase();
      if (matches.some(entry => {
        const prefs = finalPrefs.at(caller.actor_id, entry);
        const access = consumerAccess(prefs, caller.consumer, caller.plugin_id, options.readMode, entry.scope);
        return !access.allowed || Boolean(access.kinds && !access.kinds.some(kind => kind === entry.meta.kind))
          || !callerClassAllowed(prefs, caller, entry.scope, entry.entry.meta, options.readMode ?? "task");
      })) throw memoryErrors.off("Memory settings changed during read", { key: "workbench.memory.error.settings-changed" });
      if (matches.some(entry => finalForgetting.hidden(entry, "memory", entry.entry.memory_id)))
        throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
      finalPrefs.assertCurrent(); finalForgetting.assertCurrent();
      return { state: "ok", reason, items, omitted, method, receipt_id };
    },

    forRun: (caller, request, options = {}) => {
      const places = scopesFor(caller, request.scopes);
      const current_scene = memorySceneOfCaller(caller);
      const automatic = !options.skip && places.some(where => {
        const prefs = prefsAt(caller.actor_id, where);
        return consumerAccess(prefs, caller.consumer, caller.plugin_id, "task").allowed && memoryClassReadPossible(prefs.class_restrictions, { consumer: caller.consumer, current_scene }, "task");
      });
      const plugin = caller.plugin_id ?? request.situation?.plugin_id;
      const facts = { ...(plugin ? { plugins: [plugin] } : {}),
        ...(request.situation?.object_kind ? { object_kinds: [request.situation.object_kind] } : {}),
        ...(request.situation?.objects?.length ? { objects: request.situation.objects.map(obj => ({ plugin_id: obj.plugin_id, kind: obj.kind, id: obj.id })) } : {}) };
      const class_restrictions: AgentRecalledMemory["class_restrictions"] = {
        policy_version: 1, taxonomy_version: 1,
        personal: structuredClone(ports.preferences.prefsFor(caller.actor_id, "personal", null).class_restrictions),
        project: structuredClone(ports.preferences.prefsFor(caller.actor_id, "project", caller.project_id).class_restrictions),
      };
      return { class_restrictions, pinned: [], consumer: caller.consumer, usage: { title: useTitle(caller, request.used_for), ...(caller.work ? { work_id: caller.work.work_id } : {}) },
        current_scene, scopes: places.map(where => ({ scope: sdkScope(where.scope), owner: where.owner })),
        task: automatic, skip: !automatic, ...(options.budgetTokens === undefined ? {} : { budget_tokens: options.budgetTokens }),
        ...(request.query === undefined ? {} : { task_text: request.query }),
        ...(request.budget_chars === undefined ? {} : { budget_chars: request.budget_chars }),
        ...(Object.keys(facts).length ? { facts } : {}),
        namespaces: caller.plugin_id ? [caller.plugin_id, null] : [null] };
    },

    changes: async (caller, filter = {}) => {
      const scopes = scopesFor(caller, filter.scope && filter.scope !== "all" ? [filter.scope] : undefined, true);
      if (!scopes.length) return [];
      const identities = caller.memory_session ? new Set<string>() : undefined;
      if (identities) {
        const unchanged = await ports.backend.withCaller(caller).observeWrites();
        for (const where of scopes) for (const entry of await located(caller, where.scope, where.owner))
          identities.add(JSON.stringify([where.scope, where.owner, entry.entry.memory_id]));
        unchanged();
      }
      caller.signal?.throwIfAborted();
      const found = await readChangeContent({ backend: ports.backend.withCaller(caller), forgetting: ports.forgetting }, ports.ledger.changes(caller.actor_id, Math.max(1, Math.min(200, filter.limit ?? 50)), {
        ...(filter.work_id !== undefined ? { work_id: filter.work_id } : {}), scopes,
        include: ({ scope, owner, memory_id }) => !identities || (!!memory_id && identities.has(JSON.stringify([scope, owner, memory_id]))),
      }), caller.signal);
      return found.map(changeView);
    },

    history: async (caller, memoryId) => {
      const found = await find(caller, memoryId);
      const byVersion = new Map(ports.ledger.revisions(found.entry.memory_id).map(rev => [rev.version, rev]));
      if (found.entry.version <= 1) return { memory_id: found.entry.memory_id, pruned_through_version: 0, revisions: [revisionView(found.entry, byVersion.get(found.entry.version))] };
      const holder = caller.person && caller.project_id === null && found.project ? { ...caller, project_id: found.project } : caller;
      const sdkHistory = await ports.backend.withCaller(holder).history({ scope: found.scope, owner: found.owner, memory_id: found.entry.memory_id, ...optSignal(caller.signal) });
      if (sdkHistory.pruned_through_version && sdkHistory.pruned_through_version > 0) {
        ports.ledger.pruneRevisions?.(found.entry.memory_id, sdkHistory.pruned_through_version);
        for (const version of [...byVersion.keys()]) if (version <= sdkHistory.pruned_through_version) byVersion.delete(version);
      }
      const sorted = [...sdkHistory.revisions].sort((a, b) => a.version - b.version);
      // The version in force is always there, also while its line is still missing from the log.
      const visible = sorted.filter(rev => byVersion.has(rev.version) || rev === sorted.at(-1));
      return { memory_id: found.entry.memory_id,
        ...(sdkHistory.pruned_through_version === undefined ? {} : { pruned_through_version: sdkHistory.pruned_through_version }),
        revisions: visible.map(rev => revisionView(rev, byVersion.get(rev.version))) };
    },

    page: async (caller, request = {}) => {
      personOnly(caller, "Only the person can view the memory management page");
      caller = freezeCaller(caller);
      caller.signal?.throwIfAborted();
      const characterId = request.character_id, suppliedCursor = request.cursor;
      const scope = request.scope ?? (caller.project_id ? "project" : "personal");
      if (!["personal", "project", "character"].includes(scope)) throw memoryErrors.invalid("Invalid memory page scope", { key: "common.error.invalid" });
      if (characterId !== undefined && (scope !== "character" || !characterId || characterId.length > 200))
        throw memoryErrors.invalid("Character filter requires character scope", { key: "common.error.invalid" });
      let limit: number;
      try { limit = pageSize(request.limit, limits.defaultLimit); }
      catch { throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" }); }
      if (request.query !== undefined && typeof request.query !== "string") throw memoryErrors.invalid("Memory search query must be a string", { key: "common.error.invalid" });
      const query = request.query?.trim().toLowerCase() ?? "", filter = pageFilter(request.filter);
      const targets = () => scopesFor(caller, scope === "project" ? ["project", "character"] : [scope])
        .filter(where => characterId === undefined || ports.ledger.owners(caller.project_id ?? "")
          .some(owner => owner.scope === "character" && owner.owner === where.owner && owner.subject === characterId))
        .sort((left, right) => Number(right.scope === "project") - Number(left.scope === "project") || compareCodeUnits(left.owner, right.owner));
      const scopes = targets();
      if (characterId !== undefined && scopes.length === 0) throw memoryErrors.scope("Character does not belong to this project", { key: "workbench.memory.error.character-project" });
      const view = JSON.stringify({ project: caller.project_id, consumer: caller.consumer, plugin: caller.plugin_id ?? null,
        session: caller.session_id ?? null, scene: caller.current_scene ?? null, purpose: caller.purpose ?? "management", character: caller.character?.id ?? null,
        memory_session: caller.memory_session ?? null, scope, character_id: characterId ?? null, filter, query, scopes });
      const continuation = pageCursor(["text", "integer", "nullableText"], caller.actor_id, ["memory.management"]);
      let position: ReturnType<typeof continuation.decode>;
      try { position = continuation.decode(suppliedCursor); }
      catch { throw memoryErrors.invalid("Invalid memory page cursor", { key: "common.error.invalid" }); }
      if (position && position[0] !== view) throw memoryErrors.conflict("Memory page scope or filters changed", { key: "workbench.memory.error.page-changed" });
      const index = position?.[1] ?? 0, token = position?.[2], where = scopes[index];
      if (!where) return { items: [], exhausted: true, stopped: "end", total: { kind: "exact", value: 0 }, scanned: 0,
        cost: { directory_entries: 0, directory_enumerations: 0, directory_traversal: "bounded", metadata_reads: 0, body_reads: 0 } };
      const { unclassified, ...sdkFilter } = filter;
      const result = await ports.backend.withCaller(caller).page({ scope: where.scope, owner: where.owner, filter: sdkFilter,
        limit, scan_limit: limits.scanLimit, ...(token == null ? {} : { cursor: token }), ...optSignal(caller.signal) });
      caller.signal?.throwIfAborted();
      if (JSON.stringify(scopes) !== JSON.stringify(targets())) throw memoryErrors.conflict("Memory management scope changed during paging", { key: "workbench.memory.error.page-changed" });
      const items: MemoryManagementItem[] = [], now = ports.now();
      let omitted = false, merged = 0;
      for (const entry of result.items) {
        if (isMergedAway(entry)) { merged += 1; continue; }
        if (!belongsToMemorySession(caller, entry.meta)
          && !learnedInSession(caller, entry.meta, ports.ledger.sources(caller.actor_id, entry.memory_id), ports.sourceSession)) { omitted = true; continue; }
        if (ports.forgetting.hidden(where, "memory", entry.memory_id)) { omitted = true; continue; }
        const meta = fromEntryMeta({ ...entry, scope: where.scope, owner: where.owner }), kind = entry.meta.kind;
        if (!meta || !visibleTo(caller, meta) || !kind || ![...MEMORY_KINDS, "habit", "project-decision"].includes(kind) || !MEMORY_SOURCES.includes(meta.source)) { omitted = true; continue; }
        if (unclassified !== undefined && unclassified !== (entry.meta.classification === undefined)) continue;
        if (query && !entry.text.toLowerCase().includes(query)) continue;
        const projected = item({ ...where, entry, meta });
        items.push({ ...projected, owner: where.owner, kind: kind as MemoryManagementKind, state: meta.state, state_reason: meta.state_reason,
          classification: entry.meta.classification ?? null, expired: isExpired(meta, now) });
      }
      const next = result.exhausted ? index + 1 : index, exhausted = result.exhausted && next === scopes.length;
      const total = scopes.length === 1 && suppliedCursor === undefined && caller.memory_session && result.exhausted ? { kind: "exact" as const, value: items.length }
        : scopes.length === 1 && suppliedCursor === undefined && !query && unclassified === undefined && !omitted
          ? result.total.kind === "exact" ? { kind: "exact" as const, value: result.total.value - merged } : result.total : { kind: "unknown" as const };
      return { items, exhausted, stopped: result.exhausted && !exhausted ? "unknown" : result.stopped, total,
        scanned: result.scanned, cost: result.cost, ...(exhausted ? {} : { cursor: continuation.encode(view, next, result.exhausted ? null : result.cursor ?? null) }) };
    },

    clearScope: async (caller, scope) => {
      caller = ports.operations.caller(caller);
      personOnly(caller, "Only the person can clear memories");
      const where = placeOf(caller, scope), operationId = caller.operation_id!;
      let task = ports.ledger.task("scope-clear", caller.actor_id, operationId);
      if (!task) {
        const parts = await clearPreviews(caller, scope);
        await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
        task = ports.ledger.transaction(() => {
          const existing = ports.ledger.task("scope-clear", caller.actor_id, operationId);
          if (existing) return existing;
          const at = ports.now().toISOString(), body: MemoryClearPlan = { scope, owner: where.owner, parts, started: true };
          saveTask(ports.ledger, "scope-clear", caller.actor_id, operationId, body, at);
          return { id: operationId, at, body };
        });
      }
      const preview = task.body, scopes = scopesFor(caller, scope === "project" ? ["project", "character"] : [scope]);
      if (!isMemoryClearPlan(preview, scopes) || preview.scope !== scope || preview.owner !== where.owner)
        throw memoryErrors.conflict("Clear request does not match the original scope", { key: "workbench.memory.error.operation-scope" });
      const backend = ports.backend.withCaller(caller), items: MemoryClearResult["items"] = [];
      for (const part of preview.parts) {
        const child = { ...caller, operation_id: part.operation_id };
        try { await ports.forgetting.accept(child, { scope: part.scope, owner: part.owner }, part.items); }
        catch (error) { ports.forgetting.failed(child, error); }
      }
      for (const [index, part] of preview.parts.entries()) {
        const child = { ...caller, operation_id: part.operation_id };
        try {
          await ports.forgetting.prepare(child, { scope: part.scope, owner: part.owner }, part.items);
          const result = await backend.clearScope({ scope: part.scope, owner: part.owner, preview: part, operation_id: part.operation_id, ...optSignal(caller.signal) });
          items.push(...result.items.map(entry => ({ memory_id: entry.memory_id, outcome: entry.outcome })));
          await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
          ports.ledger.transaction(() => {
            for (const entry of result.items) if (entry.outcome === "completed" || entry.outcome === "already-absent") ports.ledger.forget(entry.memory_id, "related");
          });
          if (result.items.some(entry => entry.outcome === "unknown")) {
            for (const remaining of preview.parts.slice(index + 1))
              items.push(...remaining.items.map(entry => ({ memory_id: entry.memory_id, outcome: "not-executed" as const })));
            break;
          }
        } catch (error) { ports.forgetting.failed(child, error); }
      }
      const done = items.filter(entry => entry.outcome === "completed" || entry.outcome === "already-absent"), complete = done.length === items.length;
      // The person never saw the merged duplicates, so the count they read leaves them out.
      const twins = mergedInto(ports.ledger, caller.actor_id, items.map(entry => entry.memory_id));
      const removed = done.filter(entry => !twins.has(entry.memory_id)).length;
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      ports.ledger.transaction(() => {
        ports.recordClear(caller, scope, where.owner, removed, complete);
        if (complete) saveTask(ports.ledger, "scope-clear", caller.actor_id, operationId, { ...preview, started: true, complete: true }, task.at);
      });
      return { removed, complete, items: items.filter(entry => !twins.has(entry.memory_id) || !done.includes(entry)) };
    },

    exportScope: async (caller, scope) => {
      personOnly(caller, "Only the person can export memories");
      const where = placeOf(caller, scope), redactions = new Map<string, number>();
      const clean = async (text: string) => {
        const redacted = (await (ports.backend.withCaller(caller).screen?.(text) ?? Promise.reject(new Error("no screen")))
          .catch(() => { throw memoryErrors.unavailable("Memory export screening failed", { key: "workbench.memory.error.export-screening" }); })).redacted;
        for (const [kind, token] of [["credential", "[redacted]"], ["absolute-path", "[path]"]] as const) {
          const hits = redacted.split(token).length - 1 - (text.split(token).length - 1);
          if (hits > 0) redactions.set(kind, (redactions.get(kind) ?? 0) + hits);
        }
        return redacted;
      };
      const entries: MemoryExportPackage["entries"] = [], selected = await located(caller, scope, where.owner);
      for (const one of selected) {
        const { applies: when } = one.meta, task = when.task === undefined ? {} : { task: await clean(when.task) };
        const constraints = {
          ...(one.entry.meta.classification ? { classification: structuredClone(one.entry.meta.classification) } : {}),
          ...(one.entry.meta.session_ref ? { session_ref: { ...one.entry.meta.session_ref } } : {}),
          ...(one.entry.meta.namespace ? { namespace: one.entry.meta.namespace } : {}),
        };
        const encoded = JSON.stringify(constraints);
        if (await clean(encoded) !== encoded) throw memoryErrors.unavailable("Memory classification or session constraints cannot be exported", { key: "workbench.memory.error.export-restricted" });
        const state = one.entry.disabled
          ? { state: { disabled: { reason: one.meta.state_reason ?? "person", at: one.entry.disabled.at_ms > 0 ? new Date(one.entry.disabled.at_ms).toISOString() : null } } }
          : {};
        entries.push({ text: await clean(one.entry.text), kind: one.meta.kind, source: one.meta.source, basis: one.meta.basis, applies: { ...when, ...task }, origin: await clean(one.entry.origin), expires_at: one.meta.expires_at, ...constraints, ...state });
      }
      if (selected.some(one => ports.forgetting.hidden(one, "memory", one.entry.memory_id)))
        throw memoryErrors.conflict("Memory forgotten during export", { key: "workbench.memory.error.export-changed" });
      return { format: "molis.memory", version: MEMORY_PACKAGE_VERSION, exported_at: ports.now().toISOString(), scope, entries, redactions: [...redactions].map(([kind, count]) => ({ kind, count })) };
    },

    importScope: async (caller, scope, pack) => {
      caller = freezeCaller(ports.operations.caller(caller));
      personOnly(caller, "Only the person can import memories");
      const where = placeOf(caller, scope);
      ports.preferences.assertEnabled(caller.actor_id, where);
      const entries = readPackage(pack), digest = packageFingerprint(entries);
      ports.operations.importPackage(caller, scope, where.owner, digest);
      /** Saved by an earlier import of this same package, for this same entry of it. */
      const savedBefore = (memoryId: string, index: number) => ports.ledger.changesOf(memoryId).some(change => {
        const [earlier, at] = change.kind === "imported" ? change.operation_id?.split(":import:") ?? [] : [];
        return earlier !== undefined && earlier !== caller.operation_id && at === String(index) && ports.operations.find({ ...caller, operation_id: earlier }, "import-package")?.input_digest === digest;
      });
      const written: string[] = [];
      let skipped = 0, refused = 0;
      for (const [index, entry] of entries.entries()) {
        const child = { ...caller, operation_id: `${caller.operation_id}:import:${index}` };
        const stamp = ports.operations.begin(child, "import", { kind: "import", scope, owner: where.owner });
        const date = formatMemoryDate(ports.locale, ports.timeZone, stamp.at);
        const origin = tryUiText("workbench.memory.origin.imported-from", { date, origin: entry.origin }) ?? `${date} · Imported · Source: ${entry.origin}`;
        const result = await (async () => {
          const res = await ports.importEntry(child, scope, entry, origin);
          if (res.memory && entry.state?.disabled) {
            const target = (await located(child, scope, where.owner)).find(one => one.entry.memory_id === res.memory!.memory_id);
            // One that import stopped before switching off, untouched since, is switched off now.
            if (target && (res.outcome === "written" || res.outcome === "duplicate" && target.entry.version === 1 && target.meta.state === "active" && savedBefore(target.entry.memory_id, index))) {
              const updated = await ports.backend.withCaller(child).disable({ scope, owner: where.owner, memory_id: target.entry.memory_id,
                ...ports.operations.formal(child, target, "disabled"), reason: entry.state.disabled.reason });
              ports.ledger.transaction(() => {
                const mark = ports.operations.find(child, `disabled:${target.entry.memory_id}`);
                if (mark) ports.operations.committed(child, mark, { memory_id: updated.memory_id, version: updated.version });
                ports.ledger.addRevision(updated.memory_id, { version: updated.version, change: "edited", by: memoryActor(caller), at: stamp.at });
              });
            }
          }
          return res;
        })().catch(() => {
          throw memoryErrors.conflict("Memory import only partially completed", { key: "workbench.memory.error.import-incomplete" }, {
            operation_id: caller.operation_id, completed_memory_ids: [...written], skipped, refused, failed_index: index,
            failed_operation_id: child.operation_id, failed_outcome: "unknown", not_started: entries.length - index - 1,
          });
        });
        if (result.outcome === "written" && result.memory) written.push(result.memory.memory_id);
        else if (result.outcome === "duplicate") skipped += 1;
        else refused += 1;
      }
      return { written: written.length, skipped, refused };
    },
  };
}

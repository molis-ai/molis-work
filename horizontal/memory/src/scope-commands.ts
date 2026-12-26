import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryStorePlace, type AgentRecalledMemory } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_EVERYWHERE, MEMORY_KINDS, MEMORY_SOURCES, MEMORY_UNFILED, isMemorySpaces, memorySceneOfCaller,
  type MemoryCardAccess, type MemoryChange, type MemoryClearResult, type MemoryExportPackage, type MemoryHistoryResponse,
  type MemoryItem, type MemoryLedgerPort, type MemoryListRequest, type MemoryListResponse,
  type MemoryManagementItem, type MemoryManagementKind, type MemoryMetaRecord,
  type MemoryPageRequest, type MemoryPageResponse, type MemoryRecallRequest,
  type MemoryRecallResponse, type MemoryRecalled, type MemorySpaces, type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { readChangeContent } from "./change-content.js";
import { memoryActor, applies, changeView, EXPLICIT_SOURCES, fromEntryMeta, isExpired, isMergedAway, MEMORY_PACKAGE_VERSION, mergedInto, packageFingerprint, readPackage, readPackageCategories, revisionView, useTitle } from "./facts.js";
import type { MemoryCardsApi } from "./cards.js";
import type { MemoryConversationsApi } from "./conversations.js";
import { learnedInSession, type MemoryForgettingApi, type SpaceClearResult } from "./forgetting.js";
import type { MemoryOperations } from "./operations.js";
import { belongsToMemorySession, checkFirst } from "./policy.js";
import { consumerLabel, type MemoryPreferencesApi } from "./preferences.js";
import { bindableSpaces, readableBy, spaceOf, usedIn, type MemoryReaderAccess } from "./spaces.js";
import { formatMemoryDate, freezeCaller, memoryErrors, optSignal, personOnly, refusedAsNothing, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryPageLimits, type MemorySourceSession } from "./support.js";

export interface Located { entry: MemoryBackendEntry; meta: MemoryMetaRecord }
const DEFAULT_PAGE_LIMITS: MemoryPageLimits = { defaultLimit: 40, scanLimit: 200 };

export type MemoryRunRecipe = AgentRecalledMemory;

/** What the work a recall is for is about, as the store asks it. Said by the Host's situation, never by a query's words. */
function situationFacts(caller: Pick<MemoryCaller, "plugin_id">, situation: MemoryRecallRequest["situation"]): NonNullable<MemoryCaller["facts"]> {
  const plugin = caller.plugin_id ?? situation?.plugin_id;
  return { ...(plugin ? { plugins: [plugin] } : {}), ...(situation?.object_kind ? { object_kinds: [situation.object_kind] } : {}),
    ...(situation?.objects?.length ? { objects: situation.objects.map(({ plugin_id, kind, id }) => ({ plugin_id, kind, id })) } : {}) };
}

export interface ScopeCommandsPorts {
  beforeEffect?(): void | Promise<void>;
  assertCurrent?(): void;
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  preferences: MemoryPreferencesApi;
  conversations: Pick<MemoryConversationsApi, "gives">;
  access: MemoryReaderAccess;
  cards: MemoryCardsApi;
  operations: MemoryOperations;
  forgetting: MemoryForgettingApi;
  now: () => Date;
  newId: () => string;
  timeZone?: string;
  locale?: string | (() => string | undefined);
  limits?: Partial<MemoryPageLimits>;
  sourceSession?: MemorySourceSession;
  importEntry(caller: MemoryCaller, spaces: MemorySpaces, entry: MemoryExportPackage["entries"][number], origin: string): Promise<MemoryWriteResult>;
  clear(caller: MemoryCaller, kind: "scope-clear", spaces: MemorySpaces): Promise<SpaceClearResult>;
  recordClear(caller: MemoryCaller, spaces: MemorySpaces, removed: number): void;
  countPending(caller: MemoryCaller, spaces: MemorySpaces | undefined): Promise<number>;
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
  /** The spaces this caller reads: what its Run was bound to, or what the rule allows now. */
  boundSpaces(caller: MemoryCaller): string[];
  /**
   * What the caller may read. `anySession`: a session's caller also reads what belongs to no session. `merged`: with the duplicates merged
   * away, which nothing shows. `deciding`: for the service's own decision, so what is switched off or expired is there too.
   */
  located(caller: MemoryCaller, also?: { anySession?: boolean; merged?: boolean; deciding?: boolean }): Promise<Located[]>;
  /**
   * One memory the caller may act on. The person reaches from a project's page what that page shows, and nothing of another project
   * (`viewedSpaces`); `anywhere` lifts that for a step of something already accepted, such as undoing a move away from the page's project.
   */
  find(caller: MemoryCaller, memoryId: string, also?: { anySession?: boolean; anywhere?: boolean }): Promise<Located>;
  item(caller: MemoryCaller, located: Located): MemoryItem;
  /** What an answer to this caller may say of a memory: another project, or work done there, is never named to an AI. */
  shown(caller: MemoryCaller, item: MemoryItem): MemoryItem;
  list(caller: MemoryCaller, request?: MemoryListRequest): Promise<MemoryListResponse>;
  recall(caller: MemoryCaller, request?: MemoryRecallRequest, options?: { beforeEffect?: () => void | Promise<void>; readMode?: "explicit" | "task" }): Promise<MemoryRecallResponse>;
  forRun(caller: MemoryCaller, request: MemoryRecallRequest, options?: { skip?: boolean; budgetTokens?: number }): MemoryRunRecipe;
  changes(caller: MemoryCaller, filter?: { spaces?: MemorySpaces; work_id?: string; limit?: number }): Promise<MemoryChange[]>;
  history(caller: MemoryCaller, memoryId: string): Promise<MemoryHistoryResponse>;
  page(caller: MemoryCaller, request?: MemoryPageRequest): Promise<MemoryPageResponse>;
  clear(caller: MemoryCaller, spaces: MemorySpaces): Promise<MemoryClearResult>;
  exportPackage(caller: MemoryCaller, spaces?: MemorySpaces): Promise<MemoryExportPackage>;
  importPackage(caller: MemoryCaller, spaces: MemorySpaces, pack: unknown): Promise<{ written: number; skipped: number; refused: number }>;
}

/** What a page of one project shows: that project's and the person's own, never another project's. Elsewhere, all. */
export const viewedSpaces = (caller: MemoryCaller, asked: MemorySpaces | undefined): MemorySpaces | undefined => {
  if (caller.project_id === null) return asked;
  const allowed = [...new Set([spaceOf(caller), MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID])];
  return asked ? asked.filter(space => allowed.includes(space)) : allowed;
};

/** Whether a page may carry on with a memory that is gone from the store, by where the log last knew it. One the log never knew is the request's own. */
export const reachedFrom = (caller: MemoryCaller, last: readonly string[] | undefined): boolean =>
  !caller.person || !last?.length || usedIn(last, viewedSpaces(caller, undefined));

/** Reads, management pages, recall orchestration, run recipe, clearing, export and import. */
export function createMemoryScopeCommands(ports: ScopeCommandsPorts): MemoryScopeCommandsApi {
  const limits: MemoryPageLimits = { ...DEFAULT_PAGE_LIMITS, ...ports.limits };
  if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1))
    throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" });
  const rule = { prefsFor: ports.preferences.prefsFor, access: ports.access, gives: ports.conversations.gives };
  // A Session's call reads what its Run was bound to; without that it reads nothing.
  const boundSpaces = (caller: MemoryCaller): string[] => caller.spaces ? [...caller.spaces] : caller.session_id ? [] : bindableSpaces(caller, rule, !caller.context_selection);
  /** Asked again before anything read is handed over: one space closed meanwhile closes the whole read (C-09). */
  const assertBound = (caller: MemoryCaller, bound: readonly string[]): void => {
    const now = bindableSpaces(caller, rule);
    if (!bound.every(space => now.includes(space))) throw memoryErrors.forbidden("Memory access changed during read", { key: "workbench.memory.error.access-changed" });
  };
  const allowed = (caller: MemoryCaller, meta: MemoryMetaRecord, bound: readonly string[], access: MemoryCardAccess): boolean => caller.person === true
    || usedIn(meta.spaces, bound) && readableBy(caller, meta, access) && (!meta.character_id || meta.character_id === caller.character?.id);

  const located: MemoryScopeCommandsApi["located"] = async (caller, also = {}) => {
    const bound = caller.person ? [] : boundSpaces(caller);
    if (!caller.person && !bound.length) return [];
    // An AI's read is always the store's task read, which each memory's spaces narrow; its management read is narrowed by nothing.
    const reader: MemoryCaller = caller.person ? caller : also.deciding ? { ...caller, spaces: bound, purpose: "management", screened: true } : { ...caller, spaces: bound, purpose: "task" };
    const entries = await ports.backend.withCaller(reader).list(), forgetting = ports.forgetting.readPhase(), access = ports.cards.access(caller);
    const result = entries.flatMap(entry => {
      if (forgetting.hidden("memory", entry.memory_id) && !(caller.leaving === entry.memory_id && forgetting.leaving(entry.memory_id)) || isMergedAway(entry) && !also.merged) return [];
      if (!belongsToMemorySession(caller, entry.meta) && !(also.anySession && !entry.meta.session_ref && entry.meta.classification?.lifecycle !== "session")) return [];
      const meta = fromEntryMeta(entry);
      return meta && allowed(caller, meta, bound, access(entry.memory_id)) ? [{ entry, meta }] : [];
    });
    if (!caller.person) assertBound(caller, bound);
    forgetting.assertCurrent();
    return result;
  };

  const find: MemoryScopeCommandsApi["find"] = async (caller, memoryId, also = {}) => {
    const reading = located(caller, { ...(also.anySession ? { anySession: true } : {}), deciding: true });
    const wanted = caller.person && !also.anywhere ? viewedSpaces(caller, undefined) : undefined;
    const found = (await (caller.person ? reading : refusedAsNothing(reading))).find(one => one.entry.memory_id === memoryId && usedIn(one.meta.spaces, wanted));
    if (!found) throw memoryErrors.not_found("Memory not found in the current scope", { key: "workbench.memory.error.not-found" });
    return found;
  };

  const item = (caller: MemoryCaller, one: Located): MemoryItem => {
    const meta = one.meta, use = ports.ledger.lastUse(one.entry.memory_id);
    const expired = meta.state === "active" && isExpired(meta, ports.now());
    return { memory_id: one.entry.memory_id, version: one.entry.version, spaces: meta.spaces, cards: ports.cards.of(caller)(one.entry.memory_id),
      character_id: meta.character_id, character_title: meta.character_id ? ports.ledger.characterTitle(meta.character_id) : null,
      kind: meta.kind, text: one.entry.text, source: meta.source, basis: meta.basis, origin: one.entry.origin, evidence: meta.evidence, applies: meta.applies,
      state: expired ? "disabled" : meta.state, state_reason: expired ? "expired" : meta.state_reason, expires_at: meta.expires_at, ...(checkFirst(one.entry.meta) ? { check_first: true as const } : {}),
      approved_by: meta.approved_by, plugin_id: meta.plugin_id, created_at: meta.created_at, updated_at: meta.updated_at,
      last_used: use ? { at: use.at, consumer: use.consumer, title: use.title, ...(use.work_id ? { work_id: use.work_id } : {}) } : null };
  };
  const shown: MemoryScopeCommandsApi["shown"] = (caller, one) => {
    if (caller.person) return one;
    const bound = boundSpaces(caller), here = spaceOf(caller);
    // Kept in this project alone, its evidence is this project's. Otherwise only the person's own words are, and no work or object of another one.
    const own = one.spaces.length === 1 && one.spaces[0] === here;
    return { ...one, spaces: one.spaces.filter(space => bound.includes(space)), last_used: null,
      evidence: own ? one.evidence : one.evidence.filter(item => item.kind === "said").map(({ ref: _ref, ...item }) => item) };
  };

  return {
    boundSpaces,
    located,
    find,
    item,
    shown,

    list: async (caller, request = {}) => {
      const wanted = caller.person ? viewedSpaces(caller, request.spaces) : request.spaces;
      // Asked what is remembered here, or to change it, an AI finds it limited to other work or switched off as it may be. A round is handed
      // only what applies to it.
      const reading = located(caller, { deciding: caller.purpose !== "task" });
      const read = (await (caller.person ? reading : refusedAsNothing(reading))).filter(one => usedIn(one.meta.spaces, wanted));
      const all = read.map(one => shown(caller, item(caller, one))), named = request.card_id !== undefined || !!request.query?.trim();
      // An AI finds its way by the directory first: only a card it names, or words it looks for, bring the memories themselves.
      const active = all.filter(one => one.state === "active");
      const directory = caller.person ? undefined : { ...ports.cards.directory(caller, active), places: ports.cards.places(caller, all) };
      const items = !caller.person && !named ? [] : all.filter(view => (!request.kinds?.length || request.kinds.some(kind => kind === view.kind))
        && (!request.sources?.length || request.sources.includes(view.source)) && (!request.states?.length || request.states.includes(view.state))
        && (request.card_id === undefined || (request.card_id === MEMORY_UNFILED ? !view.cards.length : view.cards.includes(request.card_id)))
        && (!request.query?.trim() || view.text.toLowerCase().includes(request.query.trim().toLowerCase())));
      items.sort((a, b) => compareCodeUnits(b.updated_at ?? "", a.updated_at ?? ""));
      const weekAgo = ports.now().getTime() - 7 * 24 * 60 * 60 * 1000, shownIn = wanted ?? (caller.person ? undefined : boundSpaces(caller));
      const auto_this_week = ports.ledger.changes(caller.actor_id, 500).filter(change => change.kind === "auto_kept" && change.state === "active"
        && usedIn(change.spaces, shownIn) && Date.parse(change.at) >= weekAgo).length;
      const pending = await ports.countPending(caller, wanted);
      caller.signal?.throwIfAborted();
      if (!caller.person) assertBound(caller, boundSpaces(caller));
      const forgetting = ports.forgetting.readPhase();
      if (items.some(one => forgetting.hidden("memory", one.memory_id)))
        throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
      return { items, ...(directory ? { directory } : {}), counts: { total: read.length, auto_this_week, pending } };
    },

    recall: async (caller, request = {}, options = {}) => {
      // Recalled for work done here, the person's own page included, where the platform's own AI is who gets it: it gives what a reader here may
      // use, never another project's, what is on a card closed to that AI, or what is a Character's or a plugin's alone.
      const reader = caller.person ? { ...caller, person: undefined } : caller, access = ports.cards.access(reader);
      const receipt_id = `recall-${ports.newId()}`, bound = caller.person ? bindableSpaces(caller, rule, options.readMode !== "explicit") : boundSpaces(caller);
      const limit = request.limit ?? Infinity, budget = request.budget_chars ?? Infinity;
      const query = [request.query, request.situation?.task].filter(Boolean).join(" ").trim();
      const method = query ? "full-text" : "unfiltered";
      if (!bound.length) return { state: "off", items: [], omitted: [], method, receipt_id,
        reason: caller.consumer === "mcp" ? "memory.off" : tryUiText("workbench.memory.off.consumer", { consumer: consumerLabel(caller.consumer) }) ?? `You turned off ${consumerLabel(caller.consumer)} access to memories here` };
      const now = ports.now(), candidates = (await refusedAsNothing(located({ ...caller, facts: situationFacts(caller, request.situation) }))).filter(({ entry, meta }) => allowed(reader, meta, bound, access(entry.memory_id)) && meta.state === "active" && !isExpired(meta, now)
        && (!request.kinds?.length || request.kinds.some(kind => kind === meta.kind)) && applies(meta.applies, request.situation, now));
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
        omitted.push({ memory_id: loser.entry.memory_id, reason: "conflict" });
      }
      let used = 0;
      for (const { entry, meta } of ranked) {
        if (items.length >= limit) { omitted.push({ memory_id: entry.memory_id, reason: "limit" }); continue; }
        const cost = entry.text.length + entry.origin.length;
        if (used + cost > budget) { omitted.push({ memory_id: entry.memory_id, reason: "budget" }); continue; }
        used += cost;
        items.push({ memory_id: entry.memory_id, version: entry.version, spaces: caller.person ? meta.spaces : meta.spaces.filter(space => bound.includes(space)), kind: meta.kind,
          text: entry.text, source: meta.source, origin: entry.origin, applies: meta.applies });
      }
      assertBound(caller, bound);
      const forgetting = ports.forgetting.readPhase();
      if (matches.some(one => forgetting.hidden("memory", one.entry.memory_id)))
        throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
      return { state: "ok", reason: null, items, omitted, method, receipt_id };
    },

    forRun: (caller, request, options = {}) => {
      const current_scene = memorySceneOfCaller(caller), spaces = bindableSpaces(caller, rule);
      // What the person set not to come up by itself stays bound, so the AI can still open it when they name it; the opening recall leaves it out.
      const automatic = !options.skip && bindableSpaces(caller, rule, true).length > 0;
      const facts = situationFacts(caller, request.situation);
      return { spaces, ...(caller.character ? { character_id: caller.character.id } : {}), pinned: [], consumer: caller.consumer, ...(caller.for_plugin ? { for_plugin: caller.for_plugin } : {}),
        usage: { title: useTitle(caller, request.used_for), ...(caller.work ? { work_id: caller.work.work_id } : {}) },
        current_scene, scopes: [memoryStorePlace(caller.actor_id)],
        task: automatic, skip: !automatic, ...(options.budgetTokens === undefined ? {} : { budget_tokens: options.budgetTokens }),
        ...(request.query === undefined ? {} : { task_text: request.query }),
        ...(request.budget_chars === undefined ? {} : { budget_chars: request.budget_chars }),
        ...(Object.keys(facts).length ? { facts } : {}),
        namespaces: caller.plugin_id ? [caller.plugin_id, null] : [null] };
    },

    changes: async (caller, filter = {}) => {
      const wanted = caller.person ? viewedSpaces(caller, filter.spaces) : boundSpaces(caller).filter(space => !filter.spaces || filter.spaces.includes(space));
      let own: Set<string> | undefined;
      if (caller.memory_session) {
        const unchanged = await ports.backend.withCaller(caller).observeWrites();
        own = new Set((await located(caller)).map(one => one.entry.memory_id));
        unchanged();
      }
      caller.signal?.throwIfAborted();
      const found = await readChangeContent({ backend: ports.backend.withCaller(caller.person ? caller : { ...caller, spaces: boundSpaces(caller), purpose: "task" }), forgetting: ports.forgetting },
        ports.ledger.changes(caller.actor_id, Math.max(1, Math.min(200, filter.limit ?? 50)), {
          ...(filter.work_id !== undefined ? { work_id: filter.work_id } : {}),
          include: ({ spaces, memory_id }) => usedIn(spaces, wanted) && (!own || !!memory_id && own.has(memory_id)),
        }), caller.signal);
      return found.map(changeView);
    },

    history: async (caller, memoryId) => {
      personOnly(caller, "Only the person can view a memory's history");
      const found = await find(caller, memoryId);
      const byVersion = new Map(ports.ledger.revisions(found.entry.memory_id).map(rev => [rev.version, rev]));
      if (found.entry.version <= 1) return { memory_id: found.entry.memory_id, pruned_through_version: 0, revisions: [revisionView(found.entry, byVersion.get(found.entry.version))] };
      const sdkHistory = await ports.backend.withCaller(caller).history({ memory_id: found.entry.memory_id, ...optSignal(caller.signal) });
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
      const { character_id, spaces, cursor: supplied } = request;
      if (spaces !== undefined && (!Array.isArray(spaces) || !spaces.length || spaces.some(space => typeof space !== "string" || !space)) || character_id !== undefined && (!character_id || character_id.length > 200))
        throw memoryErrors.invalid("Invalid memory page filter", { key: "common.error.invalid" });
      let limit: number;
      try { limit = pageSize(request.limit, limits.defaultLimit); }
      catch { throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" }); }
      if (request.query !== undefined && typeof request.query !== "string") throw memoryErrors.invalid("Memory search query must be a string", { key: "common.error.invalid" });
      const query = request.query?.trim().toLowerCase() ?? "", { unclassified, ...sdkFilter } = pageFilter(request.filter);
      const effectiveSpaces = viewedSpaces(caller, spaces);
      const view = JSON.stringify({ project: caller.project_id, session: caller.session_id ?? null, memory_session: caller.memory_session ?? null,
        spaces: effectiveSpaces ? [...effectiveSpaces].sort() : null, character_id: character_id ?? null, filter: { ...sdkFilter, unclassified }, query });
      const continuation = pageCursor(["text", "text"], caller.actor_id, ["memory.management"]);
      let position: ReturnType<typeof continuation.decode>;
      try { position = continuation.decode(supplied); }
      catch { throw memoryErrors.invalid("Invalid memory page cursor", { key: "common.error.invalid" }); }
      if (position && position[0] !== view) throw memoryErrors.conflict("Memory page scope or filters changed", { key: "workbench.memory.error.page-changed" });
      const backend = ports.backend.withCaller(caller), items: MemoryManagementItem[] = [], now = ports.now();
      const narrowed = !!query || unclassified !== undefined || effectiveSpaces !== undefined || character_id !== undefined;
      let token = position?.[1], omitted = false, merged = 0, scanned = 0;
      // What the store cannot filter by is left out here, so a sparse stretch is read on instead of answered with an all but empty page.
      for (;;) {
        const result = await backend.page({ filter: sdkFilter, limit: limit - items.length, scan_limit: limits.scanLimit, ...(token === undefined ? {} : { cursor: token }), ...optSignal(caller.signal) });
        caller.signal?.throwIfAborted();
        for (const entry of result.items) {
          if (isMergedAway(entry)) { merged += 1; continue; }
          if (!belongsToMemorySession(caller, entry.meta)
            && !learnedInSession(caller, entry.meta, ports.ledger.sources(caller.actor_id, entry.memory_id), ports.sourceSession)) { omitted = true; continue; }
          if (ports.forgetting.hidden("memory", entry.memory_id)) { omitted = true; continue; }
          const meta = fromEntryMeta(entry), kind = entry.meta.kind;
          if (!meta || !kind || ![...MEMORY_KINDS, "habit", "project-decision"].includes(kind) || !MEMORY_SOURCES.includes(meta.source)) { omitted = true; continue; }
          if (!usedIn(meta.spaces, effectiveSpaces) || character_id !== undefined && meta.character_id !== character_id) continue;
          if (unclassified !== undefined && unclassified !== (entry.meta.classification === undefined)) continue;
          if (query && !entry.text.toLowerCase().includes(query)) continue;
          items.push({ ...item(caller, { entry, meta }), kind: kind as MemoryManagementKind, state: meta.state, state_reason: meta.state_reason,
            classification: entry.meta.classification ?? null, expired: isExpired(meta, now) });
        }
        scanned += result.scanned; token = result.cursor;
        if (!result.exhausted && result.cursor && items.length < limit && result.items.length) continue;
        const whole = supplied === undefined && result.exhausted;
        const total = whole ? { kind: "exact" as const, value: items.length }
          : supplied === undefined && !narrowed && !omitted && result.total.kind === "exact" ? { kind: "exact" as const, value: result.total.value - merged } : { kind: "unknown" as const };
        return { items, exhausted: result.exhausted, stopped: result.stopped, total, scanned, cost: result.cost,
          ...(result.exhausted || result.cursor === undefined ? {} : { cursor: continuation.encode(view, result.cursor) }) };
      }
    },

    clear: async (caller, spaces) => {
      caller = ports.operations.caller(caller);
      personOnly(caller, "Only the person can clear memories");
      if (!Array.isArray(spaces) || !spaces.length || spaces.some(space => typeof space !== "string" || !space)) throw memoryErrors.invalid("Clearing memories needs its spaces", { key: "workbench.memory.error.scope-invalid" });
      const allowed = viewedSpaces(caller, undefined);
      if (allowed && spaces.some(space => !allowed.includes(space)))
        throw memoryErrors.scope("Requested memory space is outside the current project", { key: "workbench.memory.error.operation-scope" });
      const { forgotten } = await ports.clear(caller, "scope-clear", spaces);
      // The person never saw the merged duplicates, so the count they read leaves them out.
      const twins = mergedInto(ports.ledger, caller.actor_id, forgotten), removed = forgotten.filter(id => !twins.has(id));
      await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
      ports.recordClear(caller, spaces, removed.length);
      return { removed: removed.length, complete: true, items: removed.map(memory_id => ({ memory_id, outcome: "completed" as const })) };
    },

    exportPackage: async (caller, spaces) => {
      personOnly(caller, "Only the person can export memories");
      const redactions = new Map<string, number>();
      const clean = async (text: string) => {
        const redacted = (await (ports.backend.withCaller(caller).screen?.(text) ?? Promise.reject(new Error("no screen")))
          .catch(() => { throw memoryErrors.unavailable("Memory export screening failed", { key: "workbench.memory.error.export-screening" }); })).redacted;
        for (const [kind, token] of [["credential", "[redacted]"], ["absolute-path", "[path]"]] as const) {
          const hits = redacted.split(token).length - 1 - (text.split(token).length - 1);
          if (hits > 0) redactions.set(kind, (redactions.get(kind) ?? 0) + hits);
        }
        return redacted;
      };
      const entries: MemoryExportPackage["entries"] = [], selected = (await located(caller)).filter(one => usedIn(one.meta.spaces, viewedSpaces(caller, spaces))), filed = ports.cards.of(caller);
      for (const one of selected) {
        const { applies: when, character_id: character } = one.meta, task = when.task === undefined ? {} : { task: await clean(when.task) };
        const constraints = {
          ...(character ? { character: { id: character, title: ports.ledger.characterTitle(character) } } : {}),
          ...(one.entry.meta.classification ? { classification: structuredClone(one.entry.meta.classification) } : {}),
          ...(one.entry.meta.session_ref ? { session_ref: { ...one.entry.meta.session_ref } } : {}),
          ...(one.entry.meta.namespace ? { namespace: one.entry.meta.namespace } : {}),
        };
        const encoded = JSON.stringify(constraints);
        if (await clean(encoded) !== encoded) throw memoryErrors.unavailable("Memory classification or session constraints cannot be exported", { key: "workbench.memory.error.export-restricted" });
        const state = one.entry.disabled
          ? { state: { disabled: { reason: one.meta.state_reason ?? "person", at: one.entry.disabled.at_ms > 0 ? new Date(one.entry.disabled.at_ms).toISOString() : null } } }
          : {};
        entries.push({ text: await clean(one.entry.text), kind: one.meta.kind, source: one.meta.source, basis: one.meta.basis, applies: { ...when, ...task }, origin: await clean(one.entry.origin), expires_at: one.meta.expires_at, ...constraints, ...(filed(one.entry.memory_id).length ? { cards: filed(one.entry.memory_id) } : {}), ...state });
      }
      if (selected.some(one => ports.forgetting.hidden("memory", one.entry.memory_id)))
        throw memoryErrors.conflict("Memory forgotten during export", { key: "workbench.memory.error.export-changed" });
      const categories = ports.cards.pack(caller, new Set(entries.flatMap(one => one.cards ?? [])));
      for (const one of categories.flatMap(category => [category, ...category.cards])) for (const key of ["name", "keeps", "open_when"] as const) one[key] = await clean(one[key]);
      return { format: "molis.memory", version: MEMORY_PACKAGE_VERSION, exported_at: ports.now().toISOString(), entries, ...(categories.length ? { categories } : {}), redactions: [...redactions].map(([kind, count]) => ({ kind, count })) };
    },

    importPackage: async (caller, spaces, pack) => {
      caller = freezeCaller(ports.operations.caller(caller));
      personOnly(caller, "Only the person can import memories");
      if (!isMemorySpaces(spaces)) throw memoryErrors.invalid("Importing memories needs its spaces", { key: "workbench.memory.error.scope-invalid" });
      const allowed = viewedSpaces(caller, undefined);
      if (allowed && spaces.some(space => !allowed.includes(space)))
        throw memoryErrors.scope("Requested memory space is outside the current project", { key: "workbench.memory.error.operation-scope" });
      // Every entry goes where the first did, whatever the caller does with its list meanwhile.
      spaces = [...spaces];
      ports.preferences.assertEnabled(caller.actor_id, spaces);
      const entries = readPackage(pack), digest = packageFingerprint(entries);
      ports.operations.importPackage(caller, digest);
      /** Saved by an earlier import of this same package, for this same entry of it. */
      const savedBefore = (memoryId: string, index: number) => ports.ledger.changesOf(memoryId).some(change => {
        const [earlier, at] = change.kind === "imported" ? change.operation_id?.split(":import:") ?? [] : [];
        return earlier !== undefined && earlier !== caller.operation_id && at === String(index) && ports.operations.find({ ...caller, operation_id: earlier }, "import-package")?.input_digest === digest;
      });
      const written: string[] = [], cards = await ports.cards.unpack(caller, readPackageCategories(pack));
      let skipped = 0, refused = 0;
      for (const [index, entry] of entries.entries()) {
        const child = { ...caller, operation_id: `${caller.operation_id}:import:${index}` };
        const stamp = ports.operations.begin(child, "import", { kind: "import" });
        const date = formatMemoryDate(ports.locale, ports.timeZone, stamp.at);
        const origin = tryUiText("workbench.memory.origin.imported-from", { date, origin: entry.origin }) ?? `${date} · Imported · Source: ${entry.origin}`;
        const result = await (async () => {
          const res = await ports.importEntry(child, spaces, entry, origin);
          if (res.memory && entry.state?.disabled) {
            const target = (await located(child)).find(one => one.entry.memory_id === res.memory!.memory_id);
            // One that import stopped before switching off, untouched since, is switched off now.
            if (target && (res.outcome === "written" || res.outcome === "duplicate" && target.entry.version === 1 && target.meta.state === "active" && savedBefore(target.entry.memory_id, index))) {
              const updated = await ports.backend.withCaller(child).disable({ memory_id: target.entry.memory_id,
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
        if (result.memory && (result.outcome === "written" || !result.memory.cards.length)) for (const id of entry.cards ?? []) if (cards.has(id)) ports.cards.file(caller.actor_id, id, [result.memory.memory_id]);
        if (result.outcome === "written" && result.memory) written.push(result.memory.memory_id);
        else if (result.outcome === "duplicate") skipped += 1;
        else refused += 1;
      }
      return { written: written.length, skipped, refused };
    },
  };
}

import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryStorePlace, type AgentMemoryDirectory, type AgentRecalledMemory } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  MEMORY_EVERYWHERE, MEMORY_LAST_AFTER_DAYS, MEMORY_UNFILED, memorySceneOfCaller,
  type MemoryCardAccess, type MemoryChange, type MemoryChangesQuery, type MemoryClearResult, type MemoryExportPackage, type MemoryHistoryResponse,
  type MemoryItem, type MemoryLedgerPort, type MemoryListRequest, type MemoryListResponse,
  type MemoryMetaRecord, type MemoryPageRequest, type MemoryPageResponse, type MemoryRecallRequest,
  type MemoryRecallResponse, type MemoryRecalled, type MemorySituation, type MemorySpaces, type MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { readChangeContent } from "./change-content.js";
import { applies, changeView, EXPLICIT_SOURCES, fromEntryMeta, isExpired, isMergedAway, limited, LOOKED_BY_PERSON, revisionView, useTitle } from "./facts.js";
import type { MemoryCardsApi } from "./cards.js";
import type { MemoryConversationsApi } from "./conversations.js";
import type { MemoryForgettingApi, SpaceClearResult } from "./forgetting.js";
import type { MemoryOperations } from "./operations.js";
import { inAiWords, type PatternBasisApi } from "./pattern-basis.js";
import { belongsToMemorySession, checkFirst, isAlways, isMatter, isPattern } from "./policy.js";
import { readMemoryInputSource } from "./sources.js";
import { consumerLabel, type MemoryPreferencesApi } from "./preferences.js";
import { bindableSpaces, readableBy, spaceOf, stillMeet, usedIn, type MemoryReaderAccess } from "./spaces.js";
import { memoryErrors, optSignal, personOnly, refusedAsNothing, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryPageLimits, type MemorySourceSession } from "./support.js";
import { clearMemorySpaces, exportMemoryPackage, importMemoryPackage, readMemoryPage, type ScopeManagementDeps } from "./scope-management.js";

export interface Located { entry: MemoryBackendEntry; meta: MemoryMetaRecord }
const DEFAULT_PAGE_LIMITS: MemoryPageLimits = { defaultLimit: 40, scanLimit: 200 };

export type MemoryRunRecipe = AgentRecalledMemory;
/** What a round is about: where the person is, and the name its use is noted under. Nothing of what they said chooses what it is given. */
export interface MemoryRunRequest { situation?: MemorySituation; used_for?: string }

/** What the work a recall is for is about, as the store asks it. */
function situationFacts(caller: Pick<MemoryCaller, "plugin_id">, situation: MemorySituation | undefined): NonNullable<MemoryCaller["facts"]> {
  const plugin = caller.plugin_id ?? situation?.plugin_id;
  return {
    ...(plugin ? { plugins: [plugin] } : {}),
    ...(situation?.object_kind ? { object_kinds: [situation.object_kind] } : {}),
    ...(situation?.objects?.length ? { objects: situation.objects.map(({ plugin_id, kind, id }) => ({ plugin_id, kind, id })) } : {}),
  };
}

export interface ScopeCommandsPorts {
  beforeEffect?(): void | Promise<void>;
  assertCurrent?(): void;
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  preferences: MemoryPreferencesApi;
  conversations: Pick<MemoryConversationsApi, "gives" | "opened" | "skipped" | "noteSpacesCleared">;
  patternBasis: Pick<PatternBasisApi, "of" | "stands">;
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

/** `cards`: by their whole ids. `object_kind`: what is being named, for a memory kept for such things alone. */
export interface MemoryHabitsRequest { readonly cards: readonly string[]; readonly object_kind: string }
/** `reader`: with the spaces they were read from, to ask again whether they may still be given. */
export interface MemoryHabitsFound { readonly reader: MemoryCaller; readonly habits: readonly { readonly memory_id: string; readonly text: string }[] }

export interface MemoryScopeCommandsApi {
  /** The spaces this caller reads: what its Run was bound to, or what the rule allows now. */
  boundSpaces(caller: MemoryCaller): string[];
  /**
   * What the caller may read. `anySession`: a session's caller also reads what belongs to no session. `merged`: with the duplicates merged
   * away, which nothing shows. `deciding`: for the service's own decision, so what is switched off or expired is there too.
   */
  /** `leaving`: those forgotten a moment ago as well, which nobody else is given. */
  located(caller: MemoryCaller, also?: { anySession?: boolean; merged?: boolean; deciding?: boolean; leaving?: boolean }): Promise<Located[]>;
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
  /** `unread`: told why what is kept could not be read, and the round starts without the cards (`MemoryRunRecipe.unread`). Without it, that is thrown. */
  forRun(caller: MemoryCaller, request: MemoryRunRequest, unread?: (error: unknown) => void): Promise<MemoryRunRecipe>;
  /** What the person said of how they like things, on these cards, for a call that goes by them: whole, the latest changed first, as many as fit. */
  habits(caller: MemoryCaller, request: MemoryHabitsRequest): Promise<MemoryHabitsFound>;
  changes(caller: MemoryCaller, filter?: MemoryChangesQuery & { session_id?: string; since?: string; ids?: ReadonlySet<string> }): Promise<MemoryChange[]>;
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

interface ScopeReadContext {
  readonly ports: ScopeCommandsPorts;
  readonly rule: { prefsFor: MemoryPreferencesApi["prefsFor"]; access: MemoryReaderAccess; gives: MemoryConversationsApi["gives"] };
  boundSpaces(caller: MemoryCaller): string[];
  assertBound(caller: MemoryCaller, bound: readonly string[]): void;
  allowed(caller: MemoryCaller, meta: MemoryMetaRecord, bound: readonly string[], access: MemoryCardAccess): boolean;
  located: MemoryScopeCommandsApi["located"];
  find: MemoryScopeCommandsApi["find"];
  /** Of many at once: the cards and what sums up others are read one time for all of them. Not to be held across a wait. */
  itemsFor(caller: MemoryCaller): (located: Located) => MemoryItem;
  item(caller: MemoryCaller, located: Located): MemoryItem;
  shown(caller: MemoryCaller, item: MemoryItem): MemoryItem;
}

/** 本次对话不用: what the person keeps out of the conversation this AI works in. In a round, what they kept out as it began, as its store is asked. */
export const skippedHere = (ports: { readonly conversations: Pick<MemoryConversationsApi, "skipped"> }, caller: Pick<MemoryCaller, "actor_id" | "person" | "session_id" | "skipped">): ReadonlySet<string> =>
  new Set(caller.person || !caller.session_id ? [] : caller.skipped ?? ports.conversations.skipped(caller.actor_id, caller.session_id));

async function listScopedMemories(ctx: ScopeReadContext, caller: MemoryCaller, request: MemoryListRequest = {}): Promise<MemoryListResponse> {
  const { ports } = ctx;
  const wanted = caller.person ? viewedSpaces(caller, request.spaces) : request.spaces;
  // Asked what is remembered here, or to change it, an AI finds it limited to other work or switched off as it may be. A round is handed
  // only what applies to it.
  const reading = ctx.located(caller, { deciding: caller.purpose !== "task" });
  const read = (await (caller.person ? reading : refusedAsNothing(reading))).filter(one => usedIn(one.meta.spaces, wanted));
  const out = skippedHere(ports, caller), oldest = new Date(ports.now().getTime() - MEMORY_LAST_AFTER_DAYS * 86_400_000).toISOString(), last = new Set<string>(), every = ports.cards.always(caller.actor_id), itemOf = ctx.itemsFor(caller);
  const all = read.filter(one => !out.has(one.entry.memory_id)).map(one => {
    const item = itemOf(one);
    if (!item.always && !item.cards.some(id => every.has(id)) && item.looked_at !== null && item.looked_at < oldest) last.add(item.memory_id);
    return ctx.shown(caller, item);
  }), named = request.card_id !== undefined || !!request.query?.trim();
  // An AI finds its way by the directory first: only a card it names, or words it looks for, bring the memories themselves. All of it is
  // from where the person lets memories come up by themselves, unless they ask about those they have.
  const automatic = caller.person || request.asked_for ? undefined : bindableSpaces(caller, ctx.rule, true), byItself = (one: MemoryItem) => usedIn(one.spaces, automatic);
  const active = all.filter(one => one.state === "active" && byItself(one));
  const directory = caller.person ? undefined : { ...ports.cards.directory(caller, active), places: ports.cards.places(caller, all) };
  const items = !caller.person && !named ? [] : all.filter(view => (!request.kinds?.length || request.kinds.some(kind => kind === view.kind))
    && (!request.sources?.length || request.sources.includes(view.source)) && (!request.states?.length || request.states.includes(view.state))
    && byItself(view) && (request.card_id === undefined || (request.card_id === MEMORY_UNFILED ? !view.cards.length : view.cards.includes(request.card_id)))
    && (!request.query?.trim() || view.text.toLowerCase().includes(request.query.trim().toLowerCase())));
  // What sums up others comes first, and what nobody looked at for long after the rest.
  items.sort((a, b) => Number(!!b.pattern) - Number(!!a.pattern) || Number(last.has(a.memory_id)) - Number(last.has(b.memory_id)) || compareCodeUnits(b.updated_at ?? "", a.updated_at ?? ""));
  // An AI is told where two of them say otherwise and the person has not settled which holds, also once they are used in different places: it reads both here, and the person is there to ask.
  const now = ports.now(), used = read.filter(({ entry, meta }) => !out.has(entry.memory_id) && meta.state === "active" && !isExpired(meta, now));
  if (!caller.person) for (const [a, b] of openConflicts(ports.ledger.pairs(caller.actor_id), used))
    for (const [one, other] of [[a.entry.memory_id, b.entry.memory_id], [b.entry.memory_id, a.entry.memory_id]] as const) {
      const at = items.findIndex(item => item.memory_id === one);
      if (at >= 0) items[at] = { ...items[at]!, conflicts_with: [...items[at]!.conflicts_with ?? [], other] };
    }
  const weekAgo = now.getTime() - 7 * 24 * 60 * 60 * 1000, shownIn = wanted ?? (caller.person ? undefined : ctx.boundSpaces(caller));
  const auto_this_week = ports.ledger.changes(caller.actor_id, 500).filter(change => change.kind === "auto_kept" && change.state === "active"
    && usedIn(change.spaces, shownIn) && Date.parse(change.at) >= weekAgo).length;
  const pending = await ports.countPending(caller, wanted);
  caller.signal?.throwIfAborted();
  if (!caller.person) ctx.assertBound(caller, ctx.boundSpaces(caller));
  const forgetting = ports.forgetting.readPhase();
  if (items.some(one => forgetting.hidden("memory", one.memory_id))) {
    throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
  }
  return { items, ...(directory ? { directory } : {}), counts: { total: all.length, auto_this_week, pending } };
}

type MemoryPairRecord = ReturnType<MemoryLedgerPort["pairs"]>[number];
/** The contradictions among these that the person has not settled. */
const openConflicts = (pairs: readonly MemoryPairRecord[], found: readonly Located[]): Array<readonly [Located, Located]> => {
  const there = new Map(found.map(one => [one.entry.memory_id, one]));
  return pairs.flatMap(({ kind, state, a, b }) => {
    const one = there.get(a.memory_id), other = there.get(b.memory_id);
    return kind === "conflict" && state === "pending" && one && other ? [[one, other] as const] : [];
  });
};

/**
 * Which of these hold until the person settles their contradictions: what is kept for this plugin, kind or object before what is general, then the
 * person's own words before what was gathered, then the latest changed. One gives way only to one that itself holds, and only while the person is still
 * asked about the two: given different places since, they no longer meet (`listPendingPairs`), and nothing would let what was held back out again.
 */
function holding(pairs: readonly MemoryPairRecord[], found: readonly Located[]): ReadonlySet<string> {
  const against = new Map<string, string[]>(), note = (one: Located, other: Located) => against.set(one.entry.memory_id, [...against.get(one.entry.memory_id) ?? [], other.entry.memory_id]);
  for (const [one, other] of openConflicts(pairs, found)) if (stillMeet(one.meta, other.meta)) { note(one, other); note(other, one); }
  const rank = ({ meta }: Located) => (limited(meta.applies) ? 2 : 0) + (EXPLICIT_SOURCES.includes(meta.source) ? 1 : 0), holds = new Set<string>();
  const strongest = [...found].sort((a, b) => rank(b) - rank(a) || compareCodeUnits(b.meta.updated_at ?? "", a.meta.updated_at ?? "") || compareCodeUnits(a.entry.memory_id, b.entry.memory_id));
  for (const { entry: { memory_id } } of strongest) if (!against.get(memory_id)?.some(id => holds.has(id))) holds.add(memory_id);
  return holds;
}

/** What is kept for the object itself, then this project's own, then what is used more widely; of each, the latest used or changed first. */
function nearestFirst(ctx: ScopeReadContext, caller: MemoryCaller, found: readonly Located[]): Located[] {
  const here = spaceOf(caller), place = ({ meta }: Located) => meta.applies.objects?.length ? 0 : meta.spaces.includes(here) ? 1 : 2;
  const latest = ({ entry, meta }: Located) => [ctx.ports.ledger.lastUse(entry.memory_id)?.at ?? "", meta.updated_at ?? ""].reduce((a, b) => a > b ? a : b);
  return found.map(one => ({ one, place: place(one), latest: latest(one) }))
    .sort((a, b) => a.place - b.place || compareCodeUnits(b.latest, a.latest) || compareCodeUnits(a.one.entry.memory_id, b.one.entry.memory_id)).map(({ one }) => one);
}

/** By where it is kept: on the card named, or on the cards that hold in this situation and kept for it alone (`MemoryRecallRequest`). */
async function recallScopedMemories(
  ctx: ScopeReadContext,
  caller: MemoryCaller,
  request: MemoryRecallRequest = {},
  options: { beforeEffect?: () => void | Promise<void>; readMode?: "explicit" | "task" } = {},
): Promise<MemoryRecallResponse> {
  const { ports, rule } = ctx, { card_id } = request;
  // Which plugin's AI reads is the Host's to say, before the request's.
  const plugin_id = caller.plugin_id ?? request.situation?.plugin_id, situation: MemorySituation = { ...request.situation, ...(plugin_id ? { plugin_id } : {}) };
  // Recalled for work done here, the person's own page included, where the platform's own AI is who gets it: it gives what a reader here may
  // use, never another project's, what is on a card closed to that AI, or what is a Character's or a plugin's alone.
  const reader = caller.person ? { ...caller, person: undefined } : caller, access = ports.cards.access(reader);
  const byItself = !(caller.person && options.readMode === "explicit");
  const receipt_id = `recall-${ports.newId()}`, bound = caller.person ? bindableSpaces(caller, rule, byItself) : ctx.boundSpaces(caller);
  if (!bound.length) {
    return {
      state: "off", items: [], omitted: [], receipt_id,
      reason: caller.consumer === "mcp" ? "memory.off" : tryUiText("workbench.memory.off.consumer", { consumer: consumerLabel(caller.consumer) }) ?? `You turned off ${consumerLabel(caller.consumer)} access to memories here`,
    };
  }
  const now = ports.now(), out = skippedHere(ports, caller);
  const candidates = (await refusedAsNothing(ctx.located({ ...caller, facts: situationFacts(caller, situation) }))).filter(({ entry, meta }) =>
    !out.has(entry.memory_id) && ctx.allowed(reader, meta, bound, access(entry.memory_id)) && meta.state === "active" && !isExpired(meta, now) && applies(meta.applies, situation, now));
  await options.beforeEffect?.();
  caller.signal?.throwIfAborted();
  const delivered = ports.now(), cardsOf = ports.cards.of(reader), automatic = byItself ? bindableSpaces(caller, rule, true) : undefined;
  const eligible = candidates.filter(({ meta }) => usedIn(meta.spaces, automatic) && !isExpired(meta, delivered) && applies(meta.applies, situation, delivered));
  // Two that contradict each other may be on different cards: which one holds is settled over all this reader may use, so that neither card gives the other one.
  const holds = holding(ports.ledger.pairs(caller.actor_id), eligible);
  const ofKind = ({ meta }: Located): boolean => !request.kinds?.length || request.kinds.some(kind => kind === meta.kind);
  const directory = card_id === undefined && !request.situation ? ports.cards.directory(reader, eligible.filter(one => holds.has(one.entry.memory_id) && ofKind(one)).map(({ entry }) => ({ cards: cardsOf(entry.memory_id) }))) : undefined;
  const fitting = card_id === undefined && request.situation ? ports.cards.forWorkIn(reader, plugin_id) : undefined;
  const wanted = ({ entry, meta }: Located): boolean => {
    const on = cardsOf(entry.memory_id);
    return card_id !== undefined ? card_id === MEMORY_UNFILED ? !on.length : on.includes(card_id) : !!fitting && (limited(meta.applies) || on.some(id => fitting.has(id)));
  };
  const matches = nearestFirst(ctx, caller, eligible.filter(one => wanted(one) && ofKind(one))), items: MemoryRecalled[] = [];
  const omitted: MemoryRecallResponse["omitted"] = matches.filter(({ entry }) => !holds.has(entry.memory_id)).map(({ entry }) => ({ memory_id: entry.memory_id, reason: "conflict" }));
  const limit = request.limit ?? Infinity, budget = request.budget_chars ?? Infinity;
  let used = 0;
  for (const { entry, meta } of matches.filter(one => holds.has(one.entry.memory_id))) {
    if (items.length >= limit) { omitted.push({ memory_id: entry.memory_id, reason: "limit" }); continue; }
    const cost = entry.text.length + entry.origin.length;
    if (used + cost > budget) { omitted.push({ memory_id: entry.memory_id, reason: "budget" }); continue; }
    used += cost;
    items.push({
      memory_id: entry.memory_id, version: entry.version,
      spaces: caller.person ? meta.spaces : meta.spaces.filter(space => bound.includes(space)),
      kind: meta.kind, text: entry.text, source: meta.source, origin: entry.origin, applies: meta.applies,
      ...(checkFirst(entry.meta) ? { check_first: true as const } : {}),
    });
  }
  ctx.assertBound(caller, bound);
  const forgetting = ports.forgetting.readPhase();
  if ((directory ? eligible : matches).some(one => forgetting.hidden("memory", one.entry.memory_id))) {
    throw memoryErrors.conflict("Memory forgotten during read", { key: "workbench.memory.error.forgotten-during-read" });
  }
  return { state: "ok", reason: null, ...(directory ? { directory } : {}), items, omitted, receipt_id };
}

function buildRunRecipe(rule: ScopeReadContext["rule"], caller: MemoryCaller, request: MemoryRunRequest): MemoryRunRecipe {
  const facts = situationFacts(caller, request.situation);
  return {
    spaces: bindableSpaces(caller, rule), ...(caller.character ? { character_id: caller.character.id } : {}), pinned: [], consumer: caller.consumer, ...(caller.for_plugin ? { for_plugin: caller.for_plugin } : {}),
    usage: { title: useTitle(caller, request.used_for), ...(caller.work ? { work_id: caller.work.work_id } : {}) },
    current_scene: memorySceneOfCaller(caller), scopes: [memoryStorePlace(caller.actor_id)],
    ...(Object.keys(facts).length ? { facts } : {}),
    namespaces: caller.plugin_id ? [caller.plugin_id, null] : [null],
  };
}

/**
 * What a round starts with: the cards with something this reader may read here (`directory`), and `pinned`: what the person has every round given,
 * then what its conversation opened before, then what is on a card whose memories are always given (`MemoryCard.always`).
 * Only from the spaces the person lets come up by themselves; what is used elsewhere stays bound, so the AI can still open it when they name it.
 * The runtime reads all that are named at once and refuses them together, so one that is closed is left out here. The latest opened come first:
 * the runtime carries as many as the round has room for.
 */
async function openingOf(ctx: ScopeReadContext, caller: MemoryCaller, recipe: MemoryRunRecipe, situation: MemorySituation | undefined): Promise<Pick<MemoryRunRecipe, "pinned" | "directory">> {
  const automatic = bindableSpaces(caller, ctx.rule, true), now = ctx.ports.now(), [place] = recipe.scopes;
  if (!automatic.length) return { pinned: [] };
  const reader = { ...caller, spaces: recipe.spaces, ...(recipe.facts ? { facts: recipe.facts } : {}) }, cardsOf = ctx.ports.cards.of(reader), out = new Set(recipe.skipped);
  const readable = (await refusedAsNothing(ctx.located(reader))).filter(({ entry, meta }) => meta.state === "active" && !isExpired(meta, now) && usedIn(meta.spaces, automatic) && !out.has(entry.memory_id));
  const { cards, unfiled } = ctx.ports.cards.directory(reader, readable.map(({ entry }) => ({ cards: cardsOf(entry.memory_id) })));
  const opened = caller.session_id ? ctx.ports.conversations.opened(caller.actor_id, caller.session_id) : [], always = new Set(readable.flatMap(({ entry }) => isAlways(entry.meta) ? [entry.memory_id] : [])), there = new Set(readable.map(({ entry }) => entry.memory_id));
  // One to check first says so only in the look-up: what the conversation opened of those is opened again.
  const first = new Set(readable.flatMap(({ entry }) => checkFirst(entry.meta) ? [entry.memory_id] : []));
  const mine = [...always], before = opened.filter(id => there.has(id) && !always.has(id) && !first.has(id));
  // What is on a card that is always given: what holds here and can be gone by as it stands. One that another contradicts, or that is limited to some
  // situation, says so only in the look-up too.
  const switched = ctx.ports.cards.always(caller.actor_id), at = new Set(openConflicts(ctx.ports.ledger.pairs(caller.actor_id), readable).flatMap(pair => pair.map(one => one.entry.memory_id)));
  const onCard = readable.map(one => ({ one, id: one.entry.memory_id, cards: cardsOf(one.entry.memory_id) })), named = new Set([...mine, ...before]);
  const brought = onCard.filter(({ one, id, cards: on }) => !named.has(id) && on.some(card => switched.has(card)) && applies(one.meta.applies, situation, now) && !one.meta.applies.task && !first.has(id) && !at.has(id)).map(({ one }) => one).sort(newestFirst).map(one => one.entry.memory_id);
  // The directory says of a card that it is given only where nothing on it is left for the AI to open it for.
  const pinned = new Set([...named, ...brought]), partly = new Set(onCard.flatMap(({ id, cards: on }) => pinned.has(id) ? [] : on)), given = new Set([...switched].filter(card => !partly.has(card)));
  // Without the counts: one more memory on a card would have the whole directory said again.
  const directory: AgentMemoryDirectory = { cards: cards.map(({ card_id, category, name, open_when }) => ({ card_id, category, name, open_when, ...(given.has(card_id) ? { given: true as const } : {}) })), unfiled: unfiled > 0 };
  const told = new Map(onCard.map(({ one, id, cards: on }) => [id, { bytes: Buffer.byteLength(JSON.stringify([one.entry.text, one.entry.origin])), cards: on.filter(card => switched.has(card)) }]));
  const from = (memory_id: string) => ({ ...place!, memory_id, ...told.get(memory_id)! });
  return { pinned: [...mine.map(id => ({ ...from(id), always: true as const })), ...before.map(from), ...brought.map(id => ({ ...from(id), with_card: true as const }))], ...(readable.length ? { directory } : {}) };
}

/** What is summed up first, then the latest: where not all of them fit, those are the ones to have. */
const newestFirst = (a: Located, b: Located): number => Number(isPattern(b.entry.meta)) - Number(isPattern(a.entry.meta)) || compareCodeUnits(b.meta.updated_at ?? "", a.meta.updated_at ?? "") || compareCodeUnits(a.entry.memory_id, b.entry.memory_id);
/** Short, as what is found by them is: whole sentences, 600 characters in all. */
const HABITS_CHARS = 600;
const HABIT_KINDS: readonly string[] = ["preference", "convention"];
async function habitsOn(ctx: ScopeReadContext, given: MemoryCaller, { cards, object_kind }: MemoryHabitsRequest): Promise<MemoryHabitsFound> {
  // Only from where the person lets memories come up by themselves: nobody asked for these.
  const spaces = bindableSpaces(given, ctx.rule, true), caller = { ...given, spaces }, now = ctx.ports.now();
  if (!spaces.length) return { reader: caller, habits: [] };
  const on = ctx.ports.cards.of(caller), out = skippedHere(ctx.ports, caller), about = { object_kind, ...(caller.plugin_id ? { plugin_id: caller.plugin_id } : {}) };
  const found = (await refusedAsNothing(ctx.located({ ...caller, facts: situationFacts(caller, about) }))).filter(({ entry, meta }) => meta.state === "active" && !isExpired(meta, now) && HABIT_KINDS.includes(meta.kind)
    && !out.has(entry.memory_id) && applies(meta.applies, about, now) && on(entry.memory_id).some(id => cards.includes(id)));
  const holds = holding(ctx.ports.ledger.pairs(caller.actor_id), found);
  let left = HABITS_CHARS;
  return { reader: caller, habits: found.filter(({ entry }) => holds.has(entry.memory_id)).sort(newestFirst)
    .flatMap(({ entry: { memory_id, text } }) => text.length > left ? [] : (left -= text.length, [{ memory_id, text }])) };
}

async function readScopedChanges(ctx: ScopeReadContext, caller: MemoryCaller, filter: MemoryChangesQuery & { session_id?: string; since?: string; ids?: ReadonlySet<string> } = {}): Promise<MemoryChange[]> {
  const { ports } = ctx;
  const wanted = caller.person ? viewedSpaces(caller, filter.spaces) : ctx.boundSpaces(caller).filter(space => !filter.spaces || filter.spaces.includes(space));
  let own: Set<string> | undefined;
  if (caller.memory_session) {
    const unchanged = await ports.backend.withCaller(caller).observeWrites();
    own = new Set((await ctx.located(caller)).map(one => one.entry.memory_id));
    unchanged();
  }
  caller.signal?.throwIfAborted();
  const found = await readChangeContent(
    { backend: ports.backend.withCaller(caller.person ? caller : { ...caller, spaces: ctx.boundSpaces(caller), purpose: "task" }), forgetting: ports.forgetting },
    ports.ledger.changes(caller.actor_id, Math.max(1, Math.min(200, filter.limit ?? 50)), {
      ...(filter.work_id !== undefined ? { work_id: filter.work_id } : {}),
      ...(filter.since !== undefined ? { since: filter.since } : {}),
      include: ({ change_id, by, spaces, memory_id, session_id }) => !(filter.not_mine && by === "person") && (!filter.ids || filter.ids.has(change_id)) && usedIn(spaces, wanted) && (filter.session_id === undefined || session_id === filter.session_id) && (!own || !!memory_id && own.has(memory_id)),
    }),
    caller.signal,
  );
  return found.map(changeView);
}

async function readMemoryHistory(ctx: ScopeReadContext, caller: MemoryCaller, memoryId: string): Promise<MemoryHistoryResponse> {
  const { ports } = ctx;
  personOnly(caller, "Only the person can view a memory's history");
  const found = await ctx.find(caller, memoryId);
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
  return {
    memory_id: found.entry.memory_id,
    ...(sdkHistory.pruned_through_version === undefined ? {} : { pruned_through_version: sdkHistory.pruned_through_version }),
    revisions: visible.map(rev => revisionView(rev, byVersion.get(rev.version))),
  };
}

/** Reads, management pages, recall orchestration, run recipe, clearing, export and import. */
export function createMemoryScopeCommands(ports: ScopeCommandsPorts): MemoryScopeCommandsApi {
  const limits: MemoryPageLimits = { ...DEFAULT_PAGE_LIMITS, ...ports.limits };
  if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1)) {
    throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" });
  }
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
    const entries = await ports.backend.withCaller(reader).list(), forgetting = ports.forgetting.readPhase(), access = ports.cards.access({ ...caller, spaces: bound }), stands = ports.patternBasis.stands(caller.actor_id);
    const result = entries.flatMap(entry => {
      if (forgetting.hidden("memory", entry.memory_id) && !((also.leaving || caller.leaving === entry.memory_id) && forgetting.leaving(entry.memory_id)) || isMergedAway(entry) && !also.merged) return [];
      if (!belongsToMemorySession(caller, entry.meta) && !(also.anySession && !entry.meta.session_ref && entry.meta.classification?.lifecycle !== "session")) return [];
      const meta = fromEntryMeta(entry);
      return meta && (caller.person || stands(entry)) && allowed(caller, meta, bound, access(entry.memory_id)) ? [{ entry, meta }] : [];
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

  const itemsFor = (caller: MemoryCaller): ((one: Located) => MemoryItem) => { const cards = ports.cards.of(caller), stands = ports.patternBasis.stands(caller.actor_id); return one => itemWith(caller, one, cards, stands); };
  const item = (caller: MemoryCaller, one: Located): MemoryItem => itemsFor(caller)(one);
  const itemWith = (caller: MemoryCaller, one: Located, cards: ReturnType<typeof ports.cards.of>, stands: ReturnType<typeof ports.patternBasis.stands>): MemoryItem => {
    const meta = one.meta, use = ports.ledger.lastUse(one.entry.memory_id), used = use?.work === LOOKED_BY_PERSON ? ports.ledger.lastUse(one.entry.memory_id, LOOKED_BY_PERSON) : use, now = ports.now();
    const expired = meta.state === "active" && isExpired(meta, now), away = expired ? "expired" as const : meta.state === "active" && !stands(one.entry) ? "basis-gone" as const : undefined;
    const told_in = !caller.person && caller.consumer === "assistant" && isMatter(one.entry.meta) && meta.spaces.length === 1 && meta.spaces[0] === spaceOf(caller) ? ports.ledger.sources(caller.actor_id, one.entry.memory_id).map(source => readMemoryInputSource(source)?.session_id).find(Boolean) : undefined;
    const otherWork = !caller.person && (() => {
      const plugins = caller.facts?.plugins ?? (caller.plugin_id ? [caller.plugin_id] : []);
      if (meta.applies.plugin_ids?.length && !meta.applies.plugin_ids.some(id => plugins.includes(id))) return true;
      if (meta.applies.object_kinds?.length && !meta.applies.object_kinds.some(kind => caller.facts?.object_kinds?.includes(kind))) return true;
      if (meta.applies.objects?.length && !meta.applies.objects.some(obj => caller.facts?.objects?.some(have => have.plugin_id === obj.plugin_id && have.kind === obj.kind && have.id === obj.id))) return true;
      const nowMs = now.getTime();
      if (meta.applies.from && Date.parse(meta.applies.from) > nowMs) return true;
      if (meta.applies.until && Date.parse(meta.applies.until) < nowMs) return true;
      return false;
    })();
    return {
      memory_id: one.entry.memory_id, version: one.entry.version, spaces: meta.spaces, cards: cards(one.entry.memory_id),
      character_id: meta.character_id, character_title: meta.character_id ? ports.ledger.characterTitle(meta.character_id) : null,
      kind: meta.kind, text: one.entry.text, source: meta.source, basis: meta.basis, origin: one.entry.origin, evidence: meta.evidence, applies: meta.applies,
      state: away ? "disabled" : meta.state, state_reason: away ?? meta.state_reason, expires_at: meta.expires_at, ...(checkFirst(one.entry.meta) ? { check_first: true as const } : {}), ...(isAlways(one.entry.meta) ? { always: true as const } : {}), ...(isPattern(one.entry.meta) && inAiWords(one.entry.meta) ? { pattern: patternOf(caller, one.entry.memory_id) } : {}),
      ...(otherWork ? { other_work: true as const } : {}), ...(told_in ? { told_in } : {}),
      approved_by: meta.approved_by, plugin_id: meta.plugin_id, created_at: meta.created_at, updated_at: meta.updated_at,
      last_used: used ? { at: used.at, consumer: used.consumer, title: used.title, ...(used.work_id ? { work_id: used.work_id } : {}) } : null,
      looked_at: [use?.at, meta.updated_at, meta.created_at].reduce<string | null>((last, at) => at && !(last && last > at) ? at : last, null),
    };
  };

  const patternOf = ({ actor_id, person }: MemoryCaller, id: string): NonNullable<MemoryItem["pattern"]> => {
    const forgetting = ports.forgetting.readPhase();
    return { rests_on: person ? (ports.patternBasis.of(actor_id, id) ?? []).filter(one => !forgetting.hidden("memory", one)) : [] };
  };
  const shown: MemoryScopeCommandsApi["shown"] = (caller, one) => {
    if (caller.person) return one;
    const bound = boundSpaces(caller), here = spaceOf(caller);
    // Kept in this project alone, its evidence is this project's. Otherwise only the person's own words are, and no work or object of another one.
    const own = one.spaces.length === 1 && one.spaces[0] === here;
    return {
      ...one, spaces: one.spaces.filter(space => bound.includes(space)), last_used: null, looked_at: null,
      evidence: own ? one.evidence : one.evidence.filter(entry => entry.kind === "said").map(({ ref: _ref, ...entry }) => entry),
    };
  };

  const readCtx: ScopeReadContext = { ports, rule, boundSpaces, assertBound, allowed, located, find, item, itemsFor, shown };
  const mgmtDeps: ScopeManagementDeps = { ports, limits, viewedSpaces, located, itemsFor };

  return {
    boundSpaces,
    located,
    find,
    item,
    shown,
    list: (caller, request) => listScopedMemories(readCtx, caller, request),
    recall: (caller, request, options) => recallScopedMemories(readCtx, caller, request, options),
    forRun: async (caller, request, unread) => {
      // Said also where nothing is brought: what an earlier round was given still stands in the conversation, and is refused by this.
      const recipe: MemoryRunRecipe = { ...buildRunRecipe(rule, caller, request), skipped: [...skippedHere(ports, caller)] };
      return { ...recipe, ...await openingOf(readCtx, caller, recipe, request.situation).catch((error: unknown) => {
        caller.signal?.throwIfAborted();
        if (!unread) throw error;
        unread(error); return { unread: true as const };
      }) };
    },
    habits: (caller, request) => habitsOn(readCtx, caller, request),
    changes: (caller, filter) => readScopedChanges(readCtx, caller, filter),
    history: (caller, memoryId) => readMemoryHistory(readCtx, caller, memoryId),
    page: (caller, request) => readMemoryPage(mgmtDeps, caller, request),
    clear: (caller, spaces) => clearMemorySpaces(mgmtDeps, caller, spaces),
    exportPackage: (caller, spaces) => exportMemoryPackage(mgmtDeps, caller, spaces),
    importPackage: (caller, spaces, pack) => importMemoryPackage(mgmtDeps, caller, spaces, pack),
  };
}

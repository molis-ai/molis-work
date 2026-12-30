import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryCardPlace, MemoryChange, MemoryEvidence, MemoryFormalKind, MemoryLedgerPort, MemoryUndoPlan } from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCardsApi } from "./cards.js";
import { EXPLICIT_SOURCES, fromEntryMeta, limited, toEntryMeta } from "./facts.js";
import type { LocatedMemory } from "./formation.js";
import type { MemoryOperations } from "./operations.js";
import { isAlways, isPattern, MEMORY_LAYER, MEMORY_UPKEEP_POLICY, MEMORY_UPKEEP_VERSION, memoryUpkeepRuleText, PATTERN } from "./policy.js";
import { readMemoryInputSource } from "./sources.js";
import { isErrorCode, optSignal, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryServicePorts } from "./support.js";
import { looksLikeInstruction } from "./text.js";

/*
 * 夜里归纳 (decision 145, specs/memory-redesign/step-116-4.md §7): what several memories have in common is summed up as one pattern on top of its
 * card, and what is on no card is put on the one it fits, or on a new one where none does. A pattern is a memory like any other with one more mark.
 * What it rests on is kept beside it by the memories' ids: which belong together is the model's to say, that there are enough of them, from more
 * than one piece of work, each still there and in the person's words, is checked here.
 */

/** A pattern rests on at least this many memories, from at least this many pieces of work. */
export const PATTERN_RESTS_ON = 3, PATTERN_WORKS = 2;
/** The most memories one request shows, the latest changed first. */
const MOST_SHOWN = 50;
const BASIS = "pattern-basis";

export interface PatternBasisApi {
  /** The memories a pattern rests on; undefined where none are on record. */
  of(actorId: string, patternId: string): readonly string[] | undefined;
  /** Written, or written anew: its earlier versions, which the person can go back to, still tell what they rested on. */
  set(actorId: string, patternId: string, memoryIds: readonly string[]): void;
  /** The patterns of which some version rests on one of these. */
  restingOn(actorId: string, memoryIds: readonly string[]): string[];
  /** Whether what these would bring is there already, or was turned down: all but one of them stand behind another pattern, with everything that one rests on still in use. */
  known(actorId: string, memoryIds: readonly string[], itself: string | undefined, inUse: ReadonlySet<string>): boolean;
  /** One memory goes by another id from here on: merged into it, or copied without a part that was erased. */
  replaced(actorId: string, was: string, now: string): void;
}
/** `earlier`: what an earlier version rested on besides. */
interface Basis { memory_ids: string[]; earlier?: string[] }

/** Kept beside the switches, one row for each pattern: ids only, and they stay when the pattern is forgotten, so that the same ones do not bring it back. */
export function createPatternBasis(ledger: Pick<MemoryLedgerPort, "prefsNote" | "prefsNotes" | "savePrefsNote" | "dropPrefsNote">): PatternBasisApi {
  const of = (actorId: string, id: string) => (ledger.prefsNote(actorId, BASIS, id) as Basis | null)?.memory_ids;
  const rows = (actorId: string) => ledger.prefsNotes(actorId, BASIS).map(({ name, body }) => ({ id: name, ...body as Basis }));
  return {
    of,
    set: (actorId, id, memory_ids) => {
      const before = ledger.prefsNote(actorId, BASIS, id) as Basis | null, earlier = [...new Set([...before?.memory_ids ?? [], ...before?.earlier ?? []])].filter(one => !memory_ids.includes(one));
      ledger.savePrefsNote(actorId, BASIS, id, { memory_ids: [...new Set(memory_ids)], ...(earlier.length ? { earlier } : {}) } satisfies Basis);
    },
    restingOn: (actorId, ids) => rows(actorId).filter(one => [...one.memory_ids, ...one.earlier ?? []].some(id => ids.includes(id))).map(one => one.id),
    known: (actorId, ids, itself, inUse) => rows(actorId).some(one => one.id !== itself && one.memory_ids.every(id => inUse.has(id)) && ids.filter(id => !one.memory_ids.includes(id)).length < 2),
    replaced: (actorId, was, now) => {
      const swap = (ids: readonly string[]) => [...new Set(ids.map(id => id === was ? now : id))];
      for (const { id, memory_ids, earlier } of rows(actorId)) {
        if (id !== was && ![...memory_ids, ...earlier ?? []].includes(was)) continue;
        if (id === was) ledger.dropPrefsNote(actorId, BASIS, id);
        ledger.savePrefsNote(actorId, BASIS, id === was ? now : id, { memory_ids: swap(memory_ids), ...(earlier ? { earlier: swap(earlier) } : {}) } satisfies Basis);
      }
    },
  };
}

/**
 * The patterns that tell what these say, by their entries. In the AI's words they go with them (`patterns`): what is left may be summed up again, from
 * its own words. One the person reworded stays as they have it (`edited`) and only loses what it quotes.
 */
export function patternsOn(basis: Pick<PatternBasisApi, "restingOn">, actorId: string, ids: readonly string[], entries: readonly Pick<MemoryBackendEntry, "memory_id" | "meta">[]): { patterns: string[]; edited: string[] } {
  const found = { patterns: [] as string[], edited: [] as string[] }, resting = basis.restingOn(actorId, ids);
  if (resting.length) for (const { memory_id, meta } of entries) if (isPattern(meta) && resting.includes(memory_id) && !ids.includes(memory_id)) (inAiWords(meta) ? found.patterns : found.edited).push(memory_id);
  return found;
}
/** Accepted it is still the AI's words; reworded it is the person's (`source: manual`). */
export const inAiWords = (meta: AgentMemoryMeta): boolean => meta.source === "auto" || meta.source === "accepted";

/** Each piece of work a memory came from. One the person wrote by hand came from none and counts as its own. */
function worksOf({ entry, meta }: LocatedMemory, sources: readonly { event_id: string; version: string }[]): string[] {
  const works = meta.evidence.flatMap(({ ref }) => ref && typeof ref === "object" && ref.kind === "work" ? [ref.id] : []);
  const sessions = sources.flatMap(source => readMemoryInputSource(source)?.session_id ?? []);
  return works.length ? works : sessions.length ? sessions : [entry.memory_id];
}
const inTheirWords = ({ meta }: LocatedMemory): string[] => meta.evidence.flatMap(one => one.kind === "said" && one.text ? [one.text] : []);

/** What holds for a time, for one conversation, or for some things only would be told of all of them for good in a pattern. */
const passing = ({ entry, meta: { applies, expires_at } }: LocatedMemory): boolean => !!(expires_at || entry.meta.session_ref || applies.from || applies.until) || limited(applies);

/* ---- What the model sees and says ---- */

export interface PatternsAsked {
  /** `when`: the situation the person limited it to. `limited`: it holds for a time, one conversation or one kind of thing, and no pattern rests on it. */
  memories: { id: string; kind: string; text: string; noted_on?: string; when?: string; limited?: true; said?: string[]; work: string; card?: string }[];
  patterns?: { id: string; rests_on: string[] }[];
  cards: { id: string; category: string; name: string; keeps: string }[];
  categories: { id: string; name: string; keeps: string }[];
}
export interface PatternsTold {
  patterns: { of?: string; kind: MemoryFormalKind; text: string; rests_on: string[]; card?: string; check_first?: boolean }[];
  file: { memory: string; card: string }[];
  new_cards: { id: string; category: string; name: string; keeps: string; open_when: string }[];
}
/** What one request shows, with what its short ids stand for. */
interface Shown { asked: PatternsAsked; memory: Map<string, LocatedMemory>; pattern: Map<string, LocatedMemory>; card: Map<string, string>; category: Map<string, string> }

function shownTo(group: readonly LocatedMemory[], patterns: readonly LocatedMemory[], input: {
  cards: readonly MemoryCardPlace[]; categories: readonly { category_id: string; name: string; keeps: string }[];
  cardOf(id: string): string | undefined; worksOf(one: LocatedMemory): readonly string[]; basisOf(id: string): readonly string[];
}): Shown {
  const memory = new Map(group.map((one, index) => [`m${index}`, one])), id = new Map([...memory].map(([short, one]) => [one.entry.memory_id, short]));
  const card = new Map(input.cards.map((one, index) => [`c${index}`, one.card_id])), cardId = new Map([...card].map(([short, one]) => [one, short]));
  const pattern = new Map(patterns.map((one, index) => [`p${index}`, one])), category = new Map(input.categories.map((one, index) => [`k${index}`, one.category_id])), works: string[] = [];
  const work = (one: LocatedMemory) => { const first = input.worksOf(one)[0]!; if (!works.includes(first)) works.push(first); return `w${works.indexOf(first)}`; };
  return { memory, pattern, card, category, asked: {
    memories: [...memory].map(([short, one]) => { const said = inTheirWords(one), on = cardId.get(input.cardOf(one.entry.memory_id) ?? ""); return { id: short, kind: one.meta.kind, text: one.entry.text, ...(one.meta.updated_at ? { noted_on: one.meta.updated_at.slice(0, 10) } : {}), ...(one.meta.applies.task ? { when: one.meta.applies.task } : {}), ...(passing(one) ? { limited: true as const } : {}), ...(said.length ? { said } : {}), work: work(one), ...(on ? { card: on } : {}) }; }),
    ...(pattern.size ? { patterns: [...pattern].map(([short, one]) => ({ id: short, rests_on: input.basisOf(one.entry.memory_id).flatMap(basis => id.get(basis) ?? []) })) } : {}),
    cards: input.cards.map((one, index) => ({ id: `c${index}`, category: one.category, name: one.name, keeps: one.keeps })),
    categories: input.categories.map((one, index) => ({ id: `k${index}`, name: one.name, keeps: one.keeps })),
  } };
}

/* ---- One place ---- */

export interface PatternsReport { patterns: number; filed: number; cards: number }
export interface PatternsRun {
  caller: MemoryCaller;
  place: { spaces: string[]; character_id: string | null };
  located: readonly LocatedMemory[];
  /** Asks the model. Null: it gave nothing usable. Undefined: it is asked no more tonight. */
  ask(asked: PatternsAsked, spaces: readonly string[]): Promise<PatternsTold | null | undefined>;
  /** The person still allows it here. */
  on(): boolean;
}

export function createMemoryPatterns(ports: {
  ledger: MemoryLedgerPort; backend: MemoryBackendPort; operations: MemoryOperations; cards: MemoryCardsApi; basis: PatternBasisApi;
  recordChange: Parameters<typeof recordOf>[0]["recordChange"] & ((caller: MemoryCaller, input: { kind: "filed"; spaces: string[]; character_id: string | null; memory_id: null; text: ""; by: "maintenance"; rule: string; policy: { policy: string; version: number };
    reason: null; undo: MemoryUndoPlan; filed: NonNullable<MemoryChange["filed"]> }) => unknown);
  isForgotten(memoryId: string): boolean; beforeEffect?: MemoryServicePorts["beforeEffect"]; now(): Date; newId(): string;
}) {
  const { ledger, basis } = ports;
  /** Whether these may bring a pattern: enough of them, from enough work, each in the person's words and without limits, and not what brought another already. */
  const enough = (actorId: string, on: readonly LocatedMemory[], inUse: ReadonlySet<string>, itself?: string): boolean => {
    const ids = on.map(one => one.entry.memory_id), works = new Set(on.flatMap(one => worksOf(one, ledger.sources(actorId, one.entry.memory_id))));
    return new Set(ids).size >= PATTERN_RESTS_ON && works.size >= PATTERN_WORKS && on.every(one => !passing(one) && (EXPLICIT_SOURCES.includes(one.meta.source) || inTheirWords(one).length > 0))
      && !basis.known(actorId, ids, itself, inUse);
  };
  const metaOf = (run: PatternsRun, on: readonly LocatedMemory[], kind: MemoryFormalKind, check_first: boolean, was?: AgentMemoryMeta): AgentMemoryMeta => {
    const evidence: MemoryEvidence[] = on.flatMap(one => one.meta.evidence.filter(item => item.kind === "said" && item.text).slice(0, 1)).slice(0, 6);
    const scenes = [...new Set(on.flatMap(one => one.entry.meta.classification?.scenes ?? []))], extra = { ...was?.classification?.extra, [MEMORY_LAYER.id]: [PATTERN], ...(check_first ? { check: ["first"] } : {}) };
    return toEntryMeta({ kind, source: "auto", basis: "inferred", evidence, applies: {}, expires_at: null, approved_by: { by: "policy", policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION },
      plugin_id: null, spaces: run.place.spaces, character_id: run.place.character_id }, { classification: { scenes: scenes.length === 1 ? scenes : ["common"], lifecycle: "long-term", extra } });
  };
  /** Written as the person's own maintenance: its words, what it rests on, its card and its line in the log together. */
  const keep = async (run: PatternsRun, told: PatternsTold["patterns"][number], on: readonly LocatedMemory[], card: string | undefined, was: LocatedMemory | undefined): Promise<void> => {
    const { caller } = run, actorId = caller.actor_id, backend = ports.backend.withCaller(caller), at = ports.now().toISOString(), text = told.text.trim(), operation_id = `pattern:${ports.newId()}`;
    const meta = metaOf(run, on, told.kind, told.check_first === true, was?.entry.meta);
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    const entry: MemoryBackendEntry = was ? await backend.update({ memory_id: was.entry.memory_id, expected_version: was.entry.version, operation_id, ...optSignal(caller.signal), change: { text, meta } })
      : await backend.write({ text, origin: tryUiText("workbench.memory.pattern.origin") ?? "Summed up from several memories", tags: ["auto", told.kind], meta, operation_id, ...optSignal(caller.signal) });
    ledger.transaction(() => {
      basis.set(actorId, entry.memory_id, on.map(one => one.entry.memory_id));
      ledger.addRevision(entry.memory_id, { version: entry.version, change: was ? "replaced" : "created", by: "maintenance", at });
      // Removed while the model was asked, it takes nothing any more: the pattern is on none then.
      if (card && ports.cards.has(actorId, card)) ports.cards.file(actorId, card, [entry.memory_id]);
      recordOf(ports)(caller, entry, was);
    });
  };

  /** One group: what is on one card, or what is on none. Undefined: the model is asked no more tonight. False: it gave no answer that could be used. */
  const group = async (run: PatternsRun, located: readonly LocatedMemory[], patterns: readonly LocatedMemory[], report: PatternsReport): Promise<boolean | undefined> => {
    const { caller } = run, actorId = caller.actor_id, reader: MemoryCaller = { actor_id: actorId, project_id: caller.project_id, consumer: "assistant" }, onCards = ports.cards.of({ ...caller, person: true });
    const items = run.located.map(one => ({ cards: onCards(one.entry.memory_id) })), places = ports.cards.places(reader, items), categories = ports.cards.categories(reader, items);
    const shown = shownTo(located, patterns, { cards: places, categories, cardOf: id => onCards(id)[0], basisOf: id => basis.of(actorId, id) ?? [], worksOf: one => worksOf(one, ledger.sources(actorId, one.entry.memory_id)) });
    const told = await run.ask(shown.asked, run.place.spaces);
    caller.signal?.throwIfAborted();
    if (told === undefined) return undefined;
    if (!told || !run.on()) return false;
    const made = new Map<string, string>(), fresh = new Set<string>(), refused = new Set<string>();
    /** The card meant, made the first time something goes on it. */
    const cardFor = async (id: string | undefined): Promise<string | undefined> => {
      if (id === undefined || refused.has(id)) return undefined;
      const known = shown.card.get(id) ?? made.get(id), card = told.new_cards.find(one => one.id === id), category = card && shown.category.get(card.category);
      if (known || !card || !category) return known;
      const one = [card.name, card.keeps, card.open_when].some(words => looksLikeInstruction(words)) ? undefined : await ports.cards.madeFor(caller, { category_id: category, name: card.name, keeps: card.keeps, open_when: card.open_when }, ports.newId())
        // Its words are not such as a card may have: what was meant for it stays where it is.
        .catch(error => { if (isErrorCode(error, "memory.invalid") || isErrorCode(error, "memory.forbidden")) return undefined; throw error; });
      if (!one) { refused.add(id); return undefined; }
      made.set(id, one.card_id);
      if (one.made) { fresh.add(one.card_id); report.cards += 1; }
      return one.card_id;
    };
    const there = (one: LocatedMemory) => !ports.isForgotten(one.entry.memory_id);
    const placed = ports.cards.placed(actorId), went = new Map<string, Record<string, string | undefined>>(), seen = new Set<string>();
    for (const { memory, card } of told.file) {
      const one = shown.memory.get(memory), id = one?.entry.memory_id;
      if (!run.on()) break;
      // One that is on a card already moves only if the AI noted it, the person never placed it, and that card is closed to nobody.
      if (!one || !id || seen.has(id) || placed.has(id) || !there(one)) continue;
      const on = onCards(id), card_id = on.length > 1 || on[0] !== undefined && (one.meta.source !== "auto" || ports.cards.closed(actorId, on[0])) ? undefined : await cardFor(card);
      if (!card_id || card_id === on[0] || !ports.cards.has(actorId, card_id)) continue;
      seen.add(id);
      ports.cards.move(actorId, card_id, id, on[0]);
      went.set(card_id, { ...went.get(card_id), [id]: on[0] });
      report.filed += 1;
    }
    // Once what they rest on is where it belongs. One that is on a card already, or that the person took off one, stays there.
    const cardsNow = ports.cards.of({ ...caller, person: true }), inUse = new Set(run.located.filter(one => one.meta.state === "active" && there(one)).map(one => one.entry.memory_id));
    for (const one of told.patterns) {
      if (!run.on()) break;
      const on = [...new Set(one.rests_on)].flatMap(id => shown.memory.get(id) ?? []), was = one.of === undefined ? undefined : shown.pattern.get(one.of), itself = was?.entry.memory_id;
      if (one.of !== undefined && !was || !one.text.trim() || looksLikeInstruction(one.text) || on.length !== new Set(one.rests_on).size || !on.every(there) || was && !there(was) || !enough(actorId, on, inUse, itself)) continue;
      // What the person changed, or has given every round, is theirs: nothing rewrites it.
      if (was && (was.meta.source !== "auto" || isAlways(was.entry.meta))) continue;
      if (was && was.entry.text === one.text.trim()) { basis.set(actorId, was.entry.memory_id, on.map(item => item.entry.memory_id)); continue; }
      const placeable = !itself || !cardsNow(itself).length && !placed.has(itself), first = cardsNow(on[0]!.entry.memory_id)[0];
      await keep(run, one, on, placeable ? first !== undefined && ports.cards.closed(actorId, first) ? first : await cardFor(one.card) ?? first : undefined, was);
      report.patterns += 1;
    }
    for (const card_id of fresh) if (!went.has(card_id)) went.set(card_id, {});
    for (const [card_id, from] of went) {
      const memory_ids = Object.keys(from), before = Object.fromEntries(Object.entries(from).filter((entry): entry is [string, string] => !!entry[1])), isNew = fresh.has(card_id) ? { made: true as const } : {};
      ports.recordChange({ ...caller, operation_id: `filed:${ports.newId()}` }, { kind: "filed", spaces: run.place.spaces, character_id: run.place.character_id, memory_id: null, text: "", by: "maintenance", rule: memoryUpkeepRuleText(),
        policy: { policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION }, reason: null, filed: { card_id, count: memory_ids.length, ...isNew }, undo: { action: "unfile", card_id, memory_ids, from: before, ...isNew } });
    }
    return true;
  };

  return {
    /** What a pattern in the AI's words rests on that is no longer in use where it is, unless the person had the pattern back since. */
    lost: (actorId: string, { entry }: LocatedMemory, located: readonly LocatedMemory[]): string[] => {
      const gone = !isPattern(entry.meta) || !inAiWords(entry.meta) ? [] : (basis.of(actorId, entry.memory_id) ?? []).filter(id => !located.some(one => one.entry.memory_id === id && one.meta.state === "active"));
      if (!gone.length) return gone;
      const last = gone.flatMap(id => ledger.changesOf(id).map(change => change.at)).reduce((a, b) => a > b ? a : b, "");
      return ledger.changesOf(entry.memory_id).some(({ kind, state, by, at }) => at >= last && (kind === "enabled" && by === "person" || (kind === "disabled" || kind === "auto_disabled") && state === "undone")) ? [] : gone;
    },
    merged: basis.replaced,
    /** Everything used in the very same places. `looked` remembers each group as it was left, so that one nothing changed in is not asked about. */
    summarize: async (run: PatternsRun, looked: { get(group: string): string | undefined; set(group: string, fingerprint: string): void }): Promise<PatternsReport> => {
      const report: PatternsReport = { patterns: 0, filed: 0, cards: 0 };
      const active = run.located.filter(one => one.meta.state === "active" && !ports.isForgotten(one.entry.memory_id)), groups = new Map<string, LocatedMemory[]>(), onCards = ports.cards.of({ ...run.caller, person: true });
      for (const one of active) for (const card of [onCards(one.entry.memory_id)[0] ?? ""]) groups.set(card, [...groups.get(card) ?? [], one]);
      // Those never looked at come first, for when not all of them are reached.
      for (const [card, all] of [...groups].sort(([a], [b]) => Number(looked.get(a) !== undefined) - Number(looked.get(b) !== undefined))) {
        run.caller.signal?.throwIfAborted();
        if (!run.on()) break;
        const patterns = all.filter(one => isPattern(one.entry.meta)), rest = all.filter(one => !isPattern(one.entry.meta)).sort((a, b) => b.entry.updated_at_ms - a.entry.updated_at_ms).slice(0, MOST_SHOWN);
        // What was just put elsewhere is no change to what is left here.
        const print = (left: readonly LocatedMemory[]) => left.map(one => `${one.entry.memory_id}:${one.entry.version}`).sort().join("|");
        if (card ? rest.length < PATTERN_RESTS_ON : !rest.length) continue;
        const fingerprint = print(rest);
        if (looked.get(card) === fingerprint) continue;
        const answered = await group(run, rest, patterns, report);
        if (answered === undefined) break;
        // Without an answer it is asked again the next night.
        if (!answered) continue;
        const now = ports.cards.of({ ...run.caller, person: true });
        looked.set(card, print(rest.filter(one => (now(one.entry.memory_id)[0] ?? "") === card)));
      }
      return report;
    },
  };
}
export type MemoryPatternsApi = ReturnType<typeof createMemoryPatterns>;

/** Its line in the tidying record: undone, a new one is forgotten and a rewritten one goes back. */
function recordOf(ports: { recordChange(caller: MemoryCaller, input: { kind: "auto_kept" | "auto_replaced"; spaces: string[]; character_id: string | null; memory_id: string; text: string; by: "maintenance"; rule: string;
  policy: { policy: string; version: number }; reason: string; undo: { action: "remove" } | { action: "restore"; version: number }; applied_version: number; memory_kind: MemoryFormalKind; pattern: true }): unknown }) {
  return (caller: MemoryCaller, entry: MemoryBackendEntry, was: LocatedMemory | undefined): void => {
    const facts = fromEntryMeta(entry)!;
    ports.recordChange(caller, { kind: was ? "auto_replaced" : "auto_kept", spaces: facts.spaces, character_id: facts.character_id, memory_id: entry.memory_id, text: entry.text, by: "maintenance", rule: memoryUpkeepRuleText(),
      policy: { policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION }, reason: tryUiText("workbench.memory.pattern.reason") ?? "Summed up from several of your memories", undo: was ? { action: "restore", version: was.entry.version } : { action: "remove" },
      applied_version: entry.version, memory_kind: facts.kind, pattern: true });
  };
}

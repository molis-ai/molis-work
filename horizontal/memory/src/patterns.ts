import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryCardPlace, MemoryChange, MemoryEvidence, MemoryFormalKind, MemoryLedgerPort, MemoryUndoPlan } from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCardsApi } from "./cards.js";
import { EXPLICIT_SOURCES, fromEntryMeta, limited, toEntryMeta } from "./facts.js";
import type { LocatedMemory } from "./formation.js";
import type { MemoryOperations } from "./operations.js";
import { inAiWords, type PatternBasisApi } from "./pattern-basis.js";
import { isAlways, isMatter, isPattern, MEMORY_LAYER, MEMORY_UPKEEP_POLICY, MEMORY_UPKEEP_VERSION, memoryUpkeepRuleText, PATTERN } from "./policy.js";
import { readMemoryInputSource } from "./sources.js";
import { isErrorCode, optSignal, type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryServicePorts } from "./support.js";
import { inOtherLetters, looksLikeInstruction } from "./text.js";

/*
 * 夜里归纳 (decision 145, specs/memory-redesign/step-116-4.md §7): what several memories have in common is summed up as one pattern on top of its
 * card, and what is on no card is put on the one it fits, or on a new one where none does. A pattern is a memory like any other with one more mark.
 * What it rests on is kept beside it (`pattern-basis.ts`). What is worth summing up is the model's to say (decision 149): the person is told of it and has
 * it in their hands. Checked here is only that it rests on several memories that are there, each in the person's words.
 */

/** Several: one memory alone is no pattern. */
export const PATTERN_RESTS_ON = 2;
/** The most memories one request shows, the latest changed first. */
const MOST_SHOWN = 50;

/** Each piece of work a memory came from. One the person wrote by hand came from none and counts as its own. */
function worksOf({ entry, meta }: LocatedMemory, sources: readonly { event_id: string; version: string }[]): string[] {
  const works = meta.evidence.flatMap(({ ref }) => ref && typeof ref === "object" && ref.kind === "work" ? [ref.id] : []);
  // What was said in a call of its own belongs to no conversation: each is a piece of work.
  const sessions = sources.flatMap(source => { const named = readMemoryInputSource(source); return named ? [named.kind === "call" ? source.event_id : named.session_id] : []; });
  return works.length ? works : sessions.length ? sessions : [entry.memory_id];
}
/** What the person said behind the words it has. An account they rewrote keeps the messages it happened in, which may say what they took out of it. */
const saidFor = ({ entry, meta }: LocatedMemory): MemoryEvidence[] => isMatter(entry.meta) && meta.source === "manual" ? [] : meta.evidence.filter(one => one.kind === "said" && one.text);
const inTheirWords = (one: LocatedMemory): string[] => saidFor(one).map(item => item.text!);

/** It holds for a time or for some things only, which a pattern resting on it has to say. */
const holdsPartly = ({ meta: { applies, expires_at } }: LocatedMemory): boolean => !!(expires_at || applies.from || applies.until) || limited(applies);

/* ---- What the model sees and says ---- */

export interface PatternsAsked {
  /** `when`: the situation the person limited it to. `limited`: it holds for a time or for some things only. */
  memories: { id: string; kind: string; text: string; noted_on?: string; when?: string; limited?: true; said?: string[]; work: string; card?: string }[];
  /** `changed`: one of those it rests on says something else by now. */
  patterns?: { id: string; rests_on: string[]; changed?: true }[];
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
  cardOf(id: string): string | undefined; worksOf(one: LocatedMemory): readonly string[]; basisOf(id: string): readonly string[]; changed: ReadonlySet<string>;
}): Shown {
  const memory = new Map(group.map((one, index) => [`m${index}`, one])), id = new Map([...memory].map(([short, one]) => [one.entry.memory_id, short]));
  const card = new Map(input.cards.map((one, index) => [`c${index}`, one.card_id])), cardId = new Map([...card].map(([short, one]) => [one, short]));
  const pattern = new Map(patterns.map((one, index) => [`p${index}`, one])), category = new Map(input.categories.map((one, index) => [`k${index}`, one.category_id])), works: string[] = [];
  const work = (one: LocatedMemory) => { const first = input.worksOf(one)[0]!; if (!works.includes(first)) works.push(first); return `w${works.indexOf(first)}`; };
  return { memory, pattern, card, category, asked: {
    memories: [...memory].map(([short, one]) => { const said = inTheirWords(one), on = cardId.get(input.cardOf(one.entry.memory_id) ?? ""); return { id: short, kind: one.meta.kind, text: one.entry.text, ...(one.meta.updated_at ? { noted_on: one.meta.updated_at.slice(0, 10) } : {}), ...(one.meta.applies.task ? { when: one.meta.applies.task } : {}), ...(holdsPartly(one) ? { limited: true as const } : {}), ...(said.length ? { said } : {}), work: work(one), ...(on ? { card: on } : {}) }; }),
    ...(pattern.size ? { patterns: [...pattern].map(([short, one]) => ({ id: short, rests_on: input.basisOf(one.entry.memory_id).flatMap(basis => id.get(basis) ?? []), ...(input.changed.has(one.entry.memory_id) ? { changed: true as const } : {}) })) } : {}),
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
  /** Used here too, but closed to the model: these go into no question. */
  closed: readonly LocatedMemory[];
  /** What the model may be shown as things stand now: between two questions the person may forget something, or close it. */
  given(): (one: LocatedMemory) => boolean;
  /** Asks the model. Null: it gave nothing usable. Undefined: it is asked no more tonight. */
  ask(asked: PatternsAsked, spaces: readonly string[]): Promise<PatternsTold | null | undefined>;
  /** The person still allows it here. */
  on(): boolean;
  /** And lets something new be kept here without their word: without that memories are put on cards, and none is made of them. */
  keeps(): boolean;
}

export function createMemoryPatterns(ports: {
  ledger: MemoryLedgerPort; backend: MemoryBackendPort; operations: MemoryOperations; cards: MemoryCardsApi; basis: PatternBasisApi;
  recordChange: Parameters<typeof recordOf>[0]["recordChange"] & ((caller: MemoryCaller, input: { kind: "filed"; spaces: string[]; character_id: string | null; memory_id: null; text: ""; by: "maintenance"; rule: string; policy: { policy: string; version: number };
    reason: null; undo: MemoryUndoPlan; filed: NonNullable<MemoryChange["filed"]> }) => unknown);
  isForgotten(memoryId: string): boolean; beforeEffect?: MemoryServicePorts["beforeEffect"]; now(): Date; newId(): string;
}) {
  const { ledger, basis } = ports;
  /** Whether these may bring a pattern: several, each in the person's words and kept for more than one conversation, and not what one the person has or turned down rests on. */
  const enough = (actorId: string, on: readonly LocatedMemory[], itself?: string): boolean => {
    const ids = on.map(one => one.entry.memory_id);
    return new Set(ids).size >= PATTERN_RESTS_ON && on.every(one => !one.entry.meta.session_ref && (EXPLICIT_SOURCES.includes(one.meta.source) || inTheirWords(one).length > 0)) && !basis.known(actorId, ids, itself);
  };
  const metaOf = (run: PatternsRun, on: readonly LocatedMemory[], kind: MemoryFormalKind, check_first: boolean, was?: AgentMemoryMeta): AgentMemoryMeta => {
    const evidence: MemoryEvidence[] = on.flatMap(one => saidFor(one).slice(0, 1)).slice(0, 6);
    const scenes = [...new Set(on.flatMap(one => one.entry.meta.classification?.scenes ?? []))], extra = { ...was?.classification?.extra, [MEMORY_LAYER.id]: [PATTERN], ...(check_first ? { check: ["first"] } : {}) };
    return toEntryMeta({ kind, source: "auto", basis: "inferred", evidence, applies: {}, expires_at: null, approved_by: { by: "policy", policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION },
      plugin_id: on[0]!.meta.plugin_id, spaces: run.place.spaces, character_id: run.place.character_id }, { classification: { scenes: scenes.length === 1 ? scenes : ["common"], lifecycle: "long-term", extra } });
  };
  /** Written as the person's own maintenance: its words, what it rests on, its card and its line in the log together. */
  const keep = async (run: PatternsRun, told: PatternsTold["patterns"][number], on: readonly LocatedMemory[], card: string | undefined, was: LocatedMemory | undefined): Promise<void> => {
    const { caller } = run, actorId = caller.actor_id, backend = ports.backend.withCaller(caller), at = ports.now().toISOString(), text = told.text.trim(), operation_id = `pattern:${ports.newId()}`;
    const meta = metaOf(run, on, told.kind, told.check_first === true, was?.entry.meta);
    await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
    if (was) basis.expect(actorId, was.entry.memory_id, on.map(one => one.entry.memory_id));
    const entry: MemoryBackendEntry = was ? await backend.update({ memory_id: was.entry.memory_id, expected_version: was.entry.version, operation_id, ...optSignal(caller.signal), change: { text, meta } })
      : await backend.write({ text, origin: tryUiText("workbench.memory.pattern.origin") ?? "Summed up from several memories", tags: ["auto", told.kind], meta, operation_id, ...optSignal(caller.signal) });
    ledger.transaction(() => {
      basis.set(actorId, entry.memory_id, on.map(one => one.entry));
      ledger.addRevision(entry.memory_id, { version: entry.version, change: was ? "replaced" : "created", by: "maintenance", at });
      // Removed while the model was asked, it takes nothing any more: the pattern is on none then.
      if (card && ports.cards.has(actorId, card)) ports.cards.file(actorId, card, [entry.memory_id]);
      recordOf(ports)(caller, entry, was);
    });
  };

  /** Those the night may write anew of which something they rest on has other words by now, or lost some. */
  const reworded = async ({ caller, located }: Pick<PatternsRun, "caller" | "located">, patterns: readonly LocatedMemory[]): Promise<ReadonlySet<string>> => {
    const now = new Map(located.map(one => [one.entry.memory_id, one.entry])), then = new Map<string, Map<number, string>>(), found = new Set<string>();
    for (const { entry, meta } of patterns) {
      if (meta.source !== "auto" || isAlways(entry.meta)) continue;
      if (basis.outdated(caller.actor_id, entry.memory_id)) { found.add(entry.memory_id); continue; }
      for (const [memory_id, version] of Object.entries(basis.asOf(caller.actor_id, entry.memory_id))) {
        const one = now.get(memory_id);
        if (!one || one.version === version) continue;
        if (!then.has(memory_id)) then.set(memory_id, new Map((await ports.backend.withCaller(caller).history({ memory_id, ...optSignal(caller.signal) })).revisions.map(item => [item.version, item.text])));
        if (then.get(memory_id)!.get(version) !== one.text) { found.add(entry.memory_id); break; }
      }
    }
    return found;
  };

  /** One group: what is on one card, or what is on none, of one owner. Undefined: the model is asked no more tonight. False: it gave no answer that could be used. */
  const group = async (run: PatternsRun, located: readonly LocatedMemory[], patterns: readonly LocatedMemory[], report: PatternsReport): Promise<boolean | undefined> => {
    const { caller } = run, actorId = caller.actor_id, reader: MemoryCaller = { actor_id: actorId, project_id: caller.project_id, consumer: "assistant" }, onCards = ports.cards.of({ ...caller, person: true });
    const items = run.located.map(one => ({ cards: onCards(one.entry.memory_id) })), places = ports.cards.places(reader, items), categories = ports.cards.categories(reader, items);
    const changed = await reworded(run, patterns);
    const shown = shownTo(located, patterns, { cards: places, categories, cardOf: id => onCards(id)[0], basisOf: id => basis.of(actorId, id) ?? [], changed, worksOf: one => worksOf(one, ledger.sources(actorId, one.entry.memory_id)) });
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
    const anew = new Set<string>();
    // Once what they rest on is where it belongs. One that is on a card already, or that the person took off one, stays there.
    const cardsNow = ports.cards.of({ ...caller, person: true });
    for (const one of told.patterns) {
      if (!run.on() || !run.keeps()) break;
      const on = [...new Set(one.rests_on)].flatMap(id => shown.memory.get(id) ?? []), was = one.of === undefined ? undefined : shown.pattern.get(one.of), itself = was?.entry.memory_id;
      if (one.of !== undefined && !was || !one.text.trim() || looksLikeInstruction(one.text) || on.length !== new Set(one.rests_on).size || !on.every(there) || was && !there(was) || !enough(actorId, on, itself)) continue;
      // Asked for the language of the memories, a model now and then answers in that of its instructions.
      if (inOtherLetters(one.text, on.map(item => item.entry.text))) continue;
      // What the person changed, or has given every round, is theirs: nothing rewrites it.
      if (was && (was.meta.source !== "auto" || isAlways(was.entry.meta))) continue;
      if (was && was.entry.text === one.text.trim()) { basis.set(actorId, was.entry.memory_id, on.map(item => item.entry)); anew.add(was.entry.memory_id); continue; }
      const placeable = !itself || !cardsNow(itself).length && !placed.has(itself);
      await keep(run, one, on, placeable ? await cardFor(one.card) ?? cardsNow(on[0]!.entry.memory_id)[0] : undefined, was);
      if (itself) anew.add(itself);
      report.patterns += 1;
    }
    // The model had them before it and did not write them anew: they do not hold any more.
    if (run.on() && run.keeps()) for (const id of changed) if (!anew.has(id)) basis.outdate(actorId, id);
    for (const card_id of fresh) if (!went.has(card_id)) went.set(card_id, {});
    for (const [card_id, from] of went) {
      const memory_ids = Object.keys(from), before = Object.fromEntries(Object.entries(from).filter((entry): entry is [string, string] => !!entry[1])), isNew = fresh.has(card_id) ? { made: true as const } : {};
      ports.recordChange({ ...caller, operation_id: `filed:${ports.newId()}` }, { kind: "filed", spaces: run.place.spaces, character_id: run.place.character_id, memory_id: null, text: "", by: "maintenance", rule: memoryUpkeepRuleText(),
        policy: { policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION }, reason: null, filed: { card_id, count: memory_ids.length, ...isNew }, undo: { action: "unfile", card_id, memory_ids, from: before, ...isNew } });
    }
    // Switched off halfway, the rest is asked about again.
    return run.on();
  };

  return {
    /** One was merged into another. */
    merged: (actorId: string, was: string, now: string): void => basis.replaced(actorId, was, now, "merge"),
    /** Everything used in the very same places. `looked` remembers each group as it was left, so that one nothing changed in is not asked about. */
    summarize: async (run: PatternsRun, looked: { get(group: string): string | undefined; set(group: string, fingerprint: string): void }): Promise<PatternsReport> => {
      const report: PatternsReport = { patterns: 0, filed: 0, cards: 0 };
      const active = run.located.filter(one => one.meta.state === "active" && !ports.isForgotten(one.entry.memory_id)), groups = new Map<string, { card: string; all: LocatedMemory[] }>(), onCards = ports.cards.of({ ...run.caller, person: true });
      // What a plugin keeps for itself is looked at by itself, and a pattern on it is that plugin's too: none of it goes into what others read.
      for (const one of active) {
        const card = onCards(one.entry.memory_id)[0] ?? "", key = one.meta.plugin_id ? `${card}|${one.meta.plugin_id}` : card;
        groups.set(key, { card, all: [...groups.get(key)?.all ?? [], one] });
      }
      // Whether one that is closed to the model still says what it did is told without it: a pattern on it is out of use, unless it is written anew on the others.
      const resting = active.filter(one => isPattern(one.entry.meta) && !basis.outdated(run.caller.actor_id, one.entry.memory_id));
      if (run.closed.length && run.on() && run.keeps()) for (const id of await reworded({ caller: run.caller, located: run.closed }, resting)) basis.outdate(run.caller.actor_id, id);
      // Those never looked at come first, for when not all of them are reached.
      for (const [key, { card, all }] of [...groups].sort(([a], [b]) => Number(looked.get(a) !== undefined) - Number(looked.get(b) !== undefined))) {
        run.caller.signal?.throwIfAborted();
        if (!run.on()) break;
        for (const { entry } of all) if (isPattern(entry.meta)) basis.worded(run.caller.actor_id, entry.memory_id, inAiWords(entry.meta));
        const shown = run.given(), patterns = all.filter(one => isPattern(one.entry.meta)), rest = all.filter(one => !isPattern(one.entry.meta) && shown(one)).sort((a, b) => b.entry.updated_at_ms - a.entry.updated_at_ms).slice(0, MOST_SHOWN);
        // What was just put elsewhere is no change to what is left here.
        const print = (left: readonly LocatedMemory[]) => left.map(one => `${one.entry.memory_id}:${one.entry.version}`).sort().join("|");
        if (card ? rest.length < PATTERN_RESTS_ON : !rest.length) continue;
        const fingerprint = print(rest) + (run.keeps() ? "" : "|cards");
        if (looked.get(key) === fingerprint) continue;
        const answered = await group(run, rest, patterns, report);
        if (answered === undefined) break;
        // Without an answer it is asked again the next night.
        if (!answered) continue;
        const now = ports.cards.of({ ...run.caller, person: true });
        looked.set(key, print(rest.filter(one => (now(one.entry.memory_id)[0] ?? "") === card)) + (run.keeps() ? "" : "|cards"));
      }
      return report;
    },
  };
}
export type MemoryPatternsApi = ReturnType<typeof createMemoryPatterns>;

/** Something the night found by itself that rests on no memory. */
export interface NightlyGuess { text: string; kind: MemoryFormalKind; space: string; card_id: string | undefined; why: string; evidence: MemoryEvidence[]; /** The person said it themselves: only the sorting is the night's. */ said?: true }
type NightlyWrites = { ledger: MemoryLedgerPort; backend: MemoryBackendPort; cards: Pick<MemoryCardsApi, "has" | "file">; recordChange: Parameters<typeof recordOf>[0]["recordChange"]; beforeEffect?: MemoryServicePorts["beforeEffect"]; now(): Date; newId(): string };
/** Kept as the person's own maintenance, with its card and its line in the tidying record, by which it is taken back. Answers with the memory's id. */
export async function keepGuess(ports: NightlyWrites, caller: MemoryCaller, { text, kind, space, card_id, why, evidence, said }: NightlyGuess): Promise<string> {
  const operation_id = `guess:${ports.newId()}`, at = ports.now().toISOString(), meta = toEntryMeta({ kind, source: "auto", basis: said ? "explicit" : "inferred", evidence, applies: {}, expires_at: null,
    approved_by: { by: "policy", policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION }, plugin_id: null, spaces: [space], character_id: null }, { classification: { scenes: ["common"], lifecycle: "long-term" } });
  await ports.beforeEffect?.(); caller.signal?.throwIfAborted();
  const entry = await ports.backend.withCaller(caller).write({ text, origin: why, tags: ["auto", kind], meta, operation_id, ...optSignal(caller.signal) });
  ports.ledger.transaction(() => {
    ports.ledger.addRevision(entry.memory_id, { version: entry.version, change: "created", by: "maintenance", at });
    if (card_id && ports.cards.has(caller.actor_id, card_id)) ports.cards.file(caller.actor_id, card_id, [entry.memory_id]);
    recordOf(ports)(caller, entry, undefined, why);
  });
  return entry.memory_id;
}

/** Its line in the tidying record: undone, a new one is forgotten and a rewritten one goes back. */
function recordOf(ports: { recordChange(caller: MemoryCaller, input: { kind: "auto_kept" | "auto_replaced"; spaces: string[]; character_id: string | null; memory_id: string; text: string; by: "maintenance"; rule: string;
  policy: { policy: string; version: number }; reason: string; undo: { action: "remove" } | { action: "restore"; version: number }; applied_version: number; memory_kind: MemoryFormalKind; pattern?: true }): unknown }) {
  /** `why`: of what rests on no memory. */
  return (caller: MemoryCaller, entry: MemoryBackendEntry, was: LocatedMemory | undefined, why?: string): void => {
    const facts = fromEntryMeta(entry)!;
    ports.recordChange(caller, { kind: was ? "auto_replaced" : "auto_kept", spaces: facts.spaces, character_id: facts.character_id, memory_id: entry.memory_id, text: entry.text, by: "maintenance", rule: memoryUpkeepRuleText(),
      policy: { policy: MEMORY_UPKEEP_POLICY, version: MEMORY_UPKEEP_VERSION }, reason: why ?? tryUiText("workbench.memory.pattern.reason") ?? "Summed up from several of your memories", undo: was ? { action: "restore", version: was.entry.version } : { action: "remove" },
      applied_version: entry.version, memory_kind: facts.kind, ...(why === undefined ? { pattern: true as const } : {}) });
  };
}

import { createHash } from "node:crypto";
import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_EVERYWHERE, type MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { lastKnownOf } from "./facts.js";
import { isPattern } from "./policy.js";
import type { MemoryBackendEntry } from "./support.js";

/*
 * What a pattern rests on (specs/memory-redesign/step-116-4.md §7.3 and §7.4). While it is in the AI's words it tells what those memories tell, so it
 * goes where they go: forgotten with any of them, and read only where and while all of them are. The second is asked at every read, never written
 * down, so whatever put one of them away, and whatever brings it back, holds for the pattern at once.
 */

export interface PatternBasisApi {
  /** The memories a pattern rests on; undefined where none are on record. */
  of(actorId: string, patternId: string): readonly string[] | undefined;
  /** Written, or written anew: its earlier versions, which the person can go back to, still tell what they rested on. */
  set(actorId: string, patternId: string, on: readonly Said[]): void;
  /** The patterns of which some version rests on one of these. */
  restingOn(actorId: string, memoryIds: readonly string[]): string[];
  /** What a pattern in the AI's words needs to be in use beside itself: all it rests on but what the person has it in use without. */
  standsOn(actorId: string, patternId: string): readonly string[] | undefined;
  /** By its id alone: what it rests on, `false` while not all of that is in use where it is, undefined for what rests on nothing: any other memory, and one the person reworded. */
  rests(actorId: string): (memoryId: string) => readonly string[] | false | undefined;
  /** Whether a memory may be used as far as that goes. A pattern in the AI's words of which nobody knows what it rests on may not. */
  stands(actorId: string): (entry: Pick<MemoryBackendEntry, "memory_id" | "meta">) => boolean;
  /** The person has it in use as it is, without what is out of use now. */
  keepOn(actorId: string, patternId: string): void;
  /** Forgotten with what it rests on and taken back: part of that is erased by now, and the person has it back all the same. */
  takenBack(actorId: string, patternId: string): void;
  /** Whose words it is in by now: the person's stand by themselves. */
  worded(actorId: string, patternId: string, byAi: boolean): void;
  /** One of those it rests on says something else than when it was summed up. */
  changed(actorId: string, patternId: string, now: readonly Said[]): boolean;
  /** It does not hold for what they say by now, and is out of use until it is written anew or the person has it back. */
  outdate(actorId: string, patternId: string): void;
  /** Whether what these would bring is there already, or was turned down: all but one of them stand behind another pattern that may be used. */
  known(actorId: string, memoryIds: readonly string[], itself: string | undefined): boolean;
  /**
   * One memory goes by another id from here on: merged into it, or copied without a part that was erased, which a pattern in the AI's words may still
   * tell. Forgetting the old one still takes the pattern along.
   */
  replaced(actorId: string, was: string, now: string, by: "merge" | "erase"): void;
}
interface Said { readonly memory_id: string; readonly text: string }
/**
 * `said`: what each said when it was summed up, as a fingerprint. `earlier`: what it rested on besides, in an earlier version or before a merge.
 * `despite`: what the person has it in use without. `theirs`: they reworded it.
 */
interface Basis { memory_ids: string[]; said?: Record<string, string>; earlier?: string[]; despite?: string[]; theirs?: true; outdated?: true }

const BASIS = "pattern-basis";
const print = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Kept beside the switches, one row for each pattern, and no words. A row stays when the pattern is forgotten, so that the same memories do not bring it back. */
export function createPatternBasis(ledger: Pick<MemoryLedgerPort, "prefsNote" | "prefsNotes" | "savePrefsNote" | "dropPrefsNote" | "changesOf">, now: () => Date = () => new Date()): PatternBasisApi {
  const row = (actorId: string, id: string) => ledger.prefsNote(actorId, BASIS, id) as Basis | null;
  const rows = (actorId: string) => ledger.prefsNotes(actorId, BASIS).map(({ name, body }) => ({ ...body as Basis, id: name }));
  const save = (actorId: string, id: string, { memory_ids, said, earlier, despite, theirs, outdated }: Basis) => ledger.savePrefsNote(actorId, BASIS, id, { memory_ids, ...(said ? { said } : {}), ...(earlier?.length ? { earlier } : {}),
    ...(despite?.length ? { despite } : {}), ...(theirs ? { theirs } : {}), ...(outdated ? { outdated } : {}) } satisfies Basis);
  const inUse = (actorId: string) => {
    const seen = new Map<string, ReturnType<typeof lastKnownOf>>(), at = now();
    const known = (id: string) => { const one = seen.get(id) ?? lastKnownOf(ledger, actorId, id, at); seen.set(id, one); return one; };
    /** Everywhere the pattern is, for whomever it is there. */
    return (id: string, pattern: string) => {
      const one = known(id), there = known(pattern);
      return one.in_use && (one.character_id === null || one.character_id === there.character_id) && (one.spaces.includes(MEMORY_EVERYWHERE) || there.spaces.every(space => one.spaces.includes(space)));
    };
  };
  const keepOn = (actorId: string, id: string): void => {
    const one = row(actorId, id) ?? { memory_ids: [] }, used = inUse(actorId);
    save(actorId, id, { ...one, outdated: undefined, despite: one.outdated ? one.memory_ids : one.memory_ids.filter(on => !used(on, id)) });
  };
  const rests: PatternBasisApi["rests"] = actorId => {
    let all: ReadonlyMap<string, Basis> | undefined;
    const used = inUse(actorId);
    return id => {
      const one = (all ??= new Map(rows(actorId).map(item => [item.id, item]))).get(id);
      if (!one || one.theirs) return undefined;
      return !one.outdated && one.memory_ids.every(on => one.despite?.includes(on) || used(on, id)) ? one.memory_ids : false;
    };
  };
  return {
    of: (actorId, id) => row(actorId, id)?.memory_ids,
    set: (actorId, id, on) => {
      const before = row(actorId, id), memory_ids = [...new Set(on.map(one => one.memory_id))];
      save(actorId, id, { memory_ids, said: Object.fromEntries(on.map(one => [one.memory_id, print(one.text)])), earlier: [...new Set([...before?.memory_ids ?? [], ...before?.earlier ?? []])].filter(one => !memory_ids.includes(one)) });
    },
    restingOn: (actorId, ids) => rows(actorId).filter(one => [...one.memory_ids, ...one.earlier ?? []].some(id => ids.includes(id))).map(one => one.id),
    rests,
    stands: actorId => { const on = rests(actorId); return ({ memory_id, meta }) => { if (!isPattern(meta) || !inAiWords(meta)) return true; const those = on(memory_id); return !!those; }; },
    standsOn: (actorId, id) => { const one = row(actorId, id); return one && !one.theirs ? one.memory_ids.filter(on => !one.despite?.includes(on)) : undefined; },
    keepOn,
    takenBack: (actorId, id) => { if (row(actorId, id)?.outdated) keepOn(actorId, id); },
    worded: (actorId, id, byAi) => { const one = row(actorId, id); if (one && !!one.theirs === byAi) save(actorId, id, { ...one, theirs: byAi ? undefined : true }); },
    changed: (actorId, id, texts) => { const one = row(actorId, id); return !!one && texts.some(({ memory_id, text }) => one.said?.[memory_id] !== undefined && !one.despite?.includes(memory_id) && one.said[memory_id] !== print(text)); },
    outdate: (actorId, id) => { const one = row(actorId, id); if (one) save(actorId, id, { ...one, outdated: true }); },
    known: (actorId, ids, itself) => { const stand = rests(actorId); return rows(actorId).some(one => one.id !== itself && stand(one.id) !== false && ids.filter(id => !one.memory_ids.includes(id)).length < 2); },
    replaced: (actorId, was, next, by) => {
      const swap = (ids: readonly string[]) => [...new Set(ids.map(id => id === was ? next : id))];
      for (const { id, ...one } of rows(actorId)) {
        const rested = one.memory_ids.includes(was);
        if (id !== was && !rested && !one.earlier?.includes(was)) continue;
        if (id === was) ledger.dropPrefsNote(actorId, BASIS, id);
        const { [was]: _gone, ...said } = one.said ?? {};
        save(actorId, id === was ? next : id, { ...one, memory_ids: swap(one.memory_ids), said, earlier: [...new Set([...one.earlier ?? [], ...(id === was ? [] : [was, ...(rested ? [] : [next])])])], ...(one.despite ? { despite: swap(one.despite) } : {}), ...(by === "erase" && rested && id !== was ? { outdated: true as const } : {}) });
      }
    },
  };
}

/**
 * The patterns that tell what these say, by their entries. In the AI's words they go with them (`patterns`): what is left may be summed up again, from
 * its own words. One the person reworded stays as they have it (`edited`) and only loses what it quotes and its earlier versions.
 */
export function patternsOn(basis: Pick<PatternBasisApi, "restingOn">, actorId: string, ids: readonly string[], entries: readonly Pick<MemoryBackendEntry, "memory_id" | "meta">[]): { patterns: string[]; edited: string[] } {
  const found = { patterns: [] as string[], edited: [] as string[] }, resting = basis.restingOn(actorId, ids);
  if (resting.length) for (const { memory_id, meta } of entries) if (isPattern(meta) && resting.includes(memory_id) && !ids.includes(memory_id)) (inAiWords(meta) ? found.patterns : found.edited).push(memory_id);
  return found;
}
/** Accepted it is still the AI's words; reworded it is the person's (`source: manual`). */
export const inAiWords = (meta: AgentMemoryMeta): boolean => meta.source === "auto" || meta.source === "accepted";

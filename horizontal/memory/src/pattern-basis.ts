import type { AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { lastKnownOf } from "./facts.js";
import { isPattern } from "./policy.js";
import { covers } from "./spaces.js";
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
  set(actorId: string, patternId: string, on: readonly Version[]): void;
  /** About to be written anew from these: stopped before `set`, it goes along with any of them all the same. */
  expect(actorId: string, patternId: string, memoryIds: readonly string[]): void;
  /** Words it had before are in force again, and with them all that those may have rested on. */
  restored(actorId: string, patternId: string): void;
  /** The patterns of which some version rests on one of these. */
  restingOn(actorId: string, memoryIds: readonly string[]): string[];
  /** By its id alone: what it rests on, `false` while not all of that is in use where it is, undefined for what rests on nothing: any other memory, and one the person reworded. */
  rests(actorId: string): (memoryId: string) => PatternRests | false | undefined;
  /** What a pattern in the AI's words needs in use, whether or not it is. */
  needs(actorId: string, patternId: string): readonly string[];
  /** Whether a memory may be used as far as that goes, by whose words its entry says it is in. A pattern in the AI's words of which nobody knows what it rests on may not. */
  stands(actorId: string): (entry: Pick<MemoryBackendEntry, "memory_id" | "meta">) => boolean;
  /** The person's word on it: in use as it is (`use`), or used where they say, also where what it rests on is not (`places`). It holds for as long as nothing more happens to what it goes without. */
  accept(actorId: string, patternId: string, what: "use" | "places"): void;
  /** Whose words it is in by now: the person's stand by themselves. */
  worded(actorId: string, patternId: string, byAi: boolean): void;
  /** The version each of those it rests on had when it was summed up. */
  asOf(actorId: string, patternId: string): Readonly<Record<string, number>>;
  /** It does not hold for what they say by now, and is out of use until it is written anew or the person has it back. */
  outdate(actorId: string, patternId: string): void;
  outdated(actorId: string, patternId: string): boolean;
  /** This one itself was turned down, by the person or by an AI they asked to forget it, or that was taken back: gone along with what it rests on it is not. */
  declined(actorId: string, patternId: string, yes: boolean): void;
  /** Whether what these would bring is there already: another pattern in use rests on all of them. One the person turned down or switched off comes back only with two new ones. */
  known(actorId: string, memoryIds: readonly string[], itself: string | undefined): boolean;
  /**
   * One memory goes by another id from here on: merged into it, or copied without a part that was erased, which a pattern in the AI's words may still
   * tell unless it is on its way out with it. Forgetting the old one still takes the pattern along.
   */
  replaced(actorId: string, was: string, now: string, by: "merge" | "erase"): void;
}
/** `excused`: what the person has it in use without. */
export interface PatternRests { readonly needs: readonly string[]; readonly excused: readonly string[] }
interface Version { readonly memory_id: string; readonly version: number }
/**
 * `earlier`: what it rested on besides, in an earlier version. `was`: ids that went by others since, by a merge or an erase: only to know what goes along. `despite`: what the person has it in use without, each as it stood when they
 * said so. `theirs`: they reworded it. `declined`: they had it forgotten or put away.
 */
interface Basis { memory_ids: string[]; as_of?: Record<string, number>; earlier?: string[]; was?: string[]; despite?: Record<string, string>; theirs?: true; outdated?: true; declined?: true }

const BASIS = "pattern-basis";
type Known = ReturnType<typeof lastKnownOf>;
/** How a memory stands: told apart from any other time it was put away, brought back or moved. */
const standing = ({ there, switched, placed, character_id }: Known): string => [there ? "there" : "gone", switched?.change_id ?? "", placed ?? "", character_id ?? ""].join("|");
const union = (...all: readonly (readonly string[] | undefined)[]): string[] => [...new Set(all.flatMap(one => one ?? []))];

/** Kept beside the switches, one row for each pattern: ids and versions, no words. A row stays when the pattern is forgotten, so that the same memories do not bring it back. */
export function createPatternBasis(ledger: Pick<MemoryLedgerPort, "prefsNote" | "prefsNotes" | "savePrefsNote" | "dropPrefsNote" | "changesOf" | "revisions" | "forgetting">, now: () => Date = () => new Date()): PatternBasisApi {
  const row = (actorId: string, id: string) => ledger.prefsNote(actorId, BASIS, id) as Basis | null;
  const rows = (actorId: string) => ledger.prefsNotes(actorId, BASIS).map(({ name, body }) => ({ ...body as Basis, id: name }));
  const save = (actorId: string, id: string, { memory_ids, as_of, earlier, was, despite, theirs, outdated, declined }: Basis) => ledger.savePrefsNote(actorId, BASIS, id, { memory_ids, ...(as_of && Object.keys(as_of).length ? { as_of } : {}),
    ...(earlier?.some(one => !memory_ids.includes(one)) ? { earlier: earlier.filter(one => !memory_ids.includes(one)) } : {}), ...(was?.length ? { was } : {}), ...(despite && Object.keys(despite).length ? { despite } : {}), ...(theirs ? { theirs } : {}), ...(outdated ? { outdated } : {}), ...(declined ? { declined } : {}) } satisfies Basis);
  /** By the log, each memory looked up once. */
  const looking = (actorId: string) => {
    const seen = new Map<string, Known>(), at = now();
    const known = (id: string) => { const one = seen.get(id) ?? lastKnownOf(ledger, actorId, id, at); seen.set(id, one); return one; };
    return { known,
      /** Everywhere the pattern is, for whomever it is there. */
      covers: (id: string, pattern: string) => { const one = known(id), there = known(pattern); return (one.character_id === null || one.character_id === there.character_id) && covers(one.spaces, there.spaces); },
      split: ({ memory_ids, despite }: Basis): PatternRests => { const excused = memory_ids.filter(on => despite?.[on] !== undefined && despite[on] === standing(known(on))); return { excused, needs: memory_ids.filter(on => !excused.includes(on)) }; } };
  };
  const reading = (actorId: string) => {
    let all: ReadonlyMap<string, Basis> | undefined;
    const { known, covers, split } = looking(actorId);
    return (id: string): (PatternRests & { theirs: boolean; stands: boolean }) | undefined => {
      const one = (all ??= new Map(rows(actorId).map(item => [item.id, item]))).get(id);
      if (!one) return undefined;
      const on = split(one);
      return { ...on, theirs: !!one.theirs, stands: !one.outdated && on.needs.every(need => known(need).in_use && covers(need, id)) };
    };
  };
  const rests: PatternBasisApi["rests"] = actorId => { const read = reading(actorId); return id => { const one = read(id); return !one || one.theirs ? undefined : one.stands && one; }; };
  return {
    of: (actorId, id) => row(actorId, id)?.memory_ids,
    set: (actorId, id, on) => { const before = row(actorId, id); save(actorId, id, { memory_ids: union(on.map(one => one.memory_id)), as_of: Object.fromEntries(on.map(one => [one.memory_id, one.version])), earlier: union(before?.memory_ids, before?.earlier), was: before?.was }); },
    expect: (actorId, id, ids) => { const one = row(actorId, id); if (one) save(actorId, id, { ...one, earlier: union(one.earlier, ids) }); },
    restored: (actorId, id) => { const one = row(actorId, id); if (one?.earlier) save(actorId, id, { ...one, memory_ids: union(one.memory_ids, one.earlier), earlier: undefined }); },
    restingOn: (actorId, ids) => rows(actorId).filter(one => union(one.memory_ids, one.earlier, one.was).some(id => ids.includes(id))).map(one => one.id),
    rests,
    needs: (actorId, id) => { const one = row(actorId, id); return one && !one.theirs ? looking(actorId).split(one).needs : []; },
    stands: actorId => { const read = reading(actorId); return ({ memory_id, meta }) => !isPattern(meta) || !inAiWords(meta) || read(memory_id)?.stands === true; },
    accept: (actorId, id, what) => {
      const one = row(actorId, id) ?? { memory_ids: [] }, { known, covers, split } = looking(actorId), excused = split(one).excused;
      const without = one.memory_ids.filter(on => excused.includes(on) || (what === "use" ? !known(on).in_use || !covers(on, id) : known(on).in_use && !covers(on, id)));
      // Had back though they say something else by now, it holds for that until they change again.
      const again = what === "use" && one.outdated ? { outdated: undefined, as_of: Object.fromEntries(one.memory_ids.map(on => [on, Math.max(0, ...ledger.revisions(on).map(item => item.version))])) } : {};
      save(actorId, id, { ...one, ...again, despite: Object.fromEntries(without.map(on => [on, standing(known(on))])) });
    },
    worded: (actorId, id, byAi) => { const one = row(actorId, id); if (one && !!one.theirs === byAi) save(actorId, id, { ...one, theirs: byAi ? undefined : true }); },
    asOf: (actorId, id) => row(actorId, id)?.as_of ?? {},
    outdate: (actorId, id) => { const one = row(actorId, id); if (one) save(actorId, id, { ...one, outdated: true }); },
    outdated: (actorId, id) => !!row(actorId, id)?.outdated,
    declined: (actorId, id, yes) => { const one = row(actorId, id); if (one && !!one.declined !== yes) save(actorId, id, { ...one, declined: yes ? true : undefined }); },
    known: (actorId, ids, itself) => {
      const stand = rests(actorId), { known } = looking(actorId);
      return rows(actorId).some(one => {
        const switched = known(one.id).switched, no = one.declined || switched?.kind === "disabled" && switched.by === "person";
        return one.id !== itself && (no || known(one.id).in_use && stand(one.id) !== false) && ids.filter(id => !one.memory_ids.includes(id)).length < (no ? 2 : 1);
      });
    },
    replaced: (actorId, was, next, by) => {
      const swap = (ids: readonly string[]) => union(ids.map(id => id === was ? next : id)), { leaving } = ledger.forgetting.read();
      for (const { id, ...one } of rows(actorId)) {
        if (id === was) { ledger.dropPrefsNote(actorId, BASIS, id); save(actorId, next, one); continue; }
        const rested = one.memory_ids.includes(was);
        if (!rested && !one.earlier?.includes(was) && !one.was?.includes(was)) continue;
        const { [was]: _version, ...as_of } = one.as_of ?? {}, { [was]: _word, ...despite } = one.despite ?? {};
        save(actorId, id, { ...one, memory_ids: swap(one.memory_ids), as_of, despite, earlier: swap(one.earlier ?? []), was: union(one.was, [was]), ...(by === "erase" && rested && !leaving.includes(id) ? { outdated: true as const } : {}) });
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

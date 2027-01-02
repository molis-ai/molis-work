import type { MemoryLedgerPort, MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCardsApi } from "./cards.js";
import { memoryNamesSince } from "./facts.js";
import { handledKey, handledThing, type HabitLearning, type HabitRun, type HabitTold } from "./habits.js";

/*
 * What the person makes of the names an AI gives (从改名里学, decision 103, specs/memory-redesign/step-116-4.md §7.2), as a habit of theirs (`habits.ts`). By day
 * only what a thing is called after they changed it is noted, beside the name it was given. One kind of name in one project is looked at together.
 */

export type NamedThing = Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">;
const EXAMPLES = 3;
/** `used`: it stood behind a habit already, whatever the person made of that. */
interface Renamed { was: string; now: string; used?: true }
/** Beside the switches, one row for each thing. `CARDS`: the card the names of one kind go by. */
const RENAMED = "renamed", CARDS = "naming-card";
const groupKey = ({ project_id, by, kind }: Pick<NamedThing, "project_id" | "by" | "kind">) => JSON.stringify([project_id, by, kind]);

export interface RenamesAsked { renames: { id: string; was: string; now: string }[]; kept: string[] }
export type RenamesTold = HabitTold;
export interface RenamesRun extends HabitRun {
  /** What a conversation of the Assistant's is called, once the person has renamed it. */
  workName(id: string): string | undefined;
  /** Null: it gave nothing usable. Undefined: it is asked no more tonight. */
  ask(asked: RenamesAsked, projectId: string | null): Promise<RenamesTold | null | undefined>;
}
export function createMemoryRenames(ports: {
  ledger: MemoryLedgerPort; cards: MemoryCardsApi; habits: HabitLearning; now(): Date;
  /** When the person last had everything in this space forgotten, in milliseconds; 0: never. */
  clearedAt(actorId: string, space: string): number;
}) {
  const { ledger } = ports, given = (actorId: string, thing: NamedThing) => ledger.nameOf(actorId, thing, memoryNamesSince(ports.now()))?.name;
  const forget = (actorId: string, thing: NamedThing) => ledger.dropPrefsNote(actorId, RENAMED, handledKey(thing));
  /** The person calls it this now. */
  const renamed = (actorId: string, thing: NamedThing, now: string): void => {
    const was = given(actorId, thing), key = handledKey(thing);
    if (was === undefined || !now.trim() || now.trim() === was) return forget(actorId, thing);
    const before = ledger.prefsNote(actorId, RENAMED, key) as Renamed | null;
    ledger.savePrefsNote(actorId, RENAMED, key, { was, now: now.trim(), ...(before?.used ? { used: true as const } : {}) } satisfies Renamed);
  };
  return {
    given,
    /** An AI named it, anew or for the first time, by these cards. */
    named: (actorId: string, thing: NamedThing, cards: readonly string[]): void => { forget(actorId, thing); if (cards[0]) ledger.savePrefsNote(actorId, CARDS, groupKey(thing), { card_id: cards[0] }); },
    renamed, forget,
    /** Still the name it was given, or the one the person gave it since. */
    goesBy: (actorId: string, thing: NamedThing, title: string): boolean => {
      const was = given(actorId, thing);
      return was !== undefined && (title === was || title === (ledger.prefsNote(actorId, RENAMED, handledKey(thing)) as Renamed | null)?.now);
    },
    learn: async ({ workName, ask, attempt, ...run }: RenamesRun): Promise<void> => {
      const { actor_id } = run.caller, groups = new Map<string, { project_id: string | null; all: { key: string; one: Renamed }[] }>();
      for (const one of ledger.namesOf(actor_id, null, memoryNamesSince(ports.now()))) { const now = workName(one.id); if (now !== undefined) renamed(actor_id, one, now); }
      for (const { name, body } of ledger.prefsNotes(actor_id, RENAMED)) {
        const thing = handledThing(name), one = body as Renamed;
        // The name it was given is told of no more by now, or is from before everything here was forgotten.
        const cleared = ports.clearedAt(actor_id, thing.project_id!), since = [memoryNamesSince(ports.now()), ...cleared ? [new Date(cleared + 1).toISOString()] : []].sort().at(-1)!;
        if (ledger.nameOf(actor_id, thing, since) === undefined) forget(actor_id, thing);
        else if (!one.used) { const group = groupKey(thing); groups.set(group, { project_id: thing.project_id, all: [...groups.get(group)?.all ?? [], { key: name, one }] }); }
      }
      let more = true;
      for (const [group, { project_id, all }] of groups) if (more) await attempt(async () => { more = await ports.habits.learnFrom(run, {
        task: JSON.stringify({ spaces: [project_id], renames: group }), project_id, all, mark: ({ key, one }) => `${key}:${one.now}`,
        ask: (shown, kept, projectId) => ask({ renames: shown.map(({ id, one: { one } }) => ({ id, was: one.was, now: one.now })), kept }, projectId),
        guess: (behind, there) => {
          const card = (ledger.prefsNote(actor_id, CARDS, group) as { card_id: string } | null)?.card_id, examples = behind.slice(0, EXAMPLES).map(({ one }) => tryUiText("workbench.memory.rename.example", { was: one.was, now: one.now }) ?? `“${one.was}” → “${one.now}”`);
          return { card_id: ports.cards.chosen(there, card)?.card_id,
            why: tryUiText("workbench.memory.rename.why", { count: behind.length, examples: listArg(examples) }) ?? `You changed ${behind.length} names an AI gave this way: ${examples.join("; ")}`,
            evidence: behind.slice(0, 6).map(({ one }) => ({ kind: "signal" as const, text: `${one.was} → ${one.now}`, at: run.at })) };
        },
        used: ({ key, one }) => ledger.savePrefsNote(actor_id, RENAMED, key, { ...one, used: true } satisfies Renamed),
      }); });
    },
  };
}
export type MemoryRenamesApi = ReturnType<typeof createMemoryRenames>;

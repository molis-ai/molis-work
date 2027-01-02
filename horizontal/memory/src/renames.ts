import type { MemoryLedgerPort, MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCardsApi } from "./cards.js";
import { memoryNamesSince } from "./facts.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import { spaceOf } from "./spaces.js";
import type { NightlyGuess } from "./patterns.js";
import type { MemoryBackendEntry, MemoryCaller } from "./support.js";
import { readTask, saveTask } from "./tasks.js";
import { looksLikeInstruction, sameText } from "./text.js";

/*
 * What the person makes of the names an AI gives (从改名里学, decision 103, specs/memory-redesign/step-116-4.md §7.2). By day only what a thing is called
 * after they changed it is noted, beside the name it was given. At night, once several things of one kind and one project were renamed, the model is
 * asked whether they were changed the same way. That is kept as the AI's guess, and the person is told of it (decision 149).
 */

export type NamedThing = Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">;
/** Several things, each once, however often it was changed. */
export const RENAMES_SHOWN = 2;
const SHOWN_KEPT = 50, EXAMPLES = 3;
/** `used`: it stood behind a habit already, whatever the person made of that. */
interface Renamed { was: string; now: string; used?: true }
type Group = { thing: Pick<NamedThing, "project_id" | "by" | "kind">; key: string; one: Renamed }[];
/** Beside the switches, one row for each thing. `CARDS`: the card the names of one kind go by. */
export const RENAMED = "renamed", CARDS = "naming-card";
const thingKey = ({ project_id, by, kind, id }: NamedThing) => JSON.stringify([project_id, by, kind, id]);
const groupKey = ({ project_id, by, kind }: Pick<NamedThing, "project_id" | "by" | "kind">) => JSON.stringify([project_id, by, kind]);

export interface RenamesAsked { renames: { id: string; was: string; now: string }[]; kept: string[] }
export interface RenamesTold { habit?: { text: string; shown_by: string[] } }
export interface RenamesRun {
  caller: MemoryCaller; at: string;
  /** What a conversation of the Assistant's is called, once the person has renamed it. */
  workName(id: string): string | undefined;
  /** Null: it gave nothing usable. Undefined: it is asked no more tonight. */
  ask(asked: RenamesAsked, projectId: string | null): Promise<RenamesTold | null | undefined>;
  /** Whether the project is still there. */
  alive(spaces: readonly string[]): Promise<boolean>;
  /** One kind of name that cannot be learned from does not keep the others from it. */
  attempt(work: () => Promise<void>): Promise<void>;
}
export function createMemoryRenames(ports: {
  ledger: MemoryLedgerPort; preferences: MemoryPreferencesApi; scopes: Pick<MemoryScopeCommandsApi, "located">; cards: MemoryCardsApi;
  /** Kept at once, as the AI's guess. */
  keep(caller: MemoryCaller, habit: NightlyGuess): Promise<unknown>; now(): Date;
  /** A pattern that is out of use with what it rests on is told of to no model. */
  stands(actorId: string): (entry: MemoryBackendEntry) => boolean;
  /** When the person last had everything in this space forgotten, in milliseconds; 0: never. */
  clearedAt(actorId: string, space: string): number;
  /** Whether the model that is asked may be shown this one. */
  givenAtNight(actorId: string): (one: Located) => boolean;
}) {
  const { ledger } = ports, given = (actorId: string, thing: NamedThing) => ledger.nameOf(actorId, thing, memoryNamesSince(ports.now()))?.name;
  const forget = (actorId: string, thing: NamedThing) => ledger.dropPrefsNote(actorId, RENAMED, thingKey(thing));
  /** The person calls it this now. */
  const renamed = (actorId: string, thing: NamedThing, now: string): void => {
    const was = given(actorId, thing), key = thingKey(thing);
    if (was === undefined || !now.trim() || now.trim() === was) return forget(actorId, thing);
    const before = ledger.prefsNote(actorId, RENAMED, key) as Renamed | null;
    ledger.savePrefsNote(actorId, RENAMED, key, { was, now: now.trim(), ...(before?.used ? { used: true as const } : {}) } satisfies Renamed);
  };
  /** One kind of name in one project. False: the model is asked no more tonight. */
  const learnFrom = async ({ caller, at, ask, alive }: Omit<RenamesRun, "workName" | "attempt">, group: string, all: Group): Promise<boolean> => {
    caller.signal?.throwIfAborted();
    const { actor_id } = caller, { thing } = all[0]!, project_id = thing.project_id === PERSONAL_SPACE_PROJECT_ID ? null : thing.project_id, there: MemoryCaller = { ...caller, project_id, work: null }, space = spaceOf(there);
    const on = () => ports.preferences.tidiesIn(actor_id, [space]) && [ports.preferences.prefsIn(actor_id, space)].every(prefs => prefs.learn_from_ui && prefs.auto) && ports.preferences.formAllowed(actor_id, space);
    const id = JSON.stringify({ spaces: [space], renames: group }), fingerprint = all.map(({ key, one }) => `${key}:${one.now}`).sort().join("|");
    if (all.length < RENAMES_SHOWN || !on() || readTask(ledger, "tidy", actor_id, id)?.fingerprint === fingerprint || !await alive([space])) return true;
    const all_there = await ports.scopes.located(there), stands = ports.stands(actor_id), given = ports.givenAtNight(actor_id), kept = all_there.filter(one => one.meta.state === "active" && stands(one.entry) && given(one) && (one.meta.kind === "preference" || one.meta.kind === "convention") && one.meta.spaces.some(place => place === space || place === "*"))
      .sort((a, b) => b.entry.updated_at_ms - a.entry.updated_at_ms).slice(0, SHOWN_KEPT).map(one => one.entry.text);
    const cleared = ports.clearedAt(actor_id, space), shown = new Map(all.map((one, index) => [`r${index}`, one])), told = await ask({ renames: [...shown].map(([short, { one }]) => ({ id: short, was: one.was, now: one.now })), kept }, project_id);
    if (told === undefined) return false;
    caller.signal?.throwIfAborted();
    // Without an answer it is asked again the next night.
    if (!told || !on() || ports.clearedAt(actor_id, space) !== cleared) return true;
    const text = told.habit?.text.trim() ?? "", behind = [...new Set(told.habit?.shown_by)].flatMap(short => shown.get(short) ?? []);
    if (text && behind.length >= RENAMES_SHOWN && behind.length === new Set(told.habit!.shown_by).size && !looksLikeInstruction(text)) {
      const card = (ledger.prefsNote(actor_id, CARDS, group) as { card_id: string } | null)?.card_id, examples = behind.slice(0, EXAMPLES).map(({ one }) => tryUiText("workbench.memory.rename.example", { was: one.was, now: one.now }) ?? `“${one.was}” → “${one.now}”`);
      if (!kept.some(one => sameText(one, text))) await ports.keep(there, { text, kind: "preference", space, card_id: ports.cards.chosen(there, card)?.card_id,
        why: tryUiText("workbench.memory.rename.why", { count: behind.length, examples: listArg(examples) }) ?? `You changed ${behind.length} names an AI gave this way: ${examples.join("; ")}`,
        evidence: behind.slice(0, 6).map(({ one }) => ({ kind: "signal" as const, text: `${one.was} → ${one.now}`, at })) });
      for (const { key, one } of behind) ledger.savePrefsNote(actor_id, RENAMED, key, { ...one, used: true } satisfies Renamed);
    }
    saveTask(ledger, "tidy", actor_id, id, { fingerprint }, at);
    return true;
  };
  return {
    given,
    /** An AI named it, anew or for the first time, by these cards. */
    named: (actorId: string, thing: NamedThing, cards: readonly string[]): void => { forget(actorId, thing); if (cards[0]) ledger.savePrefsNote(actorId, CARDS, groupKey(thing), { card_id: cards[0] }); },
    renamed, forget,
    /** Still the name it was given, or the one the person gave it since. */
    goesBy: (actorId: string, thing: NamedThing, title: string): boolean => {
      const was = given(actorId, thing);
      return was !== undefined && (title === was || title === (ledger.prefsNote(actorId, RENAMED, thingKey(thing)) as Renamed | null)?.now);
    },
    learn: async ({ caller, at, workName, ask, alive, attempt }: RenamesRun): Promise<void> => {
      const { actor_id } = caller, groups = new Map<string, Group>();
      for (const one of ledger.namesOf(actor_id, null, memoryNamesSince(ports.now()))) { const now = workName(one.id); if (now !== undefined) renamed(actor_id, one, now); }
      for (const { name, body } of ledger.prefsNotes(actor_id, RENAMED)) {
        const [project_id, by, kind, id] = JSON.parse(name) as [string, string | null, string, string], thing = { project_id, by, kind }, one = body as Renamed;
        // The name it was given is told of no more by now, or is from before everything here was forgotten.
        const cleared = ports.clearedAt(actor_id, project_id), since = [memoryNamesSince(ports.now()), ...cleared ? [new Date(cleared + 1).toISOString()] : []].sort().at(-1)!;
        if (ledger.nameOf(actor_id, { ...thing, id }, since) === undefined) forget(actor_id, { ...thing, id });
        else if (!one.used) groups.set(groupKey(thing), [...groups.get(groupKey(thing)) ?? [], { thing, key: name, one }]);
      }
      let more = true;
      for (const [group, all] of groups) if (more) await attempt(async () => { more = await learnFrom({ caller, at, ask, alive }, group, all); });
    },
  };
}
export type MemoryRenamesApi = ReturnType<typeof createMemoryRenames>;

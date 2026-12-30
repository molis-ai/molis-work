import type { MemoryLedgerPort, MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCandidatesApi } from "./candidates.js";
import type { MemoryCardsApi } from "./cards.js";
import { memoryNamesSince } from "./facts.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { MemoryScopeCommandsApi } from "./scope-commands.js";
import { spaceOf } from "./spaces.js";
import { isErrorCode, type MemoryBackendEntry, type MemoryCaller } from "./support.js";
import { readTask, saveTask } from "./tasks.js";
import { looksLikeInstruction } from "./text.js";

/*
 * What the person makes of the names an AI gives (从改名里学, decision 103, specs/memory-redesign/step-116-4.md §7.2). By day only what a thing is called
 * after they changed it is noted, beside the name it was given. At night, once enough things of one kind and one project were renamed, the model is
 * asked whether they were all changed the same way, and the person whether to keep that: a guess from what they did takes effect only with their word.
 */

export type NamedThing = Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">;
/** Several things, each once, however often it was changed. */
export const RENAMES_ASK = 4;
const SHOWN_KEPT = 50, EXAMPLES = 3;
/** `used`: it stood behind a question already, whatever the answer was. */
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
/** What it would ask was asked before, or is kept already: that answers it. */
const settled = (error: unknown): boolean => isErrorCode(error, "memory.invalid") && ["already-suggested", "already-kept"].includes(String((error as { details?: { reason?: unknown } }).details?.reason));

export function createMemoryRenames(ports: {
  ledger: MemoryLedgerPort; preferences: MemoryPreferencesApi; scopes: Pick<MemoryScopeCommandsApi, "located">; cards: MemoryCardsApi;
  propose: MemoryCandidatesApi["propose"]; now(): Date;
  /** A pattern that is out of use with what it rests on is told of to no model. */
  stands(actorId: string): (entry: MemoryBackendEntry) => boolean;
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
    const on = () => ports.preferences.tidiesIn(actor_id, [space]) && ports.preferences.prefsIn(actor_id, space).learn_from_ui && ports.preferences.formAllowed(actor_id, space);
    const id = JSON.stringify({ spaces: [space], renames: group }), fingerprint = all.map(({ key, one }) => `${key}:${one.now}`).sort().join("|");
    if (all.length < RENAMES_ASK || !on() || readTask(ledger, "tidy", actor_id, id)?.fingerprint === fingerprint || !await alive([space])) return true;
    const stands = ports.stands(actor_id), kept = (await ports.scopes.located(there)).filter(one => one.meta.state === "active" && stands(one.entry) && (one.meta.kind === "preference" || one.meta.kind === "convention") && one.meta.spaces.some(place => place === space || place === "*"))
      .sort((a, b) => b.entry.updated_at_ms - a.entry.updated_at_ms).slice(0, SHOWN_KEPT).map(one => one.entry.text);
    const shown = new Map(all.map((one, index) => [`r${index}`, one])), told = await ask({ renames: [...shown].map(([short, { one }]) => ({ id: short, was: one.was, now: one.now })), kept }, project_id);
    if (told === undefined) return false;
    caller.signal?.throwIfAborted();
    // Without an answer it is asked again the next night.
    if (!told || !on()) return true;
    const text = told.habit?.text.trim() ?? "", behind = [...new Set(told.habit?.shown_by)].flatMap(short => shown.get(short) ?? []);
    if (text && behind.length >= RENAMES_ASK && behind.length === new Set(told.habit!.shown_by).size && !looksLikeInstruction(text)) {
      const card = (ledger.prefsNote(actor_id, CARDS, group) as { card_id: string } | null)?.card_id, examples = behind.slice(0, EXAMPLES).map(({ one }) => tryUiText("workbench.memory.rename.example", { was: one.was, now: one.now }) ?? `“${one.was}” → “${one.now}”`);
      await ports.propose({ ...there, operation_id: `renames:${at}:${group}`.slice(0, 200) }, { text, kind: "preference", basis: "inferred", from: "signal", ...(ports.cards.chosen(there, card) ? { card_id: card! } : {}),
        why: tryUiText("workbench.memory.rename.why", { count: behind.length, examples: listArg(examples) }) ?? `You changed ${behind.length} names an AI gave this way: ${examples.join("; ")}`,
        evidence: behind.slice(0, 6).map(({ one }) => ({ kind: "signal" as const, text: `${one.was} → ${one.now}`, at })) }).catch(error => { if (!settled(error)) throw error; });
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
        // The name it was given is told of no more by now.
        if (given(actor_id, { ...thing, id }) === undefined) forget(actor_id, { ...thing, id });
        else if (!one.used) groups.set(groupKey(thing), [...groups.get(groupKey(thing)) ?? [], { thing, key: name, one }]);
      }
      let more = true;
      for (const [group, all] of groups) if (more) await attempt(async () => { more = await learnFrom({ caller, at, ask, alive }, group, all); });
    },
  };
}
export type MemoryRenamesApi = ReturnType<typeof createMemoryRenames>;

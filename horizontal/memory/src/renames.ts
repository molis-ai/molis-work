import type { MemoryLedgerPort, MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MemoryCandidatesApi } from "./candidates.js";
import type { MemoryCardsApi } from "./cards.js";
import { memoryNamesSince } from "./facts.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { MemoryScopeCommandsApi } from "./scope-commands.js";
import { spaceOf } from "./spaces.js";
import type { MemoryCaller } from "./support.js";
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
}

export function createMemoryRenames(ports: {
  ledger: MemoryLedgerPort; preferences: MemoryPreferencesApi; scopes: Pick<MemoryScopeCommandsApi, "located">; cards: MemoryCardsApi;
  propose: MemoryCandidatesApi["propose"]; now(): Date;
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
  return {
    given,
    /** An AI named it, anew or for the first time, by these cards. */
    named: (actorId: string, thing: NamedThing, cards: readonly string[]): void => { forget(actorId, thing); if (cards[0]) ledger.savePrefsNote(actorId, CARDS, groupKey(thing), { card_id: cards[0] }); },
    renamed, forget,
    learn: async ({ caller, at, workName, ask }: RenamesRun): Promise<void> => {
      const { actor_id } = caller, groups = new Map<string, { thing: Pick<NamedThing, "project_id" | "by" | "kind">; key: string; one: Renamed }[]>();
      for (const one of ledger.namesOf(actor_id, null, memoryNamesSince(ports.now()))) { const now = workName(one.id); if (now !== undefined) renamed(actor_id, one, now); }
      for (const { name, body } of ledger.prefsNotes(actor_id, RENAMED)) {
        const [project_id, by, kind] = JSON.parse(name) as [string | null, string | null, string, string], thing = { project_id, by, kind }, one = body as Renamed;
        if (!one.used) groups.set(groupKey(thing), [...groups.get(groupKey(thing)) ?? [], { thing, key: name, one }]);
      }
      for (const [group, all] of groups) {
        caller.signal?.throwIfAborted();
        const { thing } = all[0]!, project_id = thing.project_id === PERSONAL_SPACE_PROJECT_ID ? null : thing.project_id, there: MemoryCaller = { ...caller, project_id, work: null }, space = spaceOf(there);
        const on = () => ports.preferences.tidiesIn(actor_id, [space]) && ports.preferences.prefsIn(actor_id, space).learn_from_ui && ports.preferences.formAllowed(actor_id, space);
        const id = JSON.stringify({ spaces: [space], renames: group }), fingerprint = all.map(({ key, one }) => `${key}:${one.now}`).sort().join("|");
        if (all.length < RENAMES_ASK || !on() || readTask(ledger, "tidy", actor_id, id)?.fingerprint === fingerprint) continue;
        const kept = (await ports.scopes.located(there)).filter(one => one.meta.state === "active" && (one.meta.kind === "preference" || one.meta.kind === "convention") && one.meta.spaces.some(place => place === space || place === "*"))
          .sort((a, b) => b.entry.updated_at_ms - a.entry.updated_at_ms).slice(0, SHOWN_KEPT).map(one => one.entry.text);
        const shown = new Map(all.map((one, index) => [`r${index}`, one])), told = await ask({ renames: [...shown].map(([short, { one }]) => ({ id: short, was: one.was, now: one.now })), kept }, project_id);
        if (told === undefined) return;
        caller.signal?.throwIfAborted();
        if (!on()) continue;
        saveTask(ledger, "tidy", actor_id, id, { fingerprint }, at);
        const text = told?.habit?.text.trim() ?? "", behind = [...new Set(told?.habit?.shown_by)].flatMap(short => shown.get(short) ?? []);
        if (!text || behind.length < RENAMES_ASK || behind.length !== new Set(told!.habit!.shown_by).size || looksLikeInstruction(text)) continue;
        const card = (ledger.prefsNote(actor_id, CARDS, group) as { card_id: string } | null)?.card_id, examples = behind.slice(0, EXAMPLES).map(({ one }) => tryUiText("workbench.memory.rename.example", { was: one.was, now: one.now }) ?? `“${one.was}” → “${one.now}”`);
        await ports.propose({ ...there, operation_id: `renames:${at}:${group}`.slice(0, 200) }, { text, kind: "preference", basis: "inferred", from: "signal", ...(ports.cards.chosen(there, card) ? { card_id: card! } : {}),
          why: tryUiText("workbench.memory.rename.why", { count: behind.length, examples: listArg(examples) }) ?? `You changed ${behind.length} names an AI gave this way: ${examples.join("; ")}`,
          evidence: behind.slice(0, 6).map(({ one }) => ({ kind: "signal" as const, text: `${one.was} → ${one.now}`, at })) });
        for (const { key, one } of behind) ledger.savePrefsNote(actor_id, RENAMED, key, { ...one, used: true } satisfies Renamed);
      }
    },
  };
}
export type MemoryRenamesApi = ReturnType<typeof createMemoryRenames>;

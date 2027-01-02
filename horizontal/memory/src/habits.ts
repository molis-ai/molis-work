import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import { spaceOf } from "./spaces.js";
import type { NightlyGuess } from "./patterns.js";
import type { MemoryBackendEntry, MemoryCaller } from "./support.js";
import { readTask, saveTask } from "./tasks.js";
import { looksLikeInstruction, sameText } from "./text.js";

/*
 * What the person does again and again with what an AI made, learned from their own changes (从使用习惯中学习, decision 103 ③): the names it gave
 * (`renames.ts`) and how it laid out what it wrote (`layouts.ts`). By day a change is only noted. At night, once several things in one project were
 * changed, the model is asked whether they were changed the same way. That is kept as the AI's guess, and the person is told of it (decisions 149 and 164).
 */

/** Several things, each once, however often it was changed. */
export const HABIT_SHOWN = 2;
const KEPT_GIVEN = 50;

/** One thing an AI made something of. */
export interface HandledThing { by: string | null; project_id: string | null; kind: string; id: string }
/** Keyed by the project first, so that it goes with a project that is deleted (`memory-ledger.ts`). */
export const handledKey = ({ project_id, by, kind, id }: HandledThing): string => JSON.stringify([project_id, by, kind, id]);
export const handledThing = (key: string): HandledThing => { const [project_id, by, kind, id] = JSON.parse(key) as [string | null, string | null, string, string]; return { project_id, by, kind, id }; };

export interface HabitTold { habit?: { text: string; shown_by: string[] } }
export interface HabitRun {
  caller: MemoryCaller; at: string;
  /** Whether the project is still there. */
  alive(spaces: readonly string[]): Promise<boolean>;
  /** One kind of thing that cannot be learned from does not keep the others from it. */
  attempt(work: () => Promise<void>): Promise<void>;
}
/** What was changed in one project. `ask`: null, it gave nothing usable; undefined, it is asked no more tonight. */
export interface HabitGroup<One> {
  task: string; project_id: string | null; all: readonly One[];
  /** What tells this thing as it was changed from any other, and from a later change of it. */
  mark(one: One): string;
  ask(shown: readonly { id: string; one: One }[], kept: string[], projectId: string | null): Promise<HabitTold | null | undefined>;
  guess(behind: readonly One[], there: MemoryCaller): Pick<NightlyGuess, "card_id" | "why" | "evidence">;
  /** It stands behind a habit now, whatever the person makes of that: the same ones do not bring it again. */
  used(one: One): void;
}

export function createHabitLearning(ports: {
  ledger: MemoryLedgerPort; preferences: MemoryPreferencesApi; scopes: Pick<MemoryScopeCommandsApi, "located">;
  /** Kept at once, as the AI's guess. */
  keep(caller: MemoryCaller, habit: NightlyGuess): Promise<unknown>;
  /** A pattern that is out of use with what it rests on is told of to no model. */
  stands(actorId: string): (entry: MemoryBackendEntry) => boolean;
  /** When the person last had everything in this space forgotten, in milliseconds; 0: never. */
  clearedAt(actorId: string, space: string): number;
  /** Whether the model that is asked may be shown this one. */
  givenAtNight(actorId: string): (one: Located) => boolean;
}) {
  const { ledger } = ports;
  return {
    /** Whether the person lets what they do in this space be noted. */
    notes: (actorId: string, space: string): boolean => { const { enabled, learn_from_ui } = ports.preferences.prefsIn(actorId, space); return enabled && learn_from_ui && ports.preferences.formAllowed(actorId, space); },
    /** False: the model is asked no more tonight. */
    async learnFrom<One>({ caller, at, alive }: Omit<HabitRun, "attempt">, { task, all, mark, ask, guess, used, ...group }: HabitGroup<One>): Promise<boolean> {
      caller.signal?.throwIfAborted();
      const { actor_id } = caller, project_id = group.project_id === PERSONAL_SPACE_PROJECT_ID ? null : group.project_id, there: MemoryCaller = { ...caller, project_id, work: null }, space = spaceOf(there);
      const on = () => ports.preferences.tidiesIn(actor_id, [space]) && [ports.preferences.prefsIn(actor_id, space)].every(prefs => prefs.learn_from_ui && prefs.auto) && ports.preferences.formAllowed(actor_id, space);
      const fingerprint = all.map(mark).sort().join("|");
      if (all.length < HABIT_SHOWN || !on() || readTask(ledger, "tidy", actor_id, task)?.fingerprint === fingerprint || !await alive([space])) return true;
      const located = await ports.scopes.located(there), stands = ports.stands(actor_id), given = ports.givenAtNight(actor_id);
      const kept = located.filter(one => one.meta.state === "active" && stands(one.entry) && given(one) && (one.meta.kind === "preference" || one.meta.kind === "convention") && one.meta.spaces.some(place => place === space || place === "*"))
        .sort((a, b) => b.entry.updated_at_ms - a.entry.updated_at_ms).slice(0, KEPT_GIVEN).map(one => one.entry.text);
      const cleared = ports.clearedAt(actor_id, space), shown = new Map(all.map((one, index) => [`r${index}`, one])), told = await ask([...shown].map(([id, one]) => ({ id, one })), kept, project_id);
      if (told === undefined) return false;
      caller.signal?.throwIfAborted();
      // Without an answer it is asked again the next night.
      if (!told || !on() || ports.clearedAt(actor_id, space) !== cleared) return true;
      const text = told.habit?.text.trim() ?? "", behind = [...new Set(told.habit?.shown_by)].flatMap(short => shown.get(short) ?? []);
      if (text && behind.length >= HABIT_SHOWN && behind.length === new Set(told.habit!.shown_by).size && !looksLikeInstruction(text)) {
        if (!kept.some(one => sameText(one, text))) await ports.keep(there, { text, kind: "preference", space, ...guess(behind, there) });
        for (const one of behind) used(one);
      }
      saveTask(ledger, "tidy", actor_id, task, { fingerprint }, at);
      return true;
    },
  };
}
export type HabitLearning = ReturnType<typeof createHabitLearning>;

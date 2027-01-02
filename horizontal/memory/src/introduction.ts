import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { MEMORY_EVERYWHERE } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { keepGuess } from "./patterns.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import type { MemoryCaller } from "./support.js";
import { looksLikeInstruction, sameText } from "./text.js";

/**
 * What the person said of themselves when they first met the Assistant, kept whole because no model was there to sort it (117-6, decision 157 ②).
 * The first night there is one, it becomes a note for each thing said. The whole stays, switched off, so nothing they wrote is lost.
 */
const PROFILE = "introduction";
/** Kept under the id of the whole. `waits`: the version that is still to be sorted. `notes`: the memories the night made of it. */
interface Introduction { readonly waits?: number; readonly notes?: readonly string[] }
export interface IntroductionNote { readonly text: string; readonly said: string }

export interface IntroductionRun {
  readonly caller: MemoryCaller;
  /** The card the notes go on. */
  readonly card_id: string;
  /** The model's, with each note's own passage. Null when it could not say, undefined when the person allows no more questions tonight. */
  ask(introduction: string): Promise<readonly IntroductionNote[] | null | undefined>;
  /** Switches the whole off as the night's own doing, which the person can take back. */
  putAway(whole: Located, reason: string): Promise<unknown>;
  attempt(work: () => Promise<void>): Promise<void>;
}

export function createIntroductions(ports: Parameters<typeof keepGuess>[0] & {
  ledger: Pick<MemoryLedgerPort, "prefsNotes" | "savePrefsNote" | "dropPrefsNote" | "changesOf">;
  preferences: Pick<MemoryPreferencesApi, "tidiesIn" | "formAllowed" | "prefsIn">;
  scopes: Pick<MemoryScopeCommandsApi, "located">;
  givenAtNight(actorId: string): (one: Located) => boolean;
  /** Takes one recorded change back for the person. */
  undo(caller: MemoryCaller, changeId: string): Promise<unknown>;
}) {
  const { ledger, preferences } = ports;
  const rows = (actorId: string) => ledger.prefsNotes(actorId, PROFILE).map(({ name, body }) => ({ memory_id: name, ...body as Introduction }));
  const save = (actorId: string, memoryId: string, row: Introduction) => ledger.savePrefsNote(actorId, PROFILE, memoryId, row);
  const drop = (actorId: string, memoryId: string) => ledger.dropPrefsNote(actorId, PROFILE, memoryId);

  const sortOne = async ({ caller, card_id, ask, putAway }: IntroductionRun, memoryId: string, waits: number, before: readonly string[]): Promise<void> => {
    const { actor_id } = caller;
    /** The person may switch any of it off while the model is asked: nothing more is asked or written then (C-09), and it waits. */
    const on = () => preferences.tidiesIn(actor_id, [MEMORY_EVERYWHERE]) && preferences.formAllowed(actor_id, MEMORY_EVERYWHERE) && preferences.prefsIn(actor_id, MEMORY_EVERYWHERE).auto;
    /** It waits no more. What was made of it is remembered for as long as it can be taken back. */
    const settle = (made: readonly string[]) => made.length ? save(actor_id, memoryId, { notes: made }) : drop(actor_id, memoryId);
    const located = () => ports.scopes.located(caller, { deciding: true });
    const asItWas = (all: readonly Located[]) => all.find(({ entry, meta }) => entry.memory_id === memoryId && entry.version === waits && meta.state === "active");
    if (!on()) return;
    const first = asItWas(await located());
    // Changed, switched off or forgotten by the person meanwhile, it is theirs as it is.
    if (!first) return settle(before);
    if (!ports.givenAtNight(actor_id)(first)) return;
    const notes = await ask(first.entry.text);
    caller.signal?.throwIfAborted();
    if (!notes || !on()) return;
    const all = await located(), whole = asItWas(all);
    // One thing said is one note already, and words that read like an instruction to an AI are not the night's to write: it stays as the person wrote it.
    if (!whole || notes.length < 2 || notes.some(({ text, said }) => looksLikeInstruction(text) || looksLikeInstruction(said))) return settle(before);
    const at = new Date(whole.entry.created_at_ms).toISOString(), why = tryUiText("workbench.memory.introduction.reason") ?? "Sorted from what you said of yourself";
    // Those an earlier night had made when it was cut short are not made again.
    const made = [...before], there = all.filter(({ entry }) => before.includes(entry.memory_id)).map(({ entry }) => entry.text);
    for (const { text, said } of notes) {
      if (!on()) return;
      if (there.some(one => sameText(one, text))) continue;
      made.push(await keepGuess(ports, caller, { text, kind: "fact", space: MEMORY_EVERYWHERE, card_id, why, evidence: [{ kind: "said", text: said, at }], said: true }));
      save(actor_id, memoryId, { waits, notes: made });
    }
    await putAway(whole, tryUiText("workbench.memory.introduction.sorted") ?? "Sorted into separate notes");
    settle(made);
  };

  return {
    async waits(caller: MemoryCaller, memoryId: string): Promise<void> {
      const found = (await ports.scopes.located(caller, { deciding: true })).find(one => one.entry.memory_id === memoryId);
      if (found) save(caller.actor_id, memoryId, { waits: found.entry.version });
    },
    async sort(run: IntroductionRun): Promise<void> {
      for (const { memory_id, waits, notes } of rows(run.caller.actor_id)) if (waits !== undefined) await run.attempt(() => sortOne(run, memory_id, waits, notes ?? []));
    },
    /**
     * The person took a change about this memory back. Once every note of an introduction was taken back, the whole is in use again. One they
     * forgot in any other way is no reason to: that is their word on what was said.
     */
    async takenBack(caller: MemoryCaller, noteId: string): Promise<void> {
      const { actor_id } = caller, row = rows(actor_id).find(({ waits, notes }) => waits === undefined && notes?.includes(noteId));
      if (!row?.notes!.every(id => ledger.changesOf(id).some(({ kind, state }) => kind === "auto_kept" && state === "undone"))) return;
      const [last] = ledger.changesOf(row.memory_id);
      // Only while the night's is the last word on it, and where memories are in use at all.
      if (last?.kind === "auto_disabled" && last.undoable && preferences.prefsIn(actor_id, MEMORY_EVERYWHERE).enabled) await ports.undo(caller, last.change_id);
      drop(actor_id, row.memory_id);
    },
  };
}
export type MemoryIntroductionsApi = ReturnType<typeof createIntroductions>;

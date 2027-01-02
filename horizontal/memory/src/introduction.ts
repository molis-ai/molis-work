import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { MEMORY_EVERYWHERE } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { keepGuess } from "./patterns.js";
import type { MemoryPreferencesApi } from "./preferences.js";
import type { Located, MemoryScopeCommandsApi } from "./scope-commands.js";
import type { MemoryCaller } from "./support.js";
import { fold, looksLikeInstruction } from "./text.js";

/**
 * What the person said of themselves when they first met the Assistant, kept whole because no model was there to sort it (117-6, decision 157 ②).
 * The first night there is one, it becomes a note for each thing said. The whole stays, switched off, so nothing they wrote is lost.
 */
const PROFILE = "introduction";
/**
 * Kept under the id of the whole. `waits`: the version that is still to be sorted. `notes`: what the night made of it. `written`: all of them are there,
 * and only the whole is still to be put away.
 */
interface Introduction { readonly waits?: number; readonly notes?: readonly Made[]; readonly written?: true }
/** One note: the memory, what it says and the passage behind it as digests, and whether the person took it back. */
interface Made { readonly id: string; readonly says: readonly string[]; readonly back?: true }
export interface IntroductionNote { readonly text: string; readonly said: string }

export interface IntroductionRun {
  readonly caller: MemoryCaller;
  /** The card the notes go on. */
  readonly card_id: string;
  /** The model's, with each note's own passage. Null when it could not say, undefined when the person allows no more questions tonight. */
  ask(introduction: string): Promise<readonly IntroductionNote[] | null | undefined>;
  /** Switches the whole off as the night's own doing, which the person can take back. False: it cannot be now. */
  putAway(whole: Located, reason: string): Promise<boolean>;
  attempt(work: () => Promise<void>): Promise<void>;
}

export function createIntroductions(ports: Parameters<typeof keepGuess>[0] & {
  ledger: Pick<MemoryLedgerPort, "prefsNote" | "prefsNotes" | "savePrefsNote" | "dropPrefsNote" | "changesOf">;
  preferences: Pick<MemoryPreferencesApi, "tidiesIn" | "formAllowed" | "prefsIn">;
  scopes: Pick<MemoryScopeCommandsApi, "located">;
  givenAtNight(actorId: string): (one: Located) => boolean;
  /** Takes one recorded change back for the person. */
  undo(caller: MemoryCaller, changeId: string): Promise<unknown>;
}) {
  const { ledger, preferences } = ports, running = new Set<string>();
  const rows = (actorId: string) => ledger.prefsNotes(actorId, PROFILE).map(({ name, body }) => ({ memory_id: name, ...body as Introduction }));
  const read = (actorId: string, memoryId: string) => ledger.prefsNote(actorId, PROFILE, memoryId) as Introduction | null;
  const save = (actorId: string, memoryId: string, row: Introduction) => ledger.savePrefsNote(actorId, PROFILE, memoryId, row);
  const drop = (actorId: string, memoryId: string) => ledger.dropPrefsNote(actorId, PROFILE, memoryId);

  const sortOne = async ({ caller, card_id, ask, putAway }: IntroductionRun, memoryId: string): Promise<void> => {
    const { actor_id } = caller, waits = read(actor_id, memoryId)?.waits;
    if (waits === undefined) return;
    /** The person may switch any of it off while the model is asked: nothing more is asked or written then (C-09), and it waits. */
    const on = () => preferences.tidiesIn(actor_id, [MEMORY_EVERYWHERE]) && preferences.formAllowed(actor_id, MEMORY_EVERYWHERE) && preferences.prefsIn(actor_id, MEMORY_EVERYWHERE).auto;
    // Read anew each time: the person may take one back meanwhile.
    const notes = () => read(actor_id, memoryId)?.notes ?? [];
    /** It waits no more. What was made of it is remembered, for when the person takes it back. */
    const settle = () => { const made = notes(); if (made.length) save(actor_id, memoryId, { notes: made }); else drop(actor_id, memoryId); };
    // Changed, switched off or forgotten by the person meanwhile, it is theirs as it is.
    const asItWas = async () => (await ports.scopes.located(caller, { deciding: true })).find(({ entry, meta }) => entry.memory_id === memoryId && entry.version === waits && meta.state === "active");
    if (!on()) return;
    let whole = await asItWas();
    if (!whole) return settle();
    if (!read(actor_id, memoryId)?.written) {
      if (!ports.givenAtNight(actor_id)(whole)) return;
      const told = await ask(whole.entry.text);
      caller.signal?.throwIfAborted();
      if (!told || !on()) return;
      whole = await asItWas();
      // One thing said is one note already, and words that read like an instruction to an AI are not the night's to write: it stays as the person wrote it.
      if (!whole || told.length < 2 || told.some(({ text, said }) => looksLikeInstruction(text) || looksLikeInstruction(said))) return settle();
      const at = new Date(whole.entry.created_at_ms).toISOString(), why = tryUiText("workbench.memory.introduction.reason") ?? "Sorted from what you said of yourself";
      for (const { text, said } of told) {
        if (!on()) return;
        // Made already by a night that was cut short, also where the person has taken it back or changed it since.
        const says = [text, said].map(words => sha256Json(fold(words)));
        if (notes().some(one => one.says.some(words => says.includes(words)))) continue;
        const id = await keepGuess(ports, caller, { text, kind: "fact", space: MEMORY_EVERYWHERE, card_id, why, evidence: [{ kind: "said", text: said, at }], said: true });
        save(actor_id, memoryId, { waits, notes: [...notes(), { id, says }] });
      }
      save(actor_id, memoryId, { waits, notes: notes(), written: true });
    }
    // All of it taken back before the whole was put away: then it is not.
    if (notes().every(one => one.back)) return drop(actor_id, memoryId);
    if (on() && await putAway(whole, tryUiText("workbench.memory.introduction.sorted") ?? "Split into separate memories")) settle();
  };

  /** Once the person took back every note of it, the whole is in use again as it was, unless they have changed it themselves since. Where memory is off it waits for a later night. */
  const bringBack = async (caller: MemoryCaller, memoryId: string): Promise<void> => {
    const { actor_id } = caller, row = read(actor_id, memoryId);
    if (!row || row.waits !== undefined || !row.notes?.every(one => one.back)) return;
    const [last] = ledger.changesOf(memoryId);
    if (last?.kind === "auto_disabled" && last.undoable) {
      if (!preferences.prefsIn(actor_id, MEMORY_EVERYWHERE).enabled) return;
      await ports.undo(caller, last.change_id);
    }
    drop(actor_id, memoryId);
  };

  return {
    async waits(caller: MemoryCaller, memoryId: string): Promise<void> {
      const found = (await ports.scopes.located(caller, { deciding: true })).find(one => one.entry.memory_id === memoryId);
      // The same words said again are the same memory: sorted before, it is not sorted once more.
      if (found?.meta.state === "active" && !read(caller.actor_id, memoryId)?.notes) save(caller.actor_id, memoryId, { waits: found.entry.version });
    },
    async sort(run: IntroductionRun): Promise<void> {
      for (const { memory_id, waits } of rows(run.caller.actor_id)) await run.attempt(async () => {
        // The night's run and one the person asks for may meet: each introduction is one run's at a time.
        if (running.has(memory_id)) return;
        running.add(memory_id);
        try { await (waits === undefined ? bringBack(run.caller, memory_id) : sortOne(run, memory_id)); } finally { running.delete(memory_id); }
      });
    },
    /** The person took this memory back where it was told of. Forgotten in any other way is not that: it is their word on what was said, and brings nothing back. */
    async takenBack(caller: MemoryCaller, noteId: string | null | undefined): Promise<void> {
      const { actor_id } = caller, found = noteId && rows(actor_id).find(({ notes }) => notes?.some(one => one.id === noteId));
      if (!found) return;
      const { memory_id, ...row } = found;
      save(actor_id, memory_id, { ...row, notes: row.notes!.map(one => one.id === noteId ? { ...one, back: true as const } : one) });
      await bringBack(caller, memory_id);
    },
  };
}
export type MemoryIntroductionsApi = ReturnType<typeof createIntroductions>;

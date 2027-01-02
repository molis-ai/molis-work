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
/** Being sorted in this process: the night's run and the one the person asks for each have a service of their own. */
const running = new Set<string>();
/**
 * Kept under the id of the whole. `waits`: the version that is still to be sorted. `notes`: what the night made of it. `written`: all of them are there,
 * and only the whole is still to be put away.
 */
interface Introduction { readonly waits?: number; readonly notes?: readonly Made[]; readonly written?: true }
/** One note: the memory, what it says and the passage behind it as digests, and whether the person took it back. */
interface Said { readonly says: readonly string[] }
interface Made extends Said { readonly id: string; readonly back?: true }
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
  const { ledger, preferences } = ports;
  const rows = (actorId: string) => ledger.prefsNotes(actorId, PROFILE).map(({ name, body }) => ({ memory_id: name, ...body as Introduction }));
  const read = (actorId: string, memoryId: string) => ledger.prefsNote(actorId, PROFILE, memoryId) as Introduction | null;
  const save = (actorId: string, memoryId: string, row: Introduction) => ledger.savePrefsNote(actorId, PROFILE, memoryId, row);
  const isBack = (one: Made) => one.back || ledger.changesOf(one.id).some(({ kind, state }) => kind === "auto_kept" && state === "undone");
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
      // Made already by a night that was cut short, also where the person has taken it back or changed it since: it says the same, or, worded anew, no more
      // rests on the passage than was made of it. One passage may hold several things: where it cannot be told which of them are there, none is left out.
      const before = notes(), same = (at: 0 | 1, one: Said) => (other: Said) => other.says[at] === one.says[at];
      const tonight = told.map(({ text, said }) => ({ text, said, says: [text, said].map(words => sha256Json(fold(words))) }));
      const anew = tonight.filter((one, at) => tonight.findIndex(same(0, one)) === at && !before.some(same(0, one))), others = before.filter(one => !tonight.some(same(0, one)));
      for (const { text, said, says } of anew.filter(one => anew.filter(same(1, one)).length > others.filter(same(1, one)).length)) {
        if (!on()) return;
        const id = await keepGuess(ports, caller, { text, kind: "fact", space: MEMORY_EVERYWHERE, card_id, why, evidence: [{ kind: "said", text: said, at }], said: true });
        save(actor_id, memoryId, { waits, notes: [...notes(), { id, says }] });
      }
      save(actor_id, memoryId, { waits, notes: notes(), written: true });
    }
    // All of it taken back before the whole was put away: then it is not.
    if (notes().every(isBack)) return drop(actor_id, memoryId);
    if (on() && await putAway(whole, tryUiText("workbench.memory.introduction.sorted") ?? "Split into separate memories")) settle();
  };

  /** The whole is in use again as it was, unless the person has changed it themselves since. Where memory is off it waits for a later night. */
  const bringBack = async (caller: MemoryCaller, memoryId: string): Promise<void> => {
    const { actor_id } = caller;
    const [last] = ledger.changesOf(memoryId);
    if (last?.kind === "auto_disabled" && last.undoable) {
      if (!preferences.prefsIn(actor_id, MEMORY_EVERYWHERE).enabled) return;
      await ports.undo(caller, last.change_id);
    }
    drop(actor_id, memoryId);
  };

  /** Sorted, and the person took back every note of it since. */
  const allBack = ({ waits, notes }: Introduction) => waits === undefined && Boolean(notes?.every(isBack));

  return {
    async waits(caller: MemoryCaller, memoryId: string): Promise<void> {
      const located = await ports.scopes.located(caller, { deciding: true }), active = (id: string) => located.find(one => one.entry.memory_id === id && one.meta.state === "active");
      const whole = active(memoryId), row = read(caller.actor_id, memoryId);
      // The same words said again are the same memory: sorted before, it is not sorted once more, and is in use again once no note of it is.
      if (whole && !row?.notes) save(caller.actor_id, memoryId, { waits: whole.entry.version });
      else if (!whole && row?.notes && row.waits === undefined && !row.notes.some(one => active(one.id))) await bringBack(caller, memoryId);
    },
    /** Those to be brought back that could not be when the person took the last note back. It asks no model. */
    async settle({ caller, attempt }: Pick<IntroductionRun, "caller" | "attempt">): Promise<void> {
      for (const { memory_id, ...row } of rows(caller.actor_id)) if (allBack(row)) await attempt(() => bringBack(caller, memory_id));
    },
    async sort(run: IntroductionRun): Promise<void> {
      for (const { memory_id, waits } of rows(run.caller.actor_id)) if (waits !== undefined && !running.has(memory_id)) await run.attempt(async () => {
        running.add(memory_id);
        try { await sortOne(run, memory_id); } finally { running.delete(memory_id); }
      });
    },
    /**
     * Something about this memory was undone; `forgotten`: what was undone is that it was kept, where the person was told of it. Forgotten in any
     * other way it is not taken back: that is their word on what was said, and brings nothing back.
     */
    async takenBack(caller: MemoryCaller, noteId: string | null | undefined, forgotten?: true): Promise<void> {
      const { actor_id } = caller, found = noteId && rows(actor_id).find(({ notes }) => notes?.some(one => one.id === noteId));
      if (!found) return;
      const { memory_id, ...was } = found, row = forgotten ? { ...was, notes: was.notes!.map(one => one.id === noteId ? { ...one, back: true as const } : one) } : was;
      if (forgotten) save(actor_id, memory_id, row);
      if (allBack(row)) await bringBack(caller, memory_id);
    },
  };
}
export type MemoryIntroductionsApi = ReturnType<typeof createIntroductions>;

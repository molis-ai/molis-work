import { isDeepStrictEqual } from "node:util";
import { MEMORY_EVERYWHERE, type MemoryConversation, type MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors, personOnly, type MemoryCaller, type MemoryServicePorts } from "./support.js";

/** A choice with when 无痕 was last turned off (`ended_at`) and what the person keeps out of the conversation (`skipped`), which go along when the work moves to another one. */
export type MemoryConversationState = MemoryConversation & { ended_at?: string; skipped?: string[] };
/** Kept beside the other switches, one row for each conversation the person ever set. `instead_of`: whose choices this one replaced, by their ids. */
type Stored = Omit<MemoryConversationState, "skipped"> & { instead_of?: string[] };
const PROFILE = "conversation";
/** In a row of its own: the choice above is written anew whenever the person changes it. */
const OPENED = "conversation-opened";
/** 本次对话不用, in a row of its own too: turning 无痕 on or off leaves it as it is. `again`: used here again, though the conversation this one branched off keeps it out. */
const SKIPPED = "conversation-skipped";
const CLEARED = "conversation-cleared", SPACE_CLEARED = "space-cleared";
interface Skips { memory_ids: string[]; again: string[] }

type Speaker = Pick<MemoryCaller, "actor_id" | "session_id" | "said_at"> & { person?: boolean };

/** 无痕: what one conversation leaves in the person's memory and what it is given of it (116-3). The person's own pages are none of this. */
export interface MemoryConversationsApi {
  read(actorId: string, sessionId: string): MemoryConversation;
  /** As it goes along to another conversation with the work. */
  state(actorId: string, sessionId: string): MemoryConversationState;
  save(caller: MemoryCaller, sessionId: string, choice: MemoryConversationState): MemoryConversation;
  /**
   * Whether what is said here may be kept. What was said before 无痕 was turned off is not kept afterwards either, nor is anything of which
   * nobody can say when it was said (`said_at`).
   */
  keeps(caller: Speaker): boolean;
  /** Whether its AI may be given anything from before. */
  gives(reader: Speaker): boolean;
  /** The memories its AI looked up here, or in the conversation this one branched off, the latest first. Only their ids: whether each may still be read is asked anew. */
  opened(actorId: string, sessionId: string): string[];
  noteOpened(actorId: string, sessionId: string, memoryIds: readonly string[]): void;
  /** 本次对话不用: what the person keeps out of this conversation, or out of the one that handed this work out. The memories themselves are as they were. */
  skipped(actorId: string, sessionId: string): string[];
  skip(caller: MemoryCaller, sessionId: string, memoryId: string, skip: boolean): void;
  /** 忘掉本次对话记录的记忆: what was said here until then makes no memory any more, and no AI finds it from another conversation. */
  noteCleared(actorId: string, sessionId: string): void;
  clearedAt(actorId: string, sessionId: string): number;
  /** 清空记忆: what was said in these spaces until then makes no memory any more. */
  noteSpacesCleared(actorId: string, spaces: readonly string[]): void;
  /** When that was last done for a space, in milliseconds; 0: never. */
  spaceClearedAt(actorId: string, space: string): number;
  /** Whether the person cleared what was learned here, or everything in the space this is said in, since this was said. */
  clearedSince(speaker: Speaker & { readonly space: string }): boolean;
  /** One memory took another's place under an id of its own (part of it was erased): what conversations opened and keep out goes by the new one. */
  replaced(actorId: string, was: string, now: string): void;
}

export function createMemoryConversations(ledger: Pick<MemoryLedgerPort, "prefsNote" | "prefsNotes" | "savePrefsNote">, now: () => Date,
  answersTo: NonNullable<MemoryServicePorts["answersTo"]> = () => undefined): MemoryConversationsApi {
  // One choice for a whole conversation: what works for it has none of its own.
  const places = (sessionId: string) => answersTo(sessionId) ?? [[sessionId]];
  // It goes by what it branched off, or was taken from and outlived, until it is chosen for with that known: an older choice of its own replaces none.
  const kept = (actorId: string, ids: readonly string[]): Stored[] => {
    const rows = ids.flatMap(id => { const row = ledger.prefsNote(actorId, PROFILE, id) as Stored | null; return row ? [{ id, row }] : []; });
    const replaced = new Set(rows.flatMap(({ row }) => row.instead_of ?? []));
    return rows.flatMap(({ id, row }) => replaced.has(id) ? [] : [row]);
  };
  const stored = (actorId: string, sessionId: string) => places(sessionId).flatMap(ids => kept(actorId, ids));
  const latest = (times: readonly (string | undefined)[]) => times.reduce((last, one) => one && !(last && last > one) ? one : last, undefined);
  const of = (speaker: Speaker) => speaker.person || !speaker.session_id ? [] : stored(speaker.actor_id, speaker.session_id);
  const clearedAt = (actorId: string, profile: string, ids: readonly string[]) => Math.max(0, ...ids.map(id => (ledger.prefsNote(actorId, profile, id) as { at: number } | null)?.at ?? 0));
  const spaceClearedAt = (actorId: string, space: string) => clearedAt(actorId, SPACE_CLEARED, [space, MEMORY_EVERYWHERE]);
  const openedIn = (actorId: string, id: string) => (ledger.prefsNote(actorId, OPENED, id) as { memory_ids: string[] } | null)?.memory_ids ?? [];
  const skipsOf = (actorId: string, id: string): Skips => ledger.prefsNote(actorId, SKIPPED, id) as Skips | null ?? { memory_ids: [], again: [] };
  /** The nearest word on each holds: this conversation's own, then that of the one it branched off. */
  const skippedIn = (actorId: string, ids: readonly string[]): string[] => {
    const said = new Map<string, boolean>();
    for (const id of ids) { const { memory_ids, again } = skipsOf(actorId, id); for (const one of again) if (!said.has(one)) said.set(one, false); for (const one of memory_ids) if (!said.has(one)) said.set(one, true); }
    return [...said].flatMap(([one, out]) => out ? [one] : []);
  };
  const skipped = (actorId: string, sessionId: string) => [...new Set(places(sessionId).flatMap(ids => skippedIn(actorId, ids)))];
  const setSkips = (actorId: string, sessionId: string, memoryIds: readonly string[], skip: boolean) => {
    const [id = sessionId] = places(sessionId)[0] ?? [], before = skipsOf(actorId, id), rest = (ids: readonly string[]) => ids.filter(one => !memoryIds.includes(one));
    ledger.savePrefsNote(actorId, SKIPPED, id, { memory_ids: [...rest(before.memory_ids), ...skip ? memoryIds : []], again: [...rest(before.again), ...skip ? [] : memoryIds] } satisfies Skips);
  };
  // Of several, kept out by one is kept out.
  const view = (all: readonly Stored[]): MemoryConversation => ({ incognito: all.some(one => one.incognito), no_earlier: all.some(one => one.incognito && one.no_earlier) });
  return {
    read: (actorId, sessionId) => view(stored(actorId, sessionId)),
    state: (actorId, sessionId) => { const all = stored(actorId, sessionId), ended_at = latest(all.map(one => one.ended_at)), out = skipped(actorId, sessionId); return { ...view(all), ...(ended_at ? { ended_at } : {}), ...(out.length ? { skipped: out } : {}) }; },
    save: (caller, sessionId, choice) => {
      personOnly(caller, "Only the person chooses whether a conversation is kept");
      const [[id = sessionId, ...others] = [], ...above] = places(sessionId), before = kept(caller.actor_id, [id, ...others]), { incognito } = choice;
      if (!incognito && above.some(one => view(kept(caller.actor_id, one)).incognito)) throw memoryErrors.forbidden("The conversation that handed this work out is incognito", { key: "workbench.memory.error.incognito-follows" });
      const ended_at = incognito ? undefined : latest([...before.map(one => one.ended_at), choice.ended_at ?? (view(before).incognito ? now().toISOString() : undefined)]);
      const next: Stored = { incognito, no_earlier: incognito && choice.no_earlier, ...(ended_at ? { ended_at } : {}), ...(others.length ? { instead_of: others } : {}) };
      if (before.length || incognito || ended_at) ledger.savePrefsNote(caller.actor_id, PROFILE, id, next);
      if (choice.skipped?.length) setSkips(caller.actor_id, sessionId, choice.skipped, true);
      return view(stored(caller.actor_id, sessionId));
    },
    keeps: caller => of(caller).every(one => !one.incognito && !(one.ended_at && !(caller.said_at && caller.said_at >= one.ended_at))),
    gives: reader => !view(of(reader)).no_earlier,
    opened: (actorId, sessionId) => [...new Set((places(sessionId)[0] ?? [sessionId]).flatMap(id => [...openedIn(actorId, id)].reverse()))],
    noteOpened: (actorId, sessionId, memoryIds) => {
      const [id = sessionId] = places(sessionId)[0] ?? [], before = openedIn(actorId, id), next = [...before.filter(one => !memoryIds.includes(one)), ...new Set(memoryIds)];
      if (next.some((one, at) => one !== before[at])) ledger.savePrefsNote(actorId, OPENED, id, { memory_ids: next });
    },
    skipped,
    skip: (caller, sessionId, memoryId, skip) => {
      personOnly(caller, "Only the person chooses what is kept out of a conversation");
      // Work handed out goes by the conversation that handed it out: let back in here alone, nothing would change.
      if (!skip && places(sessionId).slice(1).some(ids => skippedIn(caller.actor_id, ids).includes(memoryId))) throw memoryErrors.forbidden("The conversation that handed this work out keeps it out", { key: "workbench.memory.error.skip-follows" });
      setSkips(caller.actor_id, sessionId, [memoryId], skip);
    },
    noteCleared: (actorId, sessionId) => { const [id = sessionId] = places(sessionId)[0] ?? []; ledger.savePrefsNote(actorId, CLEARED, id, { at: now().getTime() }); },
    clearedAt: (actorId, sessionId) => clearedAt(actorId, CLEARED, places(sessionId).flat()),
    noteSpacesCleared: (actorId, spaces) => { for (const space of spaces) ledger.savePrefsNote(actorId, SPACE_CLEARED, space, { at: now().getTime() }); },
    spaceClearedAt,
    clearedSince: ({ actor_id, session_id, said_at, space, person }) => !person && !!said_at
      && Date.parse(said_at) <= Math.max(spaceClearedAt(actor_id, space), session_id ? clearedAt(actor_id, CLEARED, places(session_id).flat()) : 0),
    replaced: (actorId, was, now) => {
      for (const profile of [OPENED, SKIPPED]) for (const { name, body } of ledger.prefsNotes(actorId, profile)) {
        const next = Object.fromEntries(Object.entries(body as Record<string, string[]>).map(([key, ids]) => [key, ids.map(id => id === was ? now : id)]));
        if (!isDeepStrictEqual(next, body)) ledger.savePrefsNote(actorId, profile, name, next);
      }
    },
  };
}

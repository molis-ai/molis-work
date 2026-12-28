import type { MemoryConversation, MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors, personOnly, type MemoryCaller, type MemoryServicePorts } from "./support.js";

/** A choice with when 无痕 was last turned off (`ended_at`), which goes along when the work moves to another conversation. */
export type MemoryConversationState = MemoryConversation & { ended_at?: string };
/** Kept beside the other switches, one row for each conversation the person ever set. `instead_of`: whose choices this one replaced, by their ids. */
type Stored = MemoryConversationState & { instead_of?: string[] };
const PROFILE = "conversation";
/** In a row of its own: the choice above is written anew whenever the person changes it. */
const OPENED = "conversation-opened";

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
}

export function createMemoryConversations(ledger: Pick<MemoryLedgerPort, "prefsNote" | "savePrefsNote">, now: () => Date,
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
  const openedIn = (actorId: string, id: string) => (ledger.prefsNote(actorId, OPENED, id) as { memory_ids: string[] } | null)?.memory_ids ?? [];
  // Of several, kept out by one is kept out.
  const view = (all: readonly Stored[]): MemoryConversation => ({ incognito: all.some(one => one.incognito), no_earlier: all.some(one => one.incognito && one.no_earlier) });
  return {
    read: (actorId, sessionId) => view(stored(actorId, sessionId)),
    state: (actorId, sessionId) => { const all = stored(actorId, sessionId), ended_at = latest(all.map(one => one.ended_at)); return { ...view(all), ...(ended_at ? { ended_at } : {}) }; },
    save: (caller, sessionId, choice) => {
      personOnly(caller, "Only the person chooses whether a conversation is kept");
      const [[id = sessionId, ...others] = [], ...above] = places(sessionId), before = kept(caller.actor_id, [id, ...others]), { incognito } = choice;
      if (!incognito && above.some(one => view(kept(caller.actor_id, one)).incognito)) throw memoryErrors.forbidden("The conversation that handed this work out is incognito", { key: "workbench.memory.error.incognito-follows" });
      const ended_at = incognito ? undefined : latest([...before.map(one => one.ended_at), choice.ended_at ?? (view(before).incognito ? now().toISOString() : undefined)]);
      const next: Stored = { incognito, no_earlier: incognito && choice.no_earlier, ...(ended_at ? { ended_at } : {}), ...(others.length ? { instead_of: others } : {}) };
      if (before.length || incognito || ended_at) ledger.savePrefsNote(caller.actor_id, PROFILE, id, next);
      return view(stored(caller.actor_id, sessionId));
    },
    keeps: caller => of(caller).every(one => !one.incognito && !(one.ended_at && !(caller.said_at && caller.said_at >= one.ended_at))),
    gives: reader => !view(of(reader)).no_earlier,
    opened: (actorId, sessionId) => [...new Set((places(sessionId)[0] ?? [sessionId]).flatMap(id => [...openedIn(actorId, id)].reverse()))],
    noteOpened: (actorId, sessionId, memoryIds) => {
      const [id = sessionId] = places(sessionId)[0] ?? [], before = openedIn(actorId, id), next = [...before.filter(one => !memoryIds.includes(one)), ...new Set(memoryIds)];
      if (next.some((one, at) => one !== before[at])) ledger.savePrefsNote(actorId, OPENED, id, { memory_ids: next });
    },
  };
}

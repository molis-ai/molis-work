import type { MemoryConversation, MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors, personOnly, type MemoryCaller, type MemoryServicePorts } from "./support.js";

/** Kept beside the other switches, one row for each conversation the person ever set. `ended_at`: when they last turned 无痕 off. */
type Stored = MemoryConversation & { ended_at?: string };
const PROFILE = "conversation";

type Speaker = Pick<MemoryCaller, "actor_id" | "session_id" | "said_at"> & { person?: boolean };

/** 无痕: what one conversation leaves in the person's memory and what it is given of it (116-3). The person's own pages are none of this. */
export interface MemoryConversationsApi {
  read(actorId: string, sessionId: string): MemoryConversation;
  save(caller: MemoryCaller, sessionId: string, choice: MemoryConversation): MemoryConversation;
  /**
   * Whether what is said here may be kept. What was said before 无痕 was turned off is not kept afterwards either, nor is anything of which
   * nobody can say when it was said (`said_at`).
   */
  keeps(caller: Speaker): boolean;
  /** Whether its AI may be given anything from before. */
  gives(reader: Speaker): boolean;
}

export function createMemoryConversations(ledger: Pick<MemoryLedgerPort, "prefsNote" | "savePrefsNote">, now: () => Date,
  answersTo: NonNullable<MemoryServicePorts["answersTo"]> = () => undefined): MemoryConversationsApi {
  // One choice for a whole conversation: what works for it has none of its own, and a branch goes by what it branched off until it is chosen for.
  const places = (sessionId: string) => answersTo(sessionId) ?? [[sessionId]];
  const kept = (actorId: string, ids: readonly string[]) => ids.reduce<Stored | null>((found, id) => found ?? ledger.prefsNote(actorId, PROFILE, id) as Stored | null, null);
  const stored = (actorId: string, sessionId: string) => places(sessionId).flatMap(ids => kept(actorId, ids) ?? []);
  const of = (speaker: Speaker) => speaker.person || !speaker.session_id ? [] : stored(speaker.actor_id, speaker.session_id);
  // Of several, kept out by one is kept out.
  const view = (all: readonly Stored[]): MemoryConversation => ({ incognito: all.some(one => one.incognito), no_earlier: all.some(one => one.incognito && one.no_earlier) });
  return {
    read: (actorId, sessionId) => view(stored(actorId, sessionId)),
    save: (caller, sessionId, choice) => {
      personOnly(caller, "Only the person chooses whether a conversation is kept");
      const [ids = [sessionId], ...above] = places(sessionId), before = kept(caller.actor_id, ids), { incognito } = choice;
      if (!incognito && above.some(one => kept(caller.actor_id, one)?.incognito)) throw memoryErrors.forbidden("The conversation that handed this work out is incognito", { key: "workbench.memory.error.incognito-follows" });
      const next: Stored = { incognito, no_earlier: incognito && choice.no_earlier,
        ...(incognito ? {} : before?.incognito ? { ended_at: now().toISOString() } : before?.ended_at ? { ended_at: before.ended_at } : {}) };
      if (before || incognito) ledger.savePrefsNote(caller.actor_id, PROFILE, ids[0]!, next);
      return view(stored(caller.actor_id, sessionId));
    },
    keeps: caller => of(caller).every(one => !one.incognito && !(one.ended_at && !(caller.said_at && caller.said_at >= one.ended_at))),
    gives: reader => !view(of(reader)).no_earlier,
  };
}

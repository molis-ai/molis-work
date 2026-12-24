import type { MemoryConversation, MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { personOnly, type MemoryCaller } from "./support.js";

/** Kept beside the other switches, one row for each conversation the person ever set. `ended_at`: when they last turned 无痕 off. */
type Stored = MemoryConversation & { ended_at?: string };
const PROFILE = "conversation";

type Speaker = Pick<MemoryCaller, "actor_id" | "session_id" | "said_at"> & { person?: boolean };

/** 无痕: what one conversation leaves in the person's memory and what it is given of it (116-3). The person's own pages are none of this. */
export interface MemoryConversationsApi {
  read(actorId: string, sessionId: string): MemoryConversation;
  save(caller: MemoryCaller, sessionId: string, choice: MemoryConversation): MemoryConversation;
  /** Whether what is said here may be kept. What was said before 无痕 was turned off is not kept afterwards either. */
  keeps(caller: Speaker): boolean;
  /** Whether its AI may be given anything from before. */
  gives(reader: Speaker): boolean;
}

export function createMemoryConversations(ledger: Pick<MemoryLedgerPort, "prefsNote" | "savePrefsNote">, now: () => Date,
  conversationOf: (sessionId: string) => string | undefined = id => id): MemoryConversationsApi {
  // One choice for the whole conversation: what works for it has none of its own.
  const at = (sessionId: string) => conversationOf(sessionId) ?? sessionId;
  const stored = (actorId: string, sessionId: string) => ledger.prefsNote(actorId, PROFILE, at(sessionId)) as Stored | null;
  const of = (speaker: Speaker) => speaker.person || !speaker.session_id ? null : stored(speaker.actor_id, speaker.session_id);
  const view = (one: Stored | null): MemoryConversation => ({ incognito: !!one?.incognito, no_earlier: !!one?.incognito && one.no_earlier });
  return {
    read: (actorId, sessionId) => view(stored(actorId, sessionId)),
    save: (caller, sessionId, choice) => {
      personOnly(caller, "Only the person chooses whether a conversation is kept");
      const before = stored(caller.actor_id, sessionId), { incognito } = choice;
      const next: Stored = { incognito, no_earlier: incognito && choice.no_earlier,
        ...(incognito ? {} : before?.incognito ? { ended_at: now().toISOString() } : before?.ended_at ? { ended_at: before.ended_at } : {}) };
      if (before || incognito) ledger.savePrefsNote(caller.actor_id, PROFILE, at(sessionId), next);
      return view(next);
    },
    keeps: caller => {
      const one = of(caller);
      return !one?.incognito && !(one?.ended_at && caller.said_at && caller.said_at < one.ended_at);
    },
    gives: reader => !view(of(reader)).no_earlier,
  };
}

import type { MemoryConversationState } from "@molis-ai/molis-work-service-memory";
import type { StoredWork } from "./assistant-store.js";

/** The Runtime conversation the work is carried in now: its own, or its plugin's once a round of it began there. */
export const carriedIn = ({ executor, session_id }: StoredWork): string | undefined => executor.kind === "plugin" ? executor.runtime_session_id : session_id ?? undefined;
/** What the person chose for the conversation, as it stands now; nothing where that cannot be told. */
export function rememberingOf(work: StoredWork, memory: { conversationState(actorId: string, sessionId: string): MemoryConversationState } | undefined, actorId: string): MemoryConversationState | undefined {
  const id = carriedIn(work);
  return work.reply_target ? undefined : memory && (work.remembering ?? (id ? memory.conversationState(actorId, id) : { incognito: false, no_earlier: false }));
}
/** It is incognito, or was: its name may come from what was said then. So it is where that cannot be told. */
export const incognitoOnce = (state: Pick<MemoryConversationState, "incognito" | "ended_at"> | undefined): boolean => !state || state.incognito || state.ended_at !== undefined;

import { attentionChanged } from "./attention-changes.js";

/**
 * The outside clients waiting for the person to let them into the personal space (`S-mcp-personal-binding`, batch 110-3). The personal space is
 * never an outside client's default: its first call there is refused with `mcp.personal_confirmation_pending`, and the request waits here until
 * the person answers the card on the page they are on (allow, this conversation only, don't allow). Nothing here is a grant: the answer goes to
 * the permission service (`web-mcp-action-settings.ts`), and this list only says who is asking. A new request or an answer says
 * `attentionChanged(null)`, so every open page reads `/api/attention` again and shows (or drops) the card. It lives in memory and ends with the Host.
 */
export interface PersonalAccessRequest {
  readonly client_id: string;
  /** The Runtime session the request came from; the "this conversation only" answer holds for it. Null when the client names no session. */
  readonly conversation_id: string | null;
  readonly asked_at: string;
}

export interface PersonalAccessRequests {
  /** Records that this client asked; asking again from the same conversation keeps the first request. */
  ask(clientId: string, conversationId: string | null): void;
  /** The requests still waiting, oldest first. */
  pending(): readonly PersonalAccessRequest[];
  /** Drops this client's requests once the person answered one of them. */
  answered(clientId: string): void;
}

/** A busy client cannot grow the list without bound: past this many, the oldest waiting request gives way. */
const MAX_WAITING = 20;

export function createPersonalAccessRequests(now: () => Date = () => new Date()): PersonalAccessRequests {
  const waiting = new Map<string, PersonalAccessRequest>();
  const keyOf = (clientId: string, conversationId: string | null) => `${clientId}\0${conversationId ?? ""}`;
  return {
    ask(clientId, conversationId) {
      const key = keyOf(clientId, conversationId);
      if (waiting.has(key)) return;
      waiting.set(key, { client_id: clientId, conversation_id: conversationId, asked_at: now().toISOString() });
      while (waiting.size > MAX_WAITING) waiting.delete(waiting.keys().next().value!);
      attentionChanged(null);
    },
    pending: () => [...waiting.values()],
    answered(clientId) {
      let dropped = false;
      for (const [key, request] of waiting) if (request.client_id === clientId) { waiting.delete(key); dropped = true; }
      if (dropped) attentionChanged(null);
    },
  };
}

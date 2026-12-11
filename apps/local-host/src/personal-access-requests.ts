import { attentionChanged } from "./attention-changes.js";

/**
 * The outside clients waiting for the person to let them into the personal space (`S-mcp-personal-binding`, batch 110-3). The personal space is
 * never an outside client's default: its first call there is refused with `mcp.personal_confirmation_pending`, and the request waits here until
 * the person answers the card on the page they are on (allow, this conversation only, don't allow). Nothing here is a grant: the answer goes to
 * the permission service (`personal-access-http.ts`), and this list only says who is asking. An answer is taken for a waiting card only, once,
 * so a replayed or raced answer, or one naming another conversation, changes nothing. A new request or a taken one says `attentionChanged(null)`,
 * so every open page reads `/api/attention` again and shows (or drops) the card. It lives in memory and ends with the Host.
 */
export interface PersonalAccessRequest {
  readonly client_id: string;
  /** The Runtime session the request came from; the "this conversation only" answer holds for it. Null when the client names no session. */
  readonly conversation_id: string | null;
  readonly asked_at: string;
}

export interface PersonalAccessRequests {
  /** Records that this client asked. A client has one card at a time: asking again, from any conversation, keeps the waiting one. */
  ask(clientId: string, conversationId: string | null): void;
  /** The requests still waiting, oldest first; a request no one answered within `REQUEST_TTL_MS` is gone. */
  pending(): readonly PersonalAccessRequest[];
  /**
   * Takes this client's waiting request for the person's answer, or null when none is waiting. With `conversationId`, only a request from that
   * conversation is taken: "this conversation only" holds for the conversation the card named, never one the answer names on its own.
   */
  take(clientId: string, conversationId?: string): PersonalAccessRequest | null;
  /** Puts a taken request back when the answer could not be stored, so the card shows again. */
  restore(request: PersonalAccessRequest): void;
  close(): void;
}

/** Owner-bounded buffer (CODE-QUALITY §4, 110-3): keep at most 20 distinct clients waiting on the person. */
const MAX_WAITING = 20;
/** Same owner-bounded buffer: give an unanswered card 15 minutes on screen before the client must ask again. */
export const REQUEST_TTL_MS = 15 * 60_000;

export function createPersonalAccessRequests(now: () => Date = () => new Date()): PersonalAccessRequests {
  const waiting = new Map<string, PersonalAccessRequest>();
  let expiry: NodeJS.Timeout | undefined;
  const oldestFirst = () => [...waiting.values()].sort((a, b) => a.asked_at.localeCompare(b.asked_at));
  const prune = () => {
    const before = waiting.size, cutoff = now().getTime() - REQUEST_TTL_MS;
    for (const [clientId, request] of waiting) if (Date.parse(request.asked_at) <= cutoff) waiting.delete(clientId);
    if (before !== waiting.size) attentionChanged(null);
  };
  const scheduleExpiry = () => {
    clearTimeout(expiry);
    const first = oldestFirst()[0];
    if (first) expiry = setTimeout(() => { prune(); scheduleExpiry(); }, Math.max(0, Date.parse(first.asked_at) + REQUEST_TTL_MS - now().getTime())).unref();
  };
  const put = (request: PersonalAccessRequest) => {
    waiting.set(request.client_id, request);
    if (waiting.size > MAX_WAITING) waiting.delete(oldestFirst()[0]!.client_id);
    scheduleExpiry();
    attentionChanged(null);
  };
  return {
    ask(clientId, conversationId) {
      prune();
      if (!waiting.has(clientId)) put({ client_id: clientId, conversation_id: conversationId, asked_at: now().toISOString() });
    },
    pending: () => { prune(); return oldestFirst(); },
    take(clientId, conversationId) {
      prune();
      const request = waiting.get(clientId);
      if (!request || (conversationId !== undefined && request.conversation_id !== conversationId)) return null;
      waiting.delete(clientId);
      scheduleExpiry();
      attentionChanged(null);
      return request;
    },
    restore(request) {
      prune();
      if (!waiting.has(request.client_id) && Date.parse(request.asked_at) + REQUEST_TTL_MS > now().getTime()) put(request);
    },
    close() { clearTimeout(expiry); waiting.clear(); },
  };
}

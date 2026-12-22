import { isTerminalEventType } from "@prologue/sdk";
import { noteResultIds, sanitizeInternalIds } from "./internal-ids.js";
import type { RoundState } from "./prologue-node-kit.js";

/** Whose words a session's round replies in: only a reply the person reads, of a round acting through the Host's actions, can show them an id. */
export interface ReplyScope {
  readonly actions: boolean;
  readonly reader: "person" | "work";
  /** The person's own words this round: an identifier they wrote is theirs to read back. */
  task: string;
}

/** Keeps the identifiers the Host issues to the model in a round's tool results, until the round ends. */
export function watchReplyIds(state: RoundState, run: { ref: { id: string }; subscribe(listener: (event: { type: string }) => void): () => void }): void {
  const ids = new Set<string>();
  state.replyIds.set(run.ref.id, ids);
  let unsubscribe: (() => void) | undefined;
  unsubscribe = run.subscribe(event => {
    noteResultIds(ids, event as { type: string; [key: string]: unknown });
    if (isTerminalEventType(event.type)) queueMicrotask(() => { unsubscribe?.(); state.replyIds.delete(run.ref.id); });
  });
}

/** Sanitizes leaked internal identifiers inline for a person-facing reply of a round that acts through actions (`D-61` / `D18`). */
export function sanitizeRoundReply(state: RoundState, runId: string, sessionId: string, text: string): string {
  const scope = state.replyScopes.get(sessionId);
  if (!scope?.actions || scope.reader !== "person" || !text) return text;
  return sanitizeInternalIds(text, [...(state.gatewayKnown.get(sessionId) ?? []), ...(state.replyIds.get(runId) ?? [])], scope.task).text;
}

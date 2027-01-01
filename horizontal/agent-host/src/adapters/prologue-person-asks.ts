import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { handsToKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { askInQueue, type PersonAnswer, type PersonQuestion } from "../person-asks.js";
import { REJECTED_EDIT, hostNote } from "../run-prompts.js";
import { handWorkPermission } from "../review-decisions.js";
import type { AgentReviewQueue } from "../reviews.js";
import type { RoundState } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

/** Asks for a round that is going, which waits for approval meanwhile, like at any other (`askInQueue`). */
export async function askPerson({ state, queue }: { readonly state: Pick<RoundState, "activeRuns" | "personAsks">; readonly queue: AgentReviewQueue },
  owner: SessionIndex["owner"], run: AgentRunRef, question: PersonQuestion): Promise<PersonAnswer> {
  const active = state.activeRuns.get(run.run_id);
  if (!active?.signal) return { yes: false };
  return askInQueue(queue, { owner, by: { run }, signal: active.signal, assertCurrent: active.assertAuthority,
    declined: (review_id, reason) => active.steer(hostNote(REJECTED_EDIT, { source: "review-rejected", review_id, target: question.target, reason }), REJECTED_EDIT, { note: { notice: "review-declined" } }),
    tell: (review_id, asking) => { for (const hear of state.personAsks) hear(run, review_id, asking, question.document.kind); } }, question);
}

/** Whether a part of a round's work may go to another plugin or tool, and into which of its folders when nobody said (dispatch/hand-over.ts). */
export function askHandout(index: Pick<SessionIndexStore, "read">, state: Pick<RoundState, "activeRuns" | "personAsks">, queue: AgentReviewQueue): NonNullable<AgentCollaborationPort["askHandout"]> {
  // Those a round was told no for, for as long as it runs: it does not ask again.
  const refused = new WeakMap<object, Set<string>>();
  return async (run, { title, document, hands_to, lasting, later, sends }) => {
    const saved = await index.read(run.session_id), round = state.activeRuns.get(run.run_id), asked = `${handsToKey(hands_to)}${later ? ":later" : ""}`;
    if (!saved || !round || refused.get(round)?.has(asked)) return undefined;
    const { yes, decision, kept } = await askPerson({ state, queue }, saved.owner, run, { about: "hand", document, target: title, ...(lasting ? { lasting: handWorkPermission(saved.owner, hands_to), ...(document.folders || sends ? {} : { alone: true as const }), ...(sends ? { sends } : {}) } : {}) });
    if (!yes) { refused.set(round, (refused.get(round) ?? new Set()).add(asked)); return undefined; }
    // One the card did not offer was refused as the answer came (`executeRespondOne`): without one, it is the one the card showed.
    const folder = decision?.folder ?? document.folders?.chosen;
    // Without a decision of its own it was let on another card, for good (`askInQueue`): it holds as long as that does.
    return { lasting: kept === true || !decision, ...(folder ? { folder } : {}) };
  };
}

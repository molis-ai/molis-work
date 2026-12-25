import { randomUUID } from "node:crypto";
import type { AgentReviewDecisionInput, AgentReviewDocument, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { REJECTED_EDIT, hostNote } from "../run-prompts.js";
import { handWorkPermission, reviewProposalVersion, type ReviewPermission } from "../review-decisions.js";
import type { AgentReviewQueue } from "../reviews.js";
import type { RoundState } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

/** Something the Host puts to the person while a round stands still for it: before its next step, before a part of its work goes to another plugin. */
export interface PersonQuestion {
  /** What it is, in the number it is kept under and beside the round: `step`, `hand`. */
  readonly about: string;
  readonly document: AgentReviewDocument;
  /** What a yes may stand for from now on: the card offers it, and it is kept before the answer is given. */
  readonly lasting?: ReviewPermission;
  /** What a no with words is about, for the round that is told them. */
  readonly target: string;
  /** It stands now. `takeBack`: it needs nobody's word any more, which is as good as this answer. */
  standing?(takeBack: (yes: boolean) => void): Promise<void> | void;
  /** It was answered, or taken back. */
  over?(): void;
}

/** `decision`: what the person chose with their yes; none where the question was taken back as one. */
export interface PersonAnswer { readonly yes: boolean; readonly decision?: AgentReviewDecisionInput; readonly kept?: true }

/**
 * Asks in the review queue and waits for the answer: the round waits for approval meanwhile, like at any other. A stopped round, a withdrawn
 * grant and a closed queue are a no. What the round wants to do is not done here, and is checked again by whoever does it.
 */
export async function askPerson({ state, queue }: { readonly state: Pick<RoundState, "activeRuns" | "personAsks">; readonly queue: AgentReviewQueue },
  { project_id, plugin_id, install_id }: SessionIndex["owner"], run: AgentRunRef, question: PersonQuestion): Promise<PersonAnswer> {
  const active = state.activeRuns.get(run.run_id), signal = active?.signal, no: PersonAnswer = { yes: false };
  if (!active || !signal || signal.aborted) return no;
  try { active.assertAuthority(); } catch { return no; }
  const { document, lasting } = question, review_id = `${question.about}:${randomUUID()}`, owner = { kind: "agent-review" as const, project_id, plugin_id, install_id };
  let answer!: (given: PersonAnswer) => void;
  const answered = new Promise<PersonAnswer>(resolve => { answer = resolve; });
  const withdraw = () => queue.cancel(review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" });
  const takeBack = (yes: boolean) => { withdraw(); answer({ yes }); };
  const ended = () => takeBack(false);
  const request = queue.request({ review_id, reference: { owner, id: review_id, version: reviewProposalVersion({ owner, id: review_id, run, document }) }, run, project_id, plugin_id,
    kind: document.kind, document, ...(lasting ? { remember_tool: true as const } : {}), requested_at: new Date().toISOString() });
  try {
    queue.registerDecisionHandler(review_id, async (decision, commit) => {
      const receipt = await commit();
      question.over?.();
      if (decision.decision === "approve") {
        queue.consumeApproval(review_id);
        const kept = lasting && decision.remember === "permanent" && await queue.keepRule(request, lasting, receipt);
        answer({ yes: true, decision, ...(kept ? { kept } : {}) });
        return queue.settle(review_id, { ok: true });
      }
      try {
        if (decision.note?.trim()) await active.steer(hostNote(REJECTED_EDIT, { source: "review-rejected", review_id, target: question.target, reason: decision.note }), REJECTED_EDIT, { note: { notice: "review-declined" } });
      } finally { answer(no); }
      return receipt;
    }, { available: async () => () => !signal.aborted, assertApprovalCurrent: active.assertAuthority, ...(lasting ? { permission: lasting } : {}) });
  } catch (error) { withdraw(); throw error; }
  if (signal.aborted) { ended(); return no; }
  signal.addEventListener("abort", ended, { once: true });
  const tell = (asking: boolean) => { for (const hear of state.personAsks) hear(run, review_id, asking, document.kind); };
  tell(true);
  try {
    await question.standing?.(takeBack);
    return await answered;
  } finally { signal.removeEventListener("abort", ended); question.over?.(); tell(false); }
}

/** Whether a part of a round's work may go to another plugin, and into which of its folders when nobody said (dispatch/hand-over.ts). */
export function askHandout(index: Pick<SessionIndexStore, "read">, state: Pick<RoundState, "activeRuns" | "personAsks">, queue: AgentReviewQueue): NonNullable<AgentCollaborationPort["askHandout"]> {
  // The plugins a round was told no for, for as long as it runs: it does not ask again.
  const refused = new WeakMap<object, Set<string>>();
  return async (run, { title, document, hands_to, lasting }) => {
    const saved = await index.read(run.session_id), round = state.activeRuns.get(run.run_id);
    if (!saved || !round || refused.get(round)?.has(hands_to.plugin_id)) return undefined;
    const { yes, decision, kept } = await askPerson({ state, queue }, saved.owner, run, { about: "hand", document, target: title, ...(lasting ? { lasting: handWorkPermission(saved.owner, hands_to) } : {}) });
    if (!yes) { refused.set(round, (refused.get(round) ?? new Set()).add(hands_to.plugin_id)); return undefined; }
    // One the card did not offer was refused as the answer came (`executeRespondOne`): without one, it is the one the card showed.
    const folder = decision?.folder ?? document.folders?.chosen;
    return { lasting: kept === true, ...(folder ? { folder } : {}) };
  };
}

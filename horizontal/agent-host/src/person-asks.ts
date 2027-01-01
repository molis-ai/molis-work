import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentReviewDecisionInput, AgentReviewDocument, AgentReviewRequest, AgentRunRef, AgentSend, AgentSessionOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reviewProposalVersion, type ReviewPermission } from "./review-decisions.js";
import type { AgentReviewQueue } from "./reviews.js";

/** Something the Host puts to the person while what asks stands still for it: before a round's next step, before work goes to another plugin. */
export interface PersonQuestion {
  /** What it is, in the number it is kept under and beside the round: `step`, `hand`. */
  readonly about: string;
  readonly document: AgentReviewDocument;
  /** What a yes may stand for from now on: the card offers it, and it is kept before the answer is given. */
  readonly lasting?: ReviewPermission;
  /** What the card offers to let with the same lasting yes (`AgentToolOperationReviewDocument.sends`). */
  readonly sends?: readonly AgentSend[];
  /** That is all it asks: let for good on another card, it needs no word here any more. */
  readonly alone?: true;
  /** The person said yes and wants this conversation asked no more (`remember: "conversation"`): done before the answer is given. */
  noMore?(): Promise<void>;
  /** What a no with words is about, for the round that is told them. */
  readonly target: string;
  /** It stands now. `takeBack`: it needs nobody's word any more, which is as good as this answer. */
  standing?(takeBack: (yes: boolean) => void): Promise<void> | void;
  /** It was answered, or taken back. */
  over?(): void;
}

/** `decision`: what the person chose; none where the question was taken back as that answer. */
export interface PersonAnswer { readonly yes: boolean; readonly decision?: AgentReviewDecisionInput; readonly kept?: true }

/** Who stands still for it: a round, or a call of a plugin's (`operation`). It asks for as long as `signal` and `assertCurrent` let it. */
export interface Asking {
  readonly owner: Pick<AgentSessionOwner, "project_id" | "plugin_id" | "install_id">;
  readonly by: { readonly run: AgentRunRef } | { readonly operation: NonNullable<AgentReviewRequest["operation"]> };
  readonly signal: AbortSignal;
  assertCurrent(): void;
  /** Hears the person's words with a no. */
  declined?(review_id: string, note: string): Promise<unknown>;
  /** Hears that the question is put, and that it is over. */
  tell?(review_id: string, asking: boolean): void;
}

/** What waits in each queue for a yes that another card can give for good. */
interface Waiting { readonly lasting: ReviewPermission; takeBack(yes: boolean): void }
const open = new WeakMap<AgentReviewQueue, Set<Waiting>>();

/**
 * Asks in the review queue and waits for the answer. A round that is stopped, a call that is cancelled, a withdrawn grant and a closed queue are
 * a no. What was asked for is not done here, and is checked again by whoever does it.
 */
export async function askInQueue(queue: AgentReviewQueue, asking: Asking, question: PersonQuestion): Promise<PersonAnswer> {
  const { signal, by } = asking, { project_id, plugin_id, install_id } = asking.owner, no: PersonAnswer = { yes: false };
  if (signal.aborted) return no;
  try { asking.assertCurrent(); } catch { return no; }
  const { document, lasting } = question, review_id = `${question.about}:${randomUUID()}`, owner = { kind: "agent-review" as const, project_id, plugin_id, install_id }, run = "run" in by ? by.run : null;
  let answer!: (given: PersonAnswer) => void;
  const answered = new Promise<PersonAnswer>(resolve => { answer = resolve; });
  const withdraw = () => queue.cancel(review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" });
  const takeBack = (yes: boolean) => { withdraw(); answer({ yes }); };
  const ended = () => takeBack(false), waiting = lasting && question.alone && { lasting, takeBack }, others = open.get(queue) ?? new Set<Waiting>();
  open.set(queue, others);
  const request = queue.request({ review_id, reference: { owner, id: review_id, version: reviewProposalVersion({ owner, id: review_id, run, document }) }, run, ..."operation" in by ? { operation: by.operation } : {}, project_id, plugin_id,
    kind: document.kind, document, requested_at: new Date().toISOString() });
  try {
    queue.registerDecisionHandler(review_id, async (decision, commit) => {
      const receipt = await commit();
      question.over?.();
      if (decision.decision === "approve") {
        queue.consumeApproval(review_id);
        // One that could not be turned off is a yes for this time, and its card says so.
        if (decision.remember === "conversation") await question.noMore?.().catch(() => queue.rememberFailed(review_id, { code: "agent.capability_unavailable", text_key: "workbench.agent-review.error.step-pause-stays" }));
        const always = decision.remember === "permanent" || decision.remember === "sends", kept = lasting && always && await queue.keepRule(request, lasting, receipt);
        if (always && question.sends) await queue.keepSends(request, question.sends, decision.remember === "sends", receipt);
        answer({ yes: true, decision, ...(kept ? { kept } : {}) });
        if (kept) for (const other of others) if (other !== waiting && isDeepStrictEqual(other.lasting, lasting)) other.takeBack(true);
        return queue.settle(review_id, { ok: true });
      }
      try { if (decision.note?.trim()) await asking.declined?.(review_id, decision.note); } finally { answer({ yes: false, decision }); }
      return receipt;
    }, { available: async () => () => !signal.aborted, assertApprovalCurrent: () => asking.assertCurrent(), ...(lasting ? { permission: lasting } : {}), ...(question.noMore ? { asksNoMore: true as const } : {}) });
  } catch (error) { withdraw(); throw error; }
  if (signal.aborted) { ended(); return no; }
  signal.addEventListener("abort", ended, { once: true });
  asking.tell?.(review_id, true);
  if (waiting) others.add(waiting);
  try {
    await question.standing?.(takeBack);
    return await answered;
  } finally { if (waiting) others.delete(waiting); signal.removeEventListener("abort", ended); question.over?.(); asking.tell?.(review_id, false); }
}

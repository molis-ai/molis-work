import type { AgentReviewDecisionInput } from "@molis-ai/molis-work-contracts/services/agent-host";

/** One card's answer as the page sends it; the person comes from the protected entry. */
export type ReviewDecision = Omit<AgentReviewDecisionInput, "actor_id">;
export type DeckChoice = "approve" | "always" | "sends" | "files" | "no-more" | "skip" | "note" | "fix" | "later";

/** One card's answer in a round's deck (105-1b scheme D), as the page holds it; `null` is not chosen. */
export interface AgentReviewDeckPick {
  readonly review_id: string;
  readonly version: string;
  /** A later step the card of this review lists: answered with it, and `review_id` is the step. */
  readonly later_of?: string;
  readonly choice: DeckChoice | null;
  /** The person's words for `note`, or the check's errors for `fix`; sent whole, only trimmed at the ends (decision 91). */
  readonly note?: string;
  /** The folder picked on a card that asks for one; sent with a yes. */
  readonly folder?: string;
}

/**
 * What one submission of a round's deck sends to `agent.reviews.decide`. Only the cards the person answered: an unchosen card and one
 * set to 「稍后处理」 stay pending and are never sent. `batch`: the deck's answers go together as one `items` submission, which the Host saves
 * in one transaction and delivers one by one; a lasting allow rides in its item as `remember: "permanent"`. Without `batch` (one card,
 * or a Host route with no batch door) every answer is its own decision.
 */
export function agentReviewDeckDecisions(picks: readonly AgentReviewDeckPick[], batch: boolean): { items: ReviewDecision[]; singles: ReviewDecision[] } {
  const answered = picks.flatMap((pick): ReviewDecision[] => {
    if (!pick.choice || pick.choice === "later" || pick.later_of) return [];
    const note = pick.choice === "note" || pick.choice === "fix" ? (pick.note ?? "").trim() : "";
    const decision = pick.choice === "skip" || pick.choice === "note" || pick.choice === "fix" ? "reject" : "approve";
    const remember = pick.choice === "always" ? "permanent" : pick.choice === "files" || pick.choice === "sends" ? pick.choice : pick.choice === "no-more" ? "conversation" : null;
    const steps = picks.filter(({ later_of }) => later_of === pick.review_id), lets = steps.map(({ choice }) => choice === "approve" || choice === "always");
    // What is to stay allowed is said once, by the first that was let through.
    const kept = decision === "reject" ? steps.findIndex(({ choice }) => choice === "always") : -1;
    return [{ review_id: pick.review_id, version: pick.version, decision, ...(note ? { note } : {}), ...(remember ? { remember } : {}),
      ...(decision === "approve" && pick.folder ? { folder: pick.folder } : {}),
      ...(steps.length ? { later: steps.map(({ review_id, version }, index) => ({ step_id: review_id, version, decision: lets[index] ? "approve" as const : "reject" as const, ...(index === kept ? { remember: "permanent" as const } : {}) })) } : {}) }];
  });
  // A round's choices, lasting allows included, go in one submission and are saved together; a lone card goes by itself.
  return { items: batch ? answered : [], singles: batch ? [] : answered };
}

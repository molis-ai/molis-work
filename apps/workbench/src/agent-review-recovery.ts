import type { AgentReviewRecoveryView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { dateArg as date, say as readRef, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * One representation of a fixed recovery view, for any plugin's uncertain operation (batch 109-2): what the kind's own reconcile action
 * answered, and when.
 */
export function renderAgentReviewRecovery(view: AgentReviewRecoveryView, escape: (value: string) => string): string {
  const observation = view.observation;
  return `<section class="agent-review-doc" aria-label="${uiText("workbench.agent-review.recovery")}" data-review-recovery-view data-review-revision="${escape(observation?.revision ?? "")}">
    ${typeof view.message === "string" ? `<p role="status" translate="no">${escape(view.message)}</p>` : `<p role="status">${readRef(view.message)}</p>`}
    ${observation ? `<p>${escape(uiText.text("workbench.agent-review.recovery-observed", { at: date(observation.observed_at, "datetime") }))}</p>` : ""}
    <button class="mw-btn" type="button" data-review-recheck>${uiText("workbench.agent-review.recheck")}</button>
    ${view.receipt.effect_uncertain ? `<p>${uiText("workbench.agent-review.recovery-hint")}</p>
      <label class="mw-field"><span class="mw-field__label">${uiText("workbench.agent-review.recovery-reason")}</span><textarea class="mw-textarea" data-slot="textarea" data-review-recovery-reason aria-label="${uiText("workbench.agent-review.recovery-reason")}" maxlength="2000" rows="3" ${view.can_confirm_not_happened ? "" : "disabled"}></textarea></label>
      <label class="mw-check-row"><input class="mw-check" type="checkbox" data-review-recovery-confirm ${view.can_confirm_not_happened ? "" : "disabled"}>${uiText("workbench.agent-review.recovery-confirmation")}</label>
      <button class="mw-btn" type="button" data-review-confirm-not ${view.can_confirm_not_happened ? "" : "disabled"}>${uiText("workbench.agent-review.close-not-happened")}</button>` : ""}
    <p data-review-recovery-error role="alert"></p>
  </section>`;
}

import type { UiProjectReviewPort } from "@molis-ai/molis-work-contracts/platform/ui";
import { GOALS_DECISION_ACTIONS, type RetainedDecision } from "../page/decision-actions.js";
import { readAfterSave, responseFailure } from "./dom.js";

export interface ProposalHost {
  readonly projectReview?: UiProjectReviewPort;
  readonly getHash?: () => string;
  readonly clearHash?: () => void;
  /** The plan was decided: the reason half written in it is no longer a draft. */
  readonly decided: (form: HTMLFormElement) => void;
  readonly decisionReceiptContext: (form: HTMLFormElement) => unknown;
  readonly refreshBoardWithDecisionReceipt: (message: string, context: unknown) => Promise<unknown>;
}

/** Goal tree proposals and their decisions. */
export function proposalClient(host: ProposalHost) {
  const { projectReview, getHash, clearHash, decided: planDecided, decisionReceiptContext, refreshBoardWithDecisionReceipt } = host;
  const retained = new WeakMap<HTMLFormElement, RetainedDecision>();
  // The link opens Goals through the common workbench route; only Goals consumes the proposal anchor, once.
  const openProposalAnchor = () => {
    const hash = (getHash ? getHash() : location.hash).slice(1);
    const entry = hash ? document.getElementById(hash) : null;
    if (!(entry instanceof HTMLDetailsElement) || !entry.matches("[data-goal-proposal-entry]")) return;
    document.querySelector<HTMLElement>('[data-board-view-tab="list"]')?.click();
    entry.open = true;
    const heading = entry.firstElementChild;
    if (heading instanceof HTMLElement) heading.focus();
    heading?.scrollIntoView({ block: "center" });
    if (clearHash) clearHash();
    else history.replaceState(history.state, "", location.pathname + location.search);
  };
  if (document.readyState === "complete") queueMicrotask(openProposalAnchor);
  else addEventListener("load", openProposalAnchor, { once: true });

  const submitDecision = async (goalTreeDecisionForm: HTMLFormElement, submitter: HTMLButtonElement | null, decision: string | undefined) => {
    if (goalTreeDecisionForm.getAttribute("aria-busy") === "true" || goalTreeDecisionForm.dataset.writeReceipt) return;
    const buttons = [...goalTreeDecisionForm.querySelectorAll<HTMLButtonElement>('button[type="submit"]')];
    const errorBox = goalTreeDecisionForm.querySelector<HTMLElement>("[data-decision-error]");
    if (!errorBox) return;
    const values = new FormData(goalTreeDecisionForm);
    const reason = String(values.get("reason") || "").trim();
    const itemIds = values.getAll("item_id").map(String);
    const receiptContext = decisionReceiptContext(goalTreeDecisionForm);
    // The decision reason is optional (BP goals proposal decision reason optional).
    if (!itemIds.length) {
      errorBox.textContent = globalThis.t.text("goals.proposal-client.plan-has-changed-cannot-be-submitted-ask-runtime");
      errorBox.hidden = false;
      return;
    }
    if (!submitter || submitter.disabled || (decision !== "confirm" && decision !== "reject")) return;
    const reasonInput = goalTreeDecisionForm.querySelector<HTMLTextAreaElement>('textarea[name="reason"]');
    if (reasonInput) reasonInput.readOnly = true;
    const submitLabel = submitter.textContent;
    const buttonStates = buttons.map((button) => button.disabled);
    goalTreeDecisionForm.setAttribute("aria-busy", "true");
    buttons.forEach((button) => { button.disabled = true; });
    if (submitter) submitter.textContent = globalThis.t.text("goals.proposal-client.saving");
    errorBox.hidden = true;
    try {
      if (!goalTreeDecisionForm.dataset.reviewVersion || !projectReview) throw new Error(globalThis.t.text("goals.proposal-client.unavailable"));
      const key = goalTreeDecisionForm.dataset.idempotencyKey ||= crypto.randomUUID();
      const draft = { proposal_id: goalTreeDecisionForm.dataset.goalTreeProposalId, reason, idempotency_key: key,
        observed_version: goalTreeDecisionForm.dataset.reviewVersion,
        ...(decision === "confirm" ? { confirm_all_pending: true }
          : { decisions: itemIds.map(itemId => ({ item_id: itemId, decision, reason })) }) };
      const encoded = JSON.stringify(draft);
      let kept = retained.get(goalTreeDecisionForm);
      if (kept?.encoded !== encoded) {
        const res = await projectReview.request({ action: GOALS_DECISION_ACTIONS.treeDecide, request_id: key, draft });
        if (!res.ok) {
          throw responseFailure(res.body, res.status, globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision"));
        }
        const token = res.body && typeof res.body === "object" && "reference_token" in res.body
          ? (res.body as { reference_token: unknown }).reference_token
          : undefined;
        if (!goalTreeDecisionForm.isConnected) return;
        if (typeof token !== "string") throw new Error(globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision"));
        kept = { encoded, reference: token };
        retained.set(goalTreeDecisionForm, kept);
      }
      const decided = await projectReview.decide({ reference_token: kept.reference, choice_id: "apply", request_key: key });
      if (!decided.ok) {
        throw responseFailure(decided.body, decided.status, globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision"));
      }
      const body = decided.body && typeof decided.body === "object" ? decided.body as { result?: { conflict_item_ids?: readonly string[] } } : undefined;
      const result = body?.result;
      if (result?.conflict_item_ids?.length) {
        throw new Error(globalThis.t.text("goals.proposal-client.molis-work-changed-ask-runtime-update-plan-before"));
      }
      planDecided(goalTreeDecisionForm);
      if (submitter) submitter.textContent = submitLabel;
      const message = decision === "confirm"
        ? globalThis.t.text("goals.proposal-client.goal-plan-was-used-related-goals-relationships-were")
        : globalThis.t.text("goals.proposal-client.goal-plan-was-sent-back-current-goal-tree");
      await readAfterSave(goalTreeDecisionForm, errorBox, globalThis.t.text("goals.proposal-client.refresh-failed"),
        () => refreshBoardWithDecisionReceipt(message, receiptContext));
      delete goalTreeDecisionForm.dataset.idempotencyKey;
    } catch (error) {
      molisWorkRequest.show(errorBox, error, globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision-try-again"), {
        retry: () => { if (goalTreeDecisionForm.isConnected) void submitDecision(goalTreeDecisionForm, submitter, decision); },
      });
      errorBox.hidden = false;
      if (reasonInput) reasonInput.readOnly = false;
      buttons.forEach((button, index) => { button.disabled = buttonStates[index]; });
      if (submitter) submitter.textContent = submitLabel;
    } finally {
      goalTreeDecisionForm.removeAttribute("aria-busy");
    }
  };
  const submitMatchedProposal = (goalTreeDecisionForm: HTMLFormElement, event: SubmitEvent) => {
    event.preventDefault();
    const submitter = event.submitter instanceof HTMLButtonElement ? event.submitter : null;
    return submitDecision(goalTreeDecisionForm, submitter, submitter?.value);
  };
  const handleGoalProposalSubmit = (submittedForm: EventTarget | null, event: SubmitEvent) => {
    const form = submittedForm instanceof Element ? submittedForm.closest<HTMLFormElement>("[data-goal-tree-decision-form]") : null;
    return form ? submitMatchedProposal(form, event) : null;
  };
  return { handleGoalProposalSubmit };
}

import type { UiProjectReviewPort } from "@molis-ai/molis-work-contracts/platform/ui";
import { GOALS_DECISION_ACTIONS, type RetainedDecision } from "./decision-actions.js";
import { messageOf } from "./dom.js";
import type { Route } from "./types.js";

export interface ProposalHost {
  readonly route: Route;
  readonly projectReview?: UiProjectReviewPort;
  readonly getHash?: () => string;
  readonly clearHash?: () => void;
  readonly decisionReceiptContext: (form: HTMLFormElement) => unknown;
  readonly refreshBoardWithDecisionReceipt: (message: string, context: unknown) => Promise<unknown>;
}

/** Goal tree proposals and their decisions. */
export function proposalClient(host: ProposalHost) {
  const { route, projectReview, getHash, clearHash, decisionReceiptContext, refreshBoardWithDecisionReceipt } = host;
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
  const humanDecisionError = (message: string | undefined, fallback: string) => String(message || fallback);

  const submitMatchedProposal = async (goalTreeDecisionForm: HTMLFormElement, event: SubmitEvent) => {
    event.preventDefault();
    const submitter = event.submitter instanceof HTMLButtonElement ? event.submitter : null, decision = submitter?.value;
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
    const submitLabel = submitter?.textContent ?? null;
    const buttonStates = buttons.map((button) => button.disabled);
    buttons.forEach((button) => { button.disabled = true; });
    if (submitter) submitter.textContent = globalThis.t.text("goals.proposal-client.saving");
    errorBox.hidden = true;
    try {
      if (!goalTreeDecisionForm.dataset.reviewVersion) throw new Error(globalThis.t.text("goals.proposal-client.molis-work-changed-ask-runtime-update-plan-before"));
      const key = goalTreeDecisionForm.dataset.idempotencyKey ||= crypto.randomUUID();
      const draft = { proposal_id: goalTreeDecisionForm.dataset.goalTreeProposalId, reason, idempotency_key: key,
        observed_version: goalTreeDecisionForm.dataset.reviewVersion,
        ...(decision === "confirm" ? { confirm_all_pending: true }
          : { decisions: itemIds.map(itemId => ({ item_id: itemId, decision, reason })) }) };
      const encoded = JSON.stringify(draft);
      let kept = retained.get(goalTreeDecisionForm);
      let result: { conflict_item_ids?: readonly string[] } | undefined;
      if (projectReview) {
        if (kept?.encoded !== encoded) {
          const res = await projectReview.request({ action: GOALS_DECISION_ACTIONS.treeDecide, request_id: key, draft });
          if (!res.ok) {
            const msg = res.body && typeof res.body === "object" && "error" in res.body ? String((res.body as { error?: unknown }).error || "") : "";
            throw new Error(msg || globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision"));
          }
          const token = res.body && typeof res.body === "object" && "reference_token" in res.body
            ? (res.body as { reference_token: unknown }).reference_token
            : undefined;
          if (!goalTreeDecisionForm.isConnected) return;
          if (typeof token !== "string") throw new Error(globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision"));
          kept = { encoded, reference: token };
          retained.set(goalTreeDecisionForm, kept);
        }
        const decided = await projectReview.decide({ reference_token: String(kept.reference), choice_id: "apply", request_key: key });
        if (!decided.ok) {
          const msg = decided.body && typeof decided.body === "object" && "error" in decided.body ? String((decided.body as { error?: unknown }).error || "") : "";
          throw new Error(msg || globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision"));
        }
        const body = decided.body && typeof decided.body === "object" ? decided.body as { result?: { conflict_item_ids?: readonly string[] } } : undefined;
        result = body?.result;
      } else {
        if (kept?.encoded !== encoded) {
          const { reference } = await molisWorkRequest<{ reference: unknown }>(route("/api/project-approvals/request"), { method: "POST",
            body: { action: GOALS_DECISION_ACTIONS.treeDecide, request_id: key, draft } });
          if (!goalTreeDecisionForm.isConnected) return;
          kept = { encoded, reference };
          retained.set(goalTreeDecisionForm, kept);
        }
        ({ result } = await molisWorkRequest<{ result?: { conflict_item_ids?: readonly string[] } }>(route("/api/project-approvals/decide"), { method: "POST",
          body: { reference: kept.reference, choice_id: "apply", request_key: key },
          fallback: globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision") }));
      }
      if (result?.conflict_item_ids?.length) {
        throw new Error(globalThis.t.text("goals.proposal-client.molis-work-changed-ask-runtime-update-plan-before"));
      }
      await refreshBoardWithDecisionReceipt(
        decision === "confirm" ? globalThis.t.text("goals.proposal-client.goal-plan-was-used-related-goals-relationships-were") : globalThis.t.text("goals.proposal-client.goal-plan-was-sent-back-current-goal-tree"),
        receiptContext,
      );
      delete goalTreeDecisionForm.dataset.idempotencyKey;
    } catch (error) {
      errorBox.textContent = humanDecisionError(messageOf(error), globalThis.t.text("goals.proposal-client.could-not-submit-plan-decision-try-again"));
      errorBox.hidden = false;
      buttons.forEach((button, index) => { button.disabled = buttonStates[index]; });
      if (submitter) submitter.textContent = submitLabel;
    }
  };
  const handleGoalProposalSubmit = (submittedForm: EventTarget | null, event: SubmitEvent) => {
    const form = submittedForm instanceof Element ? submittedForm.closest<HTMLFormElement>("[data-goal-tree-decision-form]") : null;
    return form ? submitMatchedProposal(form, event) : null;
  };
  return { handleGoalProposalSubmit, humanDecisionError };
}

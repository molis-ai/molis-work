import { type GoalsDecisionPresentationPrimitives, createGoalsDecisionPresentation } from "./decision-ui.js";
import { t as uiText, format, say, storedTextRefOf } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalTreeGoalCreatePayload, GoalTreeProposalRecord } from "./contract/governance-collaboration.js";
import { goalRelationLabel } from "./relation-ui.js";
import { GOALS_PLUGIN_ID } from "./identity.js";
import { goalTreeProposalNeedsDecision } from "./decision-ui.js";

export interface GoalsProposalView {
  goals: Array<{ goal: { goal_id: string; title: string } }>;
  archived_goals: Array<{ goal: { goal_id: string; title: string } }>;
  events: Array<{ object_id: string; type: string; at: string }>;
  snapshot?: {
    goals?: ReadonlyArray<{ goal_id: string }>;
    relations?: ReadonlyArray<{ from_goal_id?: string; to_goal_id?: string; type?: string; state?: string }>;
  };
}
export interface GoalsProposalUiPrimitives extends GoalsDecisionPresentationPrimitives {
  icon(name: "tree" | "chevron-down" | "blocked" | "check"): string;
  proposalReviewVersion(proposalId: string): string;
  renderList(values: string[], empty: string): string;
}

import { findGoalView } from "./decision-ui.js";
export { allGoalViews } from "./decision-ui.js";
export { findGoalView };

export function createGoalsProposalPresentation(readText: GoalsProposalUiPrimitives["translate"]) {
function proposedGoalName(
  value: unknown,
  view: GoalsProposalView,
  proposal?: GoalTreeProposalRecord,
): string {
  const goalId = String(value ?? "");
  if (!goalId) return uiText.text("goals.proposal-presentation.unspecified-goal");
  const proposed = proposal?.items
    .filter((item) => item.kind === "goal")
    .map((item) => item.payload)
    .find((goal) => String(goal.goal_id ?? "") === goalId);
  if (proposed?.title) return String(proposed.title);
  return findGoalView(view, goalId)?.goal.title ?? goalId;
}

/** One relation per item: its payload is the relation. */
function goalTreeRelationPayloads(payload: Record<string, unknown>): Record<string, unknown>[] {
  return [payload];
}

function goalTreeProposalItemCopy(
  item: GoalTreeProposalRecord["items"][number],
  view: GoalsProposalView,
  proposal: GoalTreeProposalRecord,
): { title: string; detail: string; facts: string[] } {
  const payload = item.payload;
  // What the assistant left out is said, not hidden (BP goals proposal provenance).
  const unstated = [
    ...(item.reason.trim() ? [] : [uiText.text("goals.proposal-presentation.no-reason")]),
    ...(item.source_refs.length ? [] : [uiText.text("goals.proposal-presentation.no-source")]),
  ];
  const operation = item.operation === "create" ? uiText.text("goals.proposal-presentation.add") : uiText.text("goals.proposal-presentation.stop-using");
  if (item.kind === "goal") {
    const goal = payload;
    const title = String(goal.title ?? proposedGoalName(goal.goal_id, view));
    const outcome = String(goal.outcome ?? "").trim();
    const why = String(goal.why ?? "").trim();
    return {
      title: readText("goals.proposal-presentation.operation-goal-title", { operation, title }),
      detail: outcome || item.reason,
      facts: [
        ...(why ? [uiText.text("goals.proposal-presentation.why-why", { why })] : []),
        ...(outcome ? [uiText.text("goals.proposal-presentation.outcome-outcome", { outcome })] : []),
        ...unstated,
      ],
    };
  }
  const relations = goalTreeRelationPayloads(payload);
  const facts = relations.map((relation) => {
    const from = proposedGoalName(relation.from_goal_id, view, proposal);
    const to = proposedGoalName(relation.to_goal_id, view, proposal);
    const relationLabel = goalRelationLabel(String(relation.type ?? ""), "out") ?? uiText.text("goals.proposal-presentation.create-relation");
    return readText("goals.proposal-presentation.from-relation-to", { from, relation: relationLabel, to });
  });
  return {
    title: uiText.text("goals.proposal-presentation.operation-count-goal-relationships", { operation, count: facts.length || 1 }),
    detail: item.reason,
    facts: [...facts, ...unstated],
  };
}
return { proposedGoalName, goalTreeRelationPayloads, goalTreeProposalItemCopy };
}

function renderProposalList(primitives: GoalsProposalUiPrimitives, proposals: readonly GoalTreeProposalRecord[], view: GoalsProposalView): string {
  const { escapeHtml } = primitives;
  const { renderGoalTreeProposalDecision } = createProposalRenderer(primitives);
  const pending = proposals.filter(goalTreeProposalNeedsDecision);
  return pending.length ? `<section data-goal-proposals aria-label="${uiText("goals.proposal-ui.needs-decision")}"><h2>${uiText("goals.proposal-ui.needs-decision")}</h2>${pending.map(proposal =>
    `<details class="decision-details" id="${escapeHtml(proposal.proposal_id)}" data-persist-open="${escapeHtml(proposal.proposal_id)}" data-goal-proposal-entry><summary>${escapeHtml(proposal.summary)}</summary>${renderGoalTreeProposalDecision(proposal, view)}</details>`).join("")}</section>` : "";
}

export function createProposalRenderer(primitives: GoalsProposalUiPrimitives) {
const { translate: readText, escapeHtml, icon } = primitives;
const { renderNewDecisionBadge, renderDecisionGuidance, renderDecisionScenario, proposedGoalNextStage } = createGoalsDecisionPresentation(primitives);
const { proposedGoalName, goalTreeRelationPayloads, goalTreeProposalItemCopy } = createGoalsProposalPresentation(readText);
function goalTreeRelationScenario(
  item: GoalTreeProposalRecord["items"][number],
  view: GoalsProposalView,
  proposal: GoalTreeProposalRecord,
  subjectGoalId?: string,
): string | null {
  const relation = goalTreeRelationPayloads(item.payload)[0];
  if (!relation) return null;
  const fromGoalId = String(relation.from_goal_id ?? "");
  const from = proposedGoalName(relation.from_goal_id, view, proposal);
  const to = proposedGoalName(relation.to_goal_id, view, proposal);
  const type = String(relation.type ?? "");
  if (item.operation === "deactivate") {
    if (type === "part_of") return uiText.text("goals.proposal-ui.remove-parent", { child: from, parent: to });
    if (type === "depends_on") return uiText.text("goals.proposal-ui.remove-dependency", { goal: from, dependency: to });
    return uiText.text("goals.proposal-ui.remove-relationship", { from, to });
  }
  if (type === "part_of") {
    if (subjectGoalId && fromGoalId === subjectGoalId) {
      return uiText.text("goals.proposal-ui.becomes-child-parent", { parent: to });
    }
    return uiText.text("goals.proposal-ui.goal-child-becomes-child-parent", { child: from, parent: to });
  }
  if (type === "depends_on") {
    if (subjectGoalId && fromGoalId === subjectGoalId) {
      return uiText.text("goals.proposal-ui.waits-dependency-finish-first", { dependency: to });
    }
    return uiText.text("goals.proposal-ui.goal-goal-waits-dependency-finish-first", { goal: from, dependency: to });
  }
  const relationLabel = goalRelationLabel(type, "out") ?? uiText.text("goals.proposal-ui.create-relation");
  return uiText.text("goals.proposal-ui.goal-get-relation-relationship", { from, to, relation: relationLabel });
}

function renderGoalTreeProposalScenario(
  proposal: GoalTreeProposalRecord,
  view: GoalsProposalView,
  items: GoalTreeProposalRecord["items"],
): string {
  const goalItem = items.find((item) => item.kind === "goal");
  const relationItem = items.find((item) => item.kind === "relation");
  const goal = goalItem ? goalItem.payload : null;
  const goalTitle = goal
    ? String(goal.title ?? proposedGoalName(goal.goal_id, view, proposal))
    : proposedGoalName(relationItem ? goalTreeRelationPayloads(relationItem.payload)[0]?.from_goal_id : proposal.root_goal_id, view, proposal);
  const goalId = goal ? String(goal.goal_id ?? "") : "";
  const goalEffect = goalItem
    ? uiText.text("goals.proposal-ui.goal-title-added", { title: goalTitle })
    : uiText.text("goals.proposal-ui.goal-title-has-its-relationships-updated-proposed", { title: goalTitle });
  const relationEffect = relationItem
    ? goalTreeRelationScenario(relationItem, view, proposal, goalId)
    : uiText.text("goals.proposal-ui.proposal-does-not-automatically-change-goal-title-ownership", { title: goalTitle });
  const nextStage = goal ? proposedGoalNextStage() : uiText.text("goals.proposal-ui.whether-existing-goals-can-start-still-depends-their");
  return renderDecisionScenario({
    confirmLabel: uiText.text("goals.proposal-ui.if-apply"),
    confirmEffect: [goalEffect, relationEffect, nextStage].filter(Boolean).join(" "),
    rejectLabel: uiText.text("goals.proposal-ui.if-send-back"),
    rejectEffect: uiText.text("goals.proposal-ui.none-goal-relationship-changes-above-written-current-goal"),
  });
}

function renderGoalTreeProposalDecision(proposal: GoalTreeProposalRecord, view: GoalsProposalView): string {
  const undecidedItems = proposal.items.filter((item) => item.state === "pending" || item.state === "conflict");
  const issuesByItem = new Map<string, Array<{ message: string; recovery: string }>>();
  for (const item of undecidedItems) {
    if (item.state !== "conflict") continue;
    const conflict = item.conflict;
    const words = storedTextRefOf(conflict?.message_text, GOALS_PLUGIN_ID);
    issuesByItem.set(item.item_id, [{
      message: words ? say.text(words) : uiText.text("goals.proposal-ui.some-parts-proposal-still-cannot-be-written-safely"),
      recovery: uiText.text("goals.proposal-ui.current-goal-tree-stays-unchanged-runtime-will-revise"),
    }]);
  }
  const invalidItemCount = issuesByItem.size;
  const actionableItems = undecidedItems.filter((item) => item.state === "pending" && !issuesByItem.has(item.item_id));
  const conflictCount = undecidedItems.filter((item) => item.state === "conflict").length;
  const problemItems = undecidedItems.filter((item) => item.state === "conflict" || issuesByItem.has(item.item_id));
  const otherItems = undecidedItems.filter((item) => !problemItems.includes(item));
  const problemCount = problemItems.length;
  const contractItem = undecidedItems.find((item) =>
    item.kind === "goal" && String(item.payload.goal_id ?? "") === String(proposal.root_goal_id ?? ""),
  ) ?? undecidedItems.find((item) => item.kind === "goal");
  const contractPayload = contractItem ? contractItem.payload : null;
  const proposedTitle = String(contractPayload?.title ?? findGoalView(view, proposal.root_goal_id)?.goal.title ?? uiText.text("goals.proposal-ui.goal-plan"));
  const proposedOutcome = String(contractPayload?.outcome ?? proposal.summary).trim();
  // The summary names one goal. A decision covers the whole plan, so show every remaining goal's own requirements.
  const requirementSections = undecidedItems.map(item => {
    if (item.kind !== "goal") return "";
    const { title, requirements } = item.payload as GoalTreeGoalCreatePayload;
    if (!Array.isArray(requirements) || !requirements.length) return "";
    const heading = proposal.items.length === 1 ? uiText("goals.proposal-ui.completion-requirement") : escapeHtml(title);
    const rows = requirements.map(requirement => `<li><strong>${escapeHtml(requirement.statement)}</strong>${requirement.human_decision_required ? `<small>${uiText("goals.proposal-ui.needs-user-acceptance")}</small>` : ""}</li>`).join("");
    return `<section class="goal-tree-proposal-acceptance"><h4>${heading}</h4><ol>${rows}</ol></section>`;
  }).join("");
  const semanticItemCopies = new Map(
    proposal.items.map((item) => [item.item_id, goalTreeProposalItemCopy(item, view, proposal)]),
  );
  const prefilledRejectReason = [...new Set(problemItems.flatMap((item) => {
    const title = semanticItemCopies.get(item.item_id)?.title ?? "";
    const issues = issuesByItem.get(item.item_id) ?? [];
    return issues
      .map((issue) => issue.message)
      .filter(Boolean)
      .map((message) => title ? uiText.text("common.punctuation.label-value", { label: title, value: message }) : message);
  }))].join("\n");
  const narrative = proposal.narrative;
  // A part the proposer left out has no row.
  const fact = (label: string, value: string) => value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : "";
  const narrativeSummary = narrative
    ? `<section class="goal-tree-proposal-narrative" aria-label="${uiText("goals.proposal-ui.change-note")}">
        <h4>${uiText("goals.proposal-ui.what-problem-does-change-set-solve")}</h4>
        <dl>
          ${fact(uiText("goals.proposal-ui.why-change-now"), escapeHtml(narrative.why_now ?? ""))}
          ${fact(uiText("goals.proposal-ui.what-no-longer-works-current-goal-tree"), escapeHtml(narrative.problem ?? ""))}
          ${fact(uiText("goals.proposal-ui.main-path-after-change"), narrative.main_path ? `<ol>${narrative.main_path.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>` : "")}
          ${fact(uiText("goals.proposal-ui.expected-effect"), escapeHtml(narrative.expected_effect ?? ""))}
          ${fact(uiText("goals.proposal-ui.what-change-does-not-alter"), narrative.non_goals ? `<ul>${narrative.non_goals.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "")}
        </dl>
      </section>`
    : "";
  const renderItemRow = (item: GoalTreeProposalRecord["items"][number]): string => {
    const copy = goalTreeProposalItemCopy(item, view, proposal);
    const explanation = item.explanation;
    const dependencyLabels = (explanation?.depends_on_item_ids ?? []).map((itemId) =>
      semanticItemCopies.get(itemId)?.title ?? itemId);
    const semanticExplanation = `<dl class="goal-tree-proposal-item-explanation">
      ${fact(uiText("goals.proposal-ui.problem-addressed"), escapeHtml(explanation?.problem ?? item.reason))}
      ${fact(uiText("goals.proposal-ui.what-changes"), escapeHtml(explanation?.expected_effect ?? ""))}
      ${fact(uiText("goals.proposal-ui.what-stays-unchanged"), (explanation?.non_goals ?? []).map(escapeHtml).join("<br>"))}
      ${fact(uiText("goals.proposal-ui.related-changes"), dependencyLabels.length ? format.list(dependencyLabels) : "")}
    </dl>`;
    const issueCopy = issuesByItem.get(item.item_id) ?? [];
    const blocked = item.state === "conflict" || issueCopy.length > 0;
    return `<li class="goal-tree-proposal-item${item.state === "conflict" ? " is-conflict" : ""}${issueCopy.length ? " is-invalid" : ""}">
      <input type="hidden" name="item_id" value="${escapeHtml(item.item_id)}">
      <span>${icon(blocked ? "blocked" : "check")}</span><div><strong>${escapeHtml(copy.title)}</strong><small>${escapeHtml(copy.detail)}</small>${semanticExplanation}${copy.facts.length ? `<ul class="goal-tree-proposal-item-facts">${copy.facts.map((fact) => `<li>${escapeHtml(fact)}</li>`).join("")}</ul>` : ""}${issueCopy.length ? `<div class="goal-tree-proposal-item-error"><strong>${uiText("goals.proposal-ui.item-cannot-be-applied-yet")}</strong>${issueCopy.map((issue) => `<p>${escapeHtml(issue.message)} ${escapeHtml(issue.recovery)}</p>`).join("")}</div>` : ""}</div>
    </li>`;
  };
  const itemRows = undecidedItems.map(renderItemRow).join("");
  const problemRows = problemItems.map(renderItemRow).join("");
  const otherRows = otherItems.map(renderItemRow).join("");
  const conflictMessage = conflictCount
    ? `<p class="goal-tree-proposal-conflict" role="status">${uiText("goals.proposal-ui.count-item-s-no-longer-match-current-molis", { count: conflictCount })}</p>`
    : "";
  const invalidHeading = uiText.text("goals.proposal-ui.proposal-has-count-item-s-that-need-correction", { count: invalidItemCount });
  const invalidSummary = uiText.text("goals.proposal-ui.some-content-does-not-meet-molis-work-s");
  const invalidWhy = uiText.text("goals.proposal-ui.some-parts-proposal-still-cannot-be-written-safely");
  const invalidBasis = uiText.text("goals.proposal-ui.count-item-s-cannot-be-written-sending-proposal", { count: invalidItemCount });
  const invalidMessage = invalidItemCount
    ? `<section class="goal-tree-proposal-readiness" role="alert"><div>${icon("blocked")}</div><div><h4>${uiText("goals.proposal-ui.proposal-cannot-be-applied-yet")}</h4><p>${invalidSummary}</p><strong>${uiText("goals.proposal-ui.what-do-now-select-return-correction-return-reason")}</strong></div></section>`
    : "";
  // One primary per form: using the plan when it can be used, otherwise sending it back for correction, which is then what to do.
  const partial = proposal.state === "partially_applied";
  const confirmable = !partial && !problemCount && actionableItems.length > 0;
  return `<form class="decision-record goal-tree-proposal-decision" data-goal-tree-decision-form data-live-form="goal-tree-${escapeHtml(proposal.proposal_id)}" data-goal-tree-proposal-id="${escapeHtml(proposal.proposal_id)}" data-review-version="${escapeHtml(primitives.proposalReviewVersion(proposal.proposal_id))}" data-has-system-issues="${problemCount ? "true" : "false"}" novalidate>
    <header class="decision-record-heading"><span class="decision-kind">${icon("tree")} ${uiText("goals.proposal-ui.goal-summary")}${renderNewDecisionBadge(proposal.created_at, view, "goalTree", proposal.proposal_id)}</span><details class="decision-record-tech"><summary>${uiText("goals.proposal-ui.record-details")}</summary><small>${uiText("goals.proposal-ui.plan-version-version", { version: proposal.version })} · ${escapeHtml(proposal.proposal_id)}</small></details></header>
    <div class="decision-record-body"><h3>${partial ? uiText("goals.proposal-ui.review-remaining") : invalidItemCount ? invalidHeading : uiText("goals.proposal-ui.use-goal-plan-send-back-changes")}</h3><p>${partial ? uiText("goals.proposal-ui.return-remaining-note") : invalidItemCount ? uiText("goals.proposal-ui.can-still-review-rest-proposal-but-cannot-be") : uiText("goals.proposal-ui.runtime-has-organized-goal-completion-conditions-relationship-ch")}</p>
      <div class="goal-tree-proposal-summary"><small>${uiText("goals.proposal-ui.goal-ready-approval")}</small><strong>${escapeHtml(proposedTitle)}</strong><p>${escapeHtml(proposedOutcome)}</p></div>
      ${narrativeSummary}
      ${partial ? "" : invalidMessage}
      ${partial ? "" : renderDecisionGuidance({
        whyNow: invalidItemCount
          ? invalidWhy
          : uiText.text("goals.proposal-ui.goal-fully-organized-remaining-step-confirm-that-plan"),
        recommendation: invalidItemCount ? uiText.text("goals.proposal-ui.return-correction") : null,
        recommendationBasis: invalidItemCount ? invalidBasis : undefined,
        insufficient: uiText.text("goals.proposal-ui.only-can-decide-whether-plan-matches-intent"),
        consequences: invalidItemCount
          ? [
              { choice: uiText.text("goals.proposal-ui.return-correction"), effect: uiText.text("goals.proposal-ui.current-goal-tree-stays-unchanged-rejection-reason-prefilled") },
              { choice: uiText.text("goals.proposal-ui.apply-full-proposal-currently-unavailable"), effect: uiText.text("goals.proposal-ui.system-will-not-write-any-changes-until-proposal") },
            ]
          : [
              { choice: uiText.text("goals.proposal-ui.use-whole-plan"), effect: uiText.text("goals.proposal-ui.listed-goal-relationship-changes-take-effect-together-goal") },
              { choice: uiText.text("goals.proposal-ui.send-back-changes"), effect: uiText.text("goals.proposal-ui.current-goal-tree-stays-unchanged-runtime-will-revise") },
            ],
      })}${confirmable ? renderGoalTreeProposalScenario(proposal, view, undecidedItems) : ""}
    </div>
    ${problemCount
      ? `<details class="decision-details goal-tree-proposal-changes" open><summary><span>${uiText("goals.proposal-ui.handle-these-count-item-s-first", { count: problemCount })}<small>${uiText("goals.proposal-ui.choose-option-have-runtime-complete-item")}</small></span>${icon("chevron-down")}</summary><ol>${problemRows}</ol>${conflictMessage}</details>${otherItems.length ? `<details class="decision-details goal-tree-proposal-changes"><summary><span>${uiText("goals.proposal-ui.view-other-count-change-s", { count: otherItems.length })}<small>${uiText("goals.proposal-ui.no-action-needed-these-items-right-now")}</small></span>${icon("chevron-down")}</summary><ol>${otherRows}</ol></details>` : ""}`
      : `<details class="decision-details goal-tree-proposal-changes"><summary><span>${partial ? uiText("goals.proposal-ui.review-remaining") : uiText("goals.proposal-ui.view-count-count-will-apply", { count: undecidedItems.length })}<small>${uiText("goals.proposal-ui.expand-review-each-change")}</small></span>${icon("chevron-down")}</summary><ol>${itemRows}</ol></details>`}
    ${requirementSections ? `<details class="decision-details"><summary>${uiText("goals.proposal-ui.view-completion-requirements")}${icon("chevron-down")}</summary><div class="goal-tree-proposal-details">${requirementSections}</div></details>` : ""}
    ${problemCount
      ? `<label class="decision-reason"><span>${uiText("goals.proposal-ui.decision-reason-revision-note")}${uiText.text("common.punctuation.in-parens", { value: uiText("goals.proposal-ui.optional") })}</span><textarea name="reason" rows="3" placeholder="${uiText("goals.proposal-ui.prefilled-issues-below-submit-rewrite")}">${escapeHtml(prefilledRejectReason)}</textarea></label>`
      : `<label class="decision-reason"><span>${uiText("goals.proposal-ui.decision-reason-revision-note")}${uiText.text("common.punctuation.in-parens", { value: uiText("goals.proposal-ui.optional") })}</span><textarea name="reason" rows="3" placeholder="${uiText("goals.proposal-ui.when-using-say-why-plan-accurate-when-sending")}"></textarea></label>`}
    <p class="form-error" data-decision-error role="alert" hidden></p>
    <footer class="decision-actions"><button class="mw-btn ${confirmable ? "mw-btn--secondary" : "mw-btn--primary"}" type="submit" name="decision" value="reject">${partial ? uiText("goals.decision.return-undecided-items") : problemCount ? uiText("goals.proposal-ui.return-correction") : uiText("goals.proposal-ui.send-back-changes")}</button><button class="mw-btn ${confirmable ? "mw-btn--primary" : "mw-btn--secondary"}" type="submit" name="decision" value="confirm"${confirmable ? "" : ` disabled aria-disabled="true"`}>${partial ? uiText("goals.proposal-ui.apply-full-proposal-currently-unavailable") : invalidItemCount ? uiText("goals.proposal-ui.update-conflicting-items-first") : uiText("goals.proposal-ui.use-whole-plan")}</button></footer>
  </form>`;
}
return { renderGoalTreeProposalDecision, renderGoalTreeProposalList: (proposals: readonly GoalTreeProposalRecord[], view: GoalsProposalView) => renderProposalList(primitives, proposals, view) };
}

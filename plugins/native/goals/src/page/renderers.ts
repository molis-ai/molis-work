import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { GOAL_DISPLAY_STATUSES } from "../action-presentation.js";
import type { GoalsDocumentView as WebGoalView } from "../document-view.js";
import { createGoalStateExplainer } from "../goal-state-explanation.js";
import { sortGoalTreeItems } from "../tree-order.js";
import { createFocusSections } from "./focus-sections.js";
import type { GoalsPageView } from "./view.js";
import type { GoalsPagePorts } from "./ports.js";
import { createTreeRenderer } from "../tree-ui.js";
import { createPolicyRenderer } from "../policy-ui.js";
import { createProposalRenderer } from "../proposal-ui.js";
import { createRelationRenderer } from "../relation-ui.js";
import { createContextRenderer } from "../context-ui.js";
import { createMomentumRenderer } from "../momentum-ui.js";
import { createStatusRenderer } from "../status-ui.js";

/** Build the renderers for the current frame and its locale. */
export function createGoalsRenderers<TView extends GoalsPageView>(
  ports: Pick<GoalsPagePorts<TView>, "readText" | "currentLocale" | "renderList" | "renderReference" | "proposalReviewVersion">,
) {
  const { readText, currentLocale, renderList } = ports;
  const { sectionHeading, subsectionHeading, renderFocusSectionDeck } = createFocusSections({ readText, escapeHtml });
  const { renderGoalTreeProposalDecision, renderGoalTreeProposalList } = createProposalRenderer({ proposalReviewVersion: ports.proposalReviewVersion, translate: readText, escapeHtml, icon, renderList });
  const { explainWorkState, explainParentCompletion } = createGoalStateExplainer(readText);
  function renderReference(value: string, label = value): string {
    return ports.renderReference(value, label);
  }

  const { renderStatus, renderActionStatus, renderVisibleGoalStatus, visibleGoalStatusIcon } = createStatusRenderer({ translate: readText, escapeHtml, icon });

  function sortGoals(items: WebGoalView[]): WebGoalView[] {
    return sortGoalTreeItems(items);
  }

  const goalsTreeRenderer = createTreeRenderer({
    translate: readText, escapeHtml, icon, presentationLocale: currentLocale,
    renderStatus, renderActionStatus, renderVisibleGoalStatus, displayStatuses: GOAL_DISPLAY_STATUSES,
  });
  const { renderGoalMomentum, renderMomentumPlaceholder, renderGoalKanban } = createMomentumRenderer({
    translate: readText, escapeHtml, currentLocale, icon, renderVisibleGoalStatus,
  });
  const goalsRelationRenderer = createRelationRenderer({ translate: readText, escapeHtml, icon });

  function renderRelations(item: WebGoalView, view: TView, editable = true): string {
    return goalsRelationRenderer.renderRelations(item, view, editable);
  }

  const { renderChildProgress, renderContractCoverage } = createContextRenderer({
    translate: readText, escapeHtml, icon, currentLocale,
    subsectionHeading, explainWorkState, explainParentCompletion,
  });
  const { renderPolicyEditor } = createPolicyRenderer({ escapeHtml, icon });

  return {
    sectionHeading, renderFocusSectionDeck, renderGoalTreeProposalDecision, renderGoalTreeProposalList, explainWorkState, renderReference,
    renderStatus, renderVisibleGoalStatus, visibleGoalStatusIcon, sortGoals, goalsTreeRenderer,
    renderGoalMomentum, renderMomentumPlaceholder, renderGoalKanban, renderRelations, renderChildProgress, renderContractCoverage,
    renderPolicyEditor,
  };
}

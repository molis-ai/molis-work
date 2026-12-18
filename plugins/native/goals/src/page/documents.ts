import { t as uiText, escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { buildDecisionGroups, countGoalDecisions } from "../decision-groups.js";
import type { GoalsDocumentView as WebGoalView } from "../document-view.js";
import { buildGoalsNavigationItems } from "../navigation-model.js";
import { findGoalTreeItem, goalWorkSatisfied, partOfChildViews } from "../tree-presentation.js";
import { sortGoalTreeItems } from "../tree-order.js";
import { createDocumentRenderer } from "../document-ui.js";
import { createDialogsRenderer } from "../dialogs-ui.js";
import { createFactorsRenderer } from "../factors-ui.js";
import { createGoalsFragmentRenderer } from "./fragments.js";
import { renderGoalInputsHtml } from "./inputs.js";
import type { GoalsPagePorts } from "./ports.js";
import type { createGoalsRenderers } from "./renderers.js";
import type { GoalsPageView } from "./view.js";

/** A Goal's document, its fragments and dialogs, composed from the Goals owners' renderers. */
export function createGoalsDocuments<TView extends GoalsPageView>(
  ports: Pick<GoalsPagePorts<TView>, "readText" | "formatDate" | "prefixLocalLinks" | "creatableKinds" | "eventReviewVersion">
    & { goals: ReturnType<typeof createGoalsRenderers<TView>> },
) {
  const { readText, formatDate, prefixLocalLinks, goals, creatableKinds } = ports;
  const {
    sectionHeading, renderFocusSectionDeck, renderGoalTreeProposalDecision, renderReference,
    renderStatus, renderVisibleGoalStatus, visibleGoalStatusIcon,
    renderGoalMomentum, renderGoalKanban, renderRelations, renderChildProgress, renderContractCoverage, renderPolicyEditor,
  } = goals;

  function clientData(view: TView) {
    const summarize = (items: WebGoalView[]) => buildGoalsNavigationItems(
      items, goalId => partOfChildViews(goalId, view), visibleGoalStatusIcon,
    );
    return {
      snapshot: {
        board: { project_id: view.snapshot.board.project_id },
        cursor: view.snapshot.cursor,
      },
      project: view.project,
      active_goal_id: view.active_goal_id,
      goals: summarize(view.goals),
      archived_goals: summarize(view.archived_goals),
      trashed_goals: summarize(view.trashed_goals),
    };
  }
  const dataJson = (view: TView): string => JSON.stringify(clientData(view)).replaceAll("<", "\\u003c");

  const goalsFactorsRenderer = createFactorsRenderer({ translate: readText, escapeHtml, icon, renderFocusSectionDeck });

  function renderGoalFactors(item: WebGoalView, view: TView): string {
    return goalsFactorsRenderer(item, {
      relationsHtml: renderRelations(item, view, Boolean(item.event_document?.state.owner)),
      policyHtml: renderPolicyEditor(item),
    });
  }

  const goalsDocumentRenderer = createDocumentRenderer({
    eventReviewVersion: ports.eventReviewVersion,
    translate: readText, escapeHtml, icon, formatDate, renderVisibleGoalStatus, renderStatus, sectionHeading,
  });

  const { renderTrashGoalDocument } = goalsDocumentRenderer;

  /** The Goal's inputs, followed and fixed, in one list with one 「加输入」 (goal-inputs-html.ts). */
  function renderInputBindingsHtml(item: WebGoalView, view: TView): string {
    return renderGoalInputsHtml(item, { readText, escapeHtml, renderReference }, creatableKinds(view));
  }

  function renderGoalDecisionHtml(item: WebGoalView, view: TView): string {
    const group = buildDecisionGroups(view).find((entry) => entry.item?.goal.goal_id === item.goal.goal_id);
    if (!group?.goalTreeProposals.length) return "";
    return group.goalTreeProposals.map((proposal) => renderGoalTreeProposalDecision(proposal, view)).join("");
  }

  /** Where the Goal sits: the Goal it is part of and the Goals part of it, so the document can go up and down the tree in place. */
  function goalPlace(item: WebGoalView, view: TView) {
    const up = item.relations.find((relation) => relation.type === "part_of" && relation.state === "active" && relation.from_goal_id === item.goal.goal_id);
    const parent = up ? findGoalTreeItem(view, up.to_goal_id) : null;
    const children = sortGoalTreeItems(partOfChildViews(item.goal.goal_id, view)).map((child) => ({
      goal_id: child.goal.goal_id, title: child.goal.title, status_html: renderVisibleGoalStatus(child),
      done: goalWorkSatisfied(child) || child.display_status === "cancelled" || Boolean(child.goal.archived_at),
    }));
    return { parent: parent ? { goal_id: parent.goal.goal_id, title: parent.goal.title } : null, children };
  }

  function renderGoalDocument(item: WebGoalView, view: TView, selected: boolean): string {
    return goalsDocumentRenderer.renderGoalDocument(item, {
      ...goalPlace(item, view),
      activeGoalId: view.snapshot.board.active_goal_id,
      decisionCount: countGoalDecisions(view, item.goal.goal_id),
      relatedWorkHtml: renderGoalFactors(item, view),
      artifactHtml: item.artifact_embed_html
        ? `<h3>${uiText("goals.documents.deliverable")}</h3>${item.artifact_embed_html}`
        : "",
      coverageHtml: `${renderInputBindingsHtml(item, view)}${renderContractCoverage(item, view)}${renderChildProgress(item, view)}`,
      decisionHtml: renderGoalDecisionHtml(item, view),
      eventDocument: item.event_document ?? null,
    }, selected);
  }

  /** Bind the public fragment composition to existing content owners. */
  const {
    renderGoalDocumentFragment, renderMolisWorkMomentumFragment,
  } = createGoalsFragmentRenderer<WebGoalView, TView>({
    document: (item, view) => renderGoalDocument(item, view, true),
    trash: (item) => renderTrashGoalDocument(item, true),
    momentum: (view, goalId, items) => renderGoalMomentum(view, goalId, [...items]) + renderGoalKanban(view, goalId, [...items]),
    prefixLinks: prefixLocalLinks,
  });

  /** Event history content remains with the execution/records owner, not the route adapter. */
  const goalsDialogsRenderer = createDialogsRenderer({ translate: readText, escapeHtml, icon });

  const { renderGoalTrashDialog } = goalsDialogsRenderer;

  function renderCreateDialog(view: TView): string {
    return goalsDialogsRenderer.renderCreateDialog(view.goals);
  }

  return {
    clientData, dataJson, goalsDocumentRenderer, renderGoalDocument, renderTrashGoalDocument,
    renderGoalDocumentFragment, renderMolisWorkMomentumFragment, renderGoalTrashDialog, renderCreateDialog,
  };
}

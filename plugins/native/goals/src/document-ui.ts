import type { GoalRecord } from "./contract/goals.js";
import type { GoalsTreeItem } from "./tree-ui.js";
import type { GoalEventDocumentView } from "./event-document-ui.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderGoalEventDocument } from "./event-document-ui.js";

export interface GoalsDocumentItem extends GoalsTreeItem {
  goal: GoalsTreeItem["goal"] & Pick<GoalRecord, "outcome" | "why" | "business_logic" | "in_scope" | "out_of_scope" | "constraints" | "required_inputs" | "promised_outputs" | "definition_state" | "updated_at" | "accepted_by" | "archived_at" | "trashed_at" | "trashed_by" | "acceptance_criteria">;
  main_action_label: string;
  action_summary: string;
  events: ReadonlyArray<{ type: string; actor_id: string; reason: string }>;
  event_work?: boolean;
  /** Materials bound to this Goal (Goal-owned receipts); counted in the Goal info entry. */
  input_bindings?: ReadonlyArray<{ state: string; source_type: string }>;
  /** 成果 versions this Goal hands in (artifact-positioning F6); counted in the Goal info entry. */
  artifact_outputs?: number;
  /** 成果 versions someone else proposed to hand in; the entry says how many wait and never counts them as handed in. */
  artifact_proposed_outputs?: ReadonlyArray<unknown>;
  /** 成果 versions this Goal fixed as inputs; counted with its followed materials as 「输入」. */
  artifact_inputs?: ReadonlyArray<{ proposed: boolean }>;
}
export interface GoalsDocumentContext {
  activeGoalId: string | null;
  decisionCount: number;
  relatedWorkHtml: string;
  artifactHtml: string;
  coverageHtml: string;
  decisionHtml?: string;
  eventDocument?: GoalEventDocumentView | null;
  linked?: ReadonlyArray<{ goal_id: string; title: string; status_html: string; relation: string }>;
  /** The Goal this one is part of (its active `part_of`), linked at the top of the document. */
  parent?: { goal_id: string; title: string } | null;
  /** The Goals that are part of this one, in tree order, each with its status already drawn. */
  children?: ReadonlyArray<{ goal_id: string; title: string; status_html: string; done: boolean; dimmed: boolean }>;
}
export interface GoalsDocumentUiPrimitives {
  eventReviewVersion(goalId: string): string;
  translate(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  formatDate(value: string | null | undefined): string;
  icon(name: "archive" | "user" | "waiting" | "blocked" | "clipboard" | "terminal" | "check" | "arrow" | "target" | "refresh" | "more" | "plus" | "activity" | "link" | "history" | "x" | "tune" | "trash" | "chevron-down" | "chevron-left" | "chevron-right"): string;
  renderVisibleGoalStatus(item: Pick<GoalsDocumentItem, "status" | "display_status">): string;
  renderStatus(status: "trashed"): string;
}

export function createDocumentRenderer(primitives: GoalsDocumentUiPrimitives) {
  const { escapeHtml, icon, formatDate, renderStatus } = primitives;

  function renderGoalDocument(item: GoalsDocumentItem, context: GoalsDocumentContext, selected: boolean): string {
    return renderGoalEventDocument(item, context, selected, primitives);
  }

  /** A Goal in the trash reads like any other Goal: one column, its head with the one thing to do (restore it), then what it was. */
  function renderTrashGoalDocument(item: GoalsDocumentItem, selected: boolean): string {
    const goal = item.goal;
    const trashEvent = item.events.find((event) => event.type === "goal.trashed");
    const owner = goal.trashed_by ?? trashEvent?.actor_id ?? uiText.text("goals.document-ui.not-recorded");
    const id = escapeHtml(goal.goal_id);
    const fact = (label: string, value: string) => `<div><dt>${uiText(label)}</dt><dd>${value}</dd></div>`;
    return `<article class="goal-document trash-goal-document" data-goal-view="${id}"${selected ? "" : " hidden"}>
    <header class="goal-doc-head">
      <h1 id="trash-goal-title-${id}">${escapeHtml(goal.title)}</h1>
      <p class="goal-doc-line">${renderStatus("trashed")}<span>${uiText("goals.document-ui.moved")} ${formatDate(goal.trashed_at)}</span></p>
      <div class="goal-doc-acts"><button class="mw-btn mw-btn--secondary" type="button" data-open-goal-restore data-goal-id="${id}" data-goal-title="${escapeHtml(goal.title)}">${icon("refresh")}<span>${uiText("goals.document-ui.restore")}</span></button></div>
    </header>
    <p class="goal-info-outcome">${uiText("goals.document-ui.goal-removed-active-list-but-its-content-history")}</p>
    <dl class="goal-doc-facts">
      ${fact("goals.document-ui.moved", formatDate(goal.trashed_at))}
      ${fact("goals.document-ui.label", escapeHtml(owner))}
      ${fact("goals.document-ui.last-updated", formatDate(goal.updated_at))}
    </dl>
    ${trashEvent?.reason ? `<p class="goal-doc-note"><strong>${uiText("goals.document-ui.trash-reason")}</strong><span translate="no">${escapeHtml(trashEvent.reason)}</span></p>` : ""}
    <section class="goal-doc-section" aria-labelledby="trash-goal-original-${id}">
      <header><h2 id="trash-goal-original-${id}">${uiText("goals.document-ui.original-goal")}</h2></header>
      <div class="business-copy"><p class="outcome"><strong>${uiText("goals.document-ui.result-want")}</strong>${escapeHtml(goal.outcome || uiText.text("goals.document-ui.needs-clarification"))}</p><p><strong>${uiText("goals.document-ui.why-do")}</strong>${escapeHtml(goal.why || uiText.text("goals.document-ui.needs-clarification"))}</p><p><strong>${uiText("goals.document-ui.how-works")}</strong>${escapeHtml(goal.business_logic || uiText.text("goals.document-ui.needs-clarification"))}</p></div>
    </section>
    <p class="goal-doc-note">${uiText("goals.document-ui.goals-content-full-history-kept")} ${uiText("goals.document-ui.active-relations-pause-when-enters-trash-restore-only")} ${uiText("goals.document-ui.restore-returns-goal-everyday-list")}</p>
  </article>`;
  }

  function renderEmptyGoalCollection(trash: boolean, full: boolean): string {
    const title = trash ? uiText.text("goals.document-ui.trash-empty") : uiText.text("goals.document-ui.no-archived-goal-yet");
    const detail = full ? `<p>${trash ? uiText("goals.document-ui.goals-trash-can-be-restored-here-they-will") : uiText("goals.document-ui.goal-can-be-archived-top-its-document")}</p><a href="/">${uiText("goals.document-ui.return-goal-tree")}</a>` : "";
    return `<div class="archive-empty">${icon(trash ? "trash" : "archive")}<h1>${escapeHtml(title)}</h1>${detail}</div>`;
  }
  return { renderGoalDocument, renderTrashGoalDocument, renderEmptyGoalCollection };
}

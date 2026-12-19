import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalsDocumentItem, GoalsDocumentContext, GoalsDocumentUiPrimitives } from "./document-ui-model.js";
import { renderGoalEventDocument } from "./event-document-ui.js";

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
    <p class="goal-doc-note">${uiText("goals.document-ui.goals-content-full-history-kept")}${uiText("goals.document-ui.active-relations-pause-when-enters-trash-restore-only")} ${uiText("goals.document-ui.restore-returns-goal-everyday-list")}</p>
  </article>`;
  }

  function renderEmptyGoalCollection(trash: boolean, full: boolean): string {
    const title = trash ? uiText.text("goals.document-ui.trash-empty") : uiText.text("goals.document-ui.no-archived-goal-yet");
    const detail = full ? `<p>${trash ? uiText("goals.document-ui.goals-trash-can-be-restored-here-they-will") : uiText("goals.document-ui.goal-can-be-archived-top-its-document")}</p><a href="/">${uiText("goals.document-ui.return-goal-tree")}</a>` : "";
    return `<div class="archive-empty">${icon("archive")}<h1>${title}</h1>${detail}</div>`;
  }
  return { renderGoalDocument, renderTrashGoalDocument, renderEmptyGoalCollection };
}

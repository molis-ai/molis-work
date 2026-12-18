import { GOALS_PLUGIN_ID } from "../identity.js";
import { t as uiText, escapeHtml, icon, renderHelpButton, renderHelpDeclarationScript } from "@molis-ai/molis-work-plugin-sdk/ui";
import { buildGoalCollectionModel } from "../collection-model.js";
import { renderGoalDetailsAside, renderImmersiveGoalHeader } from "./chrome.js";
import { renderGoalFrameStage } from "./frame-stage.js";
import type { createGoalsPage } from "./composition.js";
import type { GoalsPagePorts } from "./ports.js";
import type { GoalsPageView } from "./view.js";
import { GOALS_UI_HELP } from "../ui.js";

/** The initial stage and list refresh share the same renderer and selection model. */
export function createGoalsWorkbenchStage<TView extends GoalsPageView>(
  page: ReturnType<typeof createGoalsPage<TView>>,
  ports: Pick<GoalsPagePorts<TView>, "readText" | "prefixLocalLinks">,
) {
  const { readText, prefixLocalLinks } = ports;
  const { goalsTreeRenderer, renderMomentumPlaceholder, renderGoalKanban } = page.goals;
  const { dataJson, renderGoalDocument, renderTrashGoalDocument, goalsDocumentRenderer, renderCreateDialog } = page.documents;
  const renderGoalProposals = (view: TView) => page.goals.renderGoalTreeProposalList(view.snapshot.goal_tree_proposals, view);

  function renderMolisWorkRefreshFragment(
    view: TView,
    requestedGoalId?: string,
    archiveView = false,
    trashView = false,
    collectionOnly = false,
  ): string {
    const collection = buildGoalCollectionModel(view, requestedGoalId, archiveView, trashView, readText);
    const { selected } = collection;
    const document = collectionOnly ? "" : selected
      ? trashView
        ? renderTrashGoalDocument(selected, true)
        : renderGoalDocument(selected, view, true)
      : goalsDocumentRenderer.renderEmptyGoalCollection(trashView, false);
    const html = `
      ${goalsTreeRenderer.renderGoalRefreshDirectory(view, collection, renderGoalProposals(view))}
      ${collectionOnly ? "" : `<section data-document-pane><section data-goal-surface data-work-surface="${GOALS_PLUGIN_ID}">${document}</section></section>`}
      ${renderCreateDialog(view)}
      <script id="molis-work-data" type="application/json">${dataJson(view)}</script>
    `;
    return prefixLocalLinks(html, view.route_prefix);
  }

  function render(view: TView, requestedGoalId: string | undefined, archiveView: boolean, trashView: boolean) {
    const collection = buildGoalCollectionModel(view, requestedGoalId, archiveView, trashView, readText);
    const { selected, selectedId, collectionTitle } = collection;
    const primitives = { readText, escapeHtml, icon };
    const showCanvas = !archiveView && !trashView;
    // A Goal opens only when one is asked for: every page, archive and trash included, starts on its whole list.
    const renderedDocumentContent = !requestedGoalId || !selected ? ""
      : trashView ? renderTrashGoalDocument(selected, true) : renderGoalDocument(selected, view, true);
    const goalDocument = `<section class="document-pane" id="goal-document-pane" data-document-pane data-surface-stage aria-label="${escapeHtml(collectionTitle)}">
      <section class="desktop-work-surface" data-goal-surface data-work-surface="${GOALS_PLUGIN_ID}" data-work-surface-label="Goals">${renderedDocumentContent}</section>
    </section>`;
    // One open Goal, the same wherever it is opened from: a page of its own over the list, canvas or board, with the way back named.
    const goalWorkspace = `<section class="goal-node-workspace" data-goal-node-workspace aria-label="${uiText("goals.workbench-stage.goal-workspace")}" hidden>
        ${renderImmersiveGoalHeader(primitives)}
        <div class="goal-node-workbench" data-goal-node-workbench>
          ${renderGoalDetailsAside(goalDocument)}
        </div>
      </section>`;
    const stageList = goalsTreeRenderer.renderGoalStageList(view, collection, renderGoalProposals(view));
    const goalStage = showCanvas ? `<div class="goal-canvas-shell" data-goal-canvas-shell data-surface-stage data-surface-host data-record-owner="${GOALS_PLUGIN_ID}" data-board-view="list">
      ${stageList}
      ${renderMomentumPlaceholder()}
      ${renderGoalKanban(view, selected?.goal.goal_id || "", view.goals)}
      <div class="goal-stage-chrome" data-goal-stage-chrome>${goalsTreeRenderer.renderTreeChrome(view)}
      <div class="mw-toggle-group goal-board-switch" data-slot="toggle-group" data-board-switch role="group" aria-label="${uiText("goals.workbench-stage.list")} / ${uiText("goals.workbench-stage.canvas")} / ${uiText("goals.workbench-stage.board")}">
        <button class="mw-toggle is-current" type="button" data-board-view-tab="list" aria-pressed="true" aria-current="page" aria-label="${uiText("goals.workbench-stage.list")}" title="${uiText("goals.workbench-stage.list")}">${icon("rows")}<span class="goal-board-switch-label">${uiText("goals.workbench-stage.list")}</span></button>
        <button class="mw-toggle" type="button" data-board-view-tab="canvas" aria-pressed="false" aria-label="${uiText("goals.workbench-stage.canvas")}" title="${uiText("goals.workbench-stage.canvas")}">${icon("network")}<span class="goal-board-switch-label">${uiText("goals.workbench-stage.canvas")}</span></button>
        <button class="mw-toggle" type="button" data-board-view-tab="kanban" aria-pressed="false" aria-label="${uiText("goals.workbench-stage.board")}" title="${uiText("goals.workbench-stage.board")}">${icon("columns")}<span class="goal-board-switch-label">${uiText("goals.workbench-stage.board")}</span></button>
      </div>
      <a class="mw-btn mw-btn--ghost goal-work-planning-toggle" href="__PROJECT_RULES_SETTINGS__" data-craft-tip="${uiText("goals.workbench-stage.work-rules")}">${icon("shield")}<span>${uiText("goals.workbench-stage.work-rules")}</span></a>${renderHelpButton({ topic: "page", label: uiText.text("common.help.title"), size: "sm", className: "goal-work-planning-toggle", attrs: { "data-craft-tip": uiText.text("common.help.title") } })}</div>
      ${goalWorkspace}
      ${renderHelpDeclarationScript(GOALS_UI_HELP)}
    </div>` : `<div class="goal-collection-shell" data-goal-collection-shell data-surface-stage data-record-owner="${GOALS_PLUGIN_ID}">${collection.visibleGoals.length ? "" : `<div class="goal-collection-empty">${goalsDocumentRenderer.renderEmptyGoalCollection(trashView, true)}</div>`}${stageList}${goalWorkspace}</div>`;
    const frameStage = showCanvas ? renderGoalFrameStage({ readText, icon }) : "";
    return { selectedId, stage: goalStage, frame: frameStage };
  }
  return { render, renderMolisWorkRefreshFragment };
}

import { GOALS_PLUGIN_ID } from "../identity.js";
import { t as uiText, escapeHtml, icon, renderHelpButton, renderHelpDeclarationScript } from "@molis-ai/molis-work-plugin-sdk/ui";
import { buildGoalCollectionModel } from "../collection-model.js";
import { renderGoalDetailsAside, renderImmersiveGoalHeader } from "./chrome.js";
import { renderGoalFrameStage } from "./frame-stage.js";
import { createGoalsPage } from "./index.js";
import type { GoalsPagePorts } from "./ports.js";
import type { GoalsPageView } from "./view.js";
import type { StagePageModel, UiContribution, UiHelpDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import type { GoalsStageData } from "../stage-action.js";

export const GOALS_STAGE_CONTRIBUTION_ID = "io.molis.work.goals.stage";

/** Single source of truth for Goals' Scheme A on-demand help (referenced by `goalsManifest.ui.help` and mounted on stage). */
export const GOALS_UI_HELP: UiHelpDeclaration = {
  default_topic: "page",
  topics: [{
    id: "page",
    title: { key: "goals.help.title" },
    sections: [
      { id: "what", heading: { key: "common.help.section-what" }, body: { key: "goals.help.what" } },
      { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "goals.help.example-1" }, { key: "goals.help.example-2" }] },
      { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "goals.help.scope" } },
      { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "goals.help.advanced-summary" }, body: { key: "goals.help.advanced" } },
    ],
  }],
};

export function goalsPagePorts(model: Pick<StagePageModel, "drawing" | "primitives">): GoalsPagePorts<GoalsPageView> {
  const { drawing } = model;
  if (!drawing) throw new Error("Goals page drawing services are missing");
  const readText = model.primitives.text;
  return { ...drawing, readText, goalsL: readText, formatDate: drawing.formatDocumentDate, creatableKinds: () => drawing.creatableKinds };
}

/** The actual Runtime and catalog register this same owner; shell publication exists only on the matched page render. */
export const goalsStageUiContribution: UiContribution<StagePageModel<GoalsStageData>> = {
  descriptor: { contribution_id: GOALS_STAGE_CONTRIBUTION_ID, kind: "primary-page", label: "Goals", slots: [{ slot_id: "goals.cited", accepts: [], accepts_forms: ["card"], max: 1 }], surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "create-dialog", target_slot_id: "workbench.overlay", format: "declarative-html" },
    ...["board-refresh", "board-momentum", "goal-document"].map(surface_id => ({ surface_id, target_slot_id: "workbench.main", format: "declarative-html" })),
  ] },
  render({ model, surface }) {
    if (!model.data || !model.drawing || !model.context) return "";
    const { context, data } = model;
    const ports = goalsPagePorts(model);
    const page = createGoalsPage(ports);
    const selected = data.selected;
    const artifact = data.artifact_context;
    const states = new Map(data.presentation_states.map(({ goal_id, status }) => [goal_id, status]));
    const decorate = (item: GoalsPageView["goals"][number]) => ({ ...item,
      ...(item.goal.goal_id === selected?.goal_id ? { event_document: selected.document } : {}),
      ...(artifact && item.goal.goal_id === artifact.subject_id && artifact.html !== undefined
        ? { artifact_embed_html: artifact.html, artifact_outputs: artifact.outputs, artifact_inputs: artifact.inputs } : {}),
      ...(states.has(item.goal.goal_id) ? { presentation_status: states.get(item.goal.goal_id) } : {}),
    });
    const snapshot = context.project
      ? { ...data.collection.snapshot, board: { ...data.collection.snapshot.board, project_id: "" } }
      : data.collection.snapshot;
    const view: GoalsPageView = { ...data.collection, snapshot, project: context.project, demo: context.demo, route_prefix: model.route_prefix,
      goals: data.collection.goals.map(decorate), archived_goals: data.collection.archived_goals.map(decorate), trashed_goals: data.collection.trashed_goals.map(decorate) };
    const archive = data.selection === "archive", trash = data.selection === "trash";
    if (surface === "create-dialog") return "";
    if (surface === "board-refresh") return createGoalsWorkbenchStage(page, ports).renderMolisWorkRefreshFragment(view, model.request?.goal_id, archive, trash, model.request?.projection === "collection");
    if (surface === "board-momentum") return page.documents.renderMolisWorkMomentumFragment(view, model.request?.goal_id ?? "", archive ? "archive" : "current") ?? "";
    if (surface === "goal-document") return page.documents.renderGoalDocumentFragment(view, model.request?.goal_id ?? "", data.selection) ?? "";
    const collection = buildGoalCollectionModel(view, model.request?.goal_id, archive, trash, ports.goalsL);
    const result = createGoalsWorkbenchStage(page, ports).render(view, model.request?.goal_id, archive, trash);
    model.page?.publish({
      title: result.title,
      body_attributes: { "data-board-view": data.selection },
      open_stage: Boolean(model.request?.goal_id || archive || trash),
      ...(model.request?.goal_id && collection.selected
        ? { address_item: { item_id: collection.selected.goal.goal_id, title: collection.selected.goal.title, ...(archive || trash ? { view: "work" } : {}) } }
        : {}),
    });
    const inner = ports.prefixLocalLinks(
      `${result.stage}\n${result.frame}\n${page.documents.renderCreateDialog(view)}\n${page.documents.renderGoalTrashDialog()}\n<script id="molis-work-data" type="application/json">${page.documents.dataJson(view)}</script>`,
      view.route_prefix,
    );
    return `<section class="goals-stage-root workspace" data-ui-client-root data-goal-surface data-work-surface="${GOALS_PLUGIN_ID}" data-work-surface-label="Goals" data-board-view="${escapeHtml(data.selection)}" data-initial-goal-id="${escapeHtml(collection.selected?.goal.goal_id ?? "")}" data-direct-goal="${model.request?.goal_id ? "true" : "false"}">${inner}</section>`;
  },
};

/** Goals owns its canvas, collection and refresh content; the shell places it in the Host's document. */
export function createGoalsWorkbenchStage<TView extends GoalsPageView>(
  page: ReturnType<typeof createGoalsPage<TView>>,
  ports: Pick<GoalsPagePorts<TView>, "readText" | "goalsL" | "prefixLocalLinks">,
) {
  const { readText, goalsL, prefixLocalLinks } = ports;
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
  const collection = buildGoalCollectionModel(view, requestedGoalId, archiveView, trashView, goalsL);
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
    const collection = buildGoalCollectionModel(view, requestedGoalId, archiveView, trashView, goalsL);
    const { selected, title, collectionTitle } = collection;
    const primitives = { readText, escapeHtml, icon };
  const showCanvas = !archiveView && !trashView;
  const renderedDocumentContent = selected
    ? trashView ? renderTrashGoalDocument(selected, true) : renderGoalDocument(selected, view, true)
    : goalsDocumentRenderer.renderEmptyGoalCollection(trashView, true);
  const goalDocument = `<section class="document-pane" id="goal-document-pane" data-document-pane data-surface-stage aria-label="${escapeHtml(collectionTitle)}">
    <section class="desktop-work-surface" data-goal-surface data-work-surface="${GOALS_PLUGIN_ID}" data-work-surface-label="Goals">${renderedDocumentContent}</section>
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
    <section class="goal-node-workspace" data-goal-node-workspace aria-label="${uiText("goals.workbench-stage.goal-workspace")}" hidden>
      ${renderImmersiveGoalHeader(selected?.goal.title || "", primitives)}
      <div class="goal-node-workbench" data-goal-node-workbench>
        ${renderGoalDetailsAside(goalDocument)}
      </div>
    </section>
    ${renderHelpDeclarationScript(GOALS_UI_HELP)}
  </div>` : `${stageList}${goalDocument}`;
  const frameStage = showCanvas ? renderGoalFrameStage({ readText, icon }) : "";
    return { title, stage: goalStage, frame: frameStage };
  }
  return { render, renderMolisWorkRefreshFragment };
}

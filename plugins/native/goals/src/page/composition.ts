import { GOALS_PLUGIN_ID } from "../identity.js";
import { t as uiText, escapeHtml, icon, renderButton, renderHelpDeclarationScript, renderPageHead, activeUiLocale, format, prefixLocalLinks, renderArtifactReference, renderList, renderSubjectArtifacts } from "@molis-ai/molis-work-plugin-sdk/ui";
import { buildGoalCollectionModel, type GoalCollectionModel } from "../collection-model.js";
import { renderGoalDetailsAside, renderImmersiveGoalHeader } from "./documents.js";
import { renderGoalFrameStage } from "./frame-stage.js";
import type { GoalsPagePorts } from "./documents.js";
import type { GoalsPageView } from "./documents.js";
import { GOALS_UI_HELP } from "../ui.js";
import type { UiPageData, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { GoalsStageData } from "../stage-action.js";
import { createGoalsDocuments } from "./documents.js";
import { createGoalsRenderers } from "./documents.js";

/** The initial stage and list refresh share the same renderer and selection model. */
export function createGoalsWorkbenchStage<TView extends GoalsPageView>(
  page: ReturnType<typeof createGoalsPage<TView>>,
  ports: Pick<GoalsPagePorts<TView>, "readText" | "prefixLocalLinks">,
) {
  const { readText, prefixLocalLinks } = ports;
  const { goalsTreeRenderer, renderMomentumPlaceholder, renderGoalKanban } = page.goals;
  const { dataJson, renderGoalDocument, renderTrashGoalDocument, goalsDocumentRenderer, renderCreateDialog } = page.documents;
  // A collection refresh replaces the list alone, including the explanation when its last Goal leaves.
  function listContent(view: TView, collection: GoalCollectionModel) {
    if (!collection.collectionView) return { proposals: page.goals.renderGoalTreeProposalList(view.snapshot.goal_tree_proposals, view) };
    if (collection.visibleGoals.length) return {};
    return { empty: goalsDocumentRenderer.renderEmptyGoalCollection(collection.trashView, true) };
  }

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
      : "";
    const html = `
      ${goalsTreeRenderer.renderGoalRefreshDirectory(view, collection, listContent(view, collection))}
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
      <section class="desktop-work-surface" data-goal-surface data-work-surface="${GOALS_PLUGIN_ID}" data-work-surface-label="${uiText("goals.directory.name")}">${renderedDocumentContent}</section>
    </section>`;
    // One open Goal, the same wherever it is opened from: a page of its own over the list, canvas or board, with the way back named.
    const goalWorkspace = `<section class="goal-node-workspace" data-goal-node-workspace aria-label="${uiText("goals.workbench-stage.goal-workspace")}" hidden>
        ${renderImmersiveGoalHeader(primitives)}
        <div class="goal-node-workbench" data-goal-node-workbench>
          ${renderGoalDetailsAside(goalDocument)}
        </div>
      </section>`;
    const stageList = goalsTreeRenderer.renderGoalStageList(view, collection, listContent(view, collection));
    const goalStage = showCanvas ? `<div class="goal-canvas-shell" data-goal-canvas-shell data-surface-stage data-surface-host data-record-owner="${GOALS_PLUGIN_ID}" data-board-view="list">
      ${stageList}
      ${renderMomentumPlaceholder()}
      ${renderGoalKanban(view, selected?.goal.goal_id || "", view.goals)}
      ${renderPageHead({ directory: true, title: uiText.text("goals.directory.name"), count: String(view.goals.length), countAttrs: { "data-goal-total": true }, className: "goal-stage-chrome", attrs: { "data-goal-stage-chrome": "" },
        actions: renderButton({ label: uiText.text("goals.tree-ui.new-goal"), icon: "plus", variant: "primary", attrs: { "data-open-create": "" } }),
        more: { id: "goals-page-more", help: true, items: `<a class="mw-menu__item" role="menuitem" href="__PROJECT_RULES_SETTINGS__" data-goals-rules>${icon("shield")}<span data-slot="menu-item-label">${uiText("goals.workbench-stage.work-rules")}</span></a>` },
        views: `
      <div class="mw-toggle-group goal-board-switch" data-slot="toggle-group" data-view-switch data-board-switch role="group" aria-label="${uiText("goals.workbench-stage.list")} / ${uiText("goals.workbench-stage.canvas")} / ${uiText("goals.workbench-stage.board")}">
        <button class="mw-toggle is-current" type="button" data-board-view-tab="list" aria-pressed="true" aria-current="page" aria-label="${uiText("goals.workbench-stage.list")}" title="${uiText("goals.workbench-stage.list")}">${icon("rows")}<span class="goal-board-switch-label">${uiText("goals.workbench-stage.list")}</span></button>
        <button class="mw-toggle" type="button" data-board-view-tab="canvas" aria-pressed="false" aria-label="${uiText("goals.workbench-stage.canvas")}" title="${uiText("goals.workbench-stage.canvas")}">${icon("network")}<span class="goal-board-switch-label">${uiText("goals.workbench-stage.canvas")}</span></button>
        <button class="mw-toggle" type="button" data-board-view-tab="kanban" aria-pressed="false" aria-label="${uiText("goals.workbench-stage.board")}" title="${uiText("goals.workbench-stage.board")}">${icon("columns")}<span class="goal-board-switch-label">${uiText("goals.workbench-stage.board")}</span></button>
      </div>${goalsTreeRenderer.renderTreeChrome(view)}` })}
      ${goalWorkspace}
      ${renderHelpDeclarationScript(GOALS_UI_HELP)}
    </div>` : `<div class="goal-collection-shell" data-goal-collection-shell data-surface-stage data-record-owner="${GOALS_PLUGIN_ID}">${stageList}${goalWorkspace}</div>`;
    const frameStage = showCanvas ? renderGoalFrameStage({ readText, icon }) : "";
    return { selectedId, stage: goalStage, frame: frameStage };
  }
  return { render, renderMolisWorkRefreshFragment };
}

/** Compose the page in the plugin frame, including dialogs and all partial refreshes. */
export function createGoalsPage<TView extends GoalsPageView>(ports: GoalsPagePorts<TView>) {
  const goals = createGoalsRenderers<TView>(ports);
  const documents = createGoalsDocuments<TView>({ ...ports, goals });
  return { goals, documents };
}

/** Only the current frame’s stage action supplies goal data. The platform supplies the project and the visible artifact versions. */
export function composeGoalsPage(host: Pick<UiPluginClientHost, "projectId" | "projectTitle" | "route">, result: UiPageData<unknown>) {
  const { context, data } = result as UiPageData<GoalsStageData>;
  const locale = activeUiLocale();
  if (!data || !context || !locale) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
  if (data.route_error) throw Object.assign(new Error(data.route_error.error), data.route_error);
  const versions = new Map(data.proposal_versions.map(entry => [entry.proposal_id, entry.review_version]));
  const ports: GoalsPagePorts<GoalsPageView> = {
    proposalReviewVersion(id) {
      const version = versions.get(id);
      if (!version) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
      return version;
    },
    eventReviewVersion(id) {
      if (!data.selected || data.selected.goal_id !== id) throw new Error(uiText.text("goals.page-refresh.state-incomplete"));
      return data.selected.review_version;
    },
    readText: uiText.text, currentLocale: () => locale,
    formatDate: at => at ? format.date(at, "datetime-numeric") : uiText.text("goals.document-ui.not-recorded"),
    renderReference: renderArtifactReference, creatableKinds: () => context.creatable_kinds, prefixLocalLinks, renderList,
  };
  const page = createGoalsPage(ports);
  const { selected } = data;
  const artifact = context.artifacts;
  const states = new Map(data.presentation_states.map(state => [state.goal_id, state]));
  const decorate = (item: GoalsPageView["goals"][number]) => ({ ...item,
    ...(item.goal.goal_id === selected?.goal_id ? { event_document: selected.document } : {}),
    ...(artifact && item.goal.goal_id === artifact.subject_id
      ? { artifact_embed_html: renderSubjectArtifacts(artifact), artifact_outputs: artifact.outputs, artifact_proposed_outputs: artifact.proposed_outputs, artifact_inputs: artifact.inputs } : {}),
    presentation_status: states.get(item.goal.goal_id)?.status,
    requirement_counts: states.get(item.goal.goal_id)?.requirements,
  });
  const projectId = host.projectId();
  const project = projectId ? { project_id: projectId, display_name: host.projectTitle() } : null;
  const snapshot = project
    ? { ...data.collection.snapshot, board: { ...data.collection.snapshot.board, project_id: "" } }
    : data.collection.snapshot;
  const view: GoalsPageView = { ...data.collection, snapshot, project, demo: context.demo, route_prefix: host.route(""),
    goals: data.collection.goals.map(decorate), archived_goals: data.collection.archived_goals.map(decorate), trashed_goals: data.collection.trashed_goals.map(decorate) };
  return { view, stage: createGoalsWorkbenchStage(page, ports), documents: page.documents, selection: data.selection };
}

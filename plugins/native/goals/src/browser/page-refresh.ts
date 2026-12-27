import type { GoalsPageData } from "./dom.js";
import type { InvalidateTopic, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { keepUnsent } from "./dom.js";
import { pressOver, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import {
  applyBoardRefresh,
  buildDecisionReceiptContext,
  refreshClient,
  renderDecisionReceipt,
  renderFactorReceipt,
  type GoalRefresh,
  type PageRefreshHost,
  type PageState,
  type ReceiptContext,
  type RefreshContext,
  type RefreshHost,
  type RefreshParts,
  type SavedGoalUi,
} from "./page-refresh-reconcile.js";

export {
  refreshClient,
  type GoalRefresh,
  type PageRefreshHost,
  type PageState,
  type ReceiptContext,
  type RefreshContext,
  type RefreshHost,
  type RefreshParts,
  type SavedGoalUi,
};

const EDITING = 'input, textarea, select, [contenteditable="true"]';

interface MissedRefresh {
  all: boolean;
  documents: boolean;
}

function bindDirtyFormTracking(signal: AbortSignal): void {
  const liveForm = (event: Event) => (event.target instanceof Element ? event.target.closest("[data-live-form], [data-event-form]") : null);
  for (const type of ["input", "change"]) document.addEventListener(type, (event) => { liveForm(event)?.setAttribute("data-live-dirty", "true"); }, { signal });
  document.addEventListener("reset", (event) => {
    const form = liveForm(event);
    if (form) requestAnimationFrame(() => form.removeAttribute("data-live-dirty"));
  }, { signal });
}

function liveUiInteractionActive(treeScroll: HTMLElement | null, dialog: HTMLDialogElement | null, collectionOnly = false): boolean {
  const active = document.activeElement;
  if (collectionOnly) return Boolean(active?.closest("[data-tree-scroll], [data-tree-filter]") && active.matches(EDITING)
    || (active && dialog?.contains(active) && active.matches("[name=parent_goal_id], [name=dependency_goal_ids]"))
    || treeScroll?.querySelector("[data-record-menu][open], .goal-more[open], [aria-busy=true]:is([data-live-form],[data-event-form])"));
  // Open menus and saving forms stay intact even after focus is lost.
  if (active?.closest("[data-live-form], [data-event-form]") || document.querySelector("[data-record-menu][open],.goal-more[open],[aria-busy=true]:is([data-live-form],[data-event-form])")) return true;
  return [...document.querySelectorAll<HTMLElement>('[data-live-form][data-live-dirty="true"], [data-event-form][data-live-dirty="true"]')]
    .some((form) => form.getClientRects().length > 0 || form.closest<HTMLElement>("[data-goal-node-workspace]")?.hidden);
}

const goalRegionVisible = (scope: PageRefreshHost["scope"], nodes: readonly (Element | null | undefined)[]) =>
  scope.visible && nodes.some((node) => Boolean(node?.checkVisibility({ visibilityProperty: true })));

const goalSurface = (documentPane: HTMLElement) => documentPane.querySelector('[data-goal-surface]');
const primaryDocumentVisible = (scope: PageRefreshHost["scope"], documentPane: HTMLElement) => goalRegionVisible(scope, [goalSurface(documentPane)]);
const goalStageVisible = (scope: PageRefreshHost["scope"], workspace: HTMLElement, documentPane: HTMLElement) => goalRegionVisible(scope, [
  workspace.querySelector("[data-goal-canvas-shell]"),
  workspace.querySelector("[data-goal-frame-surface]"),
  goalSurface(documentPane),
]);

function paneInteractionActive(workspace: HTMLElement, documentPane: HTMLElement): boolean {
  const active = document.activeElement;
  if (active && documentPane.contains(active) && active.closest("[data-live-form], [data-event-form]")) return true;
  // The open Goal's 「···」 sits in its bar, outside the document it belongs to.
  if (documentPane.querySelector("[data-record-menu][open], .goal-more[open], [aria-busy=true]:is([data-live-form], [data-event-form])")
    || workspace.querySelector("[data-goal-bar-end] .goal-more[open]")) return true;
  return [...documentPane.querySelectorAll<HTMLElement>('[data-live-form][data-live-dirty="true"], [data-event-form][data-live-dirty="true"]')]
    .some((form) => form.getClientRects().length > 0 || form.closest<HTMLElement>("[data-goal-node-workspace]")?.hidden);
}

const shownGoalId = (documentPane: HTMLElement) => documentPane.querySelector<HTMLElement>("[data-goal-view]")?.dataset.goalView || "";

/** Whether the document on show already says this. Drawn again it would only take away what the person is pressing, has selected or opened. */
const alreadyDrawn = (page: PageState, documentPane: HTMLElement, id: string, html: string) =>
  page.drawn?.id === id && page.drawn.html === html && page.drawn.generation === page.documentReplaceGeneration && shownGoalId(documentPane) === id;

// The open reader scrolls on its own; drawn again, it stays where the person was reading.
function readerPlace(documentPane: HTMLElement): () => void {
  const top = documentPane.querySelector("[data-reader-content]")?.scrollTop;
  return () => { const reader = documentPane.querySelector("[data-reader-content]"); if (reader && top) reader.scrollTop = top; };
}

async function readGoalPage(context: RefreshContext, unpressed: () => Promise<void>, refreshGoalId: string, collectionOnly: boolean, signal?: AbortSignal) {
  const { host, trashView, archiveView, documentCollection } = context;
  const collectionPath = trashView ? "/trash" : archiveView ? "/archive" : "/";
  const text = await host.readGoalView({
    route_kind: "refresh", view: documentCollection,
    ...(collectionOnly ? { projection: "collection" } : refreshGoalId ? { goal_id: refreshGoalId } : {}),
  }, signal);
  await unpressed();
  const parsed = new DOMParser().parseFromString(text, "text/html");
  return { parsed, collectionPath };
}

async function refreshDocumentSnapshot(
  context: RefreshContext,
  unpressed: () => Promise<void>,
  missed: MissedRefresh,
  signal?: AbortSignal,
  force = false,
): Promise<void> {
  const { host, page, documentPane, documentCollection, parts } = context;
  const { scope, readGoalView, workspace } = host;
  scope.assertCurrent(signal);
  const id = shownGoalId(documentPane);
  const generation = page.documentReplaceGeneration;
  if (!id || !primaryDocumentVisible(scope, documentPane)) return;
  if (!force && paneInteractionActive(workspace, documentPane)) { missed.documents = true; parts().readConversations(); return; }
  const html = await readGoalView({ route_kind: "document", view: documentCollection, goal_id: id }, signal);
  await unpressed();
  scope.assertCurrent(signal);
  const next = new DOMParser().parseFromString(html, "text/html").querySelector("[data-goal-view]") ?? undefined;
  if (!next || next.getAttribute("data-goal-view") !== id) return;
  // Nothing of the Goal is new, as when only a conversation about it moved on.
  if (alreadyDrawn(page, documentPane, id, next.outerHTML)) { parts().readConversations(); return; }
  const surface = goalSurface(documentPane);
  if (!surface || generation !== page.documentReplaceGeneration || !primaryDocumentVisible(scope, documentPane) || shownGoalId(documentPane) !== id || (!force && paneInteractionActive(workspace, documentPane))) {
    missed.documents = true;
    return;
  }
  const keepPlace = readerPlace(documentPane), putBack = keepUnsent(surface);
  surface.replaceChildren(next.cloneNode(true));
  putBack();
  page.drawn = { id, html: next.outerHTML, generation };
  parts().bindGoalEventDocument();
  keepPlace();
}

async function refreshStageOnly(
  context: RefreshContext,
  unpressed: () => Promise<void>,
  missed: MissedRefresh,
  currentDocGoal: string,
  stage: boolean,
  affected: (id: string) => boolean,
  ids: Set<string> | undefined,
  signal?: AbortSignal,
): Promise<void> {
  const { host, documentPane, treeScroll, dialog, parts } = context;
  const { scope, workspace } = host;
  if (stage && currentDocGoal && affected(currentDocGoal)) await refreshDocumentSnapshot(context, unpressed, missed, signal);
  scope.assertCurrent(signal);
  if (ids) return;
  if (!goalStageVisible(scope, workspace, documentPane) || liveUiInteractionActive(treeScroll, dialog)) { missed.all = true; return; }
  const list = workspace.querySelector<HTMLElement>("[data-goal-stage-list]");
  if (list && goalRegionVisible(scope, [list])) {
    const { parsed } = await readGoalPage(context, unpressed, "", true, signal);
    scope.assertCurrent(signal);
    const fresh = parsed.querySelector("[data-tree-scroll]");
    if (!fresh) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
    if (!liveUiInteractionActive(treeScroll, dialog) && goalRegionVisible(scope, [list])) {
      const putBack = keepUnsent(list);
      (list.querySelector("[data-goal-list-view]") ?? list).innerHTML = (fresh.querySelector("[data-goal-list-view]") ?? fresh).innerHTML;
      putBack();
    }
  }
  const graph = parts().graphElement();
  if (graph && goalRegionVisible(scope, [graph])) await parts().loadGoalGraph(true, signal);
}

async function readBoardSnapshot(
  context: RefreshContext,
  unpressed: () => Promise<void>,
  missed: MissedRefresh,
  force: boolean,
  event?: RefreshEvent,
): Promise<"reloading" | undefined> {
  const { host, page, documentPane, treeScroll, dialog, goalMoveReceiptKey, parts } = context;
  const { route, scope, replaceLocation, saveUiState, workspace } = host;
  const signal = event?.signal;
  if (signal?.aborted) return;
  if (document.hidden || !scope.visible) { missed.all = true; return; }
  const topics: readonly InvalidateTopic[] = event?.target?.topics ?? (!event && !force ? ["view:tree"] : ["self"]);
  const tree = topics.includes("self") || topics.includes("view:tree");
  const stage = topics.includes("self") || topics.includes("view:stage");
  if (!tree && !stage) return;

  const subjects = event?.target?.subjects;
  // One this page has not listed is new: goals already here may now be its parent or wait on it, and the change names none of them.
  const known = new Set(page.state.goals.map(({ goal }) => goal.goal_id));
  const ids = subjects && (!tree || subjects.every(subject => subject.kind === "goal" && known.has(subject.id)))
    ? new Set(subjects.filter(subject => subject.kind === "goal").map(subject => subject.id)) : undefined;
  const affected = (id: string) => !ids || ids.has(id);
  const currentDocGoal = shownGoalId(documentPane);
  if (stage && currentDocGoal && affected(currentDocGoal) && !primaryDocumentVisible(scope, documentPane)) missed.documents = true;
  if (!tree) {
    await refreshStageOnly(context, unpressed, missed, currentDocGoal, stage, affected, ids, signal);
    return;
  }
  const selected = page.selected;
  const generation = page.documentReplaceGeneration;
  const collectionOnly = !stage || !affected(selected) || !(force || primaryDocumentVisible(scope, documentPane));
  if (!force && liveUiInteractionActive(treeScroll, dialog, collectionOnly)) { missed.all = true; return; }
  const { parsed, collectionPath } = await readGoalPage(context, unpressed, selected, collectionOnly, signal);
  scope.assertCurrent(signal);
  const selectedStillCurrent = selected === page.selected && generation === page.documentReplaceGeneration;
  const nextView = parsed.querySelector<HTMLElement>("[data-document-pane] [data-goal-view]");
  const next = nextView ? { id: nextView.dataset.goalView || "", html: nextView.outerHTML } : undefined;
  const listsOnly = collectionOnly || !selectedStillCurrent || (!force && !primaryDocumentVisible(scope, documentPane));
  // The person's own write (`force`) always draws: the form it was sent from is still busy and has to go.
  const sameDocument = !listsOnly && !force && next?.id === selected && alreadyDrawn(page, documentPane, selected, next.html);
  const onlyCollection = listsOnly || sameDocument;
  if (!force && liveUiInteractionActive(treeScroll, dialog, onlyCollection)) { missed.all = true; return; }
  const data = parsed.querySelector("#molis-work-data");
  if (!data) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
  const nextState = JSON.parse(data.textContent || "null") as GoalsPageData;
  const stageVisible = () => goalStageVisible(scope, workspace, documentPane);
  const keepReader = () => readerPlace(documentPane);
  const follow = stage && affected(selected) && selectedStillCurrent && (force || stageVisible());
  const projection = parts().prepareGoalRefresh(parsed, nextState, parts().visibleGoals(nextState), selected, collectionPath, onlyCollection, follow);
  if (projection.move) {
    const { path, message } = projection.move;
    writeStoredJson(goalMoveReceiptKey, { goalId: selected, message }, "session");
    saveUiState();
    replaceLocation(route(path));
    return "reloading";
  }
  if (parsed.body.dataset.boardView && parsed.body.dataset.boardView !== document.body.dataset.boardView) {
    if (collectionOnly) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
    const { parsed: list } = await readGoalPage(context, unpressed, "", true, signal);
    scope.assertCurrent(signal);
    if (!force && liveUiInteractionActive(treeScroll, dialog, true)) return;
    const current = list.querySelector("#molis-work-data");
    if (!current || (list.body.dataset.boardView && list.body.dataset.boardView !== document.body.dataset.boardView)) {
      throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
    }
    const state = JSON.parse(current.textContent || "null") as GoalsPageData;
    const collection = parts().prepareGoalRefresh(list, state, parts().visibleGoals(state), page.selected, collectionPath, true, false);
    applyBoardRefresh(context, collection, state, true, stage, keepReader, stageVisible, signal);
  } else {
    applyBoardRefresh(context, projection, nextState, onlyCollection, stage, keepReader, stageVisible, signal, next);
    if (sameDocument) {
      // The document stays, but its tab still takes the Goal's name from here: it may show another one.
      parts().applySelection(selected, false);
      parts().readConversations();
    }
  }
}

/** The refresh of the Goals frame. */
export function pageRefresh(context: RefreshContext) {
  const { host, documentPane, treeScroll, dialog, parts } = context;
  const { route, showToast, scope, workspace } = host;

  // What is drawn again under a press takes the click with it: a refresh goes on once the person's press on the page is over.
  const unpressed = pressOver(target => workspace.contains(target), scope.signal);
  // What a refresh could not apply yet; `catchUp` applies it once when the person can see it.
  const missed: MissedRefresh = { all: false, documents: false };
  bindDirtyFormTracking(scope.signal);

  let previous: Promise<unknown> = Promise.resolve();
  const refreshBoard = (force = false, event?: RefreshEvent) => {
    const job = previous.then(() => readBoardSnapshot(context, unpressed, missed, force, event));
    previous = job.catch(() => undefined);
    return job;
  };
  const onRefresh = async (event: RefreshEvent) => {
    try { await refreshBoard(false, event); }
    catch (error) { if (!event.signal.aborted) missed.all = true; throw error; }
  };

  const catchUp = () => {
    if (!missed.all && !missed.documents) return;
    if (document.hidden || !scope.visible || liveUiInteractionActive(treeScroll, dialog)) return;
    if (!missed.all && !primaryDocumentVisible(scope, documentPane)) return;
    missed.all = false;
    missed.documents = false;
    void onRefresh({ trigger: "visible", signal: scope.signal }).catch(() => { /* kept as missed for the next chance */ });
  };

  const decisionReceiptContext = (decisionForm: Element): ReceiptContext => buildDecisionReceiptContext(route, decisionForm);
  const showDecisionReceipt = (message: string, receiptCtx?: ReceiptContext | null) => renderDecisionReceipt(showToast, message, receiptCtx);
  const refreshBoardWithDecisionReceipt = async (message: string, receiptCtx: unknown) => {
    writeStoredJson("molis-work-decision-receipt", { message, context: receiptCtx }, "session");
    const refreshResult = await refreshBoard(true);
    if (refreshResult === "reloading") return;
    writeStoredText("molis-work-decision-receipt", null, "session");
    showDecisionReceipt(message, receiptCtx as ReceiptContext | null);
  };
  const showFactorReceipt = (factor: string, titleText: string, detailText: string) =>
    renderFactorReceipt(documentPane, showToast, parts, factor, titleText, detailText);

  return { onRefresh, catchUp, refreshBoard, decisionReceiptContext, showDecisionReceipt, refreshBoardWithDecisionReceipt, showFactorReceipt };
}

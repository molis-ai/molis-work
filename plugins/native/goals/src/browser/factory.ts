import { UI_ITEM_TITLE_LIMIT, type UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderFrameReading } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { createFailureToast, readStoredJson, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { GOALS_PLUGIN_ID } from "../identity.js";
import { bindGoalsDomEvents, bindGoalsHostBridge, type GoalOrigin } from "./bindings.js";
import { dialogsClient } from "./dialogs.js";
import { documentClient } from "./document.js";
import {
  mountGoals, isAbortError, goalRoutePart, requireFormFacts, restoreDisclosures, activateFocusSection,
  revealDeepLinkFromId, createFrameAssetService, showStoredReceipts, type GoalCollection, type GoalsPageData,
} from "./dom.js";
import { type EventRestore, eventDocumentClient } from "./event-document.js";
import { formDrafts } from "./form-drafts.js";
import type { FrameAssetService } from "./frame-blocks.js";
import { frameContainerClient } from "./frame-container.js";
import { lifecycleClient } from "./lifecycle.js";
import { momentumClient, type CanvasView } from "./momentum.js";
import { navigationClient, panelsClient, treeClient, workFrameClient } from "./navigation.js";
import { type PageState, pageRefresh, refreshClient, type SavedGoalUi } from "./page-refresh.js";
import { proposalClient } from "./proposal.js";
import { relationClient } from "./relation.js";

type GoalsHost = UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>;

const ORIGIN_WORDS: Record<GoalOrigin, string> = {
  list: "goals.workbench-stage.list", canvas: "goals.workbench-stage.canvas", kanban: "goals.workbench-stage.board",
  goals: "goals.directory.name", archive: "goals.tree-ui.archive", trash: "goals.tree-ui.trash",
};

const isOrigin = (value: unknown): value is GoalOrigin => typeof value === "string" && Object.hasOwn(ORIGIN_WORDS, value);

// The optional tab caption has a limit. Keep the full title in the list, history and document.
const tabTitle = (title: string) => title.length <= UI_ITEM_TITLE_LIMIT ? title : undefined;

interface GoalsRuntimeState {
  readonly host: GoalsHost;
  readonly root: HTMLElement;
  readonly goalData: HTMLElement;
  readonly documentPane: HTMLElement;
  readonly treeScroll: HTMLElement | null;
  readonly treeFilter: HTMLElement | null;
  readonly treeFilterTrigger: HTMLElement | null;
  readonly dialog: HTMLDialogElement | null;
  readonly form: HTMLFormElement | null;
  readonly canvasShell: HTMLElement | null;
  readonly workSurface: HTMLElement | null;
  readonly page: PageState;
  readonly archiveView: boolean;
  readonly trashView: boolean;
  readonly collectionView: boolean;
  readonly documentCollection: GoalCollection;
  readonly projectId: string;
  readonly uiStorageBase: string;
  readonly goalMoveReceiptKey: string;
  readonly directGoalRequested: boolean;
  readonly readGoalView: ReturnType<typeof mountGoals>;
  readonly toastError: ReturnType<typeof createFailureToast>;
  readonly showError: (fallback: string, error?: unknown) => void;
  readonly q: <T extends Element = HTMLElement>(selector: string) => T | null;
  readonly visibleGoals: (source?: GoalsPageData) => GoalsPageData["goals"];
  readonly titleForGoal: (goalId: string, fallback?: string) => string;
  readonly declareGoal: (goalId: string | null | undefined, fallback?: string) => void;
  readonly localPathname: () => string;
  readonly currentHash: () => string;
  readonly storageKey: (collection?: GoalCollection) => string;
  placeKey: string;
  activeTabItemId: string | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  lastOwnPath: string;
  lastOwnHash: string;
  origin: GoalOrigin;
  listSelectSeq: number;
  listSelectGoal: string | null;
  loadingGoal: { id: string; read: Promise<boolean | null> } | null;
  pendingEventRestore: EventRestore | null;
}

function createRuntimeState(host: GoalsHost, readGoalView: ReturnType<typeof mountGoals>, root: HTMLElement, goalData: HTMLElement, documentPane: HTMLElement): GoalsRuntimeState {
  // The frame owns the controls and the click handlers for the failure it received.
  const toastError = createFailureToast(root, host.scope);
  const showError = (fallback: string, error?: unknown) => toastError(error, fallback);
  const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const boardView = root.dataset.boardView || "current";
  document.body.classList.add("immersive-workbench");
  document.body.dataset.desktopShell = "true";
  document.body.dataset.boardView = boardView;

  const archiveView = boardView === "archive", trashView = boardView === "trash", collectionView = archiveView || trashView;
  const documentCollection: GoalCollection = trashView ? "trash" : archiveView ? "archive" : "current";
  const initialState = JSON.parse(goalData.textContent || "null") as GoalsPageData;
  const firstView = documentPane.querySelector<HTMLElement>("[data-goal-view]");
  const page: PageState = {
    state: initialState,
    selected: q<HTMLElement>("[data-goal-view]:not([hidden])")?.dataset.goalView || (collectionView ? "" : initialState.active_goal_id) || "",
    documentReplaceGeneration: 0,
    drawn: firstView ? { id: firstView.dataset.goalView || "", html: firstView.outerHTML, generation: 0 } : undefined,
  };
  const visibleGoals = (source: GoalsPageData = page.state) => trashView ? source.trashed_goals : archiveView ? source.archived_goals : source.goals;
  const projectId = host.projectId() || page.state.project?.project_id || page.state.snapshot.board.project_id;
  const uiStorageBase = "molis-work-goals-ui:" + (projectId || "board");
  const titleForGoal = (goalId: string, fallback?: string) => visibleGoals().find((item) => item.goal.goal_id === goalId)?.goal.title || fallback || goalId;
  const declareGoal = (goalId: string | null | undefined, fallback?: string) => {
    const title = goalId ? titleForGoal(goalId, fallback) : "";
    const surfaceTitle = root.dataset.workSurfaceLabel || globalThis.t.text("goals.directory.name");
    if (goalId) {
      root.setAttribute("data-assistant-context", JSON.stringify({
        plugin_id: GOALS_PLUGIN_ID,
        surface_title: surfaceTitle,
        object: { kind: "goal", id: goalId, ...(title ? { title } : {}) },
        belongs_to: { plugin_id: GOALS_PLUGIN_ID, kind: "goal", id: goalId, title: title || "" },
      }));
    } else {
      root.removeAttribute("data-assistant-context");
    }
  };
  const localPathname = () => host.ownPathname?.() || (trashView ? "/trash" : archiveView ? "/archive" : "/");
  const currentHash = () => host.ownHash?.() || "";
  const state: GoalsRuntimeState = {
    host, root, goalData, documentPane,
    treeScroll: q("[data-tree-scroll]"), treeFilter: q("[data-tree-filter]"), treeFilterTrigger: q("[data-tree-filter-trigger]"),
    dialog: q<HTMLDialogElement>("[data-create-dialog]"), form: q<HTMLFormElement>("[data-create-form]"),
    canvasShell: root.querySelector<HTMLElement>("[data-goal-canvas-shell]"), workSurface: root.querySelector<HTMLElement>("[data-goal-node-workspace]"),
    page, archiveView, trashView, collectionView, documentCollection, projectId, uiStorageBase,
    goalMoveReceiptKey: "molis-work-goal-move-receipt:" + projectId, directGoalRequested: root.dataset.directGoal === "true",
    readGoalView, toastError, showError, q, visibleGoals, titleForGoal, declareGoal, localPathname, currentHash,
    storageKey: (collection = documentCollection) => uiStorageBase + ":" + collection + ":" + state.placeKey,
    placeKey: host.placeKey, activeTabItemId: null, saveTimer: null,
    lastOwnPath: localPathname(), lastOwnHash: currentHash(),
    origin: collectionView ? (archiveView ? "archive" : "trash") : "list",
    listSelectSeq: 0, listSelectGoal: null, loadingGoal: null, pendingEventRestore: null,
  };
  host.scope.own(() => { if (state.saveTimer !== null) clearTimeout(state.saveTimer); });
  return state;
}

interface WorkspaceViewDeps {
  getTree: () => ReturnType<typeof treeClient>;
  getMomentum: () => ReturnType<typeof momentumClient>;
  getPanels: () => ReturnType<typeof panelsClient>;
  getEventDocument: () => ReturnType<typeof eventDocumentClient>;
  getNavigation: () => ReturnType<typeof navigationClient>;
  getDialogs: () => ReturnType<typeof dialogsClient>;
  getRefresh: () => ReturnType<typeof pageRefresh>;
  getWorkFrame: () => ReturnType<typeof workFrameClient> | null;
  getFrameContainer: () => ReturnType<typeof frameContainerClient> | null;
  loadGoalDocument: (goalId: string) => Promise<boolean | null>;
  leaveDocument: () => void;
}

function createUiStatePersistence(state: GoalsRuntimeState, deps: WorkspaceViewDeps) {
  const { root, documentPane, treeScroll, page, visibleGoals } = state;
  const readUiState = (): SavedGoalUi => ({
    selected: page.selected,
    collapsed: deps.getTree().getCollapsedTreeGoals(),
    treeTop: treeScroll?.scrollTop || 0,
    documentTop: documentPane.scrollTop,
    statuses: deps.getTree().getSelectedStatuses(),
    ...deps.getMomentum().readMomentumState(),
    workspaceMode: root.dataset.workspaceMode || "graph",
    origin: state.origin,
    goalFactor: documentPane.querySelector<HTMLElement>('[data-goal-factor-tab][aria-selected="true"]')?.dataset.goalFactorTab || "relations",
    disclosures: [...document.querySelectorAll<HTMLDetailsElement>("[data-persist-open][open]")].map((item) => item.dataset.persistOpen),
  });
  const saveUiState = () => { writeStoredJson(state.storageKey(), readUiState(), "session"); };
  const queueSave = () => {
    if (state.saveTimer !== null) clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => { state.saveTimer = null; saveUiState(); }, 120);
  };
  const flushQueuedSave = () => {
    if (state.saveTimer === null) return;
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    saveUiState();
  };
  const applyDocumentState = (ui: SavedGoalUi) => {
    const panels = deps.getPanels();
    panels.setGoalFactor(panels.goalFactorFromHash() || (ui.selected === page.selected && typeof ui.goalFactor === "string" ? ui.goalFactor : "relations"), false);
    if (ui.selected === page.selected && ui.documentTop != null) documentPane.scrollTop = Number(ui.documentTop || 0);
  };
  const applyUiState = (ui: SavedGoalUi | null | undefined) => {
    if (!ui) return;
    const tree = deps.getTree(), momentum = deps.getMomentum(), panels = deps.getPanels();
    tree.restoreTreeCollapsed(ui.collapsed);
    restoreDisclosures(document.body, ui.disclosures);
    tree.syncGoalCollectionFolds();
    tree.setSelectedStatuses(ui.statuses || []);
    momentum.restoreMomentumState({ canvasView: ui.canvasView as CanvasView | null | undefined });
    tree.filterTree("");
    momentum.restoreGoalGraphViewport();
    deps.getEventDocument().bindGoalEventDocument();
    panels.openEventReaderFromHash();
    applyDocumentState(ui);
    if (treeScroll && ui.treeTop != null) treeScroll.scrollTop = Number(ui.treeTop || 0);
  };
  const restoreUiState = (directId?: string): SavedGoalUi | undefined => {
    const saved = readStoredJson<SavedGoalUi | null>(state.storageKey(), null, "session");
    if (!saved || typeof saved !== "object") return;
    const selected = saved.selected;
    const focus = saved.workspaceMode === "focus" && typeof selected === "string" && selected !== ""
      && (!directId || directId === selected) && visibleGoals().some(item => item.goal.goal_id === selected);
    if (focus) page.selected = selected;
    applyUiState(saved);
    return focus ? saved : undefined;
  };
  return { readUiState, saveUiState, queueSave, flushQueuedSave, applyDocumentState, applyUiState, restoreUiState };
}

function createWorkspaceViewController(state: GoalsRuntimeState, deps: WorkspaceViewDeps) {
  const { host, root, documentPane, treeScroll, canvasShell, workSurface, page, collectionView, archiveView, q, visibleGoals, declareGoal } = state;
  const ui = createUiStatePersistence(state, deps);
  const openedFrom = (next: GoalOrigin) => {
    state.origin = collectionView ? (archiveView ? "archive" : "trash") : next;
    const place = globalThis.t.text(ORIGIN_WORDS[state.origin]);
    const back = q("[data-goal-collapse]");
    const label = back?.querySelector("[data-goal-back-label]");
    if (label) label.textContent = place;
    back?.setAttribute("aria-label", globalThis.t.text("goals.chrome.back-to", { place }));
    back?.setAttribute("title", globalThis.t.text("goals.chrome.back-to", { place }));
  };
  const boardOrigin = (): GoalOrigin => {
    const view = canvasShell?.dataset.boardView;
    return view === "canvas" || view === "kanban" ? view : "list";
  };
  /** A Goal opened from what is on screen: the board names the way back; a Goal opened from inside another keeps the first one's. */
  const openFromBoard = (goalId: string) => {
    if (root.dataset.workspaceMode !== "focus" || (workSurface?.hidden ?? true)) openedFrom(boardOrigin());
    return deps.getNavigation().selectGoal(goalId);
  };
  const setWorkspaceMode = (mode: string, persist = true) => {
    const momentum = deps.getMomentum(), frameContainer = deps.getFrameContainer();
    root.dataset.workspaceMode = mode;
    if (canvasShell) {
      documentPane.hidden = false;
      momentum.syncGoalWorkspace(mode, true);
      momentum.graphElement()?.removeAttribute("hidden");
      deps.getWorkFrame()?.syncGoalMode();
      root.dataset.expanded = canvasShell.dataset.expanded || (mode !== "graph" && Boolean(page.selected) ? "true" : "false");
      if (mode !== "graph" && page.selected) declareGoal(page.selected);
      else if (!frameContainer?.isFrameTabActive()) declareGoal(null);
      momentum.graphElement()?.toggleAttribute("inert", canvasShell.dataset.expanded === "true");
    } else {
      momentum.syncGoalWorkspace(mode, false);
      documentPane.hidden = false;
      const open = mode === "focus" && Boolean(page.selected);
      root.dataset.expanded = String(open);
      if (workSurface) workSurface.hidden = !open;
      treeScroll?.toggleAttribute("inert", open);
      if (open) declareGoal(page.selected);
      else declareGoal(null);
    }
    if (persist) ui.queueSave();
  };
  const applySelection = (goalId: string, resetScroll: boolean) => {
    const item = visibleGoals().find((entry) => entry.goal.goal_id === goalId);
    if (!item) return false;
    page.selected = goalId;
    deps.getMomentum().rememberMomentumGoal();
    const title = tabTitle(item.goal.title) ?? globalThis.t.text("goals.goal.artifact");
    host.recordSelected?.(goalId, title || goalId);
    deps.getTree().selectTreeGoal(goalId);
    host.setTitle?.(title);
    if (resetScroll) documentPane.scrollTop = 0;
    return true;
  };
  const showGoalWork = (goalId: string, title?: string, restore?: SavedGoalUi, asTabItem = true): boolean => {
    openedFrom(isOrigin(restore?.origin) ? restore.origin : "goals");
    state.listSelectSeq += 1;
    state.listSelectGoal = null;
    state.activeTabItemId = asTabItem ? goalId : null;
    deps.getFrameContainer()?.releaseFrame();
    declareGoal(goalId, title);
    const known = applySelection(goalId, false);
    if (!known) page.selected = goalId;
    if (workSurface) workSurface.hidden = false;
    const shown = documentPane.querySelector<HTMLElement>("[data-goal-view]")?.dataset.goalView;
    if ((shown !== goalId || state.loadingGoal) && state.loadingGoal?.id !== goalId) {
      void deps.loadGoalDocument(goalId).then((loaded) => {
        if (!loaded || page.selected !== goalId || root.dataset.workspaceMode !== "focus") return;
        deps.getWorkFrame()?.syncGoalMode();
        if (restore) {
          restoreDisclosures(documentPane, restore.disclosures);
          ui.applyDocumentState(restore);
        }
      });
    } else if (shown === goalId) {
      deps.getWorkFrame()?.syncGoalMode();
      requestAnimationFrame(deps.getRefresh().catchUp);
    }
    setWorkspaceMode("focus", false);
    return true;
  };
  const showGoalFrameView = (goalId: string, title?: string): boolean => {
    if (collectionView) return showGoalWork(goalId, title);
    deps.leaveDocument();
    state.activeTabItemId = goalId;
    declareGoal(goalId, title);
    applySelection(goalId, false);
    if (deps.getFrameContainer()?.showGoalFrame(goalId) === false) return showGoalWork(goalId, title);
    root.dataset.expanded = "true";
    return true;
  };
  const showBoard = (boardViewChoice?: string) => {
    deps.leaveDocument();
    state.activeTabItemId = null;
    declareGoal(null);
    const frameContainer = deps.getFrameContainer();
    frameContainer?.releaseFrame();
    if (workSurface) workSurface.hidden = true;
    if (boardViewChoice === "list") frameContainer?.showList();
    else if (boardViewChoice === "canvas") frameContainer?.showCanvas();
    else if (boardViewChoice === "kanban") frameContainer?.showKanban();
    else frameContainer?.restoreBoard();
    setWorkspaceMode("graph", false);
  };
  const maybeOpenEmptyCreate = () => {
    if (!collectionView && !state.activeTabItemId && !visibleGoals().length && !q("dialog[open]")) deps.getDialogs().openCreate();
  };
  return {
    openFromBoard, ...ui, setWorkspaceMode, applySelection, showGoalWork, showGoalFrameView, showBoard, maybeOpenEmptyCreate,
  };
}

function assembleGoalControllers(state: GoalsRuntimeState) {
  const { host, root, goalData, documentPane, page, treeScroll, dialog, form, trashView, archiveView, documentCollection, readGoalView, toastError, showError, visibleGoals, titleForGoal, localPathname, currentHash } = state;
  const { scope, route, showToast } = host;
  const navigate = (url: string) => { if (host.navigateOwn) host.navigateOwn(url); else host.openPlugin(GOALS_PLUGIN_ID); };
  const replaceLocation = (url: string) => { if (host.navigateOwn) host.navigateOwn(url, { replace: true }); else host.openPlugin(GOALS_PLUGIN_ID); };
  const replaceHash = (hash: string) => { host.replaceOwnUrl?.(route(localPathname()) + hash); state.lastOwnPath = localPathname(); state.lastOwnHash = currentHash(); };
  const clearHash = () => { host.replaceOwnUrl?.(route(localPathname())); state.lastOwnPath = localPathname(); state.lastOwnHash = currentHash(); };

  let frameContainer: ReturnType<typeof frameContainerClient> | null = null;
  let workFrame: ReturnType<typeof workFrameClient> | null = null;
  const leaveDocument = () => {
    state.listSelectSeq += 1; state.listSelectGoal = null; state.loadingGoal = null; state.pendingEventRestore = null;
    cancelGoalDocument();
  };
  const { loadGoalDocument: rawLoadGoalDocument, cancelGoalDocument } = documentClient({
    documentPane, documentCollection, isAbortError, readGoalView,
    recordGone: (goalId) => host.recordGone?.(goalId), showError,
    afterReplace: (id, html) => {
      page.documentReplaceGeneration += 1;
      page.drawn = { id, html, generation: page.documentReplaceGeneration };
      relation.updateAllRelationFormPreviews();
      eventDocument.bindGoalEventDocument(state.pendingEventRestore);
      state.pendingEventRestore = null;
      panels.openEventReaderFromHash();
      panels.setGoalFactor(panels.goalFactorFromHash() || "relations", false);
    },
  });
  scope.own(cancelGoalDocument);
  const loadGoalDocument = (goalId: string): Promise<boolean | null> => {
    const read = rawLoadGoalDocument(goalId).finally(() => { if (state.loadingGoal?.read === read) state.loadingGoal = null; });
    state.loadingGoal = { id: goalId, read };
    return read;
  };
  const navLoadGoalDocument = async (goalId: string): Promise<boolean | null> => {
    const seq = state.listSelectSeq, loaded = await loadGoalDocument(goalId);
    return seq !== state.listSelectSeq ? null : loaded;
  };
  const view = createWorkspaceViewController(state, {
    getTree: () => tree, getMomentum: () => momentum, getPanels: () => panels, getEventDocument: () => eventDocument,
    getNavigation: () => navigation, getDialogs: () => dialogs, getRefresh: () => refresh,
    getWorkFrame: () => workFrame, getFrameContainer: () => frameContainer, loadGoalDocument, leaveDocument,
  });
  const drafts = formDrafts({ root, drafts: host.drafts, signal: scope.signal,
    failed: (error, retry) => toastError(error, undefined, { retry_save: retry }) });
  const eventDocument = eventDocumentClient({
    documentPane, route, isAbortError, drafts, showError, showStatus: (message) => showToast(message, false),
    references: host, surfaceFor: host.surfaceFor, pluginTitle: host.pluginTitle, projectReview: host.projectReview,
    reloadDocument: (goalId, restore) => { state.pendingEventRestore = restore || null; return loadGoalDocument(goalId); },
    // The page's own write is not sent back to it: what comes next is drawn even if it reads as before the answer.
    changedInPlace: () => { page.drawn = undefined; },
  });
  const panels = panelsClient({ documentPane, activateFocusSection, queueSave: view.queueSave, openEventReader: eventDocument.openEventReader, getHash: currentHash, replaceHash });
  const relation = relationClient({ form, route, refreshBoard: (force) => refresh.refreshBoard(force), requireFormFacts, showFactorReceipt: (...args) => refresh.showFactorReceipt(...args) });
  const goalPageUrl = (goalId: string) => route(trashView ? "/trash/goals/" : archiveView ? "/archive/goals/" : "/goals/") + encodeURIComponent(goalId);
  // Closing a dialog without saving is best effort. A write receipt needs a distinct message if the read fails.
  const refreshAfterDialog = (saved = false) => saved ? refresh.refreshBoard(true) : refresh.refreshBoard().catch(error => {
    if (!isAbortError(error)) showError(globalThis.t.text("goals.page-refresh.update-failed"), error);
  });
  const onGoalLeftView = (goalId: string) => {
    if (page.selected !== goalId) return;
    leaveDocument(); page.selected = ""; view.setWorkspaceMode("graph", false);
    host.replaceOwnUrl?.(route(trashView ? "/trash" : archiveView ? "/archive" : "/"));
    state.lastOwnPath = localPathname(); state.lastOwnHash = currentHash();
    requestAnimationFrame(() => treeScroll?.focus({ preventScroll: true }));
  };
  const dialogs = dialogsClient({
    dialog, form, route, drafts, refreshBoard: refreshAfterDialog, updateRelationPreviews: relation.updateRelationPreviews,
    clearCollectionUiState: () => { writeStoredText(state.storageKey(), null, "session"); },
    clearCurrentGoalUiState: () => { writeStoredText(state.storageKey("current"), null, "session"); },
    navigate, selectGoal: (goalId) => navigation.selectGoal(goalId), showToast, showError, restored: onGoalLeftView,
  });
  const lifecycle = lifecycleClient({ route, showError, navigate, refreshBoard: () => refresh.refreshBoard(true), restored: onGoalLeftView });
  const momentum = momentumClient({
    workspace: root, documentCollection, readGoalView, selectGoal: view.openFromBoard,
    openFrame: (id) => frameContainer?.openFrame(id), applySelection: (id) => view.applySelection(id, false),
    isFrameTabActive: () => frameContainer?.isFrameTabActive() === true, isKanbanTabActive: () => frameContainer?.isKanbanTabActive() === true,
    getSelected: () => page.selected, queueSave: view.queueSave, setWorkspaceMode: view.setWorkspaceMode,
  });
  const tree = treeClient({ treeFilter: state.treeFilter, treeFilterTrigger: state.treeFilterTrigger, treeScroll, updateGraphVisibility: momentum.updateGraphVisibility, queueSave: view.queueSave, saveUiState: view.saveUiState });
  const navigateToGoal = (goalId: string) => navigate(route("/goals/" + encodeURIComponent(goalId)));
  const navigation = navigationClient({
    trashView, archiveView, documentPane, getSelected: () => page.selected, navigateToGoal,
    applySelection: view.applySelection, loadGoalDocument: navLoadGoalDocument, goalPageUrl,
    pushGoalUrl: (url) => { host.replaceOwnUrl?.(url, { push: true }); state.lastOwnPath = localPathname(); state.lastOwnHash = currentHash(); },
    getHash: currentHash, setWorkspaceMode: view.setWorkspaceMode, saveUiState: view.saveUiState,
    localPathname, visibleGoals, openEventReaderFromHash: panels.openEventReaderFromHash,
    goalFactorFromHash: panels.goalFactorFromHash, setGoalFactor: panels.setGoalFactor,
    revealDeepLinkFromId, syncWorkFrame: () => workFrame?.syncGoalMode(),
  });
  const { prepareGoalRefresh } = refreshClient({ treeScroll, treeFilter: state.treeFilter, documentPane, dialog, readCreateDraft: dialogs.readCreateDraft, refreshCreateChoices: dialogs.refreshCreateChoices });
  const refresh = pageRefresh({
    host: { route, showToast, scope, readGoalView, replaceLocation, saveUiState: view.saveUiState, readUiState: view.readUiState, applyUiState: view.applyUiState, restoreDisclosures, workspace: root },
    page, goalData, documentPane, treeScroll, dialog, trashView, archiveView, documentCollection, goalMoveReceiptKey: state.goalMoveReceiptKey,
    parts: () => ({
      prepareGoalRefresh, visibleGoals, applySelection: view.applySelection, graphElement: momentum.graphElement, loadGoalGraph: momentum.loadGoalGraph,
      restoreTreeCollapsed: tree.restoreTreeCollapsed, syncGoalCollectionFolds: tree.syncGoalCollectionFolds, setSelectedStatuses: tree.setSelectedStatuses,
      filterTree: tree.filterTree, selectTreeGoal: tree.selectTreeGoal, updateAllRelationFormPreviews: relation.updateAllRelationFormPreviews,
      bindGoalEventDocument: () => eventDocument.bindGoalEventDocument(), readConversations: () => eventDocument.readConversations(),
      openEventReader: eventDocument.openEventReader, setGoalFactor: panels.setGoalFactor,
    }),
  });
  const proposal = proposalClient({ projectReview: host.projectReview, getHash: currentHash, clearHash, decided: drafts.clear, decisionReceiptContext: refresh.decisionReceiptContext, refreshBoardWithDecisionReceipt: refresh.refreshBoardWithDecisionReceipt });
  const frameAssetService: FrameAssetService = createFrameAssetService(() => host.frameAssets);
  workFrame = workFrameClient({ documentPane });
  frameContainer = frameContainerClient({
    showToast, frameAssets: () => Promise.resolve(frameAssetService),
    async readBlock(target) {
      if (!host.frameAssets) throw new Error(globalThis.t.text("goals.frame-container-client.could-not-load-item"));
      scope.assertCurrent(scope.signal);
      const block = await host.frameAssets.readBlock(target, scope.signal);
      scope.assertCurrent(scope.signal);
      return renderFrameReading(block);
    },
    get placeKey() { return state.placeKey; },
    visible: () => scope.visible, visibleGoals: () => visibleGoals(), getSurface: () => GOALS_PLUGIN_ID,
    setWorkSurface: () => { /* already inside the Goals frame */ }, setWorkspaceMode: view.setWorkspaceMode,
    setMobileView: () => { /* viewport stays shell-owned */ }, applySelection: (goalId) => view.applySelection(goalId, false),
    locateGraphNode: (id) => momentum.locateGraphNode(id), getProjectId: () => state.projectId,
    pluginTitle: host.pluginTitle, openGoalTab: (id) => host.openItem(GOALS_PLUGIN_ID, id, tabTitle(titleForGoal(id)), "frame"),
    activateGoalsMother: () => { leaveDocument(); if (state.activeTabItemId) host.openPlugin(GOALS_PLUGIN_ID); },
  });
  return { view, drafts, leaveDocument, replaceHash, navigateToGoal, tree, dialogs, proposal, relation, panels, eventDocument, momentum, navigation, lifecycle, refresh, frameContainer };
}

/**
 * The framed Goals workbench client (`workbench.clientFactory`): runs inside the plugin's opaque `srcdoc`
 * iframe with the standard `UiPluginClientHost` ports and zero shell DOM privilege (SLIM-06 / C-05 / C-10).
 */
export default function goalsClient(host: GoalsHost): void {
  host.bindDirectoryPage?.({ capability_id: "goals.directory.list", title: globalThis.t.text("goals.directory.name") });
  // Mount the initial stage DOM before querying `#molis-work-data` and `[data-document-pane]`.
  const readGoalView = mountGoals(host);
  const root = host.root;
  const goalData = root.querySelector<HTMLElement>("#molis-work-data");
  const documentPane = root.querySelector<HTMLElement>("[data-document-pane]");
  if (!goalData || !documentPane) return;

  const state = createRuntimeState(host, readGoalView, root, goalData, documentPane);
  const controllers = assembleGoalControllers(state);
  const { view, drafts, relation, eventDocument, panels, refresh } = controllers;

  const bindingsPorts = {
    host, root, documentPane, workSurface: state.workSurface, page: state.page, collectionView: state.collectionView, trashView: state.trashView, signal: host.scope.signal,
    q: state.q, visibleGoals: state.visibleGoals, titleForGoal: state.titleForGoal, tabTitle, localPathname: state.localPathname, currentHash: state.currentHash, replaceHash: controllers.replaceHash,
    getOrigin: () => state.origin, getActiveTabItemId: () => state.activeTabItemId, setActiveTabItemId: (id: string | null) => { state.activeTabItemId = id; },
    getPlaceKey: () => state.placeKey, setPlaceKey: (key: string) => { state.placeKey = key; },
    getLastOwnPath: () => state.lastOwnPath, setLastOwnPath: (path: string) => { state.lastOwnPath = path; },
    getLastOwnHash: () => state.lastOwnHash, setLastOwnHash: (hash: string) => { state.lastOwnHash = hash; },
    getListSelectSeq: () => state.listSelectSeq, bumpListSelectSeq: () => ++state.listSelectSeq,
    getListSelectGoal: () => state.listSelectGoal, setListSelectGoal: (goalId: string | null) => { state.listSelectGoal = goalId; },
    getLoadingGoal: () => state.loadingGoal, flushQueuedSave: view.flushQueuedSave, queueSave: view.queueSave,
    saveUiState: view.saveUiState, restoreUiState: view.restoreUiState, leaveDocument: controllers.leaveDocument, openFromBoard: view.openFromBoard,
    showGoalWork: view.showGoalWork, showGoalFrameView: view.showGoalFrameView, showBoard: view.showBoard,
    maybeOpenEmptyCreate: view.maybeOpenEmptyCreate, navigateToGoal: controllers.navigateToGoal,
    tree: controllers.tree, dialogs: controllers.dialogs, proposal: controllers.proposal, relation, panels,
    eventDocument, momentum: controllers.momentum, navigation: controllers.navigation, lifecycle: controllers.lifecycle,
    refresh, frameContainer: controllers.frameContainer,
  };
  bindGoalsDomEvents(bindingsPorts);
  bindGoalsHostBridge(bindingsPorts);

  relation.updateRelationPreviews();
  relation.updateAllRelationFormPreviews();
  eventDocument.bindGoalEventDocument();
  void drafts.restorePlans(root);
  const initialGoalId = root.dataset.initialGoalId || state.page.selected;
  const restoredFocus = view.restoreUiState(state.directGoalRequested ? initialGoalId : undefined);
  panels.openEventReaderFromHash();
  const initialFactor = panels.goalFactorFromHash();
  if (initialFactor) panels.setGoalFactor(initialFactor, false);
  const initialHashTarget = goalRoutePart(state.currentHash().slice(1));
  if (initialHashTarget) revealDeepLinkFromId(initialHashTarget);

  if (state.directGoalRequested && state.page.selected) view.showGoalWork(state.page.selected, undefined, restoredFocus, !restoredFocus);
  else if (restoredFocus && state.page.selected) view.showGoalWork(state.page.selected, undefined, restoredFocus, false);
  else view.showBoard();
  showStoredReceipts(state.goalMoveReceiptKey, host.showToast, refresh.showDecisionReceipt);
}

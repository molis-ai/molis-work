import { UI_ITEM_TITLE_LIMIT, type UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderFrameReading } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { createFailureToast, readStoredJson, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountGoals } from "./dom.js";
import { GOALS_PLUGIN_ID } from "../identity.js";
import { dialogsClient } from "./dialogs.js";
import { documentClient } from "./document.js";
import { elementOf, FOCUS_KEYS, isAbortError, requireFormFacts, restoreDisclosures, activateFocusSection, revealDeepLinkFromId, createFrameAssetService, showStoredReceipts, markSearchHit, handleCopyTrigger } from "./dom.js";
import { type EventRestore, eventDocumentClient } from "./event-document.js";
import { formDrafts } from "./form-drafts.js";
import type { FrameAssetService } from "./frame-blocks.js";
import { frameContainerClient } from "./frame-container.js";
import { lifecycleClient } from "./lifecycle.js";
import { momentumClient } from "./momentum.js";
import type { CanvasView } from "./momentum.js";
import { navigationClient } from "./navigation.js";
import { type PageState, pageRefresh, type SavedGoalUi } from "./page-refresh.js";
import { panelsClient } from "./navigation.js";
import { proposalClient } from "./proposal.js";
import { refreshClient } from "./page-refresh.js";
import { relationClient } from "./relation.js";
import { treeClient } from "./navigation.js";
import type { GoalCollection, GoalsPageData } from "./dom.js";
import { workFrameClient } from "./navigation.js";

/**
 * The framed Goals workbench client (`workbench.clientFactory`): runs inside the plugin's opaque `srcdoc`
 * iframe with the standard `UiPluginClientHost` ports and zero shell DOM privilege (SLIM-06 / C-05 / C-10).
 */
export default function goalsClient(host: UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>): void {
  const readGoalView = mountGoals(host);
  const root = host.root;
  const goalData = root.querySelector<HTMLElement>("#molis-work-data");
  const documentPane = root.querySelector<HTMLElement>("[data-document-pane]");
  if (!goalData || !documentPane) return;

  const { scope, route, showToast } = host;
  const signal = scope.signal;
  // The frame owns the controls and the click handlers for the failure it received.
  const toastError = createFailureToast(root, scope);
  const showError = (fallback: string, error?: unknown) => toastError(error, fallback);
  const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const boardView = root.dataset.boardView || "current";
  document.body.classList.add("immersive-workbench");
  document.body.dataset.desktopShell = "true";
  document.body.dataset.boardView = boardView;

  const archiveView = boardView === "archive";
  const trashView = boardView === "trash";
  const collectionView = archiveView || trashView;
  const documentCollection: GoalCollection = trashView ? "trash" : archiveView ? "archive" : "current";
  const treeScroll = q("[data-tree-scroll]");
  const treeFilter = q("[data-tree-filter]");
  const treeFilterTrigger = q("[data-tree-filter-trigger]");
  const dialog = q<HTMLDialogElement>("[data-create-dialog]");
  const form = q<HTMLFormElement>("[data-create-form]");
  const canvasShell = root.querySelector<HTMLElement>("[data-goal-canvas-shell]");
  const workSurface = root.querySelector<HTMLElement>("[data-goal-node-workspace]");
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
  let placeKey = host.placeKey;
  const storageKey = (collection = documentCollection) => uiStorageBase + ":" + collection + ":" + placeKey;
  const goalMoveReceiptKey = "molis-work-goal-move-receipt:" + projectId;
  const directGoalRequested = root.dataset.directGoal === "true";
  let activeTabItemId: string | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  scope.own(() => { if (saveTimer !== null) clearTimeout(saveTimer); });

  const localPathname = () => host.ownPathname?.() || (trashView ? "/trash" : archiveView ? "/archive" : "/");
  const currentHash = () => host.ownHash?.() || "";
  let lastOwnPath = localPathname();
  let lastOwnHash = currentHash();
  const navigate = (url: string) => {
    if (host.navigateOwn) host.navigateOwn(url);
    else host.openPlugin(GOALS_PLUGIN_ID);
  };
  const replaceLocation = (url: string) => {
    if (host.navigateOwn) host.navigateOwn(url, { replace: true });
    else host.openPlugin(GOALS_PLUGIN_ID);
  };
  const replaceHash = (hash: string) => {
    const path = route(localPathname());
    host.replaceOwnUrl?.(path + hash);
    lastOwnPath = localPathname();
    lastOwnHash = currentHash();
  };
  const clearHash = () => {
    host.replaceOwnUrl?.(route(localPathname()));
    lastOwnPath = localPathname();
    lastOwnHash = currentHash();
  };

  // The optional tab caption has a limit. Keep the full title in the list, history and document.
  const tabTitle = (title: string) => title.length <= UI_ITEM_TITLE_LIMIT ? title : undefined;
  const titleForGoal = (goalId: string, fallback?: string) => visibleGoals().find((item) => item.goal.goal_id === goalId)?.goal.title || fallback || goalId;
  const declareGoal = (goalId: string | null | undefined, fallback?: string) => {
    const title = goalId ? titleForGoal(goalId, fallback) : "";
    const surfaceTitle = root.dataset.workSurfaceLabel || "Goals";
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
  // Where the open Goal goes back to, named on its back button: the view it was opened from, the archive or trash page it belongs to,
  // or Goals itself when it came from elsewhere (the directory, Home, search, a link).
  type Origin = "list" | "canvas" | "kanban" | "goals" | "archive" | "trash";
  const ORIGIN_WORDS: Record<Origin, string> = {
    list: "goals.workbench-stage.list", canvas: "goals.workbench-stage.canvas", kanban: "goals.workbench-stage.board",
    goals: "goals.directory.name", archive: "goals.tree-ui.archive", trash: "goals.tree-ui.trash",
  };
  const isOrigin = (value: unknown): value is Origin => typeof value === "string" && Object.hasOwn(ORIGIN_WORDS, value);
  let origin: Origin = collectionView ? (archiveView ? "archive" : "trash") : "list";
  const openedFrom = (next: Origin) => {
    origin = collectionView ? (archiveView ? "archive" : "trash") : next;
    const place = globalThis.t.text(ORIGIN_WORDS[origin]);
    const back = q("[data-goal-collapse]");
    const label = back?.querySelector("[data-goal-back-label]");
    if (label) label.textContent = place;
    back?.setAttribute("aria-label", globalThis.t.text("goals.chrome.back-to", { place }));
    back?.setAttribute("title", globalThis.t.text("goals.chrome.back-to", { place }));
  };
  const boardOrigin = (): Origin => {
    const view = canvasShell?.dataset.boardView;
    return view === "canvas" || view === "kanban" ? view : "list";
  };
  /** A Goal opened from what is on screen: the board names the way back; a Goal opened from inside another keeps the first one's. */
  const openFromBoard = (goalId: string) => {
    if (root.dataset.workspaceMode !== "focus" || (workSurface?.hidden ?? true)) openedFrom(boardOrigin());
    return navigation.selectGoal(goalId);
  };

  let frameContainer: ReturnType<typeof frameContainerClient> | null = null;
  let workFrame: ReturnType<typeof workFrameClient> | null = null;
  let pendingEventRestore: EventRestore | null = null;

  const readUiState = (): SavedGoalUi => ({
    selected: page.selected,
    collapsed: tree.getCollapsedTreeGoals(),
    treeTop: treeScroll?.scrollTop || 0,
    documentTop: documentPane.scrollTop,
    statuses: tree.getSelectedStatuses(),
    ...momentum.readMomentumState(),
    workspaceMode: root.dataset.workspaceMode || "graph",
    origin,
    goalFactor: documentPane.querySelector<HTMLElement>('[data-goal-factor-tab][aria-selected="true"]')?.dataset.goalFactorTab || "relations",
    disclosures: [...document.querySelectorAll<HTMLDetailsElement>("[data-persist-open][open]")].map((item) => item.dataset.persistOpen),
  });
  const saveUiState = () => { writeStoredJson(storageKey(), readUiState(), "session"); };
  const queueSave = () => {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; saveUiState(); }, 120);
  };
  const applyDocumentState = (ui: SavedGoalUi) => {
    panels.setGoalFactor(panels.goalFactorFromHash() || (ui.selected === page.selected && typeof ui.goalFactor === "string" ? ui.goalFactor : "relations"), false);
    if (ui.selected === page.selected && ui.documentTop != null) documentPane.scrollTop = Number(ui.documentTop || 0);
  };
  const applyUiState = (ui: SavedGoalUi | null | undefined) => {
    if (!ui) return;
    tree.restoreTreeCollapsed(ui.collapsed);
    restoreDisclosures(document.body, ui.disclosures);
    tree.syncGoalCollectionFolds();
    tree.setSelectedStatuses(ui.statuses || []);
    momentum.restoreMomentumState({ canvasView: ui.canvasView as CanvasView | null | undefined });
    tree.filterTree("");
    momentum.restoreGoalGraphViewport();
    eventDocument.bindGoalEventDocument();
    panels.openEventReaderFromHash();
    applyDocumentState(ui);
    if (treeScroll && ui.treeTop != null) treeScroll.scrollTop = Number(ui.treeTop || 0);
  };

  const setWorkspaceMode = (mode: string, persist = true) => {
    root.dataset.workspaceMode = mode;
    if (canvasShell) {
      documentPane.hidden = false;
      momentum.syncGoalWorkspace(mode, true);
      momentum.graphElement()?.removeAttribute("hidden");
      workFrame?.syncGoalMode();
      root.dataset.expanded = canvasShell.dataset.expanded || (mode !== "graph" && Boolean(page.selected) ? "true" : "false");
      if (mode !== "graph" && page.selected) declareGoal(page.selected);
      else if (!frameContainer?.isFrameTabActive()) declareGoal(null);
      const graph = momentum.graphElement();
      graph?.toggleAttribute("inert", canvasShell.dataset.expanded === "true");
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
    if (persist) queueSave();
  };

  const applySelection = (goalId: string, resetScroll: boolean) => {
    const item = visibleGoals().find((entry) => entry.goal.goal_id === goalId);
    if (!item) return false;
    page.selected = goalId;
    momentum.rememberMomentumGoal();
    host.recordSelected?.(goalId, item.goal.title || goalId);
    tree.selectTreeGoal(goalId);
    host.setTitle?.(item.goal.title);
    if (resetScroll) documentPane.scrollTop = 0;
    return true;
  };

  const drafts = formDrafts({ root, drafts: host.drafts, signal,
    failed: (error, retry) => toastError(error, undefined, { retry_save: retry }) });
  const eventDocument = eventDocumentClient({
    documentPane, route, isAbortError, drafts,
    showError,
    showStatus: (message) => showToast(message, false),
    references: host,
    surfaceFor: host.surfaceFor,
    pluginTitle: host.pluginTitle,
    projectReview: host.projectReview,
    reloadDocument: (goalId, restore) => {
      pendingEventRestore = restore || null;
      return loadGoalDocument(goalId);
    },
    // The page's own write is not sent back to it: what comes next is drawn even if it reads as before the answer.
    changedInPlace: () => { page.drawn = undefined; },
  });
  const panels = panelsClient({
    documentPane, activateFocusSection, queueSave,
    openEventReader: eventDocument.openEventReader,
    getHash: currentHash,
    replaceHash,
  });
  let listSelectSeq = 0;
  let listSelectGoal: string | null = null;
  let loadingGoal: { id: string; read: Promise<boolean | null> } | null = null;
  // Board controls and the workbench can both take over while a document is still loading.
  const leaveDocument = () => {
    listSelectSeq += 1;
    listSelectGoal = null;
    loadingGoal = null;
    pendingEventRestore = null;
    cancelGoalDocument();
  };
  const { loadGoalDocument: rawLoadGoalDocument, cancelGoalDocument } = documentClient({
    documentPane, documentCollection, isAbortError, readGoalView,
    recordGone: (goalId) => host.recordGone?.(goalId),
    showError,
    afterReplace: (id, html) => {
      page.documentReplaceGeneration += 1;
      page.drawn = { id, html, generation: page.documentReplaceGeneration };
      relation.updateAllRelationFormPreviews();
      eventDocument.bindGoalEventDocument(pendingEventRestore);
      pendingEventRestore = null;
      panels.openEventReaderFromHash();
      panels.setGoalFactor(panels.goalFactorFromHash() || "relations", false);
    },
  });
  scope.own(cancelGoalDocument);
  const loadGoalDocument = (goalId: string): Promise<boolean | null> => {
    const read = rawLoadGoalDocument(goalId).finally(() => {
      if (loadingGoal?.read === read) loadingGoal = null;
    });
    loadingGoal = { id: goalId, read };
    return read;
  };
  const navLoadGoalDocument = async (goalId: string): Promise<boolean | null> => {
    const seq = listSelectSeq;
    const loaded = await loadGoalDocument(goalId);
    if (seq !== listSelectSeq) return null;
    return loaded;
  };
  const relation = relationClient({
    form, route,
    refreshBoard: (force) => refresh.refreshBoard(force),
    requireFormFacts,
    showFactorReceipt: (...args) => refresh.showFactorReceipt(...args),
  });
  const goalPageBase = () => route(trashView ? "/trash/goals/" : archiveView ? "/archive/goals/" : "/goals/");
  const goalPageUrl = (goalId: string) => goalPageBase() + encodeURIComponent(goalId);
  const refreshBoardSafely = (force?: boolean) => refresh.refreshBoard(force).catch((error) => {
    if (!isAbortError(error)) showToast(globalThis.t.text("goals.page-refresh.update-failed"), true);
  });
  const onGoalLeftView = (goalId: string) => {
    if (page.selected !== goalId) return;
    // The Goal left this page's list: back to the list, with nothing selected that a refresh would follow away from here.
    leaveDocument();
    page.selected = "";
    setWorkspaceMode("graph", false);
    host.replaceOwnUrl?.(route(trashView ? "/trash" : localPathname()));
    lastOwnPath = localPathname();
    lastOwnHash = currentHash();
    requestAnimationFrame(() => treeScroll?.focus({ preventScroll: true }));
  };
  const dialogs = dialogsClient({
    dialog, form, route, drafts,
    refreshBoard: refreshBoardSafely,
    updateRelationPreviews: relation.updateRelationPreviews,
    clearCollectionUiState: () => { writeStoredText(storageKey(), null, "session"); },
    clearCurrentGoalUiState: () => { writeStoredText(storageKey("current"), null, "session"); },
    navigate, selectGoal: (goalId) => navigation.selectGoal(goalId), showToast, showError,
    restored: onGoalLeftView,
  });
  const lifecycle = lifecycleClient({ route, showError, navigate, refreshBoard: refreshBoardSafely, restored: onGoalLeftView });
  const momentum = momentumClient({
    workspace: root, documentCollection, readGoalView,
    selectGoal: (goalId) => openFromBoard(goalId),
    openFrame: (id) => frameContainer?.openFrame(id),
    applySelection: (id) => applySelection(id, false),
    isFrameTabActive: () => frameContainer?.isFrameTabActive() === true,
    isKanbanTabActive: () => frameContainer?.isKanbanTabActive() === true,
    getSelected: () => page.selected,
    queueSave, setWorkspaceMode,
  });
  const tree = treeClient({ treeFilter, treeFilterTrigger, treeScroll, updateGraphVisibility: momentum.updateGraphVisibility, queueSave, saveUiState });
  const navigateToGoal = (goalId: string) => navigate(route("/goals/" + encodeURIComponent(goalId)));
  const navigation = navigationClient({
    trashView, archiveView, documentPane,
    getSelected: () => page.selected,
    navigateToGoal,
    applySelection, loadGoalDocument: navLoadGoalDocument, goalPageUrl,
    pushGoalUrl: (url) => {
      host.replaceOwnUrl?.(url, { push: true });
      lastOwnPath = localPathname();
      lastOwnHash = currentHash();
    },
    getHash: currentHash,
    setWorkspaceMode, saveUiState, localPathname, visibleGoals,
    openEventReaderFromHash: panels.openEventReaderFromHash,
    goalFactorFromHash: panels.goalFactorFromHash,
    setGoalFactor: panels.setGoalFactor,
    revealDeepLinkFromId,
    syncWorkFrame: () => workFrame?.syncGoalMode(),
  });
  const { prepareGoalRefresh } = refreshClient({
    treeScroll, treeFilter, documentPane, dialog,
    readCreateDraft: dialogs.readCreateDraft,
    refreshCreateChoices: dialogs.refreshCreateChoices,
  });
  const refresh = pageRefresh({
    host: {
      route, showToast, scope, readGoalView, replaceLocation,
      saveUiState, readUiState, applyUiState, restoreDisclosures, workspace: root,
    },
    page, goalData, documentPane, treeScroll, dialog, trashView, archiveView, documentCollection, goalMoveReceiptKey,
    parts: () => ({
      prepareGoalRefresh, visibleGoals, applySelection,
      graphElement: momentum.graphElement, loadGoalGraph: momentum.loadGoalGraph,
      restoreTreeCollapsed: tree.restoreTreeCollapsed, syncGoalCollectionFolds: tree.syncGoalCollectionFolds,
      setSelectedStatuses: tree.setSelectedStatuses, filterTree: tree.filterTree, selectTreeGoal: tree.selectTreeGoal,
      updateAllRelationFormPreviews: relation.updateAllRelationFormPreviews,
      bindGoalEventDocument: () => eventDocument.bindGoalEventDocument(), readConversations: () => eventDocument.readConversations(),
      openEventReader: eventDocument.openEventReader,
      setGoalFactor: panels.setGoalFactor,
    }),
  });
  const proposal = proposalClient({
    projectReview: host.projectReview,
    getHash: currentHash,
    clearHash,
    decided: drafts.clear,
    decisionReceiptContext: refresh.decisionReceiptContext,
    refreshBoardWithDecisionReceipt: refresh.refreshBoardWithDecisionReceipt,
  });

  const frameAssetService: FrameAssetService = createFrameAssetService(() => host.frameAssets);

  workFrame = workFrameClient({ documentPane });
  frameContainer = frameContainerClient({
    showToast,
    frameAssets: () => Promise.resolve(frameAssetService),
    async readBlock(target) {
      if (!host.frameAssets) throw new Error(globalThis.t.text("goals.frame-container-client.could-not-load-item"));
      scope.assertCurrent(signal);
      const block = await host.frameAssets.readBlock(target, signal);
      scope.assertCurrent(signal);
      return renderFrameReading(block);
    },
    get placeKey() { return placeKey; },
    visible: () => scope.visible,
    visibleGoals: () => visibleGoals(),
    getSurface: () => GOALS_PLUGIN_ID,
    setWorkSurface: () => { /* already inside the Goals frame */ },
    setWorkspaceMode,
    setMobileView: () => { /* viewport stays shell-owned */ },
    applySelection: (goalId) => applySelection(goalId, false),
    locateGraphNode: (id) => momentum.locateGraphNode(id),
    getProjectId: () => projectId,
    pluginTitle: host.pluginTitle,
    openGoalTab: (id) => host.openItem(GOALS_PLUGIN_ID, id, tabTitle(titleForGoal(id)), "frame"),
    activateGoalsMother: () => {
      leaveDocument();
      if (activeTabItemId) host.openPlugin(GOALS_PLUGIN_ID);
    },
  });

  const showGoalWork = (goalId: string, title?: string, restore?: SavedGoalUi, asTabItem = true): boolean => {
    openedFrom(isOrigin(restore?.origin) ? restore.origin : "goals");
    listSelectSeq += 1;
    listSelectGoal = null;
    activeTabItemId = asTabItem ? goalId : null;
    frameContainer?.releaseFrame();
    declareGoal(goalId, title);
    const known = applySelection(goalId, false);
    if (!known) page.selected = goalId;
    if (workSurface) workSurface.hidden = false;
    const shown = documentPane.querySelector<HTMLElement>("[data-goal-view]")?.dataset.goalView;
    if ((shown !== goalId || loadingGoal) && loadingGoal?.id !== goalId) {
      void loadGoalDocument(goalId).then((loaded) => {
        if (!loaded || page.selected !== goalId || root.dataset.workspaceMode !== "focus") return;
        workFrame?.syncGoalMode();
        if (restore) {
          restoreDisclosures(documentPane, restore.disclosures);
          applyDocumentState(restore);
        }
      });
    } else if (shown === goalId) {
      workFrame?.syncGoalMode();
      requestAnimationFrame(refresh.catchUp);
    }
    setWorkspaceMode("focus", false);
    return true;
  };

  const showGoalFrameView = (goalId: string, title?: string): boolean => {
    if (collectionView) return showGoalWork(goalId, title);
    leaveDocument();
    activeTabItemId = goalId;
    declareGoal(goalId, title);
    applySelection(goalId, false);
    if (frameContainer?.showGoalFrame(goalId) === false) return showGoalWork(goalId, title);
    root.dataset.expanded = "true";
    return true;
  };

  const showBoard = (boardViewChoice?: string) => {
    leaveDocument();
    activeTabItemId = null;
    declareGoal(null);
    frameContainer?.releaseFrame();
    if (workSurface) workSurface.hidden = true;
    if (boardViewChoice === "list") frameContainer?.showList();
    else if (boardViewChoice === "canvas") frameContainer?.showCanvas();
    else if (boardViewChoice === "kanban") frameContainer?.showKanban();
    else frameContainer?.restoreBoard();
    setWorkspaceMode("graph", false);
  };

  const maybeOpenEmptyCreate = () => {
    if (!collectionView && !activeTabItemId && !visibleGoals().length && !q("dialog[open]")) dialogs.openCreate();
  };

  const showReceipts = () => showStoredReceipts(goalMoveReceiptKey, showToast, refresh.showDecisionReceipt);

  tree.bindTreeSearchEvents();
  documentPane.addEventListener("scroll", queueSave, { passive: true, signal });
  tree.bindTreeFilterTrigger();
  dialogs.bindGoalCreateEvents();

  const clearFactorError = (changed: Element) => {
    const changedFactorForm = changed.closest("[data-relation-form], [data-policy-form]");
    if (!changedFactorForm) return;
    changed.removeAttribute("aria-invalid");
    const factorError = changedFactorForm.querySelector<HTMLElement>("[data-relation-error], [data-policy-error]");
    if (factorError) factorError.hidden = true;
  };
  document.addEventListener("change", (event) => {
    const changed = elementOf(event);
    if (!changed) return;
    clearFactorError(changed);
    if (tree.handleTreeStatusChange(changed)) return;
    relation.handleGoalRelationChange(changed);
  }, { signal });
  document.addEventListener("input", (event) => {
    const changed = elementOf(event);
    if (changed) clearFactorError(changed);
  }, { signal });
  document.addEventListener("dblclick", (event) => {
    const goalLink = elementOf(event)?.closest<HTMLElement>("[data-select-goal]");
    if (!goalLink?.closest("[data-goal-stage-list]")) return;
    event.preventDefault();
    frameContainer?.openFrame(goalLink.dataset.selectGoal || "");
  }, { signal });
  document.addEventListener("submit", async (event) => {
    const submittedForm = event.target;
    const trashSubmit = dialogs.handleGoalTrashSubmit(submittedForm, event);
    if (trashSubmit) { await trashSubmit; return; }
    const proposalSubmit = proposal.handleGoalProposalSubmit(submittedForm, event);
    if (proposalSubmit) { await proposalSubmit; return; }
    const relationSubmit = relation.handleGoalRelationSubmit(submittedForm, event);
    if (relationSubmit) await relationSubmit;
  }, { signal });
  let pendingListSelect: string | null = null;
  // The second click of a double click on a list row lands on the Goal its first click just opened: it opens the Goal's frame, as a
  // double click on the row always has, and never presses whatever of the Goal lies under the pointer.
  let listOpenedAt = 0;
  workSurface?.addEventListener("click", (event) => {
    if (Number(event.detail) < 2 || !listSelectGoal || performance.now() - listOpenedAt > 600) return;
    event.preventDefault();
    event.stopPropagation();
    const goalId = listSelectGoal;
    listSelectGoal = null;
    listSelectSeq += 1;
    if (!activeTabItemId && root.dataset.workspaceMode === "focus") {
      showBoard();
      saveUiState();
    }
    frameContainer?.openFrame(goalId);
  }, { capture: true, signal });
  document.addEventListener("click", (event) => {
    const target = elementOf(event);
    if (!target) return;
    if (target.closest("[data-goal-collapse]")) {
      // A Goal in a tab of its own, opened from elsewhere, goes back to Goals' own page; anywhere else the Goal folds away over the
      // view it was opened from, which kept its place.
      if (activeTabItemId && origin === "goals") {
        host.openPlugin(GOALS_PLUGIN_ID);
        return;
      }
      const inItemTab = Boolean(activeTabItemId);
      // Folded away in a tab of its own, the Goal leaves that tab showing the list it went back to, to open another from.
      activeTabItemId = null;
      momentum.collapse();
      if (collectionView && !inItemTab) {
        // The archive and trash pages go back to their list, and their address with them.
        host.replaceOwnUrl?.(route(trashView ? "/trash" : "/archive"));
        lastOwnPath = localPathname();
        lastOwnHash = currentHash();
      }
      return;
    }
    // The Goal this one is part of, and the Goals part of it: the same page shows that Goal, and the way back stays where it was.
    const place = target.closest<HTMLElement>("[data-goal-open]");
    if (place) {
      event.preventDefault();
      const goalId = place.dataset.goalOpen || "";
      if (event.metaKey || event.ctrlKey) host.openBeside(GOALS_PLUGIN_ID, goalId, tabTitle(titleForGoal(goalId)));
      else if (goalId) void navigation.selectGoal(goalId);
      return;
    }
    const frameAction = target.closest<HTMLElement>("[data-goal-open-frame]");
    if (frameAction) {
      const menu = frameAction.closest<HTMLDetailsElement>("details");
      if (menu) menu.open = false;
      frameContainer?.openFrame(frameAction.dataset.goalOpenFrame || "");
      return;
    }
    const copyTrigger = target.closest<HTMLElement>("[data-copy-value]");
    if (copyTrigger) {
      handleCopyTrigger(copyTrigger, host, showToast);
      return;
    }
    const hashAnchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (hashAnchor && !event.defaultPrevented && event.button === 0) {
      const href = hashAnchor.getAttribute("href") || "";
      const targetId = decodeURIComponent(href.slice(1));
      if (targetId) {
        event.preventDefault();
        const reader = panels.eventReaderFromTargetId(targetId);
        const factor = panels.goalFactorFromTargetId(targetId);
        if (reader) eventDocument.openEventReader(reader);
        if (factor) panels.setGoalFactor(factor, true);
        replaceHash("#" + encodeURIComponent(targetId));
        revealDeepLinkFromId(targetId);
        return;
      }
    }
    if (tree.handleTreeDisclosureClick(target)) return;
    if (momentum.handleMomentumNavigationClick(target)) return;
    if (momentum.handleMomentumSelectionClick(target, event)) return;
    if (momentum.handleMomentumZoomClick(target)) return;
    const surfaceLink = target.closest<HTMLElement>("[data-work-surface-link]");
    if (surfaceLink) {
      event.preventDefault();
      const surface = host.surfaceFor(surfaceLink.dataset.workSurfaceLink!);
      if (surface) host.openPlugin(surface);
      return;
    }
    const goalLink = target.closest<HTMLElement>("[data-select-goal]");
    if (goalLink) {
      const goalId = goalLink.dataset.selectGoal || "";
      if (goalLink.closest("[data-goal-stage-list]")) {
        if (Number(event.detail) > 1) {
          listSelectSeq += 1;
          pendingListSelect = null;
          // Undo any inline focus expansion triggered by the first click of this double-click.
          if (listSelectGoal === goalId && !activeTabItemId && root.dataset.workspaceMode === "focus") {
            listSelectGoal = null;
            showBoard();
            saveUiState();
          } else {
            listSelectGoal = null;
          }
          frameContainer?.openFrame(goalId);
        } else if (!activeTabItemId || (workSurface && !workSurface.hidden)) {
          const fromBoard = root.dataset.workspaceMode === "graph";
          const seq = ++listSelectSeq;
          pendingListSelect = goalId;
          queueMicrotask(() => {
            if (pendingListSelect !== goalId || seq !== listSelectSeq) return;
            pendingListSelect = null;
            listSelectGoal = fromBoard ? goalId : null;
            listOpenedAt = fromBoard ? performance.now() : 0;
            void openFromBoard(goalId);
          });
        }
        return;
      }
      const title = tabTitle(goalLink.textContent?.trim() || titleForGoal(goalId));
      if (event.metaKey || event.ctrlKey) host.openBeside(GOALS_PLUGIN_ID, goalId, title);
      else host.openItem(GOALS_PLUGIN_ID, goalId, title);
      return;
    }
    if (dialogs.handleGoalDialogClick(target)) return;
    const focusSectionTrigger = target.closest<HTMLElement>("[data-focus-section-trigger]");
    if (focusSectionTrigger) {
      const factor = focusSectionTrigger.dataset.goalFactorTab;
      if (factor) panels.setGoalFactor(factor, true, true);
      else activateFocusSection(focusSectionTrigger);
      return;
    }
    if (panels.handleGoalFactorClick(target)) return;
    if (relation.handleGoalRelationDisclosureClick(target)) return;
    void lifecycle.handleGoalLifecycleClick(target);
  }, { signal });
  document.addEventListener("keydown", (event) => {
    const currentFocusSection = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-focus-section-trigger]:not([data-goal-factor-tab])") : null;
    if (currentFocusSection && FOCUS_KEYS.includes(event.key)) {
      const triggers = [...(currentFocusSection.closest("[data-focus-section-deck]")?.querySelectorAll<HTMLElement>("[data-focus-section-card-row] > [data-focus-section-card] > [data-focus-section-trigger]") ?? [])];
      const currentIndex = triggers.indexOf(currentFocusSection);
      const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? triggers.length - 1 : (currentIndex + direction + triggers.length) % triggers.length;
      event.preventDefault();
      const nextTrigger = triggers[nextIndex];
      activateFocusSection(nextTrigger);
      nextTrigger?.focus();
      return;
    }
    if (panels.handleGoalFactorKeyboard(event)) return;
    if (tree.handleTreeKeyboard(event)) return;
    dialogs.handleGoalDialogEscape(event);
  }, { signal });

  const restoreUiState = (directId?: string): SavedGoalUi | undefined => {
    const saved = readStoredJson<SavedGoalUi | null>(storageKey(), null, "session");
    if (!saved || typeof saved !== "object") return;
    const selected = saved.selected;
    const focus = saved.workspaceMode === "focus" && typeof selected === "string" && selected !== ""
      && (!directId || directId === selected) && visibleGoals().some(item => item.goal.goal_id === selected);
    if (focus) page.selected = selected;
    applyUiState(saved);
    return focus ? saved : undefined;
  };
  root.addEventListener("molis-work:select-item", (event) => {
    const detail = (event as CustomEvent<{ itemId?: string | null; view?: string; panel?: string; intent?: string } | undefined>).detail;
    if (!detail) return;
    event.preventDefault();
    const moved = placeKey !== host.placeKey;
    let restoredFocus: SavedGoalUi | undefined;
    if (moved) {
      if (saveTimer !== null) {
        clearTimeout(saveTimer);
        saveTimer = null;
        saveUiState();
      }
      placeKey = host.placeKey;
      leaveDocument();
      frameContainer?.restore();
      restoredFocus = restoreUiState(detail.itemId || undefined);
    }
    if (detail.panel === "create-dialog") {
      showBoard();
      dialogs.openCreate();
      return;
    }
    if (typeof detail.itemId === "string" && detail.itemId) {
      // A history page has no current-goal frame. Follow the goal's own route across collections.
      if (collectionView && page.state.goals.some(item => item.goal.goal_id === detail.itemId)) {
        navigateToGoal(detail.itemId);
        return;
      }
      // A Goal opened from elsewhere (the directory, Home, search) is its detail; its work frame is asked for by name.
      if (detail.view === "frame") showGoalFrameView(detail.itemId);
      else showGoalWork(detail.itemId, undefined, restoredFocus);
      return;
    }
    const explicitBoardView = detail.view === "list" || detail.view === "canvas" || detail.view === "kanban";
    if (!explicitBoardView && detail.intent !== "reset") {
      if (restoredFocus) { showGoalWork(page.selected, undefined, restoredFocus, false); return; }
      if (!moved && !activeTabItemId && workSurface && !workSurface.hidden && root.dataset.workspaceMode === "focus") return;
    }
    showBoard(explicitBoardView ? detail.view : undefined);
    if (detail.intent === "reset" || explicitBoardView) saveUiState();
    if (detail.intent === "open") maybeOpenEmptyCreate();
  }, { signal });

  if (host.onOpenRecord) {
    scope.own(host.onOpenRecord(async (request, recordSignal) => {
      const goalId = request.id;
      if (!goalId || (request.kind && request.kind !== "goal")) return false;
      const item = visibleGoals().find((entry) => entry.goal.goal_id === goalId);
      if (!item) return false;
      const inWork = root.dataset.workspaceMode === "focus";
      if (request.reason === "restore" && (activeTabItemId || inWork) && page.selected !== goalId) return false;
      if (!inWork || page.selected !== goalId) showGoalWork(goalId, item.goal.title);
      let selection = listSelectSeq;
      const current = () => !recordSignal.aborted && selection === listSelectSeq && page.selected === goalId;
      if (loadingGoal && (!await loadingGoal.read || !current())) return false;
      const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const mark = (needle: string): boolean => markSearchHit(root, needle, recordSignal);
      if (request.text) {
        await nextFrame();
        if (!current()) return false;
        if (!mark(request.text)) {
          showGoalWork(goalId, item.goal.title);
          selection = listSelectSeq;
          if (loadingGoal && (!await loadingGoal.read || !current())) return false;
          await nextFrame();
          if (!current()) return false;
          mark(request.text);
        }
      }
      requestAnimationFrame(() => { if (current()) q('[data-tree-item][data-goal-id="' + CSS.escape(goalId) + '"]')?.scrollIntoView({ block: "nearest" }); });
      return true;
    }));
  }

  if (host.onOwnUrlChange) {
    scope.own(host.onOwnUrlChange((change) => {
      if (change.pathname !== lastOwnPath) {
        lastOwnPath = change.pathname;
        if (change.pathname !== "/" || collectionView) {
          navigation.handleGoalPopState(new PopStateEvent("popstate", { state: { goalId: page.selected } }));
        }
      }
      if (change.hash !== lastOwnHash) {
        lastOwnHash = change.hash;
        navigation.handleGoalHashChange();
      }
    }));
  }

  scope.own(host.onRefresh(async event => {
    // Match targeted changes against the newly mounted document, not the one being replaced.
    if (loadingGoal) await loadingGoal.read;
    await refresh.onRefresh(event);
  }));
  const catchUp = () => requestAnimationFrame(refresh.catchUp);
  for (const [type, capture] of [["toggle", true], ["focusout", false], ["reset", false], ["visibilitychange", false]] as const) {
    document.addEventListener(type, catchUp, { capture, signal });
  }
  scope.whenVisible(() => {
    frameContainer?.sync();
    requestAnimationFrame(refresh.catchUp);
    return undefined;
  });

  relation.updateRelationPreviews();
  relation.updateAllRelationFormPreviews();
  eventDocument.bindGoalEventDocument();
  void drafts.restorePlans(root);
  const initialGoalId = root.dataset.initialGoalId || page.selected;
  const restoredFocus = restoreUiState(directGoalRequested ? initialGoalId : undefined);
  panels.openEventReaderFromHash();
  const initialFactor = panels.goalFactorFromHash();
  if (initialFactor) panels.setGoalFactor(initialFactor, false);
  const initialHashTarget = decodeURIComponent(currentHash().slice(1));
  if (initialHashTarget) revealDeepLinkFromId(initialHashTarget);

  if (directGoalRequested && page.selected) {
    showGoalWork(page.selected, undefined, restoredFocus, !restoredFocus);
  } else if (restoredFocus && page.selected) {
    showGoalWork(page.selected, undefined, restoredFocus, false);
  } else {
    showBoard();
  }
  showReceipts();
}

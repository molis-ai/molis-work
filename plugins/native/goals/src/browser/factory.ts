import { UI_ITEM_TITLE_LIMIT, type UiPluginClientHost, type UiSerializedFrameAsset } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderFrameReading } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { markRecordText } from "@molis-ai/molis-work-plugin-sdk/open-record";
import { mountGoals } from "./workbench.js";
import { GOALS_PLUGIN_ID } from "../identity.js";
import { dialogsClient } from "./dialogs.js";
import { documentClient } from "./document.js";
import { elementOf } from "./dom.js";
import { type EventRestore, eventDocumentClient } from "./event-document.js";
import type { FrameAsset, FrameAssetService } from "./frame-blocks.js";
import { frameContainerClient } from "./frame-container.js";
import { lifecycleClient } from "./lifecycle.js";
import { momentumClient } from "./momentum.js";
import type { CanvasView } from "./momentum-viewport.js";
import { navigationClient } from "./navigation.js";
import { type PageState, pageRefresh, type SavedGoalUi } from "./page-refresh.js";
import { panelsClient } from "./panels.js";
import { proposalClient } from "./proposal.js";
import { refreshClient } from "./refresh.js";
import { relationClient } from "./relation.js";
import { treeClient } from "./tree.js";
import type { GoalCollection, GoalsPageData } from "./types.js";
import { workFrameClient } from "./work-frame.js";

const FOCUS_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
const isAbortError = (error: unknown): boolean => error instanceof DOMException && error.name === "AbortError";

function requireFormFacts(form: HTMLFormElement, errorBox: HTMLElement | null): boolean {
  const controls = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[required]")];
  const invalid = controls.find((control) => {
    if (control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio")) return !control.checked;
    return !String(control.value || "").trim();
  });
  if (!invalid) return false;
  let disclosure = invalid.closest("details");
  while (disclosure) {
    disclosure.open = true;
    disclosure = disclosure.parentElement?.closest("details") ?? null;
  }
  form.querySelectorAll('[aria-invalid="true"]').forEach((control) => control.removeAttribute("aria-invalid"));
  invalid.setAttribute("aria-invalid", "true");
  const label = invalid.closest("label")?.querySelector(":scope > span")?.textContent?.trim()
    || globalThis.t.text("goals.factory.required-information");
  if (errorBox) {
    errorBox.textContent = globalThis.t.text("goals.factory.complete-field-first-label", { label });
    errorBox.hidden = false;
  }
  requestAnimationFrame(() => invalid.focus());
  return true;
}

function restoreDisclosures(root: Element | null, keys: unknown): void {
  const open = new Set(Array.isArray(keys) ? keys.map(String) : []);
  root?.querySelectorAll<HTMLDetailsElement>("[data-persist-open]").forEach((item) => {
    item.open = open.has(item.dataset.persistOpen ?? "");
  });
}

function revealDetails(target: Element): void {
  let disclosure = target.matches("details") ? target : target.closest("details");
  while (disclosure instanceof HTMLDetailsElement) {
    disclosure.open = true;
    disclosure = disclosure.parentElement?.closest("details") ?? null;
  }
}

function toFrameAsset(asset: UiSerializedFrameAsset): FrameAsset {
  return {
    kind: asset.kind,
    id: asset.id,
    title: asset.title,
    caption: asset.caption,
    readingSurface: asset.readingSurface,
    readingObject: asset.readingObject,
    reading: asset.reading,
    source: asset.sourceId ? asset : undefined,
  };
}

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
  const failureToast = document.createElement("div");
  failureToast.className = "mw-toast mw-toast--host";
  failureToast.dataset.failureToast = "";
  failureToast.setAttribute("role", "status");
  root.append(failureToast);
  scope.own(() => failureToast.remove());
  const showError = (fallback: string, error?: unknown) => molisWorkRequest.toast(failureToast, error, fallback);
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
  const page: PageState = {
    state: initialState,
    selected: q<HTMLElement>("[data-goal-view]:not([hidden])")?.dataset.goalView || (collectionView ? "" : initialState.active_goal_id) || "",
    documentReplaceGeneration: 0,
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
  const labelCollapse = (key: string) => {
    const collapse = q("[data-goal-collapse]");
    collapse?.setAttribute("aria-label", globalThis.t.text(key));
    return collapse;
  };

  const activateFocusSection = (trigger: Element | null | undefined) => {
    const card = trigger?.closest<HTMLElement>("[data-focus-section-card]");
    const deck = card?.closest<HTMLElement>("[data-focus-section-deck]");
    if (!card || !deck) return false;
    const sectionKey = card.dataset.focusSectionCard;
    deck.dataset.activeSection = sectionKey;
    deck.querySelectorAll("[data-focus-section-card-row] > [data-focus-section-card]").forEach((candidate) => {
      const active = candidate === card;
      candidate.classList.toggle("is-active", active);
      candidate.querySelector(":scope > [data-focus-section-trigger]")?.setAttribute("aria-expanded", String(active));
    });
    deck.querySelectorAll<HTMLElement>(":scope > [data-focus-section-stage] > [data-focus-section-body]").forEach((body) => {
      const active = body.dataset.focusSectionBody === sectionKey;
      body.classList.toggle("is-active", active);
      body.setAttribute("aria-hidden", String(!active));
      body.toggleAttribute("inert", !active);
    });
    return true;
  };
  const revealFocusTarget = (target: Element | null | undefined) => {
    const card = target?.closest<HTMLElement>("[data-focus-section-card]");
    const body = target?.closest<HTMLElement>("[data-focus-section-body]");
    const deck = card?.closest("[data-focus-section-deck]") || body?.closest("[data-focus-section-deck]");
    const sectionKey = card?.dataset.focusSectionCard || body?.dataset.focusSectionBody;
    const trigger = sectionKey ? deck?.querySelector('[data-focus-section-trigger="' + CSS.escape(sectionKey) + '"]') : null;
    return trigger ? activateFocusSection(trigger) : false;
  };
  const revealDeepLinkFromId = (targetId: string) => {
    const target = targetId ? document.getElementById(targetId) : null;
    if (!target) return null;
    revealFocusTarget(target);
    revealDetails(target);
    requestAnimationFrame(() => target.scrollIntoView({ behavior: "auto", block: "start" }));
    return target;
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
    goalFactor: documentPane.querySelector<HTMLElement>('[data-goal-factor-tab][aria-selected="true"]')?.dataset.goalFactorTab || "relations",
    disclosures: [...document.querySelectorAll<HTMLDetailsElement>("[data-persist-open][open]")].map((item) => item.dataset.persistOpen),
  });
  const saveUiState = () => {
    try { sessionStorage.setItem(storageKey(), JSON.stringify(readUiState())); }
    catch { /* unavailable sessionStorage keeps state in memory */ }
  };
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
      root.dataset.expanded = Boolean(page.selected) ? "true" : "false";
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

  const eventDocument = eventDocumentClient({
    documentPane, route, isAbortError,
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
    afterReplace: () => {
      page.documentReplaceGeneration += 1;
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
  const dialogs = dialogsClient({
    dialog, form, route,
    refreshBoard: () => refresh.refreshBoard().catch((error) => { if (!isAbortError(error)) showToast(globalThis.t.text("goals.page-refresh.update-failed"), true); }),
    updateRelationPreviews: relation.updateRelationPreviews,
    clearCollectionUiState: () => { try { sessionStorage.removeItem(storageKey()); } catch { /* ignore storage failure */ } },
    clearCurrentGoalUiState: () => { try { sessionStorage.removeItem(storageKey("current")); } catch { /* ignore storage failure */ } },
    navigate,
  });
  const lifecycle = lifecycleClient({ route, showError, navigate });
  const momentum = momentumClient({
    workspace: root, documentCollection, readGoalView,
    selectGoal: (goalId) => navigation.selectGoal(goalId),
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
      bindGoalEventDocument: () => eventDocument.bindGoalEventDocument(),
      openEventReader: eventDocument.openEventReader,
      setGoalFactor: panels.setGoalFactor,
    }),
  });
  const proposal = proposalClient({
    projectReview: host.projectReview,
    getHash: currentHash,
    clearHash,
    decisionReceiptContext: refresh.decisionReceiptContext,
    refreshBoardWithDecisionReceipt: refresh.refreshBoardWithDecisionReceipt,
  });

  const frameAssetService: FrameAssetService = {
    async list(readSignal) {
      if (!host.frameAssets) return [];
      return (await host.frameAssets.list(readSignal)).map(toFrameAsset);
    },
    async resolve(asset, readSignal) {
      if (!host.frameAssets) return undefined;
      const serialized = asset.source && typeof asset.source === "object" && "sourceId" in asset.source && "reference" in asset.source
        ? asset.source as UiSerializedFrameAsset
        : null;
      if (!serialized) return asset;
      const resolved = await host.frameAssets.resolve(serialized, readSignal);
      return resolved ? toFrameAsset(resolved) : undefined;
    },
    async drag(value, readSignal) {
      if (!host.frameAssets) return undefined;
      const resolved = await host.frameAssets.drag(value, readSignal);
      return resolved ? toFrameAsset(resolved) : undefined;
    },
  };

  workFrame = workFrameClient({ documentPane, getSelected: () => page.selected, getState: () => page.state });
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
    labelCollapse("goals.chrome.back-goal-canvas")?.setAttribute("title", globalThis.t.text("goals.chrome.back-goal-canvas"));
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
    labelCollapse("goals.page-client.collapse-goal-return-canvas");
    if (boardViewChoice === "list") frameContainer?.showList();
    else if (boardViewChoice === "canvas") frameContainer?.showCanvas();
    else if (boardViewChoice === "kanban") frameContainer?.showKanban();
    else frameContainer?.restoreBoard();
    setWorkspaceMode("graph", false);
  };

  const maybeOpenEmptyCreate = () => {
    if (!collectionView && !activeTabItemId && !visibleGoals().length && !q("dialog[open]")) dialogs.openCreate();
  };

  const showReceipts = () => {
    try {
      const goalMoveReceipt = JSON.parse(sessionStorage.getItem(goalMoveReceiptKey) || "null") as { message?: string } | null;
      sessionStorage.removeItem(goalMoveReceiptKey);
      if (goalMoveReceipt?.message) showToast(goalMoveReceipt.message);
    } catch {
      try { sessionStorage.removeItem(goalMoveReceiptKey); } catch { /* ignore storage failure */ }
    }
    try {
      const storedDecisionReceipt = JSON.parse(sessionStorage.getItem("molis-work-decision-receipt") || "null") as { message?: string; context?: unknown } | null;
      sessionStorage.removeItem("molis-work-decision-receipt");
      if (storedDecisionReceipt?.message) {
        refresh.showDecisionReceipt(storedDecisionReceipt.message, storedDecisionReceipt.context as Parameters<typeof refresh.showDecisionReceipt>[1]);
      }
    } catch {
      try { sessionStorage.removeItem("molis-work-decision-receipt"); } catch { /* ignore storage failure */ }
    }
  };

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
  document.addEventListener("click", (event) => {
    const target = elementOf(event);
    if (!target) return;
    if (target.closest("[data-goal-collapse]")) {
      if (activeTabItemId) host.setItemView?.(undefined);
      return;
    }
    const copyTrigger = target.closest<HTMLElement>("[data-copy-value]");
    if (copyTrigger) {
      const value = copyTrigger.dataset.copyValue || "";
      if (value) {
        const copyFn = (window as Window & {
          molisCopy?: (button: HTMLElement, text: string, labels?: { done?: string; failed?: string }) => Promise<boolean>;
        }).molisCopy;
        if (copyFn) {
          void copyFn(copyTrigger, value, {
            done: globalThis.t.text("goals.factory.copied"),
            failed: globalThis.t.text("goals.factory.could-not-copy"),
          }).then((ok) => {
            if (!ok) showToast(globalThis.t.text("goals.factory.clipboard-unavailable-copy-manually"), true);
          });
        } else {
          void host.copyText(value).catch(() => showToast(globalThis.t.text("goals.factory.clipboard-unavailable-copy-manually"), true));
        }
      }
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
            void navigation.selectGoal(goalId);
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
    let saved: SavedGoalUi | null;
    try { saved = JSON.parse(sessionStorage.getItem(storageKey()) || "null") as SavedGoalUi | null; }
    catch { return; }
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
      if (detail.view === "work") showGoalWork(detail.itemId, undefined, restoredFocus);
      else showGoalFrameView(detail.itemId);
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
      if (!inWork || page.selected !== goalId) showGoalFrameView(goalId, item.goal.title);
      let selection = listSelectSeq;
      const current = () => !recordSignal.aborted && selection === listSelectSeq && page.selected === goalId;
      if (loadingGoal && (!await loadingGoal.read || !current())) return false;
      const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const mark = (needle: string): boolean => {
        if (!markRecordText(root, needle, { signal: recordSignal })) return false;
        const lower = needle.trim().toLowerCase();
        document.documentElement.dataset.searchHit = lower;
        const clear = () => { if (document.documentElement.dataset.searchHit === lower) delete document.documentElement.dataset.searchHit; };
        recordSignal.addEventListener("abort", clear, { once: true });
        setTimeout(clear, 6000);
        return true;
      };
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
  const initialGoalId = root.dataset.initialGoalId || page.selected;
  const restoredFocus = restoreUiState(directGoalRequested ? initialGoalId : undefined);
  panels.openEventReaderFromHash();
  const initialFactor = panels.goalFactorFromHash();
  if (initialFactor) panels.setGoalFactor(initialFactor, false);
  const initialHashTarget = decodeURIComponent(currentHash().slice(1));
  if (initialHashTarget) revealDeepLinkFromId(initialHashTarget);

  if (directGoalRequested && page.selected) {
    if (restoredFocus) showGoalWork(page.selected, undefined, restoredFocus, false);
    else showGoalFrameView(page.selected);
  } else if (collectionView && page.selected) {
    declareGoal(page.selected);
    applySelection(page.selected, false);
  } else if (restoredFocus && page.selected) {
    showGoalWork(page.selected, undefined, restoredFocus, false);
  } else {
    showBoard();
  }
  showReceipts();
}

import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { GOALS_PLUGIN_ID } from "../identity.js";
import type { dialogsClient } from "./dialogs.js";
import { elementOf, goalRoutePart, FOCUS_KEYS, activateFocusSection, revealDeepLinkFromId, markSearchHit, handleCopyTrigger, type GoalsPageData } from "./dom.js";
import type { eventDocumentClient } from "./event-document.js";
import type { frameContainerClient } from "./frame-container.js";
import type { lifecycleClient } from "./lifecycle.js";
import type { momentumClient } from "./momentum.js";
import type { navigationClient, panelsClient, treeClient } from "./navigation.js";
import type { PageState, pageRefresh, SavedGoalUi } from "./page-refresh.js";
import type { proposalClient } from "./proposal.js";
import type { relationClient } from "./relation.js";

export type GoalOrigin = "list" | "canvas" | "kanban" | "goals" | "archive" | "trash";

export interface GoalsBindingsPorts {
  readonly host: UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLImageElement | HTMLIFrameElement>;
  readonly root: HTMLElement;
  readonly documentPane: HTMLElement;
  readonly workSurface: HTMLElement | null;
  readonly page: PageState;
  readonly collectionView: boolean;
  readonly trashView: boolean;
  readonly signal: AbortSignal;
  readonly q: <T extends Element = HTMLElement>(selector: string) => T | null;
  readonly visibleGoals: (source?: GoalsPageData) => GoalsPageData["goals"];
  readonly titleForGoal: (goalId: string, fallback?: string) => string;
  readonly tabTitle: (title: string) => string | undefined;
  readonly localPathname: () => string;
  readonly currentHash: () => string;
  readonly replaceHash: (hash: string) => void;
  readonly getOrigin: () => GoalOrigin;
  readonly getActiveTabItemId: () => string | null;
  readonly setActiveTabItemId: (id: string | null) => void;
  readonly getPlaceKey: () => string;
  readonly setPlaceKey: (key: string) => void;
  readonly getLastOwnPath: () => string;
  readonly setLastOwnPath: (path: string) => void;
  readonly getLastOwnHash: () => string;
  readonly setLastOwnHash: (hash: string) => void;
  readonly getListSelectSeq: () => number;
  readonly bumpListSelectSeq: () => number;
  readonly getListSelectGoal: () => string | null;
  readonly setListSelectGoal: (goalId: string | null) => void;
  readonly getLoadingGoal: () => { id: string; read: Promise<boolean | null> } | null;
  readonly flushQueuedSave: () => void;
  readonly queueSave: () => void;
  readonly saveUiState: () => void;
  readonly restoreUiState: (directId?: string) => SavedGoalUi | undefined;
  readonly leaveDocument: () => void;
  readonly openFromBoard: (goalId: string) => Promise<void> | void;
  readonly showGoalWork: (goalId: string, title?: string, restore?: SavedGoalUi, asTabItem?: boolean) => boolean;
  readonly showGoalFrameView: (goalId: string, title?: string) => boolean;
  readonly showBoard: (boardViewChoice?: string) => void;
  readonly maybeOpenEmptyCreate: () => void;
  readonly navigateToGoal: (goalId: string) => void;
  readonly tree: ReturnType<typeof treeClient>;
  readonly dialogs: ReturnType<typeof dialogsClient>;
  readonly proposal: ReturnType<typeof proposalClient>;
  readonly relation: ReturnType<typeof relationClient>;
  readonly panels: ReturnType<typeof panelsClient>;
  readonly eventDocument: ReturnType<typeof eventDocumentClient>;
  readonly momentum: ReturnType<typeof momentumClient>;
  readonly navigation: ReturnType<typeof navigationClient>;
  readonly lifecycle: ReturnType<typeof lifecycleClient>;
  readonly refresh: ReturnType<typeof pageRefresh>;
  readonly frameContainer: ReturnType<typeof frameContainerClient> | null;
}

function clearFactorError(changed: Element): void {
  const changedFactorForm = changed.closest("[data-relation-form], [data-policy-form]");
  if (!changedFactorForm) return;
  changed.removeAttribute("aria-invalid");
  const factorError = changedFactorForm.querySelector<HTMLElement>("[data-relation-error], [data-policy-error]");
  if (factorError) factorError.hidden = true;
}

interface ListClickState {
  pendingListSelect: string | null;
  listOpenedAt: number;
}

function handleGoalsDocumentClick(ports: GoalsBindingsPorts, clickState: ListClickState, event: MouseEvent): void {
  const {
    host, root, workSurface, collectionView, trashView,
    titleForGoal, tabTitle, localPathname, currentHash, replaceHash,
    getOrigin, getActiveTabItemId, setActiveTabItemId,
    bumpListSelectSeq, getListSelectSeq, getListSelectGoal, setListSelectGoal,
    saveUiState, openFromBoard, showBoard,
    tree, dialogs, relation, panels, eventDocument, momentum, navigation, lifecycle, frameContainer,
  } = ports;
  const target = elementOf(event);
  if (!target) return;
  if (target.closest("[data-goal-collapse]")) {
    // A Goal in a tab of its own, opened from elsewhere, goes back to Goals' own page; anywhere else the Goal folds away over the
    // view it was opened from, which kept its place.
    if (getActiveTabItemId() && getOrigin() === "goals") {
      host.openPlugin(GOALS_PLUGIN_ID);
      return;
    }
    const inItemTab = Boolean(getActiveTabItemId());
    // Folded away in a tab of its own, the Goal leaves that tab showing the list it went back to, to open another from.
    setActiveTabItemId(null);
    momentum.collapse();
    if (collectionView && !inItemTab) {
      // The archive and trash pages go back to their list, and their address with them.
      host.replaceOwnUrl?.(host.route(trashView ? "/trash" : "/archive"));
      ports.setLastOwnPath(localPathname());
      ports.setLastOwnHash(currentHash());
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
    handleCopyTrigger(copyTrigger, host, host.showToast);
    return;
  }
  const hashAnchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
  if (hashAnchor && !event.defaultPrevented && event.button === 0) {
    const href = hashAnchor.getAttribute("href") || "";
    const targetId = goalRoutePart(href.slice(1));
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
        bumpListSelectSeq();
        clickState.pendingListSelect = null;
        // Undo any inline focus expansion triggered by the first click of this double-click.
        if (getListSelectGoal() === goalId && !getActiveTabItemId() && root.dataset.workspaceMode === "focus") {
          setListSelectGoal(null);
          showBoard();
          saveUiState();
        } else {
          setListSelectGoal(null);
        }
        frameContainer?.openFrame(goalId);
      } else if (!getActiveTabItemId() || (workSurface && !workSurface.hidden)) {
        const fromBoard = root.dataset.workspaceMode === "graph";
        const seq = bumpListSelectSeq();
        clickState.pendingListSelect = goalId;
        queueMicrotask(() => {
          if (clickState.pendingListSelect !== goalId || seq !== getListSelectSeq()) return;
          clickState.pendingListSelect = null;
          setListSelectGoal(fromBoard ? goalId : null);
          clickState.listOpenedAt = fromBoard ? performance.now() : 0;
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
}

/** Global DOM event delegation and single/double-click arbitration for the Goals frame. */
export function bindGoalsDomEvents(ports: GoalsBindingsPorts): void {
  const { documentPane, workSurface, root, signal, queueSave, saveUiState, showBoard, tree, dialogs, proposal, relation, panels, frameContainer } = ports;
  tree.bindTreeSearchEvents();
  documentPane.addEventListener("scroll", queueSave, { passive: true, signal });
  tree.bindTreeFilterTrigger();
  dialogs.bindGoalCreateEvents();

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

  const clickState: ListClickState = { pendingListSelect: null, listOpenedAt: 0 };
  // The second click of a double click on a list row lands on the Goal its first click just opened: it opens the Goal's frame, as a
  // double click on the row always has, and never presses whatever of the Goal lies under the pointer.
  workSurface?.addEventListener("click", (event) => {
    const goalId = ports.getListSelectGoal();
    if (Number(event.detail) < 2 || !goalId || performance.now() - clickState.listOpenedAt > 600) return;
    event.preventDefault();
    event.stopPropagation();
    ports.setListSelectGoal(null);
    ports.bumpListSelectSeq();
    if (!ports.getActiveTabItemId() && root.dataset.workspaceMode === "focus") {
      showBoard();
      saveUiState();
    }
    frameContainer?.openFrame(goalId);
  }, { capture: true, signal });

  document.addEventListener("click", (event) => handleGoalsDocumentClick(ports, clickState, event), { signal });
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
}

/** Host shell bridge: `select-item`, search-hit open/retry (`onOpenRecord`), URL changes, refresh, and visibility catch-up. */
export function bindGoalsHostBridge(ports: GoalsBindingsPorts): void {
  const {
    host, root, workSurface, page, collectionView, signal, q,
    visibleGoals, flushQueuedSave, saveUiState, restoreUiState, leaveDocument,
    showGoalWork, showGoalFrameView, showBoard, maybeOpenEmptyCreate, navigateToGoal,
    dialogs, navigation, refresh, frameContainer,
  } = ports;
  const { scope } = host;

  root.addEventListener("molis-work:select-item", (event) => {
    const detail = (event as CustomEvent<{ itemId?: string | null; view?: string; panel?: string; intent?: string } | undefined>).detail;
    if (!detail) return;
    event.preventDefault();
    const moved = ports.getPlaceKey() !== host.placeKey;
    let restoredFocus: SavedGoalUi | undefined;
    if (moved) {
      flushQueuedSave();
      ports.setPlaceKey(host.placeKey);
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
      if (!moved && !ports.getActiveTabItemId() && workSurface && !workSurface.hidden && root.dataset.workspaceMode === "focus") return;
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
      if (request.reason === "restore" && (ports.getActiveTabItemId() || inWork) && page.selected !== goalId) return false;
      if (!inWork || page.selected !== goalId) showGoalWork(goalId, item.goal.title);
      let selection = ports.getListSelectSeq();
      const current = () => !recordSignal.aborted && selection === ports.getListSelectSeq() && page.selected === goalId;
      const loading = () => ports.getLoadingGoal();
      if (loading() && (!await loading()!.read || !current())) return false;
      const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const mark = (needle: string): boolean => markSearchHit(root, needle, recordSignal);
      if (request.text) {
        await nextFrame();
        if (!current()) return false;
        if (!mark(request.text)) {
          showGoalWork(goalId, item.goal.title);
          selection = ports.getListSelectSeq();
          if (loading() && (!await loading()!.read || !current())) return false;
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
      if (change.pathname !== ports.getLastOwnPath()) {
        ports.setLastOwnPath(change.pathname);
        if (change.pathname !== "/" || collectionView) {
          navigation.handleGoalPopState(new PopStateEvent("popstate", { state: { goalId: page.selected } }));
        }
      }
      if (change.hash !== ports.getLastOwnHash()) {
        ports.setLastOwnHash(change.hash);
        navigation.handleGoalHashChange();
      }
    }));
  }

  scope.own(host.onRefresh(async event => {
    // Match targeted changes against the newly mounted document, not the one being replaced.
    const loading = ports.getLoadingGoal();
    if (loading) await loading.read;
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
}

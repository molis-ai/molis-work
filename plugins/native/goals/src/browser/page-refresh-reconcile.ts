import type { GoalCollection, GoalListItem, GoalNavigation, GoalsPageData, ReadGoalView, Route, ShowToast } from "./dom.js";
import type { UiClientScope } from "@molis-ai/molis-work-contracts/platform/ui";
import { keepUnsent } from "./dom.js";
import { safeJsonScriptLiteral } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface RefreshHost {
  readonly treeScroll: HTMLElement | null;
  readonly treeFilter: HTMLElement | null;
  readonly documentPane: HTMLElement;
  readonly dialog: HTMLDialogElement | null;
  readonly readCreateDraft: () => unknown;
  readonly refreshCreateChoices: (nextDialog: Element, draft: unknown) => void;
}

/** The selection and any move inferred from the next frame contents, ready to apply. */
export interface GoalRefresh {
  readonly nextSelected: string;
  readonly move: { readonly path: string; readonly message: string } | null;
  readonly apply: () => void;
}

/** Saved UI state kept in sessionStorage for the Goals frame. */
export type SavedGoalUi = Record<string, unknown> & { readonly disclosures?: unknown };

/** What the Goals frame client and its refresh share and both change. */
export interface PageState {
  state: GoalsPageData;
  selected: string;
  documentReplaceGeneration: number;
  /** The markup the document on show was drawn from, before the page touched it; undefined when none is open or it has changed in place since. */
  drawn?: { readonly id: string; readonly html: string; readonly generation: number } | undefined;
}

/** The narrow host ports the Goals refresh controller needs. */
export interface PageRefreshHost {
  readonly route: Route;
  readonly showToast: ShowToast;
  readonly scope: Pick<UiClientScope, "visible" | "signal" | "assertCurrent">;
  readonly readGoalView: ReadGoalView;
  readonly replaceLocation: (path: string) => void;
  readonly saveUiState: () => void;
  readonly readUiState: () => SavedGoalUi;
  readonly applyUiState: (ui: SavedGoalUi) => void;
  readonly restoreDisclosures: (root: Element | null, disclosures: unknown) => void;
  readonly workspace: HTMLElement;
}

/** The parts of the client the refresh calls, read when it runs (they are built after it). */
export interface RefreshParts {
  prepareGoalRefresh(parsed: Document, navigation: Pick<GoalsPageData, "active_goal_id" | "goals" | "archived_goals" | "trashed_goals">, items: readonly GoalListItem[], refreshGoalId: string, collectionPath: string, collectionOnly: boolean, documentVisible: boolean): GoalRefresh;
  visibleGoals(source?: GoalsPageData): readonly GoalListItem[];
  applySelection(goalId: string, resetScroll: boolean): boolean;
  graphElement(): HTMLElement | null;
  loadGoalGraph(force?: boolean, signal?: AbortSignal): Promise<unknown>;
  restoreTreeCollapsed(collapsed: unknown): void;
  syncGoalCollectionFolds(): void;
  setSelectedStatuses(statuses: unknown): void;
  filterTree(query: string): void;
  selectTreeGoal(goalId: string): void;
  updateAllRelationFormPreviews(): void;
  bindGoalEventDocument(): void;
  /** Reads again which conversations worked on the Goal on show; a document drawn again does so itself. */
  readConversations(): void;
  openEventReader(name: string): void;
  setGoalFactor(factor: string, persist?: boolean, updateHash?: boolean): boolean;
}

export interface RefreshContext {
  readonly host: PageRefreshHost;
  readonly page: PageState;
  readonly goalData: HTMLElement;
  readonly documentPane: HTMLElement;
  readonly treeScroll: HTMLElement | null;
  readonly dialog: HTMLDialogElement | null;
  readonly trashView: boolean;
  readonly archiveView: boolean;
  readonly documentCollection: GoalCollection;
  readonly goalMoveReceiptKey: string;
  readonly parts: () => RefreshParts;
}

export interface ReceiptContext { readonly goalTitle: string; readonly goalHref: string }

/** What a board refresh keeps: scroll, open dialogs and drafts. */
export function refreshClient(host: RefreshHost) {
  const { treeScroll, treeFilter, documentPane, dialog, readCreateDraft, refreshCreateChoices } = host;

  const prepareGoalRefresh = (parsed: ParentNode, navigation: GoalNavigation, currentGoals: readonly GoalListItem[], goalId: string,
    collectionPath: string, collectionOnly = false, followSelection = true): GoalRefresh => {
    const renderedGoalId = parsed.querySelector<HTMLElement>("[data-goal-view]")?.dataset.goalView || "";
    const goalStillExists = currentGoals.some((item) => item.goal.goal_id === goalId);
    // The archive and trash pages open on their list: the project's current Goal is never theirs to select.
    const nextSelected = renderedGoalId ||
      (goalStillExists ? goalId : collectionPath === "/" ? navigation.active_goal_id || "" : "");
    const nextTree = parsed.querySelector("[data-tree-scroll]");
    const nextDocument = parsed.querySelector("[data-document-pane]");
    const nextFooter = parsed.querySelector("[data-tree-footer]");
    const nextFilter = parsed.querySelector("[data-tree-filter]");
    const nextDialog = parsed.querySelector("[data-create-dialog]");
    // The tree footer is optional: the current layout has none, and requiring it made every
    // full-page fallback fail silently.
    if (!nextTree || (!collectionOnly && !nextDocument)) throw new Error(globalThis.t.text("goals.refresh-client.data-incomplete"));

    let move: GoalRefresh["move"] = null;
    if (followSelection && goalId && !goalStillExists) {
      const movedToCurrent = navigation.goals.some((item) => item.goal.goal_id === goalId);
      const movedToArchive = navigation.archived_goals.some((item) => item.goal.goal_id === goalId);
      const movedToTrash = navigation.trashed_goals.some((item) => item.goal.goal_id === goalId);
      const path = movedToCurrent
        ? "/goals/" + encodeURIComponent(goalId)
        : movedToArchive
          ? "/archive/goals/" + encodeURIComponent(goalId)
          : movedToTrash
            ? "/trash/goals/" + encodeURIComponent(goalId)
            : collectionPath;
      const message = movedToCurrent
        ? globalThis.t.text("goals.refresh-client.goal-was-restored-current-goals-same-goal-remains")
        : movedToArchive
          ? globalThis.t.text("goals.refresh-client.goal-was-archived-same-archived-goal-remains-open")
          : movedToTrash
            ? globalThis.t.text("goals.refresh-client.goal-was-moved-trash-same-goal-remains-open")
            : globalThis.t.text("goals.refresh-client.goal-no-longer-current-collection-so-list-open");
      move = { path, message };
    }

    // Called only after the page rechecks selection and interaction guards.
    const apply = () => {
      const createDraft = dialog?.open ? readCreateDraft() : null;
      // The list and the Goal on show each hold their own forms.
      const putBack = [keepUnsent(treeScroll), ...(collectionOnly ? [] : [keepUnsent(documentPane)])];
      if (treeScroll) (treeScroll.querySelector("[data-goal-list-view]") ?? treeScroll).innerHTML = (nextTree.querySelector("[data-goal-list-view]") ?? nextTree).innerHTML;
      if (!collectionOnly && nextDocument) {
        documentPane.classList.add("is-syncing");
        const currentSurface = documentPane.querySelector('[data-goal-surface]');
        const nextSurface = nextDocument.querySelector('[data-goal-surface]');
        if (currentSurface && nextSurface) currentSurface.replaceChildren(...nextSurface.childNodes);
        else documentPane.replaceChildren(...nextDocument.childNodes);
      }
      for (const put of putBack) put();
      if (nextFilter && treeFilter) treeFilter.innerHTML = nextFilter.innerHTML;
      const footer = document.querySelector("[data-tree-footer]");
      if (footer && nextFooter) footer.innerHTML = nextFooter.innerHTML;
      if (nextDialog) refreshCreateChoices(nextDialog, createDraft);
    };
    return { nextSelected, move, apply };
  };

  return { prepareGoalRefresh };
}

/** Puts a refreshed page in place: the Goals lists always, the open Goal's document unless only the lists were read. */
export function applyBoardRefresh(
  context: RefreshContext,
  goalRefresh: GoalRefresh,
  nextState: GoalsPageData,
  applyCollectionOnly: boolean,
  stage: boolean,
  readerPlace: () => () => void,
  goalStageVisible: () => boolean,
  signal?: AbortSignal,
  drawn?: { readonly id: string; readonly html: string },
): void {
  const { host, page, goalData, documentPane, treeScroll, parts } = context;
  const { readUiState, applyUiState, restoreDisclosures, workspace } = host;
  const p = parts();
  const ui = readUiState();
  const treePosition = treeScroll?.scrollTop ?? 0, keepPlace = readerPlace(), selected = page.selected;
  const existingReceipt = document.querySelector<HTMLElement>("[data-decision-receipt]");
  const receiptFocused = Boolean(existingReceipt && document.activeElement === existingReceipt);
  goalRefresh.apply();
  if (existingReceipt && !existingReceipt.isConnected) {
    const receiptHost = document.querySelector("[data-goal-decision-panel]") || document.querySelector("[data-goal-event-document]");
    if (receiptHost) {
      const anchor = receiptHost.querySelector(".mw-detail-header, .goal-workspace-hero");
      if (anchor) anchor.after(existingReceipt);
      else receiptHost.prepend(existingReceipt);
      if (receiptFocused) existingReceipt.focus({ preventScroll: true });
    }
  }
  page.state = nextState;
  goalData.textContent = safeJsonScriptLiteral(page.state);
  if (!applyCollectionOnly) {
    page.selected = goalRefresh.nextSelected;
    if (page.selected) p.applySelection(page.selected, false);
  }
  const refreshedGraph = p.graphElement();
  if (stage && refreshedGraph?.dataset.loaded === "true") {
    if (workspace.dataset.workspaceMode === "graph" || goalStageVisible()) void p.loadGoalGraph(true, signal);
    else refreshedGraph.dataset.loaded = "false";
  }
  if (applyCollectionOnly) {
    p.restoreTreeCollapsed(ui.collapsed);
    restoreDisclosures(treeScroll, ui.disclosures);
    p.syncGoalCollectionFolds();
    p.setSelectedStatuses(ui.statuses);
    p.filterTree("");
    p.selectTreeGoal(page.selected);
    if (treeScroll) treeScroll.scrollTop = treePosition;
  } else {
    applyUiState(ui);
    p.updateAllRelationFormPreviews();
    page.drawn = drawn && { ...drawn, generation: page.documentReplaceGeneration };
    p.bindGoalEventDocument();
    if (page.selected === selected) keepPlace();
    requestAnimationFrame(() => { if (!signal?.aborted) documentPane.classList.remove("is-syncing"); });
  }
}

export function buildDecisionReceiptContext(route: Route, decisionForm: Element): ReceiptContext {
  const goalDocument = decisionForm.closest<HTMLElement>("[data-goal-event-document]");
  const goalTitle = goalDocument?.querySelector("h1")?.textContent?.trim() || "";
  const goalId = goalDocument?.dataset.goalView || "";
  return { goalTitle, goalHref: goalId ? route("/goals/" + encodeURIComponent(goalId)) : "" };
}

export function renderDecisionReceipt(showToast: ShowToast, message: string, receiptCtx?: ReceiptContext | null): void {
  const receiptHost = document.querySelector("[data-goal-decision-panel]") || document.querySelector("[data-goal-event-document]");
  if (!receiptHost) {
    showToast(message);
    return;
  }
  receiptHost.querySelector("[data-decision-receipt]")?.remove();
  const receipt = document.createElement("aside");
  receipt.className = "decision-receipt";
  receipt.dataset.decisionReceipt = "true";
  receipt.setAttribute("role", "status");
  receipt.setAttribute("tabindex", "-1");
  const copy = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = globalThis.t.text("goals.page-client-refresh.decision-was-saved");
  const detail = document.createElement("span");
  detail.textContent = message + " " + (receiptHost.querySelector(".decision-record") ? globalThis.t.text("goals.page-client-refresh.next-continue-remaining-decisions-below") : globalThis.t.text("goals.page-client-refresh.next-return-goal-review-result"));
  copy.append(title, detail);
  receipt.append(copy);
  if (receiptCtx?.goalHref) {
    const link = document.createElement("a");
    link.href = receiptCtx.goalHref;
    link.textContent = receiptCtx.goalTitle ? globalThis.t.text("goals.page-client-refresh.return-title", { title: receiptCtx.goalTitle }) : globalThis.t.text("goals.page-client-refresh.return-goal");
    receipt.append(link);
  }
  const receiptAnchor = receiptHost.querySelector(".mw-detail-header, .goal-workspace-hero");
  if (receiptAnchor) receiptAnchor.after(receipt);
  else receiptHost.prepend(receipt);
  receipt.focus({ preventScroll: true });
}

export function renderFactorReceipt(
  documentPane: HTMLElement,
  showToast: ShowToast,
  parts: () => RefreshParts,
  factor: string,
  titleText: string,
  detailText: string,
): void {
  parts().openEventReader("description");
  parts().setGoalFactor(factor, false, true);
  documentPane.querySelector("[data-factor-write-receipt]")?.remove();
  const panel = documentPane.querySelector('[data-goal-factor-panel="' + factor + '"]');
  if (!panel) {
    showToast(titleText);
    return;
  }
  const receipt = document.createElement("aside");
  receipt.className = "factor-write-receipt";
  receipt.dataset.factorWriteReceipt = "true";
  receipt.setAttribute("role", "status");
  receipt.setAttribute("tabindex", "-1");
  const title = document.createElement("strong");
  title.textContent = titleText;
  const detail = document.createElement("span");
  detail.textContent = detailText;
  receipt.append(title, detail);
  const panelContent = panel.querySelector(":scope > .focus-section-card-content") || panel;
  panelContent.querySelector(":scope > header")?.after(receipt);
  receipt.focus({ preventScroll: true });
}

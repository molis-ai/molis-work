import type { GoalListItem, GoalNavigation, GoalCollection, GoalsPageData, Route, ShowToast } from "./dom.js";
import type { InvalidateTopic, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiClientScope } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ReadGoalView } from "./dom.js";
import { afterPress, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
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
      // Keep only handwritten reasons for proposals still present, separately in the list and Goal detail.
      // Server checks, item ids and button states always come from the new projection.
      const pairs: Array<[Element | null, Element | null]> = collectionOnly ? [[treeScroll, nextTree]] : [[treeScroll, nextTree], [documentPane, nextDocument]];
      for (const [current, next] of pairs) {
        for (const form of current?.querySelectorAll<HTMLFormElement>("[data-goal-tree-decision-form][data-live-dirty=true]") || []) {
          const fresh = next?.querySelector<HTMLFormElement>('[data-live-form="' + form.dataset.liveForm + '"]');
          const reason = form.elements.namedItem("reason"), freshReason = fresh?.elements.namedItem("reason");
          if (!fresh) continue;
          if (freshReason instanceof Element && (reason instanceof HTMLTextAreaElement || reason instanceof HTMLInputElement)) freshReason.textContent = reason.value;
          fresh.dataset.liveDirty = "true";
        }
      }
      if (treeScroll) (treeScroll.querySelector("[data-goal-list-view]") ?? treeScroll).innerHTML = (nextTree.querySelector("[data-goal-list-view]") ?? nextTree).innerHTML;
      if (!collectionOnly && nextDocument) {
        documentPane.classList.add("is-syncing");
        const currentSurface = documentPane.querySelector('[data-goal-surface]');
        const nextSurface = nextDocument.querySelector('[data-goal-surface]');
        if (currentSurface && nextSurface) currentSurface.replaceChildren(...nextSurface.childNodes);
        else documentPane.replaceChildren(...nextDocument.childNodes);
      }
      if (nextFilter && treeFilter) treeFilter.innerHTML = nextFilter.innerHTML;
      const footer = document.querySelector("[data-tree-footer]");
      if (footer && nextFooter) footer.innerHTML = nextFooter.innerHTML;
      if (nextDialog) refreshCreateChoices(nextDialog, createDraft);
    };
    return { nextSelected, move, apply };
  };

  return { prepareGoalRefresh };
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

const EDITING = 'input, textarea, select, [contenteditable="true"]';

/** The refresh of the Goals frame. */
export function pageRefresh(context: RefreshContext) {
  const { host, page, goalData, documentPane, treeScroll, dialog, trashView, archiveView, documentCollection, goalMoveReceiptKey, parts } = context;
  const { route, showToast, scope, readGoalView, replaceLocation, saveUiState, readUiState, applyUiState, restoreDisclosures, workspace } = host;

  const liveUiInteractionActive = (collectionOnly = false) => {
    const active = document.activeElement;
    if (collectionOnly) return Boolean(active?.closest("[data-tree-scroll], [data-tree-filter]") && active.matches(EDITING)
      || (active && dialog?.contains(active) && active.matches("[name=parent_goal_id], [name=dependency_goal_ids]"))
      || treeScroll?.querySelector("[data-record-menu][open], .goal-more[open], [aria-busy=true]:is([data-live-form],[data-event-form])"));
    // Open menus and saving forms stay intact even after focus is lost.
    if (active?.closest("[data-live-form], [data-event-form]") || document.querySelector("[data-record-menu][open],.goal-more[open],[aria-busy=true]:is([data-live-form],[data-event-form])")) return true;
    return [...document.querySelectorAll<HTMLElement>('[data-live-form][data-live-dirty="true"], [data-event-form][data-live-dirty="true"]')]
      .some((form) => form.getClientRects().length > 0 || form.closest<HTMLElement>("[data-goal-node-workspace]")?.hidden);
  };

  // What is drawn again under a press takes the click with it: a refresh goes on once the person's press on the page is over.
  const settled = afterPress(target => workspace.contains(target), scope.signal);
  const pressOver = () => new Promise<void>(resolve => {
    const over = () => { scope.signal.removeEventListener("abort", over); resolve(); };
    scope.signal.addEventListener("abort", over);
    if (scope.signal.aborted) over(); else settled(over);
  });

  // What a refresh could not apply yet; `catchUp` applies it once when the person can see it.
  const missed = { all: false, documents: false };
  const liveForm = (event: Event) => (event.target instanceof Element ? event.target.closest("[data-live-form], [data-event-form]") : null);
  for (const type of ["input", "change"]) document.addEventListener(type, (event) => { liveForm(event)?.setAttribute("data-live-dirty", "true"); }, { signal: scope.signal });
  document.addEventListener("reset", (event) => {
    const form = liveForm(event);
    if (form) requestAnimationFrame(() => form.removeAttribute("data-live-dirty"));
  }, { signal: scope.signal });

  const goalRegionVisible = (nodes: readonly (Element | null | undefined)[]) => {
    if (!scope.visible) return false;
    return nodes.some((node) => Boolean(node?.checkVisibility({ visibilityProperty: true })));
  };
  const goalSurface = () => documentPane.querySelector('[data-goal-surface]');
  const primaryDocumentVisible = () => goalRegionVisible([goalSurface()]);
  const goalStageVisible = () => goalRegionVisible([
    workspace.querySelector("[data-goal-canvas-shell]"),
    workspace.querySelector("[data-goal-frame-surface]"),
    goalSurface(),
  ]);
  const paneInteractionActive = (): boolean => {
    const active = document.activeElement;
    if (active && documentPane.contains(active) && active.closest("[data-live-form], [data-event-form]")) return true;
    // The open Goal's 「···」 sits in its bar, outside the document it belongs to.
    if (documentPane.querySelector("[data-record-menu][open], .goal-more[open], [aria-busy=true]:is([data-live-form], [data-event-form])")
      || workspace.querySelector("[data-goal-bar-end] .goal-more[open]")) return true;
    return [...documentPane.querySelectorAll<HTMLElement>('[data-live-form][data-live-dirty="true"], [data-event-form][data-live-dirty="true"]')]
      .some((form) => form.getClientRects().length > 0 || form.closest<HTMLElement>("[data-goal-node-workspace]")?.hidden);
  };
  const shownGoalId = () => documentPane.querySelector<HTMLElement>("[data-goal-view]")?.dataset.goalView || "";
  /** Whether the document on show already says this. Drawn again it would only take away what the person is pressing, has selected or opened. */
  const alreadyDrawn = (id: string, html: string) => page.drawn?.id === id && page.drawn.html === html
    && page.drawn.generation === page.documentReplaceGeneration && shownGoalId() === id;
  // The open reader scrolls on its own; drawn again, it stays where the person was reading.
  const readerPlace = () => {
    const top = documentPane.querySelector("[data-reader-content]")?.scrollTop;
    return () => { const reader = documentPane.querySelector("[data-reader-content]"); if (reader && top) reader.scrollTop = top; };
  };

  const refreshDocument = async (signal?: AbortSignal, force = false) => {
    scope.assertCurrent(signal);
    const id = shownGoalId();
    const generation = page.documentReplaceGeneration;
    if (!id || !primaryDocumentVisible()) return;
    if (!force && paneInteractionActive()) { missed.documents = true; parts().readConversations(); return; }
    const html = await readGoalView({ route_kind: "document", view: documentCollection, goal_id: id }, signal);
    await pressOver();
    scope.assertCurrent(signal);
    const next = new DOMParser().parseFromString(html, "text/html").querySelector("[data-goal-view]") ?? undefined;
    if (!next || next.getAttribute("data-goal-view") !== id) return;
    // Nothing of the Goal is new, as when only a conversation about it moved on.
    if (alreadyDrawn(id, next.outerHTML)) { parts().readConversations(); return; }
    const surface = goalSurface();
    if (!surface || generation !== page.documentReplaceGeneration || !primaryDocumentVisible() || shownGoalId() !== id || (!force && paneInteractionActive())) {
      missed.documents = true;
      return;
    }
    const keepPlace = readerPlace();
    surface.replaceChildren(next.cloneNode(true));
    page.drawn = { id, html: next.outerHTML, generation };
    parts().bindGoalEventDocument();
    keepPlace();
  };

  const readPage = async (refreshGoalId: string, collectionOnly: boolean, signal?: AbortSignal) => {
    const collectionPath = trashView ? "/trash" : archiveView ? "/archive" : "/";
    const text = await readGoalView({ route_kind: "refresh", view: documentCollection,
      ...(collectionOnly ? { projection: "collection" } : refreshGoalId ? { goal_id: refreshGoalId } : {}),
    }, signal);
    await pressOver();
    const parsed = new DOMParser().parseFromString(text, "text/html");
    return { parsed, collectionPath };
  };

  /** Puts a refreshed page in place: the Goals lists always, the open Goal's document unless only the lists were read. */
  const applyRefresh = (goalRefresh: GoalRefresh, nextState: GoalsPageData, applyCollectionOnly: boolean, stage: boolean, signal?: AbortSignal, drawn?: { readonly id: string; readonly html: string }) => {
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
  };

  const readBoard = async (force: boolean, event?: RefreshEvent): Promise<"reloading" | undefined> => {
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
    const currentDocGoal = shownGoalId();
    if (stage && currentDocGoal && affected(currentDocGoal) && !primaryDocumentVisible()) missed.documents = true;
    if (!tree) {
      if (stage && currentDocGoal && affected(currentDocGoal)) await refreshDocument(signal);
      scope.assertCurrent(signal);
      if (ids) return;
      if (!goalStageVisible() || liveUiInteractionActive()) { missed.all = true; return; }
      const list = workspace.querySelector<HTMLElement>("[data-goal-stage-list]");
      if (list && goalRegionVisible([list])) {
        const { parsed } = await readPage("", true, signal);
        scope.assertCurrent(signal);
        const fresh = parsed.querySelector("[data-tree-scroll]");
        if (!fresh) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
        if (!liveUiInteractionActive() && goalRegionVisible([list])) {
          (list.querySelector("[data-goal-list-view]") ?? list).innerHTML = (fresh.querySelector("[data-goal-list-view]") ?? fresh).innerHTML;
        }
      }
      const graph = parts().graphElement();
      if (graph && goalRegionVisible([graph])) await parts().loadGoalGraph(true, signal);
      return;
    }
    const selected = page.selected;
    const generation = page.documentReplaceGeneration;
    const collectionOnly = !stage || !affected(selected) || !(force || primaryDocumentVisible());
    if (!force && liveUiInteractionActive(collectionOnly)) { missed.all = true; return; }
    const { parsed, collectionPath } = await readPage(selected, collectionOnly, signal);
    scope.assertCurrent(signal);
    const selectedStillCurrent = selected === page.selected && generation === page.documentReplaceGeneration;
    const nextView = parsed.querySelector<HTMLElement>("[data-document-pane] [data-goal-view]");
    const next = nextView ? { id: nextView.dataset.goalView || "", html: nextView.outerHTML } : undefined;
    const listsOnly = collectionOnly || !selectedStillCurrent || (!force && !primaryDocumentVisible());
    // The person's own write (`force`) always draws: the form it was sent from is still busy and has to go.
    const sameDocument = !listsOnly && !force && next?.id === selected && alreadyDrawn(selected, next.html);
    const onlyCollection = listsOnly || sameDocument;
    if (!force && liveUiInteractionActive(onlyCollection)) { missed.all = true; return; }
    const data = parsed.querySelector("#molis-work-data");
    if (!data) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
    const nextState = JSON.parse(data.textContent || "null") as GoalsPageData;
    const follow = stage && affected(selected) && selectedStillCurrent && (force || goalStageVisible());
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
      const { parsed: list } = await readPage("", true, signal);
      scope.assertCurrent(signal);
      if (!force && liveUiInteractionActive(true)) return;
      const current = list.querySelector("#molis-work-data");
      if (!current || (list.body.dataset.boardView && list.body.dataset.boardView !== document.body.dataset.boardView)) {
        throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
      }
      const state = JSON.parse(current.textContent || "null") as GoalsPageData;
      const collection = parts().prepareGoalRefresh(list, state, parts().visibleGoals(state), page.selected, collectionPath, true, false);
      applyRefresh(collection, state, true, stage, signal);
    } else {
      applyRefresh(projection, nextState, onlyCollection, stage, signal, next);
      if (sameDocument) parts().readConversations();
    }
  };

  let previous: Promise<unknown> = Promise.resolve();
  const refreshBoard = (force = false, event?: RefreshEvent) => {
    const job = previous.then(() => readBoard(force, event));
    previous = job.catch(() => undefined);
    return job;
  };
  const onRefresh = async (event: RefreshEvent) => {
    try { await refreshBoard(false, event); }
    catch (error) { if (!event.signal.aborted) missed.all = true; throw error; }
  };

  const catchUp = () => {
    if (!missed.all && !missed.documents) return;
    if (document.hidden || !scope.visible || liveUiInteractionActive()) return;
    if (!missed.all && !primaryDocumentVisible()) return;
    missed.all = false; missed.documents = false;
    void onRefresh({ trigger: "visible", signal: scope.signal }).catch(() => { /* kept as missed for the next chance */ });
  };

  const decisionReceiptContext = (decisionForm: Element): ReceiptContext => {
    const goalDocument = decisionForm.closest<HTMLElement>("[data-goal-event-document]");
    const goalTitle = goalDocument?.querySelector("h1")?.textContent?.trim() || "";
    const goalId = goalDocument?.dataset.goalView || "";
    return { goalTitle, goalHref: goalId ? route("/goals/" + encodeURIComponent(goalId)) : "" };
  };

  const showDecisionReceipt = (message: string, receiptCtx?: ReceiptContext | null) => {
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
  };

  const refreshBoardWithDecisionReceipt = async (message: string, receiptCtx: unknown) => {
    writeStoredJson("molis-work-decision-receipt", { message, context: receiptCtx }, "session");
    const refreshResult = await refreshBoard(true);
    if (refreshResult === "reloading") return;
    writeStoredText("molis-work-decision-receipt", null, "session");
    showDecisionReceipt(message, receiptCtx as ReceiptContext | null);
  };

  const showFactorReceipt = (factor: string, titleText: string, detailText: string) => {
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
  };

  return { onRefresh, catchUp, refreshBoard, decisionReceiptContext, showDecisionReceipt, refreshBoardWithDecisionReceipt, showFactorReceipt };
}

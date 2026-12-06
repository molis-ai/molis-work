import type { InvalidateTopic, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { stripCopyIds, type PageHost } from "./page-host.js";
import type { GoalRefresh } from "./refresh.js";
import type { GoalCollection, GoalListItem, GoalsPageData } from "./types.js";

/** What the page client and its refresh share and both change. */
export interface PageState {
  state: GoalsPageData;
  selected: string;
  documentReplaceGeneration: number;
}

/** The parts of the page client the refresh calls, read when it runs (they are built after it). */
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
  /** Binds the event controls of a split pane's copy of a Goal document again after its content was replaced (102-1). */
  bindCopiedEventDocument(pane: HTMLElement): void;
  openEventReader(name: string): void;
  setGoalFactor(factor: string, persist?: boolean, updateHash?: boolean): boolean;
}

export interface RefreshContext {
  readonly host: PageHost;
  readonly page: PageState;
  readonly goalData: HTMLElement;
  readonly documentPane: HTMLElement;
  readonly treeScroll: HTMLElement | null;
  readonly dialog: HTMLDialogElement | null;
  readonly trashView: boolean;
  readonly archiveView: boolean;
  readonly documentCollection: GoalCollection;
  readonly goalPageBase: () => string;
  readonly goalMoveReceiptKey: string;
  readonly parts: () => RefreshParts;
}

export interface ReceiptContext { readonly goalTitle: string; readonly goalHref: string }

const EDITING = 'input, textarea, select, [contenteditable="true"]';

/** The refresh of the Goals page. */
export function pageRefresh(context: RefreshContext) {
  const { host, page, goalData, documentPane, treeScroll, dialog, trashView, archiveView, documentCollection, goalPageBase, goalMoveReceiptKey, parts } = context;
  const { route, showToast, lifetime, searchBusy, saveUiState, readUiState, applyUiState, restoreDisclosures, workspace } = host;

  const liveUiInteractionActive = (collectionOnly = false) => {
    const active = document.activeElement;
    if (collectionOnly) return Boolean(active?.closest("[data-tree-scroll], [data-tree-filter]") && active.matches(EDITING)
      || (active && dialog?.contains(active) && active.matches("[name=parent_goal_id], [name=dependency_goal_ids]"))
      || treeScroll?.querySelector("[data-record-menu][open], .goal-more[open], [aria-busy=true]:is([data-live-form],[data-event-form])"));
    // Open menus and saving forms stay intact even after focus is lost.
    if (active?.closest("[data-live-form], [data-event-form]") || document.querySelector("[data-record-menu][open],.goal-more[open],[aria-busy=true]:is([data-live-form],[data-event-form])")) return true;
    const dirtyVisibleForm = [...document.querySelectorAll<HTMLElement>('[data-live-form][data-live-dirty="true"], [data-event-form][data-live-dirty="true"]')]
      .some((form) => form.getClientRects().length > 0 || form.closest<HTMLElement>("[data-goal-node-workspace]")?.hidden);
    if (dirtyVisibleForm) return true;
    return Boolean(active?.matches(EDITING) && active.closest('[data-directory-panel]:not([data-directory-panel="root"]):not([data-directory-panel="goals"]), [data-work-surface]:not([data-work-surface="goals"])'));
  };

  // What a refresh could not apply yet; `catchUp` applies it once when the person can see it.
  const missed = { all: false, documents: false };
  const liveForm = (event: Event) => (event.target instanceof Element ? event.target.closest("[data-live-form], [data-event-form]") : null);
  for (const type of ["input", "change"]) document.addEventListener(type, (event) => { liveForm(event)?.setAttribute("data-live-dirty", "true"); });
  document.addEventListener("reset", (event) => {
    const form = liveForm(event);
    if (form) requestAnimationFrame(() => form.removeAttribute("data-live-dirty"));
  });

  // Focus is not visibility: a split pane stays visible while another pane owns the keyboard.
  const goalRegionVisible = (nodes: readonly (Element | null | undefined)[]) => {
    const shown = (node: Element | null | undefined) => Boolean(node?.checkVisibility({ visibilityProperty: true }));
    if (!nodes.some(shown)) return false;
    for (let view: Window = window; view.frameElement; view = view.parent) if (!shown(view.frameElement)) return false;
    return true;
  };
  // Each visible split pane can show a different Goal.
  const goalSurfaceOf = (pane: Element) => pane.querySelector('[data-work-surface="goals"]');
  const allGoalDocumentPanes = () => [documentPane, ...document.querySelectorAll<HTMLElement>("[data-tab-panes] [data-document-pane][data-pane-clone]")];
  const visibleGoalDocumentPanes = () => allGoalDocumentPanes().filter((pane) => goalRegionVisible([goalSurfaceOf(pane)]));
  const primaryDocumentVisible = () => goalRegionVisible([goalSurfaceOf(documentPane)]);
  const goalStageVisible = () => goalRegionVisible([
    ...document.querySelectorAll("[data-goal-canvas-shell], [data-goal-frame-surface]"),
    ...allGoalDocumentPanes().map(goalSurfaceOf),
  ]);
  const paneInteractionActive = (pane: HTMLElement): boolean => {
    const active = document.activeElement;
    if (active && pane.contains(active) && active.closest("[data-live-form], [data-event-form]")) return true;
    if (pane.querySelector("[data-record-menu][open], .goal-more[open], [aria-busy=true]:is([data-live-form], [data-event-form])")) return true;
    return [...pane.querySelectorAll<HTMLElement>('[data-live-form][data-live-dirty="true"], [data-event-form][data-live-dirty="true"]')]
      .some((form) => form.getClientRects().length > 0 || form.closest<HTMLElement>("[data-goal-node-workspace]")?.hidden);
  };
  const paneGoal = (pane: HTMLElement) => pane.querySelector<HTMLElement>("[data-goal-view]")?.dataset.goalView || pane.dataset.paneGoalId || "";
  const refreshDocuments = async (panes: readonly HTMLElement[], signal?: AbortSignal, primary?: { id: string; doc: Element }, force = false) => {
    const documents = new Map<string, Element>();
    if (primary) documents.set(primary.id, primary.doc);
    for (const pane of panes) {
      lifetime().assertCurrent(signal);
      const id = paneGoal(pane), generation = page.documentReplaceGeneration;
      if (!id || !goalRegionVisible([goalSurfaceOf(pane)])) continue;
      if (!force && paneInteractionActive(pane)) { missed.documents = true; continue; }
      let next = documents.get(id);
      if (!next) {
        const path = "/api/goals/" + encodeURIComponent(id) + "/document?view=" + documentCollection;
        const html = await molisWorkRequest<string>(route(path), { scope: lifetime(), signal, as: "text" });
        lifetime().assertCurrent(signal);
        next = new DOMParser().parseFromString(html, "text/html").querySelector("[data-goal-view]") ?? undefined;
        if (!next || next.getAttribute("data-goal-view") !== id) continue;
        documents.set(id, next);
      }
      const surface = goalSurfaceOf(pane);
      if (!surface || (pane === documentPane && generation !== page.documentReplaceGeneration) || !goalRegionVisible([surface]) || paneGoal(pane) !== id || (!force && paneInteractionActive(pane))) {
        missed.documents = true;
        continue;
      }
      surface.replaceChildren(next.cloneNode(true));
      if (pane === documentPane) parts().bindGoalEventDocument();
      else {
        stripCopyIds(surface);
        parts().bindCopiedEventDocument(pane);
      }
    }
  };

  const readPage = async (refreshGoalId: string, collectionOnly: boolean, signal?: AbortSignal) => {
    const collectionPath = trashView ? "/trash" : archiveView ? "/archive" : "/";
    const pagePath = refreshGoalId ? goalPageBase() + encodeURIComponent(refreshGoalId) : route(collectionPath);
    const compactRefreshPath = route("/api/board/refresh?view=" + documentCollection +
      (collectionOnly ? "&projection=collection" : refreshGoalId ? "&goal_id=" + encodeURIComponent(refreshGoalId) : ""));
    let pageResponse: Response | undefined;
    for (const path of collectionOnly ? [compactRefreshPath] : [compactRefreshPath, pagePath, route(collectionPath)]) {
      pageResponse = await molisWorkRequest<Response>(path, { scope: lifetime(), signal, as: "response" });
      if (pageResponse.ok) break;
    }
    if (!pageResponse?.ok) throw new Error(globalThis.t.text("goals.page-refresh.update-failed"));
    return { parsed: new DOMParser().parseFromString(await pageResponse.text(), "text/html"), collectionPath };
  };
  /** Puts a refreshed page in place: the Goals lists always, the open Goal's document unless only the lists were read. */
  const applyRefresh = (goalRefresh: GoalRefresh, nextState: GoalsPageData, applyCollectionOnly: boolean, stage: boolean, signal?: AbortSignal) => {
    const p = parts();
    const ui = readUiState();
    const treePosition = treeScroll?.scrollTop ?? 0;
    goalRefresh.apply();
    page.state = nextState;
    goalData.textContent = JSON.stringify(page.state).replaceAll("<", "\\u003c");
    if (!applyCollectionOnly) {
      page.selected = goalRefresh.nextSelected;
      if (page.selected) p.applySelection(page.selected, false);
    }
    // Invalidate before restoring visible workspace state, so its graph consumer can reload.
    const refreshedGraph = p.graphElement();
    if (stage && refreshedGraph?.dataset.loaded === "true") {
      if (workspace.dataset.workspaceMode === "graph") void p.loadGoalGraph(true, signal);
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
      p.bindGoalEventDocument();
      requestAnimationFrame(() => { if (!signal?.aborted) documentPane.classList.remove("is-syncing"); });
    }
    // Split panes showing the Goals list keep the same rows as the page's own list.
    const primaryStageList = document.querySelector("[data-goal-canvas-shell]:not([data-pane-clone]) [data-goal-stage-list]");
    if (stage && primaryStageList) {
      document.querySelectorAll("[data-goal-canvas-shell][data-pane-clone] [data-goal-stage-list]").forEach((list) => {
        list.innerHTML = primaryStageList.innerHTML;
        stripCopyIds(list);
      });
    }
  };
  const readBoard = async (force: boolean, event?: RefreshEvent): Promise<"reloading" | undefined> => {
    const signal = event?.signal;
    if (signal?.aborted) return;
    if (document.hidden || !lifetime().visible || (!force && searchBusy())) { missed.all = true; return; }
    // Dismissing a local dialog only releases the directory choices. A host event without a target rereads the whole page.
    const topics: readonly InvalidateTopic[] = event?.target?.topics ?? (!event && !force ? ["view:tree"] : ["self"]);
    const tree = topics.includes("self") || topics.includes("view:tree");
    const stage = topics.includes("self") || topics.includes("view:stage");
    if (!tree && !stage) return;

    const subjects = event?.target?.subjects;
    // The stage's targeted links name Goals. A self invalidation can also name a proposal that affects several Goals.
    const ids = subjects && (!tree || subjects.every(subject => subject.kind === "goal"))
      ? new Set(subjects.filter(subject => subject.kind === "goal").map(subject => subject.id)) : undefined;
    const affected = (id: string) => !ids || ids.has(id);
    const panes = stage ? visibleGoalDocumentPanes().filter(pane => affected(paneGoal(pane))) : [];
    // A Goal shown nowhere right now is read when its pane comes back (catchUp).
    if (stage && allGoalDocumentPanes().some(pane => paneGoal(pane) && affected(paneGoal(pane)) && !goalRegionVisible([goalSurfaceOf(pane)]))) missed.documents = true;
    if (!tree) {
      await refreshDocuments(panes, signal);
      lifetime().assertCurrent(signal);
      if (ids) return;
      if (!goalStageVisible() || liveUiInteractionActive()) { missed.all = true; return; }
      const lists = [...document.querySelectorAll<HTMLElement>("[data-goal-stage-list]")].filter(list => goalRegionVisible([list]));
      if (lists.length) {
        const { parsed } = await readPage("", true, signal);
        lifetime().assertCurrent(signal);
        const fresh = parsed.querySelector("[data-tree-scroll]");
        if (!fresh) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
        if (!liveUiInteractionActive()) for (const list of lists) {
          if (!goalRegionVisible([list])) continue;
          (list.querySelector("[data-goal-list-view]") ?? list).innerHTML = (fresh.querySelector("[data-goal-list-view]") ?? fresh).innerHTML;
          if (list.closest("[data-pane-clone]")) stripCopyIds(list);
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
    lifetime().assertCurrent(signal);
    const selectedStillCurrent = selected === page.selected && generation === page.documentReplaceGeneration;
    const onlyCollection = collectionOnly || !selectedStillCurrent || (!force && !primaryDocumentVisible());
    if (!force && (searchBusy() || liveUiInteractionActive(onlyCollection))) { missed.all = true; return; }
    const data = parsed.querySelector("#molis-work-data");
    if (!data) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
    const nextState = JSON.parse(data.textContent || "null") as GoalsPageData;
    const follow = stage && affected(selected) && selectedStillCurrent && (force || goalStageVisible());
    const projection = parts().prepareGoalRefresh(parsed, nextState, parts().visibleGoals(nextState), selected, collectionPath, onlyCollection, follow);
    if (projection.move) {
      const { path, message } = projection.move;
      try { sessionStorage.setItem(goalMoveReceiptKey, JSON.stringify({ goalId: selected, message })); }
      catch { /* the destination still opens without a receipt */ }
      saveUiState();
      location.replace(globalThis.molisWorkNavigationUrl(route(path)));
      return "reloading";
    }
    if (parsed.body.dataset.boardView !== document.body.dataset.boardView) {
      // The selected Goal moved while its pane was hidden or replaced. Read the list for the collection still on screen.
      if (collectionOnly) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
      const { parsed: list } = await readPage("", true, signal);
      lifetime().assertCurrent(signal);
      if (!force && (searchBusy() || liveUiInteractionActive(true))) return;
      const current = list.querySelector("#molis-work-data");
      if (!current || list.body.dataset.boardView !== document.body.dataset.boardView) throw new Error(globalThis.t.text("goals.page-refresh.state-incomplete"));
      const state = JSON.parse(current.textContent || "null") as GoalsPageData;
      const collection = parts().prepareGoalRefresh(list, state, parts().visibleGoals(state), page.selected, collectionPath, true, false);
      applyRefresh(collection, state, true, stage, signal);
    } else {
      const doc = onlyCollection ? null : parsed.querySelector("[data-goal-view]");
      applyRefresh(projection, nextState, onlyCollection, stage, signal);
      await refreshDocuments(panes.filter(pane => pane !== documentPane), signal, doc ? { id: selected, doc } : undefined, force);
    }
  };
  // Local writes also reread the initiating page. Serialize them with deliveries so an older read cannot overwrite a newer one.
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
  /**
   * Goals applies a change it had to hold back (an open menu or form, a hidden pane, a failed read) once, when the person can see it again:
   * on closing the menu or leaving the form, on showing the pane or the window. Nothing is read on a timer.
   */
  const catchUp = () => {
    if (!missed.all && !missed.documents) return;
    if (document.hidden || !lifetime().visible || searchBusy() || liveUiInteractionActive()) return;
    if (!missed.all && !visibleGoalDocumentPanes().length) return;
    missed.all = false; missed.documents = false;
    void onRefresh({ trigger: "visible", signal: lifetime().signal }).catch(() => { /* kept as missed for the next chance */ });
  };

  const decisionReceiptContext = (decisionForm: Element): ReceiptContext => {
    const goalDocument = decisionForm.closest<HTMLElement>("[data-goal-event-document]");
    const goalTitle = goalDocument?.querySelector("h1")?.textContent?.trim() || "";
    const goalId = goalDocument?.dataset.goalView || "";
    return { goalTitle, goalHref: goalId ? route("/goals/" + encodeURIComponent(goalId)) : "" };
  };

  const showDecisionReceipt = (message: string, context?: ReceiptContext | null) => {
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
    if (context?.goalHref) {
      const link = document.createElement("a");
      link.href = context.goalHref;
      link.textContent = context.goalTitle ? globalThis.t.text("goals.page-client-refresh.return-title", { title: context.goalTitle }) : globalThis.t.text("goals.page-client-refresh.return-goal");
      receipt.append(link);
    }
    const receiptAnchor = receiptHost.querySelector(".mw-detail-header, .goal-workspace-hero");
    if (receiptAnchor) receiptAnchor.after(receipt);
    else receiptHost.prepend(receipt);
    receipt.focus({ preventScroll: true });
  };

  const refreshBoardWithDecisionReceipt = async (message: string, context: unknown) => {
    try {
      sessionStorage.setItem("molis-work-decision-receipt", JSON.stringify({ message, context }));
    } catch { /* without storage the notice is shown without the reload */ }
    const refreshResult = await refreshBoard(true);
    if (refreshResult === "reloading") return;
    try {
      sessionStorage.removeItem("molis-work-decision-receipt");
    } catch { /* a notice left behind is shown once more at most */ }
    showDecisionReceipt(message, context as ReceiptContext | null);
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

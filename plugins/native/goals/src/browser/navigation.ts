import { elementOf, goalRoutePart } from "./dom.js";
import type { GoalListItem, SetWorkspaceMode } from "./dom.js";

export interface WorkFrameHost {
  readonly documentPane: HTMLElement;
}

/**
 * The open Goal’s frame: a bar with the way back, neighboring goals and the current actions, over the document, always
 * open. The document draws its own menu; the bar shows the one of the document in view, whenever a document arrives or is redrawn.
 */
export function workFrameClient(host: WorkFrameHost) {
  const { documentPane } = host;
  const frame = document.querySelector<HTMLElement>("[data-goal-node-workspace]");
  const barEnd = frame?.querySelector<HTMLElement>("[data-goal-bar-end]");
  let mounted: { view: HTMLElement; slot: HTMLElement; menu: HTMLElement } | null = null;
  const restoreMounted = () => {
    if (!mounted) return;
    const { slot, menu } = mounted;
    mounted = null;
    if (menu.parentElement === barEnd && slot.isConnected) {
      menu.querySelectorAll("details").forEach(detail => { detail.open = false; });
      slot.append(menu);
    }
  };
  const syncPager = (id: string) => {
    const pager = frame?.querySelector<HTMLElement>("[data-goal-pager]");
    if (!pager) return;
    const view = frame?.closest<HTMLElement>("[data-goal-canvas-shell]")?.dataset.boardView;
    const group = [...document.querySelectorAll<HTMLElement>("[data-goal-collection-fold]")].find(fold =>
      fold.querySelector('[data-tree-item][data-goal-id="' + CSS.escape(id) + '"]'));
    const rows = view === "kanban" ? document.querySelectorAll<HTMLElement>("[data-kanban-card]")
      : group?.querySelectorAll<HTMLElement>("[data-tree-item]") ?? [];
    const ids = [...rows].filter(row => !row.closest("[hidden]") && !row.parentElement?.closest(".is-collapsed"))
      .map(row => row.dataset.goalId);
    const pos = ids.indexOf(id);
    pager.hidden = pos < 0 || ids.length <= 1;
    if (pager.hidden) return;
    const set = (selector: string, target?: string) => {
      const button = pager.querySelector<HTMLButtonElement>(selector)!;
      button.disabled = !target;
      button.dataset.goalOpen = target ?? "";
    };
    set("[data-goal-previous]", ids[pos - 1]);
    set("[data-goal-next]", ids[pos + 1]);
    pager.querySelector("[data-goal-position]")!.textContent = (pos + 1) + " / " + ids.length;
  };
  const syncBar = () => {
    if (!barEnd) return;
    const shown = documentPane.querySelector<HTMLElement>("[data-goal-view]:not([hidden])");
    const menu = shown?.querySelector<HTMLElement>(".goal-doc-more > [data-goal-actions]");
    if (shown && menu) {
      const slot = menu.parentElement;
      if (mounted && mounted.view !== shown) restoreMounted();
      syncPager(shown.dataset.goalView || "");
      barEnd.replaceChildren(menu);
      mounted = slot ? { view: shown, slot, menu } : null;
      return;
    }
    if (shown && mounted && mounted.view === shown && mounted.menu.parentElement === barEnd) return;
    restoreMounted();
    frame?.querySelector("[data-goal-pager]")?.setAttribute("hidden", "");
    if (barEnd.hasChildNodes()) barEnd.replaceChildren();
  };
  if (barEnd) new MutationObserver(syncBar).observe(documentPane, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
  const syncGoalMode = () => {
    if (!frame) return;
    syncBar();
    frame.dataset.viewMode = "document";
    frame.dataset.detailsOpen = "true";
    documentPane.hidden = false;
    const info = documentPane.querySelector<HTMLDetailsElement>("[data-goal-info]");
    if (info) info.open = true;
  };
  // Opening a form or reader starts it at the top of the Goal.
  const aside = frame?.querySelector("[data-goal-details-aside]");
  if (aside) new MutationObserver(() => {
    const editing = aside.querySelector(".goal-event-document.is-editing-goal");
    if (!editing) return;
    aside.scrollTop = 0;
    editing.scrollTop = 0;
  }).observe(aside, { subtree: true, attributes: true, attributeFilter: ["class"] });
  syncBar();
  return { syncGoalMode };
}

export interface PanelsHost {
  readonly documentPane: HTMLElement;
  readonly activateFocusSection: (trigger: Element) => boolean;
  readonly queueSave: () => void;
  readonly openEventReader?: (name: string) => unknown;
  readonly getHash?: () => string;
  readonly replaceHash?: (hash: string) => void;
}

/** The factor tabs and event readers of a Goal's document. */
export function panelsClient(host: PanelsHost) {
  const { documentPane, activateFocusSection, queueSave, openEventReader, getHash, replaceHash } = host;
  // The same frame can show another Goal before the workbench URL changes.
  const hashTarget = () => {
    const id = goalRoutePart((getHash ? getHash() : location.hash).slice(1));
    return id && documentPane.contains(document.getElementById(id)) ? id : "";
  };
  const goalFactorKeys = ["relations", "rules"];
  const eventReaderFromTargetId = (targetId: string) => {
    if (!targetId) return "";
    const target = document.getElementById(targetId);
    const rendered = target?.closest?.<HTMLElement>("[data-event-panel]")?.dataset.eventPanel;
    if (rendered === "description" || rendered === "requirements" || rendered === "planning") return rendered;
    if (targetId.startsWith("goal-description-")) return "description";
    if (targetId.startsWith("goal-requirements-") || targetId.startsWith("completion-") || targetId.startsWith("acceptance-")) return "requirements";
    if (/^(?:goal-factor-panel|relation)-/.test(targetId)) return "description";
    return "";
  };

  const eventReaderFromHash = () => eventReaderFromTargetId(hashTarget());

  const openEventReaderFromHash = () => {
    const reader = eventReaderFromHash();
    if (reader) openEventReader?.(reader);
    return Boolean(reader);
  };

  const goalFactorFromTargetId = (targetId: string) => {
    if (!targetId) return "";
    const target = document.getElementById(targetId);
    const renderedFactor = target?.closest?.<HTMLElement>("[data-goal-factor-panel]")?.dataset.goalFactorPanel;
    if (renderedFactor) return renderedFactor;
    const factorTarget = targetId.match(/^goal-factor-panel-(relations|rules)-/);
    if (factorTarget) return factorTarget[1];
    if (targetId.startsWith("relation-")) return "relations";
    return "";
  };

  const goalFactorFromHash = () => goalFactorFromTargetId(hashTarget());

  const setGoalFactor = (factorName: string, persist = true, updateHash = false) => {
    const article = documentPane.querySelector<HTMLElement>("[data-goal-view]");
    if (!article) return false;
    const factor = goalFactorKeys.includes(factorName) ? factorName : "relations";
    const activePanel = article.querySelector('[data-goal-factor-panel="' + factor + '"]');
    if (!activePanel) {
      article.dataset.activeFactor = factor;
      return false;
    }
    const trigger = article.querySelector('[data-goal-factor-tab="' + factor + '"]');
    if (trigger) activateFocusSection(trigger);
    article.dataset.activeFactor = factor;
    article.querySelectorAll<HTMLElement>("[data-goal-factor-tab]").forEach((button) => {
      const active = button.dataset.goalFactorTab === factor;
      button.setAttribute("aria-selected", String(active));
      button.setAttribute("tabindex", active ? "0" : "-1");
    });
    if (updateHash) {
      const hash = "#" + encodeURIComponent(activePanel.id);
      if (replaceHash) replaceHash(hash);
      else history.replaceState(history.state, "", hash);
    }
    if (persist) queueSave();
    return true;
  };

  const handleGoalFactorClick = (target: Element) => {
    const factorTab = target.closest<HTMLElement>("[data-goal-factor-tab]");
    if (factorTab) {
      setGoalFactor(factorTab.dataset.goalFactorTab || "", true, true);
      return true;
    }
    return false;
  };
  const handleGoalFactorKeyboard = (event: KeyboardEvent) => {
    const currentFactorTab = elementOf(event)?.closest?.<HTMLElement>("[data-goal-factor-tab]");
    if (currentFactorTab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      const tabs = [...(currentFactorTab.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>("[data-goal-factor-tab]") ?? [])];
      const currentIndex = tabs.indexOf(currentFactorTab);
      const nextIndex = event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      event.preventDefault();
      const nextTab = tabs[nextIndex];
      setGoalFactor(nextTab.dataset.goalFactorTab || "", true, true);
      nextTab.focus();
      return true;
    }
    return false;
  };

  return { openEventReaderFromHash, eventReaderFromTargetId, eventReaderFromHash,
    setGoalFactor, goalFactorFromTargetId, goalFactorFromHash,
    handleGoalFactorClick, handleGoalFactorKeyboard };
}

export interface TreeHost {
  readonly treeFilter: HTMLElement | null;
  readonly treeFilterTrigger: HTMLElement | null;
  readonly treeScroll: HTMLElement | null;
  readonly updateGraphVisibility: (visible: ReadonlySet<string> | null) => void;
  readonly queueSave: () => void;
  readonly saveUiState: () => void;
}

/** The Goal tree: selection, folding, filters and keyboard. */
export function treeClient(host: TreeHost) {
  const { treeFilter, treeFilterTrigger, treeScroll, updateGraphVisibility, queueSave, saveUiState } = host;
  let selectedStatuses = new Set<string>();
  function setSelectedStatuses(values: unknown) {
    const available = new Set([...document.querySelectorAll<HTMLInputElement>("[data-status-filter]")].map((input) => input.value));
    selectedStatuses = new Set((Array.isArray(values) ? values : []).filter((status): status is string => available.has(status)));
    document.querySelectorAll<HTMLInputElement>("[data-status-filter]").forEach((input) => {
      input.checked = selectedStatuses.has(input.value);
    });
    const selectedCount = selectedStatuses.size;
    const summary = treeFilter?.querySelector("[data-tree-filter-summary]");
    const clear = treeFilter?.querySelector<HTMLButtonElement>("[data-clear-status-filter]");
    if (summary) summary.textContent = selectedCount ? globalThis.t.text("goals.tree-client.count-count-selected", { count: selectedCount }) : globalThis.t.text("goals.tree-client.showing-every-status");
    if (clear) clear.disabled = selectedCount === 0;
    treeFilterTrigger?.classList.toggle("is-active", selectedCount > 0);
    treeFilterTrigger?.setAttribute("aria-label", selectedCount ? globalThis.t.text("goals.tree-client.filter-goals-count-count-selected", { count: selectedCount }) : globalThis.t.text("goals.tree-client.filter-goals"));
  }

  function setTreeFilterOpen(open: boolean, focusFirst = false) {
    if (!treeFilter || !treeFilterTrigger) return;
    treeFilter.hidden = !open;
    treeFilterTrigger.setAttribute("aria-expanded", String(open));
    if (open && focusFirst) {
      requestAnimationFrame(() => {
        if (treeFilter.hidden) return;
        const firstStatusFilter = treeFilter.querySelector("[data-status-filter]");
        if (firstStatusFilter instanceof HTMLElement) firstStatusFilter.focus({ preventScroll: true });
      });
    }
  }

  function filterTree(value: string) {
    const query = value.trim().toLowerCase();
    const items = [...document.querySelectorAll<HTMLElement>("[data-tree-root] [data-tree-item]")];
    const matched = items.filter((item) => {
      const matchesQuery = !query || String(item.dataset.goalSearch || "").includes(query);
      const matchesStatus = selectedStatuses.size === 0 || selectedStatuses.has(item.dataset.goalStatus || "");
      item.hidden = !(matchesQuery && matchesStatus);
      return !item.hidden;
    });
    if (query || selectedStatuses.size) {
      matched.forEach((item) => {
        let parent = item.parentElement?.closest<HTMLElement>("[data-tree-item]");
        while (parent) {
          parent.hidden = false;
          parent.classList.remove("is-collapsed");
          parent.querySelector(":scope > .tree-row [data-tree-toggle]")?.setAttribute("aria-expanded", "true");
          parent = parent.parentElement?.closest<HTMLElement>("[data-tree-item]");
        }
      });
    }
    const count = document.querySelector<HTMLElement>("[data-tree-filter-count]");
    const empty = treeScroll?.querySelector<HTMLElement>("[data-tree-filter-empty]");
    const suffix = count?.dataset.treeSuffix || "";
    // Only the current collection is filterable. The archive and trash keep their own totals.
    if (count && !suffix) {
      count.textContent = !query && selectedStatuses.size === 0
        ? globalThis.t.text("goals.tree-client.count-suffix-goals", { count: items.length, suffix: "" })
        : globalThis.t.text("goals.tree-client.showing-shown-total-suffix-goals", { shown: matched.length, total: items.length, suffix: "" });
    }
    if (empty) empty.hidden = matched.length > 0 || items.length === 0;
    const total = document.querySelector("[data-goal-total]");
    if (total) total.textContent = String(matched.length);
    updateGraphVisibility(query || selectedStatuses.size ? new Set(matched.map(item => item.dataset.goalId || "")) : null);
  }

  const expandAncestors = (node: Element | null) => {
    let parent = node?.closest(".tree-item")?.parentElement?.closest(".tree-item");
    while (parent) {
      parent.classList.remove("is-collapsed");
      parent.querySelector(":scope > .tree-row [data-tree-toggle]")?.setAttribute("aria-expanded", "true");
      parent = parent.parentElement?.closest(".tree-item");
    }
  };

  const syncGoalCollectionFolds = () => {
    document.querySelectorAll<HTMLDetailsElement>("[data-goal-collection-fold]").forEach((fold) => {
      if (fold.hasAttribute("data-collection-open") || fold.querySelector(".tree-node.is-selected")) fold.open = true;
    });
  };
  const selectTreeGoal = (goalId: string) => {
    document.querySelectorAll<HTMLElement>(".tree-node[data-select-goal]").forEach((button) => {
      const active = button.dataset.selectGoal === goalId;
      button.classList.toggle("is-selected", active);
      button.closest(".tree-entry")?.classList.toggle("is-selected", active);
      button.setAttribute("aria-pressed", String(active));
      if (active) {
        expandAncestors(button);
        const fold = button.closest<HTMLDetailsElement>("[data-goal-collection-fold]");
        if (fold) fold.open = true;
      }
    });
  };
  const getCollapsedTreeGoals = () => [...document.querySelectorAll<HTMLElement>("[data-tree-item].is-collapsed")].map((item) => item.dataset.goalId);
  const restoreTreeCollapsed = (values: unknown) => {
    const collapsed = new Set(Array.isArray(values) ? values : []);
    document.querySelectorAll<HTMLElement>("[data-tree-item]").forEach((item) => {
      const isCollapsed = collapsed.has(item.dataset.goalId);
      item.classList.toggle("is-collapsed", isCollapsed);
      item.querySelector(":scope > .tree-row [data-tree-toggle]")?.setAttribute("aria-expanded", String(!isCollapsed));
    });
  };
  const getSelectedStatuses = () => [...selectedStatuses];
  const bindTreeSearchEvents = () => {
    treeScroll?.addEventListener("keydown", (event) => {
      if (event.target !== treeScroll) return;
      const page = Math.max(38, treeScroll.clientHeight - 38);
      const next = ({
        ArrowDown: treeScroll.scrollTop + 38,
        ArrowUp: treeScroll.scrollTop - 38,
        PageDown: treeScroll.scrollTop + page,
        PageUp: treeScroll.scrollTop - page,
        Home: 0,
        End: treeScroll.scrollHeight,
      } as Partial<Record<string, number>>)[event.key];
      if (next == null) return;
      event.preventDefault();
      treeScroll.scrollTop = next;
      queueSave();
    });
    treeScroll?.addEventListener("scroll", queueSave, { passive: true });
  };
  const bindTreeFilterTrigger = () => {
    treeFilterTrigger?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setTreeFilterOpen(treeFilter?.hidden !== false, true);
    });
  };
  const handleTreeStatusChange = (changed: Element) => {
    const statusFilter = changed.closest<HTMLInputElement>("[data-status-filter]");
    if (statusFilter) {
      if (statusFilter.checked) selectedStatuses.add(statusFilter.value);
      else selectedStatuses.delete(statusFilter.value);
      setSelectedStatuses([...selectedStatuses]);
      filterTree("");
      queueSave();
      return true;
    }
    return false;
  };
  const handleTreeDisclosureClick = (target: Element) => {
    if (treeFilter?.hidden === false && !target.closest("[data-tree-filter], [data-tree-filter-trigger]")) setTreeFilterOpen(false);
    if (target.closest("[data-clear-status-filter]") || target.closest("[data-clear-tree-filter]")) {
      setSelectedStatuses([]);
      filterTree("");
      queueSave();
      return true;
    }
    const treeToggle = target.closest("[data-tree-toggle]");
    if (treeToggle) {
      const item = treeToggle.closest("[data-tree-item]");
      const collapsed = item?.classList.toggle("is-collapsed") ?? false;
      treeToggle.setAttribute("aria-expanded", String(!collapsed));
      saveUiState();
      return true;
    }
    return false;
  };
  const handleTreeKeyboard = (event: KeyboardEvent) => {
    if (event.key === "Escape" && treeFilter?.hidden === false) {
      event.preventDefault();
      setTreeFilterOpen(false);
      treeFilterTrigger?.focus();
      return true;
    }
    return false;
  };
  return { selectTreeGoal, syncGoalCollectionFolds, getCollapsedTreeGoals, restoreTreeCollapsed, setSelectedStatuses, getSelectedStatuses,
    setTreeFilterOpen, filterTree, bindTreeSearchEvents, bindTreeFilterTrigger,
    handleTreeStatusChange, handleTreeDisclosureClick,
    handleTreeKeyboard };
}

export interface NavigationHost {
  readonly trashView: boolean;
  readonly archiveView: boolean;
  readonly documentPane: HTMLElement;
  readonly getSelected: () => string;
  readonly navigateToGoal: (goalId: string) => void;
  readonly applySelection: (goalId: string, resetScroll: boolean) => boolean;
  readonly loadGoalDocument: (goalId: string) => Promise<boolean | null>;
  readonly goalPageUrl: (goalId: string) => string;
  readonly pushGoalUrl?: (url: string) => void;
  readonly getHash?: () => string;
  readonly setWorkspaceMode: SetWorkspaceMode;
  readonly saveUiState: () => void;
  readonly localPathname: () => string;
  readonly visibleGoals: () => readonly GoalListItem[];
  readonly openEventReaderFromHash: () => boolean;
  readonly goalFactorFromHash: () => string;
  readonly setGoalFactor: (factor: string, persist?: boolean, updateHash?: boolean) => boolean;
  readonly revealDeepLinkFromId: (targetId: string) => unknown;
  /** The open Goal's work frame follows the Goal just loaded. */
  readonly syncWorkFrame: () => void;
}

/** Selecting a Goal and following the address. */
export function navigationClient(host: NavigationHost) {
  const {
    trashView, archiveView, documentPane, getSelected,
    navigateToGoal, applySelection, loadGoalDocument,
    goalPageUrl, pushGoalUrl, getHash, setWorkspaceMode, saveUiState, localPathname,
    openEventReaderFromHash, goalFactorFromHash,
    setGoalFactor, revealDeepLinkFromId, syncWorkFrame,
  } = host;
  const selectGoal = async (goalId: string, updateHistory = true) => {
    const currentView = documentPane.querySelector<HTMLElement>("[data-goal-view]");
    if (goalId === getSelected() && currentView?.dataset.goalView === goalId) {
      setWorkspaceMode("focus", false);
      saveUiState();
      return;
    }
    const fallbackGoalId = currentView?.dataset.goalView || getSelected();
    if (!applySelection(goalId, true)) {
      // An archived or trashed Goal is listed in its fold but belongs to another collection view: open its own page
      // there instead of doing nothing.
      if (document.querySelector('[data-goal-collection-fold] .tree-node[data-select-goal="' + CSS.escape(goalId) + '"]')) navigateToGoal(goalId);
      return;
    }
    const loaded = await loadGoalDocument(goalId);
    if (loaded == null) return;
    if (!loaded) {
      if (getSelected() === goalId && fallbackGoalId) applySelection(fallbackGoalId, false);
      return;
    }
    syncWorkFrame();
    if (updateHistory) {
      if (pushGoalUrl) pushGoalUrl(goalPageUrl(goalId));
      else history.pushState({ goalId }, "", goalPageUrl(goalId));
    }
    setWorkspaceMode("focus", false);
    saveUiState();
  };

  const handleGoalPopState = (event: PopStateEvent) => {
    const pathname = localPathname();
    const match = pathname.match(
      trashView ? /^\/trash\/goals\/(.+)$/ : archiveView ? /^\/archive\/goals\/(.+)$/ : /^\/goals\/(.+)$/,
    );
    const collectionRoot = trashView ? "/trash" : archiveView ? "/archive" : "/";
    const rootGoalId = pathname === collectionRoot
      ? String((event.state as { goalId?: unknown } | null)?.goalId || "")
      : "";
    const goalId = match ? goalRoutePart(match[1]) : rootGoalId;
    if (goalId) void selectGoal(goalId, false);
  };
  const handleGoalHashChange = () => {
    const targetId = goalRoutePart((getHash ? getHash() : location.hash).slice(1));
    openEventReaderFromHash();
    const factor = goalFactorFromHash();
    if (factor) setGoalFactor(factor, true);
    const target = targetId ? document.getElementById(targetId) : null;
    if (target?.closest?.("[data-event-panel], [data-goal-factor-panel]")) documentPane.querySelector("[data-event-sheet]")?.scrollTo?.(0, 0);
    if (targetId) void revealDeepLinkFromId(targetId);
  };

  return { selectGoal, handleGoalPopState, handleGoalHashChange };
}

import { elementOf } from "./dom.js";
import type { GoalCollection, ReadGoalView, SetWorkspaceMode } from "./dom.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { momentumViewport, type CanvasView, type ViewportHost } from "./momentum-viewport.js";

export { momentumViewport, type CanvasView, type ViewportHost };

export interface MomentumHost {
  readonly workspace: HTMLElement;
  readonly documentCollection: GoalCollection;
  readonly readGoalView: ReadGoalView;
  readonly getSelected: () => string;
  readonly queueSave: () => void;
  readonly setWorkspaceMode: SetWorkspaceMode;
  readonly selectGoal: (goalId: string) => Promise<unknown> | unknown;
  readonly applySelection?: (goalId: string) => unknown;
  readonly openFrame?: (goalId: string) => unknown;
  readonly isFrameTabActive?: () => boolean;
  readonly isKanbanTabActive?: () => boolean;
}

interface MomentumState {
  expanded: boolean;
  graphLoadedOnce: boolean;
  pendingView: CanvasView | null;
  graphSelected: string;
  needsInitialCenter: boolean;
}

function bindKanbanBoardEvents(workspace: HTMLElement, shell: HTMLElement | null, openColumns: () => void): void {
  if (shell && typeof ResizeObserver === "function") new ResizeObserver(openColumns).observe(shell);
  // Native toggle does not bubble; retain desktop columns even when another surface hides them.
  workspace.addEventListener("toggle", (event) => {
    if (elementOf(event)?.matches?.("[data-kanban-group]")) openColumns();
  }, true);
  workspace.addEventListener("wheel", (event) => {
    const target = elementOf(event);
    const board = target?.closest?.<HTMLElement>("[data-goal-kanban]");
    if (!board || board.hasAttribute("inert") || event.ctrlKey || event.metaKey) return;
    const horizontal = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const cards = target?.closest("[data-kanban-cards]");
    // Keep vertical reading in its column, including at either end. Never switch axes at an edge.
    if (!horizontal && cards && cards.scrollHeight > cards.clientHeight + 1) return;
    if (board.scrollWidth <= board.clientWidth + 1) return;
    const amount = horizontal && event.deltaX ? event.deltaX : event.deltaY;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? board.clientWidth : 1;
    board.scrollLeft += amount * unit;
    event.preventDefault();
  }, { passive: false });
}

function replaceKanbanBoard(template: HTMLTemplateElement, kanbanElement: () => HTMLElement | null, readWidth: () => number): void {
  const nextKanban = template.content.querySelector("[data-goal-kanban]");
  const kanban = kanbanElement();
  if (!nextKanban || !kanban) return;
  const nextBoard = nextKanban.querySelector(".goal-kanban-board");
  const board = kanban.querySelector(".goal-kanban-board");
  if (nextBoard && board) {
    const left = kanban.scrollLeft;
    const top = kanban.scrollTop;
    const width = readWidth();
    const stacked = width > 0 && width <= 839;
    const collapsed = stacked
      ? [...board.querySelectorAll<HTMLElement>("[data-kanban-column]")].filter((column) => column.querySelector("details")?.open === false).map((column) => column.dataset.kanbanColumn)
      : [];
    board.replaceChildren(...nextBoard.childNodes);
    kanban.scrollLeft = left;
    kanban.scrollTop = top;
    collapsed.forEach((status) => {
      const group = board.querySelector<HTMLDetailsElement>('[data-kanban-column="' + status + '"] details');
      if (group) group.open = false;
    });
  } else {
    const inert = kanban.hasAttribute("inert");
    kanban.replaceWith(nextKanban);
    const replaced = kanbanElement();
    if (replaced) replaced.toggleAttribute("inert", inert);
  }
}

function applyMomentumVisibility(
  shell: HTMLElement | null,
  graphElement: () => HTMLElement | null,
  kanbanElement: () => HTMLElement | null,
  listElement: () => HTMLElement | null,
  state: MomentumState,
  openColumns: () => void,
  view: ReturnType<typeof momentumViewport>,
): void {
  const boardView = shell?.dataset.boardView;
  const kanbanActive = boardView === "kanban";
  const listActive = boardView === "list";
  const graph = graphElement();
  const kanban = kanbanElement();
  if (graph) {
    graph.hidden = false;
    graph.toggleAttribute("inert", state.expanded || kanbanActive || listActive);
  }
  // An open Goal covers the whole board; the list under it keeps its place but takes no keys.
  listElement()?.toggleAttribute("inert", state.expanded || !listActive);
  if (kanban) kanban.toggleAttribute("inert", state.expanded || !kanbanActive);
  if (kanbanActive) openColumns();
  if (boardView === "canvas" && graph?.dataset.loaded === "true") {
    const run = () => {
      if (shell?.dataset.boardView !== "canvas") return false;
      const port = graph.querySelector("[data-graph-viewport]");
      if (!port?.clientWidth) return false;
      if (state.needsInitialCenter) {
        state.needsInitialCenter = false;
        view.introduceGoalGraph();
      } else view.layout();
      return true;
    };
    if (!run()) requestAnimationFrame(run);
  }
}

function createGraphLoader(
  host: MomentumHost,
  state: MomentumState,
  graphElement: () => HTMLElement | null,
  kanbanElement: () => HTMLElement | null,
  readWidth: () => number,
  view: ReturnType<typeof momentumViewport>,
  applyBoardVisibility: () => void,
  syncKanbanSelection: () => void,
  openColumns: () => void,
) {
  const { documentCollection, readGoalView, getSelected } = host;
  let goalGraphRequest: Promise<boolean> | null = null;
  const loadGoalGraph = async (force = false, signal?: AbortSignal): Promise<boolean> => {
    const graph = graphElement();
    if (signal?.aborted || !graph || (!force && graph.dataset.loaded === "true")) return true;
    if (goalGraphRequest) {
      if (!force) return goalGraphRequest;
      await goalGraphRequest;
      return signal?.aborted ? false : loadGoalGraph(true, signal);
    }
    graph.setAttribute("aria-busy", "true");
    const status = graph.querySelector<HTMLElement>("[data-goal-momentum-status]");
    const retry = graph.querySelector<HTMLElement>("[data-retry-goal-momentum]");
    if (status) {
      status.hidden = state.graphLoadedOnce;
      status.textContent = globalThis.t.text("goals.momentum-client.loading-goal-relationships");
    }
    if (retry) retry.hidden = true;
    goalGraphRequest = (async () => {
      let staleSelection = false;
      try {
        const selected = getSelected();
        const html = await readGoalView({ route_kind: "momentum", view: documentCollection, ...(selected ? { goal_id: selected } : {}) }, signal);
        if (signal?.aborted) return false;
        if (selected !== getSelected()) {
          staleSelection = true;
          return false;
        }
        const template = document.createElement("template");
        template.innerHTML = html;
        const next = template.content.querySelector<HTMLElement>("[data-goal-momentum]");
        if (!next?.querySelector("[data-graph-stage]")) throw new Error(globalThis.t.text("goals.momentum-client.goal-relationship-response-was-incomplete-please-retry"));
        // Keep the root stable: the expanded workspace and TUI never join this replacement.
        graph.replaceChildren(...next.childNodes);
        graph.className = next.className;
        graph.dataset.loaded = "true";
        graph.dataset.defaultGoal = next.dataset.defaultGoal || "";
        replaceKanbanBoard(template, kanbanElement, readWidth);
        if (!state.graphSelected || !graph.querySelector('[data-goal-id="' + CSS.escape(state.graphSelected) + '"]')) state.graphSelected = graph.dataset.defaultGoal || "";
        view.bindGoalGraphViewport();
        if (state.pendingView) {
          view.restoreView(state.pendingView);
          state.pendingView = null;
          state.needsInitialCenter = false;
        } else if (!state.graphLoadedOnce) {
          view.introduceGoalGraph();
          if (graph.querySelector("[data-graph-viewport]")?.clientWidth) state.needsInitialCenter = false;
        }
        state.graphLoadedOnce = true;
        applyBoardVisibility();
        syncKanbanSelection();
        openColumns();
        view.layout();
        return true;
      } catch (error) {
        if (signal?.aborted) return false;
        const message = graph.querySelector<HTMLElement>("[data-goal-momentum-status]");
        if (message) {
          message.hidden = false;
          molisWorkRequest.show(message, error, globalThis.t.text("goals.momentum-client.could-not-load-goal-relationships-please-retry"), {
            retry: () => { void loadGoalGraph(true); },
          });
        }
        if (!stepOf(error)) graph.querySelector("[data-retry-goal-momentum]")?.removeAttribute("hidden");
        return false;
      } finally {
        if (!signal?.aborted) graph.removeAttribute("aria-busy");
        goalGraphRequest = null;
        if (staleSelection && !signal?.aborted) void loadGoalGraph(force, signal);
      }
    })();
    return goalGraphRequest;
  };
  return loadGoalGraph;
}

/** The Goal graph (momentum), its canvas and board views. */
export function momentumClient(host: MomentumHost) {
  const { workspace, getSelected, queueSave, setWorkspaceMode, selectGoal } = host;
  const shell = workspace.querySelector<HTMLElement>("[data-goal-canvas-shell]");
  const frame = workspace.querySelector<HTMLElement>("[data-goal-node-workspace]");
  const graphElement = () => workspace.querySelector<HTMLElement>("[data-goal-momentum]");
  const kanbanElement = () => workspace.querySelector<HTMLElement>("[data-goal-kanban]");
  const listElement = () => workspace.querySelector<HTMLElement>("[data-goal-stage-list]");
  let lastWidth = 0;
  const state: MomentumState = {
    expanded: false, graphLoadedOnce: false, pendingView: null, graphSelected: "", needsInitialCenter: true,
  };
  const readWidth = () => (lastWidth = shell?.clientWidth || lastWidth);
  const openColumns = () => {
    const kanban = kanbanElement();
    if (!kanban || readWidth() <= 839) return;
    kanban.querySelectorAll<HTMLDetailsElement>("details[data-kanban-group]").forEach((group) => { group.open = true; });
  };
  bindKanbanBoardEvents(workspace, shell, openColumns);
  let filtered: ReadonlySet<string> | null = null;
  // The tree keeps ancestors for context. The other views show only matches.
  const syncFilter = () => {
    const included = (id?: string) => !filtered || filtered.has(id ?? "");
    workspace.querySelectorAll<HTMLElement>("[data-kanban-card], [data-graph-node]").forEach(item => {
      item.hidden = !included(item.dataset.goalId);
    });
    graphElement()?.querySelectorAll<SVGElement>("[data-graph-edge]").forEach(edge => {
      edge.toggleAttribute("hidden", !included(edge.dataset.edgeFrom) || !included(edge.dataset.edgeTo));
    });
    kanbanElement()?.querySelectorAll("[data-kanban-column]").forEach(column => {
      const count = column.querySelector(".goal-kanban-count");
      if (count) count.textContent = String(column.querySelectorAll("[data-kanban-card]:not([hidden])").length);
    });
  };
  const syncKanbanSelection = () => {
    const selected = state.expanded ? getSelected() : state.graphSelected;
    kanbanElement()?.querySelectorAll<HTMLElement>("[data-kanban-card]").forEach((card) => {
      card.classList.toggle("is-selected", card.dataset.goalId === selected);
    });
  };
  const selectGraphNode = (id: string) => {
    state.graphSelected = id;
    view.drawGoalGraph();
    syncKanbanSelection();
    queueSave();
  };
  const openGoalFrame = (id: string | undefined) => {
    if (!id) return;
    selectGraphNode(id);
    host.applySelection?.(id);
    if (host.openFrame) host.openFrame(id);
    else void selectGoal(id);
  };
  const openBoardWorkspace = (id: string | undefined) => { if (id) void selectGoal(id); };
  // A single click opens the Goal at once; the second click of a double click also opens it in a split (BP goals no click wait).
  const openBoardGoal = (id: string | undefined, detail: unknown) => {
    if (!id) return;
    if (Number(detail) > 1) openGoalFrame(id);
    else openBoardWorkspace(id);
  };
  const view = momentumViewport({
    graphElement, getSelected: () => state.expanded ? getSelected() : state.graphSelected, isExpanded: () => state.expanded,
    queueSave, openGoal: (id) => selectGoal(id), openFrame: (id) => openGoalFrame(id), selectNode: selectGraphNode,
  });
  const applyBoardVisibility = () => applyMomentumVisibility(shell, graphElement, kanbanElement, listElement, state, openColumns, view);
  const loadGoalGraph = createGraphLoader(host, state, graphElement, kanbanElement, readWidth, view, applyBoardVisibility, () => { syncFilter(); syncKanbanSelection(); }, openColumns);
  const syncGoalWorkspace = (mode: string, active: boolean) => {
    if (!shell || !frame) return;
    const graph = graphElement();
    const showBoard = active && !host.isFrameTabActive?.();
    shell.dataset.goalActive = String(active);
    shell.hidden = !showBoard;
    if (!showBoard) {
      frame.hidden = true;
      if (active && graph?.dataset.loaded !== "true") void loadGoalGraph();
      else if (active) view.layout();
      return;
    }
    const nextExpanded = mode !== "graph" && Boolean(getSelected());
    if (state.expanded && !nextExpanded) {
      state.expanded = false;
      view.restoreOverview();
    } else if (nextExpanded) {
      state.graphSelected = getSelected();
      state.expanded = true;
    }
    frame.hidden = !state.expanded;
    frame.dataset.expandedGoal = state.expanded ? getSelected() : "";
    shell.dataset.expanded = String(state.expanded);
    applyBoardVisibility();
    syncKanbanSelection();
    if (graph?.dataset.loaded !== "true") void loadGoalGraph();
    else view.layout();
  };
  const collapse = () => {
    setWorkspaceMode("graph");
    // Let removal of inert and the expanded-node visibility reach a paint before focus.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const boardView = shell?.dataset.boardView;
      // The archive and trash pages are their list.
      if (boardView === "list" || !shell) {
        workspace.querySelector<HTMLElement>('[data-goal-stage-list] [data-select-goal][aria-pressed="true"]')?.focus();
        return;
      }
      const board = boardView === "kanban" ? kanbanElement() : graphElement();
      board?.querySelector<HTMLElement>('[data-goal-id="' + CSS.escape(getSelected()) + '"]')?.focus({ preventScroll: true });
    }));
  };
  shell?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = elementOf(event);
    const card = target?.closest<HTMLElement>("[data-kanban-card]");
    if (!card || target !== card) return;
    event.preventDefault();
    openBoardWorkspace(card.dataset.goalId);
  });
  if (shell) new ResizeObserver(() => { if (shell.dataset.goalActive === "true") view.layout(); }).observe(shell);
  return {
    /** Back from the open Goal to the view it covers, the keyboard on the Goal it showed last. */
    collapse, graphElement, loadGoalGraph, syncGoalWorkspace,
    updateGraphVisibility: (visible: ReadonlySet<string> | null) => {
      const changed = filtered !== null || visible !== null;
      filtered = visible;
      if (changed) {
        syncFilter();
        if (shell?.dataset.boardView === "canvas" && !state.expanded) view.fitGoalGraph();
        else state.needsInitialCenter = true;
      }
      view.drawGoalGraph();
      syncKanbanSelection();
    },
    readMomentumState: () => ({ canvasView: state.graphLoadedOnce ? { ...view.readView(), selectedGoal: state.graphSelected } : state.pendingView }),
    restoreMomentumState: (ui: { canvasView?: CanvasView | null } | null | undefined) => {
      if (!ui?.canvasView) return;
      state.pendingView = ui.canvasView;
      state.graphSelected = state.pendingView.selectedGoal || state.graphSelected;
      view.restoreView(state.pendingView);
      state.needsInitialCenter = false;
    },
    rememberMomentumGoal: () => { if (state.expanded) view.focusGoal(); },
    scheduleGoalGraphLayout: () => requestAnimationFrame(() => view.layout()),
    restoreGoalGraphViewport: () => view.layout(),
    locateGraphNode: (id: string) => {
      selectGraphNode(id);
      const kanban = kanbanElement();
      if (host.isKanbanTabActive?.() && kanban) {
        kanban.querySelector('[data-goal-id="' + CSS.escape(id) + '"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
      view.centerGoal();
    },
    handleMomentumNavigationClick: (target: Element) => {
      if (!target.closest("[data-retry-goal-momentum]")) return false;
      void loadGoalGraph(true);
      return true;
    },
    handleMomentumSelectionClick: (target: Element, event?: MouseEvent) => {
      const card = target.closest<HTMLElement>("[data-kanban-card]");
      if (card) { openBoardGoal(card.dataset.goalId, event?.detail); return true; }
      const node = target.closest<HTMLElement>("[data-momentum-node]");
      if (!node) return false;
      if (target.closest("[data-graph-frame]")) openGoalFrame(node.dataset.goalId);
      else if (target.closest("[data-graph-open]")) openBoardWorkspace(node.dataset.goalId);
      else openBoardGoal(node.dataset.goalId, event?.detail);
      return true;
    },
    handleMomentumZoomClick: (target: Element) => {
      const button = target.closest<HTMLElement>("[data-graph-zoom]");
      if (!button) return false;
      if (button.dataset.graphZoom === "fit") view.fitGoalGraph();
      else view.setGraphZoom(view.getZoom() * (button.dataset.graphZoom === "in" ? 1.15 : .85));
      return true;
    },
  };
}

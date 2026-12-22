import { elementOf } from "./dom.js";
import type { ReadGoalView } from "./dom.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { GoalCollection, SetWorkspaceMode } from "./dom.js";

export interface ViewportHost {
  readonly graphElement: () => HTMLElement | null;
  readonly getSelected: () => string;
  readonly isExpanded: () => boolean;
  readonly queueSave: () => void;
  readonly openGoal: (id: string) => unknown;
  readonly openFrame?: (id: string) => unknown;
  readonly selectNode: (id: string) => void;
}

interface Camera { x: number; y: number; z: number }
interface Point { x: number; y: number }

/** What the canvas keeps between visits: the camera, the places a person dragged Goals to, and whether it fits itself. */
export interface CanvasView {
  readonly camera?: Camera;
  readonly positions?: Record<string, Point>;
  readonly autoFit?: boolean;
  readonly selectedGoal?: string;
}

const finite = (value: unknown): value is number => Number.isFinite(value);
const isPoint = (value: unknown): value is Point => Boolean(value) && typeof value === "object"
  && finite((value as Partial<Point>).x) && finite((value as Partial<Point>).y);

/** The Goal graph's camera: drawing, panning, zooming and dragging its nodes. */
export function momentumViewport(host: ViewportHost) {
  const { graphElement, getSelected, isExpanded, queueSave } = host;
  let camera: Camera = { x: 0, y: 0, z: 1 };
  let overviewCamera: Camera | null = null;
  let autoFit = false;
  let positions: Record<string, Point> = {};
  let suppressClick = false;
  const viewport = () => graphElement()?.querySelector<HTMLElement>("[data-graph-viewport]") ?? null;
  const stage = () => graphElement()?.querySelector<HTMLElement>("[data-graph-stage]") ?? null;
  const nodes = () => [...(stage()?.querySelectorAll<HTMLElement>("[data-graph-node]") || [])];
  const idOf = (node: HTMLElement) => node.dataset.goalId || "";
  const point = (node: HTMLElement): Point => positions[idOf(node)] || { x: Number(node.dataset.nodeX), y: Number(node.dataset.nodeY) };
  const size = (node: HTMLElement) => isExpanded() && idOf(node) === getSelected()
    ? { w: Math.max(0, (viewport()?.clientWidth || 0) - 36), h: Math.max(0, (viewport()?.clientHeight || 0) - 36) }
    : { w: node.offsetWidth, h: node.offsetHeight };
  const drawGoalGraph = () => {
    const world = stage();
    if (!world) return;
    const all = nodes();
    const byId = new Map(all.map((node) => [idOf(node), node]));
    world.style.transform = "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.z + ")";
    world.dataset.graphScale = String(camera.z);
    world.dataset.cameraX = String(camera.x);
    world.dataset.cameraY = String(camera.y);
    graphElement()?.querySelectorAll("[data-graph-zoom-value]").forEach((label) => { label.textContent = Math.round(camera.z * 100) + "%"; });
    all.forEach((node) => {
      const p = point(node);
      node.style.transform = "translate(" + p.x + "px," + p.y + "px)";
      const selected = idOf(node) === getSelected();
      node.classList.toggle("is-selected", selected);
      node.classList.toggle("is-expanded-node", selected && isExpanded());
      node.toggleAttribute("aria-current", selected);
      if (selected) node.setAttribute("aria-current", "true");
    });
    const edges = [...world.querySelectorAll<SVGElement>("[data-graph-edge]")];
    const upstream = new Set([getSelected()]);
    const downstream = new Set([getSelected()]);
    const from = (edge: SVGElement) => edge.dataset.edgeFrom || "", to = (edge: SVGElement) => edge.dataset.edgeTo || "";
    let changed = true;
    while (changed) {
      changed = false;
      edges.forEach((edge) => {
        if (upstream.has(to(edge)) && !upstream.has(from(edge))) {
          upstream.add(from(edge));
          changed = true;
        }
        if (downstream.has(from(edge)) && !downstream.has(to(edge))) {
          downstream.add(to(edge));
          changed = true;
        }
      });
    }
    edges.forEach((edge) => {
      const start = byId.get(from(edge)), end = byId.get(to(edge));
      if (!start || !end) return;
      const a = point(start), b = point(end), aSize = size(start), bSize = size(end);
      const x1 = a.x + aSize.w, y1 = a.y + aSize.h / 2, x2 = b.x, y2 = b.y + bSize.h / 2;
      const bend = Math.max(48, Math.abs(x2 - x1) * .48);
      edge.querySelector("path")?.setAttribute("d", "M " + x1 + " " + y1 + " C " + (x1 + bend) + " " + y1 + ", " + (x2 - bend) + " " + y2 + ", " + x2 + " " + y2);
      edge.classList.toggle("is-selected-path", (upstream.has(from(edge)) && upstream.has(to(edge))) || (downstream.has(from(edge)) && downstream.has(to(edge))));
    });
  };
  const graphBounds = () => {
    const view = viewport(), all = nodes();
    if (!view?.clientWidth || !all.length) return null;
    const left = Math.min(...all.map((node) => point(node).x));
    const top = Math.min(...all.map((node) => point(node).y));
    const right = Math.max(...all.map((node) => point(node).x + node.offsetWidth));
    const bottom = Math.max(...all.map((node) => point(node).y + node.offsetHeight));
    const z = Math.min(1, Math.max(.08, Math.min((view.clientWidth - 80) / (right - left), (view.clientHeight - 160) / (bottom - top))));
    return { view, left, top, right, bottom, z };
  };
  const fitGoalGraph = (force = false) => {
    const bounds = graphBounds();
    if (!bounds || (!force && isExpanded())) return;
    const { view, left, top, right, bottom, z } = bounds;
    camera = { x: (view.clientWidth - (right - left) * z) / 2 - left * z, y: (view.clientHeight - (bottom - top) * z) / 2 - top * z + 12, z };
    autoFit = true;
    drawGoalGraph();
    queueSave();
  };
  const setGraphZoom = (z: number, clientX?: number, clientY?: number) => {
    if (isExpanded()) return;
    const view = viewport();
    if (!view) return;
    const rect = view.getBoundingClientRect();
    const x = clientX == null ? rect.width / 2 : clientX - rect.left;
    const y = clientY == null ? rect.height / 2 : clientY - rect.top;
    const next = Math.min(2, Math.max(.08, z));
    camera = { x: x - (x - camera.x) * next / camera.z, y: y - (y - camera.y) * next / camera.z, z: next };
    autoFit = false;
    drawGoalGraph();
    queueSave();
  };
  const centerGoal = () => {
    const node = nodes().find(entry => idOf(entry) === getSelected()), view = viewport();
    if (!node || !view?.clientWidth) return;
    const p = point(node);
    camera = { x: (view.clientWidth - node.offsetWidth) / 2 - p.x, y: (view.clientHeight - node.offsetHeight) / 2 - p.y + 16, z: 1 };
    autoFit = false;
    drawGoalGraph();
  };
  /* First sight of a map shows the whole map while it stays readable; a large one opens on the selected Goal. */
  const introduceGoalGraph = () => {
    const bounds = graphBounds();
    if (bounds && !isExpanded() && bounds.z >= .5) fitGoalGraph();
    else centerGoal();
  };
  const focusGoal = () => {
    const node = nodes().find((entry) => idOf(entry) === getSelected());
    if (!node || !viewport()?.clientWidth) return;
    if (!overviewCamera) overviewCamera = { ...camera };
    const p = point(node);
    camera = { x: 18 - p.x, y: 18 - p.y, z: 1 };
    drawGoalGraph();
  };
  const restoreOverview = () => {
    if (overviewCamera) camera = { ...overviewCamera };
    overviewCamera = null;
    drawGoalGraph();
  };
  const bindGoalGraphViewport = () => {
    const view = viewport();
    if (!view || view.dataset.bound) return;
    view.dataset.bound = "true";
    // Reveal keyboard and restored focus, without moving a node under a pressed pointer.
    view.addEventListener("focusin", (event) => {
      const target = elementOf(event);
      if (isExpanded() || !target?.closest("[data-graph-node]") || target.matches(":active")) return;
      const bounds = view.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      const dx = rect.left < bounds.left || rect.right > bounds.right
        ? (bounds.left + bounds.right - rect.left - rect.right) / 2 : 0;
      const shell = view.closest("[data-goal-canvas-shell]");
      const overlappingBar = (selector: string) => {
        const bar = shell?.querySelector(selector)?.getBoundingClientRect();
        return bar && rect.right + dx > bar.left && rect.left + dx < bar.right ? bar : null;
      };
      const top = overlappingBar("[data-goal-stage-chrome]")?.bottom ?? bounds.top;
      const bottom = overlappingBar(".goal-canvas-tools > div")?.top ?? bounds.bottom;
      const dy = rect.top < top || rect.bottom > bottom ? (top + bottom - rect.top - rect.bottom) / 2 : 0;
      if (!dx && !dy) return;
      camera.x += dx;
      camera.y += dy;
      autoFit = false;
      drawGoalGraph();
      queueSave();
    });
    let drag: { id: number; x: number; y: number; node: HTMLElement | null; point: Point; moved: boolean } | null = null;
    view.addEventListener("pointerdown", (event) => {
      const target = elementOf(event);
      if (isExpanded() || event.button !== 0 || target?.closest("[data-graph-open], [data-graph-frame]")) return;
      const node = target?.closest<HTMLElement>("[data-graph-node]") ?? null;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, node, point: node ? { ...point(node) } : { ...camera }, moved: false };
      suppressClick = false;
      if (!node) event.preventDefault();
      if (!node) view.setPointerCapture(event.pointerId);
    });
    view.addEventListener("pointermove", (event) => {
      if (!drag || drag.id !== event.pointerId || isExpanded()) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      if (!view.hasPointerCapture(event.pointerId)) view.setPointerCapture(event.pointerId);
      if (drag.node) {
        positions[idOf(drag.node)] = { x: drag.point.x + dx / camera.z, y: drag.point.y + dy / camera.z };
        drag.node.classList.add("is-dragging");
      }
      else {
        camera.x = drag.point.x + dx;
        camera.y = drag.point.y + dy;
      }
      autoFit = false;
      view.classList.add("is-panning");
      drawGoalGraph();
    });
    const finish = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      suppressClick = drag.moved;
      drag.node?.classList.remove("is-dragging");
      drag = null;
      if (view.hasPointerCapture(event.pointerId)) view.releasePointerCapture(event.pointerId);
      view.classList.remove("is-panning");
      queueSave();
      setTimeout(() => { suppressClick = false; }, 0);
    };
    view.addEventListener("pointerup", finish);
    view.addEventListener("pointercancel", finish);
    view.addEventListener("click", (event) => { if (suppressClick) {
      event.preventDefault();
      event.stopPropagation();
    } }, true);
    view.addEventListener("dblclick", (event) => {
      const target = elementOf(event);
      const node = target?.closest<HTMLElement>("[data-graph-node]");
      if (!isExpanded() && node && !target?.closest("[data-graph-open], [data-graph-frame]") && !suppressClick) {
        event.preventDefault();
        (host.openFrame || host.openGoal)(idOf(node));
      }
    });
    view.addEventListener("wheel", (event) => {
      if (isExpanded()) return;
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) setGraphZoom(camera.z * Math.exp(-event.deltaY * .008), event.clientX, event.clientY);
      else {
        camera.x -= event.deltaX || (event.shiftKey ? event.deltaY : 0);
        camera.y -= event.shiftKey ? 0 : event.deltaY;
        autoFit = false;
        drawGoalGraph();
        queueSave();
      }
    }, { passive: false });
    view.addEventListener("keydown", (event) => {
      if (isExpanded()) return;
      const target = elementOf(event);
      const node = target?.closest<HTMLElement>("[data-graph-node]");
      if (node && target === node && ["Enter", " "].includes(event.key)) {
        event.preventDefault();
        if (event.key === "Enter") host.openGoal(idOf(node)); else host.selectNode(idOf(node));
        return;
      }
      if (target !== view) return;
      const deltas: Partial<Record<string, readonly [number, number]>> = { ArrowLeft: [70, 0], ArrowRight: [-70, 0], ArrowUp: [0, 70], ArrowDown: [0, -70] };
      const delta = deltas[event.key];
      if (delta) {
        event.preventDefault();
        camera.x += delta[0];
        camera.y += delta[1];
        autoFit = false;
        drawGoalGraph();
        queueSave();
      }
      else if (["+", "=", "-"].includes(event.key)) {
        event.preventDefault();
        setGraphZoom(camera.z * (event.key === "-" ? .85 : 1.15));
      }
      else if (event.key === "Home") {
        event.preventDefault();
        fitGoalGraph();
      }
    });
  };
  return {
    drawGoalGraph, bindGoalGraphViewport, fitGoalGraph, introduceGoalGraph, setGraphZoom, centerGoal, focusGoal, restoreOverview,
    getZoom: () => camera.z,
    readView: (): CanvasView => ({ camera: overviewCamera || camera, positions, autoFit }),
    restoreView: (value: CanvasView | null | undefined) => {
      const saved = value?.camera;
      if (saved && [saved.x, saved.y, saved.z].every(Number.isFinite) && saved.z >= .08 && saved.z <= 2) {
        if (isExpanded()) overviewCamera = { ...saved }; else camera = { ...saved };
        autoFit = value.autoFit === true;
      }
      if (value?.positions && typeof value.positions === "object") positions = Object.fromEntries(Object.entries(value.positions).filter(([, p]) => isPoint(p)));
    },
    layout: () => {
      bindGoalGraphViewport();
      if (isExpanded()) focusGoal(); else if (autoFit) fitGoalGraph(); else drawGoalGraph();
    },
  };
}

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

/** The Goal graph (momentum), its canvas and board views. */
export function momentumClient(host: MomentumHost) {
  const { workspace, documentCollection, readGoalView, getSelected, queueSave, setWorkspaceMode, selectGoal } = host;
  const shell = workspace.querySelector<HTMLElement>("[data-goal-canvas-shell]");
  const frame = workspace.querySelector<HTMLElement>("[data-goal-node-workspace]");
  const graphElement = () => workspace.querySelector<HTMLElement>("[data-goal-momentum]");
  const kanbanElement = () => workspace.querySelector<HTMLElement>("[data-goal-kanban]");
  const listElement = () => workspace.querySelector<HTMLElement>("[data-goal-stage-list]");
  let lastWidth = 0;
  const readWidth = () => (lastWidth = shell?.clientWidth || lastWidth);
  const openColumns = () => {
    const kanban = kanbanElement();
    if (!kanban || readWidth() <= 839) return;
    kanban.querySelectorAll<HTMLDetailsElement>("details[data-kanban-group]").forEach((group) => { group.open = true; });
  };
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
  let expanded = false;
  let goalGraphRequest: Promise<boolean> | null = null;
  let graphLoadedOnce = false;
  let pendingView: CanvasView | null = null;
  let graphSelected = "";
  let needsInitialCenter = true;
  const syncKanbanSelection = () => {
    const selected = expanded ? getSelected() : graphSelected;
    kanbanElement()?.querySelectorAll<HTMLElement>("[data-kanban-card]").forEach((card) => {
      card.classList.toggle("is-selected", card.dataset.goalId === selected);
    });
  };
  const applyBoardVisibility = () => {
    const boardView = shell?.dataset.boardView;
    const kanbanActive = boardView === "kanban";
    const listActive = boardView === "list";
    const graph = graphElement();
    const kanban = kanbanElement();
    if (graph) {
      graph.hidden = false;
      graph.toggleAttribute("inert", expanded || kanbanActive || listActive);
    }
    // An open Goal covers the whole board; the list under it keeps its place but takes no keys.
    listElement()?.toggleAttribute("inert", expanded || !listActive);
    if (kanban) kanban.toggleAttribute("inert", expanded || !kanbanActive);
    if (kanbanActive) openColumns();
    if (boardView === "canvas" && graph?.dataset.loaded === "true") {
      const run = () => {
        if (shell?.dataset.boardView !== "canvas") return false;
        const port = graph.querySelector("[data-graph-viewport]");
        if (!port?.clientWidth) return false;
        if (needsInitialCenter) {
          needsInitialCenter = false;
          view.introduceGoalGraph();
        } else view.layout();
        return true;
      };
      if (!run()) requestAnimationFrame(run);
    }
  };
  const selectGraphNode = (id: string) => {
    graphSelected = id;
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
  const view = momentumViewport({ graphElement, getSelected: () => expanded ? getSelected() : graphSelected, isExpanded: () => expanded, queueSave, openGoal: (id) => selectGoal(id), openFrame: (id) => openGoalFrame(id), selectNode: selectGraphNode });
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
    if (expanded && !nextExpanded) {
      expanded = false;
      view.restoreOverview();
    }
    else if (nextExpanded) {
      graphSelected = getSelected();
      expanded = true;
    }
    frame.hidden = !expanded;
    frame.dataset.expandedGoal = expanded ? getSelected() : "";
    shell.dataset.expanded = String(expanded);
    applyBoardVisibility();
    syncKanbanSelection();
    if (graph?.dataset.loaded !== "true") void loadGoalGraph();
    else view.layout();
  };
  const replaceKanban = (template: HTMLTemplateElement) => {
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
  };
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
      status.hidden = graphLoadedOnce;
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
        replaceKanban(template);
        if (!graphSelected || !graph.querySelector('[data-goal-id="' + CSS.escape(graphSelected) + '"]')) graphSelected = graph.dataset.defaultGoal || "";
        view.bindGoalGraphViewport();
        if (pendingView) {
          view.restoreView(pendingView);
          pendingView = null;
          needsInitialCenter = false;
        } else if (!graphLoadedOnce) {
          view.introduceGoalGraph();
          if (graph.querySelector("[data-graph-viewport]")?.clientWidth) needsInitialCenter = false;
        }
        graphLoadedOnce = true;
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
  const collapse = () => {
    setWorkspaceMode("graph");
    // Let removal of inert and the expanded-node visibility reach a paint before focus.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const view = shell?.dataset.boardView;
      // The archive and trash pages are their list.
      if (view === "list" || !shell) {
        workspace.querySelector<HTMLElement>('[data-goal-stage-list] [data-select-goal][aria-pressed="true"]')?.focus();
        return;
      }
      const board = view === "kanban" ? kanbanElement() : graphElement();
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
    collapse,
    graphElement, loadGoalGraph, syncGoalWorkspace,
    updateGraphVisibility: () => {
      view.drawGoalGraph();
      syncKanbanSelection();
    },
    readMomentumState: () => ({ canvasView: graphLoadedOnce ? { ...view.readView(), selectedGoal: graphSelected } : pendingView }),
    restoreMomentumState: (ui: { canvasView?: CanvasView | null } | null | undefined) => {
      if (!ui?.canvasView) return;
      pendingView = ui.canvasView;
      graphSelected = pendingView.selectedGoal || graphSelected;
      view.restoreView(pendingView);
      needsInitialCenter = false;
    },
    rememberMomentumGoal: () => { if (expanded) view.focusGoal(); },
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
      if (card) {
        openBoardGoal(card.dataset.goalId, event?.detail);
        return true;
      }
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

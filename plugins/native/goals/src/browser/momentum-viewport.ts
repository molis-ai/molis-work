import { elementOf } from "./dom.js";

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

interface ViewportState {
  camera: Camera;
  overviewCamera: Camera | null;
  autoFit: boolean;
  positions: Record<string, Point>;
  suppressClick: boolean;
}

const finite = (value: unknown): value is number => Number.isFinite(value);
const isPoint = (value: unknown): value is Point => Boolean(value) && typeof value === "object"
  && finite((value as Partial<Point>).x) && finite((value as Partial<Point>).y);

const viewportOf = (host: ViewportHost) => host.graphElement()?.querySelector<HTMLElement>("[data-graph-viewport]") ?? null;
const stageOf = (host: ViewportHost) => host.graphElement()?.querySelector<HTMLElement>("[data-graph-stage]") ?? null;
const nodesOf = (host: ViewportHost) => [...(stageOf(host)?.querySelectorAll<HTMLElement>("[data-graph-node]:not([hidden])") || [])];
const idOf = (node: HTMLElement) => node.dataset.goalId || "";
const pointOf = (state: ViewportState, node: HTMLElement): Point => state.positions[idOf(node)] || { x: Number(node.dataset.nodeX), y: Number(node.dataset.nodeY) };
const sizeOf = (host: ViewportHost, node: HTMLElement) => host.isExpanded() && idOf(node) === host.getSelected()
  ? { w: Math.max(0, (viewportOf(host)?.clientWidth || 0) - 36), h: Math.max(0, (viewportOf(host)?.clientHeight || 0) - 36) }
  : { w: node.offsetWidth, h: node.offsetHeight };

/** A direct dependency can skip a column. Give it a separate port and use the gap above the row,
 * so it cannot disappear behind an unrelated Goal or look like that Goal's own outgoing line. */
function dependencyPath(x1: number, y1: number, x2: number, y2: number, card: { w: number; h: number }): string {
  const span = x2 - x1;
  if (card.w && span > card.w && Math.abs(y2 - y1) < 1) {
    const port = y1 - card.h / 4, lane = y1 - card.h / 2 - 16;
    const turn = Math.min(32, span / 6);
    return `M ${x1} ${port} C ${x1 + turn} ${port} ${x1 + turn} ${lane} ${x1 + 2 * turn} ${lane} H ${x2 - 2 * turn} C ${x2 - turn} ${lane} ${x2 - turn} ${port} ${x2} ${port}`;
  }
  const bend = Math.max(48, Math.abs(span) * .48);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
}

function drawGoalGraphCanvas(host: ViewportHost, state: ViewportState): void {
  const world = stageOf(host);
  if (!world) return;
  const all = nodesOf(host);
  const byId = new Map(all.map((node) => [idOf(node), node]));
  const { camera } = state;
  world.style.transform = "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.z + ")";
  world.dataset.graphScale = String(camera.z);
  world.dataset.cameraX = String(camera.x);
  world.dataset.cameraY = String(camera.y);
  host.graphElement()?.querySelectorAll("[data-graph-zoom-value]").forEach((label) => { label.textContent = Math.round(camera.z * 100) + "%"; });
  all.forEach((node) => {
    const p = pointOf(state, node);
    node.style.transform = "translate(" + p.x + "px," + p.y + "px)";
    const selected = idOf(node) === host.getSelected();
    node.classList.toggle("is-selected", selected);
    node.classList.toggle("is-expanded-node", selected && host.isExpanded());
    node.toggleAttribute("aria-current", selected);
    if (selected) node.setAttribute("aria-current", "true");
  });
  const edges = [...world.querySelectorAll<SVGElement>("[data-graph-edge]:not([hidden])")];
  const upstream = new Set([host.getSelected()]);
  const downstream = new Set([host.getSelected()]);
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
    const a = pointOf(state, start), b = pointOf(state, end), aSize = sizeOf(host, start), bSize = sizeOf(host, end);
    const x1 = a.x + aSize.w, y1 = a.y + aSize.h / 2, x2 = b.x, y2 = b.y + bSize.h / 2;
    edge.querySelector("path")?.setAttribute("d", dependencyPath(x1, y1, x2, y2, aSize));
    edge.classList.toggle("is-selected-path", (upstream.has(from(edge)) && upstream.has(to(edge))) || (downstream.has(from(edge)) && downstream.has(to(edge))));
  });
}

function computeGraphBounds(host: ViewportHost, state: ViewportState) {
  const view = viewportOf(host), all = nodesOf(host);
  if (!view?.clientWidth || !all.length) return null;
  const left = Math.min(...all.map((node) => pointOf(state, node).x));
  const top = Math.min(...all.map((node) => pointOf(state, node).y));
  const right = Math.max(...all.map((node) => pointOf(state, node).x + node.offsetWidth));
  const bottom = Math.max(...all.map((node) => pointOf(state, node).y + node.offsetHeight));
  const z = Math.min(1, Math.max(.08, Math.min((view.clientWidth - 80) / (right - left), (view.clientHeight - 160) / (bottom - top))));
  return { view, left, top, right, bottom, z };
}

function bindViewportFocusIn(view: HTMLElement, host: ViewportHost, state: ViewportState, draw: () => void): void {
  // Reveal keyboard and restored focus, without moving a node under a pressed pointer.
  view.addEventListener("focusin", (event) => {
    const target = elementOf(event);
    if (host.isExpanded() || !target?.closest("[data-graph-node]") || target.matches(":active")) return;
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
    state.camera.x += dx;
    state.camera.y += dy;
    state.autoFit = false;
    draw();
    host.queueSave();
  });
}

function bindViewportPointer(view: HTMLElement, host: ViewportHost, state: ViewportState, draw: () => void): void {
  let drag: { id: number; x: number; y: number; node: HTMLElement | null; point: Point; moved: boolean } | null = null;
  view.addEventListener("pointerdown", (event) => {
    const target = elementOf(event);
    if (host.isExpanded() || event.button !== 0 || target?.closest("[data-graph-open], [data-graph-frame]")) return;
    const node = target?.closest<HTMLElement>("[data-graph-node]") ?? null;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, node, point: node ? { ...pointOf(state, node) } : { ...state.camera }, moved: false };
    state.suppressClick = false;
    if (!node) event.preventDefault();
    if (!node) view.setPointerCapture(event.pointerId);
  });
  view.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId || host.isExpanded()) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    if (!view.hasPointerCapture(event.pointerId)) view.setPointerCapture(event.pointerId);
    if (drag.node) {
      state.positions[idOf(drag.node)] = { x: drag.point.x + dx / state.camera.z, y: drag.point.y + dy / state.camera.z };
      drag.node.classList.add("is-dragging");
    } else {
      state.camera.x = drag.point.x + dx;
      state.camera.y = drag.point.y + dy;
    }
    state.autoFit = false;
    view.classList.add("is-panning");
    draw();
  });
  const finish = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return;
    state.suppressClick = drag.moved;
    drag.node?.classList.remove("is-dragging");
    drag = null;
    if (view.hasPointerCapture(event.pointerId)) view.releasePointerCapture(event.pointerId);
    view.classList.remove("is-panning");
    host.queueSave();
    setTimeout(() => { state.suppressClick = false; }, 0);
  };
  view.addEventListener("pointerup", finish);
  view.addEventListener("pointercancel", finish);
  view.addEventListener("click", (event) => {
    if (state.suppressClick) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  view.addEventListener("dblclick", (event) => {
    const target = elementOf(event);
    const node = target?.closest<HTMLElement>("[data-graph-node]");
    if (!host.isExpanded() && node && !target?.closest("[data-graph-open], [data-graph-frame]") && !state.suppressClick) {
      event.preventDefault();
      (host.openFrame || host.openGoal)(idOf(node));
    }
  });
}

function bindViewportWheelAndKeys(
  view: HTMLElement,
  host: ViewportHost,
  state: ViewportState,
  draw: () => void,
  setGraphZoom: (z: number, clientX?: number, clientY?: number) => void,
  fitGoalGraph: (force?: boolean) => void,
): void {
  view.addEventListener("wheel", (event) => {
    if (host.isExpanded()) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) setGraphZoom(state.camera.z * Math.exp(-event.deltaY * .008), event.clientX, event.clientY);
    else {
      state.camera.x -= event.deltaX || (event.shiftKey ? event.deltaY : 0);
      state.camera.y -= event.shiftKey ? 0 : event.deltaY;
      state.autoFit = false;
      draw();
      host.queueSave();
    }
  }, { passive: false });
  view.addEventListener("keydown", (event) => {
    if (host.isExpanded()) return;
    const target = elementOf(event);
    const node = target?.closest<HTMLElement>("[data-graph-node]");
    if (node && target === node && ["Enter", " "].includes(event.key)) {
      event.preventDefault();
      if (event.key === "Enter") host.openGoal(idOf(node));
      else host.selectNode(idOf(node));
      return;
    }
    if (target !== view) return;
    const deltas: Partial<Record<string, readonly [number, number]>> = { ArrowLeft: [70, 0], ArrowRight: [-70, 0], ArrowUp: [0, 70], ArrowDown: [0, -70] };
    const delta = deltas[event.key];
    if (delta) {
      event.preventDefault();
      state.camera.x += delta[0];
      state.camera.y += delta[1];
      state.autoFit = false;
      draw();
      host.queueSave();
    } else if (["+", "=", "-"].includes(event.key)) {
      event.preventDefault();
      setGraphZoom(state.camera.z * (event.key === "-" ? .85 : 1.15));
    } else if (event.key === "Home") {
      event.preventDefault();
      fitGoalGraph();
    }
  });
}

/** The Goal graph's camera: drawing, panning, zooming and dragging its nodes. */
export function momentumViewport(host: ViewportHost) {
  const state: ViewportState = { camera: { x: 0, y: 0, z: 1 }, overviewCamera: null, autoFit: false, positions: Object.create(null), suppressClick: false };
  const drawGoalGraph = () => drawGoalGraphCanvas(host, state);
  const fitGoalGraph = (force = false) => {
    const bounds = computeGraphBounds(host, state);
    if (!bounds || (!force && host.isExpanded())) return;
    const { view, left, top, right, bottom, z } = bounds;
    state.camera = { x: (view.clientWidth - (right - left) * z) / 2 - left * z, y: (view.clientHeight - (bottom - top) * z) / 2 - top * z + 12, z };
    state.autoFit = true;
    drawGoalGraph();
    host.queueSave();
  };
  const setGraphZoom = (z: number, clientX?: number, clientY?: number) => {
    if (host.isExpanded()) return;
    const view = viewportOf(host);
    if (!view) return;
    const rect = view.getBoundingClientRect();
    const x = clientX == null ? rect.width / 2 : clientX - rect.left;
    const y = clientY == null ? rect.height / 2 : clientY - rect.top;
    const next = Math.min(2, Math.max(.08, z));
    state.camera = { x: x - (x - state.camera.x) * next / state.camera.z, y: y - (y - state.camera.y) * next / state.camera.z, z: next };
    state.autoFit = false;
    drawGoalGraph();
    host.queueSave();
  };
  const centerGoal = () => {
    const node = nodesOf(host).find(entry => idOf(entry) === host.getSelected()), view = viewportOf(host);
    if (!node || !view?.clientWidth) return;
    const p = pointOf(state, node);
    state.camera = { x: (view.clientWidth - node.offsetWidth) / 2 - p.x, y: (view.clientHeight - node.offsetHeight) / 2 - p.y + 16, z: 1 };
    state.autoFit = false;
    drawGoalGraph();
  };
  /* First sight of a map shows the whole map while it stays readable; a large one opens on the selected Goal. */
  const introduceGoalGraph = () => {
    const bounds = computeGraphBounds(host, state);
    if (bounds && !host.isExpanded() && bounds.z >= .5) fitGoalGraph();
    else centerGoal();
  };
  const focusGoal = () => {
    const node = nodesOf(host).find((entry) => idOf(entry) === host.getSelected());
    if (!node || !viewportOf(host)?.clientWidth) return;
    if (!state.overviewCamera) state.overviewCamera = { ...state.camera };
    const p = pointOf(state, node);
    state.camera = { x: 18 - p.x, y: 18 - p.y, z: 1 };
    drawGoalGraph();
  };
  const restoreOverview = () => {
    if (state.overviewCamera) state.camera = { ...state.overviewCamera };
    state.overviewCamera = null;
    drawGoalGraph();
  };
  const bindGoalGraphViewport = () => {
    const view = viewportOf(host);
    if (!view || view.dataset.bound) return;
    view.dataset.bound = "true";
    bindViewportFocusIn(view, host, state, drawGoalGraph);
    bindViewportPointer(view, host, state, drawGoalGraph);
    bindViewportWheelAndKeys(view, host, state, drawGoalGraph, setGraphZoom, fitGoalGraph);
  };
  return {
    drawGoalGraph, bindGoalGraphViewport, fitGoalGraph, introduceGoalGraph, setGraphZoom, centerGoal, focusGoal, restoreOverview,
    getZoom: () => state.camera.z,
    readView: (): CanvasView => ({ camera: state.overviewCamera || state.camera, positions: state.positions, autoFit: state.autoFit }),
    restoreView: (value: CanvasView | null | undefined) => {
      const saved = value?.camera;
      if (saved && [saved.x, saved.y, saved.z].every(Number.isFinite) && saved.z >= .08 && saved.z <= 2) {
        if (host.isExpanded()) state.overviewCamera = { ...saved };
        else state.camera = { ...saved };
        state.autoFit = value.autoFit === true;
      }
      if (value?.positions && typeof value.positions === "object") {
        state.positions = Object.create(null);
        for (const [id, point] of Object.entries(value.positions)) if (isPoint(point)) state.positions[id] = point;
      }
    },
    layout: () => {
      bindGoalGraphViewport();
      if (host.isExpanded()) focusGoal();
      else if (state.autoFit) fitGoalGraph();
      else drawGoalGraph();
    },
  };
}

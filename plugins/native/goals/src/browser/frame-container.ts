import { GOALS_PLUGIN_ID } from "../identity.js";
import type { UiFrameBlockTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { elementOf } from "./dom.js";
import { readStoredJson, readStoredText, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { blockArticle, containerTabs, type Frame, type FrameAsset, type FrameAssetService, fillBody, kindLabel, readAsset } from "./frame-blocks.js";
import { bindPageGestures, bindSurfaceGestures, boardTab, CANVAS_TAB, createFrameAssetPicker, KANBAN_TAB, LIST_TAB } from "./frame-surface.js";
import type { GoalListItem, SetWorkspaceMode, ShowToast } from "./dom.js";

export interface FrameContainerHost {
  readonly showToast: ShowToast;
  readonly frameAssets: () => Promise<FrameAssetService>;
  readonly readBlock: (target: UiFrameBlockTarget) => Promise<string>;
  readonly placeKey: string;
  readonly visible?: () => boolean;
  readonly visibleGoals: () => readonly (GoalListItem & { readonly display_status?: string; readonly goal: { readonly outcome?: string } })[];
  readonly getSurface: () => string;
  readonly setWorkSurface: (surface: string) => void;
  readonly setWorkspaceMode: SetWorkspaceMode;
  readonly setMobileView: (view: string) => void;
  readonly applySelection: (goalId: string) => void;
  readonly locateGraphNode: (goalId: string) => void;
  readonly getProjectId: () => string;
  readonly pluginTitle?: (surface: string) => string | undefined;
  readonly openGoalTab?: (goalId: string) => void;
  readonly activateGoalsMother?: () => void;
}

interface Stored { openFrames?: unknown; lastBoardView?: unknown }

const noop = { releaseFrame: () => {}, isFrameTabActive: () => false, isKanbanTabActive: () => false, openFrame: (_goalId: string) => {}, showGoalFrame: (_goalId: string, _target?: HTMLElement): boolean | undefined => undefined, bindFrameSurface: (_target: HTMLElement) => {}, locateGoal: (_goalId: string) => {}, showList: () => {}, showCanvas: () => {}, showKanban: () => {}, restoreBoard: () => {}, closeFrame: (_goalId: string) => {}, restore: () => {}, sync: () => {} };

function drawFrameSurface(
  target: HTMLElement,
  goalId: string,
  frame: Frame,
  host: FrameContainerHost,
  goalTitle: (goalId: string) => string,
  setCamera: (target: HTMLElement, goalId: string) => void,
) {
  const item = host.visibleGoals().find((entry) => entry.goal.goal_id === goalId);
  target.dataset.frameGoal = goalId;
  const put = (selector: string, text: string) => {
    const el = target.querySelector(selector);
    if (el && el.textContent !== text) el.textContent = text;
  };
  put("[data-frame-goal-title]", goalTitle(goalId));
  const status = item?.display_status || item?.status || "";
  const statusEl = target.querySelector<HTMLElement>("[data-frame-goal-status]");
  const source = document.querySelector('[data-goal-id="' + CSS.escape(goalId) + '"] .goal-status');
  if (statusEl) {
    statusEl.className = source?.className || ("mw-object-status goal-status" + (status ? " mw-object-status--" + status + " goal-status--" + status : ""));
    if (source) statusEl.innerHTML = source.innerHTML;
    else statusEl.textContent = item?.status_label || status;
    statusEl.dataset.status = status;
    statusEl.dataset.craftFocal = "frame:" + goalId;
  }
  put("[data-frame-goal-outcome]", item?.goal.outcome || globalThis.t.text("goals.frame-container-client.no-expected-result-written-yet-can-add-one"));
  const empty = target.querySelector<HTMLElement>("[data-frame-empty]");
  if (empty) empty.hidden = frame.blocks.length > 0;
  setCamera(target, goalId);
  const world = target.querySelector<HTMLElement>("[data-frame-world]");
  if (!world) return;
  world.replaceChildren();
  frame.blocks.forEach((block) => {
    const article = blockArticle(block, frame.expanded === block.id, host.pluginTitle);
    world.append(article);
    if (frame.expanded === block.id) void fillBody(article, block, host.readBlock, false, host.pluginTitle);
  });
}

function createFrameState(
  host: FrameContainerHost,
  surfaceEl: HTMLElement,
  onRemoteUpdate: (goalId: string, cameraOnly: boolean) => void,
) {
  const storageKey = () => "molis-work-frame-container:" + (host.getProjectId() || "board");
  const layoutKey = () => storageKey() + ":place:" + host.placeKey;
  const tabs = { cur: LIST_TAB, last: LIST_TAB, open: [] as string[] };
  const frames: Record<string, Frame> = {};
  let ready = false;
  const loadedFrames = new Set<string>();
  const savedFrames = new Map<string, string>();
  const frameKey = (goalId: string) => storageKey() + ":goal:" + goalId;
  const knownIds = () => new Set(host.visibleGoals().map((item) => item.goal.goal_id));
  const goalTitle = (goalId: string) => host.visibleGoals().find((item) => item.goal.goal_id === goalId)?.goal.title || goalId;
  const frameOf = (goalId: string): Frame => {
    if (!loadedFrames.has(goalId)) {
      loadedFrames.add(goalId);
      const saved = readStoredJson<Frame | null>(frameKey(goalId), null);
      if (saved) frames[goalId] = saved;
      savedFrames.set(goalId, JSON.stringify(frames[goalId]));
    }
    const frame = frames[goalId] ??= { camera: { x: 0, y: 0, z: 1 }, blocks: [], expanded: "" };
    if (!frame.camera) frame.camera = { x: 0, y: 0, z: 1 };
    if (!Array.isArray(frame.blocks)) frame.blocks = [];
    if (typeof frame.expanded !== "string") frame.expanded = "";
    return frame;
  };
  const persistGoal = (goalId: string) => {
    if (!ready || !goalId || boardTab(goalId)) return;
    const serialized = JSON.stringify(frameOf(goalId));
    if (serialized !== savedFrames.get(goalId)) {
      if (writeStoredText(frameKey(goalId), serialized)) savedFrames.set(goalId, serialized);
    }
  };
  const persist = (goalId: string = tabs.cur) => {
    if (!ready) return;
    persistGoal(goalId);
    const layout = JSON.stringify({ openFrames: tabs.open, lastBoardView: tabs.last });
    writeStoredText(layoutKey(), layout, "session");
    writeStoredText(storageKey(), layout);
  };
  const prune = () => {
    const known = knownIds();
    if (!known.size) {
      if (!document.querySelector(".tree-node[data-select-goal]")) {
        tabs.open = [];
        if (!boardTab(tabs.cur)) tabs.cur = tabs.last;
      }
      return;
    }
    tabs.open = tabs.open.filter((id) => known.has(id));
    Object.keys(frames).forEach((id) => { if (!known.has(id)) delete frames[id]; });
    if (!boardTab(tabs.cur) && !tabs.open.includes(tabs.cur)) tabs.cur = tabs.last;
  };
  window.addEventListener("storage", (event) => {
    if (!event.key?.startsWith(storageKey() + ":goal:") || !event.newValue) return;
    const goalId = event.key.slice((storageKey() + ":goal:").length);
    try {
      const previous = frames[goalId], incoming = JSON.parse(event.newValue) as Frame;
      frames[goalId] = incoming;
      savedFrames.set(goalId, event.newValue);
      loadedFrames.add(goalId);
      const cameraOnly = previous?.expanded === incoming.expanded && JSON.stringify(previous?.blocks) === JSON.stringify(incoming.blocks);
      if (surfaceEl.dataset.frameGoal === goalId && !surfaceEl.hidden) onRemoteUpdate(goalId, cameraOnly);
    } catch { /* Another page's unreadable frame leaves this one as it is. */ }
  });
  const restoreLayout = (sync: () => void) => {
    const raw = readStoredText(layoutKey(), "session") ?? readStoredText(storageKey());
    let stored: Stored | null = null;
    if (raw) { try { stored = JSON.parse(raw) as Stored | null; } catch { /* An unreadable layout starts on the list. */ } }
    tabs.open = Array.isArray(stored?.openFrames) ? stored.openFrames.map(String) : [];
    tabs.last = boardTab(stored?.lastBoardView) ? stored.lastBoardView : LIST_TAB;
    // The Host selects an item explicitly. An empty place opens its own board.
    tabs.cur = tabs.last;
    prune();
    ready = true;
    sync();
  };
  return [tabs, knownIds, goalTitle, frameOf, persist, prune, restoreLayout] as const;
}

function createFrameAssetRouter(
  host: FrameContainerHost,
  shell: HTMLElement,
  surfaceEl: HTMLElement,
  canvasEl: HTMLElement,
  knownIds: () => Set<string>,
  frameOf: (goalId: string) => Frame,
  goalOfSurface: (target: HTMLElement) => string,
  receivingVersion: () => number,
  drawGoalFrames: (goalId: string) => void,
  persist: (goalId?: string) => void,
  locateGoal: (goalId: string) => void,
) {
  let blockSeq = 1;
  const reject = (node: Element | null | undefined, message: string) => {
    node?.classList.add("is-reject");
    window.setTimeout(() => node?.classList.remove("is-reject"), 420);
    host.showToast(message);
  };
  const rejectCanvas = () => reject(shell.querySelector("[data-graph-viewport]"), globalThis.t.text("goals.frame-container-client.goal-canvas-only-holds-goals-open-frame-first"));
  const rejectGoal = (targetCanvas: HTMLElement = canvasEl) => reject(targetCanvas, globalThis.t.text("goals.frame-container-client.goals-stay-main-canvas-frame-only-holds-work"));
  const addBlock = (asset: FrameAsset, clientX: number | undefined, clientY: number | undefined, targetSurface: HTMLElement, goalId: string) => {
    const targetCanvas = targetSurface.querySelector<HTMLElement>("[data-frame-canvas]") || canvasEl;
    if (!asset?.id || asset.kind === "goal") {
      rejectGoal(targetCanvas);
      return;
    }
    if (!goalId || boardTab(goalId)) return;
    const frame = frameOf(goalId);
    const rect = targetCanvas.getBoundingClientRect();
    const n = frame.blocks.length;
    const x = clientX == null ? 48 + (n % 3) * 260 : (clientX - rect.left - frame.camera.x) / frame.camera.z - 40;
    const y = clientY == null ? 48 + Math.floor(n / 3) * 140 : (clientY - rect.top - frame.camera.y) / frame.camera.z - 24;
    frame.blocks.push({
      id: "b-" + Date.now() + "-" + (blockSeq++),
      kind: asset.kind,
      itemId: asset.id,
      readingSurface: asset.readingSurface || "",
      readingObject: asset.readingObject || "",
      title: asset.title || asset.id,
      caption: asset.caption || kindLabel(asset.kind, host.pluginTitle),
      reading: asset.reading || null,
      x: Math.max(16, x),
      y: Math.max(16, y),
    });
    drawGoalFrames(goalId);
    persist(goalId);
  };
  const routeAsset = (asset: FrameAsset | null, clientX?: number, clientY?: number, targetSurface: HTMLElement = surfaceEl, goalId: string = goalOfSurface(targetSurface)) => {
    if (!asset?.kind) return false;
    if (asset.kind === "goal") {
      locateGoal(asset.id);
      return true;
    }
    if (!goalId || boardTab(goalId)) {
      rejectCanvas();
      return true;
    }
    addBlock(asset, clientX, clientY, targetSurface, goalId);
    return true;
  };
  /** Holds the frame an asset was chosen for: the answer is refused once the person has moved on to another one. */
  const captureAsset = (x: number, y: number, targetSurface: HTMLElement = surfaceEl, targetGoal: string = goalOfSurface(targetSurface)) => {
    const current = () => Boolean(targetGoal) && !boardTab(targetGoal) && targetSurface.isConnected && targetSurface.checkVisibility({ visibilityProperty: true }) && host.visible?.() !== false;
    if (!current()) return null;
    const version = receivingVersion();
    return (asset: FrameAsset) => {
      if (!current() || goalOfSurface(targetSurface) !== targetGoal || version !== receivingVersion() || !knownIds().has(targetGoal)) return false;
      return routeAsset(asset, x, y, targetSurface, targetGoal);
    };
  };
  return [rejectCanvas, rejectGoal, routeAsset, captureAsset] as const;
}

function renderBoardTabs(
  tabsEl: HTMLElement | null,
  shell: HTMLElement,
  tabs: { cur: string; open: string[] },
  knownIds: () => Set<string>,
  goalTitle: (goalId: string) => string,
  prune: () => void,
) {
  if (knownIds().size) prune();
  if (tabsEl) tabsEl.hidden = true;
  shell.querySelectorAll<HTMLElement>("[data-board-view-tab]").forEach((button) => {
    const current = boardTab(tabs.cur) && button.dataset.boardViewTab === tabs.cur;
    button.classList.toggle("is-current", current);
    button.setAttribute("aria-pressed", String(current));
    if (current) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  if (tabsEl) tabsEl.replaceChildren(containerTabs(tabs.cur, tabs.open, goalTitle));
}

function bindContainerClicks(
  tabsEl: HTMLElement | null,
  shell: HTMLElement,
  showList: () => void,
  showCanvas: () => void,
  showKanban: () => void,
  openFrame: (goalId: string) => void,
  closeFrame: (goalId: string) => void,
  isFrameTabActive: () => boolean,
  routeAsset: (asset: FrameAsset) => boolean,
) {
  const showTab = (tab: string | undefined) => {
    if (tab === LIST_TAB) showList();
    else if (tab === CANVAS_TAB) showCanvas();
    else if (tab === KANBAN_TAB) showKanban();
    else if (tab) openFrame(tab);
  };
  tabsEl?.addEventListener("click", (event) => {
    const target = elementOf(event);
    const close = target?.closest<HTMLElement>("[data-container-tab-close]");
    if (close) { event.preventDefault(); event.stopPropagation(); closeFrame(close.dataset.containerTabClose || ""); return; }
    const tab = target?.closest<HTMLElement>("[data-container-tab]");
    if (tab) showTab(tab.dataset.containerTab);
  });
  shell.addEventListener("click", (event) => {
    const tab = elementOf(event)?.closest<HTMLElement>("[data-board-view-tab]");
    if (!tab) return;
    event.preventDefault();
    showTab(tab.dataset.boardViewTab === LIST_TAB || tab.dataset.boardViewTab === KANBAN_TAB ? tab.dataset.boardViewTab : CANVAS_TAB);
  });
  document.addEventListener("click", (event) => {
    if (!isFrameTabActive()) return;
    const asset = readAsset(elementOf(event));
    if (!asset?.kind || asset.kind === "goal") return;
    event.preventDefault();
    event.stopPropagation();
    routeAsset(asset);
  }, true);
}

/** The canvas, the board and the Goal frames. */
export function frameContainerClient(host: FrameContainerHost) {
  const { getSurface, setWorkSurface, setWorkspaceMode, setMobileView, applySelection, locateGraphNode } = host;
  const tabsEl = document.querySelector<HTMLElement>(".immersive-titlebar [data-container-tabs]") || document.querySelector<HTMLElement>("[data-container-tabs]");
  const surfaceEl = document.querySelector<HTMLElement>("[data-goal-frame-surface]");
  const canvasEl = document.querySelector<HTMLElement>("[data-frame-canvas]");
  const worldEl = document.querySelector<HTMLElement>("[data-frame-world]");
  const shell = document.querySelector<HTMLElement>("[data-goal-canvas-shell]");
  const picker = surfaceEl?.querySelector<HTMLDialogElement>("[data-frame-picker]");
  const pickQuery = picker?.querySelector<HTMLInputElement>("[data-frame-picker-search]");
  const pickerKind = picker?.querySelector<HTMLSelectElement>("[data-frame-picker-kind]");
  const pickerList = picker?.querySelector<HTMLElement>("[data-frame-picker-list]");
  if (!shell || !surfaceEl || !canvasEl || !worldEl || !picker || !pickQuery || !pickerKind || !pickerList) return noop;
  let assetServiceStarted = false;
  let receivingKey = "", receivingVersion = 0;
  const boundSurfaces = new WeakSet<HTMLElement>();
  const enabled = () => document.body.dataset.boardView === "current";
  const [tabs, knownIds, goalTitle, frameOf, persist, prune, restoreLayout] = createFrameState(host, surfaceEl, (goalId, cameraOnly) => {
    if (cameraOnly) setCamera(surfaceEl, goalId);
    else drawFrame(surfaceEl, goalId);
  });
  const isFrameTabActive = () => enabled() && getSurface() === GOALS_PLUGIN_ID && !boardTab(tabs.cur);
  const isKanbanTabActive = () => enabled() && getSurface() === GOALS_PLUGIN_ID && tabs.cur === KANBAN_TAB;
  const goalOfSurface = (target: HTMLElement) => target.dataset.frameGoal || tabs.cur;
  const setCamera = (target: HTMLElement = surfaceEl, goalId: string = goalOfSurface(target)) => {
    if (!goalId || boardTab(goalId)) return;
    const camera = frameOf(goalId).camera;
    const world = target.querySelector<HTMLElement>("[data-frame-world]");
    const zoom = target.querySelector<HTMLElement>("[data-frame-zoom-value]");
    if (world) world.style.transform = "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.z + ")";
    if (zoom) zoom.textContent = Math.round(camera.z * 100) + "%";
  };
  const drawFrame = (target: HTMLElement = surfaceEl, goalId: string = goalOfSurface(target)) => {
    if (!goalId || boardTab(goalId)) return;
    drawFrameSurface(target, goalId, frameOf(goalId), host, goalTitle, setCamera);
  };
  const drawGoalFrames = (goalId: string) => {
    if (surfaceEl.dataset.frameGoal === goalId && !surfaceEl.hidden) drawFrame(surfaceEl, goalId);
  };
  const ensureAssets = () => {
    if (assetServiceStarted) return;
    assetServiceStarted = true;
    queueMicrotask(() => { void host.frameAssets().catch(() => { /* The explicit picker can retry the shared bridge. */ }); });
  };
  const applySurface = () => {
    const onGoal = getSurface() === GOALS_PLUGIN_ID;
    const showFrame = onGoal && !boardTab(tabs.cur);
    const receiving = showFrame ? tabs.cur : "";
    if (receivingKey !== receiving) { receivingKey = receiving; receivingVersion++; }
    shell.hidden = !onGoal || showFrame;
    surfaceEl.hidden = !showFrame;
    if (onGoal && !showFrame) shell.dataset.boardView = boardTab(tabs.cur) ? tabs.cur : LIST_TAB;
    if (showFrame) { drawFrame(surfaceEl, tabs.cur); ensureAssets(); }
  };
  const sync = () => { renderBoardTabs(tabsEl, shell, tabs, knownIds, goalTitle, prune); applySurface(); };
  const showBoard = (view: string) => {
    if (!enabled() || !boardTab(view)) return;
    const already = tabs.cur === view && getSurface() === GOALS_PLUGIN_ID;
    tabs.last = view; tabs.cur = view; setWorkSurface("goals"); host.activateGoalsMother?.(); sync();
    if (!already) setWorkspaceMode("graph");
    persist();
  };
  const showList = () => showBoard(LIST_TAB), showCanvas = () => showBoard(CANVAS_TAB), showKanban = () => showBoard(KANBAN_TAB);
  const openFrame = (goalId: string) => host.openGoalTab?.(goalId);
  // Answers false for a Goal the board does not list, so the caller reads it instead (it may be gone: 07-1 S3).
  const showGoalFrame = (goalId: string, target: HTMLElement = surfaceEl): boolean | undefined => {
    if (!enabled() || !goalId) return undefined;
    if (!knownIds().has(goalId)) return false;
    frameOf(goalId);
    if (!tabs.open.includes(goalId)) tabs.open.push(goalId);
    if (target !== surfaceEl) { bindFrameSurface(target); target.dataset.frameGoal = goalId; drawFrame(target, goalId); ensureAssets(); return true; }
    tabs.cur = goalId; setWorkSurface("goals"); setWorkspaceMode("graph"); sync(); persist();
    return true;
  };
  const closeFrame = (goalId: string) => {
    tabs.open = tabs.open.filter((id) => id !== goalId);
    if (tabs.cur === goalId) tabs.cur = tabs.last;
    host.activateGoalsMother?.(); setWorkspaceMode("graph", false); sync(); persist();
  };
  const restoreBoard = () => {
    if (!enabled()) return;
    const previous = tabs.cur;
    if (!boardTab(tabs.cur)) tabs.cur = tabs.last;
    setWorkSurface("goals"); sync();
    if (previous !== tabs.cur) persist();
  };
  const releaseFrame = () => {
    if (!enabled()) return;
    if (boardTab(tabs.cur)) { applySurface(); return; }
    tabs.cur = tabs.last; sync(); persist();
  };
  const locateGoal = (goalId: string) => {
    if (!enabled() || !goalId) return;
    tabs.last = CANVAS_TAB; tabs.cur = CANVAS_TAB; host.activateGoalsMother?.();
    setWorkSurface("goals"); setWorkspaceMode("graph"); applySelection(goalId); locateGraphNode(goalId);
    if (matchMedia("(max-width: 760px)").matches) setMobileView("document");
    sync(); persist();
  };
  const [rejectCanvas, rejectGoal, routeAsset, captureAsset] = createFrameAssetRouter(
    host, shell, surfaceEl, canvasEl, knownIds, frameOf, goalOfSurface, () => receivingVersion, drawGoalFrames, persist, locateGoal,
  );
  const openPicker = createFrameAssetPicker(
    surfaceEl, canvasEl, worldEl, picker, pickQuery, pickerKind, pickerList, host, goalOfSurface, () => tabs.cur, () => receivingVersion, frameOf, captureAsset,
  );
  const restore = () => restoreLayout(sync);
  bindContainerClicks(tabsEl, shell, showList, showCanvas, showKanban, openFrame, closeFrame, isFrameTabActive, routeAsset);
  const dragAsset = bindPageGestures(shell, locateGoal, rejectCanvas);
  const bindFrameSurface = (target: HTMLElement) => {
    if (boundSurfaces.has(target)) return;
    boundSurfaces.add(target);
    bindSurfaceGestures(target, { host, goalOfSurface, frameOf, setCamera, persist, drawGoalFrames, locateGoal, openPicker, captureAsset, rejectGoal, routeAsset, dragAsset });
  };
  bindFrameSurface(surfaceEl);
  restore();
  return { isFrameTabActive, isKanbanTabActive, openFrame, showGoalFrame, bindFrameSurface, locateGoal, showList, showCanvas, showKanban, restoreBoard, closeFrame, releaseFrame, restore, sync };
}

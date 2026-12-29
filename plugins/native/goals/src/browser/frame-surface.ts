import type { UiFrameBlockTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { elementOf, type ShowToast } from "./dom.js";
import { fillBody, kindLabel, readAsset, readTransfer, type Frame, type FrameAsset, type FrameAssetService, type FrameBlock } from "./frame-blocks.js";

export const LIST_TAB = "list";
export const CANVAS_TAB = "canvas";
export const KANBAN_TAB = "kanban";
export const boardTab = (tab: unknown): tab is string => tab === LIST_TAB || tab === CANVAS_TAB || tab === KANBAN_TAB;
export const clampZoom = (z: number) => Math.min(1.6, Math.max(0.4, z));

interface Pan {
  id: number;
  x: number;
  y: number;
  block: HTMLElement | null;
  goalId: string;
  origin: { x: number; y: number };
  moved: boolean;
}

export interface SurfaceHost {
  readonly showToast: ShowToast;
  readonly frameAssets: () => Promise<FrameAssetService>;
  readonly readBlock: (target: UiFrameBlockTarget) => Promise<string>;
  readonly pluginTitle?: (surface: string) => string | undefined;
}

export interface SurfaceParts {
  readonly host: SurfaceHost;
  readonly goalOfSurface: (target: HTMLElement) => string;
  readonly frameOf: (goalId: string) => Frame;
  readonly setCamera: (target: HTMLElement, goalId: string) => void;
  readonly persist: (goalId: string) => void;
  readonly drawGoalFrames: (goalId: string) => void;
  readonly locateGoal: (goalId: string) => void;
  readonly openPicker: (target: HTMLElement, button: HTMLElement) => Promise<void>;
  readonly captureAsset: (x: number, y: number, target: HTMLElement, goalId: string) => ((asset: FrameAsset) => boolean) | null;
  readonly rejectGoal: (canvas: HTMLElement) => void;
  readonly routeAsset: (asset: FrameAsset | null, x: number, y: number, target: HTMLElement, goalId: string) => boolean;
  readonly dragAsset: () => FrameAsset | null;
}

/** Modal picker for adding project assets to a Goal frame. */
export function createFrameAssetPicker(
  surfaceEl: HTMLElement,
  canvasEl: HTMLElement,
  worldEl: HTMLElement,
  picker: HTMLDialogElement,
  pickQuery: HTMLInputElement,
  pickerKind: HTMLSelectElement,
  pickerList: HTMLElement,
  host: SurfaceHost,
  goalOfSurface: (target: HTMLElement) => string,
  currentTab: () => string,
  receivingVersion: () => number,
  frameOf: (goalId: string) => Frame,
  captureAsset: (x: number, y: number, target: HTMLElement, goalId: string) => ((asset: FrameAsset) => boolean) | null,
) {
  let pickItems: FrameAsset[] = [];
  let pickerOpener: HTMLElement | null = null;
  let pickerSurface: HTMLElement = surfaceEl;
  let pickerGoal = "";
  let pickerRead: AbortController | null = null;
  const startRead = () => {
    pickerRead?.abort();
    pickerRead = new AbortController();
    return pickerRead.signal;
  };

  const pickAsset = async (button: HTMLButtonElement, asset: FrameAsset, event: MouseEvent) => {
    if (asset.source && !event.isTrusted) return;
    const targetCanvas = pickerSurface.querySelector<HTMLElement>("[data-frame-canvas]") || canvasEl;
    const targetWorld = pickerSurface.querySelector<HTMLElement>("[data-frame-world]") || worldEl;
    const rect = targetCanvas.getBoundingClientRect();
    const accept = captureAsset(rect.left + rect.width / 2 - 70, rect.top + Math.min(rect.height / 2, 120), pickerSurface, pickerGoal);
    if (!accept) return;
    // The dialog adds one reference. A new choice releases the previous button even if its read is still pending.
    const signal = startRead();
    const current = () => !signal.aborted && picker.open && button.isConnected;
    button.disabled = true;
    signal.addEventListener("abort", () => { button.disabled = false; }, { once: true });
    const failed = () => {
      if (!current()) return;
      button.disabled = false;
      host.showToast(globalThis.t.text("goals.frame-container-client.drop-content-unreadable"), true);
    };
    try {
      const fresh = asset.source ? await (await host.frameAssets()).resolve(asset, signal) : asset;
      if (!current()) return;
      if (!fresh || !accept(fresh)) { failed(); return; }
      picker.close();
    } catch { failed(); return; }
    requestAnimationFrame(() => (targetWorld.lastElementChild as HTMLElement | null)?.focus({ preventScroll: true }));
  };

  const drawPicker = () => {
    const query = pickQuery.value.trim().toLocaleLowerCase();
    const matches = pickItems.filter((asset) => (pickerKind.value === "all" || asset.kind === pickerKind.value) && (asset.title + " " + asset.caption).toLocaleLowerCase().includes(query));
    pickerList.replaceChildren();
    if (!matches.length) {
      const empty = document.createElement("p");
      empty.className = "no-results";
      empty.textContent = pickItems.length ? globalThis.t.text("goals.frame-container-client.no-matches-try-another-search-source") : globalThis.t.text("goals.frame-container-client.project-has-no-content-add-yet");
      pickerList.append(empty);
    }
    for (const asset of matches) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.framePickerAsset = asset.kind + ":" + asset.id;
      const title = document.createElement("strong"), caption = document.createElement("small"), state = document.createElement("span");
      title.textContent = asset.title;
      caption.textContent = [kindLabel(asset.kind, host.pluginTitle), asset.caption].filter(Boolean).join(" · ");
      button.disabled = frameOf(pickerGoal || currentTab()).blocks.some((block) => block.kind === asset.kind && block.itemId === asset.id);
      state.textContent = button.disabled ? globalThis.t.text("goals.frame-container-client.added") : "+";
      state.setAttribute("aria-hidden", "true");
      button.append(title, caption, state);
      button.addEventListener("click", (event) => { void pickAsset(button, asset, event); });
      pickerList.append(button);
    }
  };

  const openPicker = async (targetSurface: HTMLElement, button: HTMLElement) => {
    const goalId = goalOfSurface(targetSurface);
    if (!goalId || !targetSurface.checkVisibility({ visibilityProperty: true })) return;
    const signal = startRead(), version = receivingVersion();
    pickerOpener = button;
    pickerSurface = targetSurface;
    pickerGoal = goalId;
    const assets = new Map<string, FrameAsset>();
    document.querySelectorAll("[data-frame-asset]").forEach((row) => {
      const asset = readAsset(row);
      if (asset?.id && asset.kind && asset.kind !== "goal") assets.set(asset.kind + ":" + asset.id, asset);
    });
    try { for (const asset of await (await host.frameAssets()).list(signal)) assets.set(asset.kind + ":" + asset.id, asset); }
    catch {
      if (!signal.aborted) host.showToast(globalThis.t.text("goals.frame-container-client.drop-content-unreadable"), true);
      return;
    }
    if (signal.aborted || !targetSurface.checkVisibility({ visibilityProperty: true }) || goalOfSurface(targetSurface) !== goalId || version !== receivingVersion()) return;
    pickItems = [...assets.values()];
    const allOption = pickerKind.querySelector<HTMLOptionElement>('option[value="all"]') || Object.assign(document.createElement("option"), { value: "all", textContent: globalThis.t.text("goals.frame-stage.all-sources") });
    const kindOptions = [...new Set(pickItems.map((asset) => asset.kind))].sort().map((kind) => {
      const option = document.createElement("option");
      option.value = kind;
      option.textContent = kindLabel(kind, host.pluginTitle);
      return option;
    });
    pickerKind.replaceChildren(allOption, ...kindOptions);
    pickQuery.value = "";
    pickerKind.value = "all";
    drawPicker();
    picker.showModal();
  };

  const filter = () => { pickerRead?.abort(); drawPicker(); };
  pickQuery.addEventListener("input", filter);
  pickerKind.addEventListener("change", filter);
  picker.querySelectorAll("[data-frame-picker-close]").forEach((button) => button.addEventListener("click", () => picker.close()));
  picker.addEventListener("close", () => {
    pickerRead?.abort();
    pickerOpener?.focus({ preventScroll: true });
  });

  return openPicker;
}

/** Dragging assets in from the page and dropping on the board. Returns a reader for the active dragged asset. */
export function bindPageGestures(
  shell: HTMLElement,
  locateGoal: (goalId: string) => void,
  rejectCanvas: () => void,
): () => FrameAsset | null {
  let dragAsset: FrameAsset | null = null;
  document.addEventListener("dragstart", (event) => {
    const asset = event.defaultPrevented ? null : readAsset(elementOf(event));
    if (!asset?.kind) return;
    dragAsset = asset;
    if (!event.dataTransfer) return;
    event.dataTransfer.setData("application/x-molis-work-asset", JSON.stringify(asset));
    event.dataTransfer.effectAllowed = "copy";
  });
  document.addEventListener("dragend", () => { dragAsset = null; });
  shell.addEventListener("dragover", (event) => {
    if (!elementOf(event)?.closest("[data-graph-viewport]")) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  shell.addEventListener("drop", (event) => {
    const target = elementOf(event);
    if (!target?.closest("[data-graph-viewport]")) return;
    event.preventDefault();
    const asset = readTransfer(event) || dragAsset || readAsset(target);
    if (!asset) return;
    if (asset.kind === "goal") locateGoal(asset.id);
    else rejectCanvas();
  });
  return () => dragAsset;
}

function bindSurfacePointerPan(
  target: HTMLElement,
  canvas: HTMLElement,
  goalOf: () => string,
  frameOf: (goalId: string) => Frame,
  setCamera: (target: HTMLElement, goalId: string) => void,
  persist: (goalId: string) => void,
  setIgnoreClick: (value: boolean) => void,
) {
  let pan: Pan | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    const el = elementOf(event);
    const goalId = goalOf();
    if (event.button !== 0 || !goalId || !el) return;
    if (el.closest("[data-frame-add-content], [data-frame-block-close], [data-frame-block-retry], [data-frame-block-body]")) return;
    const block = el.closest<HTMLElement>("[data-frame-block]");
    const frame = frameOf(goalId);
    const moving = block ? frame.blocks.find((item) => item.id === block.dataset.frameBlock) : undefined;
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, block, goalId, origin: moving ? { x: moving.x, y: moving.y } : { x: frame.camera.x, y: frame.camera.y }, moved: false };
    event.preventDefault();
    try { (block || canvas).setPointerCapture(event.pointerId); } catch { /* A pointer that cannot be captured still moves while it stays over the canvas. */ }
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!pan || pan.id !== event.pointerId) return;
    const dx = event.clientX - pan.x, dy = event.clientY - pan.y;
    if (!pan.moved && Math.hypot(dx, dy) < 5) return;
    pan.moved = true;
    const frame = frameOf(pan.goalId);
    if (pan.block) {
      const moving = pan.block;
      const block: FrameBlock | undefined = frame.blocks.find((item) => item.id === moving.dataset.frameBlock);
      if (block) {
        block.x = pan.origin.x + dx / frame.camera.z;
        block.y = pan.origin.y + dy / frame.camera.z;
        moving.style.transform = "translate(" + block.x + "px," + block.y + "px)";
      }
    } else {
      frame.camera.x = pan.origin.x + dx;
      frame.camera.y = pan.origin.y + dy;
      setCamera(target, pan.goalId);
    }
    canvas.classList.add("is-panning");
  });
  const finishPan = (event: PointerEvent) => {
    if (!pan || pan.id !== event.pointerId) return;
    const goalId = pan.goalId;
    setIgnoreClick(pan.moved);
    const captured = pan.block || canvas;
    pan = null;
    if (captured.hasPointerCapture?.(event.pointerId)) captured.releasePointerCapture(event.pointerId);
    canvas.classList.remove("is-panning");
    persist(goalId);
    setTimeout(() => { setIgnoreClick(false); }, 0);
  };
  canvas.addEventListener("pointerup", finishPan);
  canvas.addEventListener("pointercancel", finishPan);
}

function bindSurfaceBlockClicks(
  canvas: HTMLElement,
  host: SurfaceHost,
  goalOf: () => string,
  frameOf: (goalId: string) => Frame,
  drawGoalFrames: (goalId: string) => void,
  persist: (goalId: string) => void,
  shouldIgnoreClick: () => boolean,
) {
  canvas.addEventListener("click", (event) => {
    if (shouldIgnoreClick()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const el = elementOf(event);
    if (!el) return;
    const goalId = goalOf();
    if (el.closest("[data-frame-block-close]")) {
      event.preventDefault();
      event.stopPropagation();
      frameOf(goalId).expanded = "";
      drawGoalFrames(goalId);
      persist(goalId);
      return;
    }
    const retry = el.closest("[data-frame-block-retry]");
    if (retry) {
      event.preventDefault();
      const article = retry.closest<HTMLElement>("[data-frame-block]");
      const block = frameOf(goalId).blocks.find((item) => item.id === article?.dataset.frameBlock);
      if (article && block) void fillBody(article, block, host.readBlock, true, host.pluginTitle);
      return;
    }
    if (el.closest('[data-frame-block-body] :is(a, button, summary, input, select, textarea, [role="button"])')) return;
    const article = el.closest<HTMLElement>("[data-frame-block]");
    if (!article || !goalId) return;
    const frame = frameOf(goalId);
    if (frame.expanded === article.dataset.frameBlock) return;
    frame.expanded = article.dataset.frameBlock || "";
    drawGoalFrames(goalId);
    persist(goalId);
  });
}

/** Moving blocks and the camera, opening and closing blocks, on one frame surface (the page's or a pane copy). */
export function bindSurfaceGestures(target: HTMLElement, parts: SurfaceParts) {
  const { host, goalOfSurface, frameOf, setCamera, persist, drawGoalFrames, locateGoal, openPicker, captureAsset, rejectGoal, routeAsset, dragAsset } = parts;
  let ignoreClick = false;
  const canvas = target.querySelector<HTMLElement>("[data-frame-canvas]");
  const world = target.querySelector<HTMLElement>("[data-frame-world]");
  if (!canvas || !world) return;
  const goalOf = () => goalOfSurface(target);
  target.querySelector("[data-frame-goal-locate]")?.addEventListener("click", () => locateGoal(goalOf()));
  target.querySelectorAll<HTMLElement>("[data-frame-add-content]").forEach((button) => button.addEventListener("click", () => { void openPicker(target, button); }));
  canvas.addEventListener("keydown", (event) => {
    const el = elementOf(event);
    if (!["Enter", " "].includes(event.key) || !(el instanceof HTMLElement) || !el.matches("[data-frame-block]")) return;
    event.preventDefault();
    el.click();
    world.querySelector<HTMLElement>('[data-frame-block="' + CSS.escape(el.dataset.frameBlock || "") + '"]')?.focus({ preventScroll: true });
  });
  canvas.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    canvas.classList.add("is-drop");
  });
  canvas.addEventListener("dragleave", (event) => {
    if (!(event.relatedTarget instanceof Node) || !canvas.contains(event.relatedTarget)) canvas.classList.remove("is-drop");
  });
  canvas.addEventListener("drop", (event) => {
    event.preventDefault();
    canvas.classList.remove("is-drop");
    const asset = readTransfer(event) || dragAsset();
    if (!asset) return;
    const goalId = goalOf();
    if (asset.handle) {
      if (!event.isTrusted) return;
      const accept = captureAsset(event.clientX, event.clientY, target, goalId);
      if (accept) void host.frameAssets().then(service => service.drag(asset)).then(fresh => { if (fresh) accept(fresh); }).catch(() => { /* An old source cannot add a block. */ });
      return;
    }
    if (asset.kind === "goal") {
      rejectGoal(canvas);
      return;
    }
    // Only host-rendered artifacts drag without a verified frame handle; every plugin asset must arrive via frameAssets().drag().
    if (asset.kind !== "artifact") return;
    routeAsset(asset, event.clientX, event.clientY, target, goalId);
  });
  bindSurfacePointerPan(target, canvas, goalOf, frameOf, setCamera, persist, (value) => { ignoreClick = value; });
  bindSurfaceBlockClicks(canvas, host, goalOf, frameOf, drawGoalFrames, persist, () => ignoreClick);
  canvas.addEventListener("wheel", (event) => {
    const goalId = goalOf();
    if (!goalId || elementOf(event)?.closest("[data-frame-block-body]")) return;
    event.preventDefault();
    const frame = frameOf(goalId);
    if (event.ctrlKey || event.metaKey) {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      const next = clampZoom(frame.camera.z * Math.exp(-event.deltaY * .008));
      frame.camera.x = x - (x - frame.camera.x) * next / frame.camera.z;
      frame.camera.y = y - (y - frame.camera.y) * next / frame.camera.z;
      frame.camera.z = next;
    } else {
      frame.camera.x -= event.deltaX || (event.shiftKey ? event.deltaY : 0);
      frame.camera.y -= event.shiftKey ? 0 : event.deltaY;
    }
    setCamera(target, goalId);
    persist(goalId);
  }, { passive: false });
  target.addEventListener("click", (event) => {
    const zoom = elementOf(event)?.closest<HTMLElement>("[data-frame-zoom]");
    const goalId = goalOf();
    if (!zoom || !goalId) return;
    const frame = frameOf(goalId);
    frame.camera.z = clampZoom(frame.camera.z * (zoom.dataset.frameZoom === "in" ? 1.15 : .85));
    setCamera(target, goalId);
    persist(goalId);
  });
}

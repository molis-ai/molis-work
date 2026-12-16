import type { LayoutNode } from "./tabs.js";

/**
 * The split dividers' pointer and keyboard handling (specs/visual-ui-experience §drag-split, VUX-23/24).
 *
 * A press is only a candidate: the divider moves once the pointer has gone about 4 CSS px, so a click or the first half of a
 * double click leaves the split as it was. While it moves it follows the pointer frame by frame, held inside the range both
 * sides need (`range`) and settling on the default near it with hysteresis (`snap`). Release keeps the new ratio; Escape,
 * a cancelled or lost pointer, the window losing focus or the divider going away put back the ratio it had at the press, and
 * every path takes the resize cursor and the iframe guard off again. Double click and Enter go back to the default, Home and
 * End to the ends of the range, the arrows step 5 % (1 % with Shift).
 */
export const bindSash = ({
  panes,
  root,
  find,
  sync,
  persist,
  range,
  snap,
  defaultRatio,
}: {
  panes: HTMLElement;
  root: HTMLElement;
  find(id: string): LayoutNode | null | undefined;
  sync(): void;
  persist(): void;
  range: typeof import("../../tab-split-drop.js").splitRatioRange;
  snap: typeof import("../../tab-split-drop.js").snapSplitRatio;
  defaultRatio: number;
}) => {
  let drag: {
    sash: HTMLElement;
    node: LayoutNode;
    abort: AbortController;
    pointer: number;
    start: number;
    x: number;
    y: number;
    moved: boolean;
    snapped: boolean;
  } | null = null;
  const sizeOf = (sash: HTMLElement, node: LayoutNode) => {
    const box = sash.parentElement!.getBoundingClientRect();
    return node.direction === "row" ? box.width : box.height;
  };
  const set = (node: LayoutNode, ratio: number) => {
    node.ratio = ratio;
    sync();
  };
  const finish = (keep: boolean) => {
    const current = drag;
    if (!current) return;
    drag = null;
    current.abort.abort();
    root.classList.remove("is-resizing");
    delete root.dataset.resizing;
    current.sash.classList.remove("is-dragging");
    if (current.sash.isConnected && current.sash.hasPointerCapture(current.pointer)) current.sash.releasePointerCapture(current.pointer);
    if (!current.moved) return;
    if (keep) persist();
    else set(current.node, current.start);
  };
  panes.addEventListener("pointerdown", (event) => {
    const sash = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-sash]");
    if (!sash || event.button !== 0) return;
    const node = find(sash.dataset.tabSash!);
    if (!node) return;
    finish(false);
    // The press must not start a text selection across the panes it sits between.
    event.preventDefault();
    sash.setPointerCapture(event.pointerId);
    // Protect the first movement across an iframe, before it can reach the drag threshold.
    root.classList.add("is-resizing");
    root.dataset.resizing = node.direction;
    const abort = new AbortController(),
      on = <K extends keyof WindowEventMap>(target: EventTarget, type: K, listener: (event: WindowEventMap[K]) => void, capture = false) =>
        target.addEventListener(type, listener as EventListener, { signal: abort.signal, capture });
    drag = {
      sash,
      node,
      abort,
      pointer: event.pointerId,
      start: node.ratio!,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      snapped: false,
    };
    on(sash, "pointermove", (pointer: PointerEvent) => {
      if (!drag || pointer.pointerId !== drag.pointer) return;
      if (!sash.isConnected) {
        finish(false);
        return;
      }
      if (!drag.moved) {
        if (Math.hypot(pointer.clientX - drag.x, pointer.clientY - drag.y) < 4) return;
        drag.moved = true;
        sash.classList.add("is-dragging");
      }
      const box = sash.parentElement!.getBoundingClientRect(),
        size = sizeOf(sash, node),
        bounds = range(node, size);
      if (!bounds) return;
      const at = (node.direction === "row" ? pointer.clientX - box.left : pointer.clientY - box.top) / size;
      const next = snap(Math.min(bounds[1], Math.max(bounds[0], at)), defaultRatio, drag.snapped, size);
      drag.snapped = next.snapped;
      set(node, Math.min(bounds[1], Math.max(bounds[0], next.ratio)));
    });
    on(sash, "pointerup", (pointer: PointerEvent) => {
      if (pointer.pointerId === drag?.pointer) finish(true);
    });
    on(window, "pointerup", (pointer: PointerEvent) => {
      if (pointer.pointerId === drag?.pointer) finish(true);
    });
    on(sash, "pointercancel", () => finish(false));
    on(sash, "lostpointercapture", () => finish(false));
    on(window, "blur", () => finish(false));
    on(
      document,
      "keydown",
      (key: KeyboardEvent) => {
        if (key.key !== "Escape") return;
        key.preventDefault();
        key.stopPropagation();
        finish(false);
      },
      true,
    );
  });
  panes.addEventListener("dblclick", (event) => {
    const sash = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-sash]"),
      node = sash && find(sash.dataset.tabSash!);
    if (!node) return;
    set(node, defaultRatio);
    persist();
  });
  panes.addEventListener("keydown", (event) => {
    const sash = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-sash]"),
      node = sash && find(sash.dataset.tabSash!);
    if (!node) return;
    const bounds = range(node, sizeOf(sash, node)) || [0.15, 0.85],
      step = event.shiftKey ? 0.01 : 0.05;
    const now = Math.min(bounds[1], Math.max(bounds[0], node.ratio || defaultRatio));
    const next = ["ArrowLeft", "ArrowUp"].includes(event.key)
      ? now - step
      : ["ArrowRight", "ArrowDown"].includes(event.key)
        ? now + step
        : event.key === "Home"
          ? bounds[0]
          : event.key === "End"
            ? bounds[1]
            : event.key === "Enter"
              ? defaultRatio
              : null;
    if (next === null) return;
    event.preventDefault();
    set(node, Math.min(bounds[1], Math.max(bounds[0], next)));
    persist();
  });
  // A wider or narrower stage moves the range: the panes are laid out again, and the narrow layout taken or left.
  new ResizeObserver(() => sync()).observe(panes);
  return { cancel: () => finish(false) };
};

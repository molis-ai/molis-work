import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { TAB_REORDER_MS, tabIdsAfterMove } from "../../tab-split-drop.js";
import { focusedPaneBoxAfterDrop, splitDropEdge, TAB_SASH_INSET } from "../../tab-split-drop.js";
import type { CarryDetail } from "../contextual/carry-source.js";
import type { DirectoryDrop, DragTab, DropTarget, LayoutNode, Workspace, WorkspaceState } from "./ports.js";
import { beforeTabChange } from "./tab-draft-save.js";

const MOVING_SELECTOR = ".tab-item, .tab-group, [data-tab-reorder-slot], .tab-add-button";
const SLOT_ANIMATION_ID = "tab-slot";

/**
 * The landing slot while a tab, or a plugin's whole group, is dragged along the strip (specs/plugin-tab-groups; 91B-1 标签拖拽):
 * the slot stands where the drop would land at its full width at once, the dragged tab's own place is gone, and the tabs and
 * groups around them slide from where they were seen to where they now are (First, Last, Invert, Play), by transform only.
 */
export const createDragSlot = ({ ms, ease }: { ms: number; ease: string }) => {
  const still = () =>
    isCraftStill();
  const move = (strips: readonly HTMLElement[], change: () => void) => {
    const all = () => strips.flatMap((strip) => [...strip.querySelectorAll<HTMLElement>(MOVING_SELECTOR)]);
    if (still()) {
      change();
      return;
    }
    const seen = new Map(all().map((node) => [node, node.getBoundingClientRect().left]));
    change();
    const now = all();
    for (const node of now)
      for (const motion of node.getAnimations()) if (motion.id === SLOT_ANIMATION_ID) motion.cancel();
    // Every read, then every write: one layout for the lot. A tab inside a group moves with it, so only its own part is its.
    const shift = new Map(
      now.flatMap((node) =>
        seen.has(node) ? [[node, seen.get(node)! - node.getBoundingClientRect().left] as const] : [],
      ),
    );
    for (const node of now) {
      const from = shift.get(node);
      if (from === undefined) {
        if (node.matches("[data-tab-reorder-slot]"))
          node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: ease, id: SLOT_ANIMATION_ID });
        continue;
      }
      const group = node.parentElement?.closest<HTMLElement>(".tab-group");
      const own = from - ((group && shift.get(group)) || 0);
      if (Math.abs(own) >= 0.5)
        node.animate([{ transform: `translateX(${own}px)` }, { transform: "none" }], {
          duration: ms,
          easing: ease,
          id: SLOT_ANIMATION_ID,
        });
    }
  };
  return {
    move,
    clear() {
      document.querySelectorAll<HTMLElement>("[data-tab-reorder-slot]").forEach((node) => node.remove());
    },
  };
};

/** A tab crossing the strip uses the same order calculation as a move. The slot is only temporary. */
export function createReorderPreview(
  workspace: Pick<Workspace, "titlebarStrip" | "panesEl" | "state" | "ops" | "strip" | "panes">,
  dragTab: DragTab,
) {
  const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-quint").trim() || "ease-out";
  const dragSlot = createDragSlot({ ms: TAB_REORDER_MS, ease });
  let reorderKey = "";
  const stripFor = (paneId: string) => {
    if (
      workspace.titlebarStrip &&
      !workspace.titlebarStrip.hidden &&
      workspace.titlebarStrip.dataset.chromePane === paneId
    )
      return workspace.titlebarStrip;
    return workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + paneId + '"] [data-tab-strip]');
  };
  const clear = () => {
    if (!reorderKey) return;
    reorderKey = "";
    dragSlot.clear();
    dragTab.node.classList.remove("is-tab-drag-source");
    document.body.style.removeProperty("--tab-reorder-width");
    for (const id of new Set([dragTab.paneId, dragTab.hoverPaneId])) {
      const scroll = id && stripFor(id)?.querySelector<HTMLElement>("[data-tab-scroll]");
      if (scroll) workspace.strip.shareTabStrip(scroll);
    }
  };
  const paint = (target: DropTarget, copy: boolean) => {
    const key = [target.paneId, target.beforeId, target.groupId, copy].join("|");
    if (key === reorderKey) return;
    const preview = tabIdsAfterMove(
      workspace.state,
      workspace.ops,
      dragTab.paneId,
      dragTab.tabId,
      target.paneId,
      target.beforeId,
      copy,
      target.groupId,
    );
    const destStrip = stripFor(preview.paneId);
    const sourceEl = dragTab.node;
    if (!destStrip) {
      clear();
      return;
    }
    const previous = document.querySelector<HTMLElement>("[data-tab-reorder-slot]");
    const slot = document.createElement("span");
    slot.dataset.tabReorderSlot = "";
    slot.setAttribute("aria-hidden", "true");
    if (dragTab.members) {
      slot.classList.add("is-group");
      slot.style.width = dragTab.width + "px";
    }
    const ids = preview.ids,
      at = ids.indexOf(preview.movingId);
    // A plugin tab copied where its plugin already has one only shows that plugin there: nothing lands on the strip.
    if (at < 0) {
      clear();
      return;
    }
    document.body.style.setProperty("--tab-reorder-width", dragTab.width + "px");
    let next = at + 1;
    while (dragTab.members && dragTab.members.includes(ids[next])) next += 1;
    const moving = workspace.state.panes.flatMap((pane) => pane.tabs).find((tab) => tab.id === dragTab.tabId)!;
    const manual =
      preview.groupId &&
      destStrip.querySelector<HTMLElement>('[data-tab-group="' + CSS.escape(preview.groupId) + '"] .tab-group-pages');
    const loose = !manual && !dragTab.members && workspace.ops.isLoose(moving);
    const before =
      loose &&
      ids[at - 1] &&
      destStrip.querySelector<HTMLElement>(
        '[data-plugin-group="' +
          moving.plugin +
          '"] .tab-item[data-tab-id="' +
          ids[at - 1] +
          '"]:not(.is-tab-drag-source)',
      );
    let after =
      !before &&
      ids[next] &&
      destStrip.querySelector<HTMLElement>('.tab-item[data-tab-id="' + ids[next] + '"]:not(.is-tab-drag-source)');
    if (after && !loose && after.closest<HTMLElement>("[data-plugin-group]"))
      after = after.closest<HTMLElement>("[data-plugin-group]");
    const pad = destStrip.querySelector<HTMLElement>("[data-tab-scroll-pad]");
    reorderKey = key;
    const sourceStrip = sourceEl.closest<HTMLElement>("[data-tab-strip], [data-titlebar-tabs]");
    dragSlot.move([...new Set([destStrip, ...(sourceStrip ? [sourceStrip] : [])])], () => {
      sourceEl.classList.toggle("is-tab-drag-source", !copy);
      previous?.remove();
      if (manual) {
        const following = ids[next] && manual.querySelector<HTMLElement>('.tab-item[data-tab-id="' + ids[next] + '"]');
        if (following) following.before(slot);
        else manual.append(slot);
      } else if (before) before.after(slot);
      else if (after) after.before(slot);
      else if (pad) pad.before(slot);
      else (destStrip.querySelector<HTMLElement>("[data-tab-scroll]") || destStrip).append(slot);
      workspace.strip.shareTabStrip(destStrip.querySelector<HTMLElement>("[data-tab-scroll]")!);
    });
  };
  const targetAt = (event: PointerEvent, hit: Element, paneId: string): DropTarget => {
    let tab = hit.closest<HTMLElement>("[data-tab-id]");
    if (tab && tab.dataset.tabId === dragTab.tabId) tab = null;
    let beforeId = tab?.dataset.tabId;
    if (tab && event.clientX > tab.getBoundingClientRect().left + tab.getBoundingClientRect().width / 2) {
      const pane = workspace.panes.paneById(paneId);
      beforeId = pane?.tabs[pane.tabs.findIndex((item) => item.id === beforeId) + 1]?.id;
    }
    if (dragTab.hoverPaneId !== paneId || tab) {
      dragTab.hoverPaneId = paneId;
      dragTab.hoverBeforeId = beforeId;
    } else beforeId = dragTab.hoverBeforeId;
    if (dragTab.members && tab) {
      // A whole group lands before or after another group, by which half of that group the pointer is over.
      const wrap = tab.closest<HTMLElement>(".tab-group"),
        box = (wrap || tab).getBoundingClientRect(),
        pane = workspace.panes.paneById(paneId);
      const ids = wrap
        ? [...wrap.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].map((node) => node.dataset.tabId)
        : [tab.dataset.tabId];
      beforeId =
        event.clientX < box.left + box.width / 2
          ? ids[0]
          : pane?.tabs[pane.tabs.findIndex((item) => item.id === ids.at(-1)) + 1]?.id;
      dragTab.hoverBeforeId = beforeId;
    }
    const groupWrap = !dragTab.members && hit.closest<HTMLElement>("[data-tab-group]");
    const groupId = groupWrap && !groupWrap.hasAttribute("data-pinned-group") ? groupWrap.dataset.tabGroup : null;
    if (groupId && !tab) {
      const pane = workspace.panes.paneById(paneId);
      const members = pane?.tabs.filter((item) => item.groupId === groupId) || [];
      const last = members.at(-1);
      const lastIndex = pane?.tabs.findIndex((item) => item.id === last?.id);
      beforeId = lastIndex! >= 0 ? pane!.tabs[lastIndex! + 1]?.id : beforeId;
    }
    return { paneId, strip: true, beforeId, groupId: groupId || undefined };
  };
  return { paint, clear, targetAt };
}

interface SashOptions {
  panes: HTMLElement;
  root: HTMLElement;
  find(id: string): LayoutNode | null | undefined;
  sync(): void;
  persist(): void;
  range: typeof import("../../tab-split-drop.js").splitRatioRange;
  snap: typeof import("../../tab-split-drop.js").snapSplitRatio;
  defaultRatio: number;
}

const sashSizeOf = (sash: HTMLElement, node: LayoutNode) => {
  const box = sash.parentElement!.getBoundingClientRect();
  return node.direction === "row" ? box.width : box.height;
};

/**
 * The split dividers' pointer and keyboard handling (specs/visual-ui-experience §drag-split, VUX-23/24).
 */
export const bindSash = ({ panes, root, find, sync, persist, range, snap, defaultRatio }: SashOptions) => {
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
    if (current.sash.isConnected && current.sash.hasPointerCapture(current.pointer))
      current.sash.releasePointerCapture(current.pointer);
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
    event.preventDefault();
    sash.setPointerCapture(event.pointerId);
    root.classList.add("is-resizing");
    root.dataset.resizing = node.direction;
    const abort = new AbortController(),
      on = <K extends keyof WindowEventMap>(
        target: EventTarget,
        type: K,
        listener: (event: WindowEventMap[K]) => void,
        capture = false,
      ) => target.addEventListener(type, listener as EventListener, { signal: abort.signal, capture });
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
      if (!sash.isConnected) return finish(false);
      if (!drag.moved) {
        if (Math.hypot(pointer.clientX - drag.x, pointer.clientY - drag.y) < 4) return;
        drag.moved = true;
        sash.classList.add("is-dragging");
      }
      const box = sash.parentElement!.getBoundingClientRect(),
        size = sashSizeOf(sash, node),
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
    const bounds = range(node, sashSizeOf(sash, node)) || [0.15, 0.85],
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
  new ResizeObserver(() => sync()).observe(panes);
  return { cancel: () => finish(false) };
};

const dropHint = (edge?: string | null) => {
  switch (edge) {
    case "left":
      return globalThis.t.text("workbench.tab-workspace-strip.split-left");
    case "right":
      return globalThis.t.text("workbench.tab-workspace-strip.split-right");
    case "top":
      return globalThis.t.text("workbench.tab-workspace-strip.split-up");
    case "bottom":
      return globalThis.t.text("workbench.tab-workspace-strip.split-down");
    default:
      return globalThis.t.text("workbench.tab-workspace-strip.open-here");
  }
};

type DragSource = { node: HTMLElement; title: string } & (
  | { tab: DragTab; entry?: never }
  | { entry: DirectoryDrop; tab?: never }
);
type DragWorkspace = Pick<
  Workspace,
  | "showToast"
  | "titlebarStrip"
  | "panesEl"
  | "root"
  | "panes"
  | "ops"
  | "state"
  | "strip"
  | "column"
  | "plugins"
  | "setMobileView"
  | "placeOf"
  | "removedPlugin"
>;

function prepareDragSession(workspace: DragWorkspace, source: DragSource) {
  const { panesEl, titlebarStrip, root, panes, ops } = workspace;
  const { tab, node, title } = source;
  const reorder = tab && createReorderPreview(workspace, tab);
  const preview = document.createElement("div");
  preview.className = "tab-drop-preview";
  preview.hidden = true;
  preview.setAttribute("aria-hidden", "true");
  const badge = document.createElement("span");
  badge.className = "tab-drop-hint";
  preview.append(badge);
  const ghost = document.createElement("div");
  ghost.className = "tab-drag-ghost";
  ghost.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.textContent = title;
  ghost.append(label);
  if (tab?.members && tab.members.length > 1) {
    const count = document.createElement("small");
    count.textContent = String(tab.members.length);
    ghost.append(count);
  }
  document.body.append(preview, ghost);
  root.classList.add("is-tab-dragging");
  document.body.classList.add("is-tab-dragging");
  const bar = document.querySelector<HTMLElement>("[data-work-bar]");
  const ghostWidth = ghost.offsetWidth,
    ghostHeight = ghost.offsetHeight;
  let badgeX = 0,
    badgeY = 0,
    lastZone = "",
    valid = false;

  const id = source.entry ? source.entry.itemId : node.dataset.itemId;
  const item = id && { plugin: source.entry?.plugin ?? node.dataset.plugin!, id, title };
  const say = (detail: CarryDetail) => document.dispatchEvent(new CustomEvent("molis:context-carry", { detail }));
  let carried = false;
  /** Past the panes and the lists a tab or a row is the object itself, carried like anything else in hand (119-4). */
  const carry = ({ clientX: x, clientY: y }: PointerEvent, release: boolean, foot: number) => {
    const own = "[data-tab-pane], [data-tab-strip], [data-titlebar-tabs], [data-directory-list]";
    const out = !!item && (y >= foot || !document.elementFromPoint(x, y)?.closest(own));
    if (out && !carried) say({ phase: "start", x, y, item });
    else if (carried && !out) say({ phase: "cancel" });
    if (out) say({ phase: release ? "drop" : "move", x, y });
    carried = out && !release;
  };

  const targetAt = (event: PointerEvent, copy: boolean, foot: number): DropTarget | null => {
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (!hit || !node.isConnected || workspace.state.exclusive || event.clientY >= foot) return null;
    const strip = hit.closest<HTMLElement>("[data-tab-strip], [data-titlebar-tabs]");
    const section = hit.closest<HTMLElement>("[data-tab-pane]");
    const paneId =
      section && panesEl.contains(section)
        ? section.dataset.tabPane
        : strip === titlebarStrip
          ? strip?.dataset.chromePane
          : null;
    if (!paneId || !panes.paneById(paneId)) return null;
    if (strip && reorder) return reorder.targetAt(event, hit, paneId);
    const body = hit.closest<HTMLElement>("[data-tab-pane-body]");
    if (!body && !strip) return null;
    const rect = body?.getBoundingClientRect();
    // The translucent bottom bar covers part of the sheet. Its pixels do not count toward a hit.
    const edge =
      rect && !panes.narrow()
        ? splitDropEdge(
            (event.clientX - rect.left) / rect.width,
            (event.clientY - rect.top) / (Math.min(rect.bottom, foot) - rect.top),
          )
        : null;
    if (!edge && tab?.paneId === paneId && !copy) return null;
    return { paneId, edge };
  };
  const show = (target: DropTarget, copy: boolean, release: boolean, foot: number) => {
    const stage = panesEl.getBoundingClientRect();
    const top =
      target.edge && !root.hasAttribute("data-split")
        ? (titlebarStrip?.closest("header")?.getBoundingClientRect().top ?? 0)
        : stage.top;
    const height = stage.bottom - top;
    const focusedOnly = !target.edge && panesEl.hasAttribute("data-focused-only");
    const key = [target.paneId, target.edge, copy, stage.left, top, stage.width, height, foot, focusedOnly].join("|");
    if (!release && key === lastZone) return valid;
    lastZone = key;
    const box = focusedOnly
      ? { x: 0, y: 0, w: 100, h: 100 }
      : focusedPaneBoxAfterDrop(workspace.state, ops, target, copy, tab?.paneId, tab?.tabId, {
          width: stage.width,
          height,
        });
    if (!box) return false;
    const left = stage.left + (stage.width * box.x) / 100,
      right = left + (stage.width * box.w) / 100,
      y = top + (height * box.y) / 100,
      bottom = y + (height * box.h) / 100,
      inset = 6;
    const x0 = left + inset + (box.x > 0 ? TAB_SASH_INSET : 0),
      x1 = right - inset - (box.x + box.w < 100 ? TAB_SASH_INSET : 0),
      y0 = Math.max(y + (box.y > 0 ? TAB_SASH_INSET : 0), root.getBoundingClientRect().top) + inset,
      y1 = Math.min(bottom - (box.y + box.h < 100 ? TAB_SASH_INSET : 0), foot) - inset;
    if (x1 <= x0 || y1 <= y0) return false;
    if (!release) {
      Object.assign(preview.style, { left: x0 + "px", top: y0 + "px", width: x1 - x0 + "px", height: y1 - y0 + "px" });
      preview.dataset.splitDropPreview = target.edge || "center";
      badge.textContent = dropHint(target.edge);
      badgeX = (x0 + x1) / 2;
      badgeY = (y0 + y1) / 2;
    }
    return true;
  };
  const follow = (event: PointerEvent, copy: boolean) => {
    const x = Math.max(6, Math.min(event.clientX + 12, innerWidth - ghostWidth - 6));
    let y = event.clientY + 14;
    if (y + ghostHeight > innerHeight - 6) y = event.clientY - ghostHeight - 14;
    if (
      !preview.hidden &&
      x < badgeX + 80 &&
      x + ghostWidth > badgeX - 80 &&
      y < badgeY + 24 &&
      y + ghostHeight > badgeY - 24
    )
      y = event.clientY < badgeY ? badgeY - 24 - ghostHeight : badgeY + 24;
    ghost.style.transform = "translate3d(" + x + "px," + y + "px,0)";
    ghost.toggleAttribute("data-copy", copy);
  };
  return {
    update(event: PointerEvent, release = false, altKey = event.altKey) {
      const copy = Boolean(tab && altKey && node.dataset.tabKind !== "system");
      const barRect = bar?.getBoundingClientRect();
      const foot = barRect?.height ? barRect.top : innerHeight;
      const target = targetAt(event, copy, foot);
      if (!target?.strip) reorder?.clear();
      else if (!release) reorder?.paint(target, copy);
      if (!target || target.strip) {
        preview.hidden = true;
        lastZone = "";
      } else {
        valid = show(target, copy, release, foot);
        preview.hidden = !valid;
      }
      if (!release) follow(event, copy);
      carry(event, release, foot);
      return target && (target.strip || valid) ? { target, copy } : null;
    },
    clear() {
      if (carried) say({ phase: "cancel" });
      reorder?.clear();
      preview.remove();
      ghost.remove();
      root.classList.remove("is-tab-dragging");
      document.body.classList.remove("is-tab-dragging");
    },
  };
}

function beginDragPointerSession(
  workspace: DragWorkspace,
  down: PointerEvent,
  source: DragSource,
  commit: (source: DragSource, target: DropTarget, copy: boolean) => void,
) {
  const { root } = workspace;
  if (
    !down.isPrimary ||
    down.button !== 0 ||
    down.pointerType === "touch" ||
    down.defaultPrevented ||
    workspace.state.exclusive
  )
    return;
  const pressed = down.target as Element;
  const floating = source.entry && source.node.closest<HTMLElement>('[data-directory="over"] > .workbench-directory');
  const stage = floating && root.closest<HTMLElement>("[data-plugin-stage]");
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let drag: ReturnType<typeof prepareDragSession> | undefined,
    last = down,
    watch: MutationObserver | undefined;
  const cancel = () => {
    controller.abort();
    watch?.disconnect();
    root.classList.remove("is-tab-pointer-down");
    if (pressed.hasPointerCapture(down.pointerId)) pressed.releasePointerCapture(down.pointerId);
    drag?.clear();
    if (drag && stage && floating?.closest('[data-directory="over"]')) stage.inert = true;
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    if (!source.node.isConnected || !(event.buttons & 1)) return cancel();
    if (!drag) {
      if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) <= 4) return;
      if (floating && event.clientX <= floating.getBoundingClientRect().right) return;
      if (stage) stage.inert = false;
      drag = prepareDragSession(workspace, source);
      const guard = new AbortController();
      window.addEventListener("pointerdown", () => guard.abort(), { capture: true, signal: guard.signal });
      window.addEventListener(
        "click",
        (click) => {
          if (!click.detail) return;
          click.preventDefault();
          click.stopImmediatePropagation();
          guard.abort();
        },
        { capture: true, signal: guard.signal },
      );
      watch = new MutationObserver(() => {
        if (!source.node.isConnected) cancel();
      });
      watch.observe(source.node.closest("[data-directory-list], [data-tab-strip], [data-titlebar-tabs]") || root, {
        childList: true,
        subtree: true,
      });
    }
    event.preventDefault();
    last = event;
    drag.update(event);
  };
  root.classList.add("is-tab-pointer-down");
  try {
    pressed.setPointerCapture(down.pointerId);
  } catch {
    root.classList.remove("is-tab-pointer-down");
    return;
  }
  window.addEventListener("pointermove", move, options);
  window.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerId !== down.pointerId) return;
      const drop = drag?.update(event, true);
      cancel();
      if (drop) commit(source, drop.target, drop.copy);
    },
    options,
  );
  const switchCopy = (event: KeyboardEvent) => {
    if (event.key === "Alt" && !event.repeat && source.tab) drag?.update(last, false, event.altKey);
  };
  window.addEventListener("keyup", switchCopy, options);
  window.addEventListener(
    "keydown",
    (event) => {
      switchCopy(event);
      if (event.key !== "Escape" || !drag) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    },
    options,
  );
  for (const type of ["pointercancel", "lostpointercapture"] as const)
    window.addEventListener(
      type,
      (event) => {
        if (event.pointerId === down.pointerId) cancel();
      },
      options,
    );
  window.addEventListener("blur", cancel, { signal: controller.signal });
  window.addEventListener("pagehide", cancel, options);
}

/** A drag is private to this window. Look through the captured pointer to the pane actually underneath.
 * Neither the preview nor a plugin frame can receive the pointer or replace the tab being dragged. */
export function createDrag(workspace: DragWorkspace) {
  const { titlebarStrip, panes, ops } = workspace;
  const allowed = (plugin: string) => {
    const place = workspace.placeOf(plugin);
    return plugin === "home" || Boolean(place && !place.side && !workspace.removedPlugin(plugin));
  };
  const commit = async ({ tab, entry }: DragSource, target: DropTarget, copy: boolean) => {
    const { state } = workspace;
    const { paneId, edge, beforeId, groupId } = target;
    if (entry) {
      if (!allowed(entry.plugin)) return;
      state.focusedPaneId = paneId;
      if (edge) ops.splitPane(state, paneId, edge, "empty");
      const { plugin, itemId, title, view } = entry;
      if (itemId) ops.openItem(state, plugin, itemId, workspace.plugins.titleForItem(plugin, itemId, title));
      else ops.openPlugin(state, plugin);
      if (view) ops.writeView(state, state.focusedPaneId, view);
    } else if (edge) ops.splitPane(state, paneId, edge, copy ? "copy" : "move", tab.paneId, tab.tabId);
    else {
      const move = (layout: WorkspaceState) => ops.moveTab(layout, tab.paneId, tab.tabId, paneId, beforeId, copy, groupId);
      const ready = !copy && tab.paneId !== paneId && beforeTabChange(workspace, move);
      if (ready && !(await ready)) return;
      move(state);
    }
    workspace.column = "main";
    if (entry) workspace.setMobileView("document");
    panes.apply(entry ? ops.focused(state) : undefined);
    panes.persist();
  };
  const begin = (down: PointerEvent, source: DragSource) => beginDragPointerSession(workspace, down, source, commit);
  return {
    beginTab(event: PointerEvent) {
      const hit = event.target as Element;
      const tab = hit.closest<HTMLElement>(".tab-item[data-tab-id]");
      if (!tab || hit.closest("[data-tab-close]")) return;
      const group = tab.dataset.tabKind === "plugin" ? tab.closest<HTMLElement>("[data-plugin-group]") : null;
      const node = group || tab;
      const paneId = tab.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || titlebarStrip?.dataset.chromePane;
      if (!paneId) return;
      const members =
        group && [...group.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].map((item) => item.dataset.tabId!);
      const pane = panes.paneById(paneId);
      if (!pane) return;
      const last = pane.tabs.findIndex((item) => item.id === (members?.at(-1) || tab.dataset.tabId));
      begin(event, {
        node,
        title: tab.title,
        tab: {
          node,
          paneId,
          tabId: tab.dataset.tabId!,
          width: Math.round(node.getBoundingClientRect().width),
          members,
          hoverPaneId: paneId,
          hoverBeforeId: pane.tabs[last + 1]?.id,
        },
      });
    },
    beginDirectory(event: PointerEvent, node: HTMLElement, entry: DirectoryDrop) {
      if (!panes.narrow() && allowed(entry.plugin)) begin(event, { node, title: entry.title, entry });
    },
  };
}

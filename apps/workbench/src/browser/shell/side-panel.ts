import { renderSideBlock } from "@molis-ai/molis-work-design-system/workspace-frame";
import { renderButton, renderEmpty } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, motionCurve, motionDuration, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { sideToolKeys } from "./home-tool-keys.js";
import type { ClosedTab, SideHost, SideRequest, Tab } from "./ports.js";
import type { RestoreSide, SideShown } from "../side-tools/reviews.js";
import { mountDiscussion } from "../side-tools/discussion/entry.js";
import {
  bindSideContext,
  createSideViews,
  SIDE_GAP,
  sideMax,
  sideMin,
  sideWidth,
} from "./pane-messages.js";
import { markSideBusy } from "./side-busy.js";
import { bindSideMessages } from "./side-messages.js";
import { openChoices, type OpenChoices } from "../notifications/later.js";
import { createBarTools } from "./bar-menus.js";
import { requestTransfer } from "./spatial-transfer.js";

/** A block coming into the column rises in from the right, as in the prototype. */
const RISE: Keyframe[] = [
  { opacity: 0, transform: "translateX(18px)" },
  { opacity: 1, transform: "none" },
];
const GIVE_WAY = "mw-give-way";

interface SideCtx {
  host: SideHost;
  panel: HTMLElement;
  tools: HTMLElement;
  workbench: boolean;
  needsArea: boolean;
  /** The block AI came to work in, while it stays in front: the column is half the window for it. */
  roomy?: string;
  /** The width it has now. */
  width?: number;
  div: HTMLElement;
  phone: MediaQueryList;
  views: ReturnType<typeof createSideViews>;
  switcher?: OpenChoices;
  active?: string;
  from: HTMLElement | null;
  back: HTMLElement | null;
  ctx: ReturnType<typeof bindSideContext>;
  save: () => void;
}

const sideState = (c: SideCtx) => c.host.getState().side;
const sideBlockOf = (c: SideCtx, key: string) => sideState(c).blocks.find((block) => block.itemId === key);
const sideFrameOf = (c: SideCtx, key: string) =>
  c.views.block(key)?.querySelector<HTMLIFrameElement>("iframe[data-side-frame]");
const sideShows = (c: SideCtx, key: string) => c.active === key;
const sideOffered = (c: SideCtx, key: string) => {
  const tool = c.views.tool(key);
  return Boolean(tool ? !tool.hidden || tool.hasAttribute("data-side-on-request") : c.views.block(key)?.hasAttribute("data-side-contextual"));
};
const sideOfferedViews = (c: SideCtx) => [
  ...c.views.all().map((tool) => ({
    key: tool.dataset.sideTool!,
    plugin: (tool.dataset.sidePlugin || "").split("/")[0],
    title: tool.getAttribute("aria-label") || tool.dataset.sideTool!,
  })),
  ...Array.from(c.panel.querySelectorAll<HTMLElement>("[data-side-contextual]"), block => ({
    key: block.dataset.sideBlock!, plugin: "", title: block.dataset.sideContextual!,
  })),
];

/** The view in front, where it asks for half the window and keeps a width of its own. */
const ownWidth = (c: SideCtx) => {
  const key = c.host.ops.sideFront(c.host.getState())?.itemId;
  return key && c.views.tool(key)?.hasAttribute("data-side-half") ? key : undefined;
};
const draggedNow = (c: SideCtx, own = ownWidth(c)) => own ? sideState(c).widths?.[own] ?? null : sideState(c).width;
const widthNow = (c: SideCtx, dragged = draggedNow(c)) => sideWidth(innerWidth, dragged, c.workbench, c.needsArea, c.roomy !== undefined || ownWidth(c) !== undefined);

function paintSideWidth(c: SideCtx, keepGiveWay = false) {
  if (!keepGiveWay) for (const node of [stageOf(), c.panel]) cancelGiveWay(node);
  const width = (c.width = widthNow(c));
  document.body.style.setProperty("--side-panel-width", width + "px");
  c.div.setAttribute("aria-valuenow", String(width));
  c.div.setAttribute("aria-valuemin", String(sideMin(c.workbench, c.needsArea)));
  c.div.setAttribute("aria-valuemax", String(sideMax(innerWidth)));
  return width;
}

function focusSideBlock(c: SideCtx, key: string, into = false) {
  const frame = into ? sideFrameOf(c, key) : null;
  if (frame) {
    // A page may come long after it was asked for. By then the person may have opened another block or gone to write elsewhere:
    // Only hand focus to the view that was actually requested.
    const front = () => c.host.ops.sideFront(c.host.getState())?.itemId;
    const asked = { front: front(), focus: document.activeElement };
    whenLoaded(frame, () => {
      const now = document.activeElement;
      if (!sideShows(c, key) || front() !== asked.front || (now !== asked.focus && now !== document.body)) return;
      frame.focus();
      frame.contentWindow?.focus();
    });
  } else {
    // A nested editor can reclaim focus just after it is hidden. Use the same return path as a close.
    c.back = c.views.block(key)?.querySelector<HTMLElement>("[data-side-switch]") ?? null;
    c.back?.focus({ preventScroll: true });
  }
}

function giveSideFocusBack(c: SideCtx, key: string) {
  const back = [c.from, c.views.tool(key), c.tools.querySelector<HTMLElement>("[data-side-more]")].find(
    (node) => node?.isConnected && node.checkVisibility(),
  );
  c.back = back ?? null;
  if (back) back.focus({ preventScroll: true });
  else (document.activeElement as HTMLElement | null)?.blur();
}

const stageOf = () => document.querySelector<HTMLElement>("[data-plugin-stage]");

function cancelGiveWay(node: HTMLElement | null) {
  if (!node || typeof node.getAnimations !== "function") return;
  for (const motion of node.getAnimations()) if (motion.id === GIVE_WAY) motion.cancel();
}

/** The work beside the column makes room for it, and an open column takes its new width, at one pace. */
function giveWay(node: HTMLElement, side: "marginRight" | "width", from: string) {
  cancelGiveWay(node);
  const to = getComputedStyle(node)[side];
  if (from === to || isCraftStill()) return;
  node.animate([{ [side]: from }, { [side]: to }], {
    duration: motionDuration(),
    easing: motionCurve(),
    id: GIVE_WAY,
  });
}

function whenLoaded(frame: HTMLIFrameElement, run: () => void) {
  if ("loaded" in frame.dataset) return run();
  const ready = () => {
    if (!("loaded" in frame.dataset)) return;
    frame.removeEventListener("load", ready);
    run();
  };
  frame.addEventListener("load", ready);
}

function createSideDivider(panel: HTMLElement) {
  const divider = document.createElement("div");
  divider.className = "side-panel-divider";
  divider.tabIndex = 0;
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-orientation", "vertical");
  divider.setAttribute("aria-label", globalThis.t.text("workbench.side-panel.resize-side-panel"));
  divider.setAttribute("aria-controls", panel.id);
  panel.after(divider);
  return divider;
}

function makeSideBlock(c: SideCtx, tab: Tab) {
  const text = globalThis.t.text;
  const pane = tab.kind === "pane";
  const back = renderButton({
    label: text("workbench.side-panel.move-main-area"),
    variant: "ghost",
    size: "sm",
    icon: "back",
    iconOnly: true,
    attrs: { "data-side-to-main": "" },
  });
  const absent = renderEmpty({
    title: text("workbench.side-panel.plugin-was-removed-project", { plugin: tab.title }),
    body: text("workbench.side-panel.its-tabs-content-still-here-add-back-project"),
  });
  c.panel.insertAdjacentHTML(
    "beforeend",
    renderSideBlock({
      id: tab.itemId!,
      title: tab.title,
      switchIcon: "panel",
      closeLabel: text("common.control.close"),
      fill: true,
      flush: pane,
      tools: pane && c.host.toMain ? back : "",
      body: pane ? "" : absent,
      attrs: { "data-side-made": "" },
      bodyAttrs: {
        "data-side-body": tab.itemId!,
        ...(pane
          ? {
              "data-side-pane-tab": tab.id,
              ...(tab.item ? { "data-side-item": tab.item } : {}),
              "data-surface-host": "",
            }
          : {}),
      },
    }),
  );
  return c.panel.lastElementChild as HTMLElement;
}

function dropMadeBlocks(c: SideCtx) {
  for (const node of c.panel.querySelectorAll<HTMLElement>("[data-side-made]")) {
    const key = node.dataset.sideBlock!,
      tab = sideBlockOf(c, key);
    if (
      tab &&
      (tab.kind === "pane"
        ? tab.id === node.querySelector<HTMLElement>("[data-side-pane-tab]")?.dataset.sidePaneTab
        : !c.views.tool(key))
    )
      continue;
    const surface = node.querySelector<HTMLElement>("[data-side-pane-tab] > [data-work-surface]");
    if (surface) c.host.disposeObject?.(surface);
    node.remove();
  }
}

function loadSideFrame(c: SideCtx, key: string) {
  const frame = sideFrameOf(c, key);
  if (!frame || frame.getAttribute("src")) return;
  frame.onload = () => {
    // Moving a fresh side block into place can also load its initial blank document.
    // Keep the first requested item for the page that can actually receive it.
    if (frame.contentDocument?.URL === "about:blank") return;
    frame.dataset.loaded = "";
  };
  frame.onerror = () => {
    frame.removeAttribute("src");
    delete frame.dataset.loaded;
  };
  frame.src = frame.dataset.src!;
}

function saySideShown(key: string, open: boolean, options: Omit<SideShown<unknown>["detail"], "tab" | "open"> = {}) {
  document.dispatchEvent(new CustomEvent("molis:side-shown", { detail: { tab: key, target: null, open, ...options } }));
}

function drawSidePanel(c: SideCtx, asked?: { key: string; target?: unknown; restore?: RestoreSide; pressed?: boolean }, change?: "show" | "dismiss" | "keep-main") {
  const moved = change === "show" || change === "dismiss";
  const { panel, views, phone, host } = c;
  const side = sideState(c);
  // A restored column must not cover the editor or settings. An explicit open stays visible
  // through redraws. Keep the desktop blocks and any moved tab intact.
  const state = host.getState();
  const restoring = change === "keep-main" || (!change && !c.active);
  const cover = Boolean(state.exclusive);
  const keepMain = phone.matches && (cover
    ? restoring || change === "dismiss"
    : restoring && host.ops.sideFront(state)?.kind === "side");
  const front = side.open && !keepMain ? availableBlocks(c)[0] : undefined;
  const before = c.active;
  if (before !== front?.itemId) c.switcher?.close();
  if (c.roomy !== front?.itemId) c.roomy = undefined;
  const stage = stageOf(), wasOpen = document.body.dataset.sideOpen === "true";
  const moves = moved && !phone.matches && (wasOpen !== Boolean(front) || c.width !== widthNow(c));
  const stood = moves && wasOpen && front ? getComputedStyle(panel).width : "";
  const from = stage && moves ? getComputedStyle(stage).marginRight : "";
  panel.hidden = !front;
  document.body.dataset.sideOpen = String(Boolean(front));
  paintSideWidth(c, moved);
  if (stage && from) giveWay(stage, "marginRight", from);
  if (stood) giveWay(panel, "width", stood);
  const removed = host.removed ?? (() => false),
    gone = host.gone ?? (() => false);
  const place = () => {
    dropMadeBlocks(c);
    // Don't reorder frames. Moving an iframe through insertBefore can reload its document.
    if (front) {
      const tab = front;
      const node = views.block(tab.itemId!) ?? makeSideBlock(c, tab);
      const mark =
          tab.kind === "pane" && gone(tab)
            ? "record-gone"
            : (tab.kind === "pane" ? removed(tab.plugin!) : !views.tool(tab.itemId!) && !node.hasAttribute("data-side-contextual"))
              ? "removed"
              : "";
      const title = node.querySelector<HTMLElement>("[data-side-switch]")!;
      node.querySelector<HTMLElement>("[data-side-label]")!.textContent = title.title = node.ariaLabel =
        tab.title +
        (mark
          ? " · " +
            globalThis.t.text(
              mark === "record-gone" ? "workbench.side-panel.record-gone" : "workbench.side-panel.removed",
            )
          : "");
    }
    for (const node of panel.querySelectorAll<HTMLElement>("[data-side-block]"))
      node.hidden = node.dataset.sideBlock !== front?.itemId;
  };
  if (front && !before && window.molisReflow) window.molisReflow(panel, place, { enter: RISE });
  else place();
  c.active = front?.itemId;
  for (const tab of side.blocks) {
    if (tab.kind === "pane" && host.showObject) {
      const body = views.block(tab.itemId!)?.querySelector<HTMLElement>("[data-side-pane-tab]");
      if (body) {
        if (tab.item && body.dataset.sideItem !== tab.item) body.dataset.sideItem = tab.item;
        host.showObject(body, tab, c.active === tab.itemId);
      }
    }
  }
  for (const tool of views.all()) {
    const on = String(c.active === tool.dataset.sideTool);
    if (tool.getAttribute("aria-pressed") !== on) tool.setAttribute("aria-pressed", on);
  }
  if (before && before !== c.active) saySideShown(before, false);
  const key = c.active;
  if (key) {
    if (key === "discussion" && before !== key) void globalThis.molisWorkDiscussion?.open(asked?.key === key && asked.pressed);
    loadSideFrame(c, key);
    if (key === asked?.key) {
      const frame = asked.target ? sideFrameOf(c, key) : null;
      if (frame)
        whenLoaded(frame, () =>
          frame.contentWindow?.postMessage({ type: "molis:side-target", target: asked.target }, location.origin),
        );
      saySideShown(key, true, { target: asked.target ?? null, restore: asked.restore });
    } else if (before !== key) saySideShown(key, true, change === "dismiss" ? { revealed: true } : {});
  }
}

/** Most recently used first. A context-only tool may disappear when the active document changes. */
function availableBlocks(c: SideCtx) {
  const { blocks, recent } = sideState(c);
  return blocks.filter(tab => tab.kind === "pane" || !c.views.tool(tab.itemId!) || sideOffered(c, tab.itemId!))
    .sort((a, b) => recent.indexOf(b.id) - recent.indexOf(a.id));
}

function switchSide(c: SideCtx, from: HTMLElement) {
  if (c.switcher) return c.switcher.close(true);
  const entries = availableBlocks(c).map(tab => ({ key: tab.itemId!, title: tab.title }));
  for (const tool of c.views.all()) {
    const key = tool.dataset.sideTool!;
    if (!tool.hidden && !entries.some(entry => entry.key === key)) entries.push({ key, title: tool.ariaLabel || key });
  }
  c.switcher = openChoices({
    from, within: c.panel, title: globalThis.t.text("workbench.side-panel.tools"),
    groups: [entries.map(({ key, title }) => ({
      label: title, checked: key === c.active,
      pick: () => { if (key !== c.active) openSideBlock(c, key, undefined, true); },
    }))],
    closed: () => { c.switcher = undefined; },
  });
}

/** `pressed`: by its own button among the tools, or that button's keys. */
function openSideBlock(c: SideCtx, key: string, target?: unknown, focus: boolean | "content" = false, pressed = false, roomy = false) {
  const { ops, getState } = c.host;
  if (sideBlockOf(c, key)?.kind !== "pane" && !sideOffered(c, key)) return false;
  c.back = null;
  if (!c.panel.contains(document.activeElement)) c.from = document.activeElement as HTMLElement | null;
  const before = sideBlockOf(c, key),
    wasOpen = sideState(c).open,
    wasHidden = c.panel.hidden,
    front = ops.sideFront(getState());
  const opened = ops.openSide(getState(), key, sideOfferedViews(c));
  const restore: RestoreSide = (destination) => {
    if (!opened || sideBlockOf(c, key) !== opened || !sideShows(c, key)) return;
    const stillFront = ops.sideFront(getState()) === opened;
    if (!before) ops.closeSide(getState(), opened.id);
    if (stillFront) {
      if (front?.itemId) ops.touchSide(getState(), front.itemId);
      // On a phone the column covers the main pane. Keep the former block ready behind the toggle.
      if (!wasOpen || (destination === "main" && c.phone.matches)) ops.setSideOpen(getState(), false);
    }
    drawSidePanel(c, undefined, stillFront && wasHidden ? "keep-main" : "dismiss");
    c.save();
  };
  if (roomy) c.roomy = key;
  drawSidePanel(c, { key, target, restore: target ? restore : undefined, pressed }, "show");
  if (focus) focusSideBlock(c, key, focus === "content");
  c.save();
  if (target !== undefined && target !== null) requestTransfer({ to: { kind: "side-panel", tab: key } });
  return true;
}

function reopenSideBlock(c: SideCtx, record: ClosedTab) {
  if (!c.host.ops.reopenSide(c.host.getState(), record)) return false;
  c.back = null;
  drawSidePanel(c, undefined, "show");
  c.save();
  return true;
}

function closeSideBlock(c: SideCtx, key: string) {
  const tab = sideBlockOf(c, key),
    record = tab && c.host.ops.closeSide(c.host.getState(), tab.id);
  if (!record) return false;
  const held = c.views.block(key)?.contains(document.activeElement);
  if (!c.phone.matches && tab?.kind === "side" && sideShows(c, key)) {
    c.host.ops.setSideOpen(c.host.getState(), false);
    record.collapsed = true;
  }
  drawSidePanel(c, undefined, "dismiss");
  if (held) giveSideFocusBack(c, key);
  else
    c.back =
      document.activeElement && !c.panel.contains(document.activeElement)
        ? (document.activeElement as HTMLElement)
        : null;
  c.host.remember?.(record, () => reopenSideBlock(c, record));
  window.molisAnnounce?.(globalThis.t.text("workbench.side-panel.closed-plugin", { plugin: record.title! }));
  c.save();
  return true;
}

function closeSideByPerson(c: SideCtx, key: string) {
  const tab = sideBlockOf(c, key),
    close = () => void closeSideBlock(c, key);
  if (tab && c.host.closing) c.host.closing((state) => c.host.ops.closeSide(state, tab.id), close);
  else close();
  return true;
}

function toggleAllSide(c: SideCtx) {
  const held = c.panel.contains(document.activeElement),
    front = c.host.ops.sideFront(c.host.getState())?.itemId;
  c.host.ops.setSideOpen(c.host.getState(), c.panel.hidden);
  drawSidePanel(c, undefined, "show");
  if (sideState(c).open) {
    c.back = null;
    focusSideBlock(c, front!);
  } else if (held) giveSideFocusBack(c, front!);
  else
    c.back =
      document.activeElement && !c.panel.contains(document.activeElement)
        ? (document.activeElement as HTMLElement)
        : null;
  c.save();
}

function requestSideBlock(c: SideCtx, { tab, view, target, focus, close: shut, follow, roomy }: SideRequest) {
  const key = tab === "plugin" && view ? "plugin:" + view : tab;
  if (shut) return closeSideBlock(c, key!);
  if (follow) {
    if (!key || !sideShows(c, key)) return false;
    saySideShown(key, true, { target: target ?? null, follow: true });
    return true;
  }
  if (key && c.views.tool(key)?.hasAttribute("data-side-context-owner")) c.ctx.sync();
  if (key) return openSideBlock(c, key, target, focus, false, roomy);
  if (!sideState(c).blocks.length) return false;
  if (c.panel.hidden) toggleAllSide(c);
  return true;
}

const pressSideTool = (c: SideCtx, key: string, ready: boolean) =>
  sideShows(c, key)
    ? closeSideByPerson(c, key)
    : openSideBlock(c, key, undefined, ready && sideFrameOf(c, key) ? "content" : false, true);

function sideChord(c: SideCtx, keys: string) {
  const matches = c.views
    .all()
    .filter((tool) => tool.dataset.sideKeys === keys && sideOffered(c, tool.dataset.sideTool!));
  if (matches.length !== 1) return false;
  const key = matches[0].dataset.sideTool!;
  return sideShows(c, key) && !c.views.block(key)!.contains(document.activeElement)
    ? (focusSideBlock(c, key, true), true)
    : pressSideTool(c, key, true);
}

function bindSideDivider(c: SideCtx) {
  const { div, panel, host, save } = c;
  const resize = (requested: number) => {
    const width = widthNow(c, requested);
    // A blocked attempt to shrink a card must not turn its temporary minimum into a preference.
    if (width === widthNow(c)) return false;
    host.ops.setSideWidth(host.getState(), width, ownWidth(c));
    paintSideWidth(c);
    return true;
  };
  let drag: { id: number; from: number; width: number | null; on: boolean } | null = null;
  const endDrag = (keep: boolean) => {
    if (!drag) return;
    const { on, width } = drag;
    drag = null;
    document.body.classList.remove("is-side-resizing");
    if (!keep) host.ops.setSideWidth(host.getState(), width, ownWidth(c));
    paintSideWidth(c);
    if (on && keep && draggedNow(c) !== width) save();
  };
  div.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, from: event.clientX, width: draggedNow(c), on: false };
    div.setPointerCapture(event.pointerId);
    event.preventDefault();
    div.focus({ preventScroll: true });
  });
  div.addEventListener("pointermove", (event) => {
    if (!drag || (!drag.on && Math.abs(event.clientX - drag.from) < 4)) return;
    drag.on = true;
    document.body.classList.add("is-side-resizing");
    resize(panel.getBoundingClientRect().right - event.clientX - SIDE_GAP / 2);
  });
  div.addEventListener("pointerup", () => endDrag(true));
  div.addEventListener("pointercancel", () => endDrag(false));
  div.addEventListener("lostpointercapture", () => endDrag(true));
  div.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      endDrag(false);
      return;
    }
    const width = widthNow(c);
    const next = (
      { ArrowLeft: width + 24, ArrowRight: width - 24, Home: sideMin(c.workbench, c.needsArea), End: sideMax(innerWidth) } as Record<
        string,
        number
      >
    )[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (resize(next)) save();
  });
  div.addEventListener("dblclick", () => {
    host.ops.setSideWidth(host.getState(), null, ownWidth(c));
    c.roomy = undefined;
    paintSideWidth(c);
    save();
  });
}

function bindSideListeners(c: SideCtx) {
  const { panel, tools, views, host } = c;
  const MAC = /Mac|iP/.test(navigator.platform);
  const heldByGone = () =>
    Boolean(
      document.activeElement && panel.contains(document.activeElement) && !document.activeElement.checkVisibility(),
    );
  window.addEventListener("blur", () => {
    if (!c.back || !heldByGone()) return;
    setTimeout(() => {
      if (document.hasFocus() && heldByGone() && c.back?.isConnected) c.back.focus({ preventScroll: true });
    });
  });
  tools.addEventListener("click", (event) => {
    const tool = (event.target as Element).closest<HTMLElement>("[data-side-tool]");
    if (tool) pressSideTool(c, tool.dataset.sideTool!, event.detail > 0);
  });
  panel.addEventListener("click", (event) => {
    const target = event.target as Element,
      key = target.closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock;
    if (!key) return;
    if (target.closest("[data-side-close]")) closeSideByPerson(c, key);
    else if (target.closest("[data-side-to-main]")) host.toMain?.(sideBlockOf(c, key)!.id);
    else {
      const button = target.closest<HTMLElement>("[data-side-switch]");
      if (button) switchSide(c, button);
    }
  });
  panel.addEventListener("keydown", (event) => {
    const key = (event.target as Element).closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock;
    if (event.key !== "Escape" || event.defaultPrevented || composing(event) || !key || (event.target as Element).closest("dialog")) return;
    event.preventDefault();
    closeSideByPerson(c, key);
  });
  addEventListener("keydown", (event) => {
    if (
      event.repeat ||
      composing(event) ||
      event.defaultPrevented ||
      event.key !== "\\" ||
      event.shiftKey ||
      event.altKey
    )
      return;
    if (!(MAC ? event.metaKey : event.ctrlKey) || (event.target as HTMLElement)?.closest?.(".xterm")) return;
    event.preventDefault();
    toggleAllSide(c);
  });
  addEventListener(
    "keydown",
    (event) => {
      const keys = sideToolKeys(event);
      if (keys && sideChord(c, keys)) event.preventDefault();
    },
    true,
  );
  if (!MAC) for (const tool of views.all()) tool.title = tool.title.replace("⌘⇧", "Ctrl+Shift+");
  document.addEventListener("molis:side-open", (event) => {
    if (requestSideBlock(c, (event as CustomEvent<SideRequest>).detail ?? {})) event.preventDefault();
  });
  bindSideMessages({
    panel,
    request: (detail) => requestSideBlock(c, detail),
    toggleAll: () => toggleAllSide(c),
    chord: (keys) => sideChord(c, keys),
    place: host.place,
    status: (key, status) => markSideBusy(key, status, views.tool(key)),
  });
}

function bindSidePaneLifecycle(c: SideCtx, settle: () => void) {
  const { panel, tools, phone, views, save } = c;
  bindSideListeners(c);
  bindSideDivider(c);
  c.ctx = bindSideContext({ panel, tools });
  document.addEventListener("molis-work:plugins-changed", (event) => {
    const { next, replaced = [] } = ((event as CustomEvent).detail ?? {}) as { next?: Document; replaced?: readonly string[] };
    const open = c.active ? availableBlocks(c).find(({ itemId }) => itemId === c.active) : undefined;
    if (next) views.adopt(next);
    c.ctx.refresh();
    settle();
    drawSidePanel(c);
    save();
    // A version without the page they had open took the place of the one that has it: the page goes, and that is said.
    if (open?.plugin && replaced.includes(open.plugin) && !availableBlocks(c).some(({ itemId }) => itemId === open.itemId))
      window.molisToast?.(globalThis.t.text("workbench.side-panel.page-gone", { page: open.title ?? "" }));
  });
  new MutationObserver((records) => {
    if (records.some(({ target }) => (target as HTMLElement).dataset.sideTool)) drawSidePanel(c);
  }).observe(tools, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  // A hidden view keeps its contents but releases the space it borrowed.
  const reading = new MutationObserver(() => {
    const needsArea = !!panel.querySelector(
      "[data-side-block]:not([hidden]) :is(iframe[data-needs-area],iframe[data-needs-picker],iframe[data-side-detail],[data-side-files-preview]:not([hidden]))",
    );
    if (needsArea === c.needsArea) return;
    c.needsArea = needsArea;
    paintSideWidth(c, true);
  });
  reading.observe(panel, {
    subtree: true, childList: true,
    attributeFilter: ["data-needs-area", "data-needs-picker", "hidden", "data-side-detail"],
  });
  addEventListener("resize", () => paintSideWidth(c));
  phone.addEventListener("change", () => {
    // A maximized conversation keeps its discussion behind the material reader.
    const keepMain = phone.matches && !panel.contains(document.activeElement) && !document.body.hasAttribute("data-assistant-max");
    drawSidePanel(c, undefined, keepMain ? "keep-main" : undefined);
  });
}

/** One right panel. Each owner retains its own document while another view is active. */
export const createSidePane = (host: SideHost) => {
  const panel = document.querySelector<HTMLElement>("[data-side-panel]"),
    tools = document.querySelector<HTMLElement>("[data-side-tools]");
  if (!panel || !tools) return null;
  mountDiscussion(host.discussionObjects);
  const { ops, getState, save = () => {}, removed = () => false } = host;
  const c: SideCtx = {
    host,
    panel,
    tools,
    div: createSideDivider(panel),
    workbench: Boolean(tools.closest("[data-work-bar]")),
    needsArea: false,
    phone: matchMedia("(max-width: 760px)"),
    views: createSideViews(tools, panel),
    from: null,
    back: null,
    ctx: undefined!,
    save,
  };
  const settle = () =>
    ops.syncSide(
      getState(),
      sideOfferedViews(c),
      (tab) => tab.kind === "side" && Boolean(tab.plugin) && removed(tab.plugin),
    );
  createBarTools(tools);
  bindSidePaneLifecycle(c, settle);
  const restore = (change?: "keep-main") => {
    settle();
    drawSidePanel(c, undefined, change);
  };
  restore();
  return {
    open: (key: string, target?: unknown) => openSideBlock(c, key, target),
    close: (key: string) => closeSideBlock(c, key),
    restore,
    shows: (id: string) => sideState(c).blocks.some((block) => block.id === id && sideShows(c, block.itemId!)),
    isOpen: () => !panel.hidden,
  };
};

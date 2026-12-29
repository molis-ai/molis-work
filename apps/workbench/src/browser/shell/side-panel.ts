import { renderSideBlock } from "@molis-ai/molis-work-design-system/workspace-frame";
import { renderButton, renderEmpty } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, motionCurve, motionDuration, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ClosedTab, SideHost, SideRequest, Tab } from "./ports.js";
import type { RestoreSide, SideShown } from "../side-tools/reviews.js";
import { mountDiscussion } from "../side-tools/discussion/entry.js";
import {
  bindSideContext,
  createSideViews,
  duplicateFileBlock,
  foldForRoom,
  SIDE_GAP,
  sideMax,
  sideMin,
  sideWidth,
} from "./pane-messages.js";
import { bindSideMessages } from "./side-messages.js";
import { createBarTools } from "./bar-menus.js";
import { requestTransfer } from "./spatial-transfer.js";
import { saveClosingPages, sideRootOf } from "./tab-draft-save.js";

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
  toolWidth: number | null;
  needsArea: boolean;
  div: HTMLElement;
  phone: MediaQueryList;
  views: ReturnType<typeof createSideViews>;
  folds: Set<string>;
  seen: Set<string>;
  from: HTMLElement | null;
  back: HTMLElement | null;
  ctx: ReturnType<typeof bindSideContext>;
  save: () => void;
}

const sideState = (c: SideCtx) => c.host.getState().side;
const sideBlockOf = (c: SideCtx, key: string) => sideState(c).blocks.find((block) => block.itemId === key);
const sideFrameOf = (c: SideCtx, key: string) =>
  c.views.block(key)?.querySelector<HTMLIFrameElement>("iframe[data-side-frame]");
const sideShows = (c: SideCtx, key: string) => c.seen.has(key);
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

function paintSideWidth(c: SideCtx, keepGiveWay = false) {
  if (!keepGiveWay) cancelGiveWay();
  const width = sideWidth(innerWidth, sideState(c).width, c.toolWidth, c.needsArea);
  document.body.style.setProperty("--side-panel-width", width + "px");
  c.div.setAttribute("aria-valuenow", String(width));
  c.div.setAttribute("aria-valuemin", String(sideMin(c.toolWidth, c.needsArea)));
  c.div.setAttribute("aria-valuemax", String(sideMax(innerWidth)));
  return width;
}

function focusSideBlock(c: SideCtx, key: string, into = false) {
  const frame = into ? sideFrameOf(c, key) : null;
  if (frame) {
    // A page may come long after it was asked for. By then the person may have opened another block or gone to write elsewhere:
    // taking the focus would pull them away and count this block as just touched, so another would fold in its place.
    const front = () => c.host.ops.sideFront(c.host.getState())?.itemId;
    const asked = { front: front(), focus: document.activeElement };
    whenLoaded(frame, () => {
      const now = document.activeElement;
      if (!sideShows(c, key) || front() !== asked.front || (now !== asked.focus && now !== document.body)) return;
      frame.focus();
      frame.contentWindow?.focus();
    });
  } else c.views.block(key)?.querySelector<HTMLElement>("[data-side-fold]")?.focus({ preventScroll: true });
}

function giveSideFocusBack(c: SideCtx, key: string) {
  const back = [c.from, c.views.tool(key), c.tools.querySelector<HTMLElement>("[data-side-more]")].find(
    (node) => node?.isConnected && node.checkVisibility(),
  );
  c.back = back ?? null;
  if (back) back.focus({ preventScroll: true });
  else (document.activeElement as HTMLElement | null)?.blur();
}

function cancelGiveWay(stage = document.querySelector<HTMLElement>("[data-plugin-stage]")) {
  if (!stage || typeof stage.getAnimations !== "function") return;
  for (const motion of stage.getAnimations()) if (motion.id === GIVE_WAY) motion.cancel();
}

function giveWay(stage: HTMLElement, from: string) {
  cancelGiveWay(stage);
  const to = getComputedStyle(stage).marginRight;
  if (
    from === to ||
    isCraftStill()
  )
    return;
  stage.animate([{ marginRight: from }, { marginRight: to }], {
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
  const restoring = change === "keep-main" || (!change && !c.seen.size);
  const settings = state.exclusive === "settings" || state.exclusive === "project-settings";
  const keepMain = phone.matches && (settings
    ? restoring || change === "dismiss"
    : restoring && host.ops.sideFront(state)?.kind === "side");
  const here = side.open && !keepMain
    ? side.blocks.filter(
        (block) => block.kind === "pane" || !views.tool(block.itemId!) || sideOffered(c, block.itemId!),
      )
    : [];
  const blocks = !phone.matches
    ? here
    : (() => {
        const front = [...here].sort((a, b) => side.recent.indexOf(a.id) - side.recent.indexOf(b.id)).at(-1);
        return front ? [front] : [];
      })();
  const stage = document.querySelector<HTMLElement>("[data-plugin-stage]"),
    wasOpen = document.body.dataset.sideOpen === "true";
  const from = stage && !phone.matches && wasOpen !== blocks.length > 0 ? getComputedStyle(stage).marginRight : "";
  panel.hidden = !blocks.length;
  document.body.dataset.sideOpen = String(blocks.length > 0);
  paintSideWidth(c, moved);
  if (stage && from && moved) giveWay(stage, from);
  const opener = panel.querySelector<HTMLElement>(
    '[data-side-files-preview]:not([hidden],[data-returnable]) [data-side-files-action="open"]:not([hidden])',
  );
  const duplicate = duplicateFileBlock(blocks, side.recent, opener?.dataset, key => sideFrameOf(c, key)?.dataset.sideDetail);
  const handoff = opener && document.activeElement === opener && duplicate === sideBlockOf(c, "files")?.id
    ? host.ops.sideFront(host.getState()) : null;
  c.folds = phone.matches ? new Set() : foldForRoom(blocks, side.recent, panel.clientHeight || innerHeight, duplicate);
  const folded = (block: Tab) => !phone.matches && (block.folded === true || c.folds.has(block.id));
  const removed = host.removed ?? (() => false),
    gone = host.gone ?? (() => false);
  const place = () => {
    dropMadeBlocks(c);
    let after: HTMLElement | null = null;
    for (const tab of blocks) {
      const node: HTMLElement = views.block(tab.itemId!) ?? makeSideBlock(c, tab);
      const next: Element | null = after ? after.nextElementSibling : panel.firstElementChild;
      if (next !== node) {
        const mover = panel as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
        if (typeof mover.moveBefore === "function") mover.moveBefore(node, next);
        else panel.insertBefore(node, next);
      }
      after = node;
      const fold = folded(tab),
        mark =
          tab.kind === "pane" && gone(tab)
            ? "record-gone"
            : (tab.kind === "pane" ? removed(tab.plugin!) : !views.tool(tab.itemId!) && !node.hasAttribute("data-side-contextual"))
              ? "removed"
              : "";
      const title = node.querySelector<HTMLElement>("[data-side-fold]")!;
      title.textContent = node.ariaLabel =
        tab.title +
        (mark
          ? " · " +
            globalThis.t.text(
              mark === "record-gone" ? "workbench.side-panel.record-gone" : "workbench.side-panel.removed",
            )
          : "");
      title.setAttribute("aria-expanded", String(!fold));
      node.toggleAttribute("data-folded", fold);
      node.hidden = false;
    }
    for (const node of panel.querySelectorAll<HTMLElement>("[data-side-block]"))
      if (!blocks.some((tab) => tab.itemId === node.dataset.sideBlock)) node.hidden = true;
  };
  if (blocks.length && window.molisReflow) window.molisReflow(panel, place, { enter: RISE });
  else place();
  const before = c.seen;
  c.seen = new Set(blocks.filter((tab) => !folded(tab)).map((tab) => tab.itemId!));
  for (const tab of side.blocks) {
    if (tab.kind === "pane" && host.showObject) {
      const body = views.block(tab.itemId!)?.querySelector<HTMLElement>("[data-side-pane-tab]");
      if (body) {
        if (tab.item && body.dataset.sideItem !== tab.item) body.dataset.sideItem = tab.item;
        host.showObject(body, tab, c.seen.has(tab.itemId!));
      }
    }
  }
  for (const tool of views.all()) {
    const on = String(blocks.some((tab) => tab.itemId === tool.dataset.sideTool));
    if (tool.getAttribute("aria-pressed") !== on) tool.setAttribute("aria-pressed", on);
  }
  for (const key of before) if (!c.seen.has(key)) saySideShown(key, false);
  for (const key of c.seen) {
    if (key === "discussion" && !before.has(key)) void globalThis.molisWorkDiscussion?.open(asked?.key === key && asked.pressed);
    loadSideFrame(c, key);
    if (key === asked?.key) {
      const frame = asked.target ? sideFrameOf(c, key) : null;
      if (frame)
        whenLoaded(frame, () =>
          frame.contentWindow?.postMessage({ type: "molis:side-target", target: asked.target }, location.origin),
        );
      saySideShown(key, true, { target: asked.target ?? null, restore: asked.restore });
    } else if (!before.has(key)) saySideShown(key, true, change === "dismiss" ? { revealed: true } : {});
  }
  if (handoff?.itemId && handoff.plugin === opener?.dataset.surface && c.seen.has(handoff.itemId))
    focusSideBlock(c, handoff.itemId, true);
}

/** `pressed`: by its own button among the tools, or that button's keys. */
function openSideBlock(c: SideCtx, key: string, target?: unknown, focus: boolean | "content" = false, pressed = false) {
  const { ops, getState } = c.host;
  if (sideBlockOf(c, key)?.kind !== "pane" && !sideOffered(c, key)) return false;
  c.back = null;
  if (!c.panel.contains(document.activeElement)) c.from = document.activeElement as HTMLElement | null;
  const before = sideBlockOf(c, key),
    wasFolded = before?.folded,
    wasOpen = sideState(c).open,
    wasHidden = c.panel.hidden,
    front = ops.sideFront(getState());
  const opened = ops.openSide(getState(), key, sideOfferedViews(c));
  const restore: RestoreSide = (destination) => {
    if (!opened || sideBlockOf(c, key) !== opened || !sideShows(c, key)) return;
    const stillFront = ops.sideFront(getState()) === opened;
    if (!before) ops.closeSide(getState(), opened.id);
    else if (wasFolded) ops.foldSide(getState(), key, true);
    if (stillFront) {
      if (front?.itemId) ops.touchSide(getState(), front.itemId);
      // On a phone the column covers the main pane. Keep the former block ready behind the toggle.
      if (!wasOpen || (destination === "main" && c.phone.matches)) ops.setSideOpen(getState(), false);
    }
    drawSidePanel(c, undefined, stillFront && wasHidden ? "keep-main" : "dismiss");
    c.save();
  };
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
  const tab = sideBlockOf(c, key);
  if (!tab) return false;
  const root = tab.kind === "pane" && !c.host.gone?.(tab) && !c.host.removed?.(tab.plugin) && sideRootOf(tab.id);
  if (root && globalThis.molisWorkAccountTransition) {
    void saveClosingPages(c.host.getState, [root], c.host.showToast).then(saved => {
      if (saved && sideBlockOf(c, key) === tab) finishCloseSideBlock(c, key, tab);
    });
    return true;
  }
  return finishCloseSideBlock(c, key, tab);
}

function finishCloseSideBlock(c: SideCtx, key: string, tab: Tab) {
  const record = c.host.ops.closeSide(c.host.getState(), tab.id);
  if (!record) return false;
  const held = c.views.block(key)?.contains(document.activeElement);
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

function requestSideBlock(c: SideCtx, { tab, view, target, focus, close: shut, follow }: SideRequest) {
  const key = tab === "plugin" && view ? "plugin:" + view : tab;
  if (shut) return closeSideBlock(c, key!);
  if (follow) {
    if (!key || !sideShows(c, key)) return false;
    saySideShown(key, true, { target: target ?? null, follow: true });
    return true;
  }
  if (key && c.views.tool(key)?.hasAttribute("data-side-context-owner")) c.ctx.sync();
  if (key) return openSideBlock(c, key, target, focus);
  if (!sideState(c).blocks.length) return false;
  if (c.panel.hidden) toggleAllSide(c);
  return true;
}

const pressSideTool = (c: SideCtx, key: string, ready: boolean) =>
  sideShows(c, key)
    ? closeSideBlock(c, key)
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
    const width = sideWidth(innerWidth, requested, c.toolWidth, c.needsArea);
    // A blocked attempt to shrink a card must not turn its temporary minimum into a preference.
    if (width === sideWidth(innerWidth, sideState(c).width, c.toolWidth, c.needsArea)) return false;
    host.ops.setSideWidth(host.getState(), width);
    paintSideWidth(c);
    return true;
  };
  let drag: { id: number; from: number; width: number | null; on: boolean } | null = null;
  const endDrag = (keep: boolean) => {
    if (!drag) return;
    const { on, width } = drag;
    drag = null;
    document.body.classList.remove("is-side-resizing");
    if (!keep) host.ops.setSideWidth(host.getState(), width);
    paintSideWidth(c);
    if (on && keep && sideState(c).width !== width) save();
  };
  div.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, from: event.clientX, width: sideState(c).width, on: false };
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
    const width = sideWidth(innerWidth, sideState(c).width, c.toolWidth, c.needsArea);
    const next = (
      { ArrowLeft: width + 24, ArrowRight: width - 24, Home: sideMin(c.toolWidth, c.needsArea), End: sideMax(innerWidth) } as Record<
        string,
        number
      >
    )[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (resize(next)) save();
  });
  div.addEventListener("dblclick", () => {
    host.ops.setSideWidth(host.getState(), null);
    paintSideWidth(c);
    save();
  });
}

function bindSideListeners(c: SideCtx) {
  const { panel, tools, views, host, phone, save } = c;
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
    if (target.closest("[data-side-close]")) closeSideBlock(c, key);
    else if (target.closest("[data-side-to-main]")) host.toMain?.(sideBlockOf(c, key)!.id);
    else if (target.closest("[data-side-fold]")) {
      if (sideShows(c, key) && !phone.matches) {
        c.back = null;
        host.ops.foldSide(host.getState(), key, true);
        drawSidePanel(c);
        c.back = views.block(key)?.querySelector<HTMLElement>("[data-side-fold]") ?? null;
        c.back?.focus({ preventScroll: true });
        save();
      } else openSideBlock(c, key);
    }
  });
  const touch = (node: Element | null) => {
    const key = node?.closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock;
    if (key && host.ops.sideFront(host.getState())?.itemId !== key && host.ops.touchSide(host.getState(), key)) save();
  };
  panel.addEventListener("focusin", (event) => touch(event.target as Element));
  addEventListener("blur", () =>
    setTimeout(() => panel.contains(document.activeElement) && touch(document.activeElement)),
  );
  panel.addEventListener("keydown", (event) => {
    const key = (event.target as Element).closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock;
    if (event.key !== "Escape" || event.defaultPrevented || composing(event) || !key || (event.target as Element).closest("dialog")) return;
    event.preventDefault();
    closeSideBlock(c, key);
  });
  addEventListener("keydown", (event) => {
    if (
      event.repeat ||
      event.isComposing ||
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
      if (event.repeat || event.isComposing) return;
      const keys = `${event.metaKey || event.ctrlKey ? "Mod+" : ""}${event.shiftKey ? "Shift+" : ""}${event.altKey ? "Alt+" : ""}${String(event.code).replace(/^Key/, "")}`;
      if (sideChord(c, keys)) event.preventDefault();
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
    status: (key, status) => {
      const tool = views.tool(key);
      if (!tool) return;
      let ring = tool.querySelector<HTMLElement>(".side-busy-mark");
      if (!status) return ring?.remove();
      if (!ring) {
        ring = document.createElement("i");
        ring.className = "side-busy-mark";
        tool.append(ring);
      }
      ring.dataset.mwState = status === "attention" ? "answer" : "running";
    },
  });
}

function bindSidePaneLifecycle(c: SideCtx, settle: () => void) {
  const { panel, tools, phone, views, save } = c;
  bindSideListeners(c);
  bindSideDivider(c);
  c.ctx = bindSideContext({ panel, tools });
  document.addEventListener("molis-work:plugins-changed", (event) => {
    const next: Document | undefined = (event as CustomEvent).detail?.next;
    if (next) views.adopt(next);
    c.ctx.refresh();
    settle();
    drawSidePanel(c);
    save();
  });
  new MutationObserver((records) => {
    if (records.some(({ target }) => (target as HTMLElement).dataset.sideTool)) drawSidePanel(c);
  }).observe(tools, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  // A file can finish opening after the layout changed. Fold only once the owner actually shows that file.
  const opener = panel.querySelector("[data-side-files-action=open]");
  const reading = new MutationObserver((changes) => {
    if (!panel.hidden && sideBlockOf(c, "files") && changes.some(({ target, attributeName }) =>
      attributeName === "data-side-detail" || target === opener || (attributeName && (target as Element).matches("[data-side-files-preview]")))) {
      drawSidePanel(c);
    }
    const needsArea = !!panel.querySelector(
      "[data-side-block]:not([hidden],[data-folded]) :is(iframe[data-needs-area],iframe[data-needs-picker],iframe[data-side-detail],[data-side-files-preview]:not([hidden]))",
    );
    if (needsArea === c.needsArea) return;
    c.needsArea = needsArea;
    paintSideWidth(c, true);
  });
  reading.observe(panel, {
    subtree: true, childList: true,
    attributeFilter: ["data-needs-area", "data-needs-picker", "data-folded", "hidden", "data-side-detail", "data-returnable"],
  });
  if (opener) reading.observe(opener, { attributeFilter: ["data-id", "data-surface"] });
  let height = 0;
  new ResizeObserver(() => {
    if (Math.abs(panel.clientHeight - height) < 2) return;
    height = panel.clientHeight;
    if (!panel.hidden) drawSidePanel(c);
  }).observe(panel);
  addEventListener("resize", () => paintSideWidth(c));
  phone.addEventListener("change", () => {
    // A maximized conversation keeps its discussion behind the material reader.
    const keepMain = phone.matches && !panel.contains(document.activeElement) && !document.body.hasAttribute("data-assistant-max");
    drawSidePanel(c, undefined, keepMain ? "keep-main" : undefined);
  });
}

/**
 * The right column (decision 101; docs/design/whole-product): the blocks of `state.side` (tab-workspace-ops.ts `withSidePane`),
 * one under another, the work beside them giving way. The state says what is open; `draw` makes the page say the same.
 */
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
    toolWidth: null,
    needsArea: false,
    phone: matchMedia("(max-width: 760px)"),
    views: createSideViews(tools, panel),
    folds: new Set(),
    seen: new Set(),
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
  const workBar = tools.closest("[data-work-bar]");
  createBarTools(tools, (width) => {
    if (!workBar || width === c.toolWidth) return;
    c.toolWidth = width;
    paintSideWidth(c, true);
  });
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

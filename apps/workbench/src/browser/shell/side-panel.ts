import { renderSideBlock } from "@molis-ai/molis-work-design-system/workspace-frame";
import { renderButton, renderEmpty } from "@molis-ai/molis-work-plugin-sdk/ui";
import { motionCurve, motionDuration } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ClosedTab, SideHost, SideRequest, Tab } from "./tabs.js";
import { mountDiscussion } from "../side-tools/discussion/entry.js";
import { bindSideContext } from "./side-panel-context.js";
import { foldForRoom, sideMax, sideWidth, SIDE_GAP, SIDE_MIN } from "./side-fit.js";
import { bindSideMessages } from "./side-messages.js";
import { createSideViews } from "./side-views.js";
import { requestTransfer } from "./spatial-transfer.js";

/** A block coming into the column rises in from the right, as in the prototype. */
const RISE: Keyframe[] = [{ opacity: 0, transform: "translateX(18px)" }, { opacity: 1, transform: "none" }];
const GIVE_WAY = "mw-give-way";

/**
 * The right column (decision 101; docs/design/whole-product): the blocks of `state.side` (tab-workspace-ops.ts `withSidePane`),
 * one under another, the work beside them giving way. The tools at the right end of the bottom bar open and put away a block
 * each; `molis:side-open` asks for one from anywhere, and `molis:side-shown` says of each when it comes into sight and goes.
 *
 * The state says what is open; `draw` is the one place that makes the page say the same. A block keeps its document for as long
 * as the page offers its view, so putting it away, folding it and moving it lose no draft, page or reading position.
 */
export const createSidePane = ({
  ops,
  getState,
  save = () => {},
  remember,
  removed = () => false,
  gone = () => false,
  place,
  showObject,
  disposeObject,
  toMain,
  discussionObjects,
}: SideHost) => {
  const panel = document.querySelector<HTMLElement>("[data-side-panel]"),
    tools = document.querySelector<HTMLElement>("[data-side-tools]");
  if (!panel || !tools) return null;
  mountDiscussion(discussionObjects);
  const text = globalThis.t.text;
  const MAC = /Mac|iP/.test(navigator.platform);
  const phone = matchMedia("(max-width: 760px)");
  const side = () => getState().side;
  const views = createSideViews(tools, panel);
  const nameOf = (tool: HTMLElement) => tool.getAttribute("aria-label") || tool.dataset.sideTool!;
  const offeredViews = () =>
    views.all().map((tool) => ({ key: tool.dataset.sideTool!, plugin: (tool.dataset.sidePlugin || "").split("/")[0], title: nameOf(tool) }));
  // A view that follows what is in front is offered while its plugin is; one shown only on request, whenever it is asked for.
  const offered = (key: string) => {
    const tool = views.tool(key);
    return Boolean(tool && (!tool.hidden || tool.hasAttribute("data-side-on-request")));
  };
  const blockOf = (key: string) => side().blocks.find((block) => block.itemId === key);
  const frameOf = (key: string) => views.block(key)?.querySelector<HTMLIFrameElement>("iframe[data-side-frame]");

  // What the person can see now, top to bottom: on a phone only the one in front, under the work.
  const inSight = (): Tab[] => {
    if (!side().open) return [];
    const here = side().blocks.filter((block) => block.kind === "pane" || !views.tool(block.itemId!) || offered(block.itemId!));
    if (!phone.matches) return here;
    const front = [...here].sort((a, b) => side().recent.indexOf(a.id) - side().recent.indexOf(b.id)).at(-1);
    return front ? [front] : [];
  };
  let folds = new Set<string>(),
    seen = new Set<string>();
  const folded = (block: Tab) => !phone.matches && (block.folded === true || folds.has(block.id));
  const shows = (key: string) => seen.has(key);

  const divider = document.createElement("div");
  divider.className = "side-panel-divider";
  divider.tabIndex = 0;
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-orientation", "vertical");
  divider.setAttribute("aria-label", text("workbench.side-panel.resize-side-panel"));
  divider.setAttribute("aria-controls", panel.id);
  panel.after(divider);
  const cancelGiveWay = (stage = document.querySelector<HTMLElement>("[data-plugin-stage]")) => {
    if (!stage || typeof stage.getAnimations !== "function") return;
    for (const motion of stage.getAnimations()) if (motion.id === GIVE_WAY) motion.cancel();
  };
  const paintWidth = (keepGiveWay = false) => {
    if (!keepGiveWay) cancelGiveWay();
    const width = sideWidth(innerWidth, side().width);
    document.body.style.setProperty("--side-panel-width", width + "px");
    divider.setAttribute("aria-valuenow", String(width));
    divider.setAttribute("aria-valuemin", String(SIDE_MIN));
    divider.setAttribute("aria-valuemax", String(sideMax(innerWidth)));
    return width;
  };

  /** A block the server did not draw: a tab moved out of the main area, or the place of a plugin taken out of the space. */
  const madeBlock = (tab: Tab) => {
    const pane = tab.kind === "pane";
    const back = renderButton({ label: text("workbench.side-panel.move-main-area"), variant: "ghost", size: "sm", icon: "back", iconOnly: true, attrs: { "data-side-to-main": "" } });
    const absent = renderEmpty({
      title: text("workbench.side-panel.plugin-was-removed-project", { plugin: tab.title }),
      body: text("workbench.side-panel.its-tabs-content-still-here-add-back-project"),
    });
    panel.insertAdjacentHTML(
      "beforeend",
      renderSideBlock({
        id: tab.itemId!,
        title: tab.title,
        closeLabel: text("common.control.close"),
        fill: true,
        flush: pane,
        tools: pane && toMain ? back : "",
        body: pane ? "" : absent,
        attrs: { "data-side-made": "" },
        bodyAttrs: { "data-side-body": tab.itemId!, ...(pane ? { "data-side-pane-tab": tab.id, ...(tab.item ? { "data-side-item": tab.item } : {}), "data-surface-host": "" } : {}) },
      }),
    );
    return panel.lastElementChild as HTMLElement;
  };
  const dropMadeBlocks = () => {
    for (const node of panel.querySelectorAll<HTMLElement>("[data-side-made]")) {
      const key = node.dataset.sideBlock!,
        tab = blockOf(key);
      if (tab && (tab.kind === "pane" ? tab.id === node.querySelector<HTMLElement>("[data-side-pane-tab]")?.dataset.sidePaneTab : !views.tool(key)))
        continue;
      const surface = node.querySelector<HTMLElement>("[data-side-pane-tab] > [data-work-surface]");
      if (surface) disposeObject?.(surface);
      node.remove();
    }
  };

  const load = (key: string) => {
    const frame = frameOf(key);
    if (!frame || frame.getAttribute("src")) return;
    frame.onload = () => {
      frame.dataset.loaded = "";
    };
    frame.onerror = () => {
      frame.removeAttribute("src");
      delete frame.dataset.loaded;
    };
    frame.src = frame.dataset.src!;
  };
  const whenLoaded = (frame: HTMLIFrameElement, run: () => void) =>
    "loaded" in frame.dataset ? run() : frame.addEventListener("load", run, { once: true });
  /* The page gives way as the column comes and moves back as it goes (docs/design/whole-product; DESIGN.md names this the one
     layout property that moves). Only the column coming or going moves it: a width drag or a window resize follows at once. */
  // A change of mind halfway goes on from where the sheet is seen, toward where it now belongs.
  const giveWay = (stage: HTMLElement, from: string) => {
    cancelGiveWay(stage);
    const to = getComputedStyle(stage).marginRight;
    if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.hasAttribute("data-craft-still")) return;
    stage.animate([{ marginRight: from }, { marginRight: to }], { duration: motionDuration(), easing: motionCurve(), id: GIVE_WAY });
  };
  const say = (key: string, open: boolean, target: unknown = null, restore?: () => void) =>
    document.dispatchEvent(new CustomEvent("molis:side-shown", { detail: { tab: key, target, open, restore } }));

  /** Make the page say what the state says. `asked` is the view just asked for, with what to show in it. */
  const draw = (asked?: { key: string; target?: unknown; restore?: () => void }, moved = false) => {
    const blocks = inSight();
    const stage = document.querySelector<HTMLElement>("[data-plugin-stage]"), wasOpen = document.body.dataset.sideOpen === "true";
    const from = stage && !phone.matches && wasOpen !== blocks.length > 0 ? getComputedStyle(stage).marginRight : "";
    panel.hidden = !blocks.length;
    document.body.dataset.sideOpen = String(blocks.length > 0);
    paintWidth(moved);
    // Only the person opening or closing the column moves the sheet; one restored with the page or a space stands in place.
    if (stage && from && moved) giveWay(stage, from);
    folds = phone.matches ? new Set() : foldForRoom(blocks, side().recent, panel.clientHeight || innerHeight);
    const place = () => {
      dropMadeBlocks();
      let after: HTMLElement | null = null;
      for (const tab of blocks) {
        const node: HTMLElement = views.block(tab.itemId!) ?? madeBlock(tab);
        const next: Element | null = after ? after.nextElementSibling : panel.firstElementChild;
        if (next !== node) {
          const mover = panel as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
          if (typeof mover.moveBefore === "function") mover.moveBefore(node, next);
          else panel.insertBefore(node, next);
        }
        after = node;
        const fold = folded(tab),
          mark = tab.kind === "pane" && gone(tab) ? "record-gone" : (tab.kind === "pane" ? removed(tab.plugin!) : !views.tool(tab.itemId!)) ? "removed" : "";
        const title = node.querySelector<HTMLElement>("[data-side-fold]")!;
        title.textContent = node.ariaLabel =
          tab.title + (mark ? " · " + text(mark === "record-gone" ? "workbench.side-panel.record-gone" : "workbench.side-panel.removed") : "");
        title.setAttribute("aria-expanded", String(!fold));
        node.toggleAttribute("data-folded", fold);
        node.hidden = false;
      }
      for (const node of panel.querySelectorAll<HTMLElement>("[data-side-block]"))
        if (!blocks.some((tab) => tab.itemId === node.dataset.sideBlock)) node.hidden = true;
    };
    // What stays moves to its new place; a block that comes rises in from the right, the first one too.
    if (blocks.length && window.molisReflow) window.molisReflow(panel, place, { enter: RISE });
    else place();
    const before = seen;
    seen = new Set(blocks.filter((tab) => !folded(tab)).map((tab) => tab.itemId!));
    for (const tab of side().blocks)
      if (tab.kind === "pane" && showObject) {
        const body = views.block(tab.itemId!)?.querySelector<HTMLElement>("[data-side-pane-tab]");
        if (body) {
          if (tab.item && body.dataset.sideItem !== tab.item) body.dataset.sideItem = tab.item;
          showObject(body, tab, seen.has(tab.itemId!));
        }
      }
    for (const tool of views.all()) {
      const on = String(blocks.some((tab) => tab.itemId === tool.dataset.sideTool));
      if (tool.getAttribute("aria-pressed") !== on) tool.setAttribute("aria-pressed", on);
    }
    for (const key of before) if (!seen.has(key)) say(key, false);
    for (const key of seen) {
      if (key === "discussion" && !before.has(key)) void globalThis.molisWorkDiscussion?.openInSide?.();
      // A block drawn again in place (its plugin came back) has a new document to load; one already loaded is left alone.
      load(key);
      if (key === asked?.key) {
        const frame = asked.target ? frameOf(key) : null;
        if (frame) whenLoaded(frame, () => frame.contentWindow?.postMessage({ type: "molis:side-target", target: asked.target }, location.origin));
        say(key, true, asked.target, asked.restore);
      } else if (!before.has(key)) say(key, true);
    }
  };

  // Where the focus came from, so putting a block away gives it back; else the block's own tool.
  let trigger: HTMLElement | null = null;
  const focusBlock = (key: string, into = false) => {
    const frame = into ? frameOf(key) : null;
    if (frame)
      whenLoaded(frame, () => {
        if (!shows(key)) return;
        frame.focus();
        frame.contentWindow?.focus();
      });
    else views.block(key)?.querySelector<HTMLElement>("[data-side-fold]")?.focus({ preventScroll: true });
  };
  let givenBack: HTMLElement | null = null;
  const giveFocusBack = (key: string) => {
    const back = [trigger, views.tool(key), tools.querySelector<HTMLElement>("[data-side-more]")].find((node) => node?.isConnected && node.checkVisibility());
    givenBack = back ?? null;
    if (back) back.focus({ preventScroll: true });
    else (document.activeElement as HTMLElement | null)?.blur();
  };
  // Chromium can hand the focus back to a nested frame as its block goes, after the focus was given back or stayed on the tool
  // that put it away. Wait for that handoff to finish; a block shown again, or a focus the person moved elsewhere, wins.
  const heldByGone = () => Boolean(document.activeElement && panel.contains(document.activeElement) && !document.activeElement.checkVisibility());
  window.addEventListener("blur", () => {
    if (!givenBack || !heldByGone()) return;
    setTimeout(() => { if (document.hasFocus() && heldByGone() && givenBack?.isConnected) givenBack.focus({ preventScroll: true }); });
  });
  const open = (key: string, target?: unknown, focus: boolean | "content" = false) => {
    if (blockOf(key)?.kind !== "pane" && !offered(key)) return false;
    givenBack = null;
    if (!panel.contains(document.activeElement)) trigger = document.activeElement as HTMLElement | null;
    const before = blockOf(key), folded = before?.folded, visible = side().open, front = ops.sideFront(getState());
    const opened = ops.openSide(getState(), key, offeredViews());
    // A target with a Back action can undo its own opening. A newer block or
    // a deliberate change of focus stays put. Don't add temporary views to Recently closed.
    const restore = () => {
      if (!opened || blockOf(key) !== opened || !shows(key)) return;
      const stillFront = ops.sideFront(getState()) === opened;
      if (!before) ops.closeSide(getState(), opened.id);
      else if (folded) ops.foldSide(getState(), key, true);
      if (stillFront) {
        if (front?.itemId) ops.touchSide(getState(), front.itemId);
        if (!visible) ops.setSideOpen(getState(), false);
      }
      draw(undefined, true);
      save();
    };
    draw({ key, target, restore: target ? restore : undefined }, true);
    if (focus) focusBlock(key, focus === "content");
    save();
    // Something to read in the column (an attachment, a result, a quoted source, another plugin's item) flies there from where it
    // was pressed (spatial transfer, T-06/T-08); opening a block by its tool shows no flight.
    if (target !== undefined && target !== null) requestTransfer({ to: { kind: "side-panel", tab: key } });
    return true;
  };
  const close = (key: string) => {
    const tab = blockOf(key);
    const record = tab && ops.closeSide(getState(), tab.id);
    if (!record) return false;
    const held = views.block(key)?.contains(document.activeElement);
    draw(undefined, true);
    if (held) giveFocusBack(key);
    else givenBack = document.activeElement && !panel.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    remember?.(record, () => reopen(record));
    window.molisAnnounce?.(text("workbench.side-panel.closed-plugin", { plugin: record.title! }));
    save();
    return true;
  };
  const reopen = (record: ClosedTab) => {
    if (!ops.reopenSide(getState(), record)) return false;
    givenBack = null;
    draw(undefined, true);
    save();
    return true;
  };
  const toggleAll = () => {
    const held = panel.contains(document.activeElement),
      front = ops.sideFront(getState())?.itemId;
    ops.setSideOpen(getState(), !side().open);
    draw(undefined, true);
    if (side().open) {
      givenBack = null;
      focusBlock(front!);
    } else if (held) giveFocusBack(front!);
    else givenBack = document.activeElement && !panel.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    save();
  };
  const request = ({ tab, view, target, focus, close: shut }: SideRequest) => {
    const key = tab === "plugin" && view ? "plugin:" + view : tab;
    if (shut) return close(key!);
    if (key && views.tool(key)?.hasAttribute("data-side-context-owner")) context.sync();
    if (key) return open(key, target, focus);
    if (!side().blocks.length) return false;
    if (!side().open) toggleAll();
    return true;
  };
  // The tool or its chord: opens the block ready to use, unfolds a folded one, and puts an open one away.
  const press = (key: string, ready: boolean) => (shows(key) ? close(key) : open(key, undefined, ready && frameOf(key) ? "content" : false));
  const chord = (keys: string) => {
    const matches = views.all().filter((tool) => tool.dataset.sideKeys === keys && offered(tool.dataset.sideTool!));
    if (matches.length !== 1) return false;
    const key = matches[0].dataset.sideTool!;
    return shows(key) && !views.block(key)!.contains(document.activeElement) ? (focusBlock(key, true), true) : press(key, true);
  };

  tools.addEventListener("click", (event) => {
    const tool = (event.target as Element).closest<HTMLElement>("[data-side-tool]");
    if (tool) press(tool.dataset.sideTool!, event.detail > 0);
  });
  panel.addEventListener("click", (event) => {
    const target = event.target as Element,
      key = target.closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock;
    if (!key) return;
    if (target.closest("[data-side-close]")) close(key);
    else if (target.closest("[data-side-to-main]")) toMain?.(blockOf(key)!.id);
    else if (target.closest("[data-side-fold]")) {
      if (shows(key) && !phone.matches) {
        givenBack = null;
        ops.foldSide(getState(), key, true);
        draw();
        givenBack = views.block(key)?.querySelector<HTMLElement>("[data-side-fold]") ?? null;
        givenBack?.focus({ preventScroll: true });
        save();
      } else open(key);
    }
  });
  // Used last, folded last: pressing or typing in a block, its frame included, brings it to the front without moving it.
  const touch = (node: Element | null) => {
    const key = node?.closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock;
    if (key && ops.sideFront(getState())?.itemId !== key && ops.touchSide(getState(), key)) save();
  };
  panel.addEventListener("focusin", (event) => touch(event.target as Element));
  addEventListener("blur", () => setTimeout(() => panel.contains(document.activeElement) && touch(document.activeElement)));
  // A dialog opened from a block (the import dialog) closes on its own Escape; the block stays.
  panel.addEventListener("keydown", (event) => {
    const key = (event.target as Element).closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock;
    if (event.key !== "Escape" || event.defaultPrevented || !key || (event.target as Element).closest("dialog")) return;
    event.preventDefault();
    close(key);
  });
  // ⌘\ / Ctrl+\ by the character typed (on a German or JIS layout that key types something else), heard last: a key an editor
  // took (Pages clears formatting with it) is the editor's, and a terminal keeps Ctrl+\ for itself.
  addEventListener("keydown", (event) => {
    if (event.repeat || event.isComposing || event.defaultPrevented || event.key !== "\\" || event.shiftKey || event.altKey) return;
    if (!(MAC ? event.metaKey : event.ctrlKey) || (event.target as HTMLElement)?.closest?.(".xterm")) return;
    event.preventDefault();
    toggleAll();
  });
  addEventListener(
    "keydown",
    (event) => {
      if (event.repeat || event.isComposing) return;
      const keys = `${event.metaKey || event.ctrlKey ? "Mod+" : ""}${event.shiftKey ? "Shift+" : ""}${event.altKey ? "Alt+" : ""}${String(event.code).replace(/^Key/, "")}`;
      if (chord(keys)) event.preventDefault();
    },
    true,
  );
  if (!MAC) for (const tool of views.all()) tool.title = tool.title.replace("⌘⇧", "Ctrl+Shift+");
  document.addEventListener("molis:side-open", (event) => {
    if (request((event as CustomEvent<SideRequest>).detail ?? {})) event.preventDefault();
  });
  bindSideMessages({
    panel,
    request,
    toggleAll,
    chord,
    place,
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

  // The column's left edge. A press that goes less than 4px is not a drag; Escape puts back the width it started from.
  let drag: { id: number; from: number; width: number | null; on: boolean } | null = null;
  const endDrag = (keep: boolean) => {
    if (!drag) return;
    const { on, width } = drag;
    drag = null;
    document.body.classList.remove("is-side-resizing");
    if (!keep) ops.setSideWidth(getState(), width);
    paintWidth();
    if (on && keep) save();
  };
  divider.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, from: event.clientX, width: side().width, on: false };
    divider.setPointerCapture(event.pointerId);
    event.preventDefault();
    divider.focus({ preventScroll: true });
  });
  divider.addEventListener("pointermove", (event) => {
    if (!drag || (!drag.on && Math.abs(event.clientX - drag.from) < 4)) return;
    drag.on = true;
    document.body.classList.add("is-side-resizing");
    ops.setSideWidth(getState(), sideWidth(innerWidth, panel.getBoundingClientRect().right - event.clientX - SIDE_GAP / 2));
    paintWidth();
  });
  divider.addEventListener("pointerup", () => endDrag(true));
  divider.addEventListener("pointercancel", () => endDrag(false));
  divider.addEventListener("lostpointercapture", () => endDrag(true));
  divider.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      endDrag(false);
      return;
    }
    const width = sideWidth(innerWidth, side().width);
    const next = ({ ArrowLeft: width + 24, ArrowRight: width - 24, Home: SIDE_MIN, End: sideMax(innerWidth) } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    ops.setSideWidth(getState(), sideWidth(innerWidth, next));
    paintWidth();
    save();
  });
  divider.addEventListener("dblclick", () => {
    ops.setSideWidth(getState(), null);
    paintWidth();
    save();
  });

  const settle = () =>
    ops.syncSide(getState(), offeredViews(), (tab) => tab.kind === "side" && Boolean(tab.plugin) && removed(tab.plugin));
  const context = bindSideContext({ panel, tools });
  document.addEventListener("molis-work:plugins-changed", (event) => {
    const next: Document | undefined = (event as CustomEvent).detail?.next;
    if (next) views.adopt(next);
    context.refresh();
    settle();
    draw();
    save();
  });
  // A view comes or goes with its tool: one that follows what is in front, the parked cards, the work item's contents.
  new MutationObserver((records) => {
    if (records.some(({ target }) => (target as HTMLElement).dataset.sideTool)) draw();
  }).observe(tools, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  let height = 0;
  new ResizeObserver(() => {
    if (Math.abs(panel.clientHeight - height) < 2) return;
    height = panel.clientHeight;
    if (!panel.hidden) draw();
  }).observe(panel);
  addEventListener("resize", () => paintWidth());
  phone.addEventListener("change", () => draw());
  /** The workspace read another state (a reload's, another space's): the column shows what that one says. */
  const restore = () => {
    settle();
    draw();
  };
  restore();
  return {
    open: (key: string, target?: unknown) => open(key, target),
    close,
    restore,
    shows: (id: string) => side().blocks.some((block) => block.id === id && shows(block.itemId!)),
    isOpen: () => !panel.hidden,
  };
};

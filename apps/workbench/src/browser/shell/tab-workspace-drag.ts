import { focusedPaneBoxAfterDrop, splitDropEdge, TAB_SASH_INSET } from "../../tab-split-drop.js";
import type { DirectoryDrop } from "./ports.js";
import { createReorderPreview } from "./tab-reorder-preview.js";
import type { Workspace } from "./tab-workspace.js";
import type { DragTab, DropTarget } from "./tabs.js";

const hint = (edge?: string | null) => {
  switch (edge) {
    case "left": return globalThis.t.text("workbench.tab-workspace-strip.split-left");
    case "right": return globalThis.t.text("workbench.tab-workspace-strip.split-right");
    case "top": return globalThis.t.text("workbench.tab-workspace-strip.split-up");
    case "bottom": return globalThis.t.text("workbench.tab-workspace-strip.split-down");
    default: return globalThis.t.text("workbench.tab-workspace-strip.open-here");
  }
};

type Source = { node: HTMLElement; title: string } & ({ tab: DragTab; entry?: never } | { entry: DirectoryDrop; tab?: never });

/** A drag is private to this window. Look through the captured pointer to the pane actually underneath.
 * Neither the preview nor a plugin frame can receive the pointer or replace the tab being dragged. */
export function createDrag(workspace: Pick<Workspace,
  "titlebarStrip" | "panesEl" | "root" | "panes" | "ops" | "state" | "strip" | "column" | "plugins" | "setMobileView" | "placeOf" | "removedPlugin"
>) {
  const { panesEl, titlebarStrip, root, panes, ops } = workspace;
  const allowed = (plugin: string) => {
    const place = workspace.placeOf(plugin);
    return plugin === "home" || Boolean(place && !place.side && !workspace.removedPlugin(plugin));
  };
  const commit = ({ tab, entry }: Source, target: DropTarget, copy: boolean) => {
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
    else ops.moveTab(state, tab.paneId, tab.tabId, paneId, beforeId, copy, groupId);
    workspace.column = "main";
    if (entry) workspace.setMobileView("document");
    panes.apply(entry ? ops.focused(state) : undefined);
    panes.persist();
  };

  const prepare = (source: Source) => {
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
    const ghostWidth = ghost.offsetWidth;
    const ghostHeight = ghost.offsetHeight;
    let badgeX = 0, badgeY = 0;
    let lastZone = "";
    let valid = false;

    const targetAt = (event: PointerEvent, copy: boolean, foot: number): DropTarget | null => {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      if (!hit || !node.isConnected || workspace.state.exclusive || event.clientY >= foot) return null;
      const strip = hit.closest<HTMLElement>("[data-tab-strip], [data-titlebar-tabs]");
      const section = hit.closest<HTMLElement>("[data-tab-pane]");
      const paneId = section && panesEl.contains(section) ? section.dataset.tabPane : strip === titlebarStrip ? strip?.dataset.chromePane : null;
      if (!paneId || !panes.paneById(paneId)) return null;
      if (strip && reorder) return reorder.targetAt(event, hit, paneId);
      const body = hit.closest<HTMLElement>("[data-tab-pane-body]");
      if (!body && !strip) return null;
      const rect = body?.getBoundingClientRect();
      // The translucent bottom bar covers part of the sheet. Its pixels do not count toward a hit,
      // especially in a short bottom pane, where the entire lower edge could otherwise be unreachable.
      const edge = rect && !panes.narrow()
        ? splitDropEdge((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / (Math.min(rect.bottom, foot) - rect.top))
        : null;
      if (!edge && tab?.paneId === paneId && !copy) return null;
      return { paneId, edge };
    };

    const show = (target: DropTarget, copy: boolean, release: boolean, foot: number) => {
      const stage = panesEl.getBoundingClientRect();
      // At the first split the strips move into their respective panes, reclaiming the title bar.
      const top = target.edge && !root.hasAttribute("data-split") ? titlebarStrip?.closest("header")?.getBoundingClientRect().top ?? 0 : stage.top;
      const height = stage.bottom - top;
      const focusedOnly = !target.edge && panesEl.hasAttribute("data-focused-only");
      const key = [target.paneId, target.edge, copy, stage.left, top, stage.width, height, foot, focusedOnly].join("|");
      if (!release && key === lastZone) return valid;
      lastZone = key;
      const box = focusedOnly ? { x: 0, y: 0, w: 100, h: 100 } : focusedPaneBoxAfterDrop(
        workspace.state, ops, target, copy, tab?.paneId, tab?.tabId, { width: stage.width, height },
      );
      if (!box) return false;
      const left = stage.left + stage.width * box.x / 100;
      const right = left + stage.width * box.w / 100;
      const y = top + height * box.y / 100;
      const bottom = y + height * box.h / 100;
      const inset = 6;
      const x0 = left + inset + (box.x > 0 ? TAB_SASH_INSET : 0);
      const x1 = right - inset - (box.x + box.w < 100 ? TAB_SASH_INSET : 0);
      const y0 = Math.max(y + (box.y > 0 ? TAB_SASH_INSET : 0), root.getBoundingClientRect().top) + inset;
      const y1 = Math.min(bottom - (box.y + box.h < 100 ? TAB_SASH_INSET : 0), foot) - inset;
      if (x1 <= x0 || y1 <= y0) return false;
      if (!release) {
        Object.assign(preview.style, { left: x0 + "px", top: y0 + "px", width: (x1 - x0) + "px", height: (y1 - y0) + "px" });
        preview.dataset.splitDropPreview = target.edge || "center";
        badge.textContent = hint(target.edge);
        badgeX = (x0 + x1) / 2;
        badgeY = (y0 + y1) / 2;
      }
      return true;
    };

    const follow = (event: PointerEvent, copy: boolean) => {
      const x = Math.max(6, Math.min(event.clientX + 12, innerWidth - ghostWidth - 6));
      let y = event.clientY + 14;
      if (y + ghostHeight > innerHeight - 6) y = event.clientY - ghostHeight - 14;
      // Keep the title from sitting on top of the action when hovering near the middle.
      if (!preview.hidden && x < badgeX + 80 && x + ghostWidth > badgeX - 80 && y < badgeY + 24 && y + ghostHeight > badgeY - 24) {
        y = event.clientY < badgeY ? badgeY - 24 - ghostHeight : badgeY + 24;
      }
      ghost.style.transform = "translate3d(" + x + "px," + y + "px,0)";
      ghost.toggleAttribute("data-copy", copy);
    };
    const update = (event: PointerEvent, release = false, altKey = event.altKey) => {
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
      return target && (target.strip || valid) ? { target, copy } : null;
    };
    const clear = () => {
      reorder?.clear();
      preview.remove();
      ghost.remove();
      root.classList.remove("is-tab-dragging");
      document.body.classList.remove("is-tab-dragging");
    };
    return { update, clear };
  };

  const begin = (down: PointerEvent, source: Source) => {
    if (!down.isPrimary || down.button !== 0 || down.pointerType === "touch" || down.defaultPrevented || workspace.state.exclusive) return;
    const pressed = down.target as Element;
    const floating = source.entry && source.node.closest<HTMLElement>('[data-directory="over"] > .workbench-directory');
    const stage = floating && root.closest<HTMLElement>("[data-plugin-stage]");
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let drag: ReturnType<typeof prepare> | undefined;
    let last = down;
    let watch: MutationObserver | undefined;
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
        // Let a floating directory step aside only after the pointer has left its rows.
        if (floating && event.clientX <= floating.getBoundingClientRect().right) return;
        if (stage) stage.inert = false;
        drag = prepare(source);
        // A click follows a captured pointerup, including after Esc. Never let that click open the source.
        const guard = new AbortController();
        window.addEventListener("pointerdown", () => guard.abort(), { capture: true, signal: guard.signal });
        window.addEventListener("click", (click) => {
          if (!click.detail) return;
          click.preventDefault();
          click.stopImmediatePropagation();
          guard.abort();
        }, { capture: true, signal: guard.signal });
        watch = new MutationObserver(() => { if (!source.node.isConnected) cancel(); });
        watch.observe(source.node.closest("[data-directory-list], [data-tab-strip], [data-titlebar-tabs]") || root, { childList: true, subtree: true });
      }
      event.preventDefault();
      last = event;
      drag.update(event);
    };
    // Disable iframe hit-testing before the 4px threshold so a fast first move straight into a plugin frame
    // still lands on this document and triggers pending pointer capture instead of being swallowed by the frame.
    root.classList.add("is-tab-pointer-down");
    try { pressed.setPointerCapture(down.pointerId); }
    catch { root.classList.remove("is-tab-pointer-down"); return; }
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", (event) => {
      if (event.pointerId !== down.pointerId) return;
      const drop = drag?.update(event, true);
      cancel();
      if (drop) commit(source, drop.target, drop.copy);
    }, options);
    const switchCopy = (event: KeyboardEvent) => {
      if (event.key === "Alt" && !event.repeat && source.tab) drag?.update(last, false, event.altKey);
    };
    window.addEventListener("keyup", switchCopy, options);
    window.addEventListener("keydown", (event) => {
      switchCopy(event);
      if (event.key !== "Escape" || !drag) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    }, options);
    for (const type of ["pointercancel", "lostpointercapture"] as const) {
      window.addEventListener(type, (event) => { if (event.pointerId === down.pointerId) cancel(); }, options);
    }
    window.addEventListener("blur", cancel, { signal: controller.signal });
    window.addEventListener("pagehide", cancel, options);
  };
  const beginTab = (event: PointerEvent) => {
    const hit = event.target as Element;
    const tab = hit.closest<HTMLElement>(".tab-item[data-tab-id]");
    if (!tab || hit.closest("[data-tab-close]")) return;
    const group = tab.dataset.tabKind === "plugin" ? tab.closest<HTMLElement>("[data-plugin-group]") : null;
    const node = group || tab;
    const paneId = tab.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || titlebarStrip?.dataset.chromePane;
    if (!paneId) return;
    const members = group && [...group.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].map((item) => item.dataset.tabId!);
    const pane = panes.paneById(paneId);
    if (!pane) return;
    const last = pane.tabs.findIndex((item) => item.id === (members?.at(-1) || tab.dataset.tabId));
    begin(event, { node, title: tab.title, tab: {
      node, paneId, tabId: tab.dataset.tabId!, width: Math.round(node.getBoundingClientRect().width), members,
      hoverPaneId: paneId, hoverBeforeId: pane.tabs[last + 1]?.id,
    } });
  };
  const beginDirectory = (event: PointerEvent, node: HTMLElement, entry: DirectoryDrop) => {
    if (!panes.narrow() && allowed(entry.plugin)) begin(event, { node, title: entry.title, entry });
  };
  return { beginTab, beginDirectory };
}

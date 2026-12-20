import type { DragTab, DropTarget } from "./tabs.js";
import { TAB_REORDER_MS, tabIdsAfterMove } from "../../tab-reorder.js";
import { createDragSlot } from "./tab-drag-slot.js";
import type { Workspace } from "./tab-workspace.js";

/** A tab crossing the strip uses the same order calculation as a move. The slot is only temporary. */
export function createReorderPreview(
  workspace: Pick<Workspace, "titlebarStrip" | "panesEl" | "state" | "ops" | "strip" | "panes">,
  dragTab: DragTab,
) {
  const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-quint").trim() || "ease-out";
  const dragSlot = createDragSlot({ ms: TAB_REORDER_MS, ease });
  let reorderKey = "";
  const stripFor = (paneId: string) => {
    if (workspace.titlebarStrip && !workspace.titlebarStrip.hidden && workspace.titlebarStrip.dataset.chromePane === paneId)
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
    // A plugin's tab lands in its plugin's group, so the slot sits after its neighbour there; a whole group or a tab
    // from outside lands between groups, never inside one.
    const moving = workspace.state.panes.flatMap((pane) => pane.tabs).find((tab) => tab.id === dragTab.tabId)!;
    const manual = preview.groupId && destStrip.querySelector<HTMLElement>('[data-tab-group="' + CSS.escape(preview.groupId) + '"] .tab-group-pages');
    const loose = !manual && !dragTab.members && workspace.ops.isLoose(moving);
    const before =
      loose &&
      ids[at - 1] &&
      destStrip.querySelector<HTMLElement>(
        '[data-plugin-group="' + moving.plugin + '"] .tab-item[data-tab-id="' + ids[at - 1] + '"]:not(.is-tab-drag-source)',
      );
    let after =
      !before && ids[next] && destStrip.querySelector<HTMLElement>('.tab-item[data-tab-id="' + ids[next] + '"]:not(.is-tab-drag-source)');
    if (after && !loose && after.closest<HTMLElement>("[data-plugin-group]")) after = after.closest<HTMLElement>("[data-plugin-group]");
    const pad = destStrip.querySelector<HTMLElement>("[data-tab-scroll-pad]");
    reorderKey = key;
    // The dragged tab leaves its place, the old slot goes and the new one stands where the drop would land, in one move.
    const sourceStrip = sourceEl.closest<HTMLElement>("[data-tab-strip], [data-titlebar-tabs]");
    dragSlot.move([...new Set([destStrip, ...(sourceStrip ? [sourceStrip] : [])])], () => {
      sourceEl.classList.toggle("is-tab-drag-source", !copy);
      previous?.remove();
      if (manual) {
        // The next tab can belong to a different group, even when the insertion point is the same.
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
        event.clientX < box.left + box.width / 2 ? ids[0] : pane?.tabs[pane.tabs.findIndex((item) => item.id === ids.at(-1)) + 1]?.id;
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

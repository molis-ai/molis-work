import type { DropTarget } from "./tabs.js";
import { tabIdsAfterMove } from "../../tab-reorder.js";
import { splitDropEdge } from "../../tab-split-drop.js";
import type { Workspace } from "./tab-workspace.js";

/** Dragging a tab: the reorder slot, the drop preview, the drop target, and finishing a drag. */

export function createDrag(
  workspace: Pick<
    Workspace,
    | "titlebarStrip"
    | "panesEl"
    | "reorderKey"
    | "dragSlot"
    | "dragTab"
    | "state"
    | "ops"
    | "strip"
    | "paintResultPreview"
    | "dragDepths"
    | "root"
    | "panes"
  >,
) {
  const stripFor = (paneId: string) => {
    if (workspace.titlebarStrip && !workspace.titlebarStrip.hidden && workspace.titlebarStrip.dataset.chromePane === paneId)
      return workspace.titlebarStrip;
    return workspace.panesEl.querySelector<HTMLElement>('[data-tab-pane="' + paneId + '"] [data-tab-strip]');
  };
  const removeReorderSlot = () => {
    workspace.reorderKey = "";
    workspace.dragSlot.clear();
  };
  const hideDropPreview = () => {
    delete workspace.panesEl.dataset.splitDropPreview;
    workspace.panesEl.style.removeProperty("--split-preview-left");
    workspace.panesEl.style.removeProperty("--split-preview-top");
    workspace.panesEl.style.removeProperty("--split-preview-width");
    workspace.panesEl.style.removeProperty("--split-preview-height");
    document.querySelectorAll<HTMLElement>("[data-drop-preview]").forEach((node) => node.removeAttribute("data-drop-preview"));
    removeReorderSlot();
    document.querySelectorAll<HTMLElement>(".is-tab-drag-source").forEach((node) => node.classList.remove("is-tab-drag-source"));
    document.body.style.removeProperty("--tab-reorder-width");
  };
  const paintTabReorder = (target: DropTarget | null, copy: boolean) => {
    if (!target?.paneId || !workspace.dragTab) {
      removeReorderSlot();
      return;
    }
    const preview = tabIdsAfterMove(
      workspace.state,
      workspace.ops,
      workspace.dragTab.paneId,
      workspace.dragTab.tabId,
      target.paneId,
      target.beforeId,
      copy,
    );
    const destStrip = stripFor(preview.paneId);
    const tabEl = document.querySelector<HTMLElement>('.tab-item[data-tab-id="' + workspace.dragTab.tabId + '"]');
    const sourceEl = workspace.dragTab.members ? tabEl?.closest<HTMLElement>("[data-plugin-group]") : tabEl;
    if (!destStrip || !sourceEl) {
      removeReorderSlot();
      return;
    }
    const key = [preview.paneId, preview.ids.join(","), preview.movingId, copy ? "copy" : "move"].join("|");
    if (key === workspace.reorderKey) return;
    document.body.style.setProperty("--tab-reorder-width", workspace.dragTab.width + "px");
    const previous = document.querySelector<HTMLElement>("[data-tab-reorder-slot]");
    const slot = document.createElement("span");
    slot.dataset.tabReorderSlot = "";
    slot.setAttribute("aria-hidden", "true");
    slot.style.setProperty(
      "--plugin-color",
      sourceEl.closest<HTMLElement>(".tab-group")?.style.getPropertyValue("--group-color") ||
        sourceEl.style.getPropertyValue("--plugin-color") ||
        "var(--muted)",
    );
    if (workspace.dragTab.members) {
      slot.classList.add("is-group");
      slot.style.width = workspace.dragTab.width + "px";
    }
    const ids = preview.ids,
      at = ids.indexOf(preview.movingId);
    // A plugin tab copied where its plugin already has one only shows that plugin there: nothing lands on the strip.
    if (at < 0) {
      removeReorderSlot();
      return;
    }
    let next = at + 1;
    while (workspace.dragTab.members && workspace.dragTab.members.includes(ids[next])) next += 1;
    // A plugin's tab lands in its plugin's group, so the slot sits after its neighbour there; a whole group or a tab
    // from outside lands between groups, never inside one.
    const moving = workspace.state.panes.flatMap((pane) => pane.tabs).find((tab) => tab.id === workspace.dragTab!.tabId)!;
    const loose = !workspace.dragTab.members && workspace.ops.isLoose(moving);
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
    workspace.reorderKey = key;
    // The dragged tab leaves its place, the old slot goes and the new one stands where the drop would land, in one move.
    const sourceStrip = sourceEl.closest<HTMLElement>("[data-tab-strip], [data-titlebar-tabs]");
    workspace.dragSlot.move([...new Set([destStrip, ...(sourceStrip ? [sourceStrip] : [])])], () => {
      sourceEl.classList.toggle("is-tab-drag-source", !copy);
      previous?.remove();
      if (before) before.after(slot);
      else if (after) after.before(slot);
      else if (pad) pad.before(slot);
      else (destStrip.querySelector<HTMLElement>("[data-tab-scroll]") || destStrip).append(slot);
      workspace.strip.shareTabStrip(destStrip.querySelector<HTMLElement>("[data-tab-scroll]")!);
    });
  };
  const paintDropPreview = (target: DropTarget | null, copy: boolean) => {
    if (target?.edge) {
      removeReorderSlot();
      workspace.paintResultPreview(target, copy);
      return;
    }
    delete workspace.panesEl.dataset.splitDropPreview;
    paintTabReorder(target, copy);
  };
  const isCopyDrop = (event: DragEvent) => Boolean(event.altKey || document.body.dataset.tabDragCopy === "1");
  const finishDrag = () => {
    workspace.dragTab = null;
    workspace.dragDepths.clear();
    workspace.root.classList.remove("is-tab-dragging");
    document.body.classList.remove("is-tab-dragging");
    hideDropPreview();
    delete document.body.dataset.tabDragCopy;
  };
  const dropTarget = (event: DragEvent, surface: HTMLElement) => {
    const section = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-pane]");
    const paneId = section?.dataset.tabPane || surface.dataset.chromePane;
    let tab = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-id]");
    let edge = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-edge]")?.dataset.tabEdge || null;
    if (section && !(event.target as HTMLElement).closest<HTMLElement>(".tab-strip") && !workspace.panes.narrow()) {
      const body = section.querySelector<HTMLElement>("[data-tab-pane-body]");
      const rect = (body || section).getBoundingClientRect();
      const x = (event.clientX - rect.left) / Math.max(1, rect.width);
      const y = (event.clientY - rect.top) / Math.max(1, rect.height);
      edge ||= splitDropEdge(x, y);
    }
    if (tab && workspace.dragTab && tab.dataset.tabId === workspace.dragTab.tabId) tab = null;
    let beforeId = tab?.dataset.tabId;
    if (tab && event.clientX > tab.getBoundingClientRect().left + tab.getBoundingClientRect().width / 2) {
      const pane = workspace.panes.paneById(paneId!);
      beforeId = pane?.tabs[pane.tabs.findIndex((item) => item.id === beforeId) + 1]?.id;
    }
    const overStrip = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-strip], [data-titlebar-tabs]");
    if (overStrip && workspace.dragTab) {
      if (tab) workspace.dragTab.hoverBeforeId = beforeId;
      else beforeId = workspace.dragTab.hoverBeforeId;
    }
    if (workspace.dragTab?.members && tab) {
      // A whole group lands before or after another group, by which half of that group the pointer is over.
      const wrap = tab.closest<HTMLElement>(".tab-group"),
        box = (wrap || tab).getBoundingClientRect(),
        pane = workspace.panes.paneById(paneId!);
      const ids = wrap
        ? [...wrap.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].map((node) => node.dataset.tabId)
        : [tab.dataset.tabId];
      beforeId =
        event.clientX < box.left + box.width / 2 ? ids[0] : pane?.tabs[pane.tabs.findIndex((item) => item.id === ids.at(-1)) + 1]?.id;
      workspace.dragTab.hoverBeforeId = beforeId;
    }
    const groupWrap = !workspace.dragTab?.members && (event.target as HTMLElement).closest<HTMLElement>("[data-tab-group]");
    const groupId = groupWrap && !groupWrap.hasAttribute("data-pinned-group") ? groupWrap.dataset.tabGroup : null;
    if (groupId && !tab) {
      const pane = workspace.panes.paneById(paneId!);
      const members = pane?.tabs.filter((item) => item.groupId === groupId) || [];
      const last = members.at(-1);
      const lastIndex = pane?.tabs.findIndex((item) => item.id === last?.id);
      beforeId = lastIndex! >= 0 ? pane!.tabs[lastIndex! + 1]?.id : beforeId;
    }
    return { paneId, edge, beforeId, section, groupId };
  };
  return { finishDrag, paintDropPreview, isCopyDrop, dropTarget };
}

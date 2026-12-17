import { renderBar } from "./bar.js";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { closest } from "./dom.js";
import { saveSettings } from "./composer.js";
import { actionOrder } from "./model.js";
import type { ShelfPage } from "./types.js";

function dragStart(page: ShelfPage, event: Event): void {
  const wrap = closest(event, "[data-shelf-act-slot]");
  const transfer = (event as DragEvent).dataTransfer;
  if (!page.arranging || !wrap || !transfer) return;
  event.stopPropagation();
  page.dragSlot = wrap.dataset.shelfActSlot || "";
  page.dragRevision = page.snapshot.action_bar_revision;
  page.dragOrder = [...actionOrder(page)];
  wrap.dataset.dragging = "1";
  transfer.effectAllowed = "move";
  transfer.setData("application/x-shelf-action", page.dragSlot);
}

function dragOver(page: ShelfPage, event: Event): void {
  const transfer = (event as DragEvent).dataTransfer;
  if (!page.arranging || !page.dragSlot || !page.dragOrder || !transfer) return;
  event.preventDefault();
  event.stopPropagation();
  transfer.dropEffect = "move";
  const target = closest(event, "[data-shelf-act-slot]");
  const dragged = page.bar.querySelector<HTMLElement>('[data-dragging="1"]');
  if (!target || !dragged || target === dragged) return;
  const from = page.dragOrder.indexOf(page.dragSlot);
  const to = page.dragOrder.indexOf(target.dataset.shelfActSlot ?? "");
  if (from < 0 || to < 0 || from === to) return;
  page.dragOrder.splice(to, 0, ...page.dragOrder.splice(from, 1));
  const list = target.parentElement!;
  window.molisReflow!(list, () => list.insertBefore(dragged, from < to ? target.nextSibling : target));
}

async function drop(page: ShelfPage, event: Event): Promise<void> {
  if (!page.arranging || !page.dragSlot || !page.dragOrder) return;
  event.preventDefault();
  event.stopPropagation();
  const order = page.dragOrder;
  page.dragSlot = "";
  page.dragOrder = null;
  try {
    await saveSettings(page, { action_order: order }, page.dragRevision);
  } catch (error) {
    if (!page.lifetime.alive) return;
    if (!isAbort(error)) page.stickyHint = { error };
  }
  renderBar(page, page.lastBarKind);
}

/** Dragging the bar's actions into a new order while arranging. */
export function installArrange(page: ShelfPage): void {
  const { lifetime, bar } = page;
  lifetime.listen(bar, "dragstart", (event) => dragStart(page, event));
  lifetime.listen(bar, "dragover", (event) => dragOver(page, event));
  lifetime.listen(bar, "drop", (event) => drop(page, event));
  lifetime.listen(bar, "dragend", () => {
    if (!page.dragSlot) return;
    page.dragSlot = "";
    page.dragOrder = null;
    renderBar(page, page.lastBarKind);
  });
}

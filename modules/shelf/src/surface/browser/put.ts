import { SURFACE_PUT_EVENT, type SurfacePut } from "@molis-ai/molis-work-contracts/services/contextual";
import { closest } from "./dom.js";
import { batch, isChildPreview, type Item, type ShelfPage } from "./model.js";
import { flushEdit } from "./preview.js";

/** The buttons that do what a drag of the rows does: all that are picked to the Assistant, the open one into the page beside, or wherever is chosen. */
export async function putClick(page: ShelfPage, event: Event): Promise<boolean> {
  const button = closest(event, "[data-shelf-put]"), to = button?.dataset.shelfPut;
  if (!button) return false;
  event.preventDefault();
  const items: Item[] = to === "assistant" || to === "batch" ? batch(page) : page.selected ? [page.selected] : [];
  if (!items.length || isChildPreview(page)) return true;
  // What is being written goes along. One that could not be kept says so in the editor, and nothing goes.
  try { await flushEdit(page); } catch { return true; }
  if (!page.lifetime.alive) return true;
  const detail: SurfacePut = { items: items.map(({ item_id: id, name: title }) => ({ id, title })), ...(to === "assistant" || to === "page" ? { to } : {}) };
  button.dispatchEvent(new CustomEvent(SURFACE_PUT_EVENT, { bubbles: true, detail }));
  return true;
}

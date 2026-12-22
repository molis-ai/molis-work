/**
 * The merges a store runs on a save (roadmap item 75), for a page folding what was saved back into what it shows: whole items
 * (`mergeUnseenItems`) and the marks on another place's edit that follow the person's later typing (`liveMarks`). Nothing of
 * Node, so a page bundle takes it; it is its own subpath because `/browser` stays a leaf with no import.
 */
import { mergeUnseenItems, sameItemOrder, type ItemMergeInput, type StampedItem } from "./item-merge.js";
export { itemsForSave, mergeUnseenItems, sameItemOrder, type StampedItem } from "./item-merge.js";
export { liveMarks, type OtherEditMark } from "./item-merge.js";

/**
 * Fold a save receipt into an open editor. Keep edits made since sending, including removals.
 * Unless the person rearranged the list in the meantime, the receipt owns its order.
 */
export function itemsAfterSave<T extends StampedItem>(sent: readonly T[], input: ItemMergeInput<T>): readonly T[] {
  const { server, body } = input;
  const useSavedOrder = sameItemOrder(sent, body);
  if (useSavedOrder && input.edited?.size === 0) return server;
  const sentIds = new Set(sent.map(item => item.id)), live = new Set(body.map(item => item.id));
  const { items } = mergeUnseenItems({ ...input, server: server.filter(item => !sentIds.has(item.id) || live.has(item.id)) });
  if (!useSavedOrder) return items;
  const order = new Map(server.map((item, i) => [item.id, i]));
  return items.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
}

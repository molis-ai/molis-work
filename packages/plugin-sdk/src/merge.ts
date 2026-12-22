/**
 * The merges a store runs on a save (roadmap item 75), for a page folding what was saved back into what it shows: whole items
 * (`mergeUnseenItems`) and the marks on another place's edit that follow the person's later typing (`liveMarks`). Nothing of
 * Node, so a page bundle takes it; it is its own subpath because `/browser` stays a leaf with no import. A store takes
 * `mergeWritten` from here too.
 */
import { mergeLines, mergeUnseenItems, sameItemOrder, type ItemMergeInput, type StampedItem } from "./item-merge.js";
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

/**
 * The list with a removed item back at its place: after the nearest of the items that stood before it (`before`, in their order) and
 * are still there. A list that already has the item stays as it is.
 */
export function withItemBack<T extends { readonly id?: string }>(items: readonly T[], item: T, before: readonly string[]): T[] {
  if (items.some(other => other.id === item.id)) return [...items];
  const near = [...before].reverse().find(id => items.some(other => other.id === id));
  const at = near === undefined ? -1 : items.findIndex(other => other.id === near);
  return [...items.slice(0, at + 1), item, ...items.slice(at + 1)];
}

/**
 * `mergeLines` for a text written in a text area, as the whole text to keep: lines both sides changed stay twice, the person's
 * first. A text area holds every line break as "\n" whatever the stored text uses, so breaks do not count as a change, and a side
 * the other did not touch comes back exactly as it was given.
 */
export function mergeWritten({ base, mine, theirs }: { readonly base: string; readonly mine: string; readonly theirs: string }): string {
  const lines = (text: string) => text.replace(/\r\n?/gu, "\n");
  if (lines(theirs) === lines(base)) return mine;
  if (lines(mine) === lines(base)) return theirs;
  return mergeLines({ base: lines(base), mine: lines(mine), theirs: lines(theirs) }).text;
}

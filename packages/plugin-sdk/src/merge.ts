/**
 * The merges a store runs on a save (roadmap item 75), for a page folding what was saved back into what it shows: whole items
 * (`mergeUnseenItems`) and the marks on another place's edit that follow the person's later typing (`liveMarks`). Nothing of
 * Node, so a page bundle takes it; it is its own subpath because `/browser` stays a leaf with no import.
 */
export { itemsForSave, mergeUnseenItems, type StampedItem } from "./item-merge.js";
export { liveMarks, type OtherEditMark } from "./line-merge.js";

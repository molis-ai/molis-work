/** How the right column is laid out for the room there is (decision 101): pure, so the rule can be read and tested on its own. */

/** A block folded to its name, the least an open one is given, the space between two, and the column's own width. */
export const SIDE_HEAD = 46,
  SIDE_BLOCK_MIN = 230,
  SIDE_GAP = 10,
  SIDE_MIN = 288;

/** The widest the column may be: the work always keeps more than half of the window. */
export const sideMax = (windowWidth: number) => Math.max(SIDE_MIN, Math.floor(windowWidth * 0.45));
/** The width the person dragged it to, else the page's own: narrower in a window that has less to give. */
export const sideWidth = (windowWidth: number, dragged: number | null) =>
  Math.min(sideMax(windowWidth), Math.max(SIDE_MIN, dragged ?? (windowWidth < 1120 ? SIDE_MIN : 320)));

/**
 * Which open blocks are folded to their names because the column cannot hold them all: the one untouched longest goes first, the
 * one in front never. A fold made here is not the person's: it comes undone as soon as there is room again.
 */
export function foldForRoom(blocks: readonly { id: string; folded?: boolean }[], recent: readonly string[], room: number): Set<string> {
  const folds = new Set<string>();
  const needed = () =>
    blocks.reduce((sum, block) => sum + (block.folded || folds.has(block.id) ? SIDE_HEAD : SIDE_BLOCK_MIN), SIDE_GAP * (blocks.length - 1));
  const byAge = [...blocks].sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id));
  for (const block of byAge.slice(0, -1)) {
    if (needed() <= room) break;
    if (!block.folded) folds.add(block.id);
  }
  return folds;
}

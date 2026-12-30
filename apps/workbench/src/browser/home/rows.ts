import type { HomeBlockWidth } from "@molis-ai/molis-work-contracts/services/home-blocks";
import { HOME_WIDTHS } from "./layout.js";

// The rows of the home and what a move or a new width makes of them. A block only says how many of six columns it takes; the grid makes the
// rows. What the person moves therefore also settles its neighbours: a row that was full is full again after, and nothing slips into a gap
// they did not make. Nothing here draws.

export interface Placed { id: string; width: HomeBlockWidth }
/** Where the pointer asks the carried cell to stand: beside a cell, on its row, or on a row of its own above or below that one. */
export interface Spot { of: string; side: "before" | "after" | "above" | "below" }
export interface Box { id: string; left: number; top: number; width: number; height: number }

const WHOLE = 6, MOST = 3;
const sum = (row: readonly Placed[]) => row.reduce((columns, cell) => columns + cell.width, 0);
const holds = (row: readonly Placed[], id: string) => row.some(cell => cell.id === id);
/** The width that shares these columns evenly, where there is one. */
const even = (cells: number, columns: number): HomeBlockWidth | undefined => HOME_WIDTHS.find(width => width * cells === columns);
const all = (row: readonly Placed[], width: HomeBlockWidth) => row.map(cell => ({ ...cell, width }));
/** The row taking the whole of its width, shared evenly. */
const filled = (row: readonly Placed[]): Placed[] => sum(row) < WHOLE && row.length ? all(row, even(row.length, WHOLE) ?? row[0]!.width) : [...row];

/** The rows the grid makes: one cell after another, and a new row where the next does not fit. */
export function rowsOf(cells: readonly Placed[]): Placed[][] {
  const rows: Placed[][] = [];
  for (const cell of cells) {
    const row = rows.at(-1);
    if (row && sum(row) + cell.width <= WHOLE) row.push(cell); else rows.push([cell]);
  }
  return rows;
}

/** Rows that were full and lost a cell to the one before them close up. */
function flowed(cells: readonly Placed[], full: ReadonlySet<string>): Placed[] {
  let next = [...cells];
  for (let left = next.length; left; left--) {
    const open = rowsOf(next).find(row => sum(row) < WHOLE && row.every(cell => full.has(cell.id)));
    if (!open) break;
    const closed = new Map(filled(open).map(cell => [cell.id, cell]));
    next = next.map(cell => closed.get(cell.id) ?? cell);
  }
  return next;
}
const inFullRows = (rows: readonly Placed[][]) => new Set(rows.filter(row => sum(row) === WHOLE).flat().map(cell => cell.id));

/** A row with one more on it. Widths that fit together stay; else the one that has the room to give makes way for the other. */
function joined(row: readonly Placed[], me: Placed, at: number): Placed[] {
  const total = sum(row), put = (cells: readonly Placed[], width: HomeBlockWidth) => [...cells.slice(0, at), { ...me, width }, ...cells.slice(at)];
  if (total + me.width <= WHOLE) return put(row, me.width);
  const rest = even(1, WHOLE - total);
  if (rest) return me.width === WHOLE || row.length > 1 ? put(row, rest) : put(all(row, 3), 3);
  if (row.length === 1 && me.width < WHOLE) return put(all(row, even(1, WHOLE - me.width)!), me.width);
  const share = even(row.length + 1, WHOLE)!;
  return put(all(row, share), share);
}

/** The cells after `me` was put there; one that is not on the page yet is added to it. `wide` is whether the page has rows at all. */
export function moved(cells: readonly Placed[], me: Placed, { of, side }: Spot, wide = true): Placed[] {
  if (of === me.id && (!wide || side === "before" || side === "after")) return [...cells];
  const rows = rowsOf(cells), before = side === "before" || side === "above";
  if (!wide) {
    const rest = cells.filter(cell => cell.id !== me.id), at = rest.findIndex(cell => cell.id === of) + (before ? 0 : 1);
    return flowed([...rest.slice(0, at), me, ...rest.slice(at)], inFullRows(rows));
  }
  const from = rows.findIndex(row => holds(row, me.id)), at = rows.findIndex(row => holds(row, of));
  if (at < 0) return [...cells];
  const left = from < 0 ? [] : rows[from]!.filter(cell => cell.id !== me.id), own = side === "above" || side === "below";
  const place = (row: readonly Placed[]) => row.findIndex(cell => cell.id === of) + (before ? 0 : 1);
  if (from === at && !own) { left.splice(place(left), 0, me); rows[at] = left; return rows.flat(); }
  // The row it leaves takes up the room. Out of a shared row onto one of its own, it takes the whole of it.
  if (from >= 0) rows[from] = sum(rows[from]!) === WHOLE ? filled(left) : left;
  if (own) rows.splice(before ? at : at + 1, 0, [left.length ? { ...me, width: WHOLE } : me]);
  else rows[at] = joined(rows[at]!, me, place(rows[at]!));
  const next = rows.filter(row => row.length);
  // The grid knows no end of a row: one left open would take in the first of the next.
  return next.flatMap((row, index) => next[index + 1] && sum(row) + next[index + 1]![0]!.width <= WHOLE ? filled(row) : row);
}

/** The cells after one was taken off the page: the row it stood on takes up the room. */
export function without(cells: readonly Placed[], id: string): Placed[] {
  const rows = rowsOf(cells);
  return flowed(cells.filter(cell => cell.id !== id), inFullRows(rows));
}

/** The cells with others put before one of them, or last; a row they part closes up on either side. */
export function inserted(cells: readonly Placed[], added: readonly Placed[], before: string | null): Placed[] {
  const at = before === null ? -1 : cells.findIndex(cell => cell.id === before), place = at < 0 ? cells.length : at;
  return flowed([...cells.slice(0, place), ...added, ...cells.slice(place)], inFullRows(rowsOf(cells)));
}

/** How many of these can share the columns, from the first on. */
function sharing(cells: readonly Placed[], columns: number): [stay: Placed[], go: Placed[]] {
  let count = cells.length;
  while (count && !even(count, columns)) count--;
  return [count ? all(cells.slice(0, count), even(count, columns)!) : [], cells.slice(count)];
}

/** The cells after one was given another width: those on its row share what is left, and one that no longer fits stands on the next. */
export function resized(cells: readonly Placed[], id: string, width: HomeBlockWidth): Placed[] {
  const rows = rowsOf(cells), at = rows.findIndex(row => holds(row, id)), row = rows[at];
  if (!row) return [...cells];
  const place = row.findIndex(cell => cell.id === id), me = { ...row[place]!, width }, over: Placed[][] = [], after = row.slice(place + 1);
  let before = row.slice(0, place);
  if (sum(before) + width > WHOLE) {
    const share = even(before.length, WHOLE - width);
    if (share) before = all(before, share); else { over.push(filled(before)); before = []; }
  }
  const room = WHOLE - width - sum(before);
  const fits = sum(after) === room || sum(after) < room && sum(row) < WHOLE;
  const [stay, go] = fits ? [after, []] : sharing(after, room);
  const next = [...rows.slice(0, at), ...over, [...before, me, ...stay], ...go.length ? [filled(go)] : [], ...rows.slice(at + 1)];
  return flowed(next.flat(), inFullRows(next));
}

/** What the next one is after it, for an arrangement saved as an order. */
export const nextAfter = (cells: readonly Placed[], id: string): string | null => cells[cells.findIndex(cell => cell.id === id) + 1]?.id ?? null;
export const sameCells = (a: readonly Placed[], b: readonly Placed[]) => a.length === b.length && a.every((cell, index) => cell.id === b[index]!.id && cell.width === b[index]!.width);
/** The widths that are not what they were. */
export const changedWidths = (before: readonly Placed[], after: readonly Placed[]): Record<string, HomeBlockWidth> =>
  Object.fromEntries(after.filter(cell => before.find(was => was.id === cell.id)?.width !== cell.width).map(cell => [cell.id, cell.width]));

/**
 * Where the pointer asks the carried cell to stand, read off the page as it is shown now: `boxes` are the cells and, under the carried one's
 * own id, the place kept for it. Near the side of a cell it is beside it; elsewhere above or below the row. In the margin, where the grip is,
 * only up and down count, so a cell drawn straight down never ends up beside another. `null` leaves it where it is.
 */
export function spotAt(boxes: readonly Box[], carried: string, x: number, y: number, wide: boolean): Spot | null {
  const kept = boxes.find(box => box.id === carried);
  if (kept && x >= kept.left - 28 && x <= kept.left + kept.width + 4 && y >= kept.top - 6 && y <= kept.top + kept.height + 6) return null;
  const rows = new Map<number, Box[]>();
  for (const box of boxes) {
    const top = [...rows.keys()].find(line => Math.abs(line - box.top) < 2) ?? box.top;
    rows.set(top, [...rows.get(top) ?? [], box]);
  }
  const lines = [...rows.values()].flatMap(line => {
    const others = line.filter(box => box.id !== carried).sort((a, b) => a.left - b.left);
    return others.length ? [{ others, mine: others.length < line.length, top: others[0]!.top, bottom: Math.max(...others.map(box => box.top + box.height)) }] : [];
  });
  const away = ({ top, bottom }: { top: number; bottom: number }) => Math.max(top - y, y - bottom, 0);
  const line = lines.sort((a, b) => away(a) - away(b) || a.top - b.top)[0];
  if (!line) return null;
  const { others, mine, top, bottom } = line, rim = Math.min(28, (bottom - top) / 4);
  // On a shared row its place goes down as far as the row does, so standing beside a higher one it is not lost below its own foot.
  if (mine && kept && x >= kept.left - 28 && x <= kept.left + kept.width + 4 && y > top + rim && y < bottom - rim) return null;
  if (wide && x >= others[0]!.left + 12 - (mine ? 40 : 0) && y > top + rim && y < bottom - rim) {
    const near = (box: Box) => Math.max(box.left - x, x - box.left - box.width, 0);
    const box = [...others].sort((a, b) => near(a) - near(b))[0]!, edge = mine ? box.width / 2 : Math.min(box.width * 0.3, 160);
    if (mine || others.length < MOST) {
      if (x < box.left + edge) return { of: box.id, side: "before" };
      if (x > box.left + box.width - edge) return { of: box.id, side: "after" };
    }
  }
  return { of: others[0]!.id, side: y < (top + bottom) / 2 ? "above" : "below" };
}

/** The width of six columns nearest to where the edge was let go. */
export const widthAt = (dragged: number, whole: number): HomeBlockWidth =>
  HOME_WIDTHS.reduce((best, width) => Math.abs(whole * width / WHOLE - dragged) < Math.abs(whole * best / WHOLE - dragged) ? width : best);

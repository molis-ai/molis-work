import assert from "node:assert/strict";
import test from "node:test";
import type { HomeBlockWidth } from "@molis-ai/molis-work-contracts/services/home-blocks";
import { changedWidths, inserted, moved, nextAfter, resized, rowsOf, spotAt, widthAt, without, type Box, type Placed, type Spot } from "../apps/workbench/src/browser/home/rows.js";

// The rows of the home (121-3): what a move, a new width or a block that goes makes of the ones beside it.

/** `"a3 b3 | c6"` and back: the bar is only for reading, the grid makes the rows. */
const cells = (line: string): Placed[] => line.split(/[ |]+/u).map(word => ({ id: word[0]!, width: Number(word.slice(1)) as HomeBlockWidth }));
const said = (all: readonly Placed[]) => rowsOf(all).map(row => row.map(cell => cell.id + cell.width).join(" ")).join(" | ");
const put = (line: string, me: string, of: string, side: Spot["side"], wide = true) => { const all = cells(line); return said(moved(all, all.find(cell => cell.id === me)!, { of, side }, wide)); };
const wider = (line: string, id: string, width: HomeBlockWidth) => said(resized(cells(line), id, width));

test("a block put beside another shares its row, and the row it left is full again", () => {
  assert.equal(put("a6 b6 c6", "c", "a", "before"), "c3 a3 | b6", "two whole rows take half each");
  assert.equal(put("a6 b6 c6", "c", "a", "after"), "a3 c3 | b6");
  assert.equal(put("a6 | b3 c3", "c", "a", "after"), "a3 c3 | b6", "what stood beside it has the row to itself");
  assert.equal(put("a4 b2 | c6", "c", "b", "before"), "a2 c2 b2", "three share evenly");
  assert.equal(put("a4 b2 | c3 d3", "a", "d", "after"), "b6 | c2 d2 a2");
  assert.equal(put("a2 b2 c2 | d6", "b", "d", "after"), "a3 c3 | d4 b2", "one the person made small stays small beside a whole row");
  assert.equal(put("a4 | b6", "b", "a", "after"), "a4 b2", "a whole row fits itself into the room that was open");
  assert.equal(put("a2 | b6 | c2", "c", "a", "after"), "a2 c2 | b6", "widths that fit together stay as they were given");
});

test("a block moves along its row, out of it, and past other rows without breaking them", () => {
  assert.equal(put("a4 b2 | c6", "b", "a", "before"), "b2 a4 | c6");
  assert.equal(put("a2 b2 c2", "a", "c", "after"), "b2 c2 a2");
  assert.equal(put("a3 b3 | c6", "b", "a", "above"), "b6 | a6 | c6", "out of a shared row it takes a whole one");
  assert.equal(put("a3 b3 | c6", "c", "a", "above"), "c6 | a3 b3");
  assert.equal(put("a6 | b3 c3 | d6", "d", "c", "above"), "a6 | d6 | b3 c3", "the row stays one, whichever of its cells it is told by");
  assert.equal(put("a3 | b6 | c6", "a", "b", "below"), "b6 | a3 | c6", "one alone on its row keeps the width it was given");
  assert.equal(put("a3 | b6 | c3 d3", "a", "c", "above"), "b6 | a6 | c3 d3", "but does not take in a cell of the next row");
  assert.equal(put("a6 b6 c6", "b", "b", "after"), "a6 | b6 | c6");
});

test("on a page of one column a block only changes its place, and the rows it parts are whole again where there is room for them", () => {
  assert.equal(put("a3 b3 | c6", "c", "a", "after", false), "a6 | c6 | b6");
  assert.equal(put("a6 | b6 | c6", "c", "a", "above", false), "c6 | a6 | b6");
});

test("the edge between two blocks gives to one what it takes from the other", () => {
  assert.equal(wider("a3 b3 | c6", "a", 4), "a4 b2 | c6");
  assert.equal(wider("a3 b3 | c6", "a", 2), "a2 b4 | c6");
  assert.equal(wider("a3 b3 | c6", "a", 6), "a6 | b6 | c6", "with no room left the other has the next row");
  assert.equal(wider("a2 b2 c2 | d6", "a", 3), "a3 b3 | c6 | d6");
  assert.equal(wider("a2 b2 c2 | d6", "b", 2), "a2 b2 c2 | d6");
  assert.equal(wider("a2 b2 c2", "b", 4), "a2 b4 | c6");
  assert.equal(wider("a3 b3 | c6", "b", 2), "a3 b2 | c6", "the last on a row leaves room open at its end");
  assert.equal(wider("a6 | b6", "a", 3), "a3 | b6");
  assert.equal(wider("a6 | b3 c3", "a", 3), "a3 b3 | c6", "one that moves up into the room leaves no gap behind");
  assert.equal(wider("a6", "gone", 3), "a6");
});

test("a row closes up when one of its blocks goes, and opens for what is added", () => {
  assert.equal(said(without(cells("a3 b3 | c6"), "a")), "b6 | c6");
  assert.equal(said(without(cells("a2 b2 c2"), "b")), "a3 c3");
  assert.equal(said(without(cells("a3 | b6"), "b")), "a3", "a gap the person left is theirs");
  assert.equal(said(inserted(cells("a3 b3 | c6"), cells("x6"), "b")), "a6 | x6 | b6 | c6");
  assert.equal(said(inserted(cells("a3 b3"), cells("x3 y3"), null)), "a3 b3 | x3 y3");
});

test("no move, whatever it is, leaves a full page with a gap in it", () => {
  const shapes = ["a6 b6 c6 d6", "a3 b3 c6 d6", "a2 b2 c2 d6", "a4 b2 c3 d3", "a6 b2 c4 d6", "a3 b3 c2 d4"];
  for (const shape of shapes) for (const me of "abcd") for (const of of "abcd") for (const side of ["before", "after", "above", "below"] as const) {
    if (me === of) continue;
    const start = cells(shape), row = rowsOf(start).find(held => held.some(cell => cell.id === of))!;
    if ((side === "before" || side === "after") && row.length === 3 && !row.some(cell => cell.id === me)) continue;
    const next = moved(start, start.find(cell => cell.id === me)!, { of, side });
    assert.deepEqual(next.map(cell => cell.id).sort(), ["a", "b", "c", "d"]);
    for (const held of rowsOf(next)) assert.equal(held.reduce((columns, cell) => columns + cell.width, 0), 6, `${shape}: ${me} ${side} ${of} makes ${said(next)}`);
  }
});

test("a move is saved as the one it stands before and the widths that changed", () => {
  const before = cells("a6 b6 c6"), after = moved(before, before[2]!, { of: "a", side: "after" });
  assert.equal(nextAfter(after, "c"), "b");
  assert.equal(nextAfter(after, "b"), null);
  assert.deepEqual(changedWidths(before, after), { a: 3, c: 3 });
});

test("the pointer says where: beside a cell near its sides, above or below its row elsewhere, and only up and down in the margin", () => {
  const box = (id: string, left: number, top: number, width: number, height: number): Box => ({ id, left, top, width, height });
  const page = [box("a", 0, 0, 600, 200), box("b", 0, 230, 290, 200), box("c", 310, 230, 290, 200), box("x", 0, 460, 600, 100)];
  const at = (x: number, y: number, wide = true) => { const spot = spotAt(page, "x", x, y, wide); return spot && spot.side + " " + spot.of; };
  assert.deepEqual([at(60, 100), at(560, 100), at(300, 60), at(300, 140)], ["before a", "after a", "above a", "below a"]);
  assert.deepEqual([at(300, 6), at(560, 196)], ["above a", "below a"], "near its top and its foot it is the row that counts");
  assert.deepEqual([at(-17, 60), at(-17, 150), at(-17, 300)], ["above a", "below a", "above b"], "drawn straight down by the grip");
  assert.deepEqual([at(270, 330), at(330, 330)], ["after b", "before c"]);
  assert.equal(at(300, 510), null, "over its own place it stays");
  assert.equal(at(560, 90, false), "above a", "a narrow page has rows of one");
  const own = [box("a", 0, 0, 290, 200), box("x", 310, 0, 290, 200), box("b", 0, 230, 600, 100)];
  assert.deepEqual(spotAt(own, "x", 100, 100, true), { of: "a", side: "before" }, "along its own row it changes places half way over the other");
  assert.equal(spotAt([page[0]!], "a", 900, 900, true), null, "the only one has nowhere else to go");
  assert.deepEqual([190, 260, 420, 590].map(width => widthAt(width, 600)), [2, 3, 4, 6]);
});

/** The page as the grid lays it out: six columns of 880px, every cell as high as it is, the kept place as high as what it is kept for. */
function laidOut(all: readonly Placed[], heights: Readonly<Record<string, number>>, wide = true): Box[] {
  const column = (880 - 5 * 32) / 6, boxes: Box[] = [];
  let top = 0;
  for (const row of wide ? rowsOf(all) : all.map(cell => [{ ...cell, width: 6 as const }])) {
    let left = 0;
    for (const cell of row) { const width = cell.width * column + (cell.width - 1) * 32; boxes.push({ id: cell.id, left, top, width, height: heights[cell.id]! }); left += width + 32; }
    top += Math.max(...row.map(cell => heights[cell.id]!)) + 34;
  }
  return boxes;
}

test("the page does not change its mind under a hand that keeps still: where a cell was asked to stand it is asked to stay", () => {
  const heights = { a: 60, b: 110, c: 250, d: 240, e: 420, x: 90 }, restless: string[] = [];
  for (const shape of ["a6 b4 x2 c3 d3 e6", "x6 a6 b6 c6 d6", "a2 b2 x2 c6 d4 e2", "a3 x3 b6 c2 d2 e2", "e6 x6 a6 c3 b3", "a4 | x6 | b3 c3"]) for (const wide of [true, false]) {
    const start = cells(shape), me = start.find(cell => cell.id === "x")!, foot = Math.max(...laidOut(start, heights, wide).map(box => box.top + box.height)) + 40;
    for (let y = -20; y < foot; y += 11) for (let x = -20; x < 900; x += 17) {
      let now: readonly Placed[] = start;
      const passed = [said(start)];
      for (let looks = 0; looks < 6; looks++) {
        const spot = spotAt(laidOut(now, heights, wide), "x", x, y, wide), next = spot ? moved(start, me, spot, wide) : now;
        if (said(next) === passed.at(-1)) break;
        passed.push(said(next)); now = next;
      }
      if (new Set(passed).size !== passed.length || passed.length > 3) restless.push(`${shape}${wide ? "" : " narrow"} at ${x},${y}: ${passed.join("  →  ")}`);
    }
  }
  assert.equal(restless.length, 0, `${restless.length}\n${restless.slice(0, 12).join("\n")}`);
});

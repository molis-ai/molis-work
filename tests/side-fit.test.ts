import assert from "node:assert/strict";
import test from "node:test";
import { foldForRoom, sideMax, sideWidth, SIDE_BLOCK_MIN, SIDE_GAP, SIDE_HEAD, SIDE_MIN } from "../apps/workbench/src/browser/shell/pane-messages.js";

const block = (id: string, folded = false) => ({ id, folded });

test("the block untouched longest folds first, and only as many as the column lacks room for", () => {
  const blocks = [block("shelf"), block("browser"), block("talk")], recent = ["talk", "shelf", "browser"];
  const three = SIDE_BLOCK_MIN * 3 + SIDE_GAP * 2, two = SIDE_HEAD + SIDE_BLOCK_MIN * 2 + SIDE_GAP * 2;
  assert.deepEqual([...foldForRoom(blocks, recent, three)], [], "they all fit");
  assert.deepEqual([...foldForRoom(blocks, recent, three - 1)], ["talk"], "one point short folds the oldest alone");
  assert.deepEqual([...foldForRoom(blocks, recent, two - 1)], ["talk", "shelf"]);
  assert.deepEqual([...foldForRoom(blocks, recent, 0)], ["talk", "shelf"], "the one in front stays open however short the column");
});

test("what the person folded already counts as folded and is not folded again for them", () => {
  const blocks = [block("shelf", true), block("browser"), block("talk")], recent = ["shelf", "browser", "talk"];
  assert.deepEqual([...foldForRoom(blocks, recent, SIDE_HEAD + SIDE_BLOCK_MIN * 2 + SIDE_GAP * 2)], []);
  assert.deepEqual([...foldForRoom(blocks, recent, SIDE_HEAD + SIDE_BLOCK_MIN + SIDE_GAP)], ["browser"]);
});

test("the column is as wide as it was dragged, inside what the window can give", () => {
  assert.equal(sideWidth(1440, null), 320);
  assert.equal(sideWidth(1024, null), SIDE_MIN, "a narrower window starts with the least");
  assert.equal(sideWidth(1440, 420), 420);
  assert.equal(sideWidth(1440, 2000), sideMax(1440));
  assert.ok(sideMax(1440) < 720, "the work keeps more than half");
  assert.equal(sideWidth(1440, 100), SIDE_MIN);
});

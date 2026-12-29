import assert from "node:assert/strict";
import test from "node:test";
import { duplicateFileBlock, foldForRoom, sideMax, sideMin, sideWidth, SIDE_BLOCK_MIN, SIDE_GAP, SIDE_HEAD } from "../apps/workbench/src/browser/shell/pane-messages.js";

const block = (id: string, folded = false) => ({ id, folded });

test("two views share a detail only after the right owner selects the same record", () => {
  const files = { ...block("a"), itemId: "files", plugin: "" };
  const owner = { ...block("b"), itemId: "source-view", plugin: "source" };
  const other = { ...block("c"), itemId: "second-view", plugin: "second" };
  const blocks = [files, owner, other], target = { surface: "source", id: "deck" };
  const recent = ["c", "a", "b"];
  const find = (value?: string) => duplicateFileBlock(blocks, recent, target, key => key === other.itemId ? "deck" : value);
  assert.equal(find(), undefined);
  assert.equal(find("another"), undefined);
  assert.equal(find("deck"), files.id);
  const room = SIDE_HEAD + SIDE_BLOCK_MIN * 2 + SIDE_GAP * 2;
  assert.deepEqual([...foldForRoom(blocks, recent, room, find("deck"))], [files.id], "the unrelated tool still fits");
  recent.reverse();
  assert.equal(find("deck"), owner.id, "switching back swaps the detail");
  owner.folded = true;
  assert.equal(find("deck"), undefined);
});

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

test("the workbench follows the visible tools until the person sizes it", () => {
  assert.equal(sideWidth(1180, null, 209), 209);
  assert.equal(sideWidth(1440, null, 244), 244);
  assert.equal(sideWidth(800, null, 139), 139);
  assert.equal(sideWidth(1440, 256, 244), 256);
  assert.equal(sideWidth(1180, 256, 209), 256);
  assert.equal(sideWidth(1440, 420, 209), 420);
  assert.equal(sideWidth(1440, 2000, 209), sideMax(1440));
  assert.ok(sideMax(1440) < 720, "the work keeps more than half");
  assert.equal(sideWidth(1440, 100, 209), sideMin(209));
});

test("a protected area temporarily gets reading room without replacing the automatic or manual preference", () => {
  assert.equal(sideWidth(1440, null, 244, true), 320);
  assert.equal(sideWidth(1440, null, 244, false), 244);
  assert.equal(sideWidth(1440, 256, 244, true), 320);
  assert.equal(sideWidth(1440, 256, 244, false), 256);
  assert.equal(sideWidth(1440, 420, 244, true), 420);
});

test("without the project tool strip the original reading widths still apply", () => {
  assert.equal(sideWidth(1440, null, null), 320);
  assert.equal(sideWidth(1024, null, null), 288);
  assert.equal(sideWidth(1440, 420, null), 420);
  assert.equal(sideWidth(1440, 100, null), 288);
});

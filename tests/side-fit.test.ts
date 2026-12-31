import assert from "node:assert/strict";
import test from "node:test";
import { sideMax, sideMin, sideWidth } from "../apps/workbench/src/browser/shell/pane-messages.js";

test("the desktop panel has its own reading width at every tool capacity", () => {
  for (const width of [761, 800, 1180, 1440, 1920]) {
    assert.equal(sideWidth(width, null, true), 320);
    assert.equal(sideWidth(width, 256, true), 256);
    assert.equal(sideWidth(width, 100, true), 209);
    assert.equal(sideWidth(width, 2000, true), Math.floor(width / 2));
  }
  assert.equal(sideMax(1440), 720);
  assert.equal(sideMin(true), 209);
});

test("a protected area temporarily gets reading room without replacing the automatic or manual preference", () => {
  assert.equal(sideWidth(1440, null, true, true), 320);
  assert.equal(sideWidth(1440, null, true, false), 320);
  assert.equal(sideWidth(1440, 256, true, true), 320);
  assert.equal(sideWidth(1440, 256, true, false), 256);
  assert.equal(sideWidth(1440, 420, true, true), 420);
});

test("a view AI came to work in takes half the window, and a width the person set stays theirs", () => {
  for (const [width, half] of [[761, 380], [1024, 512], [1440, 720], [1920, 960]] as const) assert.equal(sideWidth(width, null, true, false, true), half);
  assert.equal(sideWidth(1440, 360, true, false, true), 360);
});

test("without the project tool strip the original reading widths still apply", () => {
  assert.equal(sideWidth(1440, null, false), 320);
  assert.equal(sideWidth(1024, null, false), 288);
  assert.equal(sideWidth(1440, 420, false), 420);
  assert.equal(sideWidth(1440, 100, false), 288);
});

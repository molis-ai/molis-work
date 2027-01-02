import assert from "node:assert/strict";
import test from "node:test";
import { accountReloadHref, syncDetailsHref } from "../apps/workbench/src/browser/account-desktop-nav.js";

test("a native window's sync row carries the desktop recovery flag; a browser's does not (D6-01)", () => {
  assert.equal(syncDetailsHref("http://localhost:7788", true), "/settings/sync?desktop=1");
  assert.equal(syncDetailsHref("http://localhost:7788", false), "/settings/sync");
});

test("a finished login reloads a native window with its flag and a browser without one", () => {
  assert.equal(accountReloadHref("http://localhost:7788", "", true), "/?desktop=1");
  assert.equal(accountReloadHref("http://localhost:7788", "", false), "/");
  // A leftover desktop address keeps its flag: D6-01 only keeps it out of the HTML the page renders.
  assert.equal(accountReloadHref("http://localhost:7788", "?desktop=1", false), "/?desktop=1");
});

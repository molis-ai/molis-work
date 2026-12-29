import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import type { SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { figure, homeController as page } from "./fixtures/home-controller.js";

test("a later figure choice is read even when the preceding width change cannot be saved", async t => {
  const view = await page(t), pending = Promise.withResolvers<void>();
  view.source.save = () => pending.promise;
  view.click("cell:set:fig:width:3");
  view.choose("column:cost");
  pending.reject(new Error("Offline"));
  await setImmediate();
  assert.equal(view.saves.length, 1);
  assert.deepEqual(view.requests, ["rows", "column:cost"]);
  assert.ok(view.html().includes('value="column:cost" selected'));
  assert.ok(view.html().includes(">728<"));
  assert.ok(!view.html().includes(">31<"));
});

test("putting a figure back rereads it even if its earlier refresh is still on the way", async t => {
  const view = await page(t), earlier = Promise.withResolvers<SurfaceBlockResult>();
  view.source.read = () => earlier.promise;
  await view.refresh();
  view.click("cell:hide:fig"); await setImmediate();
  assert.ok(!view.html().includes(">31<"));
  view.source.read = async () => figure(17);
  view.click("cell:show:fig"); await setImmediate();
  earlier.resolve(figure(42)); await setImmediate();
  assert.ok(view.html().includes(">17<"));
  assert.ok(!view.html().includes(">42<"));
  assert.deepEqual(view.requests, ["rows", "rows", "rows"]);
  assert.equal(view.saves.length, 2);
});

test("removing then undoing a figure reads its current state, including deletion", async t => {
  const view = await page(t);
  view.click("cell:remove:fig"); await setImmediate();
  assert.ok(!view.html().includes(">31<"));
  view.source.read = async () => ({ state: "deleted" });
  view.click("layout:undo"); await setImmediate();
  assert.ok(view.html().includes(view.word("common.presentation.deleted")));
  assert.ok(!view.html().includes(">31<"));
  assert.deepEqual(view.requests, ["rows", "rows"]);
  assert.equal(view.saves.length, 1);
});

test("a changed column never borrows the previous value while loading and distinguishes zero from no data", async t => {
  const view = await page(t), changed = Promise.withResolvers<SurfaceBlockResult>();
  view.source.read = () => changed.promise;
  view.choose("column:cost"); await setImmediate();
  assert.ok(!view.html().includes(">31<"));
  changed.resolve(figure(0, "column:cost")); await setImmediate();
  const missing = view.word("common.presentation.block.missing");
  assert.ok(view.html().includes(">0<"));
  assert.ok(!view.html().includes(missing));
  view.source.read = async choice => figure(null, choice);
  await view.refresh();
  assert.ok(view.html().includes(missing));
  assert.ok(!view.html().includes(">0<"));
  assert.deepEqual(view.requests, ["rows", "column:cost", "column:cost"]);
  assert.equal(view.saves.length, 1);
});

test("the same source keeps its column picker while loading so another selection wins", async t => {
  const view = await page(t), earlier = Promise.withResolvers<SurfaceBlockResult>();
  view.source.read = () => earlier.promise;
  view.choose("column:cost"); await setImmediate();
  assert.ok(view.html().includes('value="column:cost" selected'));
  view.source.read = async () => figure(28);
  view.choose("rows"); await setImmediate();
  earlier.resolve(figure(728, "column:cost")); await setImmediate();
  assert.deepEqual(view.requests, ["rows", "column:cost", "rows"]);
  assert.ok(view.html().includes('value="rows" selected'));
  assert.ok(view.html().includes(">28<"));
  assert.ok(!view.html().includes(">728<"));
  assert.equal(view.saves.length, 2);
});

for (const locale of ["zh", "en", "ja"]) test("an interrupted refresh identifies the previous result and lets the person retry in " + locale, async t => {
  const view = await page(t, locale);
  view.source.read = async () => { throw new Error("Offline"); };
  await view.refresh();
  assert.ok(view.html().includes(">31<"));
  assert.ok(view.html().includes(view.word("workbench.home.figure.stale")));
  assert.ok(view.html().includes(view.word("workbench.home.word.reread")));
  view.source.read = async () => figure(18);
  view.click("cell:refresh:fig"); await setImmediate();
  assert.ok(view.html().includes(">18<"));
  assert.ok(!view.html().includes(view.word("workbench.home.figure.stale")));
  assert.deepEqual(view.requests, ["rows", "rows", "rows"]);
  assert.equal(view.saves.length, 0);
});

test("a source that can no longer be read replaces the previous result, even after a temporary failure", async t => {
  const view = await page(t);
  view.source.read = async () => { throw new Error("Offline"); };
  await view.refresh();
  view.source.read = async () => ({ state: "unreadable" });
  await view.refresh();
  assert.ok(view.html().includes(view.word("common.presentation.unreadable")));
  assert.ok(!view.html().includes(">31<"));
  assert.ok(!view.html().includes(view.word("workbench.home.figure.stale")));
  view.source.read = async () => figure(29);
  view.click("cell:refresh:fig"); await setImmediate();
  assert.ok(view.html().includes(">29<"));
  view.source.read = async () => { throw Object.assign(new Error("Gone"), { status: 404 }); };
  await view.refresh();
  assert.ok(!view.html().includes(">29<"));
  assert.ok(view.html().includes(view.word("common.presentation.unreadable")));
  assert.equal(view.saves.length, 0);
});

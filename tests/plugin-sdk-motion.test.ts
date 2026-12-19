import assert from "node:assert/strict";
import test from "node:test";
import { waitForMotion } from "@molis-ai/molis-work-plugin-sdk/browser";

// A row and its neighbours may move independently. Control their completion without waiting on a display clock.
const list = (...motions: Promise<void>[]) => ({
  getAnimations: (options: GetAnimationsOptions) => options?.subtree ? motions.map(finished => ({ finished })) : [],
}) as unknown as Element;

test("list reflow waits for the remaining neighbour after an animation is cancelled", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await waitForMotion(list());
  const row = Promise.withResolvers<void>(), neighbour = Promise.withResolvers<void>();
  let moved = false;
  const done = waitForMotion(list(row.promise, neighbour.promise)).then(() => { moved = true; });
  row.reject(new DOMException("cancelled", "AbortError"));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(moved, false);
  neighbour.resolve();
  await done;
  assert.equal(moved, true);
});

test("a never-ending animation cannot hold the next list update", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let moved = false;
  const done = waitForMotion(list(new Promise<void>(() => {}))).then(() => { moved = true; });
  // Three standard 250 ms moves, even if nothing ever fires a finish event.
  t.mock.timers.tick(749);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(moved, false);
  t.mock.timers.tick(1);
  await done;
  assert.equal(moved, true);
});

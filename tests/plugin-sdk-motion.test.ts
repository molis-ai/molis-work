import assert from "node:assert/strict";
import test from "node:test";
import { isCraftStill, reflow, waitForMotion } from "@molis-ai/molis-work-plugin-sdk/browser";

// A row and its neighbours may move independently. Control their completion without waiting on a display clock.
const list = (...motions: Promise<void>[]) => ({
  getAnimations: (options: GetAnimationsOptions) => options?.subtree ? motions.map(finished => ({ finished })) : [],
}) as unknown as Element;

function withCraftGlobals<T>(
  overrides: {
    still?: boolean;
    reducedMotion?: boolean;
    molisReflow?: Window["molisReflow"];
    noDocument?: boolean;
    noMatchMedia?: boolean;
    noWindow?: boolean;
  },
  run: () => T,
): T {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    hasDocument: "document" in g,
    document: g.document,
    hasMatchMedia: "matchMedia" in g,
    matchMedia: g.matchMedia,
    hasWindow: "window" in g,
    window: g.window,
  };
  try {
    if (overrides.noDocument) delete g.document;
    else {
      g.document = {
        documentElement: {
          hasAttribute: (name: string) => name === "data-craft-still" && Boolean(overrides.still),
        },
      };
    }
    if (overrides.noMatchMedia) delete g.matchMedia;
    else {
      g.matchMedia = (query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)" && Boolean(overrides.reducedMotion),
      });
    }
    if (overrides.noWindow) delete g.window;
    else g.window = { molisReflow: overrides.molisReflow };
    return run();
  } finally {
    if (saved.hasDocument) g.document = saved.document; else delete g.document;
    if (saved.hasMatchMedia) g.matchMedia = saved.matchMedia; else delete g.matchMedia;
    if (saved.hasWindow) g.window = saved.window; else delete g.window;
  }
}

test("isCraftStill reads data-craft-still and prefers-reduced-motion without failing outside a DOM", () => {
  assert.equal(withCraftGlobals({ noDocument: true, noMatchMedia: true }, () => isCraftStill()), false);
  assert.equal(withCraftGlobals({ still: false, reducedMotion: false }, () => isCraftStill()), false);
  assert.equal(withCraftGlobals({ still: true, reducedMotion: false }, () => isCraftStill()), true);
  assert.equal(withCraftGlobals({ still: false, reducedMotion: true }, () => isCraftStill()), true);
});

test("reflow delegates to window.molisReflow when motion is active and runs change directly when still or unavailable", () => {
  const target = {} as Element;
  const calls: Array<{ args: unknown[] }> = [];
  let changed = 0;
  const change = () => { changed += 1; };
  const fakeReflow: NonNullable<Window["molisReflow"]> = (...args) => {
    calls.push({ args });
    args[1]();
  };

  withCraftGlobals({ still: false, reducedMotion: false, molisReflow: fakeReflow }, () => {
    reflow(target, change);
    const enter: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
    reflow(target, change, { enter });
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.args.length, 2);
    assert.equal(calls[0]!.args[0], target);
    assert.equal(calls[1]!.args.length, 3);
    assert.deepEqual(calls[1]!.args[2], { enter });
    assert.equal(changed, 2);
  });

  withCraftGlobals({ still: true, reducedMotion: false, molisReflow: fakeReflow }, () => {
    reflow(target, change);
    assert.equal(calls.length, 2);
    assert.equal(changed, 3);
  });

  withCraftGlobals({ still: false, reducedMotion: true, molisReflow: fakeReflow }, () => {
    reflow(target, change);
    assert.equal(calls.length, 2);
    assert.equal(changed, 4);
  });

  withCraftGlobals({ still: false, reducedMotion: false, molisReflow: undefined }, () => {
    reflow(target, change);
    assert.equal(calls.length, 2);
    assert.equal(changed, 5);
  });

  withCraftGlobals({ still: false, reducedMotion: false, noWindow: true }, () => {
    reflow(target, change);
    assert.equal(calls.length, 2);
    assert.equal(changed, 6);
  });
});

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

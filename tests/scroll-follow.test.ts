import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { buildSync } from "esbuild";

// VUX-26 (specs/visual-ui-experience §scroll-ownership): only the person leaves the end of a conversation.

const code = buildSync({ entryPoints: [fileURLToPath(new URL("../packages/design-system/src/browser/scroll-follow.ts", import.meta.url))],
  bundle: true, format: "iife", platform: "browser", write: false }).outputFiles[0]!.text;

/** A view of 100 on content of 1000, and what the browser does to it: a scroll is told of once, after all that happened before it. */
function view() {
  let now = 10_000;
  const heard = new Map<string, Set<(event: object) => void>>();
  const target = { addEventListener: (name: string, fn: (event: object) => void) => void heard.set(name, (heard.get(name) ?? new Set()).add(fn)), removeEventListener: (name: string, fn: (event: object) => void) => void heard.get(name)?.delete(fn) };
  class Box { scrollTop = 900; scrollHeight = 1000; clientHeight = 100; dataset: Record<string, string> = {}; addEventListener = target.addEventListener; removeEventListener = target.removeEventListener;
    querySelectorAll() { return []; } contains() { return true; } closest() { return null; } scrollTo({ top }: { top: number }) { this.scrollTop = top; } }
  const window: Record<string, unknown> = { document: { ...target, documentElement: { hasAttribute: () => true } }, navigator: { webdriver: false }, performance: { now: () => now }, matchMedia: () => ({ matches: true }), AbortController,
    ResizeObserver: class { observe() {} disconnect() {} }, Element: Box, HTMLElement: Box, addEventListener: target.addEventListener, requestAnimationFrame: (job: () => void) => { job(); return 0; }, cancelAnimationFrame() {}, setTimeout, clearTimeout, getSelection: () => null };
  window.window = window;
  runInContext(code, createContext(window));
  const box = new Box(), follow = (window.molisFollow as (box: Box) => { state: string })(box);
  const tell = (name: string, event: object = {}) => heard.get(name)?.forEach(fn => fn({ target: box, button: 0, buttons: 1, pointerId: 1, ...event }));
  return { box, follow, tell, wait: (ms: number) => { now += ms; },
    /** Content folds, so the browser takes the view up with it, and more is there again before the scroll is told. */
    foldAndGrow() { box.scrollHeight = 700; box.scrollTop = 600; box.scrollHeight = 1600; tell("scroll"); } };
}

for (const [what, went] of [["the wheel turned down", (one: ReturnType<typeof view>) => one.tell("wheel", { deltaY: 100 })], ["a finger moved on", one => { one.tell("touchstart", { touches: [{ clientY: 50 }] }); one.tell("touchmove", { touches: [{ clientY: 20 }] }); }],
  ["the End key", one => one.tell("keydown", { key: "End" })]] as const satisfies readonly (readonly [string, (one: ReturnType<typeof view>) => void])[]) {
  test(`content that folds and grows again right after ${what} is not the person leaving`, () => {
    for (const ms of [0, 100, 300, 500]) {
      const one = view();
      went(one); one.tell("scroll"); one.wait(ms); one.foldAndGrow();
      assert.equal(one.follow.state, "following", `${ms} ms after`);
    }
  });
}

test("the person still leaves by the wheel turned up, and by the scrollbar, also as it glides on after they let go", () => {
  const wheel = view();
  wheel.tell("wheel", { deltaY: -100 });
  assert.equal(wheel.follow.state, "detached");
  for (const letGo of [false, true]) {
    const bar = view();
    bar.tell("pointerdown");
    if (letGo) bar.tell("pointerup");
    bar.wait(200); bar.box.scrollTop = 500; bar.tell("scroll");
    assert.equal(bar.follow.state, "detached");
    // And by the same bar they come back.
    bar.tell("pointerup"); bar.tell("pointerdown"); bar.box.scrollTop = 900; bar.tell("scroll");
    assert.equal(bar.follow.state, "following");
  }
});

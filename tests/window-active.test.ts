import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// Decision 63 ①: the shell says whether its window is the one in front (`html[data-window-active]`), and focus going into one of
// its own frames does not count as the window losing it. The shipped module runs on a bare page with its focus in hand.

function page() {
  const listeners = new Map<string, Array<() => void>>(), timers: Array<() => void> = [];
  const on = (type: string, run: () => void) => listeners.set(type, [...listeners.get(type) ?? [], run]);
  let focused = true, visibility = "visible";
  const documentElement = { dataset: {} as Record<string, string> };
  const document = { documentElement, get visibilityState() { return visibility; }, hasFocus: () => focused,
    addEventListener: on };
  const fire = (type: string) => { for (const run of listeners.get(type) ?? []) run(); };
  const module = browserModule("shell/window-active", { document, addEventListener: on, setTimeout: (run: () => void) => timers.push(run) }) as { trackWindowActive(): void };
  module.trackWindowActive();
  return {
    state: () => documentElement.dataset.windowActive,
    blur: (stillHere: boolean) => { focused = stillHere; fire("blur"); for (const run of timers.splice(0)) run(); },
    focus: () => { focused = true; fire("focus"); },
    hide: () => { visibility = "hidden"; fire("visibilitychange"); },
  };
}

test("decision 63: the window is in front while it or one of its frames has the focus, and steps back when another window takes it", () => {
  const p = page();
  assert.equal(p.state(), "true");
  p.blur(true);
  assert.equal(p.state(), "true", "focus that went into a plugin frame of this page keeps the window in front");
  p.blur(false);
  assert.equal(p.state(), "false");
  p.focus();
  assert.equal(p.state(), "true");
  p.hide();
  assert.equal(p.state(), "false", "a hidden page is not in front");
});

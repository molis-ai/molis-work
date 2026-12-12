import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";

const chrome = sharedGoalChrome();

test("VUX-31 reduced motion keeps the first paint barrier and its script-failure fallback", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  const { command, sessionId, evaluate, waitFor } = b;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('.workbench-header[data-dock-drawn] > .dock-pins')");
  // Replay the pending state on the real header. Seeking the browser timeline avoids a wall-clock race with the fallback.
  const phases = await evaluate(`(() => {
    const bar = document.querySelector('.workbench-header[data-dock]');
    const pins = bar.querySelector('.dock-pins');
    const visible = () => getComputedStyle(pins).visibility;
    bar.removeAttribute('data-dock-drawn');
    const waiting = visible();
    const pending = pins.getAnimations();
    for (const animation of pending) animation.currentTime = 100;
    const slow = visible();
    for (const animation of pending) animation.finish();
    const fallback = visible();
    bar.setAttribute('data-dock-drawn', '');
    return { slow, fallback, waiting, ready: visible() };
  })()`);
  assert.deepEqual(phases, { slow: "hidden", fallback: "visible", waiting: "hidden", ready: "visible" });
});

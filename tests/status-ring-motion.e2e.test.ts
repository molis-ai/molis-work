import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { STATE_RING_CLIENT_SCRIPT, STATE_RING_STYLES } from "@molis-ai/molis-work-design-system";
import { renderStateRing, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";

/** What the ring's script wrote on the strokes over one second, and how many times it drew. */
interface Drawn { shapes: number; lights: number; frames: number }

test("RING-01 RING-03 a running ring keeps turning without laying the page out: only its light is written, about twenty times a second", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const profile = await mkdtemp(join(tmpdir(), "status-ring-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: "about:blank" });
  const show = (state: StateRingState) => page.evaluate(`document.body.innerHTML = ${JSON.stringify(renderStateRing({ state }))}`);
  await page.evaluate(`document.head.insertAdjacentHTML("beforeend", ${JSON.stringify(`<style>${STATE_RING_STYLES}</style>`)}); globalThis.strokes = () => [...document.querySelectorAll("[data-ring-segments] > path")];
    globalThis.watch = () => new Promise(done => { const seen = { shapes: 0, lights: 0, frames: 0 }, until = performance.now() + 1000;
      const observer = new MutationObserver(records => { seen.frames++; for (const { attributeName } of records) if (attributeName === "d") seen.shapes++; else if (attributeName === "opacity") seen.lights++;
        if (performance.now() > until) { observer.disconnect(); done(seen); } });
      for (const stroke of strokes()) observer.observe(stroke, { attributes: true }); })`);
  await show("running");
  await page.evaluate(STATE_RING_CLIENT_SCRIPT);
  await page.wait("strokes().some(stroke => Number(stroke.getAttribute('opacity')) > .9) && strokes().some(stroke => Number(stroke.getAttribute('opacity')) < .5)");

  const brightest = "strokes().map(stroke => Number(stroke.getAttribute('opacity'))).reduce((best, value, index, all) => value > all[best] ? index : best, 0)";
  const before = await page.evaluate<number>(brightest), running = await page.evaluate<Drawn>("watch()");
  assert.equal(running.shapes, 0, "its strokes stand still: writing them again would lay the page out");
  assert.ok(running.lights > 12 && running.frames >= 5 && running.frames <= 30, JSON.stringify(running));
  assert.notEqual(await page.evaluate<number>(brightest), before, "the light went on around the ring");

  await show("retrying");
  await page.evaluate("globalThis.stood = strokes()[0].getAttribute('d')");
  await page.wait("strokes()[0].getAttribute('d') !== stood");
  assert.ok((await page.evaluate<Drawn>("watch()")).shapes > 12, "one whose strokes do move is still drawn in full");

  // A change of state settles into the drawing the server gives for it, and then rests.
  await show("running");
  await page.evaluate("document.querySelector('.mw-state-ring').dataset.mwState = 'done'");
  await page.wait("strokes().every(stroke => stroke.dataset.ringTone === 'success' && stroke.getAttribute('opacity') === '0.97')");
  const drawn = await page.evaluate<{ shapes: string[]; still: boolean }>(`new Promise(done => { const now = () => document.querySelector("[data-ring-segments]").innerHTML; let last = now(), same = 0;
    const look = () => { const next = now(); same = next === last ? same + 1 : 0; last = next; if (same > 12) done({ shapes: strokes().map(stroke => stroke.getAttribute("d")), still: true }); else requestAnimationFrame(look); }; look(); })`);
  assert.ok(drawn.still);
  assert.deepEqual(drawn.shapes, [...renderStateRing({ state: "done" }).matchAll(/<path d="([^"]+)" opacity/g)].map(match => match[1]));
});

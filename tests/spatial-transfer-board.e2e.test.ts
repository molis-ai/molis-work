import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser } from "./fixtures/board-browser.js";

// 128-1 · spatial transfer (specs/archive/spatial-transfer §4.1, STF-02/03/11/12) on the board's specimen, where the kernel runs as it
// will in the shell: the place is found, the picture flies on the compositor and goes, and the place catches it.
test("a transfer lifts the thing, gathers it into a token on the compositor and the place catches it", { timeout: 120_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, waitFor, command, sessionId, navigate, origin, setViewport } = b;
  // The design system rests under automation; this test is about the motion itself.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'webdriver', { get: () => false })" }, sessionId);
  await setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=motion&lang=zh#transfer` }, sessionId));
  await waitFor(`typeof window.molisCraft?.transfer === "function" && !!document.querySelector("[data-transfer-bench]")`);
  await evaluate(`(() => {
    // Every flight that starts is held at its first frame, so the test reads it before it goes.
    window.__flights = [];
    new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
      if (!(node instanceof HTMLElement) || !node.classList.contains("craft-transfer")) return;
      const animations = [node, ...node.querySelectorAll("*")].flatMap(element => element.getAnimations());
      animations.forEach(animation => animation.pause());
      window.__flights.push({ node, animations });
    }))).observe(document.body, { childList: true });
    window.__land = () => window.__flights.splice(0).forEach(flight => flight.animations.forEach(animation => animation.finish()));
  })()`);
  const press = (from: string) => evaluate(`document.querySelector('[data-transfer-from="${from}"]').click()`);
  const to = (place: string) => evaluate(`document.querySelector('[data-transfer-to="${place}"]').click()`);

  await press("card");
  await waitFor("window.__flights.length === 1");
  const flight = await evaluate<{ hidden: string | null; pointer: string; position: string; width: number; source: number; properties: string[] }>(`(() => {
    const { node, animations } = window.__flights[0];
    const lane = node.querySelector(".craft-transfer__lane");
    const properties = [...new Set(animations.flatMap(animation => animation.effect.getKeyframes().flatMap(frame => Object.keys(frame))))]
      .filter(key => !["offset", "computedOffset", "easing", "composite"].includes(key));
    return { hidden: node.getAttribute("aria-hidden"), pointer: getComputedStyle(node).pointerEvents, position: getComputedStyle(node).position,
      width: lane.getBoundingClientRect().width, source: document.querySelector('[data-transfer-from="card"]').getBoundingClientRect().width, properties };
  })()`);
  assert.equal(flight.hidden, "true", "the picture is hidden from assistive technology");
  assert.equal(flight.pointer, "none", "the picture takes no pointer");
  assert.equal(flight.position, "fixed");
  assert.ok(Math.abs(flight.width - flight.source) < 1, `a card starts as itself (${flight.width} vs ${flight.source})`);
  assert.deepEqual(flight.properties.sort(), ["clipPath", "opacity", "scale", "transform", "translate"], "only compositor properties and the paper's clip move");
  await evaluate("window.__land()");
  await waitFor(`!document.querySelector(".craft-transfer")`);
  await waitFor(`document.querySelector('[data-side-block="shelf"] li')?.hasAttribute("data-craft-new")`);
  assert.equal(await evaluate(`document.querySelector('[data-side-block="shelf"] li').textContent`), await evaluate(`document.querySelector('[data-transfer-from="card"] strong').textContent`));

  // D-3: a row wider than 300px gathers into a card no wider than 290px around where it was pressed.
  const pressed = await evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('[data-transfer-from="row"]').getBoundingClientRect(); return { x: Math.round(r.right - 30), y: Math.round(r.top + r.height / 2) }; })()`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", ...pressed, button: "left", clickCount: 1 }, sessionId);
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...pressed, button: "left", clickCount: 1 }, sessionId);
  await waitFor("window.__flights.length === 1");
  const row = await evaluate<{ left: number; right: number }>(`window.__flights[0].node.querySelector(".craft-transfer__paper").getBoundingClientRect().toJSON()`);
  assert.ok(row.right - row.left <= 291, `gathered to ${row.right - row.left}px`);
  assert.ok(row.left <= pressed.x && pressed.x <= row.right, "the card is gathered around the pressed point");
  await evaluate("window.__land()");

  // STF-11: three at once fly as one with two sheets behind and +2; three in a row join the first flight.
  await evaluate(`document.querySelector('[data-transfer-run="many"]').click()`);
  await waitFor("window.__flights.length === 1");
  assert.deepEqual(await evaluate(`[window.__flights[0].node.dataset.stack, window.__flights[0].node.querySelector(".craft-transfer__count").textContent]`), ["3", "+2"]);
  await evaluate("window.__land()");
  await evaluate(`document.querySelector('[data-transfer-run="three"]').click()`);
  await waitFor(`document.querySelector(".craft-transfer__count")?.textContent === "+2"`);
  assert.equal(await evaluate("document.querySelectorAll('.craft-transfer').length"), 1);
  await evaluate("window.__land()");
  await waitFor(`!document.querySelector(".craft-transfer")`);

  // No more than four fly at once; the rest only settle where they go.
  await evaluate(`(() => { const from = document.querySelector('[data-transfer-from="chip"]'), to = document.querySelector('[data-ws-tool="shelf"]'); for (let i = 0; i < 6; i += 1) window.molisCraft.transfer(from, to, { coalesceKey: "limit-" + i }); })()`);
  assert.equal(await evaluate("document.querySelectorAll('.craft-transfer').length"), 4);
  await evaluate("window.__land()");
  await waitFor(`!document.querySelector(".craft-transfer")`);

  // A source that has gone, or one that is not a source, has nothing to fly from; a pressed point that is not a number is
  // ignored and the flight starts from the source's middle.
  await evaluate(`(() => { const to = document.querySelector('[data-ws-tool="shelf"]'); window.molisCraft.transfer(document.createElement("div"), to); window.molisCraft.transfer({}, to); })()`);
  assert.equal(await evaluate("window.__flights.length"), 0);
  await evaluate(`window.molisCraft.transfer(document.querySelector('[data-transfer-from="chip"]'), document.querySelector('[data-ws-tool="shelf"]'), { point: { x: NaN, y: 0 } })`);
  await waitFor("window.__flights.length === 1");
  assert.ok(await evaluate<boolean>(`window.__flights[0].animations.every(animation => animation.effect.getKeyframes().every(frame => !String(frame.translate ?? "").includes("NaN")))`), "every frame is a number");
  await evaluate("window.__land()");
  await waitFor(`!document.querySelector(".craft-transfer")`);

  // A place no larger than a control springs its glyph (the folded Shelf's tool); the person's turn rings.
  await evaluate(`document.querySelector('[data-side-block="shelf"] [data-side-close]').click()`);
  await press("chip");
  await waitFor("window.__flights.length === 1");
  await evaluate("window.__land()");
  await waitFor(`document.querySelector('[data-ws-tool="shelf"] svg')?.hasAttribute("data-craft-catch")`);
  await to("ask");
  await press("chip");
  await waitFor("window.__flights.length === 1");
  await evaluate("window.__land()");
  await waitFor(`document.querySelector(".mw-capsule__state")?.hasAttribute("data-craft-ask")`);

  // STF-12: with reduced motion nothing flies and the place simply is as it is.
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await to("tab");
  const tabs = await evaluate<number>(`document.querySelectorAll("[data-transfer-tabs] > *").length`);
  await press("card");
  await waitFor(`document.querySelectorAll("[data-transfer-tabs] > *").length === ${tabs + 1}`);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await evaluate("window.__flights.length + document.querySelectorAll('.craft-transfer').length"), 0);
});

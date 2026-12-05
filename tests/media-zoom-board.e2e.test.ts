import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser as openGoalBrowser } from "./fixtures/board-browser.js";

// specs/visual-ui-experience VUX-32, VUX-39: the component board's media zoom is the shipped helper on the shipped page,
// and its own control says what it does next, as a preview's would.
test("VUX-32 VUX-39 the board's media zoom specimen fits, zooms about the pointer and goes back to fit from its control", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, evaluate, navigate, waitFor, origin } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all#foundation` }, sessionId));
  await waitFor("document.querySelector('[data-catalog-media].mw-media-zoom')?.dataset.zoom === 'fit'");
  await evaluate("document.querySelector('[data-catalog-media]').scrollIntoView({ block: 'center' })");
  const read = () => evaluate<{ state: string; scale: number; button: string; box: { x: number; y: number } }>(`(() => { const v = document.querySelector('[data-catalog-media]'), r = v.getBoundingClientRect();
    const m = new DOMMatrix(getComputedStyle(v.querySelector('img')).transform);
    return { state: v.dataset.zoom, scale: m.a, x: m.e, y: m.f, button: document.querySelector('[data-catalog-media-zoom]').textContent, box: { x: r.left, y: r.top } }; })()`);
  const fitted = await read();
  assert.equal(fitted.button, "原始尺寸");
  assert.ok(fitted.scale > 0 && fitted.scale < 1, "a picture larger than its box fits it");
  await command("Input.dispatchMouseEvent", { type: "mouseWheel", x: fitted.box.x + 60, y: fitted.box.y + 60, deltaX: 0, deltaY: -80, modifiers: 2 }, sessionId);
  const zoomed = await read();
  assert.deepEqual([zoomed.state, zoomed.button], ["zoomed", "适应窗口"], "a pinch zooms, and the control now fits it again");
  assert.ok(zoomed.scale > fitted.scale);
  await evaluate("document.querySelector('[data-catalog-media-zoom]').click()");
  await waitFor("document.querySelector('[data-catalog-media]').dataset.zoom === 'fit'");
  assert.equal((await read()).button, "原始尺寸");
});

test("D0021 a cancelled media drag never swallows the next real click or keyboard activation", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/__ui/catalog?chapter=all#foundation` }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-catalog-media].mw-media-zoom')");
  await browser.evaluate("document.querySelector('[data-catalog-media]').scrollIntoView({block:'center'});document.querySelector('[data-catalog-media-zoom]').click()");
  await browser.waitFor("document.querySelector('[data-catalog-media]').dataset.zoom === 'zoomed'");
  await browser.evaluate<{x:number;y:number}>(`(() => { const v=document.querySelector('[data-catalog-media]'),r=v.getBoundingClientRect();window.mediaClicks=0;
    v.parentElement.addEventListener('click',()=>window.mediaClicks++);
    for(const [type,x] of [['pointerdown',r.x+40],['pointermove',r.x+80],['pointercancel',r.x+80]])v.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:99,pointerType:'touch',button:0,clientX:x,clientY:r.y+40}));
    return {x:r.x+60,y:r.y+60}; })()`);
  await browser.click("[data-catalog-media]");
  assert.equal(await browser.evaluate("window.mediaClicks"), 1, "a real pointer down/up/click after cancellation reaches the container");
  await browser.evaluate(`(() => { const v=document.querySelector('[data-catalog-media]'),r=v.getBoundingClientRect();
    for(const [type,x] of [['pointerdown',r.x+40],['pointermove',r.x+80],['pointerup',r.x+80]])v.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:98,pointerType:'touch',button:0,clientX:x,clientY:r.y+40}));
    v.click(); })()`);
  assert.equal(await browser.evaluate("window.mediaClicks"), 2, "keyboard-style activation is not the drag's trailing pointer click");
});

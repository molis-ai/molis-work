import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { HostSurfaceContext } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { BrowserHost, createBrowserSurfaceDriver } from "@molis-ai/molis-work-service-browser";
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { observeSurface, performSurface, surfaceContext } from "./fixtures/surface-target.js";
import { browserTransport } from "./fixtures/surface-transport.js";

// 115-4: a round scrolls, hovers and drags as well as it clicks, a place it read off the page is only good until the page scrolls, and a
// step the page has taken in full stays done when the person takes over while the page is still settling.

const CLICK = { what: "pointer", x: 12, y: 24, button: "left", clicks: 1 } as const;

async function stand(t: TestContext) {
  const f = await browserTransport(t);
  f.respondWith(({ method, params }) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 12 };
    if (method === "Page.getNavigationHistory") return { currentIndex: -1, entries: [] };
    if (method === "Runtime.evaluate") return { result: { value: String(params.expression).includes("const selected")
      ? JSON.stringify({ title: "Page", selection: false, text: "words" }) : "场次卡片" } };
    if (method === "Runtime.callFunctionOn") return { result: { value: { path: "/", title: "Page", vw: 1024, vh: 720, wide: 1024, sy: 0, max: 0, elements: [], outside: [], text: ["words"] } } };
    return undefined;
  });
  await f.page.ensure();
  f.page.targetInfo({ targetId: (await f.page.session()).targetId, title: "Page", url: "https://site.example/" });
  const lifted: unknown[] = [];
  t.after(f.page.watch({ state: () => undefined, frame: () => undefined, lifted: what => { lifted.push(what); } }));
  const surface = createBrowserSurfaceDriver(f.page); t.after(() => surface.close());
  let current = true;
  const round: HostSurfaceContext = { session_id: "round", beforeEffect() { round.assertCurrent(); }, assertCurrent() { if (!current) throw new Error("round ended"); } };
  await observeSurface(surface, "dom", round);
  const told = () => f.frames.filter(({ method }) => method.startsWith("Input.")).map(({ method, params }) =>
    method === "Input.setInterceptDrags" ? `intercept:${params.enabled}` : `${params.type}@${Math.round(Number(params.x))},${Math.round(Number(params.y))}`);
  return { ...f, surface, round, told, lifted, end() { current = false; } };
}

const scrolled = { code: "browser.load_failed", text_key: "workbench.prologue.error.surface-changed" };
const wheel = { type: "mouse", event: "wheel", x: 5, y: 5, button: "none", buttons: 0, click_count: 0, modifiers: 0, delta_x: 0, delta_y: 80 } as const;

test("a round scrolls and hovers where it says, and the page says what it is doing", { timeout: 20_000 }, async t => {
  const f = await stand(t);
  await performSurface(f.surface, { what: "scroll", x: 40, y: 50, dx: 0, dy: 300 }, f.round);
  await performSurface(f.surface, { what: "scroll", x: 40, y: 50, dx: 0, dy: 300 }, f.round);
  assert.deepEqual(f.told(), ["mouseWheel@40,50", "mouseWheel@40,50"], "a page is read on from one look");
  assert.equal(f.frames.find(({ params }) => params.type === "mouseWheel")!.params.deltaY, 300);
  await observeSurface(f.surface, "dom", f.round);
  await performSurface(f.surface, { what: "hover", x: 60, y: 70 }, f.round);
  assert.equal(f.told().at(-1), "mouseMoved@60,70");
  assert.match(f.page.snapshot().control.activity!.summary, /场次卡片/u);
});

for (const who of ["the person", "the round"] as const) test(`after ${who} scrolls, a place read off the page before is refused until the round looks again`, { timeout: 20_000 }, async t => {
  const f = await stand(t);
  if (who === "the person") await f.page.input(wheel);
  else await performSurface(f.surface, { what: "scroll", x: 5, y: 5, dx: 0, dy: 80 }, f.round);
  const before = f.told().length;
  await assert.rejects(performSurface(f.surface, CLICK, f.round), scrolled);
  await assert.rejects(performSurface(f.surface, { what: "hover", x: 1, y: 1 }, f.round), scrolled);
  await assert.rejects(performSurface(f.surface, { what: "drag", x: 1, y: 1, to_x: 9, to_y: 9 }, f.round), scrolled);
  assert.equal(f.told().length, before, "nothing reached the page");
  await observeSurface(f.surface, "dom", f.round);
  await performSurface(f.surface, CLICK, f.round);
  assert.deepEqual(f.told().slice(before), ["mouseMoved@12,24", "mousePressed@12,24", "mouseReleased@12,24"]);
});

test("a round's drag goes from press to letting go, carries what the page lifts, and tells nobody that the person lifted it", { timeout: 20_000 }, async t => {
  const f = await stand(t);
  const press = f.holdNext("Input.dispatchMouseEvent", frame => frame.params.type === "mousePressed");
  const dragging = performSurface(f.surface, { what: "drag", x: 10, y: 10, to_x: 130, to_y: 10 }, f.round);
  await press.reached;
  await f.event("Input.dragIntercepted", { data: { items: [{ mimeType: "text/plain", data: "一张卡片" }], dragOperationsMask: 1 } });
  press.release(); await dragging;
  const told = f.told();
  assert.deepEqual(told.slice(0, 5), ["intercept:true", "mouseMoved@10,10", "mousePressed@10,10", "dragEnter@20,10", "dragOver@20,10"]);
  assert.deepEqual(told.slice(-5), ["dragOver@130,10", "drop@130,10", "dragCancel@10,10", "intercept:false", "mouseReleased@130,10"]);
  assert.deepEqual(f.lifted, []);
});

test("a drag cut short lets go of the button and leaves the page nothing to carry", { timeout: 20_000 }, async t => {
  const f = await stand(t);
  const press = f.holdNext("Input.dispatchMouseEvent", frame => frame.params.type === "mousePressed");
  const rejected = assert.rejects(performSurface(f.surface, { what: "drag", x: 10, y: 10, to_x: 130, to_y: 10 }, f.round), { text_key: "workbench.browser.error.check-result" });
  await press.reached; f.end(); press.release(); await rejected;
  assert.deepEqual(f.told(), ["intercept:true", "mouseMoved@10,10", "mousePressed@10,10", "intercept:false", "mouseReleased@-1,-1"]);
});

test("the person takes the page after a click has landed, while it is still loading: the click stays done and the next step is refused", { timeout: 20_000 }, async t => {
  const f = await stand(t);
  const release = f.holdNext("Input.dispatchMouseEvent", frame => frame.params.type === "mouseReleased");
  const clicking = performSurface(f.surface, CLICK, f.round);
  await release.reached;
  await f.event("Page.frameStartedLoading", { frameId: (await f.page.session()).targetId });
  release.release();
  await new Promise(resolve => setImmediate(resolve));
  f.page.setControl({ mode: "taken-over", work_id: "round", activity: null });
  await clicking;
  const before = f.told().length;
  await assert.rejects(performSurface(f.surface, CLICK, f.round), { text_key: "workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand" });
  assert.equal(f.told().length, before);
});

const SITE = `<!doctype html><title>Gestures</title><meta name="viewport" content="width=device-width"><style>body{margin:0;height:3000px}#card{position:absolute;left:40px;top:40px;width:100px;height:40px;background:#ccc}
#zone{position:absolute;left:300px;top:20px;width:160px;height:90px;background:#eee}#track{position:absolute;left:40px;top:160px;width:300px;height:20px;background:#ddd}
#knob{position:absolute;left:0;top:0;width:20px;height:20px;background:#333}#menu{position:absolute;left:40px;top:240px;width:120px;height:30px}#more{display:none}#menu:hover #more{display:block}</style>
<div id="card" draggable="true">card</div><div id="zone">zone</div><div id="track"><div id="knob"></div></div><div id="menu">menu<span id="more">more</span></div>
<script>window.log=[];const $=id=>document.getElementById(id);$("card").ondragstart=e=>e.dataTransfer.setData("text/plain","card");$("zone").ondragover=e=>e.preventDefault();
$("zone").ondrop=e=>{e.preventDefault();log.push("drop:"+e.dataTransfer.getData("text/plain"))};$("card").ondragend=()=>log.push("end");
$("knob").onpointerdown=e=>{e.preventDefault();$("knob").setPointerCapture(e.pointerId);$("knob").onpointermove=m=>$("knob").style.left=Math.round(m.clientX-50)+"px";$("knob").onpointerup=()=>{$("knob").onpointermove=null;log.push("knob:"+$("knob").style.left)}};</script>`;

test("in a real Chrome a round drops a card, pulls a slider, opens a hover menu and scrolls, and the page takes input afterwards", { timeout: 90_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "browser-gestures-"));
  const site = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(SITE); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  t.after(async () => { await browsers.close(); site.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const page = browsers.page("gestures");
  t.after(page.attach({ state: () => undefined, frame: () => undefined }, { width: 800, height: 600, dpr: 1 }));
  await page.navigate(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
  const driver = createBrowserSurfaceDriver(page), round = surfaceContext("round"); t.after(() => driver.close());
  const read = (expression: string) => page.evaluate(expression);
  for (let waited = 0; await read("!!window.log && document.readyState") !== "complete" && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 50));

  await observeSurface(driver, "dom", round);
  await performSurface(driver, { what: "drag", x: 80, y: 60, to_x: 380, to_y: 60 }, round);
  assert.equal(await read("log.join()"), "drop:card,end");
  await performSurface(driver, { what: "drag", x: 50, y: 170, to_x: 250, to_y: 170 }, round);
  assert.equal(await read("log.at(-1)"), "knob:200px");
  await performSurface(driver, { what: "hover", x: 80, y: 250 }, round);
  assert.equal(await read("getComputedStyle(document.getElementById('more')).display"), "block");
  await performSurface(driver, { what: "scroll", x: 400, y: 300, dx: 0, dy: 500 }, round);
  assert.equal(await read("scrollY"), 500);
  await assert.rejects(performSurface(driver, { what: "hover", x: 80, y: 250 }, round), scrolled);
});

test("in a real Chrome a round looks at the page as a desktop and as a phone shows it, and the person has it back as it was", { timeout: 90_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "browser-widths-"));
  const site = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(SITE); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  t.after(async () => { await browsers.close(); site.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const page = browsers.page("widths");
  t.after(page.attach({ state: () => undefined, frame: () => undefined }, { width: 420, height: 700, dpr: 1 }));
  await page.navigate(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
  const driver = createBrowserSurfaceDriver(page), round = surfaceContext("round"); t.after(() => driver.close());
  // A desktop's scrollbar takes its width off the visual viewport where the system draws one; a phone's is drawn over the page, and what would shrink it shows there.
  const laid = async () => JSON.parse(String(await page.evaluate(`(() => { const phone = matchMedia("(pointer: coarse)").matches;
    return JSON.stringify(phone ? [visualViewport.width, visualViewport.height, phone] : [innerWidth, innerHeight, phone]); })()`)));
  for (let waited = 0; await page.evaluate("!!window.log && document.readyState") !== "complete" && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(await laid(), [420, 700, false]);

  await observeSurface(driver, "dom", round);
  await performSurface(driver, { what: "viewport", width: 1280, mobile: false }, round);
  assert.deepEqual(await laid(), [1280, 800, false]);
  assert.deepEqual(page.snapshot().viewport, { width: 1280, height: 800 }, "the panel is told, and scales what it shows");
  await page.resize({ width: 500, height: 700, dpr: 1 });
  assert.deepEqual(await laid(), [1280, 800, false], "the person's panel changing size does not move it under the round");
  await performSurface(driver, { what: "viewport", width: 390, mobile: true }, round);
  // This page is wider than a phone, which would shrink it: a place on it is still the place that was seen.
  await observeSurface(driver, "dom", round);
  assert.deepEqual(await laid(), [390, 844, true]);
  await performSurface(driver, { what: "drag", x: 50, y: 170, to_x: 250, to_y: 170 }, round);
  assert.equal(await page.evaluate("log.at(-1)"), "knob:200px");

  page.setControl({ mode: "taken-over", work_id: "round", activity: null });
  for (let waited = 0; page.snapshot().viewport.width !== 500 && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await laid(), [500, 700, false], "taken over, it is the person's size again");

  page.setControl({ mode: "person", work_id: null, activity: null });
  await performSurface(driver, { what: "viewport", width: 390, mobile: true }, round);
  await driver.release!(round);
  assert.deepEqual(await laid(), [500, 700, false], "and so it is when the round ends");
});

const OVERFLOWING = `<!doctype html><title>Too wide</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;height:2400px}button{position:absolute;width:200px;height:50px}</style>
<button id="top" style="left:20px;top:40px">Top</button><button id="off" style="left:520px;top:40px">Off the screen</button><button id="low" style="left:20px;top:1300px">Low</button>
<script>window.log=[];for(const one of document.querySelectorAll("button"))one.onclick=()=>log.push(one.id);</script>`;

test("in a real Chrome a phone's screen is what the round is told of a page wider than it: what runs off is said to, and a place stays that place once it scrolled", { timeout: 90_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "browser-overflow-"));
  const site = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(OVERFLOWING); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  t.after(async () => { await browsers.close(); site.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const page = browsers.page("overflow");
  t.after(page.attach({ state: () => undefined, frame: () => undefined }, { width: 1000, height: 700, dpr: 1 }));
  await page.navigate(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
  const driver = createBrowserSurfaceDriver(page), round = surfaceContext("round"); t.after(() => driver.close());
  for (let waited = 0; await page.evaluate("!!window.log && document.readyState") !== "complete" && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 50));
  const look = async () => new TextDecoder().decode(await observeSurface(driver, "accessibility-tree", round));
  const place = (seen: string, name: string) => { const [, node, x, y] = new RegExp(`node=(\\S+) button "${name}"(?: \\([^)]*\\))? @\\((\\d+),(\\d+)\\)`, "u").exec(seen) ?? assert.fail(seen); return { node: node!, x: Number(x), y: Number(y) }; };

  const wide = await look();
  assert.match(wide, /Viewport: 1000×700/u);
  assert.doesNotMatch(wide, /past the right edge/u, "a page that fits says nothing");
  place(wide, "Off the screen");
  await performSurface(driver, { what: "viewport", width: 390, mobile: true }, round);
  const phone = await look();
  assert.match(phone, /Viewport: 390×844, scroll position 0\/1556\nThe page is 720 wide and runs past the right edge of the screen\.\nPast the right edge, where nobody sees it without scrolling sideways: button "Off the screen"\n/u);
  assert.doesNotMatch(phone, /node=\S+ button "Off the screen"/u, "and it is not offered as a place to click");
  assert.deepEqual([place(phone, "Top").x, place(phone, "Top").y], [120, 65]);

  await performSurface(driver, { what: "scroll", x: 200, y: 400, dx: 0, dy: 900 }, round);
  const lower = await look(), low = place(lower, "Low");
  assert.match(lower, /scroll position 900\/1556/u);
  assert.ok(low.x === 120 && Math.abs(low.y - 425) <= 1, `on the screen, to a pixel: ${low.x},${low.y}`);
  await performSurface(driver, { what: "pointer", x: low.x, y: low.y, button: "left", clicks: 1 }, round);
  assert.match(page.snapshot().control.activity!.summary, /Low/u, "the person is told what was clicked, not what stands there on the page as a whole");
  await performSurface(driver, { what: "pointer", x: 0, y: 0, button: "left", clicks: 1, node: place(await look(), "Low").node }, round);
  assert.equal(await page.evaluate("log.join()"), "low,low", "by its place and by its name");

  // Left at a phone's width by a round that is thinking, the page has the person's back as they touch it, and that touch does nothing else.
  page.setControl({ mode: "person", work_id: null, activity: null });
  assert.equal(page.personActs("down"), true);
  for (let waited = 0; page.snapshot().viewport.width !== 1000 && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([page.snapshot().viewport.width, page.personActs("up"), page.personActs("down")], [1000, true, false]);
  // A picture's page is its whole address: two views told apart only after the path are not one page before and after.
  const shots: (string | undefined)[] = [];
  await performSurface(driver, { what: "viewport", width: 1280, mobile: false }, round);
  for (const hash of ["#/signup", "#/settings", "#/signup"]) {
    await page.evaluate(`location.hash = ${JSON.stringify(hash)}`);
    for (let waited = 0; !page.snapshot().url.endsWith(hash) && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 20));
    shots.push(page.shot?.page);
  }
  assert.ok(shots[0] && shots[0] === shots[2] && shots[0] !== shots[1], shots.join());
  await page.layOut(null);
  // A place read off the page before it was laid out anew is no longer that place.
  await page.evaluate("scrollTo(0, 0)");
  const before = place(await look(), "Top");
  await page.resize({ width: 640, height: 700, dpr: 1 });
  await assert.rejects(performSurface(driver, { what: "pointer", x: before.x, y: before.y, button: "left", clicks: 1 }, round), scrolled);
});

test("in a real Chrome a page is known to show another site inside it, wherever the frame stands, and one of this computer's own is not", { timeout: 90_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "browser-frames-")), bodies: Record<string, string> = {
    "/plain": "<p>Words</p>", "/own": '<iframe src="/plain"></iframe><iframe srcdoc="<p>Written here</p>"></iframe><iframe></iframe>',
    "/other": '<iframe src="http://other-site.invalid/"></iframe>', "/data": '<iframe src="data:text/html,words"></iframe>',
    "/hidden": '<div id="host"></div><script>document.getElementById("host").attachShadow({mode:"closed"}).innerHTML=\'<iframe src="http://other-site.invalid/"></iframe>\'</script>' };
  const site = createServer((request, response) => { response.setHeader("content-type", "text/html"); response.end(`<!doctype html><title>Frames</title>${bodies[request.url!] ?? ""}`); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const browsers = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  t.after(async () => { await browsers.close(); site.close(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const page = browsers.page("frames"), driver = createBrowserSurfaceDriver(page), round = surfaceContext("round"); t.after(() => driver.close());
  t.after(page.attach({ state: () => undefined, frame: () => undefined }, { width: 800, height: 600, dpr: 1 }));
  const found: Record<string, boolean> = {};
  for (const path of Object.keys(bodies)) {
    await page.navigate(`http://localhost:${(site.address() as AddressInfo).port}${path}`);
    for (let waited = 0; (await page.evaluate("location.pathname + document.readyState") !== path + "complete" || page.snapshot().loading) && waited < 100; waited++) await new Promise(resolve => setTimeout(resolve, 50));
    found[path] = await driver.framesOtherSites!(round);
  }
  assert.deepEqual(found, { "/plain": false, "/own": false, "/other": true, "/data": true, "/hidden": true });
});

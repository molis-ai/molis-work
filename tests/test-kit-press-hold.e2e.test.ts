/**
 * The shared click's hold (`armPress` in packages/test-kit/src/browser/press.ts) in real Chrome. A press that reaches another element
 * than the one checked is held back whole. The package's own tests answer for the page with a stand-in; whether a cancelled
 * pointerdown still brings a mousedown, a focus change or a click is the browser's to say, so it is checked here.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { armPress, ChromeHarness, locateTestChrome, pressLanding, type PressBox } from "@molis-ai/molis-work-test-kit/browser";

const PAGE = `<!doctype html><style>button{display:block;width:200px;height:40px;margin:0}</style>
<input id=field><button id=other>Other</button><button id=target>Target</button>
<script>window.heard = [];
// Set up before any press, as a menu that closes on a press outside it is.
document.addEventListener('pointerdown', () => heard.push('document capture'), true);
for (const id of ['other', 'target']) for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'focus'])
  document.getElementById(id).addEventListener(type, () => heard.push(id + ' ' + type));</script>`;

test("a press that reaches another element than the one checked is held back whole: the page hears none of it and focus stays; the next press acts as usual", { timeout: 60_000 }, async t => {
  const chrome = locateTestChrome();
  if (!chrome) { t.skip("Chrome is required for the press check"); return; }
  const directory = await mkdtemp(join(tmpdir(), "molis-press-hold-"));
  const harness = await ChromeHarness.start(directory, { executable: chrome });
  t.after(async () => { await harness?.close(); await rm(directory, { recursive: true, force: true }); });
  assert.ok(harness);
  const page = await harness.page();
  await page.command("Page.navigate", { url: "data:text/html," + encodeURIComponent(PAGE) });
  await page.wait("document.readyState === 'complete' && Array.isArray(window.heard)");
  await page.evaluate("document.getElementById('field').focus()");
  const box = await page.evaluate<PressBox>("(() => { const { x, y, width, height } = document.getElementById('target').getBoundingClientRect(); return { x, y, width, height }; })()");
  assert.equal(await page.evaluate(armPress("#target", box)), null);
  // The page moves after the check: the target goes up a row and the other button takes its place.
  await page.evaluate("document.getElementById('other').before(document.getElementById('target'))");
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const press = async () => {
    for (const type of ["mousePressed", "mouseReleased"]) await page.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  };
  await press();
  assert.match(String(await page.evaluate(pressLanding)), /^button#other /);
  assert.deepEqual(await page.evaluate("heard"), [], "neither the button under the point nor the document's capture heard the press");
  assert.equal(await page.evaluate("document.activeElement.id"), "field");
  // Once the landing is read nothing is held: a press there reaches the button under it.
  await press();
  assert.deepEqual(await page.evaluate("heard"),
    ["document capture", "other pointerdown", "other mousedown", "other focus", "other pointerup", "other mouseup", "other click"]);
  assert.equal(await page.evaluate("document.activeElement.id"), "other");
});

test("a press whose target moves before the release is held back from the release on and pressed again; one released over a cover while the target stayed put is left alone", { timeout: 60_000 }, async t => {
  const chrome = locateTestChrome();
  if (!chrome) { t.skip("Chrome is required for the press check"); return; }
  const directory = await mkdtemp(join(tmpdir(), "molis-press-release-"));
  const harness = await ChromeHarness.start(directory, { executable: chrome });
  t.after(async () => { await harness?.close(); await rm(directory, { recursive: true, force: true }); });
  assert.ok(harness);
  const page = await harness.page();
  await page.command("Page.navigate", { url: "data:text/html," + encodeURIComponent(PAGE) });
  await page.wait("document.readyState === 'complete' && Array.isArray(window.heard)");
  await page.evaluate("document.getElementById('field').focus()");
  const measure = () => page.evaluate<PressBox>("(() => { const { x, y, width, height } = document.getElementById('target').getBoundingClientRect(); return { x, y, width, height }; })()");
  const centre = (box: PressBox) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const mouse = (type: "mousePressed" | "mouseReleased", point: { x: number; y: number }) =>
    page.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });

  // Pressed in place; the page moves before the release (the target goes up a row, the other button takes the point).
  let box = await measure();
  assert.equal(await page.evaluate(armPress("#target", box)), null);
  await mouse("mousePressed", centre(box));
  await page.evaluate("document.getElementById('other').before(document.getElementById('target'))");
  await mouse("mouseReleased", centre(box));
  assert.match(String(await page.evaluate(pressLanding)), /^button#other .*\(the release: the target had moved to /);
  assert.deepEqual(await page.evaluate("heard"), ["document capture", "target pointerdown", "target mousedown", "target focus"],
    "the press reached the target, and nothing of the release reached the button under it or brought a click anywhere");

  // Measured again where it now is, the next press is the target's click.
  await page.evaluate("heard.length = 0");
  box = await measure();
  assert.equal(await page.evaluate(armPress("#target", box)), null);
  await mouse("mousePressed", centre(box)); await mouse("mouseReleased", centre(box));
  assert.equal(await page.evaluate(pressLanding), null);
  // Moving the button out of its place took its focus, so the press focuses it again.
  assert.deepEqual(await page.evaluate("heard"), ["document capture", "target pointerdown", "target mousedown", "target focus", "target pointerup", "target mouseup", "target click"]);

  // A cover over a target that stayed put takes the release: not a miss, since the target may have acted on the press.
  await page.evaluate("heard.length = 0");
  assert.equal(await page.evaluate(armPress("#target", box)), null);
  await mouse("mousePressed", centre(box));
  await page.evaluate(`(() => { const cover = document.createElement('div'); cover.id = 'cover';
    cover.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh'; document.body.append(cover); })()`);
  await mouse("mouseReleased", centre(box));
  assert.equal(await page.evaluate(pressLanding), null);
  assert.deepEqual(await page.evaluate("heard"), ["document capture", "target pointerdown", "target mousedown"]);
});

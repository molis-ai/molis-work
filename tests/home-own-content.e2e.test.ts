import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { HomeLayoutState, HomePiece } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { BAR_FIELD, sayBelow, sendBelow } from "./fixtures/home-box.js";
import { pageText } from "./fixtures/page-text.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const chrome = sharedGoalChrome();
async function homeWithNote(t: TestContext, projectPlugins: string[]) {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins });
  if (!b) return;
  const url = b.origin + "/projects/" + b.projectId, endpoint = "/projects/" + b.projectId + "/api/host/surface-home";
  const ask = <T>(body: object) => b.evaluate(`molisWorkRequest(${JSON.stringify(endpoint)}, { method: "POST", body: ${JSON.stringify(body)} })`) as Promise<T>;
  const navigate = () => b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  const open = async () => {
    await navigate();
    await b.waitFor(`document.querySelector('[data-home-cell="note"]') && !document.querySelector('[data-home-control="adjust"]').hidden`, 25_000);
  };
  await navigate();
  await ask({ layout: { change: "save", layout: { blocks: [{ id: "note", kind: "text", body: "先看这里" }] } } });
  await open();
  return { b, ask, open };
}

test("a person draws on the home and drops a picture onto it: both are there after a reload, and one step back brings back what was there", { timeout: 120_000 }, async t => {
  const view = await homeWithNote(t, ["todo", "dataset"]); if (!view) return;
  const { b, ask, open } = view;
  await b.waitFor("document.querySelector('[data-home-group]')", 25_000);
  await b.click('[data-home-control="adjust"]');
  await b.click('[data-home-control="add:ink"]');
  await b.waitFor(`document.querySelector('svg[data-home-ink]')`);

  const draw = async (from: readonly [number, number], to: readonly [number, number]) => {
    const box = await b.evaluate(`(() => { const sheet = document.querySelector('svg[data-home-ink]'); sheet.scrollIntoView({ block: "center" }); const { left, top, width, height } = sheet.getBoundingClientRect(); return { left, top, width, height }; })()`) as { left: number; top: number; width: number; height: number };
    const at = ([x, y]: readonly [number, number], type: string, buttons: number) => b.command("Input.dispatchMouseEvent", { type, x: box.left + box.width * x, y: box.top + box.height * y, button: "left", buttons, clickCount: 1 }, b.sessionId);
    await at(from, "mousePressed", 1);
    for (let step = 1; step <= 6; step++) await at([from[0] + (to[0] - from[0]) * step / 6, from[1] + (to[1] - from[1]) * step / 6], "mouseMoved", 1);
    await at(to, "mouseReleased", 0);
  };
  const strokes = "document.querySelectorAll('.home-ink path').length";
  // One stroke right after another, the second in another color: neither waits for the first to be saved.
  await draw([0.1, 0.2], [0.8, 0.7]);
  await b.click('[data-home-control="own:tone:red"]');
  await draw([0.2, 0.8], [0.7, 0.3]);
  assert.equal(await b.evaluate(strokes), 2);
  await b.click('[data-home-control^="own:back:"]');
  assert.equal(await b.evaluate(strokes), 1, "the last stroke is taken back by itself");
  await draw([0.5, 0.1], [0.5, 0.9]);
  // Leaving the drawing saves it at once.
  await b.click('[data-home-control^="cell:open:"][aria-expanded="true"]');
  await b.waitFor(`!document.querySelector('svg[data-home-ink]') && ${strokes} === 2`);

  await b.evaluate(`(() => { const bytes = Uint8Array.from(atob(${JSON.stringify(PNG)}), letter => letter.charCodeAt(0)), files = new DataTransfer();
    files.items.add(new File([bytes], "door.png", { type: "image/png" })); files.items.add(new File(["<svg/>"], "plan.svg", { type: "image/svg+xml" }));
    const cell = document.querySelector('[data-home-cell="note"]'), { left, top, width } = cell.getBoundingClientRect(), at = { bubbles: true, cancelable: true, dataTransfer: files, clientX: left + width / 2, clientY: top + 1 };
    cell.dispatchEvent(new DragEvent("dragover", at)); cell.dispatchEvent(new DragEvent("drop", at)); })()`);
  await b.waitFor(`document.querySelector('.home-picture img')?.naturalWidth === 1`, 15_000);
  await b.waitFor(`document.querySelector('.home-add__said[role="alert"]')?.textContent.includes("plan.svg")`);
  // On a phone everything the person takes hold of is on the page.
  await b.setViewport(390, 844, true);
  await b.waitFor(`[...document.querySelectorAll('[data-home-grip]')].every(grip => { const { left, right, width } = grip.querySelector("svg").getBoundingClientRect(); return left >= 0 && right <= innerWidth && width > 0 && grip.offsetWidth >= 44; })`, 5_000);
  await b.setViewport(1440, 900);
  // It keeps its own shape until the person gives it a height, which it then fills, or stands in whole.
  await b.click('[data-home-control$=":height:tall"]');
  await b.waitFor(`document.querySelector('.home-picture img').offsetHeight === 360 && getComputedStyle(document.querySelector('.home-picture img')).objectFit === "cover"`);
  await b.click('[data-home-control$=":whole:true"]');
  await b.waitFor(`getComputedStyle(document.querySelector('.home-picture img')).objectFit === "contain"`);
  await b.evaluate(`(() => { const caption = document.querySelector('[data-home-cell-caption]'); caption.value = "门口"; caption.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await b.waitFor(`document.querySelector('.home-picture img')?.alt === "门口"`);
  await b.click('[data-home-control="layout:done"]');

  await open();
  await b.waitFor(`document.querySelector('.home-picture img')?.naturalWidth === 1 && ${strokes} === 2`);
  assert.equal(await b.evaluate(`!!(document.querySelector('.home-picture').compareDocumentPosition(document.querySelector('.home-text-block')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true, "it stands where it was let go");
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('.home-ink path')].map(path => path.dataset.tone)`), ["ink", "red"]);

  const undone = await ask<HomeLayoutState & { pieces: Record<string, HomePiece> }>({ layout: { change: "undo" } });
  const photo = undone.layout!.blocks.find(block => block.kind === "piece" && undone.pieces[block.piece_id]?.content.kind === "picture");
  assert.ok(photo?.kind === "piece");
  const picture = undone.pieces[photo.piece_id]!.content;
  assert.equal(picture.kind === "picture" && picture.alt, "", "one step back is the picture before its caption");

  // A separate write removes this picture while the caption still has focus. Only the words can be kept.
  await b.waitFor(`document.querySelector('.home-picture img')?.alt === ""`);
  await b.click('[data-home-control="adjust"]');
  await b.click(`[data-home-control="cell:open:${photo.id}"]`);
  await b.click("[data-home-cell-caption]");
  await b.command("Input.insertText", { text: "门口  右转" }, b.sessionId);
  await ask({ layout: { change: "save", reviewed_layout: undone.layout, layout: { ...undone.layout, blocks: undone.layout!.blocks.filter(item => item.id !== photo.id) } } });
  await b.waitFor(`document.querySelector('[data-home-control="layout:save-new"]')`, 15_000);
  assert.equal(await b.evaluate("document.activeElement.value"), "门口  右转");
  await b.click('[data-home-control="layout:save-new"]');
  await b.waitFor(`document.querySelector('[data-home-status] p')?.textContent === ${JSON.stringify(pageText("zh")("workbench.home.layout.saved"))} && !document.querySelector('.home-picture')`);
  await open();
  assert.deepEqual(await b.evaluate("[...document.querySelectorAll('.home-text-block p')].map(p => p.textContent)"), ["先看这里", "门口  右转"]);
  assert.equal(await b.evaluate("document.querySelectorAll('.home-picture').length"), 0);
});

test("what a person made on the home outlives a save that fails, a page that is left, and a drawing that is redrawn under the pen", { timeout: 120_000 }, async t => {
  const view = await homeWithNote(t, ["todo"]); if (!view) return;
  const { b, ask } = view;
  const saved = async () => (await ask<HomeLayoutState>({ layout: { change: "read" } })).layout!;
  await b.evaluate(`(() => { const send = globalThis.fetch; globalThis.lost = false; globalThis.answers = [];
    globalThis.fetch = async (address, init) => { const body = typeof init?.body === "string" && String(address).includes("surface-home") ? JSON.parse(init.body) : {};
      if (body.draw) { await new Promise(resolve => globalThis.answers.push(resolve)); return new Response(JSON.stringify({ name: "倒数", html: "<p>还有三天</p>", css: "", js: "" }), { headers: { "content-type": "application/json" } }); }
      if (globalThis.lost && body.layout?.change === "save") throw new TypeError("offline");
      if (globalThis.holdSave && body.layout?.change === "save") await new Promise(resolve => globalThis.holdSave.push(resolve));
      return send(address, init); }; })()`);
  const home = `document.querySelector('[data-work-surface="home"]')`, away = (gone: boolean) => b.evaluate(`${home}.hidden = ${gone}`);
  const field = (selector: string, text: string) => b.evaluate(`(() => { const field = document.querySelector('${selector}'); field.focus(); field.value = ${JSON.stringify(text)}; field.dispatchEvent(new InputEvent("input", { bubbles: true })); })()`);
  await b.click('[data-home-control="adjust"]');

  // A save that fails stays on the page through a notice that something else changed the arrangement, and is saved again on one press.
  await b.evaluate("globalThis.lost = true");
  await b.click('[data-home-control="add:text"]');
  await b.waitFor(`document.querySelector('[data-home-control="layout:save-again"]') && document.querySelectorAll('[data-home-cell-body]').length === 1`);
  const mine = await b.evaluate(`document.querySelector('[data-home-cell-body]').dataset.homeCellBody`) as string;
  await b.evaluate("globalThis.lost = false");
  await ask({ layout: { change: "save", layout: { blocks: [{ id: "note", kind: "text", body: "别处改的" }] } } });
  await away(true); await away(false);
  await b.waitFor(`document.querySelector('[data-home-cell="${mine}"]') && document.querySelector('[data-home-control="layout:save-again"]')`, 15_000);
  await b.click('[data-home-control="layout:save-again"]');
  await b.waitFor(`!document.querySelector('[data-home-control="layout:save-again"]')`);
  const retried = (await saved()).blocks;
  assert.ok(retried.some(block => block.id === mine));
  assert.ok(retried.some(block => block.id === "note" && block.kind === "text" && block.body === "别处改的"));

  // Leave mid-sentence and return while the previous change is still saving.
  const note = `[data-home-cell-body="${mine}"]`;
  await field(note, "写");
  await b.evaluate(`globalThis.holdSave = []; document.querySelector('${note}').dispatchEvent(new Event("change", { bubbles: true }))`);
  await b.waitFor("globalThis.holdSave.length === 1");
  await field(note, "写到一半");
  await away(true); await b.waitFor(`!document.querySelector('${note}')`);
  await b.evaluate("globalThis.holdSave.shift()()");
  await b.waitFor("globalThis.holdSave.length === 1");
  await away(false); await b.evaluate("globalThis.holdSave.shift()(); globalThis.holdSave = null");
  await b.waitFor(`document.querySelector('[data-home-cell-body="${mine}"]')?.value === "写到一半"`, 15_000);
  const text = (await saved()).blocks.find(block => block.id === mine)!;
  assert.equal(text.kind === "text" && text.body, "写到一半");

  // A block the assistant finishes while the person looks elsewhere is there when they come back; what they wrote for it survives a new width.
  await b.click('[data-home-control="add:page"]');
  await sayBelow(b, pageText("zh")("workbench.home.draw.this"), "倒数三天");
  const drawn = await b.evaluate("document.querySelector('.home-draw').closest('[data-home-cell]').dataset.homeCell") as string;
  await b.click(`[data-home-control="cell:set:${drawn}:width:3"]`);
  await b.waitFor(`document.querySelector('[data-home-cell="${drawn}"]').dataset.homeWidth === "3"`);
  assert.equal(await b.evaluate(`document.querySelector('${BAR_FIELD}').value`), "倒数三天");
  await sendBelow(b);
  await b.waitFor("globalThis.answers.length === 1");
  await away(true); await b.evaluate("globalThis.answers[0]()"); await b.waitFor(`!document.querySelector('[data-home-cell]')`); await away(false);
  await b.waitFor(`document.querySelector('[data-home-custom-block="${drawn}"]')`, 15_000);

  // The page is drawn again while the pen is down.
  await b.click('[data-home-control="add:ink"]');
  await b.waitFor("document.querySelector('svg[data-home-ink]')");
  const box = await b.evaluate(`(() => { const sheet = document.querySelector('svg[data-home-ink]'); sheet.scrollIntoView({ block: "center" }); const { left, top, width, height } = sheet.getBoundingClientRect(); return { left, top, width, height }; })()`) as { left: number; top: number; width: number; height: number };
  const pen = (type: string, x: number, buttons: number) => b.command("Input.dispatchMouseEvent", { type, x: box.left + box.width * x, y: box.top + box.height / 2, button: "left", buttons, clickCount: 1 }, b.sessionId);
  await pen("mousePressed", 0.2, 1); await pen("mouseMoved", 0.4, 1);
  await b.evaluate(`document.querySelector('[data-home-cell="note"] [data-home-control^="cell:hide"]').click()`);
  await b.waitFor(`!document.querySelector('[data-home-cell="note"]')`);
  await pen("mouseMoved", 0.8, 1); await pen("mouseReleased", 0.8, 0);
  assert.equal(await b.evaluate("document.querySelectorAll('.home-ink path').length"), 1);
  await b.click('[data-home-control="layout:done"]');
  const inks = async () => { const { layout, pieces } = await ask<HomeLayoutState & { pieces: Record<string, HomePiece> }>({ layout: { change: "read" } }); return layout!.blocks.flatMap(block => block.kind === "piece" ? [pieces[block.piece_id]!.content] : []).flatMap(content => content.kind === "ink" ? [content.strokes.length] : []); };
  for (let tries = 0; tries < 40 && (await inks())[0] !== 1; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(await inks(), [1]);
});

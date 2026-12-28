import assert from "node:assert/strict";
import test from "node:test";
import type { HomeLayoutState, HomePiece } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("a person draws on the home and drops a picture onto it: both are there after a reload, and one step back brings back what was there", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo", "dataset"] }); if (!b) return;
  const project = b.projectId!, endpoint = `/projects/${project}/api/host/surface-home`;
  const ask = <T>(body: object) => b.evaluate(`molisWorkRequest(${JSON.stringify(endpoint)}, { method: "POST", body: ${JSON.stringify(body)} })`) as Promise<T>;
  const open = async () => {
    await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
    await b.waitFor(`document.querySelector('[data-home-group]') && !document.querySelector('[data-home-control="adjust"]').hidden`, 25_000);
  };
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await ask({ layout: { change: "save", layout: { blocks: [{ id: "note", kind: "text", body: "先看这里" }] } } });
  await open();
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
  await b.evaluate(`(() => { const caption = document.querySelector('[data-home-cell-caption]'); caption.value = "门口"; caption.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await b.waitFor(`document.querySelector('.home-picture img')?.alt === "门口"`);
  await b.click('[data-home-control="layout:done"]');

  await open();
  await b.waitFor(`document.querySelector('.home-picture img')?.naturalWidth === 1 && ${strokes} === 2`);
  assert.equal(await b.evaluate(`!!(document.querySelector('.home-picture').compareDocumentPosition(document.querySelector('.home-text-block')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true, "it stands where it was let go");
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('.home-ink path')].map(path => path.dataset.tone)`), ["ink", "red"]);

  const undone = await ask<HomeLayoutState & { pieces: Record<string, HomePiece> }>({ layout: { change: "undo" } });
  const picture = undone.layout!.blocks.flatMap(block => block.kind === "piece" ? [undone.pieces[block.piece_id]!.content] : []).find(content => content.kind === "picture");
  assert.equal(picture?.kind === "picture" && picture.alt, "", "one step back is the picture before its caption");
});

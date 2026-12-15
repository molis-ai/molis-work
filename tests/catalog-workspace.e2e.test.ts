import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser } from "./fixtures/board-browser.js";

// The frame specimen on the component board: what decision 101 promises a person, checked on the parts 91B-1 takes into the product.
test("the workbench frame opens its directory, its blocks and a task's record without covering or moving the sheet's words", { timeout: 90_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  await b.setViewport(1440, 900);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=workspace&lang=en` }, sessionId));
  await waitFor("document.readyState === 'complete' && document.querySelector('[data-ws-bench]')?.checkVisibility()");
  const bench = "[data-ws-bench]", shown = (selector: string) => evaluate<boolean>(`document.querySelector(${JSON.stringify(`${bench} ${selector}`)}).checkVisibility()`);
  const apart = () => evaluate<boolean>(`(() => {
    const boxes = [...document.querySelectorAll('${bench} :is([data-ws-sheet], [data-side-block], .mw-ws-dir)')].filter(e => e.checkVisibility()).map(e => e.getBoundingClientRect());
    return boxes.every((a, i) => boxes.every((b, j) => i === j || a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1));
  })()`);

  assert.equal(await shown(".mw-ws-dir"), false, "the directory starts closed");
  await click(`${bench} [data-ws-directory]`);
  assert.equal(await shown(".mw-ws-dir"), true);
  assert.ok(await apart());

  // Two tools: two blocks, in the order they were opened, beside the sheet.
  await click(`${bench} [data-ws-tool=idea]`);
  await click(`${bench} [data-ws-tool=shelf]`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${bench} [data-side-block]')].filter(e => e.checkVisibility()).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(e => e.dataset.sideBlock)`), ["idea", "shelf"]);
  assert.ok(await apart());
  await click(`${bench} [data-side-block=idea] [data-side-fold]`);
  assert.equal(await shown("[data-side-block=idea] .mw-side-block__body"), false);
  await click(`${bench} [data-side-block=idea] [data-side-close]`);
  assert.equal(await evaluate(`document.querySelector('${bench} [data-ws-tool=idea]').getAttribute('aria-pressed')`), "false");
  await click(`${bench} [data-ws-tool=shelf]`);
  await click(`${bench} [data-ws-directory]`);

  // A task's record opens in a tab of its conversation; the board and the conversation stay where they were.
  await click(`${bench} [data-ws-page=talk][role=tab]`);
  const places = `JSON.stringify(['[data-ws-sheet=talk]', '[data-side-block=tasks]'].map(s => { const r = document.querySelector('${bench} ' + s).getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }))`;
  const before = await evaluate<string>(places);
  await click(`${bench} [data-task=reminder]`);
  assert.equal(await evaluate(`document.querySelector('${bench} [role=tab][aria-selected=true][data-record-tab]').dataset.recordTab`), "reminder");
  assert.equal(await shown("[data-ws-panel=reminder]"), true);
  assert.equal(await evaluate(`document.querySelector('${bench} [data-task=reminder]').getAttribute('aria-current')`), "true");
  await click(`${bench} [data-task=phones]`);
  assert.equal(await shown("[data-ws-panel=phones] pre"), true);
  assert.equal(await evaluate(places), before);
  // Closing the open record goes to the one before it; the path's first step goes back to the conversation.
  await click(`${bench} [data-ws-close=phones]`);
  assert.equal(await shown("[data-ws-panel=reminder]"), true);
  await click(`${bench} [data-ws-panel=reminder] .mw-record-path button`);
  assert.equal(await evaluate(`document.querySelector('${bench} [role=tab][aria-selected=true][data-record-tab]').dataset.recordTab`), "");
  assert.equal(await evaluate(`document.querySelectorAll('${bench} .mw-task-line[aria-current]').length`), 0);

  // Nothing spills sideways on a phone.
  await b.setViewport(390, 844);
  assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
  assert.ok(await evaluate(`(() => { const a = document.querySelector('${bench} .mw-bar-circles').getBoundingClientRect(), b = document.querySelector('${bench} .mw-bar-tools').getBoundingClientRect(); return a.right <= b.left; })()`), "the circles and the tools keep apart");
});

import assert from "node:assert/strict";
import test from "node:test";
import { hoverBoardControl } from "./control-hover.js";
import { openBoardBrowser } from "./fixtures/board-browser.js";

// Take the expected ratio from the pixels in each cell, independently of the board’s observers.
const readings = `Array.from(document.querySelectorAll("[data-lang-contrast]"), cell => {
  const style = getComputedStyle(cell);
  const luminance = css => {
    const pixel = document.createElement("canvas").getContext("2d");
    pixel.fillStyle = css;
    pixel.fillRect(0, 0, 1, 1);
    const [r,g,b] = Array.from(pixel.getImageData(0, 0, 1, 1).data, value => {
      const x = value / 255;
      return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const a = luminance(style.color), b = luminance(style.backgroundColor);
  return {
    expected: ((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(1) + " : 1",
    displayed: cell.querySelector("small").textContent
  };
})`;
type Reading = { expected: string; displayed: string };

test("hovering the current page preserves the selected fill and readable number", { timeout: 60_000 }, async t => {
  const board = await openBoardBrowser(t, "empty", undefined, null);
  if (!board) return;
  const { navigate, command, sessionId, origin, evaluate, waitFor } = board;
  await board.setViewport(1024, 800);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=zh` }, sessionId));
  const current = "[data-pagination=page][aria-current=page]";
  const page = `document.querySelector('${current}')`;
  await waitFor(`document.readyState === 'complete' && ${page}?.checkVisibility()`);
  const colors = `(() => { const style = getComputedStyle(${page}); return [style.backgroundColor, style.color]; })()`;
  const resting = await evaluate<string[]>(colors);
  assert.notEqual(resting[0], resting[1]);
  await hoverBoardControl(board, current);
  assert.deepEqual(await evaluate(colors), resting);
});

test("board language, live appearance, calendar and composition examples follow the person’s actions", { timeout: 110_000 }, async t => {
  const board = await openBoardBrowser(t, "empty", undefined, null);
  if (!board) return;
  const { navigate, command, sessionId, origin, evaluate, waitFor, click } = board;
  await board.setViewport(1440, 900);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=zh` }, sessionId));
  await waitFor("document.readyState === 'complete' && document.querySelector('[data-lang-contrast] small')?.textContent.includes(':')");
  // Skin and theme sit in the board's colours popover (#3084): open it as a person would whenever it is closed.
  const inColours = async (target: string) => {
    if (!await evaluate<boolean>("document.getElementById('board-colors').matches(':popover-open')")) await click('[popovertarget="board-colors"]');
    await click(target);
  };
  await inColours("[data-board-skin=workbench]");
  await inColours("#board-colors [data-theme-option=light]");
  const before = await evaluate<Reading[]>(readings);
  assert.ok(before.length > 0);
  assert.deepEqual(before.map(x => x.displayed), before.map(x => x.expected));
  const radii = `Array.from(document.querySelectorAll(".mw-craft-radius"), el => [el.querySelector("code").textContent,
    el.querySelector("small").textContent, getComputedStyle(el).borderTopLeftRadius])`;
  const old = await evaluate<string[][]>(radii);
  await click("[data-look-fade-to]");
  await waitFor("document.documentElement.dataset.look === 'warm'");
  const after = await evaluate<Reading[]>(readings);
  assert.ok(after.some((x, i) => x.expected !== before[i]?.expected), "the new skin actually changed a measured ratio");
  assert.deepEqual(after.map(x => x.displayed), after.map(x => x.expected));
  const changed = await evaluate<string[][]>(radii);
  assert.notDeepEqual(changed, old);
  for (const [token, displayed, measured] of changed) assert.equal(displayed, measured, token);
  await click("[data-look-fade-back]");

  const navigation = await evaluate<number[]>(`(() => {
    const field = document.querySelector('[data-catalog-find]');
    field.value = 'palette';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    let count = 0;
    const link = document.querySelector('[data-catalog-index] a[data-catalog-section]:not([hidden])');
    link.addEventListener('click', e => { e.preventDefault(); count++; });
    return [true, false].map(isComposing => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing, bubbles: true }));
      return count;
    });
  })()`);
  assert.deepEqual(navigation, [0, 1], "a composing Enter stays in the search field");

  const month = "#calendar .mw-calendar:not(.mw-date-picker__popup)";
  const dates = `Array.from(document.querySelectorAll('${month} td:not(.mw-calendar__outside)'), day => day.dataset.date)`;
  assert.equal((await evaluate<string[]>(dates)).length, 30);
  await click(`${month} [data-calendar-step="1"]`);
  assert.deepEqual(await evaluate(dates), Array.from({ length: 31 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`));
  assert.match(await evaluate<string>(`document.querySelector('${month} [data-calendar-title]').textContent`), /10月/u);
  await click(`${month} [data-date="2026-10-31"] button`);
  assert.equal(await evaluate(`document.querySelector('${month} .is-selected').dataset.date`), "2026-10-31");
  await click("#calendar [data-date-picker-open]");
  await click('#calendar .mw-date-picker [data-calendar-step="1"]');
  await click('#calendar .mw-date-picker [data-date="2026-10-31"] button');
  assert.equal(await evaluate("document.querySelector('#calendar [data-date-picker-input]').value"), "2026-10-31");

  await click("[data-lang-demo=forward]");
  assert.equal(await evaluate("document.querySelector('[data-lang-page] [data-page-number]').textContent"), "2");
  await click("[data-lang-demo=ask]");
  assert.equal(await evaluate("document.querySelector('[data-lang-ask-state=attention]').hidden"), false);
  await click("[data-lang-carry-open]");
  await waitFor("document.querySelector('[data-lang-carry-title]')?.checkVisibility()");
  await click("[data-lang-carry-back]");
  await waitFor("document.querySelector('[data-lang-carry-open]')?.checkVisibility()");

  // CBC-05: cause a real overflow, then remove it and retrigger the scoped measurement.
  await evaluate(`(() => {
    const reading = document.querySelector("[data-budget-readout]");
    const stage = reading.parentElement.querySelector("[data-budget-stage]");
    const buttons = document.createElement("div");
    buttons.id = "test-extra-buttons";
    for (let i = 0; i < 13; i++) buttons.append(Object.assign(document.createElement("button"), { textContent: "Demo" }));
    stage.append(buttons);
  })()`);
  await board.setViewport(1260, 870);
  await inColours("#board-colors [data-theme-option=dark]");
  await waitFor("Number(document.querySelector('[data-budget-readout] [data-budget-key=buttons][data-over] b')?.textContent) >= 13");
  const over = await evaluate<number>("Number(document.querySelector('[data-budget-readout] [data-budget-key=buttons] b').textContent)");
  await evaluate("document.querySelector('#test-extra-buttons').remove()");
  await inColours("#board-colors [data-theme-option=light]");
  await waitFor(`Number(document.querySelector('[data-budget-readout] [data-budget-key=buttons] b').textContent) === ${over - 13}`);
});

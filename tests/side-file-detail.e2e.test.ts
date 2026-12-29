import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { pptx } from "./fixtures/office-files.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { captureIndex } from "./fixtures/reading-index.js";
import { openSideTool } from "./fixtures/workbench-bar.js";

test("opening the same presentation in its own tool leaves a single readable detail and restores the chosen width", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  await b.setViewport(1180, 800);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  await b.waitFor("document.querySelector('.mw-bar-circles') && document.querySelector('[data-directory]')");
  const add = (slide: string) => {
    const body = { filename: "年度工作总结-展览与教育项目-修订版.pptx", mime: "application/octet-stream", bytes_base64: Buffer.from(pptx(slide, ["Education programme"])).toString("base64") };
    return b.evaluate<string>(`molisWorkRequest('/api/platform/shelf/items', { body: ${JSON.stringify(body)} }).then(({item}) => item.item_id)`);
  };
  const first = await add("West gallery opens in March"), second = await add("East gallery opens in April");
  assert.notEqual(first, second);
  await openSideTool(b, "files");
  const row = (id: string) => `[data-side-file][data-id="${id}"]`;
  await b.waitFor(`document.querySelector('${row(first)}')?.checkVisibility()`);
  const width = "Number(document.querySelector('.side-panel-divider').getAttribute('aria-valuenow'))";
  await b.click(".side-panel-divider");
  for (const key of ["Home", "ArrowLeft"]) for (const type of ["rawKeyDown", "keyUp"])
    await b.command("Input.dispatchKeyEvent", { type, key, code: key }, b.sessionId);
  const chosen = await b.evaluate<number>(width);
  assert.ok(chosen > 0 && chosen < 320);
  const preview = "document.querySelector('[data-side-files-preview]')";
  const owner = '[data-side-body^="plugin:system.shelf/"] iframe[data-side-frame]';
  const frame = `document.querySelector('${owner}')`;
  await b.click(row(first));
  await b.waitFor(`${preview}.innerText.includes('PPTX') && ${width} === 320`);
  assert.doesNotMatch(await b.evaluate<string>(`${preview}.innerText`), /application\/|octet-stream/u);
  await captureIndex(b, "side-file-available");
  await b.click("[data-side-files-action=open]");
  const shelf = await pluginFrameBrowser(t, b, undefined, owner);
  await shelf.waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('West gallery opens in March')");
  await b.waitFor(`!${preview}.checkVisibility() && ${frame}.checkVisibility()`);
  assert.equal(await b.evaluate(width), 320);
  await shelf.waitFor("document.querySelector('[data-shelf-page]').innerText === '1 / 2'");
  await shelf.click("[data-shelf-next]");
  await shelf.waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('Education programme')");
  await shelf.click("[data-shelf-prev]");
  await shelf.waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('West gallery opens in March')");
  assert.equal(await shelf.evaluate(`(() => {
    const files = [...document.querySelectorAll('[data-shelf-list=materials] [data-shelf-item]')];
    const open = files.findIndex(item => item.getAttribute('aria-expanded') === 'true');
    const preview = document.querySelector('[data-shelf-stage-workspace]').getBoundingClientRect();
    return files.length >= 2 && open >= 0 && files.every((item, index) => {
      const box = item.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight && (index <= open ? box.bottom <= preview.top : box.top >= preview.bottom);
    });
  })()`), true, "the preview leaves the two files in order and within reach");
  await captureIndex(b, "side-file-reading");
  await shelf.click("[data-shelf-more]");
  const send = '[data-shelf-put=""]';
  const press = await shelf.point(send);
  const rowHeight = await shelf.evaluate<number>(`document.querySelector('${send}').getBoundingClientRect().height`);
  await shelf.click(send);
  const destinations = "document.querySelector('.mw-carry-ways:popover-open')";
  await b.waitFor(`${destinations}?.querySelector('[role=menuitem]')?.checkVisibility()`);
  const menu = await b.evaluate<{ top: number; bottom: number }>(`${destinations}.getBoundingClientRect().toJSON()`);
  assert.ok(menu.bottom >= press.y && menu.top <= press.y + rowHeight,
    `destinations should open beside Send at ${press.y}, got ${menu.top}–${menu.bottom}`);
  for (const type of ["rawKeyDown", "keyUp"])
    await b.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
  await b.waitFor(`!${destinations}`);
  await openSideTool(b, "files");
  await b.waitFor(`${preview}.checkVisibility() && !${frame}.checkVisibility()`);
  await b.click("[data-side-files-action=back]");
  await b.waitFor(`!${preview}.checkVisibility() && ${width} === ${chosen}`);
  await b.click(row(second));
  await b.waitFor(`${preview}.checkVisibility() && ${preview}.innerText.includes('PPTX')`);
  assert.ok(await b.evaluate(`!${frame}.checkVisibility()`), "only the requested file is visible");
  await b.click("[data-side-files-action=back]");
  await b.waitFor(`${width} === ${chosen}`);
  await b.click("[data-side-block=files] [data-side-switch]");
  await b.click("[data-side-panel] [data-choice='1']");
  await b.waitFor(`${frame}.checkVisibility() && ${width} === 320`);
  await shelf.waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('West gallery opens in March')");
  await shelf.click("[data-shelf-collapse]");
  await b.waitFor(`${width} === ${chosen}`);
});

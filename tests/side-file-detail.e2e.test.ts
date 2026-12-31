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
  assert.equal(await b.evaluate("document.querySelector('[data-side-block=files] [data-side-switch]').getBoundingClientRect().height"), 28);
  await b.click(row(first));
  await b.waitFor(`${preview}.innerText.includes('PPTX') && ${width} === 320`);
  assert.doesNotMatch(await b.evaluate<string>(`${preview}.innerText`), /application\/|octet-stream/u);
  await b.waitFor(`${preview}.innerText.includes('West gallery opens in March')`);
  await captureIndex(b, "side-file-available");
  await b.click("[data-file-zoom]");
  await b.waitFor("document.querySelector('.side-page-zoom:modal')?.innerText.includes('West gallery opens in March')");
  await b.click("[data-file-close]");
  await b.click("[data-file-next]");
  await b.waitFor(`${preview}.innerText.includes('Education programme')`);
  await b.click("[data-side-files-action=open]");
  const shelf = await pluginFrameBrowser(t, b, undefined, owner);
  await shelf.waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('Education programme')");
  assert.equal(await shelf.evaluate("document.querySelector('[data-shelf-page]').innerText"), "2 / 2");
  assert.deepEqual(await shelf.evaluate("Array.from(document.querySelectorAll('.shelf-tabs button'), el => el.getBoundingClientRect().height)"), [28, 28, 28, 28]);
  await shelf.click("[data-shelf-prev]");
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
  await b.waitFor(`${preview}.innerText.includes('Education programme')`);
  await b.click("[data-side-files-action=back]");
  await b.waitFor(`!${preview}.checkVisibility() && ${width} === ${chosen}`);
  await b.click(row(second));
  await b.waitFor(`${preview}.checkVisibility() && ${preview}.innerText.includes('PPTX')`);
  await b.waitFor(`${preview}.innerText.includes('East gallery opens in April')`);
  assert.ok(await b.evaluate(`!${frame}.checkVisibility()`), "only the requested file is visible");
  await b.click("[data-side-files-action=back]");
  await b.waitFor(`${width} === ${chosen}`);
  await b.click("[data-side-block=files] [data-side-switch]");
  await b.click("[data-side-panel] [data-choice='1']");
  await b.waitFor(`${frame}.checkVisibility() && ${width} === 320`);
  await shelf.waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('West gallery opens in March')");
  await shelf.click("[data-shelf-collapse]");
  await b.waitFor(`${width} === ${chosen}`);

  // P1-21: a corrupted .pptx on page 1 falls back to HTTP 200 with the localized unreadable reason instead of HTTP 400, while page 2 still rejects with 400.
  const broken = await b.evaluate<string>(`molisWorkRequest('/api/platform/shelf/items', { body: ${JSON.stringify({
    filename: "corrupted.pptx",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    bytes_base64: Buffer.from("not a valid pptx archive").toString("base64"),
  })} }).then(({item}) => item.item_id)`);
  await openSideTool(b, "files");
  await b.waitFor(`document.querySelector('${row(broken)}')?.checkVisibility()`);
  const brokenSource = await b.evaluate<string>(`document.querySelector('${row(broken)}').dataset.source`);
  const page1Status = await b.evaluate<number>(
    `fetch('/projects/${b.projectId}/api/side/files/content?source=' + encodeURIComponent(${JSON.stringify(brokenSource)}) + '&kind=shelf_item&id=' + encodeURIComponent(${JSON.stringify(broken)}) + '&page=1').then(r => r.status)`,
  );
  const page2Status = await b.evaluate<number>(
    `fetch('/projects/${b.projectId}/api/side/files/content?source=' + encodeURIComponent(${JSON.stringify(brokenSource)}) + '&kind=shelf_item&id=' + encodeURIComponent(${JSON.stringify(broken)}) + '&page=2').then(r => r.status)`,
  );
  assert.equal(page1Status, 200, "corrupted pptx on page 1 returns HTTP 200 fallback reason");
  assert.equal(page2Status, 400, "corrupted pptx on page > 1 still returns HTTP 400");
  await b.click(row(broken));
  await b.waitFor(`${preview}.checkVisibility() && !${preview}.querySelector('.side-files-problem') && ${preview}.querySelector('[data-side-files-body]')?.innerText.trim().length > 0`);
});

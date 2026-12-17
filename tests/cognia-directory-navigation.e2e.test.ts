import assert from "node:assert/strict";
import test from "node:test";
import { COGNIA_PLUGIN_ID, type Material } from "@molis-ai/molis-work-plugin-cognia";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("Cognia opens a directory material beyond the loaded page or outside the filter and returns to the same list", { timeout: 120_000 }, async t => {
  requiredHeadlessTestBrowser();
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["cognia"] });
  assert.ok(browser);
  const project = `/projects/${browser.projectId}/`;
  const materials = project + `api/plugins/${COGNIA_PLUGIN_ID}/library/materials`;
  const create = async (title: string) => (await browser.web.post<{ material: Material }>(materials, { title, body: "Notes about " + title })).material;
  // The library shows its 50 newest materials first. The workbench directory can already see the next one.
  const archive: Material[] = [];
  for (let n = 0; n < 48; n++) archive.push(await create("River log " + n));
  const outside = await create("Forest"), slow = await create("Hillside"), inside = await create("Meadow");
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + project + "?openPlugin=" + COGNIA_PLUGIN_ID }, browser.sessionId));
  await browser.surfaceReady(COGNIA_PLUGIN_ID);
  const frame = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  const row = (item: Material) => `[data-cognia-id="${item.id}"]`;
  const entry = (item: Material) => `[data-directory-list] [data-directory-plugin="${COGNIA_PLUGIN_ID}"][data-directory-row="${item.id}"]`;
  const current = `JSON.parse(document.querySelector('[data-assistant-context]')?.dataset.assistantContext || '{}').object`;
  const visible = (selector: string) => `document.querySelector('${selector}')?.checkVisibility()`;
  const back = "[data-cognia-action=back]";
  const more = "[data-cognia-action=more]";
  const selected = `[data-cognia-select="${inside.id}"]`;
  const read = async (item: Material) => {
    await browser.click(entry(item));
    await frame.waitFor(`${visible(back)} && ${visible("[data-cognia-heading]")} && ${current}?.id === "${item.id}"`);
    assert.equal(await frame.evaluate("document.querySelector('[data-cognia-heading]').textContent"), item.title);
    assert.ok((await frame.evaluate<string>("document.querySelector('[data-cognia-reading]').innerText")).includes(item.body));
    assert.deepEqual(await frame.evaluate(current), { kind: "cognia_material", id: item.id, version: item.revision, title: item.title });
  };
  const close = async () => {
    await frame.click(back);
    await frame.waitFor(`!${visible(back)} && !${current} && ${visible(row(inside))}`);
  };
  await frame.waitFor(`${visible(more)} && ${visible(row(outside))}`);
  const loaded = await frame.evaluate<string[]>("Array.from(document.querySelectorAll('[data-cognia-id]'), row => row.dataset.cogniaId)");
  const older = archive.find(item => !loaded.includes(item.id));
  assert.ok(older);
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(visible(entry(older)));
  await read(older);
  await close();
  assert.equal(await frame.evaluate(visible(more)), true);
  assert.equal(await frame.evaluate(`document.querySelector('${row(older)}')`), null, "opening a material does not append its page");
  await frame.click(more);
  await frame.waitFor(visible(row(older)));

  await frame.click("[data-cognia-search]");
  await frame.frameCommand("Input.insertText", { text: inside.title });
  await frame.waitFor(`document.querySelectorAll('[data-cognia-id]').length === 1 && ${visible(row(inside))}`);
  await frame.click(selected);
  await read(outside);
  await close();
  const list = `[document.querySelector('[data-cognia-search]').value, document.querySelector('${selected}').checked,
    ...Array.from(document.querySelectorAll('[data-cognia-id]'), row => row.dataset.cogniaId)]`;
  assert.deepEqual(await frame.evaluate(list), [inside.title, true, inside.id]);

  // Deliver the real response after the next choice, even if the client has cancelled the request.
  const deliverAfter = async (item: Material, choose: () => Promise<void>) => {
    await frame.evaluate(`{
      const request = window.molisWorkRequest;
      window.delivered = false;
      window.releaseMaterial = undefined;
      window.molisWorkRequest = Object.assign(async (url, init) => {
        const result = await request(url, init);
        if (String(url).endsWith('/materials/${item.id}')) {
          window.molisWorkRequest = request;
          await new Promise(resolve => window.releaseMaterial = resolve);
          window.delivered = true;
        }
        return result;
      }, request);
    }`);
    await browser.click(entry(item));
    await frame.waitFor("typeof window.releaseMaterial === 'function'");
    try { await choose(); }
    finally { await frame.evaluate("window.releaseMaterial()"); }
    await frame.waitFor("window.delivered");
  };
  await deliverAfter(slow, () => read(inside));
  assert.equal(await frame.evaluate(current + "?.id"), inside.id);
  await deliverAfter(outside, close);
  assert.equal(await frame.evaluate(`!${current} && !${visible(back)}`), true);
  assert.deepEqual(await frame.evaluate(list), [inside.title, true, inside.id]);
});

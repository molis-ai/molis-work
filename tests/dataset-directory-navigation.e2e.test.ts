import assert from "node:assert/strict";
import test from "node:test";
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import type { DatasetRecord } from "@molis-ai/molis-work-plugin-dataset/contract";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("the directory opens a table beyond the first page, saves before switching and ignores a late read", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["dataset"] });
  assert.ok(browser);
  const { web, projectId, navigate, command, sessionId, origin } = browser;
  const project = `/projects/${projectId}`;
  const tables = project + "/api/plugins/" + DATASET_PLUGIN_ID + "/datasets";
  const create = async (title: string) => (await web.post<{ dataset: DatasetRecord }>(tables, { title })).dataset;
  const oldest = await create("Original estimates");
  for (let i = 0; i < 48; i++) await create("Estimates " + i);
  const slow = await create("Earlier choice");
  const latest = await create("Current estimates");
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: origin + project + "/?openPlugin=" + DATASET_PLUGIN_ID }, sessionId));
  await browser.surfaceReady(DATASET_PLUGIN_ID);
  const frame = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const row = (id: string) => `[data-directory-list] [data-directory-plugin="${DATASET_PLUGIN_ID}"][data-directory-row="${id}"]`;
  const selected = 'JSON.parse(document.querySelector("[data-assistant-context]").dataset.assistantContext).object?.id';
  const opened = async ({ id, title }: DatasetRecord) => {
    await frame.waitFor(`document.querySelector('[data-dataset-back]')?.checkVisibility() &&
      document.querySelector('[data-dataset-editor-title]').textContent === ${JSON.stringify(title)} &&
      document.querySelector('[data-dataset-title]').value === ${JSON.stringify(title)} &&
      ${selected} === '${id}' && document.querySelector('[data-assistant-context]').getAttribute('aria-busy') === 'false'`);
  };
  await frame.waitFor("document.querySelectorAll('[data-dataset-id]').length === 50");
  assert.equal(await frame.evaluate(`!!document.querySelector('[data-dataset-id="${oldest.id}"]')`), false);
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`document.querySelector('${row(oldest.id)}')?.checkVisibility()`);
  await browser.click(row(oldest.id));
  await opened(oldest);
  await frame.click("[data-dataset-title]");
  await frame.evaluate("document.querySelector('[data-dataset-title]').select()");
  await frame.frameCommand("Input.insertText", { text: "Reviewed estimates" });
  await browser.click(row(latest.id));
  await opened(latest);
  assert.equal((await web.get<{ dataset: DatasetRecord }>(tables + "/" + oldest.id)).dataset.title, "Reviewed estimates");

  // Deliver the real earlier reply only once the more recent choice is visible.
  await frame.evaluate(`{
    const read = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const result = await read(url, init);
      if (String(url).split('?')[0].endsWith('/datasets/${slow.id}')) {
        window.molisWorkRequest = read;
        await new Promise(resolve => window.releaseTable = resolve);
        window.delivered = true;
      }
      return result;
    }, read);
  }`);
  await browser.click(row(slow.id));
  await frame.waitFor("typeof window.releaseTable === 'function'");
  try {
    await browser.click(row(oldest.id));
    await opened({ ...oldest, title: "Reviewed estimates" });
  } finally { await frame.evaluate("window.releaseTable()"); }
  await frame.waitFor("window.delivered");
  assert.equal(await frame.evaluate(selected), oldest.id);
  await frame.click("[data-dataset-back]");
  await frame.waitFor(`!document.querySelector('[data-dataset-back]').checkVisibility() && !${selected}
    && document.querySelector('[data-dataset-id="${latest.id}"]')?.checkVisibility()`);
  assert.equal(await browser.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "open");
  await browser.click("[data-directory-toggle]");
  await browser.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
});

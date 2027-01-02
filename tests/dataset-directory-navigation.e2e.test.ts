import assert from "node:assert/strict";
import test from "node:test";
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import type { DatasetRecord } from "@molis-ai/molis-work-plugin-dataset/contract";
import { openProject } from "./fixtures/project-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";

test("the directory opens a table beyond the first page, saves before switching and ignores a late read", { timeout: 120_000 }, async t => {
  const browser = await openProject(t, null, { projectPlugins: ["dataset"] });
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
  const pending = ["报价,数量\n20,2", "预计付款时间", "第一轮核价"];
  const tools = ["[data-dataset-csv]", "[data-dataset-ai-prompt]", "[data-dataset-version-note]"];
  const drafts = `${JSON.stringify(tools)}.map(selector => document.querySelector(selector).value)`;
  const back = () => frame.click(".dataset-head [data-panel-back]");
  await frame.click(".dataset-starter [data-dataset-paste-open]");
  await frame.frameCommand("Input.insertText", { text: pending[0] });
  await back();
  await frame.click("#dataset-sheet-more-button");
  await frame.click("[data-open-assist]");
  await frame.frameCommand("Input.insertText", { text: pending[1] });
  await back();
  await frame.click("[data-open-history]");
  await frame.click(tools[2]!);
  await frame.frameCommand("Input.insertText", { text: pending[2] });
  await back();
  assert.deepEqual(await frame.evaluate(drafts), pending);
  await frame.click("[data-dataset-title]");
  await frame.evaluate("document.querySelector('[data-dataset-title]').select()");
  await frame.frameCommand("Input.insertText", { text: "Reviewed estimates" });
  await browser.click(row(latest.id));
  await opened(latest);
  assert.deepEqual(await frame.evaluate(drafts), ["", "", ""]);
  assert.equal((await web.get<{ dataset: DatasetRecord }>(tables + "/" + oldest.id)).dataset.title, "Reviewed estimates");

  // Deliver the real earlier reply only once the more recent choice is visible.
  await frame.evaluate(`{
    const read = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const result = await read(url, init);
      if (String(url).split('?')[0].endsWith('/datasets/${slow.id}/rows')) {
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
  assert.deepEqual(await frame.evaluate(drafts), pending);
  await browser.reloadPage();
  await opened({ ...oldest, title: "Reviewed estimates" });
  assert.deepEqual(await frame.evaluate(drafts), pending, "the platform keeps the drafts across a reload");
  await frame.click("[data-dataset-back]");
  await frame.waitFor(`!document.querySelector('[data-dataset-back]').checkVisibility() && !${selected}
    && document.querySelector('[data-dataset-id="${latest.id}"]')?.checkVisibility()`);
  assert.equal(await browser.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "open");
  await browser.click("[data-directory-toggle]");
  await browser.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
});

test("closing settings keeps the table, and choosing another wins over a slow reload", { timeout: 90_000 }, async t => {
  const browser = await openProject(t, null, { projectPlugins: ["dataset"] });
  assert.ok(browser);
  const project = "/projects/" + browser.projectId;
  const create = async (title: string) => (await browser.web.post<{ dataset: DatasetRecord }>(
    project + "/api/plugins/" + DATASET_PLUGIN_ID + "/datasets", { title },
  )).dataset;
  const saved = await create("Measurements"), next = await create("Results");
  const row = (id: string) => '[data-dataset-id="' + id + '"]';
  const current = 'JSON.parse(document.querySelector("[data-assistant-context]").dataset.assistantContext).object?.id';
  const remembered = `JSON.parse(localStorage.getItem('molis-work-plugin-records:${browser.projectId}') || '{}')['${DATASET_PLUGIN_ID}']`;
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", {
    url: browser.origin + project + "/?openPlugin=" + DATASET_PLUGIN_ID,
  }, browser.sessionId));
  const frame = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  await frame.waitFor(`document.querySelector('${row(saved.id)}')?.checkVisibility()`);
  await frame.click(row(saved.id));
  await frame.waitFor(`${current} === '${saved.id}'`);
  await browser.waitFor(`${remembered} === '${saved.id}'`);
  await browser.click('#mw-account-menu [data-directory-open="settings"]');
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings'");
  await browser.click("[data-cover-close]");
  await browser.surfaceReady(DATASET_PLUGIN_ID);
  await frame.waitFor("document.querySelector('[data-dataset-back]')?.checkVisibility()");
  assert.equal(await frame.evaluate(current), saved.id);

  // Hold the real response for the saved table while the person chooses the other table.
  await pluginFrameInitScript(t, browser, `
    document.addEventListener("molis-work:select-item", event => {
      if (!event.detail?.quiet || event.detail.itemId !== '${saved.id}') return;
      const request = window.molisWorkRequest;
      window.molisWorkRequest = Object.assign(async (url, init) => {
        const reply = await request(url, init);
        if (String(url).split('?')[0].endsWith('/datasets/${saved.id}/rows')) {
          window.molisWorkRequest = request;
          await new Promise(resume => window.releaseRestore = resume);
          window.delivered = true;
        }
        return reply;
      }, request);
    }, true);
  `);
  await browser.reloadPage();
  await frame.waitFor("typeof window.releaseRestore === 'function'");
  try {
    await frame.waitFor(`document.querySelector('${row(next.id)}')?.checkVisibility()`);
    await frame.click(row(next.id));
    await frame.waitFor(`${current} === '${next.id}'`);
  } finally { await frame.evaluate("window.releaseRestore()"); }
  await frame.waitFor("window.delivered");
  await browser.waitFor(`${remembered} === '${next.id}'`);
  assert.equal(await frame.evaluate(current), next.id);
  await frame.click("[data-dataset-back]");
  await frame.waitFor(`!${current} && document.querySelector('${row(next.id)}')?.checkVisibility()`);
});

test("the shared directory finds tables beyond the preview and opens them with the sidebar closed", { timeout: 120_000 }, async t => {
  const browser = await openProject(t, null, { projectPlugins: ["dataset"], requireChrome: true });
  assert.ok(browser);
  const { projectId, origin, sessionId } = browser;
  const path = "/projects/" + projectId;
  const create = async (title: string) => (await browser.web.post<{ dataset: DatasetRecord }>(
    path + "/api/plugins/" + DATASET_PLUGIN_ID + "/datasets", { title },
  )).dataset;
  const first = await create("Workshop <budget>");
  for (let i = 0; i < 61; i++) await create("Workshop " + i);
  const other = await create("Unrelated");
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: origin + path + "/?openPlugin=" + DATASET_PLUGIN_ID }, sessionId));
  const frame = await pluginFrameBrowser(t, browser, DATASET_PLUGIN_ID);
  const toggle = "[data-directory-toggle]", owner = `[data-dir-owner="${DATASET_PLUGIN_ID}"]`;
  const more = `[data-directory-place="${DATASET_PLUGIN_ID}"][data-directory-more]`;
  await frame.waitFor("document.querySelector('[data-mw-open-directory]')?.checkVisibility()");
  await browser.click(toggle);
  await browser.waitFor(`document.querySelector('${owner} [data-dir-search]')?.checkVisibility()`);
  await browser.click(owner + " [data-dir-search]");
  await browser.command("Input.insertText", { text: "Workshop" }, sessionId);
  await browser.waitFor(`document.querySelector('${more}') && !document.querySelector('[data-directory-row][title="Unrelated"]')`);
  await browser.evaluate(`document.querySelector('${more}').scrollIntoView({ block: 'center' })`);
  await browser.click(more);
  const rows = "[...document.querySelectorAll('[data-page-directory-row]')].filter(row => row.checkVisibility())";
  await frame.waitFor(`document.querySelector('[data-page-directory-query]')?.value === "Workshop" && ${rows}.length === 60`);
  assert.equal(await frame.evaluate("document.querySelector('[data-dataset-id]')?.checkVisibility()"), false);
  await browser.click(toggle);
  await frame.click("[data-page-directory-more]");
  await frame.waitFor(`${rows}.length === 62 && !document.querySelector('[data-page-directory-more]')`);
  assert.equal(await frame.evaluate(`${rows}.at(-1).textContent`), first.title);
  await browser.setViewport(600, 840);
  await frame.waitFor("innerWidth <= 600 && document.documentElement.scrollWidth <= innerWidth");
  assert.equal(await frame.evaluate(`${rows}.length`), 62);
  await frame.click("[data-page-directory-back]");
  await frame.waitFor("document.querySelector('[data-mw-open-directory]')?.checkVisibility()");
  await browser.setViewport(390, 844);
  await frame.click("[data-mw-open-directory]");
  await frame.waitFor("document.activeElement.matches('[data-page-directory-query]')");
  await frame.evaluate("document.activeElement.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))");
  await frame.frameCommand("Input.insertText", { text: "budget" });
  await frame.evaluate(`{
    const input = document.activeElement;
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }`);
  await frame.waitFor(`${rows}.length === 1 && ${rows}[0].textContent === ${JSON.stringify(first.title)}`);
  assert.ok(await frame.evaluate("document.documentElement.scrollWidth <= innerWidth"));
  await frame.click("[data-page-directory-row]");
  await frame.waitFor(`document.querySelector('[data-dataset-back]')?.checkVisibility() && document.querySelector('[data-dataset-title]')?.value === ${JSON.stringify(first.title)}`);
  await frame.click("[data-dataset-back]");
  await frame.waitFor(`document.querySelector('[data-page-directory-query]')?.value === "budget" && ${rows}.length === 1`);
  await frame.click("[data-page-directory-back]");
  await frame.waitFor("document.querySelector('[data-mw-open-directory]')?.checkVisibility()");

  // Re-selecting the already open table need not redraw its editor. Back still restores this query.
  await browser.setViewport(1440, 900);
  await frame.click(`[data-dataset-id="${other.id}"]`);
  const editing = "document.querySelector('[data-dataset-back]')?.checkVisibility() && document.querySelector('[data-dataset-title]')?.value === 'Unrelated'";
  await frame.waitFor(editing);
  await browser.click(toggle);
  await browser.waitFor(`document.querySelector('${owner} [data-dir-search]')?.checkVisibility()`);
  const query = owner + " [data-dir-query]";
  if (!await browser.evaluate(`document.querySelector('${query}')?.checkVisibility()`)) await browser.click(owner + " [data-dir-search]");
  await browser.click(query);
  await browser.evaluate(`document.querySelector('${query}').select()`);
  await browser.command("Input.insertText", { text: "Unrelated" }, sessionId);
  await browser.waitFor(`document.querySelector('[data-directory-row="${other.id}"][title="Unrelated"]') && !document.querySelector('${more}')`);
  await browser.click(`.mw-text-dir__group[data-directory-place="${DATASET_PLUGIN_ID}"]`);
  const found = `document.querySelector('[data-page-directory-query]')?.value === "Unrelated" && ${rows}.length === 1`;
  await frame.waitFor(found);
  await frame.click("[data-page-directory-row]");
  await frame.waitFor(editing);
  await frame.click("[data-dataset-back]");
  await frame.waitFor(found);
});

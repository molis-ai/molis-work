// A page whose first read fails says so where it would be, once, and reading again brings it (the failure audit's small items).
import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

const WORKFLOWS = builtinPluginUuid("workflows"), LINGGUANG = builtinPluginUuid("lingguang"), STEP = "[data-molis-failure-step]";

test("the workflow list, a linked spark and the project's default AI tool each say once that they could not be read, and come back", { timeout: 150_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome: sharedGoalChrome(), projectPlugins: ["workflows", "lingguang"] });
  if (!browser) return;
  const { command, sessionId, origin, projectId, web } = browser, base = `/projects/${projectId}`;
  await browser.setViewport(1440, 900);
  const go = (path: string) => browser.navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
  /** While `work` runs, reads of this address do not get through. */
  const unread = async (urlPattern: string, work: () => Promise<void>) => {
    const off = browser.on("Fetch.requestPaused", (event, session) => {
      if (session !== sessionId) return;
      const write = (event.request as { method: string }).method !== "GET";
      void command(write ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId: String(event.requestId), ...(write ? {} : { errorReason: "ConnectionFailed" }) }, sessionId);
    });
    await command("Fetch.enable", { patterns: [{ urlPattern }] }, sessionId);
    try { await work(); } finally { off(); await command("Fetch.disable", {}, sessionId); }
  };

  const flows = await pluginFrameBrowser(t, browser, WORKFLOWS), list = "document.querySelector('[data-wf-list]')";
  await unread(`*/plugins/${WORKFLOWS}/workflows?page_size*`, async () => {
    await go(`${base}/?openPlugin=${WORKFLOWS}`);
    await flows.waitFor(`${list}?.querySelector('.mw-empty--error')?.checkVisibility()`);
    assert.equal(await flows.evaluate(`${list}.querySelector('.mw-loading')`), null, "it is not still loading");
    await flows.click(`[data-wf-list] ${STEP}`);
    await flows.waitFor(`${list}.querySelector('${STEP}')?.disabled === false`);
  });
  await flows.click(`[data-wf-list] ${STEP}`);
  await flows.waitFor(`${list}.querySelector('.wf-empty')?.checkVisibility() && !${list}.querySelector('.mw-empty--error')`);

  const { spark } = await web.post<{ spark: { id: string } }>(`${base}/api/plugins/${LINGGUANG}/sparks`, { title: "一盏灯", body: "刚亮" });
  const sparks = await pluginFrameBrowser(t, browser, LINGGUANG);
  await unread(`*/plugins/${LINGGUANG}/sparks*`, async () => {
    await go(`${base}/?openPlugin=${LINGGUANG}&openItem=${spark.id}`);
    await sparks.waitFor(`[...document.querySelectorAll('${STEP}')].some(step => step.checkVisibility())`);
    await sparks.evaluate("new Promise(resolve => setTimeout(resolve, 300))");
    assert.equal(await sparks.evaluate(`[...document.querySelectorAll('${STEP}')].filter(step => step.checkVisibility()).length`), 1, "said in one place");
  });

  const runtime = "document.querySelector('[data-project-runtime]')";
  await unread("*/api/project-settings/runtime*", async () => {
    await go(`${base}/`);
    await browser.click("[data-project-panel] [data-directory-open=project-settings]");
    await browser.waitFor(`${runtime}?.querySelector('.settings-form-error ${STEP}')?.checkVisibility()`);
    assert.equal(await browser.evaluate(`${runtime}.querySelector('select').disabled`), true);
  });
  await browser.evaluate(`${runtime}.querySelector('${STEP}').click()`);
  await browser.waitFor(`!${runtime}.querySelector('select').disabled && ${runtime}.querySelector('.settings-form-error').hidden`);
});

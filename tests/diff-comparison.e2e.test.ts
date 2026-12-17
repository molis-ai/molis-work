import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { DIFF_PLUGIN_ID } from "@molis-ai/molis-work-plugin-diff";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";

test("129-2 Diff opens the two pinned versions, escapes file content and refreshes without reading live edits", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const { project_id } = await home.project("Shipping notes", [DIFF_PLUGIN_ID]);
  const prefix = "/projects/" + project_id, directory = join(home.home, "shipping-notes");
  await mkdir(directory);
  const { workspace_id } = await setProjectDefaultFolder(home.web, project_id, directory);
  const file = join(directory, "notes.txt");
  const before = "Ship on Friday\n";
  await writeFile(file, before);
  await home.web.post(prefix + "/api/materials/capture", { workspace_id, path: ["notes.txt"],
    fingerprint: createHash("sha256").update(before).digest("hex"), port: "before" });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, DIFF_PLUGIN_ID);
    const next = prefix + "/?openPlugin=" + DIFF_PLUGIN_ID;
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(next) });
    await frame.waitFor("document.querySelector('[data-phase=waiting]')?.textContent.includes('Before')", 30_000);
    assert.equal(await page.evaluate("!!document.querySelector('[data-companion-content]')"), false);
    const materials = '[data-coding-companion=workbench][data-companion="' + DIFF_PLUGIN_ID + '"] [data-companion-open=materials]';
    assert.equal(await frame.evaluate(`document.querySelector(${JSON.stringify(materials)})?.textContent.trim()`), "Open materials");
    assert.doesNotMatch(await frame.evaluate<string>("document.body.innerText"), /diff\.stage\./);
    const after = 'Ship <em>on Monday</em> </script><script>window.ran=true</script>';
    await writeFile(file, after + "\n");
    await frame.click(materials);
    await page.wait("document.querySelector('[data-side-files-root]')?.checkVisibility()");
    assert.equal(await page.evaluate("document.body.dataset.desktopSurface"), DIFF_PLUGIN_ID);
    await page.click('[data-side-file] span[title="notes.txt"]');
    await page.wait(`document.querySelector('[data-side-materials-window]')?.textContent.includes(${JSON.stringify(after)})`);
    await page.click("[data-side-materials=pin]");
    await page.click("[data-side-materials-menu] [data-port=after]");
    await frame.waitFor("document.querySelector('[data-phase=ready] .mw-diff-rows')", 30_000);
    const rows = "document.querySelector('.mw-diff-rows').textContent";
    assert.ok(await frame.evaluate(rows + ".includes('Ship on Friday')"));
    assert.ok(await frame.evaluate(rows + ".includes(" + JSON.stringify(after) + ")"));
    assert.equal(await frame.evaluate("!!(window.ran || document.querySelector('.mw-diff-rows :is(em,script)'))"), false);
    await writeFile(file, "Live only\n");
    await frame.evaluate("window.firstRows = document.querySelector('.mw-diff-rows'); void 0");
    await frame.click("[data-companion-refresh]");
    await frame.waitFor("!window.firstRows.isConnected && document.querySelector('.mw-diff-rows')", 30_000);
    assert.ok(await frame.evaluate(rows + ".includes(" + JSON.stringify(after) + ")"));
    assert.equal(await frame.evaluate(rows + ".includes('Live only')"), false);
  } finally { await browser.close(); }
});

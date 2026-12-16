import assert from "node:assert/strict";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./dedicated-headless-browser.ts";
import { pluginFrameBrowser } from "./plugin-frame-browser.ts";

export async function exercisePage(home, project, id, create, disable) {
  const browser = await ChromeHarness.start(home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  const cleanups = [];
  const context = { after(cleanup) { cleanups.push(cleanup); } };
  try {
    await create("<b>Notebook</b>");
    const page = await browser.page();
    await page.viewport(1440, 900);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: expression => page.evaluate(expression) };
    await page.command("Page.navigate", { url: project + "/?openPlugin=" + id });
    const stage = await pluginFrameBrowser(context, driver, id);
    const rows = "[...document.querySelectorAll('.probe-notes li')].map(row => row.textContent)";
    await stage.waitFor(rows + ".length === 1");
    const initial = await stage.evaluate(rows);
    assert.equal(await stage.evaluate("!!document.querySelector('.probe-notes b')"), false);
    await create("Second");
    await stage.click("[data-ui-client-root] button");
    await stage.waitFor(rows + ".length === 2");
    const refreshed = await stage.evaluate(rows);
    await stage.click("[data-ui-client-root] button:last-child");
    const owner = '[data-side-body="plugin:' + id + '/aside"] iframe';
    const aside = await pluginFrameBrowser(context, driver, id, owner);
    await aside.waitFor(rows + ".length === 2");
    for (const frame of [stage, aside]) {
      assert.equal(await frame.evaluate("!!document.querySelector('link[href$=\"/molis-work-plugin-base.css\"]')?.sheet"), true);
      assert.equal(await frame.evaluate("(() => { try { return parent.document.title; } catch (error) { return error.name; } })()"), "SecurityError");
    }
    const side = await aside.evaluate(rows);
    const third = "Third  line\n保留  空格";
    await create(third);
    for (const frame of [aside, stage]) {
      const refresh = "[data-ui-client-root] button";
      await frame.click(refresh);
      await frame.waitFor(rows + ".length === 3");
      assert.equal(await frame.evaluate("document.activeElement === document.querySelector('[data-ui-client-root] button')"), true);
      assert.deepEqual(await frame.evaluate(rows), [...refreshed, third]);
      assert.equal(await frame.evaluate("document.querySelector('.probe-notes li:last-child').innerText"), third);
    }
    assert.equal((await disable()).status, 200);
    const frames = owner + ', [data-work-surface="' + id + '"] iframe';
    await page.wait("!document.querySelector(" + JSON.stringify(frames) + ")");
    return { initial, refreshed, side };
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await browser.close();
  }
}

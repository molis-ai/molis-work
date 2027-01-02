import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { inviteFixture } from "./fixtures/im-invites.js";

test("a Japanese continuation page localizes pairing errors, preview and receipt while preserving the person's update", async t => {
  const server = await inviteFixture(t);
  const words = (JSON.parse(await readFile(new URL("../apps/workbench/resources/locales/ja.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
  const browser = await ChromeHarness.start(server.home, { executable: requiredHeadlessTestBrowser() });
  try {
    const page = await browser.page();
    await page.command("Network.enable");
    await page.command("Network.setExtraHTTPHeaders", { headers: { "Accept-Language": "ja-JP, en;q=0.5" } });
    await page.command("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
    await page.command("Page.navigate", { url: server.origin + "/continuity" });
    await page.wait("document.querySelector('#login')?.hidden === false");
    await page.viewport(390, 844);
    for (const touch of [false, true]) {
      await page.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
      await page.wait(`matchMedia('(pointer: coarse)').matches === ${touch}`);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#refresh, #login-form button[type=submit]')].map(el =>
        [el.offsetHeight, ${touch} ? el.clientHeight : el.offsetHeight])`), Array(2).fill([touch ? 44 : 28, 28]));
    }
    await page.fill("#code", "invalid-code");
    await page.fill("#name", words["workbench.local-collab.continuity.demo-member"]!);
    await page.click("#login-form button[type=submit]");
    await page.wait("document.querySelector('#notice').textContent !== ''");
    assert.equal(await page.evaluate("document.querySelector('#notice').textContent"), words["workbench.local-collab.error.code-expired"]);
    await page.command("Page.navigate", { url: server.origin + "/continuity?preview" });
    await page.wait("document.querySelector('.work-item')");
    assert.equal(await page.evaluate("document.documentElement.lang"), "ja-JP");
    assert.equal(await page.evaluate("document.title"), words["workbench.local-collab.continuity.page-title"]);
    assert.equal(await page.evaluate("document.querySelector('#identity').textContent"), words["workbench.local-collab.continuity.demo-member"]);
    assert.equal(await page.evaluate("document.querySelector('input[name=next_actor]').value"), words["workbench.local-collab.continuity.demo-member"]);
    assert.equal(await page.evaluate("document.querySelector('.work-item .status').textContent"), words["workbench.local-collab.continuity.open"]);
    await page.click(".work-item details summary");
    const update = "タイトル：<確認>\n\n{body}";
    await page.fill("textarea[name=summary]", update);
    await page.click("form[data-progress] button[type=submit]");
    await page.wait("document.querySelector('#notice').textContent !== ''");
    assert.equal(await page.evaluate("document.querySelector('#notice').textContent"), words["workbench.local-collab.continuity.demo-saved"]);
    assert.equal(await page.evaluate("document.querySelector('.work-item .progress').textContent"), update);
  } finally {
    await browser.close();
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { inviteFixture } from "./fixtures/im-invites.js";

test("a Japanese continuation page localizes pairing errors, preview and receipt while preserving the person's update", async t => {
  const server = await inviteFixture(t);
  const words = JSON.parse(await readFile(new URL("../modules/local-collab/public/locales/ja.json", import.meta.url), "utf8"));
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
    await page.fill("#name", words["demo-member"]);
    await page.click("#login-form button[type=submit]");
    await page.wait("document.querySelector('#notice').textContent !== ''");
    assert.equal(await page.evaluate("document.querySelector('#notice').textContent"), words["code-invalid"]);
    await page.command("Page.navigate", { url: server.origin + "/continuity?preview" });
    await page.wait("document.querySelector('.work-item')");
    assert.equal(await page.evaluate("document.documentElement.lang"), "ja");
    assert.equal(await page.evaluate("document.title"), words["page-title"]);
    assert.equal(await page.evaluate("document.querySelector('#identity').textContent"), words["demo-member"]);
    assert.equal(await page.evaluate("document.querySelector('input[name=next_actor]').value"), words["demo-member"]);
    assert.equal(await page.evaluate("document.querySelector('.work-item .status').textContent"), words.open);
    await page.click(".work-item details summary");
    const update = "タイトル：<確認>\n\n{body}";
    await page.fill("textarea[name=summary]", update);
    await page.click("form[data-progress] button[type=submit]");
    await page.wait("document.querySelector('#notice').textContent !== ''");
    assert.equal(await page.evaluate("document.querySelector('#notice').textContent"), words["demo-saved"]);
    assert.equal(await page.evaluate("document.querySelector('.work-item .progress').textContent"), update);
  } finally {
    await browser.close();
  }
});

// Merged from tests/discussion-flow.e2e.test.ts
test("a failed project switch keeps export on the visible project", async t => {
  const server = await inviteFixture(t);
  const browser = await ChromeHarness.start(server.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `
    const entries = [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta" }];
    globalThis.fetch = async path => {
      if (path.endsWith("/session")) return Response.json({member:{id:"owner"}, projects:entries, devices:[]});
      if (path.endsWith("/projects/a")) return Response.json({project:entries[0], items:[], artifacts:[], members:[]});
      if (path.endsWith("/assets")) globalThis.exportPath = path;
      return Response.json({error:"offline"}, {status:503});
    };
    globalThis.EventSource = class { addEventListener() {} close() {} };
  ` });
  await page.command("Page.navigate", { url: server.origin + "/continuity" });
  await page.wait("document.querySelector('#project-title')?.textContent === 'Alpha'");
  await page.click('[data-project="b"]');
  await page.wait("document.querySelector('#notice.error')?.textContent.trim()");
  assert.equal(await page.evaluate("document.querySelector('#project-title').textContent"), "Alpha");
  await page.click("#export");
  await page.wait("globalThis.exportPath");
  assert.equal(await page.evaluate("globalThis.exportPath"), "/continuity/api/projects/a/assets");
});

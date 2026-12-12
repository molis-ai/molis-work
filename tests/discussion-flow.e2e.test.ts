import assert from "node:assert/strict";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { inviteFixture } from "./fixtures/im-invites.js";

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
  await page.wait("document.querySelector('#notice').textContent === 'offline'");
  assert.equal(await page.evaluate("document.querySelector('#project-title').textContent"), "Alpha");
  await page.click("#export");
  await page.wait("globalThis.exportPath");
  assert.equal(await page.evaluate("globalThis.exportPath"), "/continuity/api/projects/a/assets");
});

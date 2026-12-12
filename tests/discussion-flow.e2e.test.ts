import assert from "node:assert/strict";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { DISCUSSION_UNIFIED_CLIENT_SCRIPT } from "../apps/workbench/dist/discussion-unified.js";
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

test("a discussion post is acknowledged even if refreshing the list fails", async t => {
  const server = await inviteFixture(t);
  const browser = await ChromeHarness.start(server.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: server.origin + "/continuity?preview" });
  await page.wait("document.querySelector('.work-item')");
  await page.evaluate(`
    document.body.dataset.projectId = "a";
    document.body.innerHTML = '<form data-discussion-dock-form><textarea data-discussion-dock-input></textarea><button>Send</button><span data-discussion-dock-status></span></form><button data-discussion-invite>Invite</button><p data-discussion-invite-note hidden></p>';
    globalThis.t = {text: key => key};
    globalThis.posts = [];
    globalThis.invites = 0;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("permission denied"); } } });
    globalThis.molisWorkSubscribeShellEvents = () => ({close() {}});
    globalThis.molisWorkRequest = async (path, {body}) => {
      if (path.endsWith("/invite/rotate")) { invites++; return {}; }
      if (path.endsWith("/session")) return {member:{id:"me"}};
      if (path.endsWith("/room")) return {room:{id:"r"}};
      if (path.endsWith("/messages") && body) posts.push(body.body);
      if (path.includes("/messages?") && posts.length) throw new Error("offline");
      return {};
    };
    ${DISCUSSION_UNIFIED_CLIENT_SCRIPT}
    molisWorkDiscussion.ensureReady()
  `);
  await page.click("[data-discussion-invite]");
  await page.wait("!document.querySelector('[data-discussion-invite-note]').hidden");
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-invite-note]').textContent"), "workbench.discussion.invite-copy-failed");
  assert.ok(await page.evaluate("new URL(document.querySelector('[data-discussion-invite-note] input').value).searchParams.has('invite')"));
  assert.equal(await page.evaluate("invites"), 1);
  await page.fill("textarea", "sent once");
  await page.click("button");
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent.includes('offline')");
  assert.equal(await page.evaluate("document.querySelector('textarea').value"), "");
  await page.click("button");
  assert.deepEqual(await page.evaluate("posts"), ["sent once"]);
});

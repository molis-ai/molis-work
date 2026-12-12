import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

async function discussion(t: TestContext) {
  const f = await serveHomeRuntime(t);
  const { project_id } = await f.project("Discussion");
  const browser = await ChromeHarness.start(f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: f.origin + "/projects/" + project_id + "/" });
  await page.wait("globalThis.molisWorkDiscussion && document.querySelector('[data-side-tab=discussion]')");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("document.querySelector('[data-discussion-dock-name-form]')?.checkVisibility()");
  await page.fill("[data-discussion-dock-name-form] input", "Lee");
  await page.click("[data-discussion-dock-name-form] button");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  // Control refresh timing explicitly. Reads and writes still go to the project's local IM service.
  await page.evaluate(`(async () => {
    molisWorkDiscussion.closeEvents();
    const request = globalThis.molisWorkRequest;
    const {room} = await request('/im/api/projects/' + document.body.dataset.projectId + '/room', {body:{}});
    globalThis.roomPath = '/im/api/rooms/' + room.id;
    globalThis.readMessages = async () => (await request(roomPath + '/messages?limit=50')).messages.map(m => m.body);
    globalThis.imRequest = request;
  })()`);
  return page;
}

test("Project discussion retries a lost acknowledgement once per message and refreshes a confirmed send without writing twice", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`
    globalThis.writes = [];
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path === roomPath + '/messages' && options?.body) {
        writes.push(options.body.client_id);
        const response = await imRequest(path, options);
        if (writes.length === 2) throw Error('lost acknowledgement');
        return response;
      }
      if (path.startsWith(roomPath + '/messages?') && globalThis.failRead) {
        globalThis.failRead = false;
        throw Error('read failed');
      }
      return imRequest(path, options);
    }, imRequest);
    globalThis.failRead = true;
  `);
  const input = "[data-discussion-dock-input]";
  await page.fill(input, "confirmed");
  await page.click("[data-discussion-dock-send]");
  await page.wait("document.querySelector('[data-discussion-dock-status] button')");
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-dock-input]').value"), "");
  assert.equal(await page.evaluate("molisWorkDiscussion.draftAdapter().read()"), "");
  await page.click("[data-discussion-dock-status] button");
  await page.wait("document.querySelector('[data-discussion-dock-messages] [data-message]')");
  assert.deepEqual(await page.evaluate("readMessages()"), ["confirmed"]);

  const send = "molisWorkDiscussion.send('same content')";
  assert.equal(await page.evaluate(`(async () => (await ${send}).state)()`), "failed");
  assert.deepEqual(await page.evaluate(`Promise.all([${send}, ${send}]).then(results => results.map(r => r.state))`), ["sent", "sent"]);
  await page.evaluate(send);
  const ids = await page.evaluate<string[]>("writes");
  assert.equal(ids.length, 4);
  assert.equal(ids[1], ids[2], "uncertain retry reuses the client id");
  assert.notEqual(ids[2], ids[3], "a new intentional send gets a fresh id");
  assert.deepEqual(await page.evaluate("readMessages()"), ["confirmed", "same content", "same content"]);
});

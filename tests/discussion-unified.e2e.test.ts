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

test("Project discussion locates the original beyond two pages and keeps the selected window until Latest", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`(async () => {
    const post = (route, body) => imRequest(roomPath + route, {body:{client_id:crypto.randomUUID(),...body}});
    const {message} = await post('/messages', {body:'original source'});
    const {thread} = await post('/threads', {title:'Topic',source_message_id:message.id});
    globalThis.sourceId = message.id;
    globalThis.topicId = thread.id;
    for (let i=1; i<=100; i++) await post('/messages', {body:'following ' + i});
    await molisWorkDiscussion.openInBottom(thread.id);
    await molisWorkDiscussion.dockRight();
  })()`);
  const latest = "[data-discussion-dock-latest]";
  const jump = "[data-discussion-dock-jump-source]";
  const stream = "document.querySelector('[data-discussion-dock-messages]')";
  await page.click(jump);
  await page.wait(`${stream}.querySelector('[data-highlight=true]')?.dataset.message === sourceId`);
  assert.ok(await page.evaluate(`(() => {
    const box = ${stream}.getBoundingClientRect(), row = ${stream}.querySelector('[data-message]').getBoundingClientRect();
    return row.top >= box.top && row.bottom <= box.bottom;
  })()`));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  assert.ok(await page.evaluate(`${stream}.querySelector('[data-message]').dataset.message === sourceId`));
  await page.click(latest);
  await page.wait(`${stream}.querySelectorAll('[data-message]').length === 50 && ${stream}.lastElementChild.textContent.includes('following 100')`);

  // A late history request cannot overwrite the topic selected in the meantime.
  await page.evaluate(`(async () => {
    await molisWorkDiscussion.openInBottom(topicId);
    await molisWorkDiscussion.dockRight();
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      const response = await imRequest(path, options);
      if (path.includes('&before=')) {
        await new Promise(resolve => { globalThis.releaseHistory = resolve; });
        globalThis.returnedHistory = true;
      }
      return response;
    }, imRequest);
  })()`);
  await page.click(jump);
  await page.wait("!!globalThis.releaseHistory");
  await page.evaluate("molisWorkDiscussion.openInBottom(topicId)");
  await page.evaluate("releaseHistory()");
  await page.wait("globalThis.returnedHistory");
  assert.ok(await page.evaluate(`molisWorkDiscussion.target().threadId === topicId && !${stream}.querySelector('[data-highlight]')`));

  await page.evaluate(`(async () => {
    await molisWorkDiscussion.dockRight();
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      const result = await imRequest(path, options);
      if (path.includes('&before=')) result.messages = result.messages.filter(m => m.id !== sourceId);
      return result;
    }, imRequest);
  })()`);
  await page.click(jump);
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.message-unavailable')");
  assert.equal(await page.evaluate(`${stream}.querySelectorAll('[data-message]').length`), 50);
});

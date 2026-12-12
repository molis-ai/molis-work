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
  assert.equal(await page.evaluate("document.querySelectorAll('[data-discussion-invite]').length"), 0);
  const invitation = await page.evaluate(`(async () => {
    const response = await fetch(roomPath + '/invite/rotate', { method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({client_id:crypto.randomUUID(), token:crypto.randomUUID().replaceAll('-', '').repeat(2)}) });
    return [response.status, (await response.json()).code];
  })()`);
  assert.deepEqual(invitation, [403, "im.project_invite"]);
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

test("Discussion search in the right rail and bottom selects a hit, pages, retries, and ignores a superseded query", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`(async () => {
    for (let i=0; i<=50; i++) {
      const body = i <= 12 ? 'needle ' + i : 'filler ' + i;
      const {message} = await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body}});
      if (!i) globalThis.oldest = message.id;
    }
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path.includes('/search?')) {
        const query = new URL(path, location.href).searchParams;
        if (query.get('q') === 'filler') await new Promise(resolve => { globalThis.resumeSearch = resolve; });
        if (query.has('cursor') && !globalThis.failedOnce) {
          globalThis.failedOnce = true;
          throw Error('temporary outage');
        }
        const response = await imRequest(path, options);
        if (query.get('q') === 'filler') globalThis.staleReturned = true;
        return response;
      }
      return imRequest(path, options);
    }, imRequest);
  })()`);
  const input = "[data-discussion-dock-search]", results = "[data-discussion-dock-search-results]";
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill(input, "filler");
  await page.wait("!!globalThis.resumeSearch");
  await page.fill(input, "needle");
  await page.wait(`document.querySelectorAll('${results} button').length === 13`);
  await page.evaluate("resumeSearch()");
  await page.wait("globalThis.staleReturned");
  assert.equal(await page.evaluate(`document.querySelector('${results}').textContent.includes('filler')`), false);
  await page.click(results + " button:last-child");
  await page.wait(`document.querySelector('${results} [role=alert] button')`);
  await page.click(results + " [role=alert] button");
  await page.wait(`document.querySelector('${results}').lastElementChild.textContent.endsWith('needle 0')`);
  assert.equal(await page.evaluate(`document.querySelectorAll('${results} button').length`), 13);
  await page.click(results + " button:last-child");
  await page.wait("document.querySelector('[data-discussion-dock-messages] [data-highlight=true]')?.dataset.message === oldest");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock-drawer]').hidden"));

  await page.click("[data-discussion-return-bottom]");
  await page.wait("!document.querySelector('[data-discussion-side]').hidden");
  if (!await page.evaluate("document.querySelector('[data-discussion-search]').checkVisibility()")) {
    await page.click("[data-assistant-side-toggle]");
  }
  await page.fill("[data-discussion-search]", "needle 0");
  await page.wait("document.querySelector('[data-discussion-search-results] button')");
  await page.click("[data-discussion-search-results] button");
  await page.wait("document.querySelector('[data-discussion-messages] [data-highlight=true]')?.dataset.message === oldest");
  await page.fill("[data-discussion-search]", "nonexistent");
  await page.wait("document.querySelector('[data-discussion-search-results] .mw-disc-empty')");
  await page.fill("[data-discussion-search]", "");
  await page.wait("document.querySelector('[data-discussion-search-results]').hidden");
});

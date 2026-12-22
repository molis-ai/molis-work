import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { randomUUID } from "node:crypto";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

async function discussion(t: TestContext, goal?: string) {
  const f = await serveHomeRuntime(t);
  const { project_id } = await f.project("Discussion", goal ? [builtinPluginUuid("goals")] : []);
  if (goal) {
    const response = await f.request("/projects/" + project_id + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
      method: "POST", body: { title: goal, outcome: "Share the project goal", idempotency_key: randomUUID() },
    });
    assert.equal(response.status, 201);
  }
  const browser = await ChromeHarness.start(f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: f.origin + "/projects/" + project_id + "/" });
  await page.wait("globalThis.molisWorkDiscussion && document.querySelector('[data-side-tool=discussion]')");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("document.querySelector('[data-discussion-dock-name-form]')?.checkVisibility()");
  await page.fill("[data-discussion-dock-name-form] input", "Lee");
  await page.click("[data-discussion-dock-name-form] button");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  await connect(page);
  return page;
}

async function connect(page: Awaited<ReturnType<ChromeHarness["page"]>>) {
  // Control refresh timing explicitly. Reads and writes still go to the project's local IM service.
  await page.evaluate(`(async () => {
    molisWorkDiscussion.closeEvents();
    const request = globalThis.molisWorkRequest;
    const {room} = await request('/im/api/projects/' + document.body.dataset.projectId + '/room', {body:{}});
    globalThis.roomPath = '/im/api/rooms/' + room.id;
    globalThis.readMessages = async () => (await request(roomPath + '/messages?limit=50')).messages.map(m => m.body);
    globalThis.imRequest = request;
    globalThis.discussionDraft = () => molisWorkDiscussion.draftAdapter().read();
  })()`);
}

const bottomInput = "[data-assistant-composer] .mw-composer__input";
const railInput = "[data-discussion-dock-input]";

async function returnToBottom(page: Awaited<ReturnType<typeof discussion>>) {
  await page.click("[data-discussion-return-bottom]");
  await page.wait(`document.querySelector('[data-assistant-island]').dataset.receiver === 'discussion' &&
    document.querySelector('${bottomInput}')?.checkVisibility() && !document.querySelector('[data-discussion-side]').hidden`);
  if (!await page.evaluate("document.querySelector('[data-discussion-search]').checkVisibility()")) {
    await page.click("[data-assistant-side-toggle]");
  }
}

test("CUI-11: a file beside a folded discussion does not acknowledge messages the person could not see", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  // Leave room for both blocks. In a short window opening Files can already fold the discussion.
  await page.command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, mobile: false, deviceScaleFactor: 1 });
  await page.evaluate(`(async () => {
    const {message} = await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(), body:'Arrived during reading'}});
    globalThis.sourceId = message.id;
    document.dispatchEvent(new CustomEvent('molis:side-open', {detail: {tab:'files'}}));
    const started = Promise.withResolvers();
    globalThis.hold = Promise.withResolvers();
    globalThis.acknowledged = [];
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path === roomPath + '/read' && options?.body) acknowledged.push(options.body.message_id);
      const value = await imRequest(path, options);
      if (path.startsWith(roomPath + '/messages?')) {
        started.resolve();
        await hold.promise;
      }
      return value;
    }, imRequest);
    globalThis.loadingRoom = molisWorkDiscussion.openInSide();
    await started.promise;
  })()`);
  const toggle = "[data-side-block=discussion] [data-side-fold]";
  await page.wait("document.querySelector('[data-side-block=files]:not([data-folded])')?.checkVisibility() && document.querySelector('[data-discussion-dock]').checkVisibility()");
  await page.click(toggle);
  await page.wait("document.querySelector('[data-side-block=files]').checkVisibility() && !document.querySelector('[data-discussion-dock]').checkVisibility()");
  await page.evaluate("hold.resolve(); loadingRoom");
  assert.deepEqual(await page.evaluate("acknowledged"), []);
  await page.click(toggle);
  await page.wait("document.querySelector('[data-discussion-dock]').checkVisibility() && acknowledged.length === 1");
  assert.deepEqual(await page.evaluate("acknowledged"), [await page.evaluate("sourceId")]);
});

test("Bottom composer flushes an immediate edit to the topic it left, preserving both drafts", { timeout: 60_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`(async () => {
    const {thread} = await imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Topic X',body:'start a topic'}});
    globalThis.topicId = thread.id;
    await imRequest(roomPath + '/threads/' + thread.id + '/messages', {body:{client_id:crypto.randomUUID(),body:'switch here'}});
    await molisWorkDiscussion.openInBottom(thread.id);
    await molisWorkDiscussion.draftAdapter().write('topic draft');
    await molisWorkDiscussion.openInBottom();
    await molisWorkDiscussion.dockRight();
  })()`);
  await returnToBottom(page);
  await page.fill("[data-discussion-search]", "switch here");
  await page.wait("document.querySelector('[data-discussion-search-results] button')?.checkVisibility()");
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "main draft" });
  await page.click("[data-discussion-search-results] button");
  await page.wait("molisWorkDiscussion.target().threadId === topicId");
  assert.equal(await page.evaluate("discussionDraft()"), "topic draft");
  await page.wait(`document.querySelector('${bottomInput}').value === 'topic draft'`);
  await page.click("[data-discussion-topics] [data-discussion-topic=main]");
  await page.wait("molisWorkDiscussion.target().threadId === ''");
  assert.equal(await page.evaluate("discussionDraft()"), "main draft");
});

test("Words typed at the bottom while the project's room is opening stay in the box", { timeout: 60_000 }, async t => {
  const page = await discussion(t);
  await returnToBottom(page);
  // The page may open the room by itself as it loads: hold its answer from the first request on.
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch;
    window.room = Promise.withResolvers();
    window.fetch = async (...args) => {
      if (new URL(args[0].url ?? args[0], location.href).pathname.endsWith("/room")) { window.opening = true; await room.promise; }
      return send(...args);
    };
  }` });
  await page.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
  await page.wait("window.room && globalThis.molisWorkDiscussion && window.molisComposerProgram && document.readyState === 'complete'");
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: {} }))");
  await page.wait(`window.opening && document.querySelector('[data-assistant-island]').dataset.receiver === 'discussion' && document.querySelector('${bottomInput}')?.checkVisibility()`);
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "typed early" });
  await page.evaluate("room.resolve(), molisWorkDiscussion.ensureReady()");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "typed early");
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${bottomInput}')`), true);
});

test("A confirmed send from the bottom cannot return as a hidden rail draft", { timeout: 60_000 }, async t => {
  const page = await discussion(t);
  await page.fill(railInput, "from the rail");
  await returnToBottom(page);
  await page.wait(`document.querySelector('${bottomInput}').value === 'from the rail'`);
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`document.querySelector('${bottomInput}').value === '' && document.querySelector('[data-discussion-messages] [data-message]')`);
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.wait(`document.querySelector('${railInput}').checkVisibility()`);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis-work:draft-flush'))");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  assert.equal(await page.evaluate("discussionDraft()"), "");
  assert.deepEqual(await page.evaluate("readMessages()"), ["from the rail"]);

  await returnToBottom(page);
  await page.fill(bottomInput, "still editing");
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.wait(`document.querySelector('${railInput}').checkVisibility() && document.querySelector('${railInput}').value === 'still editing'`);
  assert.equal(await page.evaluate("discussionDraft()"), "still editing");
});

test("A lost acknowledgement followed by page reload reuses the receipt only for the same submission", { timeout: 60_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const response = await imRequest(path, options);
    if (path === roomPath + '/messages' && options?.body) {
      globalThis.firstId = options.body.client_id;
      throw Error('lost acknowledgement');
    }
    return response;
  }, imRequest)`);
  await page.fill(railInput, "uncertain");
  await page.click("[data-discussion-dock-send]");
  await page.wait("globalThis.firstId && document.querySelector('[data-discussion-dock-status]').textContent");
  const firstId = await page.evaluate("firstId");
  assert.deepEqual(await page.evaluate("readMessages()"), ["uncertain"]);
  await page.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
  await page.wait("!globalThis.firstId && globalThis.molisWorkDiscussion?.memberCount() === 1");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await connect(page);
  await page.wait(`document.querySelector('${railInput}').value === 'uncertain'`);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body) globalThis.retryId = options.body.client_id;
    return imRequest(path, options);
  }, imRequest)`);
  await page.click("[data-discussion-dock-send]");
  await page.wait(`globalThis.retryId && document.querySelector('${railInput}').value === ''`);
  assert.equal(await page.evaluate("retryId"), firstId);
  assert.deepEqual(await page.evaluate("readMessages()"), ["uncertain"]);
  await page.fill(railInput, "uncertain");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  assert.notEqual(await page.evaluate("retryId"), firstId);
  assert.deepEqual(await page.evaluate("readMessages()"), ["uncertain", "uncertain"]);
});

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
    await molisWorkDiscussion.openInSide();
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
  await page.viewport(1440, 900);
  await page.wait("document.querySelectorAll('[data-discussion-dock-messages] [data-message]').length === 50");
  const input = "[data-discussion-dock-search]", results = "[data-discussion-dock-search-results]";
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill(input, "filler");
  await page.wait("!!globalThis.resumeSearch");
  await page.fill(input, "needle");
  await page.wait(`document.querySelectorAll('${results} button').length === 13`);
  assert.ok(await page.evaluate(`document.querySelector('${results}').clientHeight > 0`));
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

  await returnToBottom(page);
  await page.fill("[data-discussion-search]", "needle 0");
  await page.wait("document.querySelector('[data-discussion-search-results] button')");
  await page.click("[data-discussion-search-results] button");
  await page.wait("document.querySelector('[data-discussion-messages] [data-highlight=true]')?.dataset.message === oldest");
  await page.fill("[data-discussion-search]", "nonexistent");
  await page.wait("document.querySelector('[data-discussion-search-results] .mw-disc-empty')");
  await page.fill("[data-discussion-search]", "");
  await page.wait("document.querySelector('[data-discussion-search-results]').hidden");
});

test("An acknowledgement arriving after search navigation preserves history and subsequent typing", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`(async () => {
    const post = body => imRequest(roomPath + '/messages', {body:{body,client_id:crypto.randomUUID()}});
    globalThis.firstId = (await post('first message')).message.id;
    for (let n=1; n<=51; n++) await post('after ' + n);
    await molisWorkDiscussion.openInSide();
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      const response = await imRequest(path, options);
      if (path === roomPath + '/messages' && options?.body) {
        await new Promise(resolve => { globalThis.releaseAck = resolve; });
        globalThis.ackReturned = true;
      } else if (globalThis.ackReturned && path.startsWith(roomPath + '/messages?')) {
        globalThis.afterAckCursor = new URL(path, location.href).searchParams.get('before');
      }
      return response;
    }, imRequest);
  })()`);
  await returnToBottom(page);
  await page.fill(bottomInput, "committed");
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait("!!globalThis.releaseAck");
  await page.fill(bottomInput, "continued typing");
  await page.fill("[data-discussion-search]", "first message");
  await page.wait("document.querySelector('[data-discussion-search-results] button')");
  await page.click("[data-discussion-search-results] button");
  const stream = "document.querySelector('[data-discussion-messages]')";
  await page.wait(`${stream}.querySelector('[data-highlight]')?.dataset.message === firstId`);
  await page.evaluate("releaseAck()");
  await page.wait("'afterAckCursor' in globalThis");
  assert.ok(await page.evaluate("afterAckCursor"));
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "continued typing");
  assert.ok(await page.evaluate(`${stream}.querySelector('[data-message]').dataset.message === firstId && !document.querySelector('[data-discussion-latest]').hidden`));
  // The topic search sits over the stream when the information pane is a drawer.
  if (await page.evaluate("!!document.querySelector('[data-assistant-panel][data-layout=drawer][data-side=open]')")) {
    await page.click("[data-assistant-side-toggle]");
  }
  await page.click("[data-discussion-latest]");
  await page.wait(`${stream}.lastElementChild.textContent.includes('committed')`);
});

test("project discussion restores attached objects, then reads their cards from the sent message", { timeout: 150_000 }, async t => {
  const title = "Spring field study";
  const page = await discussion(t, title);
  const add = async () => {
    await page.click("[data-im-add-object]");
    await page.fill("[data-discussion-object-query]", title);
    await page.wait("document.querySelector('[data-im-object-choices] button')?.textContent.includes('Spring field study')", { timeoutMs: 20_000 });
    await page.click("[data-im-object-choices] button");
    await page.wait("document.querySelector('[data-im-draft-objects] button svg')");
  };
  await add();
  await page.click("[data-im-draft-objects] button");
  assert.ok(await page.evaluate("document.querySelector('[data-im-draft-objects]').hidden"));
  await add();
  const reload = async () => {
    await page.evaluate("window.beforeReload = true");
    await page.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
    await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion?.memberCount() === 1");
    await page.evaluate("molisWorkDiscussion.dockRight()");
    await connect(page);
  };
  await reload();
  const draft = "document.querySelector('[data-im-draft-objects]')";
  assert.ok(await page.evaluate(`${draft}.textContent.includes('Spring field study') && !${draft}.hidden`));
  await page.fill(railInput, "Review the goal");
  await page.evaluate(`(async () => {
    const {thread} = await imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Trip',body:'where to meet'}});
    globalThis.trip = thread.id;
    const previous = molisWorkDiscussion.draftAdapter();
    await molisWorkDiscussion.openInBottom(trip);
    await previous.write("Review the goal");
  })()`);
  assert.ok(await page.evaluate(`${draft}.hidden`), "objects stay with the original topic");
  await page.evaluate("molisWorkDiscussion.openInBottom()");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await reload();
  assert.equal(await page.evaluate("discussionDraft()"), "Review the goal");
  assert.ok(await page.evaluate(`!${draft}.hidden`));
  await page.evaluate(`(async () => {
    const topic = molisWorkDiscussion.topics().find(t => t.title === "Trip");
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      const result = await imRequest(path, options);
      return path === roomPath + "/read" && !options?.body ? { ...result, unread:{[topic.id]:true} } : result;
    }, imRequest);
    await molisWorkDiscussion.openInSide();
  })()`);
  await page.click("[data-discussion-dock-topics-toggle]");
  assert.ok(await page.evaluate(`(() => {
    const button = document.querySelector('[data-discussion-dock-topics] [data-unread]');
    return button.textContent.includes("Trip") && getComputedStyle(button).fontWeight === "600" &&
      button.querySelector(".mw-sr-only").textContent === t.text("common.presentation.state.unread");
  })()`));
  await page.click("[data-discussion-dock-topics] [data-unread]");
  await page.wait("molisWorkDiscussion.activeTitle() === 'Trip' && molisWorkDiscussion.totalUnread() === 0");
  assert.ok(await page.evaluate("!document.querySelector('[data-discussion-dock-topics] [data-unread]')"), "the read receipt clears the visible and spoken marker");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click('[data-discussion-dock-topics] [data-discussion-topic="main"]');
  await page.wait("!molisWorkDiscussion.target().threadId && !document.querySelector('[data-im-draft-objects]').hidden");
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click("[data-discussion-dock-send]");
  const card = "document.querySelector('[data-discussion-dock-messages] [data-message] [data-im-object-part=message]')";
  await page.wait(`${card}?.textContent.includes('Spring field study')`, { timeoutMs: 20_000 });
  assert.equal(await page.evaluate("discussionDraft()"), "");
  assert.ok(await page.evaluate(`${draft}.hidden`));
  await reload();
  await page.wait(`${card}?.textContent.includes('Spring field study')`, { timeoutMs: 20_000 });
  assert.equal(await page.evaluate("readMessages().then(rows => rows.filter(text => text === 'Review the goal').length)"), 1);
  assert.ok(await page.evaluate(`${draft}.hidden`));
  for (const width of [320, 390, 480, 600]) {
    const layout = await page.evaluate<number[]>(`(() => {
      const dock = document.querySelector("[data-discussion-dock]");
      dock.style.width = "${width}px";
      const back = dock.querySelector("[data-discussion-return-bottom]");
      return [dock, dock.querySelector("header"), dock.querySelector("[data-discussion-dock-messages]"), dock.querySelector("form[data-discussion-dock-form]")].map(n => n.scrollWidth - n.clientWidth)
        .concat(back.getAttribute("aria-label") && back.querySelector("svg") && dock.querySelectorAll(".mw-btn--primary").length === 1 ? 0 : 100);
    })()`);
    assert.ok(layout.every(n => n <= 1), "dock " + width + "px " + layout);
  }
});

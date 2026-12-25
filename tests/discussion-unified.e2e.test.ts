import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

type Page = Awaited<ReturnType<ChromeHarness["page"]>>;
const homes = new WeakMap<Page, Awaited<ReturnType<typeof serveHomeRuntime>>>(), browsers = new WeakMap<Page, ChromeHarness>();

/** Opens a new project's discussion on the right as Lee. `named: false` stops where the name is asked for. */
async function discussion(t: TestContext, goal?: string, plugins: readonly string[] = [], { named = true } = {}) {
  // Hooks run in the order they are registered, and one that fails stops the rest: the browser goes before the Home it writes in.
  let browser: Awaited<ReturnType<typeof ChromeHarness.start>> | undefined;
  t.after(() => browser?.close());
  const f = await serveHomeRuntime(t);
  const { project_id } = await f.project("Discussion", [...(goal ? ["goals"] : []), ...plugins].map(builtinPluginUuid));
  if (goal) {
    const response = await f.request("/projects/" + project_id + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
      method: "POST", body: { title: goal, outcome: "Share the project goal", idempotency_key: randomUUID() },
    });
    assert.equal(response.status, 201);
  }
  browser = await ChromeHarness.start(f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  const page = await browser.page();
  homes.set(page, f);
  browsers.set(page, browser);
  await page.command("Page.navigate", { url: f.origin + "/projects/" + project_id + "/" });
  await page.wait("globalThis.molisWorkDiscussion && document.querySelector('[data-side-tool=discussion]')");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("document.querySelector('[data-discussion-dock-name-form]')?.checkVisibility()");
  if (!named) return page;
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
  // In a narrow window the lists stood over the messages, and made room for the one that was opened.
  if (!await page.evaluate("document.querySelector('[data-discussion-topics]').checkVisibility()")) await page.click("[data-assistant-side-toggle]");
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

const notice = (place: string) => `document.querySelector('${place} [data-discussion-notices]')`;
const railNotice = notice("[data-discussion-dock]"), bottomNotice = notice("[data-discussion-bottom]");
/** Loses the answer to what is written next after the service has taken it: a message, or the topic or shared reply that ends so. */
const loseAnswer = (ending = "/messages") => `globalThis.sentIds = []; globalThis.answered = false; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  const response = await imRequest(path, options);
  if (path.endsWith('${ending}') && options?.body) {
    sentIds.push(options.body.client_id);
    if (!globalThis.answered) throw Error('lost acknowledgement');
  }
  return response;
}, imRequest)`;
/** What was typed is saved a moment later; this saves it now. */
const saveDrafts = (page: Page) => page.evaluate(`(() => {
  const writes = []; document.dispatchEvent(new CustomEvent('molis-work:draft-flush', {detail:{waitUntil: write => writes.push(write)}}));
  return Promise.all(writes).then(() => {});
})()`);
async function reload(page: Page) {
  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  await connect(page);
}

test("IM-05 a lost answer to a quoted reply is checked under its own receipt after a restart, and stays one message", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const [asked] = kim.say(["Do we ship mobile too?"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.wait("document.querySelector('[data-discussion-dock-quote]').checkVisibility()");
  await page.evaluate(loseAnswer());
  await page.fill(railInput, "uncertain");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes('uncertain') && ${railNotice}.querySelector('button')`);
  const [firstId] = await page.evaluate<string[]>("sentIds");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "", "the box is free for the next words");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock-quote]').hidden"));
  // The next one waits for the last to be settled, and stays in the box.
  await page.fill(railInput, "the next one");
  await page.click("[data-discussion-dock-send]");
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.check-first')");
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship mobile too?", "uncertain"]);

  await reload(page);
  await page.wait(`${railNotice}.textContent.includes('uncertain') && document.querySelector('${railInput}').value === 'the next one'`);
  await page.evaluate(loseAnswer());
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait("sentIds.length === 1");
  assert.deepEqual(await page.evaluate("sentIds"), [firstId]);
  await page.wait(`!${railNotice}.querySelector('button:disabled') && ${railNotice}.querySelector('button')`);
  await page.evaluate("globalThis.answered = true");
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait(`${railNotice}.textContent === t.text('workbench.discussion.checked-sent')`);
  assert.deepEqual(await page.evaluate("sentIds"), [firstId, firstId]);
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship mobile too?", "uncertain"]);
  assert.equal(await page.evaluate("imRequest(roomPath + '/messages?limit=50').then(r => r.messages.at(-1).quoted_message.id)"), asked);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "the next one");

  // Saying the same thing again on purpose is a new message.
  await page.fill(railInput, "uncertain");
  await page.click("[data-discussion-dock-send]");
  await page.wait("sentIds.length === 3");
  await page.wait(`document.querySelector('${side}').lastElementChild.textContent.includes('uncertain') && document.querySelectorAll('${side} > [data-message]').length === 3`);
  assert.notEqual(await page.evaluate("sentIds[2]"), firstId);
});

test("IM-05 an answer lost at the bottom keeps the message beside the conversation in both places, and later words stay", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await returnToBottom(page);
  await page.evaluate(loseAnswer());
  await page.fill(bottomInput, "from below");
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`${bottomNotice}.checkVisibility() && ${bottomNotice}.textContent.includes('from below') && document.querySelector('${bottomInput}').value === ''`);
  await page.fill(bottomInput, "later words");
  // The next one waits, and says so in one place only: beside the conversation.
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait("document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.check-first')");
  assert.equal(await page.evaluate("document.querySelector('[data-assistant-composer]').textContent.includes(t.text('workbench.discussion.check-first'))"), false);
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.wait(`document.querySelector('${railInput}').checkVisibility() && document.querySelector('${railInput}').value === 'later words'`);
  assert.ok(await page.evaluate(`${railNotice}.textContent.includes('from below')`));
  await page.evaluate("globalThis.answered = true");
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 1`);
  assert.equal(new Set(await page.evaluate<string[]>("sentIds")).size, 1);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "later words");
  await page.wait("[...document.querySelectorAll('[data-discussion-status], [data-discussion-dock-status]')].every(line => !line.textContent)");
});

const rail = "[data-discussion-dock]", below = "[data-discussion-bottom]", stepTitle = "[data-discussion-topic-title]", stepFirst = "[data-discussion-topic-body]";
const stepSend = "[data-discussion-step] button[type=submit]", noticeButton = " [data-discussion-notices] button";
const topicTitles = "imRequest(roomPath).then(r => r.threads.map(t => t.title))";

test("IM-05 IM-07 a topic whose answer was lost is checked under its own receipt after a restart, and stays one topic with its first message", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.fill(railInput, "half a thought");
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(`document.querySelector('${rail} ${stepTitle}')?.checkVisibility() && document.activeElement.matches('${stepTitle}')`);
  assert.ok(await page.evaluate(`document.querySelector('${rail} ${stepSend}').disabled && !document.querySelector('${side}').checkVisibility()`), "a topic needs a name and its first message");
  await page.fill(`${rail} ${stepTitle}`, "Same name");
  assert.ok(await page.evaluate(`document.querySelector('${rail} ${stepSend}').disabled`), "a name alone makes an empty topic");
  await page.fill(`${rail} ${stepFirst}`, "first line\nsecond line");
  // Leaving keeps what was typed and makes nothing.
  await page.evaluate(`document.querySelector('${rail} ${stepFirst}').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true}))`);
  await page.wait(`document.querySelector('${side}').checkVisibility() && document.querySelector('${railInput}').value === 'half a thought'`);
  await reload(page);
  await page.evaluate(loseAnswer("/threads"));
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(`document.querySelector('${rail} ${stepFirst}')?.value === 'first line\\nsecond line'`);
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`${railNotice}.checkVisibility() && ${railNotice}.textContent.includes(t.text('workbench.discussion.topic-unconfirmed')) && ${railNotice}.textContent.includes('Same name')`);
  const [id] = await page.evaluate<string[]>("sentIds");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "half a thought");

  await reload(page);
  await page.wait(`${railNotice}.textContent.includes('Same name')`);
  // The next topic waits for the last to be settled, and keeps its words.
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(`document.querySelector('${rail} ${stepTitle}')?.value === ''`);
  await page.fill(`${rail} ${stepTitle}`, "Same name");
  await page.fill(`${rail} ${stepFirst}`, "another start");
  await page.click(`${rail} ${stepSend}`);
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.check-first')");
  assert.deepEqual(await page.evaluate(topicTitles), ["Same name"]);
  await page.evaluate(loseAnswer("/threads") + "; globalThis.answered = true");
  await page.click(rail + noticeButton);
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-created'))`);
  assert.deepEqual(await page.evaluate("sentIds"), [id]);
  assert.deepEqual(await page.evaluate(topicTitles), ["Same name"]);
  assert.equal(await page.evaluate("molisWorkDiscussion.target().threadId"), "", "a check does not take the person away from what they are writing");
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId && document.querySelectorAll('${side} > [data-message]').length === 1`);
  assert.equal(await page.evaluate(`document.querySelector('${side} .mw-disc-msg-body').textContent`), "first line\nsecond line");

  // The same name again on purpose is another topic, and the words kept for it are still there.
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(`document.querySelector('${rail} ${stepFirst}')?.value === 'another start'`);
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`document.querySelector('${side} .mw-disc-msg-body')?.textContent === 'another start'`);
  assert.deepEqual(await page.evaluate(topicTitles), ["Same name", "Same name"]);
  assert.ok(await page.evaluate(`document.activeElement.matches('${railInput}')`), "ready to go on writing in the topic");
});

test("IM-05 IM-07 a reply is looked at before it is shared, and a lost answer is checked without sharing it twice", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  const [topic, reply] = await page.evaluate<string[]>(`(async () => {
    const post = (route, body) => imRequest(roomPath + route, {body:{client_id:crypto.randomUUID(),...body}});
    const {message} = await post('/messages', {body:'Do we ship mobile too?'});
    const {thread} = await post('/threads', {title:'Mobile',source_message_id:message.id});
    const answer = await post('/threads/' + thread.id + '/messages', {body:'Mobile waits for a retest'});
    return [thread.id, answer.message.id];
  })()`);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await returnToBottom(page);
  const shareIn = (place: string) => `document.querySelector('${place} [data-discussion-act=share]')`;
  await page.wait(`${shareIn(below)}`);
  await page.evaluate(`${shareIn(below)}.click()`);
  await page.wait(`document.querySelector('${below} [data-discussion-step]')?.textContent.includes('Mobile waits for a retest')`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship mobile too?"], "looking shares nothing");
  await page.evaluate(loseAnswer("/share"));
  await page.click(`${below} ${stepSend}`);
  await page.wait(`${bottomNotice}.checkVisibility() && ${bottomNotice}.textContent.includes(t.text('workbench.discussion.share-unconfirmed'))`);
  // Going on in the other place, with new words, while the answer is still open.
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.fill(railInput, "going on");
  await page.evaluate("globalThis.answered = true");
  await page.click(rail + noticeButton);
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.shared'))`);
  assert.equal(new Set(await page.evaluate<string[]>("sentIds")).size, 1);
  assert.equal(await page.evaluate("sentIds.length"), 2);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "going on");
  await page.click(rail + noticeButton);
  await page.wait(`!molisWorkDiscussion.target().threadId && document.querySelector('${side} [data-highlight=true] .mw-disc-msg-share')`);
  const shared = await page.evaluate<{ message_id: string; thread_id: string }[]>("imRequest(roomPath + '/messages?limit=50').then(r => r.messages.flatMap(m => m.shared_reply ?? []))");
  assert.deepEqual(shared.map(({ message_id, thread_id }) => [message_id, thread_id]), [[reply, topic]]);

  // Sharing it again on purpose is a new message, and the person sees it land.
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(shareIn(rail));
  await page.evaluate(`${shareIn(rail)}.click()`);
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`!molisWorkDiscussion.target().threadId && document.querySelectorAll('${side} .mw-disc-msg-share').length === 2`);
});

test("IM-06 IM-12 a refused topic keeps its words and says why, and a late answer opens nothing where the person has gone", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  kim.say(["Do we ship mobile too?"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  const act = `document.querySelector('${side} [data-discussion-act=topic]')`;
  await page.wait(act);
  await page.evaluate(`globalThis.sentIds = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.endsWith('/threads') && options?.body) {
      sentIds.push(options.body.client_id);
      if (sentIds.length === 1) throw Object.assign(Error('not now'), {status:422});
      const response = await imRequest(path, options);
      await new Promise(resolve => { globalThis.releaseTopic = resolve; });
      return response;
    }
    return imRequest(path, options);
  }, imRequest); ${act}.click()`);
  await page.wait(`document.querySelector('${rail} ${stepTitle}')`);
  assert.ok(await page.evaluate(`document.querySelector('${rail} [data-discussion-step]').textContent.includes('Do we ship mobile too?') && !document.querySelector('${rail} ${stepFirst}')`));
  await page.fill(`${rail} ${stepTitle}`, "Mobile");
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`document.querySelector('${rail} [data-discussion-step] [role=status]').textContent.includes('not now')`);
  assert.equal(await page.evaluate(`document.querySelector('${rail} ${stepTitle}').value`), "Mobile");
  await page.click(`${rail} ${stepSend}`);
  await page.wait("!!globalThis.releaseTopic");
  assert.equal(new Set(await page.evaluate<string[]>("sentIds")).size, 1, "the same words go under the same receipt");
  // The person leaves the step and writes on. The answer says so beside the box and moves nothing.
  await page.click(`${rail} [data-discussion-step] button[type=button]`);
  await page.fill(railInput, "writing on");
  await page.evaluate("releaseTopic()");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-created'))`);
  assert.deepEqual(await page.evaluate(`[molisWorkDiscussion.target().threadId, document.querySelector('${railInput}').value]`), ["", "writing on"]);
  assert.deepEqual(await page.evaluate(topicTitles), ["Mobile"]);
});

test("IM-06 IM-12 an answer never takes the box, the caret or the project from someone who has gone on, and the bottom still says what its next message answers", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  // Tall enough for the box to stay beside a step: a low window gives its room to the step.
  await page.viewport(1440, 900);
  const [asked] = kim.say(["Do we ship mobile too?", "And the poster?"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await returnToBottom(page);
  const act = (name: string, row = 0) => page.evaluate(`document.querySelectorAll('${bottom} > [data-message]')[${row}].querySelector('[data-discussion-act=${name}]').click()`);
  await page.wait(`document.querySelectorAll('${bottom} > [data-message]').length === 2`);
  await act("quote");
  await act("topic", 1);
  await page.wait(`document.querySelector('${below} ${stepTitle}')`);
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-quote]').checkVisibility()"), "the box below is in use: whom it answers stays in view");
  await page.fill(`${below} ${stepTitle}`, "Poster");
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.endsWith('/threads') && options?.body) await new Promise(resolve => { globalThis.releaseTopic = resolve; });
    return answer;
  }, imRequest)`);
  await page.click(`${below} ${stepSend}`);
  await page.wait("!!globalThis.releaseTopic");
  // They do not wait for it, and write on below.
  await page.fill(bottomInput, "one more thing");
  await page.evaluate("releaseTopic()");
  await page.wait(`${bottomNotice}.checkVisibility() && ${bottomNotice}.textContent.includes(t.text('workbench.discussion.topic-created'))`);
  assert.deepEqual(await page.evaluate(`[molisWorkDiscussion.target().threadId, document.activeElement.matches('${bottomInput}'), document.querySelector('${bottomInput}').value]`), ["", true, "one more thing"]);

  // A message sent from the box beside an open step is seen among the messages, with what it answers.
  await act("topic", 1);
  await page.wait(`document.querySelector('${below} ${stepTitle}')`);
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`document.querySelector('${bottom}').checkVisibility() && document.querySelectorAll('${bottom} > [data-message]').length === 3`);
  assert.equal(await page.evaluate("imRequest(roomPath + '/messages?limit=50').then(r => r.messages.at(-1).quoted_message.id)"), asked);

  // The project changes behind an open step: what was written for one is not made in it under the other's name.
  await act("topic", 1);
  await page.fill(`${below} ${stepTitle}`, "Left behind");
  await page.evaluate("globalThis.project = document.body.dataset.projectId; document.body.dataset.projectId = 'another'");
  await page.click(`${below} ${stepSend}`);
  await page.wait(`!document.querySelector('${below} ${stepTitle}')`);
  await page.evaluate("document.body.dataset.projectId = project");
  assert.deepEqual(await page.evaluate(topicTitles), ["Poster"]);
});

test("IM-06 a refused message comes back to the box with what it answers, or waits beside words already begun", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  kim.say(["the question"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body && !globalThis.accepts) {
      if (globalThis.gate) await gate.promise;
      throw Object.assign(Error('refused'), { status: 400 });
    }
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "my answer");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes('refused')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "my answer");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock-quote]').textContent.includes('the question')"));

  await page.evaluate("globalThis.gate = Promise.withResolvers()");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "already on to this");
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.textContent.includes('my answer') && ${railNotice}.querySelectorAll('button').length === 3`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "already on to this");
  await page.evaluate("globalThis.accepts = true");
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 2`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["the question", "my answer"]);
  assert.equal(await page.evaluate("imRequest(roomPath + '/messages?limit=50').then(r => r.messages.at(-1).quoted_message.body)"), "the question");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "already on to this");
});

test("IM-06 why a message was refused stays through a refresh until it is changed, and a second Enter does not hold up another topic", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  const topic = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Topic',body:'opener'}}).then(r => r.thread.id)");
  await reload(page);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body) {
      if (globalThis.gate) await gate.promise;
      else throw Object.assign(Error('object withheld'), { status: 403 });
    }
    if (path === roomPath) globalThis.reread = (globalThis.reread ?? 0) + 1;
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "with an object");
  await page.click("[data-discussion-dock-send]");
  await page.wait("globalThis.reread >= 1");
  await page.evaluate("molisWorkDiscussion.openInSide()");
  assert.ok(await page.evaluate(`${railNotice}.textContent.includes('object withheld')`));
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "with an object");
  await page.fill(railInput, "changed");
  await page.wait(`${railNotice}.hidden`);

  await page.evaluate("globalThis.gate = Promise.withResolvers()");
  const enter = () => page.evaluate(`document.querySelector('${railInput}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await enter();
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "second");
  await enter();
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.wait-last')");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "second");
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`[data-discussion-dock-topics] [data-discussion-topic="${topic}"]`);
  await page.wait(`document.querySelector('${side}').textContent.includes('opener')`);
  await page.fill(railInput, "elsewhere meanwhile");
  await enter();
  await page.wait(`document.querySelector('${side}').lastElementChild.textContent.includes('elsewhere meanwhile')`);
  await page.evaluate("gate.resolve()");
  await page.wait("readMessages().then(rows => rows.join() === 'changed')");

  // "Still sending" goes once the earlier message has an outcome, a lost answer too.
  await page.evaluate("globalThis.gate = Promise.withResolvers(); void gate.promise.catch(() => {})");
  await page.click(`[data-discussion-dock-topics] [data-discussion-topic="main"]`);
  await page.wait(`document.querySelector('${railInput}').value === 'second'`);
  await enter();
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "third");
  await enter();
  const line = "document.querySelector('[data-discussion-dock-status]').textContent";
  await page.wait(`${line} === t.text('workbench.discussion.wait-last')`);
  await page.evaluate("gate.reject(Error('lost'))");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.unconfirmed')) && ${line} === ''`);
});

test("IM-05 closing the window while a refused message is tried again leaves it open whether it arrived", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path !== roomPath + '/messages' || !options?.body) return imRequest(path, options);
    if (!globalThis.retried) { await gate.promise; throw Object.assign(Error('refused'), { status: 400 }); }
    await imRequest(path, options);
    globalThis.landed = true;
    return new Promise(() => {});
  }, imRequest)`);
  await page.fill(railInput, "try me twice");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "other words");
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.querySelectorAll('button').length === 3`);
  await page.evaluate("globalThis.retried = true");
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait("globalThis.landed");
  await reload(page);
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.unconfirmed'))`);
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait(`${railNotice}.textContent === t.text('workbench.discussion.checked-sent')`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["try me twice"]);
});

test("IM-06 a message refused while the bottom conversation is folded away comes back to the box in use and is shown", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await returnToBottom(page);
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body) { await gate.promise; throw Object.assign(Error('refused'), { status: 400 }); }
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(bottomInput, "folded away");
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`document.querySelector('${bottomInput}').value === ''`);
  await page.click("[data-assistant-panel-close]");
  await page.wait(`!document.querySelector('${bottom}').checkVisibility()`);
  await page.evaluate("gate.resolve()");
  await page.wait(`document.querySelector('${bottomInput}').value === 'folded away' && ${bottomNotice}.checkVisibility() && ${bottomNotice}.textContent.includes('refused')`);
  await saveDrafts(page);
  assert.equal(await page.evaluate("discussionDraft()"), "folded away");
});

test("IM-04 each conversation keeps its words, caret and quoted message through a restart, and reads the quote again with today's access", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  kim.say(["first question", "second question"]);
  const words = "一行中文\n  日本語の行\n\nthird  line ";
  const topic = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Topic',body:'topic opener'}}).then(r => r.thread.id)");
  await reload(page);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 2`);
  await page.evaluate(`document.querySelectorAll('${side} > [data-message] [data-discussion-act=quote]')[1].click()`);
  await page.fill(railInput, words);
  await page.evaluate(`document.querySelector('${railInput}').focus(); document.querySelector('${railInput}').setSelectionRange(2, 4)`);
  await page.click("[data-discussion-dock-topics-toggle]");
  const go = (id: string) => page.click(`[data-discussion-dock-topics] [data-discussion-topic="${id}"]`);
  await go(topic);
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('topic opener')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock-quote]').hidden"));
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.fill(railInput, "for the topic");
  await go("main");
  await page.wait(`document.querySelector('${railInput}').value === ${JSON.stringify(words)}`);

  await reload(page);
  const box = `document.querySelector('${railInput}')`, quoted = "document.querySelector('[data-discussion-dock-quote]')";
  await page.wait(`${quoted}.textContent.includes('second question')`);
  assert.equal(await page.evaluate(`${box}.value`), words);
  assert.deepEqual(await page.evaluate(`[${box}.selectionStart, ${box}.selectionEnd]`), [2, 4]);
  // The same draft and caret at the bottom.
  await returnToBottom(page);
  await page.wait(`document.querySelector('${bottomInput}').value === ${JSON.stringify(words)}`);
  assert.deepEqual(await page.evaluate(`[document.querySelector('${bottomInput}').selectionStart, document.querySelector('${bottomInput}').selectionEnd]`), [2, 4]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' } }))`);
  await page.wait(`${box}.checkVisibility()`);
  if (await page.evaluate("document.querySelector('[data-discussion-dock-drawer]').hidden")) await page.click("[data-discussion-dock-topics-toggle]");
  await go(topic);
  await page.wait(`${box}.value === 'for the topic' && ${quoted}.textContent.includes('topic opener')`);
  await go("main");
  await page.wait(`${quoted}.textContent.includes('second question')`);

  // The stored draft holds no words of the quoted message; one that cannot be read any more is said to be gone and stays attached.
  assert.equal(await page.evaluate("JSON.stringify({...localStorage}).includes('second question')"), false);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.includes('/messages?')) answer.messages = answer.messages.filter(m => m.body !== 'second question');
    return answer;
  }, imRequest)`);
  await go(topic);
  await page.wait(`${box}.value === 'for the topic'`);
  await go("main");
  await page.wait(`${quoted}.textContent.includes(t.text('workbench.discussion.message-unavailable'))`);
  await page.click("[data-discussion-dock-quote-clear]");
  assert.ok(await page.evaluate(`${quoted}.hidden`));
});

test("IM-04 picking a word in an input method does not send, and a draft that cannot be saved says so and can be copied", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.click(railInput);
  await page.command("Input.imeSetComposition", { text: "你好", selectionStart: 2, selectionEnd: 2 });
  await page.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Process", code: "Enter", windowsVirtualKeyCode: 229 });
  await page.command("Input.insertText", { text: "你好" });
  // The Enter that confirmed the word can reach the page just after the composition ended. It breaks no line; the next one sends.
  assert.deepEqual(await page.evaluate(`(box => {
    const enter = (shiftKey = false) => { const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true, cancelable: true }); box.dispatchEvent(event); return event.defaultPrevented; };
    box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    box.dispatchEvent(new CompositionEvent('compositionend', { data: '你好', bubbles: true }));
    return [enter(true), enter(), box.value];
  })(document.querySelector('${railInput}'))`), [false, true, "你好"], "with Shift it is a line they ask for");
  assert.deepEqual(await page.evaluate("readMessages()"), []);

  await page.evaluate(`globalThis.setItem = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) {
    if (String(key).startsWith('molis.discussion.draft')) throw new DOMException('full', 'QuotaExceededError');
    return setItem.call(this, key, value);
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { globalThis.copied = text; } } })`);
  // Something is attached before there are words: there is nothing to copy yet, and there is once they are written.
  await page.fill(railInput, "");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'which one?'}}).then(() => molisWorkDiscussion.openInSide())");
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  const offers = `[...${railNotice}.querySelectorAll('button')].map(button => button.textContent)`;
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.draft-only-here'))`);
  assert.deepEqual(await page.evaluate(offers), await page.evaluate("[t.text('common.control.retry')]"));
  await page.fill(railInput, "only here\n第二行");
  await page.wait(`${offers}.join() === [t.text('common.control.retry'), t.text('common.control.copy')].join()`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').hasAttribute('data-draft-kept')`), false);
  await page.evaluate(`[...${railNotice}.querySelectorAll('button')].at(-1).click()`);
  await page.wait("globalThis.copied === 'only here\\n第二行'");
  // It still follows the person to the bottom within this window.
  await returnToBottom(page);
  await page.wait(`document.querySelector('${bottomInput}').value === 'only here\\n第二行' && ${bottomNotice}.checkVisibility()`);
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').hasAttribute('data-draft-kept')`), false);
  await page.evaluate("Storage.prototype.setItem = setItem");
  await page.evaluate(`${bottomNotice}.querySelector('button').click()`);
  await page.wait(`${bottomNotice}.hidden && document.querySelector('${bottomInput}').hasAttribute('data-draft-kept')`);
});

test("IM-04 what was written in a project deleted since goes as the next page opens; this project's stays, and that of another one still there", { timeout: 90_000 }, async t => {
  const page = await discussion(t), { project_id: other } = await homes.get(page)!.project("Second"), D = "molis.discussion.draft:";
  const mine = await page.evaluate<string>("molisWorkDiscussion.draftKey()"), kept = [mine, D + other + ":main"], gone = [D + "p-deleted:main", D + "p-deleted:main:sent:message:me"];
  await page.evaluate(`${JSON.stringify([...kept, ...gone])}.forEach(key => localStorage.setItem(key, JSON.stringify({ text: 'half a sentence' })))`);
  await reload(page);
  await page.wait(`${JSON.stringify(gone)}.every(key => localStorage.getItem(key) === null)`);
  assert.deepEqual(await page.evaluate(`${JSON.stringify(kept)}.map(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.text)`), ["half a sentence", "half a sentence"]);
});

test("IM-12 an answer that arrives after the person changed project touches nothing there, and is there to check on return", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  const first = await page.evaluate<string>("document.body.dataset.projectId"), other = await homes.get(page)!.project("Other");
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.posted = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.endsWith('/messages') && options?.body) { posted.push(path); await gate.promise; throw Error('lost'); }
    return answer;
  }, imRequest)`);
  await page.fill(railInput, "for the first project");
  await page.click("[data-discussion-dock-send]");
  await page.wait("posted.length === 1");
  const enter = (id: string) => page.evaluate(`document.body.dataset.projectId = '${id}'; molisWorkDiscussion.openInSide()`);
  await enter(other.project_id);
  await page.fill(railInput, "for the other");
  await page.evaluate("gate.resolve()");
  await page.evaluate("new Promise(resolve => setTimeout(resolve, 100))");
  assert.ok(await page.evaluate(`${railNotice}.hidden`));
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-dock-status]').textContent"), "");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "for the other");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await enter(first);
  await page.wait(`${railNotice}.textContent.includes('for the first project')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait(`${railNotice}.textContent === t.text('workbench.discussion.checked-sent')`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["for the first project"]);
});

test("IM-03 a search hit at the very end offers the way back to unread messages, and a dragged width does not stop following", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const said = kim.say(numbered("line", 60));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);
  await readsTo(kim, (await view(page, side)).lastId, "read as far as the view went");
  const reached = kim.position();
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "line 60");
  await page.wait("document.querySelectorAll('[data-discussion-dock-search-results] button').length === 1");
  await page.click("[data-discussion-dock-search-results] button");
  await page.wait(`document.querySelector('${side} > [data-highlight=true]')?.dataset.message === '${said[59]}'`);
  const latest = "document.querySelector('[data-discussion-dock-latest]')";
  await page.wait(`${latest}.checkVisibility() && /\\d/.test(${latest}.textContent)`);
  assert.equal(kim.position(), reached);
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);
  assert.ok(kim.position() < kim.sequence(said[59]!));
  await page.click("[data-discussion-dock-latest]");
  await readsTo(kim, said[59]!, "and then to the end");
  await page.wait(`document.querySelector('${side}').dataset.follow === 'following'`);

  await page.evaluate(`document.querySelector('${side}').lastElementChild.querySelector('button').focus({ preventScroll: true })`);
  for (const width of [420, 360, 330]) {
    await page.evaluate(`document.querySelector('[data-discussion-dock]').style.width = '${width}px'; new Promise(resolve => setTimeout(resolve, 80))`);
    assert.equal(await page.evaluate(`document.querySelector('${side}').dataset.follow`), "following", "at " + width);
  }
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
  const check = "[data-discussion-dock] [data-discussion-notices] button";
  assert.equal(await page.evaluate(`(async () => (await ${send}).state)()`), "failed");
  // Pressed twice while it is being checked: one request, one message.
  await page.evaluate(`(() => { const button = document.querySelector('${check}'); button.click(); button.click(); })()`);
  await page.wait("writes.length === 3 && document.querySelectorAll('[data-discussion-dock-messages] [data-message]').length === 2");
  await page.evaluate(send);
  const ids = await page.evaluate<string[]>("writes");
  assert.equal(ids.length, 4);
  assert.equal(ids[1], ids[2], "checking goes under the original receipt");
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
        globalThis.readAfterAck = true;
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
  await page.wait("globalThis.readAfterAck");
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "continued typing");
  assert.ok(await page.evaluate(`(() => {
    const box = ${stream}.getBoundingClientRect(), row = ${stream}.querySelector('[data-message="' + firstId + '"]').getBoundingClientRect();
    return row.top >= box.top - 1 && row.bottom <= box.bottom + 1 && !document.querySelector('[data-discussion-latest]').hidden;
  })()`), "still at the message they went to");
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
  await page.wait(`${draft}.textContent.includes('Spring field study') && !${draft}.hidden`, { timeoutMs: 20_000 });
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

test("IM-09 the bottom sends objects without words and in order, keeps a refused one attached, and offers nothing it would not send", { timeout: 150_000 }, async t => {
  const page = await discussion(t, "Release scope"), f = homes.get(page)!;
  const project = await page.evaluate<string>("document.body.dataset.projectId");
  assert.equal((await f.request("/projects/" + project + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
    method: "POST", body: { title: "Mobile retest", outcome: "Know whether drafts survive", idempotency_key: randomUUID() },
  })).status, 201);
  await page.viewport(1440, 900);
  await returnToBottom(page);
  const send = "[data-assistant-composer] [data-composer-send]", chips = "document.querySelector('[data-discussion-subjects]')";
  const attach = async (title: string) => {
    await page.click("[data-assistant-composer] [data-composer-add]");
    await page.wait("document.querySelector('[data-composer-control=object]')?.checkVisibility()");
    assert.equal(await page.evaluate("document.querySelector('[data-composer-files], [data-composer-source], [data-composer-parent-sources]')"), null, "a file or a material would be left behind, so neither is offered");
    await page.click("[data-composer-control=object]");
    await page.fill("[data-discussion-object-query]", title);
    await page.wait(`document.querySelector('[data-im-object-choices] button')?.textContent.includes('${title}')`, { timeoutMs: 20_000 });
    await page.click("[data-im-object-choices] button");
    await page.wait(`${chips}.checkVisibility() && ${chips}.textContent.includes('${title}')`);
  };
  assert.ok(await page.evaluate(`document.querySelector('${send}').disabled`), "nothing to send yet");
  await attach("Release scope");
  await page.click(send);
  const card = (row: number) => `document.querySelectorAll('${bottom} > [data-message]')[${row}]?.querySelector('[data-im-object-part=message]')`;
  await page.wait(`${card(0)}?.textContent.includes('Release scope') && ${chips}.hidden`, { timeoutMs: 20_000 });
  assert.deepEqual(await page.evaluate("readMessages()"), [""]);
  assert.ok(await page.evaluate(`document.querySelector('${send}').disabled`), "sent with the message, not kept for the next one");

  await attach("Mobile retest");
  await attach("Release scope");
  await page.fill(bottomInput, "both of these");
  await page.click(send);
  await page.wait(`${card(1)}?.textContent.includes('Mobile retest') && ${card(1)}.textContent.includes('Release scope')`, { timeoutMs: 20_000 });
  const db = openTestSqlite(join(f.home, "server", "server.sqlite"));
  t.after(() => db.close());
  const sent = (db.prepare("SELECT subjects_json FROM im_messages ORDER BY sequence").all() as { subjects_json: string }[]).map(row => (JSON.parse(row.subjects_json) as { id: string }[]).map(one => one.id));
  assert.equal(sent[1]!.length, 2);
  assert.equal(sent[1]![1], sent[0]![0], "in the order they were attached");

  // Access that ended before sending: the message is not quietly sent without what it was about.
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.endsWith('/messages') && options?.body?.subjects) throw Object.assign(Error('no longer yours to share'), {status:403});
    return imRequest(path, options);
  }, imRequest)`);
  await attach("Mobile retest");
  await page.click(send);
  await page.wait(`${bottomNotice}.textContent.includes('no longer yours to share') && ${chips}.textContent.includes('Mobile retest')`);
  assert.equal(await page.evaluate("readMessages().then(rows => rows.length)"), 2);
  await page.evaluate("globalThis.molisWorkRequest = imRequest");

  // What only carries objects is said in words wherever it is looked at, without naming them there.
  await page.evaluate(`document.querySelector('${bottom} > [data-message] [data-discussion-act=quote]').click()`);
  await page.wait("document.querySelector('[data-discussion-quote-copy]').textContent.includes(t.text('workbench.discussion.objects-only'))");
  const stepSays = `document.querySelector('${below} [data-discussion-step]').textContent`;
  await page.evaluate(`document.querySelector('${bottom} > [data-message] [data-discussion-act=topic]').click()`);
  await page.wait(`${stepSays}.includes(t.text('workbench.discussion.objects-only')) && !${stepSays}.includes('Release scope')`);
  await page.fill(`${below} ${stepTitle}`, "About the scope");
  await page.click(`${below} ${stepSend}`);
  await page.wait(`molisWorkDiscussion.target().threadId && !document.querySelector('${below} [data-discussion-step]').firstElementChild`);
  await attach("Release scope");
  await page.click(send);
  await page.wait(`document.querySelectorAll('${bottom} > [data-message]').length === 1 && ${chips}.hidden`);
  await page.evaluate(`document.querySelector('${bottom} > [data-message] [data-discussion-act=share]').click()`);
  await page.wait(`${stepSays}.includes(t.text('workbench.discussion.objects-only')) && !${stepSays}.includes('Release scope')`);
  await press(page, "Escape");
  if (!await page.evaluate("document.querySelector('[data-discussion-search]').checkVisibility()")) await page.click("[data-assistant-side-toggle]");
  await page.fill("[data-discussion-search]", "About the scope");
  await page.wait("document.querySelector('[data-discussion-search-results] [data-discussion-result]')?.textContent.includes(t.text('workbench.discussion.objects-only'))");
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-search-results]').textContent.includes('Release scope')"), false);
  await page.fill("[data-discussion-search]", "");
  await page.evaluate("molisWorkDiscussion.openInBottom()");
  await page.wait("!molisWorkDiscussion.target().threadId");

  // A file dropped on the box is refused in words, and the page stays.
  assert.deepEqual(await page.evaluate(`(() => {
    const data = new DataTransfer(); data.items.add(new File(['words'], 'dropped.txt', {type:'text/plain'}));
    const box = document.querySelector('[data-assistant-composer] .mw-composer__box');
    return ['dragover', 'drop'].map(type => box.dispatchEvent(new DragEvent(type, {bubbles:true,cancelable:true,dataTransfer:data})));
  })()`), [false, false]);
  await page.wait("document.body.textContent.includes(t.text('workbench.discussion.no-files'))");
  // A copied file comes with its name as text and is refused the same way. Words that come with a picture of themselves are words.
  assert.deepEqual(await page.evaluate(`[false, true].map(rich => {
    const data = new DataTransfer(); data.items.add(new File(['x'], 'pasted.png', {type:'image/png'})); data.setData('text/plain', 'pasted'); if (rich) data.setData('text/html', '<b>pasted</b>');
    return document.querySelector('${bottomInput}').dispatchEvent(new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:data}));
  })`), [false, true]);

  // What is given to the assistant from elsewhere goes to the assistant's box, never along with the discussion's next message.
  const strip = "document.querySelector('[data-assistant-context-strip]')", receiver = "document.querySelector('[data-assistant-island]').dataset.receiver";
  await page.evaluate("document.querySelector('[data-discussion-quote-clear]').click()");
  assert.equal(await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', {cancelable:true,detail:{materials:[{title:'Handed words',text:'read this too'}]}}))`), false);
  await page.wait(`${receiver} !== 'discussion' && ${strip}.textContent.includes('Handed words')`);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', {detail:{threadId:''}}))");
  await page.wait(`${receiver} === 'discussion' && !${strip}.textContent.includes('Handed words')`);
  assert.equal(await page.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', {cancelable:true,detail:{files:[new File(['words'], 'handed-over.txt', {type:'text/plain'})]}}))"), false);
  await page.wait(`${receiver} !== 'discussion' && document.querySelector('[data-assistant-composer]').textContent.includes('handed-over.txt') && ${strip}.textContent.includes('Handed words')`);
});

test("IM-09 what is given to the assistant while the discussion has the box joins what was written to it, and the page in front gets none of it", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await returnToBottom(page);
  const receiver = "document.querySelector('[data-assistant-island]').dataset.receiver", box = `document.querySelector('${bottomInput}')`;
  const toDiscussion = async () => {
    await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', {detail:{threadId:''}}))");
    await page.wait(`${receiver} === 'discussion'`);
  };
  // `@` looks for something to bring along. The discussion would leave it behind, so there it is a character like any other.
  const looks = "document.querySelector('[data-assistant-composer] .mw-composer__start [data-compose-menu]')?.checkVisibility() === true";
  const at = async () => { await page.fill(bottomInput, ""); await page.click(bottomInput); for (const text of "@Rel") await page.command("Input.insertText", { text }); };
  await at();
  await pause(page, 400);
  assert.equal(await page.evaluate(looks), false);
  await page.fill(bottomInput, "");
  await page.click("[data-assistant-composer] [data-tag-remove]");
  await page.wait(`${receiver} !== 'discussion'`);
  await at();
  await page.wait(looks);
  await page.fill(bottomInput, "my own words");
  await saveDrafts(page);
  await toDiscussion();
  await page.wait(`${box}.value === ''`);
  await page.fill(bottomInput, "to the group");

  // A page suggests something to ask. Taking it is asking the assistant, with what was already written there.
  await page.evaluate("window.dispatchEvent(new CustomEvent('molis:assistant-message', {detail:{message_id:'suggested-1',purpose:'suggest',source:{surface:'home'},text:'from the page'}}))");
  await page.wait("[...document.querySelectorAll('.mw-ix-step')].some(n => n.checkVisibility())");
  await page.evaluate("[...document.querySelectorAll('.mw-ix-step')].find(n => n.checkVisibility()).click()");
  await page.wait(`${receiver} !== 'discussion' && ${box}.value.includes('from the page')`);
  await saveDrafts(page);
  assert.equal(await page.evaluate(`${box}.value`), "my own words\nfrom the page");
  await toDiscussion();
  await page.wait(`${box}.value === 'to the group'`);

  // A page with an input of its own came to the front meanwhile. A file for the assistant does not end up there.
  await page.evaluate(`globalThis.frontAsked = 0; globalThis.molisBarReceivers = Object.assign(Object.create(globalThis.molisBarReceivers ?? null), {
    front: () => globalThis.fakePage ??= { key: 'fake-page', placeholder: 'the page', itemTabId: () => null, bind() {}, get options() { globalThis.frontAsked++; return { kind: 'ai', entry: 'fake', labels: {}, submit: async () => ({state:'sent'}) }; } },
  })`);
  assert.equal(await page.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', {cancelable:true,detail:{files:[new File(['words'], 'for-assistant.txt', {type:'text/plain'})]}}))"), false);
  await page.wait("document.querySelector('[data-assistant-composer]').textContent.includes('for-assistant.txt')");
  assert.ok(await page.evaluate(`${receiver} !== 'discussion' && ${receiver} !== 'page' && frontAsked === 0`), "its input was never put up");
});

test("IM-09 opening an object from the discussion and folding the discussion meanwhile keep the line being read and the reply being written", { timeout: 120_000 }, async t => {
  const page = await discussion(t, "Release scope");
  await page.viewport(1440, 900);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.click("[data-im-add-object]");
  await page.fill("[data-discussion-object-query]", "Release scope");
  await page.wait("document.querySelector('[data-im-object-choices] button')", { timeoutMs: 20_000 });
  await page.click("[data-im-object-choices] button");
  await page.click("[data-discussion-dock-send]");
  const card = `document.querySelector('${side} [data-im-object-part=message]')`;
  await page.wait(`${card}?.textContent.includes('Release scope')`, { timeoutMs: 20_000 });
  await page.evaluate(`(async () => { for (let i = 1; i <= 20; i++) await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'line ' + i}}); await molisWorkDiscussion.openInSide(); })()`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 21`);
  await page.fill(railInput, "half a reply");
  await wheel(page, side, -5000);
  const opener = `${card}.querySelector('[data-presentation-action$=":open"]')`;
  await page.wait(`${card} && ${opener}`, { timeoutMs: 20_000 });
  const before = await view(page, side);
  assert.equal(await page.evaluate("document.querySelector('iframe[title=Goals]')"), null);
  await page.evaluate(`(window.sameWindow = true, ${opener}.click())`);
  await page.wait("[...document.querySelectorAll('[role=tab][aria-selected=true]')].some(n => n.textContent.includes('Release scope')) && document.querySelector('iframe[title=Goals]')?.checkVisibility()", { timeoutMs: 20_000 });
  assert.ok(await page.evaluate("window.sameWindow === true"), "the original opens beside the discussion, in this window");
  await page.click(fold);
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  await page.click(fold);
  await page.wait(`document.querySelector('${side}').checkVisibility()`);
  await pause(page, 200);
  const after = await view(page, side);
  assert.deepEqual([after.first, after.lastId], [before.first, before.lastId]);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "half a reply");
});

/** A second member. This machine's room admits one person, so their words go straight into its store. */
async function colleague(t: TestContext, page: Page) {
  const db = openTestSqlite(join(homes.get(page)!.home, "server", "server.sqlite"));
  t.after(() => db.close());
  const room = (await page.evaluate<string>("roomPath")).split("/").at(-1)!;
  db.prepare("INSERT INTO mw_members(id,display_name) VALUES('kim','Kim')").run();
  const say = (bodies: string[], thread: string | null = null, at = new Date()) => bodies.map(body => {
    const id = randomUUID();
    db.prepare("INSERT INTO im_messages(id,room_id,thread_id,author_id,body,created_at) VALUES(?,?,?,'kim',?,?)").run(id, room, thread, body, at.toISOString());
    return id;
  });
  const sequence = (id: string) => (db.prepare("SELECT sequence FROM im_messages WHERE id=?").get(id) as { sequence: number }).sequence;
  const position = (target = "") => (db.prepare("SELECT sequence FROM im_read_positions WHERE room_id=? AND member_id<>'kim' AND target=?").get(room, target) as { sequence: number } | undefined)?.sequence ?? 0;
  return { say, sequence, position };
}

const numbered = (label: string, count: number) => Array.from({ length: count }, (_, index) => `${label} ${index + 1}`);
const side = "[data-discussion-dock-messages]", bottom = "[data-discussion-messages]", fold = "[data-side-block=discussion] [data-side-fold]";
/** Reads what a person sees: the first message in view, how far it sits from the top edge, and the last one fully in view. */
const view = (page: Page, stream: string) => page.evaluate<{ first: string; offset: number; last: string; lastId: string }>(`(() => {
  const box = document.querySelector('${stream}').getBoundingClientRect();
  const rows = [...document.querySelectorAll('${stream} > [data-message]')].map(node => ({ node, at: node.getBoundingClientRect() }));
  const first = rows.find(row => row.at.bottom > box.top), last = rows.filter(row => row.at.bottom <= box.bottom + 1).at(-1);
  const words = row => row.node.querySelector('.mw-disc-msg-body').textContent;
  return { first: words(first), offset: Math.round(first.at.top - box.top), last: words(last), lastId: last.node.dataset.message };
})()`);
async function wheel(page: Page, stream: string, deltaY: number) {
  const point = await page.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${stream}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const before = await page.evaluate(`document.querySelector('${stream}').scrollTop`);
  await page.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY });
  await page.wait(`document.querySelector('${stream}').scrollTop !== ${before}`);
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
}
/** A position is written after the person has seen the message: wait for it, then check it is exactly that. */
async function readsTo(kim: Awaited<ReturnType<typeof colleague>>, id: string, message: string) {
  for (const until = Date.now() + 5_000; kim.position() !== kim.sequence(id) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(kim.position(), kim.sequence(id), message);
}
const near = (actual: number, expected: number, message: string) => assert.ok(Math.abs(actual - expected) <= 2, `${message}: ${actual} vs ${expected}`);

const backTo = (place: string) => `document.querySelector('${place} [data-discussion-back]')`;
const highlighted = (stream: string) => `document.querySelector('${stream} > [data-highlight=true]')?.dataset.message`;

test("IM-08 a message found pages back is read on from there, then leads back to the results and to where the person was, draft and all", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const lines = numbered("line", 110);
  for (const at of [3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27]) lines[at] += " needle";
  const ids = kim.say(lines);
  await page.viewport(1440, 900);
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${ids.at(-1)}'}}).then(() => molisWorkDiscussion.openInSide())`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 50`);
  await page.fill(railInput, "half a reply");
  await wheel(page, side, -700);
  const before = await view(page, side);
  const drawer = "document.querySelector('[data-discussion-dock-drawer]')", results = "[data-discussion-dock-search-results]";
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "needle");
  await page.wait(`document.querySelectorAll('${results} [data-discussion-result]').length === 12`);
  // One more arrives while the person is looking: the pages already here neither shift nor repeat.
  kim.say(["a new needle"]);
  await page.click(`${results} > button:last-child`);
  await page.wait(`document.querySelectorAll('${results} [data-discussion-result]').length === 13`);
  assert.equal(new Set(await page.evaluate<string[]>(`[...document.querySelectorAll('${results} [data-discussion-result]')].map(n => n.dataset.discussionResult)`)).size, 13);
  assert.ok(await page.evaluate(`document.querySelector('${results} [data-discussion-result]').textContent.includes('Kim')`), "a result says who wrote it and where");
  await page.evaluate(`document.querySelector('${results} [data-discussion-result="${ids[3]}"]').click()`);
  await page.wait(`${highlighted(side)} === '${ids[3]}' && ${drawer}.hidden`);
  assert.equal(await page.evaluate(`${backTo(rail)}.textContent.trim() === t.text('workbench.discussion.back-results') && document.activeElement === ${backTo(rail)}`), true);

  // Reading on from there joins the later pages without a gap, up to the newest message.
  for (let turn = 0; turn < 40; turn += 1) {
    await wheel(page, side, 4000);
    if (await page.evaluate(`document.querySelector('${side}').lastElementChild.textContent.includes('a new needle')`)) break;
  }
  const read = await page.evaluate<string[]>(`[...document.querySelectorAll('${side} > [data-message]')].map(n => n.dataset.message)`);
  assert.deepEqual(read.slice(read.indexOf(ids[3]!), -1), ids.slice(3), "every message once, in order");

  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`!${drawer}.hidden && document.activeElement?.dataset.discussionResult === '${ids[3]}'`);
  assert.equal(await page.evaluate(`document.querySelectorAll('${results} [data-discussion-result]').length`), 13);
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-dock-search]').value"), "needle");
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`${drawer}.hidden && ${backTo(rail)}.hidden && [...document.querySelectorAll('${side} .mw-disc-msg-body')].some(n => n.textContent === '${before.first}')`);
  const after = await view(page, side);
  assert.equal(after.first, before.first);
  near(after.offset, before.offset, "the line being read is back where it was");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "half a reply");
});

/** To the end the way a trackpad goes there: close to it first, then a little at a time. */
async function easeToEnd(page: Page) {
  const gap = () => page.evaluate<number>(`(() => { const s = document.querySelector('${side}'); return s.scrollHeight - s.scrollTop - s.clientHeight; })()`);
  await wheel(page, side, await gap() - 160);
  let near = await gap();
  assert.ok(near > 100 && near < 240, `close to the end: ${near}`);
  const point = await page.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${side}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  for (let step = 0; step < 60 && near > 1; step += 1) {
    await page.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: 8 });
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const now = await gap();
    assert.ok(now <= near + 60, `never thrown back: ${near} px from the end, then ${now}`);
    near = now;
  }
  assert.deepEqual(await page.evaluate(`(() => { const s = document.querySelector('${side}'); return [s.scrollHeight - s.scrollTop - s.clientHeight <= 1, s.dataset.follow, document.querySelector('[data-discussion-dock-latest]').hidden]; })()`), [true, "following", true]);
}

test("IM-03 going on to the end by hand reaches it and reads what is there, in one go or a little at a time", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const read = kim.say(numbered("read", 30));
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${read.at(-1)}'}})`);
  const fresh = kim.say(numbered("line", 40));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length >= 40`);
  const look = async (words: string, id: string) => {
    await page.click("[data-discussion-dock-topics-toggle]");
    await page.fill("[data-discussion-dock-search]", words);
    await page.wait(`document.querySelector('[data-discussion-dock-search-results] [data-discussion-result="${id}"]')`);
    await page.evaluate(`document.querySelector('[data-discussion-dock-search-results] [data-discussion-result="${id}"]').click()`);
    await page.wait(`${highlighted(side)} === '${id}'`);
  };
  await look("line 30", fresh[29]!);
  assert.ok(kim.position() < kim.sequence(fresh[29]!), "the hit alone does not read what is above it");
  await easeToEnd(page);
  await readsTo(kim, fresh.at(-1)!, "the person went to the end by themselves");

  // An ordinary long message, taller than the view and unread, is read down to its end.
  await wheel(page, side, -400);
  const [long] = kim.say(["pasted\n".repeat(120)]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side} > [data-message="${long}"]')`);
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`(() => { const s = document.querySelector('${side}').getBoundingClientRect(), row = document.querySelector('${side} > [data-message="${long}"]').getBoundingClientRect(); return row.top >= s.top && row.top < s.bottom; })()`);
  await easeToEnd(page);
  await readsTo(kim, long!, "read down to its end");

  // Much arriving in the moment the end is reached is new all the same: it starts at its first message, and is not read unseen.
  await wheel(page, side, -400);
  const step = await page.evaluate<number>(`(() => { const s = document.querySelector('${side}'); return s.scrollHeight - s.scrollTop - s.clientHeight - 30; })()`);
  await wheel(page, side, step);
  await page.wait(`document.querySelector('${side}').dataset.follow === 'following'`);
  const burst = kim.say(numbered("burst", 40));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side} > [data-message="${burst.at(-1)}"]')`);
  await pause(page, 400);
  assert.ok(await page.evaluate(`(() => { const s = document.querySelector('${side}').getBoundingClientRect(), row = document.querySelector('${side} > [data-message="${burst[0]}"]').getBoundingClientRect(); return row.top >= s.top && row.bottom <= s.bottom; })()`), "starts at the first of them");
  assert.ok(kim.position() < kim.sequence(burst[20]!), "what was not in view is not read");
  await wheel(page, side, 9000);
  await readsTo(kim, burst.at(-1)!, "gone down to their end");

  // One big gesture does the same.
  await wheel(page, side, -3000);
  const [last] = kim.say(["one more"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side} > [data-message="${last}"]')`);
  await wheel(page, side, 9000);
  await readsTo(kim, last!, "in one go");
});

test("IM-03 where the person had read to could not be asked at first: nothing counts as read for that, and it opens there once it is known", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const read = kim.say(numbered("read", 80));
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${read.at(-1)}'}})`);
  const fresh = kim.say(numbered("line", 40));
  // From before the page's own scripts on, until the messages are on screen.
  await page.command("Page.enable");
  const { identifier } = await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const ask = window.fetch;
    window.fetch = (input, init) => /\\/im\\/api\\/rooms\\/[^/]+\\/read$/.test(String(input?.url ?? input)) && !window.letRead
      ? (window.readFailed = true, Promise.reject(new TypeError('offline'))) : ask(input, init);
  })()` }) as { identifier: string };
  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.command("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await page.evaluate("void molisWorkDiscussion.dockRight()");
  await page.wait(`globalThis.readFailed && document.querySelector('${side} > [data-message="${fresh.at(-1)}"]')`);
  await connect(page);
  await pause(page, 300);
  assert.equal(kim.position(), kim.sequence(read.at(-1)!), "nothing is known to be read yet");
  await page.evaluate("window.letRead = true");
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await pause(page, 400);
  assert.ok(kim.position() < kim.sequence(fresh[20]!), "what was never in view is not read");
  await page.wait(`(() => { const s = document.querySelector('${side}').getBoundingClientRect(), row = document.querySelector('${side} > [data-message="${fresh[0]}"]')?.getBoundingClientRect(); return row && row.top >= s.top && row.bottom <= s.bottom; })()`);
  await pause(page, 300);
  assert.ok(kim.position() < kim.sequence(fresh[20]!), "only what is in view from the first unread message on");
});

/** What is loaded is one unbroken run of the conversation. */
async function unbroken(page: Page, all: string[], message: string) {
  const here = await page.evaluate<string[]>(`[...document.querySelectorAll('${side} > [data-message]')].map(n => n.dataset.message)`), from = all.indexOf(here[0]!);
  assert.deepEqual(here, all.slice(from, from + here.length), message);
  return { from, to: from + here.length };
}
const pause = (page: Page, ms: number) => page.evaluate(`new Promise(resolve => setTimeout(resolve, ${ms}))`);

test("IM-08 going back lands on the very line from anywhere in history, and reading on goes only as far as the person does", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const early = kim.say(numbered("line", 150));
  const asking = await page.evaluate<string>(`imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'about that early one',quote_id:'${early[19]}'}}).then(r => r.message.id)`);
  const all = [...early, asking, ...kim.say(Array.from({ length: 150 }, (_, index) => "line " + (index + 151)))];
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${all.at(-1)}'}}).then(() => molisWorkDiscussion.openInSide())`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 50`);
  await wheel(page, side, -1500);
  const before = await view(page, side);
  const box = "[data-discussion-dock-search]", results = "[data-discussion-dock-search-results]", back = `${rail} [data-discussion-back]`;
  const look = async (words: string, id: string) => {
    if (await page.evaluate("document.querySelector('[data-discussion-dock-drawer]').hidden")) await page.click("[data-discussion-dock-topics-toggle]");
    await page.fill(box, words);
    await page.wait(`document.querySelector('${results} [data-discussion-result="${id}"]')`);
    await page.evaluate(`document.querySelector('${results} [data-discussion-result="${id}"]').click()`);
  };
  const isBack = async (message: string) => {
    await page.wait(`${backTo(rail)}.hidden && [...document.querySelectorAll('${side} .mw-disc-msg-body')].some(n => n.textContent === '${before.first}')`);
    await pause(page, 200);
    const now = await view(page, side);
    assert.equal(now.first, before.first, message);
    near(now.offset, before.offset, message);
    await unbroken(page, all, message);
  };

  // Straight back, without reading on: that line was not loaded beside the hit.
  await look("line 60", early[59]!);
  await page.wait(`${highlighted(side)} === '${early[59]}'`);
  await page.click(back);
  await page.wait(`document.activeElement?.dataset.discussionResult === '${early[59]}'`);
  await page.click(back);
  await isBack("back from a hit three pages away");

  // From a hit on to what it quotes, and all the way back, each time to where the person was.
  await look("about that early", asking);
  await page.wait(`${highlighted(side)} === '${asking}'`);
  await page.evaluate(`document.querySelector('${side} > [data-message="${asking}"] [data-discussion-act=open-quote]').click()`);
  await page.wait(`${highlighted(side)} === '${early[19]}'`);
  await page.click(back);
  await page.wait(`document.querySelector('${side} > [data-message="${asking}"]') && document.activeElement?.dataset.discussionAct === 'open-quote'`);
  await pause(page, 200);
  await unbroken(page, all, "nothing is missing around the message come back to");
  assert.ok(await page.evaluate(`(() => { const box = document.querySelector('${side}').getBoundingClientRect(), row = document.querySelector('${side} > [data-message="${asking}"]').getBoundingClientRect(); return row.top >= box.top - 1 && row.bottom <= box.bottom + 1; })()`));
  await page.click(back);
  await page.click(back);
  await isBack("back past the quote and the hit");

  // Gone to another hit and back again before it was read.
  await look("line 60", early[59]!);
  await page.wait(`${highlighted(side)} === '${early[59]}'`);
  await page.click(back);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.includes('/messages?')) await new Promise(resolve => setTimeout(resolve, 150));
    return answer;
  }, imRequest)`);
  await look("line 30", early[29]!);
  await page.click(back);
  await page.click(back);
  await isBack("back before the second hit had been read");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");

  // At the end of what is loaded, the next page joins below. The view stays with the person.
  await look("line 60", early[59]!);
  await page.wait(`${highlighted(side)} === '${early[59]}'`);
  const loaded = await page.evaluate<number>(`document.querySelectorAll('${side} > [data-message]').length`);
  await wheel(page, side, 100_000);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length > ${loaded}`);
  await pause(page, 300);
  const stopped = await unbroken(page, all, "read on without a gap");
  const at = Number((await view(page, side)).last.replace("line ", ""));
  assert.ok(stopped.to < all.length && at <= 110, `one gesture reads on by a page, not to the newest message: line ${at}, loaded to ${stopped.to}`);

  // A refresh that was on its way while the next page joined does not cut it off again.
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.includes('/messages?') && !globalThis.heldRefresh) {
      globalThis.heldRefresh = true;
      await new Promise(resolve => { globalThis.releaseRefresh = resolve; });
      globalThis.refreshReleased = true;
    }
    return answer;
  }, imRequest); void molisWorkDiscussion.openInSide()`);
  await page.wait("!!globalThis.releaseRefresh");
  await wheel(page, side, 100_000);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length > ${stopped.to - stopped.from}`);
  await page.evaluate("releaseRefresh()");
  await page.wait("globalThis.refreshReleased");
  await pause(page, 200);
  assert.ok((await unbroken(page, all, "the page that joined is still there")).to > stopped.to);
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click(back);
  await page.click(back);
  await isBack("back after reading on");
});

test("IM-08 a read that failed is asked for once and can be tried again, and a look at a hit is not where the person left off", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const early = kim.say(numbered("line", 200));
  const asking = await page.evaluate<string>(`imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'about that one',quote_id:'${early[190]}'}}).then(r => r.message.id)`);
  const all = [...early, asking];
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${asking}'}}).then(() => molisWorkDiscussion.openInSide())`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 50`);
  const box = "[data-discussion-dock-search]", results = "[data-discussion-dock-search-results]", back = `${rail} [data-discussion-back]`;
  const status = "document.querySelector('[data-discussion-dock-status]')";
  const look = async (words: string, id: string) => {
    await page.click("[data-discussion-dock-topics-toggle]");
    await page.fill(box, words);
    await page.wait(`document.querySelector('${results} [data-discussion-result="${id}"]')`);
    await page.evaluate(`document.querySelector('${results} [data-discussion-result="${id}"]').click()`);
    await page.wait(`${highlighted(side)} === '${id}'`);
  };

  // A hit so near the newest page that the two join by themselves. Closing the window there reopens where the person was reading.
  await wheel(page, side, -900);
  const left = await view(page, side);
  await look("line 150", early[149]!);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 100`);
  await reload(page);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 50`);
  assert.equal((await view(page, side)).first, left.first);
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`document.querySelector('${side}').dataset.follow === 'following'`);

  await page.evaluate(`globalThis.reads = 0; globalThis.offline = false; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.includes('/messages?')) { reads++; if (offline) throw Error('offline'); }
    return imRequest(path, options);
  }, imRequest)`);

  // An earlier page that failed while visiting does not keep earlier messages away after going back.
  await page.evaluate(`document.querySelector('${side} > [data-message="${asking}"] [data-discussion-act=open-quote]').click()`);
  await page.wait(`${highlighted(side)} === '${early[190]}'`);
  await page.evaluate("offline = true");
  await wheel(page, side, -100_000);
  await page.wait(`${status}.classList.contains('is-error')`);
  await page.evaluate("offline = false");
  await page.click(back);
  await page.wait(`${backTo(rail)}.hidden && !${status}.classList.contains('is-error')`);
  await wheel(page, side, -100_000);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length >= 100`);
  await unbroken(page, all, "earlier messages join again");

  await look("line 20", early[19]!);
  // Latest fails to load: one try, said with a way to try again, however the person scrolls meanwhile.
  await page.evaluate("offline = true");
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`${status}.classList.contains('is-error')`);
  await wheel(page, side, -100_000);
  await page.evaluate("reads = 0");
  await pause(page, 300);
  assert.ok(await page.evaluate<number>("reads") <= 1, "nothing is asked for over and over");
  await page.evaluate("offline = false");
  await page.click("[data-discussion-dock-status] button");
  await page.wait(`document.querySelector('${side} > [data-message="${asking}"]') && !${status}.classList.contains('is-error')`);
  await unbroken(page, all, "the newest messages after trying again");
});

test("IM-08 IM-12 a search answered after the room was refreshed is shown, and one for a project just left is not", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  kim.say(["needle one"]);
  // This time the page keeps listening for changes, as it does for a person.
  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  await page.evaluate(`(async () => {
    globalThis.imRequest = globalThis.molisWorkRequest;
    globalThis.roomPath = '/im/api/rooms/' + (await imRequest('/im/api/projects/' + document.body.dataset.projectId + '/room', {body:{}})).room.id;
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      const answer = await imRequest(path, options);
      if (path.includes('/search?')) { await new Promise(resolve => { globalThis.releaseSearch = resolve; }); globalThis.searches = (globalThis.searches || 0) + 1; }
      return answer;
    }, imRequest);
  })()`);
  const box = "[data-discussion-dock-search]", results = "[data-discussion-dock-search-results]";
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill(box, "needle");
  await page.wait("!!globalThis.releaseSearch");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'something new'}})");
  await page.wait(`document.querySelector('${side}').textContent.includes('something new')`);
  await page.evaluate("releaseSearch()");
  await page.wait(`document.querySelectorAll('${results} [data-discussion-result]').length === 1`);

  await page.evaluate("globalThis.releaseSearch = null");
  await page.fill(box, "needle one");
  await page.wait("!!globalThis.releaseSearch");
  await page.evaluate("globalThis.project = document.body.dataset.projectId; document.body.dataset.projectId = 'another'; releaseSearch()");
  await page.wait("globalThis.searches === 2");
  await pause(page, 100);
  assert.equal(await page.evaluate(`document.querySelectorAll('${results} [data-discussion-result]').length`), 0);
  await page.evaluate("document.body.dataset.projectId = project");
});

test("IM-08 an original that is gone says so and still leads back, and Escape goes back one step at a time", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const ids = kim.say(numbered("line", 90));
  await page.viewport(1440, 900);
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${ids.at(-1)}'}}).then(() => molisWorkDiscussion.openInSide())`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 50`);
  await wheel(page, side, -500);
  const before = await view(page, side);
  const drawer = "document.querySelector('[data-discussion-dock-drawer]')", box = "[data-discussion-dock-search]", results = "[data-discussion-dock-search-results]";
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill(box, "line 6");
  await page.wait(`document.querySelector('${results} [data-discussion-result="${ids[5]}"]')`);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.includes('/messages?')) answer.messages = answer.messages.filter(m => m.id !== '${ids[5]}');
    return answer;
  }, imRequest)`);
  await page.evaluate(`document.querySelector('${results} [data-discussion-result="${ids[5]}"]').click()`);
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.message-unavailable')");
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`document.activeElement?.dataset.discussionResult === '${ids[5]}'`);
  const escape = "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true}))";
  await page.evaluate(escape);
  await page.wait(`${drawer}.hidden && ${backTo(rail)}.hidden && document.activeElement.matches('[data-discussion-dock-topics-toggle]')`);
  const after = await view(page, side);
  assert.equal(after.first, before.first);
  near(after.offset, before.offset, "the line being read stays");
  // The words are still there the next time; then Escape clears them, and then closes the list.
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(box);
  assert.equal(await page.evaluate(`document.querySelector('${box}').value`), "line 6");
  await page.evaluate(escape);
  assert.ok(await page.evaluate(`!document.querySelector('${box}').value && document.querySelector('${results}').hidden && !${drawer}.hidden`));
  await page.evaluate(escape);
  assert.ok(await page.evaluate(`${drawer}.hidden`));
});

test("IM-07 IM-08 a quote, a shared reply and a topic's source each lead to that very message and back, however alike they read", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const alike = kim.say(["same words", "same words"]);
  const [first, second, reply, shared, quoting] = await page.evaluate<string[]>(`(async () => {
    const post = (route, body) => imRequest(roomPath + route, {body:{client_id:crypto.randomUUID(),...body}});
    const topic = async source => (await post('/threads', {title:'Same name',source_message_id:source})).thread.id;
    const first = await topic('${alike[0]}'), second = await topic('${alike[1]}');
    await post('/threads/' + first + '/messages', {body:'same words'});
    const reply = (await post('/threads/' + second + '/messages', {body:'same words'})).message.id;
    for (let i = 1; i <= 60; i++) await post('/messages', {body:'between ' + i});
    const shared = (await post('/threads/' + second + '/share', {message_id:reply})).message.id;
    const quoting = (await post('/messages', {body:'about that',quote_id:'${alike[1]}'})).message.id;
    return [first, second, reply, shared, quoting];
  })()`);
  assert.notEqual(first, second);
  await reload(page);
  await page.wait(`document.querySelector('${side} > [data-message="${quoting}"]')`);
  await page.fill(railInput, "still writing");
  await wheel(page, side, 900);
  const place = await view(page, side);
  const press = (id: string, act: string) => page.evaluate(`document.querySelector('${side} > [data-message="${id}"] [data-discussion-act=${act}]').click()`);

  await press(shared!, "open-share");
  await page.wait(`molisWorkDiscussion.target().threadId === '${second}' && ${highlighted(side)} === '${reply}'`);
  // On from the topic to the message it was started from, and back the same way.
  await page.click("[data-discussion-dock-jump-source]");
  await page.wait(`!molisWorkDiscussion.target().threadId && ${highlighted(side)} === '${alike[1]}'`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${second}' && document.querySelector('${side} > [data-message="${reply}"]')`);
  assert.equal(await page.evaluate(`${backTo(rail)}.textContent.trim() === t.text('workbench.discussion.back-place')`), true);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`!molisWorkDiscussion.target().threadId && ${backTo(rail)}.hidden && document.activeElement?.dataset.discussionAct === 'open-share'`);
  const returned = await view(page, side);
  assert.equal(returned.lastId, place.lastId);
  near(returned.offset, place.offset, "the line being read is back where it was");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "still writing");

  await press(quoting!, "open-quote");
  await page.wait(`${highlighted(side)} === '${alike[1]}'`);
  // Turning to a topic from the list is going somewhere else: nothing leads back from there.
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.evaluate(`document.querySelector('[data-discussion-dock-topics] [data-discussion-topic="${first}"]').click()`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${first}' && ${backTo(rail)}.hidden`);

  // At the bottom the results stay beside the messages; the way back is the same.
  await page.evaluate("molisWorkDiscussion.openInBottom().then(() => molisWorkDiscussion.dockRight())");
  await returnToBottom(page);
  await page.fill("[data-discussion-search]", "same words");
  await page.wait("document.querySelectorAll('[data-discussion-search-results] [data-discussion-result]').length >= 4");
  await page.evaluate(`document.querySelector('[data-discussion-search-results] [data-discussion-result="${reply}"]').click()`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${second}' && ${highlighted(bottom)} === '${reply}' && !${backTo(below)}.hidden`);
  if (await page.evaluate(`${backTo(below)}.textContent.trim() === t.text('workbench.discussion.back-results')`)) {
    await page.click(`${below} [data-discussion-back]`);
    await page.wait(`document.activeElement?.dataset.discussionResult === '${reply}'`);
    await page.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true}))");
  } else await page.click(`${below} [data-discussion-back]`);
  await page.wait(`!molisWorkDiscussion.target().threadId && ${backTo(below)}.hidden`);
});

test("IM-03 only messages the person could see count as read, from the first unread one down to the end", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  await page.click(fold);
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  const first = kim.say(numbered("before", 30));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  assert.equal(kim.position(), 0, "loaded behind a fold is not read");
  assert.equal(await page.evaluate("molisWorkDiscussion.unread()['']"), 30);

  await page.click(fold);
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);
  assert.match(await page.evaluate<string>(`document.querySelector('${side} > [data-discussion-unread]').textContent`), /30/);
  assert.equal((await view(page, side)).first, "before 1");
  const seen = await view(page, side);
  await page.wait(`molisWorkDiscussion.unread()[''] < 30`);
  await readsTo(kim, seen.lastId, "the position is the last message in view");
  assert.ok(kim.position() < kim.sequence(first.at(-1)!));

  await page.click("[data-discussion-dock-latest]");
  await page.wait("molisWorkDiscussion.unread()[''] === 0");
  await page.wait(`document.querySelector('${side}').dataset.follow === 'following'`);
  await readsTo(kim, first.at(-1)!, "at the end, everything is read");

  // Reading back while three arrive, then one more behind the fold, and one in a topic.
  await wheel(page, side, -500);
  const reading = await view(page, side), read = kim.position();
  const thread = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Topic',body:'mine'}}).then(r => r.thread.id)");
  kim.say(["in the topic"], thread);
  const later = kim.say(numbered("later", 3));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait("molisWorkDiscussion.unread()[''] === 3");
  const held = await view(page, side);
  assert.equal(held.first, reading.first);
  near(held.offset, reading.offset, "the line being read does not move");
  assert.ok(await page.evaluate(`document.querySelector('${side} > [data-discussion-unread]').getBoundingClientRect().top > document.querySelector('${side}').getBoundingClientRect().bottom`));
  assert.match(await page.evaluate<string>("document.querySelector('[data-discussion-dock-latest]').textContent"), /3/);
  await page.click(fold);
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  later.push(...kim.say(["later 4"]));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  assert.equal(await page.evaluate("molisWorkDiscussion.unread()['']"), 4);
  assert.equal(kim.position(), read);
  await page.click(fold);
  await page.wait(`document.querySelector('${side}').checkVisibility()`);
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const back = await view(page, side);
  assert.equal(back.first, reading.first, "opening again returns to the line that was being read");
  near(back.offset, reading.offset, "at the same height");
  assert.equal(kim.position(), read);

  await wheel(page, side, 5_000);
  await page.wait("molisWorkDiscussion.unread()[''] === 0");
  await readsTo(kim, later.at(-1)!, "back at the end, the last one is read");
  assert.equal(kim.position(thread), 0, "another topic keeps its own position");
  assert.ok(await page.evaluate(`molisWorkDiscussion.unread()['${thread}']`));

  // How many are unread here is not said of a topic whose messages are still being read.
  await reload(page);
  await page.wait(`document.querySelector('${side}').dataset.follow === 'following'`);
  const latest = "document.querySelector('[data-discussion-dock-latest]')";
  await wheel(page, side, -900);
  kim.say(["one more"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`${latest}.checkVisibility() && ${latest}.textContent === t.text('workbench.discussion.unread-count', {count:1})`);
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('/threads/${thread}')) await gate.promise; return imRequest(path, options); }, imRequest)`);
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`[data-discussion-dock-topics] [data-discussion-topic="${thread}"]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${thread}' && !document.querySelector('${side} > [data-message]')`);
  assert.equal(await page.evaluate(`${latest}.checkVisibility()`), false);
  await page.evaluate("gate.resolve()");
  await page.wait(`document.querySelector('${side}').textContent.includes('in the topic')`);
});

test("IM-02 the bottom and the right side are one conversation: same place, one place to write, and the assistant keeps its own draft", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  await page.fill(bottomInput, "for the assistant");
  const [firstId] = kim.say(numbered("message with enough words to wrap in the narrow column on the right side", 40));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 40`);
  assert.equal(await page.evaluate(`document.querySelector('${side} > [data-discussion-unread]').nextElementSibling.dataset.message`), firstId, "more than fits, all at once, starts at the first instead of passing it by");
  await page.click("[data-discussion-dock-latest]");
  await page.wait("molisWorkDiscussion.unread()[''] === 0");
  await wheel(page, side, -900);
  await page.fill(railInput, "half a sentence");
  const right = await view(page, side);

  await returnToBottom(page);
  await page.wait(`document.querySelector('${bottomInput}').value === 'half a sentence'`);
  await page.wait(`!document.querySelector('[data-discussion-dock]').checkVisibility()`);
  const below = await view(page, bottom);
  assert.equal(below.first, right.first, "the bottom opens at the line that was being read");
  near(below.offset, right.offset, "at the same height");

  await wheel(page, bottom, -300);
  const moved = await view(page, bottom);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' } }))");
  await page.wait(`document.querySelector('${side}').checkVisibility() && document.querySelector('[data-assistant-island]').dataset.receiver !== 'discussion'`);
  await page.wait(`document.querySelector('${railInput}').value === 'half a sentence' && document.querySelector('${bottomInput}').value === 'for the assistant'`);
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal((await view(page, side)).first, moved.first, "and the right side takes over from the bottom");

  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 40`);
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal((await view(page, side)).first, moved.first, "after a reload too");
});

test("IM-02 IM-03 the discussion says whose space it is, and what is lit leads to what is new: its button, the key of the bar, and its line in the phone's menu", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), tool = "[data-side-tool=discussion]", key = ".work-expand";
  await page.viewport(1440, 900);
  const topic = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Mobile too?',body:'mine'}}).then(r => r.thread.id)");
  kim.say(["in the topic"], topic);
  await reload(page);
  const head = () => page.evaluate<string[]>("['title', 'meta'].map(name => document.querySelector('[data-discussion-dock-' + name + ']').textContent)");
  const [main, place, hint] = await page.evaluate<string[]>("[t.text('workbench.discussion.main-title'), 'Discussion · ' + t.text('workbench.discussion.just-you-now'), t.text('workbench.discussion.write-in', { name: 'Discussion' })]");
  await page.wait(`molisWorkDiscussion.unread()['${topic}']`);
  assert.deepEqual(await head(), [main, place], "a page that opens with the discussion beside it stays where it was");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').placeholder`), hint);
  assert.match(await page.evaluate<string>("document.querySelector('[data-discussion-dock-empty]').textContent"), /Discussion/);

  await page.click(tool);
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  await page.click(tool);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.querySelector('${side}').textContent.includes('in the topic')`);
  await page.wait(`!molisWorkDiscussion.unread()['${topic}']`);
  assert.deepEqual(await head(), ["Mobile too?", place]);

  // Both have something new. What is in view counts as read at once, and is no reason to be taken on to the other.
  for (const opening of ["a page that has the discussion", "a page that just opened"]) {
    await page.click(tool);
    await page.wait(`!document.querySelector('${side}').checkVisibility()`);
    if (opening.endsWith("opened")) {
      await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
      await page.wait(`!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete' && document.querySelector('${tool}').checkVisibility()`);
    }
    const stays = await page.evaluate<string>("molisWorkDiscussion.target().threadId"), other = stays ? null : topic;
    kim.say(["where they are, for " + opening], stays || null);
    kim.say(["elsewhere, for " + opening], other);
    await page.click(tool);
    await page.wait(`document.querySelector('${side}').textContent.includes('where they are, for ${opening}') && !molisWorkDiscussion.unread()['${stays}'] && molisWorkDiscussion.unread()['${other ?? ""}']`);
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await page.evaluate("molisWorkDiscussion.target().threadId"), stays, opening);
    await page.click(tool);
    await page.wait(`!document.querySelector('${side}').checkVisibility()`);
    await page.click(tool);
    await page.wait(`molisWorkDiscussion.target().threadId === '${other ?? ""}' && document.querySelector('${side}').textContent.includes('elsewhere, for ${opening}')`);
  }
  await page.evaluate(`document.querySelector('[data-discussion-dock-drawer]').hidden && document.querySelector('[data-discussion-dock-topics-toggle]').click()`);
  await page.click(`[data-discussion-dock-topics] [data-discussion-topic="${topic}"]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}'`);

  // Folded at the bottom, the bar still names the conversation, and its key tells of that one alone.
  await returnToBottom(page);
  assert.equal(await page.evaluate("document.querySelector('[data-composer-receiver]').textContent"), "Discussion · Mobile too?");
  assert.equal(await page.evaluate("document.querySelector('[data-assistant-head-note]').textContent"), place);
  // One box for every conversation of the discussion: it says, and is called by, the one it writes to now.
  const says = (name: string) => `[document.querySelector('${bottomInput}').placeholder, document.querySelector('${bottomInput}').ariaLabel].every(words => words === t.text('workbench.discussion.write-in', { name: '${name}' }))`;
  for (const [to, name] of [["", "Discussion"], [topic, "Mobile too?"]] as const) {
    await page.click("[data-composer-receiver]");
    await page.click(`[data-assistant-send-to]:popover-open [data-discussion-target="${to}"]`);
    await page.wait(`molisWorkDiscussion.target().threadId === '${to}' && ${says(name)}`);
  }
  await page.click(key);
  await page.wait(`!document.querySelector('${bottom}').checkVisibility()`);
  const lit = `document.querySelector('${key} [data-work-expand-dot]').checkVisibility()`, refresh = `molisWorkDiscussion.openInBottom('${topic}')`;
  kim.say(["in the main discussion"]);
  await page.evaluate(refresh);
  await page.wait("molisWorkDiscussion.unread()['']");
  assert.equal(await page.evaluate(lit), false, "what is new is not behind this key");
  kim.say(["and in the topic"], topic);
  await page.evaluate(refresh);
  await page.wait(lit);
  await page.click(key);
  await page.wait(`document.querySelector('${bottom}').textContent.includes('and in the topic') && !molisWorkDiscussion.unread()['${topic}']`);
  await page.click(key);
  await page.wait(`!document.querySelector('${bottom}').checkVisibility()`);
  assert.equal(await page.evaluate(lit), false, "seen");
  kim.say(["once more"], topic);
  await page.evaluate(refresh);
  await page.wait(lit);
  await page.click("[data-assistant-composer] .mw-composer__to [data-tag-remove]");
  await page.wait(`document.querySelector('[data-assistant-island]').dataset.receiver !== 'discussion' && !${lit}`);

  await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, mobile: true, deviceScaleFactor: 2 });
  await page.wait(`!document.querySelector('${tool}').checkVisibility()`);
  assert.deepEqual(await page.evaluate(`(() => {
    Object.assign(document.querySelector('${tool}'), { ariaDescription: 'new' }).dataset.dot = 'news';
    document.querySelector('[data-side-more]').click();
    return [...document.querySelectorAll('.side-tools-menu [role=menuitemcheckbox]')].filter(item => item.dataset.dot).map(item => [item.textContent.trim(), item.ariaDescription]);
  })()`), [[await page.evaluate(`document.querySelector('${tool}').ariaLabel`), "new"]]);
});

test("IM-03 a long absence opens at the first unread message, and earlier history joins without moving it", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const old = kim.say(numbered("old", 70));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side}').lastElementChild.textContent.includes('old 70')`);
  assert.equal((await view(page, side)).first, "old 1", "someone who has never read here starts at the first message, however far back");
  await page.click("[data-discussion-dock-latest]");
  await readsTo(kim, old.at(-1)!, "read to the end");
  await page.click(fold);
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  kim.say(numbered("new", 130));
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);
  assert.match(await page.evaluate<string>(`document.querySelector('${side} > [data-discussion-unread]').textContent`), /130/);
  const opened = await view(page, side);
  assert.equal(opened.first, "old 70", "a little of what came before stays in view");
  assert.deepEqual(await page.evaluate<string[]>(`[...document.querySelectorAll('${side} > [data-message] .mw-disc-msg-body')].map(node => node.textContent).filter(text => text.startsWith('new'))`), numbered("new", 130), "and it reads on to the newest without a gap");

  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (!path.includes('&before=')) return imRequest(path, options);
    globalThis.held = Promise.withResolvers();
    await held.promise;
    return imRequest(path, options);
  }, globalThis.imRequest = globalThis.molisWorkRequest)`);
  const count = await page.evaluate<number>(`document.querySelectorAll('${side} > [data-message]').length`);
  assert.ok(count < 200, "history before the last visit waits until it is asked for");
  await page.wait(`document.querySelector('${side}').scrollTop > 0`);
  await wheel(page, side, -20_000);
  await page.wait(`!!globalThis.held && document.querySelector('${side}').scrollTop === 0`);
  const { first } = await view(page, side);
  const height = () => page.evaluate<number>(`[...document.querySelectorAll('${side} > [data-message]')].find(node => node.querySelector('.mw-disc-msg-body').textContent === '${first}').getBoundingClientRect().top - document.querySelector('${side}').getBoundingClientRect().top`);
  const before = await height();
  await page.evaluate("held.resolve()");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length > ${count}`);
  near(await height(), before, "earlier messages join above the line in view");
});

test("IM-03 IM-12 answers that arrive late or for another project neither bring back unread messages nor show in the project now open", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  // The first answer to a read position is held until a later refresh has been answered.
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path === roomPath + '/read' && options?.body && !globalThis.late) { globalThis.late = Promise.withResolvers(); await late.promise; }
    return answer;
  }, imRequest)`);
  kim.say(["one"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait("!!globalThis.late");
  const thread = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Topic',body:'mine'}}).then(r => r.thread.id)");
  kim.say(["in the topic"], thread);
  const [two] = kim.say(["two"]);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side}').lastElementChild.textContent.includes('two')`);
  await page.evaluate("late.resolve()");
  await page.wait("molisWorkDiscussion.unread()[''] === 0");
  await readsTo(kim, two!, "the message seen while the answer was out is recorded too");
  assert.equal(await page.evaluate("molisWorkDiscussion.unread()['']"), 0);
  assert.ok(await page.evaluate(`molisWorkDiscussion.unread()['${thread}']`), "the older answer does not say the topic has nothing new");

  await page.click(fold);
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  kim.say(numbered("news", 20));
  await page.click(fold);
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);

  // Access withdrawn: what it let the person read leaves the page, their own words stay, and a retry connects again.
  await page.fill(railInput, "still mine");
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.startsWith(roomPath)) throw Object.assign(Error('withdrawn'), { status: 403 });
    return imRequest(path, options);
  }, imRequest);
  molisWorkDiscussion.openInSide()`);
  assert.equal(await page.evaluate(`document.querySelectorAll('${side} > [data-message]').length`), 0);
  assert.equal(await page.evaluate(`document.querySelectorAll('${side} > [data-discussion-unread]').length`), 0);
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock-empty]').hidden"), "a refusal is not an empty conversation");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "still mine");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click("[data-discussion-dock-status] button");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 22 && document.querySelector('${side} > [data-discussion-unread]')`);

  const other = await homes.get(page)!.project("Other");
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.startsWith(roomPath + '/messages?')) { (globalThis.old = Promise.withResolvers()); await old.promise; globalThis.oldReturned = true; }
    return answer;
  }, imRequest);
  void molisWorkDiscussion.openInSide()`);
  await page.wait("!!globalThis.old");
  await page.evaluate(`document.body.dataset.projectId = '${other.project_id}'; void molisWorkDiscussion.openInSide()`);
  assert.equal(await page.evaluate(`document.querySelectorAll('${side} > [data-message]').length`), 0, "the project just left goes off the page at once");
  assert.equal(await page.evaluate(`document.querySelectorAll('${side} > [data-discussion-unread]').length`), 0);
  await page.evaluate("old.resolve()");
  await page.wait("globalThis.oldReturned");
  await page.wait("document.querySelector('[data-discussion-dock-empty]').checkVisibility()");
  assert.equal(await page.evaluate(`document.querySelectorAll('${side} > [data-message]').length`), 0);
});

test("IM-03 earlier history that failed to load can be asked for again, also after a refresh took the message away", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  await page.evaluate(`(async () => { for (let n = 1; n <= 80; n++) await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'mine ' + n}}); })()`);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.includes('&before=') && !globalThis.online) { globalThis.refused = (globalThis.refused ?? 0) + 1; throw Error('offline'); }
    return imRequest(path, options);
  }, imRequest);
  molisWorkDiscussion.openInSide()`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 50 && document.querySelector('${side}').scrollTop > 0`);
  await wheel(page, side, -20_000);
  await page.wait("document.querySelector('[data-discussion-dock-status] button')?.checkVisibility()");
  await wheel(page, side, 300);
  assert.equal(await page.evaluate("refused"), 1, "it does not keep asking by itself");
  await page.evaluate("globalThis.online = true; molisWorkDiscussion.openInSide()");
  await page.wait("!document.querySelector('[data-discussion-dock-status] button')");
  await wheel(page, side, -20_000);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 80`);
});

test("IM-03 the line being read stays put while the page is redrawn around it, and a covered, hidden or looked-up message is not read", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const said = kim.say(numbered("line", 60));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);
  // Read on until the unread line is well above the view, then let refreshes and a growing row above redraw the page.
  await wheel(page, side, 500);
  await wheel(page, side, 500);
  const before = await view(page, side);
  await readsTo(kim, before.lastId, "read as far as the view went");
  for (let n = 0; n < 3; n++) await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.evaluate(`document.querySelector('${side} > [data-message]').style.minHeight = '240px'; new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  const after = await view(page, side);
  assert.equal(after.first, before.first);
  near(after.offset, before.offset, "nothing drawn above moves the line in view");

  // A sheet over the discussion: scrolling under it reads nothing. Taking it away and touching the page does.
  const read = kim.position();
  await page.evaluate(`(() => { const box = document.querySelector('${side}').getBoundingClientRect(), sheet = document.createElement('div');
    sheet.id = 'sheet'; sheet.style.cssText = 'position:fixed;z-index:9999;left:' + box.left + 'px;top:' + box.top + 'px;width:' + box.width + 'px;height:' + box.height + 'px';
    document.body.append(sheet); document.querySelector('${side}').scrollTop += 300; })()`);
  await page.evaluate("new Promise(resolve => setTimeout(resolve, 200))");
  assert.equal(kim.position(), read, "covered messages are not read");
  await page.evaluate("document.querySelector('#sheet').remove(); document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))");
  await readsTo(kim, (await view(page, side)).lastId, "read once they can be seen");

  // A message found by search near the end is a visit. What lies between stays unread.
  const reached = kim.position();
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "line 50");
  await page.wait("document.querySelectorAll('[data-discussion-dock-search-results] button').length === 1");
  await page.click("[data-discussion-dock-search-results] button");
  await page.wait(`document.querySelector('${side} > [data-highlight=true]')?.dataset.message === '${said[49]}'`);
  await page.evaluate("new Promise(resolve => setTimeout(resolve, 200))");
  assert.equal(kim.position(), reached, "a search hit does not skip over unread messages");
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "line 59");
  await page.wait("document.querySelectorAll('[data-discussion-dock-search-results] button').length === 1");
  await page.click("[data-discussion-dock-search-results] button");
  await page.wait(`document.querySelector('${side} > [data-highlight=true]')?.dataset.message === '${said[58]}'`);
  assert.equal((await view(page, side)).last, "line 60");
  await wheel(page, side, -4);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.evaluate("new Promise(resolve => setTimeout(resolve, 200))");
  assert.equal(kim.position(), reached, "nor does looking around the hit with the last message in view");

  // Behind another browser tab nothing is read; coming back starts where the person stopped.
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);
  await page.click("[data-discussion-dock-latest]");
  await readsTo(kim, said.at(-1)!, "at the end");
  // Opening a card in the last message keeps what was opened in view instead of running on to its end.
  // The trip to the end finishes in the next frame; nobody opens anything within it.
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const opened = await page.evaluate<number>(`(() => { const row = document.querySelector('${side}').lastElementChild; row.querySelector('button').focus({ preventScroll: true });
    const top = row.getBoundingClientRect().top; row.style.minHeight = '900px'; return top; })()`);
  await page.evaluate("new Promise(resolve => setTimeout(resolve, 200))");
  near(await page.evaluate<number>(`document.querySelector('${side}').lastElementChild.getBoundingClientRect().top`), opened, "the opened card starts where it was");
  await page.evaluate(`document.activeElement.blur(); document.querySelector('${side}').lastElementChild.style.minHeight = ''`);
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`document.querySelector('${side}').dataset.follow === 'following'`);
  await page.evaluate("Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange'))");
  const away = kim.say(numbered("away", 20));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.evaluate("new Promise(resolve => setTimeout(resolve, 200))");
  assert.equal(kim.position(), kim.sequence(said.at(-1)!), "a hidden page reads nothing");
  await page.evaluate("delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'))");
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.nextElementSibling.dataset.message === '${away[0]}'`);
  const back = await view(page, side);
  await readsTo(kim, back.lastId, "and then only what is in view");
  assert.ok(kim.position() < kim.sequence(away.at(-1)!));
});

test("IM-03 a message sent while reading back goes to the end once it is in, and one that failed leaves the person where they were", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const said = kim.say(numbered("line", 30));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelector('${side} > [data-discussion-unread]')?.checkVisibility()`);
  await wheel(page, side, 300);
  const place = await view(page, side);
  await readsTo(kim, place.lastId, "read so far");
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body && !globalThis.online) throw Error('offline');
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "my answer");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes('my answer') && ${railNotice}.querySelector('button')`);
  const kept = await view(page, side);
  assert.equal(kept.first, place.first);
  assert.ok(kim.position() < kim.sequence(said.at(-1)!), "nothing in between was passed over");

  await page.evaluate("globalThis.online = true");
  await page.click("[data-discussion-dock] [data-discussion-notices] button");
  await page.wait("readMessages().then(rows => rows.at(-1) === 'my answer')");
  assert.equal((await view(page, side)).first, place.first, "checking on it does not move them either");
  await page.fill(railInput, "one more thing");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${side}').lastElementChild.textContent.includes('one more thing') && molisWorkDiscussion.unread()[''] === 0`);
  assert.equal((await view(page, side)).last, "one more thing");
});

// What follows walks through topics, search and objects together: with the messages folded away, closed or redrawn meanwhile.
const press = async (page: Page, key: "Enter" | "Escape" | "Tab", modifiers = 0) => {
  const named = { key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, Tab: 9 }[key], modifiers };
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", ...named, ...(key === "Enter" ? { text: "\r" } : {}) });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", ...named });
};
/** Turns the discussion's own live updates back on, as they are for a person. */
async function live(page: Page) {
  await page.command("Page.enable");
  await page.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
  await page.wait("globalThis.molisWorkDiscussion && window.molisComposerProgram && document.readyState === 'complete'");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("molisWorkDiscussion.memberCount() === 1 && document.querySelector('[data-discussion-dock]').checkVisibility()");
  await page.evaluate(`(async () => {
    globalThis.imRequest = globalThis.molisWorkRequest;
    const {room} = await imRequest('/im/api/projects/' + document.body.dataset.projectId + '/room', {body:{}});
    globalThis.roomPath = '/im/api/rooms/' + room.id;
  })()`);
}

test("IM-04 IM-09 what goes with the next message is in view beside the box while the messages are folded away, and objects are sent in the order they are put in", { timeout: 150_000 }, async t => {
  const page = await discussion(t, "Release scope"), f = homes.get(page)!;
  const project = await page.evaluate<string>("document.body.dataset.projectId");
  const goal = async (title: string) => {
    const response = await f.request("/projects/" + project + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
      method: "POST", body: { title, outcome: "Something to send along", idempotency_key: randomUUID() },
    });
    assert.equal(response.status, 201);
    return (await response.json() as { goal: { goal_id: string } }).goal.goal_id;
  };
  const retest = await goal("Mobile retest"), note = await goal("Launch note");
  await page.viewport(1440, 900);
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'which one first?'}}).then(() => molisWorkDiscussion.openInSide())");
  await returnToBottom(page);
  const chips = "[data-discussion-subjects]", quoted = "document.querySelector('[data-discussion-quote]')";
  await page.wait("document.querySelector('[data-discussion-messages] > [data-message] [data-discussion-act=quote]')");
  await page.evaluate("document.querySelector('[data-discussion-messages] > [data-message] [data-discussion-act=quote]').click()");
  await page.wait(`${quoted}.textContent.includes('which one first?')`);
  await page.click("[data-assistant-panel-close]");
  await page.wait("!document.querySelector('[data-discussion-messages]').checkVisibility() && document.querySelector('[data-assistant-island]').dataset.receiver === 'discussion'");
  assert.ok(await page.evaluate(`${quoted}.checkVisibility()`), "the message it answers is still in view");
  const attach = async (title: string) => {
    await page.click("[data-assistant-composer] [data-composer-add]");
    await page.wait("document.querySelector('[data-composer-control=object]')?.checkVisibility()");
    await page.click("[data-composer-control=object]");
    await page.fill("[data-discussion-object-query]", title);
    await page.wait(`document.querySelector('[data-im-object-choices] button')?.textContent.includes('${title}')`, { timeoutMs: 20_000 });
    await page.click("[data-im-object-choices] button");
    await page.wait(`document.querySelector('${chips}').textContent.includes('${title}')`);
  };
  await attach("Release scope");
  assert.ok(await page.evaluate(`document.querySelector('${chips}').checkVisibility()`), "what was just put in is in view");
  assert.equal(await page.evaluate(`document.querySelectorAll('${chips} [data-move]').length`), 0, "one alone has no order");
  await attach("Mobile retest");
  await attach("Launch note");
  const order = () => page.evaluate<string[]>(`[...document.querySelectorAll('${chips} > *')].map(chip => chip.firstElementChild.textContent)`);
  const focused = () => page.evaluate<string>("document.activeElement.getAttribute('aria-label') ?? ''");
  await page.click(`${chips} > :nth-child(3) [data-move="-1"]`);
  assert.deepEqual(await order(), ["Release scope", "Launch note", "Mobile retest"]);
  assert.equal(await focused(), await page.evaluate("t.text('workbench.discussion.move-object-earlier', {name:'Launch note', at:2, count:3})"), "the button under the keyboard says where its object is now");
  await press(page, "Enter");
  assert.deepEqual(await order(), ["Launch note", "Release scope", "Mobile retest"]);
  assert.equal(await page.evaluate("document.activeElement.dataset.move"), "1", "at the front the way back is under the finger, not Remove");
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis-work:draft-flush'))");
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "in this order" });
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`document.querySelector('${chips}').hidden && ${quoted}.hidden`);
  const db = openTestSqlite(join(f.home, "server", "server.sqlite"));
  t.after(() => db.close());
  const sent = () => db.prepare("SELECT subjects_json, quote_id FROM im_messages WHERE body='in this order'").get() as { subjects_json: string; quote_id: string | null } | undefined;
  for (const until = Date.now() + 5_000; !sent() && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 40));
  const ids = (JSON.parse(sent()!.subjects_json) as { id: string }[]).map(one => one.id);
  assert.deepEqual([ids.length, ids[0], ids[2]], [3, note, retest], "in the order they were put in");
  assert.ok(sent()!.quote_id);
});

test("IM-06 a message refused after the right side was closed opens it again, and one that cannot be told apart from sent is checked, not sent anew", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.answer = {status:422, code:'im.invalid'}; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body) { await gate.promise; throw Object.assign(Error('not taken'), answer); }
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "said before closing");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', {detail:{tab:'discussion',close:true}}))");
  await page.wait("!document.querySelector('[data-discussion-dock]')?.checkVisibility()");
  await page.evaluate("gate.resolve()");
  await page.wait(`document.querySelector('[data-discussion-dock]')?.checkVisibility() && ${railNotice}.textContent.includes('not taken')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "said before closing");

  // An answer that proves nothing is checked under its own receipt; one that says it was not done gives the words back.
  await page.evaluate("answer = {status:403, code:'request.uncoded', recovery:'check_result'}");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.unconfirmed'))`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  // The next one waits, and says so only until this one is settled.
  await page.fill(railInput, "the next one");
  await page.click("[data-discussion-dock-send]");
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.check-first')");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.evaluate("molisWorkDiscussion.openInSide()");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.check-first')"), "reading the messages again settles nothing");
  await page.evaluate(`[...document.querySelectorAll('${rail}${noticeButton}')].find(n => n.textContent === t.text('workbench.discussion.check-send')).click()`);
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === ''");
  assert.deepEqual(await page.evaluate("readMessages()"), ["said before closing"]);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path === roomPath + '/messages' && options?.body) throw Object.assign(Error('busy'), {status:503, code:'im.busy', recovery:'retry'}); return imRequest(path, options); }, imRequest)");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.not-sent')) && document.querySelector('${railInput}').value === 'the next one'`);
});

test("IM-06 IM-07 a topic that waits for the last one is no longer told to once that one is let go", { timeout: 90_000 }, async t => {
  const page = await discussion(t), line = "document.querySelector('[data-discussion-dock-status]').textContent";
  await holdOffers(page);
  const start = async (title: string) => {
    await page.click("[data-discussion-dock-topics-toggle]");
    await page.click(`${rail} [data-discussion-new-topic]`);
    await page.fill(`${rail} ${stepTitle}`, title);
    await page.fill(`${rail} ${stepFirst}`, "how it starts");
    await page.click(`${rail} ${stepSend}`);
  };
  await page.evaluate(loseAnswer("/threads"));
  await start("One");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-unconfirmed'))`);
  await start("Two");
  await page.wait(`${line} === t.text('workbench.discussion.check-first')`);
  await page.evaluate(`[...document.querySelectorAll('${rail}${noticeButton}')].find(n => n.textContent === t.text('workbench.discussion.stop-checking')).click()`);
  await page.wait(`${line} === '' && ${railNotice}.hidden`);
  await page.evaluate("offers.at(-1).undo()");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-unconfirmed')) && ${railNotice}.textContent.includes('One')`);
});

/** What is offered back, kept within reach however slow the machine is. */
const holdOffers = (page: Page) => page.evaluate(`(() => {
  const show = molisToast;
  globalThis.offers = [];
  globalThis.molisToast = (said, options) => { offers.push({ said, undo: options?.undo }); show(said, { ...options, duration: 30_000 }); };
})()`);

test("IM-06 what the person lets go of before it is settled leaves this device, says so, and comes back whole when undone, never in the place of the next one", { timeout: 120_000 }, async t => {
  const page = await discussion(t), words = "tell everyone about Friday", next = "and on Saturday too", undo = ".mw-toast__action";
  await page.viewport(1440, 900);
  await holdOffers(page);
  const act = (label: string) => page.evaluate(`[...document.querySelectorAll('${rail}${noticeButton}')].find(n => n.textContent === t.text('workbench.discussion.${label}')).click()`);
  const stored = (text: string) => page.evaluate<boolean>(`Object.values(localStorage).some(value => value.includes('${text}'))`);
  const told = (label: string) => page.evaluate<boolean>(`offers.at(-1)?.said === t.text('workbench.discussion.${label}')`);
  const waits = (text: string, why = "unconfirmed") => page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.${why}')) && ${railNotice}.textContent.includes('${text}')`);
  const confirmed = () => page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.checked-sent'))`);
  await page.evaluate(loseAnswer());
  await page.fill(railInput, words);
  await page.click("[data-discussion-dock-send]");
  await waits(words);

  await act("stop-checking");
  await page.wait(`${railNotice}.hidden && document.querySelector('${undo}')?.checkVisibility()`);
  assert.ok(await told("stopped-checking"));
  assert.equal(await stored(words), false, "it does not come back by itself after a restart");
  await page.click(undo);
  await waits(words);
  assert.equal(await stored(words), true);
  assert.ok(await page.evaluate(`document.activeElement === document.querySelector('${railInput}')`));

  await act("stop-checking");
  await page.wait(`${railNotice}.hidden`);
  await page.fill(railInput, next);
  await page.click("[data-discussion-dock-send]");
  await waits(next);
  await page.click(undo);
  assert.ok(await told("undo-later"));
  await waits(next);
  // On a phone it is over neither the box on the right nor, at the bottom, what it asks for first.
  await page.viewport(390, 780);
  await page.wait("(form => form.top > 0 && document.querySelector('[data-toast]').getBoundingClientRect().bottom <= form.top)(document.querySelector('[data-discussion-dock-form]').getBoundingClientRect())");
  await page.evaluate("document.querySelector('[data-discussion-return-bottom]').click()");
  await pointOf(page, `[data-discussion-bottom]${noticeButton}`);
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.viewport(1440, 900);
  await page.evaluate("globalThis.answered = true");
  await act("check-send");
  await confirmed();
  await page.click(undo);
  await waits(words);
  // It had arrived all along: asked again under its own receipt, it is not written twice.
  await act("check-send");
  await confirmed();
  const [first, second, ...again] = await page.evaluate<string[]>("sentIds");
  assert.deepEqual(again, [second, first]);
  assert.deepEqual(await page.evaluate("readMessages()"), [words, next]);

  // One that was refused after they began another leaves the same way.
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body) { await gate.promise; throw Object.assign(Error('not taken'), {status:422, code:'im.invalid'}); }
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "not like this");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "begun since");
  await page.evaluate("gate.resolve()");
  await waits("not like this", "not-sent");
  await act("discard");
  await page.wait(`${railNotice}.hidden`);
  assert.ok(await told("discarded"));
  assert.equal(await stored("not like this"), false);
  await page.click(undo);
  await waits("not like this", "not-sent");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "begun since");
});

test("IM-08 at the bottom Escape goes back one step too, what is open over a message closes first, and a quote is followed while the messages are folded away", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  const planned = await page.evaluate<string>("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'the plan'}}).then(r => r.message.id)");
  await page.evaluate("(async () => { for (let at = 1; at <= 40; at++) await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'later ' + at}}); })()");
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await returnToBottom(page);
  const quoted = "[data-discussion-quote-copy]", back = backTo(below), open = `document.querySelector('${bottom}').checkVisibility()`;
  await page.wait(`document.querySelector('${bottom} > [data-message="${planned}"]')`);
  await page.evaluate(`document.querySelector('${bottom} > [data-message="${planned}"] [data-discussion-act=quote]').click()`);
  await page.click(quoted);
  await page.wait(`${back}.checkVisibility() && document.activeElement.matches('${quoted}')`);
  await press(page, "Escape");
  await page.wait(`!${back}.checkVisibility()`);
  assert.ok(await page.evaluate(open), "back where they were, and the discussion stays open");

  // What the page puts over a message, a menu or a dialog, is closed by Escape before anything moves behind it.
  await page.click(quoted);
  await page.wait(`${back}.checkVisibility()`);
  await page.evaluate(`(() => {
    const row = document.querySelector('${bottom} > [data-message="${planned}"]');
    row.insertAdjacentHTML('beforeend', '<dialog data-over><button type="button">x</button></dialog>');
    row.querySelector('[data-over]').showModal();
  })()`);
  await press(page, "Escape");
  await page.wait("!document.querySelector('[data-over]').open");
  assert.ok(await page.evaluate(`${back}.checkVisibility() && ${open}`), "only what was over the message is gone");

  // Folded away, the quote is still there to press: the messages open at the one it names.
  await page.click(back.slice("document.querySelector('".length, -2));
  await page.wait(`!${back}.checkVisibility() && !${highlighted(bottom)}`);
  const seen = `(() => { const box = document.querySelector('${bottom}').getBoundingClientRect(), row = document.querySelector('${bottom} > [data-message="${planned}"]')?.getBoundingClientRect(); return Boolean(row) && row.top >= box.top - 1 && row.bottom <= box.bottom + 1; })()`;
  assert.equal(await page.evaluate(seen), false, "the message it names is out of view");
  await page.click("[data-assistant-panel-close]");
  await page.wait(`!${open}`);
  await page.click(quoted);
  await page.wait(`${open} && ${highlighted(bottom)} === '${planned}' && ${back}.checkVisibility() && ${seen}`);
  await page.click("[data-discussion-quote-clear]");
  assert.ok(await page.evaluate(`document.activeElement.matches('${bottomInput}')`), "the button left with the quote; the box has the keyboard");
});

test("IM-08 Escape on a message that was found goes back one step, and coming back late takes the caret from nobody", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  await page.evaluate("(async () => { for (const body of ['the plan', 'something else']) await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body}}); await molisWorkDiscussion.openInSide(); })()");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 2`);
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "the plan");
  await page.wait("document.querySelector('[data-discussion-dock-search-results] button')?.checkVisibility()");
  await page.click("[data-discussion-dock-search-results] button");
  await page.wait(`${backTo(rail)}.checkVisibility() && document.activeElement === ${backTo(rail)}`);
  await press(page, "Escape");
  await page.wait("document.querySelector('[data-discussion-dock-search-results]').checkVisibility()");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock]').checkVisibility()"), "the discussion stays open");
  await press(page, "Escape");
  await page.wait(`!${backTo(rail)}.checkVisibility()`);

  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.click("[data-discussion-dock-quote-copy]");
  await page.wait(`${backTo(rail)}.checkVisibility()`);
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.asked = false; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.startsWith(roomPath + '/messages?')) { asked = true; await gate.promise; }
    return imRequest(path, options);
  }, imRequest)`);
  await page.evaluate(`${backTo(rail)}.click()`);
  await page.click(railInput);
  await page.command("Input.insertText", { text: "already writing" });
  await page.evaluate("gate.resolve()");
  await page.wait(`!${backTo(rail)}.checkVisibility()`);
  await pause(page, 150);
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${railInput}')`), true);
});

test("IM-02 live updates leave the topic under the mouse and the button under the keyboard where they are", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  await page.evaluate("(async () => { globalThis.ids = []; for (const title of ['Older', 'Newer']) ids.push((await imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title,body:title}})).thread.id); sessionStorage.setItem('ids', JSON.stringify(ids)); })()");
  await live(page);
  await page.evaluate("globalThis.ids = JSON.parse(sessionStorage.getItem('ids'))");
  await page.click("[data-discussion-dock-topics-toggle]");
  const list = "[data-discussion-dock-topics]", titles = `[...document.querySelectorAll('${list} [data-discussion-topic]')].map(n => n.querySelector('.mw-disc-topic-name').textContent)`;
  await page.wait(`${titles}.join() .endsWith('Newer,Older')`);
  const point = await page.evaluate<{ x: number; y: number }>(`(() => { const at = document.querySelector('${list} > :nth-child(2)').getBoundingClientRect(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 }; })()`);
  await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await page.evaluate(`globalThis.under = document.querySelector('${list} > :nth-child(2)')`);
  // The older topic gets a message and would go first.
  await page.evaluate("imRequest(roomPath + '/threads/' + ids[0] + '/messages', {body:{client_id:crypto.randomUUID(),body:'moves it up'}})");
  await page.evaluate("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Newest',body:'n'}})");
  await page.wait(`${titles}.includes('Newest')`);
  assert.ok(await page.evaluate(`document.elementFromPoint(${point.x}, ${point.y}).closest('[data-discussion-topic]') === under`), "the same row is under the mouse");
  await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  await page.wait(`${titles}[1] === 'Newest' && ${titles}[2] === 'Older'`);

  // A finger is there only while it presses: what comes in meanwhile does not put another topic under it.
  const second = await page.evaluate<{ x: number; y: number; title: string }>(`(() => { const row = document.querySelector('${list} > :nth-child(3)'), at = row.getBoundingClientRect(); return { x: at.x + at.width / 2, y: at.y + at.height / 2, title: row.querySelector('.mw-disc-topic-name').textContent }; })()`);
  await page.evaluate(`document.querySelector('${list} > :nth-child(3)').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, pointerType:'touch'}))`);
  await page.evaluate("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'While pressing',body:'w'}})");
  await page.wait("molisWorkDiscussion.topics().some(topic => topic.title === 'While pressing')");
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await page.evaluate(`document.elementFromPoint(${second.x}, ${second.y}).closest('[data-discussion-topic]').querySelector('.mw-disc-topic-name').textContent`), second.title);
  await page.evaluate(`document.querySelector('${list} > :nth-child(3)').dispatchEvent(new PointerEvent('pointerup', {bubbles:true, pointerType:'touch'}))`);
  await page.wait(`${titles}.includes('While pressing')`);

  // A message whose answer was lost: the updates that follow do not take the focus off its check.
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { const value = await imRequest(path, options); if (path === roomPath + '/messages' && options?.body) throw Object.assign(TypeError('answer lost'), {status:0}); return value; }, imRequest)");
  await page.fill(railInput, "did it arrive?");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${rail}${noticeButton}')?.checkVisibility()`);
  await page.evaluate(`document.querySelector('${rail}${noticeButton}').focus(), globalThis.check = document.activeElement`);
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'someone goes on'}})");
  await page.wait(`document.querySelector('${side}').textContent.includes('someone goes on')`);
  assert.ok(await page.evaluate("document.activeElement === check && check.isConnected"));
  // Copying changes what the button says; drawn again, the line keeps the keyboard on Copy, not on its first step.
  await page.evaluate(`globalThis.molisCopy = button => { button.textContent = 'copied'; }, [...document.querySelectorAll('${rail}${noticeButton}')].find(n => n.textContent === t.text('common.control.copy')).focus()`);
  await press(page, "Enter");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'and on'}})");
  await page.wait(`document.querySelector('${side}').textContent.includes('and on') && document.activeElement.textContent === t.text('common.control.copy')`);
});

test("IM-04 IM-09 the right side's box follows the rules of the bottom's: Option-Enter does not send, and a file is refused in words", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.fill(railInput, "not yet");
  await page.click(railInput);
  await press(page, "Enter", 1);
  assert.deepEqual(await page.evaluate(`(() => {
    const files = () => { const data = new DataTransfer(); data.items.add(new File(['words'], 'dropped.txt', {type:'text/plain'})); return data; };
    const box = document.querySelector('${railInput}');
    return [new DragEvent('dragover', {bubbles:true,cancelable:true,dataTransfer:files()}), new DragEvent('drop', {bubbles:true,cancelable:true,dataTransfer:files()}), new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:files()})].map(event => box.dispatchEvent(event));
  })()`), [false, false, false]);
  await page.wait("document.body.textContent.includes(t.text('workbench.discussion.no-files'))");
  assert.deepEqual(await page.evaluate("readMessages()"), []);
  assert.match(await page.evaluate<string>(`document.querySelector('${railInput}').value`), /^not yet/u);
});

test("the first words of a new space wait while the input's own draft cannot be read, and are put in once it can", { timeout: 90_000 }, async t => {
  const page = await discussion(t), box = `document.querySelector('${bottomInput}')`;
  await page.command("Page.enable");
  const open = async () => {
    await page.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
    await page.wait("globalThis.molisWorkDiscussion && window.molisComposerProgram && document.readyState === 'complete'");
  };
  const draftKey = "'molis.assistant.new-drafts:' + document.body.dataset.projectId", kept = "sessionStorage.getItem('molis-work:first-task')";
  await page.evaluate(`localStorage.setItem(${draftKey}, '{damaged'), sessionStorage.setItem('molis-work:first-task', JSON.stringify({project_id: document.body.dataset.projectId, text: 'plan the launch'}))`);
  await open();
  await page.wait("document.body.textContent.includes(t.text('workbench.assistant-send.draft-unread'))");
  assert.deepEqual(await page.evaluate(`[${box}.value, Boolean(${kept})]`), ["", true]);
  await page.evaluate(`localStorage.removeItem(${draftKey})`);
  await open();
  await page.wait(`${box}.value === 'plan the launch' && ${kept} === null`);
});

test("IM-09 objects alone are said to be that while their message waits, with nothing to copy, and Enter in the picker goes on to what was found", { timeout: 120_000 }, async t => {
  const page = await discussion(t, "Release scope");
  const choices = "[data-im-object-choices]", dialog = "document.querySelector('[data-discussion-object-dialog]')";
  await page.click("[data-im-add-object]");
  await page.fill("[data-discussion-object-query]", "Release scope");
  await page.wait(`document.querySelector('${choices} button')?.textContent.includes('Release scope')`, { timeoutMs: 20_000 });
  const first = `document.activeElement === document.querySelector('${choices} button')`;
  await page.click("[data-discussion-object-query]");
  await press(page, "Enter");
  assert.deepEqual(await page.evaluate(`[${dialog}.open, ${first}]`), [true, true]);
  // Typed on and pressed at once, before the answer: it goes on to what that finds, not to what is about to leave.
  await page.fill("[data-discussion-object-query]", "Release");
  await page.click("[data-discussion-object-query]");
  await page.evaluate(`globalThis.old = document.querySelector('${choices} button')`);
  await page.command("Input.insertText", { text: " scope" });
  await press(page, "Enter");
  await page.wait(`${first} && document.activeElement !== old`, { timeoutMs: 20_000 });
  await press(page, "Enter");
  await page.wait(`!${dialog}.open && !document.querySelector('[data-im-draft-objects]').hidden`);
  await page.wait(`!document.querySelector('${choices}').firstElementChild`);
  await page.evaluate(loseAnswer());
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.unconfirmed')) && ${railNotice}.textContent.includes(t.text('workbench.discussion.objects-only'))`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${rail}${noticeButton}')].map(n => n.textContent)`),
    await page.evaluate("[t.text('workbench.discussion.check-send'), t.text('workbench.discussion.stop-checking')]"));
});

test("IM-06 IM-07 a topic refused after its form was left comes back to that form with the reason, and until then the next one is told what holds it up", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'the source'}}).then(() => molisWorkDiscussion.openInSide())");
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.asked = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/threads' && options?.body) { asked.push(options.body.client_id); await gate.promise; if (!globalThis.accepts) throw Object.assign(Error('name is taken'), {status:422, code:'im.invalid', callId:'call-12345678'}); }
    return imRequest(path, options);
  }, imRequest)`);
  const step = `document.querySelector('${rail} [data-discussion-step]')`;
  const openForm = async () => {
    await page.click("[data-discussion-dock-topics-toggle]");
    await page.click(`${rail} [data-discussion-new-topic]`);
    await page.wait(`document.activeElement.matches('${stepTitle}')`);
  };
  await openForm();
  await page.fill(`${rail} ${stepTitle}`, "Launch plan");
  await page.fill(`${rail} ${stepFirst}`, "where we start");
  assert.ok(await page.evaluate(`[...${step}.querySelectorAll('input, textarea')].every(field => field.hasAttribute('data-draft-kept'))`), "a reload would not lose them, so nothing asks before one");
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`${step}.querySelector('form').getAttribute('aria-busy') === 'true'`);
  await press(page, "Escape");
  await page.wait(`!${step}.firstElementChild`);
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-not-created')) && ${railNotice}.textContent.includes('name is taken') && ${railNotice}.textContent.includes('Launch plan')`);
  assert.equal(await page.evaluate(`${railNotice}.querySelector('[data-molis-call-id]').dataset.molisCallId`), "call-12345678", "the number to report it by comes with the reason");

  // A topic from a message is another one: it waits, and is told that the last was not made, not that nobody knows.
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=topic]').click()`);
  await page.fill(`${rail} ${stepTitle}`, "From the source");
  await page.click(`${rail} ${stepSend}`);
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.refused-first')");

  await openForm();
  assert.deepEqual(await page.evaluate(`[${step}.querySelector('${stepTitle}').value, ${step}.querySelector('${stepFirst}').value]`), ["Launch plan", "where we start"]);
  assert.ok(await page.evaluate(`${step}.textContent.includes('name is taken') && ${railNotice}.hidden`), "said in the form, and no longer beside the box");
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-dock-status]').textContent"), "", "nothing holds the next one up any more");
  await page.evaluate("globalThis.accepts = true");
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`document.querySelector('${side} .mw-disc-msg-body')?.textContent === 'where we start'`);
  assert.equal(await page.evaluate("new Set(asked).size"), 1, "the same words go under the same receipt");
  assert.deepEqual(await page.evaluate(topicTitles), ["Launch plan"]);
});

test("IM-03 IM-08 from a topic to its source on the newest page, every unread message of the main discussion is counted", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const mine = await page.evaluate<string>("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'read long ago'}}).then(r => r.message.id)");
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${mine}'}})`);
  const ids = kim.say(numbered("news", 120));
  const topic = await page.evaluate<string>(`imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'About the news',source_message_id:'${ids.at(-3)}'}}).then(r => r.thread.id)`);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.querySelector('[data-discussion-dock-source]').checkVisibility()`);
  await page.click("[data-discussion-dock-jump-source]");
  await page.wait(`${highlighted(side)} === '${ids.at(-3)}'`);
  const latest = "document.querySelector('[data-discussion-dock-latest]')";
  await page.wait(`${latest}.textContent === t.text('workbench.discussion.unread-count', {count:120})`);
  assert.equal(await page.evaluate("molisWorkDiscussion.unread()['']"), 120);
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`(() => { const box = document.querySelector('${side}').getBoundingClientRect(), row = document.querySelector('${side} > [data-message="${ids[0]}"]').getBoundingClientRect(); return row.top >= box.top && row.bottom <= box.bottom; })()`);
});

test("IM-12 access that ends takes what it showed with it, the picker included, and once it is back a reply can be shared again", { timeout: 120_000 }, async t => {
  const page = await discussion(t, "Release scope");
  const [topic, reply] = await page.evaluate<string[]>(`(async () => {
    const post = (route, body) => imRequest(roomPath + route, {body:{client_id:crypto.randomUUID(),...body}});
    const {thread} = await post('/threads', {title:'Mobile',body:'topic opener'});
    return [thread.id, (await post('/threads/' + thread.id + '/messages', {body:'waits for a retest'})).message.id];
  })()`);
  await live(page);
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`[data-discussion-dock-topics] [data-discussion-topic="${topic}"]`);
  await page.wait(`document.querySelector('${side} > [data-message="${reply}"]')`);
  await page.evaluate(`document.querySelector('${side} > [data-message="${reply}"] [data-discussion-act=quote]').click()`);
  await page.click("[data-im-add-object]");
  await page.fill("[data-discussion-object-query]", "Release scope");
  await page.wait("document.querySelector('[data-im-object-choices] button')?.textContent.includes('Release scope')", { timeoutMs: 20_000 });
  await page.click("[data-im-object-choices] button");
  await page.click("[data-im-add-object]");
  await page.fill("[data-discussion-object-query]", "Release scope");
  await page.wait("document.querySelector('[data-im-object-choices] button')?.textContent.includes('Release scope')", { timeoutMs: 20_000 });
  const say = (body: string) => page.evaluate(`imRequest(roomPath + '/threads/${topic}/messages', {body:{client_id:crypto.randomUUID(),body:'${body}'}})`);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath) throw Object.assign(Error('no longer a member'), {status:403});
    return imRequest(path, options);
  }, imRequest)`);
  await say("while away");
  await page.wait(`!document.querySelector('[data-discussion-object-dialog]').open && !document.querySelector('${side} > [data-message]')`);
  await page.wait("!document.querySelector('[data-im-object-choices]').firstElementChild");
  await page.wait("document.querySelector('[data-discussion-dock-quote-copy]').textContent === t.text('workbench.discussion.message-unavailable')");
  assert.ok(await page.evaluate("document.querySelector('[data-im-draft-objects]').textContent.includes(t.text('workbench.discussion.object-unavailable'))"));

  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await say("back again");
  await page.wait(`document.querySelector('${side}').textContent.includes('back again') && document.querySelector('[data-discussion-dock-quote-copy]').textContent.includes('waits for a retest')`);
  await page.wait("document.querySelector('[data-im-draft-objects]').textContent.includes('Release scope')", { timeoutMs: 20_000 });
  await page.evaluate(`document.querySelector('${side} > [data-message="${reply}"] [data-discussion-act=share]').click()`);
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`!molisWorkDiscussion.target().threadId && document.querySelector('${side}').lastElementChild?.textContent.includes('waits for a retest')`);
});

test("IM-12 one person is one member: with the session gone, a project never opened before knows them, and a connection that fails offers a retry instead of the name form", { timeout: 90_000 }, async t => {
  const page = await discussion(t), f = homes.get(page)!;
  const before = await page.evaluate<string>("location.href");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'said before'}})");
  const { project_id } = await f.project("Opened later", []);
  // Another browser, the desktop app, or a session that ran out: nothing of it is left here.
  await page.command("Network.clearBrowserCookies");
  await page.command("Page.enable");
  const { identifier } = await page.command<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch;
    window.down = true;
    window.fetch = async (...args) => window.down && String(args[0].url ?? args[0]).endsWith("/api/im/connect") ? new Response("<html>", { status: 502 }) : send(...args);
  }` });
  const open = async (url: string) => {
    await page.command("Page.navigate", { url });
    await page.wait(`location.pathname === ${JSON.stringify(new URL(url).pathname)} && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
    await page.evaluate("void molisWorkDiscussion.dockRight()");
  };
  const asked = "document.querySelector('[data-discussion-dock-name-gate]').checkVisibility()";
  await open(f.origin + "/projects/" + project_id + "/");
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent.includes(t.text('workbench.discussion.read-failed'))");
  assert.equal(await page.evaluate(asked), false);
  await page.evaluate("window.down = false");
  await page.click("[data-discussion-dock-status] button");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  assert.equal(await page.evaluate(asked), false);

  await page.command("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await open(before);
  await page.wait(`document.querySelector('${side}').textContent.includes('said before')`);
});

test("IM-08 words looked for before the room is open are looked for once it is, also when it had to be tried again, and a read that failed does not say that something was not sent", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'the needle'}})");
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch;
    window.room = Promise.withResolvers();
    window.fetch = async (...args) => {
      const { pathname } = new URL(args[0].url ?? args[0], location.href);
      if (pathname.endsWith("/room")) { await room.promise; if (window.down) return new Response("<html>", { status: 502 }); }
      if (window.broken && pathname.endsWith("/messages")) return new Response("<html>", { status: 502 });
      return send(...args);
    };
  }` });
  await page.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
  await page.wait("window.room && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.evaluate("void molisWorkDiscussion.dockRight()");
  await page.wait("document.querySelector('[data-discussion-dock-topics-toggle]')?.checkVisibility()");
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "needle");
  await pause(page, 300);
  const results = "document.querySelector('[data-discussion-dock-search-results]')";
  await page.evaluate("room.resolve()");
  await page.wait(`${results}.querySelector('[data-discussion-result]')?.textContent.includes('the needle')`);

  // The same, but the room does not open at first: that is said, and trying again finds them.
  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && window.room && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.evaluate("window.down = true, room.resolve(), void molisWorkDiscussion.dockRight()");
  await page.wait("document.querySelector('[data-discussion-dock-topics-toggle]')?.checkVisibility()");
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "needle");
  await page.wait(`${results}.textContent.includes(t.text('workbench.discussion.search-failed')) && document.querySelector('[data-discussion-dock-status]').textContent.includes(t.text('workbench.discussion.read-failed'))`);
  await page.evaluate("window.down = false");
  await page.click("[data-discussion-dock-search-results] button");
  await page.wait(`${results}.querySelector('[data-discussion-result]')?.textContent.includes('the needle')`);

  await page.evaluate("window.broken = true, void molisWorkDiscussion.openInSide()");
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent.includes(t.text('workbench.discussion.read-failed'))");
});

const noteText = "[data-discussion-note-text]", noteSave = "[data-discussion-note-save]", noteForm = "[data-discussion-note] form";
const said = (stream: string, id: string) => `document.querySelector('${stream} > [data-message="${id}"]')`;
const tick = (place: string, id: string) => `document.querySelector('${place} [data-discussion-tick="${id}"] input')`;
const conclusions = "imRequest(roomPath + '/conclusions').then(r => r.items)";
/** A topic with a question it came from and two answers in it, one of them this person's. */
async function decided(page: Page, kim: Awaited<ReturnType<typeof colleague>>) {
  const [asked] = kim.say(["Do we ship mobile too?"]);
  const topic = await page.evaluate<string>(`imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Mobile',source_message_id:'${asked}'}}).then(r => r.thread.id)`);
  const [tested, agreed] = kim.say(["Two of three runs lost the draft.", "Desktop first, then."], topic);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${said(side, agreed!)}?.checkVisibility()`);
  return { asked: asked!, topic, tested: tested!, agreed: agreed! };
}
const act = (page: Page, id: string, name: string, stream = side) => page.evaluate(`${said(stream, id)}.querySelector('[data-discussion-act=${name}]').click()`);

test("IM-11 a conclusion is written under the messages it rests on, waits when it is put away or the window closes, and leads back to what was said", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const { asked, topic, tested, agreed } = await decided(page, kim);
  assert.equal(await page.evaluate("[...document.scripts].some(script => script.src.includes('molis-work-note'))"), false, "nothing is fetched before the first one");
  await page.fill(railInput, "half a message");
  await act(page, tested, "note");
  await page.wait(`document.activeElement === document.querySelector('${rail} ${noteText}')`);
  // The messages stay where they are read, ticked in place; the box makes room and keeps its words.
  assert.deepEqual(await page.evaluate(`[${said(side, tested)}.checkVisibility(), ${tick(rail, tested)}.checked, ${tick(rail, agreed)}.checked, document.querySelector('${railInput}').checkVisibility(), document.querySelector('${noteSave}').disabled]`),
    [true, true, false, false, true]);
  await page.evaluate(`${tick(rail, agreed)}.click(); ${tick(rail, asked)}.click(); ${tick(rail, tested)}.click()`);
  assert.equal(await page.evaluate(`document.querySelectorAll('${rail} .mw-disc-note-source').length`), 2);
  const words = "  Desktop ships Friday.\n\n  Mobile waits.";
  await page.fill(`${rail} ${noteText}`, words);

  // The question is in the main discussion: looking at it leads away and back, and what was written is still there.
  await page.evaluate(`document.querySelector('${rail} [data-discussion-act="note-source-${asked}"]').click()`);
  await page.wait(`!molisWorkDiscussion.target().threadId && ${highlighted(side)} === '${asked}'`);
  assert.equal(await page.evaluate(`document.querySelector('${noteForm}') === null && document.querySelector('${railInput}').checkVisibility()`), true);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.querySelector('${rail} ${noteText}')?.value === ${JSON.stringify(words)}`);
  assert.deepEqual(await page.evaluate(`[${tick(rail, agreed)}.checked, ${tick(rail, asked)}.checked, ${tick(rail, tested)}.checked]`), [true, true, false]);

  // Escape puts it away first, with a line that leads back to it.
  await page.click(`${rail} ${noteText}`);
  await press(page, "Escape");
  await page.wait(`!document.querySelector('${noteForm}') && document.activeElement === document.querySelector('${railInput}')`);
  assert.equal(await page.evaluate(`document.querySelector('[data-discussion-dock]').checkVisibility() && document.querySelector('${railInput}').value`), "half a message");
  assert.match(await page.evaluate<string>(`${railNotice}.textContent`), /Mobile waits/);
  await reload(page);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${railNotice}.querySelector('button')?.checkVisibility()`);
  assert.deepEqual(await page.evaluate(conclusions), []);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${rail} ${noteText}')?.value === ${JSON.stringify(words)} && document.querySelectorAll('${rail} .mw-disc-note-source button:first-child:not(:disabled)').length === 2`);
  assert.match(await page.evaluate<string>(`document.querySelector('${rail} .mw-disc-note-sources').textContent`), /Desktop first, then\.[^]*ship mobile too/, "read again, in the order they were chosen");
  await page.evaluate(`document.querySelector('${rail} [data-discussion-note] .mw-disc-note-foot input').click()`);
  await page.click(`${rail} ${noteSave}`);
  await page.wait(`document.querySelector('${side} > [data-highlight=true] .mw-disc-conclusion-kind')?.checkVisibility() && !document.querySelector('${noteForm}')`);
  const [saved] = await page.evaluate<{ id: string; body: string; thread_id: string; conclusion: { open: boolean; version: number; sources: { id: string }[] } }[]>(conclusions);
  assert.deepEqual([saved!.body, saved!.thread_id, saved!.conclusion.open, saved!.conclusion.sources.map(source => source.id)], [words.trim(), topic, true, [agreed, asked]]);
  assert.equal(await page.evaluate(`${said(side, saved!.id)}.querySelector('.mw-disc-conclusion-kind').textContent === t.text('workbench.discussion.question-version', {version:1})`), true);
  // Before it goes to the main discussion the person sees what it will say there: that it is still open.
  await act(page, saved!.id, "share");
  await page.wait(`document.querySelector('${rail} .mw-disc-step-preview .mw-disc-conclusion-kind')?.textContent === t.text('workbench.discussion.question-version', {version:1})`);
  await page.evaluate(`document.querySelector('${rail} [data-discussion-step] button').click()`);
  await page.wait(`!document.querySelector('${rail} .mw-disc-step-preview') && ${said(side, saved!.id)}.checkVisibility()`);
  assert.equal(await page.evaluate(`${railNotice}.hidden && document.querySelector('${railInput}').value`), "half a message");
  // What it rests on leads to the very message, and back to the conclusion.
  await act(page, saved!.id, "source-" + asked);
  await page.wait(`!molisWorkDiscussion.target().threadId && ${highlighted(side)} === '${asked}'`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.activeElement?.dataset.discussionAct === 'source-${asked}'`);
  // Opened and left as it was, it leaves nothing behind. A conclusion is no source of another.
  await act(page, tested, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  assert.equal(await page.evaluate(`${tick(rail, saved!.id)}`), null);
  await press(page, "Escape");
  await page.wait(`!document.querySelector('${noteForm}') && ${railNotice}.hidden`);
});

test("IM-05 a conclusion whose answer was lost is checked under its own receipt after a restart, and stays one", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { topic, tested, agreed } = await decided(page, kim);
  await act(page, agreed, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  await page.fill(`${rail} ${noteText}`, "Desktop ships Friday.");
  // Enter on a tick box is no way to save: a conclusion cannot be deleted.
  await page.evaluate(loseAnswer("/conclusions"));
  await page.evaluate(`document.querySelector('${rail} ${noteForm} .mw-check-row input').focus()`);
  await press(page, "Enter");
  assert.deepEqual(await page.evaluate(`[sentIds, document.querySelector('${noteForm}').getAttribute('aria-busy')]`), [[], "false"]);
  await page.click(`${rail} ${noteSave}`);
  await page.wait(`!document.querySelector('${noteForm}') && ${railNotice}.textContent.includes(t.text('workbench.discussion.conclusion-unconfirmed')) && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
  const [first] = await page.evaluate<string[]>("sentIds");
  // Another one can be written, and waits for the first to be settled.
  await act(page, tested, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  await page.fill(`${rail} ${noteText}`, "Mobile waits.");
  await page.click(`${rail} ${noteSave}`);
  await page.wait("(status => status.checkVisibility() && status.textContent === t.text('workbench.discussion.check-first'))(document.querySelector('[data-discussion-dock-status]'))");
  assert.equal((await page.evaluate<unknown[]>("sentIds")).length, 1);
  await reload(page);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${railNotice}.querySelectorAll('.mw-disc-notice').length === 2`);
  await page.evaluate(loseAnswer("/conclusions") + "; globalThis.answered = true");
  await page.click(rail + noticeButton);
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.conclusion-saved'))`);
  assert.deepEqual(await page.evaluate("sentIds"), [first]);
  assert.deepEqual((await page.evaluate<{ body: string }[]>(conclusions)).map(({ body }) => body), ["Desktop ships Friday."]);
  assert.match(await page.evaluate<string>(`${railNotice}.textContent`), /Mobile waits/, "the other one still waits to be written");
});

test("IM-11 a revision is kept beside one saved meanwhile elsewhere, older versions and shares point to the newest, and only its author revises it", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const { topic, tested } = await decided(page, kim);
  const record = (body: string, more = "") => page.evaluate<string>(`imRequest(roomPath + '/threads/${topic}/conclusions', {body:{client_id:crypto.randomUUID(),body:'${body}',open:false,source_ids:['${tested}']${more}}}).then(r => r.message.id)`);
  const first = await record("Desktop ships Friday.");
  const shared = await page.evaluate<string>(`imRequest(roomPath + '/threads/${topic}/share', {body:{client_id:crypto.randomUUID(),message_id:'${first}'}}).then(r => r.message.id)`);
  await live(page);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${said(side, first)}?.querySelector('[data-discussion-act=revise]')`);
  await act(page, first, "revise");
  await page.wait(`document.querySelector('${rail} ${noteText}')?.value === 'Desktop ships Friday.' && ${tick(rail, tested)}.checked`);
  await page.fill(`${rail} ${noteText}`, "Desktop Friday, mobile Tuesday.");
  const second = await record("Mobile waits for Wednesday.", `,revises_id:'${first}'`);
  await page.wait(`${said(side, second)} && ${said(side, first)}.querySelector('[data-discussion-act=later]')`);
  assert.equal(await page.evaluate(`document.querySelector('${rail} ${noteText}').value`), "Desktop Friday, mobile Tuesday.", "what arrived meanwhile takes nothing from what is being written");
  await page.click(`${rail} ${noteSave}`);
  await page.wait(`!document.querySelector('${noteForm}') && document.querySelectorAll('${side} [data-discussion-act=later]').length === 2`);
  await page.wait("[...document.querySelectorAll('.mw-toast')].some(toast => toast.textContent.includes(t.text('workbench.discussion.conclusion-both-kept', {version:2})))");
  const [newest] = await page.evaluate<{ id: string; conclusion: { version: number; revises: { version: number } } }[]>(conclusions);
  assert.deepEqual([newest!.conclusion.version, newest!.conclusion.revises.version], [3, 1]);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${side} [data-discussion-act=revise]')].map(node => node.closest('[data-message]').dataset.message)`), [newest!.id], "only the newest version is revised");
  await act(page, first, "later");
  await page.wait(`${highlighted(side)} === '${newest!.id}'`);
  // In the main discussion the version that was shared keeps its words, and leads to the newest.
  await page.evaluate(`molisWorkDiscussion.openInBottom('').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${said(side, shared)}?.querySelector('[data-discussion-act=later]')`);
  assert.match(await page.evaluate<string>(`${said(side, shared)}.textContent`), /Desktop ships Friday\./);
  await act(page, shared, "later");
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${highlighted(side)} === '${newest!.id}'`);
});

test("IM-06 IM-12 a refused conclusion says why where it was written, and access that ends or another project takes other people's words away but not this person's", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { topic, agreed } = await decided(page, kim), f = homes.get(page)!;
  await act(page, agreed, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  await page.fill(`${rail} ${noteText}`, "Desktop ships Friday.");
  const refuse = (status: number) => page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.startsWith('/im/api/rooms/') && (${status} === 403 || path.endsWith('/conclusions'))) throw Object.assign(Error('refused'), {status:${status},text_key:'common.error.forbidden'});
    return imRequest(path, options);
  }, imRequest)`);
  await refuse(400);
  await page.click(`${rail} ${noteSave}`);
  await page.wait(`document.querySelector('${rail} .mw-disc-note .mw-disc-step-status.is-error')?.textContent.trim()`);
  assert.deepEqual(await page.evaluate(`[document.querySelector('${rail} ${noteText}').value, ${tick(rail, agreed)}.checked]`), ["Desktop ships Friday.", true]);
  await refuse(403);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`!document.querySelector('${noteForm}') && !document.querySelector('${side} > [data-message]')`);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-discussion-dock]').textContent"), /Desktop first/);
  await page.evaluate("globalThis.molisWorkRequest = imRequest; molisWorkDiscussion.openInSide()");
  await page.wait(`${railNotice}.textContent.includes('Desktop ships Friday.')`);
  const { project_id } = await f.project("Another", []);
  const here = await page.evaluate<string>("location.href");
  await page.command("Page.navigate", { url: f.origin + "/projects/" + project_id + "/" });
  await page.wait(`document.body?.dataset.projectId === '${project_id}' && globalThis.molisWorkDiscussion`);
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-discussion-dock]').textContent"), /Desktop/);
  await page.command("Page.navigate", { url: here });
  await page.wait(`document.body?.dataset.projectId !== '${project_id}' && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  await connect(page);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${railNotice}.textContent.includes('Desktop ships Friday.')`);
  assert.deepEqual(await page.evaluate(conclusions), []);
});

test("IM-02 IM-11 at the bottom a conclusion takes the place of the box, folding the messages gives the box back, and what is let go can be taken back", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { topic, agreed, tested } = await decided(page, kim);
  await page.viewport(390, 844);
  await returnToBottom(page);
  await page.wait(`${said(bottom, agreed)}?.checkVisibility()`);
  await act(page, agreed, "note", bottom);
  await page.wait(`document.activeElement === document.querySelector('${below} ${noteText}')`);
  assert.deepEqual(await page.evaluate(`[document.querySelector('${bottomInput}').checkVisibility(), ${said(bottom, agreed)}.checkVisibility(), ${tick(below, agreed)}.getBoundingClientRect().right <= innerWidth, document.documentElement.scrollWidth <= innerWidth]`), [false, true, true, true]);
  await page.fill(`${below} ${noteText}`, "Desktop ships Friday.");
  await page.evaluate("document.querySelector('[data-assistant-panel-close]').click()");
  await page.wait(`document.querySelector('${bottomInput}').checkVisibility() && !document.querySelector('${noteText}').checkVisibility()`);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}')`);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', {detail:{threadId:molisWorkDiscussion.target().threadId}}))");
  await page.wait(`document.querySelector('${below} ${noteText}')?.checkVisibility()`);
  await page.evaluate(`document.querySelector('${below} ${noteForm} .mw-disc-step-acts button').click()`);
  await page.wait(`!document.querySelector('${noteForm}') && document.querySelector('.mw-toast button')?.checkVisibility()`);
  // Another one begun before the first is taken back: both stay.
  await act(page, tested, "note", bottom);
  await page.wait(`document.querySelector('${below} ${noteText}')`);
  await page.fill(`${below} ${noteText}`, "Mobile waits.");
  await page.evaluate("[...document.querySelectorAll('.mw-toast button')].find(button => button.checkVisibility()).click()");
  await page.wait(`${bottomNotice}.textContent.includes('Desktop ships Friday.')`);
  assert.equal(await page.evaluate(`document.querySelector('${below} ${noteText}').value`), "Mobile waits.");
  // Turned to the assistant halfway, the bottom is the assistant's: its box is there to press, and what was being written waits.
  await page.evaluate("document.querySelector('[data-assistant-new]').click()");
  await page.wait("document.querySelector('[data-assistant-island]').dataset.receiver !== 'discussion' && document.querySelector('[data-assistant-panel]').checkVisibility()");
  await page.wait(`(box => { const at = box.getBoundingClientRect(); return box.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)); })(document.querySelector('${bottomInput}'))`);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', {detail:{threadId:'${topic}'}})))`);
  await page.wait(`document.querySelector('${below} ${noteText}')?.checkVisibility() && document.querySelector('${below} ${noteText}').value === 'Mobile waits.'`);
});

test("IM-06 a conclusion this device cannot keep says so while it is written, when it is put away and when it is gone on with", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { agreed } = await decided(page, kim);
  await page.evaluate(`globalThis.setItem = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) {
    if (String(key).startsWith('molis.discussion.draft')) throw new DOMException('full', 'QuotaExceededError');
    return setItem.call(this, key, value);
  }`);
  const warned = "t.text('workbench.discussion.draft-only-here')", inForm = `document.querySelector('${rail} .mw-disc-note .is-error')?.textContent === ${warned} && !document.querySelector('${rail} ${noteText}').hasAttribute('data-draft-kept')`;
  await write(page, agreed, "Desktop ships Friday.");
  await page.wait(inForm);
  await page.click(`${rail} ${noteForm} .mw-disc-step-head button`);
  await page.wait(`${railNotice}.textContent.includes(${warned}) && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${rail} ${noteText}')?.value === 'Desktop ships Friday.' && ${inForm}`);
  await page.click(`${rail} ${noteForm} .mw-disc-step-head button`);
  await page.wait(`${railNotice}.textContent.includes(${warned})`);
  await page.evaluate(`Storage.prototype.setItem = setItem; [...${railNotice}.querySelectorAll('button')].find(button => button.textContent === t.text('common.control.retry')).click()`);
  await page.wait(`!${railNotice}.textContent.includes(${warned}) && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${rail} ${noteText}')?.hasAttribute('data-draft-kept') && !document.querySelector('${rail} .mw-disc-note .is-error')`);
});

/** Holds the answer to a conclusion back until the page says so, after the service has taken it. */
const holdAnswer = `globalThis.gate = Promise.withResolvers(); globalThis.saves = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  if (!path.endsWith('/conclusions') || !options?.body) return imRequest(path, options);
  saves.push(options.body.client_id);
  if (globalThis.refusing) { await gate.promise; throw Object.assign(Error('refused'), {status:400,text_key:'common.error.invalid'}); }
  const answer = await imRequest(path, options);
  await gate.promise;
  return answer;
}, imRequest)`;
const write = async (page: Page, id: string, words: string) => {
  await act(page, id, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  await page.fill(`${rail} ${noteText}`, words);
};

/** Once what ends so is written, the messages can no longer be read. */
const unreadableAfter = (ending: string) => `globalThis.written = false; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  if (written && path.includes('/messages?')) throw Error('offline');
  const answer = await imRequest(path, options);
  if (path.endsWith('${ending}') && options?.body) globalThis.written = true;
  return answer;
}, imRequest)`;

test("IM-05 IM-07 IM-11 what was saved, shared or started is said to be when it cannot be shown, until it can", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), retry = "[data-discussion-dock-status] button";
  await page.viewport(1440, 900);
  const { agreed } = await decided(page, kim);
  const told = (label: string) => page.wait(`document.querySelector('${retry}')?.checkVisibility() && ${railNotice}.textContent.includes(t.text('workbench.discussion.${label}'))`);
  const shown = async (what: string) => {
    await page.evaluate("globalThis.molisWorkRequest = imRequest");
    await page.click(retry);
    await page.wait(`${what} && ${railNotice}.hidden && !document.querySelector('${retry}')`);
  };
  await page.evaluate(unreadableAfter("/conclusions"));
  await write(page, agreed, "Desktop ships Friday.");
  await page.click(`${rail} ${noteSave}`);
  await told("conclusion-saved");
  assert.equal(await page.evaluate(`document.querySelector('${noteForm}')`), null);
  await shown(`document.querySelector('${side} > [data-highlight=true]')?.textContent.includes('Desktop ships Friday.')`);

  await page.evaluate(unreadableAfter("/share"));
  await act(page, agreed, "share");
  await page.wait(`document.querySelector('${rail} [data-discussion-step]')?.textContent.includes('Desktop first, then.')`);
  await page.click(`${rail} ${stepSend}`);
  await told("shared");
  assert.equal(await page.evaluate("molisWorkDiscussion.target().threadId"), "");
  await shown(`document.querySelector('${side} > [data-highlight=true] .mw-disc-msg-share')`);

  await page.evaluate(unreadableAfter("/threads"));
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.fill(`${rail} ${stepTitle}`, "Posters");
  await page.fill(`${rail} ${stepFirst}`, "One entrance only");
  await page.click(`${rail} ${stepSend}`);
  await told("topic-created");
  await shown(`molisWorkDiscussion.activeTitle() === 'Posters' && document.querySelector('${side}').textContent.includes('One entrance only')`);
});

test("IM-08 a message that could not be read is still where the person is taken, unless they read on by themselves: then only asking again takes them", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), retry = "[data-discussion-dock-status] button";
  const ids = kim.say(numbered("line", 110)), far = ids[4]!;
  await page.viewport(1440, 900);
  const quoting = await page.evaluate<string>(`imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'about that',quote_id:'${far}'}}).then(r => r.message.id)`);
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${quoting}'}}).then(() => molisWorkDiscussion.openInSide())`);
  const atEnd = () => page.wait(`document.querySelector('${side} > [data-message="${quoting}"]') && !document.querySelector('${side} > [data-message="${far}"]') &&
    (stream => stream.scrollHeight - stream.scrollTop - stream.clientHeight < 2)(document.querySelector('${side}'))`);
  /** How far a message is from the top of what is in view. */
  const heightOf = (id: string) => page.evaluate<number>(`document.querySelector('${side} > [data-message="${id}"]').getBoundingClientRect().top - document.querySelector('${side}').getBoundingClientRect().top`);
  await atEnd();
  const follow = async () => {
    await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('&before=')) throw Error('offline'); return imRequest(path, options); }, imRequest)");
    await act(page, quoting, "open-quote");
    await page.wait(`document.querySelector('${retry}')?.checkVisibility()`);
  };
  const heal = () => page.evaluate("globalThis.molisWorkRequest = imRequest");
  const refresh = () => page.evaluate("molisWorkDiscussion.openInSide()");

  await follow();
  await wheel(page, side, -700);
  const before = await view(page, side);
  await heal();
  await refresh();
  await page.wait(`!document.querySelector('${retry}')`);
  const after = await view(page, side);
  assert.equal(after.first, before.first);
  near(after.offset, before.offset, "what comes in moves nobody who has read on");
  assert.equal(await page.evaluate(`document.querySelector('${side} > [data-message="${far}"]')`), null);

  // Asked for again, it is where they go, also when it has failed once more by itself since.
  await follow();
  await wheel(page, side, 200);
  await page.evaluate("globalThis.failures = 0; globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('/messages?')) { failures++; throw Error('offline'); } return imRequest(path, options); }, imRequest)");
  await refresh();
  await page.wait(`failures > 0 && document.querySelector('${retry}')?.checkVisibility()`);
  await heal();
  await page.click(retry);
  await page.wait(`${highlighted(side)} === '${far}'`);

  // Read, it is over: what fails later is asked for again as itself, and takes nobody back there.
  await page.click("[data-discussion-dock-latest]");
  await atEnd();
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('/messages?')) throw Error('offline'); return imRequest(path, options); }, imRequest)");
  await wheel(page, side, -6000);
  await page.wait(`document.querySelector('${retry}')?.checkVisibility() && document.querySelector('${side}').scrollTop === 0`);
  await refresh();
  const { lastId } = await view(page, side), height = await heightOf(lastId);
  await heal();
  await page.click(retry);
  await page.wait(`!document.querySelector('${retry}')`);
  near(await heightOf(lastId), height, "asking again reads what failed, and moves nobody");
  assert.equal(await page.evaluate(`document.querySelector('${side} > [data-highlight=true]')`), null);

  // Down to the end in one step is reading on, too.
  await page.click("[data-discussion-dock-latest]");
  await atEnd();
  await wheel(page, side, -300);
  await follow();
  await page.evaluate(`(stream => { stream.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); stream.scrollTop = stream.scrollHeight; return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))); })(document.querySelector('${side}'))`);
  await heal();
  await refresh();
  await page.wait(`!document.querySelector('${retry}')`);
  await atEnd();

  // Still where they were when it failed, they are taken there as soon as it can be read.
  await follow();
  await heal();
  await refresh();
  await page.wait(`${highlighted(side)} === '${far}'`);
});

test("IM-01 until a discussion has been read it says that it is being read, and only then that nothing is in it", { timeout: 90_000 }, async t => {
  const page = await discussion(t), f = homes.get(page)!, here = await page.evaluate<string>("location.href");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'said before'}})");
  const { project_id } = await f.project("Opened later", []);
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch, hold = Promise.withResolvers();
    window.release = hold.resolve;
    window.fetch = async (...args) => { if (String(args[0].url ?? args[0]).endsWith("/api/im/connect")) await hold.promise; return send(...args); };
  }` });
  const right = "molisWorkDiscussion.dockRight()", low = "document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))";
  for (const [url, open, stream, empty, words] of [
    [here, right, side, "[data-discussion-dock-empty]", "said before"],
    [f.origin + "/projects/" + project_id + "/", right, side, "[data-discussion-dock-empty]", ""],
    [here, low, bottom, "[data-discussion-empty]", "said before"],
  ] as const) {
    await page.command("Page.navigate", { url: "about:blank" });
    await page.command("Page.navigate", { url });
    await page.wait(`location.href.startsWith(${JSON.stringify(url)}) && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
    await page.wait(`document.querySelector('${stream}').checkVisibility() || void ${open}`);
    assert.deepEqual(await page.evaluate(`[document.querySelector('${empty}').checkVisibility(), getComputedStyle(document.querySelector('${stream}'), '::before').content]`),
      [false, JSON.stringify(await page.evaluate<string>("t.text('workbench.discussion.reading')"))]);
    await page.evaluate("release()");
    await page.wait(words ? `document.querySelector('${stream} > [data-message]')?.textContent.includes('${words}')` : `document.querySelector('${empty}').checkVisibility()`);
    assert.deepEqual(await page.evaluate(`[document.querySelector('${empty}').checkVisibility(), document.querySelector('${stream}').getAttribute('aria-busy')]`), [!words, "false"]);
  }
});

test("IM-05 an answer that comes while the person looks at a source or writes elsewhere closes the form, saves one conclusion and moves nothing under their hands", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const { topic, asked, tested, agreed } = await decided(page, kim);
  await page.evaluate(holdAnswer);
  await write(page, agreed, "Desktop ships Friday.");
  await page.evaluate(`${tick(rail, asked)}.click()`);
  await page.click(`${rail} ${noteSave}`);
  await page.wait("saves.length === 1");
  await page.evaluate(`document.querySelector('${rail} [data-discussion-act="note-source-${asked}"]').click()`);
  await page.wait("!molisWorkDiscussion.target().threadId");
  await page.evaluate("gate.resolve()");
  await page.wait(`${backTo(rail)}.checkVisibility()`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${railNotice}.textContent.includes(t.text('workbench.discussion.conclusion-saved'))`);
  assert.equal(await page.evaluate(`document.querySelector('${noteForm}')`), null, "saved already: nothing offers to save it again");
  assert.equal((await page.evaluate<unknown[]>(conclusions)).length, 1);

  await page.evaluate(holdAnswer);
  await write(page, tested, "Mobile waits.");
  await page.click(`${rail} ${noteSave}`);
  await page.wait("saves.length === 1");
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "for the " });
  await page.evaluate("gate.resolve()");
  await page.wait(`!document.querySelector('${noteForm}') && ${railNotice}.textContent.includes('Mobile waits.')`);
  await page.command("Input.insertText", { text: "assistant" });
  assert.deepEqual(await page.evaluate(`[document.activeElement === document.querySelector('${bottomInput}'), document.querySelector('${bottomInput}').value, document.querySelector('${railInput}').value]`), [true, "for the assistant", ""]);
});

test("IM-06 a conclusion refused after it was put away comes back with the reason, can be changed, and is then saved once", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { agreed } = await decided(page, kim);
  await page.evaluate(`globalThis.refusing = true; ${holdAnswer}`);
  await write(page, agreed, "Desktop ships Friday.");
  await page.click(`${rail} ${noteSave}`);
  await page.wait("saves.length === 1");
  await page.click(`${rail} ${noteText}`);
  await press(page, "Escape");
  await page.wait(`!document.querySelector('${noteForm}')`);
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.conclusion-not-saved')) && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
  await page.evaluate(`globalThis.refusing = false; ${holdAnswer}; gate.resolve()`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${rail} ${noteText}')?.value === 'Desktop ships Friday.' && document.querySelector('${rail} .mw-disc-note .is-error').textContent.trim()`);
  await page.fill(`${rail} ${noteText}`, "Desktop ships on Friday.");
  assert.equal(await page.evaluate(`document.querySelector('${rail} .mw-disc-note .is-error')`), null, "what was wrong is about the words as they were");
  await page.click(`${rail} ${noteSave}`);
  await page.wait(`!document.querySelector('${noteForm}') && ${railNotice}.hidden`);
  assert.deepEqual((await page.evaluate<{ body: string }[]>(conclusions)).map(({ body }) => body), ["Desktop ships on Friday."]);
});

test("IM-02 IM-08 Escape puts the conclusion away before anything else, however the person got there, and the way back brings it back", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const { topic, asked, tested, agreed } = await decided(page, kim);
  const quoting = await page.evaluate<string>(`imRequest(roomPath + '/threads/${topic}/messages', {body:{client_id:crypto.randomUUID(),body:'about that',quote_id:'${tested}'}}).then(r => r.message.id)`);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(said(side, quoting));
  // Followed something in the same topic while writing: the words being written still close first, and the discussion stays.
  await write(page, agreed, "Desktop ships Friday.");
  await act(page, quoting, "open-quote");
  await page.wait(`${highlighted(side)} === '${tested}'`);
  await page.click(`${rail} ${noteText}`);
  await press(page, "Escape");
  await page.wait(`!document.querySelector('${noteForm}') && document.querySelector('[data-discussion-dock]').checkVisibility()`);
  await press(page, "Escape");
  await page.wait(`${backTo(rail)}.hidden && document.querySelector('[data-discussion-dock]').checkVisibility()`);

  // Begun after following something, then back to where that led from: a source still leads away and back.
  await act(page, quoting, "open-quote");
  await page.wait(`${highlighted(side)} === '${tested}' && ${backTo(rail)}.checkVisibility()`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`${backTo(rail)}.hidden && document.querySelector('${rail} ${noteText}')`);
  await page.evaluate(`${tick(rail, asked)}.click()`);
  await page.evaluate(`document.querySelector('${rail} [data-discussion-act="note-source-${asked}"]').click()`);
  await page.wait("!molisWorkDiscussion.target().threadId");
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.querySelector('${rail} ${noteText}')?.value === 'Desktop ships Friday.'`);

  // From the right side to the bottom and back it is the same one.
  await page.click("[data-discussion-return-bottom]");
  await page.wait(`document.querySelector('${below} ${noteText}')?.value === 'Desktop ships Friday.' && ${tick(below, asked)}.checked && !document.querySelector('${rail} ${noteText}')`);
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait(`document.querySelector('${rail} ${noteText}')?.value === 'Desktop ships Friday.'`);
  assert.ok(await page.evaluate(`document.activeElement === document.querySelector('${rail} ${noteText}')`), "and so is the caret");
  await page.click("[data-discussion-dock-topics-toggle]");
  await press(page, "Escape");
  assert.ok(await page.evaluate(`document.querySelector('[data-discussion-dock-drawer]').hidden && document.querySelector('${noteForm}').checkVisibility()`), "the lists opened over it close first");
  // An input method's Escape is its own.
  await page.click(`${rail} ${noteText}`);
  await page.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',keyCode:229,isComposing:true,bubbles:true,cancelable:true}))");
  assert.ok(await page.evaluate(`document.querySelector('${noteForm}')?.checkVisibility()`), "neither the conclusion nor the discussion goes away");
});

test("IM-12 a conclusion begun in one project is not in another opened over it, and a discussion that cannot be read says why and saves nothing until it can", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { topic, agreed } = await decided(page, kim);
  const first = await page.evaluate<string>("document.body.dataset.projectId"), other = await homes.get(page)!.project("Other");
  await write(page, agreed, "Desktop ships Friday.");
  const enter = (id: string) => page.evaluate(`document.body.dataset.projectId = '${id}'; molisWorkDiscussion.openInSide()`);
  await enter(other.project_id);
  await page.wait(`!document.querySelector('${noteForm}')`);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-discussion-dock]').textContent"), /Desktop/);
  await enter(first);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${railNotice}.textContent.includes('Desktop ships Friday.')`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${rail} ${noteText}') && !document.querySelector('${noteSave}').disabled`);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('/messages')) throw Error('offline'); return imRequest(path, options); }, imRequest); molisWorkDiscussion.openInSide()");
  await page.wait("document.querySelector('[data-discussion-dock-status]').checkVisibility() && document.querySelector('[data-discussion-dock-status] button')");
  assert.deepEqual(await page.evaluate(`[document.querySelector('${noteSave}').disabled, document.querySelector('${rail} ${noteText}').value]`), [true, "Desktop ships Friday."]);
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click("[data-discussion-dock-status] button");
  await page.wait(`!document.querySelector('${noteSave}').disabled`);
  // Live updates that stop say the same at once, and saving is back with them.
  await page.evaluate("globalThis.molisWorkSubscribeShellEvents = ({ status }) => { globalThis.stream = status; return { close() {} }; }; molisWorkDiscussion.closeEvents(); document.querySelector('[data-discussion-dock-status]').textContent = ''");
  await page.evaluate(`document.body.dataset.projectId = '${other.project_id}'; molisWorkDiscussion.openInSide()`);
  await enter(first);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`globalThis.stream && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${noteSave}') && !document.querySelector('${noteSave}').disabled`);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.startsWith('/im/api/rooms/')) throw Error('offline'); return imRequest(path, options); }, imRequest); stream('lost')");
  await page.wait(`document.querySelector('${noteSave}').disabled && document.querySelector('[data-discussion-dock-status] button')`);
  await page.evaluate("globalThis.molisWorkRequest = imRequest; stream('open')");
  await page.wait(`!document.querySelector('${noteSave}').disabled && !document.querySelector('[data-discussion-dock-status]').textContent.trim()`);
  // Gone on with while they are down: it is found out then.
  await page.click(`${rail} ${noteForm} .mw-disc-step-head button`);
  await page.wait(`!document.querySelector('${noteForm}')`);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.startsWith('/im/api/rooms/')) throw Error('offline'); return imRequest(path, options); }, imRequest); stream('lost')");
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${noteSave}')?.disabled && document.querySelector('[data-discussion-dock-status] button')`);
  await page.evaluate("globalThis.molisWorkRequest = imRequest; stream('open')");
  await page.wait(`!document.querySelector('${noteSave}').disabled`);
});

test("IM-02 IM-11 what others say while a conclusion is written is seen or counted, the message it began from stays in view, and older ones that fail to load hold saving up", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const { topic } = await decided(page, kim);
  const lines = kim.say(numbered("line", 70), topic);
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${lines.at(-1)}'}})`);
  // Opened anew it starts with the newest page: there are older ones to go back to.
  await reload(page);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  const inView = (id: string) => `(box => { const at = ${said(side, id)}.getBoundingClientRect(); return at.top >= box.top - 1 && at.bottom <= box.bottom + 1; })(document.querySelector('${side}').getBoundingClientRect())`;
  await page.wait(`${said(side, lines[69]!)} && ${inView(lines[69]!)}`);
  const latest = "document.querySelector('[data-discussion-dock-latest]')";
  // What can be done with a message comes over its line: no message is a line taller for buttons that are not in view, however long the name.
  assert.equal(await page.evaluate(`(row => {
    row.querySelector('.mw-disc-msg-author').textContent = 'Alexandra Montgomery';
    const { height } = row.getBoundingClientRect(), acts = row.querySelector('.mw-disc-msg-acts');
    acts.style.display = 'none';
    const bare = row.getBoundingClientRect().height;
    acts.style.display = '';
    return height - bare;
  })(${said(side, lines[60]!)})`), 0);
  // From the newest one: what comes next is followed.
  await write(page, lines[69]!, "Desktop ships Friday.");
  await page.wait(inView(lines[69]!));
  const [next] = kim.say(["Wait, one more thing."], topic);
  await page.evaluate("molisWorkDiscussion.ensureReady().then(() => molisWorkDiscussion.openInSide())");
  await page.wait(`${said(side, next!)} && ${inView(next!)}`);
  await page.click(`${rail} ${noteForm} .mw-disc-step-head button`);
  await page.wait(`!document.querySelector('${noteForm}')`);
  // From one that the form would push out of view: that one stays, and what comes is counted.
  const top = await page.evaluate<string>(`(box => [...document.querySelectorAll('${side} > [data-message]')].find(row => row.getBoundingClientRect().top >= box.top).dataset.message)(document.querySelector('${side}').getBoundingClientRect())`);
  await act(page, top, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}') && ${inView(top)}`);
  kim.say(["And another."], topic);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`${latest}.checkVisibility() && ${latest}.textContent === t.text('workbench.discussion.unread-count', {count:1})`);
  assert.equal(await page.evaluate(inView(top)), true);
  assert.equal(await page.evaluate(`${latest}.getBoundingClientRect().bottom <= document.querySelector('${noteForm}').getBoundingClientRect().top`), true, "above what is being written");
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`${latest}.hidden`);
  // Older ones that do not load say so, and saving waits for them.
  assert.equal(await page.evaluate(`document.querySelector('${noteSave}').disabled`), false);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('before=')) throw Error('offline'); return imRequest(path, options); }, imRequest)");
  await page.evaluate(`document.querySelector('${side}').scrollTop = 0`);
  await page.wait(`document.querySelector('${noteSave}').disabled && document.querySelector('[data-discussion-dock-status] button')`);
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click("[data-discussion-dock-status] button");
  await page.wait(`!document.querySelector('${noteSave}').disabled`);
});

test("IM-11 where conclusions are not recorded nothing offers to, one that does not load says so, and a short window keeps what is ticked to one line", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1280, 620);
  const { agreed } = await decided(page, kim);
  await page.command("Network.enable");
  await page.command("Network.setBlockedURLs", { urls: ["*/molis-work-note.js*"] });
  await act(page, agreed, "note");
  await page.wait("document.querySelector('[data-discussion-dock-status]').textContent.trim()");
  assert.equal(await page.evaluate(`document.querySelector('${noteForm}')`), null);
  await page.command("Network.setBlockedURLs", { urls: [] });
  await act(page, agreed, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  assert.deepEqual(await page.evaluate(`[document.querySelector('${noteForm} details').open, ${said(side, agreed)}.getBoundingClientRect().bottom <= document.querySelector('${side}').getBoundingClientRect().bottom + 1]`), [false, true]);
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch;
    window.fetch = async (...args) => {
      const answer = await send(...args);
      if (!/\\/im\\/api\\/rooms\\/[^/]+$/.test(new URL(args[0].url ?? args[0], location.href).pathname)) return answer;
      const { conclusions, ...room } = await answer.json();
      return new Response(JSON.stringify(room), { status: answer.status, headers: { "content-type": "application/json" } });
    };
  }` });
  await reload(page);
  await page.wait(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]')`);
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-act=note]')"), null);
});

test("IM-11 IM-12 the newest version of each conclusion is found under the topics, open questions too, and leads there and back to the list", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), f = homes.get(page)!;
  await page.viewport(1440, 900);
  const { topic, tested, asked } = await decided(page, kim);
  const group = `${rail} [data-discussion-conclusions]`, listed = `[...document.querySelectorAll('${group} [data-discussion-conclusion-list] .mw-disc-result')].map(row => row.innerText)`;
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.wait("document.querySelector('[data-discussion-dock-topics]').checkVisibility()");
  assert.equal(await page.evaluate(`document.querySelector('${group}').checkVisibility()`), false, "nothing is said while there is none");
  const record = (route: string, body: string, source: string, more = "") => page.evaluate<string>(`imRequest(roomPath + '${route}/conclusions', {body:{client_id:crypto.randomUUID(),body:'${body}',open:${more.includes("open") ? "true" : "false"},source_ids:['${source}']${more.replace(",open", "")}}}).then(r => r.message.id)`);
  const first = await record("/threads/" + topic, "Desktop ships Friday.", tested);
  const question = await record("", "Do we change the poster?", asked, ",open");
  const second = await record("/threads/" + topic, "Mobile follows on Tuesday.", tested, `,revises_id:'${first}'`);
  await page.evaluate("molisWorkDiscussion.ensureReady()");
  await live(page);
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.wait(`${listed}.length === 2`);
  const rows = await page.evaluate<string[]>(listed);
  assert.match(rows[0]!, /Mobile follows on Tuesday\.[^]*Mobile/);
  assert.match(rows[1]!, /Do we change the poster\?/);
  assert.equal(await page.evaluate(`${listed}[1].includes(t.text('workbench.discussion.question-label')) && !${listed}[0].includes(t.text('workbench.discussion.question-label'))`), true);
  // To the conclusion, and back to the list and the row it was opened from.
  await page.fill(railInput, "still writing");
  await page.evaluate(`document.querySelector('${group} [data-discussion-act="conclusion-${first}"]').click()`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${highlighted(side)} === '${second}' && !document.querySelector('${group}').checkVisibility()`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`!molisWorkDiscussion.target().threadId && document.activeElement?.dataset.discussionAct === 'conclusion-${first}' && document.querySelector('${group}').checkVisibility()`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "still writing");
  // One saved elsewhere joins the list that is open.
  const third = await record("/threads/" + topic, "Mobile is out.", tested, `,revises_id:'${second}'`);
  await page.wait(`${listed}.length === 2 && ${listed}[0].includes('Mobile is out.')`);
  // A long list is read page by page. Whoever asked for more goes on from the first of what came.
  await page.evaluate(`(async () => { for (let at = 0; at < 12; at++) await imRequest(roomPath + '/conclusions', {body:{client_id:crypto.randomUUID(),body:'Settled ' + at,open:false,source_ids:['${asked}']}}); })()`);
  // Opened anew, it starts with one page.
  await live(page);
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.wait(`${listed}.length === 12 && ${listed}[0].includes('Settled 11')`);
  const last = `document.querySelector('${group} [data-discussion-conclusion-list] > :last-child')`, on = (id: string) => `document.activeElement?.dataset.discussionAct === 'conclusion-${id}'`;
  await page.evaluate(`${last}.focus()`);
  await press(page, "Enter");
  await page.wait(`${listed}.length === 14 && ${on(first)}`);
  // One saved while they read on keeps as many, and the row they are at.
  await record("", "We keep the poster.", asked, `,revises_id:'${question}'`);
  await page.wait(`${listed}.length === 14 && ${listed}[0].includes('We keep the poster.')`);
  assert.equal(await page.evaluate(on(first)), true);
  // What was read stays when reading it again fails, and says so.
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('/conclusions?')) throw Error('offline'); return imRequest(path, options); }, imRequest)");
  await record("", "Tickets open on Monday.", asked);
  await page.wait(`${last}.getAttribute('role') === 'alert' && ${listed}.length === 14`);
  await page.evaluate(`globalThis.molisWorkRequest = imRequest; ${last}.querySelector('button').click()`);
  // One more than before: the last row is still there.
  await page.wait(`${listed}.length === 15 && ${listed}[0].includes('Tickets open on Monday.') && ${listed}[14].includes('Mobile is out.') && !document.querySelector('${group} [role=alert]')`);
  // At the bottom it is the same list, and leads there and back the same way.
  await returnToBottom(page);
  const under = "[data-discussion-side] [data-discussion-conclusions]";
  await page.wait(`document.querySelector('${under}').checkVisibility() && document.querySelector('${under} [data-discussion-act="conclusion-${first}"]')`);
  await page.evaluate(`document.querySelector('${under} [data-discussion-act="conclusion-${first}"]').click()`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${highlighted(bottom)} === '${third}'`);
  await page.click(`${below} [data-discussion-back]`);
  await page.wait(`!molisWorkDiscussion.target().threadId && ${on(first)} && document.querySelector('${under}').checkVisibility()`);
  // Access that ends takes it away, and so does another project that has none.
  await page.evaluate("molisWorkDiscussion.dockRight()");
  const gone = `document.querySelector('${group}').hidden && !document.querySelector('${group} [data-discussion-conclusion-list]').childElementCount`;
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.startsWith('/im/api/rooms/')) throw Object.assign(Error('refused'), {status:403,text_key:'common.error.forbidden'}); return imRequest(path, options); }, imRequest); molisWorkDiscussion.openInSide()");
  await page.wait(gone);
  await page.evaluate("globalThis.molisWorkRequest = imRequest; molisWorkDiscussion.openInSide()");
  await page.wait(`!document.querySelector('${group}').hidden`);
  if (!await page.evaluate("document.querySelector('[data-discussion-dock-topics]').checkVisibility()")) await page.click("[data-discussion-dock-topics-toggle]");
  await page.wait(`${listed}.length >= 12`);
  const { project_id } = await f.project("Another", []);
  await page.evaluate(`document.body.dataset.projectId = '${project_id}'; molisWorkDiscussion.openInSide()`);
  await page.wait(`molisWorkDiscussion.memberCount() === 1 && ${gone}`);
});

test("IM-05 a line dragged out of a preview waits in the discussion's draft with where it came from, on the right and at the bottom, until it is sent; once its source is gone only the words are left", { timeout: 180_000 }, async t => {
  // Pages takes words as they are, so the bar comes up beside what is selected and says that it is in hand.
  const page = await discussion(t, "Release scope", ["pages"]), f = homes.get(page)!;
  await page.viewport(1440, 900);
  const { item } = await (await f.request("/api/platform/shelf/items", { method: "POST", body: { text: "Doors open at 18:30.\n\nThe terrace holds 100.", title: "Venue notice" } })).json() as { item: { item_id: string } };
  const dock = "document.querySelector('[data-discussion-dock-form]')", drafts = (box: string) => page.evaluate<string[]>(`[...document.querySelectorAll('${box} .mw-disc-excerpt')].map(one => one.querySelector('p').textContent + ' | ' + one.querySelector('.mw-disc-excerpt-from').textContent)`);
  const from = await page.evaluate<string>("t.text('workbench.discussion.excerpt-from', { title: 'Venue notice.md' })"), gone = await page.evaluate<string>("t.text('workbench.discussion.excerpt-gone')"), count = async () => (await page.evaluate<string[]>("readMessages()")).length;
  const line = "[...document.querySelectorAll('.side-files-body p')].find(one => one.checkVisibility() && one.textContent.includes('Doors open'))";
  await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files', target: { subject: { kind: 'shelf_item', id: '${item.item_id}' }, title: 'Venue notice.md' } } }))`);
  await page.wait(line);
  const mouse = (type: string, at: { x: number; y: number }) => page.command("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const middle = (node: string) => page.evaluate<{ x: number; y: number }>(`(() => { const box = ${node}.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
  /** Selects "Doors open" where it is shown, presses on it and carries it over `to`. A preview drawn again meanwhile has lost what was selected in it. */
  const carry = async (to: string) => {
    await page.wait(`(() => {
      const shown = ${line}, chosen = getSelection();
      if (!shown) return false;
      if (!chosen.isCollapsed && shown.contains(chosen.anchorNode)) return Boolean(document.querySelector('.mw-ctx:not([hidden]) button[data-key]'));
      const words = document.createTreeWalker(shown, NodeFilter.SHOW_TEXT).nextNode();
      chosen.removeAllRanges(); chosen.setBaseAndExtent(words, 0, words, 10);
      return false;
    })()`);
    const start = await page.evaluate<{ x: number; y: number }>("(() => { const box = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: box.left + 20, y: box.top + box.height / 2 }; })()");
    await mouse("mousePressed", start);
    const end = await middle(to);
    for (let step = 1; step <= 10; step++) await mouse("mouseMoved", { x: start.x + (end.x - start.x) * step / 10, y: start.y + (end.y - start.y) * step / 10 });
    return end;
  };
  const says = (key: string) => page.wait(`document.querySelector('.mw-carry')?.textContent.includes(t.text('workbench.carry.${key}', { name: molisWorkDiscussion.activeTitle() }))`);

  const right = await carry(`document.querySelector('${railInput}')`);
  await says("to-receiver");
  assert.ok(await page.evaluate(`document.querySelector('${railInput}').hasAttribute('data-dropping')`));
  assert.deepEqual(await drafts("[data-discussion-dock-form]"), [], "over the box nothing is there yet");
  await mouse("mouseReleased", right);
  await page.wait(`${dock}.querySelector('.mw-disc-excerpt')`);
  assert.deepEqual(await drafts("[data-discussion-dock-form]"), ["Doors open | " + from]);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "", "S-13: never in the person's own words");
  await page.wait("document.querySelector('.placement-toast button')");
  await page.evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === t.text('common.control.undo')).click()");
  await page.wait(`!${dock}.querySelector('.mw-disc-excerpt')`);
  assert.equal(await count(), 0, "put there and taken back, nothing was sent");

  // The bottom's box while it is the discussion's: the same draft, and its words can go without any of the person's own.
  await returnToBottom(page);
  const below = await carry("document.querySelector('[data-assistant-composer] .mw-composer__box')"), place = "document.querySelector('.mw-carry-row:not([hidden]) [data-carry-place=box]')";
  await page.wait(`${place} && !${place}.hasAttribute('data-refused')`);
  await mouse("mouseMoved", { ...(await middle(place)), y: below.y });
  await mouse("mouseReleased", await middle(place));
  const carried = "[data-discussion-carried]";
  await page.wait(`document.querySelector('${carried} .mw-disc-excerpt')?.checkVisibility()`);
  assert.deepEqual(await drafts(carried), ["Doors open | " + from]);
  await page.evaluate(loseAnswer());
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`${bottomNotice}.textContent.includes(t.text('workbench.discussion.unconfirmed')) && ${bottomNotice}.textContent.includes('Doors open')`);
  assert.deepEqual(await drafts(carried), []);
  await page.evaluate("globalThis.answered = true");
  await page.click("[data-discussion-bottom] [data-discussion-notices] button");
  await page.wait(`${bottomNotice}.textContent === t.text('workbench.discussion.checked-sent')`);
  assert.equal(await count(), 1, "asked for twice, it is one message");
  assert.equal(await page.evaluate("new Set(sentIds).size"), 1);

  // In the message: its words, and where they came from as it may be read now. Pressed, that opens it.
  const said = "document.querySelector('[data-discussion-messages] > [data-message] .mw-disc-excerpt')";
  await page.wait(`${said}?.textContent === 'Doors open' + ${JSON.stringify(from)} && ${said}.querySelector('button')`);
  const everyone = await page.evaluate<string>("imRequest(roomPath + '/messages?limit=50').then(answer => JSON.stringify(answer))");
  assert.ok(everyone.includes("Doors open") && !everyone.includes("Venue notice") && !everyone.includes(item.item_id), "the message itself names no source");
  await page.evaluate(`${said}.querySelector('button').click()`);
  await page.wait("document.querySelector('[data-side-body^=\"plugin:system.shelf/\"] iframe[data-side-frame]')?.checkVisibility()");

  // Quoted, looked for and picked up again after a reload: the words are there, and nothing of a source that is gone.
  await page.evaluate(`document.querySelector('[data-side-tools] [data-side-plugin^="system.shelf"]').click()`);
  await page.wait(`!document.querySelector('[data-side-body^="plugin:system.shelf/"] iframe[data-side-frame]')?.checkVisibility()`);
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files', target: { subject: { kind: 'shelf_item', id: '${item.item_id}' }, title: 'Venue notice.md' } } }))`);
  await page.wait(line);
  await page.evaluate(`document.querySelector('[data-discussion-dock-messages] > [data-message] [data-discussion-act=quote]').click()`);
  await page.wait("document.querySelector('[data-discussion-dock-quote-copy]').textContent.includes('Doors open')");
  await mouse("mouseReleased", await carry(`document.querySelector('${railInput}')`));
  await page.wait(`${dock}.querySelector('.mw-disc-excerpt')`);
  assert.ok((await f.request(`/api/platform/shelf/items/${item.item_id}/delete`, { method: "POST", body: {} })).ok);
  await reload(page);
  await page.wait(`${dock}.querySelector('.mw-disc-excerpt-from')?.textContent === ${JSON.stringify(gone)} && document.querySelector('[data-discussion-dock-messages] [data-discussion-excerpt]')?.textContent === ${JSON.stringify(gone)}`);
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "doors open");
  await page.wait("document.querySelector('[data-discussion-dock-search-results] button')?.textContent.includes(t.text('workbench.discussion.excerpt-only', { text: 'Doors open' }))");
  assert.ok(await page.evaluate("!document.querySelector('[data-discussion-dock]').textContent.includes('Venue notice')"));
  // It cannot go out with a source nobody can read; without that quote the rest does.
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill(railInput, "still worth asking");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.im.error.excerpt-source')) && document.querySelector('${railInput}').value === 'still worth asking' && ${dock}.querySelector('.mw-disc-excerpt')`);
  assert.equal(await count(), 1);
  await page.click("[data-discussion-dock-form] .mw-disc-excerpt [data-remove]");
  await page.wait(`document.activeElement === document.querySelector('${railInput}')`);
  await page.click("[data-discussion-dock-send]");
  await page.wait("document.querySelectorAll('[data-discussion-dock-messages] > [data-message]').length === 2");
});

// What follows uses the discussion the way hands do: a mouse over a message, the keyboard alone, and a finger on a phone.
const dockLists = "document.querySelector('[data-discussion-dock-drawer]')", dockOpen = "document.querySelector('[data-discussion-dock]').checkVisibility()";
/** The middle of it, once it has stood still for a moment (a panel can yet begin to move) and nothing else covers it there. */
const pointOf = (page: Page, selector: string) => page.evaluate<{ x: number; y: number }>(`(async () => {
  let seen = "";
  for (let was = "", still = 0, until = Date.now() + 14_000; Date.now() < until; await new Promise(resolve => setTimeout(resolve, 60))) {
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(one => one.checkVisibility()), box = node?.getBoundingClientRect();
    const x = box && box.x + box.width / 2, y = box && box.y + box.height / 2, now = x + "," + y;
    const top = box && document.elementFromPoint(x, y);
    still = box && now === was && node.contains(top) ? still + 1 : 0;
    seen = !box ? "it is not shown" : "at " + now + " stands " + (top?.outerHTML.slice(0, 200) ?? "nothing") + ", the window is " + innerWidth + " by " + innerHeight;
    if (still >= 5) return { x, y };
    was = now;
  }
  throw Error("Nothing to press at " + ${JSON.stringify(selector)} + ": " + seen);
})()`);
/** Turns this page into a phone someone holds, with the conversation at the bottom. */
async function onPhone(page: Page) {
  await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, mobile: true, deviceScaleFactor: 2 });
  await page.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await reload(page);
  assert.ok(await page.evaluate("matchMedia('(pointer: coarse)').matches"));
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  await page.wait(`document.querySelector('${bottom}').checkVisibility()`);
}
async function tap(page: Page, selector: string) {
  const at = await pointOf(page, selector);
  await page.command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await page.command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("IM-08 going on to the newest message ends the way back, after a quote as after a search, and Escape is the discussion's again", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const [first] = kim.say(["where it began"]);
  kim.say(numbered("between", 30));
  await page.evaluate(`imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'back to the start',quote_id:'${first}'}}).then(() => molisWorkDiscussion.openInSide())`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 32`);
  const back = backTo(rail), latest = "[data-discussion-dock-latest]", last = `${side} > [data-message]:last-child`;
  await page.click(latest);
  await page.wait(`document.querySelector('${latest}').hidden`);
  // The mouse goes over the message, and presses the quote and its own button where they are.
  for (let round = 0; round < 2; round += 1) {
    await page.click(`${last} [data-discussion-act=open-quote]`);
    await page.wait(`${highlighted(side)} === '${first}' && ${back}.checkVisibility()`);
    await page.click(latest);
    await page.wait(`!${back}.checkVisibility() && document.querySelector('${latest}').hidden`);
  }
  await page.evaluate(`document.querySelector('${last} [data-discussion-act=open-quote]').focus()`);
  await press(page, "Enter");
  await page.wait(`${highlighted(side)} === '${first}' && document.activeElement === ${back}`);
  await press(page, "Enter");
  await page.wait(`!${back}.checkVisibility()`);
  await page.evaluate(`document.querySelector('${side}').scrollTop = 1e6`);
  await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...await pointOf(page, last) });
  await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...await pointOf(page, `${last} [data-discussion-act=quote]`) });
  await page.click(`${last} [data-discussion-act=quote]`);
  await page.wait("document.querySelector('[data-discussion-dock-quote]').textContent.includes('back to the start')");

  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "where it began");
  await page.click("[data-discussion-dock-search-results] [data-discussion-result]");
  await page.wait(`${highlighted(side)} === '${first}' && ${back}.checkVisibility()`);
  await page.click(latest);
  await page.wait(`!${back}.checkVisibility()`);
  await page.click("[data-discussion-dock-topics-toggle]");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-dock-search-results] [data-discussion-result]').checkVisibility()"), "what was found is still in its list");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-discussion-dock-search-results] [aria-current]').length"), 0);
  await page.click("[data-discussion-dock-topics-toggle]");
  assert.equal(await page.evaluate(`${dockLists}.hidden && ${back}.checkVisibility()`), false, "folding the list brings no way back");
  await page.evaluate(`document.querySelector('${last} [data-discussion-act=quote]').focus()`);
  await press(page, "Escape");
  await page.wait(`!${dockOpen}`);
});

test("IM-02 on the right Escape closes the lists before the discussion, from the button and from the box", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  const topic = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Retest',body:'on a phone'}}).then(r => r.thread.id)");
  await reload(page);
  const toggle = "[data-discussion-dock-topics-toggle]", on = (selector: string) => `document.activeElement.matches('${selector}')`;
  await page.click(toggle);
  await press(page, "Escape");
  await page.wait(`${dockLists}.hidden`);
  assert.ok(await page.evaluate(`${dockOpen} && ${on(toggle)}`));
  await page.click(toggle);
  await page.click(railInput);
  await press(page, "Escape");
  await page.wait(`${dockLists}.hidden`);
  assert.ok(await page.evaluate(`${dockOpen} && ${on(railInput)}`), "still in the box");
  await page.click(toggle);
  await page.click(`[data-discussion-dock-topics] [data-discussion-topic="${topic}"]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}'`);
  assert.equal(await page.evaluate(`${dockLists}.hidden`), false, "beside the messages it stays for the next one");
  await press(page, "Escape");
  await page.wait(`${dockLists}.hidden`);
  await press(page, "Escape");
  await page.wait(`!${dockOpen}`);
});

test("IM-13 by touch on a phone a chosen topic shows its messages, what goes along leaves room for them and for a new topic, and nothing beside the box is too small to press", { timeout: 150_000 }, async t => {
  const page = await discussion(t, "Release scope"), f = homes.get(page)!;
  const project = await page.evaluate<string>("document.body.dataset.projectId"), subjects: { kind: string; id: string; label: string }[] = [];
  for (let at = 1; at <= 7; at += 1) {
    const response = await f.request("/projects/" + project + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
      method: "POST", body: { title: `Something to send along ${at}`, outcome: "Seen", idempotency_key: randomUUID() },
    });
    subjects.push({ kind: "goal", id: (await response.json() as { goal: { goal_id: string } }).goal.goal_id, label: `Something to send along ${at}` });
  }
  const topic = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Retest',body:'on a phone'}}).then(r => r.thread.id)");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'who has one?'}})");
  await onPhone(page);
  await page.wait(`document.querySelectorAll('${bottom} > [data-message]').length === 1`);
  const lists = "[data-discussion-topics]";
  await tap(page, "[data-assistant-side-toggle]");
  await tap(page, `${lists} [data-discussion-topic="${topic}"]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && !document.querySelector('${lists}').checkVisibility()`);
  await page.wait(`document.querySelector('${bottom} > [data-message]')?.textContent.includes('on a phone')`);
  await pointOf(page, `${bottom} > [data-message]`);

  // Answering one message with seven things: it is all there, and so is the conversation.
  await tap(page, `${bottom} > [data-message] [data-discussion-act=quote]`);
  await page.wait("!document.querySelector('[data-discussion-quote]').hidden");
  await saveDrafts(page);
  await page.evaluate(`(() => {
    const key = molisWorkDiscussion.draftKey(), draft = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...draft, subjects: ${JSON.stringify(subjects)} }));
  })()`);
  await reload(page);
  await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '${topic}' } }))`);
  await page.wait("document.querySelectorAll('[data-discussion-subjects] > *').length === 7 && document.querySelector('[data-discussion-quote-copy]').textContent.includes('on a phone')");
  // Each is drawn again once its name is known, and a finger on one meanwhile would press what is no longer there.
  await page.wait("[...document.querySelectorAll('[data-discussion-subjects] > *')].every(chip => chip.firstElementChild.textContent.startsWith('Something to send along'))", { timeoutMs: 20_000 });
  const height = (selector: string) => page.evaluate<number>(`document.querySelector('${selector}').getBoundingClientRect().height`);
  assert.ok(await height(bottom) > 200, `room to read: ${await height(bottom)}`);
  const small = await page.evaluate<string[]>(`[...document.querySelectorAll('[data-discussion-carried] button')].filter(node => node.checkVisibility() && node.getBoundingClientRect().height < 44).map(node => node.ariaLabel || node.textContent)`);
  assert.deepEqual(small, []);
  await page.evaluate("document.querySelector('[data-discussion-subjects] > :last-child [data-remove]').focus()");
  await tap(page, "[data-discussion-subjects] > :last-child [data-remove]");
  await page.wait("document.querySelectorAll('[data-discussion-subjects] > *').length === 6");
  await tap(page, "[data-assistant-side-toggle]");
  await tap(page, "[data-discussion-side] [data-discussion-new-topic]");
  await page.wait(`document.querySelector('${below} ${stepTitle}')?.checkVisibility()`);
  await pointOf(page, `${below} [data-discussion-step] button[type=submit]`);
  // Turned sideways, or with a keyboard up: the field being written in stays in view, clear of the buttons.
  await page.command("Emulation.setDeviceMetricsOverride", { width: 852, height: 393, mobile: true, deviceScaleFactor: 2 });
  await pointOf(page, `${below} ${stepTitle}`);
  await page.command("Input.insertText", { text: "Sideways" });
  await pointOf(page, `${below} ${stepTitle}`);
  await page.evaluate(`document.querySelector('${below} ${stepFirst}').focus()`);
  await pointOf(page, `${below} ${stepFirst}`);
  await page.evaluate(`document.querySelector('${below} [data-discussion-step] button[type=submit]').scrollIntoView({ block: 'nearest' })`);
  await pointOf(page, `${below} [data-discussion-step] button[type=submit]`);
  await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, mobile: true, deviceScaleFactor: 2 });
  // Refused, the reason is in view right where it was pressed.
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.endsWith('/threads') && options?.body) throw Object.assign(Error('not taken'), { status: 422, code: 'im.invalid' }); return imRequest(path, options); }, imRequest)`);
  await page.fill(`${below} ${stepTitle}`, "Retest again");
  await page.fill(`${below} ${stepFirst}`, "on another phone");
  await tap(page, `${below} [data-discussion-step] button[type=submit]`);
  await page.wait(`document.querySelector('${below} .mw-disc-step-status.is-error')?.textContent`);
  await pointOf(page, `${below} .mw-disc-step-status`);
  // Also with little room, sent from the title.
  await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 440, mobile: true, deviceScaleFactor: 2 });
  await page.fill(`${below} ${stepTitle}`, "Retest once more");
  await page.wait(`!document.querySelector('${below} .mw-disc-step-status').textContent`);
  await press(page, "Enter");
  await page.wait(`document.querySelector('${below} .mw-disc-step-status.is-error')?.textContent`);
  await pointOf(page, `${below} .mw-disc-step-status`);
  // The box and what goes along made room for it, and are back once it is left.
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').checkVisibility()`), false);
  await tap(page, `${below} .mw-disc-step-acts button:not([type=submit])`);
  await pointOf(page, bottomInput);
  assert.equal(await page.evaluate("[...document.querySelectorAll('[data-discussion-subjects] > *')].filter(one => one.checkVisibility()).length"), 6);
});

test("IM-13 with a phone turned sideways a conclusion is written and saved without scrolling to either, at the bottom and on the right", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const { asked, agreed, topic } = await decided(page, kim);
  await onPhone(page);
  await page.command("Emulation.setDeviceMetricsOverride", { width: 852, height: 393, mobile: true, deviceScaleFactor: 2 });
  const whole = (place: string, inner: string) => page.wait(`(() => {
    const [box, ...around] = ['${place} ${inner}', '${place} [data-discussion-note]', '${place}'].map(part => document.querySelector(part).getBoundingClientRect());
    return box.height > 0 && around.every(edge => box.top >= edge.top - 1 && box.bottom <= Math.min(edge.bottom, innerHeight) + 1);
  })()`);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  await page.wait(`${said(bottom, asked)}?.checkVisibility()`);
  await act(page, asked, "note", bottom);
  await pointOf(page, `${below} ${noteText}`);
  await whole(below, noteText);
  await page.command("Input.insertText", { text: "Mobile waits." });
  await whole(below, noteSave);
  assert.ok(await page.evaluate<number>(`document.querySelector('${bottom}').clientHeight`) >= 32, "a line of what it is about stays");
  // Why it was not saved is said under that, and leaves the way to try again where it is.
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.endsWith('/conclusions') && options?.body) throw Object.assign(Error('not taken'), { status: 422, code: 'im.invalid' }); return imRequest(path, options); }, imRequest)");
  const refused = async () => {
    await tap(page, `${below} ${noteSave}`);
    await page.wait(`document.querySelector('${below} ${noteForm} .mw-disc-step-status.is-error')?.textContent`);
    await whole(below, `${noteForm} .mw-disc-step-status`);
    await whole(below, noteSave);
  };
  await refused();
  // In a topic what it was started from can be ticked too, and the one left behind is told of. With all that the words are in view, what
  // finishes it is under them, and so is why it was not saved.
  await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '${topic}' } }))`);
  await page.wait(`${said(bottom, agreed)}?.checkVisibility()`);
  await act(page, agreed, "note", bottom);
  await pointOf(page, `${below} ${noteText}`);
  assert.ok(await page.evaluate(`document.querySelector('${below} [data-discussion-notices] button')?.checkVisibility()`));
  await whole(below, noteText);
  await whole(below, noteSave);
  await page.wait(`(() => { const messages = document.querySelector('${bottom}').getBoundingClientRect(); return messages.bottom - document.querySelector('${below}').getBoundingClientRect().top >= 24; })()`);
  await page.evaluate(`document.querySelector('${below} [data-discussion-source] [data-discussion-tick]').scrollIntoView({ block: 'nearest' })`);
  await pointOf(page, `${below} [data-discussion-source] [data-discussion-tick]`);
  await page.command("Input.insertText", { text: "Desktop ships Friday." });
  // Turned upright and back while they write, it is still the words that are in view.
  for (const [width, height] of [[390, 844], [852, 393]]) {
    await page.command("Emulation.setDeviceMetricsOverride", { width, height, mobile: true, deviceScaleFactor: 2 });
    await page.wait(`innerWidth === ${width}`);
    await whole(below, noteText);
  }
  await page.evaluate(`document.querySelector('${below} ${noteSave}').scrollIntoView({ block: 'nearest' })`);
  await refused();
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await pointOf(page, `${rail} ${noteText}`);
  await whole(rail, noteText);
  await page.evaluate(`document.querySelector('${rail} ${noteSave}').scrollIntoView({ block: 'nearest' })`);
  await tap(page, `${rail} ${noteSave}`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.querySelector('${side}').textContent.includes('Desktop ships Friday.') && !document.querySelector('${noteForm}')`);
});

test("IM-08 the keyboard stays with the messages: pressed among them, Escape still goes back a step, and the button to the newest hands them over", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const ids = kim.say(numbered("line", 40));
  const quoting = await page.evaluate<string>(`imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'about that',quote_id:'${ids[2]}'}}).then(r => r.message.id)`);
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${quoting}'}}).then(() => molisWorkDiscussion.openInSide())`);
  await page.wait(`${said(side, quoting)}`);
  await act(page, quoting, "open-quote");
  await page.wait(`${highlighted(side)} === '${ids[2]}' && ${backTo(rail)}.checkVisibility()`);
  await page.click(`${side} > [data-message="${ids[2]}"] .mw-disc-msg-body`);
  const onMessages = `document.activeElement === document.querySelector('${side}')`;
  assert.ok(await page.evaluate(onMessages));
  await press(page, "Escape");
  await page.wait(`${backTo(rail)}.hidden && document.querySelector('${rail}').checkVisibility()`);

  await wheel(page, side, -900);
  await page.wait("document.querySelector('[data-discussion-dock-latest]').checkVisibility()");
  await page.evaluate("document.querySelector('[data-discussion-dock-latest]').focus()");
  await press(page, "Enter");
  await page.wait(`document.querySelector('[data-discussion-dock-latest]').hidden && ${onMessages}`);
});

test("IM-13 a notice with a button stands clear of the discussion wherever it is open, and stays put while what is said there changes", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1024, 768);
  const above = (button: boolean) => page.evaluate<boolean>(`(async () => {
    molisToast('kept', ${button ? "{ undo() {} }" : "{}"});
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    return document.querySelector('[data-toast]').getBoundingClientRect().bottom < innerHeight / 2;
  })()`);
  assert.deepEqual([await above(true), await above(false)], [true, false], "on the right");
  // Folded to its title it has no box to stand clear of.
  await page.click(fold);
  await page.wait("document.querySelector('[data-side-block=discussion]').hasAttribute('data-folded')");
  assert.equal(await above(true), false);
  await page.click(fold);
  await returnToBottom(page);
  assert.ok(await page.evaluate(`${bottomNotice}.hidden`));
  assert.equal(await above(true), true, "at the bottom, also with nothing said beside the messages");
});

test("IM-13 by touch on a phone's right side the lists make way for the topic that was chosen", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  const topic = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Retest',body:'on a phone'}}).then(r => r.thread.id)");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'who has one?'}})");
  await onPhone(page);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${dockOpen} && document.querySelector('${side} > [data-message]')?.textContent.includes('on a phone')`);
  await tap(page, "[data-discussion-dock-topics-toggle]");
  await tap(page, "[data-discussion-dock-topics] [data-discussion-topic=main]");
  await page.wait(`!molisWorkDiscussion.target().threadId && ${dockLists}.hidden && document.querySelector('${side} > [data-message]')?.textContent.includes('who has one?')`);
  await pointOf(page, `${side} > [data-message]`);
  // Opened again after a message was found: Escape puts the lists away, not the discussion.
  await tap(page, "[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "who has one?");
  await tap(page, "[data-discussion-dock-search-results] [data-discussion-result]");
  await page.wait(`${dockLists}.hidden && ${backTo(rail)}.checkVisibility()`);
  await tap(page, "[data-discussion-dock-topics-toggle]");
  await page.wait(`!${dockLists}.hidden`);
  await press(page, "Escape");
  await page.wait(`${dockLists}.hidden`);
  assert.ok(await page.evaluate(dockOpen));
  // Left open while the conversation is at the bottom, they do not stand in the way when it comes back.
  await tap(page, "[data-discussion-dock-topics-toggle]");
  await tap(page, "[data-discussion-return-bottom]");
  await page.wait(`document.querySelector('${bottom}').checkVisibility()`);
  await page.evaluate("molisWorkDiscussion.dockRight()");
  await page.wait(`document.activeElement.matches('${railInput}')`);
});

test("IM-13 with the keyboard alone the lists at the bottom are opened, searched and left again", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(900, 800);
  await page.evaluate("(async () => { for (const body of ['the plan', 'something else']) await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body}}); })()");
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  await page.wait(`document.querySelectorAll('${bottom} > [data-message]').length === 2 && document.querySelector('[data-assistant-panel]').dataset.layout === 'drawer'`);
  const toggle = "[data-assistant-side-toggle]", search = "[data-discussion-search]";
  await page.evaluate(`document.querySelector('${toggle}').focus()`);
  await press(page, "Enter");
  await press(page, "Tab");
  assert.ok(await page.evaluate(`document.activeElement.matches('${search}')`), "the next stop is the search, not the messages behind it");
  await page.command("Input.insertText", { text: "the plan" });
  await page.wait("document.querySelector('[data-discussion-search-results] button')?.checkVisibility()");
  await press(page, "Tab");
  await press(page, "Enter");
  await page.wait(`${highlighted(bottom)} && !document.querySelector('${search}').checkVisibility() && document.activeElement === ${backTo(below)}`);
  await press(page, "Enter");
  await page.wait("document.activeElement.matches('[data-discussion-result]')");
  await press(page, "Escape");
  await page.wait(`!document.querySelector('${search}').checkVisibility() && document.activeElement.matches('${toggle}')`);
  // The same button for the assistant: what stands first in that column can be a decision, and the next Enter must not make it.
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { ask: true } }))");
  await page.wait("document.querySelector('[data-assistant-island]').dataset.receiver !== 'discussion' && document.querySelector('[data-assistant-panel]').dataset.layout === 'drawer'");
  await page.evaluate(`document.querySelector('${toggle}').focus()`);
  await press(page, "Enter");
  await page.wait("document.querySelector('[data-assistant-panel]').dataset.side === 'open'");
  assert.ok(await page.evaluate(`document.activeElement.matches('${toggle}')`));
});

test("IM-04 moved to the right side in the middle of a sentence, the rest of it goes into the same message", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  await returnToBottom(page);
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "the first half " });
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.command("Input.insertText", { text: "and the second" });
  await page.wait(`document.querySelector('${railInput}').value === 'the first half and the second'`);
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "", "none of it is said to the assistant");
  await saveDrafts(page);
  assert.equal(await page.evaluate("discussionDraft()"), "the first half and the second");
});

test("IM-01 before there is a name whatever is tried leads to where it is asked for, and then to the words already written", { timeout: 90_000 }, async t => {
  const page = await discussion(t, undefined, [], { named: false });
  await page.viewport(1440, 900);
  const name = "[data-discussion-dock-name-form] input", asked = `document.activeElement.matches('${name}') && document.querySelector('[data-discussion-dock-status]').textContent === t.text('workbench.discussion.name-first')`;
  const elsewhere = () => page.evaluate("document.querySelector('[data-discussion-dock-status]').textContent = '', document.activeElement.blur()");
  await page.fill(railInput, "good morning");
  await page.click("[data-discussion-dock-send]");
  await page.wait(asked);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "good morning");
  await elsewhere();
  await page.click("[data-im-add-object]");
  await page.wait(asked);
  await elsewhere();
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(asked);
  await page.command("Input.insertText", { text: "Lee" });
  // Given while the service is away, the name waits behind the way to try again, and that is where the keyboard is.
  await page.evaluate("globalThis.imRequest = molisWorkRequest; globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path === '/im/api/session') throw Error('service away'); return imRequest(path, options); }, imRequest)");
  await press(page, "Enter");
  await page.wait("document.activeElement.closest('[data-discussion-dock-status]')");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await press(page, "Enter");
  await page.wait(`document.querySelector('${name}').checkVisibility() && document.querySelector('${name}').value === 'Lee'`);
  await page.click(name);
  await press(page, "Enter");
  await page.wait(`molisWorkDiscussion.memberCount() === 1 && document.activeElement.matches('${railInput}')`);
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-dock-status]').textContent"), "");
  await press(page, "Enter");
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('good morning')`);
});

/** The same discussion in a second window of the same browser. */
async function secondWindow(page: Page) {
  const other = await browsers.get(page)!.page();
  await other.command("Page.navigate", { url: await page.evaluate<string>("location.href") });
  await other.wait("globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await other.evaluate("molisWorkDiscussion.dockRight()");
  await other.wait("molisWorkDiscussion.memberCount() === 1");
  await connect(other);
  // Both are in view side by side: neither is put to sleep behind the other.
  for (const each of [page, other]) await each.command("Emulation.setFocusEmulationEnabled", { enabled: true });
  return other;
}
/** What is sent from here waits for `gate`, and then the service has it, has refused it, or has it without its answer coming back. */
const hold = (then: "taken" | "refused" | "lost") => `globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
  if (!path.endsWith('/messages') || !options?.body) return imRequest(path, options);
  await gate.promise;
  ${then === "refused" ? "throw Object.assign(Error('not taken'), { status: 422, code: 'im.invalid' });" : "const answer = await imRequest(path, options);"}
  ${then === "lost" ? "throw Error('no answer');" : then === "taken" ? "return answer;" : ""}
}, imRequest)`;

test("IM-05 what is settled in one window is settled in the other, which neither waits for it nor puts it in the place of the next one", { timeout: 120_000 }, async t => {
  const page = await discussion(t), other = await secondWindow(page);
  const unsure = "t.text('workbench.discussion.unconfirmed')";
  await page.evaluate(loseAnswer());
  await page.fill(railInput, "said once");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes(${unsure})`);
  await other.wait(`${railNotice}.textContent.includes('said once')`);
  await page.evaluate("globalThis.answered = true");
  await page.click(rail + noticeButton);
  await page.wait(`!${railNotice}.textContent.includes(${unsure})`);
  await other.wait(`${railNotice}.hidden`);

  // The next one goes missing too. The other window has that one now, and letting go of it there lets go of it here.
  await page.evaluate(loseAnswer());
  await page.fill(railInput, "said after it");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${railNotice}.textContent.includes(${unsure})`);
  await other.wait(`${railNotice}.textContent.includes('said after it') && !${railNotice}.textContent.includes('said once')`);
  await other.click(`${rail} [data-discussion-notices] button:last-child`);
  await page.wait(`${railNotice}.hidden`);
  await page.evaluate(`globalThis.molisWorkRequest = imRequest; globalThis.lines = []; new MutationObserver(() => { const said = ${railNotice}.textContent; if (said) lines.push(said); }).observe(${railNotice}, { childList: true, subtree: true })`);
  await other.fill(railInput, "and from here");
  await other.click("[data-discussion-dock-send]");
  await other.wait(`document.querySelector('${side} > [data-message]:last-child')?.textContent.includes('and from here')`);
  assert.deepEqual(await other.evaluate("readMessages()"), ["said once", "said after it", "and from here"]);
  await pause(page, 1_200);
  assert.deepEqual(await page.evaluate("lines"), [], "what goes out over there without trouble is not mentioned here");
});

test("IM-06 IM-12 a message that did not go out after the person went to another topic is said there, and leads back to it, also after a restart", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  const [first, second] = await page.evaluate<string[]>("(async () => { const made = []; for (const title of ['Launch', 'Retest']) made.push((await imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title,body:title}})).thread.id); return made; })()") as [string, string];
  await reload(page);
  const open = async (id: string) => {
    await page.evaluate(`${dockLists}.hidden && document.querySelector('[data-discussion-dock-topics-toggle]').click()`);
    await page.click(`[data-discussion-dock-topics] [data-discussion-topic="${id}"]`);
    await page.wait(`molisWorkDiscussion.target().threadId === '${id}' && document.querySelector('${side} > [data-message]')`);
  };
  const failLater = (error: string) => page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.endsWith('/messages') && options?.body) { await gate.promise; throw ${error}; }
    return imRequest(path, options);
  }, imRequest)`);
  const line = (key: string) => `${railNotice}.textContent.includes(t.text('workbench.discussion.${key}', { topic: 'Launch' }))`;
  await open(first);
  await failLater("Object.assign(Error('not taken'), { status: 422, code: 'im.invalid' })");
  await page.fill(railInput, "the date moved");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await open(second);
  assert.ok(await page.evaluate(`${railNotice}.hidden`), "nothing to say while it is on its way");
  await page.evaluate("gate.resolve()");
  await page.wait(line("elsewhere-not-sent"));
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId === '${first}' && document.querySelector('${railInput}').value === 'the date moved'`);
  assert.equal(await page.evaluate(line("elsewhere-not-sent")), false);

  await failLater("Error('no answer')");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await open(second);
  await page.evaluate("gate.resolve()");
  await page.wait(line("elsewhere-unconfirmed"));
  await reload(page);
  await page.wait(line("elsewhere-unconfirmed"));
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId === '${first}' && ${railNotice}.textContent.includes('the date moved')`);
});

test("IM-05 two windows say the same of one message, and one that this device could not keep does not take the other window's away", { timeout: 120_000 }, async t => {
  const page = await discussion(t), other = await secondWindow(page);
  const send = async (from: Page, words: string) => {
    await from.fill(railInput, words);
    await from.click("[data-discussion-dock-send]");
    await from.wait(`document.querySelector('${railInput}').value === ''`);
  };
  const says = (key: string) => `${railNotice}.textContent.includes(t.text('workbench.discussion.${key}'))`;
  // Refused while its writer had gone on to other words, both offer to try again. Tried in one, nobody knows; the other says so too.
  await page.evaluate(hold("refused"));
  await send(page, "first words");
  await page.fill(railInput, "other words");
  await page.evaluate("gate.resolve()");
  await page.wait(says("not-sent"));
  await other.wait(says("not-sent"));
  await other.evaluate(`${hold("lost")}; gate.resolve()`);
  await other.click(rail + noticeButton);
  await other.wait(says("unconfirmed"));
  await page.wait(`${says("unconfirmed")} && !${says("not-sent")}`);
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click(rail + noticeButton);
  await page.wait(`!${says("unconfirmed")}`);
  await other.wait(`!${says("unconfirmed")}`);

  // Refused with nothing else begun, it is back in the box it came from, and only there is it said.
  await page.evaluate(`${hold("refused")}; gate.resolve()`);
  await page.fill(railInput, "back in the box");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`${says("not-sent")} && document.querySelector('${railInput}').value === 'back in the box'`);
  await pause(other, 300);
  assert.equal(await other.evaluate(says("not-sent")), false);
  // The same without a word of their own, answering a message.
  await page.fill(railInput, "");
  await saveDrafts(page);
  const answered = `document.querySelector('${side} > [data-message]')`;
  await page.evaluate(`${answered}.querySelector('[data-discussion-act=quote]').click()`);
  await page.evaluate(`(() => { const key = molisWorkDiscussion.draftKey(), draft = JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify({ ...draft, sent: 'refused-before' })); })()`);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(says("not-sent"));
  await pause(other, 300);
  assert.equal(await other.evaluate(says("not-sent")), false);
  await page.click("[data-discussion-dock-quote-clear]");

  await page.evaluate(`(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (key.includes(':sent:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, key, value); }; })(); ${hold("taken")}`);
  await other.evaluate(hold("lost"));
  await send(page, "kept only here");
  await send(other, "kept on this device");
  await page.evaluate("gate.resolve()");
  await page.wait(`[...document.querySelectorAll('${side} > [data-message]')].some(row => row.textContent.includes('kept only here'))`);
  await other.evaluate("gate.resolve()");
  await other.wait(`${says("unconfirmed")} && ${railNotice}.textContent.includes('kept on this device')`);
  await reload(other);
  await other.wait(`${says("unconfirmed")} && ${railNotice}.textContent.includes('kept on this device')`);
});

test("IM-06 IM-11 a conclusion refused after the person went to another topic is said there too", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { agreed, topic } = await decided(page, kim);
  // The topic was made behind the page's back: read again, it is among the ones the page knows.
  await reload(page);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}').then(() => molisWorkDiscussion.dockRight())`);
  await page.wait(`${said(side, agreed)}?.checkVisibility()`);
  await page.evaluate(`globalThis.refusing = true; ${holdAnswer}`);
  await write(page, agreed, "Desktop ships Friday.");
  await page.click(`${rail} ${noteSave}`);
  await page.wait("saves.length === 1");
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.click("[data-discussion-dock-topics] [data-discussion-topic=main]");
  await page.wait("!molisWorkDiscussion.target().threadId");
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.elsewhere-not-sent', { topic: 'Mobile' }))`);
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
});

test("IM-01 a message says the day it was written unless that is today, and does so once the day is over", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), before = new Date(Date.now() - 3 * 24 * 3600_000), now = new Date();
  const [old] = kim.say(["three days ago"], null, before), [today] = kim.say(["just now"], null, now);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  const shown = (id: string) => `document.querySelector('${side} > [data-message="${id}"] .mw-disc-msg-time')?.textContent`;
  await page.wait(`${shown(today!)} === format.date('${now.toISOString()}', 'time')`);
  assert.ok(await page.evaluate(`${shown(old!)} === format.date('${before.toISOString()}', 'datetime')`));
  // The page stays open into the next day.
  await page.evaluate("(() => { const Real = Date; globalThis.Date = class extends Real { constructor(...at) { super(...(at.length ? at : [Real.now() + 864e5])); } }; })()");
  await page.evaluate(`document.querySelector('${side} > [data-message="${today}"] [data-discussion-act=quote]').focus()`);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await page.wait(`${shown(today!)} === format.date('${now.toISOString()}', 'datetime')`);
  assert.ok(await page.evaluate(`document.activeElement.closest('[data-message]')?.dataset.message === '${today}'`), "and nothing moves from under the keyboard");
});

test("IM-09 things that go by one name are told apart in the picker, and it says when it does not list them all", { timeout: 150_000 }, async t => {
  const page = await discussion(t, "Weekly review"), f = homes.get(page)!, project = await page.evaluate<string>("document.body.dataset.projectId");
  for (let at = 0; at < 9; at += 1)
    assert.equal((await f.request("/projects/" + project + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
      method: "POST", body: { title: "Weekly review", outcome: "Reviewed", idempotency_key: randomUUID() },
    })).status, 201);
  await page.viewport(1440, 900);
  await page.click(`${rail} [data-im-add-object]`);
  await page.fill("[data-discussion-object-query]", "Weekly review");
  const choices = "[data-im-object-choices]";
  await page.wait(`document.querySelectorAll('${choices} button').length === 8`, { timeoutMs: 20_000 });
  assert.equal(await page.evaluate(`document.querySelector('${choices}').lastElementChild.textContent === t.text('workbench.discussion.object-search-more')`), true);
  const from = await page.evaluate<string[]>(`[...document.querySelectorAll('${choices} button')].map(one => one.lastElementChild.textContent)`);
  assert.ok(from.every(text => text.split(" · ").length === 2 && text.includes(String(new Date().getFullYear()))), from[0]);
  await page.click(`${choices} button`);
  await page.wait("document.querySelector('[data-im-draft-objects] .mw-disc-chip')?.firstElementChild.textContent === 'Weekly review'");
});

test("IM-10 a card that could not be read says that, not that something may have been done, and can be read again", { timeout: 150_000 }, async t => {
  const page = await discussion(t, "Release scope");
  await page.viewport(1440, 900);
  await page.click(`${rail} [data-im-add-object]`);
  await page.fill("[data-discussion-object-query]", "Release scope");
  await page.wait("document.querySelector('[data-im-object-choices] button')", { timeoutMs: 20_000 });
  await page.click("[data-im-object-choices] button");
  await page.command("Network.enable");
  await page.command("Network.setBlockedURLs", { urls: ["*/surfaces"] });
  await page.click("[data-discussion-dock-send]");
  const card = `${side} [data-im-object-part=message]`, said = `document.querySelectorAll('${rail} [data-im-object-error]')`;
  await page.wait(`${said}.length`, { timeoutMs: 20_000 });
  assert.deepEqual(await page.evaluate(`[${said}.length, ${said}[0].textContent.includes(t.text('workbench.discussion.objects-unread')), ${said}[0].textContent.includes(t.text('common.request-client.we-can-t-tell-whether-finished-refresh-page')), document.querySelector('${card}').textContent]`),
    [1, true, false, ""]);
  await page.command("Network.setBlockedURLs", { urls: [] });
  await page.click(`${rail} [data-im-object-error] button`);
  await page.wait(`!${said}.length && document.querySelector('${card}').textContent.includes('Release scope')`, { timeoutMs: 20_000 });
});

test("IM-02 someone who is asked whether to leave and stays still sees what comes in", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await live(page);
  await page.evaluate("dispatchEvent(new Event('beforeunload', { cancelable: true }))");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'still here?'}}).then(() => {})");
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('still here?')`);
});

test("IM-01 at the bottom of a narrow window the name is asked for in view, over folded messages and lists alike, and a service that is away is not mistaken for it", { timeout: 120_000 }, async t => {
  const page = await discussion(t, undefined, [], { named: false });
  await page.viewport(390, 780);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  const name = "[data-discussion-name-form] input", told = "document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.name-first')";
  await page.wait(`document.querySelector('${name}').checkVisibility()`);
  await page.click("[data-assistant-side-toggle]");
  await page.click("[data-discussion-side] [data-discussion-new-topic]");
  await page.wait(`document.activeElement.matches('${name}') && ${told}`);
  await pointOf(page, name);
  await pointOf(page, "[data-discussion-status]");

  await page.click("[data-assistant-panel-close]");
  await page.wait(`!document.querySelector('${name}').checkVisibility()`);
  await page.evaluate("document.querySelector('[data-discussion-status]').textContent = ''");
  await page.fill(bottomInput, "good morning");
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`document.activeElement.matches('${name}') && ${told}`);
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "good morning");

  await page.evaluate("globalThis.imRequest = molisWorkRequest; globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path === '/im/api/session') throw Error('service away'); return imRequest(path, options); }, imRequest)");
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait("document.querySelector('[data-discussion-status]').textContent.includes('service away') && document.querySelector('[data-discussion-status] button')");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click("[data-discussion-status] button");
  await page.wait("document.querySelector('[data-discussion-status]').hidden");

  await page.fill(name, "Lee");
  await page.click("[data-discussion-name-form] button");
  await page.wait("molisWorkDiscussion.memberCount() === 1");
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "good morning");
});

test("IM-08 IM-11 answering or going to the newest where a source is looked at still leads back to the conclusion that waits", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const { asked, topic, tested } = await decided(page, kim);
  const since = kim.say(numbered("since then", 30), topic);
  await page.evaluate(`imRequest(roomPath + '/read', {body:{client_id:crypto.randomUUID(),message_id:'${since.at(-1)}'}}).then(() => {})`);
  const quoting = await page.evaluate<string>(`imRequest(roomPath + '/threads/${topic}/messages', {body:{client_id:crypto.randomUUID(),body:'about that',quote_id:'${tested}'}}).then(r => r.message.id)`);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(said(side, quoting));
  // Begun after following something, with the newest message asked for in between: a source leads away from here, and back to here.
  await act(page, quoting, "open-quote");
  await page.wait(`${highlighted(side)} === '${tested}'`);
  await write(page, tested, "Desktop ships Friday.");
  await page.click("[data-discussion-dock-latest]");
  await page.wait(`${backTo(rail)}.hidden`);
  await page.evaluate(`${tick(rail, asked)}.click()`);
  await page.evaluate(`document.querySelector('${rail} [data-discussion-act="note-source-${asked}"]').click()`);
  await page.wait(`!molisWorkDiscussion.target().threadId && ${highlighted(side)} === '${asked}' && ${backTo(rail)}.checkVisibility()`);
  await page.fill(railInput, "still deciding");
  await page.click("[data-discussion-dock-send]");
  await page.wait(`[...document.querySelectorAll('${side} > [data-message]')].at(-1).textContent.includes('still deciding')`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.querySelector('${rail} ${noteText}')?.value === 'Desktop ships Friday.' && ${backTo(rail)}.hidden`);
});

test("IM-12 on the list of projects another one chosen puts the discussion of the last away: what is written next goes to neither by mistake", { timeout: 120_000 }, async t => {
  const page = await discussion(t), f = homes.get(page)!, first = await page.evaluate<string>("document.body.dataset.projectId");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'only for the first project'}})");
  await page.evaluate("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'A topic of the first',body:'in it'}})");
  const { project_id: second } = await f.project("Second");
  const said = (project: string) => page.evaluate<string[]>(`(async () => { const { room } = await molisWorkRequest('/im/api/projects/${project}/room', {body:{}}); return (await molisWorkRequest('/im/api/rooms/' + room.id + '/messages?limit=50')).messages.map(m => m.body); })()`);
  await page.viewport(1440, 900);
  await page.command("Page.navigate", { url: f.origin + "/" });
  await page.wait("document.querySelector('.chooser')?.dataset.selected && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  const chosen = (project: string) => page.wait(`document.body.dataset.projectId === '${project}'`);
  const space = (project: string) => `[data-assistant-send-to]:popover-open [data-space="${project}"]`;
  await chosen(first);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  await page.wait(`document.querySelector('${bottom} > [data-message]')?.textContent.includes('only for the first project')`);
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "half an answer" });
  assert.equal(await page.evaluate("document.querySelector('[data-assistant-composer] [data-composer-add]')"), null, "nothing is offered that this page cannot open");
  await page.click("[data-assistant-composer] [data-composer-receiver]");
  await page.click(space(second));
  await chosen(second);
  await page.wait(`document.querySelector('[data-assistant-island]').dataset.receiver !== 'discussion' && !document.querySelector('${bottom}').checkVisibility()`);
  // Who it can be sent to is this project's too.
  await page.click("[data-assistant-composer] [data-composer-add]");
  await page.click("[data-assistant-composer] [data-composer-control=to]");
  const places = "[data-assistant-send-to]:popover-open [data-discussion-target]";
  await page.wait(`document.querySelector('${places}')`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${places}')].map(one => one.dataset.discussionTarget)`), [""]);
  await page.click(places);
  await page.wait(`document.querySelector('${bottom}').checkVisibility() && document.querySelector('[data-discussion-empty]').checkVisibility()`);
  assert.equal(await page.evaluate(`document.querySelector('${bottomInput}').value`), "");
  assert.deepEqual(await page.evaluate(`[document.querySelector('${bottomInput}').placeholder, document.querySelector('[data-discussion-empty]').textContent, document.querySelector('[data-composer-receiver]').textContent].map(words => words.includes('Second'))`), [true, true, true], "nor is the project it goes to left out");
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "for the second" });
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`document.querySelector('${bottom} > [data-message]')?.textContent.includes('for the second')`);
  assert.deepEqual([await said(first), await said(second)], [["only for the first project"], ["for the second"]]);
  await page.click("[data-assistant-composer] [data-composer-receiver]");
  await page.click(space(first));
  await chosen(first);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  await page.wait(`document.querySelector('${bottomInput}').value === 'half an answer'`);
});

test("IM-06 a message that did not go out is said over the page once the box is the assistant's again, and leads back to it", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  await returnToBottom(page);
  await page.evaluate(hold("refused"));
  await page.click(bottomInput);
  await page.command("Input.insertText", { text: "the date moved" });
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait(`document.querySelector('${bottomInput}').value === ''`);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { ask: true } }))");
  await page.wait("document.querySelector('[data-assistant-island]').dataset.receiver !== 'discussion'");
  await page.evaluate("gate.resolve()");
  await page.wait("[...document.querySelectorAll('.mw-toast')].some(one => one.textContent.includes(t.text('workbench.discussion.elsewhere-not-sent', { topic: molisWorkDiscussion.activeTitle() })))");
  assert.notEqual(await page.evaluate("document.querySelector('[data-assistant-island]').dataset.receiver"), "discussion", "the box is not taken back");
  await page.click(".mw-toast__action");
  await page.wait(`document.querySelector('[data-assistant-island]').dataset.receiver === 'discussion' && document.querySelector('${bottomInput}').value === 'the date moved'`);
});

test("IM-08 a topic is found by its name before anyone has written in it, and leads back to what was found", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1440, 900);
  const topic = await page.evaluate<string>("(async () => { const { message } = await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'who has a phone?'}}); return (await imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Mobile retest',source_message_id:message.id}})).thread.id; })()");
  await reload(page);
  await page.click("[data-discussion-dock-topics-toggle]");
  await page.fill("[data-discussion-dock-search]", "mobile RETEST");
  const found = `[data-discussion-dock-search-results] [data-discussion-topic-result="${topic}"]`;
  await page.wait(`document.querySelector('${found}')?.checkVisibility() && !document.querySelector('[data-discussion-dock-search-results] .mw-disc-empty')`);
  await page.click(found);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${backTo(rail)}.checkVisibility()`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`document.activeElement.matches('${found}[aria-current=true]')`);
  await press(page, "Escape");
  await page.wait(`!molisWorkDiscussion.target().threadId && ${backTo(rail)}.hidden`);
});

test("IM-03 while the lists are folded their button says that another conversation has something new, and no longer once it is read", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const topic = await page.evaluate<string>("imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Retest',body:'mine'}}).then(r => r.thread.id)");
  await reload(page);
  // What is drawn on the button, and what it is said to be.
  const mark = (button: string) => page.evaluate<[string, string | null]>(`(node => [getComputedStyle(node, '::after').content, document.getElementById(node.getAttribute('aria-describedby') ?? '')?.textContent ?? null])(document.querySelector('${button}'))`);
  const right = "[data-discussion-dock-topics-toggle]", under = "[data-assistant-side-toggle]", marked = (button: string) => `document.querySelector('${button}').hasAttribute('data-discussion-elsewhere')`;
  const words = await page.evaluate<string>("t.text('workbench.discussion.unread-elsewhere')"), none = ["none", null];
  assert.deepEqual(await mark(right), none);
  // Something new where the person is, is said among the messages.
  const here = kim.say(numbered("here", 30));
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 30 && molisWorkDiscussion.unread()[''] > 0`);
  assert.deepEqual(await mark(right), none);
  kim.say(["there"], topic);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(marked(right));
  assert.deepEqual(await mark(right), ['""', words]);
  // Open, the lists say themselves which one it is.
  await page.click(right);
  assert.equal((await mark(right))[0], "none");
  assert.ok(await page.evaluate(`document.querySelector('[data-discussion-dock-topics] [data-discussion-topic="${topic}"] [data-discussion-unread-dot]').checkVisibility()`));
  await page.click(right);
  assert.equal((await mark(right))[0], '""');

  await page.click("[data-discussion-dock-latest]");
  await readsTo(kim, here.at(-1)!, "and here to the end");
  // Spread over the page, the panel has a button of its own, put there and taken away with that.
  const spread = "[data-assistant-info-toggle]", folded = async () => {
    if (await page.evaluate(`document.querySelector('${spread}').getAttribute('aria-expanded') === 'true'`)) await page.click(spread);
  };
  await returnToBottom(page);
  await page.click("[data-assistant-expand]");
  await page.wait(`document.querySelector('${spread}')?.checkVisibility()`);
  await folded();
  assert.deepEqual(await mark(spread), ['""', words]);
  await page.click("[data-assistant-retract]");
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}')`);
  await page.wait(`!molisWorkDiscussion.unread()['${topic}']`);
  await page.evaluate("molisWorkDiscussion.openInBottom('')");
  await page.click("[data-assistant-expand]");
  await page.wait(`document.querySelector('${spread}')?.checkVisibility()`);
  await folded();
  assert.deepEqual(await mark(spread), none);
  await page.click("[data-assistant-retract]");
  await page.evaluate("molisWorkDiscussion.dockRight()");
  kim.say(["there, later"], topic);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.wait(marked(right));

  await page.viewport(390, 844);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  await page.wait(`document.querySelector('${under}').checkVisibility() && ${marked(under)} && !${marked(right)}`);
  assert.deepEqual(await mark(under), ['""', words]);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}')`);
  await page.wait(`document.querySelector('${bottom}').textContent.includes('there, later')`);
  await page.wait(`!molisWorkDiscussion.unread()['${topic}'] && !${marked(under)}`);
  // From the topic, the main discussion is the other one.
  kim.say(["here again"]);
  await page.evaluate(`molisWorkDiscussion.openInBottom('${topic}')`);
  await page.wait(marked(under));
  await page.evaluate("molisWorkDiscussion.openInBottom('')");
  await page.wait(`!${marked(under)}`);
  assert.deepEqual(await mark(under), none);
  // Turned to the assistant, the button is the assistant's.
  kim.say(["there again"], topic);
  await page.evaluate("molisWorkDiscussion.openInBottom('')");
  await page.wait(marked(under));
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { ask: true } }))");
  await page.wait(`!${marked(under)}`);
});

test("IM-02 moved to the right, the discussion takes the empty panel along, and leaves one that shows a conversation of the assistant's", { timeout: 120_000 }, async t => {
  const page = await discussion(t), panel = "document.querySelector('[data-assistant-panel]').checkVisibility()";
  await page.viewport(1440, 900);
  const below = () => page.evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))").then(() => page.wait(`document.querySelector('${bottom}').checkVisibility()`));
  await below();
  await page.fill(bottomInput, "half a sentence");
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.wait(`!${panel} && ${dockOpen} && document.activeElement.matches('${railInput}') && document.querySelector('${railInput}').value === 'half a sentence'`);
  assert.notEqual(await page.evaluate("document.querySelector('[data-assistant-island]').dataset.receiver"), "discussion");
  // The caret comes along, also into a box that was there before.
  await below();
  await page.click(bottomInput);
  await page.evaluate(`document.querySelector('${bottomInput}').setSelectionRange(4, 4)`);
  await page.wait("JSON.parse(localStorage.getItem(molisWorkDiscussion.draftKey())).range?.[0] === 4");
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.wait(`document.activeElement.matches('${railInput}')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').selectionStart`), 4);
  // The same from the tool on the right.
  await below();
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' } }))");
  await page.wait(`!${panel} && ${dockOpen}`);

  // A first message to the assistant that is still on its way is something to be seen.
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { ask: true } }))");
  await page.evaluate("(() => { const real = window.fetch; globalThis.answer = Promise.withResolvers(); window.fetch = async (...asked) => { if (String(asked[0].url ?? asked[0]).endsWith('/api/assistant/send')) { window.fetch = real; await answer.promise; } return real(...asked); }; })()");
  await page.fill(bottomInput, "which date is right?");
  await page.click("[data-assistant-composer] [data-composer-send]");
  await page.wait("document.querySelector('[data-assistant-island] [data-posting]')");
  await below();
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.wait(`${dockOpen} && document.querySelector('[data-assistant-island]').dataset.receiver !== 'discussion'`);
  assert.equal(await page.evaluate(panel), true);
  await page.evaluate("answer.resolve()");

  const work = await page.evaluate<string>(`fetch('/projects/' + document.body.dataset.projectId + '/api/assistant/send', {
    method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ text: 'compare the two dates', request_id: crypto.randomUUID(), scope: document.body.dataset.projectId })
  }).then(r => r.json()).then(r => (r.work ?? r.details.work).work_id)`);
  await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: '${work}' } }))`);
  await page.wait(`document.querySelector('[data-assistant-head]')?.dataset.about === '${work}'`);
  await below();
  await page.click("[data-assistant-more]");
  await page.click("[data-discussion-dock-right]");
  await page.wait(`${dockOpen} && document.querySelector('[data-assistant-head]').dataset.about === '${work}'`);
  assert.equal(await page.evaluate(panel), true);
});

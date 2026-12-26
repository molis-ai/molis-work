import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { backTo, below, bottom, bottomInput, bottomNotice, browsers, colleague, connect, discussion, fold, highlighted, homes, loseAnswer, near, noticeButton, pause, pointOf, press, rail, railInput, railNotice, reload, returnToBottom, saveDrafts, side, stepSend, stepTitle, view, wheel } from "./fixtures/discussion-page.js";
import { untilPasses } from "./fixtures/until-passes.js";

test("IM-13 switching languages keeps the same discussion, words and unsent draft at three widths and both themes", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const draft = "还没发出\nまだ送っていません", words = "移动端是否一起发？ / Mobile too? / モバイルも？";
  const [id] = kim.say([words]);
  await page.command("Page.enable");
  await page.viewport(1440, 900);
  await page.evaluate("molisWorkDiscussion.openInSide()");
  await page.fill(railInput, draft);
  await saveDrafts(page);
  const path = await page.evaluate<string>("location.pathname");
  for (const [tag, send] of [["zh", "发送"], ["en", "Send"], ["ja", "送信"]] as const) {
    await page.viewport(1440, 900);
    if (await page.evaluate("document.documentElement.dataset.uiLanguageTag") !== tag) {
      await page.evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/appearance' } }))");
      const pick = `[data-ui-language-options] a[data-ui-language=${tag}]`;
      await page.wait(`document.querySelector('${pick}')?.checkVisibility()`);
      await Promise.all([
        browsers.get(page)!.event("Page.frameNavigated", ({ frame }, session) => session === page.sessionId && !(frame as { parentId?: string }).parentId),
        page.click(pick),
      ]);
      await page.wait(`document.documentElement.dataset.uiLanguageTag === '${tag}' && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
      if (await page.evaluate("document.querySelector('[data-cover-close]')?.checkVisibility()")) await page.click("[data-cover-close]");
    }
    assert.equal(await page.evaluate("location.pathname"), path);
    for (const width of [1440, 1024, 390]) {
      await page.viewport(width, 900);
      await page.evaluate("molisWorkDiscussion.dockRight()");
      await page.wait(`document.querySelector('${railInput}')?.value === ${JSON.stringify(draft)} && document.querySelector('${side} [data-message="${id}"]')?.checkVisibility()`);
      for (const theme of ["light", "dark"]) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
        await page.wait(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
        await Promise.all([pointOf(page, railInput), pointOf(page, "[data-discussion-dock-send]")]);
        const result = await page.evaluate(`(() => {
          const input = document.querySelector('${railInput}'), button = document.querySelector('[data-discussion-dock-send]');
          const within = node => {
            const box = node.getBoundingClientRect();
            return box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1;
          };
          const message = document.querySelector('${side} [data-message="${id}"] .mw-disc-msg-body');
          return [button.textContent.trim(), message.textContent, input.value, within(input), within(button), message.scrollWidth <= message.clientWidth + 1];
        })()`);
        assert.deepEqual(result, [send, words, draft, true, true, true], `${tag} / ${width} / ${theme}`);
      }
    }
  }
});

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
  const choices = "[data-im-object-choices]";
  // Looking has a time limit: on a busy machine it lists those it had time to read, or offers another try. The person looks again.
  await untilPasses(async () => {
    await page.fill("[data-discussion-object-query]", "Weekly review");
    await page.wait(`document.querySelectorAll('${choices} button').length === 8`, { timeoutMs: 10_000 });
  }, { timeout: 60_000 });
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

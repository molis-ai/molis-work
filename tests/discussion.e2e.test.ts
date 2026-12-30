import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pressSideTool } from "./fixtures/workbench-bar.js";
import { act, assistantInput, backTo, browsers, colleague, connect, decided, discussion, highlighted, homes, loseAnswer, near, noteForm, noteSave, noteText, noticeButton, onPhone, pause, pickTopic, pointOf, press, rail, railInput, railNotice, ready, reload, said, saveDrafts, seek, side, tap, view, wheel } from "./fixtures/discussion-page.js";
import { untilPasses } from "./fixtures/until-passes.js";

test("IM-13 switching languages keeps the same discussion, words and unsent draft at three widths and both themes", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const draft = "还没发出\nまだ送っていません", words = "移动端是否一起发？ / Mobile too? / モバイルも？";
  const [id] = kim.say([words]);
  await page.command("Page.enable");
  await page.viewport(1440, 900);
  await page.evaluate("openDiscussion()");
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
      await page.wait(`document.documentElement?.dataset.uiLanguageTag === '${tag}' && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
      if (await page.evaluate("document.querySelector('[data-cover-close]')?.checkVisibility()")) await page.click("[data-cover-close]");
    }
    assert.equal(await page.evaluate("location.pathname"), path);
    for (const width of [1440, 1024, 390]) {
      await page.viewport(width, 900);
      await page.evaluate("openDiscussion()");
      await page.wait(`document.querySelector('${railInput}')?.value === ${JSON.stringify(draft)} && document.querySelector('${side} [data-message="${id}"]')?.checkVisibility()`);
      for (const theme of ["light", "dark"]) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
        await page.wait(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
        await Promise.all([pointOf(page, railInput), pointOf(page, "[data-discussion-send]")]);
        const result = await page.evaluate(`(() => {
          const input = document.querySelector('${railInput}'), button = document.querySelector('[data-discussion-send]');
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

test("IM-13 solo decisions lead back to the original without obscuring names or losing the draft", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.viewport(1180, 840);
  const original = "周一上午九点，八箱样品统一从 B 区 16 号门入场。";
  const decision = "八箱样品周一 9 点从 B 区 16 号门入场。";
  const draft = "我会提前十分钟到。";
  const { source, saved } = await page.evaluate<{ source: string; saved: string }>(`(async () => {
    const { message } = await imRequest(roomPath + "/messages", { body: { client_id: crypto.randomUUID(), body: ${JSON.stringify(original)} } });
    const { message: saved } = await imRequest(roomPath + "/conclusions", { body: { client_id: crypto.randomUUID(), body: ${JSON.stringify(decision)}, open: false, source_ids: [message.id] } });
    return { source: message.id, saved: saved.id };
  })()`);
  await reload(page);
  const jump = `[data-featured="${saved}"] [data-discussion-act="decision-source-${source}"]`;
  await page.wait(`document.querySelector('${jump}')?.checkVisibility() && ${said(side, source)}?.checkVisibility()`);
  assert.deepEqual(await page.evaluate(`(() => {
    const pane = document.querySelector('[data-discussion-pane]'), original = ${said(side, source)};
    const meta = original.querySelector('.mw-disc-msg-head');
    const time = meta.querySelector('.mw-disc-msg-time').getBoundingClientRect(), actions = meta.querySelector('.mw-disc-msg-acts').getBoundingClientRect();
    return [pane.innerText.split(${JSON.stringify(decision)}).length - 1, original.querySelector('.mw-disc-msg-body').innerText,
      meta.querySelector('.mw-disc-msg-author').checkVisibility(), meta.querySelector('.mw-avatar').checkVisibility(),
      time.right <= actions.left, document.querySelector('${jump}').getBoundingClientRect().bottom <= original.getBoundingClientRect().top];
  })()`), [1, original, false, false, true, true]);
  await page.fill(railInput, draft);
  await page.click(jump);
  await page.wait(`${highlighted(side)} === '${source}'`);
  await page.click("[data-discussion-back]");
  await page.wait(`document.activeElement === document.querySelector('${jump}')`);
  await pressSideTool(page, "files");
  await page.wait("document.querySelector('[data-side-body=files]')?.checkVisibility() && !document.querySelector('[data-discussion-pane]').checkVisibility()");
  await pressSideTool(page, "discussion");
  await page.wait(`document.querySelector('${jump}')?.checkVisibility()`);
  assert.equal(await page.evaluate("discussionDraft()"), draft);
});

test("CUI-11: switching to a file does not acknowledge messages the person could not see", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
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
    globalThis.loadingRoom = openDiscussion();
    await started.promise;
  })()`);
  await page.wait("!document.querySelector('[data-side-block=files]').checkVisibility() && document.querySelector('[data-discussion-pane]').checkVisibility()");
  await pressSideTool(page, "files");
  await page.wait("document.querySelector('[data-side-block=files]').checkVisibility() && !document.querySelector('[data-discussion-pane]').checkVisibility()");
  await page.evaluate("hold.resolve(); loadingRoom");
  assert.deepEqual(await page.evaluate("acknowledged"), []);
  await pressSideTool(page, "discussion");
  await page.wait("document.querySelector('[data-discussion-pane]').checkVisibility() && acknowledged.length === 1");
  assert.deepEqual(await page.evaluate("acknowledged"), [await page.evaluate("sourceId")]);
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
  const go = (id: string) => pickTopic(page, id === "main" ? "" : id);
  await go(topic);
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('topic opener')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-quote]').hidden"));
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.fill(railInput, "for the topic");
  await go("main");
  await page.wait(`document.querySelector('${railInput}').value === ${JSON.stringify(words)}`);

  await reload(page);
  const box = `document.querySelector('${railInput}')`, quoted = "document.querySelector('[data-discussion-quote]')";
  await page.wait(`${quoted}.textContent.includes('second question')`);
  assert.equal(await page.evaluate(`${box}.value`), words);
  assert.deepEqual(await page.evaluate(`[${box}.selectionStart, ${box}.selectionEnd]`), [2, 4]);
  await page.evaluate("openDiscussion()");
  await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' } }))`);
  await page.wait(`${box}.checkVisibility()`);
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
  await page.click("[data-discussion-quote-clear]");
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
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'which one?'}}).then(() => openDiscussion())");
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  const offers = `[...${railNotice}.querySelectorAll('button')].map(button => button.textContent)`;
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.draft-only-here'))`);
  assert.deepEqual(await page.evaluate(offers), await page.evaluate("[t.text('common.control.retry')]"));
  await page.fill(railInput, "only here\n第二行");
  await page.wait(`${offers}.join() === [t.text('common.control.retry'), t.text('common.control.copy')].join()`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').hasAttribute('data-draft-kept')`), false);
  await page.evaluate(`[...${railNotice}.querySelectorAll('button')].at(-1).click()`);
  await page.wait("globalThis.copied === 'only here\\n第二行'");
  await page.evaluate("Storage.prototype.setItem = setItem");
  await page.evaluate(`${railNotice}.querySelector('button').click()`);
  await page.wait(`${railNotice}.hidden && document.querySelector('${railInput}').hasAttribute('data-draft-kept')`);
});

test("IM-04 what was written in a project deleted since goes as the next page opens; this project's stays, and that of another one still there", { timeout: 90_000 }, async t => {
  const page = await discussion(t), { project_id: other } = await homes.get(page)!.project("Second"), D = "molis.discussion.draft:";
  const mine = await page.evaluate<string>("molisWorkDiscussion.intake.drafts.draftKey()"), kept = [mine, D + other + ":main"], gone = [D + "p-deleted:main", D + "p-deleted:main:sent:message:me"];
  await page.evaluate(`${JSON.stringify([...kept, ...gone])}.forEach(key => localStorage.setItem(key, JSON.stringify({ text: 'half a sentence' })))`);
  await reload(page);
  await page.wait(`${JSON.stringify(gone)}.every(key => localStorage.getItem(key) === null)`);
  assert.deepEqual(await page.evaluate(`${JSON.stringify(kept)}.map(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.text)`), ["half a sentence", "half a sentence"]);
});

test("IM-12 an answer that arrives after the person changed project touches nothing there, and is settled on return", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  const first = await page.evaluate<string>("document.body.dataset.projectId"), other = await homes.get(page)!.project("Other");
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.posted = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.endsWith('/messages') && options?.body) { posted.push(path); await gate.promise; throw Error('lost'); }
    return answer;
  }, imRequest)`);
  await page.fill(railInput, "for the first project");
  await page.click("[data-discussion-send]");
  await page.wait("posted.length === 1");
  const enter = (id: string) => page.evaluate(`document.body.dataset.projectId = '${id}'; openDiscussion()`);
  await enter(other.project_id);
  await page.fill(railInput, "for the other");
  await page.evaluate("gate.resolve()");
  await page.evaluate("new Promise(resolve => setTimeout(resolve, 100))");
  assert.ok(await page.evaluate(`${railNotice}.hidden`));
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-status]').textContent"), "");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "for the other");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await enter(first);
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('for the first project') && !${railNotice}.querySelector('button')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  assert.deepEqual(await page.evaluate("readMessages()"), ["for the first project"]);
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
  const input = "[data-discussion-input]";
  await page.fill(input, "confirmed");
  await page.click("[data-discussion-send]");
  await page.wait("document.querySelector('[data-discussion-status] button')");
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-input]').value"), "");
  assert.equal(await page.evaluate("discussionDraft()"), "");
  await page.click("[data-discussion-status] button");
  await page.wait("document.querySelector('[data-discussion-messages] [data-message]')");
  assert.deepEqual(await page.evaluate("readMessages()"), ["confirmed"]);

  const send = async () => { await page.fill(input, "same content"); await page.click("[data-discussion-send]"); };
  const rows = (count: number) => page.wait(`document.querySelectorAll('[data-discussion-messages] [data-message]').length === ${count} && ${railNotice}.hidden`);
  // The answer went missing: it is asked for once more by itself, and nothing is left to do.
  await send();
  await page.wait("writes.length === 3");
  await rows(2);
  await send();
  await rows(3);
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
    await molisWorkDiscussion.openThread(thread.id);
    await openDiscussion();
  })()`);
  const latest = "[data-discussion-latest]";
  const jump = "[data-discussion-jump-source]";
  const stream = "document.querySelector('[data-discussion-messages]')";
  await page.click(jump);
  await page.wait(`${stream}.querySelector('[data-highlight=true]')?.dataset.message === sourceId`);
  assert.ok(await page.evaluate(`(() => {
    const box = ${stream}.getBoundingClientRect(), row = ${stream}.querySelector('[data-message]').getBoundingClientRect();
    return row.top >= box.top && row.bottom <= box.bottom;
  })()`));
  await page.evaluate("openDiscussion()");
  assert.ok(await page.evaluate(`${stream}.querySelector('[data-message]').dataset.message === sourceId`));
  await page.click(latest);
  await page.wait(`${stream}.querySelectorAll('[data-message]').length === 50 && ${stream}.lastElementChild.textContent.includes('following 100')`);

  // A late history request cannot overwrite the topic selected in the meantime.
  await page.evaluate(`(async () => {
    await molisWorkDiscussion.openThread(topicId);
    await openDiscussion();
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
  await page.evaluate("molisWorkDiscussion.openThread(topicId)");
  await page.evaluate("releaseHistory()");
  await page.wait("globalThis.returnedHistory");
  assert.ok(await page.evaluate(`molisWorkDiscussion.target().threadId === topicId && !${stream}.querySelector('[data-highlight]')`));

  await page.evaluate(`(async () => {
    await openDiscussion();
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      const result = await imRequest(path, options);
      if (path.includes('&before=')) result.messages = result.messages.filter(m => m.id !== sourceId);
      return result;
    }, imRequest);
  })()`);
  await page.click(jump);
  await page.wait("document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.message-unavailable')");
  assert.equal(await page.evaluate(`${stream}.querySelectorAll('[data-message]').length`), 50);
});

test("Discussion search selects a hit, pages, retries, and ignores a superseded query", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`(async () => {
    for (let i=0; i<=50; i++) {
      const body = i <= 12 ? 'needle ' + i : 'filler ' + i;
      const {message} = await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body}});
      if (!i) globalThis.oldest = message.id;
    }
    await openDiscussion();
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
  await page.wait("document.querySelectorAll('[data-discussion-messages] [data-message]').length === 50");
  const input = "[data-discussion-search]", results = "[data-discussion-search-results]";
  await page.click("[data-discussion-find]");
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
  await page.wait("document.querySelector('[data-discussion-messages] [data-highlight=true]')?.dataset.message === oldest");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-drawer]').hidden"));

  await seek(page, "needle 0");
  await page.wait("document.querySelector('[data-discussion-search-results] button')");
  await page.click("[data-discussion-search-results] button");
  await page.wait("document.querySelector('[data-discussion-messages] [data-highlight=true]')?.dataset.message === oldest");
  await seek(page, "nonexistent");
  await page.wait("document.querySelector('[data-discussion-search-results] .mw-disc-empty')");
  await seek(page, "");
  await page.wait("document.querySelector('[data-discussion-search-results]').hidden");
});

test("An acknowledgement arriving after search navigation preserves history and subsequent typing", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`(async () => {
    const post = body => imRequest(roomPath + '/messages', {body:{body,client_id:crypto.randomUUID()}});
    globalThis.firstId = (await post('first message')).message.id;
    for (let n=1; n<=51; n++) await post('after ' + n);
    await openDiscussion();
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
  await page.fill(railInput, "committed");
  await page.click("[data-discussion-send]");
  await page.wait("!!globalThis.releaseAck");
  await page.fill(railInput, "continued typing");
  await seek(page, "first message");
  await page.wait("document.querySelector('[data-discussion-search-results] button')");
  await page.click("[data-discussion-search-results] button");
  const stream = "document.querySelector('[data-discussion-messages]')";
  await page.wait(`${stream}.querySelector('[data-highlight]')?.dataset.message === firstId`);
  await page.evaluate("releaseAck()");
  await page.wait("globalThis.readAfterAck");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "continued typing");
  assert.ok(await page.evaluate(`(() => {
    const box = ${stream}.getBoundingClientRect(), row = ${stream}.querySelector('[data-message="' + firstId + '"]').getBoundingClientRect();
    return row.top >= box.top - 1 && row.bottom <= box.bottom + 1 && !document.querySelector('[data-discussion-latest]').hidden;
  })()`), "still at the message they went to");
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
    await page.wait(`!window.beforeReload && globalThis.molisWorkDiscussion && ${ready}`);
    await page.evaluate("openDiscussion()");
    await connect(page);
  };
  await reload();
  const draft = "document.querySelector('[data-im-draft-objects]')";
  await page.wait(`${draft}.textContent.includes('Spring field study') && !${draft}.hidden`, { timeoutMs: 20_000 });
  await page.fill(railInput, "Review the goal");
  await page.evaluate(`(async () => {
    const {thread} = await imRequest(roomPath + '/threads', {body:{client_id:crypto.randomUUID(),title:'Trip',body:'where to meet'}});
    globalThis.trip = thread.id;
    await molisWorkDiscussion.openThread(trip);
  })()`);
  assert.ok(await page.evaluate(`${draft}.hidden`), "objects stay with the original topic");
  await page.evaluate("molisWorkDiscussion.openThread()");
  await page.evaluate("openDiscussion()");
  await reload();
  assert.equal(await page.evaluate("discussionDraft()"), "Review the goal");
  assert.ok(await page.evaluate(`!${draft}.hidden`));
  await page.evaluate(`(async () => {
    const topic = molisWorkDiscussion.intake.state.threads.find(t => t.title === "Trip");
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      const result = await imRequest(path, options);
      return path === roomPath + "/read" && !options?.body ? { ...result, unread:{[topic.id]:true} } : result;
    }, imRequest);
    await openDiscussion();
  })()`);
  await page.click("[data-discussion-topics-toggle]");
  assert.ok(await page.evaluate(`(() => {
    const button = document.querySelector('[data-discussion-topics] [data-unread]');
    return button.textContent.includes("Trip") && getComputedStyle(button).fontWeight === "600" &&
      button.querySelector(".mw-sr-only").textContent === t.text("common.presentation.state.unread");
  })()`));
  await page.click("[data-discussion-topics] [data-unread]");
  await page.wait("molisWorkDiscussion.activeTitle() === 'Trip' && !Object.values(molisWorkDiscussion.intake.state.unread).some(Boolean)");
  assert.ok(await page.evaluate("!document.querySelector('[data-discussion-topics] [data-unread]')"), "the read receipt clears the visible and spoken marker");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await pickTopic(page, "");
  await page.wait("!molisWorkDiscussion.target().threadId && !document.querySelector('[data-im-draft-objects]').hidden");
  await page.click("[data-discussion-topics-toggle]");
  await page.click("[data-discussion-send]");
  const card = "document.querySelector('[data-discussion-messages] [data-message] [data-im-object-part=message]')";
  await page.wait(`${card}?.textContent.includes('Spring field study')`, { timeoutMs: 20_000 });
  assert.equal(await page.evaluate("discussionDraft()"), "");
  assert.ok(await page.evaluate(`${draft}.hidden`));
  await reload();
  await page.wait(`${card}?.textContent.includes('Spring field study')`, { timeoutMs: 20_000 });
  assert.equal(await page.evaluate("readMessages().then(rows => rows.filter(text => text === 'Review the goal').length)"), 1);
  assert.ok(await page.evaluate(`${draft}.hidden`));
  for (const width of [320, 390, 480, 600]) {
    const layout = await page.evaluate<number[]>(`(() => {
      const dock = document.querySelector("[data-discussion-pane]");
      dock.style.width = "${width}px";
      return [dock, dock.closest("[data-side-block]").querySelector("header"), dock.querySelector("[data-discussion-messages]"), dock.querySelector("form[data-discussion-form]")].map(n => n.scrollWidth - n.clientWidth)
        .concat([...dock.querySelectorAll(".mw-btn--primary")].filter(one => one.checkVisibility()).length === 1 ? 0 : 100);
    })()`);
    assert.ok(layout.every(n => n <= 1), "dock " + width + "px " + layout);
  }
});

test("IM-09 opening an object from the discussion and folding the discussion meanwhile keep the line being read and the reply being written", { timeout: 120_000 }, async t => {
  const page = await discussion(t, "Release scope");
  await page.viewport(1440, 900);
  await page.evaluate("openDiscussion()");
  await page.click("[data-im-add-object]");
  await page.fill("[data-discussion-object-query]", "Release scope");
  await page.wait("document.querySelector('[data-im-object-choices] button')", { timeoutMs: 20_000 });
  await page.click("[data-im-object-choices] button");
  await page.click("[data-discussion-send]");
  const card = `document.querySelector('${side} [data-im-object-part=message]')`;
  await page.wait(`${card}?.textContent.includes('Release scope')`, { timeoutMs: 20_000 });
  await page.evaluate(`(async () => { for (let i = 1; i <= 20; i++) await imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'line ' + i}}); await openDiscussion(); })()`);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 21`);
  await page.fill(railInput, "half a reply");
  await wheel(page, side, -5000);
  const opener = `${card}.querySelector('[data-presentation-action$=":open"]')`;
  await page.wait(`${card} && ${opener}`, { timeoutMs: 20_000 });
  const before = await view(page, side);
  assert.equal(await page.evaluate("document.querySelector('iframe:is([title=Goals],[title=目标])')"), null);
  await page.evaluate(`(window.sameWindow = true, ${opener}.click())`);
  await page.wait("[...document.querySelectorAll('[role=tab][aria-selected=true]')].some(n => n.textContent.includes('Release scope')) && document.querySelector('iframe:is([title=Goals],[title=目标])')?.checkVisibility()", { timeoutMs: 20_000 });
  assert.ok(await page.evaluate("window.sameWindow === true"), "the original opens beside the discussion, in this window");
  await pressSideTool(page, "discussion");
  await page.wait(`!document.querySelector('${side}').checkVisibility()`);
  await pressSideTool(page, "discussion");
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
  await page.click("[data-discussion-jump-source]");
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
  await page.click("[data-discussion-topics-toggle]");
  await page.evaluate(`document.querySelector('[data-discussion-topics] [data-discussion-topic="${first}"]').click()`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${first}' && ${backTo(rail)}.hidden`);

  await page.evaluate("molisWorkDiscussion.openThread()");
  await seek(page, "same words");
  await page.wait("document.querySelectorAll('[data-discussion-search-results] [data-discussion-result]').length >= 4");
  await page.evaluate(`document.querySelector('[data-discussion-search-results] [data-discussion-result="${reply}"]').click()`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${second}' && ${highlighted(side)} === '${reply}' && !${backTo(rail)}.hidden`);
  if (await page.evaluate(`${backTo(rail)}.textContent.trim() === t.text('workbench.discussion.back-results')`)) {
    await page.click(`${rail} [data-discussion-back]`);
    await page.wait(`document.activeElement?.dataset.discussionResult === '${reply}'`);
    await page.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true}))");
  } else await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`!molisWorkDiscussion.target().threadId && ${backTo(rail)}.hidden`);
});

test("the first words of a new space wait while the input's own draft cannot be read, and are put in once it can", { timeout: 90_000 }, async t => {
  const page = await discussion(t), box = `document.querySelector('${assistantInput}')`;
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
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.not-sent')) && ${railNotice}.textContent.includes(t.text('workbench.discussion.objects-only'))`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${rail}${noticeButton}')].map(n => n.textContent)`),
    await page.evaluate("[t.text('workbench.discussion.send-again'), t.text('workbench.discussion.discard')]"));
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
  const stream = side, empty = "[data-discussion-empty]";
  for (const [url, words] of [[here, "said before"], [f.origin + "/projects/" + project_id + "/", ""]] as const) {
    await page.command("Page.navigate", { url: "about:blank" });
    await page.command("Page.navigate", { url });
    await page.wait(`location.href.startsWith(${JSON.stringify(url)}) && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
    await page.wait(`document.querySelector('${stream}').checkVisibility() || void openDiscussion()`);
    assert.deepEqual(await page.evaluate(`[document.querySelector('${empty}').checkVisibility(), getComputedStyle(document.querySelector('${stream}'), '::before').content]`),
      [false, JSON.stringify(await page.evaluate<string>("t.text('workbench.discussion.reading')"))]);
    await page.evaluate("release()");
    await page.wait(words ? `document.querySelector('${stream} > [data-message]')?.textContent.includes('${words}')` : `document.querySelector('${empty}').checkVisibility()`);
    assert.deepEqual(await page.evaluate(`[document.querySelector('${empty}').checkVisibility(), document.querySelector('${stream}').getAttribute('aria-busy')]`), [!words, "false"]);
  }
});

test("IM-13 with a phone turned sideways the words of a conclusion stay in view, and what finishes it is at most a scroll away", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const { asked, agreed, topic } = await decided(page, kim);
  await onPhone(page);
  await page.command("Emulation.setDeviceMetricsOverride", { width: 852, height: 393, mobile: true, deviceScaleFactor: 2 });
  const whole = (place: string, inner: string) => page.wait(`(() => {
    const [box, ...around] = ['${place} ${inner}', '${place} [data-discussion-note]', '${place}'].map(part => document.querySelector(part).getBoundingClientRect());
    return box.height > 0 && around.every(edge => box.top >= edge.top - 1 && box.bottom <= Math.min(edge.bottom, innerHeight) + 1);
  })()`);
  const reach = async (inner: string) => {
    await page.evaluate(`document.querySelector('${rail} ${inner}').scrollIntoView({ block: 'nearest' })`);
    await whole(rail, inner);
  };
  await page.evaluate("openDiscussion()");
  await page.wait(`${said(side, asked)}?.checkVisibility()`);
  await act(page, asked, "note");
  await pointOf(page, `${rail} ${noteText}`);
  await whole(rail, noteText);
  await page.command("Input.insertText", { text: "Mobile waits." });
  await reach(noteSave);
  assert.ok(await page.evaluate<number>(`document.querySelector('${side}').clientHeight`) >= 32, "a line of what it is about stays");
  // Why it was not saved is said under that, and leaves the way to try again where it is.
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.endsWith('/conclusions') && options?.body) throw Object.assign(Error('not taken'), { status: 422, code: 'im.invalid' }); return imRequest(path, options); }, imRequest)");
  const refused = async () => {
    await tap(page, `${rail} ${noteSave}`);
    await page.wait(`document.querySelector('${rail} ${noteForm} .mw-disc-step-status.is-error')?.textContent`);
    await reach(`${noteForm} .mw-disc-step-status`);
    await reach(noteSave);
  };
  await refused();
  // In a topic what it was started from can be ticked too, and the one left behind is told of. With all that the words are in view, what
  // finishes it is under them, and so is why it was not saved.
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(`${said(side, agreed)}?.checkVisibility()`);
  await act(page, agreed, "note");
  await pointOf(page, `${rail} ${noteText}`);
  assert.ok(await page.evaluate(`document.querySelector('${rail} [data-discussion-notices] button')?.checkVisibility()`));
  await whole(rail, noteText);
  await reach(noteSave);
  await page.evaluate(`document.querySelector('${rail} ${noteText}').scrollIntoView({ block: 'nearest' })`);
  const contextInView = () => page.wait(`(() => {
    const stream = document.querySelector('${side}'), messages = stream.getBoundingClientRect();
    const pane = document.querySelector('${rail}').getBoundingClientRect();
    const top = Math.max(0, pane.top, messages.top), bottom = Math.min(innerHeight, pane.bottom, messages.bottom);
    return bottom - top >= 24 && stream.contains(document.elementFromPoint(messages.left + messages.width / 2, (top + bottom) / 2));
  })()`);
  await whole(rail, noteText);
  await contextInView();
  // A sliver of the author's name alone gives no context for the conclusion.
  await page.wait(`(() => {
    const stream = document.querySelector('${side}').getBoundingClientRect();
    const pane = document.querySelector('${rail}').getBoundingClientRect();
    const words = ${said(side, agreed)}.querySelector('.mw-disc-msg-body');
    const line = words.getBoundingClientRect();
    return words.textContent.includes("Desktop first, then.") && line.top >= Math.max(0, pane.top, stream.top) - 1
      && line.bottom <= Math.min(innerHeight, pane.bottom, stream.bottom) + 1
      && words.contains(document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2));
  })()`);
  await page.evaluate(`document.querySelector('${rail} [data-discussion-source] [data-discussion-tick]').scrollIntoView({ block: 'nearest' })`);
  await pointOf(page, `${rail} [data-discussion-source] [data-discussion-tick]`);
  await page.command("Input.insertText", { text: "Desktop ships Friday." });
  // Turned upright and back while they write, it is still the words that are in view.
  for (const [width, height] of [[390, 844], [852, 393]]) {
    await page.command("Emulation.setDeviceMetricsOverride", { width, height, mobile: true, deviceScaleFactor: 2 });
    await page.wait(`innerWidth === ${width}`);
    await whole(rail, noteText);
    assert.equal(await page.evaluate(`document.querySelector('${rail} ${noteText}').value`), "Desktop ships Friday.");
    if (width === 852) await contextInView();
  }
  await page.evaluate(`document.querySelector('${rail} ${noteSave}').scrollIntoView({ block: 'nearest' })`);
  await refused();
  const errorText = `document.querySelector('${rail} ${noteForm} .mw-disc-step-status.is-error')?.textContent`;
  const reason = await page.evaluate<string>(errorText);
  assert.ok(reason.trim());
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.evaluate("openDiscussion()");
  await pointOf(page, `${rail} ${noteText}`);
  await whole(rail, noteText);
  await contextInView();
  assert.deepEqual(await page.evaluate(`[document.querySelector('${rail} ${noteText}').value, ${errorText}, document.querySelector('${rail} ${noteSave}').disabled]`),
    ["Desktop ships Friday.", reason, false], "the rejected draft and reason are still here, ready to retry");
  await page.evaluate(`document.querySelector('${rail} ${noteSave}').scrollIntoView({ block: 'nearest' })`);
  await tap(page, `${rail} ${noteSave}`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && document.querySelector('${side}').textContent.includes('Desktop ships Friday.') && !document.querySelector('${noteForm}')`);
});

test("IM-01 before there is a name whatever is tried leads to where it is asked for, and then to the words already written", { timeout: 90_000 }, async t => {
  const page = await discussion(t, undefined, [], { named: false });
  await page.viewport(1440, 900);
  const name = "[data-discussion-name-form] input", asked = `document.activeElement.matches('${name}') && document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.name-first')`;
  const elsewhere = () => page.evaluate("document.querySelector('[data-discussion-status]').textContent = '', document.activeElement.blur()");
  await page.fill(railInput, "good morning");
  await page.click("[data-discussion-send]");
  await page.wait(asked);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "good morning");
  await elsewhere();
  await page.click("[data-im-add-object]");
  await page.wait(asked);
  await elsewhere();
  await page.click("[data-discussion-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(asked);
  await page.command("Input.insertText", { text: "Lee" });
  // Given while the service is away, the name waits behind the way to try again, and that is where the keyboard is.
  await page.evaluate("globalThis.imRequest = molisWorkRequest; globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path === '/im/api/session') throw Error('service away'); return imRequest(path, options); }, imRequest)");
  await press(page, "Enter");
  await page.wait("document.activeElement.closest('[data-discussion-status]')");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await press(page, "Enter");
  await page.wait(`document.querySelector('${name}').checkVisibility() && document.querySelector('${name}').value === 'Lee'`);
  await page.click(name);
  await press(page, "Enter");
  await page.wait(`${ready} && document.activeElement.matches('${railInput}')`);
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-status]').textContent"), "");
  await press(page, "Enter");
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('good morning')`);
});

test("IM-01 a message says the day it was written unless that is today, and does so once the day is over", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), before = new Date(Date.now() - 3 * 24 * 3600_000), now = new Date();
  const [old] = kim.say(["three days ago"], null, before), [today, again] = kim.say(["just now", "more from Kim"], null, now);
  await page.evaluate("openDiscussion()");
  const shown = (id: string) => `document.querySelector('${side} > [data-message="${id}"] .mw-disc-msg-time')?.textContent`;
  await page.wait(`${shown(today!)} === format.date('${now.toISOString()}', 'time')`);
  assert.ok(await page.evaluate(`${shown(old!)} === format.date('${before.toISOString()}', 'datetime')`));
  const next = `${side} > [data-message="${again}"]`;
  await page.wait(`document.querySelector('${next}')?.checkVisibility()`);
  assert.deepEqual(await page.evaluate(`(() => {
    const row = document.querySelector('${next}');
    return [row.querySelector('.mw-disc-msg-time').checkVisibility(), row.querySelector('[data-discussion-act=more]').offsetHeight,
      row.querySelector('.mw-disc-msg-body').innerText, document.querySelector('${side} > [data-message="${today}"] .mw-disc-msg-time').checkVisibility()];
  })()`), [false, 28, "more from Kim", true]);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.mw-disc-write > .mw-btn')].filter(el => el.checkVisibility()).map(el => el.offsetHeight)"), [28, 28]);
  await page.click(next + " [data-discussion-act=more]");
  await page.wait(`document.querySelector('${next} .notice-menu')?.checkVisibility()`);
  await press(page, "Escape");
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
  await page.click("[data-discussion-send]");
  const card = `${side} [data-im-object-part=message]`, said = `document.querySelectorAll('${rail} [data-im-object-error]')`;
  await page.wait(`${said}.length`, { timeoutMs: 20_000 });
  assert.deepEqual(await page.evaluate(`[${said}.length, ${said}[0].textContent.includes(t.text('workbench.discussion.objects-unread')), ${said}[0].textContent.includes(t.text('common.request-client.we-can-t-tell-whether-finished-refresh-page')), document.querySelector('${card}').textContent]`),
    [1, true, false, ""]);
  await page.command("Network.setBlockedURLs", { urls: [] });
  await page.click(`${rail} [data-im-object-error] button`);
  await page.wait(`!${said}.length && document.querySelector('${card}').textContent.includes('Release scope')`, { timeoutMs: 20_000 });
});

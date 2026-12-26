import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { act, backTo, below, bottom, bottomInput, bottomNotice, colleague, connect, decided, discussion, dockLists, dockOpen, easeToEnd, fold, highlighted, homes, live, near, noteForm, noteSave, noteText, noticeButton, numbered, onPhone, pause, pointOf, press, rail, railInput, railNotice, readsTo, reload, returnToBottom, said, saveDrafts, side, stepFirst, stepTitle, tap, tick, unbroken, view, wheel, write } from "./fixtures/discussion-page.js";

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

  const wholly = `(() => { const box = document.querySelector('${side}').getBoundingClientRect(), row = document.querySelector('${side} > [data-message="${asking}"]').getBoundingClientRect(); return row.top >= box.top - 1 && row.bottom <= box.bottom + 1; })()`;
  // From a hit on to what it quotes, and all the way back, each time to where the person was.
  await look("about that early", asking);
  await page.wait(`${highlighted(side)} === '${asking}'`);
  await page.evaluate(`document.querySelector('${side} > [data-message="${asking}"] [data-discussion-act=open-quote]').click()`);
  await page.wait(`${highlighted(side)} === '${early[19]}'`);
  await page.click(back);
  await page.wait(`document.querySelector('${side} > [data-message="${asking}"]') && document.activeElement?.dataset.discussionAct === 'open-quote'`);
  await pause(page, 200);
  await unbroken(page, all, "nothing is missing around the message come back to");
  assert.ok(await page.evaluate(wholly), "all of the message come back to is in view");
  await page.click(back);
  await page.click(back);
  await isBack("back past the quote and the hit");

  // The same before the page below has joined: the message is the last one there then, and all of it is in view again.
  await page.evaluate(`globalThis.pagesRead = new Set(); globalThis.held = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path.includes('/messages?')) {
      if (pagesRead.has(path)) await new Promise(resolve => held.push(resolve));
      pagesRead.add(path);
    }
    return imRequest(path, options);
  }, imRequest)`);
  await look("about that early", asking);
  await page.wait(`${highlighted(side)} === '${asking}' && held.length > 0`);
  assert.equal(await page.evaluate(`[...document.querySelectorAll('${side} > [data-message]')].at(-1).dataset.message`), asking, "nothing has joined below it");
  assert.ok(await page.evaluate(wholly), "all of it is in view as it is found");
  await page.evaluate(`pagesRead.clear(); document.querySelector('${side} > [data-message="${asking}"] [data-discussion-act=open-quote]').click()`);
  await page.wait(`${highlighted(side)} === '${early[19]}'`);
  await page.evaluate("pagesRead.clear()");
  await page.click(back);
  await page.wait(`document.querySelector('${side} > [data-message="${asking}"]') && document.activeElement?.dataset.discussionAct === 'open-quote'`);
  await pause(page, 200);
  assert.ok(await page.evaluate(wholly), "all of it is in view again");
  await page.evaluate("globalThis.molisWorkRequest = imRequest; for (const go of held) go()");
  await page.click(back);
  await page.click(back);
  await isBack("back past the quote and the hit at the end of its page");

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

test("IM-02 someone who is asked whether to leave and stays still sees what comes in", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await live(page);
  await page.evaluate("dispatchEvent(new Event('beforeunload', { cancelable: true }))");
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'still here?'}}).then(() => {})");
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('still here?')`);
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

import assert from "node:assert/strict";
import test from "node:test";
import { act, backTo, below, bottom, bottomInput, bottomNotice, colleague, conclusions, connect, decided, discussion, dockLists, highlighted, hold, holdAnswer, holdOffers, homes, live, loseAnswer, noteForm, noteSave, noteText, noticeButton, pause, pointOf, press, rail, railInput, railNotice, reload, returnToBottom, said, saveDrafts, secondWindow, side, stepFirst, stepSend, stepTitle, tick, topicTitles, unreadableAfter, write, type Page } from "./fixtures/discussion-page.js";
import { holdWords } from "./fixtures/hold-words.js";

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
  const names = await page.evaluate<string[]>(`[...document.querySelectorAll('[data-discussion-dock-topics] [data-discussion-topic]:not([data-discussion-topic=main]) .mw-disc-topic-name')].map(node => node.textContent)`);
  assert.equal(names.length, 2);
  assert.equal(new Set(names).size, 2, "the two topics are distinguishable before opening either");
  assert.deepEqual(await page.evaluate("molisWorkDiscussion.topics().map(topic => topic.label)"), names);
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
  assert.equal(await page.evaluate(`document.querySelector('${noteForm} details').open`), false);
  // The form takes some of the messages' room. What is ticked is put back in view in the frame after that, not with the form.
  await page.wait(`${said(side, agreed)}.getBoundingClientRect().bottom <= document.querySelector('${side}').getBoundingClientRect().bottom + 1`);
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
    await holdWords();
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

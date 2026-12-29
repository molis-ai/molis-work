import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { act, assistantInput, backTo, colleague, conclusions, connect, decided, discussion, dockLists, highlighted, hold, holdAnswer, holdOffers, homes, live, loseAnswer, noteForm, noteSave, noteText, noticeButton, type Page, pause, pickTopic, press, pressAct, rail, railInput, railNotice, ready, reload, said, saveDrafts, secondWindow, seek, side, stepFirst, stepSend, stepTitle, tick, topicTitles, unreadableAfter, write } from "./fixtures/discussion-page.js";
import { holdWords } from "./fixtures/hold-words.js";

test("IM-05 a quoted reply whose answer was lost is asked again under its own receipt, by itself and after a restart, and stays one message", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  const [asked] = kim.say(["Do we ship mobile too?"]);
  await page.evaluate("openDiscussion()");
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.wait("document.querySelector('[data-discussion-quote]').checkVisibility()");
  await page.evaluate(loseAnswer());
  await page.fill(railInput, "uncertain");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.not-sent')) && ${railNotice}.textContent.includes('uncertain') && ${railNotice}.querySelector('button')`);
  const tried = await page.evaluate<string[]>("sentIds");
  assert.deepEqual([tried.length, new Set(tried).size], [4, 1], "three more times by itself, always the same one");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "", "the box is free for the next words");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-quote]').hidden"));
  // The next one waits for the last to be settled, and stays in the box.
  await page.fill(railInput, "the next one");
  await page.click("[data-discussion-send]");
  await page.wait("document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.refused-first')");
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship mobile too?", "uncertain"]);
  await page.evaluate("globalThis.answered = true");
  await page.click(rail + noticeButton);
  await page.wait(`${railNotice}.hidden`);
  assert.deepEqual(await page.evaluate("[sentIds.length, new Set(sentIds).size]"), [5, 1]);
  assert.equal(await page.evaluate("imRequest(roomPath + '/messages?limit=50').then(r => r.messages.at(-1).quoted_message.id)"), asked);

  // Saying the same thing again on purpose is a new message. This time the window closes on it: opened again, it settles by itself.
  await page.evaluate(loseAnswer());
  await page.fill(railInput, "uncertain");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.querySelector('button')`);
  assert.notEqual(await page.evaluate("sentIds[0]"), tried[0]);
  await page.fill(railInput, "the next one");
  await saveDrafts(page);
  await reload(page);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 3 && !${railNotice}.querySelector('button')`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship mobile too?", "uncertain", "uncertain"]);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "the next one");
});

test("IM-05 IM-07 a topic whose answer was lost is checked under its own receipt after a restart, and stays one topic with its first message", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate("openDiscussion()");
  await page.fill(railInput, "half a thought");
  await page.click("[data-discussion-topics-toggle]");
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
  await page.click("[data-discussion-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(`document.querySelector('${rail} ${stepFirst}')?.value === 'first line\\nsecond line'`);
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`${railNotice}.checkVisibility() && ${railNotice}.textContent.includes(t.text('workbench.discussion.topic-not-created')) && ${railNotice}.textContent.includes('Same name')`);
  assert.equal(await page.evaluate("new Set(sentIds).size"), 1);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "half a thought");
  // The next topic waits for the last to be settled, and keeps its words.
  await page.click("[data-discussion-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(`document.querySelector('${rail} ${stepTitle}')?.value === ''`);
  await page.fill(`${rail} ${stepTitle}`, "Same name");
  await page.fill(`${rail} ${stepFirst}`, "another start");
  await page.click(`${rail} ${stepSend}`);
  await page.wait("document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.refused-first')");
  assert.deepEqual(await page.evaluate(topicTitles), ["Same name"]);
  await page.evaluate("globalThis.answered = true");
  await page.click(rail + noticeButton);
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-created'))`);
  assert.equal(await page.evaluate("new Set(sentIds).size"), 1);
  assert.deepEqual(await page.evaluate(topicTitles), ["Same name"]);
  assert.equal(await page.evaluate("molisWorkDiscussion.target().threadId"), "", "a check does not take the person away from what they are writing");
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId && document.querySelectorAll('${side} > [data-message]').length === 1`);
  assert.equal(await page.evaluate(`document.querySelector('${side} .mw-disc-msg-body').textContent`), "first line\nsecond line");

  // The same name again on purpose is another topic, and the words kept for it are still there.
  await page.click("[data-discussion-topics-toggle]");
  await page.click(`${rail} [data-discussion-new-topic]`);
  await page.wait(`document.querySelector('${rail} ${stepFirst}')?.value === 'another start'`);
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`document.querySelector('${side} .mw-disc-msg-body')?.textContent === 'another start'`);
  assert.deepEqual(await page.evaluate(topicTitles), ["Same name", "Same name"]);
  const names = await page.evaluate<string[]>(`[...document.querySelectorAll('[data-discussion-topics] [data-discussion-topic]:not([data-discussion-topic=main]) .mw-disc-topic-name')].map(node => node.textContent)`);
  assert.equal(names.length, 2);
  assert.equal(new Set(names).size, 2, "the two topics are distinguishable before opening either");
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
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  const reading = `document.querySelector('${side} > [data-message]')`;
  await page.wait(reading);
  await page.evaluate(pressAct(reading, "share"));
  await page.wait(`document.querySelector('${rail} [data-discussion-step]')?.textContent.includes('Mobile waits for a retest')`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship mobile too?"], "looking shares nothing");
  await page.evaluate(loseAnswer("/share"));
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`${railNotice}.checkVisibility() && ${railNotice}.textContent.includes(t.text('workbench.discussion.not-shared'))`);
  // Going on in the other place, with new words, while the answer is still open.
  await page.evaluate("openDiscussion()");
  await page.fill(railInput, "going on");
  // Coming back to it, it is asked for again by itself.
  await page.evaluate("globalThis.answered = true");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.shared'))`);
  assert.equal(new Set(await page.evaluate<string[]>("sentIds")).size, 1);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "going on");
  await page.click(rail + noticeButton);
  await page.wait(`!molisWorkDiscussion.target().threadId && document.querySelector('${side} [data-highlight=true] .mw-disc-msg-share')`);
  const shared = await page.evaluate<{ message_id: string; thread_id: string }[]>("imRequest(roomPath + '/messages?limit=50').then(r => r.messages.flatMap(m => m.shared_reply ?? []))");
  assert.deepEqual(shared.map(({ message_id, thread_id }) => [message_id, thread_id]), [[reply, topic]]);

  // Sharing it again on purpose is a new message, and the person sees it land.
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(reading);
  await page.evaluate(pressAct(reading, "share"));
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`!molisWorkDiscussion.target().threadId && document.querySelectorAll('${side} .mw-disc-msg-share').length === 2`);
});

test("IM-06 IM-12 a refused topic keeps its words and says why, and a late answer opens nothing where the person has gone", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  kim.say(["Do we ship mobile too?"]);
  await page.evaluate("openDiscussion()");
  const act = `document.querySelector('${side} > [data-message]')`;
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
  }, imRequest); ${pressAct(act, "topic")}`);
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

test("IM-06 IM-12 an answer never takes the box, the caret or the project from someone who has gone on, and the box still says what its next message answers", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  // Tall enough for the box to stay beside a step: a low window gives its room to the step.
  await page.viewport(1440, 900);
  const [asked] = kim.say(["Do we ship mobile too?", "And the poster?"]);
  await page.evaluate("openDiscussion()");
  const act = (name: string, row = 0) => page.evaluate(pressAct(`document.querySelectorAll('${side} > [data-message]')[${row}]`, name));
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 2`);
  await act("quote");
  await act("topic", 1);
  await page.wait(`document.querySelector('${rail} ${stepTitle}')`);
  await page.fill(`${rail} ${stepTitle}`, "Poster");
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    const answer = await imRequest(path, options);
    if (path.endsWith('/threads') && options?.body) await new Promise(resolve => { globalThis.releaseTopic = resolve; });
    return answer;
  }, imRequest)`);
  await page.click(`${rail} ${stepSend}`);
  await page.wait("!!globalThis.releaseTopic");
  // They do not wait for it, and go back to the box, which still says whom it answers.
  await page.click(`${rail} [data-discussion-step] button[type=button]`);
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-quote]').checkVisibility()"));
  await page.fill(railInput, "one more thing");
  await page.evaluate("releaseTopic()");
  await page.wait(`${railNotice}.checkVisibility() && ${railNotice}.textContent.includes(t.text('workbench.discussion.topic-created'))`);
  assert.deepEqual(await page.evaluate(`[molisWorkDiscussion.target().threadId, document.activeElement.matches('${railInput}'), document.querySelector('${railInput}').value]`), ["", true, "one more thing"]);
  await page.click("[data-discussion-send]");
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 3`);
  assert.equal(await page.evaluate("imRequest(roomPath + '/messages?limit=50').then(r => r.messages.at(-1).quoted_message.id)"), asked);

  // The project changes behind an open step: what was written for one is not made in it under the other's name.
  await act("topic", 1);
  await page.fill(`${rail} ${stepTitle}`, "Left behind");
  await page.evaluate("globalThis.project = document.body.dataset.projectId; document.body.dataset.projectId = 'another'");
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`!document.querySelector('${rail} ${stepTitle}')`);
  await page.evaluate("document.body.dataset.projectId = project");
  assert.deepEqual(await page.evaluate(topicTitles), ["Poster"]);
});

test("IM-06 a refused message comes back to the box with what it answers, or waits beside words already begun", { timeout: 90_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  kim.say(["the question"]);
  await page.evaluate("openDiscussion()");
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body && !globalThis.accepts) {
      if (globalThis.gate) await gate.promise;
      throw Object.assign(Error('refused'), { status: 400 });
    }
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "my answer");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes('refused')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "my answer");
  assert.ok(await page.evaluate("document.querySelector('[data-discussion-quote]').textContent.includes('the question')"));

  await page.evaluate("globalThis.gate = Promise.withResolvers()");
  await page.click("[data-discussion-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "already on to this");
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.textContent.includes('my answer') && ${railNotice}.querySelectorAll('button').length === 3`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "already on to this");
  await page.evaluate("globalThis.accepts = true");
  await page.click("[data-discussion-pane] [data-discussion-notices] button");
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
  await page.click("[data-discussion-send]");
  await page.wait("globalThis.reread >= 1");
  await page.evaluate("openDiscussion()");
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
  await page.wait("document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.wait-last')");
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "second");
  await pickTopic(page, topic);
  await page.wait(`document.querySelector('${side}').textContent.includes('opener')`);
  await page.fill(railInput, "elsewhere meanwhile");
  await enter();
  await page.wait(`document.querySelector('${side}').lastElementChild.textContent.includes('elsewhere meanwhile')`);
  await page.evaluate("gate.resolve()");
  await page.wait("readMessages().then(rows => rows.join() === 'changed')");

  // "Still sending" goes once the earlier message has an outcome, a lost answer too.
  await page.evaluate("globalThis.gate = Promise.withResolvers(); void gate.promise.catch(() => {})");
  await pickTopic(page, "");
  await page.wait(`document.querySelector('${railInput}').value === 'second'`);
  await enter();
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "third");
  await enter();
  const line = "document.querySelector('[data-discussion-status]').textContent";
  await page.wait(`${line} === t.text('workbench.discussion.wait-last')`);
  await page.evaluate("gate.reject(Error('lost'))");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.not-sent')) && ${line} === ''`);
});

test("IM-05 closing the window while a refused message is tried again settles it the next time, and it is there once", { timeout: 90_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path !== roomPath + '/messages' || !options?.body) return imRequest(path, options);
    if (!globalThis.retried) { await gate.promise; throw Object.assign(Error('refused'), { status: 400 }); }
    await imRequest(path, options);
    globalThis.landed = true;
    return new Promise(() => {});
  }, imRequest)`);
  await page.fill(railInput, "try me twice");
  await page.click("[data-discussion-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.fill(railInput, "other words");
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.querySelectorAll('button').length === 3`);
  await page.evaluate("globalThis.retried = true");
  await page.click("[data-discussion-pane] [data-discussion-notices] button");
  await page.wait("globalThis.landed");
  // The window is back within the second in which another window might still be sending it.
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `for (const [key, kept] of Object.entries(localStorage)) if (key.includes(":sent:") && kept) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(kept), at: Date.now() + 900 }));` });
  await page.command("Page.navigate", { url: await page.evaluate<string>("(window.beforeReload = true, location.href)") });
  await page.wait("!window.beforeReload && globalThis.molisWorkDiscussion && document.readyState === 'complete'");
  await page.evaluate("openDiscussion()");
  await page.wait(`document.querySelector('${side} > [data-message]')?.textContent.includes('try me twice') && Object.keys(localStorage).every(key => !key.includes(':sent:') || !localStorage[key]) && !${railNotice}.querySelector('button')`);
  await connect(page);
  assert.deepEqual(await page.evaluate("readMessages()"), ["try me twice"]);
});

test("IM-09 objects go without words and in order, a refused one stays attached, and what is given to the assistant stays the assistant's", { timeout: 150_000 }, async t => {
  const page = await discussion(t, "Release scope"), f = homes.get(page)!;
  const project = await page.evaluate<string>("document.body.dataset.projectId");
  assert.equal((await f.request("/projects/" + project + "/api/plugins/" + builtinPluginUuid("goals") + "/goals", {
    method: "POST", body: { title: "Mobile retest", outcome: "Know whether drafts survive", idempotency_key: randomUUID() },
  })).status, 201);
  await page.viewport(1440, 900);
  const send = "[data-discussion-send]", chips = "document.querySelector('[data-im-draft-objects]')";
  const attach = async (title: string) => {
    await page.click("[data-im-add-object]");
    await page.fill("[data-discussion-object-query]", title);
    await page.wait(`document.querySelector('[data-im-object-choices] button')?.textContent.includes('${title}')`, { timeoutMs: 20_000 });
    await page.click("[data-im-object-choices] button");
    await page.wait(`${chips}.checkVisibility() && ${chips}.textContent.includes('${title}')`);
  };
  await page.click(send);
  assert.deepEqual(await page.evaluate("readMessages()"), [], "nothing to send yet");
  await attach("Release scope");
  await page.click(send);
  const card = (row: number) => `document.querySelectorAll('${side} > [data-message]')[${row}]?.querySelector('[data-im-object-part=message]')`;
  await page.wait(`${card(0)}?.textContent.includes('Release scope') && ${chips}.hidden`, { timeoutMs: 20_000 });
  assert.deepEqual(await page.evaluate("readMessages()"), [""]);

  await attach("Mobile retest");
  await attach("Release scope");
  await page.fill(railInput, "both of these");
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
  await page.wait(`${railNotice}.textContent.includes('no longer yours to share') && ${chips}.textContent.includes('Mobile retest')`);
  assert.equal(await page.evaluate("readMessages().then(rows => rows.length)"), 2);
  await page.evaluate("globalThis.molisWorkRequest = imRequest");

  // What only carries objects is said in words wherever it is looked at, without naming them there.
  await page.evaluate(`document.querySelector('${side} > [data-message] [data-discussion-act=quote]').click()`);
  await page.wait("document.querySelector('[data-discussion-quote-copy]').textContent.includes(t.text('workbench.discussion.objects-only'))");
  const stepSays = `document.querySelector('${rail} [data-discussion-step]').textContent`;
  await page.evaluate(pressAct(`document.querySelector('${side} > [data-message]')`, "topic"));
  await page.wait(`${stepSays}.includes(t.text('workbench.discussion.objects-only')) && !${stepSays}.includes('Release scope')`);
  await page.fill(`${rail} ${stepTitle}`, "About the scope");
  await page.click(`${rail} ${stepSend}`);
  await page.wait(`molisWorkDiscussion.target().threadId && !document.querySelector('${rail} [data-discussion-step]').firstElementChild`);
  await attach("Release scope");
  await page.click(send);
  await page.wait(`document.querySelectorAll('${side} > [data-message]').length === 1 && ${chips}.hidden`);
  await page.evaluate(pressAct(`document.querySelector('${side} > [data-message]')`, "share"));
  await page.wait(`${stepSays}.includes(t.text('workbench.discussion.objects-only')) && !${stepSays}.includes('Release scope')`);
  await press(page, "Escape");
  await seek(page, "About the scope");
  await page.wait("document.querySelector('[data-discussion-search-results] [data-discussion-result]')?.textContent.includes(t.text('workbench.discussion.objects-only'))");
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-search-results]').textContent.includes('Release scope')"), false);
  await seek(page, "");
  await page.evaluate("molisWorkDiscussion.openThread()");
  await page.wait("!molisWorkDiscussion.target().threadId");

  // A file dropped on the box is refused in words, and the page stays.
  assert.deepEqual(await page.evaluate(`(() => {
    const data = new DataTransfer(); data.items.add(new File(['words'], 'dropped.txt', {type:'text/plain'}));
    const box = document.querySelector('${railInput}');
    return ['dragover', 'drop'].map(type => box.dispatchEvent(new DragEvent(type, {bubbles:true,cancelable:true,dataTransfer:data})));
  })()`), [false, false]);
  await page.wait("document.body.textContent.includes(t.text('workbench.discussion.no-files'))");
  // A copied file comes with its name as text and is refused the same way. Words that come with a picture of themselves are words.
  assert.deepEqual(await page.evaluate(`[false, true].map(rich => {
    const data = new DataTransfer(); data.items.add(new File(['x'], 'pasted.png', {type:'image/png'})); data.setData('text/plain', 'pasted'); if (rich) data.setData('text/html', '<b>pasted</b>');
    return document.querySelector('${railInput}').dispatchEvent(new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:data}));
  })`), [false, true]);

  // What is given to the assistant from elsewhere goes to the assistant's box, never along with the discussion's next message.
  const strip = "document.querySelector('[data-assistant-context-strip]')";
  await page.evaluate("document.querySelector('[data-discussion-quote-clear]').click()");
  assert.equal(await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', {cancelable:true,detail:{materials:[{title:'Handed words',text:'read this too'}]}}))`), false);
  await page.wait(`${strip}.textContent.includes('Handed words')`);
  assert.equal(await page.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', {cancelable:true,detail:{files:[new File(['words'], 'handed-over.txt', {type:'text/plain'})]}}))"), false);
  await page.wait(`document.querySelector('[data-assistant-composer]').textContent.includes('handed-over.txt') && ${strip}.textContent.includes('Handed words')`);
  assert.ok(await page.evaluate(`!document.querySelector('[data-discussion-pane]').textContent.includes('handed-over.txt') && !document.querySelector('[data-discussion-pane]').textContent.includes('Handed words')`));
});

test("IM-04 IM-09 what goes with the next message is in view beside the box, and objects are sent in the order they are put in", { timeout: 150_000 }, async t => {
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
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'which one first?'}}).then(() => openDiscussion())");
  const chips = "[data-im-draft-objects]", quoted = "document.querySelector('[data-discussion-quote]')";
  await page.wait("document.querySelector('[data-discussion-messages] > [data-message] [data-discussion-act=quote]')");
  await page.evaluate("document.querySelector('[data-discussion-messages] > [data-message] [data-discussion-act=quote]').click()");
  await page.wait(`${quoted}.textContent.includes('which one first?')`);
  assert.ok(await page.evaluate(`${quoted}.checkVisibility()`), "the message it answers is in view");
  const attach = async (title: string) => {
    await page.click("[data-im-add-object]");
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
  await page.click(railInput);
  await page.command("Input.insertText", { text: "in this order" });
  await page.click("[data-discussion-send]");
  await page.wait(`document.querySelector('${chips}').hidden && ${quoted}.hidden`);
  const db = openTestSqlite(join(f.home, "server", "server.sqlite"));
  t.after(() => db.close());
  const sent = () => db.prepare("SELECT subjects_json, quote_id FROM im_messages WHERE body='in this order'").get() as { subjects_json: string; quote_id: string | null } | undefined;
  for (const until = Date.now() + 5_000; !sent() && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 40));
  const ids = (JSON.parse(sent()!.subjects_json) as { id: string }[]).map(one => one.id);
  assert.deepEqual([ids.length, ids[0], ids[2]], [3, note, retest], "in the order they were put in");
  assert.ok(sent()!.quote_id);
});

test("IM-06 a message refused after the right side was closed opens it again, and one that cannot be told apart from sent goes under the same receipt", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.answer = {status:422, code:'im.invalid'}; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body) { await gate.promise; throw Object.assign(Error('not taken'), answer); }
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "said before closing");
  await page.click("[data-discussion-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await page.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', {detail:{tab:'discussion',close:true}}))");
  await page.wait("!document.querySelector('[data-discussion-pane]')?.checkVisibility()");
  await page.evaluate("gate.resolve()");
  await page.wait(`document.querySelector('[data-discussion-pane]')?.checkVisibility() && ${railNotice}.textContent.includes('not taken')`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "said before closing");

  // An answer that proves nothing is checked under its own receipt; one that says it was not done gives the words back.
  await page.evaluate("answer = {status:403, code:'request.uncoded', recovery:'check_result'}");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.not-sent'))`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  // The next one waits, and says so only until this one is settled.
  await page.fill(railInput, "the next one");
  await page.click("[data-discussion-send]");
  await page.wait("document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.refused-first')");
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.evaluate("openDiscussion()");
  await page.wait("document.querySelector('[data-discussion-status]').textContent === ''");
  assert.deepEqual(await page.evaluate("readMessages()"), ["said before closing"]);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path === roomPath + '/messages' && options?.body) throw Object.assign(Error('busy'), {status:503, code:'im.busy', recovery:'retry'}); return imRequest(path, options); }, imRequest)");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.not-sent')) && document.querySelector('${railInput}').value === 'the next one'`);
});

test("IM-06 IM-07 a topic that waits for the last one is no longer told to once that one is let go", { timeout: 90_000 }, async t => {
  const page = await discussion(t), line = "document.querySelector('[data-discussion-status]').textContent";
  await holdOffers(page);
  const start = async (title: string) => {
    await page.click("[data-discussion-topics-toggle]");
    await page.click(`${rail} [data-discussion-new-topic]`);
    await page.fill(`${rail} ${stepTitle}`, title);
    await page.fill(`${rail} ${stepFirst}`, "how it starts");
    await page.click(`${rail} ${stepSend}`);
  };
  await page.evaluate(loseAnswer("/threads"));
  await start("One");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-not-created'))`);
  await start("Two");
  await page.wait(`${line} === t.text('workbench.discussion.refused-first')`);
  await page.evaluate(`[...document.querySelectorAll('${rail}${noticeButton}')].find(n => n.textContent === t.text('workbench.discussion.discard')).click()`);
  await page.wait(`${line} === '' && ${railNotice}.hidden`);
  await page.evaluate("offers.at(-1).undo()");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.topic-not-created')) && ${railNotice}.textContent.includes('One')`);
});

test("IM-06 what the person lets go of before it is settled leaves this device, says so, and comes back whole when undone, never in the place of the next one", { timeout: 120_000 }, async t => {
  const page = await discussion(t), words = "tell everyone about Friday", next = "and on Saturday too", undo = ".mw-toast__action";
  await page.viewport(1440, 900);
  await holdOffers(page);
  const act = (label: string) => page.evaluate(`[...document.querySelectorAll('${rail}${noticeButton}')].find(n => n.textContent === t.text('workbench.discussion.${label}')).click()`);
  const stored = (text: string) => page.evaluate<boolean>(`Object.values(localStorage).some(value => value.includes('${text}'))`);
  const told = (label: string) => page.evaluate<boolean>(`offers.at(-1)?.said === t.text('workbench.discussion.${label}')`);
  const waits = (text: string, why = "not-sent") => page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.${why}')) && ${railNotice}.textContent.includes('${text}')`);
  const confirmed = () => page.wait(`!${railNotice}.querySelector('button')`);
  await page.evaluate(loseAnswer());
  await page.fill(railInput, words);
  await page.click("[data-discussion-send]");
  await waits(words);

  await act("discard");
  await page.wait(`${railNotice}.hidden && document.querySelector('${undo}')?.checkVisibility()`);
  assert.ok(await told("discarded-unsure"));
  assert.equal(await stored(words), false, "it does not come back by itself after a restart");
  await page.click(undo);
  await waits(words);
  assert.equal(await stored(words), true);
  assert.ok(await page.evaluate(`document.activeElement === document.querySelector('${railInput}')`));

  await act("discard");
  await page.wait(`${railNotice}.hidden`);
  await page.fill(railInput, next);
  await page.click("[data-discussion-send]");
  await waits(next);
  await page.click(undo);
  assert.ok(await told("undo-later"));
  await waits(next);
  // Keep the discussion in focus as the window narrows, so the phone shows the box under test.
  await page.click(railInput);
  await page.wait(`document.activeElement === document.querySelector('${railInput}')`);
  await page.viewport(390, 780);
  await page.wait("(form => form.top > 0 && document.querySelector('[data-toast]').checkVisibility() && document.querySelector('[data-toast]').getBoundingClientRect().bottom <= form.top)(document.querySelector('[data-discussion-form]').getBoundingClientRect())");
  await page.viewport(1440, 900);
  await page.evaluate("globalThis.answered = true");
  await act("send-again");
  await confirmed();
  await page.click(undo);
  await waits(words);
  // It had arrived all along: asked again under its own receipt, it is not written twice.
  await act("send-again");
  await page.wait("sentIds.at(-1) === sentIds[0]");
  await confirmed();
  const ids = await page.evaluate<string[]>("sentIds"), [first] = ids;
  assert.deepEqual([new Set(ids).size, ids.at(-1) === first, ids.at(-2) !== first], [2, true, true]);
  assert.deepEqual(await page.evaluate("readMessages()"), [words, next]);

  // One that was refused after they began another leaves the same way.
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/messages' && options?.body) { await gate.promise; throw Object.assign(Error('not taken'), {status:422, code:'im.invalid'}); }
    return imRequest(path, options);
  }, imRequest)`);
  await page.fill(railInput, "not like this");
  await page.click("[data-discussion-send]");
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

test("IM-04 IM-09 Option-Enter does not send, and a file is refused in words", { timeout: 90_000 }, async t => {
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

test("IM-06 IM-07 a topic refused after its form was left comes back to that form with the reason, and until then the next one is told what holds it up", { timeout: 120_000 }, async t => {
  const page = await discussion(t);
  await page.evaluate("imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'the source'}}).then(() => openDiscussion())");
  await page.evaluate(`globalThis.gate = Promise.withResolvers(); globalThis.asked = []; globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/threads' && options?.body) { asked.push(options.body.client_id); await gate.promise; if (!globalThis.accepts) throw Object.assign(Error('name is taken'), {status:422, code:'im.invalid', callId:'call-12345678'}); }
    return imRequest(path, options);
  }, imRequest)`);
  const step = `document.querySelector('${rail} [data-discussion-step]')`;
  const openForm = async () => {
    await page.click("[data-discussion-topics-toggle]");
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
  await page.evaluate(pressAct(`document.querySelector('${side} > [data-message]')`, "topic"));
  await page.fill(`${rail} ${stepTitle}`, "From the source");
  await page.click(`${rail} ${stepSend}`);
  await page.wait("document.querySelector('[data-discussion-status]').textContent === t.text('workbench.discussion.refused-first')");

  await openForm();
  assert.deepEqual(await page.evaluate(`[${step}.querySelector('${stepTitle}').value, ${step}.querySelector('${stepFirst}').value]`), ["Launch plan", "where we start"]);
  assert.ok(await page.evaluate(`${step}.textContent.includes('name is taken') && ${railNotice}.hidden`), "said in the form, and no longer beside the box");
  assert.equal(await page.evaluate("document.querySelector('[data-discussion-status]').textContent"), "", "nothing holds the next one up any more");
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
  await pickTopic(page, topic);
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
  await page.wait("document.querySelector('[data-discussion-quote-copy]').textContent === t.text('workbench.discussion.message-unavailable')");
  assert.ok(await page.evaluate("document.querySelector('[data-im-draft-objects]').textContent.includes(t.text('workbench.discussion.object-unavailable'))"));

  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await say("back again");
  await page.wait(`document.querySelector('${side}').textContent.includes('back again') && document.querySelector('[data-discussion-quote-copy]').textContent.includes('waits for a retest')`);
  await page.wait("document.querySelector('[data-im-draft-objects]').textContent.includes('Release scope')", { timeoutMs: 20_000 });
  await page.evaluate(pressAct(`document.querySelector('${side} > [data-message="${reply}"]')`, "share"));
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
    await page.evaluate("void openDiscussion()");
  };
  const asked = "document.querySelector('[data-discussion-name-gate]').checkVisibility()";
  await open(f.origin + "/projects/" + project_id + "/");
  await page.wait("document.querySelector('[data-discussion-status]').textContent.includes(t.text('workbench.discussion.read-failed'))");
  assert.equal(await page.evaluate(asked), false);
  await page.evaluate("window.down = false");
  await page.click("[data-discussion-status] button");
  await page.wait(ready);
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
  await page.wait(tick(rail, agreed));
  assert.deepEqual(await page.evaluate(`[${tick(rail, agreed)}.checked, ${tick(rail, asked)}.checked, ${tick(rail, tested)}.checked]`), [true, true, false]);

  // Escape puts it away first, with a line that leads back to it.
  await page.click(`${rail} ${noteText}`);
  await press(page, "Escape");
  await page.wait(`!document.querySelector('${noteForm}') && document.activeElement === document.querySelector('${railInput}')`);
  assert.equal(await page.evaluate(`document.querySelector('[data-discussion-pane]').checkVisibility() && document.querySelector('${railInput}').value`), "half a message");
  assert.match(await page.evaluate<string>(`${railNotice}.textContent`), /Mobile waits/);
  await reload(page);
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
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
  assert.equal(await page.evaluate(`${said(side, saved!.id)}.querySelector('.mw-disc-conclusion-kind').textContent === t.text('workbench.discussion.question-label')`), true);
  // Before it goes to the main discussion the person sees what it will say there: that it is still open.
  await act(page, saved!.id, "share");
  await page.wait(`document.querySelector('${rail} .mw-disc-step-preview .mw-disc-conclusion-kind')?.textContent === t.text('workbench.discussion.question-label')`);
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
  await page.wait(`!document.querySelector('${noteForm}') && ${railNotice}.textContent.includes(t.text('workbench.discussion.conclusion-not-saved')) && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
  const [first] = await page.evaluate<string[]>("sentIds");
  // Another one can be written, and waits for the first to be settled.
  await act(page, tested, "note");
  await page.wait(`document.querySelector('${rail} ${noteText}')`);
  await page.fill(`${rail} ${noteText}`, "Mobile waits.");
  await page.click(`${rail} ${noteSave}`);
  await page.wait("(status => status.checkVisibility() && status.textContent === t.text('workbench.discussion.refused-first'))(document.querySelector('[data-discussion-status]'))");
  assert.deepEqual([...new Set(await page.evaluate<string[]>("sentIds"))], [first]);
  await reload(page);
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(`${railNotice}.querySelectorAll('.mw-disc-notice').length === 2 || ${railNotice}.textContent.includes('Mobile waits')`);
  await page.wait(`imRequest(roomPath + '/conclusions').then(r => r.items.length === 1)`);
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
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(`${said(side, first)}?.querySelector('[data-discussion-act=more]')`);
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
  const canRevise = (id: string) => page.evaluate<boolean>(`(() => {
    const row = ${said(side, id)}; row.querySelector('[data-discussion-act=more]').click();
    const offered = [...row.querySelectorAll('[data-choice]')].some(line => line.textContent.trim() === t.text('workbench.discussion.conclusion-revise'));
    row.querySelector('.notice-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return offered;
  })()`);
  assert.deepEqual([await canRevise(newest!.id), await canRevise(first)], [true, false], "only the newest version is revised");
  await act(page, first, "later");
  await page.wait(`${highlighted(side)} === '${newest!.id}'`);
  // In the main discussion the version that was shared keeps its words, and leads to the newest.
  await page.evaluate(`molisWorkDiscussion.openThread('')`);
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
  await page.evaluate("openDiscussion()");
  await page.wait(`!document.querySelector('${noteForm}') && !document.querySelector('${side} > [data-message]')`);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-discussion-pane]').textContent"), /Desktop first/);
  await page.evaluate("globalThis.molisWorkRequest = imRequest; openDiscussion()");
  await page.wait(`${railNotice}.textContent.includes('Desktop ships Friday.')`);
  const { project_id } = await f.project("Another", []);
  const here = await page.evaluate<string>("location.href");
  await page.command("Page.navigate", { url: f.origin + "/projects/" + project_id + "/" });
  await page.wait(`document.body?.dataset.projectId === '${project_id}' && globalThis.molisWorkDiscussion`);
  await page.evaluate("openDiscussion()");
  await page.wait(ready);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-discussion-pane]').textContent"), /Desktop/);
  await page.command("Page.navigate", { url: here });
  await page.wait(`document.body?.dataset.projectId !== '${project_id}' && globalThis.molisWorkDiscussion && document.readyState === 'complete'`);
  await page.evaluate("openDiscussion()");
  await page.wait(ready);
  await connect(page);
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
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
  const page = await discussion(t), kim = await colleague(t, page), retry = "[data-discussion-status] button";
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
  await page.click("[data-discussion-topics-toggle]");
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
  await page.click(assistantInput);
  await page.command("Input.insertText", { text: "for the " });
  await page.evaluate("gate.resolve()");
  await page.wait(`!document.querySelector('${noteForm}') && ${railNotice}.textContent.includes('Mobile waits.')`);
  await page.command("Input.insertText", { text: "assistant" });
  assert.deepEqual(await page.evaluate(`[document.activeElement === document.querySelector('${assistantInput}'), document.querySelector('${assistantInput}').value, document.querySelector('${railInput}').value]`), [true, "for the assistant", ""]);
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
  const enter = (id: string) => page.evaluate(`document.body.dataset.projectId = '${id}'; openDiscussion()`);
  await enter(other.project_id);
  await page.wait(`!document.querySelector('${noteForm}')`);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-discussion-pane]').textContent"), /Desktop/);
  await enter(first);
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(`${railNotice}.textContent.includes('Desktop ships Friday.')`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${rail} ${noteText}') && !document.querySelector('${noteSave}').disabled`);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('/messages')) throw Error('offline'); return imRequest(path, options); }, imRequest); openDiscussion()");
  await page.wait("document.querySelector('[data-discussion-status]').checkVisibility() && document.querySelector('[data-discussion-status] button')");
  assert.deepEqual(await page.evaluate(`[document.querySelector('${noteSave}').disabled, document.querySelector('${rail} ${noteText}').value]`), [true, "Desktop ships Friday."]);
  // The discussion may read again by itself first; pressed or not, saving is back with it.
  await page.evaluate("globalThis.molisWorkRequest = imRequest; document.querySelector('[data-discussion-status] button')?.click()");
  await page.wait(`!document.querySelector('${noteSave}').disabled`);
  // Live updates that stop say the same at once, and saving is back with them.
  await page.evaluate("globalThis.molisWorkSubscribeShellEvents = ({ status }) => { globalThis.stream = status; return { close() {} }; }; molisWorkDiscussion.closeEvents(); document.querySelector('[data-discussion-status]').textContent = ''");
  await page.evaluate(`document.body.dataset.projectId = '${other.project_id}'; openDiscussion()`);
  await enter(first);
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(`globalThis.stream && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${noteSave}') && !document.querySelector('${noteSave}').disabled`);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.startsWith('/im/api/rooms/')) throw Error('offline'); return imRequest(path, options); }, imRequest); stream('lost')");
  await page.wait(`document.querySelector('${noteSave}').disabled && document.querySelector('[data-discussion-status] button')`);
  await page.evaluate("globalThis.molisWorkRequest = imRequest; stream('open')");
  await page.wait(`!document.querySelector('${noteSave}').disabled && !document.querySelector('[data-discussion-status]').textContent.trim()`);
  // Gone on with while they are down: it is found out then.
  await page.click(`${rail} ${noteForm} .mw-disc-step-head button`);
  await page.wait(`!document.querySelector('${noteForm}')`);
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.startsWith('/im/api/rooms/')) throw Error('offline'); return imRequest(path, options); }, imRequest); stream('lost')");
  await page.click(rail + noticeButton);
  await page.wait(`document.querySelector('${noteSave}')?.disabled && document.querySelector('[data-discussion-status] button')`);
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
  await page.wait("document.querySelector('[data-discussion-status]').textContent.trim()");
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

test("IM-11 IM-12 the latest decision stands above the messages and the full list starts with open questions, leads to where it was said and back, and more of it is asked for", { timeout: 150_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), f = homes.get(page)!;
  await page.viewport(1440, 900);
  const { topic, tested, asked } = await decided(page, kim);
  const group = `${rail} [data-discussion-conclusions]`, listed = `[...document.querySelectorAll('${group} [data-decision]')].map(row => row.innerText)`, shown = `document.querySelector('${group}').checkVisibility()`;
  await page.evaluate("molisWorkDiscussion.openThread('')");
  await page.wait("!molisWorkDiscussion.target().threadId");
  assert.equal(await page.evaluate(shown), false, "nothing is said while there is none");
  const record = (route: string, body: string, source: string, more = "") => page.evaluate<string>(`imRequest(roomPath + '${route}/conclusions', {body:{client_id:crypto.randomUUID(),body:'${body}',open:${more.includes("open") ? "true" : "false"},source_ids:['${source}']${more.replace(",open", "")}}}).then(r => r.message.id)`);
  const question = await record("", "Do we change the poster?", asked, ",open");
  const first = await record("/threads/" + topic, "Desktop ships Friday.", tested);
  const second = await record("/threads/" + topic, "Mobile follows on Tuesday.", tested, `,revises_id:'${first}'`);
  await live(page);
  await page.wait(`${listed}.length === 1 && ${listed}[0].includes('Mobile follows on Tuesday.')`);
  await page.wait(`document.querySelector('${group} [data-discussion-act="decision-source-${tested}"]')?.checkVisibility()`);
  await page.click(`${group} [data-decisions-more]`);
  await page.wait(`${listed}.length === 2`);
  const rows = await page.evaluate<string[]>(listed), openWord = await page.evaluate<string>("t.text('workbench.discussion.question-label')");
  assert.ok(rows[0]!.includes("Do we change the poster?") && rows[0]!.includes(openWord), "what is not settled comes first, however old");
  assert.ok(rows[1]!.includes("Mobile follows on Tuesday.") && !rows[1]!.includes(openWord), "of each the newest version");
  // Pressed, it shows what it rests on; from there to the message itself, and back to the very line.
  await page.fill(railInput, "still writing");
  await page.click(`${group} [data-decision="${first}"] > button`);
  await page.wait(`document.querySelector('${group} [data-discussion-act="decision-source-${tested}"]')`);
  await page.click(`${group} [data-discussion-act="conclusion-${first}"]`);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${highlighted(side)} === '${second}' && ${listed}.length === 1 && ${listed}[0].includes('Mobile follows on Tuesday.')`);
  await page.click(`${rail} [data-discussion-back]`);
  await page.wait(`!molisWorkDiscussion.target().threadId && document.activeElement?.dataset.discussionAct === 'conclusion-${first}' && ${shown}`);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "still writing");
  // One saved elsewhere takes its place in the list that is open, and the question stays above it.
  await record("/threads/" + topic, "Mobile is out.", tested, `,revises_id:'${second}'`);
  await page.wait(`${listed}.length === 2 && ${listed}[1].includes('Mobile is out.')`);
  // Collapse to the newest one until the complete list is asked for.
  await page.click(`${group} [data-decisions-more]`);
  await page.evaluate(`(async () => { for (let at = 0; at < 14; at++) await imRequest(roomPath + '/conclusions', {body:{client_id:crypto.randomUUID(),body:'Settled ' + at,open:false,source_ids:['${asked}']}}); })()`);
  await page.wait(`${listed}.length === 1 && ${listed}[0].includes('Settled 13') && document.querySelector('${group} [data-decisions-more]').textContent === t.text('workbench.discussion.decisions-more', { count: 16 })`);
  await page.click(`${group} [data-decisions-more]`);
  await page.wait(`${listed}.length === 16`);
  assert.equal(await page.evaluate(`new Set([...document.querySelectorAll('${group} [data-decision]')].map(row => row.dataset.decision)).size`), 16);
  // Settled, the question goes among the others.
  await record("", "We keep the poster.", asked, `,revises_id:'${question}'`);
  await page.wait(`${listed}.length === 16 && !${listed}.some(row => row.includes(${JSON.stringify(openWord)})) && ${listed}[0].includes('We keep the poster.')`);
  // What was read stays when reading it again fails, and says so.
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.includes('/conclusions?')) throw Error('offline'); return imRequest(path, options); }, imRequest)");
  await record("", "Tickets open on Monday.", asked);
  const alert = `document.querySelector('${group} [role=alert]')`;
  await page.wait(`${alert} && ${listed}.length === 16`);
  await page.evaluate(`globalThis.molisWorkRequest = imRequest; ${alert}.querySelector('button').click()`);
  await page.wait(`${listed}.length === 17 && ${listed}[0].includes('Tickets open on Monday.') && !${alert}`);
  // Access that ends takes it away, and so does another project that has none.
  const gone = `document.querySelector('${group}').hidden && !document.querySelector('${group} [data-discussion-conclusion-list]').childElementCount`;
  await page.evaluate("globalThis.molisWorkRequest = Object.assign(async (path, options) => { if (path.startsWith('/im/api/rooms/')) throw Object.assign(Error('refused'), {status:403,text_key:'common.error.forbidden'}); return imRequest(path, options); }, imRequest); openDiscussion()");
  await page.wait(gone);
  await page.evaluate("globalThis.molisWorkRequest = imRequest; openDiscussion()");
  await page.wait(`${shown} && ${listed}.length`);
  const { project_id } = await f.project("Another", []);
  await page.evaluate(`document.body.dataset.projectId = '${project_id}'; openDiscussion()`);
  await page.wait(`${ready} && ${gone}`);
});

test("IM-14 the person's own words can be changed and taken back where they stand, and one taken back comes again", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page);
  await page.viewport(1440, 900);
  const [theirs] = kim.say(["Do we ship on Thrusday?"]);
  const post = (body: string, quote = "") => page.evaluate<string>(`imRequest(roomPath + '/messages', {body:{client_id:crypto.randomUUID(),body:'${body}'${quote && `,quote_id:'${quote}'`}}}).then(r => r.message.id)`);
  const mine = await post("On Thrusday, yes."), answer = await post("Settled then.", mine);
  await page.evaluate("openDiscussion()");
  await page.wait(said(side, answer));
  const words = (id: string) => `${said(side, id)}?.querySelector('.mw-disc-msg-body')?.textContent`;
  // Somebody else's words are theirs.
  await page.evaluate(`${said(side, theirs!)}.querySelector('[data-discussion-act=more]').click()`);
  assert.deepEqual(await page.evaluate(`[...${said(side, theirs!)}.querySelectorAll('[data-choice]')].map(line => line.textContent.trim()).filter(line => [t.text('workbench.discussion.edit'), t.text('common.control.delete')].includes(line))`), []);
  await press(page, "Escape");

  await act(page, mine, "edit");
  const field = `${side} > [data-message="${mine}"] textarea`;
  await page.wait(`document.activeElement.matches('${field.replaceAll('"', '\\"')}')`);
  await page.fill(field, "On Friday, yes.");
  await press(page, "Enter");
  await page.wait(`${words(mine)}?.startsWith('On Friday, yes.') && ${said(side, mine)}.textContent.includes(t.text('workbench.discussion.edited'))`);
  await page.wait(`${said(side, answer)}.querySelector('[data-discussion-act=open-quote]').textContent.includes('On Friday, yes.')`);
  // Put away, nothing changed.
  await act(page, mine, "edit");
  await page.fill(field, "never mind");
  await press(page, "Escape");
  await page.wait(`${words(mine)}?.startsWith('On Friday, yes.')`);

  await act(page, mine, "delete");
  await page.wait(`!${said(side, mine)} && ${said(side, answer)}.textContent.includes(t.text('workbench.discussion.message-deleted'))`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship on Thrusday?", "Settled then."]);
  await page.click(".mw-toast__action");
  await page.wait(`${words(mine)}?.startsWith('On Friday, yes.') && ${said(side, mine)}.compareDocumentPosition(${said(side, answer)}) === Node.DOCUMENT_POSITION_FOLLOWING`);
  assert.deepEqual(await page.evaluate("readMessages()"), ["Do we ship on Thrusday?", "On Friday, yes.", "Settled then."]);
});

test("IM-05 a line dragged out of a preview waits in the discussion's draft with where it came from until it is sent; once its source is gone only the words are left", { timeout: 180_000 }, async t => {
  // Pages takes words as they are, so the bar comes up beside what is selected and says that it is in hand.
  const page = await discussion(t, "Release scope", ["pages"]), f = homes.get(page)!;
  await page.viewport(1440, 900);
  const { item } = await (await f.request("/api/platform/shelf/items", { method: "POST", body: { text: "Doors open at 18:30.\n\nThe terrace holds 100.", title: "Venue notice" } })).json() as { item: { item_id: string } };
  const dock = "document.querySelector('[data-discussion-form]')", drafts = (box: string) => page.evaluate<string[]>(`[...document.querySelectorAll('${box} .mw-disc-excerpt')].map(one => one.querySelector('p').textContent + ' | ' + one.querySelector('.mw-disc-excerpt-from').textContent)`);
  const from = await page.evaluate<string>("t.text('workbench.discussion.excerpt-from', { title: 'Venue notice.md' })"), gone = await page.evaluate<string>("t.text('workbench.discussion.excerpt-gone')"), count = async () => (await page.evaluate<string[]>("readMessages()")).length;
  const line = "[...document.querySelectorAll('.side-files-body p')].find(one => one.checkVisibility() && one.textContent.includes('Doors open'))";
  const preview = async () => {
    await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files', target: { subject: { kind: 'shelf_item', id: '${item.item_id}' }, title: 'Venue notice.md' } } }))`);
    await page.wait(line);
    assert.equal(await page.evaluate(`document.querySelector('${railInput}').checkVisibility()`), false);
  };
  const target = "document.querySelector('[data-carry-place=discussion]')";
  await preview();
  const mouse = (type: string, at: { x: number; y: number }) => page.command("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const middle = (node: string) => page.evaluate<{ x: number; y: number }>(`(() => { const box = ${node}.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
  const select = () => page.wait(`(() => {
    const shown = ${line}, chosen = getSelection();
    if (!shown) return false;
    if (!chosen.isCollapsed && shown.contains(chosen.anchorNode)) return Boolean(document.querySelector('.mw-ctx:not([hidden]) button[data-key]'));
    const words = document.createTreeWalker(shown, NodeFilter.SHOW_TEXT).nextNode();
    // Selecting by hand leaves the box that was being written in.
    document.activeElement?.blur();
    chosen.removeAllRanges(); chosen.setBaseAndExtent(words, 0, words, 10);
    return false;
  })()`);
  /** Select "Doors open" where it is shown and carry it to the discussion. */
  const carry = async () => {
    await select();
    const start = await page.evaluate<{ x: number; y: number }>("(() => { const box = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: box.left + 20, y: box.top + box.height / 2 }; })()");
    await mouse("mousePressed", start);
    await holdWords();
    await mouse("mouseMoved", await middle("document.querySelector('[data-assistant-composer] .mw-composer__box')"));
    await page.wait(`${target}?.checkVisibility()`);
    const end = await middle(target);
    for (let step = 1; step <= 10; step++) await mouse("mouseMoved", { x: start.x + (end.x - start.x) * step / 10, y: start.y + (end.y - start.y) * step / 10 });
    await page.wait(`${target}?.hasAttribute('data-dropping')`);
    assert.ok(await page.evaluate(`Boolean(${line})`), "the preview is still visible before release");
    return end;
  };
  const says = (key: string) => page.wait(`document.querySelector('.mw-carry')?.textContent.includes(t.text('workbench.carry.${key}', { name: molisWorkDiscussion.activeTitle() }))`);

  // The discussion remains out of the way on cancellation and on a refusal, even one first seen on release.
  const unchanged = async () => {
    assert.ok(await page.evaluate(`Boolean(${line}) && !document.querySelector('${railInput}').checkVisibility()`));
    assert.deepEqual(await drafts("[data-discussion-form]"), []);
    assert.equal(await count(), 0);
  };
  const cancel = await carry();
  await says("to-receiver");
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await page.wait("!document.querySelector('.mw-carry')");
  await mouse("mouseReleased", cancel);
  await unchanged();

  const checked = await carry();
  await says("to-receiver");
  await page.evaluate(`globalThis.molisWorkRequest = Object.assign(async (path, options) => {
    if (path === roomPath + '/surfaces' && options?.body?.sources) return { sources: [{ state: "unread" }] };
    return imRequest(path, options);
  }, imRequest)`);
  await mouse("mouseReleased", checked);
  await page.wait("document.querySelector('.placement-toast')?.textContent.includes(t.text('workbench.carry.source-unread'))");
  await unchanged();
  await page.evaluate("getSelection().removeAllRanges()");
  const denied = await carry();
  await says("source-unread");
  assert.ok(await page.evaluate(`${target}.hasAttribute('data-refused')`));
  await mouse("mouseReleased", denied);
  await unchanged();
  await page.evaluate("globalThis.molisWorkRequest = imRequest; getSelection().removeAllRanges()");

  const right = await carry();
  await says("to-receiver");
  assert.ok(await page.evaluate(`${target}.checkVisibility() && ${target}.hasAttribute('data-dropping')`));
  assert.deepEqual(await drafts("[data-discussion-form]"), [], "over the box nothing is there yet");
  await mouse("mouseReleased", right);
  await page.wait(`document.querySelector('${railInput}').checkVisibility()`);
  await page.wait(`${dock}.querySelector('.mw-disc-excerpt')`);
  assert.deepEqual(await drafts("[data-discussion-form]"), ["Doors open | " + from]);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "", "S-13: never in the person's own words");
  await page.wait("document.querySelector('.placement-toast button')");
  await page.evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === t.text('common.control.undo')).click()");
  await page.wait(`!${dock}.querySelector('.mw-disc-excerpt')`);
  assert.equal(await count(), 0, "put there and taken back, nothing was sent");

  // The same reference can be made and undone with the keyboard alone.
  await preview();
  await page.evaluate("getSelection().removeAllRanges()");
  await select();
  await page.evaluate("document.querySelector('.mw-ctx:not([hidden]) button[data-key]').focus()");
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "m", code: "KeyM", windowsVirtualKeyCode: 77 });
  const way = "[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].find(item => item.textContent === t.text('workbench.carry.give-to', { name: molisWorkDiscussion.activeTitle() }))";
  await page.wait(way);
  await unchanged();
  await page.evaluate(`${way}.focus()`);
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await page.wait(`${dock}.querySelector('.mw-disc-excerpt')?.checkVisibility()`);
  assert.deepEqual(await drafts("[data-discussion-form]"), ["Doors open | " + from]);
  assert.equal(await page.evaluate(`document.querySelector('${railInput}').value`), "");
  await page.evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === t.text('common.control.undo')).click()");
  await page.wait(`!${dock}.querySelector('.mw-disc-excerpt')`);
  assert.equal(await count(), 0);

  // Its words can go without any of the person's own. Let go of once, what is still selected has no bar any more: it is selected again.
  const carried = "[data-discussion-form]";
  await preview();
  await page.evaluate("getSelection().removeAllRanges()");
  await mouse("mouseReleased", await carry());
  await page.wait(`document.querySelector('${carried} .mw-disc-excerpt')?.checkVisibility()`);
  assert.deepEqual(await drafts(carried), ["Doors open | " + from]);
  await page.evaluate(loseAnswer());
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.not-sent')) && ${railNotice}.textContent.includes('Doors open')`);
  assert.deepEqual(await drafts(carried), []);
  await page.evaluate("globalThis.answered = true");
  await page.click("[data-discussion-pane] [data-discussion-notices] button");
  await page.wait(`${railNotice}.hidden`);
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
  await page.evaluate("openDiscussion()");
  await page.evaluate(`document.querySelector('[data-discussion-messages] > [data-message] [data-discussion-act=quote]').click()`);
  await page.wait("document.querySelector('[data-discussion-quote-copy]').textContent.includes('Doors open')");
  await preview();
  await mouse("mouseReleased", await carry());
  await page.wait(`${dock}.querySelector('.mw-disc-excerpt')`);
  assert.ok((await f.request(`/api/platform/shelf/items/${item.item_id}/delete`, { method: "POST", body: {} })).ok);
  await reload(page);
  await page.wait(`${dock}.querySelector('.mw-disc-excerpt-from')?.textContent === ${JSON.stringify(gone)} && document.querySelector('[data-discussion-messages] [data-discussion-excerpt]')?.textContent === ${JSON.stringify(gone)}`);
  await seek(page, "doors open");
  await page.wait("document.querySelector('[data-discussion-search-results] button')?.textContent.includes(t.text('workbench.discussion.excerpt-only', { text: 'Doors open' }))");
  assert.ok(await page.evaluate("!document.querySelector('[data-discussion-pane]').textContent.includes('Venue notice')"));
  // It cannot go out with a source nobody can read; without that quote the rest does.
  await page.click("[data-discussion-topics-toggle]");
  await page.fill(railInput, "still worth asking");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.im.error.excerpt-source')) && document.querySelector('${railInput}').value === 'still worth asking' && ${dock}.querySelector('.mw-disc-excerpt')`);
  assert.equal(await count(), 1);
  await page.click("[data-discussion-form] .mw-disc-excerpt [data-remove]");
  await page.wait(`document.activeElement === document.querySelector('${railInput}')`);
  await page.click("[data-discussion-send]");
  await page.wait("document.querySelectorAll('[data-discussion-messages] > [data-message]').length === 2");
});

test("IM-05 what is settled in one window is settled in the other, which neither waits for it nor puts it in the place of the next one", { timeout: 120_000 }, async t => {
  const page = await discussion(t), other = await secondWindow(page);
  const unsure = "t.text('workbench.discussion.not-sent')";
  await page.evaluate(loseAnswer());
  await page.fill(railInput, "said once");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(${unsure})`);
  await other.wait(`${railNotice}.textContent.includes('said once')`);
  await page.evaluate("globalThis.answered = true");
  await page.click(rail + noticeButton);
  await page.wait(`!${railNotice}.textContent.includes(${unsure})`);
  await other.wait(`${railNotice}.hidden`);

  // The next one goes missing too. The other window has that one now, and letting go of it there lets go of it here.
  await page.evaluate(loseAnswer());
  await page.fill(railInput, "said after it");
  await page.click("[data-discussion-send]");
  await page.wait(`${railNotice}.textContent.includes(${unsure})`);
  await other.wait(`${railNotice}.textContent.includes('said after it') && !${railNotice}.textContent.includes('said once')`);
  await other.click(`${rail} [data-discussion-notices] button:last-child`);
  await page.wait(`${railNotice}.hidden`);
  await page.evaluate(`globalThis.molisWorkRequest = imRequest; globalThis.lines = []; new MutationObserver(() => { const said = ${railNotice}.textContent; if (said) lines.push(said); }).observe(${railNotice}, { childList: true, subtree: true })`);
  await other.fill(railInput, "and from here");
  await other.click("[data-discussion-send]");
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
    await page.evaluate(`${dockLists}.hidden && document.querySelector('[data-discussion-topics-toggle]').click()`);
    await pickTopic(page, id);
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
  await page.click("[data-discussion-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await open(second);
  assert.ok(await page.evaluate(`${railNotice}.hidden`), "nothing to say while it is on its way");
  await page.evaluate("gate.resolve()");
  await page.wait(line("elsewhere-not-sent"));
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId === '${first}' && document.querySelector('${railInput}').value === 'the date moved'`);
  assert.equal(await page.evaluate(line("elsewhere-not-sent")), false);

  await failLater("Error('no answer')");
  await page.click("[data-discussion-send]");
  await page.wait(`document.querySelector('${railInput}').value === ''`);
  await open(second);
  await page.evaluate("gate.resolve()");
  await page.wait(line("elsewhere-not-sent"));
  await reload(page);
  await page.wait(line("elsewhere-not-sent"));
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId === '${first}' && ${railNotice}.textContent.includes('the date moved')`);
});

test("IM-05 two windows say the same of one message, and one that this device could not keep does not take the other window's away", { timeout: 120_000 }, async t => {
  const page = await discussion(t), other = await secondWindow(page);
  const send = async (from: Page, words: string) => {
    await from.fill(railInput, words);
    await from.click("[data-discussion-send]");
    await from.wait(`document.querySelector('${railInput}').value === ''`);
  };
  const says = (key: string) => `${railNotice}.textContent.includes(t.text('workbench.discussion.${key}'))`;
  // Refused while its writer had gone on to other words, both offer to try again. Tried in one, nobody knows; the other says so too.
  await page.evaluate(hold("refused"));
  await send(page, "first words");
  await page.fill(railInput, "other words");
  // However long its answer takes, the other window leaves it to the one that is still there.
  await pause(other, 3_500);
  await page.evaluate("gate.resolve()");
  await page.wait(says("not-sent"));
  await other.wait(says("not-sent"));
  await other.evaluate(`${hold("lost")}; gate.resolve()`);
  await other.click(rail + noticeButton);
  await other.wait(says("not-sent"));
  await page.wait(says("not-sent"));
  await page.evaluate("globalThis.molisWorkRequest = imRequest");
  await page.click(rail + noticeButton);
  await page.wait(`!${says("not-sent")}`);
  await other.wait(`!${says("not-sent")}`);

  // Refused with nothing else begun, it is back in the box it came from, and only there is it said.
  await page.evaluate(`${hold("refused")}; gate.resolve()`);
  await page.fill(railInput, "back in the box");
  await page.click("[data-discussion-send]");
  await page.wait(`${says("not-sent")} && document.querySelector('${railInput}').value === 'back in the box'`);
  await pause(other, 300);
  assert.equal(await other.evaluate(says("not-sent")), false);
  // The same without a word of their own, answering a message.
  await page.fill(railInput, "");
  await saveDrafts(page);
  const answered = `document.querySelector('${side} > [data-message]')`;
  await page.evaluate(`${answered}.querySelector('[data-discussion-act=quote]').click()`);
  await page.evaluate(`(() => { const key = molisWorkDiscussion.intake.drafts.draftKey(), draft = JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify({ ...draft, sent: 'refused-before' })); })()`);
  await page.evaluate("openDiscussion()");
  await page.wait(says("not-sent"));
  await pause(other, 300);
  assert.equal(await other.evaluate(says("not-sent")), false);
  await page.click("[data-discussion-quote-clear]");

  await page.evaluate(`(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (key.includes(':sent:')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, key, value); }; })(); ${hold("taken")}`);
  await other.evaluate(hold("lost"));
  await send(page, "kept only here");
  await send(other, "kept on this device");
  await page.evaluate("gate.resolve()");
  await page.wait(`[...document.querySelectorAll('${side} > [data-message]')].some(row => row.textContent.includes('kept only here'))`);
  await other.evaluate("gate.resolve()");
  await other.wait(`${says("not-sent")} && ${railNotice}.textContent.includes('kept on this device')`);
  await reload(other);
  await other.wait(`[...document.querySelectorAll('${side} > [data-message]')].some(row => row.textContent.includes('kept on this device')) && !${railNotice}.querySelector('button')`);
});

test("IM-06 IM-11 a conclusion refused after the person went to another topic is said there too", { timeout: 120_000 }, async t => {
  const page = await discussion(t), kim = await colleague(t, page), { agreed, topic } = await decided(page, kim);
  // The topic was made behind the page's back: read again, it is among the ones the page knows.
  await reload(page);
  await page.evaluate(`molisWorkDiscussion.openThread('${topic}')`);
  await page.wait(`${said(side, agreed)}?.checkVisibility()`);
  await page.evaluate(`globalThis.refusing = true; ${holdAnswer}`);
  await write(page, agreed, "Desktop ships Friday.");
  await page.click(`${rail} ${noteSave}`);
  await page.wait("saves.length === 1");
  await page.click("[data-discussion-topics-toggle]");
  await page.click("[data-discussion-topics] [data-discussion-topic=main]");
  await page.wait("!molisWorkDiscussion.target().threadId");
  await page.evaluate("gate.resolve()");
  await page.wait(`${railNotice}.textContent.includes(t.text('workbench.discussion.elsewhere-not-sent', { topic: 'Mobile' }))`);
  await page.click(rail + noticeButton);
  await page.wait(`molisWorkDiscussion.target().threadId === '${topic}' && ${railNotice}.textContent.includes('Desktop ships Friday.')`);
});

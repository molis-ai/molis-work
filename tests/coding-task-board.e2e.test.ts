import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { CODING_BOX, CODING_COMPOSER, CODING_ON_SHOW, CODING_SEND, CODING_STOP, codingSelect, codingType } from "./fixtures/coding-composer.js";
import { openConversation, TASK_COLUMN as column, TASK_COLUMN_SHOWN } from "./fixtures/coding-conversation.js";
import { notifyPluginPage } from "./fixtures/plugin-frame-browser.js";
import { pressSideTool } from "./fixtures/workbench-bar.js";
import { widenSidePanel } from "./fixtures/side-panel-width.js";
import type { CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// specs/conversation-execution-ui CUI-03, CUI-13, CUI-21～23: the conversation's tasks stand beside it and lead to their records.

const box = `document.querySelector(${JSON.stringify(CODING_BOX)}).value`;

/** A coordinator that hands one piece to a subtask and then answers with `answer`; the subtask answers with what `child` gives. */
function handsOut(answer: string, child: () => Promise<string>) {
  let dispatched = false;
  return async (request: CodingProviderRequest) => {
    if (!request.tools?.some(tool => tool.name === "delegate-work")) return cogniaModelResponse(await child());
    if (dispatched) return cogniaModelResponse(answer);
    dispatched = true;
    return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: {
      instruction: "Count the steps of the release checklist", tools: ["read", "search", "context-remaining"], idempotencyKey: "release-checklist",
    } } });
  };
}

/** An ended round's line, and its subtask's own step in it: the step leads to the subtask's conversation. */
const endedLine = (run: string) => `[data-run="${run}"]:not([data-live]) > [data-coding-process]`;
const childStep = (run: string) => `${endedLine(run)} .mw-process__step:has([data-coding-child-conversation])`;
const QUEUED = "排队中";

for (const narrow of [false, true]) test("a queued Coding subtask opens from the board and can be stopped before any child request, narrow=" + narrow, { timeout: 120_000 }, async t => {
  let calls = 0;
  const { home, page, frame, read, work } = await openConversation(t, handsOut("I assigned the checklist.", async () => {
    calls++;
    return "The checklist has three steps.";
  }));
  const prefs = home.host.assistantStore!().preferences;
  const limits = prefs.budgets(LOCAL_PERSON_ACTOR_ID);
  prefs.set(LOCAL_PERSON_ACTOR_ID, "budgets", JSON.stringify({ ...limits, activeDelegations: 0 }));
  const { ref, side } = await work("Ask a subtask to count the steps of the release checklist.");
  const queued = "[data-coding-tasks] button[data-task][data-state=queued]:not([data-task-fold],[data-step-change])";
  await side.waitFor(`document.querySelector(${JSON.stringify(queued)})?.textContent.includes('Count the steps')`, 30_000);
  await home.ended(ref);
  const child = childStep(ref.run_id);
  await frame.waitFor(`document.querySelector('${child}')?.textContent.includes('${QUEUED}')`, 30_000);
  assert.deepEqual(await frame.evaluate(`[document.querySelector('${child}').dataset.state, !!document.querySelector('[data-run="${ref.run_id}"] .mw-unsettled'), document.querySelector('${endedLine(ref.run_id)} .mw-process__text').textContent.includes('Count the steps')]`), ["running", false, true],
    "a confirmed queue entry is not an unknown result when the parent's reply ends, and the line says it still goes on");
  if (narrow) {
    await page.viewport(390, 900);
    await frame.click(endedLine(ref.run_id) + " summary");
    await frame.waitFor(`(() => {
      const box = document.querySelector('${child}').getBoundingClientRect();
      return box.width > 0 && box.right <= document.querySelector('${endedLine(ref.run_id)}').getBoundingClientRect().right + 1;
    })()`);
    await page.viewport(600, 900);
    await page.evaluate(`document.querySelector(${JSON.stringify(column)}).closest('[data-side-block]').querySelector('[data-side-close]').click()`);
    const glance = "[data-coding-tasks-line] [data-tasks-glance]";
    await frame.waitFor(`document.querySelector('${glance}')?.checkVisibility()`, 30_000);
    await frame.waitFor(`document.querySelector('${glance} [data-state=queued]') && document.querySelector('${glance}').textContent.includes('Count the steps')`);
    await frame.click(glance);
    await frame.click("[data-coding-record-tasks] button[data-task][data-state=queued]:not([data-task-fold],[data-step-change])");
  } else await side.click(queued, 1, "center", 30_000);
  const stop = "[data-subtask-live=ready] [data-subtask-action=stop]";
  await frame.waitFor(`document.querySelector('${stop}')?.checkVisibility()`, 30_000);
  await frame.click(stop);
  await frame.waitFor("document.querySelector('[data-subtask-live=ready] [data-subtask-action=continue]')?.checkVisibility()", 30_000);
  prefs.set(LOCAL_PERSON_ACTOR_ID, "budgets", JSON.stringify(limits));
  if (!narrow) await side.waitFor(`!document.querySelector(${JSON.stringify(queued)})`, 30_000);
  assert.equal((await read()).status, 200);
  assert.equal(calls, 0);
});

test("stopping the reply leaves its sub-task going and says so; the person stops it there, and nothing starts again", { timeout: 150_000 }, async t => {
  const held = Promise.withResolvers<void>(), writing = Promise.withResolvers<void>();
  t.after(() => { held.resolve(); writing.resolve(); });
  // The runtime waits for a sub-task handed out under an open step, and none is sent off without one.
  let opened = false, dispatched = false, replies = 0;
  const { page, frame, read, work } = await openConversation(t, async request => {
    if (!request.tools?.some(tool => tool.name === "delegate-work")) { await held.promise; return cogniaModelResponse("The checklist has three steps."); }
    if (!opened) { opened = true; return cogniaScriptedResponse({ name: "board-open", input: { id: "checklist", title: "Release checklist", onFailure: "block-for-human" } }); }
    if (dispatched) { replies++; await writing.promise; return cogniaModelResponse("I assigned the checklist."); }
    dispatched = true;
    return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "Count the steps of the release checklist",
      tools: ["read"], idempotencyKey: "release-checklist", background: true } } });
  });
  const { side } = await work("Ask a subtask to count the steps of the release checklist.");
  await side.waitFor("document.querySelector('[data-coding-tasks] [data-task][data-state=running]')", 30_000);
  const line = "document.querySelector('[data-coding-queued]')", shown = line + ".checkVisibility()";
  assert.equal(await frame.evaluate(shown), false, "nothing waits while the reply is written");
  await page.wait(`document.querySelector(${JSON.stringify(CODING_STOP)})?.checkVisibility()`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector(${JSON.stringify(CODING_STOP)}).click()`);
  // The reply may be read as stopped a moment before what waits for its sub-task is: then only stopping it is offered, until the next reading.
  await frame.waitFor(`${shown} && ${line}.querySelector('p').textContent.includes('1') && ${line}.querySelectorAll('button').length === 2`, 30_000);
  assert.equal(await side.evaluate("!!document.querySelector('[data-coding-tasks] [data-task][data-state=running]')"), true, "the sub-task goes on");
  for (const width of [1440, 390]) {
    await page.viewport(width, 900);
    await frame.waitFor(`(() => { const box = ${line}.getBoundingClientRect(); return [...${line}.querySelectorAll('button')].every(button => {
      const at = button.getBoundingClientRect(); return at.width > 0 && at.left >= box.left && at.right <= box.right + 1 && at.bottom <= box.bottom + 1; }); })()`);
  }
  await page.viewport(1440, 900);
  await frame.evaluate(`[...${line}.querySelectorAll('button')].at(-1).click()`, undefined, "person");
  await frame.waitFor(`!${shown}`, 30_000);
  await side.waitFor("!document.querySelector('[data-coding-tasks] [data-task][data-state=running]')", 30_000);
  assert.equal((await read()).body.runs.length, 1, "stopping the sub-task started no reply");
  assert.equal(replies, 1);
  await page.wait(`document.querySelector(${JSON.stringify(CODING_BOX)}).disabled === false`, { timeoutMs: 30_000 });
});

test("the same finished reply follows its child from queue to running to completion without a reload", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const { home, frame, work } = await openConversation(t, handsOut("I assigned the checklist.", async () => {
    await held.promise;
    return "The checklist has three steps.";
  }));
  const prefs = home.host.assistantStore!().preferences, limits = prefs.budgets(LOCAL_PERSON_ACTOR_ID);
  prefs.set(LOCAL_PERSON_ACTOR_ID, "budgets", JSON.stringify({ ...limits, activeDelegations: 0 }));
  const { ref, side } = await work("Ask a subtask to count the steps of the release checklist.");
  await home.ended(ref);
  const child = childStep(ref.run_id);
  await frame.waitFor(`document.querySelector('${child}')?.textContent.includes('${QUEUED}')`, 30_000);
  prefs.set(LOCAL_PERSON_ACTOR_ID, "budgets", JSON.stringify(limits));
  await side.waitFor("document.querySelector('[data-coding-tasks] [data-task][data-state=running]')", 30_000);
  await frame.waitFor(`(step => step?.dataset.state === 'running' && !step.textContent.includes('${QUEUED}'))(document.querySelector('${child}'))`, 30_000);
  held.resolve();
  await frame.waitFor(`document.querySelector('${child}') && document.querySelector('${child}').dataset.state === undefined`, 30_000);
});

test("the task board opens beside the conversation when work is handed out, and in a tab where there is no room", { timeout: 240_000 }, async t => {
  const childAnswer = "The release checklist has three steps.";
  let letChild = () => {};
  const childHeld = new Promise<void>(resolve => { letChild = resolve; });
  t.after(() => letChild());
  const { home, page, frame, read, work } = await openConversation(t, handsOut("The checklist was reviewed.", async () => { await childHeld; return childAnswer; }));
  const { ref, side } = await work("Ask a subtask to count the steps of the release checklist.");
  const line = "[data-coding-tasks] button[data-task][data-state=running]:not([data-task-fold])";
  await side.waitFor(`document.querySelector(${JSON.stringify(line)})?.textContent.includes('Count the steps')`, 30_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-coding-tasks-line]').hidden"), true, "the board beside the conversation is the one place that says it");

  await page.fill(CODING_BOX, "Follow up after validation");
  await side.click(line, 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-subtask-live=ready] [data-subtask-messages]')?.checkVisibility()", 30_000);
  await side.waitFor(`document.querySelector('[data-coding-tasks] [data-task][aria-current]')?.textContent.includes('Count the steps')`, 30_000);
  // While the subtask's tab is open, the one input is the subtask's: what is said reaches it alone, and the conversation's own words wait.
  await page.wait(box + " === ''", { timeoutMs: 30_000 });
  await page.fill(CODING_BOX, "Count the publish step too");
  await page.click(CODING_SEND);
  await frame.waitFor("document.querySelector('[data-subtask-messages]').textContent.includes('Count the publish step too')", 30_000);
  const talk = (await read()).body;
  assert.equal(JSON.stringify(talk.runs).includes("Count the publish step too"), false);
  assert.equal(talk.draft, "Follow up after validation");
  letChild();
  await home.ended(ref);
  await frame.waitFor(`document.querySelector('[data-subtask-messages]').textContent.includes(${JSON.stringify(childAnswer)})`, 30_000);
  await frame.click("[data-coding-record-close]");
  await frame.waitFor("document.querySelector('[data-coding-turns]').checkVisibility()");
  await page.wait(box + " === 'Follow up after validation'", { timeoutMs: 30_000 });

  // With no room beside it, the conversation says the work in one line at its end; the line opens the board in a tab, and Escape leaves it.
  await page.viewport(600, 900);
  await page.evaluate(`document.querySelector(${JSON.stringify(column)}).closest('[data-side-block]').querySelector('[data-side-close]').click()`);
  const glance = "[data-coding-tasks-line] [data-tasks-glance]";
  await frame.waitFor(`document.querySelector(${JSON.stringify(glance)})?.checkVisibility()`, 30_000);
  await frame.click(glance, 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-record-tasks] [data-task]')?.textContent.includes('Count the steps')", 30_000);
  await frame.evaluate("document.querySelector('[data-coding-record-tasks]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await frame.waitFor(`document.querySelector('[data-coding-turns]').checkVisibility() && !document.querySelector('[data-coding-records] [role=tab]')`, 30_000);
});

test("words being written for a step are still there when the AI starts that step, ready to be added as a new one", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), over = Promise.withResolvers<void>();
  t.after(() => { held.resolve(); over.resolve(); });
  let turn = 0;
  const { page, work } = await openConversation(t, async request => {
    const [, board, version] = [...JSON.stringify(request.messages).matchAll(/board ([a-z0-9-]+) at version (\d+)/g)].at(-1) ?? [];
    switch (++turn) {
      case 1: return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [{ id: "look", title: "Look around" }, { id: "guide", title: "Write the guide" }] } });
      // The column opens by itself once a step is under way; a list nobody has begun does not open it.
      case 2: return cogniaScriptedResponse({ name: "board-open", input: { node: "look" } });
      case 3: await held.promise; return cogniaScriptedResponse({ name: "board-report", input: { board, node: "look", state: "succeeded", note: "Looked.", version: Number(version) } });
      case 4: return cogniaScriptedResponse({ name: "board-open", input: { node: "guide" } });
      default: await over.promise; return cogniaModelResponse("The guide is written.");
    }
  });
  const { side } = await work("Write the guide."), tasks = "document.querySelector('[data-coding-tasks]')";
  const step = "[data-coding-tasks] button[data-task=guide][data-step-change]", field = `${tasks}.querySelector('[data-step-words] textarea')`;
  await side.waitFor(`document.querySelector('${step}')?.textContent.includes('Write the guide')`, 30_000);
  await side.click(step, 1, "center", 30_000);
  await side.waitFor(field);
  const append = (field: string, text: string) => side.evaluate(`(()=>{const area=${field};area.focus();area.setRangeText(${JSON.stringify(text)},area.value.length,area.value.length,'end');area.dispatchEvent(new InputEvent('input',{bubbles:true}));})()`);
  await append(field, " for customers");
  held.resolve();
  await side.waitFor(`${tasks}.querySelector('[data-task=guide][data-state=running]') && ${tasks}.querySelector('[data-step-new] textarea')?.value === 'Write the guide for customers'`, 30_000);
  assert.deepEqual(await side.evaluate(`[document.activeElement === ${tasks}.querySelector('[data-step-new] textarea'), document.activeElement.selectionStart, Boolean(${tasks}.querySelector('.mw-step-said[data-problem]'))]`), [true, "Write the guide for customers".length, true]);
  const draft = `${tasks}.querySelector('[data-step-new] textarea')`;
  await append(draft, "  today");
  await page.evaluate(`document.querySelector(${JSON.stringify(column)}).closest('[data-side-block]').querySelector('[data-side-close]').click()`);
  await page.wait(`!(${TASK_COLUMN_SHOWN})`);
  await side.waitFor(`!${draft}`);
  await pressSideTool(page, `plugin:${CODING_PLUGIN_ID}/tasks`);
  await page.wait(TASK_COLUMN_SHOWN);
  await side.waitFor(`${draft}?.checkVisibility()`, 30_000);
  assert.equal(await side.evaluate(`${draft}.value`), "Write the guide for customers  today");
  await side.evaluate(`(()=>{const area=${draft};area.focus();area.form.requestSubmit();area.value="Send the draft";area.dispatchEvent(new InputEvent('input',{bubbles:true}));area.blur();})()`);
  await side.waitFor(`[...${tasks}.querySelectorAll('.mw-task-line')].some(line => line.textContent.includes('Write the guide for customers  today')) && ${tasks}.querySelector('.mw-step-said:not([data-problem])')`, 30_000);
  assert.deepEqual(await side.evaluate(`[${draft}.value, document.activeElement === ${draft}]`), ["Send the draft", false]);
});

for (const narrow of [false, true]) test("a step whose reply the person stopped is said to stand still, and the board lets the AI go on from there, narrow=" + narrow, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let turn = 0;
  const { page, frame, read, work } = await openConversation(t, async () => {
    switch (++turn) {
      case 1: return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [{ id: "look", title: "Look around" }, { id: "guide", title: "Write the guide", dependsOn: ["look"] }] } });
      case 2: return cogniaScriptedResponse({ name: "board-open", input: { node: "look" } });
      case 3: await held.promise; return cogniaModelResponse("Too late.");
      default: return cogniaModelResponse("Going on.");
    }
  });
  const { side } = await work("Write the guide."), look = "document.querySelector('[data-coding-tasks] [data-task=look]')";
  await side.waitFor(`${look}?.dataset.state === 'running'`, 30_000);
  await page.wait(`document.querySelector(${JSON.stringify(CODING_STOP)})?.checkVisibility()`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector(${JSON.stringify(CODING_STOP)}).click()`);
  await side.waitFor(`${look}?.dataset.state === 'held'`, 30_000);
  // The conversation beside it has the press at its end, and so has the round as the step's record: the board has none. In the conversation's place it has.
  const own = "document.querySelector('[data-coding-continue]')?.checkVisibility()", under = "[data-task=look] + .mw-step-said[data-under] [data-board-go-on]";
  await frame.waitFor(own, 30_000);
  assert.equal(await side.evaluate("!!document.querySelector('[data-board-go-on]')"), false);
  if (narrow) {
    await page.viewport(600, 900);
    await page.evaluate(`document.querySelector(${JSON.stringify(column)}).closest('[data-side-block]').querySelector('[data-side-close]').click()`);
    const glance = "[data-coding-tasks-line] [data-tasks-glance]", tab = "[data-coding-record-tasks] ";
    await frame.waitFor(`document.querySelector('${glance}')?.checkVisibility()`, 30_000);
    await frame.click(glance);
    await page.viewport(360, 740);
    await frame.waitFor(`document.querySelector('${tab + under}')?.checkVisibility() && !(${own})`, 30_000);
    assert.equal(await frame.evaluate(`(() => { const key = document.querySelector('${tab + under}').getBoundingClientRect(); return key.left >= 0 && key.right <= innerWidth; })()`), true);
    await frame.click(tab + under);
    await t.waitFor(async () => assert.equal((await read()).body.runs.length, 2), { timeout: 30_000 });
    return;
  }
  await side.click("[data-coding-tasks] [data-task=look]", 1, "center", 30_000);
  await side.waitFor("document.querySelector('[data-coding-tasks] [data-task=look]')?.getAttribute('aria-current') === 'true'", 30_000);
  // The conversation is drawn again as it shows the step's round.
  await frame.waitFor(own, 30_000);
  assert.equal(await side.evaluate("!!document.querySelector('[data-board-go-on]')"), false);
  await side.click("[data-coding-tasks] button[data-task=guide][data-step-change]", 1, "center", 30_000);
  const field = "document.querySelector('[data-coding-tasks] [data-step-words] textarea')";
  await side.waitFor(field);
  await side.evaluate(`(() => {
    const area = ${field};
    area.focus();
    area.setRangeText(" for customers", area.value.length, area.value.length, "end");
    area.dispatchEvent(new InputEvent("input", { bubbles: true }));
    area.form.requestSubmit();
    area.value = "Add a screenshot";
    area.setSelectionRange(6, 10);
    area.dispatchEvent(new InputEvent("input", { bubbles: true }));
  })()`);
  // The change is said where it was made, and the one press is still the round's own.
  await side.waitFor("document.querySelector('[data-coding-tasks] .mw-step-said[data-under]')?.innerText.trim() === '已保存修改。'", 30_000);
  assert.deepEqual(await side.evaluate(`[${field}?.value, document.activeElement === ${field}, ${field}?.selectionStart, ${field}?.selectionEnd]`), ["Add a screenshot", true, 6, 10]);
  assert.deepEqual([await frame.evaluate(own), await side.evaluate("!!document.querySelector('[data-board-go-on]')")], [true, false]);
  await frame.click("[data-coding-continue]", 1, "center", 30_000);
  await t.waitFor(async () => assert.equal((await read()).body.runs.length, 2), { timeout: 30_000 });
});

test("a task that waits for the person leads to the question itself, and answering there lets it go on", { timeout: 240_000 }, async t => {
  const said: string[] = [];
  const { home, frame, work } = await openConversation(t, request => {
    const turn = said.push(JSON.stringify(request.messages)), [, board, version] = [...said.at(-1)!.matchAll(/board ([a-z0-9-]+) at version (\d+)/g)].at(-1) ?? [];
    return turn === 1 ? cogniaScriptedResponse({ name: "board-open", input: { id: "reminder", title: "Write the reminder", onFailure: "block-for-human" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "ask-user", input: { why: "Who gets it", questions: [{ prompt: "Send it to whom?", options: [{ label: "Volunteers" }, { label: "Everyone" }] }] } })
      : turn === 3 ? cogniaScriptedResponse({ name: "board-report", input: { board, node: "reminder", state: "succeeded", note: "Written.", version: Number(version) } })
      : cogniaModelResponse("The reminder is written.");
  });
  const { ref, side } = await work("Write a reminder."), waiting = "[data-coding-tasks] button[data-task][data-state=waiting]";
  await side.waitFor(`document.querySelector(${JSON.stringify(waiting)})?.textContent.includes('Write the reminder')`, 30_000);
  await frame.waitFor("document.querySelector('[data-coding-question]')?.checkVisibility()", 30_000);
  await side.click(waiting, 1, "center", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-question]').contains(document.activeElement)", 30_000);
  assert.equal(await frame.evaluate("document.querySelectorAll('[data-coding-records] [role=tab]').length"), 0, "the question is decided in the conversation, not in a copy of it");
  assert.equal(await side.evaluate("document.querySelectorAll('[data-coding-tasks] button:not([data-task])').length"), 0, "the board itself offers no way to decide");
  await frame.click("[data-coding-question] [data-ix-option='0']", 1, "center", 30_000);
  await frame.click("[data-coding-question] [data-ix-action=answer]", 1, "center", 30_000);
  assert.equal((await home.ended(ref)).phase, "completed");
  assert.ok(said.at(-1)!.includes("Volunteers"));
  await side.waitFor(`!document.querySelector(${JSON.stringify(waiting)})`, 30_000);
});

/**
 * A conversation whose round opens a task and then waits to `ask` the person about it. `hold("board")` keeps the conversation's own board
 * where it is (the column has a stream of its own), `hold("read")` the answers to its reads of the session, until `release`. `told` waits
 * until the conversation has been told of the press, `settled` until no read of it is under way any more.
 */
async function askingConversation(t: TestContext) {
  const asked = Promise.withResolvers<void>();
  t.after(() => asked.resolve());
  let turn = 0;
  const opened = await openConversation(t, async () => {
    if (++turn === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "reminder", title: "Write the reminder", onFailure: "block-for-human" } });
    if (turn > 2) return cogniaModelResponse("The reminder is written.");
    await asked.promise;
    return cogniaScriptedResponse({ name: "ask-user", input: { why: "Who gets it", questions: [{ prompt: "Send it to whom?", options: [{ label: "Volunteers" }, { label: "Everyone" }] }] } });
  }, `(()=>{if(window!==window.top)return;const held={},inner=window.fetch;window.hold=what=>{let go;const gate=new Promise(done=>{go=done;});held[what]={gate,go};};window.release=what=>{held[what].go();delete held[what];};
    const presses=new Set();let own;window.told=0;window.reading=0;document.addEventListener('molis:side-context-command',event=>{if(event.detail.command.kind==='open')presses.add(event.detail.command.request_id);});
    document.addEventListener('molis:side-context-result',event=>{if(presses.delete(event.detail.request_id))window.told++;});
    window.fetch=async(input,init)=>{const path=String(input?.url||input);if(path.includes('?window=')){window.reading++;try{const answer=await inner(input,init);await held.read?.gate;return answer;}finally{window.reading--;}}
      // Every stream comes on the window's one connection, told by the number its request was given. The conversation follows its board first, the column beside it after: only the first is held.
      const name=new Headers(init?.headers).get('x-molis-plugin-stream');if(name&&path.includes('/plugin-board-stream'))own??=Number(name.split(':')[1]);
      const answer=await inner(input,init);if(!path.includes('/plugin-streams')||!answer.headers.get('content-type')?.startsWith('text/event-stream'))return answer;
      let rest='';const coder=new TextEncoder(),decoder=new TextDecoder();
      return new Response(answer.body.pipeThrough(new TransformStream({transform(chunk,to){const frames=(rest+decoder.decode(chunk,{stream:true})).split('\\n\\n');rest=frames.pop();
        for(const frame of frames){const put=()=>to.enqueue(coder.encode(frame+'\\n\\n'));if(held.board&&JSON.parse(frame.slice(6)).n===own)void held.board.gate.then(put);else put();}}})),{status:answer.status,headers:answer.headers});};})()`);
  const { side } = await opened.work("Write a reminder.");
  await side.waitFor("document.querySelector('[data-coding-tasks] button[data-task][data-state=running]')", 30_000);
  const say = (what: "hold" | "release", of: "board" | "read") => opened.page.evaluate(`window.${what}('${of}')`);
  return { ...opened, side, ask: asked.resolve, hold: (of: "board" | "read") => say("hold", of), release: (of: "board" | "read") => say("release", of),
    told: () => opened.page.wait("window.told > 0", { timeoutMs: 10_000 }),
    settled: () => opened.page.evaluate("(async()=>{for(let quiet=0;quiet<6;){await new Promise(done=>setTimeout(done,50));quiet=window.reading?0:quiet+1;}})()") };
}
const question = "document.querySelector('[data-coding-question]')", waitingTask = "[data-coding-tasks] button[data-task][data-state=waiting]";
const writing = `[document.activeElement === document.querySelector(${JSON.stringify(CODING_BOX)}), ${box}]`;
const inQuestion = `document.hasFocus() && ${question}?.contains(document.activeElement)`, recordTabs = "document.querySelectorAll('[data-coding-records] [role=tab]').length";

test("a press on a waiting task leads to the question while the conversation's own board is still behind", { timeout: 120_000 }, async t => {
  const { frame, side, ask, hold, release } = await askingConversation(t);
  await hold("board");
  ask();
  await frame.waitFor(question + "?.checkVisibility()", 30_000);
  await side.click(waitingTask, 1, "center", 30_000);
  await frame.waitFor(inQuestion, 10_000);
  await release("board");
  assert.equal(await frame.evaluate(recordTabs), 0, "no record of the round was opened instead");
});

for (const goesOn of ["", "to write", "elsewhere in the conversation"]) test("a press on a waiting task leads to the question once its card is read, unless the person went on" + (goesOn && ": " + goesOn), { timeout: 120_000 }, async t => {
  const { page, frame, side, ask, hold, release, told, settled } = await askingConversation(t);
  // The card comes with a read of the session, which the column's board does not wait for.
  await hold("read");
  ask();
  await side.click(waitingTask, 1, "center", 30_000);
  await told();
  assert.equal(await frame.evaluate(`Boolean(${question})`), false, "the card is not there yet");
  if (goesOn === "to write") { await page.click(CODING_BOX); await page.fill(CODING_BOX, "Meanwhile"); }
  else if (goesOn) await frame.click("[data-coding-turns]");
  await release("read");
  await frame.waitFor(goesOn ? question + "?.checkVisibility()" : inQuestion, 30_000);
  assert.equal(await frame.evaluate(recordTabs), 0, "the question is answered in the conversation, not in a record of the round");
  if (!goesOn) return;
  await settled();
  assert.equal(await frame.evaluate(`Boolean(${inQuestion})`), false, "the keyboard is left where the person took it");
  if (goesOn === "to write") assert.deepEqual(await page.evaluate(writing), [true, "Meanwhile"]);
});

/** A conversation whose first round finished a task, with a long answer, and whose second one waits to ask the person about the next. */
async function asksInSecondRound(t: TestContext, between: (frame: Awaited<ReturnType<typeof openConversation>>["frame"]) => Promise<void> = async () => {}) {
  let turn = 0;
  const step = (id: string, title: string) => cogniaScriptedResponse({ name: "board-open", input: { id, title, onFailure: "block-for-human" } });
  const opened = await openConversation(t, request => {
    const [, board, version] = [...JSON.stringify(request.messages).matchAll(/board ([a-z0-9-]+) at version (\d+)/g)].at(-1) ?? [];
    switch (++turn) {
      case 1: return step("alpha", "Write the first part");
      case 2: return cogniaScriptedResponse({ name: "board-report", input: { board, node: "alpha", state: "succeeded", note: "Written.", version: Number(version) } });
      case 3: return cogniaModelResponse("The first part is written.\n\n" + "A long line of it.\n\n".repeat(120));
      case 4: return step("beta", "Write the second part");
      default: return cogniaScriptedResponse({ name: "ask-user", input: { why: "Who gets it", questions: [{ prompt: "Send it to whom?", options: [{ label: "Volunteers" }, { label: "Everyone" }] }] } });
    }
  });
  const { home, frame, start, work } = opened, { ref, side } = await work("Write the first part.");
  assert.equal((await home.ended(ref)).phase, "completed");
  await frame.waitFor("Boolean(document.querySelector('[data-coding-outcome] [data-coding-report-open]'))", 30_000);
  await between(frame);
  await start("Write the second part.");
  await side.waitFor(`document.querySelector(${JSON.stringify(waitingTask)})`, 30_000);
  return { ...opened, side };
}

test("a press on a waiting task puts away the report read over the conversation and leads to the question", { timeout: 120_000 }, async t => {
  const reader = "document.querySelector('[data-coding-report-reader]').checkVisibility()";
  const { frame, side } = await asksInSecondRound(t, async frame => {
    await frame.evaluate("document.querySelector('[data-coding-outcome] [data-coding-report-open]').click()");
    await frame.waitFor(reader, 30_000);
  });
  assert.equal(await frame.evaluate(reader), true, "the report is still being read");
  await side.click(waitingTask, 1, "center", 30_000);
  await frame.waitFor(`${inQuestion} && !${reader}`, 10_000);
});

const talk = "document.querySelector('[data-coding-dialogue]').checkVisibility()", talkTurns = "document.querySelector('[data-coding-turns]')", pageWidth = "document.querySelector('[data-coding-workbench]').clientWidth";
/** The conversation, with no room for a panel beside it. */
const noRoomBeside = `${pageWidth} > 760 && ${pageWidth} <= 1100`;
/** What can take the conversation's place on a page 1100px wide or less: how it is opened, and whether it is on show. */
const PANELS = {
  "results panel": { open: "document.querySelector('[data-coding-results-open]').click()", shown: "document.querySelector('[data-coding-results-close]').checkVisibility()" },
  "change reader": { open: "document.querySelector('[data-coding-outcome] [data-coding-change-open]').click()", shown: "document.querySelector('[data-coding-change-reader]').checkVisibility()" },
};
const doneTask = "[data-coding-tasks] button[data-task=alpha]";
/** What was done at a step that is over stands alone, in the conversation's place. */
const record = "document.querySelector('[data-coding-record-work]')";
const inRecord = `document.hasFocus() && document.activeElement.matches('[data-coding-records] [role=tab][aria-selected=true]') && document.activeElement.textContent.includes('first') && ${record}.checkVisibility()`;

for (const [name, { open, shown }] of Object.entries(PANELS)) for (const waits of [true, false]) test(`where the ${name} takes the conversation's place, a press on a ${waits ? "waiting" : "finished"} task puts it away and shows ${waits ? "the question" : "the record"}`, { timeout: 120_000 }, async t => {
  const { page, frame, side } = await asksInSecondRound(t);
  await page.viewport(1200, 900);
  await frame.waitFor(noRoomBeside, 30_000);
  await frame.waitFor(question + "?.checkVisibility()", 30_000);
  await frame.evaluate(`(()=>{${talkTurns}.dispatchEvent(new WheelEvent('wheel',{deltaY:-10}));${talkTurns}.scrollTop=700;})()`);
  const place = await frame.evaluate<number>(talkTurns + ".scrollTop");
  assert.ok(place > 300, "the reader is in the middle of the conversation");
  await frame.evaluate(open);
  await frame.waitFor(`${shown} && !${talk}`, 30_000);
  await side.click(waits ? waitingTask : doneTask, 1, "center", 30_000);
  await frame.waitFor(`${waits ? inQuestion : inRecord} && !${shown}`, 10_000);
  if (waits) return;
  await frame.evaluate("document.querySelector('[data-coding-records] [data-record-tab=\"\"]').click()");
  await frame.waitFor(`Math.abs(${talkTurns}.scrollTop - ${place}) <= 1`, 10_000);
});

test("a wide page keeps the results panel and the change reader beside what a press on a task shows", { timeout: 120_000 }, async t => {
  const { page, frame, side } = await asksInSecondRound(t);
  await page.viewport(2200, 900);
  await frame.waitFor(pageWidth + " > 1100", 30_000);
  for (const { open, shown } of Object.values(PANELS)) {
    await frame.evaluate(open);
    await frame.waitFor(`${shown} && ${talk}`, 30_000);
    await side.click(waitingTask, 1, "center", 30_000);
    await frame.waitFor(inQuestion, 10_000);
    assert.equal(await frame.evaluate(shown), true);
    await side.click(doneTask, 1, "center", 30_000);
    await frame.waitFor(inRecord, 10_000);
    assert.equal(await frame.evaluate(shown), true);
  }
});

test("a remark half written in the change reader is still there after a press on a task put the reader away", { timeout: 120_000 }, async t => {
  const { page, frame, side } = await asksInSecondRound(t), { open, shown } = PANELS["change reader"], remark = "document.querySelector('[data-coding-line-note] textarea')";
  await page.viewport(1200, 900);
  await frame.waitFor(noRoomBeside, 30_000);
  const review = { review_id: "review", before_text: "old\n", after_text: "new\n", decision: "approved", execution: "applied" };
  const changes = { change: { scope: "run-frozen", run_id: "run", applied: true, coverage: "text-reviews", origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "work" },
    files: [{ path: "guide.md", kind: "modified", added_lines: 1, removed_lines: 1, review }] }, reference: null, output: null, saved_at: null };
  await frame.evaluate(`(()=>{const inner=window.fetch;window.fetch=async(input,init)=>String(input?.url||input).includes('/changeset')?Response.json(${JSON.stringify(changes)}):inner(input,init);})()`);
  await frame.evaluate(open);
  await frame.waitFor("document.querySelector('[data-coding-change-body] [data-line-side=after]')?.checkVisibility()", 30_000);
  await frame.evaluate("document.querySelector('[data-coding-change-body] [data-line-side=after]').click()");
  await frame.waitFor(remark, 10_000);
  await frame.evaluate(`(()=>{const field=${remark};field.value='Keep this l';field.dispatchEvent(new InputEvent('input',{bubbles:true}));})()`);
  await side.click(waitingTask, 1, "center", 30_000);
  await frame.waitFor(`${inQuestion} && !${shown}`, 10_000);
  await frame.evaluate(open);
  await frame.waitFor(`${remark}?.checkVisibility() && ${remark}.value === 'Keep this l'`, 30_000);
});

/** The conversation alone fits, with its way back to the list; the right column is still beside the page. */
const oneAtATime = `${pageWidth} > 0 && ${pageWidth} <= 760`, backToList = "[data-coding-home-open]", report = "document.querySelector('[data-coding-report-reader]')";
/** Leaves the reader in the middle of the conversation, and says where. */
async function readInTheMiddle(frame: Awaited<ReturnType<typeof openConversation>>["frame"]) {
  await frame.waitFor(question + "?.checkVisibility()", 30_000);
  await frame.evaluate(`(()=>{${talkTurns}.dispatchEvent(new WheelEvent('wheel',{deltaY:-10}));${talkTurns}.scrollTop=700;})()`);
  const place = await frame.evaluate<number>(talkTurns + ".scrollTop");
  assert.ok(place > 300, "the reader is in the middle of the conversation");
  return place;
}
const readAt = (place: number) => `${talkTurns}.checkVisibility() && Math.abs(${talkTurns}.scrollTop - ${place}) <= 1`;

/** What the workbench tells the page when the session's tab is closed: no hand touches the page itself. */
const tabClosed = "document.querySelector('[data-coding-workbench]').dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{itemId:null},cancelable:true}))";

for (const [goesOn, leave] of Object.entries({
  "back to the list": (frame: Awaited<ReturnType<typeof openConversation>>["frame"]) => frame.click(backToList),
  "and closed the session's tab": (frame: Awaited<ReturnType<typeof openConversation>>["frame"]) => frame.evaluate(tabClosed),
})) test("a press on a waiting task whose card is still being read does not bring the conversation back once the person went " + goesOn, { timeout: 120_000 }, async t => {
  const { page, frame, side, ask, hold, release, told, settled } = await askingConversation(t);
  await page.viewport(1000, 900);
  const panelWidth = await page.evaluate<number>(widenSidePanel);
  await side.waitFor(`Math.abs(innerWidth - ${panelWidth}) <= 2`);
  await frame.waitFor(`${oneAtATime} && ${talk}`, 30_000);
  await hold("read");
  ask();
  await side.click(waitingTask, 1, "center", 30_000);
  await told();
  await leave(frame);
  await frame.waitFor(`!${talk}`, 10_000);
  await release("read");
  await settled();
  assert.equal(await frame.evaluate(talk), false, "the list stays");
});

for (const width of [1200, 2200]) test(`a report opened from the results panel is seen, and closing it goes back to where the conversation was read, window=${width}`, { timeout: 120_000 }, async t => {
  const { home, page, frame } = await asksInSecondRound(t), { open, shown } = PANELS["results panel"], beside = width > 2000;
  await page.viewport(width, 900);
  await frame.waitFor(beside ? pageWidth + " > 1100" : noRoomBeside, 30_000);
  const place = await readInTheMiddle(frame), opener = "[data-coding-outcome] [data-coding-report-open]";
  await frame.evaluate(open);
  await frame.waitFor(`${shown} && ${talk} === ${beside}`, 30_000);
  await frame.click(opener, 1, "center", 30_000);
  await frame.waitFor(`${report}.checkVisibility() && ${report}.contains(document.activeElement)`, 10_000);
  assert.equal(await frame.evaluate(shown), beside, "the panel stays where there is room for it");
  await frame.click("[data-coding-report-close]");
  await frame.waitFor(`!${report}.checkVisibility() && ${readAt(place)}`, 10_000);
  // Read again, as anything new in the session makes it: the reader stays where they are.
  await page.evaluate("performance.clearResourceTimings()");
  notifyPluginPage({ homeDirectory: home.home, projectId: home.project.project_id }, CODING_PLUGIN_ID);
  await page.wait("performance.getEntriesByType('resource').some(one => one.name.includes('?window='))", { timeoutMs: 10_000 });
  await frame.evaluate("new Promise(done => setTimeout(done, 500))");
  assert.equal(await frame.evaluate(`Math.round(${talkTurns}.scrollTop)`), Math.round(place), "a read of the session moves nobody");
  assert.equal(await frame.evaluate(`document.activeElement.matches('${beside ? opener : "[data-coding-results-open]"}')`), true, "the keyboard is on what opens it again");
});

test("closing a report opened from the results panel goes on following a conversation that was followed", { timeout: 120_000 }, async t => {
  const { page, frame } = await asksInSecondRound(t), { open, shown } = PANELS["results panel"];
  await page.viewport(1200, 900);
  await frame.waitFor(noRoomBeside, 30_000);
  await frame.waitFor(question + "?.checkVisibility()", 30_000);
  const atEnd = `${talkTurns}.checkVisibility() && ${talkTurns}.dataset.follow === 'following' && ${talkTurns}.scrollHeight - ${talkTurns}.scrollTop - ${talkTurns}.clientHeight <= 2`;
  await frame.evaluate("window.molisFollow(document.querySelector('[data-coding-turns]')).toLatest()");
  await frame.waitFor(atEnd, 10_000);
  await frame.evaluate(open);
  await frame.waitFor(`${shown} && !${talk}`, 30_000);
  // More is written while the panel hides the conversation.
  await frame.evaluate(`(()=>{const more=document.createElement('div');more.style.height='600px';${question}.closest('[data-run]').append(more);})()`);
  await frame.click("[data-coding-outcome] [data-coding-report-open]", 1, "center", 30_000);
  await frame.waitFor(`${report}.checkVisibility()`, 10_000);
  await frame.click("[data-coding-report-close]");
  await frame.waitFor(`!${report}.checkVisibility() && ${atEnd}`, 10_000);
});

for (const later of [0, 7]) test(`the round that carries out a plan is seen when it is opened from the results panel that took the conversation's place, rounds since=${later}`, { timeout: 240_000 }, async t => {
  let planning = true, chatting = false, at = 0;
  const beside = Promise.withResolvers<void>();
  t.after(() => beside.resolve());
  const { home, page, frame, id, start, post, another, open: turnTo } = await openConversation(t, async request => {
    const body = JSON.stringify(request);
    // Long enough that what came before is not brought in for being near.
    if (chatting) return cogniaModelResponse("Noted.\n\n" + "A long line of it.\n\n".repeat(120));
    if (planning) return at++ ? cogniaModelResponse("The plan is ready.") : cogniaScriptedResponse({ name: "submit-result", input: { title: "Keep quotes", steps: [{ title: "Read the parser", acceptance: "Name the token kinds" }], blockers: [] } });
    const board = /Confirmed plan on conversation board (\S+?):/.exec(body)?.[1], node = `${/cells (plan-\d+)\./.exec(body)?.[1]}.step-1`;
    const version = Number([...body.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
    switch (++at) {
      case 1: return cogniaScriptedResponse({ name: "board-open", input: { node } });
      // The right column opens for work that is under way: it stays so until the column is there.
      case 2: await beside.promise; return cogniaScriptedResponse({ name: "board-read", input: { board } });
      case 3: return cogniaScriptedResponse({ name: "board-report", input: { board, node, state: "succeeded", note: "Three token kinds.", version } });
      default: return cogniaModelResponse("The step is done.\n\n" + "A long line of it.\n\n".repeat(120));
    }
  });
  const first = await start("Plan how to keep quotes.", "plan");
  assert.equal((await home.ended(first)).phase, "completed");
  const draft = await post<{ plan: { revision: number } }>("/plan", { run_id: first.run_id, expected_revision: 0 });
  const { plan } = await post<{ plan: { revision: number; confirmed: { version_uuid: string } } }>("/plan/confirm", { expected_revision: draft.plan.revision });
  planning = false; at = 0;
  const ref = await start("Carry out the plan.", "execute", { plan_revision: plan.revision, plan_version_uuid: plan.confirmed.version_uuid });
  await page.wait(TASK_COLUMN_SHOWN, { timeoutMs: 30_000 });
  beside.resolve();
  assert.equal((await home.ended(ref)).phase, "completed");
  await frame.waitFor(`document.querySelector('[data-coding-turns] > [data-run="${ref.run_id}"]:not([data-live])')`, 60_000);
  if (later) {
    // Opened again after more rounds than a conversation opens with, the round is only known by its summary.
    chatting = true;
    const other = await another("Another one");
    for (let round = 0; round < later; round++) await home.ended(await start("And note this.", "discuss"));
    for (const session of [other, id]) await turnTo(session);
    await frame.waitFor("document.querySelector('[data-coding-turns] > [data-coding-earlier]')", 30_000);
    assert.equal(await frame.evaluate(`Boolean(document.querySelector('[data-coding-turns] > [data-run="${ref.run_id}"]'))`), false, "the round is not loaded yet");
    await page.wait(TASK_COLUMN_SHOWN, { timeoutMs: 30_000 });
  }
  await page.viewport(1200, 900);
  await frame.waitFor(noRoomBeside, 30_000);
  const { open, shown } = PANELS["results panel"], view = "[data-coding-plan] > details + button + p + button";
  await frame.evaluate(open);
  await frame.waitFor(`${shown} && !${talk} && document.querySelector('${view}')?.checkVisibility()`, 30_000);
  await frame.click(view, 1, "center", 30_000);
  const round = `document.querySelector('[data-coding-turns] > [data-run="${ref.run_id}"]')`;
  await frame.waitFor(`${talk} && !${shown} && document.activeElement === ${round} && Math.abs(${round}.getBoundingClientRect().top - ${talkTurns}.getBoundingClientRect().top) < 80`, 10_000);
});

test("the keyboard reaches the question at every press, however late the browser brings it, and stays on its control when the card is drawn again", { timeout: 120_000 }, async t => {
  const { page, frame, side, ask, settled } = await askingConversation(t);
  ask();
  await frame.waitFor(question + "?.checkVisibility()", 30_000);
  // The press is told to the conversation at once; the keyboard follows as late as a busy machine brings it.
  await page.evaluate(`(()=>{const frame=document.querySelector('[data-work-surface="${CODING_PLUGIN_ID}"] iframe[data-plugin-frame]'),page=frame.contentWindow,later=bring=>setTimeout(bring,150);
    frame.focus=(...given)=>later(()=>HTMLElement.prototype.focus.apply(frame,given));Object.defineProperty(frame,'contentWindow',{configurable:true,get:()=>({focus:()=>later(()=>page.focus())})});
    window.inTime=()=>{delete frame.focus;delete frame.contentWindow;};})()`);
  for (const press of ["late", "late again", "in time", "in time again"]) {
    if (press === "in time") await page.evaluate("window.inTime()");
    await side.click(waitingTask, 1, "center", 30_000);
    await frame.waitFor(inQuestion, 10_000);
    await frame.evaluate("new Promise(done=>setTimeout(done,300))");
    assert.equal(await frame.evaluate(inQuestion), true, press + ": nothing that comes later takes the keyboard from it");
  }
  // The same question told in other words is a card drawn again.
  await frame.evaluate(`${question}.querySelector('[data-ix-option="1"]').focus()`);
  await frame.evaluate(`(()=>{const inner=window.fetch;window.words='';window.fetch=async(input,init)=>{const path=String(input?.url||input);if(!path.includes('?window='))return inner(input,init);
    const answer=await inner(path.replace(/&known=[^&]*/,''),init),read=await answer.json();for(const run of read.runs)for(const item of run.awaiting_input||[])if(item.view)item.view.title=window.words;return new Response(JSON.stringify(read),{status:answer.status,headers:answer.headers});};})()`);
  const redraw = async (words: string) => {
    await frame.evaluate(`void(window.words=${JSON.stringify(words)})`);
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await frame.waitFor(`${question}?.textContent.includes(${JSON.stringify(words)})`, 30_000);
  };
  await redraw("Who gets the reminder");
  assert.equal(await frame.evaluate(`document.activeElement === ${question}.querySelector('[data-ix-option="1"]')`), true);
  // Drawn again while the person writes: the words and the keyboard stay in the composer.
  await page.click(CODING_BOX);
  await page.fill(CODING_BOX, "Meanwhile");
  await redraw("Who is told");
  await settled();
  assert.deepEqual(await page.evaluate(writing), [true, "Meanwhile"]);
});

const pictures = `document.querySelectorAll(${JSON.stringify(CODING_COMPOSER + " [data-composer-remove]")}).length`;
const attach = (name: string) => `(async()=>{const c=document.createElement('canvas');c.width=c.height=4;const blob=await new Promise(r=>c.toBlob(r,'image/png'));
  const data=new DataTransfer();data.items.add(new File([blob],'${name}',{type:'image/png'}));document.querySelector(${JSON.stringify(CODING_BOX)}).dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));})()`;

test("the conversation's words, picture and place are still its own after a subtask's tab and after leaving the page", { timeout: 300_000 }, async t => {
  const { home, page, frame, id, another, draft, start } = await openConversation(t, handsOut("The checklist was reviewed.\n\n" + "A long line of the review.\n\n".repeat(120), async () => "Three steps."));
  const other = await another("Another conversation");
  await home.ended(await start("Ask a subtask to count the steps of the release checklist."));
  await frame.waitFor("document.querySelector('[data-coding-child-conversation]')", 30_000);
  await page.evaluate(codingType("Keep these words"));
  await page.evaluate(attach("shot.png"));
  await page.wait(pictures + " === 1", { timeoutMs: 30_000 });
  const turns = "document.querySelector('[data-coding-turns]')", link = "document.querySelector('[data-coding-child-conversation]')";
  await frame.evaluate(`(()=>{for(const fold of ${turns}.querySelectorAll('details'))if(fold.contains(${link}))fold.open=true;${turns}.dispatchEvent(new WheelEvent('wheel',{deltaY:-10}));${turns}.scrollTop=700;})()`);
  const place = await frame.evaluate<number>(turns + ".scrollTop");
  assert.ok(place > 300, "the reader is in the middle of the conversation");

  // Opened right after a word was typed, before anything was saved: the word is kept.
  await page.evaluate(codingType("Keep these words, all of them"));
  await frame.evaluate(link + ".focus({ preventScroll: true });" + link + ".click()");
  await frame.waitFor("document.querySelector('[data-subtask-live=ready] [data-subtask-messages]')?.checkVisibility()", 30_000);
  await page.wait(box + " === ''", { timeoutMs: 30_000 });
  await frame.evaluate("document.querySelector('[data-coding-record-close]').click()");
  await page.wait(`${box} === 'Keep these words, all of them' && ${pictures} === 1`, { timeoutMs: 30_000 });
  assert.equal(await frame.evaluate(`document.activeElement === ${link}`), true, "the reader is back on what the tab was opened from");
  const back = await frame.evaluate<number>(turns + ".scrollTop");
  assert.ok(Math.abs(back - place) <= 1, `the conversation stands where it was left: ${back} for ${place}`);

  // Away to the project's home and, from there, to another conversation, with the subtask's tab open: nothing of it is lost.
  await frame.evaluate(link + ".click()");
  await page.wait(box + " === ''", { timeoutMs: 30_000 });
  const tab = await page.evaluate<string>("document.querySelector('[data-tab-id][aria-current]').dataset.tabId");
  await page.evaluate("(document.querySelector('[data-tab-home] button') || document.querySelector('[data-tab-home]')).click()");
  await page.wait(`!document.querySelector('iframe[data-plugin-frame="${CODING_PLUGIN_ID}"]').checkVisibility()`, { timeoutMs: 30_000 });
  await page.evaluate(`(document.querySelector('[data-tab-id="${tab}"] .tab-item-trigger') || document.querySelector('[data-tab-id="${tab}"]')).click()`);
  await frame.waitFor("document.querySelector('[data-coding-record-close]')?.checkVisibility()", 30_000);
  await frame.evaluate(codingSelect(other));
  await frame.waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(other)}`, 30_000);
  assert.equal(await draft(), "Keep these words, all of them");
  await page.wait(box + " === ''", { timeoutMs: 30_000 });
  await frame.evaluate(codingSelect(id));
  await page.wait(box + " === 'Keep these words, all of them'", { timeoutMs: 30_000 });
  await frame.waitFor(`Math.abs(${turns}.scrollTop - ${place}) <= 40`, 30_000);
  assert.equal(await draft(other), "");

  // Chosen again and left before its first read has drawn, as quick clicks (or a selection the workbench sends once more) do: the
  // conversation still shows the one before, and the place this one was left at stays its own.
  await frame.evaluate(codingSelect(other));
  await page.wait(box + " === ''", { timeoutMs: 30_000 });
  await frame.evaluate([id, other, id].map(item => codingSelect(item)).join(";"));
  await page.wait(box + " === 'Keep these words, all of them'", { timeoutMs: 30_000 });
  await frame.waitFor(`Math.abs(${turns}.scrollTop - ${place}) <= 40`, 30_000);
});

test("nothing said while a subtask's conversation is not read yet goes to the conversation instead", { timeout: 240_000 }, async t => {
  const { home, page, frame, read, start } = await openConversation(t, handsOut("The checklist was reviewed.", async () => "Three steps."));
  await home.ended(await start("Ask a subtask to count the steps of the release checklist."));
  await frame.waitFor("document.querySelector('[data-coding-child-conversation]')", 30_000);
  // The subtask's read never comes back.
  await frame.evaluate("(()=>{const inner=window.fetch;window.fetch=(input,init)=>/subagents/.test(String(input?.url||input))?new Promise(()=>{}):inner(input,init);})()");
  await frame.evaluate("document.querySelector('[data-coding-child-conversation]').click()");
  await frame.waitFor("document.querySelector('[data-coding-record-child]').checkVisibility()", 30_000);
  const send = `document.querySelector(${JSON.stringify(CODING_SEND)})`;
  await page.evaluate(codingType("Only for the sub-task"));
  await page.wait(send + ".disabled", { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
  assert.equal((await read()).body.runs.length, 1, "no round was started with them");
});

test("each task of one round has a tab of its own, over a report too, and the line is back once the column is put away elsewhere", { timeout: 300_000 }, async t => {
  let turn = 0;
  const open = (id: string, title: string) => cogniaScriptedResponse({ name: "board-open", input: { id, title, onFailure: "block-for-human" } });
  const report = (request: CodingProviderRequest, node: string) => {
    const [, board, version] = [...JSON.stringify(request.messages).matchAll(/board ([a-z0-9-]+) at version (\d+)/g)].at(-1)!;
    return cogniaScriptedResponse({ name: "board-report", input: { board, node, state: "succeeded", note: "Written.", version: Number(version) } });
  };
  const { home, page, frame, work } = await openConversation(t, request => [() => open("alpha", "Write the first part"), () => report(request, "alpha"), () => open("beta", "Write the second part"), () => report(request, "beta"),
    () => cogniaModelResponse("Both parts are written.")][Math.min(turn++, 4)]!());
  const { ref, side } = await work("Write both parts.");
  assert.equal((await home.ended(ref)).phase, "completed");
  const line = (title: string) => `[...document.querySelectorAll('[data-coding-tasks] button[data-task]')].find(node => node.textContent.includes(${JSON.stringify(title)}))`;
  for (const title of ["first", "second"]) await side.waitFor(`Boolean(${line(title)})`, 30_000);
  const tab = "document.querySelector('[data-coding-records] [role=tab][aria-selected=true]')?.textContent";
  await side.evaluate(line("first") + ".click()");
  await frame.waitFor(tab + "?.includes('first')", 30_000);
  await side.evaluate(line("second") + ".click()");
  await frame.waitFor(tab + "?.includes('second')", 30_000);
  assert.equal(await frame.evaluate("document.querySelectorAll('[data-coding-records] [role=tab]').length"), 3, "the conversation and the two tasks");
  // Pressed again with its record on show, the keyboard comes to the record's tab every time.
  for (let press = 0; press < 3; press++) {
    await side.click("[data-coding-tasks] button[data-task=beta]", 1, "center", 30_000);
    await frame.waitFor("document.hasFocus() && document.activeElement.matches('[data-coding-records] [role=tab][aria-selected=true]') && document.activeElement.textContent.includes('second')", 10_000);
  }
  await side.waitFor("document.querySelector('[data-coding-tasks] [aria-current]')?.textContent.includes('second')", 30_000);

  // A report stands over the conversation; a task opened then is what is seen.
  await frame.evaluate("document.querySelector('[data-record-tab]').click()");
  await frame.waitFor("document.querySelector('[data-coding-turns]').checkVisibility()", 30_000);
  await frame.waitFor("Boolean(document.querySelector('[data-coding-outcome] [data-coding-report-open]'))", 30_000);
  await frame.evaluate("document.querySelector('[data-coding-outcome] [data-coding-report-open]').click()");
  await frame.waitFor("document.querySelector('[data-coding-report-reader]').checkVisibility()", 30_000);
  await side.evaluate(line("first") + ".click()");
  await frame.waitFor("document.querySelector('[data-coding-record-work]').checkVisibility() && !document.querySelector('[data-coding-report-reader]').checkVisibility()", 30_000);

  // So is one whose record is on show already, under the report.
  await frame.evaluate("document.querySelector('[data-coding-outcome] [data-coding-report-open]').click()");
  await frame.waitFor("document.querySelector('[data-coding-report-reader]').checkVisibility()", 30_000);
  await side.evaluate(line("first") + ".click()");
  await frame.waitFor("document.querySelector('[data-coding-record-work]').checkVisibility() && !document.querySelector('[data-coding-report-reader]').checkVisibility()", 30_000);

  // The column put away while the conversation is not in front: the conversation says its tasks itself when it is back.
  const here = await page.evaluate<string>("document.querySelector('[data-tab-id][aria-current]').dataset.tabId"), visible = `document.querySelector('iframe[data-plugin-frame="${CODING_PLUGIN_ID}"]').checkVisibility()`;
  await page.evaluate("(document.querySelector('[data-tab-home] button') || document.querySelector('[data-tab-home]')).click()");
  await page.wait("!" + visible, { timeoutMs: 30_000 });
  // Home hides Coding's own tool. Put a shared tool in the column so there is one to close here.
  await page.click('[data-side-tool="files"]');
  await page.wait("document.querySelector('[data-side-body=files]')?.checkVisibility()", { timeoutMs: 30_000 });
  // ⌘\ on a Mac, Ctrl+\ elsewhere (side-panel.ts reads the platform): the full suite runs on Linux.
  await page.evaluate("(()=>{const mac=/Mac|iPhone|iPad|iPod/.test(navigator.platform||'');window.dispatchEvent(new KeyboardEvent('keydown',{key:'\\\\',code:'Backslash',metaKey:mac,ctrlKey:!mac,bubbles:true,cancelable:true}))})()");
  await page.wait("document.body.dataset.sideOpen === 'false'", { timeoutMs: 30_000 });
  await page.evaluate(`(document.querySelector('[data-tab-id="${here}"] .tab-item-trigger') || document.querySelector('[data-tab-id="${here}"]')).click()`);
  await page.wait(visible, { timeoutMs: 30_000 });
  await frame.waitFor("document.querySelector('[data-coding-tasks-line] [data-tasks-glance]')?.checkVisibility()", 30_000);
});

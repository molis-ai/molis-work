import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { CODING_BOX, CODING_COMPOSER, CODING_OPEN, CODING_SEND, codingType } from "./fixtures/coding-composer.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";

// specs/conversation-execution-ui CUI-03, CUI-13, CUI-21～23: the conversation's tasks stand beside it and lead to their records.

const column = `[data-side-body="plugin:${CODING_PLUGIN_ID}/tasks"]`, shown = `document.querySelector(${JSON.stringify(column)})?.checkVisibility() === true`;
const box = `document.querySelector(${JSON.stringify(CODING_BOX)}).value`;

/** A conversation on show in a real workbench, whose round is answered by `respond`; `work` starts the round, `side` is the column's own page. */
async function openConversation(t: TestContext, respond: (request: CodingProviderRequest) => Response | Promise<Response>) {
  const home = await codingProductHost(t, async request => {
    const aside = asideReply(JSON.stringify(request));
    return aside ? cogniaModelResponse(aside) : respond(request);
  }, { memoryExtractAside: true });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID;
  const { session: { session_id: id } } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title: "Release review" });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1440, 900);
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const host = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser),
    evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
  const frame = await pluginFrameBrowser(t, host, CODING_PLUGIN_ID, undefined, `[data-work-surface="${CODING_PLUGIN_ID}"] iframe[data-plugin-frame]`);
  await page.command("Page.navigate", { url: home.origin + "/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID });
  await frame.waitFor(`document.querySelector('[data-coding-session="${id}"]')?.checkVisibility()`, 30_000);
  await frame.click(`[data-coding-session="${id}"]`);
  await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
  const start = async (task: string) => {
    const started = await home.call<{ run: { ref: AgentRunRef } }>(project, api + "/sessions/" + id + "/runs", { task, intent: "collaborate", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    return started.body.run.ref;
  };
  return { home, page, frame, id, start,
    async another(title: string) { return (await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title })).session.session_id; },
    draft: async (of = id) => (await home.call<{ draft: string }>(project, api + "/sessions/" + of)).body.draft,
    read: () => home.call<{ runs: unknown[]; draft: string }>(project, api + "/sessions/" + id),
    async work(task: string) {
      assert.equal(await page.evaluate(shown), false, "a conversation with no tasks opens nothing");
      const ref = await start(task);
      await page.wait(shown, { timeoutMs: 30_000 });
      return { ref, side: await pluginFrameBrowser(t, host, CODING_PLUGIN_ID, column + " iframe") };
    },
  };
}

/** A coordinator that hands one piece to a subtask and then answers with `answer`; the subtask answers with what `child` gives. */
function handsOut(answer: string, child: () => Promise<string>) {
  let dispatched = false;
  return async (request: CodingProviderRequest) => {
    if (!request.tools?.some(tool => tool.name === "dispatch-subagent")) return cogniaModelResponse(await child());
    if (dispatched) return cogniaModelResponse(answer);
    const character = JSON.stringify(request.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];
    assert.ok(character);
    dispatched = true;
    return cogniaScriptedResponse({ name: "dispatch-subagent", input: {
      instruction: "Count the steps of the release checklist", character, tools: ["read", "search", "context-remaining"], idempotencyKey: "release-checklist",
    } });
  };
}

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

test("a task that waits for the person leads to the question itself, and answering there lets it go on", { timeout: 240_000 }, async t => {
  const said: string[] = [];
  const { home, frame, work } = await openConversation(t, request => {
    const turn = said.push(JSON.stringify(request.messages));
    return turn === 1 ? cogniaScriptedResponse({ name: "board-open", input: { id: "reminder", title: "Write the reminder", onFailure: "block-for-human" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "ask-user", input: { why: "Who gets it", questions: [{ prompt: "Send it to whom?", options: [{ label: "Volunteers" }, { label: "Everyone" }] }] } })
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
  await frame.evaluate(`document.querySelector('[data-coding-session="${other}"]').click()`);
  await frame.waitFor(`document.querySelector('[data-coding-session="${other}"]').getAttribute('aria-current') === 'true'`, 30_000);
  assert.equal(await draft(), "Keep these words, all of them");
  await page.wait(box + " === ''", { timeoutMs: 30_000 });
  await frame.evaluate(`document.querySelector('[data-coding-session="${id}"]').click()`);
  await page.wait(box + " === 'Keep these words, all of them'", { timeoutMs: 30_000 });
  await frame.waitFor(`Math.abs(${turns}.scrollTop - ${place}) <= 40`, 30_000);
  assert.equal(await draft(other), "");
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
  await side.waitFor("document.querySelector('[data-coding-tasks] [aria-current]')?.textContent.includes('second')", 30_000);

  // A report stands over the conversation; a task opened then is what is seen.
  await frame.evaluate("document.querySelector('[data-record-tab]').click()");
  await frame.waitFor("document.querySelector('[data-coding-turns]').checkVisibility()", 30_000);
  await frame.waitFor("document.querySelector('[data-coding-turns] [data-coding-report-open]')?.checkVisibility()", 30_000);
  await frame.evaluate("document.querySelector('[data-coding-turns] [data-coding-report-open]').click()");
  await frame.waitFor("document.querySelector('[data-coding-report-reader]').checkVisibility()", 30_000);
  await side.evaluate(line("first") + ".click()");
  await frame.waitFor("document.querySelector('[data-coding-turns]').checkVisibility() && !document.querySelector('[data-coding-report-reader]').checkVisibility()", 30_000);

  // The column put away while the conversation is not in front: the conversation says its tasks itself when it is back.
  const here = await page.evaluate<string>("document.querySelector('[data-tab-id][aria-current]').dataset.tabId"), visible = `document.querySelector('iframe[data-plugin-frame="${CODING_PLUGIN_ID}"]').checkVisibility()`;
  await page.evaluate("(document.querySelector('[data-tab-home] button') || document.querySelector('[data-tab-home]')).click()");
  await page.wait("!" + visible, { timeoutMs: 30_000 });
  await page.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'\\\\',code:'Backslash',metaKey:true,bubbles:true,cancelable:true}))");
  await page.evaluate(`(document.querySelector('[data-tab-id="${here}"] .tab-item-trigger') || document.querySelector('[data-tab-id="${here}"]')).click()`);
  await page.wait(visible, { timeoutMs: 30_000 });
  await frame.waitFor("document.querySelector('[data-coding-tasks-line] [data-tasks-glance]')?.checkVisibility()", 30_000);
});

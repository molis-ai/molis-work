import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunRef, AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID, SESSION_WINDOW } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { observePluginFrames, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { CODING_BOX, CODING_ON_SHOW, CODING_OPEN, codingSelect } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

// Only the local model's replies are scripted. The SDK creates a child of the actual project session.
test("129-2 Coding reopens a saved session and returns from its child conversation with the draft intact", { timeout: 150_000 }, async t => {
  const childAnswer = "The release checklist has three steps.";
  const childResult = childAnswer + "\n\n**Reviewed**<img src=x onerror=bad()>";
  const snippet = 'const  tag = "<review>";';
  let dispatched = false, checked = false;
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    const coordinator = request.tools?.some(tool => tool.name === "delegate-work");
    if (!coordinator && !checked && request.tools?.some(tool => tool.name === "context-remaining")) {
      checked = true;
      return cogniaScriptedResponse({ name: "context-remaining", input: {} });
    }
    if (!coordinator) return cogniaModelResponse(childResult);
    if (dispatched) return cogniaModelResponse("Build, test and publish.\n\n".repeat(55) + "The checklist was reviewed.\n\n```ts\n" + snippet + "\n```");
    dispatched = true;
    return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: {
      instruction: "Report the number of steps in the release checklist: build, test, publish.",
      tools: ["read", "search", "context-remaining"], idempotencyKey: "release-checklist",
    } } });
  }, { memoryExtractAside: true });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID;
  const title = "Release <review>";
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title });
  const sessionPath = api + "/sessions/" + session.session_id;
  const started = await home.call<{ run: { ref: AgentRunRef } }>(project, sessionPath + "/runs", {
    task: "Ask a read-only subtask to review a release checklist with build, test, and publish steps.",
    intent: "execute", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const ref = started.body.run.ref, ended = await home.ended(ref);
  assert.equal(ended.phase, "completed", ended.stop_reason);
  assert.equal(dispatched, true);

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const host = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser),
      evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const frame = await pluginFrameBrowser(t, host, CODING_PLUGIN_ID);
    const next = "/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID;
    const link = '[data-coding-session="' + session.session_id + '"]';
    // Deliver the real list read while the person is pressing a button drawn from the directory.
    observePluginFrames(home.server).observePageClient(CODING_PLUGIN_ID, `
      const request = window.molisWorkRequest;
      const held = new Promise(resolve => { window.releaseList = resolve; });
      window.molisWorkRequest = Object.assign(async (url, options) => {
        const result = await request(url, options);
        if (new URL(url, "http://plugin.invalid").pathname.endsWith("/state")) {
          window.stateHeld = true;
          await held;
          requestAnimationFrame(() => { window.listDelivered = true; });
        }
        return result;
      }, request);
    `);
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(next) });
    await frame.waitFor(`(window.firstSession = document.querySelector(${JSON.stringify(link)}))?.checkVisibility()`, 30_000);
    assert.equal(await frame.evaluate("window.firstSession.textContent"), title);
    assert.equal(await frame.evaluate("!!document.querySelector('[data-coding-session] review')"), false);
    assert.equal(await page.evaluate("!!document.querySelector('[data-coding-workbench]')"), false);
    await frame.waitFor("window.stateHeld", 30_000);
    const press = { ...await frame.point(link), button: "left", clickCount: 1 };
    try {
      await page.command("Input.dispatchMouseEvent", { type: "mousePressed", ...press });
      assert.equal(await frame.evaluate("window.firstSession.matches(':active')"), true);
      await frame.evaluate("window.releaseList()");
      await frame.waitFor("window.listDelivered");
      assert.equal(await frame.evaluate("window.firstSession.matches(':active')"), true, "the read must not interrupt the press");
    } finally { await page.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...press }); }
    await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
    await frame.waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(session.session_id)}`, 30_000);
    assert.equal(await frame.evaluate(`window.firstSession === document.querySelector(${JSON.stringify(link)})`), true,
      "the first full read of the list must preserve the row the person clicked");
    // The way to a subtask's conversation is among the round's steps, under its step.
    const open = "[data-coding-process] [data-coding-child-conversation]";
    await frame.waitFor(`Boolean(document.querySelector('${open}'))`, 30_000);
    await frame.click("[data-coding-process] summary", 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('${open}').checkVisibility()`, 30_000);
    const id = await frame.evaluate<string>(`document.querySelector('${open}').dataset.codingChildConversation`);
    const child = await home.call<AgentSubagentConversation>(project, sessionPath + "/runs/" + ref.run_id + "/subagents/" + encodeURIComponent(id) + "/conversation");
    assert.equal(child.status, 200, JSON.stringify(child.body));
    assert.equal(child.body.child.subagent_id, id);
    assert.equal(child.body.child.state, "completed");
    assert.equal(child.body.child.result, childResult);
    assert.ok(child.body.child.activity?.some(item => item.name === "context-remaining" && item.state === "completed"));
    const read = pageTextForPacks("en", [shippedPagePack("coding", "en")]);
    const resultLines = await frame.evaluate<string[]>("[...document.querySelectorAll('[data-coding-subagents] > details > p')].map(p => p.textContent)");
    assert.ok(resultLines.some(line => line.startsWith(read("coding.call.context") + " · ")), JSON.stringify(resultLines));
    assert.ok(resultLines.includes(read("coding.call.context") + " · " + read("coding.sub.activity-returned")));
    const block = ".coding-turn pre[data-enriched] code.language-ts";
    await frame.waitFor(`document.querySelector('${block} [class^=tok-]')?.checkVisibility()`);
    assert.equal(await frame.evaluate(`document.querySelector('${block}').textContent`), snippet);
    await page.viewport(390, 900);
    await frame.waitFor("innerWidth <= 390");
    const buttonVisible = `(() => {
      const button = document.activeElement, r = button.getBoundingClientRect();
      return button.matches('${open}') && [r.left + 5, r.left + r.width / 2, r.right - 5]
        .every(x => button.contains(document.elementFromPoint(x, r.top + r.height / 2)));
    })()`;
    // Tab to the child's button above a long reply. A late refresh must not follow the end past the focused control.
    await frame.waitFor(`(() => {
      const turns = document.querySelector('[data-coding-turns]');
      return turns.dataset.follow === 'following' && turns.scrollTop > turns.clientHeight;
    })()`);
    // From the control just before it, as the keyboard comes to it.
    await frame.evaluate(`(() => { const all = [...document.querySelectorAll('button, summary, a[href], textarea, [tabindex]:not([tabindex="-1"])')].filter(node => node.checkVisibility() && !node.disabled);
      all[all.indexOf(document.querySelector('${open}')) - 1].focus({ preventScroll: true }); })()`, undefined, "person");
    for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await frame.waitFor(`document.activeElement.matches('${open}:focus-visible')`);
    assert.equal(await frame.evaluate("document.querySelector('[data-coding-turns]').dataset.follow"), "detached");
    await frame.waitFor(buttonVisible);
    // Capture the shell's final write without touching the system clipboard.
    await page.evaluate('Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } }); true');
    assert.equal(await frame.evaluate(`document.querySelector(${JSON.stringify(block + " + .coding-code-copy")}).getBoundingClientRect().height`), 28);
    await frame.click(block + " + .coding-code-copy");
    await page.wait("typeof window.copied === 'string'");
    assert.equal(await page.evaluate("window.copied"), snippet);
    const draft = "Follow up after validation";
    await page.fill(CODING_BOX, draft);
    const input = `document.querySelector(${JSON.stringify(CODING_BOX)}).value`;
    assert.equal(await page.evaluate(input), draft);

    // The subtask opens in a tab of the conversation; each way out of it leaves the reader on the line it was opened from.
    for (const close of ["[data-coding-record-close]", "[data-coding-record-path] [data-record-tab]"]) {
      await frame.click(open, 1, "center", 30_000);
      await frame.waitFor(`document.querySelector('[data-subtask-live=ready] [data-subtask-messages]')?.textContent.includes(${JSON.stringify(childAnswer)})`, 30_000);
      // The subtask's own words never become the page's markup.
      assert.equal(await frame.evaluate("document.querySelector('[data-subtask-messages] img, [data-subtask-messages] [onerror]') === null"), true);
      assert.equal(await frame.evaluate("document.querySelector('[data-coding-turns]').checkVisibility()"), false);
      assert.equal(await frame.evaluate("document.querySelectorAll('[data-coding-records] [role=tab]').length"), 2);
      // The subtask is named by its role in the reader's words, never by its internal id.
      const named = await frame.evaluate<string>("document.querySelector('[data-subtask-head] > strong')?.textContent ?? ''");
      assert.ok(named && named !== child.body.child.role_id, named);
      await frame.click(close, 1, "center", 30_000);
      await frame.waitFor("document.querySelector('[data-coding-turns]').checkVisibility() && !document.querySelector('[data-subtask-messages]')?.checkVisibility()", 30_000);
      await page.wait(input + " === " + JSON.stringify(draft), { timeoutMs: 30_000 });
      assert.equal(await frame.evaluate(`document.activeElement === document.querySelector('${open}')`), true, "the keyboard is back on what opened it");
    }
  } finally { await browser.close(); }
});

// specs/product-experience-polish UXP-17: a conversation is a record of its own: ⌘/Ctrl- or middle-click opens it in a tab behind, once.
test("⌘-click and middle-click open a conversation in a tab behind the list; a plain click goes to it", { timeout: 180_000 }, async t => {
  const { page, frame, another } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const other = await another("Another one"), row = `document.querySelector('[data-coding-session="${other}"]')`;
  const tabs = () => page.evaluate<number>(`document.querySelectorAll('[data-titlebar-tabs] .tab-item[data-item-id="${other}"]').length`);
  await frame.evaluate("document.querySelector('[data-coding-home-open]').click()");
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await frame.waitFor(`${row} && ${CODING_ON_SHOW} === ""`, 30_000);
  assert.equal(await tabs(), 0);
  for (const [name, how] of [["click", { metaKey: true }], ["click", { ctrlKey: true }], ["auxclick", { button: 1 }]] as const) {
    await frame.evaluate(`${row}.dispatchEvent(new MouseEvent(${JSON.stringify(name)},${JSON.stringify({ bubbles: true, cancelable: true, ...how })}))`);
    await page.wait(`document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id="${other}"]')`, { timeoutMs: 30_000 });
    assert.deepEqual([await tabs(), await frame.evaluate(CODING_ON_SHOW)], [1, ""], "one tab behind, and the list stays");
  }
  await frame.click(`[data-coding-session="${other}"]`, 1, "center", 30_000);
  await frame.waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(other)}`, 30_000);
  assert.equal(await tabs(), 1, "the tab already open is the one gone to");
});

test("a conversation moved to the right column stays there while its list opens another in the main area; another Coding opens beside the one being read", { timeout: 180_000 }, async t => {
  const { page, frame, id, another, at } = await openConversation(t, () => cogniaModelResponse("好的。")), other = await another("Another one");
  const tab = (item: string) => `document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id="${item}"]')`;
  await page.evaluate(`(()=>{const node=${tab(id)},at=node.getBoundingClientRect();node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:at.left+8,clientY:at.top+8}));})()`);
  const move = "[...document.querySelectorAll('[role=menuitem], .tab-menu button')].find(node=>node.checkVisibility()&&node.textContent.includes('移到右侧'))";
  await page.wait(move, { timeoutMs: 30_000 }); await page.evaluate(move + ".click()");
  const side = await at("[data-side-pane-tab]"), row = `[data-coding-session="${other}"]`;
  await side.waitFor("document.querySelector('[data-coding-workbench]')", 60_000);
  await side.waitFor("document.querySelector('[data-coding-home-open]')?.checkVisibility()", 30_000);
  // The page takes the column's width: the one it had in the main area would leave most of it cut off.
  assert.equal(await side.evaluate("innerWidth"), await page.evaluate(`document.querySelector('[data-side-pane-tab] iframe[data-plugin-frame]').parentElement.clientWidth`));
  const box = "document.querySelector('[data-coding-input] .mw-composer__input')";
  await side.waitFor(`${box}?.checkVisibility() && !${box}.disabled && document.querySelector('[data-coding-prompt]:enabled')`, 30_000);
  assert.equal(await side.evaluate("document.querySelector('[data-coding-title]').checkVisibility()"), false);
  assert.ok(await side.evaluate(`${box}.clientWidth >= 200 && ${box}.clientHeight >= 60`), "the editor has its own line above the tools");
  assert.equal(await side.evaluate("document.querySelector('[data-coding-prompt]').offsetHeight"), 28);
  await side.click('[data-coding-prompt-way="discuss"]');
  await side.waitFor(`${box}.value.length > 0`);
  assert.equal(await side.evaluate("document.querySelectorAll('[data-coding-turns] [data-run]').length"), 0);
  const draft = await side.evaluate<string>(`${box}.value`);
  await side.evaluate("document.querySelector('[data-coding-home-open]').click()");
  // The list is the plugin's own page: it opens in the main area, and the conversation beside it stays.
  await frame.waitFor(`document.querySelector('${row}')?.checkVisibility()`, 30_000);
  assert.equal(await side.evaluate(CODING_ON_SHOW), id);
  await frame.click(row, 1, "center", 30_000);
  await page.wait(tab(other), { timeoutMs: 30_000 });
  // Beside, Coding opens as it starts: which conversation is then chosen there.
  await frame.waitFor("document.querySelector('[data-coding-open-beside]')", 60_000);
  await frame.evaluate("document.querySelector('[data-coding-open-beside]').click()");
  await page.wait("document.querySelectorAll('[data-tab-pane]').length===2", { timeoutMs: 30_000 });
  assert.equal(await side.evaluate(`${box}.value`), draft);
  await page.click("[data-side-to-main]");
  await page.wait(`${CODING_OPEN} && document.querySelector('${CODING_BOX}').value === ${JSON.stringify(draft)}`, { timeoutMs: 30_000 });
});

test("the archived list restores the last conversation without using the undo toast", { timeout: 120_000 }, async t => {
  const { frame, id, read } = await openConversation(t, () => cogniaModelResponse("Done."));
  await frame.click("#coding-head-more-button");
  await frame.click("[data-coding-archive]");
  await frame.waitFor("document.querySelector('[data-coding-sessions] [data-coding-welcome]')?.checkVisibility()", 30_000);
  const folded = '[data-coding-home-fold="archived"]', restore = `[data-coding-restore="${id}"]`;
  await frame.click(folded);
  await frame.click(restore);
  const row = `[data-coding-sessions] [data-coding-session="${id}"]`;
  await frame.waitFor(`document.querySelector('${row}')?.checkVisibility() && !document.querySelector('${restore}')`, 30_000);
  await frame.click(row);
  await frame.waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(id)}`, 30_000);
  assert.equal((await read()).status, 200);
});

test("Coding lets the person accept a retried helper on both sides of the conversation window", { timeout: 150_000 }, async t => {
  let round = 0, retry = false;
  const handed = new Set<number>();
  const { home, id, open, start, another, frame } = await openConversation(t, request => {
    if (!request.tools?.some(tool => tool.name === "delegate-work") && JSON.stringify(request.messages).includes("CHECK_REPORT")) {
      return retry ? cogniaModelResponse("Report checked.")
        : Response.json({ type: "error", error: { type: "invalid_request_error", message: "The first attempt was refused" } }, { status: 400 });
    }
    if ((round === 1 || round === SESSION_WINDOW + 1) && !handed.has(round)) {
      handed.add(round);
      return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: {
        instruction: "CHECK_REPORT part " + round, tools: ["read"], idempotencyKey: "report-" + round,
      } } });
    }
    return cogniaModelResponse(("Report part " + round + ".\n").repeat(20));
  });
  // Read the first helper through the earlier page and the last through the ordinary refresh.
  const elsewhere = await another("Elsewhere");
  await open(elsewhere);
  const parents: AgentRunRef[] = [];
  for (round = 1; round <= SESSION_WINDOW + 1; round++) {
    const ref = await start("Review report part " + round);
    assert.equal((await home.ended(ref)).phase, "completed");
    if (handed.has(round)) parents.push(ref);
  }
  const session = "/api/plugins/" + CODING_PLUGIN_ID + "/sessions/" + id;
  type Child = AgentSubagentConversation["child"] & { verdict?: { status: string; notes?: string } };
  const readSession = () => home.call<{ subagents: { run_id: string; children: Child[] }[] }>(home.project.project_id, session);
  const view = await readSession();
  const children = parents.map(ref => view.body.subagents.find(group => group.run_id === ref.run_id)!.children[0]!);
  assert.deepEqual(children.map(child => child.state), ["failed", "failed"]);
  await open(id);
  await frame.waitFor("document.querySelector('[data-coding-earlier]') || document.querySelectorAll('[data-coding-subagents] details[data-child] > summary').length >= 2", 30_000);
  await frame.evaluate("document.querySelector('[data-coding-earlier]')?.click()", undefined, "person");
  await frame.click("[data-coding-results-open]", 1, "center", 30_000);
  retry = true;
  for (const child of children.toReversed()) {
    const row = '[data-coding-subagents] details[data-child="' + child.subagent_id + '"]';
    await frame.click(row + " > summary", 1, "center", 30_000);
    await frame.click(row + " > button:not([data-coding-child-conversation])", 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('${row} textarea[data-feedback]') && document.querySelector('${row} > button:not([data-coding-child-conversation]):enabled')`, 20_000);
    const read = await home.call<AgentSubagentConversation>(home.project.project_id, session + "/runs/" + child.parent_run.run_id + "/subagents/" + child.subagent_id + "/conversation");
    assert.equal(read.body.child.state, "completed");
    assert.notEqual(read.body.child.child_run!.run_id, child.child_run!.run_id);
    const heading = `document.querySelector('${row} > summary')?.textContent`, done = await frame.evaluate(heading);
    const box = `document.querySelector('${row} textarea[data-feedback]')`;
    const write = (value: string) => frame.evaluate(`(() => {
      const field = ${box};
      if (field.readOnly || field.disabled) throw new Error("feedback is locked");
      field.focus();
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    })()`, undefined, "person");
    await write("A");
    // The Host records the verdict, but the reply for the older round never reaches the page.
    // For the latest round, the person keeps typing before the reply comes back.
    const lost = child === children[0];
    await frame.evaluate(`(() => {
      const send = window.molisWorkRequest;
      window.molisWorkRequest = Object.assign(async (url, options) => {
        const result = await send(url, options);
        if (options?.body?.action === "accepted") {
          window.molisWorkRequest = send;
          if (${lost}) {
            window.lostVerdict = true;
            throw new Error("The verdict response was lost.");
          }
          await new Promise(resolve => { window.releaseVerdict = resolve; });
        }
        return result;
      }, send);
    })()`);
    await frame.click(row + " > button:not([data-coding-child-conversation])", 1, "center", 30_000);
    if (!lost) {
      await frame.waitFor("typeof window.releaseVerdict === 'function'", 20_000);
      await write("A updated!");
      await frame.evaluate("window.releaseVerdict()");
    }
    await frame.waitFor(`${heading} && ${heading} !== ${JSON.stringify(done)} && document.querySelector('${row} > button:not([data-coding-child-conversation]):enabled')`, 20_000);
    const result = (await readSession()).body.subagents.find(group => group.run_id === child.parent_run.run_id);
    const verdict = result?.children.find(one => one.subagent_id === child.subagent_id)?.verdict;
    assert.equal(verdict?.status, "accepted");
    assert.equal(verdict.notes, "A");
    assert.equal(await frame.evaluate(box + ".value"), lost ? "A" : "A updated!");
  }
  assert.equal(await frame.evaluate("window.lostVerdict"), true);
  // Switch in this same frame and open results before the first read of the other conversation lands.
  await frame.evaluate(`(() => {
    const send = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, options) => {
      if (url.includes(${JSON.stringify("/sessions/" + elsewhere + "?window=")})) {
        window.molisWorkRequest = send;
        await new Promise(resolve => { window.releaseNextRead = resolve; });
      }
      return send(url, options);
    }, send);
  })()`);
  await frame.evaluate(codingSelect(elsewhere));
  await frame.waitFor("typeof window.releaseNextRead === 'function'", 20_000);
  try {
    await frame.click("[data-coding-results-open]", 1, "center", 20_000);
    await frame.waitFor("document.querySelector('[data-coding-results-close]').checkVisibility()", 20_000);
    assert.equal(await frame.evaluate("document.querySelectorAll('[data-coding-subagents] button, [data-coding-queued] button').length"), 0);
    assert.equal(await frame.evaluate("document.querySelector('[data-coding-priority]').disabled"), true);
  } finally {
    await frame.evaluate("window.releaseNextRead()");
  }
  await frame.waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(elsewhere)}`, 20_000);
  await frame.waitFor("!document.querySelector('[data-coding-priority]').disabled", 20_000);
});

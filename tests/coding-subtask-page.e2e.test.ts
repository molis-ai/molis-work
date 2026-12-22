import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunRef, AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { CODING_BOX, CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { openConversation } from "./fixtures/coding-conversation.js";

// Only the local model's replies are scripted. The SDK creates a child of the actual project session.
test("129-2 Coding reopens a saved session and returns from its child conversation with the draft intact", { timeout: 150_000 }, async t => {
  const childAnswer = "The release checklist has three steps.";
  const childResult = childAnswer + "\n\n**Reviewed**<img src=x onerror=bad()>";
  const snippet = 'const  tag = "<review>";';
  let dispatched = false;
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    const coordinator = request.tools?.some(tool => tool.name === "delegate-work");
    if (!coordinator) return cogniaModelResponse(childResult);
    if (dispatched) return cogniaModelResponse("Build, test and publish.\n\n".repeat(55) + "The checklist was reviewed.\n\n```ts\n" + snippet + "\n```");
    const character = JSON.stringify(request.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];
    assert.ok(character);
    dispatched = true;
    return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: {
      instruction: "Report the number of steps in the release checklist: build, test, publish.",
      character, tools: ["read", "search", "context-remaining"], idempotencyKey: "release-checklist",
    } } });
  }, { memoryExtractAside: true });
  const project = home.project.project_id, api = "/api/plugins/" + CODING_PLUGIN_ID;
  const title = "Release <review>";
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + api + "/sessions", { title });
  const sessionPath = api + "/sessions/" + session.session_id;
  const started = await home.call<{ run: { ref: AgentRunRef } }>(project, sessionPath + "/runs", {
    task: "Ask a read-only subtask to review a release checklist with build, test, and publish steps.",
    intent: "collaborate", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model",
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
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(next) });
    const link = '[data-coding-session="' + session.session_id + '"]';
    await frame.waitFor(`(window.firstSession = document.querySelector(${JSON.stringify(link)}))?.checkVisibility()`, 30_000);
    assert.equal(await frame.evaluate("window.firstSession.querySelector('.coding-session-title').textContent"), title);
    assert.equal(await frame.evaluate("!!document.querySelector('[data-coding-session] review')"), false);
    assert.equal(await frame.evaluate("document.querySelectorAll('[data-coding-directory]').length"), 1);
    assert.equal(await frame.evaluate("!!document.querySelector('[data-coding-files-face]')"), true);
    assert.equal(await page.evaluate("!!document.querySelector('[data-coding-workbench]')"), false);
    await frame.click(link);
    await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
    await frame.waitFor(`document.querySelector(${JSON.stringify(link + '[aria-current=true] time')})?.title`, 30_000);
    assert.equal(await frame.evaluate(`window.firstSession === document.querySelector(${JSON.stringify(link)})`), true,
      "the first full directory refresh must preserve the row the person clicked");
    // The way to a subtask's conversation is among the round's steps, under its step.
    const open = "[data-coding-handed] [data-coding-child-conversation]";
    await frame.waitFor(`Boolean(document.querySelector('${open}'))`, 30_000);
    await frame.click("[data-coding-activity] > summary", 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('${open}').checkVisibility()`, 30_000);
    const id = await frame.evaluate<string>(`document.querySelector('${open}').dataset.codingChildConversation`);
    const child = await home.call<AgentSubagentConversation>(project, sessionPath + "/runs/" + ref.run_id + "/subagents/" + encodeURIComponent(id) + "/conversation");
    assert.equal(child.status, 200, JSON.stringify(child.body));
    assert.equal(child.body.child.subagent_id, id);
    assert.equal(child.body.child.state, "completed");
    assert.equal(child.body.child.result, childResult);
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
test("⌘-click and middle-click open a conversation in a tab behind the one being read; a plain click goes to it", { timeout: 180_000 }, async t => {
  const { page, frame, id, another } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const other = await another("Another one"), row = `document.querySelector('[data-coding-session="${other}"]')`;
  const tabs = () => page.evaluate<number>(`document.querySelectorAll('[data-titlebar-tabs] .tab-item[data-item-id="${other}"]').length`);
  const reading = () => frame.evaluate<string | undefined>("document.querySelector('[data-coding-session][aria-current=true]')?.dataset.codingSession");
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await frame.waitFor(row, 30_000);
  assert.equal(await tabs(), 0);
  for (const [name, how] of [["click", { metaKey: true }], ["click", { ctrlKey: true }], ["auxclick", { button: 1 }]] as const) {
    await frame.evaluate(`${row}.dispatchEvent(new MouseEvent(${JSON.stringify(name)},${JSON.stringify({ bubbles: true, cancelable: true, ...how })}))`);
    await page.wait(`document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id="${other}"]')`, { timeoutMs: 30_000 });
    assert.deepEqual([await tabs(), await reading()], [1, id], "one tab behind, and the conversation being read stays");
  }
  await frame.click(`[data-coding-session="${other}"]`, 1, "center", 30_000);
  await frame.waitFor(`${row}?.getAttribute('aria-current')==='true'`, 30_000);
  assert.equal(await tabs(), 1, "the tab already open is the one gone to");
});

test("a conversation moved to the right column still opens another from its list; another Coding opens beside the one being read", { timeout: 180_000 }, async t => {
  const { page, frame, id, another, at } = await openConversation(t, () => cogniaModelResponse("好的。")), other = await another("Another one");
  const tab = (item: string) => `document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id="${item}"]')`;
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await frame.waitFor(`document.querySelector('[data-coding-session="${other}"]')`, 30_000);
  await page.evaluate(`(()=>{const node=${tab(id)},at=node.getBoundingClientRect();node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:at.left+8,clientY:at.top+8}));})()`);
  const move = "[...document.querySelectorAll('[role=menuitem], .tab-menu button')].find(node=>node.checkVisibility()&&node.textContent.includes('移到右侧'))";
  await page.wait(move, { timeoutMs: 30_000 }); await page.evaluate(move + ".click()");
  const side = await at("[data-side-pane-tab]"), row = `[data-coding-session="${other}"]`;
  await side.waitFor("document.querySelector('[data-coding-workbench]')", 60_000);
  await side.evaluate("document.querySelector('[data-coding-directory-back]')?.click()");
  await side.waitFor(`document.querySelector('${row}')?.checkVisibility()`, 30_000);
  await side.click(row, 1, "center", 30_000);
  await page.wait(tab(other), { timeoutMs: 30_000 });
  // Beside, Coding opens as it starts: which conversation is then chosen there.
  await frame.waitFor("document.querySelector('[data-coding-open-beside]')", 60_000);
  await frame.evaluate("document.querySelector('[data-coding-open-beside]').click()");
  await page.wait("document.querySelectorAll('[data-tab-pane]').length===2", { timeoutMs: 30_000 });
});

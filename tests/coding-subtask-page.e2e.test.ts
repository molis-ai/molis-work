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

// Only the local model's replies are scripted. The SDK creates a child of the actual project session.
test("129-2 Coding reopens a saved session and returns from its child conversation with the draft intact", { timeout: 150_000 }, async t => {
  const childAnswer = "The release checklist has three steps.";
  const childResult = childAnswer + "\n\n**Reviewed**<img src=x onerror=bad()>";
  const snippet = 'const  tag = "<review>";';
  let dispatched = false;
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    const coordinator = request.tools?.some(tool => tool.name === "dispatch-subagent");
    if (!coordinator) return cogniaModelResponse(childResult);
    if (dispatched) return cogniaModelResponse("Build, test and publish.\n\n".repeat(55) + "The checklist was reviewed.\n\n```ts\n" + snippet + "\n```");
    const character = JSON.stringify(request.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];
    assert.ok(character);
    dispatched = true;
    return cogniaScriptedResponse({ name: "dispatch-subagent", input: {
      instruction: "Report the number of steps in the release checklist: build, test, publish.",
      character, tools: ["read", "search", "context-remaining"], idempotencyKey: "release-checklist",
    } });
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
    const open = "[data-coding-subagents-of] [data-coding-child-conversation]";
    await frame.waitFor(`document.querySelector('${open}')?.checkVisibility() && document.querySelector('[data-coding-subagents-of]').textContent.includes(${JSON.stringify(childAnswer)})`, 30_000);
    const result = "[data-coding-subagents-of] .coding-child-result .coding-turn";
    assert.equal(await frame.evaluate(`document.querySelector('${result} strong')?.textContent`), "Reviewed");
    assert.equal(await frame.evaluate(`document.querySelector('${result} img, ${result} [onerror]') === null`), true);
    const id = await frame.evaluate<string>(`document.querySelector('${open}').dataset.codingChildConversation`);
    const child = await home.call<AgentSubagentConversation>(project, sessionPath + "/runs/" + ref.run_id + "/subagents/" + encodeURIComponent(id) + "/conversation");
    assert.equal(child.status, 200, JSON.stringify(child.body));
    assert.equal(child.body.child.subagent_id, id);
    assert.equal(child.body.child.state, "completed");
    assert.equal(child.body.child.result, childResult);
    const block = ".coding-turn pre[data-enriched] code.language-ts";
    await frame.waitFor(`document.querySelector('${block} [class^=tok-]')?.checkVisibility()`);
    assert.equal(await frame.evaluate(`document.querySelector('${block}').textContent`), snippet);
    const role = await frame.evaluate<string>("document.querySelector('.coding-child-role').textContent");
    assert.ok(role);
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
    await frame.evaluate("document.querySelector('.coding-child-result summary').focus({ preventScroll: true })", undefined, "person");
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

    const projection = "[data-work-task-float] iframe[data-plugin-frame]";
    const childFrame = await pluginFrameBrowser(t, host, CODING_PLUGIN_ID, undefined, projection);
    for (const close of ["[data-subtask-close]", "[data-subtask-back]"]) {
      await frame.click(open, 1, "center", 30_000);
      await page.wait(`document.querySelector('${projection}')?.checkVisibility()`, { timeoutMs: 30_000 });
      await childFrame.waitFor(`document.querySelector('[data-subtask-live=ready] [data-subtask-messages]')?.textContent.includes(${JSON.stringify(childAnswer)})`, 30_000);
      assert.equal(await childFrame.evaluate("document.querySelector('[data-subtask-head] > strong').textContent"), role);
      assert.equal(await childFrame.evaluate("!!document.querySelector('[data-coding-workbench], [data-coding-directory]')"), false);
      assert.equal(await frame.evaluate("!!document.querySelector('[data-subtask-thread]')"), false);
      await childFrame.click(close, 1, "center", 30_000);
      await page.wait("!document.querySelector('[data-work-task-float]')", { timeoutMs: 30_000 });
      await frame.waitFor(`document.activeElement?.dataset.codingChildConversation === ${JSON.stringify(id)}`, 30_000);
      await frame.waitFor(buttonVisible);
      assert.equal(await page.evaluate(input), draft);
    }
  } finally { await browser.close(); }
});

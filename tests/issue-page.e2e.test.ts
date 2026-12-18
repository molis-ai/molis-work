import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { ISSUES_API, ISSUES_PAGE, issueView } from "./fixtures/issue-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("129-2 Issues draws in both frames, saves the original text and refreshes the other view", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, null);
  assert.ok(browser);
  const capture = await issueView(t, browser);
  const main = await pluginFrameBrowser(t, browser, builtinPluginUuid("issues"));
  const raw = '<em>Review</em> </script><script>window.ran=true</script> https://example.com/';
  await browser.web.post(ISSUES_API + "/create", { type: "bug", title: raw, description: raw });
  await capture.go("/locale?lang=en&next=" + encodeURIComponent(ISSUES_PAGE));
  await main.waitFor("document.querySelector('[data-issue-id]')");
  assert.equal(await browser.evaluate("!!document.querySelector('[data-issue-root]')"), false);
  assert.equal(await main.evaluate("document.querySelector('[data-issue-id] b').textContent"), raw);
  assert.equal(await main.evaluate("!!(window.ran || document.querySelector('[data-issue-list] :is(a,em,script)'))"), false);
  assert.match(await main.evaluate<string>("document.querySelector('[data-issue-composer] textarea').placeholder"), /^What went wrong\?/u);
  assert.doesNotMatch(await main.evaluate<string>("document.querySelector('[data-issue-root]').textContent"), /[一-鿿]/u);
  await main.click("[data-issue-id]");
  await main.waitFor("document.querySelector('[data-issue-text]').textContent");
  assert.equal(await main.evaluate("document.querySelector('[data-issue-text]').textContent"), raw);
  await main.click("[data-issue-back]");
  await main.waitFor("document.activeElement?.hasAttribute('data-issue-id')");
  await capture.chord();
  await capture.composerFocused();
  await capture.press("[data-issue-id]");
  await capture.press("[data-issue-edit]");
  await capture.press("[data-issue-editor] [name=title]");
  await capture.ask("d.activeElement.select()");
  await capture.type("Saved from capture");
  await capture.send();
  await capture.until("$('[data-issue-title]').textContent === 'Saved from capture'");
  await capture.press("[data-issue-back]");
  await capture.escape();
  await main.waitFor("document.querySelector('[data-issue-id] b').textContent === 'Saved from capture'");
  const { items } = await capture.list();
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, "Saved from capture");
  assert.equal((await capture.read(items[0]!.id)).description, raw);
});

test("closing a nested capture frame keeps the next Tab in the visible workbench", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded");
  assert.ok(browser);
  const capture = await issueView(t, browser);
  await capture.viewport(1440);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  await capture.go(ISSUES_PAGE);
  await capture.chord();
  await capture.until("$('[data-issue-composer] textarea')?.checkVisibility()");
  await capture.press("[data-issue-composer] textarea");
  await capture.composerFocused();

  // Folding just this block leaves its title in the panel, not its frame.
  const fold = "[data-side-panel] [data-side-block] [data-side-fold]";
  await browser.click(fold);
  await browser.waitFor(`document.activeElement.matches('${fold}')`);
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  assert.equal(await browser.evaluate(`document.hasFocus() && document.activeElement.matches('${fold}') && document.activeElement.checkVisibility()`), true);
  await browser.click(fold);
  await capture.until("$('[data-issue-composer] textarea')?.checkVisibility()");
  await capture.press("[data-issue-composer] textarea");
  await capture.composerFocused();

  // The capture stands as a block on the right; its own tool puts it away and keeps the focus.
  const tool = `[data-side-tool="${await browser.evaluate<string>("document.querySelector('[data-side-tool][aria-pressed=\"true\"]').dataset.sideTool")}"]`;
  await browser.click(tool);
  await browser.waitFor("document.querySelector('[data-side-panel]').hidden");
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  assert.equal(await browser.evaluate(`document.hasFocus() && document.activeElement.matches(${JSON.stringify(tool)})`), true);
  // The tool is the frame's last control, so the step back is the one that stays in the page: it reaches a visible control,
  // never the frame that just went.
  for (const type of ["rawKeyDown", "keyUp"]) {
    await browser.command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 }, browser.sessionId);
  }
  await browser.waitFor(`document.hasFocus() && document.activeElement.matches(':focus-visible:not(body,${tool})') && document.activeElement.checkVisibility()`);
});

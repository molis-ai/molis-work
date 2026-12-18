import assert from "node:assert/strict";
import test from "node:test";
import { LINGGUANG_PLUGIN_ID as id } from "@molis-ai/molis-work-plugin-lingguang";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pageText } from "./fixtures/page-text.js";

test("PRR-12 RAC-135 Lingguang captures a spark in the stage and opens the saved text in the right panel", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["lingguang", "todo"] });
  assert.ok(browser);
  const { navigate, command, sessionId, projectId, origin } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  const side = await pluginFrameBrowser(t, browser, id, `[data-side-body="plugin:${id}/side"] iframe`);
  const url = `/projects/${projectId}/?openPlugin=${id}`;
  await browser.setViewport(1440, 900);
  const open = (locale: string) => navigate(() => command("Page.navigate", { url: origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(url) }, sessionId));
  await open("zh");
  await stage.waitFor("document.querySelector('[data-lingguang-empty] strong')?.checkVisibility()");
  assert.equal(await stage.evaluate("document.querySelector('[data-lingguang-empty] strong').textContent"), "还没有灵光");
  assert.ok(await stage.evaluate("!!document.querySelector('.mw-empty__mark use[href*=idea]')"));
  assert.equal(await stage.evaluate("document.querySelector('[data-lingguang-dispatch]').textContent"), "复制内容");
  assert.ok(await stage.evaluate("!!document.querySelector('dialog[data-lingguang-confirm]') && !!document.querySelector('[data-lingguang-brainstorm]')"));
  const create = ".mw-stage-tree .tree-create[data-lingguang-capture]";
  await stage.click(create);
  await stage.waitFor("document.querySelector('[data-lingguang-body]').checkVisibility()");
  assert.equal(await stage.evaluate("document.querySelector('[data-lingguang-todo][data-context-intake=todo]').textContent"), "转为待办");
  const text = "Light on the sill <b>today</b>";
  await stage.click("[data-lingguang-body]");
  await stage.frameCommand("Input.insertText", { text });
  await stage.waitFor("document.querySelector('[data-lingguang-save-status]').dataset.mwState === 'saved'");
  await open("en");
  await browser.click(`[data-side-tool="plugin:${id}/side"]`);
  await side.waitFor("document.querySelector('[data-lingguang-id]')?.checkVisibility()");
  assert.equal(await side.evaluate(`document.querySelector('${create}').textContent.trim()`), pageText("en", "lingguang")("lingguang.action.capture"));
  await side.click("[data-lingguang-id]");
  await side.waitFor(`document.querySelector('[data-lingguang-body]').value === ${JSON.stringify(text)}`);
  // The end of the action bar can be wider than a side pane. Scrolling it must not move the editor.
  const bar = "[data-lingguang-stage-workspace] > .plugin-stage-detail-bar";
  const editorLeft = "document.querySelector('[data-lingguang-body]').getBoundingClientRect().left";
  const before = await side.evaluate<number>(editorLeft);
  const point = await side.point("[data-lingguang-back]");
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
  await command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 1200, deltaY: 0 }, sessionId);
  await side.waitFor(`(() => {
    const actions = document.querySelector('${bar}'), end = actions.querySelector('[data-lingguang-discard-current]');
    const r = end.getBoundingClientRect();
    return r.right <= innerWidth && r.left >= 0 && end.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  })()`);
  assert.equal(await side.evaluate(editorLeft), before);
  await side.evaluate("document.querySelector('[data-lingguang-back]').focus()", undefined, "person");
  await side.waitFor("document.activeElement.matches('[data-lingguang-back]')");
  for (let count = 0; count < 10 && !await side.evaluate("document.activeElement.matches('[data-lingguang-todo]')"); count++) {
    for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, sessionId);
  }
  await side.waitFor(`(() => {
    const el = document.activeElement, r = el.getBoundingClientRect();
    return el.matches('[data-lingguang-todo]') && r.left >= 0 && r.right <= innerWidth;
  })()`);
  assert.equal(await side.evaluate(editorLeft), before);
  await side.click("[data-lingguang-back]");
  await side.waitFor("document.querySelector('[data-lingguang-id]').checkVisibility()");
});

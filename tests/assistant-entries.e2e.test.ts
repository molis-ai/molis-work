import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser } from "./fixtures/board-browser.js";

test("workbench, chooser and component board open one Assistant with the page's material and focus", { timeout: 90_000 }, async t => {
  const browser = await openBoardBrowser(t, "seeded", undefined, null);
  if (!browser) return;
  const { navigate, command, sessionId, origin, projectId, waitFor, evaluate } = browser;
  await browser.setViewport(1280, 840);
  const boards = [
    { lang: "zh", label: "正在看：需求说明", group: "等你" },
    { lang: "en", label: "Viewing: 需求说明", group: "Waiting on you" },
    { lang: "ja", label: "閲覧中：需求说明", group: "対応待ち" },
  ];
  const entries = [
    { path: `/projects/${projectId}/`, board: null }, { path: "/", board: null },
    ...boards.map(board => ({ path: `/__ui/catalog/assistant?lang=${board.lang}&work=plan`, board })),
  ];
  for (const { path, board } of entries) {
    await navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
    await waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input')");
    const transitions = await evaluate("[typeof globalThis.molisAssistant, typeof globalThis.molisContextual, typeof globalThis.molisWorkSettings]");
    assert.deepEqual(transitions, ["undefined", "undefined", "undefined"], path);
    if (board) {
      await waitFor("document.querySelector('[data-assistant-head-title]').parentElement.dataset.about === 'board-plan'");
      await evaluate(`document.body.dataset.assistantContext = JSON.stringify({
        plugin_id: 'sample', object: { kind: 'doc', id: 'doc-1', title: '需求说明' }
      })`);
    }
    if (path === "/") await waitFor("document.querySelector('.chooser')?.dataset.selected");
    await evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', {
      detail: { new: true, materials: [{ title: "三处入口共用的选区", text: "保留原文" }] }
    }))`);
    await waitFor(`document.querySelector('[data-assistant-panel]:not([hidden])') &&
      document.querySelector('[data-assistant-context-strip]').textContent.includes("三处入口共用的选区")`);
    assert.equal(await evaluate("document.querySelectorAll('[data-assistant-island]').length"), 1, path);
    assert.equal(await evaluate("document.activeElement === document.querySelector('[data-assistant-composer] .mw-composer__input')"), true, path);
    assert.equal(await evaluate("document.activeElement.value"), "", path);
    if (board) {
      assert.equal(await evaluate("document.querySelector('[data-strip-key=object] .assistant-strip-label')?.textContent"), board.label, path);
      await browser.click("[data-assistant-more]");
      await browser.click("[data-assistant-works-toggle]");
      await waitFor("document.querySelector('[data-assistant-works]:not([hidden]) [data-work-id=board-plan]')");
      assert.equal(await evaluate("document.querySelector('[data-assistant-works] .assistant-works-group').textContent"), board.group, path);
    }
  }
});

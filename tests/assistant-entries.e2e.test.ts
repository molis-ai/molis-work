import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openBoardBrowser } from "./fixtures/board-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { addProjectFolder } from "./fixtures/project-directories-http.js";

test("workbench, chooser and component board open one Assistant with the page's material and focus", { timeout: 90_000 }, async t => {
  const browser = await openBoardBrowser(t, "seeded", undefined, null);
  if (!browser) return;
  const { navigate, command, sessionId, origin, projectId, waitFor, evaluate } = browser;
  await browser.setViewport(1280, 840);
  const boards = [
    { lang: "zh", label: "当前查看：需求说明", group: "待处理" },
    { lang: "en", label: "Viewing: 需求说明", group: "Needs attention" },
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
      const add = "[data-assistant-composer] [data-composer-add]", reference = "[data-assistant-composer] [data-composer-control^='page:']";
      await waitFor("document.querySelector('[data-strip-key=object].is-optional')");
      await browser.click(add);
      await browser.click(reference);
      await waitFor("document.querySelector('[data-strip-key=object]:not(.is-optional)')");
      assert.equal(await evaluate("document.querySelectorAll('[data-strip-key=object]').length"), 1);
      await browser.click(add);
      assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(reference)}))`), false);
      await browser.click(add);
      await browser.click("[data-strip-key=object] .assistant-strip-act");
      await waitFor("!document.querySelector('[data-strip-key=object]:not(.is-optional)')");
      await browser.click("[data-assistant-more]");
      await browser.click("[data-assistant-works-toggle]");
      await waitFor("document.querySelector('[data-assistant-works]:not([hidden]) [data-work-id=board-plan]')");
      assert.equal(await evaluate("document.querySelector('[data-assistant-works] .assistant-works-group').textContent"), board.group, path);
    }
  }
});

test("the Assistant's project knowledge picker previews and quotes a workspace file", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user");
  if (!browser) return;
  const { homeDirectory, web, projectId, origin, navigate, command, sessionId, evaluate, waitFor, click } = browser;
  assert.ok(projectId);
  const folder = join(homeDirectory, "notes");
  const passage = "预算 < 100 & 保留 **备注**";
  const markdown = `# 评审\n\n${passage}\n\n结论\n`;
  await mkdir(folder);
  await writeFile(join(folder, "review.md"), markdown);
  await addProjectFolder(web, projectId, folder, "read");
  const press = async (key: string, windowsVirtualKeyCode: number, modifiers = 0) => {
    const params = { key, code: key, windowsVirtualKeyCode, modifiers };
    await command("Input.dispatchKeyEvent", { type: "keyDown", ...params, ...(key === "Enter" ? { text: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...params }, sessionId);
  };
  await browser.setViewport(1280, 840);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.documentElement.dataset.knowledgePicker === '1' && globalThis.molisWorkMaterials");
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  const inComposer = "document.activeElement.matches('[data-assistant-composer] .mw-composer__input')";
  await waitFor(inComposer);
  const choose = await evaluate<string>("t.text('workbench.assistant-composer.choose-project-knowledge')");
  await command("Input.insertText", { text: "/" }, sessionId);
  await command("Input.insertText", { text: choose }, sessionId);
  await waitFor("document.querySelector('[data-assistant-composer] [data-composer-command][data-active]')");
  await press("Enter", 13);
  await waitFor("document.activeElement.matches('[data-knowledge-picker-query]')");
  await evaluate(`const kind = document.querySelector('[data-knowledge-picker-kind]');
    kind.value = 'files'; kind.dispatchEvent(new Event('change'))`);
  const preview = '[data-knowledge-picker-open$=":review.md"]';
  await waitFor(`document.querySelector('${preview}')`);
  await click(preview);
  await waitFor("document.activeElement.matches('[data-knowledge-picker-preview-body]')");

  await t.test("Markdown preview preserves the file text beside the list and on narrow screens", async () => {
    const visibleText = () => evaluate(`(() => {
      const body = document.querySelector('[data-knowledge-picker-preview-body]');
      return body.checkVisibility() && body.textContent;
    })()`);
    assert.equal(await visibleText(), markdown);
    await browser.setViewport(390, 844);
    assert.equal(await visibleText(), markdown);
  });

  await t.test("Enter on a passage returns focus to Quote and the chosen text reaches the Assistant", async () => {
    await press("Tab", 9, 8); // Shift+Tab from the preview to its toolbar.
    await press("Home", 36);
    await waitFor("document.activeElement.matches('[data-picker-materials=quote]')");
    await press("Enter", 13);
    await waitFor("document.activeElement.matches('[data-picker-materials-passages]')");
    await press("ArrowDown", 40);
    assert.equal(await evaluate("document.querySelector('[data-picker-materials-passages] [aria-selected=true]').textContent"), passage);
    // Hold the real capture so a second Enter lands while the first is still pending.
    const capture = Promise.withResolvers<string>();
    const off = browser.on("Fetch.requestPaused", event => capture.resolve(String(event.requestId)));
    await command("Fetch.enable", { patterns: [{ urlPattern: "*/api/materials/capture" }] }, sessionId);
    const focused = () => evaluate("document.activeElement.dataset.pickerMaterials ?? document.activeElement.tagName");
    try {
      await press("Enter", 13);
      const requestId = await capture.promise;
      assert.equal(await focused(), "quote");
      await press("Enter", 13);
      assert.equal(await evaluate("!!document.querySelector('[data-picker-materials-passages]')"), false);
      await evaluate("document.querySelector('[data-picker-materials=add]').click()");
      assert.equal(await evaluate("document.querySelectorAll('[data-knowledge-picker-chosen] li').length"), 0);
      await command("Fetch.continueRequest", { requestId }, sessionId);
    } finally {
      off();
      await command("Fetch.disable", {}, sessionId);
    }
    await waitFor("document.querySelector('[data-picker-materials-held]:not([hidden]) span')");
    assert.equal(await focused(), "quote");
    await press("End", 35);
    await press("Enter", 13);
    await waitFor("document.querySelector('[data-knowledge-picker-chosen] li')");
    await evaluate(`document.addEventListener("molis:assistant-open", e => window.quoted = e.detail.materials[0].ref, { once: true })`);
    await click("[data-knowledge-picker-confirm]");
    await waitFor("document.querySelector('[data-assistant-context-strip]').textContent.includes('review.md')");
    assert.equal(await evaluate(inComposer), true);
    const ref = await evaluate("window.quoted");
    const read = await web.post<{ text: string }>(`/projects/${projectId}/api/materials/read`, { ref, mode: "text" });
    assert.equal(read.text, passage);
  });

  await t.test("a ticked file still being read keeps Add waiting, so the answer always carries it", async () => {
    const held = Promise.withResolvers<string>();
    const off = browser.on("Fetch.requestPaused", event => held.resolve(String(event.requestId)));
    const add = "document.querySelector('[data-knowledge-picker-confirm]')";
    await evaluate(`(() => { document.addEventListener("molis-work:knowledge-picked", e => window.answered = e.detail, { once: true });
      document.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: "both", selected: [{ title: "引文", ref: window.quoted }] } }));
      const kind = document.querySelector('[data-knowledge-picker-kind]'); kind.value = 'files'; kind.dispatchEvent(new Event('change')); })()`);
    const row = ".knowledge-picker-row:has([data-knowledge-picker-open$=':review.md']) .mw-check";
    await waitFor(`document.querySelector(${JSON.stringify(row)}) && !${add}.disabled`);
    await command("Fetch.enable", { patterns: [{ urlPattern: "*/api/materials/read" }] }, sessionId);
    try {
      await click(row);
      const requestId = await held.promise;
      assert.equal(await evaluate(`${add}.disabled`), true);
      await command("Fetch.continueRequest", { requestId }, sessionId);
    } finally {
      off();
      await command("Fetch.disable", {}, sessionId);
    }
    await waitFor(`!${add}.disabled`);
    await click("[data-knowledge-picker-confirm]");
    assert.deepEqual(await evaluate("window.answered.items.map(item => item.title).sort()"), ["review.md", "引文"].sort());
  });
});

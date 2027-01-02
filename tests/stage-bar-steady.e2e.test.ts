import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// One Chrome for the file; each test still gets its own Home and browser context (#2459).
const chrome = sharedGoalChrome();

/**
 * An editor's bar names what is open, how it stands (saved, in progress) and where it lives; the last arrives after the editor is on
 * screen, and the status word changes with every press. None of that may move a button: a person pressing 「结果」 right after opening a
 * form used to miss it. English, whose words are longest, at a phone's width, a middling one and a desktop's.
 */
for (const plugin of ["form", "ppt"] as const) test(`the ${plugin} editor's buttons stay where they are while its status and place arrive`, { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!browser?.projectId) return;
  const id = builtinPluginUuid(plugin);
  const child = await pluginFrameBrowser(t, browser, id);
  const bench = `document.querySelector('[data-${plugin}=workbench]')`, idle = () => child.waitFor(`${bench}.getAttribute('aria-busy') !== 'true'`);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${browser.projectId}/?openPlugin=${id}`)}` }, browser.sessionId));
  await child.clientReady();
  for (const width of [390, 900, 1440]) {
    await browser.setViewport(width, 950);
    if (await child.evaluate<boolean>(`${bench}.dataset.expanded === 'true'`)) {
      await child.click(`[data-${plugin}-back]`);
      await child.waitFor(`${bench}.dataset.expanded === 'false'`);
    }
    // Every frame the bar shows: where each thing the person can press sits in it.
    await child.evaluate(`(() => {
      cancelAnimationFrame(window.__barFrame);
      const bar = document.querySelector('[data-${plugin}-stage-workspace] > .plugin-stage-detail-bar'), seen = window.__bar = [];
      const frame = () => {
        const at = bar.offsetWidth ? [...bar.querySelectorAll(':scope > *, [data-form-tab], .form-tools > button, .form-tools > details > summary')].filter(node => node.offsetWidth && !node.matches('.plugin-stage-about, [data-form-progress]'))
          .map(node => (node.dataset.${plugin}Back !== undefined ? 'back' : node.textContent.trim().split(/\\s+/).slice(0, 2).join(' ')) + '@' + node.offsetLeft + ',' + node.offsetTop).join(' | ') : '';
        if (at && seen.at(-1) !== at) seen.push(at);
        window.__barFrame = requestAnimationFrame(frame);
      };
      frame();
    })()`);
    await child.click(`[data-${plugin}-new]`);
    // The place is the Host's answer: on a loaded runner it waits its turn behind the other reads a new object starts, on one thread.
    await child.waitFor(`(() => { const where = document.querySelector('[data-${plugin}-stage-workspace] .placement-bar-where')?.textContent; return Boolean(where) && where !== '…'; })()`, 30_000);
    await idle();
    // The parent mirrors the placement bar for geometry only. Keyboard focus belongs to the visible button in the frame.
    const mirror = `[data-work-surface="${id}"] [aria-hidden=true] .placement-bar`;
    await browser.waitFor(`document.querySelector('${mirror}')`);
    assert.equal(await browser.evaluate(`(() => {
      const button = document.querySelector('${mirror}');
      button.focus();
      return document.activeElement === button;
    })()`), false);
    await child.click(`[data-${plugin}-stage-workspace] .placement-bar`);
    await browser.waitFor("document.querySelector('.placement-panel .placement-panel-title')");
    await browser.click(".placement-panel-title");
    for (const type of ["keyDown", "keyUp"])
      await browser.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, browser.sessionId);
    await browser.waitFor("!document.querySelector('.placement-panel')");
    if (plugin === "form") {
      for (const tab of ["preview", "results", "editor"]) {
        await child.click(`[data-form-tab=${tab}]`);
        await child.waitFor(`document.querySelector('[data-form-tab=${tab}][aria-selected=true]') &&
          document.querySelector('[data-form-pane=${tab}]')?.checkVisibility()`);
        await idle();
        if (tab === "preview") assert.ok(await child.evaluate(`(() => {
          const progress = document.querySelector('[data-form-stage-workspace] > .plugin-stage-detail-bar [data-form-progress]');
          return progress.checkVisibility() && progress.textContent.trim() && progress.scrollWidth <= progress.clientWidth + 1;
        })()`));
        // Include a painted frame of the selected tab in the position history.
        await child.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      }
    }
    const seen = await child.evaluate<string[]>("window.__bar");
    assert.equal(seen.length, 1, `${plugin} at ${width}px: the buttons moved\n${seen.join("\n")}`);
    const shown = await child.evaluate<{ title: number; status: boolean; overflow: number }>(`(() => {
      const workspace = document.querySelector('[data-${plugin}-stage-workspace]'), bar = workspace.querySelector(':scope > .plugin-stage-detail-bar');
      const info = ${plugin === "form"} ? workspace.querySelector('[data-form-pane=editor]') : bar;
      const title = info.querySelector('${plugin === "form" ? "[data-form-title]" : "h1"}');
      const status = info.querySelector('[data-${plugin}-editor-status]');
      const fits = status.scrollWidth <= status.clientWidth + 1 && (!status.textContent.trim() || status.checkVisibility());
      return { title: title.clientWidth, status: fits, overflow: bar.scrollWidth - bar.clientWidth };
    })()`);
    assert.ok(shown.title >= 60 && shown.status && shown.overflow <= 1, `${plugin} at ${width}px: title, status and the bar's width ${JSON.stringify(shown)}`);
  }
  if (plugin === "form") {
    // With a question, the primary action can push More onto the next line. Its menu opens towards the left.
    await browser.setViewport(320, 950);
    await child.click("[data-form-add-row] summary");
    await child.click("[data-form-add-question=text]");
    await child.waitFor("document.querySelector('[data-form-publish]').checkVisibility()");
    await idle();
    await child.click(".form-tools summary");
    assert.ok(await child.evaluate(`(() => {
      const menu = document.querySelector('.form-tools .plugin-stage-more-actions').getBoundingClientRect();
      return menu.width > 0 && menu.left >= 0 && menu.right <= innerWidth;
    })()`));
    await child.click(".form-tools summary");
    const morePosition = () => child.evaluate(`(() => {
      const { x, y } = document.querySelector('.form-tools summary').getBoundingClientRect();
      return [x, y];
    })()`);
    const before = await morePosition();
    await child.click("[data-form-tab=preview]");
    await child.waitFor("document.querySelector('[data-form-pane=preview]').checkVisibility()");
    await idle();
    assert.deepEqual(await morePosition(), before);
  }
});

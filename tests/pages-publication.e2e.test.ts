import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { openPagesStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";

for (const width of [1440, 390]) {
  test(`AC-T3-04 Pages ${width}px: an interrupted pin leaves no partial version, and a new pin after reload includes later edits`, { timeout: 90_000 }, async t => {
    const browser = await openGoalBrowser(t, true, undefined, null);
    if (!browser) return;
    const {evaluate, waitFor, click} = await pluginFrameBrowser(t, browser, "pages");
    const { command, sessionId, navigate, origin, projectId, homeDirectory, store: project } = browser;
    await browser.setViewport(width, width === 390 ? 844 : 950, width === 390);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    const openPages = async () => {
      await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=pages` }, sessionId));
      await browser.waitFor("document.querySelector('[data-plugin-id=pages]')");
      if (await browser.evaluate("document.body.dataset.desktopSurface") !== "pages") {
        await browser.click('[data-plugin-strip] [data-plugin-id=pages]');
      }
      await browser.waitFor("document.body.dataset.desktopSurface === 'pages'");
    };
    await openPages(); await click('[data-pages-new]');
    await waitFor("document.querySelector('[data-pages-editor] .ProseMirror')");
    await evaluate(`(() => { const title = document.querySelector('[data-pages-title]'); title.value = '已确认的发布快照'; title.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
    await click('[data-pages-editor] .ProseMirror');
    await command("Input.insertText", { text: "本次成果只包含已经确认的研究结论。" }, sessionId);
    await waitFor("document.querySelector('[data-pages-editor-status]').textContent === '已保存'");
    const pages = openPagesStore(homeDirectory, projectId!), db = openPartitionLibraryDatabase(homeDirectory, projectId!, PAGES_PLUGIN_ID);
    try {
      const original = pages.list()[0]!;
      // A real constraint interrupts only the final publication write; arbitrary triggers are rightly refused by the SQL port.
      const sentinel = pages.create({ title: "Published constraint fixture" });
      pages.update(sentinel.id, { artifact_version: 1 });
      db.exec("CREATE UNIQUE INDEX fail_ui_publication ON pages ((1)) WHERE artifact_version > 0");
      await click('[data-pages-artifact-bar]');
      await waitFor("!document.querySelector('[data-pages-note]').hidden && document.querySelector('[data-pages-note]').textContent.trim() !== '' && document.querySelector('[data-pages-artifact-bar]').textContent === '存为固定版本'");
      // #2345 (F-hc2-27): an unexpected English 5xx is localized on a zh page, so the raw driver text never reaches the note.
      const failureNote = await evaluate<string>("document.querySelector('[data-pages-note]').textContent");
      assert.equal(failureNote, "这次没能完成，请稍后再试。");
      assert.equal(pages.get(original.id).publication_pending, undefined);
      assert.equal(pages.get(original.id).artifact_version, 0);
      assert.equal(project.db.prepare("SELECT 1 FROM artifact_versions WHERE visibility = 'library' AND artifact_id = ?").get("pages-" + original.id), undefined);
      db.exec("DROP INDEX fail_ui_publication");
      pages.delete(sentinel.id);
      await openPages();
      // Opening Pages again reopens the page that was open (on a phone it fills the stage and the list steps aside).
      await waitFor(`document.querySelector('[data-pages-title]')?.value === '已确认的发布快照'`);
      await waitFor("document.querySelector('[data-pages-artifact-bar]').textContent === '存为固定版本'");
      await evaluate(`(() => { const title = document.querySelector('[data-pages-title]'); title.value = '后续编辑仍在文稿中'; title.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
      await waitFor("document.querySelector('[data-pages-editor-status]').textContent === '已保存'");
      const output = reviewEvidenceUrl("action-service/"); await mkdir(output, { recursive: true });
      const screenshot = async (state: string) => writeFile(new URL(`pages-publication-${state}-${width}.png`, output), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
      await screenshot("pending");
      await click('[data-pages-artifact-bar]');
      await browser.waitFor("[...document.querySelectorAll('.placement-toast--done')].some(toast => toast.textContent.includes('后续编辑仍在文稿中') && toast.querySelector('small')?.textContent.includes('第 1 版'))");
      await waitFor("document.querySelector('[data-pages-artifact-bar]').textContent === '再存一个固定版本'");
      const final = pages.get(original.id);
      assert.equal(final.title, "后续编辑仍在文稿中"); assert.equal(final.artifact_version, 1); assert.equal(final.publication_pending, undefined);
      const artifact = project.db.prepare("SELECT payload_json FROM artifact_versions WHERE visibility = 'library' AND artifact_id = ? AND version = 1").get(final.artifact_id) as { payload_json: string };
      assert.equal(JSON.parse(artifact.payload_json).title, "后续编辑仍在文稿中");
      assert.equal(project.db.prepare("SELECT COUNT(*) AS n FROM artifact_versions WHERE visibility = 'library' AND artifact_id = ?").get(final.artifact_id)!.n, 1);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      await waitFor("document.querySelector('.pages-doc-row .mw-entry-status .mw-state-ring')?.dataset.mwState === 'saved'"); // RING-07
      await screenshot("recovered");

      const compare = "[data-pages-compare-versions]", modal = "[data-pages-version-diff]";
      assert.equal(await evaluate(`document.querySelector('${compare}').hidden`), true, "only one version is fixed");
      await evaluate(`(() => { const title = document.querySelector('[data-pages-title]'); title.value = '第二版标题'; title.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
      await click("[data-pages-artifact-bar]");
      await waitFor(`!document.querySelector('${compare}').hidden`);
      await click(compare);
      await waitFor(`document.querySelector('${modal}').open && document.querySelector('[data-pages-version-result]').textContent.includes('第二版标题')`);
      assert.deepEqual(await evaluate("[document.querySelector('[data-pages-version-before]').value, document.querySelector('[data-pages-version-after]').value]"), ["1", "2"]);
      assert.match(await evaluate<string>("document.querySelector('[data-pages-version-status]').textContent"), /未变 1 段 · 修改 0 段/);
      assert.match(await evaluate<string>("document.querySelector('[data-pages-version-result]').textContent"), /后续编辑仍在文稿中/);
      await evaluate(`(() => { const after = document.querySelector('[data-pages-version-after]'); after.value = '1'; after.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor("document.querySelector('[data-pages-version-status]').textContent.includes('两个不同的固定版本')");
      await evaluate(`(() => { const before = document.querySelector('[data-pages-version-before]'); before.value = '2'; before.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor("document.querySelector('[data-pages-version-result]').textContent.includes('改后标题 · 后续编辑仍在文稿中')");
      await click(`${modal} button[type=submit]`);
      assert.equal(await evaluate(`document.querySelector('${modal}').open`), false);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    } finally { db.close(); pages.close(); }
  });
}

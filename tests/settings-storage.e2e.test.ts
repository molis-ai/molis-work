import assert from "node:assert/strict";
import { mkdir, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

test("storage is measured when its page is opened: real sizes by space and by plugin, and no longer once the person leaves", { timeout: 120_000 }, async t => {
  const IMAGES = builtinPluginUuid("images");
  const home = await openTestHome(t);
  const project = await home.createProject("River screening");
  const pictures = join(home.home, "projects", project.project_id, "plugin-files", IMAGES, "pictures");
  await mkdir(pictures, { recursive: true });
  await writeFile(join(pictures, "poster.png"), "");
  await truncate(join(pictures, "poster.png"), 512_000_000);

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/" });
  await page.wait("document.readyState === 'complete' && typeof molisWorkRequest === 'function'");
  await page.evaluate(`(() => {
    const request = globalThis.molisWorkRequest;
    globalThis.reads = [];
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path !== "/api/settings/storage") return request(path, options);
      const read = { left: false };
      reads.push(read);
      options.signal.addEventListener("abort", () => { read.left = true; });
      if (globalThis.held) return new Promise(() => {});
      if (globalThis.lost) throw new Error("lost");
      return request(path, options);
    }, request);
  })()`);
  const program = "performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/assets/molis-work-settings-storage.js')).length";
  const section = async (id: "storage" | "diagnostics") => {
    if (id === "diagnostics") {
      await page.click("[data-directory-panel=settings] [data-settings-section=diagnostics]");
      await page.wait("document.querySelector('[data-settings-panel=diagnostics] [data-call-history-link]')?.checkVisibility()");
      return;
    }
    await page.click("[data-directory-panel=settings] [data-settings-section=storage]");
  };

  await page.click("[data-bar-you]");
  await page.click('#mw-account-menu [data-directory-open="settings"]');
  await page.wait("document.querySelector('[data-settings-panel=appearance]')?.checkVisibility()");
  assert.deepEqual(await page.evaluate(`[${program}, reads.length, document.querySelectorAll("style[data-storage-styles]").length]`), [0, 0, 0]);

  await section("storage");
  const row = `[data-storage-row="${project.project_id}"]`;
  await page.wait(`document.querySelector('${row}')`);
  assert.match(await page.evaluate<string>(`document.querySelector('${row} [data-storage-open]').innerText`), /River screening\s+51\d(?:\.\d)? MB/u);
  assert.match(await page.evaluate<string>("document.querySelector('[data-storage-total]').textContent"), /^5\d\d(?:\.\d)? MB$/u);

  const legend = "document.querySelector('[data-storage-distribution] .storage-legend').innerText";
  assert.match(await page.evaluate<string>(legend), /River screening/u);
  assert.equal(await page.evaluate("document.querySelector('.storage-bar').offsetHeight"), 7);
  const colors = await page.evaluate<string[]>("[...document.querySelectorAll('.storage-bar > span')].map(part => getComputedStyle(part).backgroundColor)");
  assert.ok(colors.length >= 2);
  assert.equal(new Set(colors).size, colors.length);
  // The largest is open; it closes and opens by keyboard, in place.
  const open = `document.querySelector('${row} [data-storage-open]').getAttribute("aria-expanded") + " " + document.querySelector('${row} table').checkVisibility()`;
  assert.equal(await page.evaluate(open), "true true");
  await page.evaluate(`document.querySelector('${row} [data-storage-open]').focus()`);
  for (const shown of ["false false", "true true"]) {
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    assert.equal(await page.evaluate(open), shown);
  }
  assert.match(await page.evaluate<string>(`[...document.querySelectorAll('${row} tbody tr')].map(line => line.innerText).find(line => line.includes("512 MB"))`), /512 MB$/u);

  await page.click('[data-storage-by="plugin"]');
  assert.equal(await page.evaluate("document.querySelector('[data-storage-by=plugin]').getAttribute('aria-pressed')"), "true");
  assert.match(await page.evaluate<string>(`document.querySelector('[data-storage-row="${IMAGES}"]').innerText`), /512 MB[\s\S]*River screening/u);
  assert.doesNotMatch(await page.evaluate<string>(legend), /River screening/u);
  assert.equal(await page.evaluate("reads.length"), 1, "the other view asks for nothing");

  // Opened again it is measured again; leaving for another page or closing the settings ends that.
  await page.evaluate("globalThis.held = true");
  await section("diagnostics");
  await section("storage");
  await page.wait("reads.length === 2");
  assert.equal(await page.evaluate("document.querySelector('[data-storage-measuring]').checkVisibility()"), true);
  await section("diagnostics");
  await page.wait("reads[1].left");
  await section("storage");
  await page.wait("reads.length === 3");
  await page.click("[data-cover-close]");
  await page.wait("reads[2].left");
  await page.click("[data-bar-you]");
  await page.click('#mw-account-menu [data-directory-open="settings"]');
  // A top-level page opens directly when the cover returns.
  await page.wait("reads.length === 4 && document.querySelector('[data-storage-measuring]')?.checkVisibility()");

  // Not measured: asked again by keyboard, the person is taken to what came of it.
  await page.evaluate("globalThis.held = false; globalThis.lost = true");
  await section("diagnostics");
  await section("storage");
  await page.wait("document.querySelector('[data-storage-retry]')?.checkVisibility()");
  await page.evaluate("globalThis.lost = false; document.querySelector('[data-storage-retry]').focus()");
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await page.wait("reads.length === 6 && document.activeElement.matches('[data-storage-by]')");
  await page.click(".storage-head [data-storage-measure]");
  await page.wait("reads.length === 7 && document.querySelector('.storage-head [data-storage-measure]').ariaBusy === 'false'");
});

test("device settings filter deletions locally, restore by id and switch history lists at narrow widths", async t => {
  const home = await openTestHome(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(390, 830);
  await page.command("Page.navigate", { url: home.origin + "/settings/deleted" });
  await page.wait("document.querySelector('[data-deleted-empty]')?.checkVisibility()");
  await page.evaluate(`(() => {
    const original = document.querySelector("[data-deleted-settings]"), root = original.cloneNode(true);
    delete root.dataset.bound;
    original.replaceWith(root);
    const request = globalThis.molisWorkRequest;
    globalThis.deletedReads = 0;
    const items = ["Note", "Task", "Note"].map((kind, i) => ({
      id: String(i), kind, title: "River <b> " + i, by: "Kai", place: "Delta",
      deleted_at: new Date().toISOString(), kept_until: new Date(Date.now()+86400000).toISOString()
    }));
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path !== "/api/settings/deleted") return request(path, options);
      if (options?.method === "POST") {
        globalThis.restored = options.body.id;
        items.splice(items.findIndex(item => item.id === restored), 1);
        return {};
      }
      deletedReads++;
      return {items: structuredClone(items)};
    }, request);
    document.dispatchEvent(new CustomEvent("molis-work:settings-embed", {detail: {root}}));
  })()`);
  await page.wait("document.querySelectorAll('[data-deleted-kinds] button').length === 3");
  const ids = "[...document.querySelectorAll('[data-deleted-restore]')].map(button => button.dataset.deletedRestore)";
  await page.click('[data-deleted-kinds] [data-kind="Note"]');
  assert.deepEqual(await page.evaluate(ids), ["0", "2"]);
  await page.evaluate(`const field = document.querySelector('[data-deleted-search]'); field.value = "missing"; field.dispatchEvent(new Event("input"))`);
  await page.wait("document.querySelector('[data-deleted-no-match]').checkVisibility()");
  assert.equal(await page.evaluate("document.querySelector('[data-deleted-empty]').checkVisibility()"), false);
  await page.click("[data-deleted-clear]");
  assert.deepEqual(await page.evaluate(ids), ["0", "1", "2"]);
  assert.equal(await page.evaluate("deletedReads"), 1);
  await page.click('[data-deleted-restore="1"]');
  await page.wait("deletedReads === 2 && document.querySelectorAll('[data-deleted-restore]').length === 2");
  assert.equal(await page.evaluate("restored"), "1");
  await page.viewport(600, 830);
  await page.command("Page.navigate", { url: home.origin + "/settings/history" });
  await page.wait("document.querySelector('[data-history-view=actions]')?.checkVisibility()");
  const visible = "[...document.querySelectorAll('[data-history-list]')].filter(list => list.checkVisibility()).map(list => list.dataset.historyList)";
  assert.deepEqual(await page.evaluate(visible), ["actions"]);
  await page.click("[data-history-view=judgments]");
  assert.deepEqual(await page.evaluate(visible), ["judgments"]);
});

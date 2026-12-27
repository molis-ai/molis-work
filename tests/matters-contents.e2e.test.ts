import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { addProjectFolder } from "./fixtures/project-directories-http.js";
import { foldConversation, selectMatter } from "./fixtures/workbench-bar.js";

// Use the Web Host's catalog-backed directory reader. The line's background-task fixture owns a different Host.
test("a linked folder belongs to one work item and remains available from that item without a toolbar entry", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { projectPlugins: ["todo"], requireChrome: true });
  assert.ok(browser);
  const { origin, projectId, web, command, sessionId, navigate, click, waitFor, evaluate } = browser;
  const api = (path: string) => `/projects/${projectId}/api/mainline/${path}`;
  const name = "更新周六的入场指引";
  const { item } = await web.post<{ item: { item_id: string } }>(api("items/create"), { name });
  const dir = await mkdtemp(join(tmpdir(), "matter-folder-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "场地资料", "路线"), { recursive: true });
  const folder = await addProjectFolder(web, projectId!, dir, "read");
  await browser.setViewport(1280, 860);
  const shot = async (name: string) => {
    if (!process.env.MATTERS_SHOTS) return;
    const { data } = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    writeFileSync(join(process.env.MATTERS_SHOTS, name + ".png"), Buffer.from(data, "base64"));
  };
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${projectId}/`)}` }, sessionId));
  await foldConversation(browser);
  await click("[data-bar-menu=projects]");
  await click("[data-mainline-all]");
  const opener = `.mt-face [data-mt-refs="${item.item_id}"]`;
  await waitFor(`document.querySelector('${opener}')?.checkVisibility()`);
  await t.test("link a read-only project folder, browse newly added children and remove just the reference", async part => {
    part.after(async () => {
      await evaluate(`document.querySelector("[data-mainline-pick-object-dialog]")?.close(); document.querySelector("#mt-contents[open] [data-ref-close]")?.click()`);
    });
    await click(opener);
    await waitFor("document.querySelector('#mt-contents [data-ref-add]')?.disabled === false");
    await click("#mt-contents [data-ref-add]");
    await waitFor("!!document.querySelector('[data-pick-folder]')");
    await click("[data-pick-folder]");
    const root = `.ml-hold-list > .ml-branch > .ml-branch-row > button[title="${folder.display_name}"]`;
    await waitFor(`document.querySelector('${root}')?.checkVisibility()`);
    await click(root);
    const venue = ".ml-hold-list .ml-branch .ml-branch .ml-branch-row";
    await waitFor(`document.querySelector('${venue} span')?.textContent === "场地资料"`);
    await shot("1c-folder-picker");
    await click(venue + " .mw-btn");
    await waitFor(`document.querySelector("#mt-contents [data-ref-open] span")?.textContent === "场地资料"`);
    const file = join(dir, "场地资料", "路线", "东门入场.md");
    await writeFile(file, "# 从东门入场");
    await click("#mt-contents [data-ref-open]");
    await waitFor(`document.querySelector("#mt-contents .ml-branch span")?.textContent === "路线"`);
    await click("#mt-contents .ml-branch-row button");
    await waitFor(`document.querySelector("#mt-contents .ml-branch .ml-branch span")?.textContent === "东门入场.md"`);
    await shot("1d-folder");
    await click("#mt-contents [data-ref-out]");
    await waitFor("!document.querySelector('#mt-contents [data-ref-open]')");
    const contents = await web.post<{ held: object[] }>(api("items/contents"), { item_id: item.item_id });
    assert.deepEqual(contents.held, []);
    assert.equal(await readFile(file, "utf8"), "# 从东门入场");
    assert.equal(await evaluate("document.querySelector('[data-bar-menu=projects]').hasAttribute('data-matter')"), false);
    await click("#mt-contents [data-ref-close]");
  });

  await t.test("a work item still opens and reopens its own contents without a toolbar entry", async () => {
    await selectMatter(browser, item.item_id, name);
    const opened = `document.querySelector('[data-side-block="item-contents"] [data-ic-add="${item.item_id}"]')?.checkVisibility()`;
    await waitFor(opened);
    assert.equal(await evaluate("!!document.querySelector('[data-side-tool=item-contents]')"), false);
    await shot("11-matter");
    await click('[data-side-block="item-contents"] [data-side-close]');
    await waitFor(`!${opened} && document.querySelector('[data-item-page-contents]')?.checkVisibility()`);
    await click("[data-item-page-contents]");
    await waitFor(opened);
  });
});

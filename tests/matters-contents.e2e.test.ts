import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { addProjectFolder } from "./fixtures/project-directories-http.js";
import { foldConversation, openSideTool, selectMatter } from "./fixtures/workbench-bar.js";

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
    const venue = ".ml-hold-list .ml-branch .ml-branch .ml-branch-row";
    const browseFolders = async () => {
      await click("#mt-contents [data-ref-add]");
      await waitFor("!!document.querySelector('[data-pick-folder]')");
      await click("[data-pick-folder]");
      const root = `.ml-hold-list > .ml-branch > .ml-branch-row > button[title="${folder.display_name}"]`;
      await waitFor(`document.querySelector('${root}')?.checkVisibility()`);
      await click(root);
      await waitFor(`document.querySelector('${venue} span')?.textContent === "场地资料"`);
    };
    await browseFolders();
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
    await browseFolders();
    assert.equal(await evaluate(`!!document.querySelector('${venue} .mw-btn')`), false, "this matter already holds the folder");
    await click("[data-pick-close]");
    await click("#mt-contents [data-ref-close]");
    const inline = `.mt-face [data-mt-thing][data-mt-of="${item.item_id}"]`;
    await part.test("starting a matter reads its folder once for both the line and the pinned preview", async () => {
      const reads: string[] = [];
      await command("Network.enable", {}, sessionId);
      const off = browser.on("Network.requestWillBeSent", (event, session) => {
        const request = event.request as { method: string; url: string; postData: string };
        if (session === sessionId && request.method === "POST" && request.url.endsWith(api("items/contents/view"))) {
          reads.push(JSON.parse(request.postData).item_id);
        }
      });
      try {
        await click(`.mt-face [data-mt-start="${item.item_id}"]`);
        await waitFor(`document.querySelector('${inline} span')?.textContent === "场地资料"
          && document.querySelector('#mt-contents[open][data-pinned] [data-ref-open] span')?.textContent === "场地资料"`);
        assert.deepEqual(reads, [item.item_id]);
      } finally { off(); }
    });
    await click("#mt-contents [data-ref-close]");
    await click('[data-mt-face="all"]');
    await click(`.mt-face [data-mt-open="${item.item_id}"]`);
    await waitFor(`document.querySelector('${inline} span')?.textContent === "场地资料"`);
    await click(opener);
    await waitFor("document.querySelector('#mt-contents [data-ref-out]')?.checkVisibility()");
    const { entries } = await web.post<{ entries: { subject: { kind: string; id: string } }[] }>(api("items/contents/view"), { item_id: item.item_id });
    const empty = `!document.querySelector('#mt-contents [data-ref-open]') && !document.querySelector('${inline}')
      && document.querySelector('.mt-face [data-mt-put="${item.item_id}"]')?.checkVisibility()`;
    await click("#mt-contents [data-ref-out]");
    await waitFor(empty);

    // A change from the workbench's carry menu also reaches both views, without a mainline switch.
    const subject = entries.find(entry => entry.subject.kind === "workspace_folder")!.subject;
    await web.post(api("holds/bind"), { subject, target: { kind: "work_item", id: item.item_id } });
    await evaluate("document.dispatchEvent(new CustomEvent('molis-work:work-item-holds-changed'))");
    await waitFor(`document.querySelector('${inline} span')?.textContent === "场地资料"
      && document.querySelector('#mt-contents [data-ref-open] span')?.textContent === "场地资料"`);
    await click(`.mt-face [data-mt-out][data-mt-of="${item.item_id}"]`);
    await waitFor(empty);
    const contents = await web.post<{ held: object[] }>(api("items/contents"), { item_id: item.item_id });
    assert.deepEqual(contents.held, []);
    assert.equal(await readFile(file, "utf8"), "# 从东门入场");
    assert.equal(await evaluate("document.querySelector('[data-bar-menu=projects]').hasAttribute('data-matter')"), false);
    await click("#mt-contents [data-ref-close]");
    await click('[data-mt-face="line"]');
    await waitFor("document.querySelector('.mt-face > .mt-line')?.checkVisibility()");
  });

  const box = (selector: string) => evaluate<{ left: number; right: number; width: number }>(`(() => {
    const { left, right, width } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { left, right, width };
  })()`);
  const settled = () => evaluate(`new Promise(done => requestAnimationFrame(() =>
    Promise.allSettled(document.getAnimations().filter(a => a.timeline === document.timeline && a.effect?.getTiming().iterations !== Infinity)
      .map(a => a.finished)).then(() => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))))`);
  const centered = async (selector: string) => {
    const input = await box("[data-work-line-slot]"), content = await box(selector);
    assert.ok(Math.abs(content.left - input.left) <= 1 && Math.abs(content.right - input.right) <= 1,
      `${selector} occupies ${content.left}–${content.right}, input occupies ${input.left}–${input.right}`);
  };
  await t.test("the line and input share an axis; the preview follows automatic and manual side widths", async () => {
    const line = ".mt-face > .mt-line";
    await settled();
    const before = await box(line), input = await box("[data-work-line-slot]");
    await click(opener);
    await waitFor("!!document.querySelector('#mt-contents[data-pinned][open]')");
    const auto = async () => {
      await settled();
      const tools = await evaluate<{ left: number; right: number }>(`(() => {
        const buttons = [...document.querySelectorAll('[data-side-tools] > button')].filter(el => el.getClientRects().length);
        return { left: buttons[0].getBoundingClientRect().left, right: buttons.at(-1).getBoundingClientRect().right };
      })()`);
      const panel = await box("#mt-contents");
      assert.equal(panel.width, 320);
      assert.ok(panel.left < tools.left, "the preview has its own reading width");
      assert.equal(panel.right, tools.right);
      assert.ok((await box(line)).right <= panel.left, "the preview leaves the line usable");
      assert.ok(await evaluate(`[...document.querySelectorAll('#mt-contents header button')].filter(el => el.checkVisibility()).every(el => {
        const r = el.getBoundingClientRect(), p = el.closest('dialog').getBoundingClientRect();
        return r.width > 0 && r.left >= p.left && r.right <= p.right;
      })`), "the header actions fit the visible column");
      return { panel, tools };
    };
    // At 1280 a centered line would run into the preview. Keep the input still and leave a
    // frame gap and the line's control inset between the two, even while pointing at a row.
    const middle = await auto();
    assert.ok(input.right > middle.panel.left);
    assert.deepEqual(await box("[data-work-line-slot]"), input);
    assert.deepEqual(await box(line), before);
    assert.equal(before.width, input.width);
    const gutter = await evaluate<number>("(() => { const s = document.querySelector('.mt-scroll'); return s.offsetWidth - s.clientWidth; })()");
    assert.equal(middle.panel.left - before.right - gutter, 20);
    await shot("preview-clearance");
    const wide = 1500;
    await browser.setViewport(wide, 860);
    const full = await auto();
    await centered(line);
    await click("[data-directory-toggle]");
    await waitFor("document.querySelector('[data-workspace]').dataset.directory === 'open'");
    await settled();
    await centered(line);
    await click("[data-directory-toggle]");
    await waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
    await browser.setViewport(800, 860);
    const narrow = await auto();
    assert.ok(narrow.tools.right - narrow.tools.left < full.tools.right - full.tools.left, "the bottom bar fits fewer tools");
    assert.equal(narrow.panel.width, full.panel.width);
    await shot("narrow-rail");
    await browser.setViewport(wide, 860);
    assert.deepEqual(await auto(), full);
    await click("#mt-contents [data-ref-close]");
    await openSideTool(browser, "files");
    await waitFor("document.querySelector('.side-panel-divider')?.checkVisibility()");
    await evaluate("document.querySelector('.side-panel-divider').focus()");
    for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "ArrowLeft", code: "ArrowLeft" }, sessionId);
    await settled();
    const rail = await box("[data-side-panel]");
    assert.equal(rail.width, full.panel.width + 24);
    await centered(line);
    const withTool = await box(line);
    await click(opener);
    await waitFor("document.querySelector('#mt-contents[data-pinned]:modal [data-ref-close]')?.checkVisibility()");
    assert.deepEqual(await box(line), withTool, "the preview does not push the line away from an open tool");
    await click("#mt-contents [data-ref-close]");
    await waitFor("!document.querySelector('#mt-contents[open]')");
    assert.deepEqual(await box(line), withTool);
    assert.ok(await evaluate("document.querySelector('[data-side-block=files]')?.checkVisibility()"));
    assert.deepEqual(await box("[data-side-panel]"), rail);
    await evaluate(`document.documentElement.removeAttribute("data-craft-still");
      window.lineEdges = [];
      requestAnimationFrame(function sample() {
        const r = document.querySelector("${line}").getBoundingClientRect();
        window.lineEdges.push([r.left, r.right]);
        if (!window.sampled) requestAnimationFrame(sample);
      })`);
    await click('[data-side-block="files"] [data-side-close]');
    await waitFor("document.body.dataset.sideOpen !== 'true'");
    await settled();
    const samples = await evaluate<number[][]>("window.sampled = true; window.lineEdges");
    assert.ok(samples.length > 1 && samples.every(([l, r]) =>
      Math.abs(l! - withTool.left) <= 1 && Math.abs(r! - withTool.right) <= 1), JSON.stringify(samples));
    await click(opener);
    await waitFor("!!document.querySelector('#mt-contents[data-pinned][open]')");
    await settled();
    assert.deepEqual(await box("#mt-contents"), rail);
    await centered(line);
    await shot("manual-rail");
    await click("#mt-contents [data-ref-close]");
  });

  await t.test("a lightweight matter opens inline and reopens its own preview without a toolbar entry", async () => {
    await selectMatter(browser, item.item_id, name);
    const line = ".mt-face > .mt-line";
    const heading = `.mt-face [data-stop=now] [data-mt-refs="${item.item_id}"]`;
    const inline = `document.querySelector('.mt-face [data-mt-ask="${item.item_id}"]')?.checkVisibility()`;
    const open = "document.querySelector('#mt-contents[data-pinned][open] [data-ref-add]')?.disabled === false";
    const checkInline = async () => {
      await waitFor(inline);
      assert.equal(await evaluate("!!document.querySelector('[data-side-tool=item-contents]')"), false);
      assert.equal(await evaluate("!!document.querySelector('[data-side-block=item-contents] [data-ic-add]')?.checkVisibility()"), false);
      assert.equal(await evaluate("!!document.querySelector('#mt-contents[open]')"), false);
      await settled();
      await centered(line);
    };
    const showPreview = async () => {
      await click(heading);
      await waitFor(open);
      assert.equal(await evaluate("document.querySelector('#mt-owner').textContent"), name);
      assert.equal(await evaluate(inline), true);
      await settled();
      await centered(line);
    };
    await checkInline();
    await showPreview();
    await shot("11-matter");
    await click("#mt-contents [data-ref-close]");
    await checkInline();
    await showPreview();
    await browser.reloadPage();
    await foldConversation(browser);
    await checkInline();
    await showPreview();
    await shot("restored-item");
    await click("#mt-contents [data-ref-close]");
  });

  await t.test("plugin matters keep the item name and add action in the shared right column", async () => {
    const name = "检查周六放映会的入场路线";
    const { item } = await web.post<{ item: { item_id: string } }>(api("items/create"), {
      create_as: { kind: "todo_item", name }, request_id: "column-todo",
    });
    await evaluate("document.dispatchEvent(new Event('molis-work:plugins-changed'))");
    await waitFor(`!!document.querySelector('[data-ml-pick="${item.item_id}"]')`);
    await selectMatter(browser, item.item_id, name);
    const opened = `document.querySelector('[data-side-block="item-contents"] [data-ic-add="${item.item_id}"]')?.checkVisibility()`;
    await waitFor(opened);
    assert.equal(await evaluate("!!document.querySelector('[data-side-tool=item-contents]')"), false);
    await browser.reloadPage();
    await foldConversation(browser);
    await waitFor(opened);
    await waitFor("document.querySelector('[data-side-block=item-contents] [data-side-ic-empty]')?.checkVisibility()");
    await settled();
    const headerFits = () => evaluate(`(() => {
      const button = document.querySelector('[data-ic-add="${item.item_id}"]');
      const title = button.closest('[data-side-block]').querySelector('.side-ic-head strong');
      const hint = button.parentElement.querySelector('[data-side-ic-empty]');
      const action = button.getBoundingClientRect();
      return title.textContent === ${JSON.stringify(name)} && title.clientWidth > 0 && title.scrollWidth <= title.clientWidth
        && title.scrollHeight <= title.clientHeight && title.getBoundingClientRect().bottom <= action.top
        && hint?.getBoundingClientRect().bottom <= action.top && button.textContent.trim() === button.ariaLabel
        && action.height === 28 && action.left >= button.closest('[data-side-block]').getBoundingClientRect().left
        && action.width > 0 && action.right <= button.closest('[data-side-block]').getBoundingClientRect().right
        && !!button.ariaLabel && button.title === button.ariaLabel;
    })()`);
    assert.ok(await headerFits(), "the item name and add action both fit in the restored column");
    await shot("restored-plugin");
    await browser.setViewport(800, 860);
    await settled();
    assert.ok(await headerFits(), "the item name can wrap above the add action in a narrow column");
    await shot("narrow-item");
    await click(`[data-ic-add="${item.item_id}"]`);
    await waitFor("document.querySelector('[data-pick-folder]')?.checkVisibility()");
    await click("[data-pick-close]");
  });
});

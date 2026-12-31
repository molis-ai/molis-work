import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { saveFirstModel, standInKey } from "./fixtures/first-model-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { ISSUES_API, ISSUES_PAGE, issueView, personalIssues } from "./fixtures/issue-browser.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pageText } from "./fixtures/page-text.js";

function pasteScreenshot(name: string, selector = "[data-issue-composer] textarea") {
  return `(async () => { const c = document.createElement('canvas'); c.width = 320; c.height = 200; c.getContext('2d').fillRect(0, 0, 160, 100);
    const blob = await new Promise(r => c.toBlob(r, 'image/png')); const t = new DataTransfer(); t.items.add(new File([blob], ${JSON.stringify(name)}, { type: 'image/png' }));
    document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true })); return true; })()`;
}

test("129-2 Issues draws in both frames, saves the original text and refreshes the other view", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, null);
  assert.ok(browser);
  const capture = await issueView(t, browser);
  const main = await pluginFrameBrowser(t, browser, builtinPluginUuid("issues"));
  const raw = '<em>Review</em> </script><script>window.ran=true</script> https://example.com/';
  const description = raw + "\r\n  Part two  \n";
  await browser.web.post(ISSUES_API + "/create", { type: "bug", title: raw, description });
  await capture.go("/locale?lang=en&next=" + encodeURIComponent(ISSUES_PAGE));
  await main.waitFor("document.querySelector('[data-issue-id]')");
  assert.equal(await browser.evaluate("!!document.querySelector('[data-issue-root]')"), false);
  assert.equal(await main.evaluate("document.querySelector('[data-issue-id] strong').textContent"), raw);
  assert.equal(await main.evaluate("!!(window.ran || document.querySelector('[data-issue-list] :is(a,em,script)'))"), false);
  assert.match(await main.evaluate<string>("document.querySelector('[data-issue-composer] textarea').placeholder"), /^Describe the issue/u);
  assert.doesNotMatch(await main.evaluate<string>("document.querySelector('[data-issue-root]').textContent"), /[一-鿿]/u);
  await main.click("[data-issue-id]");
  await main.waitFor("document.querySelector('[data-issue-text]').textContent");
  assert.equal(await main.evaluate("document.querySelector('[data-issue-text]').textContent"), description);
  await browser.click("[data-directory-toggle]");
  const group = `.mw-text-dir__group[data-directory-place="${builtinPluginUuid("issues")}"]`;
  await browser.waitFor(`document.querySelector('[data-dir-owner="${builtinPluginUuid("issues")}"] [data-dir-search]')?.checkVisibility()`);
  const overlay = await browser.evaluate("document.querySelector('[data-workspace]').dataset.directory === 'over'");
  await browser.click(group);
  await main.waitFor("document.querySelector('[data-issue-id]')?.checkVisibility() && !document.querySelector('[data-issue-back]').checkVisibility()");
  await main.click("[data-issue-id]");
  await main.waitFor("document.querySelector('[data-issue-edit]')?.checkVisibility()");
  await main.click("[data-issue-edit]");
  await main.click("[data-issue-editor] [name=title]");
  await main.frameCommand("Input.insertText", { text: "Draft" });
  if (overlay) {
    await browser.waitFor("document.querySelector('[data-workspace][data-directory=closed]')");
    await browser.click("[data-directory-toggle]");
    await browser.waitFor(`document.querySelector('${group}')?.checkVisibility()`);
  }
  await browser.click(group);
  await main.waitFor("document.querySelector('[data-issue-dialog]')?.open");
  await main.click('[data-issue-dialog] [value="cancel"]');
  await main.waitFor("!document.querySelector('[data-issue-dialog]').open && document.querySelector('[data-issue-editor] [name=title]').value.includes('Draft')");
  if (await browser.evaluate("document.querySelector('[data-workspace]').dataset.directory !== 'closed'")) await browser.click("[data-directory-toggle]");
  await main.click("[data-issue-cancel]");
  await main.waitFor("document.querySelector('[data-issue-edit]')?.checkVisibility()");
  await main.click("[data-issue-back]");
  await main.waitFor("document.activeElement?.hasAttribute('data-issue-id')");
  await capture.chord();
  await capture.composerFocused();
  await capture.press("[data-issue-find]");
  assert.equal(await capture.ask("$('[data-issue-filter]').classList.contains('mw-input')"), true, "side issue filter input carries .mw-input");
  await capture.type("no-such-recent-record");
  await capture.until("$('.issues-recent [role=status]').checkVisibility() && !$('[data-issue-id]').checkVisibility()");
  await capture.escape();
  await capture.until("d.activeElement === $('[data-issue-find]') && $('[data-issue-id]').checkVisibility()");
  await capture.press("[data-issue-id]");
  await capture.press("[data-issue-edit]");
  await capture.until("$('[data-issue-editor] [name=title]').checkVisibility()");
  const editorFits = async () => {
    assert.equal(await capture.ask("$('[data-issue-editor] [data-issue-model-use]').checkVisibility() && !$('[data-issue-editor] [data-issue-model-use] span').checkVisibility()"), true);
    assert.deepEqual(await capture.ask(`[...d.querySelectorAll('[data-issue-editor] :is(input,textarea,button), .issues-detail-bar button')]
      .filter(node => node.checkVisibility()).flatMap(node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.left >= 0 && box.right <= innerWidth && (node.tagName !== 'BUTTON' || node.scrollWidth <= node.clientWidth)
          ? [] : [[node.name || node.textContent, box.left, box.right, innerWidth]];
      })`), [], "the fields, types and actions stay inside the capture frame");
    assert.equal(await capture.ask("$('[data-issue-page]').scrollWidth <= $('[data-issue-page]').clientWidth"), true);
  };
  await editorFits();
  const touch = async (enabled: boolean) => {
    const options = enabled ? { enabled, maxTouchPoints: 1 } : { enabled };
    await browser.command("Emulation.setTouchEmulationEnabled", options, browser.sessionId);
    await capture.frame.frameCommand("Emulation.setTouchEmulationEnabled", options);
  };
  await touch(true);
  await capture.until("matchMedia('(pointer: coarse)').matches");
  await editorFits();
  const targets = await capture.ask<number[][]>(`[...d.querySelectorAll('[data-issue-editor] [data-type]')].map(node => {
    const { width, height } = node.getBoundingClientRect();
    return [width, height];
  })`);
  assert.ok(targets.length === 3 && targets.every(([w, h]) => w >= 44 && h >= 44), JSON.stringify(targets));
  await capture.point("[data-issue-editor] [data-issue-save]");
  await touch(false);
  await capture.press("[data-issue-editor] [data-type=feature]");
  await capture.until("$('[data-issue-editor] [data-type=feature]').ariaPressed === 'true'");
  await capture.press("[data-issue-editor] [name=title]");
  await editorFits();
  await capture.ask("d.activeElement.select()");
  await capture.type("Saved from capture");
  await capture.send();
  await capture.until("$('[data-issue-title]').textContent === 'Saved from capture'");
  await capture.press("[data-issue-back]");
  await capture.escape();
  await main.waitFor("document.querySelector('[data-issue-id] strong').textContent === 'Saved from capture'");
  const { items } = await capture.list();
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, "Saved from capture");
  assert.equal(items[0]?.type, "feature");
  const id = items[0]!.id;
  assert.equal((await capture.read(id)).description, description, "editing the title and type keeps the original line endings");

  await browser.setViewport(390, 680);
  await main.waitFor("innerWidth <= 390 && document.querySelector('[data-issue-id]')?.checkVisibility()");
  await main.click("[data-issue-id]");
  await main.click("[data-issue-edit]");
  await main.waitFor("document.querySelector('[data-issue-editor] [name=description]')?.checkVisibility()");
  assert.equal(await main.evaluate(`(() => {
    const text = document.querySelector('[data-issue-editor] [name=description]');
    const bar = document.querySelector('[data-issue-editor] .issues-bar');
    return bar.getBoundingClientRect().top >= text.getBoundingClientRect().bottom;
  })()`), true, "the save controls leave the full description clear");
  await main.click("[data-issue-cancel]");
  await main.waitFor("document.querySelector('[data-issue-text]')?.checkVisibility()");
  assert.equal(await main.evaluate("document.querySelector('[data-issue-text]').textContent"), description);
  await main.click("[data-issue-back]");
  await main.waitFor("document.activeElement?.hasAttribute('data-issue-id')");
  await browser.setViewport(1440, 900);

  // Editing only the type must leave a newer write in another view alone, even when the fields normalize CRLF.
  const title = "Two  lines\r\nwith spacing";
  await browser.web.post(ISSUES_API + "/update", { id, title });
  await main.click("[data-issue-id]");
  await main.waitFor(`document.querySelector('[data-issue-title]').textContent === ${JSON.stringify(title)}`);
  await main.click("[data-issue-edit]");
  assert.equal(await main.evaluate("document.querySelector('[data-issue-editor] [name=title]').value"), title.replace("\r\n", "\n"));
  const newer = { title: title + " changed elsewhere", description: description + "Last line" };
  await browser.web.post(ISSUES_API + "/update", { id, ...newer });
  await main.click("button[data-type=bug]");
  await main.click("[data-issue-save]");
  await main.waitFor("document.querySelector('[data-issue-editor]').hidden");
  const edited = await capture.read(id);
  assert.deepEqual([edited.type, edited.title, edited.description], ["bug", newer.title, newer.description]);
  await main.click("[data-issue-back]");

  // Let a real saved record finish reading after a held draft opens. It must not take the draft's place.
  await main.evaluate(`(() => {
    const form = document.querySelector('[data-issue-composer]');
    form.elements.description.value = "A held issue";
    form.requestSubmit();
  })()`);
  await main.waitFor("document.querySelector('[data-issue-id][data-state=held]')");
  await main.evaluate(`(() => {
    const original = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const reply = await original(url, init);
      if (String(url).endsWith('/read?id=${id}')) await new Promise(resolve => window.releaseRead = resolve);
      return reply;
    }, original);
  })()`);
  await main.click("[data-issue-saved]");
  await main.waitFor("typeof window.releaseRead === 'function'");
  await main.click("[data-issue-id][data-state=held]");
  await main.waitFor("!document.querySelector('[data-issue-editor]').hidden");
  await main.click("button[data-type=experience]");
  await main.evaluate("window.releaseRead()");
  await main.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  assert.equal(await main.evaluate("document.querySelector('[data-issue-editor]').hidden"), false);
  assert.equal(await main.evaluate("document.querySelector('[data-issue-editor] [name=description]').value"), "A held issue");
  await main.evaluate(pasteScreenshot("held.png", "[data-issue-editor] [name=description]"));
  await main.waitFor("document.querySelector('[data-issue-edit-shots] figure')");
  await browser.reloadPage();
  await main.waitFor("document.querySelector('[data-issue-id][data-state=held]')");
  await main.click("[data-issue-id][data-state=held]");
  await main.waitFor("!document.querySelector('[data-issue-editor]').hidden");
  assert.equal(await main.evaluate("document.querySelector('button[data-type=experience]').getAttribute('aria-pressed')"), "true");
  assert.ok((await main.evaluate<string>("document.querySelector('[data-issue-flag]').textContent")).includes(pageText("en", "issues")("issues.capture.unfinished-shots")));

  // The deletion dialog covers later saves to this issue. A refresh can replace the object behind it.
  await main.click("[data-issue-back]");
  await main.click("[data-issue-saved]");
  await main.waitFor("document.querySelector('[data-issue-delete]')?.checkVisibility()");
  await main.click("[data-issue-delete]");
  await main.waitFor("document.querySelector('[data-issue-dialog]')?.open");
  const renamed = "Updated while the dialog is open";
  await browser.web.post(ISSUES_API + "/update", { id, title: renamed });
  await main.waitFor(`document.querySelector('[data-issue-title]').textContent === ${JSON.stringify(renamed)}`);
  await main.click('[data-issue-dialog] [value="confirm"]');
  await main.waitFor("document.querySelector('[data-issue-home]').checkVisibility() && !document.querySelector('[data-issue-saved]')");
  assert.equal((await capture.list()).items.length, 0);
  assert.ok(await main.evaluate("document.querySelector('[data-issue-id][data-state=held]')?.checkVisibility()"));
});

test("Issues retains edits after losing a successful capture reply", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, null);
  assert.ok(browser);
  const capture = await issueView(t, browser);
  const main = await pluginFrameBrowser(t, browser, builtinPluginUuid("issues"));
  await capture.go("/locale?lang=en&next=" + encodeURIComponent(ISSUES_PAGE));
  const editor = "document.querySelector('[data-issue-editor]')";
  const change = (name: "title" | "description", value: string) => main.evaluate(`((input) => {
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })(${editor}.elements.${name})`);
  const held = "[data-issue-id][data-state=held]";
  for (const action of ["save", "redo"]) {
    await main.waitFor("document.querySelector('[data-issue-list]:not([aria-busy])')");
    await main.evaluate(`(() => {
      const form = document.querySelector('[data-issue-composer]');
      form.elements.description.value = "First report";
      form.elements.description.dispatchEvent(new Event('input', { bubbles: true }));
      form.requestSubmit();
    })()`);
    await main.waitFor(`document.querySelector('${held}')`);
    await main.click(held);
    await main.waitFor(`${editor}.checkVisibility()`);
    await change("title", "Export stalled");
    await main.click("button[data-type=bug]");
    // The request reaches the real store. Lose only the first reply in this frame.
    await main.evaluate(`(() => {
      const original = window.molisWorkRequest;
      delete window.lostCapture;
      window.molisWorkRequest = Object.assign(async (url, init) => {
        const reply = await original(url, init);
        if (String(url).endsWith('/capture')) {
          window.molisWorkRequest = original;
          window.lostCapture = reply.id;
          throw Object.assign(new Error('Lost capture reply'), { status: 0 });
        }
        return reply;
      }, original);
    })()`);
    await main.click("[data-issue-save]");
    await main.waitFor(`window.lostCapture && !${editor}.inert`);
    const id = await main.evaluate<string>("window.lostCapture");
    const title = "Export from another view\r\n" + action;
    await browser.web.post(ISSUES_API + "/update", { id, title, type: "experience" });
    const before = await capture.read(id);
    const description = "First report\n  More detail " + action;
    await change("description", description);
    if (action === "save") {
      await main.evaluate(pasteScreenshot("detail.png", "[data-issue-editor] [name=description]"));
      await main.waitFor("document.querySelector('[data-issue-edit-shots] figure')");
    } else {
      await browser.reloadPage();
      await main.waitFor("document.querySelector('[data-issue-list]:not([aria-busy])')");
      assert.ok(await main.evaluate(`document.querySelector('${held}')?.checkVisibility()`), "refresh keeps unsaved edits to an already recorded issue");
      await main.click(held);
      await main.click("button[data-type=feature]");
    }
    await main.click(`[data-issue-${action}]`);
    const cancel = pageText("en", "issues")("issues.editor.cancel");
    await main.waitFor(`document.querySelector('[data-issue-detail]').hidden || document.querySelector('[data-issue-cancel]').textContent === ${JSON.stringify(cancel)}`);
    assert.equal(await main.evaluate(`${editor}.checkVisibility()`), true, "show the recovered edits for review");
    assert.equal(await main.evaluate("document.querySelector('[data-issue-flag]').textContent"), pageText("en", "issues")("issues.capture.review-edits"));
    const type = action === "save" ? "experience" : "feature";
    assert.deepEqual(await main.evaluate(`[${editor}.elements.title.value, ${editor}.dataset.type, ${editor}.elements.description.value]`),
      [title.replace("\r\n", "\n"), type, description]);
    assert.deepEqual(await capture.read(id), before, "do not overwrite the other view or create another version before confirmation");
    await main.click("[data-issue-save]");
    await main.waitFor("document.querySelector('[data-issue-view]').checkVisibility()");
    const saved = await capture.read(id);
    assert.deepEqual([saved.title, saved.type, saved.description, saved.images.map(image => image.name), saved.version],
      [title, type, description, action === "save" ? ["detail.png"] : [], before.version + 1]);
    assert.equal((await capture.list()).items.length, action === "save" ? 1 : 2);
    await main.click("[data-issue-back]");
    await main.waitFor("document.querySelector('[data-issue-home]').checkVisibility()");
  }
});

test("Issues shows the full screenshot error in the editor and preserves the text", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, null);
  assert.ok(browser);
  await personalIssues(browser);
  const main = await pluginFrameBrowser(t, browser, builtinPluginUuid("issues"));
  const title = "Export stops\nafter the first page";
  await browser.web.post(ISSUES_API + "/create", { type: "bug", title, description: "First line\n  Second line" });
  for (const [locale, width] of [["en", 390], ["ja", 1024], ["zh", 1440]] as const) {
    await browser.setViewport(width, 920);
    await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(ISSUES_PAGE) }, browser.sessionId));
    const words = pageText(locale, "issues");
    const disclosure = (form: string) => "document.querySelector('[data-issue-" + form + "] [data-issue-model-use]')";
    await main.waitFor(disclosure("composer") + "?.checkVisibility()");
    assert.equal(await main.evaluate(disclosure("composer") + ".innerText.trim()"), words("issues.composer.model-use"));
    await main.click("[data-issue-saved]");
    await main.click("[data-issue-edit]");
    const editor = disclosure("editor");
    await main.evaluate(pasteScreenshot("price.png", "[data-issue-editor] [name=description]"));
    await main.waitFor(editor + ".querySelector('span').checkVisibility()");
    assert.equal(await main.evaluate(editor + ".querySelector('span').innerText.trim()"), words("issues.shots.model-use"));
    assert.ok(await main.evaluate(`((p) => p.scrollWidth <= p.clientWidth && p.scrollHeight <= p.clientHeight)(${editor})`));
    await main.click("[data-issue-edit-shots] [data-remove]");
    await main.waitFor("!" + editor + ".querySelector('span').checkVisibility()");
    assert.equal(await main.evaluate(editor + ".innerText.trim()"), words("issues.editor.model-use"));
    await main.evaluate(`(() => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File(["invalid"], "capture.png", { type: "image/png" }));
      document.querySelector('[data-issue-editor] [name=description]').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    })()`);
    const message = "document.querySelector('[data-issue-editor] [data-issue-tip]')";
    await main.waitFor(message + ".classList.contains('is-error')");
    assert.equal(await main.evaluate(message + ".textContent"), pageText(locale, "issues")("issues.shots.unreadable"));
    assert.equal(await main.evaluate("document.querySelector('[data-issue-editor] [name=title]').value"), title);
    for (const theme of ["light", "dark"]) {
      await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, browser.sessionId);
      await main.waitFor("document.documentElement.dataset.resolvedTheme === " + JSON.stringify(theme));
      assert.ok(await main.evaluate(`((tip) => tip.scrollWidth <= tip.clientWidth && tip.scrollHeight <= tip.clientHeight)(${message})`));
      if (process.env.BL_SCREENSHOT_DIR) {
        const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
        await writeFile(`${process.env.BL_SCREENSHOT_DIR}/issues-${locale}-${theme}.png`, Buffer.from(shot.data, "base64"));
      }
    }
    await main.click("[data-issue-cancel]");
    await main.click("[data-issue-back]");
  }
});

test("Issues keeps the edited record and returns to its filtered directory after selecting it again", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, null);
  assert.ok(browser);
  await browser.setViewport(1440, 900);
  await personalIssues(browser);
  const id = builtinPluginUuid("issues");
  const main = await pluginFrameBrowser(t, browser, id);
  const create = (title: string) => browser.web.post<{ id: string }>(ISSUES_API + "/create", { type: "bug", title, description: title });
  await create("Supplier quote");
  const issue = await create("Delivery date");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + ISSUES_PAGE }, browser.sessionId));
  const original = `[data-issue-id="${issue.id}"]`;
  await main.waitFor(`document.querySelector('${original}')?.checkVisibility()`);
  await main.click(original);
  await main.waitFor("document.querySelector('[data-issue-edit]')?.checkVisibility()");
  await main.click("[data-issue-edit]");
  const field = "[data-issue-editor] [name=title]";
  await main.click(field);
  await main.frameCommand("Input.insertText", { text: "Draft" });
  await main.waitFor(`document.querySelector('${field}').value.includes('Draft')`);

  await browser.click("[data-directory-toggle]");
  const owner = `[data-dir-owner="${id}"]`;
  const rows = `document.querySelectorAll('[data-directory-plugin="${id}"][data-directory-row]')`;
  await browser.waitFor(`${rows}.length === 2`);
  await browser.click(owner + " [data-dir-search]");
  await browser.command("Input.insertText", { text: "Delivery" }, browser.sessionId);
  await browser.waitFor(`${rows}.length === 1 && ${rows}[0].dataset.directoryRow === "${issue.id}"`);
  await browser.click(`.mw-text-dir__group[data-directory-place="${id}"]`);
  const found = "document.querySelector('[data-page-directory-query]')?.value === 'Delivery' && document.querySelectorAll('[data-page-directory-row]').length === 1";
  await main.waitFor(found);
  await main.click("[data-page-directory-row]");
  await main.waitFor(`document.querySelector('${field}')?.checkVisibility()`);
  assert.ok(await main.evaluate(`document.querySelector('${field}').value.includes('Draft')`));
  await main.click("[data-issue-back]");
  await main.waitFor("document.querySelector('[data-issue-dialog]')?.open");
  await main.click('[data-issue-dialog] [value="confirm"]');
  await main.waitFor(found);
  assert.equal(await main.evaluate("document.activeElement?.hasAttribute('data-page-directory-row')"), true);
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

  // Switching away keeps the nested editor mounted and focus on a visible control.
  const switcher = "[data-side-panel] [data-side-block]:not([hidden]) [data-side-switch]";
  for (const step of [1, 2]) {
    await browser.click(switcher);
    await browser.click("[data-side-panel] [data-choice='1']");
    await browser.waitFor(`document.activeElement.matches('${switcher}')`);
    assert.equal(await browser.evaluate(`document.hasFocus() && document.activeElement.checkVisibility() && Boolean(document.querySelector('[data-side-tool][aria-pressed=true][data-side-plugin]')?.dataset.sidePlugin.endsWith('/capture')) === ${step === 2}`), true);
  }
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

test("91B-2 Issues: a screenshot leaves in place, a capture held for a text model goes to the settings and back, and its notices are the workbench's toasts", { timeout: 150_000 }, async t => {
  const title = "切换项目后输入框里的草稿不见了", words = "切换项目以后，刚才输入框里写的一段话没了。";
  const standIn = await startModelStandIn(standInKey, JSON.stringify({ status: "named", title, type: "bug" }));
  t.after(() => standIn.close());
  // No text model yet: the capture waits for one.
  const browser = await openGoalBrowser(t, "empty");
  if (!browser) return;
  await browser.setViewport(1440, 960);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  await personalIssues(browser);
  const issues = builtinPluginUuid("issues");
  const main = await pluginFrameBrowser(t, browser, issues);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + ISSUES_PAGE }, browser.sessionId));
  await main.waitFor("document.querySelector('[data-issue-list]:not([aria-busy])')", 20_000);
  const paste = (name: string) => main.evaluate(pasteScreenshot(name));
  await main.evaluate(`(() => { const box = document.querySelector('[data-issue-composer] textarea'); box.value = ${JSON.stringify(words)}; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await paste("before.png");
  await main.waitFor("document.querySelectorAll('[data-issue-thumbs] figure').length === 1");
  await paste("after.png");
  await main.waitFor("document.querySelectorAll('[data-issue-thumbs] figure').length === 2");

  // A thumbnail's remove is the platform's icon button, named for what it does; the next thumbnail takes the keyboard.
  assert.deepEqual(await main.evaluate("[...document.querySelectorAll('[data-issue-thumbs] [data-remove]')].map(button => [button.getAttribute('aria-label'), Boolean(button.querySelector('svg')), button.textContent.trim()])"),
    [["移除截图", true, ""], ["移除截图", true, ""]]);
  await main.click("[data-issue-thumbs] figure:first-child [data-remove]");
  await main.waitFor("document.querySelectorAll('[data-issue-thumbs] figure').length === 1");
  assert.deepEqual(await main.evaluate("[document.querySelector('[data-issue-thumbs] img').alt, document.activeElement.matches('[data-issue-thumbs] [data-remove]'), document.querySelector('[data-issue-composer] [data-issue-tip]').textContent]"),
    ["after.png", true, "1 张截图"]);

  // Recorded without a model: the row waits as a draft, said quietly (amber is for the person's turn), and is no record to open elsewhere.
  const receipts: Array<{ path: string; status: number; requestId: string }> = [];
  await browser.command("Network.enable", {}, browser.sessionId);
  t.after(browser.on("Network.responseReceived", ({ response, requestId }, session) => {
    if (session !== browser.sessionId) return;
    const { url, status } = response as { url: string; status: number };
    const path = new URL(url).pathname;
    if ([ISSUES_API + "/prepare", ISSUES_API + "/name-draft"].includes(path)) receipts.push({ path, status, requestId: String(requestId) });
  }));
  // While the first request is waiting, a new screenshot belongs to the next report only.
  await main.evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const result = await request(url, init);
      if (String(url).endsWith('/prepare')) {
        window.molisWorkRequest = request;
        await new Promise(resolve => window.releasePrepare = resolve);
      }
      return result;
    }, request);
    document.querySelector('[data-issue-composer]').requestSubmit();
  })()`);
  await main.waitFor("typeof window.releasePrepare === 'function'");
  await paste("next.png");
  await main.waitFor(`document.querySelector('[data-issue-thumbs] img[alt="next.png"]')`);
  assert.deepEqual(await main.evaluate("[...document.querySelectorAll('[data-issue-thumbs] img')].map(img => img.alt)"), ["next.png"]);
  await main.click("[data-issue-thumbs] [data-remove]");
  await main.waitFor("!document.querySelector('[data-issue-thumbs] figure')");
  await main.evaluate("window.releasePrepare()");
  await main.waitFor("document.querySelector('[data-issue-list] [data-state=held]')", 20_000);
  assert.deepEqual(await main.evaluate(`JSON.parse(localStorage.getItem("molis:issue-unsent") || "[]").map(item =>
    Object.keys(item.page ?? {}).filter(key => !["url", "title"].includes(key)))`), [[]], "the held draft stores no package loading addresses");
  assert.deepEqual(await main.evaluate(`(() => {
    const probe = document.createElement('i'); probe.style.color = 'var(--amber)'; document.body.append(probe);
    const amber = getComputedStyle(probe).color; probe.remove();
    const row = document.querySelector('[data-issue-list] [data-state=held]');
    return [getComputedStyle(row.querySelector('small')).color === amber, row.querySelector('[data-mw-state]').dataset.mwState, row.hasAttribute('data-issue-saved')];
  })()`), [false, "unsaved", false]);
  await main.click("[data-issue-list] [data-state=held]");
  try {
    await main.waitFor("!document.querySelector('[data-issue-flag]').hidden && document.querySelector('[data-issue-flag] a[data-molis-failure-step=open_model_settings]')");
  } catch (error) {
    // Report only the operation and recovery metadata. Never include the draft or screenshots.
    for (const { path, status, requestId } of receipts) {
      const result = await browser.command<{ body: string }>("Network.getResponseBody", { requestId }, browser.sessionId)
        .then(({ body }) => JSON.parse(body), () => null).catch(() => null);
      t.diagnostic(JSON.stringify({ path, status, code: result?.code, text_key: result?.text_key, recovery: result?.recovery }));
    }
    t.diagnostic(await main.evaluate<string>(`JSON.stringify({hidden:document.querySelector('[data-issue-flag]')?.hidden,
      steps:[...document.querySelectorAll('[data-issue-flag] [data-molis-failure-step]')].map(el=>el.dataset.molisFailureStep)})`));
    throw error;
  }
  assert.equal(await main.evaluate("document.querySelector('[data-issue-flag]').dataset.tone ?? null"), null);
  assert.ok(await main.evaluate(`(() => {
    const flag = document.querySelector('[data-issue-flag]'), text = document.createRange();
    text.selectNodeContents(flag.firstChild);
    const link = flag.querySelector('a[data-molis-failure-step]').getBoundingClientRect();
    return link.top - text.getBoundingClientRect().bottom >= 8 && link.right <= flag.getBoundingClientRect().right;
  })()`), "the settings link clears the explanation and fits in the issue notice");

  // 打开模型设置 is a return trip: once a model is saved the settings close onto this capture, and nothing is sent until the person asks.
  await main.click("[data-issue-flag] a[data-molis-failure-step=open_model_settings]");
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  await saveFirstModel(browser, standIn.baseUrl);
  await browser.waitFor(`document.body.dataset.desktopSurface === ${JSON.stringify(issues)}`, 30_000);
  await main.waitFor("document.querySelector('[data-issue-resume] [data-resume-prompt=resume]') && document.querySelector('[data-issue-flag]').hidden", 15_000);
  assert.equal(await main.evaluate("document.querySelector('[data-issue-editor] [name=description]').value"), words);
  assert.equal((await browser.web.get<{ items: unknown[] }>(ISSUES_API + "/list")).items.length, 0, "nothing is recorded before the person asks");
  const submittedShots = await main.evaluate<string[]>("[...document.querySelectorAll('[data-issue-edit-shots] img')].map(img => img.alt)");
  await main.click("[data-issue-resume] [data-resume-prompt=resume]");
  await main.waitFor(`document.querySelector('[data-issue-list] [data-issue-saved] strong')?.textContent === ${JSON.stringify(title)} && !document.querySelector('[data-issue-list] [data-state]')`, 30_000);

  // 已记录 and its 撤销 are on the workbench's toast, not one of the page's own; 撤销 takes the record back and the words return.
  const toast = "document.querySelector('[data-toast], [data-molis-host-toast]')";
  await browser.waitFor(`${toast}?.classList.contains('is-visible') && ${toast}.textContent.includes(${JSON.stringify("已记录：" + title)}) && ${toast}.querySelector('[data-toast-action]')`, 10_000);
  assert.equal(await main.evaluate("[...document.querySelectorAll('.mw-toast')].some(node => node.textContent.includes('已记录'))"), false);
  await browser.click("[data-toast-action]");
  await main.waitFor(`!document.querySelector('[data-issue-list] [data-issue-saved]') && document.querySelector('[data-issue-composer] textarea').value === ${JSON.stringify(words)}`, 15_000);
  assert.equal((await browser.web.get<{ items: unknown[] }>(ISSUES_API + "/list")).items.length, 0);

  // The second capture reaches storage but loses its reply and immediate check. The visible action only reads the issue.
  const thumbnails = "[...document.querySelectorAll('[data-issue-thumbs] img')].map(img => img.alt)";
  assert.deepEqual(await main.evaluate(thumbnails), submittedShots, "undo restores the screenshots that were submitted after returning from settings");
  await paste("receipt.png");
  await main.waitFor(`document.querySelector('[data-issue-thumbs] img[alt="receipt.png"]') && !document.querySelector('[data-issue-submit]').disabled`);
  await main.evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.names = 0;
    window.issueReads = 0;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (String(url).endsWith('/name-draft')) {
        window.names++;
        const saved = await request(url, init);
        window.missingReceipt = saved.issue.id;
        throw Object.assign(new Error('No response'), { status: 0, recovery: 'check_result' });
      }
      if (String(url).endsWith('/read?id=' + window.missingReceipt) && ++window.issueReads === 1) {
        throw Object.assign(new Error('Read unavailable'), { status: 0, recovery: 'retry' });
      }
      return request(url, init);
    }, request);
    document.querySelector('[data-issue-composer]').requestSubmit();
  })()`);
  await main.waitFor("document.querySelector('[data-issue-list] [data-molis-failure-step=check_result]')?.checkVisibility()", 20_000);
  await main.click("[data-issue-list] [data-molis-failure-step=check_result]");
  await main.waitFor("document.querySelector('[data-issue-view]').checkVisibility()");
  assert.deepEqual(await main.evaluate(`[document.querySelector('[data-issue-text]').textContent,
    [...document.querySelectorAll('[data-issue-view-shots] img')].map(img => img.alt), window.names, window.issueReads]`), [words, [...submittedShots, "receipt.png"], 1, 2]);
  await main.click("[data-issue-back]");
  await main.waitFor("document.querySelector('[data-issue-saved]')?.dataset.issueId === window.missingReceipt");
  assert.equal(await main.evaluate("document.querySelectorAll('[data-issue-id]').length"), 1);
});

test("P2-9 Issues filter guards IME Escape, clears stale filter text on empty/reload, uses .mw-input, and pads wrapped buttons", async () => {
  const savedT = (globalThis as { t?: unknown }).t;
  const savedDoc = (globalThis as { document?: unknown }).document;
  const savedWin = (globalThis as { window?: unknown }).window;
  const savedFormat = (globalThis as { format?: unknown }).format;
  const tFn = Object.assign((k: string) => k, { text: (k: string) => k });
  (globalThis as { t?: unknown }).t = tFn;
  (globalThis as { format?: unknown }).format = { date: (s: string) => s };
  (globalThis as { window?: unknown }).window = new EventTarget();
  try {
    const { ISSUES_STYLES } = await import("../plugins/native/issues/src/styles.js");
    assert.match(ISSUES_STYLES, /\[data-issue-side\] \.issues :is\(\.issues-bar,\.issues-detail-bar\)>\.mw-btn\{[^}]*padding-block:4px/u);
    const { renderIssuesWorkbench } = await import("../plugins/native/issues/src/browser/workbench.js");
    const { installList } = await import("../plugins/native/issues/src/browser/list.js");
    let renderedHtml = "";
    const fakeWorkbench = { dataset: {} as Record<string, string>, toggleAttribute() {}, set innerHTML(v: string) { renderedHtml = v; }, get innerHTML() { return renderedHtml; } };
    renderIssuesWorkbench(fakeWorkbench as unknown as HTMLElement, true);
    assert.match(renderedHtml, /<input class="mw-input" type="search" data-issue-filter\b/u, "side filter input includes .mw-input");

    // Mount installList with lightweight DOM controls to test IME Escape guard and stale filter reset on empty & reload.
    const makeControl = () => {
      const target = new EventTarget();
      const attrs = new Map<string, string>();
      return Object.assign(target, {
        hidden: true, value: "", textContent: "", innerHTML: "",
        dataset: {} as Record<string, string>,
        focused: 0,
        focus() { this.focused += 1; },
        setAttribute(k: string, v: string) { attrs.set(k, v); },
        getAttribute(k: string) { return attrs.get(k) ?? null; },
        removeAttribute(k: string) { attrs.delete(k); },
        contains: () => false,
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        replaceChildren() {},
      });
    };
    const filter = makeControl(), find = makeControl(), status = makeControl(), recent = makeControl(), list = makeControl(), more = makeControl(), listError = makeControl();
    recent.hidden = false;
    recent.querySelector = ((sel: string) => sel === "[data-issue-filter]" ? filter : sel === "[data-issue-find]" ? find : sel === "[role=status]" ? status : null) as never;
    const root = Object.assign(makeControl(), {
      querySelector: (sel: string) => sel === ".issues-recent" ? recent : null,
    });
    const doc = Object.assign(new EventTarget(), { activeElement: filter as unknown });
    (globalThis as { document?: unknown }).document = doc;
    const ac = new AbortController();
    const state = {
      rows: [{ id: "i1", title: "Alpha", type: "bug", created_at: new Date().toISOString(), image_count: 0 }],
      next: null, pending: [] as unknown[], fresh: null as string | null, reported: "",
    };
    let nextItems = state.rows;
    const page: Record<string, unknown> = {
      el: { root, list, desc: makeControl() },
      state,
      host: { status() {} },
      mac: true,
      scope: { signal: ac.signal, alive: true, assertCurrent() {} },
      $: (k: string) => k === "more" ? more : listError,
      remember() {},
      api: async () => ({ items: nextItems, next_cursor: null }),
    };
    installList(page as never);

    // Open filter and type a query.
    find.dispatchEvent(new Event("click"));
    assert.equal(filter.hidden, false);
    assert.equal(find.getAttribute("aria-expanded"), "true");
    filter.value = "alpha";
    filter.dispatchEvent(new Event("input"));

    // WebKit IME compositionend tail must suppress Escape so IME cancel does not close the filter.
    const stamped = (type: string, timeStamp: number, extra: Record<string, unknown> = {}) => {
      const event = Object.assign(new Event(type), extra);
      Object.defineProperty(event, "timeStamp", { value: timeStamp });
      return event;
    };
    const now = performance.now();
    filter.dispatchEvent(stamped("compositionstart", now));
    filter.dispatchEvent(stamped("compositionend", now + 5));
    filter.dispatchEvent(stamped("keydown", now + 20, { key: "Escape", isComposing: false }));
    assert.equal(filter.hidden, false, "IME compositionend tail Escape must not close filter");
    assert.equal(filter.value, "alpha");

    // Emptying the list must clear stale filter text and reset hidden/aria-expanded.
    state.rows = [];
    (page.render as () => void)();
    assert.equal(recent.hidden, true);
    assert.equal(filter.hidden, true, "empty list hides filter");
    assert.equal(filter.value, "", "empty list clears stale filter text");
    assert.equal(find.getAttribute("aria-expanded"), "false");

    // Reloading list while filter is not focused clears stale filter text too.
    state.rows = [{ id: "i1", title: "Alpha", type: "bug", created_at: new Date().toISOString(), image_count: 0 }];
    (page.render as () => void)();
    find.dispatchEvent(new Event("click"));
    filter.value = "stale";
    doc.activeElement = root;
    nextItems = [{ id: "i2", title: "Beta", type: "bug", created_at: new Date().toISOString(), image_count: 0 }];
    await (page.refreshList as (signal: AbortSignal) => Promise<void>)(ac.signal);
    assert.equal(filter.hidden, true, "full reload while blurred resets filter");
    assert.equal(filter.value, "", "full reload clears stale filter text");
    ac.abort();
  } finally {
    (globalThis as { t?: unknown }).t = savedT;
    (globalThis as { document?: unknown }).document = savedDoc;
    (globalThis as { window?: unknown }).window = savedWin;
    (globalThis as { format?: unknown }).format = savedFormat;
  }
});

import { openGlobalSearch } from "./fixtures/workbench-bar.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { pageText } from "./fixtures/page-text.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { setTouchInput } from "./fixtures/touch-input.js";

// One Chrome for the file; each test still gets its own Home and browser context (#2459).
const chrome = sharedGoalChrome();
/** Nothing waits to be stored: the save line says so for a moment, then falls silent. */
const stored = "[undefined, 'saved'].includes(document.querySelector('[data-pages-editor-status]').dataset.mwState)";

function savedDocument(homeDirectory: string, projectId: string, id: string) {
  const store = openPagesStore(homeDirectory, projectId);
  try { return store.get(id); } finally { store.close(); }
}

// RAC-2813/RAC-2815: the child can finish saving before its MessagePort update reaches the parent's unload guard.
function savedInWorkbench(page: { id: string; version: number }) {
  return `(() => {
    const root = document.querySelector('[data-work-surface="${builtinPluginUuid("pages")}"]');
    const context = JSON.parse(root?.getAttribute('data-assistant-context') || 'null');
    return Boolean(context && context.object?.id === ${JSON.stringify(page.id)}
      && context.object.version === ${page.version} && context.unsaved !== true && !('draft_text' in context));
  })()`;
}

/** Hold the real write while the person keeps editing, then complete or interrupt the original request. */
async function duringPagePost(browser: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, urlPattern: string,
  submit: () => Promise<void>, edit: () => Promise<void>, offline = false) {
  const paused = Promise.withResolvers<string>();
  const { sessionId, command } = browser;
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== sessionId) return;
    const requestId = String(event.requestId);
    if ((event.request as { method: string }).method === "POST") paused.resolve(requestId);
    else void command("Fetch.continueRequest", { requestId }, sessionId);
  });
  await command("Fetch.enable", { patterns: [{ urlPattern }] }, sessionId);
  try {
    await submit();
    const requestId = await paused.promise;
    try { await edit(); }
    finally {
      if (offline) await command("Fetch.failRequest", { requestId, errorReason: "ConnectionFailed" }, sessionId);
      else await command("Fetch.continueRequest", { requestId }, sessionId);
    }
  } finally {
    off();
    await command("Fetch.disable", {}, sessionId);
  }
}

test("Pages exports and prints the current draft, headings and dated cards while a save is pending", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 1050);
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, id);
  const heading = "<b>Plans</b>", event = "Review & release";
  const store = openPagesStore(homeDirectory, projectId!);
  const doc = (() => {
    try {
      return store.create({ title: "Checklist", body: { type: "doc", content: [
        { type: "paragraph" },
        { type: "toc" }, { type: "heading", content: [{ type: "text", text: heading }] },
        { type: "event_card", attrs: { title: event, at: "2026-12-01" } }, { type: "calendar" },
      ] } });
    } finally { store.close(); }
  })();
  await browser.navigate(() => command("Page.navigate", {
    url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}`,
  }, sessionId));
  await frame.waitFor("document.querySelector('[data-pages-editor] .ProseMirror')?.textContent.includes('Plans')");
  // Observe the shell's download and print document without saving files or opening the native dialog.
  await browser.evaluate(`(() => {
    const create = URL.createObjectURL, files = new Map();
    URL.createObjectURL = blob => { const url = create(blob); files.set(url, blob); return url; };
    document.addEventListener("click", event => {
      const file = event.target.closest("a[download]");
      if (!file) return;
      event.preventDefault();
      window.filename = file.download;
      window.exported = files.get(file.href).text();
    }, true);
    document.addEventListener("load", event => {
      const frame = event.target;
      if (!frame.matches?.("iframe[aria-hidden=true][srcdoc]")) return;
      frame.contentWindow.print = () => {
        const doc = frame.contentDocument;
        window.printed = [doc.title, doc.body.querySelector("h1").textContent, doc.body.querySelector("p").textContent];
      };
    }, true);
    const path = "/projects/${projectId}/api/plugins/${id}/pages/${doc.id}";
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : input, location.href).pathname === path && (init?.method || input.method) === "POST") {
        window.fetch = original;
        await new Promise(resolve => { window.releaseSave = resolve; });
      }
      return original(input, init);
    };
  })()`);
  try {
    // The packaged frame can draw its document while its parent is still inert. Focus by a real click first.
    await frame.click("[data-pages-title]");
    await frame.waitFor("document.activeElement.matches('[data-pages-title]')");
    await frame.evaluate("document.querySelector('[data-pages-title]').select()");
    await frame.waitFor("document.activeElement.matches('[data-pages-title]') && document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === document.activeElement.value.length");
    await command("Input.insertText", { text: "计划 & 复盘" }, sessionId);
    await browser.waitFor("!!window.releaseSave");
    await frame.click(".ProseMirror > p:first-of-type");
    await frame.waitFor("document.activeElement.matches('.ProseMirror') && document.querySelector('.ProseMirror > p').contains(getSelection().anchorNode)");
    await command("Input.insertText", { text: "新增一项" }, sessionId);
    await frame.waitFor("document.querySelector('.ProseMirror > p').textContent === '新增一项'");
    for (const format of ["html", "md"]) {
      await browser.evaluate("window.exported = null");
      await frame.click("[data-pages-more]");
      await frame.click(`[data-pages-export=${format}]`);
      await browser.waitFor("!!window.exported");
      assert.equal(await browser.evaluate("window.filename"), "计划 & 复盘." + format);
      if (format === "html") {
        const rows: string[] = await browser.evaluate(`window.exported.then(source => {
          const doc = new DOMParser().parseFromString(source, "text/html");
          return [...doc.querySelectorAll("title, body > h1:first-child, body > p:first-of-type, [data-pages-toc] li, [data-pages-calendar] li")].map(el => el.textContent);
        })`);
        assert.deepEqual(rows, ["计划 & 复盘", "计划 & 复盘", "新增一项", heading, "2026-12-01 · " + event]);
      } else {
        const markdown = await browser.evaluate<string>("window.exported");
        assert.ok(markdown.startsWith("# 计划 & 复盘\n\n"));
        assert.ok(markdown.includes("新增一项"));
      }
    }
    await frame.click("[data-pages-more]");
    await frame.click("[data-pages-print]");
    await browser.waitFor("!!window.printed");
    assert.deepEqual(await browser.evaluate("window.printed"), ["计划 & 复盘", "计划 & 复盘", "新增一项"]);
    await browser.evaluate("dispatchEvent(new Event('afterprint'))");
  } finally { await browser.evaluate("window.releaseSave?.()"); }
  await frame.waitFor(stored);
});

test("Pages: a meeting template opens in the editor, pins a version and shares its document with the comments frame", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 960);
  const id = builtinPluginUuid("pages");
  const page = await pluginFrameBrowser(t, browser, id);
  const comments = await pluginFrameBrowser(t, browser, id, `iframe[data-side-frame][src*="/side/${id}/comments"]`);
  await browser.navigate(() => browser.command("Page.navigate", {
    url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${id}`,
  }, browser.sessionId));
  await page.waitFor("document.querySelector('[data-pages-empty]:not([hidden]) strong')?.textContent === '还没有文档'");
  await page.click("[data-pages-empty] [data-pages-templates]");
  await page.waitFor("document.querySelector('[data-pages-template-dialog][open] [data-pages-template=meeting-notes] strong')?.textContent === '会议纪要'");
  await page.click("[data-pages-template=meeting-notes]");
  await page.waitFor("document.querySelector('[data-pages-editor] .ProseMirror')?.textContent.trim().length > 0");
  assert.equal(await page.evaluate("document.querySelector('[data-pages-artifact-bar]').textContent"), "保存为固定版本");
  await page.click("[data-pages-artifact-bar]");
  await page.waitFor("document.querySelector('[data-pages-rows] [data-mw-state=saved]')?.textContent === '固定版本 v1'");
  const { items: [doc] } = await browser.web.get<{ items: { title: string; fixed_ordinal: number }[] }>(
    `/projects/${browser.projectId}/api/plugins/${id}/pages`);
  assert.ok(doc);
  assert.equal(doc.fixed_ordinal, 1);
  // Make the first real thread list arrive after the person has selected Notes.
  const reading = Promise.withResolvers<void>(), pending: string[] = [];
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    pending.push(String(event.requestId));
    reading.resolve();
  });
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: "*/pages/*/comments*" }] }, browser.sessionId);
  try {
    await page.click("[data-pages-comments-open]");
    await comments.waitFor(`document.querySelector('[data-comment-title]')?.textContent === ${JSON.stringify(doc.title)}`);
    await reading.promise;
    await comments.click("[data-comment-mode=notes]");
    await comments.waitFor("document.querySelector('[data-comment-mode=notes]').getAttribute('aria-pressed') === 'true'");
  } finally {
    off();
    try {
      for (const requestId of pending) await browser.command("Fetch.continueRequest", { requestId }, browser.sessionId);
    } finally { await browser.command("Fetch.disable", {}, browser.sessionId); }
  }
  await comments.waitFor("document.querySelector('[data-comment-draft]')?.disabled === false");
  assert.equal(await comments.evaluate("document.querySelector('[data-comment-notes]').hidden"), false,
    "a late response cannot take focus back from Notes");
  await comments.click("[data-comment-mode=comments]");
  await comments.waitFor("document.querySelector('[data-comment-discussion]:not([hidden]) [data-comment-new]')?.checkVisibility()");
  await comments.click("[data-comment-new]");
  await comments.waitFor("document.activeElement === document.querySelector('[data-comment-draft]')");
});

test("Pages comments: new drafts stay with the document, replies keep their target and block notes save in place", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, sessionId, command, origin } = browser;
  await browser.setViewport(1024, 780);
  const id = builtinPluginUuid("pages"), editor = await pluginFrameBrowser(t, browser, id);
  const side = await pluginFrameBrowser(t, browser, id, `iframe[data-side-frame][src*="/side/${id}/comments"]`);
  const store = openPagesStore(homeDirectory, projectId!);
  const block = "试读从下周一开始。", initial = "请核对日期", updated = "改到下周三";
  const [a, b] = (() => {
    try {
      const calendar = store.create({ title: "活动日历" });
      const weekly = store.create({ title: "产品周报与读者来信".repeat(10), body: { type: "doc", content: [
        { type: "paragraph", attrs: { note: initial }, content: [{ type: "text", text: block }] },
        { type: "paragraph", attrs: { note: "线下见面" }, content: [{ type: "text", text: "周五读者交流。" }] },
        { type: "page_ref", attrs: { page_id: calendar.id, title: calendar.title } },
      ] } });
      store.update(calendar.id, { body: { type: "doc", content: [
        { type: "page_ref", attrs: { page_id: weekly.id, title: weekly.title } },
      ] }, read_version: calendar.version });
      return [weekly, calendar] as const;
    } finally { store.close(); }
  })();
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${a.id}` }, sessionId));
  await editor.waitFor(`document.querySelector('.ProseMirror')?.textContent.includes(${JSON.stringify(block)})`);
  const namedTab = (doc: typeof a) => browser.waitFor(`document.querySelector('[data-tab-kind=item][aria-current][data-item-id="${doc.id}"] .tab-item-trigger')?.ariaLabel === ${JSON.stringify(doc.title)}`);
  await namedTab(a);
  await editor.click("[data-pages-comments-open]");
  const draft = "document.querySelector('[data-comment-draft]')";
  await side.waitFor(`${draft} && !${draft}.disabled && document.querySelector('[data-comment-new]').checkVisibility()`);
  const [commentsIcon, discussionIcon] = await browser.evaluate<string[]>(`['plugin:${id}/comments','discussion'].map(key =>
    document.querySelector('[data-side-tool="' + key + '"] svg use')?.getAttribute('href'))`);
  assert.ok(commentsIcon && discussionIcon && commentsIcon !== discussionIcon);
  assert.equal(await editor.evaluate("document.querySelector('[data-pages-comments-open] svg use').getAttribute('href')"), commentsIcon);
  assert.equal(await side.evaluate(`(() => {
    const input = ${draft}.getBoundingClientRect(), title = document.querySelector('[data-comment-title]').getBoundingClientRect();
    return Math.min(input.left, title.left, innerWidth - input.right, innerWidth - title.right) > 0 &&
      document.documentElement.scrollWidth <= innerWidth && input.bottom <= innerHeight;
  })()`), true, "long titles and the composer stay inside the narrow block");
  const type = async (text: string) => { await command("Input.insertText", { text }, sessionId); };
  const first = "请核对试读安排。", second = "报名截止日也一起确认。", pending = "单独开一条，不接在回复下面。";
  await side.click("[data-comment-new]");
  await type(first);
  await side.click("[data-comment-new]");
  assert.equal(await side.evaluate(draft + ".value"), first);
  assert.equal(await side.evaluate(`[{ isComposing: true }, { keyCode: 229 }].every(init =>
    ${draft}.dispatchEvent(new KeyboardEvent("keydown", { ...init, key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })))`),
    true, "choosing an IME candidate leaves Enter to the input method");
  for (const type of ["rawKeyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, sessionId);
  }
  await side.waitFor(`document.querySelector('[data-comment-messages] article p')?.textContent === ${JSON.stringify(first)}`);
  await side.click("[data-comment-messages] article button");
  await side.waitFor(`document.querySelector('[data-comment-preview]')?.textContent === ${JSON.stringify(first)}`);
  await type(second);
  await side.click("[data-comment-reply]");
  assert.equal(await side.evaluate(draft + ".value"), second);
  await side.click("[data-comment-messages] article button");
  await side.click("[data-comment-new]");
  await type(pending);
  await side.click("[data-comment-picker] summary");
  await side.click("[data-comment-threads] button");
  await side.waitFor(draft + ".value === " + JSON.stringify(second));
  const send = "[data-comment-send]";
  await duringPagePost(browser, `*/pages/${a.id}/comments*`, () => side.click(send), async () => {
    assert.equal(await side.evaluate(`document.querySelector('${send}').disabled`), true);
  }, true);
  await side.waitFor("document.querySelector('[data-comment-failure]')?.checkVisibility() && !document.querySelector('[data-comment-send]').disabled");
  assert.equal(await side.evaluate(draft + ".value"), second, "a failed reply keeps the exact draft");
  // A short window still has to fit the composer. Other tools now take the whole column while selected.
  const visitFiles = async () => {
    const frame = `document.querySelector('[data-side-block="plugin:${id}/comments"] iframe')`;
    await browser.click('[data-side-tool="files"]');
    await browser.waitFor(`document.querySelector('[data-side-body=files]')?.checkVisibility() && !${frame}.checkVisibility()`);
    await browser.click('[data-side-block=files] [data-side-switch]');
    await browser.click("[data-side-panel] [data-choice='1']");
    await browser.waitFor(`${frame}.checkVisibility() && !document.querySelector('[data-side-body=files]').checkVisibility()`);
  };
  await browser.setViewport(1090, 420);
  await visitFiles();
  await side.waitFor("innerWidth >= 300 && innerHeight > 0 && innerHeight < 300");
  const inReach = async (touch: boolean, scopeOpen: boolean) => {
    const targets = ["[data-molis-failure-step]", "[data-comment-reply]", "[data-comment-draft]", "[data-comment-ai]", send];
    // Opening the assistant scrolls the thread to the scope note. The composer stays put.
    if (!scopeOpen) targets.push("[data-comment-mode=notes]");
    assert.deepEqual(await side.evaluate(`${JSON.stringify(targets)}.flatMap(selector => {
      const el = document.querySelector(selector), rect = el?.getBoundingClientRect();
      if (!rect) return [selector];
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth ||
        (${touch} && el.matches("button, textarea") && Math.min(rect.width, rect.height) < 44) || !el.contains(hit)
        ? [{ selector, touch: ${touch}, panel: [innerWidth, innerHeight], box: [rect.x, rect.y, rect.width, rect.height] }] : [];
    })`), [], "modes, recovery, reply, draft, assistant and send stay in reach after a failed reply");
    const preview = await side.evaluate<{ text: string; readable: boolean }>(`(() => {
      const el = document.querySelector('[data-comment-preview]'), box = el.getBoundingClientRect();
      return { text: el.textContent, readable: box.width >= 2 * parseFloat(getComputedStyle(el).fontSize) &&
        el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) };
    })()`);
    assert.deepEqual(preview, { text: first, readable: true }, "the original reply target still has room for an excerpt");
    assert.equal(await side.evaluate(draft + ".value"), second);
  };
  const checkPanel = async (touch: boolean) => {
    await setTouchInput(browser, touch, side);
    await inReach(touch, false);
    await side.click("[data-comment-ai]");
    await side.waitFor("document.querySelector('[data-comment-ai]').getAttribute('aria-pressed') === 'true'");
    assert.ok(await side.evaluate("document.querySelector('.pages-comment-context').clientHeight >= 44"), "assistant scope leaves a scrollable thread and mode switch");
    await inReach(touch, true);
    await side.click("[data-comment-ai]");
    await side.waitFor("document.querySelector('[data-comment-ai]').getAttribute('aria-pressed') === 'false'");
  };
  for (const touch of [true, false]) await checkPanel(touch);
  await browser.setViewport(800, 420);
  const divider = ".side-panel-divider";
  await browser.click(divider);
  for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Home", code: "Home", windowsVirtualKeyCode: 36 }, sessionId);
  await side.waitFor("innerWidth > 0 && innerWidth <= 209 && innerHeight > 0 && innerHeight < 300");
  await checkPanel(true);
  await editor.click(".ProseMirror > p:nth-of-type(2)");
  await editor.waitFor("document.querySelector('.ProseMirror > p:nth-of-type(2)').contains(getSelection().anchorNode)");
  await duringPagePost(browser, `*/pages/${a.id}?*`, () => type("本周"), async () => {
    await side.waitFor("document.querySelector('[data-comment-send]').disabled");
    await inReach(true, false);
    const waiting = pageText("zh", "pages")("pages.comments.waiting-save");
    assert.deepEqual(await side.evaluate(`(() => {
      const control = document.querySelector('[data-comment-send]');
      return [control.ariaLabel, getComputedStyle(control, '::before').content, control.querySelector('svg').checkVisibility(),
        control.scrollWidth <= control.clientWidth && control.scrollHeight <= control.clientHeight];
    })()`), [waiting, JSON.stringify(waiting), false, true], "the reason replaces the send icon and fits while the document is saving");
  });
  await side.waitFor("!document.querySelector('[data-comment-send]').disabled");
  await checkPanel(false);
  await side.click("[data-comment-draft]");
  for (const type of ["rawKeyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, sessionId);
  }
  await side.waitFor("document.querySelectorAll('[data-comment-messages] article').length === 2");
  assert.equal(await side.evaluate("document.querySelector('[data-comment-failure]').hidden"), true);
  await browser.setViewport(1024, 780);
  await browser.evaluate("document.querySelector('.side-panel-divider').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
  await side.waitFor("innerWidth >= 300 && innerHeight > 600");
  await side.click("[data-comment-new]");
  assert.equal(await side.evaluate(draft + ".value"), pending);
  const switchTo = async (doc: typeof a) => {
    if (doc === b) await editor.click(".pages-card--ref");
    else {
      await editor.evaluate("document.querySelector('.pages-card--ref').focus()");
      await editor.waitFor("document.activeElement?.matches('.pages-card--ref')");
      for (const type of ["rawKeyDown", "keyUp"]) {
        await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sessionId);
      }
    }
    await side.waitFor(`document.querySelector('[data-comment-title]')?.textContent === ${JSON.stringify(doc.title)} && !${draft}.disabled`);
    await namedTab(doc);
  };
  await switchTo(b);
  assert.equal(await side.evaluate(draft + ".value"), "");
  await switchTo(a);
  assert.equal(await side.evaluate(draft + ".value"), pending);
  await side.click("[data-comment-mode=notes]");
  const field = "[data-comment-notes] textarea";
  await side.waitFor(`document.querySelector('${field}')?.value === ${JSON.stringify(initial)}`);
  const otherField = "[data-comment-notes] article:nth-of-type(2) textarea";
  await side.click(otherField);
  await side.evaluate(`document.querySelector('${otherField}').select()`);
  await type("场地还在确认");
  await side.click(field);
  await side.evaluate(`document.querySelector('${field}').select()`);
  await type(updated);
  await side.click("[data-comment-notes] .mw-btn--secondary");
  await editor.waitFor(`document.querySelector('.ProseMirror [data-pages-note]')?.dataset.pagesNote === ${JSON.stringify(updated)} && ${stored}`);
  await side.waitFor("document.querySelector('[data-comment-notes] .mw-btn--secondary:disabled:not([aria-busy])')");
  assert.equal(await side.evaluate(`document.querySelector('${otherField}').value`), "场地还在确认");
  const noteSave = "[data-comment-notes] article:first-of-type .mw-btn--secondary";
  const replaceNote = async (text: string) => {
    await side.click(field);
    await side.evaluate(`document.querySelector('${field}').select()`);
    await type(text);
  };
  const inFlight = "请提前一天确认。";
  await replaceNote(inFlight);
  await duringPagePost(browser, `*/pages/${a.id}?*`, () => side.click(noteSave), () => replaceNote(updated));
  await editor.waitFor(`document.querySelector('.ProseMirror [data-pages-note]')?.dataset.pagesNote === ${JSON.stringify(inFlight)} && ${stored}`);
  await side.waitFor(`document.querySelector('${noteSave}:enabled:not([aria-busy])') && document.querySelector('${field}').value === ${JSON.stringify(updated)}`);
  await side.click(noteSave);
  await editor.waitFor(`document.querySelector('.ProseMirror [data-pages-note]')?.dataset.pagesNote === ${JSON.stringify(updated)} && ${stored}`);
  await side.waitFor(`document.querySelector('${noteSave}:disabled:not([aria-busy])')`);
  await side.click(field);
  await side.evaluate(`document.querySelector('${field}').select()`);
  for (const type of ["rawKeyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, sessionId);
  }
  await duringPagePost(browser, `*/pages/${a.id}?*`, () => side.click(noteSave), () => replaceNote(updated));
  await editor.waitFor(`!document.querySelector('.ProseMirror p:first-child[data-pages-note]') && ${stored}`);
  await side.waitFor(`document.querySelector('${noteSave}:enabled:not([aria-busy])') && document.querySelector('${field}').value === ${JSON.stringify(updated)}`);
  await side.click(noteSave);
  await side.waitFor(`document.querySelector('${noteSave}:disabled:not([aria-busy])')`);
  await side.click("[data-comment-mode=comments]");
  assert.equal(await side.evaluate(draft + ".value"), pending);
  await browser.setViewport(1024, 420);
  await visitFiles();
  await side.waitFor("innerHeight > 0 && innerHeight < 300");
  assert.equal(await side.evaluate(`(() => {
    const button = document.querySelector('[data-comment-send]'), send = button.getBoundingClientRect();
    return send.width > 0 && send.width === send.height && send.bottom <= innerHeight &&
      send.left >= 0 && send.right <= innerWidth && button.contains(document.elementFromPoint(send.x + send.width / 2, send.y + send.height / 2)) &&
      document.querySelector('[data-comment-discussion]').clientHeight > 0 && ${draft}.value === ${JSON.stringify(pending)};
  })()`), true, "the pending draft, discussion and send action remain usable after switching to a second tool and back");
  const after = openPagesStore(homeDirectory, projectId!);
  try {
    const { items } = after.comments.list(a.id);
    assert.equal(items.length, 1);
    assert.deepEqual(items[0]!.messages.map(m => m.body), [first, second]);
    assert.equal(items[0]!.messages[1]!.reply_to, items[0]!.messages[0]!.message_id);
    assert.equal(after.comments.list(b.id).items.length, 0);
    const paragraph = after.get(a.id).body.content![0] as { attrs: { note: string }; content: { text: string }[] };
    assert.equal(paragraph.attrs.note, updated);
    assert.equal(paragraph.content[0]!.text, block);
    assert.equal((after.get(a.id).body.content![1] as { attrs: { note: string } }).attrs.note, "线下见面");
  } finally { after.close(); }
});

test("Pages comments: opening another whole-document draft during a send creates two separate discussions", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, sessionId, command, origin } = browser;
  const id = builtinPluginUuid("pages"), editor = await pluginFrameBrowser(t, browser, id);
  const side = await pluginFrameBrowser(t, browser, id, `iframe[data-side-frame][src*="/side/${id}/comments"]`);
  const store = openPagesStore(homeDirectory, projectId!);
  const doc = (() => {
    try { return store.create({ title: "两项讨论" }); } finally { store.close(); }
  })();
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
  await editor.waitFor("document.querySelector('[data-pages-title]')?.value === '两项讨论'");
  await editor.click("[data-pages-comments-open]");
  const draft = "document.querySelector('[data-comment-draft]')";
  await side.waitFor(`${draft} && !${draft}.disabled && document.querySelector('[data-comment-new]').checkVisibility()`);
  await side.click("[data-comment-draft]");
  const first = "请核对图注", next = "另一个问题，封面谁来画？";
  await command("Input.insertText", { text: first }, sessionId);
  await duringPagePost(browser, "*/pages/*/comments*", () => side.click("[data-comment-send]"), async () => {
    await side.click("[data-comment-new]");
    assert.equal(await side.evaluate(draft + ".value"), "");
    await command("Input.insertText", { text: next }, sessionId);
  });
  await side.waitFor(`${draft}.value === ${JSON.stringify(next)} && document.querySelector('[data-comment-send]:enabled:not([aria-busy])')`);
  await side.click("[data-comment-send]");
  await side.waitFor(`document.querySelector('[data-comment-messages] article p')?.textContent === ${JSON.stringify(next)}`);
  const after = openPagesStore(homeDirectory, projectId!);
  try {
    const threads = after.comments.list(doc.id).items;
    assert.equal(threads.length, 2);
    assert.deepEqual(threads.map(thread => thread.messages.map(message => message.body)).sort(), [[first], [next]].sort());
  } finally { after.close(); }
  const interrupted = "请补上作者署名。", later = "第二版何时发布？";
  await side.click("[data-comment-new]");
  await command("Input.insertText", { text: interrupted }, sessionId);
  await side.waitFor("document.querySelector('[data-comment-send]:enabled:not([aria-busy])')");
  await duringPagePost(browser, "*/pages/*/comments*", () => side.click("[data-comment-send]"), async () => {
    await side.click("[data-comment-new]");
    await command("Input.insertText", { text: later }, sessionId);
  }, true);
  await side.click('[data-comment-error] [data-molis-failure-step="check_result"]');
  await side.waitFor(`${draft}.value === ${JSON.stringify(later)} && document.querySelector('[data-comment-error]').hidden`);
  await side.click("[data-comment-picker] summary");
  await side.click("[data-comment-threads] button:last-child");
  await side.waitFor(`${draft}.value === ${JSON.stringify(interrupted)}`);
  await side.click("[data-comment-send]");
  await side.waitFor(`document.querySelector('[data-comment-messages] article p')?.textContent === ${JSON.stringify(interrupted)}`);
  await side.click("[data-comment-new]");
  assert.equal(await side.evaluate(draft + ".value"), later);
});

// SYS-15-V1: selection, return to list and reopening keep the isolated document in sync with its shell.

// What the Assistant and the context bar read for the open document: Pages' own naming with its version and title,
// not the workbench's fallback (named_by: "workbench", kind and id only).
const namesItself = (title: string, version?: number) => `(() => {
  const context = JSON.parse(document.querySelector('[data-pages=workbench]').getAttribute('data-assistant-context') || 'null');
  const object = context && context.object;
  return Boolean(object && !context.named_by && context.surface_title === 'Pages' && object.kind === 'pages_document'
    && Number.isInteger(object.version) && ${version === undefined ? "true" : `object.version === ${version}`} && object.title === ${JSON.stringify(title)});
})()`;
// The workbench's fallback runs 250 ms after it opens an item; wait just past 250 ms + two animation frames.
const pastFallback = () => new Promise(resolve => setTimeout(resolve, 320));

test("T5 Pages cancels the actual writing request and clears the attributed cursor in both browser windows", { timeout: 240_000 }, async t => {
  const started = Promise.withResolvers<AbortSignal>();
  const answer = Promise.withResolvers<string>();
  const answered = Promise.withResolvers<void>();
  t.after(() => answer.resolve("late answer"));
  const first = await openGoalBrowser(t, true, seedBoard, async (prompt, options) => {
    if (!prompt.includes("fixture text shared by both editors")) return "";
    assert.ok(options?.signal);
    started.resolve(options.signal);
    const late = await answer.promise;
    answered.resolve();
    return late;
  }, undefined, undefined, { chrome });
  if (!first) return;
  const second = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!second) return;

  const sharedText = "fixture text shared by both editors", sharedBlockId = crypto.randomUUID();
  async function openDocument(browser: NonNullable<typeof first>, user: string) {
    // The two otherwise unmodified Pages frames use a deterministic transport instead of a remote Worker.
    browser.observePageClient(builtinPluginUuid("pages"), `if (!host.side) {
        const editor=page.Editor;
        page.Editor={...editor,mount(dom,options){
          const handle=editor.mount(dom,options);
          const participant={kind:'human', userId:${JSON.stringify(user)}, id:${JSON.stringify(user)}};
          const relay=window.pagesCancelRelay={frames:[],snapshot:()=>({block:handle.view.state.doc.firstChild?.attrs.id,
            peers:handle.view.state.plugins.find(plugin=>plugin.key.startsWith('pages-peer-cursors'))?.getState(handle.view.state),
            markers:[...handle.view.dom.querySelectorAll('.pages-peer-caret')].map(element=>element.getAttribute('aria-label'))})};
          editor.connectPageEditor(handle.view,{realtime:{open(_room,_after,receive){
            relay.receive=receive;
            queueMicrotask(()=>{
              receive({type:'op',id:'seed',seq:1,participant,value:{seed:handle.view.state.doc.toJSON()}});
              receive({type:'ready',readOnly:false,aiAllowed:true,participant});
            });
            return {send(frame){relay.frames.push(frame)}, close(){}};
          }}},'shared-room',()=>{});
          return handle;
        }};
    }`, "mounted");
    const pages = await pluginFrameBrowser(t, browser, builtinPluginUuid("pages"));
    const store = openPagesStore(browser.homeDirectory, browser.projectId!);
    const doc = (() => {
      try {
        return store.create({ title: "Cancellation test", body: { type: "doc", content: [
          { type: "paragraph", attrs: { id: sharedBlockId }, content: [{ type: "text", text: sharedText }] },
        ] } });
      } finally { store.close(); }
    })();
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("pages")}&openItem=${doc.id}` }, browser.sessionId));
    await pages.waitFor(`window.pagesCancelRelay?.frames.some(frame=>frame.type==='presence'&&!frame.ai) && document.querySelector('.ProseMirror')?.textContent===${JSON.stringify(sharedText)}`);
    return pages;
  }
  const owner = await openDocument(first, "alice");
  const peer = await openDocument(second, "bob");
  for (const frame of [owner, peer]) assert.equal(await frame.evaluate("pagesCancelRelay.snapshot().block"), sharedBlockId);
  await first.command("Page.bringToFront", {}, first.sessionId);
  await owner.click('[data-pages-editor] .ProseMirror');
  await owner.evaluate(`(() => { const editor=document.querySelector('[data-pages-editor] .ProseMirror');
    editor.focus();const range=document.createRange();range.selectNodeContents(editor.querySelector('p'));const selection=window.getSelection();
    selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange')); })()`);
  await first.waitFor("document.querySelectorAll('.mw-ctx:not([hidden]) .mw-btn[data-key]').length > 0");
  await first.click('.mw-ctx:not([hidden]) [data-more]');
  const summarize = "[...document.querySelectorAll('.mw-ctx-menu button')].find(button => button.querySelector('span')?.textContent.trim() === '总结')";
  await first.waitFor(summarize);
  await first.evaluate(`${summarize}.click()`);
  await owner.waitFor("document.querySelector('[data-pages-ai-cancel]') && pagesCancelRelay.frames.some(frame=>frame.type==='presence'&&frame.ai&&frame.value)");
  const signal = await started.promise;

  const deliverPresence = async (value: unknown) => {
    const event = { type: "presence", participant: { kind: "ai", userId: "alice", id: "ai:alice", initiator: "alice" }, value };
    await Promise.all([owner, peer].map(frame => frame.evaluate(`pagesCancelRelay.receive(${JSON.stringify(event)})`)));
  };
  const cursor = await owner.evaluate<{ anchor: { block: string }; head: { block: string } }>(
    "pagesCancelRelay.frames.find(frame=>frame.type==='presence'&&frame.ai&&frame.value).value");
  assert.equal(cursor.anchor.block, sharedBlockId);
  assert.equal(cursor.head.block, sharedBlockId);
  await deliverPresence(cursor);
  const badge = "document.querySelector('.pages-peer-caret[aria-label*=alice]')";
  for (const frame of [owner, peer]) {
    assert.equal(await frame.evaluate(`Boolean(${badge})`), true, JSON.stringify(await frame.evaluate("pagesCancelRelay.snapshot()")));
  }

  await owner.click("[data-pages-ai-cancel]");
  await owner.waitFor("pagesCancelRelay.frames.some(frame=>frame.type==='presence'&&frame.ai&&frame.value===null)");
  await deliverPresence(null);
  await Promise.all([owner, peer].map(frame => frame.waitFor(`!(${badge})`)));
  // The model is held open while the request abort and both cursor removals are observed.
  if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  assert.equal(signal.aborted, true);
  answer.resolve("late answer");
  await answered.promise;
  await owner.waitFor("!document.querySelector('.pages-pop:not([hidden])')");
  const store = openPagesStore(first.homeDirectory, first.projectId!);
  try {
    const page = store.list()[0];
    assert.match(JSON.stringify(page?.body), /fixture text shared by both editors/);
    assert.doesNotMatch(JSON.stringify(page?.body), /late answer/);
  } finally { store.close(); }
});

test("PAGESCTX-05: real unsaved long drafts keep their context through the child observer and parent, then save and switch cleanly", { timeout: 120000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin, projectId, homeDirectory, web } = browser;
  browser.observePageClient(builtinPluginUuid("pages"), `if (!host.side) {
    const editor=page.Editor;
    page.Editor={...editor,mount(...args){return window.contextBudgetEditor=editor.mount(...args);}};
  }`, "mounted");
  const pages = await pluginFrameBrowser(t, browser, builtinPluginUuid("pages"));
  const documentOf = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const store = openPagesStore(homeDirectory, projectId!);
  const a = store.create({ title: '长稿"上下文', body: documentOf("已保存原稿") });
  const b = store.create({ title: "另一个文档", body: documentOf("另一篇正文") });store.close();
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("pages")}&openItem=${a.id}` }, sessionId));
  await pages.waitFor("window.contextBudgetEditor?.view && document.querySelector('[data-pages-title]')?.value === " + JSON.stringify(a.title));
  const parent = `JSON.parse(document.querySelector('[data-work-surface="${builtinPluginUuid("pages")}"]')?.getAttribute('data-assistant-context')||'null')`;
  const child = "JSON.parse(document.querySelector('[data-pages=workbench]').getAttribute('data-assistant-context')||'null')";
  await waitFor(`(${parent})?.object?.id===${JSON.stringify(a.id)}`);
  await evaluate(`(() => {
    const original=window.fetch.bind(window),path='/projects/${projectId}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${a.id}';let hold=true;const pending=[];
    window.fetch=(input,init)=>new URL(input instanceof Request?input.url:String(input),location.href).pathname===path&&(init?.method||input.method)==='POST'&&hold
      ?new Promise((resolve,reject)=>pending.push(()=>original(input,init).then(resolve,reject))):original(input,init);
    window.releaseBudgetSaves=async()=>{hold=false;await Promise.all(pending.splice(0).map(run=>run()));};
    window.restoreBudgetFetch=async()=>{window.fetch=original;await window.releaseBudgetSaves();};
  })()`);
  const edit = (text: string) => pages.evaluate(`(() => {const view=window.contextBudgetEditor.view;view.dispatch(view.state.tr.replaceWith(0,view.state.doc.content.size,view.state.schema.nodes.paragraph.create(null,view.state.schema.text(${JSON.stringify(text)}))));})()`);
  try {
    const long = '"'.repeat(44000);await edit(long);
    await waitFor(`(${parent})?.unsaved===true && (${parent})?.object?.id===${JSON.stringify(a.id)}`);
    const context = await evaluate<{ plugin_id: string; surface_title: string; object: { kind: string; id: string; version: number; title: string }; unsaved: boolean; draft_text: string }>(parent);
    const raw = await pages.evaluate<string>("document.querySelector('[data-pages=workbench]').getAttribute('data-assistant-context')");
    assert.equal(JSON.parse(raw).draft_text, long);
    assert.equal(context.draft_text, long);
    assert.deepEqual({ ...context, draft_text: undefined }, { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", surface_title: "Pages", object: { kind: "pages_document", id: a.id, title: a.title, version: a.version }, unsaved: true, draft_text: undefined });
    assert.deepEqual(await pages.evaluate(child), context, "the actual child publication survives the unchanged parent path");
    assert.equal(await pages.evaluate("window.contextBudgetEditor.view.state.doc.textContent.length"), 44000, "publishing context does not rewrite the editor");
    const short = '短稿"\\😀';await edit(short);
    await waitFor(`(${parent})?.draft_text===${JSON.stringify(short)}`);
    assert.equal(await pages.evaluate(`(${child}).draft_text`), short);
    await evaluate("window.releaseBudgetSaves()");
    await pages.waitFor(stored);
    await waitFor(`(${parent})?.object?.id===${JSON.stringify(a.id)} && !(${parent}).unsaved && !('draft_text' in (${parent}))`);
    const savedVersion = await evaluate<number>(`(${parent}).object.version`);assert.ok(savedVersion > a.version);
    await pages.evaluate(`document.querySelector('button[data-page-id="${b.id}"]').click()`);
    await waitFor(`(${parent})?.object?.id===${JSON.stringify(b.id)} && !(${parent}).unsaved && !('draft_text' in (${parent}))`);
    assert.equal(await pages.evaluate("window.contextBudgetEditor.view.state.doc.textContent"), "另一篇正文");
    await pages.evaluate(`document.querySelector('button[data-page-id="${a.id}"]').click()`);
    await waitFor(`(${parent})?.object?.id===${JSON.stringify(a.id)} && (${parent}).object.version===${savedVersion} && !('draft_text' in (${parent}))`);
    assert.equal(await pages.evaluate("window.contextBudgetEditor.view.state.doc.textContent"), short);
    const waitingStore = openPagesStore(homeDirectory, projectId!);
    const waiting = (() => {
      try { return waitingStore.create({ title: "延迟打开的文档", body: documentOf("读取完成才显示的正文") }); }
      finally { waitingStore.close(); }
    })();
    assert.equal(await pages.evaluate(`!!document.querySelector('button[data-page-id="${waiting.id}"]')`), false, "the directory has not read this new document");
    await evaluate(`(() => {
      const fetchOriginal = window.fetch, path = '/projects/${projectId}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${waiting.id}';
      window.pageSelectionRequests = [];
      window.fetch = (input, init) => {
        const pathname = new URL(String(input?.url || input), location.href).pathname, method = init?.method || 'GET';
        if (pathname.includes('/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/')) pageSelectionRequests.push([method, pathname]);
        if (pathname === path && method === 'GET') return fetchOriginal(input, init).then(response => new Promise(resolve => {
          window.releasePendingPage = () => { window.fetch = fetchOriginal; resolve(response); };
        }));
        return fetchOriginal(input, init);
      };
    })()`);
    // This fixture writes outside the open directory, so Pages sends no change event to an already current index.
    // Keep the directory unaware and rebuild through the same project Host before searching from the palette.
    const host = browser.localHost;
    assert.ok(host);
    const reference = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: projectId! });
    await host.actionClient(reference).invoke(await host.localPersonContext(reference), searchActions.rebuild, { scope: "project" });
    // The palette stops re-asking after roughly ten attempts while a loaded runner is still building the first index. Warm
    // the project's index here until the page created outside the directory is searchable, so the palette's own query below
    // only has to render a ready result; tests/system-search-lifecycle.test.ts holds the index build itself.
    for (const deadline = Date.now() + 45_000; ;) {
      const found = await web.post<{ status: string; hits: Array<{ subject: { id: string } }> }>(`/projects/${encodeURIComponent(projectId!)}/api/search/query`, { query: waiting.title, scope: "all", limit: 20 });
      if (found.hits.some(hit => hit.subject.id === waiting.id)) break;
      if (Date.now() > deadline) assert.fail("the page created outside the directory never entered the search index");
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    await browser.evaluate(openGlobalSearch);
    await waitFor("document.querySelector('[data-global-search-dialog]').open");
    await evaluate(`{ const input = document.querySelector('[data-global-search]'); input.value = ${JSON.stringify(waiting.title)};
      input.dispatchEvent(new Event('input', { bubbles: true })); }`);
    const hit = `[data-global-search-hit][data-global-search-id=${JSON.stringify(waiting.id)}]`;
    await waitFor(`document.querySelector(${JSON.stringify(hit)})`, 15_000);
    await browser.click(hit);
    await waitFor("typeof releasePendingPage === 'function'");
    assert.equal(await pages.evaluate("window.contextBudgetEditor.view.state.doc.textContent"), short, "the old page stays open until the requested document arrives");
    await evaluate("releasePendingPage()");
    await waitFor(`(${parent})?.object?.id===${JSON.stringify(waiting.id)}`);
    assert.equal(await pages.evaluate("window.contextBudgetEditor.view.state.doc.textContent"), "读取完成才显示的正文");
    assert.deepEqual(await evaluate("pageSelectionRequests"), [["GET", `/projects/${projectId}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${waiting.id}`]], "opening the page reads it once and saves neither document");
    t.diagnostic(JSON.stringify({ originalDraftLength: long.length, serializedLength: raw.length, handedOffDraftLength: context.draft_text.length, originalVersion: a.version, savedVersion, parentId: a.id, homeDirectory }));
  } finally { await evaluate("window.releasePendingPage?.(); window.restoreBudgetFetch()"); }
});

test("Pages writing surface keeps the title, body and hovered paragraph unframed", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, origin, projectId } = browser;
  const id = builtinPluginUuid("pages");
  const { click, point, waitFor, evaluate } = await pluginFrameBrowser(t, browser, id);
  await browser.setViewport(1440, 950);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}` }, sessionId));
  await click("[data-pages-new]");

  const editor = "[data-pages-editor] .ProseMirror";
  const first = editor + " > p:first-of-type";
  const appearance = (selector: string) => evaluate(`(() => {
    const style = getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
    return { outline: style.outlineStyle, border: style.borderWidth, shadow: style.boxShadow, fill: style.backgroundColor };
  })()`);
  await waitFor("document.activeElement.matches('[data-pages-title]:focus-visible')");
  const title = await appearance("[data-pages-title]");
  await click(first);
  await command("Input.insertText", { text: "第一段" }, sessionId);
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await command("Input.dispatchKeyEvent", { ...enter, type: "keyDown", text: "\r" }, sessionId);
  await command("Input.dispatchKeyEvent", { ...enter, type: "keyUp" }, sessionId);
  await waitFor(`document.activeElement.matches('${editor}:focus-visible') && document.querySelectorAll('${editor} > p').length === 2`);
  const body = await appearance(editor);

  // Hover the first paragraph while the caret stays on the second. The handle should follow the pointer.
  await point(first);
  await waitFor(`document.querySelector('${first}:hover') && document.querySelector('[data-pages-grip]')?.checkVisibility()`);
  const hovered = await appearance(first);
  const bare = { outline: "none", border: "0px", shadow: "none", fill: "rgba(0, 0, 0, 0)" };
  assert.deepEqual({ title, body, hovered }, { title: bare, body: bare, hovered: bare });

  for (const width of [390, 1440]) {
    await browser.setViewport(width, 900);
    await waitFor(width === 390 ? "innerWidth <= 390" : "innerWidth > 760");
    const offset = await evaluate<number>(`(() => {
      const title = document.querySelector('[data-pages-title]'), style = getComputedStyle(title);
      const start = title.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
      const text = document.createRange();
      text.selectNodeContents(document.querySelector('${first}'));
      return text.getBoundingClientRect().left - start;
    })()`);
    assert.ok(Math.abs(offset) < 1, `at ${width}px the first line starts ${offset}px from the title`);
  }

  await point(first);
  await click("[data-pages-grip]");
  await waitFor("document.querySelector('.pages-block-menu')?.checkVisibility()");
  assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('${first}')).backgroundColor`), bare.fill, "the selected paragraph stays highlighted");
});

test("91B-3 Pages: several documents are picked and handled together, a failed save is retried in place, and nothing lies over the text or the list", { timeout: 100_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), text = pageText("en", "pages");
  const { click, evaluate, frameCommand, waitFor } = await pluginFrameBrowser(t, browser, id);
  const paragraph = (words: string) => ({ type: "paragraph", content: [{ type: "text", text: words }] });
  const inStore = <T>(run: (store: ReturnType<typeof openPagesStore>) => T): T => {
    const store = openPagesStore(homeDirectory, projectId!);
    try { return run(store); } finally { store.close(); }
  };
  const { folder, docs } = inStore(store => ({ folder: store.createFolder({ title: "Launch" }),
    docs: ["Alpha", "Beta", "Gamma", "Delta"].map(title => store.create({ title, body: { type: "doc", content: [paragraph(title + " first line"),
      { type: "task_card", attrs: { title: "Lamp quote", description: "", status: "todo", due: "2026-12-24" } }] } })) }));
  const named = (title: string) => docs.find(doc => doc.title === title)!.id;
  const row = (title: string) => `[data-folder-id=""] button[data-page-id="${named(title)}"]`;
  const open = async (path = "") => {
    await browser.navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}${path}`)}` }, sessionId));
    await waitFor(path ? "document.querySelector('.ProseMirror')?.textContent.includes('first line')" : `document.querySelector(${JSON.stringify(row("Alpha"))})?.checkVisibility()`);
  };
  const press = async (key: string, code: number, modifiers = 0) => {
    for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code, modifiers }, sessionId);
  };
  const seen = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).checkVisibility()`;
  const bar = "[data-pages-selection]", picks = () => evaluate("[...document.querySelectorAll('.pages-doc-row.is-picked strong')].map(title => title.textContent).sort()");
  const refuse = (on: boolean) => browser.evaluate(on ? `{ const original = window.fetch; window.allowPages = () => { window.fetch = original; };
      window.fetch = async (input, init) => (init?.method || input.method) === 'POST' && new URL(input.url || input, location.href).pathname.includes('/${id}/pages/')
        ? new Response(JSON.stringify({ error: 'fixture refusal' }), { status: 503, headers: { 'Content-Type': 'application/json' } }) : original(input, init); }` : "window.allowPages()");
  await browser.setViewport(1440, 900);
  await open();
  assert.deepEqual(await evaluate(`['.pages-head', '[data-pages-rows]'].map(part => (r => [r.left, r.right].map(Math.round))(document.querySelector(part).getBoundingClientRect())).filter((edges, at, all) => edges.join() !== all[0].join())`), [], "the list takes the page's own measure");

  // Shift with the arrows picks a range and gives it back; Escape lets go of all of it.
  const order = await evaluate<string[]>(`[...document.querySelectorAll('[data-folder-id=""] [data-page-id] strong')].map(title => title.textContent)`);
  await evaluate(`document.querySelector(${JSON.stringify(row(order[0]!))}).focus()`, undefined, "person");
  await press("ArrowDown", 40, 8); await press("ArrowDown", 40, 8);
  assert.deepEqual(await picks(), order.slice(0, 3).sort());
  await press("ArrowUp", 38, 8);
  assert.deepEqual(await picks(), order.slice(0, 2).sort());
  assert.equal(await evaluate("document.querySelector('[data-selection-count]').textContent"), text("pages.list.picked", { count: 2 }));
  await press("Escape", 27);
  assert.deepEqual([await picks(), await evaluate(seen(bar))], [[], false]);

  // A folded folder keeps nothing in hand: what cannot be seen is not deleted with the rest.
  const pick = (title: string) => evaluate(`document.querySelector(${JSON.stringify(row(title))}).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`);
  const fold = '[data-folder-id=""] [data-pages-folder-toggle]';
  await pick("Alpha"); await pick("Beta");
  await click(fold);
  await waitFor(`!${seen(row("Alpha"))}`);
  assert.deepEqual([await picks(), await evaluate(seen(bar))], [[], false]);
  await click(fold);
  await waitFor(seen(row("Alpha")));

  // Two in hand: the workbench's own bar for them stands clear of this one.
  await pick("Alpha"); await pick("Beta");
  await browser.waitFor("document.querySelector('.mw-ctx')?.checkVisibility()");
  const clear = async () => {
    for (let tries = 1; ; tries++) {
      const ours = await evaluate<number[]>(`(r => [r.top, r.bottom])(document.querySelector('${bar}').getBoundingClientRect())`);
      const frameTop = await browser.evaluate<number>(`document.querySelector('iframe[data-plugin-frame="${id}"]').getBoundingClientRect().top`);
      const theirs = await browser.evaluate<number[]>("(r => [r.top, r.bottom])(document.querySelector('.mw-ctx').getBoundingClientRect())");
      if (theirs[0]! >= ours[1]! + frameTop || theirs[1]! <= ours[0]! + frameTop) return;
      assert.ok(tries < 20, `${theirs} lies over ${ours} in a frame at ${frameTop}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  await clear();

  // A refusal is said in the list, where the person is. Escape in the folder menu closes that menu alone.
  await refuse(true);
  await click("[data-pages-star-picked]");
  await waitFor(seen("[data-pages-list-note]"));
  assert.equal(await evaluate("document.querySelector('[data-pages-list-note]').textContent"), "fixture refusal");
  await clear();
  await refuse(false);
  await click("[data-pages-star-picked]");
  await waitFor(`document.querySelectorAll('[data-folder-id="starred"] [data-page-id] strong').length === 2 && !${seen("[data-pages-list-note]")}`);
  await click("[data-pages-move-picked]");
  await waitFor(seen("[data-pages-move-menu]"));
  await click("[data-pages-move-picked]");
  await waitFor(`!${seen("[data-pages-move-menu]")}`);
  assert.equal(await evaluate("document.querySelector('[data-pages-move-picked]').getAttribute('aria-expanded')"), "false");
  assert.equal(await evaluate(seen(bar)), true);
  await click("[data-pages-move-picked]");
  await waitFor(seen("[data-pages-move-menu]"));
  await press("Escape", 27);
  await waitFor(`!${seen("[data-pages-move-menu]")}`);
  assert.equal(await evaluate(seen(bar)), true);
  await click("[data-pages-move-picked]");
  await click(`[data-pages-move-to="${folder.id}"]`);
  await waitFor(`document.querySelectorAll('[data-folder-id="${folder.id}"] button[data-page-id]').length === 2`);
  assert.deepEqual(inStore(store => store.list().filter(doc => doc.folder_id === folder.id && doc.starred).map(doc => doc.title).sort()), ["Alpha", "Beta"]);
  await click("[data-pages-delete-picked]");
  await waitFor("document.querySelector('[data-pages-confirm]').open");
  assert.deepEqual(await evaluate("[document.querySelector('[data-confirm-text]').textContent, document.querySelector('[data-confirm-ok]').matches('.mw-btn--danger')]"), [text("pages.list.delete-confirm", { count: 2 }), true]);
  await click("[data-confirm-ok]");
  await waitFor(`!${seen(bar)} && document.querySelectorAll('[data-pages-rows] button[data-page-id]').length === 2`);
  assert.deepEqual(inStore(store => store.list().map(doc => doc.title).sort()), ["Delta", "Gamma"]);

  // A save that failed says so beside the title and goes again from there; why stands under the text, not over it.
  const save = "document.querySelector('[data-pages-editor-status]').dataset.mwState";
  await open(`&openItem=${named("Gamma")}`);
  assert.equal(await evaluate(save), undefined, "nothing is said about saving while there is nothing to save");
  await refuse(true);
  await click(".ProseMirror > p");
  await frameCommand("Input.insertText", { text: "More. " });
  await waitFor(`${save} === 'failed' && ${seen("[data-pages-note]")}`);
  assert.equal(await evaluate("document.querySelector('[data-pages-note]').getBoundingClientRect().top >= document.querySelector('.pages-workspace').getBoundingClientRect().bottom"), true);
  await refuse(false);
  await click("[data-save-retry]");
  await waitFor(`${save} === 'saved' && !${seen("[data-pages-note]")}`);
  assert.match(JSON.stringify(inStore(store => store.get(named("Gamma")).body)), /More\. /);

  // A task card is edited with the platform's own choice and date.
  await click(".pages-card--task");
  await click(".pages-pop [data-mw-select-trigger]");
  await click('[data-mw-select-option="2"]');
  assert.deepEqual(await evaluate("[document.querySelector('.pages-pop input[type=date]').value, document.querySelector('.pages-pop .mw-date-clear').checkVisibility()]"), ["2026-12-24", true]);
  await click(".pages-pop .mw-btn--primary");
  await waitFor("document.querySelector('.pages-card--task').classList.contains('is-done')");

  // The handle keeps beside its paragraph, inside the pane, as the pane changes size.
  await click(".ProseMirror > p");
  for (const width of [1440, 820, 600, 390]) {
    await browser.setViewport(width, 860);
    await waitFor(width === 1440 ? "innerWidth > 1300" : `innerWidth <= ${width}`);
    const at = `(() => { const handle = document.querySelector('.pages-block-handle').getBoundingClientRect(), line = document.querySelector('.ProseMirror > p').getBoundingClientRect();
      return { beside: handle.left >= 0 && line.left - handle.right >= 2 && line.left - handle.right <= 15 && Math.abs(handle.top - line.top) <= 4, over: document.documentElement.scrollWidth > innerWidth }; })()`;
    await waitFor(`(${at}).beside`);
    assert.deepEqual(await evaluate(at), { beside: true, over: false }, `at ${width}px`);
  }
});

test("Pages linking a goal after a failed autosave keeps the edited title and body on reopen", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, id);
  const store = openPagesStore(homeDirectory, projectId!);
  const doc = (() => {
    try { return store.create({ title: "初稿", body: { type: "doc", content: [{ type: "paragraph" }] } }); }
    finally { store.close(); }
  })();
  const url = `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}`;
  await browser.navigate(() => command("Page.navigate", { url }, sessionId));
  const goal = "document.querySelector('[data-pages-goal]')";
  await frame.waitFor(`${goal}?.options.length > 1 && document.querySelector('.ProseMirror')`);
  const target = await frame.evaluate<string>(`${goal}.options[1].value`);
  await browser.evaluate(`(() => {
    const path = "/projects/${projectId}/api/plugins/${id}/pages/${doc.id}";
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => new URL(input instanceof Request ? input.url : input, location.href).pathname === path && (init?.method || input.method) === 'POST'
      ? Promise.resolve(new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } })) : original(input, init);
    window.restorePageSave = () => { window.fetch = original; };
  })()`);
  const status = "document.querySelector('[data-pages-editor-status]').dataset.mwState";
  try {
    await frame.click("[data-pages-title]");
    await frame.evaluate("document.querySelector('[data-pages-title]').select()");
    await command("Input.insertText", { text: "周报修订版" }, sessionId);
    await frame.click(".ProseMirror > p");
    await command("Input.insertText", { text: "还没保存的进展" }, sessionId);
    await frame.waitFor(`${status} === 'failed'`);
    await frame.waitFor("document.querySelector('[data-pages-note]').checkVisibility()");
  } finally { await browser.evaluate("window.restorePageSave()"); }
  await frame.click("[data-pages-more]");
  await frame.click(".pages-more-field [data-mw-select-trigger]");
  await frame.click('.pages-more-field [data-mw-select-option="1"]');
  await frame.waitFor(`${status} === 'saved'`);
  const read = () => frame.evaluate(`[document.querySelector('[data-pages-title]').value, document.querySelector('.ProseMirror').textContent, ${goal}.value]`);
  const expected = ["周报修订版", "还没保存的进展", target];
  assert.deepEqual(await read(), expected);
  assert.equal(await frame.evaluate("document.querySelector('[data-pages-note]').checkVisibility()"), false);
  const saved = savedDocument(homeDirectory, projectId!, doc.id);
  assert.equal(saved.goal_id, target);
  await browser.waitFor(savedInWorkbench(saved));
  await browser.navigate(() => command("Page.navigate", { url }, sessionId));
  await frame.waitFor(`${goal}?.options.length > 1 && document.querySelector('.ProseMirror')`);
  assert.deepEqual(await read(), expected);
});

test("Pages says when the goals cannot be read, keeps the document's link, and reads them again as the menu opens", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, id);
  const store = openPagesStore(homeDirectory, projectId!);
  t.after(() => store.close());
  const doc = store.create({ title: "周报", body: { type: "doc", content: [{ type: "paragraph" }] } });
  const url = (item: string) => `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${item}`;
  const goal = "document.querySelector('[data-pages-goal]')", shown = `[${goal}.value, ${goal}.selectedOptions[0].textContent]`;
  await browser.navigate(() => command("Page.navigate", { url: url(doc.id) }, sessionId));
  await frame.waitFor(`${goal}?.options.length > 1 && document.querySelector('.ProseMirror')`);
  const [target, title] = await frame.evaluate<[string, string]>(`[${goal}.options[1].value, ${goal}.options[1].textContent]`);
  store.update(doc.id, { goal_id: target });
  let dropped = 0, offline = true;
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== sessionId) return;
    const drop = offline && Boolean((event.request as { postData?: string }).postData?.includes("goals.collection.read"));
    if (drop) dropped++;
    void command(drop ? "Fetch.failRequest" : "Fetch.continueRequest", { requestId: String(event.requestId), ...(drop ? { errorReason: "ConnectionFailed" } : {}) }, sessionId);
  });
  await command("Fetch.enable", { patterns: [{ urlPattern: "*/plugin-page-actions*" }] }, sessionId);
  try {
    await browser.navigate(() => command("Page.navigate", { url: url(doc.id) }, sessionId));
    await frame.waitFor(`document.querySelector('.ProseMirror') && ${goal}?.selectedOptions[0]?.textContent === "暂时无法读取目标"`);
    assert.deepEqual(await frame.evaluate(shown), [target, "暂时无法读取目标"]);
    assert.ok(dropped > 0);
    // Still not there as the menu opens: the link is said to be unread, and nothing is written.
    const before = dropped;
    await frame.click("[data-pages-more]");
    for (const deadline = Date.now() + 10_000; dropped === before;) { assert.ok(Date.now() < deadline, "the goals are read again"); await new Promise(resolve => setTimeout(resolve, 25)); }
    assert.deepEqual(await frame.evaluate(shown), [target, "暂时无法读取目标"]);
    await frame.click("[data-pages-more]");
    offline = false;
    await frame.click("[data-pages-more]");
    await frame.waitFor(`${goal}.selectedOptions[0].textContent === ${JSON.stringify(title)}`);
    assert.equal(await frame.evaluate(`[...${goal}.options].some(option => option.textContent === "暂时无法读取目标")`), false);
    assert.equal(store.get(doc.id).goal_id, target);
  } finally { off(); await command("Fetch.disable", {}, sessionId); }
});

test("Pages linking and unlinking a goal alone preserve the order saved by another window", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, id);
  const store = openPagesStore(homeDirectory, projectId!);
  try {
    const doc = store.create({ title: "顺序", body: { type: "doc", content: ["甲", "乙"].map(text => ({
      type: "paragraph", content: [{ type: "text", text }],
    })) } });
    const url = `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}`;
    await browser.navigate(() => command("Page.navigate", { url }, sessionId));
    const goal = "document.querySelector('[data-pages-goal]')";
    await frame.waitFor(`${goal}?.options.length > 1 && document.querySelectorAll('.ProseMirror > p').length === 2`);
    const target = await frame.evaluate<string>(`${goal}.options[1].value`);
    for (const option of [1, 0]) {
      const before = store.get(doc.id);
      const content = [...before.body.content!].reverse();
      await browser.evaluate(`(() => {
        const path = "/projects/${projectId}/api/plugins/${id}/pages/${doc.id}";
        const original = window.fetch.bind(window);
        window.releaseGoal = null;
        window.fetch = async (input, init) => {
          if (new URL(input instanceof Request ? input.url : input, location.href).pathname === path && (init?.method || input.method) === "POST") {
            window.fetch = original;
            window.goalPatch = await new Request(input instanceof Request ? input.clone() : input, init).json();
            await new Promise(resolve => { window.releaseGoal = resolve; });
          }
          return original(input, init);
        };
      })()`);
      try {
        if (await frame.evaluate("document.querySelector('[data-pages-more-menu]').hidden")) await frame.click("[data-pages-more]");
        await frame.click(".pages-more-field [data-mw-select-trigger]");
        await frame.click(`.pages-more-field [data-mw-select-option="${option}"]`);
        await browser.waitFor("!!window.releaseGoal");
        store.update(doc.id, { body: { ...before.body, content }, read_version: before.version });
      } finally { await browser.evaluate("window.releaseGoal?.()"); }
      await frame.waitFor(stored);
      const saved = store.get(doc.id);
      assert.equal(saved.goal_id, option ? target : "");
      assert.deepEqual(saved.body.content, content);
      assert.deepEqual(await frame.evaluate("[...document.querySelectorAll('.ProseMirror > p')].map(p => p.textContent)"), option ? ["乙", "甲"] : ["甲", "乙"]);
      assert.deepEqual(await browser.evaluate("window.goalPatch"), { goal_id: saved.goal_id, read_version: before.version });
    }
  } finally { store.close(); }
});

test("Pages checklist clicks keep the box and text in step before the pointer leaves and after reload", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, id);
  const store = openPagesStore(homeDirectory, projectId!);
  const doc = (() => {
    try {
      return store.create({ title: "本周工作", body: { type: "doc", content: [
        { type: "task_list", content: [{ type: "task_item", attrs: { checked: false }, content: [
          { type: "paragraph", content: [{ type: "text", text: "明天开会" }] },
        ] }] },
      ] } });
    } finally { store.close(); }
  })();
  const box = ".ProseMirror .pages-task-item input[type=checkbox]";
  const open = async () => {
    await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
    await frame.waitFor(`document.querySelector('${box}')`);
  };
  const state = () => frame.evaluate(`({
    checked: document.querySelector('${box}').checked,
    strike: getComputedStyle(document.querySelector('.ProseMirror .pages-task-content')).textDecorationLine.includes('line-through')
  })`);
  await open();
  let version = doc.version;
  for (const checked of [true, false]) {
    await frame.click(box);
    assert.deepEqual(await state(), { checked, strike: checked });
    await frame.waitFor(stored);
    const saved = savedDocument(homeDirectory, projectId!, doc.id);
    assert.ok(saved.version > version);
    assert.partialDeepStrictEqual(saved.body.content?.[0], { type: "task_list", content: [{ type: "task_item", attrs: { checked } }] });
    version = saved.version;
    await browser.waitFor(savedInWorkbench(saved));
    await open();
    assert.deepEqual(await state(), { checked, strike: checked });
  }
});

for (const width of [1440, 390]) {
  test(`Pages ${width}px: real create/edit, model candidate, restart and a save merged over another window's change`, { timeout: 90_000 }, async t => {
    const prompts: string[] = [];
    const browser = await openGoalBrowser(t, true, seedBoard, async prompt => { prompts.push(prompt); return "整理后的文稿：把讨论转成可执行的下一步。"; }, undefined, undefined, { chrome });
    if (!browser) return;
    const { command, sessionId, navigate, reloadPage, origin, projectId, homeDirectory } = browser;
    const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, builtinPluginUuid("pages"));
    await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 950, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("pages")}` }, sessionId));
    await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("pages")}"]')`);
    await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("pages")}"]`);
    await waitFor("document.querySelector('[data-pages-new]')");
    await click('[data-pages-new]');
    await waitFor("document.querySelector('[data-pages=workbench]').dataset.expanded === 'true' && document.querySelector('[data-pages-editor] .ProseMirror')");
    await evaluate(`(() => { const title = document.querySelector('[data-pages-title]'); title.value = '项目讨论记录'; title.dispatchEvent(new InputEvent('input', {bubbles:true})); })()`);
    await click('[data-pages-editor] .ProseMirror');
    await command("Input.insertText", { text: "今天讨论了动作服务的使用流程，下一步需要验证真实执行。" }, sessionId);
    await waitFor(stored);
    await evaluate(`(() => { const editor = document.querySelector('[data-pages-editor] .ProseMirror'); editor.focus(); const range = document.createRange(); range.selectNodeContents(editor); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); })()`);
    // The writing actions are the context toolbar's: 更多 lists every action for the selection, 总结 among them.
    await browser.waitFor("document.querySelectorAll('.mw-ctx:not([hidden]) .mw-btn[data-key]').length > 0");
    await browser.click('.mw-ctx:not([hidden]) [data-more]');
    await browser.waitFor("[...document.querySelectorAll('.mw-ctx-menu button')].some(button => button.querySelector('span').textContent.trim() === '总结')");
    await browser.evaluate(`[...document.querySelectorAll('.mw-ctx-menu button')].find(button => button.querySelector('span').textContent.trim() === '总结').click()`);
    await waitFor("document.querySelector('.pages-pop textarea')?.value.includes('整理后的文稿')");
    assert.equal(prompts.length, 1); assert.match(prompts[0]!, /今天讨论了动作服务/);
    const store = openPagesStore(homeDirectory, projectId!);
    try {
      const page = store.list()[0]!;
      assert.equal(page.title, "项目讨论记录");
      assert.match(JSON.stringify(page.body), /今天讨论/);
      assert.doesNotMatch(JSON.stringify(page.body), /整理后的文稿/, "candidate requires user confirmation");
    } finally { store.close(); }
    await evaluate(`[...document.querySelectorAll('.pages-pop button')].find(button => button.textContent.trim() === "插入到后方").click()`);
    await waitFor("document.querySelector('[data-pages-editor] .ProseMirror').textContent.includes('整理后的文稿') && " + stored);
    const saved = openPagesStore(homeDirectory, projectId!);
    const savedPage = (() => {
      try {
        const page = saved.list()[0]!;
        assert.match(JSON.stringify(page.body), /整理后的文稿/);
        return { id: page.id, version: page.version };
      } finally { saved.close(); }
    })();
    await browser.waitFor(savedInWorkbench(savedPage));
    await reloadPage();
    await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("pages")}"]')`);
    if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("pages")) {
      await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("pages")}"]`);
    }
    // The document being edited comes back by itself (specs/archive/page-interaction-flow: a plugin's page reopens the record that was open in it after a reload).
    await waitFor("document.querySelector('[data-pages-title]')?.value === '项目讨论记录' && document.querySelector('[data-pages-editor] .ProseMirror')?.textContent.includes('整理后的文稿')");
    // And Pages names it itself again, with its version and title.
    await waitFor(namesItself("项目讨论记录"));
    await pastFallback();
    assert.equal(await evaluate(namesItself("项目讨论记录")), true, "the reopened document keeps Pages' own naming");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    const output = reviewEvidenceUrl("action-service/"); await mkdir(output, { recursive: true });
    await writeFile(new URL(`pages-actions-${width}.png`, output), Buffer.from((await command<{data:string}>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
    // Roadmap item 75 (保存合并): this save on an older read was refused ("其他窗口修改") and the person's title left unsaved;
    // it now lands on the other window's version, the title as the person typed it and the body as it was.
    const other = openPagesStore(homeDirectory, projectId!);
    try { const page = other.list()[0]!; other.update(page.id, { title: "另一窗口的新标题" }); } finally { other.close(); }
    await evaluate(`(() => { const title = document.querySelector('[data-pages-title]'); title.value = '当前未保存的草稿'; title.dispatchEvent(new InputEvent('input', {bubbles:true})); })()`);
    await waitFor(stored);
    assert.equal(await evaluate("document.querySelector('[data-pages-note]')?.textContent ?? ''"), "");
    assert.equal(await evaluate("document.querySelector('[data-pages-title]').value"), "当前未保存的草稿");
    // Nothing is left unsaved, so 返回 closes the document (a refused save used to keep it open).
    await click('[data-pages-back]');
    await waitFor("document.querySelector('[data-pages-stage-workspace]').hidden === true");
    const final = openPagesStore(homeDirectory, projectId!);
    try {
      const stored = final.list()[0]!;
      assert.equal(stored.title, "当前未保存的草稿");
      assert.match(JSON.stringify(final.get(stored.id).body), /整理后的文稿/);
    } finally { final.close(); }
  });
}

test("the open page never saves over what it cannot show or has not seen: changed elsewhere, it redraws; unreadable, it stays read-only", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const { evaluate, waitFor } = await pluginFrameBrowser(t, browser, builtinPluginUuid("pages"));
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  const paragraph = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  // Seen with MiniMax-M3 before writes were checked: another editor's node names, stored as they were.
  const foreign = { type: "doc" as const, content: [...paragraph("仍可读").content, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "原来的要点" }] }] }] }] };
  const setup = openPagesStore(homeDirectory, projectId!);
  const [shown, unreadable] = (() => { try { return [setup.create({ title: "别处会改的文档", body: paragraph("第一版正文") }), setup.create({ title: "结构不对的文档", body: foreign })]; } finally { setup.close(); } })();
  const open = async (id: string) => {
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("pages")}&openItem=${id}` }, sessionId));
    await waitFor(`document.querySelector('[data-pages=workbench]')?.dataset.expanded === 'true' && document.querySelector('[data-pages-editor] .ProseMirror')`);
  };
  await open(shown.id);
  await waitFor("document.querySelector('[data-pages-editor] .ProseMirror').textContent.includes('第一版正文')");
  // Opened as its tab on a fresh page, the document is named by Pages, not by the workbench's fallback.
  await waitFor(namesItself("别处会改的文档", shown.version));
  await pastFallback();
  assert.equal(await evaluate(namesItself("别处会改的文档", shown.version)), true, "the workbench's fallback does not replace Pages' naming");
  // The Pages list hides it (the workbench takes its name off); back on its tab, Pages names it again.
  await browser.click(`[data-tab-kind="plugin"][data-plugin="${builtinPluginUuid("pages")}"] .tab-item-trigger`);
  await waitFor("document.querySelector('[data-pages=workbench]').dataset.expanded === 'false'");
  await browser.click(`.tab-item[data-tab-kind=item][data-plugin="${builtinPluginUuid("pages")}"] .tab-item-trigger`);
  await waitFor(namesItself("别处会改的文档", shown.version));
  await pastFallback();
  assert.equal(await evaluate(namesItself("别处会改的文档", shown.version)), true, "shown again, the document keeps Pages' own naming");
  // 113-6: another caller commits through Pages. A visible editor receives the change and keeps its selection in the same paragraph.
  await evaluate(`(() => { const editor = document.querySelector('[data-pages-editor] .ProseMirror');
    window.originalPagesEditor = editor; editor.focus();
    const text = editor.querySelector('p').firstChild;
    getSelection().setBaseAndExtent(text, 1, text, 3);
    document.dispatchEvent(new Event('selectionchange')); })()`, undefined, "person");
  const changed = await browser.web.post<{ document: { version: number } }>(
    `/projects/${projectId}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${shown.id}`,
    { body: { type: "doc", content: [...shown.body.content!, ...paragraph("另一个窗口的第二版").content] }, read_version: shown.version });
  await waitFor("document.querySelector('[data-pages-editor] .ProseMirror').textContent.includes('另一个窗口的第二版')");
  await waitFor(namesItself("别处会改的文档", changed.document.version));
  assert.deepEqual(await evaluate(`[document.querySelector('[data-pages-editor] .ProseMirror') === window.originalPagesEditor,
    getSelection().anchorNode?.textContent, getSelection().anchorOffset, getSelection().focusOffset]`), [true, "第一版正文", 1, 3]);
  // A body the editor cannot show opens read-only with a note, and nothing is saved over it.
  await open(unreadable.id);
  await waitFor(`["仍可读", "原来的要点"].every(word => document.querySelector("[data-pages-editor] .ProseMirror").textContent.includes(word))`);
  const words = pageText("zh", "pages");
  await waitFor(`document.querySelector('[data-pages-note].is-error')?.checkVisibility() && document.querySelector('[data-pages-editor] .ProseMirror').getAttribute('contenteditable') === 'false'`);
  assert.equal(await evaluate("document.querySelector('[data-pages-note]').textContent"), words("pages.note.unshowable"));
  assert.equal(await evaluate("document.querySelector('[data-pages-goal]').disabled"), true);
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.notEqual(await evaluate<string>("document.querySelector('[data-pages-editor-status]')?.textContent?.trim() ?? ''"), words("pages.status.saving"));
  const serverRow = await browser.web.get<{ document: { version: number; body: unknown } }>(
    `/projects/${projectId}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${unreadable.id}`);
  assert.equal(serverRow.document.version, unreadable.version, "opening an unreadable document sends no save request");
  const after = openPagesStore(homeDirectory, projectId!);
  try {
    const stored = after.get(unreadable.id);
    assert.equal(stored.version, unreadable.version, "never saved");
    assert.match(JSON.stringify(stored.body), /原来的要点/);
  } finally { after.close(); }
});

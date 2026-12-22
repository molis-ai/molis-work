import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { assertLayoutClean } from "./fixtures/layout-audit.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore, openTodoStore } from "./fixtures/plugin-home-stores.js";

// 119-2: words in hand become a to-do (or several, or part of a document) from where they are: shown first, made on one press, taken back whole.
const PAGES = builtinPluginUuid("pages"), TODO = builtinPluginUuid("todo");
const LINES = ["17:30 在露台集合，领工作牌和手电筒", "18:00 两位同事去东门"];
const PANEL = "document.querySelector('.mw-make')", CARD = "document.querySelector('.placement-toast')";

test("selected words open what will be made, with what it needs; made on one press, moved, split, added to a document and taken back", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { projectPlugins: ["pages", "todo", "inbox"] });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate, setViewport } = browser;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const frame = await pluginFrameBrowser(t, browser, PAGES);
  const pages = <T>(read: (store: ReturnType<typeof openPagesStore>) => T): T => { const store = openPagesStore(homeDirectory, projectId!); try { return read(store); } finally { store.close(); } };
  const todos = () => { const store = openTodoStore(homeDirectory, undefined, projectId!); try { return store.list({ actor: "user", actorId: "test" }); } finally { store.close(); } };
  const paragraphs = (lines: readonly string[]) => ({ type: "doc" as const, content: lines.map((text, at) => ({ type: "paragraph", attrs: { id: `p${at}` }, content: [{ type: "text", text }] })) });
  const [from, into] = pages(store => [store.create({ title: "志愿者提醒", body: paragraphs(LINES) }).id, store.create({ title: "入场指引", body: paragraphs(["原有的一段"]) }).id]);
  const shot = async (name: string) => {
    if (!process.env.BL_SCREENSHOT_DIR) return;
    const { data } = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(`${process.env.BL_SCREENSHOT_DIR}/make-${name}.png`, Buffer.from(data, "base64"));
  };
  const press = async (key: "Enter" | "Escape") => {
    const base = { key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 };
    await command("Input.dispatchKeyEvent", key === "Enter" ? { type: "keyDown", ...base, text: "\r" } : { type: "rawKeyDown", ...base }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId);
  };
  const act = (name: string) => evaluate(`${PANEL}.querySelector('[data-make=${name}]').click()`);
  const lead = `${PANEL}?.querySelector('.mw-make__lead')`;
  const open = async (locale: "zh" | "en" | "ja" = "zh", all = true) => {
    const where = encodeURIComponent(`/projects/${projectId}/?openPlugin=${PAGES}&openItem=${from}`);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${where}` }, sessionId));
    await select(all, locale);
  };
  const select = async (all: boolean, locale: "zh" | "en" | "ja" = "zh") => {
    await frame.waitFor("document.querySelectorAll('.ProseMirror > p').length >= 2");
    await frame.click("[data-pages-editor] .ProseMirror > p");
    await frame.evaluate(`(() => {
      const editor = document.querySelector('.ProseMirror'), range = document.createRange();
      editor.focus();
      ${all ? "range.setStart(editor.firstElementChild, 0); range.setEnd(editor.lastElementChild, editor.lastElementChild.childNodes.length);" : "range.selectNodeContents(editor.firstElementChild);"}
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    })()`);
    const entry = "[...document.querySelectorAll('.mw-ctx:not([hidden]) button[data-key^=\"intake.\"]')][0]";
    await waitFor(entry);
    await evaluate(`${entry}.click()`);
    // With no model the bar offers the directory's first entry; the panel puts the same words into any other.
    const todo = `[...${PANEL}?.querySelectorAll('[data-make=to]') ?? []].find(item => item.title === ${JSON.stringify(pageText(locale, "todo")("todo.intake.todo.verb"))})`;
    await waitFor(todo);
    if (await evaluate(`${todo}.getAttribute('aria-pressed') === 'false'`)) await evaluate(`${todo}.click()`);
    await waitFor(`${todo}?.getAttribute('aria-pressed') === 'true' && ${lead}?.value`);
  };

  // Shown before anything is made: the words, what it needs, and that no model is chosen.
  await open("zh", false);
  assert.equal(await evaluate(`${lead}.value`), LINES[0]);
  assert.deepEqual(await evaluate(`[...${PANEL}.querySelectorAll('.mw-make__need')].map(row => [row.querySelector('label').textContent, row.dataset.state, row.querySelector('small')?.textContent])`), [["截止日期", "blank", "空着就是没有期限"]]);
  await waitFor(`${PANEL}.textContent.includes('还没选模型')`);
  assert.equal(todos().length, 0);
  await assertLayoutClean(evaluate, "the creation panel");
  await shot("one-zh");
  // Escape puts it away and the words are still selected where they were.
  await press("Escape");
  await waitFor(`!${PANEL}`);
  assert.equal(await frame.evaluate("getSelection().toString()"), LINES[0]);

  // An empty name cannot be made. What the person writes is what is made, with where it came from.
  await select(false);
  await evaluate(`(() => { const field = ${lead}; field.value = ""; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  assert.equal(await evaluate(`${PANEL}.querySelector('[data-make=make]').disabled`), true);
  await evaluate(`(() => { const field = ${lead}; field.value = "领工作牌"; field.dispatchEvent(new Event("input", { bubbles: true })); field.focus(); })()`);
  await press("Enter");
  await waitFor(`${CARD}?.textContent.includes('领工作牌')`, 20_000);
  assert.deepEqual(todos().map(item => [item.title, item.sources[0]?.subject?.id]), [["领工作牌", from]]);

  // 「改放到」: the first is taken back only once the second is made.
  await evaluate(`[...${CARD}.querySelectorAll('button')].find(button => button.textContent === '改放到…').click()`);
  await waitFor(lead);
  assert.equal(todos().length, 1);
  await evaluate(`[...${PANEL}.querySelectorAll('[data-make=to]')].find(button => button.title === '放进 Inbox').click()`);
  await waitFor(`${lead}?.value && ${PANEL}.querySelector('[data-make=to][aria-pressed=true]').title === '放进 Inbox'`);
  await act("make");
  await waitFor(`${CARD}?.textContent.includes('放进 Inbox')`, 20_000);
  assert.equal(todos().length, 0);

  // One passage, two things: each can be left out, and all are taken back together.
  await open("zh");
  await act("split");
  await waitFor(`${PANEL}.querySelectorAll('.mw-make__item').length === 2`);
  await shot("many-zh");
  await act("make");
  await waitFor(`${CARD}?.textContent.includes('建好 2 条')`, 20_000);
  assert.deepEqual(todos().map(item => item.title).sort(), [...LINES].sort());
  await evaluate(`[...${CARD}.querySelectorAll('button')].find(button => button.textContent === '撤销').click()`);
  await waitFor(`${CARD}?.textContent.includes('已撤销')`);
  assert.equal(todos().length, 0);

  // Added to a document found by name, at its end, with where it came from.
  await open("zh", false);
  await act("attach");
  await waitFor(`document.activeElement?.matches('[data-make-find]')`);
  await command("Input.insertText", { text: "入场指引" }, sessionId);
  await waitFor(`${PANEL}.querySelector('[data-make=put]')?.textContent.includes('入场指引')`, 30_000);
  await shot("attach-zh");
  await act("put");
  await waitFor(`${CARD}?.textContent.includes('入场指引')`, 20_000);
  const body = JSON.stringify(pages(store => store.get(into!)).body);
  assert.ok(body.includes("原有的一段") && body.includes(LINES[0]!) && body.includes("志愿者提醒"), body);

  for (const [locale, width, theme] of [["en", 1024, "dark"], ["ja", 390, "light"]] as const) {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await setViewport(width, 844, width < 760);
    await open(locale, false);
    await assertLayoutClean(evaluate, `the creation panel in ${locale} at ${width}px`);
    assert.ok(await evaluate(`(() => { const at = ${PANEL}.getBoundingClientRect(); return at.left >= 0 && at.right <= innerWidth && at.top >= 0 && at.bottom <= innerHeight; })()`));
    await shot(`one-${locale}-${width}-${theme}`);
  }
});

test("a plugin's own page makes one from a sentence: drafted first, made on the second Enter, and the line it was written in is empty again", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { projectPlugins: ["pages", "todo"] });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate } = browser;
  const frame = await pluginFrameBrowser(t, browser, TODO);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await frame.waitFor("document.querySelector('[data-todo-quick-draft]')?.checkVisibility()");
  await frame.click("[data-todo-quick-input]");
  await command("Input.insertText", { text: "把海报发给印刷厂" }, sessionId);
  await frame.click("[data-todo-quick-draft]");
  await waitFor(`${PANEL}?.querySelector('.mw-make__lead')?.value === '把海报发给印刷厂'`);
  assert.equal(await evaluate(`${PANEL}.querySelector('[data-make-say]').value`), "把海报发给印刷厂");
  await evaluate(`${PANEL}.querySelector('.mw-make__lead').focus()`);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, sessionId);
  await waitFor(`${CARD}?.textContent.includes('把海报发给印刷厂')`, 20_000);
  await frame.waitFor("document.querySelector('[data-todo-quick-input]').value === ''");
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  try { assert.deepEqual(store.list({ actor: "user", actorId: "test" }).map(item => item.title), ["把海报发给印刷厂"]); } finally { store.close(); }
});

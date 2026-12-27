import assert from "node:assert/strict";
import test from "node:test";
import { nodeFromUnknown } from "@molis-ai/molis-work-plugin-pages";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { captureIndex } from "./fixtures/reading-index.js";

const heading = (level: number, text: string) => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const text = [
  "先拿周五的会议记录走一遍。从原文中选出还没完成的事情，和第二天的清单放在一起。",
  "清单中每一项都能回看依据。日期没有说定的，留给下次确认。",
  "同一条记录可以反复试。新结果准备好之前，上一份清单仍然可以打开。",
  "选中一条待办，回到记录里核对那句话。已经完成的事项留在原处。",
].map(paragraph);
const toggle = ".mw-reading-index__toggle", list = ".mw-reading-index__list";
const pane = "document.querySelector('.pages-workspace')";
const open = `document.querySelector('${toggle}').ariaExpanded === 'true'`;
const current = `document.querySelector('${list} [aria-current]')?.textContent`;

test("PTOC-01/02/03 Pages follows reading, reveals the chosen heading and releases the old outline", { timeout: 100_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null);
  if (!browser) return;
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), page = await pluginFrameBrowser(t, browser, id);
  const store = openPagesStore(homeDirectory, projectId!);
  t.after(() => store.close());
  const long = "转正式时确认需要保留的记录与数据，核对每条记录的来源和时间，再决定接下来由谁跟进";
  const sample = store.create({ title: "创作台方案", body: { type: "doc", content: [
    heading(1, "先说结论"), ...text, heading(2, "开始试用"), ...text, heading(1, "接着改"), ...text,
    heading(2, "开始试用"), ...text, { type: "toggle", attrs: { open: false }, content: [paragraph("更多"), heading(3, "试一张")] },
    heading(1, long), ...text, heading(1, "分几步做"), ...text,
  ] } });
  const inline = store.create({ title: "已插入目录", body: { type: "doc", content: [
    { type: "toc" }, heading(1, "甲"), ...text, ...text, heading(1, "乙"), ...text,
  ] } });
  const short = store.create({ title: "随手记", body: { type: "doc", content: [paragraph("明早再看")] } });
  const folded = store.create({ title: "入场单", body: { type: "doc", content: [
    heading(1, "入场安排"), { type: "toggle", attrs: { open: false }, content: [paragraph("详情"), heading(2, "车辆清单")] },
  ] } });
  const minutes = store.create({ title: "复盘记录", body: { type: "doc",
    content: Array.from({ length: 40 }, (_, i) => heading(2, `第 ${i + 1} 次讨论`)),
  } });
  await browser.setViewport(1320, 820);
  await browser.navigate(() => command("Page.navigate", {
    url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${sample.id}`,
  }, sessionId));
  await page.waitFor(`${current} === '先说结论'`);
  const wide = await page.evaluate(`(() => {
    const button = document.querySelector('${toggle}').getBoundingClientRect(), area = ${pane}.getBoundingClientRect();
    return button.left > area.right - 60 && Math.abs((button.top + button.bottom - area.top - area.bottom) / 2) < 2;
  })()`);
  assert.equal(wide, true);
  await captureIndex(browser, "pages");
  await page.click(".ProseMirror h1");
  const selection = "getSelection().anchorNode?.parentElement.textContent";
  await page.evaluate(`${pane}.scrollTop += document.querySelectorAll('.ProseMirror h1')[1].getBoundingClientRect().top - ${pane}.getBoundingClientRect().top - 16`);
  await page.waitFor(`${current} === '接着改'`);
  const geometry = `[${pane}.scrollTop, ${pane}.scrollHeight, ${selection}]`;
  const before = await page.evaluate(geometry);
  await page.point(toggle);
  await page.waitFor(open);
  assert.deepEqual(await page.evaluate(geometry), before);
  await captureIndex(browser, "pages-outline");
  assert.equal(await page.evaluate(selection), "先说结论");
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${list} button')].map(el=>el.textContent)`),
    ["先说结论", "开始试用", "接着改", "开始试用", "试一张", long, "分几步做"]);
  await page.point(".ProseMirror h1:nth-of-type(2)");
  await page.waitFor("!(" + open + ")");
  assert.equal(store.get(sample.id).version, sample.version);
  await page.click(toggle);
  await page.click(list + " button:nth-child(4)");
  await page.waitFor("getSelection().anchorNode?.parentElement === document.querySelectorAll('.ProseMirror h2')[1]");
  assert.equal(await page.evaluate(open), false);
  await command("Input.insertText", { text: "再次" }, sessionId);
  await page.waitFor(`${current} === '再次开始试用'`);
  await browser.setViewport(600, 820);
  const compact = `document.querySelector('${toggle} .mw-reading-index__chapter')`;
  await page.waitFor(`${compact}.checkVisibility() && ${compact}.textContent === '再次开始试用'`);
  const key = async (key: string, windowsVirtualKeyCode: number) => {
    const event = { key, code: key, windowsVirtualKeyCode };
    await command("Input.dispatchKeyEvent", { ...event, type: "keyDown", text: key === "Enter" ? "\r" : "" }, sessionId);
    await command("Input.dispatchKeyEvent", { ...event, type: "keyUp" }, sessionId);
  };
  await page.evaluate(`document.querySelector('${toggle}').focus()`);
  await key("Enter", 13);
  await page.waitFor(`${open} && document.activeElement.textContent === '再次开始试用'`);
  await captureIndex(browser, "pages-compact");
  await key("Escape", 27);
  await page.waitFor(`!(${open}) && document.activeElement === document.querySelector('${toggle}')`);
  await key("ArrowDown", 40);
  await key("ArrowDown", 40);
  await key("Enter", 13);
  await page.waitFor("document.querySelector('.pages-toggle h3')?.checkVisibility()");
  assert.equal(await page.evaluate(selection), "试一张");
  await page.waitFor(`${current} === '试一张'`);
  await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
  await page.frameCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await browser.setViewport(390, 750);
  await page.waitFor("innerWidth <= 390 && matchMedia('(pointer: coarse)').matches");
  const tap = async (selector: string) => {
    const bounds = await page.evaluate<number[]>(`(() => {
      const box = document.querySelector('${selector}').getBoundingClientRect();
      return [box.width, box.height];
    })()`);
    assert.ok(bounds.every(size => size >= 44), selector + " needs room for a finger");
    const { x, y } = await page.point(selector);
    await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }, sessionId);
    await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sessionId);
  };
  await tap(toggle);
  await page.waitFor(open);
  await captureIndex(browser, "pages-touch");
  await tap(list + " button:nth-child(6)");
  await page.waitFor(`${compact}.textContent === ${JSON.stringify(long)}`);
  assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth && ${pane}.scrollWidth <= ${pane}.clientWidth`), true);
  await page.evaluate(`${pane}.scrollTop = ${pane}.scrollHeight`);
  await page.waitFor(`${current} === '分几步做'`);
  await command("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId);
  await page.frameCommand("Emulation.setTouchEmulationEnabled", { enabled: false });
  await browser.setViewport(1320, 820);
  await page.waitFor(`!${compact}.checkVisibility()`);
  await page.click("[data-pages-back]");
  await page.click(`[data-page-id="${short.id}"] .mw-stage-entry`);
  await page.waitFor("document.querySelector('.ProseMirror')?.textContent === '明早再看'");
  assert.equal(await page.evaluate(`document.querySelector('${toggle}').checkVisibility()`), false);
  assert.equal(nodeFromUnknown(store.get(sample.id).body).child(15).textContent, "再次开始试用");
  await page.click("[data-pages-back]");
  await page.click(`button[data-page-id="${folded.id}"]`);
  await browser.setViewport(600, 900);
  await page.waitFor(`${compact}.checkVisibility() && ${current} === '入场安排'`);
  await page.click(toggle);
  await page.click(list + " button:last-child");
  await page.waitFor(`${current} === '车辆清单' && document.querySelector('.pages-toggle h2')?.checkVisibility()`);
  assert.equal(await page.evaluate(`${pane}.scrollTop`), 0);
  await page.click(".pages-toggle-caret");
  await page.waitFor(`!document.querySelector('.pages-toggle h2')?.checkVisibility() && ${current} === '入场安排' && ${compact}.textContent === '入场安排'`);
  assert.equal(await page.evaluate(`${pane}.scrollTop`), 0);
  await browser.setViewport(1320, 820);
  await page.click("[data-pages-back]");
  await page.click(`button[data-page-id="${inline.id}"]`);
  await page.waitFor("document.querySelectorAll('.pages-toc-jump').length === 2");
  await page.click(".pages-toc li:last-child button");
  await page.waitFor("document.querySelector('.pages-toc-jump.is-on')?.textContent === '乙'");
  await page.evaluate(`${pane}.scrollTop = 0`);
  await page.waitFor(`${current} === '甲'`);
  assert.equal(await page.evaluate("document.querySelector('.pages-toc-jump.is-on')?.textContent"), "乙");
  await page.click("[data-pages-back]");
  await page.click(`button[data-page-id="${minutes.id}"]`);
  await page.waitFor(`document.querySelectorAll('${list} button').length === 40`);
  await page.click(toggle);
  await key("End", 35);
  await key("ArrowUp", 38);
  assert.equal(await page.evaluate(`(() => {
    const panel = document.querySelector('${list}').getBoundingClientRect();
    const active = document.activeElement.getBoundingClientRect();
    return active.top >= panel.top && active.bottom <= panel.bottom && document.activeElement.textContent === '第 39 次讨论';
  })()`), true);
  await key("Enter", 13);
  await page.waitFor(`${current} === '第 39 次讨论' && ${selection} === '第 39 次讨论'`);
  await page.evaluate(`${pane}.scrollTop = 0`);
  await page.waitFor(`${current} === '第 1 次讨论'`);
});

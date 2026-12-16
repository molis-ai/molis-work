import assert from "node:assert/strict";
import test from "node:test";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { openWork, putInput, seedWork, sendBarrier, sendBrowser, type SendBrowser } from "./fixtures/assistant-send-journey.js";

const chrome = sharedGoalChrome();
const nav = "document.querySelector('[data-assistant-works]')";
const field = "document.querySelector('[data-assistant-composer] textarea')";
const about = "document.querySelector('[data-assistant-head-title]')?.parentElement.dataset.about";
const list = async (page: SendBrowser) => { await page.click("[data-assistant-more]"); await page.click("[data-assistant-works-toggle]"); };

test("D-41: repeated genuine modifier and middle clicks open the chosen conversation without switching the original", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { command, sessionId, waitFor, evaluate } = page;
  const first = await seedWork(page, "原来的工作"), second = await seedWork(page, "查看另一个项目的进展");
  await openWork(page, first);
  await putInput(page, "这里的草稿不动");
  await list(page);
  const link = `${nav}.querySelector('[data-work-id="${second}"]')`;
  await waitFor(`${link}?.checkVisibility()`);
  const targets = async () => (await command<{targetInfos: Array<{type: string; targetId: string; url: string}>}>("Target.getTargets", {})).targetInfos;
  const original = (await targets()).filter(row => row.url.startsWith(page.origin));
  assert.equal(original.length, 1);
  const opened: string[] = [];
  // sendBrowser owns this isolated browser context, including both new tabs.
  for (const button of ["left", "middle"]) {
    const { x, y } = await evaluate<{ x: number; y: number }>(`(() => {
      const el = ${link}; el.focus(); el.scrollIntoView({ block:'nearest' });
      const r = el.getBoundingClientRect();
      return { x:r.left+r.width/2, y:r.top+r.height/2 };
    })()`);
    const modifiers = button === "middle" ? 0 : process.platform === "darwin" ? 4 : 2;
    for (const type of ["mousePressed", "mouseReleased"]) {
      await command("Input.dispatchMouseEvent", { type, button, modifiers, x, y, clickCount: 1 }, sessionId);
    }
    const end = Date.now() + 5_000;
    for (;;) {
      const next = (await targets()).find(row => row.type === "page" && row.url.startsWith(page.origin)
        && row.targetId !== original[0]!.targetId && !opened.includes(row.targetId));
      if (next) { opened.push(next.targetId); break; }
      assert.ok(Date.now() < end, `${button} click should open another tab`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  assert.equal(opened.length, 2);
  for (const targetId of opened) {
    const tab = await command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const result = await command<{ result: { value: unknown } }>("Runtime.evaluate", {
      expression: `new Promise(resolve => {
        const end = Date.now() + 15000;
        function check() {
          if ((${about} === '${second}' && document.querySelector('[data-assistant-thread] [data-round]')) || Date.now() >= end)
            return resolve([${about}, location.hash, document.querySelector('[data-assistant-panel]')?.hidden, document.querySelector('[data-assistant-thread] .assistant-msg--user')?.textContent]);
          setTimeout(check, 100);
        }
        check();
      })`, awaitPromise: true, returnByValue: true,
    }, tab.sessionId, 20_000);
    assert.deepEqual(result.result.value, [second, "", false, "查看另一个项目的进展"]);
  }
  assert.deepEqual(await evaluate(`[${about}, ${field}.value, ${nav}.hidden]`), [first, "这里的草稿不动", false]);
  assert.equal(page.model!.requests.length, 2);
});

test("D-41: a failed list can be refreshed, focus survives a repeated read, only wide windows restore it", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { waitFor, evaluate, click } = page;
  const first = await seedWork(page, "对照原件"), second = await seedWork(page, "核对回执");
  await openWork(page, first);
  const failed = await sendBarrier(page, [{ urlPattern:"*/api/assistant/works", requestStage:"Request" }]);
  try {
    await list(page);
    await failed.drop(await failed.next());
    await waitFor(`${nav}.querySelector('[role=alert]')?.checkVisibility()`);
  } finally { await failed.close(); }
  const item = `${nav}.querySelector('[data-work-id="${second}"]')`;
  await evaluate(`window.oldItem = ${item}; ${nav}.querySelector('[role=alert] button').click(); oldItem.focus()`);
  await waitFor(`!${nav}.querySelector('[role=alert]')`);
  assert.equal(await evaluate(`${item} === oldItem && document.activeElement === oldItem`), true);
  await click("[data-assistant-panel-close]");
  await waitFor(`${nav}.hidden`);
  await openWork(page, first);
  await waitFor(`!${nav}.hidden && ${item}?.checkVisibility()`);
  // On a small laptop the conversation can occupy the full input but has no room beside it for another sheet.
  await page.setViewport(1024, 900);
  await waitFor(`${nav}.hidden`);
  await page.setViewport(600, 900);
  await waitFor(`${nav}.hidden`);
  await page.setViewport(1440, 900);
  await waitFor(`!${nav}.hidden && ${item}?.checkVisibility()`);
  await click(`[data-assistant-works] [data-work-id="${second}"]`);
  await waitFor(`${about} === '${second}' && document.activeElement === ${field} && ${nav}.hidden`);
  await page.setViewport(600, 900); await page.setViewport(1440, 900);
  assert.equal(await evaluate(`${nav}.hidden`), true);
});

test("a page bringing a material to A cannot leave it on B when A's stream opens late", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { evaluate, waitFor } = page;
  const a = await seedWork(page, "收材料的工作"), b = await seedWork(page, "另一件工作");
  await openWork(page, b);
  await putInput(page, "B 的草稿", "B 的原文");
  const files = `Array.from(document.querySelectorAll("[data-strip-key^='file:']"), item => item.innerText)`;
  await waitFor(`${files}.length === 1`);
  const expected = await evaluate(files);
  const barrier = await sendBarrier(page, [{ urlPattern: `*/api/assistant/works/${a}/stream`, requestStage: "Request" }]);
  try {
    await evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', {detail: {
      work_id: '${a}', materials: [{ title:'只属于 A 的材料', text:'不应自动加到 B' }]
    }}))`);
    await barrier.next();
    await openWork(page, b);
    await waitFor(`${about} === '${b}' && ${field}.value === "B 的草稿" && document.querySelector('[data-assistant-thread] .assistant-msg--user')?.textContent === '另一件工作'`);
    assert.deepEqual(await evaluate(files), expected);
    assert.equal(page.model!.requests.length, 2);
  } finally { await barrier.close(); }
  await openWork(page, a);
  await waitFor(`${files}.length === 1`);
  assert.ok(await evaluate(`${files}[0].includes('只属于 A 的材料')`));
});

import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser } from "./fixtures/board-browser.js";
import { captureIndex } from "./fixtures/reading-index.js";

test("PTOC-04 the board navigates a document, a narrow chapter and a conversation without scrolling the board", { timeout: 90_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { navigate, waitFor, click, evaluate, origin, command, sessionId } = b;
  await b.setViewport(1400, 900);
  await navigate(() => command("Page.navigate", { url: origin + "/__ui/catalog?chapter=platform&lang=zh#reading-index" }, sessionId));
  const sample = "#reading-index [data-current-example]";
  const button = sample + " .mw-reading-index__toggle";
  const next = "#reading-index button[data-move='1']";
  const current = `document.querySelector('${sample} .mw-reading-index__list [aria-current]')`;
  await waitFor(`${current}?.textContent === '明早的发货安排'`);
  const open = `document.querySelector('${button}').ariaExpanded === 'true'`;
  const top = `document.querySelector('${sample}').getBoundingClientRect().top`;
  const before = await evaluate(top);
  await click(button);
  await waitFor(open);
  await captureIndex(b, "board-headings");
  await click(sample + " .mw-reading-index__list button:nth-child(3)");
  await waitFor(`${current}?.textContent === '交班记录' && !(${open})`);
  const area = `document.querySelector('${sample} [data-index-headings]')`;
  assert.ok(await evaluate(`${area}.scrollTop > 0`));
  assert.equal(await evaluate("document.activeElement.textContent"), "交班记录");
  assert.equal(await evaluate(top), before);
  await click(next);
  await waitFor(`document.querySelector('${sample} .mw-reading-index__chapter')?.checkVisibility()`);
  await click(button);
  await click(sample + " .mw-reading-index__list button:last-child");
  await waitFor(`document.querySelector('${button}').innerText.includes('收工前') && ${area}.scrollTop > 0`);
  await click(next);
  const index = sample + " nav", round = sample + " [data-index-turns] section";
  await waitFor(`document.querySelectorAll('${index} button').length === 4 && document.querySelector('${index} button:last-child').checkVisibility()`);
  await evaluate(`document.querySelector('${index} button:last-child').focus()`);
  await waitFor(`document.querySelector('${index}').innerText.includes("现在还差几份")`);
  assert.ok(await evaluate(`document.querySelector('${index}').innerText.includes('还差 6 份')`));
  await captureIndex(b, "board-turns");
  await evaluate(`document.querySelector('${sample} [data-index-turns]').scrollTop = 48`);
  await waitFor(`!document.querySelector('${index}').innerText.includes("现在还差几份")`);
  await click(index + " button:last-child");
  await waitFor(`document.activeElement === document.querySelector('${round}:last-child') &&
    document.querySelector('${sample} [data-index-turns]').scrollTop > 0 &&
    !document.querySelector('${index}').innerText.includes("现在还差几份")`);
});

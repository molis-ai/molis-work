import assert from "node:assert/strict";
import test from "node:test";
import { openWork, putInput, seedWork, sendBrowser, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { plainShell } from "./fixtures/plain-shell.js";

// Batch 117-10 (decision 111): the terminal a person calls up beside a conversation, on the real shell, in the real page.

const screen = "(document.querySelector('.assistant-terminal-view .xterm-rows')?.innerText ?? '')";
const KEY = "[data-assistant-terminal]", COLUMN = ".assistant-side";
const visible = (selector: string) => `Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`;

async function type(browser: SendBrowser, text: string) {
  await browser.command("Input.insertText", { text }, browser.sessionId);
  for (const kind of ["rawKeyDown", "char", "keyUp"]) await browser.command("Input.dispatchKeyEvent", { type: kind, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(kind === "char" ? { text: "\r" } : {}) }, browser.sessionId);
}

test("117-10 · call it up, run something, say so, and the reply names what it read", { timeout: 120_000 }, async t => {
  await plainShell(t);
  const browser = await sendBrowser(t, true, ["pages"], { replyText: "先登录一次：\n\n```bash\nnpm login\n```\n" }); if (!browser) return;
  const id = await seedWork(browser, "帮我加场次选择");
  assert.equal(await browser.evaluate("document.querySelector('script[src$=\"/desktop/pty-client.js\"]') === null"), true, "a workbench nobody opened a terminal in does not load one");
  await openWork(browser, id);
  await browser.waitFor(visible(KEY));
  await browser.click(KEY);
  await browser.waitFor(`${visible(`${COLUMN} .assistant-terminal .xterm`)} && ${screen}.trim() !== ''`);
  assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.assistant-board-tabs [role=tab]')].map(tab => [tab.innerText, tab.getAttribute('aria-selected')])"), [["信息", "false"], ["终端", "true"]]);
  await browser.waitFor("document.activeElement?.closest('.assistant-terminal') !== null");
  await type(browser, "echo page-line");
  await browser.waitFor(`${screen}.split('page-line').length > 2`);
  await browser.waitFor("[...document.querySelectorAll('[data-terminal-hint]')].map(hint => hint.innerText).join('|') === '已完成，请继续|请帮我分析这个报错'");

  // Words the person has begun are theirs: nothing is offered over them, and they stay.
  await putInput(browser, "我自己写了一半"); await browser.waitFor("document.querySelector('[data-terminal-hint]') === null");
  await putInput(browser, ""); await browser.waitFor("document.querySelectorAll('[data-terminal-hint]').length === 2");

  await browser.click(KEY);
  await browser.waitFor(`!${visible(".assistant-terminal")}`);
  assert.equal(await browser.evaluate(`document.querySelector('${KEY}').getAttribute('aria-pressed')`), "false", "put away, still running");
  await browser.click("[data-terminal-hint]");
  await browser.waitFor("/已附上最近 \\d+ 行终端输出/u.test(document.querySelector('.assistant-terminal-read')?.innerText ?? '')");
  await browser.click(".assistant-terminal-read");
  await browser.waitFor("document.querySelector('.assistant-terminal-lines')?.innerText.includes('page-line')");
  await browser.waitFor("document.querySelector('[data-terminal-hint]') === null");

  // A command only the person can run goes to the prompt and waits there for their Enter.
  await browser.click("[data-round]:last-of-type [data-terminal-paste]");
  await browser.waitFor(`${visible(".assistant-terminal .xterm")} && ${screen}.trimEnd().endsWith('npm login')`);
  assert.equal(await browser.evaluate(`${screen}.includes('not found')`), false, "nothing ran");
});

test("117-10 · with no room beside it takes the conversation's place, and the conversation comes back when the person speaks", { timeout: 120_000 }, async t => {
  await plainShell(t);
  const browser = await sendBrowser(t); if (!browser) return;
  const id = await seedWork(browser, "你好");
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 820, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await openWork(browser, id);
  await browser.waitFor(visible(KEY)); await browser.click(KEY);
  await browser.waitFor(`${visible(".assistant-main > .assistant-terminal .xterm")} && !${visible("[data-assistant-thread]")} && ${screen}.trim() !== ''`);
  assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.assistant-records [role=tab]')].map(tab => tab.innerText)"), ["对话", "终端"]);
  await browser.waitFor("document.activeElement?.closest('.assistant-terminal') !== null");
  await type(browser, "echo narrow-line"); await browser.waitFor(`${screen}.split('narrow-line').length > 2`);
  await putInput(browser, "好了"); await browser.click("[data-assistant-composer] [data-composer-send]");
  await browser.waitFor(`${visible("[data-assistant-thread]")} && !${visible(".assistant-terminal")} && document.querySelectorAll('.assistant-terminal-read').length === 1`);
});

test("117-10 · a split is the same terminal, and ending asks while something runs", { timeout: 120_000 }, async t => {
  await plainShell(t);
  const browser = await sendBrowser(t); if (!browser) return;
  const id = await seedWork(browser, "你好");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}` }, browser.sessionId));
  await browser.waitFor(visible("[data-tab-panes]"));
  await openWork(browser, id);
  await browser.waitFor(visible(KEY)); await browser.click(KEY);
  await browser.waitFor(`${screen}.trim() !== '' && document.activeElement?.closest('.assistant-terminal') !== null`);
  await type(browser, "echo split-line"); await browser.waitFor(`${screen}.split('split-line').length > 2`);
  await browser.click(".assistant-board-tabs [data-terminal-split]");
  await browser.waitFor(`${visible(".assistant-terminal-split .xterm")} && ${screen}.includes('split-line')`);
  assert.equal(await browser.evaluate("document.querySelectorAll('.assistant-terminal-view').length"), 1);
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-panel]').hidden"), true, "the conversation does not lie over it");
  await browser.evaluate(`document.dispatchEvent(new CustomEvent('molis-work:system-view-close', { detail: { owner: 'assistant-terminal', id: '${id}' } }))`);
  await openWork(browser, id);
  await browser.waitFor(`${visible(".assistant-side .assistant-terminal .xterm")} && ${screen}.includes('split-line')`);
  await browser.click(".assistant-terminal-view");
  await browser.waitFor("document.activeElement?.closest('.assistant-terminal') !== null");
  // `cat` prints the note, then waits for more: the typed line alone does not say that the program has started.
  await type(browser, "echo still-r''unning > note; cat note -");
  await browser.waitFor(`${screen}.includes('still-running')`);
  await browser.click("[data-terminal-end]");
  await browser.waitFor(visible(".assistant-terminal-ask"));
  await browser.click(".assistant-terminal-ask button");
  await browser.waitFor(`!${visible(".assistant-terminal")} && document.querySelector('.assistant-terminal-view') === null`);
});

test("a split whose conversation cannot be read when the layout comes back stays, and a retry brings its terminal", { timeout: 120_000 }, async t => {
  await plainShell(t);
  const browser = await sendBrowser(t); if (!browser) return;
  const id = await seedWork(browser, "你好"), other = await seedWork(browser, "另一件事");
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const send = window.fetch;
    window.fetch = (url, init) => sessionStorage.getItem('workLost') && /\\/works\\/${id}(?:\\?|$)/.test(String(url?.url ?? url)) ? Promise.reject(new TypeError('Lost')) : send(url, init);
  })()` }, browser.sessionId);
  const open = () => browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}` }, browser.sessionId));
  await open();
  await browser.waitFor(visible("[data-tab-panes]"));
  await openWork(browser, id);
  await browser.waitFor(visible(KEY)); await browser.click(KEY);
  await browser.waitFor(`${screen}.trim() !== '' && document.activeElement?.closest('.assistant-terminal') !== null`);
  await type(browser, "echo split-line"); await browser.waitFor(`${screen}.split('split-line').length > 2`);
  await browser.click(".assistant-board-tabs [data-terminal-split]");
  await browser.waitFor(`${visible(".assistant-terminal-split .xterm")} && ${screen}.includes('split-line')`);
  // Another conversation is in front when the page comes back, so only the split itself reads this one.
  await openWork(browser, other);
  await browser.evaluate("sessionStorage.setItem('workLost', '1')");
  await open();
  const retry = ".assistant-terminal-split [data-molis-failure-step=retry]";
  await browser.waitFor(visible(retry));
  await browser.evaluate("sessionStorage.removeItem('workLost')");
  await browser.click(retry);
  await browser.waitFor(`${visible(".assistant-terminal-split .xterm")} && ${screen}.includes('split-line')`);
});

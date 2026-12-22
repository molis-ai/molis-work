import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { pageText } from "./fixtures/page-text.js";

const words = pageText("zh", "pages");

test("a passage dragged out of one plugin's page goes into the message box unsent, or into the document beside it once confirmed", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedDemoGoals, undefined, undefined, undefined, { projectPlugins: ["goals", "pages"] });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate } = browser;
  const goals = builtinPluginUuid("goals"), pages = builtinPluginUuid("pages"), home = `/projects/${projectId}/`;
  const store = openPagesStore(homeDirectory, projectId!);
  let id: string;
  try {
    id = store.create({ title: "入场指引", body: { type: "doc", content: [{ type: "paragraph", attrs: { id: "a" }, content: [{ type: "text", text: "东门开放。" }] },
      { type: "paragraph", attrs: { id: "b" }, content: [{ type: "text", text: "雨天改走西门。" }] }] } }).id;
  } finally { store.close(); }
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`${home}?openPlugin=${goals}`)}` }, sessionId));
  const left = await pluginFrameBrowser(t, browser, goals), right = await pluginFrameBrowser(t, browser, pages);
  await left.waitFor("document.querySelector('.tree-node')");
  const goal = await left.evaluate<string>("document.querySelector('[data-goal-id]').dataset.goalId");
  // The two pages side by side, as a person leaves them: the workbench reads its layout when it opens.
  await evaluate(`(() => {
    const key = Object.keys(localStorage).find(name => name.includes('molis-work-tab-workspace')), state = JSON.parse(localStorage[key]);
    const pane = (name, plugin, itemId) => ({ id: name, tabs: [{ id: name + '-tab', plugin, kind: 'item', itemId, title: name }], activeTabId: name + '-tab', groups: [], viewPlugin: plugin });
    state.panes = [pane('left', '${goals}', ${JSON.stringify(goal)}), pane('right', '${pages}', '${id}')];
    state.layout = { direction: 'row', sizes: [.5, .5], tree: { direction: 'row', ratio: .5, children: [{ paneId: 'left' }, { paneId: 'right' }] } };
    state.focusedPaneId = 'left';
    const saved = JSON.stringify(state);
    addEventListener('pagehide', () => { sessionStorage.clear(); localStorage[key] = saved; });
  })()`);
  await navigate(() => command("Page.navigate", { url: origin + home }, sessionId));
  await right.waitFor("document.querySelectorAll('.ProseMirror p').length === 2");
  await left.waitFor("document.querySelector('[data-assistant-context] h1')?.getClientRects().length");

  const title = await left.evaluate<string>("document.querySelector('[data-assistant-context] h1').textContent.trim()");
  const frameAt = (plugin: string) => evaluate<{ left: number; top: number }>(`(() => { const { left, top } = document.querySelector('iframe[data-plugin-frame="${plugin}"]').getBoundingClientRect(); return { left, top }; })()`);
  const mouse = (type: string, x: number, y: number) => command("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 }, sessionId);
  /** Selects the goal's title, waits until the page has said so, and presses on it. */
  const take = async () => {
    const at = await left.evaluate<{ x: number; y: number }>(`(() => {
      const heading = document.querySelector('[data-assistant-context] h1'), range = document.createRange(), selection = getSelection();
      range.selectNodeContents(heading); selection.removeAllRanges(); selection.addRange(range);
      const box = range.getBoundingClientRect();
      return { x: box.left + 20, y: box.top + box.height / 2 };
    })()`);
    await waitFor("document.querySelector('.mw-ctx:not([hidden]) button[data-key]')");
    const frame = await frameAt(goals), from = { x: frame.left + at.x, y: frame.top + at.y };
    await mouse("mousePressed", from.x, from.y);
    return from;
  };
  const carry = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    for (let step = 1; step <= 10; step++) await mouse("mouseMoved", from.x + (to.x - from.x) * step / 10, from.y + (to.y - from.y) * step / 10);
  };
  const chip = (words: string) => waitFor(`document.querySelector('.mw-carry')?.textContent.includes(${JSON.stringify(words)})`);
  const clean = "!document.querySelector('.mw-carry, [data-dropping]') && !document.documentElement.classList.contains('is-carrying')";
  const taken = "[...document.querySelectorAll('[data-strip-key^=\"file:\"]')].length";
  const box = await evaluate<{ x: number; y: number }>("(() => { const r = document.querySelector('[data-assistant-composer] .mw-composer__box').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  assert.equal(await evaluate("[...document.scripts].some(script => script.src.includes('molis-work-carry'))"), false, "nothing is fetched before the first drag");

  // Escape: whatever was lit goes out, and letting go afterwards puts nothing anywhere.
  await carry(await take(), box);
  await chip("放进输入框，先不发出");
  await left.frameCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitFor(clean);
  await mouse("mouseReleased", box.x, box.y);
  assert.equal(await evaluate(taken), 0);

  // The message box: at once, unsent, and back out again.
  await carry(await take(), box);
  await chip("放进输入框，先不发出");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.equal(await left.evaluate("getSelection().toString().trim()"), title, "what was selected is still selected");
  await waitFor("document.querySelector('.placement-toast button')");
  await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  await waitFor(`${taken} === 0`);

  // The document: shown where it was let go, written only when confirmed.
  const place = await right.evaluate<{ x: number; y: number }>("(() => { const r = document.querySelectorAll('.ProseMirror p')[1].getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 }; })()");
  const frame = await frameAt(pages), to = { x: frame.left + place.x, y: frame.top + place.y };
  await carry(await take(), to);
  await chip("放在这里");
  await right.waitFor("document.querySelector('.pages-landing-aim')");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor("document.querySelectorAll('.mw-carry-ways button').length === 2");
  assert.equal(await right.evaluate("document.querySelectorAll('.pages-landing-aim').length"), 0);
  await evaluate("document.querySelector('.mw-carry-ways button').click()");
  const confirm = `[...document.querySelectorAll('.pages-pop button')].find(button => !button.hidden && button.textContent === ${JSON.stringify(words("pages.landing.put-in"))})`;
  await right.waitFor(confirm);
  assert.equal(await right.evaluate("document.querySelectorAll('.ProseMirror p')[1].textContent"), "雨天改走西门。", "nothing is written before it is confirmed");
  await right.evaluate(`${confirm}.click()`);
  await right.waitFor(`document.querySelectorAll('.ProseMirror p')[1].textContent === ${JSON.stringify(title + "雨天改走西门。")}`);
});

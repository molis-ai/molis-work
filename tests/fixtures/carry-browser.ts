import type { TestContext } from "node:test";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { seedDemoGoals } from "./demo-seed.js";
import { openGoalBrowser, sharedGoalChrome } from "./goal-browser.js";
import { holdWords } from "./hold-words.js";
import { pluginFrameBrowser } from "./plugin-frame-browser.js";
import { openPagesStore } from "./plugin-home-stores.js";

// A pressed pointer reports to the page it was pressed in, over other pages too. DevTools gives each move to whichever process is under
// it and leaves that out, so here a plugin's page shares the workbench's process; a mouse in a person's hand needs nothing of the kind.
export const carryChrome = sharedGoalChrome({ chromeArgs: ["--disable-features=IsolateSandboxedIframes"] });

/** A goal on the left, a document on the right, with the pointer's moves in the workbench's viewport. */
export async function sideBySide(t: TestContext, more: readonly string[] = []) {
  const browser = await openGoalBrowser(t, "user", seedDemoGoals, undefined, undefined, undefined, { chrome: carryChrome, projectPlugins: ["goals", "pages", ...more] });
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
    const pane = (name, plugin, itemId, title) => ({ id: name, tabs: [{ id: name + '-tab', plugin, kind: 'item', itemId, title }], activeTabId: name + '-tab', groups: [], viewPlugin: plugin });
    state.panes = [pane('left', '${goals}', ${JSON.stringify(goal)}, '目标'), pane('right', '${pages}', '${id}', '入场指引')];
    state.layout = { direction: 'row', sizes: [.5, .5], tree: { direction: 'row', ratio: .5, children: [{ paneId: 'left' }, { paneId: 'right' }] } };
    state.focusedPaneId = 'left';
    const saved = JSON.stringify(state);
    addEventListener('pagehide', () => { sessionStorage.clear(); localStorage[key] = saved; });
  })()`);
  await navigate(() => command("Page.navigate", { url: origin + home }, sessionId));
  await right.waitFor("document.querySelectorAll('.ProseMirror p').length === 2");
  await left.waitFor("document.querySelector('[data-assistant-context] [id^=goal-title-]')?.getClientRects().length");

  const frameAt = (plugin: string) => evaluate<{ left: number; top: number }>(`(() => { const { left, top } = document.querySelector('iframe[data-plugin-frame="${plugin}"]').getBoundingClientRect(); return { left, top }; })()`);
  const mouse = (type: string, x: number, y: number) => command("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 }, sessionId);
  /** Presses on selected words, long enough to pull them away. */
  const pressWords = async (at: { x: number; y: number }) => {
    await mouse("mousePressed", at.x, at.y);
    await holdWords();
  };
  const carry = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    for (let step = 1; step <= 10; step++) await mouse("mouseMoved", from.x + (to.x - from.x) * step / 10, from.y + (to.y - from.y) * step / 10);
  };
  const chip = async (words: string) => {
    try { await waitFor(`document.querySelector('.mw-carry')?.textContent.includes(${JSON.stringify(words)})`); }
    catch (cause) { throw new Error("The drag says: " + await evaluate("document.querySelector('.mw-carry')?.outerHTML ?? 'nothing, there is no drag'"), { cause }); }
  };
  const undo = async () => {
    // A previous refusal still has its close button while the composer settles and its receipt is on the way.
    const action = '.placement-toast[data-clear-of="[data-assistant-island]"] .mw-toast__action:not(.placement-toast-close)';
    await waitFor(`document.querySelector('${action}')?.textContent === '撤销'`);
    await browser.click(action);
    await waitFor(`${taken} === 0`);
  };
  // Where 「说给助理」 stands while something is dragged: the first of the places the message box makes way for.
  const box = await evaluate<{ x: number; y: number }>("(() => { const r = document.querySelector('[data-assistant-composer] .mw-composer__box').getBoundingClientRect(); return { x: r.left + r.width / 12, y: r.top + r.height / 2 }; })()");
  const place = async (id: string) => {
    const cell = `document.querySelector('.mw-carry-row:not([hidden]) [data-carry-place${id && `="${id}"`}]')`;
    await waitFor(cell);
    return evaluate<{ x: number; y: number }>(`(() => { const r = ${cell}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  };
  /** Selects the first words of the goal's title, waits until the page has said so, and presses on them. */
  const press = async () => {
    const at = await left.evaluate<{ x: number; y: number }>("(() => { const box = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: box.left + 20, y: box.top + box.height / 2 }; })()");
    const frame = await frameAt(goals), from = { x: frame.left + at.x, y: frame.top + at.y };
    await pressWords(from);
    return from;
  };
  const take = async (words: string) => {
    await left.evaluate(`(() => {
      const heading = document.querySelector('[data-assistant-context] [id^=goal-title-]'), text = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT).nextNode();
      const from = text.data.search(/\\S/), selection = getSelection();
      selection.removeAllRanges(); selection.setBaseAndExtent(text, from, text, from + ${words.length});
    })()`);
    await waitFor(handy);
    return press();
  };
  const title = await left.evaluate<string>("document.querySelector('[data-assistant-context] [id^=goal-title-]').textContent.trim()");
  return { ...browser, left, right, goals, pages, id, title, frameAt, mouse, pressWords, carry, chip, undo, box, place, press, take };
}

export const clean = "!document.querySelector('.mw-carry, [data-dropping], html.is-carrying')";
export const taken = "[...document.querySelectorAll('[data-strip-key^=\"file:\"]')].length";
export const handy = "document.querySelector('.mw-ctx:not([hidden]) button[data-key]')";

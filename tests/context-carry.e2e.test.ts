import assert from "node:assert/strict";
import test from "node:test";
import { clean, handy, sideBySide, taken } from "./fixtures/carry-browser.js";
import { pageText } from "./fixtures/page-text.js";

const words = pageText("zh", "pages");

test("a passage dragged out of one plugin's page goes into the message box unsent, or into the document beside it once confirmed", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { left, right, goals, pages, title, evaluate, waitFor, frameAt, mouse, carry, chip, undo, box, press, take } = b;
  assert.equal(await evaluate("[...document.scripts].some(script => script.src.includes('molis-work-carry'))"), false, "nothing is fetched before the first drag");

  // S-30: what a page's own scripts make up is no drag, however it is put together. Only the pointer of the person is.
  await left.evaluate(`(() => {
    const text = document.createTreeWalker(document.querySelector('[data-assistant-context] h1'), NodeFilter.SHOW_TEXT).nextNode(), from = text.data.search(/\\S/);
    getSelection().setBaseAndExtent(text, from, text, from + 2);
  })()`);
  await waitFor(handy);
  const [away, made] = [await frameAt(goals), await left.evaluate<{ x: number; y: number }>("(() => { const box = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: box.left + 20, y: box.top + box.height / 2 }; })()")];
  await left.evaluate(`(() => {
    const on = document.querySelector('[data-assistant-context] h1'), kind = { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, pointerType: 'mouse' };
    const point = (type, target, x, y, buttons) => target.dispatchEvent(new PointerEvent(type, { ...kind, button: 0, buttons, clientX: x, clientY: y }));
    point('pointerdown', on, ${made.x}, ${made.y}, 1);
    on.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: ${made.x}, clientY: ${made.y} }));
    for (const type of ['pointermove', 'pointerup']) point(type, window, ${box.x} - ${away.left}, ${box.y} - ${away.top}, type === 'pointerup' ? 0 : 1);
  })()`);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await evaluate(`${taken} === 0 && ${clean} && ![...document.scripts].some(script => script.src.includes('molis-work-carry'))`), true);
  // The next words are another selection: their bar is waited for only once this one's is gone.
  await left.evaluate("getSelection().removeAllRanges()");
  await waitFor(`!${handy}`);

  // Escape: whatever was lit goes out, and letting go afterwards puts nothing anywhere. The words are in hand as before, with their bar.
  await carry(await take(title), box);
  await chip("放进输入框，先不发出");
  await left.frameCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitFor(clean);
  await mouse("mouseReleased", box.x, box.y);
  assert.equal(await evaluate(taken), 0);
  await waitFor(handy);

  // The message box: at once, unsent, and back out again.
  await carry(await press(), box);
  await chip("放进输入框，先不发出");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.equal(await left.evaluate("getSelection().toString().trim()"), title, "what was selected is still selected");
  await undo();

  // The document: shown where it was let go, written only when confirmed.
  const place = await right.evaluate<{ x: number; y: number }>("(() => { const r = document.querySelectorAll('.ProseMirror p')[1].getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 }; })()");
  const frame = await frameAt(pages), to = { x: frame.left + place.x, y: frame.top + place.y };
  const part = title.slice(0, -1);
  await carry(await take(part), to);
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
  await right.waitFor(`document.querySelectorAll('.ProseMirror p')[1].textContent === ${JSON.stringify(part + "雨天改走西门。")}`);

  // Let go while still moving, past the point that was last answered: it goes where it was let go.
  const [passed, last] = await right.evaluate<{ x: number; y: number }[]>("[1, 4].map(at => { const text = document.createTreeWalker(document.querySelectorAll('.ProseMirror p')[0], NodeFilter.SHOW_TEXT).nextNode(), range = document.createRange(); range.setStart(text, at); range.setEnd(text, at + 1); const box = range.getBoundingClientRect(); return { x: box.left + 1, y: box.top + box.height / 2 }; })");
  const less = part.slice(0, -1);
  await carry(await take(less), { x: frame.left + passed!.x, y: frame.top + passed!.y });
  await chip("放在这里");
  await mouse("mouseReleased", frame.left + last!.x, frame.top + last!.y);
  await waitFor("document.querySelectorAll('.mw-carry-ways button').length === 2");
  await evaluate("document.querySelector('.mw-carry-ways button').click()");
  await right.waitFor(confirm);
  await right.evaluate(`${confirm}.click()`);
  await right.waitFor(`document.querySelectorAll('.ProseMirror p')[0].textContent === ${JSON.stringify("东门开放" + less + "。")}`);

  // Its page is put away while something is dragged from it: nothing of the drag stays over the workbench.
  await carry(await take(title), box);
  await chip("放进输入框，先不发出");
  await evaluate("document.querySelector('iframe[data-plugin-frame=\"" + goals + "\"]').closest('[data-work-surface]').hidden = true");
  await waitFor(clean);
  await mouse("mouseReleased", box.x, box.y);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await evaluate(`${taken} === 0 && ${clean}`), true);
});

test("words of the document being edited go into the message box as a copy, and inside the document they are moved by its editor", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { right, pages, waitFor, frameAt, mouse, carry, chip, undo, box } = b;
  const text = () => right.evaluate<string[]>("[...document.querySelectorAll('.ProseMirror p')].map(p => p.textContent)");
  /** Selects the first two characters of a paragraph, waits until the page has said so, and presses on them. */
  const take = async (paragraph: number) => {
    const at = await right.evaluate<{ x: number; y: number }>(`(() => {
      const editor = document.querySelector('.ProseMirror'), selection = getSelection();
      const words = document.createTreeWalker(editor.querySelectorAll('p')[${paragraph}], NodeFilter.SHOW_TEXT).nextNode();
      editor.focus();
      selection.setBaseAndExtent(words, 0, words, 2);
      const box = selection.getRangeAt(0).getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`, undefined, "person");
    await waitFor(handy);
    const frame = await frameAt(pages), from = { x: frame.left + at.x, y: frame.top + at.y };
    await mouse("mousePressed", from.x, from.y);
    return from;
  };

  await carry(await take(1), box);
  await chip("放进输入框，先不发出");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.deepEqual(await text(), ["东门开放。", "雨天改走西门。"], "the document keeps its words");
  await undo();

  // The editor shows where they would land and moves them itself: no preview, no second copy.
  const end = await right.evaluate<{ x: number; y: number }>("(() => { const range = document.createRange(); range.selectNodeContents(document.querySelectorAll('.ProseMirror p')[1]); const box = range.getBoundingClientRect(); return { x: box.right - 1, y: box.top + box.height / 2 }; })()");
  const frame = await frameAt(pages), to = { x: frame.left + end.x, y: frame.top + end.y };
  await carry(await take(0), to);
  await right.waitFor("document.querySelector('.pages-native-drop') && !document.querySelector('.pages-landing-aim')");
  await mouse("mouseReleased", to.x, to.y);
  await right.waitFor("document.querySelectorAll('.ProseMirror p')[1].textContent === '雨天改走西门。东门' && !document.querySelector('.pages-native-drop')");
  assert.deepEqual(await text(), ["开放。", "雨天改走西门。东门"]);
  await waitFor(`${clean} && !document.querySelector('.mw-carry-ways, .placement-toast')`);
});

test("a whole document goes into the message box by its tab, or by its tab's menu", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { id, evaluate, waitFor, mouse, carry, chip, undo, box } = b;

  // Over a pane a tab still splits it; past the panes it is the document itself.
  const tab = `.tab-item[data-item-id="${id}"]`;
  const at = await evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('${tab} .tab-item-trigger').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
  const pane = await evaluate<{ x: number; y: number }>("(() => { const r = document.querySelector('[data-tab-pane=\"left\"] [data-tab-pane-body]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  await mouse("mousePressed", at.x, at.y);
  await carry(at, pane);
  await waitFor(`document.querySelector('.tab-drop-preview:not([hidden])') && ${clean}`);
  await carry(pane, box);
  await chip("放进输入框，先不发出");
  await mouse("mouseReleased", box.x, box.y);
  const named = "[...document.querySelectorAll('[data-strip-key^=\"file:\"]')].some(chip => chip.textContent.includes('入场指引'))";
  await waitFor(`${taken} === 1 && ${named} && ${clean}`);
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-tab-pane="right"] ${tab}, [data-chrome-pane="right"] ${tab}'))`), true, "the tab stays where it was");
  await undo();

  await evaluate(`document.querySelector('${tab}').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${at.x}, clientY: ${at.y} }))`);
  await waitFor("document.querySelector('[data-tab-menu-action=\"put\"]')?.getClientRects().length");
  await evaluate("document.querySelector('[data-tab-menu-action=\"put\"]').click()");
  // The same places as a list: 「说给助理」 comes first and has the focus.
  await waitFor("document.activeElement?.closest('.mw-carry-ways') && document.activeElement.textContent === '说给助理'");
  await evaluate("document.activeElement.click()");
  await waitFor(`${taken} === 1 && ${named}`);
});

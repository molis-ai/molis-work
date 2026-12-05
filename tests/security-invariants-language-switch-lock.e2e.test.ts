// S-language-switch-lock (总规范 §5.9 口径（十四）): while a language switch saves every view's drafts and checks for typed text,
// the page takes no click, focus or typing; an owner that clears a locked node's inert meanwhile does not unlock it; only the decision
// gives the page back, with what the owner set last.
import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageConfirmAnswerer } from "./fixtures/page-dialog-answers.js";

/** Clicks the language choice the way the menu does. */
const choose = (tag: string) => `(() => {
  const link = document.createElement('a'); link.dataset.uiLanguage = ${JSON.stringify(tag)}; link.href = '/locale?lang=${tag}';
  document.body.append(link); link.click(); link.remove();
})()`;

test("S-language-switch-lock while a language switch saves drafts the page refuses clicks and typing, an owner clearing inert does not unlock it, and declining gives the page back", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && globalThis.molisWorkAccountTransition && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");

  // A view of its own, the way a pane or plugin frame joins: its root is inert until its owner is ready, and its draft save is held
  // open here so the page stays in the switch's draft-saving step for as long as the test needs.
  await evaluate(`(() => {
    const owner = window.ownerNode = document.createElement('div');
    owner.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:2147483647;display:flex;gap:8px;padding:8px;background:canvas';
    const button = window.probeButton = document.createElement('button'); button.type = 'button'; button.textContent = 'probe';
    window.clicks = 0; button.onclick = () => { clicks++; };
    const field = window.probeField = document.createElement('textarea');
    owner.append(button, field); owner.inert = true; document.body.append(owner);
    window.flushes = 0; window.asked = 0; window.pageConfirmAnswer = () => { asked++; return false; };
    ${pageConfirmAnswerer}
    molisWorkAccountTransition.page(owner, () => { flushes++; return new Promise(resolve => { window.releaseFlush = resolve; }); }, () => {}, () => {});
  })()`);
  const rects = await evaluate<{ button: { x: number; y: number }; field: { x: number; y: number } }>(`(() => {
    const centre = node => { const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
    return { button: centre(probeButton), field: centre(probeField) };
  })()`);
  const click = async (point: { x: number; y: number }) => {
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point }, sessionId);
  };

  // The page as it stands when the switch begins: the lock covers each of these.
  await evaluate("window.pageParts = [...document.body.children].filter(node => node instanceof HTMLElement && !node.matches('.mw-account-popover, .mw-account-toast, [data-account-transition-notice]'))");
  await evaluate(choose("en"));
  await waitFor("molisWorkAccountTransition.preparing && flushes === 1");
  // The owner becomes ready while the page is locked and clears its root's inert: the lock holds.
  await evaluate("ownerNode.inert = false");
  assert.equal(await evaluate<boolean>("new Promise(resolve => setTimeout(() => resolve(ownerNode.inert), 0))"), true, "the owner clearing inert does not unlock the page");
  assert.equal(await evaluate<boolean>("pageParts.length > 0 && pageParts.every(node => node.inert)"), true, "every part of the page is locked");
  await click(rects.button);
  await click(rects.field);
  await command("Input.insertText", { text: "锁着时打的字" }, sessionId);
  assert.deepEqual(await evaluate("[clicks, probeField.value, document.activeElement === probeField, asked, document.documentElement.lang]"),
    [0, "", false, 0, "zh-CN"], "a locked page takes no click, focus or typing, and nothing is asked yet");

  // The view reports typed text, the person keeps the page: the lock ends with the owner's last value, and the page takes input again.
  await evaluate("releaseFlush(true)");
  await waitFor("asked === 1 && !molisWorkAccountTransition.preparing");
  assert.equal(await evaluate<boolean>("ownerNode.inert"), false, "declined, the owner's own last value comes back, not the value at lock");
  await click(rects.button);
  await click(rects.field);
  await command("Input.insertText", { text: "解锁后打的字" }, sessionId);
  assert.deepEqual(await evaluate("[clicks, probeField.value, document.activeElement === probeField, document.documentElement.lang]"),
    [1, "解锁后打的字", true, "zh-CN"], "the same clicks and typing reach the page once it is given back, in its language");
});

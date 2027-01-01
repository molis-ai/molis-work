import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { putInput, sharedSendHome, type SendBrowser } from "./assistant-send-journey.js";

/** What the three `assistant-pending*` files share: the message box, its two drafts A and B, and a second window. */
export const home = sharedSendHome();
/** For a case that needs a Home of its own: a scripted or missing model, or a server it interrupts. */
export const { chrome } = home.home;
export const field = "document.querySelector('[data-assistant-composer] textarea')";
export const fileRows = "[data-assistant-composer] .mw-upload";
export const send = "[data-assistant-composer] [data-composer-send]";
export const check = "[data-assistant-composer] [data-composer-status-action=check]";
export const restore = "[data-assistant-composer] [data-composer-status-action=restore]";
export const idle = "!document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')";
export const a = "汇总 A\n\n只算本周", b = "补充 B\n不要计入退款";

export async function write(browser: SendBrowser, name: "A" | "B") {
  await putInput(browser, name === "A" ? a : b);
  await browser.evaluate(`(() => {
    const input = ${field}, data = new DataTransfer();
    input.focus(); input.setSelectionRange(1, 4, 'backward');
    data.items.add(new File(['${name} 的原文'], '${name}.txt', {type:'text/plain'}));
    input.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, clipboardData:data}));
  })()`);
  await browser.waitFor(`[...document.querySelectorAll('${fileRows}:not(.is-reading)')].some(row=>row.textContent.includes('${name}.txt'))`);
}

export async function checkDraft(browser: SendBrowser, name: "A" | "B") {
  const text = name === "A" ? a : b;
  await browser.waitFor(`${field}.value === ${JSON.stringify(text)}`);
  assert.deepEqual(await browser.evaluate(`(() => {
    const input = ${field};
    return [input.selectionStart,input.selectionEnd,input.selectionDirection,[...document.querySelectorAll('${fileRows}')].map(row=>row.textContent.includes('${name}.txt'))];
  })()`), [1, 4, "backward", [true]], "each editor keeps only its own file and selection");
}

export async function submitTwice(browser: SendBrowser) {
  assert.deepEqual(await browser.evaluate(`(() => {
    const button=document.querySelector('${send}');
    button.click(); button.click();
    const rows=[...document.querySelectorAll('.assistant-round[data-pending]')];
    window.pendingBubble=rows[0]?.querySelector('.assistant-msg--user');
    return [rows.length, window.pendingBubble?.textContent, rows[0]?.querySelector('[role=status]')?.checkVisibility(), ${field}.value, document.querySelectorAll('${fileRows}').length];
  })()`), [1, a, true, "", 0], "before any promise settles, one visible pending message and a new draft");
}

export async function otherWindow(t: TestContext, browser: SendBrowser) {
  const { command } = browser;
  const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  t.after(() => command("Target.closeTarget", { targetId }).catch(() => undefined));
  const first = await browser.openPage(targetId);
  await first.viewport(1280, 900);
  await first.command("Page.navigate", { url: browser.origin + "/" });
  await first.wait(`${field} && document.querySelector('.chooser')?.dataset.selected === ${JSON.stringify(browser.projectId)}`);
  // The box is on the page before its script runs, and a file pasted then has nobody to take it.
  await first.wait("window.molisComposerProgram");
  return first;
}

export const flush = `(async () => {
  const writes = [];
  document.dispatchEvent(new CustomEvent("molis-work:draft-flush", { detail: { waitUntil: write => writes.push(write) } }));
  await Promise.all(writes);
})()`;

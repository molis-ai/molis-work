import assert from "node:assert/strict";
import test from "node:test";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { putInput, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";

test("CUI-18/19: inspect same-name sources, remove one bad attachment, keep keyboard focus and send just the remaining material", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, click } = browser;
  const key = async (key: "Escape" | "Enter") => {
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", {
      type, key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27,
      ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
    }, sessionId);
  };
  await browser.setViewport(600, 900);
  await putInput(browser, "只看加入的材料。");
  await evaluate(`(() => {
    window.field = document.querySelector("[data-assistant-composer] textarea");
    window.file = n => document.querySelectorAll("[data-assistant-composer] .mw-upload")[n];
    window.chip = n => document.querySelectorAll("[data-strip-key^='file:']")[n];
    window.panel = () => document.querySelector('.mw-source-preview[role="dialog"]');
    window.peek = () => panel()?.querySelector("p")?.textContent;
    document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: {
      materials: [{ title: "摘要", text: "草稿" }, { title: "摘要", text: "定稿" }]
    }}));
  })()`);
  await waitFor("chip(1)?.querySelector('[data-mw-source]')");
  await evaluate("chip(0).querySelector('[data-mw-source]').focus()");
  await key("Enter");
  await waitFor("peek() === '草稿'");
  assert.deepEqual(await evaluate(`[panel().parentElement === document.body, getComputedStyle(panel()).position, panel().hasAttribute('data-positioned')]`), [true, "fixed", true]);
  await key("Escape");
  assert.equal(await evaluate("document.activeElement === chip(0).querySelector('[data-mw-source]')"), true);
  await evaluate("chip(0).querySelector('.assistant-strip-act').focus()");
  await key("Enter");
  await waitFor("!chip(1) && document.activeElement === chip(0).querySelector('[data-mw-source]')");
  await key("Enter");
  await waitFor("peek() === '定稿'");
  await key("Escape");
  await evaluate(`(() => {
    const data = new DataTransfer();
    data.items.add(new File(["上周 100"],"日报.txt",{type:"text/plain"}));
    data.items.add(new File(["不能读"],"不能读取.xls",{type:"application/vnd.ms-excel"}));
    data.items.add(new File(["本周 120"],"日报.txt",{type:"text/plain"}));
    field.focus();
    field.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,clipboardData:data}));
  })()`);
  await waitFor("file(2) && !document.querySelector('.mw-upload.is-reading') && file(1).querySelector('small.is-failed')");
  assert.ok(await evaluate("file(1).textContent.includes('不能读取.xls') && file(1).querySelector('small').textContent.length > 0"));
  const send = "[data-assistant-composer] [data-composer-send]";
  assert.equal(await evaluate(`document.querySelector('${send}').disabled`), true);
  await evaluate("file(0).querySelector('button[data-mw-source]').focus()");
  await key("Enter");
  await waitFor("peek() === '上周 100'");
  const first = await evaluate("panel().querySelector('small').textContent");
  await key("Escape");
  await evaluate("file(1).querySelector('[data-composer-remove]').focus()");
  await key("Enter");
  await waitFor("!file(2) && document.activeElement === file(1).querySelector('button[data-mw-source]')");
  await key("Enter");
  await waitFor("peek() === '本周 120'");
  assert.notEqual(await evaluate("panel().querySelector('small').textContent"), first);
  await key("Escape");
  assert.equal(await evaluate("document.activeElement === file(1).querySelector('[data-mw-source]')"), true);
  await click(send);
  await waitFor(CURRENT_WORK);
  const id = await evaluate<string>(CURRENT_WORK);
  const result = await waitWork(browser, id, view => view.work.state === "completed");
  assert.deepEqual(result.rounds[0].materials.map(item => item.title), ["摘要", "日报.txt", "日报.txt"]);
  assert.equal(result.rounds[0].text, "只看加入的材料。");
  assert.equal(await evaluate("!!document.querySelector('.mw-source-preview')"), false);
});

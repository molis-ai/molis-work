import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// Dictation into a text field of a plugin's own page (`window.molisDictate`, S-voice-input): a real isolated frame of the Workbench, with the
// Workbench page's port to the Host spoken for by the test.

const PORT = `(() => {
  localStorage.setItem("molis:voice-introduced", "1");
  const voice = globalThis.voice = { sent: [], open: 0 }, availability = { available: true, route: { kind: "device" } };
  Object.assign(globalThis.molisVoicePort, {
    settings: async () => ({ availability, device: true, services: [], chosen: null }),
    open: tell => { voice.open++; voice.tell = tell; queueMicrotask(() => tell({ type: "ready", availability })); return { send: message => voice.sent.push(message), close: () => { voice.open--; } }; },
  });
})()`;

test("S-voice-input: a plugin's field is dictated into only on the person's press, and the frame gets words and nothing else", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const plugin = builtinPluginUuid("lingguang"), child = await pluginFrameBrowser(t, browser, plugin);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home' && globalThis.molisVoicePort");
  await browser.click("[data-bar-menu=plugins]");
  await browser.click(`[data-bar-panel=plugins] [data-work-surface-open="${plugin}"]`);
  await child.waitFor(`typeof window.molisDictate === 'function' && !document.querySelector('[data-work-surface="${plugin}"]').hidden`);
  await browser.evaluate(PORT);
  await child.evaluate(`(() => {
    const probe = document.createElement("div"); probe.style.cssText = "position:fixed;left:40px;top:160px;z-index:2147483000;background:white";
    probe.innerHTML = '<textarea id="voice-field">前后</textarea><button id="voice-press" type="button">说</button>'; document.body.append(probe);
    globalThis.typed = 0; const field = probe.querySelector("textarea"); field.addEventListener("input", () => { typed++; });
    probe.querySelector("button").addEventListener("click", () => { field.setSelectionRange(1, 1); window.molisDictate(field); });
  })()`);
  const strip = "document.querySelector('.mw-voice--strip')";
  /** A finger rests on the button for a moment: the frame's proof of this press has come back by the time it lifts. */
  const press = async () => {
    const at = { ...await child.point("#voice-press"), button: "left", clickCount: 1 };
    await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, browser.sessionId);
    await child.evaluate("new Promise(resolve => setTimeout(resolve, 80))");
    await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, browser.sessionId);
  };

  // A page's own call, with no press behind it, reaches nothing.
  await child.evaluate("window.molisDictate(document.getElementById('voice-field'))");
  await child.evaluate("new Promise(resolve => setTimeout(resolve, 200))");
  assert.deepEqual(await browser.evaluate(`[Boolean(${strip}), voice.open]`), [false, 0]);
  assert.equal(await child.evaluate("typeof globalThis.molisVoicePort"), "undefined", "the port to the Host stays with the Workbench's page");

  await press();
  await browser.waitFor("voice.sent.some(one => one.type === 'start')");
  await browser.evaluate(`voice.tell({ type: "recording", route: { kind: "device" }, seconds: 1, level: 0.5 })`);
  await browser.waitFor(`${strip}?.querySelector("[data-voice-act=finish]")`);
  assert.equal(await child.evaluate("Boolean(document.querySelector('.mw-voice'))"), false, "the recording is shown outside the frame");
  await browser.click(".mw-voice--strip [data-voice-act=finish]");
  await browser.evaluate(`voice.tell({ type: "text", text: "说的话" })`);
  await child.waitFor("document.getElementById('voice-field').value === '前说的话后'");
  assert.equal(await child.evaluate("typed"), 1, "told as if typed");
  await browser.waitFor(`!${strip}`);

  // Edited meanwhile: the words wait for the person in the strip.
  await press();
  await browser.waitFor("voice.open === 1");
  await browser.evaluate(`voice.tell({ type: "recording", route: { kind: "device" }, seconds: 1, level: 0.5 })`);
  await browser.click(".mw-voice--strip [data-voice-act=finish]");
  await child.evaluate("(() => { const field = document.getElementById('voice-field'); field.value = '改过'; field.dispatchEvent(new InputEvent('input', { bubbles: true })); field.setSelectionRange(2, 2); })()");
  await child.evaluate("new Promise(resolve => setTimeout(resolve, 50))");
  await browser.evaluate(`voice.tell({ type: "text", text: "，再说" })`);
  await browser.waitFor(`${strip}?.querySelector("[data-voice-act=insert]")`);
  assert.equal(await child.evaluate("document.getElementById('voice-field').value"), "改过");
  await browser.click(".mw-voice--strip [data-voice-act=insert]");
  await child.waitFor("document.getElementById('voice-field').value === '改过，再说'");

  const record = async () => {
    await press();
    await browser.waitFor("voice.open === 1");
    await browser.evaluate(`voice.tell({ type: "recording", route: { kind: "device" }, seconds: 1, level: 0.5 })`);
    await browser.waitFor(`${strip}?.querySelector("[data-voice-act=finish]")`);
  };

  // The page shows another record in the same field, without a word to anyone: what was said for the first one is not put into it.
  await record();
  await browser.click(".mw-voice--strip [data-voice-act=finish]");
  await child.evaluate("document.getElementById('voice-field').value = '另一条记录'");
  await browser.evaluate(`voice.tell({ type: "text", text: "说给上一条" })`);
  await browser.waitFor(`${strip}?.querySelector("[data-voice-act=insert]")`);
  assert.equal(await child.evaluate("document.getElementById('voice-field').value"), "另一条记录");
  await browser.click(".mw-voice--strip [data-voice-act=cancel]");
  await browser.waitFor(`!${strip}`);

  // A page cannot hide that there is a recording, and one whose field it takes away is over.
  await record();
  await child.evaluate("(() => { document.getElementById('voice-field').style.display = 'none'; window.dispatchEvent(new Event('scroll')); })()");
  await child.evaluate("new Promise(resolve => setTimeout(resolve, 50))");
  assert.equal(await browser.evaluate(`${strip}.querySelector("[data-voice-act=finish]").checkVisibility({ visibilityProperty: true })`), true);
  await child.evaluate("document.getElementById('voice-field').remove()");
  await browser.waitFor(`voice.open === 0 && !${strip}`);
});

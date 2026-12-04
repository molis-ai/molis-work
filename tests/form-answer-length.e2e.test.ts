import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

// B2 F2: a form answer has no length bound of its own (decision 70); only the request body bound refuses, whole and honestly.
// One 🙂 (U+1F642) is one character and two UTF-16 units. The box is filled through the browser's own text input (Input.insertText),
// which would apply any limit the box carried; setting `.value` by script, as tests/form-actions.e2e.test.ts does, goes around them.
const wide = "🙂";
const LONG = 4001;

/** A real Form page on its preview tab, the one text question's box, and what typing into it does. */
async function openPreview(t: TestContext) {
  const browser = await openGoalBrowser(t, true); if (!browser) return null;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const form = await pluginFrameBrowser(t, browser, "form");
  const store = openFormStore(homeDirectory, projectId!);
  const created = store.create({ title: "回答长度" });
  const record = store.update(created.id, { questions: [{ id: "q1", type: "text", title: "备注", required: false }] });
  store.close();
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=form` }, sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-id=form]')");
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== "form") await browser.click("[data-plugin-strip] [data-plugin-id=form]");
  await browser.waitFor("document.body.dataset.desktopSurface === 'form'");
  await form.waitFor(`document.querySelector('[data-form-id="${record.id}"]')`);
  await form.click(`[data-form-id="${record.id}"]`);
  await form.waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'");
  await form.click("[data-form-tab=preview]");
  await form.waitFor("!document.querySelector('[data-form-pane=preview]').hidden");
  const box = () => form.evaluate<{ units: number; characters: number; only: boolean }>(`(() => {const value = document.querySelector('[data-form-pane=preview] input[type=text]').value;return {units: value.length, characters: [...value].length, only: [...value].every(character => character === ${JSON.stringify(wide)})};})()`);
  return {
    form,
    /** Click into the box and type: a real click, then the browser's own text input. */
    async type(text: string) {
      await form.click("[data-form-pane=preview] input[type=text]");
      await command("Input.insertText", { text }, sessionId);
    },
    box,
    /** What the preview's note line says, if anything. */
    note: () => form.evaluate<string>("document.querySelector('[data-form-note]')?.textContent ?? ''"),
    /** The answers the store kept for this form, counted in characters. */
    stored() {
      const checked = openFormStore(homeDirectory, projectId!);
      try { return checked.listSubmissions(record.id).map(submission => [...String((submission.answers || {})["q1"] ?? "")].length); }
      finally { checked.close(); }
    },
  };
}

test("B-F2: a long answer typed in the preview is kept as typed, says nothing about a limit, and the store saves all of it", { timeout: 60_000 }, async t => {
  const open = await openPreview(t); if (!open) return;
  await open.type(wide.repeat(LONG));
  await open.form.waitFor(`document.querySelector('[data-form-pane=preview] input[type=text]').value.length === ${2 * LONG}`);
  assert.deepEqual(await open.box(), { units: 2 * LONG, characters: LONG, only: true }, "every whole character is in the box");
  assert.equal(await open.note(), "", "nothing speaks of a limit");
  await open.form.click("[data-form-submit]");
  await open.form.waitFor("document.querySelector('[data-form-pane=results]') && !document.querySelector('[data-form-pane=results]').hidden", 20_000);
  assert.deepEqual(open.stored(), [LONG], "the store saved the whole answer");
});

/** A published form with one required text question, its full-screen fill page open, and what that page says when it is touched. */
async function openFill(t: TestContext) {
  const browser = await openGoalBrowser(t, true); if (!browser) return null;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const form = await pluginFrameBrowser(t, browser, "form");
  const store = openFormStore(homeDirectory, projectId!);
  const created = store.create({ title: "回答长度-填写页" });
  const record = store.update(created.id, { questions: [{ id: "q1", type: "text", title: "备注", required: true }] });
  store.publish(record.id);
  store.close();
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=form` }, sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-id=form]')");
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== "form") await browser.click("[data-plugin-strip] [data-plugin-id=form]");
  await browser.waitFor("document.body.dataset.desktopSurface === 'form'");
  await form.waitFor(`document.querySelector('[data-form-id="${record.id}"]')`);
  await form.click(`[data-form-id="${record.id}"]`);
  await form.waitFor("document.querySelector('[data-form=workbench]').getAttribute('aria-busy') === 'false'");
  await form.waitFor("!document.querySelector('[data-form-fill]').hidden");
  await form.click("[data-form-fill]");
  await form.waitFor("document.querySelector('.form-fill-sheet')");
  return {
    form,
    box: () => form.evaluate<{ units: number; characters: number }>(`(() => {const value = document.querySelector('.form-fill-sheet input[type=text]').value;return {units: value.length, characters: [...value].length};})()`),
    note: () => form.evaluate<{ text: string; hidden: boolean }>("(() => {const node = document.querySelector('.form-fill-sheet .form-fill-error');return {text: node.textContent ?? '', hidden: node.hidden};})()"),
    /** Type into the box: a real click, then the browser's own text input. */
    async type(text: string) {
      await form.click(".form-fill-sheet input[type=text]");
      await command("Input.insertText", { text }, sessionId);
    },
    /** The person deletes back to a few characters: a real input event with the shorter value, as Delete/Backspace leaves it. */
    async shrink(keep: number) {
      await form.evaluate(`(() => {const node = document.querySelector('.form-fill-sheet input[type=text]');node.value = [...node.value].slice(0, ${keep}).join("");node.dispatchEvent(new Event('input', {bubbles: true}));})()`);
    },
  };
}

test("B-F2: the fill page keeps a long answer as typed with an empty error line, and a missing required answer is still named", { timeout: 60_000 }, async t => {
  const open = await openFill(t); if (!open) return;
  await open.type(wide.repeat(LONG));
  await open.form.waitFor(`[...document.querySelector('.form-fill-sheet input[type=text]').value].length === ${LONG}`);
  assert.deepEqual(await open.box(), { units: 2 * LONG, characters: LONG }, "every whole character is in the box");
  assert.equal((await open.note()).text, "", "nothing speaks of a limit");
  await open.shrink(0);
  await open.form.click(".form-fill-sheet button[type=submit]");
  await open.form.waitFor("document.querySelector('.form-fill-sheet .form-fill-error').textContent.length > 0");
  const missing = await open.note();
  assert.equal(missing.hidden, false, "the missing required answer is shown");
  assert.match(missing.text, /备注/, "and it names the question");
});

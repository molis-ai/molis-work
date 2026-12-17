import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { assertLayoutClean } from "./fixtures/layout-audit.js";

// 111-3a: a fresh Home opens in the personal space with one card, and 「记一句」 keeps a sentence there, from its home or from a project.
// One Chrome for the file; each test still gets its own Home and browser context (#2459).
const chrome = sharedGoalChrome();
const TODO = builtinPluginUuid("todo");

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
const helpers = ({ command, sessionId, evaluate, waitFor, navigate, origin, homeDirectory }: Browser) => ({
  go: (path: string) => navigate(() => command("Page.navigate", { url: origin + path }, sessionId)),
  press: async (key: "Enter" | "Escape") => {
    const base = { key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 };
    await command("Input.dispatchKeyEvent", key === "Enter" ? { type: "keyDown", ...base, text: "\r" } : { type: "rawKeyDown", ...base }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId);
  },
  type: (text: string) => command("Input.insertText", { text }, sessionId),
  /** Picks where the sentence goes, through the menu a person opens. */
  choose: async (form: string, name: string) => {
    await evaluate(`document.querySelector(${JSON.stringify(form + " [data-mw-select-trigger]")}).click()`);
    const option = `[...document.querySelectorAll(${JSON.stringify(form + " [data-mw-select-option]")})].find(item => item.textContent === ${JSON.stringify(name)})`;
    await waitFor(`${option}?.checkVisibility()`);
    await evaluate(`${option}.click()`);
  },
  todos: () => {
    const store = openTodoStore(homeDirectory, undefined, PERSONAL_SPACE_PROJECT_ID);
    try { return store.list({ actor: "user", actorId: "test" }); } finally { store.close(); }
  },
});
const CARDS = "[...document.querySelectorAll('.placement-toast strong')].map(node => node.textContent)";

test("a fresh Home opens in the personal space: one card, put off for good, and a sentence that is in the to-dos", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate, waitFor, click, web, setViewport, command, sessionId } = browser, { go, press, type, choose, todos } = helpers(browser);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await setViewport(390, 844, true);
  await go("/");
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
  await waitFor("document.querySelector('[data-first-run]')?.checkVisibility() && document.querySelector('[data-home-sources]')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-first-run] .mw-btn')].map(way => way.textContent.trim())"), ["开始", "自己建个项目", "以后再说"]);
  assert.equal(await evaluate("document.querySelector('[data-home-group=start]')"), null, "the card asks; the page does not ask again under it");
  await assertLayoutClean(evaluate, "the first card on a phone");
  await setViewport(1440, 900);

  await click("[data-first-run-later]");
  await waitFor("!document.querySelector('[data-first-run]') && document.querySelector('[data-home-group=start]')?.checkVisibility()");
  assert.equal((await web.get<{ first_run_required: boolean }>("/api/onboarding/status")).first_run_required, false);

  // Where it goes is what Manifests declare. One that is off is turned on by choosing it, and says so there.
  await click("[data-jot-text]");
  await waitFor("document.querySelector('[data-jot-to] optgroup')?.label === '选上就在个人空间开启'");
  await choose("[data-jot]", "待办");
  await waitFor("document.querySelector('[data-jot-note]').textContent === '个人空间开启了「待办」。'", 30_000);
  await click("[data-jot-text]");
  await type("  周四前给王总回电话 ");
  assert.equal(await evaluate(`document.querySelector("[data-jot-text]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true, bubbles: true }))`), true, "a candidate being confirmed is not a save");
  await press("Enter");
  await waitFor(`${CARDS}.includes('记到「待办」了')`, 20_000);
  assert.equal(await evaluate("document.querySelector('[data-jot-text]').value"), "");
  assert.deepEqual(todos().map(item => [item.title, item.notes, item.sources.map(source => source.manually_entered)]), [["周四前给王总回电话", "", [true]]], "the person's own words, noted by hand");

  // Undo takes it back and gives the sentence back; the same sentence saved again is a new one.
  await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  await waitFor("document.querySelector('[data-jot-text]').value === '周四前给王总回电话'");
  assert.equal(todos().length, 0);
  await click("[data-jot-text]");
  await press("Enter");
  await waitFor("document.querySelector('[data-jot-text]').value === ''", 20_000);
  assert.equal(todos().length, 1);

  // The to-dos' own page has it, and the next visit remembers where the last one went.
  await go(`/projects/personal/?openPlugin=${TODO}`);
  const stage = await pluginFrameBrowser(t, browser, TODO);
  await stage.waitFor("document.querySelector('[data-todo-view=unscheduled]')?.checkVisibility() && document.querySelector('[data-todo-loading]').hidden");
  await stage.click("[data-todo-view=unscheduled]");
  await stage.waitFor("document.querySelector('[data-todo-rows]').textContent.includes('周四前给王总回电话')");
  assert.equal(await evaluate("document.querySelector('[data-jot-to]').value"), TODO);
  assert.equal(await evaluate("document.querySelector('[data-first-run]')"), null);
});

test("from a project a sentence goes to the personal space: kept when closed or refused, saved once, and the project stays", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate, waitFor, click, projectId, setViewport, command, sessionId } = browser, { go, press, type, choose, todos } = helpers(browser);
  const panel = "[data-bar-panel=jot]", text = `document.querySelector('${panel} [data-jot-text]')`;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await setViewport(1024, 768);
  await go(`/projects/${projectId}/`);
  await waitFor("document.querySelector('[data-bar-menu=projects]')?.checkVisibility() && document.querySelector('[data-home-sources]')");
  assert.equal(await evaluate("document.querySelector('[data-work-surface=home] [data-jot]')"), null, "a project's home has no second place to jot");
  const asked = "performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/api/settings/project-plugins')).length";
  const before = await evaluate<number>(asked);
  await click(".project-panel-jot");
  await waitFor(`${text}.checkVisibility() && document.activeElement === ${text}`);
  await waitFor(`${asked} > ${before}`);

  await type("买放映机灯泡");
  await press("Escape");
  assert.deepEqual(await evaluate(`[document.querySelector('${panel}').hidden, document.activeElement.dataset.barMenu]`), [true, "projects"], "Escape closes it and gives the focus back");
  await click(".project-panel-jot");
  assert.equal(await evaluate(`${text}.value`), "买放映机灯泡", "what was not saved is still there");

  await choose(panel, "待办");
  await waitFor(`document.querySelector('${panel} [data-jot-note]').textContent === '个人空间开启了「待办」。'`, 30_000);
  // The answer is lost after it was saved: the sentence stays, and the same one sent again is not a second to-do.
  await evaluate(`{ const send = window.fetch; window.fetch = async (input, init) => {
    const answer = await send(input, init);
    if (!String(input?.url ?? input).includes("/api/contextual/create")) return answer;
    window.fetch = send;
    throw new TypeError("lost");
  }; }`);
  await evaluate(`${text}.focus()`);
  await press("Enter");
  await waitFor(`document.querySelector('${panel} [data-jot-note]').textContent.startsWith('不知道存上没有')`, 20_000);
  assert.equal(await evaluate(`${text}.value`), "买放映机灯泡");
  await press("Enter");
  await waitFor(`document.querySelector('${panel}').hidden && ${CARDS}.includes('记到「待办」了')`, 20_000);
  assert.equal(await evaluate(`${text}.value`), "");
  assert.deepEqual(todos().map(item => item.title), ["买放映机灯泡"]);
  assert.equal(await evaluate("location.pathname"), `/projects/${projectId}/`);
});

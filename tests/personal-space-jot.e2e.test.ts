import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
/** The next sentence is saved, and its answer is lost on the way. */
const LOSE_ANSWER = `{ const send = window.fetch; window.fetch = async (input, init) => {
  const answer = await send(input, init);
  if (!String(input?.url ?? input).includes("/api/contextual/create")) return answer;
  window.fetch = send;
  throw new TypeError("lost");
}; }`;
const CARDS = "[...document.querySelectorAll('.placement-toast strong')].map(node => node.textContent)";

test("personal home stays on the composer's axis when a failed read recovers its sources", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, click, setViewport } = browser;
  const check = async (width: number, sources: "below" | "missing") => {
    await setViewport(width, 900, width <= 760);
    const result = await evaluate<{ edges: number[]; overflow: number; sources: string }>(`(() => {
      const box = sel => document.querySelector(sel)?.getBoundingClientRect();
      const line = box('[data-work-line-slot]'), note = box('[data-home-sources]');
      const body = box('.mw-first-page__column'), scroll = document.querySelector('[data-home-scroll]');
      const edges = ['[data-home-scroll] h1', '[data-first-run]', '[data-home-scroll] [data-jot]'].flatMap(sel => {
        const r = box(sel);
        // Wider than the input where there is room (the approved 121-3 page), on the same axis; on a phone as wide.
        return [(r.left + r.right - line.left - line.right) / 2, Math.min(0, r.width - line.width)];
      });
      return { edges, overflow: scroll.scrollWidth - scroll.clientWidth,
        sources: !note ? 'missing' : note.top >= body.bottom ? 'below' : 'overlap' };
    })()`);
    assert.ok(result.edges.every(d => Math.abs(d) < 1), `home vs composer at ${width}px: ${result.edges}`);
    assert.equal(result.overflow, 0);
    assert.equal(result.sources, sources);
  };
  await command("Network.enable", {}, sessionId);
  await command("Network.setBlockedURLs", { urls: ["*api/host/surface-home*"] }, sessionId);
  await helpers(browser).go("/");
  await waitFor("document.querySelector('[data-home-status] button')?.checkVisibility()");
  await check(1440, "missing");
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await click("[data-home-status] button");
  await waitFor("document.querySelector('[data-home-sources]')?.checkVisibility() && !document.querySelector('[data-home-status] button')");
  // One line at the foot of the page at every width (decision 132): the page's own column takes no room from it and gives it none beside.
  for (const width of [1440, 1112, 820, 390]) await check(width, "below");
});

test("a fresh Home opens in the personal space: one card, put off for good, and a sentence that is in the to-dos", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate, waitFor, click, web, setViewport, command, sessionId } = browser, { go, press, type, choose, todos } = helpers(browser);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await setViewport(390, 844, true);
  await go("/");
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
  await waitFor("document.querySelector('[data-first-run]')?.checkVisibility() && document.querySelector('[data-home-sources]')");
  const zh = pageText("zh");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-first-run] .mw-btn')].map(way => [way.textContent.trim(), way.getAttribute('href')])`),
    [[zh("workbench.first-run.start"), "/onboarding"], [zh("workbench.chooser.new-project"), "/onboarding?mode=new-project"], [zh("workbench.first-run.later"), null]]);
  assert.equal(await evaluate("document.querySelector('[data-home-group=start]')"), null, "the card asks; the page does not ask again under it");
  await assertLayoutClean(evaluate, "the first card on a phone");
  await setViewport(1440, 900);

  // The way to all projects only leads back here until the card is put away.
  const allProjects = "document.querySelector('[data-bar-panel=projects] [data-first-run-after]')";
  assert.equal(await evaluate(`${allProjects}.hidden`), true);
  await click("[data-first-run-later]");
  await waitFor("!document.querySelector('[data-first-run]') && document.querySelector('[data-home-group=start]')?.checkVisibility()");
  assert.equal(await evaluate(`${allProjects}.hidden`), false);
  assert.equal((await web.get<{ first_run_required: boolean }>("/api/onboarding/status")).first_run_required, false);

  // Both entries in the personal menu use the very same draft as the line on its home.
  const jot = "document.querySelector('[data-bar-panel=jot] [data-jot-text]')";
  await click("[data-bar-menu=projects]");
  await waitFor("document.querySelector('[data-ml-path] [data-bar-menu=jot]')?.checkVisibility()");
  await click("[data-ml-path] [data-bar-menu=jot]");
  await waitFor(`${jot}?.checkVisibility() && document.activeElement === ${jot}`);
  const words = "  周四前给王总回电话 ";
  await type(words);
  await press("Escape");
  assert.equal(await evaluate("document.querySelector('[data-work-surface=home] [data-jot-text]').value"), words);
  await click("[data-bar-menu=projects]");
  await click("[data-project-more]");
  await click(".project-panel-jot");
  await waitFor(`${jot}?.checkVisibility() && document.activeElement === ${jot}`);
  assert.equal(await evaluate(`${jot}.value`), words);
  await press("Escape");

  // Where it goes is what Manifests declare. One that is off is turned on by choosing it, and says so there.
  await click("[data-jot-text]");
  await waitFor("document.querySelector('[data-jot-to] optgroup')?.label === '选择后将在我的工作台自动启用'");
  await choose("[data-jot]", "待办");
  assert.equal(await evaluate("document.activeElement === document.querySelector('[data-jot-text]')"), true);
  await waitFor("document.querySelector('[data-jot-note]').textContent === '已在我的工作台启用「待办」。'", 30_000);
  assert.equal(await evaluate(`document.querySelector("[data-jot-text]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true, bubbles: true }))`), true, "a candidate being confirmed is not a save");
  await press("Enter");
  await waitFor(`${CARDS}.includes('已保存到「待办」')`, 20_000);
  assert.equal(await evaluate("document.querySelector('[data-jot-text]').value"), "");
  assert.equal(await evaluate(`${jot}.value`), "", "saving once clears the menu draft too");
  assert.deepEqual(todos().map(item => [item.title, item.notes, item.sources.map(source => source.manually_entered)]), [["周四前给王总回电话", "", [true]]], "the person's own words, noted by hand");

  // Undo takes it back and gives the sentence back; the same sentence saved again is a new one.
  await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  await waitFor("document.querySelector('[data-jot-text]').value === '周四前给王总回电话'");
  assert.equal(todos().length, 0);
  await click("[data-jot-text]");
  await press("Enter");
  await waitFor("document.querySelector('[data-jot-text]').value === ''", 20_000);
  assert.equal(todos().length, 1);

  // Files the Shelf would not take are all named, and nothing says they are there.
  const folder = await mkdtemp(join(tmpdir(), "molis-jot-files-")), files = ["预算表.csv", "场地照片.txt"].map(name => join(folder, name));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const file of files) await writeFile(file, "x");
  await evaluate(`{ const send = window.fetch; window.fetch = (input, init) =>
    ["/api/platform/shelf/items", "/api/settings/project-plugins"].includes(new URL(input?.url ?? input, location.href).pathname)
    ? Promise.resolve(new Response(JSON.stringify({ error: { code: "e2e.failed", message: "e2e" } }), { status: 500, headers: { "content-type": "application/json" } })) : send(input, init); }`);
  const { root } = await command<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 }, sessionId);
  const { nodeId } = await command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-jot-pick]" }, sessionId);
  await command("DOM.setFileInputFiles", { nodeId, files }, sessionId);
  await waitFor("document.querySelector('[data-jot-note]').textContent.startsWith('未能添加到置物架：预算表.csv、场地照片.txt。')");
  assert.equal(await evaluate(`${CARDS}.some(words => words.includes('Shelf'))`), false);

  // The overview can name the saved task even when the separate settings list is unavailable.
  await click("[data-personal-tasks] > summary");
  const task = "document.querySelector('[data-personal-tasks-body] a')";
  await waitFor(`${task}?.checkVisibility()`);
  assert.equal(await evaluate(`${task}.textContent`), "我的工作台 · 周四前给王总回电话");
  const link = new URL(await evaluate<string>(`${task}.href`));
  assert.equal(link.origin + link.pathname, browser.origin + "/projects/personal/");
  assert.deepEqual(Object.fromEntries(link.searchParams), { openPlugin: TODO, openItem: todos()[0]!.id });

  // The to-dos' own page has it, and the next visit remembers where the last one went.
  await go(link.pathname + link.search);
  const stage = await pluginFrameBrowser(t, browser, TODO);
  await stage.waitFor("document.querySelector('[data-todo-field=title]')?.checkVisibility() && document.querySelector('[data-todo-field=title]').value === '周四前给王总回电话'");
  await stage.click("[data-todo-back]");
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
  await waitFor("document.querySelector('[data-bar-menu=projects]')?.checkVisibility() && document.querySelector('[data-work-surface=home] [data-home-group]')");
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

  // The choice holds also while the browser keeps nothing.
  await evaluate("{ const set = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('full'); }; window.keepAgain = () => { Storage.prototype.setItem = set; }; }");
  await choose(panel, "待办");
  await waitFor(`document.querySelector('${panel} [data-jot-note]').textContent === '已在我的工作台启用「待办」。'`, 30_000);
  assert.equal(await evaluate(`document.querySelector('${panel} [data-jot-to]').value`), TODO);
  await evaluate("window.keepAgain()");
  // The answer is lost after it was saved: the sentence stays, and the same one sent again is not a second to-do.
  await evaluate(LOSE_ANSWER);
  assert.equal(await evaluate(`document.activeElement === ${text}`), true);
  await press("Enter");
  await waitFor(`document.querySelector('${panel} [data-jot-note]').textContent.startsWith('保存结果未确认')`, 20_000);
  assert.equal(await evaluate(`${text}.value`), "买放映机灯泡");
  await press("Enter");
  await waitFor(`document.querySelector('${panel}').hidden && ${CARDS}.includes('已保存到「待办」')`, 20_000);
  assert.equal(await evaluate(`${text}.value`), "");
  assert.deepEqual(todos().map(item => item.title), ["买放映机灯泡"]);
  assert.equal(await evaluate("location.pathname"), `/projects/${projectId}/`);

  // Nor when the page was opened again in between: the sentence comes back with where it went and the request it was sent with.
  const titles = () => todos().map(item => item.title).sort();
  await click("[data-bar-menu=projects]");
  await click(".project-panel-jot");
  await type("订二十把椅子");
  await evaluate(LOSE_ANSWER);
  await press("Enter");
  await waitFor(`document.querySelector('${panel} [data-jot-note]').textContent.startsWith('保存结果未确认')`, 20_000);
  await go(`/projects/${projectId}/`);
  await waitFor("document.querySelector('[data-bar-menu=projects]')?.checkVisibility() && document.querySelector('[data-work-surface=home] [data-home-group]')");
  await click("[data-bar-menu=projects]");
  await click(".project-panel-jot");
  await waitFor(`${text}.checkVisibility() && document.activeElement === ${text}`);
  assert.deepEqual(await evaluate(`[${text}.value, document.querySelector('${panel} [data-jot-to]').value]`), ["订二十把椅子", TODO]);

  // Another window shows the same sentence, and lets it go once it is saved here.
  const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  t.after(() => command("Target.closeTarget", { targetId }).catch(() => undefined));
  const other = await browser.openPage(targetId), line = "document.querySelector('[data-work-surface=home] [data-jot-text]')";
  await other.command("Page.navigate", { url: `${browser.origin}/projects/personal/` });
  await other.wait(`${line}?.checkVisibility() && ${line}.value === "订二十把椅子"`, { timeoutMs: 20_000 });
  await evaluate(`${text}.focus()`);
  await press("Enter");
  await waitFor(`document.querySelector('${panel}').hidden && ${text}.value === ""`, 20_000);
  await other.wait(`${line}.value === ""`);
  assert.deepEqual(titles(), ["买放映机灯泡", "订二十把椅子"].sort());
});

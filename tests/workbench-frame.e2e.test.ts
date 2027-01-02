import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { decodePng } from "../scripts/visual/png.mjs";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { moveTabToSide, openSideTool, pressSideTool } from "./fixtures/workbench-bar.js";

/** The workbench's frame as a person uses it (decisions 101 and 104; docs/design/whole-product): what opens, what gives way, what stays. */
const chrome = sharedGoalChrome();
const PAGES = builtinPluginUuid("pages"), TODO = builtinPluginUuid("todo");
// Settled: every motion that runs in time has ended. A scroll-driven one (the seam under a bar) ends only with its scroll.
const settled = "new Promise(resolve => setTimeout(() => requestAnimationFrame(() => Promise.allSettled(document.getAnimations().filter(a => a.timeline === document.timeline && a.effect?.getTiming().iterations !== Infinity).map(a => a.finished)).then(() => requestAnimationFrame(() => resolve(true)))), 60))";
type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

async function pressKey(b: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, key: string, modifiers = 0) {
  const code = { Escape: 27, Home: 36, ArrowLeft: 37, ArrowRight: 39, ArrowDown: 40, ArrowUp: 38, Tab: 9, Enter: 13 }[key] ?? 0;
  const event = { key, code: key, windowsVirtualKeyCode: code, modifiers };
  const down = key === "Enter" && !modifiers ? { type: "keyDown", text: "\r", unmodifiedText: "\r" } : { type: "rawKeyDown" };
  await b.command("Input.dispatchKeyEvent", { ...event, ...down }, b.sessionId);
  await b.command("Input.dispatchKeyEvent", { ...event, type: "keyUp" }, b.sessionId);
}

async function open(t: TestContext, width = 1440, height = 900, extra: string[] = []) {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome, projectPlugins: ["pages", "todo", ...extra] });
  if (!b) return null;
  const api = `/projects/${b.projectId}/api/plugins/`;
  const body = Array.from({ length: 40 }, (_, at) => `Paragraph ${at + 1}: volunteers arrive an hour early and check the list, the chairs and the power.`).join("\n\n");
  for (const title of ["Entry guide", "Thanks"]) await b.web.post(`${api}${PAGES}/pages`, { title, markdown: body });
  await b.web.post(`${api}${TODO}/items`, { title: "Renew the projector" });
  await b.setViewport(width, height);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  await b.waitFor("document.querySelector('.mw-bar-circles') && document.querySelector('[data-directory]')");
  const box = (selector: string) => b.evaluate<Box>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; })()`);
  const key = (key: string, modifiers = 0) => pressKey(b, key, modifiers);
  const plugin = async (id: string) => {
    await b.click('[data-bar-menu="plugins"]');
    await b.click(`[data-bar-panel="plugins"] [data-plugin-id="${id}"]`);
    await b.waitFor(`document.querySelector('[data-tab-panes] [data-work-surface="${id}"]')?.getClientRects().length > 0`);
  };
  const row = async (title: string) => {
    const at = `[data-directory-list] button[title="${title}"]`;
    await b.waitFor(`document.querySelector(${JSON.stringify(at)})`);
    await b.click(at);
  };
  const focus = () => b.evaluate<string>("document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim() || document.activeElement?.tagName");
  return { ...b, box, key, plugin, row, focus, settle: () => b.evaluate(settled) };
}

test("directory views carry the current search or filter to the plugin's own list", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  for (const title of ["", "无标题"]) {
    const page: { document: { title: string } } = await b.web.post(`/projects/${b.projectId}/api/plugins/${PAGES}/pages`, { title });
    assert.equal(page.document.title, title);
  }
  await b.plugin(PAGES);
  await b.click("[data-directory-toggle]");
  const group = (id: string) => `[data-dir-owner="${id}"]`;
  const head = (id: string) => `.mw-text-dir__group[data-directory-place="${id}"]`;
  const search = group(PAGES) + " [data-dir-search]";
  await b.waitFor(`document.querySelector('${search}')?.checkVisibility()`);
  await b.click(search);
  await b.command("Input.insertText", { text: "Entry" }, b.sessionId);
  await b.waitFor(`document.querySelector('[data-directory-row][title="Entry guide"]') && !document.querySelector('[data-directory-row][title="Thanks"]')`);
  await b.click(head(PAGES));
  const pages = await pluginFrameBrowser(t, b, PAGES);
  await pages.waitFor("document.querySelector('[data-pages-search]')?.value === 'Entry' && document.querySelector('[data-pages-rows]')?.textContent.includes('Entry guide')");
  assert.ok(!await pages.evaluate("document.querySelector('[data-pages-rows]').textContent.includes('Thanks')"));
  // A blank stored title and a literal title have the same visible name in both lists.
  const query = group(PAGES) + " [data-dir-query]";
  if (!await b.evaluate(`document.querySelector('${query}')?.checkVisibility()`)) await b.click(search);
  await b.click(query);
  await b.evaluate(`document.querySelector('${query}').select()`);
  await b.command("Input.insertText", { text: "无标题" }, b.sessionId);
  await b.waitFor(`document.querySelectorAll('[data-directory-row][title="无标题"]').length === 2`);
  await b.click(head(PAGES));
  await pages.waitFor(`document.querySelector('[data-pages-search]')?.value === '无标题' &&
    [...document.querySelectorAll('[data-pages-rows] [data-page-id] strong')].filter(el => el.textContent === '无标题' && el.checkVisibility()).length === 2`);
  await b.plugin(TODO);
  const todo = await pluginFrameBrowser(t, b, TODO);
  await todo.waitFor("document.querySelector('[data-todo-row] .todo-title')?.checkVisibility()");
  const todoId = await todo.evaluate<string>("document.querySelector('[data-todo-row]').dataset.todoRow");
  await todo.click("[data-todo-row] .todo-title");
  await todo.waitFor("document.querySelector('[data-todo-back]')?.checkVisibility()");
  const menu = group(TODO) + " [data-dir-menu]";
  await b.waitFor(`document.querySelector('${menu}')?.checkVisibility()`);
  await b.click(menu);
  await b.click(group(TODO) + ' [data-dir-value="unscheduled"]');
  // Keep the first write in flight until a second edit arrives during the return to the list.
  await todo.evaluate(`{
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (init?.method === "POST" && String(url).endsWith("/items/${todoId}")) {
        window.molisWorkRequest = request;
        await new Promise(resolve => window.releaseSave = resolve);
      }
      return request(url, init);
    }, request);
  }`);
  await todo.click("[data-todo-field=notes]");
  await todo.frameCommand("Input.insertText", { text: "draft" });
  await b.click(head(TODO));
  await todo.waitFor("typeof window.releaseSave === 'function'");
  await todo.click("[data-todo-field=notes]");
  await todo.evaluate("document.querySelector('[data-todo-field=notes]').select()");
  await todo.frameCommand("Input.insertText", { text: "last edit" });
  await todo.waitFor("document.querySelector('[data-todo-field=notes]').value === 'last edit'");
  await todo.evaluate("window.releaseSave()");
  await todo.waitFor("!document.querySelector('[data-todo-back]')?.checkVisibility() && document.querySelector('[data-todo-row] .todo-title')?.checkVisibility()");
  const saved = await b.web.get<{ item: { notes: string } }>(`/projects/${b.projectId}/api/plugins/${TODO}/items/${todoId}`);
  assert.equal(saved.item.notes, "last edit");
  await todo.waitFor(`document.querySelector('[data-todo-view="unscheduled"]')?.getAttribute("aria-pressed") === "true" && document.querySelector('[data-todo-rows]')?.textContent.includes('Renew the projector')`);
});

test("the shared directory keeps a state filter editable when it finds no images", sandboxTimeout, async t => {
  const b = await open(t, 1440, 900, ["images"]);
  if (!b) return;
  const images = builtinPluginUuid("images");
  await b.plugin(images);
  await b.click("[data-directory-toggle]");
  const menu = `[data-dir-owner="${images}"]`;
  await b.waitFor(`document.querySelector('${menu} [data-dir-menu]')?.checkVisibility()`);
  await b.click(menu + " [data-dir-menu]");
  await b.click(menu + ' [data-dir-value="running"]');
  await b.click(`.mw-text-dir__group[data-directory-place="${images}"]`);
  const view = await pluginFrameBrowser(t, b, images);
  const button = (choice: string) => `[data-page-directory-filters] [data-choice="${choice}"]`;
  const pressed = (choice: string) => `document.querySelector('${button(choice)}')?.getAttribute('aria-pressed') === 'true'`;
  await view.waitFor(pressed("running"));
  const emptyMessage = async () => {
    const text = await view.evaluate<string>("document.querySelector('[data-slot=directory-page] [role=status]').innerText");
    assert.ok(text.trim(), "the page explains why there are no images");
    assert.equal(await view.evaluate("!!document.querySelector('[data-page-directory-retry]')"), false, "the list was read successfully");
    return text;
  };
  const noMatch = await emptyMessage();
  await view.click(button("all"));
  await view.waitFor(pressed("all"));
  assert.notEqual(await emptyMessage(), noMatch, "empty collection and no match are distinct");
  await view.click("[data-page-directory-back]");
  await view.waitFor("document.querySelector('[data-mw-open-directory]')?.checkVisibility()");
  await b.click(menu + " [data-dir-menu]");
  await b.click(menu + ' [data-dir-value="all"]');
  await view.click("[data-images-new]");
  await view.waitFor("document.activeElement.matches('[data-images-prompt]')");
  await view.frameCommand("Input.insertText", { text: "Unsent idea" });
  await b.click(`.mw-text-dir__group[data-directory-place="${images}"]`);
  await view.waitFor("document.querySelector('[data-images-new]')?.checkVisibility() && !document.querySelector('[data-images-prompt]')?.checkVisibility()");
  await view.click("[data-images-new]");
  await view.waitFor("document.activeElement.matches('[data-images-prompt]') && document.activeElement.value === 'Unsent idea'");
});

test("the directory is closed until asked for, lists what is in front, and is remembered for its space", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  const standing = () => b.evaluate<string>("document.querySelector('[data-workspace]').dataset.directory");
  assert.equal(await standing(), "closed");
  await b.plugin(PAGES);
  const before = await b.box("[data-plugin-stage]");
  await b.click("[data-directory-toggle]");
  await b.waitFor("document.querySelector('[data-directory-list] button[title=\"Entry guide\"]')");
  await b.settle();
  const names = await b.evaluate<string[]>("[...document.querySelectorAll('[data-directory-list] .mw-text-dir__group')].map(node => node.textContent.trim())");
  assert.equal(names.length, 1, `one plugin is in front, so one group: ${names}`);
  // The places at the top have a glyph each, as a group's name has; what is in a group stands in under that name.
  const drawn = await b.evaluate<{ home: boolean; places: number[]; group: number; rows: number[] }>(`(() => {
    const words = node => Math.round(node.querySelector(':scope > span').getBoundingClientRect().left), all = selector => [...document.querySelectorAll('[data-directory-list] ' + selector)];
    return { home: Boolean(document.querySelector('[data-directory-list] [data-directory-place="home"] > svg')), places: all('section:first-child > .mw-text-dir__row').map(words),
      group: words(all('.mw-text-dir__group')[0]), rows: all('[data-directory-row]').map(words) };
  })()`);
  assert.equal(drawn.home, true);
  assert.deepEqual(new Set(drawn.places), new Set([drawn.group]), "their names start on one line");
  assert.ok(drawn.rows.length && drawn.rows.every(left => left >= drawn.group), JSON.stringify(drawn));
  assert.ok((await b.box("[data-plugin-stage]")).left > before.left + 100, "the work gives way");
  assert.ok((await b.box("[data-directory-list]")).right <= (await b.box("[data-plugin-stage]")).left + 1, "nothing is covered");

  await b.row("Entry guide");
  await b.waitFor("document.querySelector('[data-directory-list] [aria-current]')?.title === 'Entry guide'");
  assert.equal(await standing(), "open", "choosing a row keeps a directory that has its own room");

  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'open'");
  await b.click("[data-directory-toggle]");
  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");

  // Without room it floats over the page, which waits; Escape puts it away and gives the focus back.
  await b.setViewport(700, 800);
  await b.click("[data-directory-toggle]");
  assert.equal(await standing(), "over");
  assert.equal(await b.evaluate("document.querySelector('[data-plugin-stage]').inert"), true);
  await b.waitFor("document.querySelectorAll('[data-directory-list] [data-directory-row]').length >= 2");
  await b.key("Escape");
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
  assert.equal(await b.evaluate("document.activeElement?.hasAttribute('data-directory-toggle')"), true);

  // Reopen with the rows loaded. Read their running animations before a later refresh can replace them.
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, b.sessionId);
  const delays = await b.evaluate<number[]>(`(() => {
    document.documentElement.removeAttribute("data-craft-still");
    document.querySelector("[data-directory-toggle]").click();
    return [...document.querySelectorAll("[data-directory-list] [data-directory-row]")].slice(0, 2).map(row =>
      row.getAnimations().find(a => a.effect.getKeyframes().some(frame => frame.filter?.includes("blur(")))?.effect.getTiming().delay);
  })()`);
  assert.ok(delays.length === 2 && delays[0]! > 0 && delays[1]! > delays[0]!, `rows clear in order: ${delays}`);
});

test("Pages keeps the title, search and documents aligned with the input as the sheet changes", sandboxTimeout, async t => {
  const b = await open(t, 1800, 960);
  if (!b) return;
  await b.plugin(PAGES);
  const pages = await pluginFrameBrowser(t, b, PAGES);
  await pages.waitFor("document.querySelector('[data-pages-rows]')?.textContent.includes('Entry guide')");
  const aligned = async () => {
    await b.settle();
    const input = await b.box("[data-assistant-island] .mw-composer__box");
    const frame = await b.box(`iframe[data-plugin-frame="${PAGES}"]`);
    const rows = await pages.evaluate<Box[]>(`['.pages-head', '[data-pages-rows]'].map(selector =>
      document.querySelector(selector).getBoundingClientRect().toJSON())`);
    for (const row of rows) {
      assert.ok(row.height > 0 && Math.abs(frame.left + row.left - input.left) <= 1 && Math.abs(frame.left + row.right - input.right) <= 1,
        `page content ${frame.left + row.left}–${frame.left + row.right}, input ${input.left}–${input.right}`);
    }
    assert.ok(await pages.evaluate("document.querySelector('.plugin-stage-list').scrollWidth <= document.documentElement.clientWidth"));
  };
  await aligned();
  await b.click("[data-directory-toggle]");
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'open'");
  await aligned();
  await b.click("[data-directory-toggle]");
  for (const width of [957, 390, 1800]) {
    await b.setViewport(width, 850, width === 390);
    await aligned();
  }
});

async function pixels(b: NonNullable<Awaited<ReturnType<typeof open>>>) {
  await b.settle();
  const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
  return decodePng(Buffer.from(shot.data, "base64"));
}

test("the floating directory softens the page beyond its rows and dismissing it restores the page", sandboxTimeout, async t => {
  const b = await open(t, 700, 800);
  if (!b) return;
  // The home controls are on the far side of the page. A solid cover loses them, a transparent one leaves them sharp.
  const contrast = async () => {
    const { data, width } = await pixels(b);
    const box = await b.box("[data-home-control=adjust]");
    const values = [];
    for (let y = Math.ceil(box.top); y < box.bottom; y++) {
      for (let x = Math.ceil(box.left); x < box.right; x++) values.push(data[4 * (y * width + x)]!);
    }
    return Math.max(...values) - Math.min(...values);
  };
  const clear = await contrast();
  await b.click("[data-directory-toggle]");
  const glass = await b.box("[data-directory-dismiss]");
  assert.deepEqual([glass.left, glass.top, glass.right, glass.bottom], [0, 0, 700, 800]);
  assert.equal(await b.evaluate("getComputedStyle(document.querySelector('[data-plugin-stage]')).filter"), "none");
  const frosted = await contrast();
  assert.ok(frosted > 0 && frosted < clear / 3, `control contrast before ${clear}, under glass ${frosted}`);
  await b.click("[data-directory-dismiss]");
  assert.ok(await contrast() > clear * 0.9);
});

test("the floating directory keeps focus out of an open side panel and Escape leaves that panel intact", sandboxTimeout, async t => {
  const b = await open(t, 960, 844);
  if (!b) return;
  const toggle = "[data-directory-toggle]";
  await b.click("[data-side-tool]:not([hidden])");
  const sideFocus = () => b.evaluate<boolean[]>(`['[data-side-block]:not([hidden]) [data-side-switch]', '.side-panel-divider'].map(selector => {
    const node = document.querySelector(selector);
    node.focus();
    return document.activeElement === node;
  })`);
  assert.deepEqual(await sideFocus(), [true, true]);
  await b.click(toggle);
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'over'");
  await b.key("Tab");
  assert.ok(await b.evaluate("!document.activeElement.closest('[data-side-panel], .side-panel-divider')"));
  assert.deepEqual(await sideFocus(), [false, false]);
  await b.key("Escape");
  await b.waitFor("document.activeElement.matches('[data-directory-toggle][aria-expanded=false]')");
  assert.deepEqual(await sideFocus(), [true, true]);
});

test("a floating directory leaves just the close key, then gives back the tab and draft", sandboxTimeout, async t => {
  const b = await open(t, 390, 844);
  if (!b) return;
  const toggle = "[data-directory-toggle]";
  const field = "[data-assistant-composer] textarea";
  await b.click(field);
  await b.command("Input.insertText", { text: "Keep this thought" }, b.sessionId);
  await b.settle();
  const before = await b.box(field);
  // The harness suppresses transitions by default. Sample the real page between the endpoints in both directions.
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, b.sessionId);
  await b.evaluate("document.documentElement.removeAttribute('data-craft-still')");
  const during = () => b.evaluate<number[]>(`(() => {
    const nodes = ["[data-titlebar-tabs]", "[data-work-bar]", "[data-directory-dismiss]", "[data-directory-pane]"].map(s => document.querySelector(s));
    document.querySelector("[data-directory-toggle]").click();
    for (const node of nodes) {
      for (const effect of node.getAnimations()) {
        const { delay, duration } = effect.effect.getTiming();
        effect.currentTime = delay + duration / 2;
      }
    }
    return nodes.map(node => node.getClientRects().length ? Number(getComputedStyle(node).opacity) : 0);
  })()`);
  const shown = () => b.evaluate<boolean[]>(`["[data-directory-toggle]", "[data-titlebar-tabs]", "[data-work-bar]", "[data-directory-pane]"].map(s =>
    document.querySelector(s).checkVisibility({ visibilityProperty: true, opacityProperty: true }))`);
  assert.deepEqual(await shown(), [true, true, true, false]);
  const opening = await during();
  assert.ok(opening.every(value => value > 0 && value < 1), `opening opacities: ${opening}`);
  await b.settle();
  assert.deepEqual(await shown(), [true, false, false, true]);
  assert.ok(await b.evaluate(`(() => {
    const editor = document.querySelector('${field}');
    editor.focus();
    return document.activeElement !== editor && document.elementFromPoint(340, innerHeight - 28).matches('[data-directory-dismiss]');
  })()`), "the covered editor accepts neither focus nor a press");
  const closing = await during();
  assert.ok(closing.every(value => value > 0 && value < 1), `closing opacities: ${closing}`);
  await b.settle();
  assert.deepEqual(await shown(), [true, true, true, false]);
  assert.deepEqual(await b.box(field), before);
  assert.equal(await b.evaluate(`document.querySelector('${field}').value`), "Keep this thought");
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, b.sessionId);
  await b.click(toggle);
  assert.deepEqual(await shown(), [true, false, false, true]);
  await b.click(toggle);
  assert.deepEqual(await shown(), [true, true, true, false]);
});

test("the directory and the page beside it stand on one ground with nothing drawn between, on the home, a plugin list and both settings covers", sandboxTimeout, async t => {
  const b = await open(t, 1440, 900, ["feed"]);
  if (!b) return;
  await b.click("[data-directory-toggle]");
  const check = async (surface: string) => {
    const selector = `[data-work-surface="${surface}"]`;
    await b.waitFor(`document.querySelector('[data-directory="open"] ${selector}')?.checkVisibility()`);
    for (const theme of ["light", "dark"]) {
      await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
      await b.waitFor(`document.documentElement.dataset.resolvedTheme === "${theme}"`);
      const { data, width } = await pixels(b);
      const box = await b.box(selector);
      const at = (x: number, y: number) => [0, 1, 2].map(channel => data[4 * (width * Math.floor(y) + Math.floor(x)) + channel]!);
      const y = box.top + box.height * 0.6;
      // Decision 110: no tone, line, corner or shadow between the two, from the top of the page to the bar.
      const ground = at(box.left - 20, y);
      for (const height of [box.top + 1, y, box.top + box.height - 60])
        for (let x = -20; x <= 4; x++) assert.deepEqual(at(box.left + x, height), ground, `one ground at ${x}, ${height}, ${surface} ${theme}`);
      assert.deepEqual(at(width - 3, 3), ground, `the window's corner is the same ground, ${surface} ${theme}`);
    }
  };
  await check("home");
  const feed = builtinPluginUuid("feed");
  await b.plugin(feed);
  const frame = await pluginFrameBrowser(t, b, feed);
  // DGT-05. With the directory already open, the page shows the real empty state, including the add action.
  await frame.waitFor("document.querySelector('[data-slot=directory-page] [data-feed-empty] [data-feed-add-toggle]')?.checkVisibility()");
  await check(feed);
  await b.click("[data-bar-you]");
  await b.click('#mw-account-menu [data-directory-open="settings"]');
  await check("settings");
  await b.click('[data-plugin-section="settings"] [data-directory-open="project-settings"]');
  await check("project-settings");
});

// SDIR-03
test("global settings open each record, AI and diagnostics page from its own row", sandboxTimeout, async t => {
  const b = await open(t, 1600, 760);
  if (!b) return;
  await b.click("[data-bar-you]");
  await b.click('#mw-account-menu [data-directory-open="settings"]');
  const nav = "[data-directory-panel=settings]";
  const panel = "[data-work-surface=settings] [data-settings-stage-body] > [data-settings-panel]:not([hidden])";
  const expectPage = async (id: string, control: string) => {
    await b.waitFor(`document.querySelector('${panel}[data-settings-panel="${id}"] ${control}')?.checkVisibility()`);
    assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('${nav} [aria-current=page]')].map(row => row.dataset.settingsSection)`), [id]);
    assert.equal(await b.evaluate(`document.querySelectorAll('${panel} .settings-breadcrumb').length`), 0);
  };
  const expectWideWorkspace = async (id: string) => {
    await b.settle();
    const area = await b.box(panel);
    assert.ok(area.width > 760 && area.height > 300, `${id} workspace is ${area.width}×${area.height}`);
  };
  for (const [id, control] of [
    ["work-records", "[data-wr-tab=scope]"], ["prompts", "[data-prompt-search]"],
    ["library", ".capability-rules-link"], ["judgment-rules", "[data-functions-new]"],
    ["evaluation", "#ev-title"], ["diagnostics", "[data-call-history-link]"], ["history", 'a[href^="/settings/diagnostics"]'],
  ] as const) {
    await b.click(`${nav} [data-settings-section="${id}"]`);
    await expectPage(id, control);
    if (id === "judgment-rules") {
      // The directory uses the settings column. Opening a rule gives the editor the wide workspace.
      await b.click(`${panel} [data-functions-new]`);
      const dialog = `${panel} [data-functions-create-dialog]`;
      await b.waitFor(`document.querySelector('${dialog}')?.open`);
      await b.click(`${dialog} [value=choice]`);
      await b.waitFor(`document.querySelector('${panel} [data-functions-columns]')?.checkVisibility()`, 25_000);
      await expectWideWorkspace(id);
      await b.click(`${panel} [data-functions-back]`);
      await expectPage(id, "[data-functions-new]");
    }
    if (id === "library") {
      await expectWideWorkspace(id);
      await expectPage(id, ".kit-row");
      await b.click(`${panel} [data-kit-category=action]`);
      await b.click(`${panel} .kit-row.capability-row`);
      await expectPage(id, ".kit-detail .capability-contract");
      const active: string | null = await b.evaluate<string | null>(`document.querySelector('${panel} .kit-rail [aria-current]').getAttribute('href')`);
      assert.ok(active);
      await expectPage(id, ".kit-overview");
      assert.equal(await b.evaluate(`document.querySelector('${panel} .kit-detail [data-list-up]').checkVisibility()`), false);
      await b.setViewport(600, 760);
      await b.settle();
      assert.ok(await b.evaluate(`(() => {
        const root = document.querySelector('${panel}');
        const back = root.querySelector('.kit-detail [data-list-up]');
        return !root.querySelector('.kit-overview').checkVisibility() && back.checkVisibility()
          && back.innerText.trim() === root.querySelector('.kit-toolbar h1').textContent.trim();
      })()`), "a narrow workbench shows the name of the directory on its only return button");
      await b.setViewport(1600, 760);
      await b.settle();
      await b.click(`${panel} .kit-overview`);
      await expectPage(id, ".kit-row.capability-row");
      assert.equal(await b.evaluate("document.activeElement.getAttribute('href')"), active);
    }
  }
  await b.click(`${panel} a[href^="/settings/diagnostics"]`);
  await expectPage("diagnostics", "[data-call-history-link]");
  await b.click(`${panel} [data-call-history-link]`);
  await expectPage("history", 'a[href^="/settings/diagnostics"]');
  const filter = "[data-plugin-section=settings] [data-settings-nav-filter]";
  await b.click(filter);
  const text = await b.evaluate<string>(`document.querySelector('${nav} [data-settings-section=judgment-rules]').textContent.trim()`);
  await b.command("Input.insertText", { text }, b.sessionId);
  await b.waitFor(`document.querySelectorAll('${nav} [data-settings-section]:not([hidden])').length === 1`);
  await b.click(`${nav} [data-settings-section=judgment-rules]`);
  await expectPage("judgment-rules", "[data-functions-new]");
  for (const width of [600, 390]) {
    await b.setViewport(width, 740);
    await b.settle();
    const button = await b.box(`${panel} [data-functions-new]`);
    assert.ok(button.width > 0 && button.left >= 0 && button.right <= width, `new rule fits at ${width}px`);
    assert.equal(button.height, 28, `new rule stays compact with a mouse at ${width}px`);
  }
});

test("switching settings scope follows permissions in both directions, even from a different previous page", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  const global = '[data-plugin-section="project-settings"] [data-directory-open="settings"]';
  const project = '[data-plugin-section="settings"] [data-directory-open="project-settings"]';
  const visible = (target: string) => b.waitFor(`document.querySelector('${target}')?.checkVisibility()`);
  const permissions = async (scope: "settings" | "project-settings") => {
    const isGlobal = scope === "settings";
    const target = `[data-work-surface=${scope}] [data-authorization-settings][data-view=${isGlobal ? "grants" : "rules"}]`;
    await visible(target);
    assert.equal(await b.evaluate(`document.querySelector('${target}').closest('[data-settings-panel]').dataset.settingsPanel`),
      isGlobal ? "authorizations" : "rules");
  };
  await b.click("[data-bar-you]");
  await b.click('#mw-account-menu [data-directory-open="settings"]');
  await b.click('[data-directory-panel=settings] [data-settings-section=authorizations]');
  await permissions("settings");
  await b.click(project);
  await permissions("project-settings");
  await b.click(global);
  await permissions("settings");
  await b.click('[data-directory-panel=settings] [data-settings-section=memory]');
  await visible("[data-work-surface=settings] [data-settings-panel=memory]");
  await b.click(project);
  await visible("[data-work-surface=project-settings] [data-settings-panel=memory]");
  await b.click('[data-directory-panel=project-settings] [data-settings-section=rules]');
  await permissions("project-settings");
  await b.click(global);
  await permissions("settings");
});

test("switching settings scope back while the kit loads keeps the requested page", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.click("[data-bar-you]");
  await b.click('#mw-account-menu [data-directory-open="settings"]');
  for (const section of ["characters", "kit"]) {
    await b.click(`[data-directory-panel=settings] [data-settings-section="${section}"]`);
    await b.waitFor(`document.querySelector('[data-work-surface=settings] [data-settings-panel="${section}"]')?.checkVisibility()`);
  }
  await b.evaluate(`(() => {
    const original = window.fetch;
    const gate = new Promise(resolve => { window.releaseKit = resolve; });
    window.fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname === "/projects/${b.projectId}/settings/kit" && url.searchParams.get("embed") === "1") {
        window.kitHeld = true;
        await gate;
      }
      return original(input, options);
    };
  })()`);
  await b.click('[data-plugin-section=settings] [data-directory-open=project-settings]');
  await b.waitFor("window.kitHeld && document.querySelector('[data-directory-panel=project-settings] [data-settings-section=kit][aria-current=page]')");
  await b.click('[data-plugin-section=project-settings] [data-directory-open=settings]');
  await b.waitFor("document.querySelector('[data-work-surface=settings] [data-settings-panel=kit]')?.checkVisibility()");
  await b.evaluate("window.releaseKit()");
  await b.waitFor("document.querySelector('[data-work-surface=project-settings] [data-settings-panel=kit]')");
  await b.settle();
  assert.equal(await b.evaluate("document.querySelector('[data-directory-panel=settings] [aria-current=page]')?.dataset.settingsSection"), "kit");
  assert.equal(await b.evaluate("document.querySelector('[data-work-surface=settings] [data-settings-panel=kit]')?.checkVisibility()"), true);
});

test("settings line up with the assistant input and leave room for the directory and side tools", sandboxTimeout, async t => {
  const b = await open(t, 1800, 960);
  if (!b) return;
  const current = "[data-settings-stage-body] > [data-settings-panel]:not([hidden])";
  const aligned = async (selector: string) => {
    await b.settle();
    const input = await b.box("[data-assistant-island]"), box = await b.box(selector);
    assert.ok(input.width > 0 && Math.abs(box.left - input.left) <= 1 && Math.abs(box.right - input.right) <= 1,
      `${selector} occupies ${box.left}–${box.right}, input occupies ${input.left}–${input.right}`);
  };
  await b.click("[data-bar-you]");
  await b.click('#mw-account-menu [data-directory-open="settings"]');
  await b.click('[data-directory-panel="settings"] [data-settings-section="models"]');
  // The provider card follows the input. Its choices share the inset column with the heading.
  const models = `${current}[data-settings-panel=models] .model-custom-track`;
  const cloud = `${models} .model-templates--cloud`;
  const checkChoices = async () => {
    const card = await b.box(models), heading = await b.box(`${models} .model-custom-head`), choices = await b.box(cloud);
    assert.ok(choices.width > 0 && choices.height > 0 && choices.left > card.left && choices.right < card.right,
      `model choices occupy ${choices.left}–${choices.right}, card occupies ${card.left}–${card.right}`);
    assert.ok(Math.abs(choices.left - heading.left) <= 1 && Math.abs(choices.right - heading.right) <= 1,
      `model choices occupy ${choices.left}–${choices.right}, heading occupies ${heading.left}–${heading.right}`);
  };
  await b.waitFor(`document.querySelector('${cloud}')?.checkVisibility()`);
  await aligned(models);
  await checkChoices();
  const desktop = await b.box(models);
  assert.ok(Math.abs(desktop.left - 560) <= 1 && Math.abs(desktop.right - 1240) <= 1);
  await b.click('[data-side-tools] [data-side-tool="plugin:system.shelf/side"]');
  await b.waitFor("document.body.dataset.sideOpen === 'true'");
  await aligned(models);
  await checkChoices();
  await b.setViewport(1024, 850);
  await b.settle();
  await checkChoices();
  const column = await b.box(models);
  assert.ok(column.width > 0 && column.left >= (await b.box("[data-plugin-stage]")).left);
  assert.ok(column.right <= (await b.box("[data-plugin-stage]")).right);
  await b.setViewport(1800, 960);
  await b.settle();
  if (await b.evaluate("document.body.dataset.sideOpen === 'true'")) await b.click('[data-side-tools] [data-side-tool="plugin:system.shelf/side"]');
  await b.click('[data-directory-panel="settings"] [data-settings-section="kit"]');
  await b.waitFor(`document.querySelector('${current}[data-settings-panel=kit]')?.checkVisibility()`);
  await b.settle();
  const wide = await b.box(`${current}[data-settings-panel=kit]`), input = await b.box("[data-assistant-island]");
  assert.ok(wide.width > input.width && Math.abs(wide.left + wide.right - input.left - input.right) <= 2);

  await b.click('[data-directory-panel="settings"] [data-settings-section="connections"]');
  const help = `${current}[data-settings-panel=connections] .mw-settings-help-btn`;
  await b.waitFor(`document.querySelector('${help}')?.checkVisibility()`);
  await b.setViewport(390, 850);
  await b.waitFor("!matchMedia('(pointer: coarse)').matches");
  await b.settle();
  assert.equal((await b.box(help)).height, 28, "a narrow window with a mouse keeps Help compact");
  await b.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, b.sessionId);
  await b.waitFor("matchMedia('(pointer: coarse)').matches");
  await b.settle();
  const target = await b.box(help);
  assert.ok(target.height >= 44 && target.width >= 44, "the connections help button retains a full touch target");
  assert.equal(await b.evaluate(`document.querySelector('${help}').clientHeight`), 28, "the visible outline stays compact");
  await b.command("Emulation.setTouchEmulationEnabled", { enabled: false }, b.sessionId);
  await b.setViewport(1800, 960);
  await b.settle();
  await b.click('[data-directory-panel="settings"] [data-settings-section="system.shelf"]');
  const shelf = await pluginFrameBrowser(t, b, "system.shelf:settings");
  await shelf.waitFor("document.querySelector('.mw-settings-section')?.checkVisibility()");
  await b.settle();
  const frame = await b.box(`${current} iframe`);
  const group = await shelf.evaluate<{ left: number; right: number }>("document.querySelector('.mw-settings-section').getBoundingClientRect().toJSON()");
  assert.ok(Math.abs(frame.left + group.left - input.left) <= 1 && Math.abs(frame.left + group.right - input.right) <= 1,
    "the plugin's own content lines up with the input inside the frame");

  await b.click('[data-plugin-section="settings"] [data-directory-open="project-settings"]');
  const general = `${current}[data-settings-panel=general] .mw-settings-section`;
  await b.waitFor(`document.querySelector('${general}')?.checkVisibility()`);
  await aligned(general);
  await b.setViewport(390, 850);
  await aligned(general);
});

test("narrow settings leave the page clear but still open the requested side tool", sandboxTimeout, async t => {
  const b = await open(t, 390, 840);
  if (!b) return;
  const panel = "document.querySelector('[data-side-panel]')";
  const files = "document.querySelector('[data-side-block=files]')";
  for (const surface of ["settings", "project-settings"]) {
    if (surface === "settings") {
      await b.click("[data-bar-you]");
      await b.click('#mw-account-menu [data-directory-open="settings"]');
    } else {
      await b.setViewport(1440, 900);
      await openSideTool(b, "discussion");
      await b.waitFor("document.querySelector('[data-side-block=discussion]')?.checkVisibility()");
      await b.setViewport(390, 840);
      await b.settle();
      await b.click('[data-bar-menu="projects"]');
      await b.click('[data-project-panel] [data-directory-open="project-settings"]');
    }
    await b.waitFor(`document.querySelector('[data-tab-workspace]')?.dataset.exclusive === '${surface}'`);
    await b.settle();
    assert.equal(await b.evaluate(`${panel}.hidden`), true, surface);
    if (await b.evaluate("document.querySelector('[data-workspace]').dataset.directory === 'over'")) {
      await b.key("Escape");
      await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
    }
    const current = "document.querySelector('[data-tab-workspace]').dataset.exclusive";
    assert.equal(await b.evaluate(current), surface, "Escape dismisses only the directory");
    await pressSideTool(b, "files");
    await b.settle();
    assert.equal(await b.evaluate(current), surface, "opening a tool keeps the settings behind it");
    assert.equal(await b.evaluate(`${files}?.checkVisibility() && document.querySelector('[data-side-tool=files]').ariaPressed === 'true'`), true, surface);
    await b.setViewport(412, 800);
    await b.settle();
    assert.equal(await b.evaluate(`${files}.checkVisibility()`), true, surface);
    await b.click("[data-side-block=files] [data-side-close]");
    await b.waitFor(`${panel}.hidden`);
    assert.equal(await b.evaluate(current), surface, "closing the tool returns to the same settings");
    await b.setViewport(390, 840);
  }
  await b.setViewport(1440, 900);
  await b.waitFor("document.querySelector('[data-side-block=discussion]')?.checkVisibility()");
});

test("a restored tool never covers the main editor on a narrow screen until explicitly opened", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(PAGES);
  const tool = "files";
  const visible = "document.querySelector('[data-side-block=files]')?.checkVisibility()";
  await pressSideTool(b, tool);
  await b.waitFor(visible);
  await b.click('[data-bar-menu="plugins"]');
  await b.key("Escape");
  await b.setViewport(390, 840);
  await b.settle();
  assert.equal(await b.evaluate("document.querySelector('[data-side-panel]').hidden"), true);
  await b.setViewport(1440, 900);
  await b.waitFor(visible);
  await b.setViewport(390, 840);
  await b.reloadPage();
  await b.waitFor(`document.querySelector('[data-work-surface="${PAGES}"]')?.checkVisibility()`);
  await b.settle();
  assert.equal(await b.evaluate("document.querySelector('[data-side-panel]').hidden"), true);
  await pressSideTool(b, tool);
  await b.waitFor(visible);
  await b.click("[data-side-block=files] [data-side-close]");
  await b.waitFor("document.querySelector('[data-side-panel]').hidden");
});

test("the 320px column leaves the tool strip alone and double-click restores the independent width", sandboxTimeout, async t => {
  const b = await open(t, 1440, 900, ["lingguang"]);
  if (!b) return;
  const divider = ".side-panel-divider";
  const files = '[data-side-tool="files"]';
  const measure = async () => {
    await b.settle();
    const buttons = await b.evaluate<{ left: number; right: number; more: boolean }[]>(`[...document.querySelectorAll('[data-side-tools] > button')]
      .filter(button => button.getClientRects().length).map(button => {
        const { left, right } = button.getBoundingClientRect();
        return { left, right, more: button.hasAttribute('data-side-more') };
      })`);
    const column = await b.box("[data-side-panel]");
    assert.equal(await b.evaluate("Number(document.querySelector('.side-panel-divider').getAttribute('aria-valuenow'))"), column.width || 320);
    assert.equal(column.width === 0, await b.evaluate("document.querySelector('[data-side-panel]').hidden"));
    return { column, first: buttons[0]!, last: buttons.at(-1)! };
  };
  const aligned = async () => {
    const { column, first, last } = await measure();
    assert.equal(column.width, 320);
    assert.ok(column.left < first.left);
    assert.equal(column.right, last.right);
    return { column, first, last };
  };
  const original = await measure();
  await b.click(files);
  const wide = await aligned();
  assert.deepEqual([wide.first, wide.last], [original.first, original.last]);
  await b.setViewport(800, 900);
  const narrow = await aligned();
  assert.equal(narrow.last.more, true, "More takes the last visible slot");
  assert.ok(narrow.last.right - narrow.first.left < wide.last.right - wide.first.left, "fewer tools fit");
  assert.equal(narrow.column.width, wide.column.width);
  const search = await b.box("[data-side-files-filter]");
  assert.ok(search.width >= 44 && search.left >= narrow.column.left && search.right <= narrow.column.right);

  await b.click(divider);
  await b.key("ArrowLeft");
  const chosen = narrow.column.width + 24;
  assert.equal((await measure()).column.width, chosen, "the first key step starts at the actual auto width");
  await b.setViewport(1440, 900);
  assert.equal((await measure()).column.width, chosen);
  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-side-body=files]')?.checkVisibility()");
  assert.equal((await measure()).column.width, chosen, "the manual width survives a reload");
  const handle = await b.box(divider);
  for (const clickCount of [1, 2]) for (const type of ["mousePressed", "mouseReleased"]) {
    await b.command("Input.dispatchMouseEvent", { type, x: handle.left + handle.width / 2, y: handle.top + handle.height / 2,
      button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount }, b.sessionId);
  }
  assert.equal((await aligned()).column.width, wide.column.width);
  await b.setViewport(800, 900);
  assert.equal((await aligned()).column.width, narrow.column.width);
});

test("narrow tools leave the browser address and discussion controls reachable", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1180, 900);
  const url = b.origin + "/locale?lang=ja&next=" + encodeURIComponent(`/projects/${b.projectId}/`);
  await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  await b.waitFor("document.querySelector('.side-tools-menu')");
  const tools = {
    browser: ["[data-browser-address]", "[data-browser-action=sites]", "[data-browser-action=give]"],
    discussion: ["[data-discussion-topics-toggle]", "[data-discussion-find]", "[data-side-block=discussion] [data-side-close]"],
  };
  for (const width of [1180, 800]) for (const [tool, controls] of Object.entries(tools)) {
    await b.setViewport(width, 900);
    await openSideTool(b, tool);
    await b.click(".side-panel-divider");
    await pressKey(b, "Home");
    assert.equal(await b.evaluate("document.querySelector('[data-side-panel]').getBoundingClientRect().width"), 209);
    await b.evaluate(settled);
    const clipped: string[] = await b.evaluate(`${JSON.stringify(controls)}.filter(selector => {
      const node = document.querySelector(selector), r = node.getBoundingClientRect();
      return r.width < (node.matches("input") ? 44 : 24) || !node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })`);
    assert.deepEqual(clipped, [], "controls within the column at " + width);
    if (tool !== "browser") continue;
    await b.click("[data-browser-address]");
    assert.equal(await b.evaluate("document.activeElement.matches('[data-browser-address]')"), true);
  }
});

test("a tab moved to the side has room for both an existing card and a new one", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!b) return;
  await b.setViewport(1440, 900);
  b.observePageClient(TODO, "window.uiForTest = host;");
  const child = await pluginFrameBrowser(t, b, TODO);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${TODO}` }, b.sessionId));
  await child.waitFor("window.uiForTest && uiForTest.scope.visible");
  // A missing request shows a real card with a retry button. No sending provider is needed.
  const ask = () => child.evaluate(`void (() => {
    const place = document.body.appendChild(document.createElement('div'));
    place.id = 'request'; place.style.cssText = 'position:fixed;left:6px;bottom:6px;width:calc(100vw - 12px)';
    uiForTest.sendCard(place, { action: 'letters.send', request_id: 'missing' }).catch(() => {});
  })()`);
  const retry = `document.querySelector('[data-send-area] [data-framed-control="again"]')?.checkVisibility()`;
  await openSideTool(b, "files");
  await b.click(".side-panel-divider");
  await pressKey(b, "Home");
  await pressSideTool(b, "files");
  await ask();
  await b.waitFor(retry);
  await moveTabToSide(b);
  await b.waitFor("document.querySelector('[data-side-pane-tab] iframe[data-plugin-frame]')?.checkVisibility()");
  const width = "document.querySelector('[data-side-panel]').getBoundingClientRect().width";
  const auto = 209;
  for (const existing of [true, false]) {
    if (!existing) await ask();
    await b.waitFor(width + " === 320 && " + retry);
    const handle = ".side-panel-divider";
    await b.click(handle);
    await pressKey(b, "ArrowRight");
    await child.evaluate("document.getElementById('request').remove()");
    await b.waitFor(width + " === " + auto + " && !document.querySelector('[data-send-area]')");
  }
});

test("tools switch in one full-height panel without moving the main tab or reloading the side document", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(PAGES);
  const tab = "[data-titlebar-tabs] .tab-item[aria-current]";
  const before = await b.box(tab);
  const tools = await b.evaluate<string[]>("[...document.querySelectorAll('[data-side-tool]:not([hidden])')].map(node => node.dataset.sideTool)");
  assert.ok(tools.length >= 4, tools.join());
  // Which named motions the page plays, from here and after the reload below. A driven browser keeps pages still
  // (craft-finish.ts); this one moves, as a person's does.
  const record = "Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }); window.motions = []; const play = Element.prototype.animate; Element.prototype.animate = function (frames, options) { if (options && options.id) window.motions.push(options.id); return play.call(this, frames, options); };";
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: record }, b.sessionId);
  await b.evaluate(record + " document.documentElement.removeAttribute('data-craft-still');");
  const open4 = tools.slice(0, 4);
  const selected = () => b.evaluate<string[]>("[...document.querySelectorAll('[data-side-block]:not([hidden])')].map(node => node.dataset.sideBlock)");
  for (const tool of open4) {
    await b.click(`[data-side-tool="${tool}"]`);
    await b.settle();
    assert.deepEqual(await selected(), [tool]);
    assert.deepEqual(await b.evaluate("[...document.querySelectorAll('[data-side-tool][aria-pressed=true]')].map(node => node.dataset.sideTool)"), [tool]);
    const block = await b.box(`[data-side-block="${tool}"]`);
    assert.equal(block.bottom, (await b.box("[data-side-panel]")).bottom);
    assert.ok(block.bottom <= (await b.box("[data-work-state]")).top);
  }
  assert.ok((await b.box("[data-tab-pane-body]")).right < (await b.box("[data-side-panel]")).left, "the work gave way");
  const column = await b.box("[data-side-panel]");
  assert.deepEqual(await b.box(tab), before, "opening the column leaves the selected tab in place");
  assert.equal(column.top, before.top, "the column starts at the top of the selected tab");
  assert.equal((await b.box("[data-side-block]:not([hidden])")).top, before.top);
  assert.ok((await b.box("[data-layout-open]")).right <= column.left, "the split key stands clear of them");
  assert.ok(await b.evaluate(`(() => { const r = document.querySelector('[data-side-block]:not([hidden]) [data-side-switch]').getBoundingClientRect(); return document.elementFromPoint(r.left + 4, r.top + r.height / 2)?.closest('[data-side-block]') !== null; })()`), "the top strip leaves the first card to the pointer");
  assert.deepEqual(await b.evaluate("window.motions.filter(id => id === 'mw-give-way').length"), 1, "the sheet glided aside once, as the column came");

  const title = "[data-side-block]:not([hidden]) [data-side-switch]";
  await b.click(title);
  const menu = await b.box("[data-side-panel] [role=menu]:popover-open");
  const trigger = await b.box(title);
  assert.ok(menu.top >= trigger.bottom && menu.top <= trigger.bottom + 8);
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('[data-side-panel] [role=menuitemradio] svg')]
    .filter(icon => getComputedStyle(icon).visibility === 'visible').map(icon => icon.closest('button').ariaChecked)`), ["true"]);
  await b.key("ArrowDown");
  await b.key("Enter");
  await b.settle();
  assert.deepEqual(await selected(), [open4[2]]);
  await b.reloadPage();
  await b.waitFor(`document.querySelector('[data-side-block="${open4[2]}"]')?.checkVisibility()`);
  await b.settle();
  assert.deepEqual(await selected(), [open4[2]]);
  assert.deepEqual(await b.evaluate("window.motions.filter(id => id === 'mw-give-way')"), [], "the column restored without another animation");
  await b.click(`[data-side-tool="${open4[2]}"]`);
  await b.waitFor("document.querySelector('[data-side-panel]').hidden");
  assert.equal(await b.evaluate("document.body.dataset.sideOpen"), "false");
  assert.deepEqual(await b.evaluate("window.motions.filter(id => id === 'mw-give-way').length"), 1, "and glides back as the last block goes");
});

test("a block whose page comes late takes the focus only while the person is still where they asked for it", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(PAGES);
  const tools = await b.evaluate<{ key: string; src: string | null }[]>("[...document.querySelectorAll('[data-side-tool]:not([hidden])')].map(node => ({ key: node.dataset.sideTool, src: document.querySelector(`[data-side-block=\"${node.dataset.sideTool}\"] iframe[data-side-frame]`)?.dataset.src ?? null }))");
  const [first, second, third, fourth] = tools;
  assert.ok(first?.src && second && third && fourth, JSON.stringify(tools));
  // The first block's page is held back, as on a slow machine, until the person has opened others.
  let held = Promise.withResolvers<string>();
  t.after(b.on("Fetch.requestPaused", (event, session) => { if (session === b.sessionId) held.resolve(String(event.requestId)); }));
  await b.command("Fetch.enable", { patterns: [{ urlPattern: `*${new URL(first.src, b.origin).pathname}*`, resourceType: "Document" }] }, b.sessionId);
  const frame = `document.querySelector('[data-side-block="${first.key}"] iframe[data-side-frame]')`;
  const press = (key: string) => b.click(`[data-side-tool="${key}"]`);
  const arrive = async () => {
    await b.command("Fetch.continueRequest", { requestId: await held.promise }, b.sessionId);
    await b.waitFor(`'loaded' in ${frame}.dataset`);
    await b.settle();
  };
  await press(first.key);
  await press(second.key);
  await press(third.key);
  await arrive();
  assert.equal(await b.evaluate(`document.activeElement === ${frame}`), false, "the late page leaves the focus where the person went");
  await press(fourth.key);
  await b.settle();
  assert.deepEqual(await b.evaluate("[...document.querySelectorAll('[data-side-block]:not([hidden])')].map(node => node.dataset.sideBlock)"), [fourth.key], "coming late is not being touched");

  // Words being written stay in the input they were begun in; with nothing done meanwhile, the page takes the focus as it comes.
  await press(first.key);
  await press(first.key);
  for (const writing of [true, false]) {
    held = Promise.withResolvers();
    await b.reloadPage();
    await b.waitFor("document.querySelector('[data-side-panel]').hidden");
    await press(first.key);
    if (writing) await b.evaluate("document.querySelector('[data-assistant-composer] textarea').focus()");
    await arrive();
    assert.equal(await b.evaluate(`document.activeElement === ${frame}`), !writing);
    await press(first.key);
  }
});

test("opening a block or the directory keeps the page in front as it is", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  // Count the page's loads from before it opens: its first load can land after it shows, and only a second one is a reload.
  await b.evaluate("window.pageLoads = 0; document.addEventListener('load', event => { if (event.target.matches?.('[data-tab-panes] iframe')) window.pageLoads++; }, true)");
  await b.plugin(PAGES);
  await b.waitFor("window.pageLoads === 1");
  const tool = await b.evaluate<string>("document.querySelector('[data-side-tool]:not([hidden])').dataset.sideTool");
  await b.click(`[data-side-tool="${tool}"]`);
  await b.click("[data-directory-toggle]");
  await b.click('[data-layout-open]');
  await b.click('[data-layout-split="right"]');
  await b.settle();
  assert.equal(await b.evaluate("window.pageLoads"), 1);
});

test("writing in a page, the frame recedes until the focus leaves the page", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(PAGES);
  await b.click("[data-directory-toggle]");
  await b.row("Entry guide");
  const frame = "[data-tab-panes] [data-work-surface]:not([hidden]) iframe";
  await b.waitFor(`document.querySelector(${JSON.stringify(frame)})?.getClientRects().length > 0 && document.title.startsWith('Entry guide')`);
  await b.settle();
  // The tab has its name before the page has its text, and a press then is on an empty page: the words would go nowhere.
  const pages = await pluginFrameBrowser(t, b, PAGES);
  await pages.waitFor("document.querySelector('.ProseMirror')?.textContent.startsWith('Paragraph 1')");
  // Into the document's text, and a few words.
  const page = await b.box(frame);
  for (const type of ["mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, x: page.left + page.width / 2, y: page.top + page.height * .6, button: "left", clickCount: 1 }, b.sessionId);
  await b.waitFor(`document.activeElement === document.querySelector(${JSON.stringify(frame)})`);
  await b.command("Input.insertText", { text: "One more line. " }, b.sessionId);
  await b.waitFor("document.body.hasAttribute('data-writing')", 10_000);
  await b.settle();
  assert.equal(await b.evaluate("getComputedStyle(document.querySelector('.workbench-bar .mw-bar-circles')).opacity"), "0.4");
  assert.equal(await b.evaluate("getComputedStyle(document.querySelector('[data-assistant-composer]')).opacity"), "1", "the input stays as it is");
  // The focus going to the input ends it.
  await b.evaluate("document.querySelector('[data-assistant-composer] textarea').focus()");
  await b.waitFor("!document.body.hasAttribute('data-writing')");
});

test("when undo expires the current plugin tab keeps focus and Tab reaches its close button", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(TODO);
  await b.plugin(PAGES);
  await b.click(`[data-titlebar-tabs] [data-plugin="${PAGES}"] [data-tab-close]`);
  const current = `[data-titlebar-tabs] [data-plugin="${TODO}"][aria-current]`;
  const focused = `document.activeElement.matches('${current} .tab-item-trigger')`;
  // Closing now waits for the page to save. Check focus as soon as the close actually completes.
  await b.waitFor(`!document.querySelector('[data-titlebar-tabs] [data-plugin="${PAGES}"] [data-tab-close]')`);
  assert.ok(await b.evaluate(focused));
  assert.ok(await b.evaluate("document.querySelector('[data-tab-undo]')?.checkVisibility()"));
  await b.waitFor("!document.querySelector('[data-tab-undo]')");
  assert.ok(await b.evaluate(focused), "the selected tab is still focused after the undo button leaves");
  await b.key("Tab");
  assert.ok(await b.evaluate(`document.activeElement.matches('${current} [data-tab-close]')`));
});

for (const destination of ["settings cover", "collapsed group"] as const) {
  test(`when undo expires under keyboard focus, the ${destination} takes it back`, sandboxTimeout, async t => {
    const b = await open(t);
    if (!b) return;
    await b.plugin(TODO);
    await b.plugin(PAGES);
    await b.click("[data-directory-toggle]");
    await b.row("Entry guide");
    await b.waitFor("document.title.startsWith('Entry guide')");
    const group = `[data-titlebar-tabs] [data-plugin="${PAGES}"][data-tab-kind="plugin"] .tab-item-trigger`;
    const covered = destination === "settings cover";
    if (!covered) {
      await b.evaluate(`document.querySelector('${group}').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 20 }))`);
      await b.click("[data-tab-menu-action=toggle-plugin-group]");
      await b.waitFor(`document.querySelector('${group}').ariaExpanded === 'false'`);
    }
    await b.click(`[data-titlebar-tabs] [data-plugin="${TODO}"] [data-tab-close]`);
    if (covered) {
      await b.click('#mw-account-menu [data-directory-open="settings"]');
      await b.waitFor("document.querySelector('[data-cover-chip=settings] [data-cover-close]')?.checkVisibility()");
      await b.setViewport(390, 900);
    }
    await b.settle();
    const neighbor = covered ? "[data-cover-close]" : "[data-titlebar-tabs] [data-tab-add]";
    await b.evaluate(`document.querySelector('${neighbor}').focus()`);
    await b.key("Tab", covered ? 0 : 8);
    assert.ok(await b.evaluate("document.activeElement.matches('[data-tab-undo]')"));
    await b.waitFor("!document.querySelector('[data-tab-undo]')");
    const expected = covered ? "[data-cover-close]" : group;
    assert.ok(await b.evaluate(`document.activeElement.matches('${expected}') && document.activeElement.checkVisibility()`));
  });
}

test("a split stands in the top strip: each pane's tabs over its own sheet, clear of the keys at both ends", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(TODO);
  await b.plugin(PAGES);
  await b.click("[data-layout-open]");
  await b.click('[data-layout-split="right"]');
  await b.waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  await b.settle();
  const read = () => b.evaluate<{ strip: number; left: number; right: number; sheet: number; body: number; end: number }[]>(`[...document.querySelectorAll('[data-tab-pane]')].map(pane => {
    const strip = pane.querySelector('[data-tab-strip]').getBoundingClientRect(), sheet = pane.querySelector('[data-tab-pane-body]').getBoundingClientRect();
    const items = [...pane.querySelectorAll('.tab-item, .tab-add-button')].filter(node => node.getClientRects().length).map(node => node.getBoundingClientRect());
    return { strip: strip.top, left: Math.min(...items.map(r => r.left)), right: Math.max(...items.map(r => r.right)), sheet: sheet.left, body: sheet.top, end: sheet.right };
  }).sort((a, b) => a.sheet - b.sheet)`);
  const [left, right] = await read(), keys = await b.box(".workspace-history"), layout = await b.box("[data-layout-open]");
  assert.deepEqual([left!.strip, right!.strip], [0, 0]);
  assert.equal(left!.body, right!.body, "both sheets start on one line");
  assert.ok(left!.left >= keys.right, "the first pane's tabs start after the way back");
  assert.ok(left!.right <= right!.sheet, "and stay over their own sheet");
  assert.ok(Math.abs(right!.left - right!.sheet - 12) <= 1 && right!.right <= layout.left, "the second pane's start 12px in, so its icon stands over the page's first words, before the layout key");
  // The keys under the strip still take a press.
  await b.click("[data-directory-toggle]");
  assert.equal(await b.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "open");
  assert.equal(await b.evaluate("document.querySelectorAll('[data-directory-list] .mw-text-dir__group').length"), 2, "both panes' plugins are listed");
  // UXP-14: a real 600px pane beside another document with both rails open.
  await b.setViewport(1910, 940);
  await b.click('[data-side-tool="files"]');
  await b.waitFor("document.querySelector('[data-side-body=files]')?.checkVisibility()");
  await b.settle();
  const tab = await b.box("[data-tab-pane].is-focused .tab-item[aria-current]");
  const card = await b.box('[data-side-block="files"]');
  assert.equal(card.top, tab.top, "a single card lines up with the top row of split tabs");
  const title = await b.box('[data-side-block="files"] [data-side-switch]');
  assert.ok(Math.abs(title.top + title.height / 2 - tab.top - tab.height / 2) <= 1, "the card name and tab share a center line");
  const pages = await pluginFrameBrowser(t, b, PAGES);
  const todo = await pluginFrameBrowser(t, b, TODO);
  await todo.click("[data-todo-quick-input]");
  const draft = "Confirm chairs and lights";
  await b.command("Input.insertText", { text: draft }, b.sessionId);
  const sash = await b.box("[data-tab-sash]"), start = sash.left + sash.width / 2, y = sash.top + sash.height / 2;
  const pane = await b.box(`iframe[data-plugin-frame="${PAGES}"]`);
  const target = start + (pane.left < start ? 1 : -1) * (600 - pane.width);
  for (const [type, x] of [["mouseMoved", start], ["mousePressed", start], ["mouseMoved", (start + target) / 2], ["mouseMoved", target], ["mouseReleased", target]] as const) {
    await b.command("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 }, b.sessionId);
  }
  await b.settle();
  const width = await pages.evaluate<number>("innerWidth");
  assert.ok(Math.abs(width - 600) <= 1, `Pages at ${width}px after dragging from ${start} to ${target} (was ${pane.width})`);
  await pages.click("[data-pages-search]");
  await pages.waitFor("document.activeElement?.matches('[data-pages-search]')");
  await b.command("Input.insertText", { text: "agenda" }, b.sessionId);
  assert.equal(await pages.evaluate("document.querySelector('[data-pages-search]').value"), "agenda");
  for (const frame of [pages, todo]) assert.equal(await frame.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  assert.equal(await todo.evaluate("document.querySelector('[data-todo-quick-input]').value"), draft);
  const [a, z] = await read();
  assert.ok((await b.box("[data-directory-list]")).right <= a!.sheet + 1 && a!.end <= z!.sheet + 1);
  assert.ok(z!.end <= (await b.box("[data-side-body=files]")).left + 1);
  await b.click("[data-layout-open]");
  await b.click('[data-layout-action="turn"]');
  await b.waitFor("document.querySelectorAll('[data-tab-pane][data-at-top]').length === 1");
});

test("pages side by side or stacked are parted by space and one short line, and all go out at the bar at one height", sandboxTimeout, async t => {
  const b = await open(t, 1440, 1000);
  if (!b) return;
  await b.plugin(TODO);
  await b.plugin(PAGES);
  await b.click("[data-layout-open]");
  await b.click("[data-layout-split=right]");
  await b.waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  await b.settle();
  const bodies = async (): Promise<[Box, Box]> => {
    const found = await b.evaluate<Box[]>("[...document.querySelectorAll('[data-tab-pane-body]')].map(node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }).sort((a, z) => a.left - z.left)");
    return [found[0]!, found[1]!];
  };
  await b.click("[data-directory-toggle]");
  const feet = await b.evaluate<{ bottom: number; mask: string }[]>(`['[data-tab-pane-body] > [data-work-surface]:not([hidden])', '[data-directory-pane] > :not([hidden])'].flatMap(find => [...document.querySelectorAll(find)])
    .filter(node => node.checkVisibility()).map(node => ({ bottom: node.getBoundingClientRect().bottom, mask: getComputedStyle(node).maskImage }))`);
  assert.equal(feet.length, 3, "both pages and the directory");
  assert.ok(feet.every(foot => foot.bottom === feet[0]!.bottom && foot.mask === feet[0]!.mask && foot.mask.startsWith("linear-gradient")), `all go out alike: ${JSON.stringify(feet)}`);
  await b.click("[data-directory-toggle]");
  await b.settle();
  for (const theme of ["light", "dark"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await b.waitFor(`document.documentElement.dataset.resolvedTheme === "${theme}"`);
    const { data, width } = await pixels(b);
    const pixel = (x: number, y: number) => data[4 * (Math.floor(y) * width + Math.floor(x))]!;
    const [left, right] = await bodies();
    const gap: number = (left.right + right.left) / 2, bar: number = (await b.box("[data-bar-you]")).top, ground = pixel(gap, left.top + 4);
    assert.equal(right.left - left.right, 20, "20px of space between the two");
    // The input's own shadow reaches a little above the bar.
    const drawn: number[] = Array.from({ length: Math.floor(bar - 60 - left.top) }, (_, at) => left.top + at).filter(y => pixel(gap, y) !== ground);
    assert.equal(drawn.length, 56, `${theme}: one short line, ${drawn.length}px`);
    assert.equal(drawn.at(-1)! - drawn[0]!, 55, `${theme}: in one piece`);
    assert.equal(pixel(gap - 4, drawn[0]! + 20), ground, `${theme}: one pixel wide, with nothing beside it`);
  }
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }, b.sessionId);
  await b.click("[data-layout-open]");
  await b.click('[data-layout-action="turn"]');
  const upper = "[data-tab-pane][data-at-top]", lower = "[data-tab-pane]:not([data-at-top])";
  await b.waitFor(`document.querySelector('${lower} [data-tab-pane-body]')?.checkVisibility()`);
  await b.settle();
  const top = await b.box(upper + " [data-tab-pane-body]"), under = await b.box(lower), strip = await b.box(lower + " [data-tab-strip]");
  assert.ok(Math.abs(under.top - top.bottom - 20) <= 1, `the same space stands between them: ${top.bottom} to ${under.top}`);
  assert.ok(strip.top >= under.top && Math.abs(strip.left - under.left) <= 1, "the lower page starts with its own tabs");
  assert.ok(await b.evaluate("document.querySelector('[data-workspace]').scrollWidth <= innerWidth"), "the fade does not widen the workspace");

  // A formerly upper page now shares the bar's edge. Reopening the split returns the whole page to its own row.
  await b.click(upper + " .tab-item-trigger");
  await b.setViewport(460, 800);
  await b.settle();
  const content = upper + " [data-work-surface]:not([hidden])";
  assert.ok((await b.box(content)).bottom <= (await b.box("[data-bar-you]")).top, "the last line clears the bar");
  await b.setViewport(1440, 1000);
  await b.settle();
  assert.equal((await b.box(content)).bottom, top.bottom, "no space for the bar in the upper pane");

  // A 44px button can still be clipped by the lower strip or hand a touch to the sash.
  await b.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, b.sessionId);
  await b.waitFor("matchMedia('(pointer: coarse)').matches");
  await b.settle();
  assert.ok(await b.evaluate(`(() => {
    const close = document.querySelector('${lower} .tab-item.is-active .tab-item-close');
    const r = close.getBoundingClientRect();
    return r.height >= 44 && [r.top + 2, r.bottom - 2].every(y => close.contains(document.elementFromPoint(r.left + r.width / 2, y)));
  })()`), "the lower close button owns both touch edges");
});

test("beside an open block a split too narrow for its pages takes the directory's room, and gives it back", sandboxTimeout, async t => {
  // With the slimmer default column, 1300px can already fit two 400px pages and the directory.
  const b = await open(t, 1140, 900);
  if (!b) return;
  const directory = () => b.evaluate<string>("document.querySelector('[data-workspace]').dataset.directory");
  await b.plugin(TODO);
  await b.plugin(PAGES);
  await b.click("[data-directory-toggle]");
  await b.click('[data-side-tool="files"]');
  await b.waitFor("document.querySelector('[data-side-body=files]')?.checkVisibility()");
  assert.equal(await directory(), "open", "one page beside the block leaves room for the directory");
  await b.click("[data-layout-open]");
  await b.click('[data-layout-split="right"]');
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
  await b.click("[data-directory-toggle]");
  assert.equal(await directory(), "over", "it still opens, over the pages");
  await b.key("Escape");
  await b.click("[data-layout-open]");
  await b.click('[data-layout-action="turn"]');
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'open'");
  await b.click("[data-layout-open]");
  await b.click('[data-layout-action="turn"]');
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
  await b.click('[data-side-tool="files"]');
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'open'");
});

test("the project home opened beside the work comes back after a reload, with every tab and the split", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(TODO);
  await b.plugin(PAGES);
  await b.click("[data-directory-toggle]");
  await b.settle();
  // A lone pane's tabs stand in the title bar; side by side, each pane has its own strip.
  const read = () => b.evaluate<{ tabs: string[]; shown: string[] }[]>(`[...document.querySelectorAll('[data-tab-pane]')].map(pane => ({
    tabs: [...document.querySelectorAll('[data-titlebar-tabs][data-chrome-pane="' + pane.dataset.tabPane + '"] [data-tab-id], [data-tab-pane="' + pane.dataset.tabPane + '"] [data-tab-strip] [data-tab-id]')].map(tab => tab.dataset.tabId),
    shown: [...pane.querySelectorAll('[data-tab-pane-body] > [data-work-surface]')].filter(node => node.getClientRects().length).map(node => node.dataset.workSurface),
  }))`);
  const [before] = await read();
  assert.ok(before!.tabs.length >= 2, `two plugins are open: ${before!.tabs}`);
  const home = await b.box('[data-directory-list] [data-directory-place="home"]');
  for (const type of ["mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, x: home.left + home.width / 2, y: home.top + home.height / 2, button: "left", clickCount: 1, modifiers: 1 }, b.sessionId);
  await b.waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  await b.settle();
  const beside = [before!, { tabs: [], shown: ["home"] }];
  assert.deepEqual(await read(), beside, "the work keeps its tabs, and the home stands beside it with none");
  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-tab-pane]')");
  await b.settle();
  assert.deepEqual(await read(), beside);
});

test("a plugin's page opening the project home with an id leaves no home tab, so a reload keeps the tabs", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!b) return;
  b.observePageClient(TODO, "window.uiForTest = host;");
  const child = await pluginFrameBrowser(t, b, TODO);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${TODO}` }, b.sessionId));
  await child.waitFor("window.uiForTest");
  // At the home the title bar steps aside, so its tabs are read whether they show or not.
  const tabs = () => b.evaluate<string[]>("[...document.querySelectorAll('[data-titlebar-tabs] [data-tab-id]')].map(tab => tab.dataset.tabId)");
  const before = await tabs();
  assert.equal(before.length, 1, "Todo's own tab");
  await child.evaluate("uiForTest.openItem('home', 'any', 'Any')");
  await b.waitFor("document.querySelector('[data-tab-home][aria-current]')");
  assert.deepEqual(await tabs(), before, "the home shows without a tab of its own");
  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-tab-pane]')");
  assert.deepEqual(await tabs(), before);
});

test("the input and the round keys keep a full rim in both themes on desktop and phone", sandboxTimeout, async t => {
  const b = await open(t, 1280, 830);
  if (!b) return;
  await b.click("[data-directory-toggle]");
  await b.waitFor("document.querySelector('[data-directory=open] [data-work-state]')?.checkVisibility()");
  // Chromium softens a half-pixel rim that 1× WebKit can lose. At 2× we can sample
  // the outer half of the first CSS pixel independently from the inner half.
  const controls = ["[data-assistant-island]", "[data-bar-you]", "[data-bar-menu=projects]", "[data-bar-menu=plugins]", "[data-work-state]"];
  for (const viewport of [1280, 390]) {
    const phone = viewport === 390;
    await b.command("Emulation.setDeviceMetricsOverride", { width: viewport, height: 830, deviceScaleFactor: 2, mobile: phone }, b.sessionId);
    if (phone) await b.waitFor("document.querySelector('[data-directory=closed] [data-side-more]')?.checkVisibility()");
    for (const theme of ["dark", "light"]) {
      await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
      await b.waitFor(`document.documentElement.dataset.resolvedTheme === "${theme}"`);
      const { data, width } = await pixels(b);
      const read = (x: number, y: number) => data[4 * (y * width + x)]!;
      const sign = theme === "dark" ? 1 : -1;
      for (const selector of phone ? [...controls, "[data-side-more]"] : controls) {
        const box = await b.box(selector);
        const x = Math.round(box.left * 2), y = Math.round(box.top * 2);
        const midX = Math.round(box.left + box.right), midY = Math.round(box.top + box.bottom);
        assert.ok(sign * (read(midX, y - 2) - read(midX, y - 3)) > 4, `${viewport} ${theme} ${selector} top`);
        assert.ok(sign * (read(x - 2, midY) - read(x - 3, midY)) > 4, `${viewport} ${theme} ${selector} left`);
      }
    }
  }
});

test("the input is one row while the words fit, and the last line of a page is readable above the bar", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  const input = ".assistant-composer .mw-composer__input";
  const rest = await b.box(".mw-capsule");
  await b.click(input);
  await b.command("Input.insertText", { text: "Move the entry to the east gate" }, b.sessionId);
  await b.settle();
  assert.equal((await b.box(".mw-capsule")).height, rest.height, "a short sentence stays on the row");
  assert.ok(await b.evaluate(`(() => {
    const at = selector => document.querySelector('.work-line-slot ' + selector);
    const [clock, field, expand, add, send] = ['[data-work-state]', '[data-assistant-composer] textarea', '.work-expand', '[data-composer-add]', '[data-composer-send]'].map(at);
    const menu = document.querySelector('.mw-bar-circle:not([hidden])');
    const rect = el => el.getBoundingClientRect(), center = el => rect(el).top + rect(el).height / 2;
    return !at('[data-composer-more], .mw-composer__to') && rect(clock).width === rect(menu).width
      && getComputedStyle(clock).boxShadow === getComputedStyle(menu).boxShadow
      && Math.abs(rect(field).left - rect(clock).right - 12) < 1
      && [field, expand, add, send].every(el => Math.abs(center(el) - center(menu)) < 1)
      && [expand, add].every(el => rect(el).width === rect(menu).width && getComputedStyle(el).boxShadow === 'none')
      && send.innerText.trim() === '发送' && rect(send).height === rect(menu).height;
  })()`), "clock, draft and actions share the menu buttons' center line, with only send emphasized");
  // A sentence that fitted the desktop has to wrap when the same window becomes narrow.
  await b.setViewport(320, 800);
  await b.settle();
  assert.ok(await b.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(input)});
    const key = document.querySelector('.work-line-slot [data-composer-add]');
    const menu = document.querySelector('.mw-bar-circle:not([hidden])');
    return key.offsetWidth === menu.offsetWidth && document.activeElement === field
      && field.clientWidth >= 44 && field.scrollHeight <= field.clientHeight + 2;
  })()`), "the narrow field keeps its target and shows the entire draft");
  await b.setViewport(1440, 900);
  await b.settle();
  assert.equal((await b.box(".mw-capsule")).height, rest.height, "the draft fits back on one row");
  await b.command("Input.insertText", { text: " and tell the volunteers, the venue and everyone who signed up that the doors open at half past six" }, b.sessionId);
  await b.settle();
  const tall = await b.box(".mw-capsule");
  assert.ok(tall.height > rest.height + 20 && Math.abs(tall.bottom - rest.bottom) < 1, "longer words take rows above it; its foot stays");
  assert.equal(await b.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(input)})`), true);

  // Reading the line again is said by the circle, not by something put between the words and the keys.
  const keys = await b.box("[data-work-keys]");
  await b.evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-unreachable', { detail: {} }))");
  await b.waitFor("document.querySelector('[data-work-line]').hasAttribute('data-checking')");
  assert.equal((await b.box("[data-work-keys]")).width, keys.width);
  assert.match(await b.evaluate<string>("document.querySelector('[data-work-state]').ariaLabel"), /正在核对/u);
  await b.click("[data-work-state]");
  await b.waitFor("document.querySelector('[data-work-pop] [data-work-line-checking]')?.checkVisibility()");
  assert.equal(await b.evaluate("document.querySelector('[data-work-pop]').contains(document.activeElement)"), true);
  await b.key("Escape");
  assert.equal(await b.evaluate("document.querySelector('[data-work-pop]').hidden && document.activeElement === document.querySelector('[data-work-state]')"), true);

  // The page stops above the bar: only a narrow strip of the sheet fades, and it holds no line of text.
  await b.plugin(PAGES);
  const page = await b.box(`[data-tab-panes] [data-work-surface="${PAGES}"]`), bar = await b.box("[data-bar-you]");
  assert.ok(page.bottom <= bar.top, "the page ends above what stands in the bar");
  assert.ok(bar.top - page.bottom < 40, "and close to it");
});

test("the circles' panels open one at a time, by key too, and give the focus back", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  for (const id of ["projects", "plugins"]) {
    await b.click(`[data-bar-menu="${id}"]`);
    await b.settle();
    const panel = await b.box(`[data-bar-panel="${id}"]`), circle = await b.box(`[data-bar-menu="${id}"]`);
    assert.ok(panel.bottom <= circle.top && panel.top >= 0, "it rises from its circle, inside the window");
    assert.equal(await b.evaluate("document.querySelectorAll('[data-bar-panel]:not([hidden])').length"), 1);
    assert.equal(await b.evaluate(`document.querySelector('[data-bar-panel="${id}"]').contains(document.activeElement)`), true);
  }
  await b.key("Escape");
  await b.waitFor("!document.querySelector('[data-bar-panel]:not([hidden])')");
  assert.equal(await b.evaluate("document.activeElement?.dataset.barMenu"), "plugins");
  await b.click('[data-bar-menu="projects"]');
  const first = await b.focus();
  await b.key("ArrowDown");
  assert.notEqual(await b.focus(), first);
});

test("choosing a plugin keeps the next key in the workbench and releases a late panel read", sandboxTimeout, async t => {
  const b = await open(t, 1440, 900, ["risk"]);
  if (!b) return;
  await b.plugin(PAGES);
  await b.surfaceReady(PAGES);
  const home = "/api/host/surface-home";
  const held = Promise.withResolvers<string>();
  const released = Promise.withResolvers<{ status: number; refs: string[] }>();
  const off = b.on("Fetch.requestPaused", (event, session) => {
    if (session !== b.sessionId) return;
    const { postData } = event.request as { postData?: string };
    if (postData === "{}") {
      held.resolve(String(event.requestId));
      return;
    }
    const refs = postData && JSON.parse(postData).release_text;
    if (refs) released.resolve({ status: Number(event.responseStatusCode), refs });
    void b.command("Fetch.continueRequest", { requestId: event.requestId }, session);
  });
  await b.command("Fetch.enable", { patterns: [{ urlPattern: "*" + home, requestStage: "Response" }] }, b.sessionId);
  try {
    await b.click('[data-bar-menu="plugins"]');
    const requestId = await held.promise;
    const { body, base64Encoded } = await b.command<{ body: string; base64Encoded: boolean }>("Fetch.getResponseBody", { requestId }, b.sessionId);
    const result = JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString() : body);
    const refs: string[] = (result.surface_text ?? []).map((entry: { ref: string }) => entry.ref);
    assert.ok(refs.length, "the panel received text references it will not display");
    await b.click(`[data-bar-panel="plugins"] [data-plugin-id="${TODO}"]`);
    await b.waitFor(`document.querySelector('[data-bar-panel="plugins"]').hidden`);
    await b.command("Fetch.continueRequest", { requestId }, b.sessionId);
    await b.surfaceReady(TODO);
    await b.settle();
    assert.deepEqual(await released.promise, { status: 200, refs }, "the panel gave back every unused text reference");
    assert.equal(await b.evaluate("document.hasFocus() && document.activeElement !== document.body && document.activeElement.checkVisibility()"), true);
    await b.key("Tab");
    const visibleFocus = "document.hasFocus() && document.activeElement.matches(':focus-visible:not(body)') && document.activeElement.checkVisibility()";
    if (await b.evaluate(`document.activeElement.matches('iframe[data-plugin-frame="${TODO}"]')`)) {
      const todo = await pluginFrameBrowser(t, b, TODO);
      await todo.waitFor(visibleFocus);
    } else await b.waitFor(visibleFocus);

    // A warm page already has a frame. The circle only holds the focus out of the hidden panel; the page chosen takes it.
    await b.plugin(PAGES);
    await b.settle();
    await b.waitFor(`document.hasFocus() && document.activeElement.matches('iframe[data-plugin-frame="${PAGES}"]')`);
    await b.key("Tab");
    await b.waitFor("document.hasFocus() && document.activeElement !== document.body && document.activeElement.checkVisibility()");
  } finally {
    off();
    await b.command("Fetch.disable", {}, b.sessionId);
  }
});

test("opening a plugin beside the current page from search gives the keyboard back to the bar", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(PAGES);
  await b.surfaceReady(PAGES);
  const menu = 'button[data-bar-menu="plugins"]';
  await b.click(menu);
  await b.waitFor("document.activeElement.matches('input[type=search]')");
  const name = await b.evaluate<string>(`document.querySelector('[data-bar-panel="plugins"] button[data-plugin-id="${TODO}"]').textContent.trim()`);
  assert.ok(name);
  await b.command("Input.insertText", { text: name }, b.sessionId);
  await b.key("Enter", 1);
  await b.waitFor(`document.querySelector('${menu}').getAttribute('aria-expanded') === 'false'`);
  await b.surfaceReady(TODO);
  await b.settle();
  for (const id of [PAGES, TODO]) {
    assert.equal(await b.evaluate(`document.querySelector('iframe[data-plugin-frame="${id}"]')?.checkVisibility()`), true);
  }
  assert.equal(await b.evaluate(`document.hasFocus() && document.activeElement.matches('${menu}')`), true);
  await b.key("Enter");
  await b.waitFor("document.activeElement.matches('input[type=search]')");
  for (const key of ["ArrowDown", "Escape"]) {
    assert.equal(await b.evaluate(`(() => {
      const field = document.activeElement;
      const event = new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, keyCode: 229, bubbles: true, cancelable: true });
      return event.keyCode === 229 && field.dispatchEvent(event) && document.activeElement === field && field.checkVisibility();
    })()`), true, key + " stays with the input method");
  }
  await b.key("Escape");
  await b.waitFor(`document.activeElement.matches('${menu}')`);
});

test("the directory switch clears the native window buttons even in a narrow window", sandboxTimeout, async t => {
  const b = await open(t, 672, 660);
  if (!b) return;
  const toggle = "[data-directory-toggle]";
  assert.ok((await b.box(toggle)).left < 20, "a browser has no window buttons in the page");
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: "globalThis.molisWorkNativeDesktop = true" }, b.sessionId);
  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-titlebar-tabs] .tab-home')");
  for (const width of [1120, 760, 460, 761]) {
    await b.setViewport(width, 660);
    const button = await b.box(toggle);
    const home = await b.box("[data-titlebar-tabs] .tab-home");
    assert.ok(button.left >= 88, `${width}px: the switch starts at ${button.left}px, inside the window controls`);
    assert.ok(home.left >= button.right && home.width > 0, "the home tab follows the switch");
    assert.ok(Math.abs((button.top + button.bottom - home.top - home.bottom) / 2) <= 1, "the switch and tab share a center line");
  }
});

test("the focused split pane clears the native controls when it fills a narrow window", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: "globalThis.molisWorkNativeDesktop = true" }, b.sessionId);
  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-titlebar-tabs] .tab-home')");
  await b.plugin(TODO);
  await b.plugin(PAGES);
  await b.click("[data-layout-open]");
  await b.click('[data-layout-split="right"]');
  for (const side of ["right", "bottom"]) {
    if (side === "bottom") {
      await b.click("[data-layout-open]");
      await b.click('[data-layout-action="turn"]');
    }
    const pane = side === "right" ? "[data-tab-pane]:not([data-at-start])" : "[data-tab-pane]:not([data-at-top])";
    await b.waitFor(`document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelectorAll('${pane}').length === 1`);
    await b.click(pane + " .tab-item-trigger");
    await b.waitFor(`document.querySelector('${pane}.is-focused')`);
    await b.setViewport(460, 800);
    await b.settle();
    const toggle = await b.box("[data-directory-toggle]"), tab = await b.box(pane + " .tab-item");
    assert.ok(tab.width > 0 && tab.left >= toggle.right, `${side} pane overlaps the directory switch`);
    assert.ok(Math.abs((toggle.top + toggle.bottom - tab.top - tab.bottom) / 2) <= 1, `${side} pane has a different center line`);
    await b.click("[data-directory-toggle]");
    assert.equal(await b.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "over");
    await b.key("Escape");
    await b.setViewport(1440, 900);
    await b.settle();
  }
});

test("the focused split pane clears the directory switch in browser mode when it fills a narrow window", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  assert.equal(await b.evaluate("document.documentElement.hasAttribute('data-native-desktop')"), false, "running in browser mode");
  await b.plugin(TODO);
  await b.plugin(PAGES);
  await b.click("[data-layout-open]");
  await b.click('[data-layout-split="right"]');
  for (const side of ["right", "bottom"]) {
    if (side === "bottom") {
      await b.click("[data-layout-open]");
      await b.click('[data-layout-action="turn"]');
    }
    const pane = side === "right" ? "[data-tab-pane]:not([data-at-start])" : "[data-tab-pane]:not([data-at-top])";
    await b.waitFor(`document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelectorAll('${pane}').length === 1`);
    await b.click(pane + " .tab-item-trigger");
    await b.waitFor(`document.querySelector('${pane}.is-focused')`);
    await b.setViewport(460, 800);
    await b.settle();
    const toggle = await b.box("[data-directory-toggle]"), tab = await b.box(pane + " .tab-item");
    assert.ok(toggle.left < 20, `${side} pane stays in browser layout`);
    assert.ok(tab.width > 0 && tab.left >= toggle.right, `${side} pane overlaps the directory switch (${tab.left} < ${toggle.right})`);
    assert.ok(tab.left - toggle.right <= 8, `${side} pane aligns with browser phone padding (${tab.left} vs ${toggle.right})`);
    assert.ok(Math.abs((toggle.top + toggle.bottom - tab.top - tab.bottom) / 2) <= 1, `${side} pane has a different center line`);
    assert.equal(
      await b.evaluate(`(() => { const r = document.querySelector('[data-directory-toggle]').getBoundingClientRect(); return Boolean(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-directory-toggle]')); })()`),
      true,
      `${side} pane must not intercept clicks on the directory switch`,
    );
    await b.click("[data-directory-toggle]");
    assert.equal(await b.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "over");
    await b.key("Escape");
    await b.setViewport(1440, 900);
    await b.settle();
  }
});

test("zoom across the compact breakpoint remeasures the buttons after the header changes height", sandboxTimeout, async t => {
  const b = await open(t, 896, 660);
  if (!b) return;
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: `
    globalThis.molisWorkNativeDesktop = true;
    globalThis.__TAURI__ = { window: { getCurrentWindow: () => ({
      label: "main", isFullscreen: async () => false, onResized: async () => () => {},
      emitTo: async (target, event) => {
        if (target === "main" && event === "molis:titlebar-resized") {
          globalThis.remeasured = globalThis.molisWorkMeasureTitlebar();
        }
      },
    }) } };` }, b.sessionId);
  await b.reloadPage();
  await b.waitFor("document.querySelector('[data-titlebar-tabs] .tab-home')");
  // WebKit can apply the new page zoom before laying out the new CSS viewport.
  for (const [zoom, width] of [[1.5, 747], [1.25, 896]]) {
    await b.evaluate(`globalThis.remeasured = null; globalThis.molisWorkMeasureTitlebar(${zoom})`);
    await b.setViewport(width, 660);
    await b.settle();
    const button = await b.box("[data-directory-toggle]");
    const measurement = await b.evaluate<[number, number] | null>("globalThis.remeasured");
    assert.ok(measurement, "the completed layout asks the native window to measure again");
    const [height, scale] = measurement;
    assert.ok(Math.abs(height * scale / 2 - (button.top + button.bottom) * zoom / 2) <= 1);
  }
});

test("at every width the bar's parts keep clear of each other", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  for (const [width, height] of [[1440, 900], [1024, 768], [800, 700], [390, 844]] as const) {
    await b.setViewport(width, height);
    await b.settle();
    const parts = await b.evaluate<Record<string, Box>>(`(() => { const at = node => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
      return { circles: at(document.querySelector('.mw-bar-circles')), input: at(document.querySelector('.mw-capsule')), last: at([...document.querySelectorAll('.mw-bar-tool')].filter(node => node.getClientRects().length).at(-1)), first: at([...document.querySelectorAll('.mw-bar-tool')].find(node => node.getClientRects().length)) }; })()`);
    const { circles, input, first, last } = parts as { circles: Box; input: Box; first: Box; last: Box };
    const overlap = (a: Box, c: Box) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1;
    assert.ok(!overlap(circles, input) && !overlap(first, input) && !overlap(circles, first), `${width}: ${JSON.stringify(parts)}`);
    assert.ok(circles.left >= 0 && last.right <= width && input.bottom <= height, `${width}: inside the window`);
    assert.ok(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"), `${width}: nothing scrolls sideways`);
  }
});

test("an unfocused window delivers molis-work:select-item immediately, and aborted direct toasts do not mark elements failed", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(PAGES);
  await b.click("[data-directory-toggle]");
  await b.row("Entry guide");
  await b.waitFor("document.title.startsWith('Entry guide')");
  const pages = await pluginFrameBrowser(t, b, PAGES);
  await pages.waitFor("document.querySelector('.ProseMirror')?.textContent.startsWith('Paragraph 1')");

  // Simulate an unfocused top-level browser window: frame.focus() still makes document.activeElement === frame,
  // while document.hasFocus() is false in both parent and child.
  const thanksId = await b.evaluate<string>("document.querySelector('[data-directory-list] button[title=\"Thanks\"]')?.dataset.directoryRow || ''");
  assert.ok(thanksId, "directory lists Thanks item id");
  await b.evaluate("document.activeElement?.blur?.(); Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });");
  await pages.evaluate("Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });");

  await b.evaluate(`document.querySelector('[data-tab-panes] [data-work-surface="${PAGES}"]').dispatchEvent(new CustomEvent('molis-work:select-item', { detail: { itemId: ${JSON.stringify(thanksId)}, intent: 'open' } }))`);
  assert.equal(await b.evaluate(`document.activeElement === document.querySelector('[data-tab-panes] [data-work-surface="${PAGES}"] iframe')`), true, "focus handoff branch ran on unfocused window");
  await pages.waitFor("document.querySelector('[data-pages-title]')?.value === 'Thanks'");

  // Direct molisWorkRequest.toast calls inside the frame ignore AbortError without setting data-mw-state="failed".
  const toastStates = await pages.evaluate<{ afterAbort: { state: string | null; errorClass: boolean }; afterError: { state: string | null; errorClass: boolean } }>(`(() => {
    const el = document.createElement('div');
    document.body.append(el);
    try {
      molisWorkRequest.toast(el, new DOMException('cancelled', 'AbortError'));
      const afterAbort = { state: el.getAttribute('data-mw-state'), errorClass: el.classList.contains('is-error') };
      molisWorkRequest.toast(el, new Error('boom'));
      const afterError = { state: el.getAttribute('data-mw-state'), errorClass: el.classList.contains('is-error') };
      return { afterAbort, afterError };
    } finally {
      el.remove();
    }
  })()`);
  assert.deepEqual(toastStates.afterAbort, { state: null, errorClass: false });
  assert.deepEqual(toastStates.afterError, { state: "failed", errorClass: true });
});

import assert from "node:assert/strict";
import test from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_CATALOG, builtinPluginDirectory } from "@molis-ai/molis-work-app-workbench";
import { openBoardBrowser } from "./fixtures/board-browser.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

// Decision 70 / 113-2 Item #6 (User 2026-12-06): fast high-signal /__ui/catalog smoke E2E
// replacing the 17 redundant pure specimen E2Es with file-level shared Chrome reuse and zero sleeps >= 500ms.
// Locale reload & markup escaping stay verified by tests/board-locale-switch.e2e.test.ts (S-ui-text-markup).

const chrome = sharedGoalChrome();

const REQUIRED_SECTIONS = [
  "foundation",
  "conditions",
  "assistant",
  "connection-need",
  "service-connections",
  "presentation-forms",
  "subtask-conversation",
  "icon-counts",
  "sticky-detail",
  "environment",
] as const;

const CONNECTION_NEED_STAGES = [
  "ask",
  "assistant",
  "choose",
  "disabled",
  "expired",
  "key",
  "line",
  "other",
  "paste",
  "refused",
  "running",
  "unsupported",
] as const;

const NAV_SPECIMENS = [
  "tiers",
  "unfocused",
  "all-tabs",
  "undo",
  "solo",
  "plus",
  "marks",
  "side",
  "grow",
  "badge",
  "sheets",
  "layout",
  "titlebar",
] as const;

test("113-2 catalog smoke: /__ui/catalog renders all key chapters, tokens, themes, inventories and specimens without overflow or exceptions", { timeout: 120_000 }, async (t) => {
  const browser = await openBoardBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const exceptions: unknown[] = [];
  const stopErrors = browser.on("Runtime.exceptionThrown", (event) => exceptions.push(event));
  t.after(() => {
    stopErrors();
    if (exceptions.length) t.diagnostic(JSON.stringify(exceptions));
  });
  const { command, sessionId, evaluate, navigate, waitFor, origin } = browser;

  for (const [lang, width, theme] of [
    ["zh", 1440, "light"],
    ["en", 390, "dark"],
  ] as const) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width <= 420 }, sessionId);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=${lang}` }, sessionId));
    await waitFor(
      "document.readyState === 'complete' && !!document.querySelector('#presentation-plugin-declarations') && document.querySelectorAll('#subtask-conversation .mw-subtask').length === 9 && Boolean(globalThis.molisComposerProgram)",
      25_000,
    );

    const snapshot = await evaluate<{
      missingSections: string[];
      overflow: number;
      tokens: { quint: string; spring: string; paper: string; ink: string };
      connectionStages: string[];
      subtaskCount: number;
      subtaskStops: number;
      inventoryInteractive: boolean;
      inventoryRows: Array<{ id: string; name: string; status: string }>;
    }>(`(() => {
      const required = ${JSON.stringify(REQUIRED_SECTIONS)};
      const style = getComputedStyle(document.documentElement);
      const stages = [...new Set([...document.querySelectorAll('#connection-need [data-connection-need-specimen]')].map((el) => el.dataset.connectionNeedSpecimen))].sort();
      const invHeading = document.querySelector('#presentation-plugin-declarations');
      const invSection = invHeading.closest('section');
      const rows = [...invSection.querySelectorAll('.mw-items > .mw-item')].map((row) => ({
        id: row.dataset.presentationPluginId,
        name: row.querySelector('strong').innerText,
        status: row.querySelector('[data-slot=badge]').innerText,
      }));
      return {
        missingSections: required.filter((id) => !document.getElementById(id)),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        tokens: {
          quint: style.getPropertyValue('--ease-quint').trim(),
          spring: style.getPropertyValue('--ease-spring').trim(),
          paper: style.getPropertyValue('--paper').trim(),
          ink: style.getPropertyValue('--ink').trim(),
        },
        connectionStages: stages,
        subtaskCount: document.querySelectorAll('#subtask-conversation .mw-subtask').length,
        subtaskStops: document.querySelectorAll('#subtask-conversation .mw-subtask [data-subtask-action="stop"]').length,
        inventoryInteractive: Boolean(invSection.querySelector('button, a[href], [tabindex], [data-presentation-action]')),
        inventoryRows: rows,
      };
    })()`);

    assert.deepEqual(snapshot.missingSections, [], `${lang}/${width}/${theme}: all core catalog sections render`);
    assert.ok(snapshot.overflow <= 1, `${lang}/${width}/${theme}: no horizontal overflow (${snapshot.overflow}px)`);
    assert.ok(snapshot.tokens.quint.length > 0 && snapshot.tokens.spring.length > 0, `${lang}/${theme}: motion tokens resolve`);
    assert.ok(snapshot.tokens.paper.length > 0 && snapshot.tokens.ink.length > 0, `${lang}/${theme}: surface tokens resolve`);
    assert.deepEqual(snapshot.connectionStages, [...CONNECTION_NEED_STAGES], `${lang}: all 12 connection-need stages present`);
    assert.equal(snapshot.subtaskCount, 9, `${lang}: all 9 subtask conversation specimens present`);
    assert.equal(snapshot.subtaskStops, 4, `${lang}: active/waiting/failed subtask specimens show Stop`);
    assert.equal(snapshot.inventoryInteractive, false, `${lang}: presentation inventory stays non-interactive`);

    const directory = runWithLocale(lang, () => builtinPluginDirectory());
    const declaredWord = lang === "zh" ? "已声明" : "Declared";
    const missingWord = lang === "zh" ? "缺对象呈现" : "Missing object presentation";
    const expectedInventory = BUILTIN_PLUGIN_CATALOG.map(({ manifest }) => ({
      id: manifest.plugin_uuid,
      name: directory.find((entry) => entry.plugin_id === manifest.plugin_uuid)?.name ?? manifest.name,
      status: manifest.presentation && manifest.presentation.objects.length > 0 ? declaredWord : missingWord,
    }));
    assert.deepEqual(snapshot.inventoryRows, expectedInventory, `${lang}: built-in presentation inventory stays complete`);
  }

  assert.deepEqual(exceptions, [], "catalog pages load with zero uncaught runtime exceptions");
});

test("113-2 catalog smoke: interactive catalog controls (disclosure, media zoom, anchored menu, sticky detail, context toolbar, subtask IME)", { timeout: 120_000 }, async (t) => {
  const browser = await openBoardBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const exceptions: unknown[] = [];
  const stopErrors = browser.on("Runtime.exceptionThrown", (event) => exceptions.push(event));
  t.after(() => {
    stopErrors();
    if (exceptions.length) t.diagnostic(JSON.stringify(exceptions));
  });
  const { command, sessionId, evaluate, navigate, waitFor, origin } = browser;

  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=zh` }, sessionId));
  await waitFor(
    "document.readyState === 'complete' && !!document.querySelector('#sticky-detail') && document.querySelector('[data-catalog-media].mw-media-zoom')?.dataset.zoom === 'fit'",
    25_000,
  );

  // 1. Foundation collapsible disclosure
  await browser.click("#foundation [data-slot=collapsible] > summary");
  await waitFor("document.querySelector('#foundation [data-slot=collapsible]').open && document.querySelector('#foundation [data-slot=collapsible] .mw-collapsible__body').innerText.includes('DESIGN.md')", 10_000);

  // 2. Media zoom toggle (fit -> zoomed -> fit)
  await evaluate("document.querySelector('[data-catalog-media]').scrollIntoView({ block: 'center' }); document.querySelector('[data-catalog-media-zoom]').click()");
  await waitFor("document.querySelector('[data-catalog-media]').dataset.zoom === 'zoomed'", 10_000);
  await evaluate("document.querySelector('[data-catalog-media-zoom]').click()");
  await waitFor("document.querySelector('[data-catalog-media]').dataset.zoom === 'fit'", 10_000);

  // 3. Anchored popover menu keyboard flow (Enter -> ArrowDown -> Escape focus restore)
  await evaluate("(() => { const b = document.querySelector('#now-export-a-button'); b.scrollIntoView({ block: 'center' }); b.focus(); })()");
  for (const type of ["keyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, sessionId);
  }
  await waitFor("document.querySelector('#now-export-a').matches(':popover-open') && document.activeElement?.getAttribute('role') === 'menuitem'", 10_000);
  for (const type of ["keyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 }, sessionId);
  }
  assert.match(await evaluate<string>("document.activeElement?.textContent ?? ''"), /只导出你的提示词改写/);
  for (const type of ["keyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  }
  await waitFor("!document.querySelector('#now-export-a').matches(':popover-open') && document.activeElement?.id === 'now-export-a-button'", 10_000);

  // 4. Sticky list-detail specimen opens item and returns focus to row
  const openedTitle = await evaluate<string>(`(() => {
    const f = document.querySelector('[data-sticky-frame]');
    f.scrollTop = 0;
    const row = f.querySelector('[data-list-open="sticky-brief"]');
    row.focus(); row.click();
    return document.activeElement?.textContent?.trim() ?? '';
  })()`);
  assert.equal(openedTitle, "写作编辑的说明");
  await evaluate("document.querySelector('[data-sticky-frame] [data-list-panel]:not([hidden]) [data-list-up]').click()");
  assert.equal(await evaluate<string>("document.activeElement?.dataset.listOpen ?? ''"), "sticky-brief");

  // 5. Context toolbar appears on selection without stealing focus and closes on Escape
  await evaluate(`(() => {
    const text = document.querySelector('[data-ctx-demo-text]');
    text.scrollIntoView({ block: 'center', behavior: 'instant' });
    const range = document.createRange();
    range.setStart(text.firstChild, 4); range.setEnd(text.firstChild, 18);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  })()`);
  await waitFor("document.querySelector('.mw-ctx:not(.mw-ctx--static):not([hidden]):not([data-away])') !== null", 10_000);
  assert.equal(await evaluate<boolean>("document.activeElement?.closest('.mw-ctx') === null"), true, "context toolbar does not steal focus");
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '.', metaKey: true, bubbles: true }))`);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor("document.querySelector('.mw-ctx:not(.mw-ctx--static)').hidden === true", 10_000);

  // 6. Subtask board composer respects IME composition
  await evaluate("(() => { const root = document.querySelector('#subtask-conversation .mw-subtask'); root.scrollIntoView({ block: 'center' }); root.querySelector('textarea').focus(); })()");
  await command("Input.imeSetComposition", { text: "输入法候选", selectionStart: 5, selectionEnd: 5 }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, sessionId);
  assert.equal(await evaluate<number>("document.querySelector('#subtask-conversation .mw-subtask').querySelectorAll('[data-subtask-messages] article').length"), 2, "IME composition blocks submit");
  await command("Input.insertText", { text: "补充已确认" }, sessionId);
  for (const type of ["keyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 }, sessionId);
  }
  await waitFor("document.querySelector('#subtask-conversation .mw-subtask').querySelectorAll('[data-subtask-messages] article').length === 3", 10_000);

  assert.deepEqual(exceptions, [], "interactive catalog flows raise zero runtime exceptions");
});

test("113-2 catalog smoke: /__ui/catalog/navigation renders all 13 navigation specimens with accessible names and zero overflow", { timeout: 120_000 }, async (t) => {
  const browser = await openBoardBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const exceptions: unknown[] = [];
  const stopErrors = browser.on("Runtime.exceptionThrown", (event) => exceptions.push(event));
  t.after(() => {
    stopErrors();
    if (exceptions.length) t.diagnostic(JSON.stringify(exceptions));
  });
  const { command, sessionId, evaluate, navigate, waitFor, origin } = browser;

  for (const [lang, width] of [
    ["zh", 1440],
    ["en", 390],
  ] as const) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width <= 420 }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog/navigation?lang=${lang}` }, sessionId));
    await waitFor("document.readyState === 'complete' && !!document.querySelector('[data-nav-specimen=titlebar]')", 20_000);

    const nav = await evaluate<{
      specimens: string[];
      tablists: number;
      menus: number;
      unnamed: number;
      overflow: number;
    }>(`(() => {
      const name = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim();
      const lists = [...document.querySelectorAll('[role=tablist]')];
      const menus = [...document.querySelectorAll('[role=menu]')];
      const unnamed = [
        ...lists.filter((l) => !name(l) || !l.querySelector('[role=tab]')),
        ...[...document.querySelectorAll('[role=tab]')].filter((t) => !name(t) || !t.closest('[role=tablist]')),
        ...menus.filter((m) => !name(m) || !m.querySelector('[role=menuitem], [role=menuitemcheckbox]')),
        ...[...document.querySelectorAll('[role=menuitem]')].filter((i) => !name(i)),
        ...[...document.querySelectorAll('button')].filter((b) => !name(b)),
      ].length;
      return {
        specimens: [...document.querySelectorAll('[data-nav-specimen]')].map((s) => s.dataset.navSpecimen),
        tablists: lists.length,
        menus: menus.length,
        unnamed,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    })()`);

    assert.deepEqual(nav.specimens, [...NAV_SPECIMENS], `${lang}/${width}: all 13 navigation specimens render in order`);
    assert.ok(nav.tablists >= 14 && nav.menus >= 6, `${lang}/${width}: tablists (${nav.tablists}) & menus (${nav.menus}) present`);
    assert.equal(nav.unnamed, 0, `${lang}/${width}: every tablist, tab, menu, menuitem, and button has an accessible name`);
    assert.ok(nav.overflow <= 1, `${lang}/${width}: zero horizontal overflow (${nav.overflow}px)`);
  }

  assert.deepEqual(exceptions, [], "navigation catalog renders with zero uncaught runtime exceptions");
});

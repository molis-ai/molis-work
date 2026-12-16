import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser } from "./fixtures/board-browser.js";

// The frame specimen on the component board: what decision 101 promises a person, checked on the parts 91B-1 takes into the product.
test("the workbench frame opens its directory, its blocks and a task's record without covering or moving the sheet's words", { timeout: 90_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  await b.setViewport(1440, 900);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=workspace&lang=en` }, sessionId));
  await waitFor("document.readyState === 'complete' && document.querySelector('[data-ws-bench]')?.checkVisibility()");
  const bench = "[data-ws-bench]", shown = (selector: string) => evaluate<boolean>(`document.querySelector(${JSON.stringify(`${bench} ${selector}`)}).checkVisibility()`);
  const apart = () => evaluate<boolean>(`(() => {
    const boxes = [...document.querySelectorAll('${bench} :is([data-ws-sheet], [data-side-block], .mw-ws-dir)')].filter(e => e.checkVisibility()).map(e => e.getBoundingClientRect());
    return boxes.every((a, i) => boxes.every((b, j) => i === j || a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1));
  })()`);

  assert.equal(await shown(".mw-ws-dir"), false, "the directory starts closed");
  await click(`${bench} [data-ws-directory]`);
  assert.equal(await shown(".mw-ws-dir"), true);
  assert.ok(await apart());

  // Two tools: two blocks, in the order they were opened, beside the sheet.
  await click(`${bench} [data-ws-tool=idea]`);
  await click(`${bench} [data-ws-tool=shelf]`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${bench} [data-side-block]')].filter(e => e.checkVisibility()).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(e => e.dataset.sideBlock)`), ["idea", "shelf"]);
  assert.ok(await apart());
  await click(`${bench} [data-side-block=idea] [data-side-fold]`);
  assert.equal(await shown("[data-side-block=idea] .mw-side-block__body"), false);
  await click(`${bench} [data-side-block=idea] [data-side-close]`);
  assert.equal(await evaluate(`document.querySelector('${bench} [data-ws-tool=idea]').getAttribute('aria-pressed')`), "false");
  await click(`${bench} [data-ws-tool=shelf]`);
  await click(`${bench} [data-ws-directory]`);

  // A task's record opens in a tab of its conversation; the board and the conversation stay where they were.
  await click(`${bench} [data-ws-page=talk][role=tab]`);
  const places = `JSON.stringify(['[data-ws-sheet=talk]', '[data-side-block=tasks]'].map(s => { const r = document.querySelector('${bench} ' + s).getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }))`;
  const before = await evaluate<string>(places);
  await click(`${bench} [data-task=reminder]`);
  assert.equal(await evaluate(`document.querySelector('${bench} [role=tab][aria-selected=true][data-record-tab]').dataset.recordTab`), "reminder");
  assert.equal(await shown("[data-ws-panel=reminder]"), true);
  assert.equal(await evaluate(`document.querySelector('${bench} [data-task=reminder]').getAttribute('aria-current')`), "true");
  await click(`${bench} [data-task=phones]`);
  assert.equal(await shown("[data-ws-panel=phones] pre"), true);
  assert.equal(await evaluate(places), before);
  // Closing the open record goes to the one before it; the path's first step goes back to the conversation.
  await click(`${bench} [data-ws-close=phones]`);
  assert.equal(await shown("[data-ws-panel=reminder]"), true);
  await click(`${bench} [data-ws-panel=reminder] .mw-record-path button`);
  assert.equal(await evaluate(`document.querySelector('${bench} [role=tab][aria-selected=true][data-record-tab]').dataset.recordTab`), "");
  assert.equal(await evaluate(`document.querySelectorAll('${bench} .mw-task-line[aria-current]').length`), 0);

  // Nothing spills sideways on a phone.
  await b.setViewport(390, 844);
  assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
  assert.ok(await evaluate(`(() => { const a = document.querySelector('${bench} .mw-bar-circles').getBoundingClientRect(), b = document.querySelector('${bench} .mw-bar-tools').getBoundingClientRect(); return a.right <= b.left; })()`), "the circles and the tools keep apart");
});

test("CUI-07 CUI-11: two editions, two claims from one edition and an unreadable attachment survive another task finishing", { timeout: 90_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  const key = async (name: "Enter" | "Escape") => {
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", {
      type, key: name, code: name, windowsVirtualKeyCode: name === "Enter" ? 13 : 27,
      ...(type === "keyDown" && name === "Enter" ? { text: "\r" } : {}),
    }, sessionId);
  };
  const touch = async (selector: string) => {
    const point = await evaluate<{ x: number; y: number }>(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const r = button.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] }, sessionId);
    await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sessionId);
  };
  const panel = ".mw-source-preview", second = '[data-quote="3"]', edition = '[data-weekly-list="0"]';
  for (const [width, lang] of [[1440, "zh"], [1024, "en"], [600, "ja"], [390, "en"], [320, "zh"]] as const) {
    const compact = width <= 600;
    await b.setViewport(width, 860, compact);
    await command("Emulation.setTouchEmulationEnabled", { enabled: compact }, sessionId);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: compact ? "reduce" : "no-preference" },
      { name: "prefers-color-scheme", value: compact ? "dark" : "light" }] }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=workspace&lang=${lang}#record-tabs` }, sessionId));
    await waitFor("document.querySelector('#record-tabs .mw-example-nav')?.checkVisibility()");
    await click('#record-tabs .mw-example-nav [data-move="1"]');
    await waitFor("document.querySelector('[data-weekly] [data-mw-source]')?.checkVisibility()");
    if (compact) await evaluate("document.documentElement.dataset.density = 'compact'");
    await evaluate("document.querySelector('[data-weekly]').scrollIntoView({block:'center',behavior:'instant'})");
    const push = compact ? touch : click;
    await push('.mw-weekly-sources summary');
    await waitFor("document.querySelector('.mw-weekly-sources').open");
    await push(edition);
    await waitFor(`document.activeElement.matches('[data-quote="1"]')`);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-weekly-main] [data-mw-highlight]')].map(n => n.nextElementSibling.dataset.quote)`), ["1", "3"]);
    await push(edition);
    await waitFor(`document.activeElement.matches('${second}')`);
    if (!compact) await key("Enter");
    else {
      assert.ok(await evaluate(`document.activeElement.offsetHeight >= 44 && document.activeElement.offsetWidth >= 44`));
      await touch(second);
    }
    await waitFor(`document.querySelector('${panel}[role=dialog] button:last-child')?.checkVisibility()`);
    const excerpt = await evaluate<string>(`document.querySelector('${panel} p').textContent`);
    assert.ok(excerpt && await evaluate(`document.querySelector('${panel} strong').textContent.includes('v2')`));
    await push(panel + " button:last-child");
    await waitFor("document.querySelector('[data-weekly] aside [data-mw-highlight]')?.checkVisibility()");
    assert.equal(await evaluate("document.querySelector('[data-weekly] aside [data-mw-highlight]').textContent"), excerpt);
    assert.ok(await evaluate("document.querySelector('[data-weekly-main] p[data-completed]').checkVisibility()"));
    if (compact) await touch("[data-weekly] aside button"); else await key("Escape");
    await waitFor(`document.activeElement.matches('${second}') && document.querySelector('[data-weekly] aside').hidden`);
    assert.ok(await evaluate(`(() => { const item=document.activeElement, area=item.closest('.mw-ws-record').getBoundingClientRect(), box=item.getBoundingClientRect();
      return box.top >= area.top && box.bottom <= area.bottom && item.closest('[data-weekly]').scrollWidth <= item.closest('[data-weekly]').clientWidth;
    })()`), `${width}px: the whole marker is back in view`);
    await push('.mw-weekly-chips [data-weekly-id="2"]');
    await waitFor(`document.querySelector('${panel} [data-problem]')?.checkVisibility()`);
    assert.equal(await evaluate(`document.querySelector('${panel} p').textContent`), await evaluate("document.querySelector('[data-weekly-main] [data-problem]').textContent"));
    assert.equal(await evaluate(`document.querySelector('${panel} button:last-child')`), null);
    await key("Escape");
  }
});

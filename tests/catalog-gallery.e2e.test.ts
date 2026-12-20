import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser } from "./fixtures/board-browser.js";

test("the selection bar follows the keyboard in the catalog and clearing returns to the selected row", { timeout: 60_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  await b.setViewport(1160, 840);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=lists&lang=zh#selection-bar` }, sessionId));
  const demo = "document.querySelector('#selection-bar [data-select-demo]')";
  const picked = () => evaluate<number>(`${demo}.querySelectorAll('[role=option][aria-selected=true]').length`);
  await waitFor(`${demo}?.checkVisibility()`);
  assert.equal(await picked(), 2);
  await click("#selection-bar [data-selection-clear]");
  assert.equal(await picked(), 0);
  assert.ok(await evaluate(`document.activeElement === ${demo}.querySelector('[role=option]')`));
  for (const type of ["rawKeyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, modifiers: 8, key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 }, sessionId);
  }
  assert.equal(await picked(), 2);
  await b.setViewport(390, 844);
  assert.equal(await evaluate(`${demo}.querySelector('[data-selection-count]').textContent`), "已选 2 项");
  await click("#selection-bar [data-selection-clear]");
  assert.ok(await evaluate(`${demo}.querySelector('[data-selection-bar]').hidden`));
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=lists&lang=ja#selection-bar` }, sessionId));
  await waitFor(`${demo}?.checkVisibility()`);
  const wide = "#selection-bar .mw-stage-demo__select--wide";
  assert.ok(await evaluate(`[...document.querySelectorAll('#selection-bar [data-select-demo]')].every(list => {
    const count = list.querySelector('[data-selection-count]');
    return count.clientWidth > 0 && count.scrollWidth <= count.clientWidth && list.scrollWidth <= list.clientWidth;
  })`));
  await click(`${wide} [data-selection-clear]`);
  assert.ok(await evaluate(`document.activeElement === document.querySelector('${wide} [role=option]')`));
  assert.equal(await picked(), 2);
});

test("scrolling over a framed specimen reaches the bottom of the board without trapping the wheel", { timeout: 60_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  await b.setViewport(1100, 580);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=workspace&lang=zh#bar` }, sessionId));
  const board = "document.querySelector('.mw-catalog')";
  const bar = "document.querySelector('#bar iframe')";
  const line = "document.querySelector('#work-line iframe')";
  const wheel = async (target: string, deltaY: number) => {
    const point = await evaluate<{ x: number; y: number }>(`(() => {
      const r = ${target}.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round((Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2) };
    })()`);
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY }, sessionId);
  };
  await waitFor(`document.readyState === "complete" && ${bar}.contentDocument?.querySelector("[data-catalog-bar]")`);
  await evaluate(`${board}.scrollTop = 0`);
  assert.ok(await evaluate(`${bar}.getBoundingClientRect().bottom > innerHeight`), "the bar starts below the fold");
  await wheel(bar, 400);
  await waitFor(`${bar}.getBoundingClientRect().bottom <= innerHeight`);
  await wheel(bar, -400);
  await waitFor(`${board}.scrollTop === 0`);

  await click("[data-topic=work-line]");
  const inner = `${line}.contentDocument.scrollingElement`;
  await waitFor(`${line}.contentDocument?.querySelector("[data-wl-board]") && ${inner}.scrollHeight > ${inner}.clientHeight`);
  await wheel(line, 180);
  await waitFor(`${inner}.scrollTop > 0`);
  assert.equal(await evaluate(`${board}.scrollTop`), 0);
  await evaluate(`${inner}.scrollTop = ${inner}.scrollHeight`);
  await wheel(line, 200);
  await waitFor(`${board}.scrollTop > 0`);
});

test("the gallery keeps references reachable and previews edits without changing the rest of the board", { timeout: 100_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  const open = async (query: string) => {
    await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?lang=zh&${query}` }, sessionId));
    await waitFor("document.readyState === 'complete' && document.querySelector('[data-gallery=topic]')");
  };
  const visible = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`;
  await b.setViewport(1160, 840);
  await open("chapter=patterns");
  assert.ok(await evaluate(visible("[data-arrival-wordmark]")));
  await click("[data-welcome-next]");
  await click(".mw-walkthrough .mw-file-group__head input");
  assert.ok(await evaluate("[...document.querySelectorAll('.mw-walkthrough .mw-file-row input')].every(input => input.checked)"));
  await click("[data-welcome-next]");
  assert.ok(await evaluate(visible(".mw-walkthrough .mw-brief")));
  await click("[data-expand-gallery]");
  assert.ok(await evaluate(visible("#arrival [data-primitive=wordmark] [data-arrival-wordmark]")));
  assert.ok(await evaluate(visible("#compose .mw-compose--split")));
  await click("[data-expand-gallery]");
  await click("[data-topic~=compare-adopt-bar]");
  await click("#compare-adopt-bar .mw-compare-adopt-bar__actions .mw-btn--primary");
  assert.equal(await evaluate(visible("#compare-adopt-bar .mw-versions article:first-child")), false);
  assert.ok(await evaluate(visible("#compare-adopt-bar .mw-versions article:last-child")));
  await click("#compare-adopt-bar .mw-version-result button");
  assert.ok(await evaluate(visible("#compare-adopt-bar article:first-child")));
  await click("[data-topic~=compose]");
  assert.ok(await evaluate(visible("#compose .mw-compose--split")));
  await click("#compose [data-move='1']");
  assert.equal(await evaluate(visible("#compose .mw-compose--split")), false);
  assert.ok(await evaluate(visible("#compose .mw-compose--toolbar")));
  await evaluate("history.back()");
  await waitFor(visible("#compare-adopt-bar article"));
  await evaluate("history.forward()");
  await waitFor(visible("#compose .mw-compose--toolbar"));

  await open("section=composition-settings");
  const font = "getComputedStyle(document.querySelector('.mw-paper-preview h3')).fontFamily";
  const before = await evaluate(font);
  await click("[data-choice=serif]");
  assert.notEqual(await evaluate(font), before);
  await open("chapter=controls#button");
  const radius = "getComputedStyle(document.querySelector('.mw-button-preview .mw-btn')).borderRadius";
  const oldRadius = await evaluate(radius);
  const ink = "getComputedStyle(document.querySelector('.mw-button-preview .mw-btn')).backgroundColor";
  const oldInk = await evaluate(ink);
  await click("[data-choice=indigo]");
  assert.notEqual(await evaluate(ink), oldInk);
  await click("[data-choice='24']");
  assert.equal(await evaluate(radius), "24px");
  await click("[data-local-reset]");
  assert.equal(await evaluate(radius), oldRadius);
  assert.equal(await evaluate(ink), oldInk);

  await b.setViewport(390, 844, true);
  await open("chapter=platform#install-sheet");
  const widths = `[...document.querySelectorAll('#install-sheet .install-sheet')].filter(el => el.checkVisibility()).map(el => el.style.width)`;
  assert.deepEqual(await evaluate(widths), ["375px"]);
  await click("#install-sheet .mw-example-width [value='560px']");
  assert.deepEqual(await evaluate(widths), ["560px"]);
  await click("#install-sheet [data-move='1']");
  assert.deepEqual(await evaluate(widths), ["375px"]);
  assert.equal(await evaluate("document.querySelector('.mw-catalog').scrollWidth > innerWidth"), false);
});

test("the work-line gallery keeps examples in place and exposes the full conversation on a phone", { timeout: 80_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  await b.setViewport(1020, 960);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=workspace&lang=zh#work-line` }, sessionId));
  const doc = "document.querySelector('#work-line iframe').contentDocument";
  const get = (selector: string) => `${doc}.querySelector(${JSON.stringify(selector)})`;
  const press = (selector: string) => evaluate(`${get(selector)}.click()`);
  const visible = (selector: string) => `${get(selector)}?.checkVisibility()`;
  await waitFor(`${get("[data-wl-board]")} && ${doc}.readyState === "complete"`);
  const notes = "[data-wl-specimen=wl-event] .mw-wls__note";
  assert.equal(await evaluate(visible(notes)), false);
  await click("[data-board-notes]");
  await waitFor(visible(notes));
  await click("[data-board-notes]");
  await press('#wl-stack-0 [data-decision-answer=approve]');
  assert.ok(await evaluate(visible("[data-wl-undo]")));
  await press("[data-wl-undo]");
  assert.ok(await evaluate(visible("#wl-stack-0 [data-decision-answer=reject]")));
  const decision = "#wl-event-card-1";
  await press("#wl-stack-0 [data-work-stack-open]");
  await press(decision + " [data-decision-answer=revise]");
  const note = get(decision + " [data-decision-note]");
  assert.equal(await evaluate(visible(decision + " [data-decision-answer=approve]")), false);
  assert.equal(await evaluate(`${get(decision + " [data-decision-send]")}.disabled`), true);
  await evaluate(`${note}.value = 'Check <B> & C'; ${note}.dispatchEvent(new Event("input"))`);
  await press(decision + " [data-decision-send]");
  assert.equal(await evaluate(`${get(decision + " [role=status] small")}.textContent`), "Check <B> & C");
  await press(decision + " [data-wl-undo]");
  assert.ok(await evaluate(visible(decision + " [data-decision-answer=approve]")));
  await press('[data-wl-specimen=wl-event] [data-wl-choice="1"]');
  assert.ok(await evaluate(visible("#wl-event-1 [data-state=wait]")));
  assert.equal(await evaluate(visible("#wl-event-0")), false);
  await click("[data-expand-gallery]");
  await waitFor(visible("#wl-event-0"));
  assert.ok(await evaluate(visible("#wl-event-1")));
  assert.ok(await evaluate(visible("#wl-dialog-4 [data-work-line-retry]")));
  await click("[data-expand-gallery]");
  await waitFor(`!${visible("#wl-event-0")}`);
  assert.ok(await evaluate(visible("#wl-event-1")), "compact view remembers the selected sample");

  const chips = `[...${doc}.querySelectorAll('.assistant-strip-chip')].filter(x => x.checkVisibility()).length`;
  await press(".assistant-strip-act");
  assert.equal(await evaluate(chips), 2);
  await press("[data-wl-restore]");
  assert.equal(await evaluate(chips), 3);
  const active = get("[data-wl-specimen=wl-line] [data-wl-example]:not([hidden]) .mw-composer__input");
  assert.ok(await evaluate(`${active}.clientWidth > 100`), "the line must leave space to type");
  await press('[aria-controls="wl-line-3"]');
  const page = get("#wl-line-3");
  const aligned = `(() => {
    const root = ${page}, rect = sel => root.querySelector(sel)?.getBoundingClientRect();
    const to = rect("[data-composer-receiver]"), hint = rect(".mw-composer-requirement"), box = rect(".mw-composer__box");
    const mode = rect(".mw-select-picker__trigger"), clock = rect("[data-work-state]");
    if (!to?.width || !hint?.width || !mode?.width || !clock?.width) return false;
    const chip = root.querySelector("[data-composer-receiver]").parentElement.getBoundingClientRect();
    return Math.abs(chip.top - hint.top) < 1 && Math.abs(chip.bottom - hint.bottom) < 1
      && chip.right < hint.left && hint.bottom < box.top && Math.abs(chip.left - box.left) < 1 && Math.abs(hint.right - box.right) < 1
      && Math.abs(mode.width - mode.height) < 1 && Math.abs(mode.height - clock.height) < 1
      && Math.abs(mode.top - clock.top) < 1 && clock.right < mode.left;
  })()`;
  await waitFor(aligned);
  const field = get("#wl-line-3 textarea");
  const described = `(${field}.getAttribute("aria-describedby") || "").split(" ").map(id => ${doc}.getElementById(id)?.textContent).join(" ")`;
  assert.match(await evaluate<string>(described), /这一次不改文件/u);
  assert.match(await evaluate<string>(described), /请先选择可用的模型/u);
  assert.equal(await evaluate(`${get("#wl-line-3 .mw-composer__choice > svg use")}.getAttribute("href")`), "#icon-message");
  await press("#wl-line-3 .mw-select-picker__trigger");
  const change = ".mw-select-picker__menu:popover-open [data-value=change]";
  await waitFor(visible(change));
  await press(change);
  await waitFor(`${get("#wl-line-3 .mw-composer__choice > svg use")}?.getAttribute("href") === "#icon-edit"`);
  assert.doesNotMatch(await evaluate<string>(described), /这一次不改文件/u);
  assert.match(await evaluate<string>(described), /请先选择可用的模型/u);
  await press('[data-wl-specimen=wl-dialog] [data-wl-choice="1"]');
  await waitFor(visible("#wl-dialog-1 [data-info-tab=done]"));
  await press("#wl-dialog-1 [data-info-tab=done]");
  assert.ok(await evaluate(visible("#wl-dialog-1 [data-work-lists-body] [data-work-lists-earlier]")));
  const next = "#wl-dialog-1 [data-info-tab=next]";
  const total = Number(await evaluate(`${get(next + " [data-n]")}.textContent`));
  await press(next);
  assert.ok(total > 0);
  assert.equal(await evaluate(`${get("#wl-dialog-1 [data-work-list-rows=next]")}.querySelectorAll(".work-list-item").length`), total);
  await press("#wl-dialog-1 [data-info-tab=info]");
  assert.ok(await evaluate(visible("#wl-dialog-1 .info-pane")));
  assert.equal(await evaluate(visible("#wl-dialog-1 [data-work-lists]")), false);

  await b.setViewport(320, 640, true);
  await waitFor(`${page}.clientWidth < 320 && ${aligned}`);
  await press("#wl-line-3 .mw-composer-requirement button");
  await waitFor(`!${get("#wl-line-3 .mw-composer-requirement")} && ${doc}.activeElement === ${field}`);
  assert.doesNotMatch(await evaluate<string>(described), /请先选择可用的模型/u);
  await press("#wl-line-3 [data-composer-receiver]");
  await waitFor(visible("#wl-dialog-3 .assistant-page-takes button"));
  await press('[data-wl-specimen=wl-dialog] [data-wl-choice="4"]');
  const dialog = get("#wl-dialog-4 .assistant-panel");
  const last = get("#wl-dialog-4 [data-task-open=t-notes]");
  await waitFor(`${dialog}.clientWidth < 320 && ${visible("#wl-dialog-4 [data-work-line-retry]")}`);
  assert.ok(await evaluate(`${last}.disabled && ${last}.getBoundingClientRect().bottom <= ${dialog}.getBoundingClientRect().bottom`),
    "disconnected tasks are readable through the end of the list even when the information column wraps below the thread");
  assert.ok(await evaluate(`${doc}.scrollingElement.scrollWidth <= ${doc}.scrollingElement.clientWidth`));
});

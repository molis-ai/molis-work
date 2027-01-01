import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { seedBoard } from "./fixtures/goal-application.js";
import { openBoardBrowser } from "./fixtures/board-browser.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
const openGallery = (t: TestContext) => openBoardBrowser(t, "empty", seedBoard, null, undefined, undefined, { chrome });

test("the role gallery shows the four source levels and the active choice at wide and narrow widths", { timeout: 60_000 }, async t => {
  const b = await openGallery(t);
  if (!b) return;
  const { evaluate, navigate, command, sessionId, waitFor, origin } = b;
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=feedback&lang=zh#source-ladder` }, sessionId));
  const root = "document.querySelector('#source-ladder')";
  await waitFor(`${root}?.querySelector('[data-current-example] .mw-source-ladder')?.checkVisibility()`);
  for (const width of [1440, 390]) {
    await b.setViewport(width, 844);
    const count = await evaluate<number>(`${root}.querySelector('select').options.length`);
    assert.ok(count > 1);
    for (let i = 0; i < count; i++) {
      await evaluate(`(() => {const select = ${root}.querySelector('select'); select.selectedIndex = ${i}; select.dispatchEvent(new Event('change', { bubbles: true }));})()`);
      const shown = await evaluate(`(() => {
        const example = ${root}.querySelector('[data-current-example]');
        const layers = [...example.querySelectorAll('.mw-source-ladder__layer')];
        const legible = el => el.checkVisibility() && el.clientWidth > 0 && el.innerText.trim().length > 0 &&
          el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + 1;
        return [example.dataset.example, layers.filter(layer => [...layer.children].every(legible)).length,
          layers.filter(layer => layer.getAttribute('aria-current') === 'true').length];
      })()`);
      assert.deepEqual(shown, [String(i), 4, 1], `example ${i} at ${width}px`);
    }
  }
});

test("UXP-05: a folded split list can be reopened on a narrow stage without losing the wide layout", { timeout: 60_000 }, async t => {
  const b = await openGallery(t);
  if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  await b.setViewport(1600, 960);
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=lists&lang=zh#list-stage` }, sessionId));
  const nextExample = '#list-stage .mw-example-nav button[data-move="1"]';
  await waitFor(`document.querySelector('${nextExample}')?.checkVisibility()`);
  await click(nextExample);
  const demo = "#list-stage [data-current-example] [data-stage-demo]";
  const get = (selector: string) => `document.querySelector(${JSON.stringify(demo + " " + selector)})`;
  const stage = get('[data-detail-mode="split"]');
  const sides = () => evaluate(`[${get("nav")}.checkVisibility(), ${get("[data-stage-demo-bar]")}.checkVisibility()]`);
  const chooseWidth = (px: number) => click(`${demo} [data-stage-demo-width="${px}"]`);
  await waitFor(`${stage}?.getBoundingClientRect().width >= 680`);
  assert.deepEqual(await sides(), [true, true]);
  await click(demo + " [data-stage-list-toggle]");
  assert.deepEqual(await sides(), [false, true]);
  await chooseWidth(420);
  await waitFor(`${stage}.getBoundingClientRect().width < 680`);
  await click(demo + " [data-stage-back]");
  assert.deepEqual(await sides(), [true, false]);
  assert.ok(await evaluate(`document.activeElement === ${get("[data-stage-demo-open]")}`));
  for (const type of ["rawKeyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, modifiers: 2, key: "\\", code: "Backslash", windowsVirtualKeyCode: 220 }, sessionId);
  }
  const next = "[data-stage-demo-open]:nth-child(2)";
  const title = await evaluate<string>(`${get(next)}.querySelector("strong").innerText`);
  await click(demo + " " + next);
  assert.deepEqual(await sides(), [false, true]);
  assert.equal(await evaluate(`${get("[data-stage-demo-bar] h1")}.innerText`), title);

  // Resize the demo like its drag handle does. The frame still measures 680px with borders.
  await evaluate(`${get("[data-stage-demo-frame]")}.style.inlineSize = "680px"`);
  await waitFor(`${stage}.getBoundingClientRect().width < 680 && ${get("[data-stage-demo-frame]")}.getBoundingClientRect().width >= 680`);
  await click(demo + " [data-stage-back]");
  assert.deepEqual(await sides(), [true, false]);
  assert.ok(await evaluate(`document.activeElement === ${get(next)}`));
  await chooseWidth(760);
  assert.deepEqual(await sides(), [false, true], "the wider stage is still folded");
  assert.equal(await evaluate(`${get("[data-stage-demo-bar] h1")}.innerText`), title);
  await click(demo + " [data-stage-back]");
  assert.deepEqual(await sides(), [true, true]);
  await chooseWidth(420);
  assert.deepEqual(await sides(), [true, false]);
  await chooseWidth(980);
  assert.deepEqual(await sides(), [true, true], "the wider stage stays open after unfolding");
});

test("the selection bar follows the keyboard in the catalog and clearing returns to the selected row", { timeout: 60_000 }, async t => {
  const b = await openGallery(t);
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
  const b = await openGallery(t);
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
  const b = await openGallery(t);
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
  assert.equal(await evaluate(visible("[data-welcome-next]")), false, "the files are the last step");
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
  const tag = "getComputedStyle(document.querySelector('.mw-paper-preview > div span + span')).backgroundColor";
  const initialTag = await evaluate(tag);
  await click("[data-choice=green]");
  assert.notEqual(await evaluate(tag), initialTag);
  await click("[data-choice=ink]");
  assert.equal(await evaluate(tag), initialTag);
  assert.notEqual(await evaluate(font), before, "resetting emphasis keeps the chosen typeface");
  await open("chapter=controls#button");
  const radius = "getComputedStyle(document.querySelector('.mw-button-preview .mw-btn')).borderRadius";
  const oldRadius = await evaluate(radius);
  for (const [width, touch] of [[390, false], [390, true], [1024, false]] as const) {
    await b.setViewport(width, 844, touch);
    await command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 }, sessionId);
    await waitFor(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    const widths = [];
    for (const size of ["small", "medium", "large"]) {
      await click(`#button [data-choice=${size}]`);
      const measures = await evaluate<number[][]>(`[...document.querySelectorAll('.mw-button-preview .mw-btn')].map(el =>
        [el.offsetWidth, el.offsetHeight, ${touch} ? el.clientHeight : el.offsetHeight])`);
      assert.equal(measures.length, 3);
      for (const [w, h, face] of measures) {
        assert.equal(face, 28, `${width}, ${size}, touch=${touch}`);
        if (touch) assert.ok(w! >= 44 && h! >= 44);
      }
      widths.push(measures[0]![0]!);
    }
    assert.ok(widths[2]! > widths[0]!, "changing side padding changes the label's room");
  }
  const ink = "getComputedStyle(document.querySelector('.mw-button-preview .mw-btn')).backgroundColor";
  const systemInk = "getComputedStyle(document.querySelector('#button .mw-catalog__specimens .mw-btn--primary')).backgroundColor";
  const oldInk = await evaluate(ink);
  assert.equal(oldInk, await evaluate(systemInk));
  await click("[data-choice=blueberry]");
  assert.notEqual(await evaluate(ink), oldInk);
  assert.equal(await evaluate(systemInk), oldInk, "trying a color leaves the standard buttons alone");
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
  const b = await openGallery(t);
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
  // What the person sets for the next words stands in the line over the box, between who they go to and what is missing; on a phone what is missing takes its place.
  const look = "[data-composer-control=look]", aligned = `(() => {
    const root = ${page}, rect = sel => root.querySelector(sel)?.getBoundingClientRect();
    const to = rect("[data-composer-receiver]"), hint = rect(".mw-composer-requirement"), box = rect(".mw-composer__box");
    const mode = rect(${JSON.stringify(look)}), clock = rect("[data-work-state]");
    if (!to?.width || !hint?.width || !clock?.width) return false;
    const chip = root.querySelector("[data-composer-receiver]").parentElement.getBoundingClientRect();
    return Math.abs(chip.top - hint.top) < 1 && Math.abs(chip.bottom - hint.bottom) < 1
      && chip.right < hint.left && hint.bottom < box.top && Math.abs(chip.left - box.left) < 1 && Math.abs(hint.right - box.right) < 1
      && clock.top > box.top && clock.bottom < box.bottom
      && (!mode.width || Math.abs(mode.top - chip.top) < 1 && chip.right < mode.left && mode.right < hint.left);
  })()`;
  await waitFor(aligned);
  const field = get("#wl-line-3 textarea");
  const described = `(${field}.getAttribute("aria-describedby") || "").split(" ").map(id => ${doc}.getElementById(id)?.textContent).join(" ")`;
  const pressed = `${get("#wl-line-3 " + look)}.getAttribute("aria-pressed")`;
  assert.equal(await evaluate(visible("#wl-line-3 " + look)), true);
  assert.equal(await evaluate(pressed), "true");
  await press("#wl-line-3 " + look);
  await waitFor(`${pressed} === "false"`);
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

test("the collaboration gallery keeps decision and context text readable on its tinted backgrounds", { timeout: 60_000 }, async t => {
  const b = await openGallery(t);
  if (!b) return;
  const { navigate, command, sessionId, origin, evaluate, waitFor, click } = b;
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=platform&lang=zh#collab` }, sessionId));
  await waitFor("document.querySelector('#collab .mw-example-nav select')?.checkVisibility()");
  for (const mode of ["light", "dark"]) {
    await click("[popovertarget=board-colors]");
    await click(`#board-colors [data-theme-option=${mode}]`);
    await waitFor(`document.documentElement.dataset.resolvedTheme === '${mode}'`);
    await click("[popovertarget=board-colors]");
    for (const target of [".mw-decision", ".mw-brought__note"]) {
      const ratio = await evaluate<number>(`(() => {
        const el = document.querySelector('#collab ${target}');
        const select = document.querySelector('#collab .mw-example-nav select');
        select.value = el.closest('[data-example]').dataset.example;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        if (!el.checkVisibility() || !el.innerText.trim()) throw new Error('Missing collaboration sample');
        const { color, backgroundColor } = getComputedStyle(el);
        const ctx = document.createElement('canvas').getContext('2d');
        const light = paint => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = paint;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
          if (alpha !== 255) throw new Error('Measure against the composited backdrop');
          const linear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          return 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
        };
        const a = light(color), b = light(backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      })()`);
      assert.ok(ratio >= 4.5, `${mode} ${target}: ${ratio}`);
    }
  }
});

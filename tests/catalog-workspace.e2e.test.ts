import assert from "node:assert/strict";
import test from "node:test";
import { pageText } from "./fixtures/page-text.js";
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

test("CUI-07: replay coalesces bursts, closes inline Markdown once and leaves the reader in control", { timeout: 90_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null); if (!b) return;
  const { evaluate, click, navigate, command, sessionId, waitFor, origin } = b;
  const show = async (section: string, sample: string) => {
    await waitFor(`document.querySelector('${section} .mw-example-nav select')`);
    await evaluate(`(() => {
      const example = document.querySelector('${sample}').closest("[data-example]");
      const select = document.querySelector('${section} .mw-example-nav select');
      select.value = example.dataset.example; select.dispatchEvent(new Event("change"));
      example.scrollIntoView({ block: "center", behavior: "instant" });
    })()`);
    await waitFor(`document.querySelector('${sample}').checkVisibility()`);
  };
  for (const [width, lang, blur] of [[1440, "zh", 2], [1024, "en", 6], [390, "ja", 2]] as const) {
    const reduced = width === 390;
    await b.setViewport(width, 860, reduced);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }] }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=motion&lang=${lang}#foundation` }, sessionId));
    const box = `[data-catalog-stream="${blur}"]`;
    await show("#foundation", box);
    const replay = "#foundation [data-current-example] [data-catalog-replay]";
    assert.ok(await evaluate(`document.querySelector('${replay}')?.checkVisibility()`), "replay belongs to the visible specimen");
    await evaluate(`(() => {
      const box = document.querySelector('${box}'), stream = window.molisStreamText;
      const seen = window.revealProof = { calls: 0, bursts: 0, paints: 0, waves: false, closures: {} };
      let calls = 0, before = "";
      window.molisStreamText = (where, html, options) => {
        if (where === box && html) {
          seen.calls++;
          if (++calls === 1) queueMicrotask(() => { calls = 0; });
          else seen.bursts++;
        }
        return stream(where, html, options);
      };
      const watch = new MutationObserver(() => {
        if (before !== box.textContent) seen.paints++;
        seen.waves ||= !!box.querySelector(".mw-fresh");
        for (const tag of ["strong", "code", "a"]) {
          const node = box.querySelector(tag);
          if (node) seen.closures[tag] ??= before.includes(node.textContent) && !node.querySelector(".mw-fresh");
        }
        before = box.textContent;
      });
      document.querySelector('${replay}').addEventListener("click", () => watch.observe(box,
        { childList: true, subtree: true, characterData: true }), { once: true, capture: true });
    })()`);
    await click(replay);
    await waitFor("Object.keys(revealProof.closures).length === 3");
    const proof = await evaluate<{ calls: number; bursts: number; paints: number; waves: boolean; closures: object }>("revealProof");
    assert.ok(proof.bursts > 0 && proof.paints > 1 && proof.paints < proof.calls);
    assert.deepEqual(proof.closures, { strong: true, code: true, a: true }, "the letters were already visible without replaying their reveal");
    assert.equal(proof.waves, !reduced);
  }

  const log = "document.querySelector('[data-catalog-follow]')";
  await show("#foundation", "[data-catalog-follow]");
  await waitFor(`${log}.scrollTop > 0`);
  await evaluate(`${log}.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 })); ${log}.scrollTop = 0`);
  const count = await evaluate<number>(`${log}.childElementCount`);
  await waitFor(`${log}.childElementCount > ${count} && document.querySelector('[data-catalog-latest]').checkVisibility()`);
  assert.equal(await evaluate(`${log}.scrollTop`), 0);
  await click("[data-catalog-latest]");
  await waitFor(`${log}.scrollHeight - ${log}.clientHeight - ${log}.scrollTop <= 1 && document.querySelector('[data-catalog-latest]').hidden`);

  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=feedback&lang=zh#platform-feedback` }, sessionId));
  await show("#platform-feedback", "[data-fb-autosave-input]");
  const draft = " · 展览清单 442";
  const value = "document.querySelector('[data-fb-autosave-input]').value";
  const status = "document.querySelector('[data-fb-autosave-status]')";
  const retry = "document.querySelector('[data-fb-autosave-retry]')";
  await click("[data-fb-autosave-fail]");
  await click("[data-fb-autosave-input]");
  await command("Input.insertText", { text: draft }, sessionId);
  const edited = await evaluate<string>(value);
  assert.ok(edited.includes(draft));
  await waitFor(`${retry}.checkVisibility() && ${status}.dataset.autosaveState === 'error'`);
  assert.equal(await evaluate(value), edited);
  await click("[data-fb-autosave-fail]");
  await click("[data-fb-autosave-retry]");
  await waitFor(`${status}.dataset.autosaveState === 'saved' && !${retry}.checkVisibility()`);
  assert.equal(await evaluate(value), edited);

  await show("#platform-feedback", "[data-fb-ring-next]");
  await waitFor("document.querySelector('[data-fb-ring-demo] [data-ring-segments] path')");
  await evaluate("window.originalRing = document.querySelector('[data-fb-ring-demo] [data-ring-segments] path')");
  for (const [state, key] of [
    ["waiting", "workbench.catalog-board.ds.ring-state-waiting"], ["done", "workbench.catalog-board.ds.ring-state-done"],
    ["failed", "workbench.catalog-board.ds.ring-state-failed"], ["running", "workbench.catalog-board.ds.ring-state-running"],
  ]) {
    await click("[data-fb-ring-next]");
    await waitFor(`document.querySelector('[data-fb-ring-demo]').dataset.mwState === '${state}'`);
    assert.ok(await evaluate("originalRing.isConnected && originalRing.getAttribute('d').length > 0"));
    const label = await evaluate<string>("document.querySelector('[data-fb-ring-label]').innerText");
    assert.ok(label && label !== state);
    assert.equal(label, await evaluate(`globalThis.t.text('${key}')`), "the visible name follows the state in this language");
  }
});

test("The developer board draws the owners' row examples in the browser, including narrow and mixed-language views", { timeout: 90_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/__ui/catalog?section=plugin-rows&lang=zh" }, b.sessionId));
  await b.evaluate("document.querySelector('[data-rows-frame]').scrollIntoView({block:'center',behavior:'instant'})");
  const rows = "document.querySelector('[data-rows-frame]')?.contentDocument";
  const choose = async (name: string, value: string) => {
    const button = `[data-rows-params] [data-cond-param="${name}"][data-cond-value="${value}"]`;
    await b.evaluate(`document.querySelector('${button}').scrollIntoView({block:'center',behavior:'instant'})`);
    await b.click(button);
  };
  const shown = async (lang: "zh" | "en" | "ja", sample: string) => {
    const read = pageText(lang, "coding", "diff", "shelf");
    const label = read("coding.board.sessions");
    await b.waitFor(`${rows}?.querySelector('[data-board-specimen=coding-sessions]')?.innerText.includes(${JSON.stringify(label)})
      && ${rows}.querySelector('[data-shelf-item=board-photo] .shelf-name')?.textContent === ${JSON.stringify(sample)}`, 15_000);
    assert.deepEqual(await b.evaluate(`(() => {
      const doc = ${rows}, count = selector => [...doc.querySelectorAll(selector)].filter(e => e.checkVisibility()).length;
      return [count('[data-coding-session]'), count('[data-shelf-item]'), count('[data-shelf-item].is-failed'),
        doc.querySelector('[data-board-specimen=shelf-media] figcaption')?.innerText.includes(${JSON.stringify(read("shelf.board-specimens.media-rows-image-video-audio-failed-result"))}),
        [...doc.querySelectorAll('[data-board-specimen=coding-sessions] .mw-rails__label')].map(label => label.firstChild.textContent)[1], count('[data-change-index]'), doc.querySelector('.mw-diff-rows')?.innerText.includes('readCookie'),
        doc.querySelector('[data-board-specimen=diff-files] figcaption')?.innerText.includes(${JSON.stringify(read("diff.board.files"))}), doc.body.innerText.includes(${JSON.stringify(read("common.text.unavailable"))})];
    })()`), [7, 5, 1, true, read("coding.home.under-way"), 3, true, true, false]);
  };
  await shown("zh", "白板照片.png");
  await choose("lang", "en");
  await shown("en", "白板照片.png");
  await choose("text", "mixed");
  await shown("en", "白板 photo.png");
  await choose("lang", "ja");
  await shown("ja", "白板 photo.png");
  for (const width of [420, 360, 760]) {
    await choose("width", String(width));
    await b.waitFor(`${rows}.defaultView.innerWidth === ${width}`);
    assert.ok(await b.evaluate(`${rows}.documentElement.scrollWidth <= ${width}`));
    await shown("ja", "白板 photo.png");
  }
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/__ui/catalog/conditions?part=reply&lang=ja" }, b.sessionId));
  await b.click("[data-cond-replay]");
  await b.waitFor("document.querySelector('[data-cond-state=writing]') && !document.querySelector('[data-cond-stop]').disabled");
  await b.click("[data-cond-stop]");
  await b.waitFor("document.querySelector('[data-cond-state=stopped]') && document.querySelector('[data-cond-stop]').disabled");
});

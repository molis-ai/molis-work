import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { markNativeWindow } from "./fixtures/native-window.js";

/** 全部项目 in the first place's list (§4「底栏第十三版」第 1 条). */
const MANAGE = "[data-top-corner-list] .top-corner-manage:not([data-corner-new])";

test("Manage projects leaves a Coding session and returns from a responsive directory", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded");
  if (!browser) return;
  // The journey is about the desktop directory; the CI browser starts at 780px, where the directory sidebar is hidden.
  await browser.setViewport(1440, 900);
  const child = await pluginFrameBrowser(t,browser,"coding");
  const { origin, projectId, command, sessionId, navigate, evaluate, click, waitFor } = browser;
  for (const desktop of [false, true]) {
    if (desktop) await markNativeWindow(command, sessionId); // the mark cannot be removed, so the browser pass goes first
    await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
    await waitFor("document.body.classList.contains('immersive-workbench') && !!document.querySelector('[data-plugin-strip]')", 30_000);
    // The strip and its current surface are server-rendered, and a press that lands before the client has taken over the page does
    // nothing; on a loaded machine that can be a while, so the press is repeated, as a person would, until Coding is current.
    for (const deadline = Date.now() + 30_000; ;) {
      await click('[data-plugin-strip] [data-plugin-id="coding"]');
      try { await waitFor("document.body.dataset.desktopSurface === 'coding' && document.querySelector('[data-plugin-picker-popover]')?.hidden !== false", 3_000); break; }
      catch (error) { if (Date.now() > deadline) throw error; }
    }
    await child.click('[data-coding-new]');
    // Wait for `create()` to finish opening and persisting the Coding session tab (`coding:item:<id>`): on the second pass
    // (`desktop = true`), clicking Coding in the strip switches back to the `plugin:coding` view tab while leaving the prior
    // row's `aria-current="true"` in the DOM, so waiting only on `aria-current` could navigate to `/` before `host.openItem()`
    // persists the session tab (aborting `GET /sessions/<id>?window=1` and returning to `plugin:coding` instead of the session).
    await waitFor("!!document.querySelector('[data-work-surface=\"coding\"]')?.dataset.paneKey?.startsWith('coding:item:')");
    await child.waitFor("!!document.querySelector('[data-coding-workbench][data-coding-detail=\"true\"]') && !!document.querySelector('[data-coding-session][aria-current=\"true\"]') && ![...document.querySelectorAll('[data-coding-new]')].some(button => button.disabled)");
    const codingSessionId = await child.evaluate<string>("document.querySelector('[data-coding-session][aria-current=\"true\"]').dataset.codingSession");
    await waitFor("document.querySelector('[data-work-surface=\"coding\"]')?.dataset.paneKey === " + JSON.stringify("coding:item:" + codingSessionId));
    t.diagnostic("Coding session ready, desktop=" + desktop);
    // 全部项目 closes the first place's projects (POLISH-05 as rewritten: from 960px the right end has no project).
    const href = await evaluate<string>(`document.querySelector('${MANAGE}').getAttribute('href')`);
    assert.equal(href, "/");
    await navigate(() => click(MANAGE));
    t.diagnostic("manage projects navigated, desktop=" + desktop);
    await waitFor("document.body.classList.contains('arrival-page') && !!document.querySelector('.chooser-dir [role=option]')");
    assert.equal(await evaluate("location.pathname"), "/");
    assert.equal(await evaluate("new URLSearchParams(location.search).get('desktop')"), null);
    assert.equal(await evaluate("document.documentElement.dataset.nativeDesktop ?? null"), desktop ? "true" : null);
    // The project just left is the one the chooser has ready: its row is selected and its way in is the bar's.
    assert.equal(await evaluate("document.querySelector('.chooser-dir [aria-selected=true]')?.dataset.id"), projectId);
    await click("#chooser-q");
    await command("Input.insertText", { text: "no-match-12345" }, sessionId);
    await waitFor("!!document.querySelector('#chooser-detail .brief-none')");
    assert.equal(await evaluate("document.querySelectorAll('.chooser-dir [role=option]:not([hidden])').length"), 0);
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await waitFor("document.getElementById('chooser-q').value === ''");
    await waitFor("document.querySelector('.chooser-dir [aria-selected=true]')?.dataset.id === " + JSON.stringify(projectId));
    t.diagnostic("search responsive, desktop=" + desktop);
    await navigate(() => click(".arrival-bar [data-act=enter]"));
    await waitFor("document.body.dataset.desktopSurface === 'coding'", 30_000);
    await child.waitFor("!!document.querySelector('[data-coding-session][aria-current=\"true\"]')");
    assert.equal(await child.evaluate("document.querySelector('[data-coding-session][aria-current=\"true\"]').dataset.codingSession"), codingSessionId);
    t.diagnostic("returned to project, desktop=" + desktop);
  }
});

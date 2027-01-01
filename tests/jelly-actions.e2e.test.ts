import assert from "node:assert/strict";
import test from "node:test";
import { addLocalDays } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { JELLY_PLUGIN_ID as id, jellyActions } from "@molis-ai/molis-work-plugin-jelly";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

test("Jelly changes calendar mode and restores a saved note after reopening the page", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { navigate, command, sessionId, projectId, origin } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  await browser.setViewport(1440, 900);
  const url = "/projects/" + projectId + "/?openPlugin=" + id;
  const open = (lang: string) => navigate(() => command("Page.navigate", { url: origin + "/locale?lang=" + lang + "&next=" + encodeURIComponent(url) }, sessionId));
  await open("en");
  await stage.waitFor("document.querySelector('[data-jelly-mode=month]')?.ariaPressed === 'true'");
  const palette = "[data-jelly-palette=uncategorized]";
  const openColors = async () => {
    await stage.waitFor(`document.querySelector('${palette} summary') !== null || document.querySelector('[data-jelly-day]') !== null`);
    await stage.click("#jelly-page-menu-button");
    await stage.waitFor("document.querySelector('[data-jelly-act=categories]')?.checkVisibility()");
    await stage.click("[data-jelly-act=categories]");
    await stage.waitFor(`document.querySelector('${palette} summary')?.checkVisibility()`);
    await stage.click(palette + " summary");
    await stage.waitFor(`document.querySelector('${palette} [data-jelly-colour=lilac]')?.checkVisibility()`);
  };
  await openColors();
  const colorRows = `(() => {
    const points = [...document.querySelectorAll('${palette} [data-jelly-colour]')];
    const rows = new Map();
    for (const p of points) {
      const y = Math.round(p.getBoundingClientRect().top);
      rows.set(y, (rows.get(y) || 0) + 1);
    }
    return [...rows.values()];
  })()`;
  assert.deepEqual(await stage.evaluate(colorRows), [8, 8, 8]);
  await browser.setViewport(600, 900);
  await stage.waitFor(`(${colorRows}).length === 4`);
  assert.deepEqual(await stage.evaluate(colorRows), [6, 6, 6, 6]);
  await browser.setViewport(1440, 900);
  await stage.waitFor(`(${colorRows}).length === 3`);
  await stage.click(palette + " [data-jelly-colour=lilac]");
  const chosen = `document.querySelector('${palette} [data-jelly-colour=lilac]')?.ariaPressed === 'true'`;
  await stage.waitFor(chosen);
  await stage.click("[data-jelly-act=close-categories]");
  await stage.click("[data-jelly-mode=week]");
  await stage.waitFor("document.querySelector('[data-jelly-mode=week]')?.ariaPressed === 'true'");
  assert.equal(await stage.evaluate("document.querySelector('[data-jelly-tab=notes]').textContent.trim()"), pageText("en", "jelly")("jelly.tab.notes"));
  await stage.click("[data-jelly-tab=notes]");
  await stage.waitFor("document.querySelector('[data-jelly-act=new-note]')?.checkVisibility()");
  await stage.click("[data-jelly-act=new-note]");
  await stage.waitFor("document.querySelector('[data-jelly-note-body]')?.checkVisibility()");
  await stage.click("[data-jelly-note-body]");
  const text = "Plan <b>one</b> & two\nand three<script>1</script>\n\n- [x] Book the hall\n  - Chairs\n\n3. Third\n\n| Drink |\n| --- |\n| Tea |";
  await stage.frameCommand("Input.insertText", { text });
  await stage.waitFor("document.querySelector('[data-jelly-note-status]')?.dataset.mwState === 'saved' && !!document.querySelector('[data-jelly-note]')");
  assert.equal(await stage.evaluate("document.querySelector('[data-jelly-note]').checkVisibility()"), false, "the list never sits beside the editor");
  await stage.click("[data-jelly-act=note-back]");
  await stage.waitFor("document.querySelector('[data-jelly-note]')?.checkVisibility() && !document.querySelector('[data-jelly-note-body]')");
  await stage.click("[data-jelly-tab=calendar]");
  await browser.click("[data-directory-toggle]");
  const search = `[data-dir-owner="${id}"] [data-dir-search]`;
  await browser.waitFor(`document.querySelector('${search}')?.checkVisibility()`);
  await browser.click(search);
  await command("Input.insertText", { text: "Chairs" }, sessionId);
  await browser.waitFor(`document.querySelector('[data-directory-plugin="${id}"][data-directory-row]')?.checkVisibility()`);
  await browser.click(`.mw-text-dir__group[data-directory-place="${id}"]`);
  await stage.waitFor("document.querySelector('[data-jelly-note-search]')?.value === 'Chairs' && document.querySelector('[data-jelly-note]')?.checkVisibility()");
  await browser.click("[data-directory-toggle]");
  await open("ja");
  await stage.waitFor("document.querySelector('[data-jelly-tab=notes]')?.checkVisibility()");
  await openColors();
  await stage.waitFor(chosen);
  await stage.click("[data-jelly-act=close-categories]");
  await stage.click("[data-jelly-tab=notes]");
  await stage.waitFor("document.querySelector('[data-jelly-note]')?.checkVisibility()");
  assert.deepEqual(await stage.evaluate(`["[data-jelly-note]", "[data-jelly-act=new-note]", "[data-jelly-notes-editor]"]
    .map(selector => document.querySelector(selector)?.checkVisibility({ opacityProperty: true }))`),
    [true, true, false], "the note list and New note are visible without an empty editor beside them");
  await stage.click("[data-jelly-note]");
  await stage.waitFor("document.querySelector('[data-jelly-note-mode=write]')?.checkVisibility()");
  // Read as every other text on the platform is: tables, nested lists, a list's own numbers and done tasks.
  assert.deepEqual(await stage.evaluate(`(note => [note.querySelector('td').textContent, note.querySelector('ul ul li').textContent, note.querySelector('ol').start,
    note.querySelector('li').firstChild.textContent.trim(), note.querySelector('script') === null, note.querySelector('p').textContent, getComputedStyle(note.querySelector('p')).whiteSpace])(document.querySelector('.jelly-md'))`),
    ["Tea", "Chairs", 3, "☑ Book the hall", true, text.split("\n\n")[0], "pre-line"]);
  await stage.click("[data-jelly-note-mode=write]");
  await stage.waitFor("document.querySelector('[data-jelly-note-body]')?.checkVisibility()");
  assert.equal(await stage.evaluate("document.querySelector('[data-jelly-note-body]').value"), text);
  await browser.setViewport(390, 844);
  await stage.click("[data-jelly-act=note-back]");
  await stage.waitFor("document.querySelector('[data-jelly-note]')?.checkVisibility()");
  assert.ok(await stage.evaluate("document.documentElement.scrollWidth <= innerWidth"));
});

test("91B-3 Jelly: nothing covers Save, done shows at once and is taken back when it fails, a note that was not saved says so in place, and a phone gets the whole month", { timeout: 100_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"] });
  assert.ok(browser);
  const { navigate, command, sessionId, projectId, origin } = browser;
  const { click, evaluate, frameCommand, waitFor } = await pluginFrameBrowser(t, browser, id);
  const text = pageText("en", "jelly");
  const seen = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`;
  const key = async (name: string, code: number, typed?: string) => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, ...(type === "keyDown" && typed ? { text: typed } : {}) }, sessionId); };
  const type = (words: string) => frameCommand("Input.insertText", { text: words });
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`)}` }, sessionId));
  // The platform's Help has its place in the bar, and an empty day has nothing to say about saving.
  await waitFor("document.querySelector('#jelly-page-menu-button')?.checkVisibility() && !!document.querySelector('[data-jelly-empty-hint]')");
  await click("#jelly-page-menu-button");
  await waitFor("document.querySelector('#jelly-page-menu [data-mw-help-trigger]')?.checkVisibility()");
  await key("Escape", 27);
  await waitFor("!document.querySelector('#jelly-page-menu').matches(':popover-open')");
  assert.equal(await evaluate("document.querySelectorAll('[data-mw-help-trigger]').length"), 1);
  assert.deepEqual(await evaluate("(line => [line.textContent, line.hasAttribute('data-mw-state')])(document.querySelector('[data-jelly-note-status]'))"), ["", false]);

  // One line after another: the box empties and keeps the caret.
  const quickControls = () => evaluate(`[document.querySelector(".jelly-quick > svg").checkVisibility(),
    document.querySelector('[data-jelly-act="quick"]').checkVisibility()]`);
  await click("[data-jelly-quick]");
  assert.deepEqual(await quickControls(), [true, false]);
  await type("Pick the night photos");
  assert.deepEqual(await quickControls(), [false, true]);
  await key("Enter", 13, "\r");
  const row = ".jelly-rail [data-jelly-toggle]";
  await waitFor(seen(row));
  assert.equal(await evaluate(`document.querySelector('${row}').getAttribute('aria-label')`), text("jelly.item.complete-named", { title: "Pick the night photos" }));
  assert.deepEqual(await evaluate("[document.activeElement.matches('[data-jelly-quick]'), document.activeElement.value]"), [true, ""]);
  assert.deepEqual(await quickControls(), [true, false]);

  // What is sent from here on can be refused.
  await evaluate(`(() => { const original = window.fetch; window.refused = [];
    window.fetch = async (input, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      const action = window.refusing?.find(name => body.includes('"' + name + '"'));
      if (!action) return original(input, init);
      window.refused.push(action);
      await new Promise(resolve => setTimeout(resolve, 150));
      return new Response(JSON.stringify({ error: 'fixture refused', code: 'actions.unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
    }; window.refusing = ['jelly.item.update', 'jelly.note.save']; })()`);
  const checked = `document.querySelector('${row}').getAttribute('aria-checked')`;
  assert.equal(await evaluate(`(() => { document.querySelector('${row}').click(); return new Promise(resolve => setTimeout(() => resolve(${checked}), 20)); })()`), "true", "done shows before it is written");
  await waitFor(`${checked} === 'false'`);
  assert.deepEqual(await evaluate("window.refused"), ["jelly.item.update"]);

  // A note that could not be saved says so where it is written and goes again from there; the words stay.
  const note = "[data-jelly-day-note] [data-jelly-note-body]", status = "document.querySelector('[data-jelly-day-note] [data-jelly-note-status]')";
  await click(note);
  await type("Warm light, cold street");
  await waitFor(`${status}.dataset.mwState === 'failed'`);
  assert.ok((await evaluate<string>(`${status}.textContent`)).startsWith(text("jelly.note.failed")));
  await evaluate("window.refusing = []");
  await click("[data-jelly-day-note] [data-save-retry]");
  await waitFor(`${status}.dataset.mwState === 'saved'`);
  assert.equal(await evaluate(`document.querySelector('${note}').value`), "Warm light, cold street");

  // Completing from a sheet with unsaved edits uses the same discard choice as closing that sheet.
  await click(".jelly-rail [data-jelly-open]");
  await waitFor("document.querySelector('[data-jelly-panel]').open");
  await click("[data-jelly-form] [name=notes]");
  await type("Keep the original file");
  await click("[data-jelly-act=complete-item]");
  await waitFor("document.querySelector('[data-jelly-confirm]').open || !document.querySelector('[data-jelly-panel]').open");
  assert.equal(await evaluate("document.querySelector('[data-jelly-confirm]').open"), true);
  await key("Escape", 27);
  await waitFor("!document.querySelector('[data-jelly-confirm]').open");
  assert.equal(await evaluate("document.querySelector('[data-jelly-form] [name=notes]').value"), "Keep the original file");
  await click("[data-jelly-save]");
  await waitFor("!document.querySelector('[data-jelly-panel]').open");
  assert.equal(await evaluate(checked), "false");

  // Editing the daily note in full keeps the day, the quick task and the selection across preview.
  await click("[data-jelly-quick]");
  await type("Confirm the delivery");
  await click(".jelly-sec [data-jelly-act=expand]");
  await waitFor(seen("[data-jelly-note-title]"));
  await click("[data-jelly-note-title]");
  await type("Window light");
  await click("[data-jelly-note-body]");
  await evaluate("document.activeElement.setSelectionRange(5, 10)");
  await click("[data-jelly-note-mode=read]");
  await waitFor(seen(".jelly-md"));
  assert.equal(await evaluate("document.querySelector('.jelly-writing h1').textContent"), "Window light");
  assert.equal(await evaluate("document.querySelector('.jelly-md p').textContent"), "Warm light, cold street");
  await click("[data-jelly-note-mode=write]");
  await waitFor("document.activeElement.matches('[data-jelly-note-body]')");
  assert.deepEqual(await evaluate("[document.activeElement.selectionStart, document.activeElement.selectionEnd]"), [5, 10]);
  await click("[data-jelly-act=note-back]");
  await waitFor(`document.querySelector('${note}')?.value === 'Warm light, cold street'`);
  assert.equal(await evaluate("document.querySelector('[data-jelly-quick]').value"), "Confirm the delivery");

  // Completing the task must not silently discard edits made in its sheet.
  await click(".jelly-rail .jelly-row:has([data-jelly-toggle]) [data-jelly-open]");
  await waitFor(seen("[data-jelly-act=complete-item]"));
  await click("[data-jelly-form] [name=notes]");
  await type("Keep the original");
  await click("[data-jelly-act=complete-item]");
  await waitFor("document.querySelector('[data-jelly-confirm]').open");
  await key("Escape", 27);
  await waitFor("!document.querySelector('[data-jelly-confirm]').open");
  assert.equal(await evaluate("document.querySelector('[data-jelly-form] [name=notes]').value"), "Keep the original");
  assert.equal(await evaluate(checked), "false");
  await click("[data-jelly-act=cancel]");
  await waitFor("!document.querySelector('[data-jelly-panel]').open");

  // Leaving a form with something written in it asks first; Enter saves it, and no control lies over its buttons.
  await click("[data-jelly-act=new]");
  await waitFor("document.activeElement.matches('[data-jelly-form] [name=title]')");
  await type("Call the landlord");
  await key("Escape", 27);
  await waitFor("document.querySelector('[data-jelly-confirm]').open");
  await key("Escape", 27);
  await waitFor("!document.querySelector('[data-jelly-confirm]').open");
  assert.deepEqual(await evaluate("[document.querySelector('[data-jelly-panel]').open, document.querySelector('[data-jelly-form] [name=title]').value]"), [true, "Call the landlord"]);
  const reachable = "(save => { const r = save.getBoundingClientRect(); return save.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })(document.querySelector('[data-jelly-save]'))";
  assert.equal(await evaluate(reachable), true);
  // Clearing a required date must not silently reuse the old value.
  const endDate = "document.querySelector('[data-jelly-form] [name=end_date]')";
  const setEndDate = (value: string) => evaluate(`(field => { field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', { bubbles: true })); })(${endDate})`);
  const initial = await evaluate<string>(`${endDate}.value`);
  await setEndDate("");
  await click("[data-jelly-save]");
  await waitFor(`${endDate}.getAttribute('aria-invalid') === 'true' || !document.querySelector('[data-jelly-panel]').open`);
  assert.equal(await evaluate("document.querySelector('[data-jelly-panel]').open"), true);
  assert.equal(await evaluate(`${endDate}.value`), "");
  await setEndDate(initial);
  await click("[data-jelly-form] [name=title]");
  await key("Enter", 13, "\r");
  await waitFor("!document.querySelector('[data-jelly-panel]').open && [...document.querySelectorAll('.jelly-rail [data-jelly-open]')].some(entry => entry.textContent.includes('Call the landlord'))");

  // The month is walked with the arrows, and a day is written on with Enter.
  const chosen = () => evaluate<string>("document.querySelector('[role=gridcell][aria-selected=true]').dataset.jellyDay");
  const before = await chosen();
  await evaluate("document.querySelector('[role=gridcell][aria-selected=true]').focus()", undefined, "person");
  await key("ArrowDown", 40);
  await waitFor(`document.activeElement.matches('[role=gridcell][aria-selected=true]') && document.activeElement.dataset.jellyDay !== '${before}'`);
  const after = await chosen();
  assert.equal((Date.parse(after) - Date.parse(before)) / 86_400_000, 7);
  assert.equal(await evaluate("document.querySelector('[data-jelly-quick]').value"), "");
  await key("Enter", 13, "\r");
  await waitFor("document.querySelector('[data-jelly-panel]').open");
  assert.equal(await evaluate("document.querySelector('[data-jelly-form] [name=start_date]').value"), after);

  // A phone: the form's fields stay inside it, and the month stands whole with its steps and the day below.
  await browser.setViewport(390, 844);
  assert.deepEqual(await evaluate("(form => { const edge = form.getBoundingClientRect().right; return [...form.querySelectorAll('input')].filter(field => field.getBoundingClientRect().right > edge).map(field => field.name); })(document.querySelector('[data-jelly-form]'))"), []);
  assert.equal(await evaluate(reachable), true);
  await click("[data-jelly-act=cancel]");
  await waitFor("!document.querySelector('[data-jelly-panel]').open");
  for (const mode of ["week", "list", "month"]) {
    await click(`[data-jelly-mode=${mode}]`);
    await waitFor(`document.querySelector('[data-jelly-mode=${mode}]')?.ariaPressed === 'true'`);
    assert.equal(await evaluate("document.querySelector('[data-jelly-jump]').value"), after);
  }
  assert.equal(await chosen(), after);
  assert.deepEqual(await evaluate(`(() => { const grid = document.querySelector('.jelly-month').getBoundingClientRect(), rail = document.querySelector('.jelly-rail').getBoundingClientRect();
    return [grid.height > 240, rail.top >= grid.bottom, document.querySelectorAll('[data-jelly-step]').length, [...document.querySelectorAll('[data-jelly-step]')].every(step => step.checkVisibility()), document.documentElement.scrollWidth <= innerWidth]; })()`), [true, true, 2, true, true]);
});

test("a month that got no answer says the service cannot be reached and is read again on the spot, never that something may have been done", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { navigate, command, sessionId, projectId, origin } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  await browser.setViewport(1440, 900);
  // The page's calls all travel as POST: what is lost here is only the answer of the calendar's own query.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const send = window.fetch;
    window.fetch = (url, init) => window.calendarLost && String(url).includes('/api/host/plugin-page-actions') && typeof init?.body === 'string' && init.body.includes('jelly.calendar.list')
      ? Promise.reject(new TypeError('Lost')) : send(url, init);
  })()` }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}` }, sessionId));
  await stage.waitFor("document.querySelector('[data-jelly-day]')?.checkVisibility()");
  await browser.evaluate("window.calendarLost = true");
  await stage.click("[data-jelly-step='1']");
  const retry = "[data-jelly-load-error] [data-molis-failure-step=retry]";
  await stage.waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
  const said = await stage.evaluate<{ shown: string; unreachable: string; unknown: string }>(`({ shown: document.querySelector('[data-jelly-load-error]').textContent,
    unreachable: globalThis.t.text('common.request-client.can-t-reach-molis-work-service-try-again'), unknown: globalThis.t.text('common.request-client.we-can-t-tell-whether-finished-refresh-page') })`);
  assert.ok(said.shown.includes(said.unreachable) && !said.shown.includes(said.unknown), said.shown);
  assert.equal(await stage.evaluate("document.querySelector('[data-jelly-quick]').checkVisibility()"), true, "only the days that were not read give way");
  // Back to the month that was read: reading it again is lost too, and what was read stays.
  const toast = "[data-failure-toast] [data-molis-failure-step=retry]";
  await stage.click("[data-jelly-step='-1']");
  await stage.waitFor(`document.querySelector('${toast}')?.checkVisibility() && document.querySelector('[data-jelly-day]')?.checkVisibility() && !document.querySelector('[data-jelly-load-error]')`);
  await stage.click("[data-jelly-step='1']");
  await stage.waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
  await browser.evaluate("window.calendarLost = false");
  await stage.click(retry);
  await stage.waitFor("document.querySelector('[data-jelly-day]')?.checkVisibility() && !document.querySelector('[data-jelly-load-error]')");
});

test("a fixed-time entry can start repeating on the current computer's clock", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser);
  const projectId = browser.projectId!, today = await browser.evaluate<string>("new Date().toLocaleDateString('sv')");
  const client = typedActionClient(browser.localHost!.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["jelly:read", "jelly:write"] };
  const { item } = await client.invoke(caller, jellyActions.createItem, { item: {
    title: "排班", start_date: today, start_time: 540, end_time: 600, time_zone: "Asia/Tokyo",
  } });
  const stage = await pluginFrameBrowser(t, browser, id);
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${id}` }, browser.sessionId));
  await stage.waitFor(`document.querySelector('[data-jelly-open="${item.id}"]')?.checkVisibility()`);
  await stage.click(`[data-jelly-open="${item.id}"]`);
  await stage.waitFor("document.querySelector('[data-jelly-act=repeat]')?.checkVisibility()");
  await stage.click("[data-jelly-act=repeat]");
  await stage.waitFor("document.querySelector('[data-rec=zone]')");
  assert.equal(await stage.evaluate("document.querySelector('[data-rec=zone]').value"), "Asia/Tokyo");
  await stage.evaluate(`(() => {
    const zone = document.querySelector('[data-rec=zone]');
    zone.value = "";
    zone.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await stage.click("[data-jelly-act=repeat-done]");
  await stage.click("[data-jelly-save]");
  await stage.waitFor(`document.querySelector('[data-jelly-open="${item.id}@${today}"]')?.checkVisibility()`);
  const { items } = await client.invoke(caller, jellyActions.calendar, { start: today, end: addLocalDays(today, 7) });
  assert.deepEqual(items.map(row => [row.series_id, row.start_date, row.time_zone]), [[item.id, today, null], [item.id, addLocalDays(today, 7), null]]);
});

test("an existing calendar series previews remaining dates and reopens with the same dates after a split", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser);
  const projectId = browser.projectId!, today = await browser.evaluate<string>("new Date().toLocaleDateString('sv')");
  const client = typedActionClient(browser.localHost!.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["jelly:read", "jelly:write"] };
  const { series } = await client.invoke(caller, jellyActions.createSeries, { series: {
    title: "核对现场", start_date: addLocalDays(today, -1), rule: { unit: "day", every: 1, count: 3, until: addLocalDays(today, 7) },
  } });
  const stage = await pluginFrameBrowser(t, browser, id);
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${id}` }, browser.sessionId));
  const initial = `[data-jelly-open="${series.id}@${today}"]`;
  const open = async (selector: string) => {
    await stage.waitFor(`document.querySelector('${selector}')?.checkVisibility()`);
    await stage.click(selector);
    await stage.waitFor("document.querySelector('[data-jelly-act=repeat]')?.checkVisibility()");
    await stage.click("[data-jelly-act=repeat]");
    await stage.waitFor("document.querySelector('[data-rec=count]')");
    assert.deepEqual(await stage.evaluate("[...document.querySelectorAll('.mw-rec-next time')].map(el => el.dateTime)"), [today, addLocalDays(today, 1)]);
  };
  await open(initial);
  assert.equal(await stage.evaluate("document.querySelector('[data-rec=count]').value"), "3");
  await stage.evaluate(`(() => {
    const date = document.querySelector('[data-rec=until]');
    date.value = "${addLocalDays(today, 5)}";
    date.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  const end = pageText("zh", "jelly")("common.recurrence.until-or-count", { date: dateArg(addLocalDays(today, 5), "date"), count: 2 });
  const summary = await stage.evaluate<string>("document.querySelector('[data-rec-title]').textContent");
  assert.ok(summary.includes(end), summary);
  assert.equal(await stage.evaluate("document.querySelector('[data-rec=count]').value"), "3");
  await stage.click("[data-jelly-act=repeat-done]");
  const line = await stage.evaluate<string>("document.querySelector('[data-jelly-act=repeat] .jelly-rule').textContent");
  assert.ok(line.includes(end), line);
  await stage.click("[data-jelly-save]");
  await stage.waitFor("!document.querySelector('[data-jelly-panel]').open");
  await open(`[data-jelly-open$="@${today}"]:not(${initial})`);
  assert.equal(await stage.evaluate("document.querySelector('[data-rec=count]').value"), "2");
  assert.equal(await stage.evaluate("document.querySelector('[data-rec=until]').value"), addLocalDays(today, 5));
});

test("125-5 what is said about one day of a repeating entry is seen while that day is open, not while the calendar is, for another day, or once it is closed in its tab", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const projectId = browser.projectId!, today = await browser.evaluate<string>("new Date().toLocaleDateString('sv')");
  const client = typedActionClient(browser.localHost!.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["jelly:read", "jelly:write"] };
  const { series } = await client.invoke(caller, jellyActions.createSeries, { series: { title: "交场地费", start_date: today, rule: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5, 6, 7] } } });
  const later = await browser.evaluate<string>("(day => { day.setDate(day.getDate() + 40); return day.toLocaleDateString('sv'); })(new Date())"), days = [`${series.id}@${today}`, `${series.id}@${later}`];
  const say = (day: string, key: string) => withPersonNotices(browser.homeDirectory, true, notices => notices.say({ plugin_id: id, install_id: id, partition_id: projectId }, { channel_id: "reminder", recommended: "strong" },
    { text: { literal: day }, open: { surface: id, id: day, title: "交场地费", project_id: projectId } }, key));
  for (const day of days) say(day, `own:${day}`);
  const unseen = () => withPersonNotices(browser.homeDirectory, false, notices => notices.all.current().filter(row => row.state === "new").map(row => row.key));
  const stage = await pluginFrameBrowser(t, browser, id);
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${id}` }, browser.sessionId));
  await stage.waitFor(`Boolean(document.querySelector('[data-jelly-open="${days[0]}"]'))`, 20_000);
  await browser.waitFor("document.querySelector('[data-bar-notices-count]')?.textContent === '2'", 20_000);
  assert.equal(unseen()!.length, 2, "the calendar is in front, and neither day is open");
  await stage.click(`[data-jelly-open="${days[0]}"]`);
  await browser.waitFor("document.querySelector('[data-bar-notices-count]')?.textContent === '1'", 20_000);
  assert.deepEqual(unseen(), [`own:${days[1]}`]);
  await stage.click("[data-jelly-form] [name=notes]");
  await stage.frameCommand("Input.insertText", { text: "等对方确认后付款" });
  await stage.click("[data-jelly-save]");
  await stage.waitFor("document.querySelector('[data-jelly-ask]').open");
  await stage.click("[data-jelly-ask] button[value='2']");
  await stage.waitFor("!document.querySelector('[data-jelly-ask]').open");
  assert.deepEqual(await stage.evaluate("[document.querySelector('[data-jelly-panel]').open, document.querySelector('[data-jelly-form] [name=notes]').value]"), [true, "等对方确认后付款"]);
  await stage.click("[data-jelly-act=cancel]");
  await stage.waitFor("!document.querySelector('[data-jelly-panel]').open");
  // What it opens is that day, more than a month on; closed there, the tab is still that day's, and the day is not open.
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${id}&openItem=${encodeURIComponent(days[1]!)}` }, browser.sessionId));
  const context = "document.querySelector('[data-assistant-context]')?.getAttribute('data-assistant-context') ?? ''";
  await browser.waitFor(`(${context}).includes(${JSON.stringify(days[1])})`, 20_000);
  await browser.waitFor("document.querySelector('[data-bar-notices-count]')?.hidden", 20_000);
  await stage.click("[data-jelly-act=cancel]");
  await browser.waitFor(`!(${context}).includes("open_id")`, 20_000);
  assert.equal(await browser.evaluate("document.querySelector(\".tab-item[aria-current='page'][data-item-id]\")?.dataset.itemId"), days[1]);
  say(days[1]!, "again");
  await browser.evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
  await browser.waitFor("document.querySelector('[data-bar-notices-count]')?.textContent === '1'", 20_000);
  assert.deepEqual(unseen(), ["again"]);
});

test("Jelly lets the person delete one entry or selected entries and undo each from the workbench", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser);
  const { command, sessionId, origin, projectId } = browser;
  assert.ok(projectId && browser.localHost);
  const stage = await pluginFrameBrowser(t, browser, id);
  await browser.setViewport(1440, 900);
  const today = await browser.evaluate<string>("new Date().toLocaleDateString('sv')");
  const client = typedActionClient(browser.localHost.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["jelly:read", "jelly:write"] };
  const one = await client.invoke(caller, jellyActions.createItem, { item: { title: "还书", start_date: today } });
  const { series } = await client.invoke(caller, jellyActions.createSeries, { series: { title: "随访", start_date: today, rule: { unit: "day", every: 1 } } });
  const occurrence = series.id + "@" + today, tomorrow = series.id + "@" + addLocalDays(today, 1);
  const visible = async () => (await client.invoke(caller, jellyActions.calendar, { start: today, end: addLocalDays(today, 1) })).items.map(entry => entry.id).sort();
  const undo = async (whileDeleted: string[]) => {
    await browser.waitFor("document.querySelector('.is-visible [data-toast-action]')?.checkVisibility()");
    assert.deepEqual(await visible(), whileDeleted.sort());
    await browser.click(".is-visible [data-toast-action]");
    await browser.waitFor("!document.querySelector('.is-visible [data-toast-action]')?.checkVisibility()");
  };
  const before = await visible();
  assert.deepEqual(before, [one.item.id, occurrence, tomorrow].sort());
  const page = encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`);
  await browser.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=" + page }, sessionId));
  const entry = `.jelly-rail [data-jelly-open="${one.item.id}"]`;
  const shown = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`;
  await stage.waitFor(shown(entry));
  await stage.click(entry);
  await stage.waitFor(shown("[data-jelly-act=delete-item]"));
  await stage.click("[data-jelly-act=delete-item]");
  await stage.waitFor("!" + shown(entry));
  await undo([occurrence, tomorrow]);
  await stage.waitFor(shown(entry));
  assert.deepEqual(await visible(), before);
  await stage.click("[data-jelly-mode=list]");
  const pick = (key: string) => `[data-jelly-row="${key}"] [data-jelly-pick]`;
  for (const key of [one.item.id, occurrence]) {
    await stage.waitFor(shown(pick(key)));
    await stage.click(pick(key));
  }
  await stage.click("[data-jelly-batch=delete]");
  await stage.waitFor(shown("[data-jelly-ask] button[value='0']"));
  await stage.click("[data-jelly-ask] button[value='0']");
  await stage.waitFor("!" + shown(pick(occurrence)));
  await undo([tomorrow]);
  await stage.waitFor(shown(pick(occurrence)));
  assert.deepEqual(await visible(), before);
});

test("Jelly shows the actual list dates and distinguishes a filter miss from an empty day", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser);
  const { command, sessionId, origin, projectId } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  const page = encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`);
  for (const [locale, theme, width] of [["zh", "light", 1440], ["en", "dark", 1024], ["ja", "light", 390]] as const) {
    const words = pageText(locale, "jelly");
    await browser.setViewport(width, 870);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
    await browser.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=" + locale + "&next=" + page }, sessionId));
    await stage.waitFor("!!document.querySelector('[data-jelly-empty-hint]')");
    const today = await stage.evaluate<string>("document.querySelector('[role=gridcell][aria-selected=true]').dataset.jellyDay");
    // JPRV-01 Pick a cell at least a week away. The next view must show that day, even if the cell is outside this month.
    const chosen = await stage.evaluate<string>(`[...document.querySelectorAll('[role=gridcell]')].find(cell =>
      Math.abs(Date.parse(cell.dataset.jellyDay) - Date.parse('${today}')) >= 7 * 86400000).dataset.jellyDay`);
    await stage.click(`[role=gridcell][data-jelly-day="${chosen}"]`);
    await stage.waitFor(`document.querySelector('[data-jelly-day="${chosen}"][aria-selected=true]') !== null`);
    await stage.click("[data-jelly-mode=week]");
    await stage.waitFor(`document.querySelector('button[data-jelly-day="${chosen}"][data-selected]') !== null`);
    await stage.click("[data-jelly-mode=list]");
    await stage.waitFor("!!document.querySelector('[data-jelly-list]')");
    assert.equal(await stage.evaluate("document.querySelector('[data-jelly-period]').textContent.trim()"), words("jelly.list.title", {
      start: dateArg(chosen, "date"), end: dateArg(addLocalDays(chosen, 13), "date"),
    }));
    await stage.click("[data-jelly-act=today]");
    await stage.click("[data-jelly-mode=month]");
    await stage.waitFor(`document.querySelector('[data-jelly-day="${today}"][aria-selected=true]') !== null`);
    await stage.click("[data-jelly-search]");
    await stage.frameCommand("Input.insertText", { text: "2027" });
    assert.equal(await stage.evaluate("document.querySelector('.jelly-rail .jelly-muted').textContent.trim()"), words("jelly.rail.no-match"));
    await stage.click("[data-jelly-mode=list]");
    await stage.waitFor("!!document.querySelector('[data-jelly-list]')");
    await stage.click("[data-jelly-step='-1']");
    await stage.waitFor("!!document.querySelector('[data-jelly-list] p')?.textContent.trim()");
    assert.equal(await stage.evaluate("document.querySelector('[data-jelly-period]').textContent.trim()"), words("jelly.list.title", {
      start: dateArg(addLocalDays(today, -14), "date"), end: dateArg(addLocalDays(today, -1), "date"),
    }));
    assert.equal(await stage.evaluate("document.querySelector('[data-jelly-list] p').textContent.trim()"), words("jelly.list.no-match"));
    assert.equal(await stage.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  }
});

test("JPRV-11: narrow calendar lists show the selection, let it be cleared, and move only the newly picked entry", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser);
  const { command, sessionId, origin, projectId } = browser;
  assert.ok(projectId && browser.localHost);
  const stage = await pluginFrameBrowser(t, browser, id);
  const client = typedActionClient(browser.localHost.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["jelly:read", "jelly:write"] };
  const today = await browser.evaluate<string>("new Date().toLocaleDateString('sv')"), tomorrow = addLocalDays(today, 1);
  const { item: first } = await client.invoke(caller, jellyActions.createItem, { item: { title: "Return a book", start_date: today } });
  const { item: last } = await client.invoke(caller, jellyActions.createItem, { item: { title: "Visit the park", start_date: tomorrow } });
  const destination = addLocalDays(today, 2);
  const read = async () => Object.fromEntries((await client.invoke(caller, jellyActions.calendar, { start: today, end: destination }))
    .items.map(row => [row.id, [row.start_date, row.completed_at]]));
  const row = (key: string) => `[data-jelly-row="${key}"]`;
  const pick = (key: string) => row(key) + " [data-jelly-pick]";
  const get = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
  const page = encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`);
  for (const [lang, width] of [["zh", 390], ["ja", 320], ["en", 390]] as const) {
    await browser.setViewport(width, 960);
    await browser.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=" + lang + "&next=" + page }, sessionId));
    const touch = { enabled: true, maxTouchPoints: 1 };
    await command("Emulation.setTouchEmulationEnabled", touch, sessionId);
    await stage.frameCommand("Emulation.setTouchEmulationEnabled", touch);
    await stage.waitFor(`matchMedia("(pointer: coarse)").matches && document.querySelector('[data-jelly-mode=list]')?.checkVisibility()`);
    await stage.click("[data-jelly-mode=list]");
    await stage.waitFor(`${get(pick(last.id))}?.checkVisibility()`);
    assert.ok(await stage.evaluate(`(() => {
      const row = ${get(row(first.id))};
      row.scrollIntoView({ block: "center", behavior: "instant" });
      return ["[data-jelly-pick]", "[data-jelly-toggle]"].every(selector => {
        const control = row.querySelector(selector), box = control.getBoundingClientRect();
        const hit = (x, y) => control.contains(document.elementFromPoint(box.left + box.width / 2 + x, box.top + box.height / 2 + y));
        return control.checkVisibility({ opacityProperty: true }) && hit(-21, 0) && hit(21, 0) && hit(0, -21) && hit(0, 21);
      });
    })()`), `${lang}: selection and completion have separate touch targets`);
    await stage.click(pick(first.id));
    await stage.click(pick(last.id));
    await stage.waitFor("document.querySelectorAll('[data-jelly-row][aria-selected=true]').length === 2");
    const count = pageText(lang, "jelly")("jelly.batch.count", { count: 2 });
    assert.equal(await stage.evaluate("document.querySelector('[data-selection-count]').innerText"), count);
    assert.ok(await stage.evaluate(`(() => {
      const bar = document.querySelector('[data-jelly-bar]'), body = bar.closest('.jelly-body');
      const count = bar.querySelector('[data-selection-count]');
      const controls = [...bar.querySelectorAll('[data-jelly-batch], [data-jelly-batch-move], [data-selection-clear]')];
      return body.scrollWidth <= body.clientWidth + 1 && bar.scrollWidth <= bar.clientWidth + 1 && count.scrollWidth <= count.clientWidth + 1
        && controls.length === 4 && controls.every(button => {
          const box = button.getBoundingClientRect();
          return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth;
        });
    })()`), `${lang}: the count, date and actions fit without scrolling sideways`);
    await stage.click("[data-selection-clear]");
    await stage.waitFor(`document.activeElement === ${get(row(first.id))} && !document.querySelector('[data-jelly-bar]').checkVisibility()`);
    assert.equal(await stage.evaluate("document.querySelectorAll('[data-jelly-pick]:checked').length"), 0);
    assert.deepEqual(await read(), { [first.id]: [today, null], [last.id]: [tomorrow, null] });
  }
  await stage.click(pick(first.id));
  await stage.point("[data-jelly-batch-move]");
  await stage.evaluate(`(input => {
    input.value = '${destination}';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })(document.querySelector('[data-jelly-batch-move]'))`);
  await stage.waitFor(`!document.querySelector('[data-jelly-bar]').checkVisibility()
    && document.querySelector('[data-jelly-row]')?.dataset.jellyRow === '${last.id}' && ${get(row(first.id))}?.checkVisibility()`);
  assert.deepEqual(await read(), { [first.id]: [destination, null], [last.id]: [tomorrow, null] });
});

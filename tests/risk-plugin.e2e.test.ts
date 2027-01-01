import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { RISK_PLUGIN_ID as id, RISK_WRITE, riskActions, riskReviewActions } from "@molis-ai/molis-work-plugin-risk";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { person } from "./fixtures/home-runtime.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openRiskDatabase } from "./fixtures/plugin-home-stores.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { fireScheduleDue } from "./fixtures/schedule-runtime.js";
import { until } from "./fixtures/workbench-audit-browser.js";

test("Risk opens a saved risk in the side panel, edits it there and expands the same record on the stage", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["risk"] });
  assert.ok(browser);
  const { origin, projectId, navigate, command, sessionId } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  const side = await pluginFrameBrowser(t, browser, id, `[data-side-body="plugin:${id}/record"] iframe[data-side-frame]`);
  const url = origin + "/projects/" + projectId + "/?openPlugin=" + id;
  const open = (path: string) => navigate(() => command("Page.navigate", { url: path }, sessionId));
  await browser.setViewport(1440, 900);
  await open(url);
  await stage.waitFor("document.querySelector('[data-rk-act=new]')?.checkVisibility()");
  await stage.click("[data-rk-act=new]");
  await stage.waitFor("document.querySelector('[data-rk-form=new] input[name=title]') === document.activeElement");
  const title = "Timeline <b>review</b>";
  await stage.frameCommand("Input.insertText", { text: title });
  await stage.click("[data-rk-form=new] [name=statement]");
  await stage.frameCommand("Input.insertText", { text: "The delivery may take one extra day." });
  // UXP-02: success feedback uses the workbench host toast, never a plugin-local .rk-toasts container.
  const hostToast = "document.querySelector('[data-toast], [data-molis-host-toast]')";
  const recordedText = await stage.evaluate<string>("globalThis.t.text('risk.form.recorded')");
  await stage.click("[data-rk-form=new] button[type=submit]");
  await Promise.all([
    stage.waitFor("document.querySelector('[data-rk-act=edit]')?.checkVisibility()"),
    browser.waitFor(`${hostToast}?.classList.contains('is-visible') && !${hostToast}.classList.contains('is-error') && ${hostToast}.dataset.mwState === 'done' && ${hostToast}.textContent.includes(${JSON.stringify(recordedText)})`, 10_000),
  ]);
  assert.equal(await stage.evaluate("document.querySelector('.rk-toasts, .mw-toast')"), null);
  // The level preview follows both axes, and cancelling leaves the stored risk alone.
  await stage.click("[data-rk-act=edit]");
  await stage.waitFor("document.querySelector('output [data-level=medium]')");
  await stage.click("[data-rk-act=draft-impact][data-rk-value=high]");
  await stage.waitFor("document.querySelector('output [data-level=high]')");
  await stage.click("[data-rk-act=draft-likelihood][data-rk-value=low]");
  await stage.waitFor("document.querySelector('output [data-level=medium]')");
  await stage.click("[data-rk-act=cancel-edit]");
  await stage.waitFor("document.querySelector('.rk-facts [data-level=medium]')");
  const note = "Carrier confirmed a second delivery.";
  await stage.click("[data-rk-value=note]");
  await stage.waitFor("document.activeElement?.name === 'note'");
  await stage.frameCommand("Input.insertText", { text: note });
  await stage.click("[data-rk-form=note] [data-rk-act=dismiss]");
  await stage.waitFor("!document.querySelector('dialog[open]')");
  await stage.click("[data-rk-value=note]");
  await stage.waitFor(`document.activeElement?.value === ${JSON.stringify(note)}`);
  await stage.click("[data-rk-form=note] button[type=submit]");
  await stage.waitFor(`document.querySelector('.rk-log')?.innerText.includes(${JSON.stringify(note)})`);
  await stage.click("[data-rk-value=changes]");
  await stage.waitFor("document.querySelector('[data-rk-value=changes]')?.getAttribute('aria-pressed') === 'true'");
  assert.equal(await stage.evaluate("document.querySelector('.rk-log').innerText.includes(globalThis.t.text('risk.event.created'))"), true);
  assert.equal(await stage.evaluate(`document.querySelector('.rk-log').innerText.includes(${JSON.stringify(note)})`), false);
  // The host transports reads as POST. Losing the list response should offer a retry, never another create.
  const pattern = { patterns: [{ urlPattern: "*/api/host/plugin-page-actions*" }] };
  const withoutList = async (work: () => Promise<unknown>) => {
    const off = browser.on("Fetch.requestPaused", (event, session) => {
      const { postData } = event.request as { postData?: string };
      const list = postData && JSON.parse(postData).reference?.capability_id === "risk.list";
      const method = list ? "Fetch.failRequest" : "Fetch.continueRequest";
      const params = { requestId: event.requestId, ...(list ? { errorReason: "ConnectionFailed" } : {}) };
      void (session && session !== sessionId ? stage.frameCommand(method, params) : command(method, params, sessionId));
    });
    try {
      await command("Fetch.enable", pattern, sessionId);
      await stage.frameCommand("Fetch.enable", pattern);
      await work();
    } finally {
      off();
      await command("Fetch.disable", {}, sessionId);
      await stage.frameCommand("Fetch.disable", {});
    }
  };
  const retry = "[data-rk-failure=overview] button";
  await withoutList(async () => {
    await stage.click("[data-rk-act=back]");
    await stage.waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
  });
  await stage.click(retry);
  await stage.waitFor(`document.querySelector('[data-risk-id]')?.innerText.includes(${JSON.stringify(title)})`);
  assert.equal(await stage.evaluate("document.querySelectorAll('[data-risk-id]').length"), 1);
  // A list that was read stays when reading it again is lost, and can be read again from where the failure is said.
  const again = "[data-failure-toast] [data-molis-failure-step=retry]";
  await stage.click("[data-rk-open]");
  await stage.waitFor("document.querySelector('[data-rk-act=edit]')?.checkVisibility()");
  await withoutList(async () => {
    await stage.click("[data-rk-act=back]");
    await stage.waitFor(`document.querySelector('${again}')?.checkVisibility()`);
    assert.deepEqual(await stage.evaluate(`[document.querySelectorAll('[data-risk-id]').length, document.querySelector('${retry}')]`), [1, null]);
  });
  await stage.click(again);
  await stage.waitFor(`!document.querySelector('${again}')?.checkVisibility()`);
  const item = await stage.evaluate<string>("document.querySelector('[data-risk-id]').dataset.riskId");
  assert.ok(item);
  await open(url + "&openItem=" + encodeURIComponent(item));
  await side.waitFor("document.querySelector('[data-risk-side] .rk-compact')?.checkVisibility()");
  await side.waitFor("document.querySelector('[data-rk-value=review]')?.checkVisibility()");
  await side.waitFor(`document.querySelector('.rk-log')?.innerText.includes(${JSON.stringify(note)})`);
  assert.deepEqual(await side.evaluate("[...document.querySelectorAll('.rk-shortcuts .mw-btn')].filter(b => b.checkVisibility()).map(b => b.offsetHeight)"), [28, 28, 28, 28]);
  for (const name of ["owner_name", "treatment", "impact"]) {
    await side.click(`[data-rk-act=edit][data-rk-value=${name}]`);
    await side.waitFor(name === "impact" ? "document.activeElement?.dataset.rkAct === 'draft-impact'" : `document.activeElement?.name === "${name}"`);
    await side.click("[data-rk-act=cancel-edit]");
    await side.waitFor("!document.querySelector('[data-rk-form=edit]')");
  }
  await side.click("[data-rk-act=edit]");
  await side.waitFor("document.querySelector('[data-rk-form=edit] input[name=title]')?.checkVisibility()");
  assert.equal(await side.evaluate("document.querySelector('[data-rk-form=edit] input[name=title]').value"), title);
  await side.click("[data-rk-form=edit] [name=treatment]");
  const plan = "Allow a second day for field work.";
  await side.frameCommand("Input.insertText", { text: plan });
  // R-65: Esc puts the form away and keeps what was typed; opening it again gives it back and says so. Cancel lets it go.
  const planText = "document.querySelector('[data-rk-form=edit] [name=treatment]').value", edit = () => side.click("[data-rk-act=edit]").then(() => side.waitFor("document.querySelector('[data-rk-form=edit]')"));
  await side.waitFor("document.querySelector('[data-rk-form=edit] [name=treatment]').dataset.draftKept !== undefined");
  for (const type of ["keyDown", "keyUp"]) await side.frameCommand("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await side.waitFor("!document.querySelector('[data-rk-form=edit]') && document.querySelector('[data-rk-act=edit]')?.checkVisibility()");
  await edit();
  await side.waitFor(`${planText} === ${JSON.stringify(plan)} && document.querySelector('[data-rk-form=edit] [role=status]')`);
  await side.click("[data-rk-act=cancel-edit]");
  await side.waitFor("!document.querySelector('[data-rk-form=edit]')");
  await edit();
  assert.equal(await side.evaluate(planText), "");
  await side.click("[data-rk-form=edit] [name=treatment]");
  await side.frameCommand("Input.insertText", { text: plan });
  const sideFrame = `[data-side-body="plugin:${id}/record"] iframe[data-side-frame]`;
  const sideHostToast = `document.querySelector(${JSON.stringify(sideFrame)})?.contentDocument?.querySelector('[data-toast], [data-molis-host-toast]')`;
  const savedText = await side.evaluate<string>("globalThis.t.text('risk.record.saved')");
  await side.click("[data-rk-form=edit] button[type=submit]");
  await Promise.all([
    side.waitFor(`document.querySelector('.rk-compact')?.innerText.includes(${JSON.stringify(plan)})`),
    browser.waitFor(`${sideHostToast}?.classList.contains('is-visible') && !${sideHostToast}.classList.contains('is-error') && ${sideHostToast}.dataset.mwState === 'done' && ${sideHostToast}.textContent.includes(${JSON.stringify(savedText)})`, 10_000),
  ]);
  assert.equal(await side.evaluate("document.querySelector('.rk-toasts, .mw-toast')"), null);
  await side.click("[data-rk-act=expand]");
  await stage.waitFor(`document.querySelector('.rk-two')?.innerText.includes(${JSON.stringify(plan)})`);
  assert.ok(await stage.evaluate(`document.querySelector('[data-risk-body]').innerText.includes(${JSON.stringify(title)})`));
});

test("91B-2 Risk: the list stands still and steps back, a row opens behind, and a review's day comes from the page's own calendar", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["risk", "schedule"] });
  assert.ok(browser);
  const { origin, projectId, navigate, command, sessionId, homeDirectory } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  const url = origin + "/projects/" + projectId + "/?openPlugin=" + id;
  const open = () => navigate(() => command("Page.navigate", { url }, sessionId));
  const press = async (key: string, code: string, keyCode: number) => {
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode }, sessionId);
  };
  await browser.setViewport(1440, 900);
  await open();
  await stage.waitFor("document.querySelector('[data-rk-act=new]')?.checkVisibility()");
  // Hold a real reschedule after the host commits, then lose only its reply.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const send = window.fetch;
    window.reviewWrites = 0;
    window.fetch = async (url, init) => {
      if (String(url).includes('/api/host/plugin-page-actions') && typeof init?.body === 'string' &&
          JSON.parse(init.body).reference?.capability_id === 'risk.review.schedule' && ++window.reviewWrites === 3) {
        const response = await send(url, init);
        if (!response.ok) return response;
        await new Promise(resolve => { window.loseReviewReply = resolve; });
        throw new TypeError('Lost review reply');
      }
      return send(url, init);
    };
  })()` }, sessionId);
  const db = openRiskDatabase(homeDirectory, projectId!), at = new Date().toISOString();
  try {
    for (const [riskId, title, status] of [["r-open", "Supplier may slip", "open"], ["r-mitigating", "Key engineer away", "mitigating"],
      ["r-accepted", "Review moves a day", "accepted"], ["r-closed", "Budget approval late", "closed"]]) {
      db.prepare(`INSERT INTO risk_items (risk_id,title,statement,impact,likelihood,treatment,owner_name,status,revision,created_by,created_at,updated_at,closed_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(riskId, title, "What may happen.", "high", "medium",
        status === "accepted" ? "Ask the Supplier" : "", null, status, 1, "local-person", at, at, status === "closed" ? at : null);
    }
  } finally { db.close(); }
  await open();
  await stage.waitFor("document.querySelectorAll('[data-risk-row]').length === 3");

  // Only the mitigating group spins, for as long as its risks are mitigated (the person's decision, 2026-12-18): open is not yet
  // handled, accepted is held. The page has one primary action, and the accepted risk steps back while the others do not.
  const spinning = "[...document.querySelectorAll('svg[data-ring-family=running]')].filter(ring => ring.checkVisibility()).map(ring => ring.dataset.mwState)";
  assert.deepEqual(await stage.evaluate(spinning), ["running"]);
  assert.deepEqual(await stage.evaluate("[...document.querySelectorAll('.rk-group > .rk-h svg[data-mw-state]')].map(ring => ring.dataset.mwState)"), ["idle", "running", "paused"]);
  assert.equal(await stage.evaluate("[...document.querySelectorAll('.mw-btn--primary')].filter(button => button.checkVisibility()).length"), 1);
  assert.deepEqual(await stage.evaluate("[...document.querySelectorAll('[data-risk-row]')].map(row => [row.dataset.riskId, row.hasAttribute('data-dimmed')])"),
    [["r-open", false], ["r-mitigating", false], ["r-accepted", true]]);

  // ⌘/Ctrl-click on a row (its record_row) opens that risk in a tab behind; the list stays where it was.
  await stage.evaluate("document.querySelector('[data-risk-id=r-mitigating]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))");
  await browser.waitFor("document.querySelector('[data-tab-kind=item][data-item-id=r-mitigating]')");
  assert.equal(await browser.evaluate("document.querySelector('[data-tab-kind=item][data-item-id=r-mitigating]').classList.contains('is-active')"), false);
  assert.ok(await stage.evaluate("document.querySelector('[data-risk-id=r-mitigating]').checkVisibility()"));

  // One match by title, one by treatment. Walk the grouped results and return to the same filter and row.
  await stage.click("[data-rk-search]");
  await stage.frameCommand("Input.insertText", { text: "Supplier" });
  await stage.waitFor("document.querySelectorAll('[data-risk-row]').length === 2");
  await stage.click("[data-risk-id=r-open]");
  await stage.waitFor("document.querySelector('.rk-two h1')?.textContent === 'Supplier may slip'");
  await stage.click(".rk-bar nav > [data-rk-act=jump][data-rk-value=r-accepted]");
  await stage.waitFor("document.querySelector('.rk-two h1')?.textContent === 'Review moves a day'");
  // On a small touch screen the counter is the only route to another result.
  const touch = async (enabled: boolean) => {
    const emulation = { enabled, maxTouchPoints: 1 };
    await command("Emulation.setTouchEmulationEnabled", emulation, sessionId);
    await stage.frameCommand("Emulation.setTouchEmulationEnabled", emulation);
    await stage.waitFor(`matchMedia('(pointer: coarse)').matches === ${enabled}`);
  };
  await browser.setViewport(320, 790);
  await touch(true);
  await stage.waitFor("innerWidth <= 360 && document.querySelector('#rk-jump-button')?.checkVisibility()");
  await stage.click("#rk-jump-button");
  await stage.waitFor("document.querySelector('#rk-jump [data-rk-value=r-open]')?.checkVisibility()");
  await stage.click("#rk-jump [data-rk-value=r-open]");
  await stage.waitFor("document.querySelector('.rk-two h1')?.textContent === 'Supplier may slip'");
  await touch(false);
  await browser.setViewport(1440, 900);
  await stage.waitFor("document.querySelector('.rk-bar nav > [data-rk-value=r-accepted]')?.checkVisibility()");
  await stage.click(".rk-bar nav > [data-rk-value=r-accepted]");
  await stage.waitFor("document.querySelector('.rk-two h1')?.textContent === 'Review moves a day'");
  await stage.click("[data-rk-act=back]");
  await stage.waitFor("document.activeElement?.dataset.riskId === 'r-accepted'");
  assert.equal(await stage.evaluate("document.querySelector('[data-rk-search]').value"), "Supplier");
  await stage.evaluate("(() => { const input = document.querySelector('[data-rk-search]'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await stage.waitFor("document.querySelectorAll('[data-risk-row]').length === 3");
  // The review picker: presets, then a calendar where days gone by cannot be picked and the arrow keys walk the days.
  await stage.click("[data-risk-id=r-mitigating]");
  await stage.waitFor("document.querySelector('[data-rk-section=review] [data-rk-act=pop]')?.checkVisibility()");
  await stage.click("[data-rk-section=review] [data-rk-act=pop]");
  await stage.waitFor("document.querySelector('[data-rk-calendar]')?.checkVisibility()");
  await stage.click("[data-rk-act=preset][data-rk-value='3']");
  await stage.waitFor("document.querySelector('[data-rk-calendar] button[aria-pressed=true]') && document.querySelector('#rk-review-time')?.value === '09:00'");
  await stage.click("[data-rk-form=review] [data-rk-act=dismiss]");
  await stage.waitFor("!document.querySelector('[data-rk-calendar]')");
  assert.equal(await stage.evaluate("!!document.querySelector('.rk-review')"), false, "picking a preset does not submit");
  await stage.click("[data-rk-section=review] [data-rk-act=pop]");
  await stage.waitFor("document.querySelector('[data-rk-calendar]')?.checkVisibility()");
  assert.equal(await stage.evaluate("document.querySelectorAll('input[type=date], input[type=time], input[type=datetime-local]').length"), 0);
  const pickerInView = `(() => {
    const pop = document.querySelector('.rk-pop').getBoundingClientRect(), page = document.querySelector('.rk').getBoundingClientRect();
    const button = document.querySelector('[data-rk-form=review] button[value=custom]'), rect = button.getBoundingClientRect();
    const cost = document.querySelector('[data-rk-form=review] [data-rk-review-usage]');
    return cost?.checkVisibility() && cost.textContent === globalThis.t.text('risk.review.usage') && cost.scrollWidth <= cost.clientWidth &&
      pop.left >= page.left && pop.right <= page.right && pop.top >= page.top && pop.bottom <= page.bottom &&
      button.contains(document.elementFromPoint(rect.right - 3, rect.top + rect.height / 2));
  })()`;
  assert.ok(await stage.evaluate(pickerInView), "the picker opens inside the page, nothing of it cut off");
  const today = await stage.evaluate<string>("(() => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })()");
  const tomorrow = await stage.evaluate<string>("(() => { const d = new Date(); d.setDate(d.getDate() + 1); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })()");
  assert.equal(await stage.evaluate(`[...document.querySelectorAll('[data-rk-calendar] td[data-date]')].every(cell => cell.querySelector('button').disabled === (cell.dataset.date < ${JSON.stringify(today)}))`), true);
  await stage.evaluate("document.querySelector('[data-rk-calendar] .mw-calendar__day[tabindex=\"0\"]').focus()");
  assert.equal(await stage.evaluate("document.activeElement.closest('td').dataset.date"), today);
  const picked = (day: string) => stage.waitFor(`document.querySelector('[data-rk-calendar] td[data-date="${day}"] .mw-calendar__day')?.getAttribute('aria-pressed') === 'true'`);
  await press(" ", "Space", 32);
  await picked(today);

  // A time already gone by today, or one that is not a time, is said, and nothing is scheduled; the picker keeps what was picked.
  const typeTime = (value: string) => stage.evaluate(`(() => { const box = document.querySelector('#rk-review-time'); box.value = ${JSON.stringify(value)};
    box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const unscheduled = async () => {
    await stage.waitFor("document.activeElement?.id === 'rk-review-time'");
    assert.ok(await stage.evaluate("document.querySelector('[data-rk-calendar]')?.checkVisibility() && !document.querySelector('[data-rk-section=review] .rk-review')"));
    await stage.evaluate("document.querySelector('[data-rk-calendar] .mw-calendar__day[tabindex=\"0\"]').focus()");
  };
  const hostToast = "document.querySelector('[data-toast], [data-molis-host-toast]')";
  const [pastTimeText, invalidTimeText] = await stage.evaluate<[string, string]>("[globalThis.t.text('risk.review.time-past'), globalThis.t.text('risk.review.time-invalid')]");
  await typeTime("00:00");
  await stage.click("[data-rk-form=review] button[value=custom]");
  await Promise.all([
    unscheduled(),
    browser.waitFor(`${hostToast}?.classList.contains('is-visible') && ${hostToast}.classList.contains('is-error') && ${hostToast}.dataset.mwState === 'failed' && ${hostToast}.textContent.includes(${JSON.stringify(pastTimeText)})`, 10_000),
  ]);
  assert.equal(await stage.evaluate("document.querySelector('.rk-toasts, .mw-toast')"), null);
  await press("ArrowRight", "ArrowRight", 39);
  await stage.waitFor(`document.activeElement?.closest('td')?.dataset.date === ${JSON.stringify(tomorrow)}`);
  assert.equal(await stage.evaluate("document.activeElement.tabIndex"), 0, "the day reached takes the Tab stop");
  await press(" ", "Space", 32);
  await picked(tomorrow);
  await typeTime("7pm");
  await stage.click("[data-rk-form=review] button[value=custom]");
  await Promise.all([
    unscheduled(),
    browser.waitFor(`${hostToast}?.classList.contains('is-visible') && ${hostToast}.classList.contains('is-error') && ${hostToast}.dataset.mwState === 'failed' && ${hostToast}.textContent.includes(${JSON.stringify(invalidTimeText)})`, 10_000),
  ]);
  assert.equal(await stage.evaluate("document.querySelector('.rk-toasts, .mw-toast')"), null);

  // RISK-07: editing the date must not join lines or rewrite the person's review instructions.
  const focus = "Check two  suppliers\n出荷予定を確認 <保留> 🟢";
  await stage.click("#rk-review-focus");
  await stage.frameCommand("Input.insertText", { text: focus });
  const focusField = "document.querySelector('#rk-review-focus').value";
  assert.equal(await stage.evaluate(focusField), focus);
  // Enter in the time field schedules the picked day at that time (not the first preset), shown as waiting, not running.
  await typeTime("1430");
  await stage.evaluate("document.querySelector('#rk-review-time').focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sessionId);
  await Promise.all([
    stage.waitFor("document.querySelector('[data-rk-section=review] .rk-review [data-mw-state]')?.dataset.mwState === 'ready'"),
    browser.waitFor(`${hostToast}?.classList.contains('is-visible') && !${hostToast}.classList.contains('is-error') && ${hostToast}.dataset.mwState === 'done' && ${hostToast}.textContent.includes('14:30')`, 10_000),
  ]);
  assert.equal(await stage.evaluate("document.querySelector('.rk-toasts, .mw-toast')"), null);
  assert.match(await stage.evaluate<string>("document.querySelector('.rk-review-at').textContent"), /14:30/u);
  assert.equal(await stage.evaluate("document.querySelectorAll('[data-rk-section=review] svg[data-ring-family=running]').length"), 0,
    "a scheduled review waits for its time; it does not spin");
  const savedFocus = "document.querySelector('.rk-review-focus')?.innerText";
  assert.equal(await stage.evaluate(savedFocus), focus);
  await browser.setViewport(390, 844);
  await stage.waitFor("innerWidth <= 390");
  const reopenReview = async () => {
    await stage.click("#rk-review-button");
    await stage.click('#rk-review [data-rk-value="review"]');
    await stage.waitFor("document.querySelector('#rk-review-focus')?.checkVisibility()");
    assert.equal(await stage.evaluate(focusField), focus);
  };
  await reopenReview();
  assert.ok(await stage.evaluate(pickerInView), "the action stays visible when rescheduling in a narrow pane");
  await typeTime("1615");
  await stage.click("[data-rk-form=review] button[value=custom]");
  await stage.waitFor("document.querySelector('.rk-review-at')?.textContent.includes('16:15')");
  assert.equal(await stage.evaluate(savedFocus), focus);

  await reopenReview();
  await typeTime("1620");
  await stage.click("#rk-review-focus");
  await stage.evaluate("document.querySelector('#rk-review-focus').select()");
  await stage.frameCommand("Input.insertText", { text: "Confirm delivery" });
  await stage.click("[data-rk-form=review] button[type=submit]");
  await browser.waitFor("typeof window.loseReviewReply === 'function'");
  assert.ok(await stage.evaluate(`['#rk-review-time', '#rk-review-focus', '[data-rk-calendar] [aria-pressed=true]', '[data-rk-act=preset]']
    .every(selector => document.querySelector(selector)?.matches(':disabled'))`));
  await browser.evaluate("window.loseReviewReply()");
  const check = 'dialog[open] [data-molis-failure-step="check_result"]';
  await stage.waitFor(`document.querySelector('${check}')?.checkVisibility()`);
  assert.equal(await stage.evaluate("document.querySelector('#rk-review-focus').value"), "Confirm delivery");
  await stage.click(check);
  await stage.waitFor("!document.querySelector('dialog[open]') && document.querySelector('.rk-review')?.innerText.includes('Confirm delivery')");
  assert.match(await stage.evaluate<string>("document.querySelector('.rk-review-at').textContent"), /16:20/u);
  assert.equal(await browser.evaluate("window.reviewWrites"), 3, "checking a result never schedules it again");
});

test("RISK-06 a completed review whose reply stays private opens its actual conversation", { timeout: 120_000 }, async t => {
  const reply = "承运商已确认周五送达。";
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, {
    projectPlugins: ["risk", "schedule"],
    prepareHome: async home => { await recordingTextModel(t, home, () => reply); },
  });
  assert.ok(b?.projectId && b.localHost);
  const project = b.projectId, reference = molisWorkHostProjectReference({ projectId: project, databasePath: b.databasePath });
  const client = bindActionClient(b.localHost.actionClient(reference),
    () => person([...RISK_WRITE, "schedule:read", "schedule:write"], project));
  const { risk } = await client.invoke(riskActions.create, { title: "交期", statement: "展板可能晚到", impact: "high", likelihood: "medium" });
  const risk_id = risk.risk_id, due = Date.now() + 3_600_000;
  await client.invoke(riskReviewActions.schedule, { risk_id, at: new Date(due).toISOString() });
  assert.deepEqual(await fireScheduleDue(b.homeDirectory, project, new Date(due + 1000)), { invoked: 1, failed: 0, skipped: 0 });
  const current = async () => (await client.invoke(riskReviewActions.get, { risk_id })).review;
  const review = await until(current, value => value?.state === "done", "the review finished");
  assert.ok(review?.work_id && !review.failed);
  assert.equal(review.result, null, "S-observation-records 14 keeps the answer out of the calling plugin");
  const stage = await pluginFrameBrowser(t, b, id);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project + "/?openPlugin=" + id }, b.sessionId));
  await stage.waitFor("document.querySelector('[data-risk-id]')?.checkVisibility()");
  await stage.click("[data-risk-id]");
  await stage.waitFor("document.querySelector('[data-rk-work]')?.checkVisibility()");
  assert.equal(await stage.evaluate("document.querySelector('[data-rk-section=review]').innerText.includes(globalThis.t.text('risk.review.no-result'))"), false);
  await stage.click("[data-rk-work]");
  await b.waitFor(`document.querySelector('[data-assistant-head]')?.dataset.about === ${JSON.stringify(review.work_id)}
    && document.querySelector('[data-assistant-thread]')?.innerText.includes(${JSON.stringify(reply)})`, 20_000);
});

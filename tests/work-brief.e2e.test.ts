import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { riskActions, RISK_PLUGIN_ID, RISK_WRITE } from "@molis-ai/molis-work-plugin-risk";
import { workBriefActions, WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_WRITE } from "@molis-ai/molis-work-plugin-work-brief";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { notifyPluginPage, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("129-2 Work Brief opens from the workbench, keeps references outside its frame and edits the current version", { timeout: 90_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("Winter orders", [WORK_BRIEF_PLUGIN_ID, RISK_PLUGIN_ID]);
  const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE, ...RISK_WRITE], project.project_id));
  const { risk } = await action.invoke(riskActions.create, { title: "Supplier delay", statement: "Ten days late", impact: "high", likelihood: "medium" });
  const subject = { kind: "risk", id: risk.risk_id };
  await action.invoke(workBriefActions.save, { request_id: "first", draft: { claims: [{ text: "On track" }] } });
  const text = 'Delivery <em>at risk</em> </script><script>window.ran=true</script>';
  const { version } = await action.invoke(workBriefActions.save, { request_id: "second", draft: {
    claims: [{ text, cites: [subject] }],
    attention: [{ subject, why: "Choose a supplier" }],
    next: [{ subject, text: "Compare alternatives", why: "Check price and availability", act: { kind: "assistant" } }],
  } });
  assert.ok(version);
  const topic = await action.invoke(workBriefActions.save, { request_id: "topic", new_topic: true, title: "January shipment", draft: { claims: [{ text: "Ship ten days later", supplied_by: "owner" }] } });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, WORK_BRIEF_PLUGIN_ID);
    const projectPath = "/projects/" + project.project_id + "/";
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(projectPath) });
    await page.wait("document.querySelector('[data-plugin-strip]') && window.molisShellStreams?.size");
    await page.click("[data-bar-menu=plugins]");
    await page.click(`[data-plugin-strip] [data-plugin-id="${WORK_BRIEF_PLUGIN_ID}"]`);
    await frame.waitFor("document.querySelector('[data-wb-slot=changed]')");
    assert.equal(await page.evaluate("!!document.querySelector('[data-work-brief-body]')"), false);
    assert.equal(await frame.evaluate("document.querySelector('.wb-claim__text').firstChild.textContent"), text);
    assert.equal(await frame.evaluate("!!(window.ran || document.querySelector('.wb-claims :is(em,script)'))"), false);
    await page.wait("document.querySelector('[data-framed-area] .surface-slot-body')?.innerText.includes('Supplier delay')");
    await frame.evaluate("window.rejections=[]; addEventListener('unhandledrejection', e => window.rejections.push(String(e.reason)))");
    await frame.click(".wb-fn");
    await frame.waitFor("document.querySelector('.wb-pop')?.innerText.includes('Supplier delay')");
    await frame.waitFor("[...document.querySelectorAll('[data-wb-slot]')].every(el => el.getBoundingClientRect().height > 0)");
    assert.deepEqual(await frame.evaluate(`[...new Set([...document.querySelectorAll('[data-wb-slot]')]
      .filter(el => el.dataset.id === ${JSON.stringify(risk.risk_id)} && !el.childElementCount).map(el => el.dataset.wbSlot))].sort()`),
      ["attention", "changed", "cite", "next"]);
    await frame.click(".wb-fn");
    const escape = async () => { for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); };
    // 91B-2: Escape puts a popover away and gives the focus back to what opened it, also after a click inside the popover.
    await frame.click(".wb-fn");
    await frame.waitFor("document.querySelector('.wb-pop')");
    await frame.click(".wb-pop .mw-preview-card");
    await escape();
    await frame.waitFor("!document.querySelector('.wb-pop') && document.activeElement?.matches('.wb-fn')");
    await frame.click(".wb-claim__edit");
    await frame.waitFor("document.activeElement?.dataset.wbFocus === 'editor'");
    assert.deepEqual(await frame.evaluate("[...document.querySelectorAll('.wb-edit .wb-actions button')].map(button => button.dataset.wbAct)"),
      ["remove-claim", "cancel-edit", "save-claim"], "Cancel on the left of the save it pairs with");
    await page.command("Input.insertText", { text: "cancel this" });
    for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await frame.waitFor("!document.querySelector('.wb-edit')");
    assert.equal(await frame.evaluate("document.activeElement?.matches('.wb-claim__edit')"), true, "the sentence's edit button has the focus again");
    assert.equal((await action.invoke(workBriefActions.get, {})).version?.version, version.version);
    await frame.click(".wb-claim__edit");
    await frame.waitFor("document.activeElement?.dataset.wbFocus === 'editor'");
    assert.equal(await frame.evaluate("document.activeElement.value"), text);
    await frame.evaluate("document.activeElement.select()");
    await page.command("Input.insertText", { text: "Rescheduled for Friday" });
    await frame.click("[data-wb-act=save-claim]");
    await frame.waitFor("document.querySelector('.wb-claim__text')?.textContent.includes('Rescheduled for Friday')");
    assert.equal((await action.invoke(workBriefActions.get, {})).version?.claims[0]?.text, "Rescheduled for Friday");
    await frame.click("[data-wb-value=ver]");
    await frame.click(`[data-wb-act=version][data-wb-value="${version.version}"]`);
    await frame.waitFor("document.querySelector('[data-wb-act=back]')");
    assert.equal(await frame.evaluate("document.querySelector('.wb-claim__text').firstChild.textContent"), text);
    await frame.click("[data-wb-act=back]");
    await frame.waitFor("document.querySelector('.wb-claim__text')?.textContent.includes('Rescheduled for Friday')");
    await frame.click("[data-wb-value=ver]");
    await frame.waitFor("document.querySelector('.wb-pop--end [data-wb-act=version]')");
    await frame.evaluate("document.querySelector('.wb-pop--end [data-wb-act=version]').focus()");
    await escape();
    await frame.waitFor("!document.querySelector('.wb-pop') && document.activeElement?.matches('[data-wb-value=ver]')");
    await frame.click("[data-wb-act=skip-next]");
    await page.wait("document.querySelector('[data-toast]')?.innerText.includes('Set aside')");
    assert.equal(await frame.evaluate("!!document.querySelector('.mw-toast:not([data-failure-toast])')"), false, "the page keeps no toast of its own");
    await page.viewport(390, 844);
    const help = "header button[aria-controls]";
    await frame.waitFor(`innerWidth <= 390 && document.querySelector('${help}')?.checkVisibility()`);
    for (const selector of ["header button[aria-haspopup=dialog]", "header button:not([aria-expanded])", help]) {
      assert.equal(await frame.evaluate(`(() => {
        const button = document.querySelector('${selector}');
        if (!button?.checkVisibility()) return false;
        const r = button.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
          && button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      })()`), true, selector);
    }
    await frame.click(help);
    await frame.waitFor("document.querySelector('[role=dialog]')?.checkVisibility()");
    for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await frame.waitFor(`!document.querySelector('[role=dialog]') && document.activeElement.matches('${help}')`);
    assert.deepEqual(await frame.evaluate("window.rejections"), [], "repainting must release outstanding references cleanly");
    await page.viewport(1440, 900);
    await page.command("Page.navigate", { url: home.origin + projectPath + "?openPlugin=" + WORK_BRIEF_PLUGIN_ID + "&openItem=" + encodeURIComponent(topic.brief.brief_id) });
    await page.wait("document.querySelector('[data-plugin-strip]') && window.molisShellStreams?.size");
    await frame.waitFor("document.querySelector('.wb-claims')?.innerText.includes('Ship ten days later')");
    await page.wait(`document.querySelector('[data-tab-kind=item][data-item-id=${JSON.stringify(topic.brief.brief_id)}]')`);
  } finally { await browser.close(); }
});

test("a refresh that lands during a press or under open Help keeps the Work Brief controls the person is using", { timeout: 90_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("Winter orders", [WORK_BRIEF_PLUGIN_ID, RISK_PLUGIN_ID]);
  const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE, ...RISK_WRITE], project.project_id));
  const { risk } = await action.invoke(riskActions.create, { title: "Supplier delay", statement: "Ten days late", impact: "high", likelihood: "medium" });
  const save = async (claims: string[]) => (await action.invoke(workBriefActions.save, { request_id: claims.join(), draft: {
    claims: claims.map(text => ({ text })), attention: [{ subject: { kind: "risk", id: risk.risk_id }, why: "Choose a supplier" }] } })).brief.brief_id;
  await save(["On track"]);
  const briefId = await save(["On track", "Supplier replied"]);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, WORK_BRIEF_PLUGIN_ID);
    await page.command("Page.navigate", { url: `${home.origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${project.project_id}/?openPlugin=${WORK_BRIEF_PLUGIN_ID}`)}` });
    await frame.waitFor("[...document.querySelectorAll('[data-wb-slot]')].some(el => el.getBoundingClientRect().height > 0)");
    const help = "header button[aria-controls]", dialog = "document.querySelector('[role=dialog]')";
    const escape = async () => { for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); };
    // Another writer's sentence reaches the page: the brief is read again and drawn with something new in it.
    const refreshed = async (text: string) => {
      await action.invoke(workBriefActions.edit, { brief_id: briefId, text });
      await frame.waitFor(`document.querySelector('.wb-claims').innerText.includes(${JSON.stringify(text)})`);
    };
    const pressAcross = async (target: string, refresh: () => Promise<void>) => {
      const at = { ...await frame.point(target), button: "left", clickCount: 1 };
      await page.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
      try { await refresh(); }
      finally { await page.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }); }
    };

    await pressAcross(help, () => refreshed("Written during the press"));
    await frame.waitFor(`${dialog}?.checkVisibility()`);
    await refreshed("Written under open Help");
    assert.equal(await frame.evaluate(`${dialog}?.checkVisibility()`), true, "the refresh leaves Help open");
    await escape();
    await frame.waitFor(`!${dialog} && document.activeElement?.matches(${JSON.stringify(help)})`);

    // The page's own controls: the version button in the head, and the sentence button that has the focus.
    await pressAcross("[data-wb-value=ver]", () => refreshed("Written during the second press"));
    await frame.waitFor("document.querySelector('.wb-pop--end [data-wb-act=version]')");
    await escape();
    await frame.evaluate("window.kept = document.querySelector('.wb-claim__edit'); window.kept.focus()");
    await refreshed("Written while a sentence has the focus");
    assert.equal(await frame.evaluate("document.activeElement === window.kept && window.kept.isConnected"), true);

    // A refresh that reads the same brief changes nothing on the page.
    await frame.waitFor("!document.querySelector('.wb .mw-loading')");
    await frame.evaluate("window.changes = 0; new MutationObserver(records => { window.changes += records.length; }).observe(document.querySelector('[data-work-brief-body]'), { childList: true, subtree: true })");
    await page.evaluate("performance.clearResourceTimings()");
    notifyPluginPage({ homeDirectory: home.home, projectId: project.project_id }, WORK_BRIEF_PLUGIN_ID);
    // The brief, then its comparison with the version before.
    await page.wait("performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/api/host/plugin-page-actions')).length >= 2");
    await frame.evaluate("new Promise(resolve => setTimeout(resolve, 100))");
    assert.equal(await frame.evaluate("window.changes"), 0);
  } finally { await browser.close(); }
});

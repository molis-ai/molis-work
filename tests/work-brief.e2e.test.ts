import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { riskActions, RISK_PLUGIN_ID, RISK_WRITE } from "@molis-ai/molis-work-plugin-risk";
import { workBriefActions, WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_WRITE } from "@molis-ai/molis-work-plugin-work-brief";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { notifyPluginPage, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { captureIndex } from "./fixtures/reading-index.js";

/** Check the open list before a click can scroll anything into view. */
async function openVersions(frame: Awaited<ReturnType<typeof pluginFrameBrowser>>, version: number) {
  const choice = `.wb-pop--end [data-wb-act=version][data-wb-value="${version}"]`;
  await frame.click("[data-wb-value=ver]");
  await frame.waitFor(`document.querySelector('${choice}')?.checkVisibility() &&
    document.querySelector('.wb-pop--end').getAnimations().every(animation => animation.playState === 'finished')`);
  const layout = await frame.evaluate<{ inside: boolean; reachable: boolean }>(`(() => {
    const button = document.querySelector('${choice}'), menu = button.closest('.wb-pop--end');
    const panel = menu.getBoundingClientRect(), item = button.getBoundingClientRect();
    const hit = document.elementFromPoint(item.left + item.width / 2, item.top + item.height / 2);
    return {
      inside: panel.left >= 0 && panel.right <= innerWidth && panel.top >= 0 && panel.bottom <= innerHeight
        && item.left >= panel.left && item.right <= panel.right && item.top >= panel.top && item.bottom <= panel.bottom,
      reachable: !button.disabled && item.width > 0 && item.height > 0 && button.contains(hit),
      viewport: [innerWidth, innerHeight], panel: panel.toJSON(), item: item.toJSON(), hit: hit?.tagName
    };
  })()`);
  assert.ok(layout.inside && layout.reachable, JSON.stringify(layout));
  return choice;
}

test("PTOC-06 Work Brief keeps a draft across chapter and version changes and clips rows at the header", { timeout: 90_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("冬日市集", [WORK_BRIEF_PLUGIN_ID, RISK_PLUGIN_ID]);
  const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE, ...RISK_WRITE], project.project_id));
  const { risk } = await action.invoke(riskActions.create, { title: "北门临时封路", statement: "周五下午北门无法通车。", impact: "high", likelihood: "medium" });
  const subject = { kind: "risk", id: risk.risk_id };
  await action.invoke(workBriefActions.save, { request_id: "first", draft: { claims: [{ text: "原计划从北门进场。" }] } });
  const { version, brief } = await action.invoke(workBriefActions.save, { request_id: "second", draft: {
    claims: [
      { text: "北门周五下午封路，餐车进场要改走东门。", cites: [subject] },
      { text: "已经有 26 家摊主确认参加，另有 3 家在等用电安排。" },
      { text: "雨棚周四送到，志愿者先在长廊试搭两顶。" },
    ],
    attention: [{ subject, why: "今天要敲定餐车走哪条路。" }],
    next: [{ subject, text: "通知摊主改从东门进场", why: "给司机留出绕行时间", act: { kind: "assistant" } }],
  } });
  assert.ok(version);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const client = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const frame = await pluginFrameBrowser(t, client, WORK_BRIEF_PLUGIN_ID);
    const projectPath = `/projects/${project.project_id}/?openPlugin=${WORK_BRIEF_PLUGIN_ID}&openItem=${encodeURIComponent(brief.brief_id)}`;
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(projectPath) });
    const toggle = ".mw-reading-index__toggle", list = ".mw-reading-index__list";
    const sections = () => frame.evaluate(`[...document.querySelectorAll('${list} button')].map(node => node.textContent)`);
    const text = pageText("zh", "work-brief");
    const chapters = [text("work-brief.sec.sources"), text("work-brief.sec.now"), text("work-brief.sec.attention"), text("work-brief.sec.changes"), text("work-brief.sec.next")];
    await frame.waitFor(`document.querySelector('${toggle}')?.checkVisibility()`);
    await page.wait("document.querySelector('[data-framed-area] .surface-slot-body')?.innerText.includes('北门临时封路')");
    await frame.click(toggle);
    assert.deepEqual(await sections(), chapters);
    await captureIndex(client, "work-brief");
    await frame.click(list + " button:nth-child(2)");
    await frame.waitFor("document.activeElement?.id === 'wb-now'");
    await frame.click(".wb-claim__edit");
    await frame.waitFor("document.activeElement?.dataset.wbFocus === 'editor'");
    await frame.evaluate("document.activeElement.select()");
    await page.command("Input.insertText", { text: "改从东门进场，待确认。" });
    await page.viewport(390, 844);
    await frame.waitFor("document.querySelector('.mw-reading-index__chapter')?.checkVisibility()");
    await frame.click(toggle);
    await frame.click(list + " button:last-child");
    await frame.waitFor(`document.activeElement?.id === 'wb-next' && document.querySelector('.mw-frame__panel').scrollTop > 0 && document.querySelector('.mw-reading-index__chapter').textContent === ${JSON.stringify(chapters.at(-1))}`);
    assert.ok(await frame.evaluate(`(() => {
      const panel = document.querySelector('.mw-frame__panel').getBoundingClientRect();
      const next = document.querySelector('#wb-next').getBoundingClientRect();
      return next.top >= panel.top && next.bottom <= panel.bottom;
    })()`));
    assert.equal(await frame.evaluate("document.querySelector('[data-wb-focus=editor]').value"), "改从东门进场，待确认。");
    assert.equal((await action.invoke(workBriefActions.get, {})).version?.version, version.version);
    // The shell draws object rows outside the plugin frame. A row scrolled under the header must stop intercepting clicks.
    const paneTop = await frame.evaluate<number>("document.querySelector('.mw-frame__panel').getBoundingClientRect().top");
    const frameTop = `document.querySelector('iframe[data-plugin-frame="${WORK_BRIEF_PLUGIN_ID}"]').getBoundingClientRect().top`;
    await page.wait(`(() => {
      const rows = [...document.querySelectorAll('[data-framed-area] .surface-slot-body')].filter(row => row.checkVisibility({ visibilityProperty: true }));
      return rows.some(row => row.innerText.includes('北门临时封路') && row.getBoundingClientRect().bottom < innerHeight)
        && rows.every(row => row.getBoundingClientRect().top >= ${frameTop} + ${paneTop} - 1);
    })()`);
    await captureIndex(client, "work-brief-narrow");
    await frame.click(toggle);
    await frame.click(list + " button:nth-child(2)");
    const editor = "document.querySelector('[data-wb-focus=editor]')";
    const draft = () => frame.evaluate(`[${editor}.value, ${editor}.selectionStart, ${editor}.selectionEnd, ${editor}.selectionDirection]`);
    const selected = ["改从东门进场，待确认。", 2, 5, "backward"];
    await frame.evaluate(`${editor}.setSelectionRange(2, 5, "backward")`);
    await openVersions(frame, 1);
    for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await frame.waitFor("!document.querySelector('.wb-pop') && document.activeElement?.matches('[data-wb-value=ver][aria-expanded=false]')");
    assert.deepEqual(await draft(), selected);
    const previous = await openVersions(frame, 1);
    assert.deepEqual(await draft(), selected);
    await frame.click(previous);
    await frame.waitFor("document.querySelector('[data-wb-act=back]')");
    assert.deepEqual(await sections(), chapters.slice(0, 2));
    assert.equal(await frame.evaluate(editor), null);
    assert.ok(await frame.evaluate("document.querySelector('.wb-claims').innerText.includes('原计划从北门进场。')"));
    await frame.click("[data-wb-act=back]");
    await frame.waitFor("document.querySelector('#wb-next')");
    assert.deepEqual(await sections(), chapters);
    assert.deepEqual(await draft(), selected);
    const unchanged = (await action.invoke(workBriefActions.get, {})).version;
    assert.equal(unchanged?.version, version.version);
    assert.equal(unchanged?.claims[0]?.text, version.claims[0]?.text);
    await frame.click("[data-wb-act=refresh]");
    await frame.waitFor("document.querySelector('.mw-frame__panel > .mw-alert') && !document.querySelector('[data-wb-act=refresh]').disabled");
    assert.deepEqual(await draft(), selected);
    await frame.click("[data-wb-act=cancel-edit]");
    await frame.click(".wb-claim__edit");
    await frame.waitFor(`${editor}?.value === ${JSON.stringify(version.claims[0]!.text)}`);
    await frame.click("[data-wb-act=cancel-edit]");

    // The same row is half visible before and after a single scroll, on opposite edges.
    await page.viewport(390, 420);
    await frame.waitFor("innerHeight < 420");
    const row = "document.querySelector('[data-wb-slot=attention]')";
    const panel = "document.querySelector('.mw-frame__panel')";
    const atEdge = async (edge: "top" | "bottom") => {
      const delta = `(${row}.getBoundingClientRect().top + ${row}.getBoundingClientRect().height / 2 - ${panel}.getBoundingClientRect().${edge})`;
      await frame.evaluate(`${panel}.scrollTop += ${delta}`);
      await frame.waitFor(`${row}.offsetHeight > 0 && Math.abs(${delta}) <= 1 && ${row}.checkVisibility({visibilityProperty:true}) === ${edge === "bottom"}`);
    };
    await atEdge("bottom");
    await atEdge("top");
    await frame.evaluate(`${panel}.scrollTop -= ${row}.offsetHeight`);
    await frame.waitFor(`${row}.checkVisibility({visibilityProperty:true})`);
    await page.viewport(1024, 820);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await frame.waitFor("document.querySelector('.mw-reading-index__marks').checkVisibility()");
    await frame.click(toggle);
    await frame.click(list + " button:nth-child(3)");
    await frame.waitFor("document.activeElement?.id === 'wb-attention'");
    await page.wait("document.querySelector('[data-framed-area] .surface-slot-body')?.innerText.includes('北门临时封路')");
    await frame.click(toggle);
    await captureIndex(client, "work-brief-medium");
    await frame.click(list + " button:last-child");
    await frame.waitFor("document.activeElement?.id === 'wb-next'");
  } finally { await browser.close(); }
});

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
    // It opens on the scheduled issues; the main brief is one press from there.
    await frame.waitFor("document.querySelector('.wi-first')?.checkVisibility()");
    await frame.click("[data-wb-act=main]");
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
    const previous = await openVersions(frame, version.version);
    await frame.click(previous);
    await frame.waitFor("document.querySelector('[data-wb-act=back]')");
    assert.equal(await frame.evaluate("document.querySelector('.wb-claim__text').firstChild.textContent"), text);
    await frame.click("[data-wb-act=back]");
    await frame.waitFor("document.querySelector('.wb-claim__text')?.textContent.includes('Rescheduled for Friday')");
    await openVersions(frame, version.version);
    await frame.evaluate("document.querySelector('.wb-pop--end [data-wb-act=version]').focus()");
    await escape();
    await frame.waitFor("!document.querySelector('.wb-pop') && document.activeElement?.matches('[data-wb-value=ver]')");
    await frame.click("[data-wb-act=skip-next]");
    const skipped = pageText("en", "work-brief")("work-brief.next.skipped-toast");
    await page.wait(`document.querySelector('[data-toast]')?.innerText.includes(${JSON.stringify(skipped)})`);
    assert.equal(await frame.evaluate("!!document.querySelector('.mw-toast:not([data-failure-toast])')"), false, "the page keeps no toast of its own");
    await page.viewport(390, 844);
    const help = "header button[aria-controls]";
    await frame.waitFor(`innerWidth <= 390 && document.querySelector('${help}')?.checkVisibility()`);
    for (const selector of ["header button[aria-haspopup=dialog]", "header [data-mw-open-directory]", "header [data-wb-act=refresh]", help]) {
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

test("Work Brief keeps the submitted sentence intact until a slow save returns, then allows corrections after a refusal", { timeout: 90_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("冬日市集", [WORK_BRIEF_PLUGIN_ID]);
  const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE], project.project_id));
  const first = await action.invoke(workBriefActions.save, { request_id: "start", draft: { claims: [{ text: "从北门进场。" }] } });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1024, 820);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, WORK_BRIEF_PLUGIN_ID);
    const path = `/projects/${project.project_id}/?openPlugin=${WORK_BRIEF_PLUGIN_ID}`;
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(path) });
    const editor = "document.querySelector('[data-wb-focus=editor]')";
    const submit = async (value: string) => {
      await frame.evaluate(editor + ".select()");
      await frame.frameCommand("Input.insertText", { text: value });
      assert.equal(await frame.evaluate(editor + ".value"), value);
      await frame.click("[data-wb-act=save-claim]");
      await page.wait("typeof window.finishEdit === 'function'");
      try {
        await frame.evaluate(editor + ".focus()");
        await frame.frameCommand("Input.insertText", { text: "还没提交的改动" });
        assert.equal(await frame.evaluate(editor + ".value"), value);
        assert.equal(await frame.evaluate("document.querySelector('[data-wb-act=cancel-edit]').disabled"), true);
        for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        assert.equal(await frame.evaluate(editor + "?.value"), value);
      } finally { await page.evaluate("window.finishEdit()"); }
    };
    await frame.waitFor("document.querySelector('.wb-claim__edit')");
    // The frame's request goes through the workbench bridge. Hold only the edit, after the page has mounted.
    await page.evaluate(`(() => {
      const request = window.molisWorkRequest;
      let edits = 0;
      window.molisWorkRequest = Object.assign(async (url, options) => {
        if (options?.body?.reference?.capability_id !== "work-brief.briefs.edit") return request(url, options);
        const reply = ++edits === 1 ? Response.json({ error: "暂时无法保存" }, { status: 503 }) : await request(url, options);
        await new Promise(resolve => { window.finishEdit = () => { delete window.finishEdit; resolve(); }; });
        return reply;
      }, request);
    })()`);
    await frame.click(".wb-claim__edit");
    await frame.waitFor(editor + "?.value === '从北门进场。'");
    await submit("改从东门进场。");
    await frame.waitFor(editor + "?.readOnly === false && !document.querySelector('[data-wb-act=save-claim]').disabled");
    assert.equal(await frame.evaluate(editor + ".value"), "改从东门进场。");
    assert.equal((await action.invoke(workBriefActions.get, {})).version?.version, first.version!.version);
    const corrected = "改从东门进场。\n  只限餐车。";
    await submit(corrected);
    await frame.waitFor(`document.querySelector('.wb-words')?.textContent === ${JSON.stringify(corrected)}`);
    const current = (await action.invoke(workBriefActions.get, {})).version!;
    assert.equal(current.version, first.version!.version + 1);
    assert.deepEqual(current.claims.map(claim => claim.text), [corrected]);
  } finally { await browser.close(); }
});

test("WBR-05 Work Brief keeps edits separate by sentence, including a plus sign and an inherited property name as ids", { timeout: 90_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("来月の予定", [WORK_BRIEF_PLUGIN_ID]);
  const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE], project.project_id));
  const { brief } = await action.invoke(workBriefActions.save, { request_id: "start", draft: { claims: [] } });
  const brief_id = brief.brief_id;
  await action.invoke(workBriefActions.edit, { brief_id, claim_id: "+", text: "月曜に発送" });
  await action.invoke(workBriefActions.edit, { brief_id, claim_id: "__proto__", text: "金曜に納品" });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(390, 844);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, WORK_BRIEF_PLUGIN_ID);
    const path = `/projects/${project.project_id}/?openPlugin=${WORK_BRIEF_PLUGIN_ID}`;
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=ja&next=" + encodeURIComponent(path) });
    const words = pageText("ja", "work-brief");
    const first = '[data-wb-key="+"] .wb-claim__edit', second = '[data-wb-key="__proto__"] .wb-claim__edit';
    const editor = "document.querySelector('[data-wb-focus=editor]')";
    await frame.waitFor("document.querySelectorAll('.wb-claim__edit').length === 2");
    assert.equal(await frame.evaluate(`document.querySelector('${first}').getAttribute('aria-label')`), words("work-brief.claim.edit-number", { index: 1 }));
    await frame.click(first);
    await frame.waitFor(editor + "?.value === '月曜に発送'");
    assert.equal(await frame.evaluate("document.querySelectorAll('.wb-edit').length"), 1);
    const draft = "火曜に発送\n午後  2 時まで";
    await frame.evaluate(editor + ".select()");
    await page.command("Input.insertText", { text: draft });
    await frame.evaluate(editor + ".setSelectionRange(1, 3)");
    await frame.click(second);
    await frame.waitFor(editor + "?.value === '金曜に納品'");
    await frame.click(first);
    await frame.waitFor(editor + "?.value === " + JSON.stringify(draft));
    assert.deepEqual(await frame.evaluate(`[${editor}.selectionStart, ${editor}.selectionEnd]`), [1, 3]);
    await frame.click("[data-wb-act=save-claim]");
    await frame.waitFor(`document.querySelector('.wb-words')?.innerText === ${JSON.stringify(draft)}`);
    const current = (await action.invoke(workBriefActions.get, { brief_id })).version!;
    assert.deepEqual(current.claims.map(claim => [claim.claim_id, claim.text]), [["+", draft], ["__proto__", "金曜に納品"]]);
    const waiting = await action.invoke(workBriefActions.save, { brief_id, request_id: "conflict", draft: { claims: [] } });
    assert.equal(waiting.proposal?.conflicts.length, 2);
    await frame.waitFor("document.querySelectorAll('.wb-conflict').length === 2");
    const disabled = "document.querySelector('[data-wb-act=resolve]').disabled";
    await frame.click('[data-wb-value="mine:+"]');
    assert.equal(await frame.evaluate(disabled), true, "the second sentence still needs a choice");
    await frame.click('[data-wb-value="mine:__proto__"]');
    await frame.waitFor("!" + disabled);
    // Hold the first request until another window has changed this sentence and put the same wording back.
    await frame.click('[data-wb-value="theirs:+"]');
    await page.evaluate(`(() => {
      const request = window.molisWorkRequest;
      let first = true;
      window.molisWorkRequest = Object.assign(async (url, options) => {
        if (options?.body?.reference?.capability_id !== "work-brief.proposals.resolve") return request(url, options);
        if (first) {
          first = false;
          await new Promise(resolve => { window.submitMerge = () => { delete window.submitMerge; resolve(); }; });
          return request(url, options);
        }
        const reply = await request(url, options);
        await new Promise(resolve => { window.finishMerge = () => { delete window.finishMerge; resolve(); }; });
        return reply;
      }, request);
    })()`);
    await frame.click("[data-wb-act=resolve]");
    await page.wait("typeof window.submitMerge === 'function'");
    try {
      await action.invoke(workBriefActions.edit, { brief_id, claim_id: "+", text: "木曜に発送" });
      await action.invoke(workBriefActions.edit, { brief_id, claim_id: "+", text: draft });
    } finally { await page.evaluate("window.submitMerge()"); }
    await frame.waitFor(`document.querySelector('[data-wb-key="+"] .wb-conflict__title')?.innerText.includes(${JSON.stringify(words("work-brief.proposal.changed"))})`);
    assert.equal(await frame.evaluate(disabled), true);
    assert.deepEqual(await frame.evaluate(`[...document.querySelectorAll('[data-wb-act=pick][aria-pressed=true]')].map(button => button.dataset.wbValue)`), ["mine:__proto__"]);
    const reread = await action.invoke(workBriefActions.get, { brief_id });
    assert.equal(reread.proposal?.proposal_id, waiting.proposal?.proposal_id);
    assert.equal(reread.version!.version, current.version + 2);
    assert.equal(reread.version!.claims[0]?.text, draft);
    await frame.click('[data-wb-value="mine:+"]');
    await frame.waitFor("!" + disabled);
    await frame.click("[data-wb-act=resolve]");
    await page.wait("typeof window.finishMerge === 'function'");
    try {
      assert.deepEqual(await frame.evaluate("[...document.querySelectorAll('[data-wb-act=pick]')].map(button => button.disabled)"), [true, true, true, true]);
      await frame.evaluate(`document.querySelector('[data-wb-value="theirs:+"]').click()`);
      assert.equal(await frame.evaluate(`document.querySelector('[data-wb-value="mine:+"]').getAttribute('aria-pressed')`), "true");
    } finally { await page.evaluate("window.finishMerge()"); }
    await frame.waitFor("document.querySelectorAll('.wb-words').length === 2");
    assert.equal((await action.invoke(workBriefActions.get, { brief_id })).proposal, null);
  } finally { await browser.close(); }
});

test("a refresh that lands during a press or under open Help keeps the Work Brief controls the person is using", { timeout: 90_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("Winter orders", [WORK_BRIEF_PLUGIN_ID, RISK_PLUGIN_ID]);
  const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE, ...RISK_WRITE], project.project_id));
  const { risk } = await action.invoke(riskActions.create, { title: "Supplier delay", statement: "Ten days late", impact: "high", likelihood: "medium" });
  const save = async (claims: string[]) => (await action.invoke(workBriefActions.save, { request_id: claims.join(), draft: {
    claims: claims.map(text => ({ text })), attention: [{ subject: { kind: "risk", id: risk.risk_id }, why: "Choose a supplier" }] } })).brief.brief_id;
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, WORK_BRIEF_PLUGIN_ID);
    await page.command("Page.navigate", { url: `${home.origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${project.project_id}/?openPlugin=${WORK_BRIEF_PLUGIN_ID}`)}` });
    const help = "header button[aria-controls]", dialog = "document.querySelector('[role=dialog]')";
    const escape = async () => { for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); };
    await frame.waitFor("document.querySelector('[data-wb-act=main]')?.checkVisibility()");
    await frame.click("[data-wb-act=main]");
    await frame.waitFor("document.querySelector('.wb-frame')");
    // Saving the very first version replaces the empty state while Help owns focus.
    await frame.waitFor(`document.querySelector('${help}')?.checkVisibility()`);
    await frame.click(help);
    await frame.waitFor(`${dialog}?.checkVisibility()`);
    await save(["On track"]);
    await frame.waitFor("document.querySelector('.wb-claims')?.innerText.includes('On track')");
    assert.equal(await frame.evaluate(`${dialog}?.checkVisibility()`), true);
    await escape();
    await frame.waitFor(`!${dialog} && document.activeElement?.matches(${JSON.stringify(help)})`);
    const briefId = await save(["On track", "Supplier replied"]);
    await frame.waitFor("document.querySelector('.wb-claims')?.innerText.includes('Supplier replied')");
    await frame.waitFor("[...document.querySelectorAll('[data-wb-slot]')].some(el => el.getBoundingClientRect().height > 0)");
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

    // WBR-05: a second window saved a sentence while the person was choosing between it and the draft.
    const { edits, version } = await action.invoke(workBriefActions.get, { brief_id: briefId });
    const [a, b] = edits;
    assert.ok(a && b && version);
    await action.invoke(workBriefActions.save, { request_id: "proposal", draft: {
      claims: version.claims.map(({ claim_id, text }) => ({ claim_id, text: claim_id === a.claim_id || claim_id === b.claim_id ? "Arrives on Friday before noon" : text })),
    } });
    const take = `[data-wb-value="theirs:${a.claim_id}"]`, keep = `[data-wb-value="mine:${b.claim_id}"]`;
    await frame.click(take);
    await frame.click(keep);
    await frame.evaluate(`document.querySelector('${keep}').focus()`);
    const text = "Arrives on Friday\nbefore noon";
    const change = () => action.invoke(workBriefActions.edit, { brief_id: briefId, claim_id: a.claim_id, text });
    await change();
    const pair = `[...document.querySelector('${take}').closest('.wb-conflict').querySelectorAll('.wb-conflict__pair p')].map(p => p.innerText)`;
    await frame.waitFor(`(${pair})[0] === ${JSON.stringify(text)}`);
    assert.deepEqual(await frame.evaluate(pair), [text, "Arrives on Friday before noon"]);
    assert.ok(await frame.evaluate(`document.activeElement?.matches('${keep}[aria-pressed=true]')`));

    // Even saving the same words again invalidates the previous choice and a press begun on that edit.
    await frame.click(take);
    await frame.waitFor("document.querySelector('[data-wb-act=resolve]')?.disabled === false");
    await pressAcross(take, async () => {
      await change();
      await frame.waitFor("document.querySelector('[data-wb-act=resolve]').disabled");
    });
    assert.ok(await frame.evaluate(`document.querySelector('${take}[aria-pressed=false]') && !!document.querySelector('${keep}[aria-pressed=true]')`));
    await frame.click(`[data-wb-value="mine:${a.claim_id}"]`);
    await frame.click("[data-wb-act=resolve]");
    await frame.waitFor("!document.querySelector('[data-wb-act=resolve]')");
    const after = await action.invoke(workBriefActions.get, { brief_id: briefId });
    assert.equal(after.proposal, null);
    assert.deepEqual([a, b].map(edit => after.version!.claims.find(claim => claim.claim_id === edit.claim_id)?.text), [text, b.text]);
  } finally { await browser.close(); }
});

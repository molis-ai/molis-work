import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, bindWorkflowContentHandlers, defineWorkflowContentActions } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_PROVIDER_ID, placementActions } from "@molis-ai/molis-work-contracts/services/placement";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { feedContentActions } from "@molis-ai/molis-work-plugin-feed";
import { lingguangContentActions } from "@molis-ai/molis-work-plugin-lingguang";
import { pagesContentActions } from "@molis-ai/molis-work-plugin-pages";
import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("124-6 a message turned into a goal, or into something of a plugin Feed does not know, stays in front with a card that opens what was made", { timeout: 150_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["feed", "goals", "lingguang", "pages", "dataset", "form", "ppt"], requireChrome: true });
  assert.ok(browser?.localHost, "A dedicated Chrome is required");
  const FEED = builtinPluginUuid("feed"), projectId = browser.projectId!;
  const { source } = await createLocalFeedSourceService(browser.store.db, projectId).register({ kind: "web_query", query: "open-air cinema" });
  const title = "山谷影社想一起办露天放映";
  createLocalFeedApplication(browser.store.db, undefined, projectId).ingestItem({ source, externalId: "one", title, summary: "", body: "手上有 200 套折叠椅。", url: "https://example.com/valley-cinema",
    occurredAt: new Date().toISOString(), attention: false });
  await browser.setViewport(1440, 900);
  const { click, waitFor, evaluate } = await pluginFrameBrowser(t, browser, FEED);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${FEED}` }, browser.sessionId));
  await browser.surfaceReady(FEED);
  await waitFor("document.querySelector('[data-feed-entry-id]')?.checkVisibility()");
  await click("[data-feed-entry-id]");
  const card = (words: string) => browser.waitFor(`[...document.querySelectorAll('.placement-toast')].some(card => card.checkVisibility() && card.innerText.includes(${JSON.stringify(words)}))`, 15_000);

  // Opening a message marks it read, which draws its page once more: press only what stays.
  const openMore = async () => {
    const trigger = "[data-feed-detail-read=read] [data-feed-more] > summary";
    await waitFor(`document.querySelector('${trigger}')?.checkVisibility()`);
    await click(trigger);
    await waitFor("document.querySelector('[data-feed-detail-read=read] [data-feed-convert]')?.checkVisibility()");
  };
  await openMore();
  await waitFor("document.querySelector('[data-feed-detail-read=read] [data-feed-action=promote]')?.checkVisibility()");
  await click("[data-feed-action=promote]");
  await card(title);
  assert.equal(await browser.evaluate("document.body.dataset.desktopSurface"), FEED, "the message stays in front");
  await waitFor("document.querySelector('[data-destination-state=promoted]')");

  await openMore();
  await click("[data-feed-convert]");
  const dialog = "dialog.placement-dialog[open]";
  await browser.waitFor(`document.querySelector('${dialog} .placement-choice')`, 10_000);
  const offered = await browser.evaluate<string[]>(`[...document.querySelectorAll('${dialog} .placement-choice')].map(choice => choice.innerText.trim())`);
  assert.ok(offered.some(choice => choice.includes("灵光")), offered.join());
  assert.ok(offered.includes("事项"), "a target is called what its owner calls it in this language: " + offered.join());
  assert.ok(!offered.includes("数据表"), "a message is not a table: " + offered.join());
  assert.ok(!offered.some(choice => /Feed|Inbox|目标|Goal|Event/u.test(choice)), "nothing the page has its own button for, and nothing that cannot be made from a message: " + offered.join());
  await browser.evaluate(`[...document.querySelectorAll('${dialog} .placement-choice')].find(choice => choice.innerText.includes('灵光')).querySelector('input').click()`);
  await browser.click(`${dialog} [data-placement-confirm]`);
  await browser.waitFor(`!document.querySelector('${dialog}')`, 15_000);
  await card("已转换为");
  assert.equal(await evaluate("document.querySelector('[data-feed-detail] h1').textContent"), title, "the message is as it was");

  // What was made can go back to the message's own address; the platform's internal one is nobody's to read.
  const reference = molisWorkHostProjectReference({ projectId, databasePath: browser.databasePath }), person = await browser.localHost.localPersonContext(reference);
  const actions = bindActionClient(browser.localHost.actionClient(reference), () => person);
  const { items: [message] } = await actions.invoke(feedContentActions.list, {});
  await actions.invoke({ ...placementActions.convert, provider_id: PLACEMENT_PROVIDER_ID }, { source: { kind: "feed_item", id: message!.item_id, project_id: projectId }, to: { station: "pages" }, to_project_id: projectId, request_id: "as-page" });
  for (const station of [lingguangContentActions, pagesContentActions]) {
    const { items: [made] } = await actions.invoke(station.list, {});
    const { body } = await actions.invoke(station.read, { item_id: made!.item_id });
    assert.ok(body.includes("200 套折叠椅") && body.includes("https://example.com/valley-cinema"), body);
    assert.doesNotMatch(body, /molis-source/u);
  }

  // A card on the work line is text too: tables are not offered for it, and naming one is refused.
  const line = (path: string, body: object) => browser.evaluate<{ targets?: { place: string }[]; code?: string }>(`molisWorkRequest(${JSON.stringify(`/projects/${projectId}/api/mainline/${path}`)}, { body: ${JSON.stringify(body)} }).catch(error => ({ code: error.code }))`);
  const places = (await line("receive/targets", {})).targets!.map(target => target.place);
  assert.ok(places.includes("station:lingguang") && !places.includes("station:dataset"), places.join());
  assert.equal((await line("receive", { title, text: "你好，\n有折叠椅，还有幕布，还有音响", place: "station:dataset", source: { kind: "feed_item", id: message!.item_id } })).code, "placement.target_unavailable");

  // The choices read in the person's language.
  for (const [lang, names] of [["en", ["Form", "Jelly Notes", "Pages", "Presentation"]], ["ja", ["フォーム", "Jelly メモ", "Pages", "プレゼンテーション"]]] as const) {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/locale?lang=${lang}&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${FEED}`)}` }, browser.sessionId));
    await browser.surfaceReady(FEED);
    await waitFor("document.querySelector('[data-feed-entry-id]')?.checkVisibility()");
    await click("[data-feed-entry-id]");
    await openMore();
    await click("[data-feed-convert]");
    await browser.waitFor(`document.querySelector('${dialog} .placement-choice')`, 10_000);
    const workItem = pageText(lang)("workbench.placement.noun.work-item");
    const choices: { value: string; title: string }[] = await browser.evaluate(`[...document.querySelectorAll('${dialog} .placement-choice')].map(choice => ({ value: choice.querySelector('input').value, title: choice.innerText.trim() }))`);
    assert.equal(choices.find(choice => choice.value === "attach:work_item")?.title, workItem, lang);
    assert.deepEqual(choices.map(choice => choice.title).sort(), [...names, workItem].sort());
  }
});

test("closing the chooser stops the conversion and leaves nothing behind; what a closed dialog could not finish is said on a card", { timeout: 150_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["feed", "pages"], requireChrome: true });
  assert.ok(browser?.localHost, "A dedicated Chrome is required");
  const host = browser.localHost, FEED = builtinPluginUuid("feed"), projectId = browser.projectId!;
  const { source } = await createLocalFeedSourceService(browser.store.db, projectId).register({ kind: "web_query", query: "open-air cinema" });
  createLocalFeedApplication(browser.store.db, undefined, projectId).ingestItem({ source, externalId: "one", title: "露天放映", summary: "", body: "手上有 200 套折叠椅。", url: "https://example.com/valley-cinema",
    occurredAt: new Date().toISOString(), attention: false });
  const reference = molisWorkHostProjectReference({ projectId, databasePath: browser.databasePath }), person = await host.localPersonContext(reference);
  const actions = bindActionClient(host.actionClient(reference), () => person);
  // A station that waits like a model does. It writes only after the platform's own check, as every receiver must.
  const slow = defineWorkflowContentActions({ id: "slow", title: "慢慢写", icon: "note", subject_kind: "slow_note", read_permissions: [], write_permissions: [] });
  const made: string[] = [], events: string[] = [];
  let early = false;
  let heard = Promise.withResolvers<void>();
  const next = async (event: string) => { while (!events.includes(event)) { await heard.promise; } events.length = 0; };
  const tell = (event: string) => { events.push(event); heard.resolve(); heard = Promise.withResolvers<void>(); };
  t.after(host.actionRegistry(reference).registerProvider({ provider: { provider_id: "6b0c5a3e-6b0f-4c39-9b69-0d2f3f0f7a11", title: "慢慢写", kind: "system" }, definitions: Object.values(slow),
    handlers: bindWorkflowContentHandlers(slow, {
      list: () => ({ items: [], next_cursor: null }), read: () => ({ title: "", body: "" }),
      receive: async ({ title, request_id }, caller) => {
        const stopped = new Promise<void>(resolve => caller.signal!.addEventListener("abort", () => resolve(), { once: true }));
        const write = async () => { await caller.beforeEffect(); made.push(request_id); };
        if (early) await write();
        tell("started");
        await stopped;
        try { if (!early) await write(); } finally { tell("ended"); }
        return { subject: { kind: "slow_note", id: request_id }, title };
      },
    }) }));
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${FEED}` }, browser.sessionId));
  await browser.surfaceReady(FEED);
  const { items: [message] } = await actions.invoke(feedContentActions.list, {});
  const dialog = "dialog.placement-dialog[open]", cards = "[...document.querySelectorAll('.placement-toast')].map(card => card.innerText)";
  const ask = (name: string, detail: object) => browser.evaluate(`void window.dispatchEvent(new CustomEvent(${JSON.stringify(name)}, { detail: ${JSON.stringify(detail)} }))`);

  const stop = async (close: string) => {
    await ask("molis:placement-convert", { source: { kind: "feed_item", id: message!.item_id } });
    await browser.waitFor(`document.querySelector('${dialog} input[value="station:slow"]')`, 10_000);
    await browser.evaluate(`document.querySelector('${dialog} input[value="station:slow"]').click()`);
    await browser.click(`${dialog} [data-placement-confirm]`);
    await next("started");
    if (close === "cancel") await browser.click(`${dialog} .placement-dialog-foot .mw-btn--secondary`);
    else for (const type of ["keyDown", "keyUp"]) await browser.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, browser.sessionId);
    await browser.waitFor("!document.querySelector('dialog.placement-dialog')", 10_000);
    await next("ended");
  };
  for (const close of ["cancel", "escape"]) {
    await stop(close);
    assert.deepEqual(made, [], close);
    assert.deepEqual(await browser.evaluate<string[]>(cards), [], "stopping it is what the person asked for: " + close);
  }
  const { associations } = await actions.invoke({ ...placementActions.describe, provider_id: PLACEMENT_PROVIDER_ID }, { object: { kind: "feed_item", id: message!.item_id, project_id: projectId } });
  assert.deepEqual(associations, []);

  // Stopped when the receiver had already made it: the person is told to look for it.
  early = true;
  await stop("cancel");
  assert.equal(made.length, 1);
  await browser.waitFor("document.querySelector('.placement-toast--error')?.checkVisibility()", 10_000);
  const told = await browser.evaluate<string[]>(cards);
  assert.equal(told.length, 1, "and the stops before it said nothing: " + told.join());
  assert.match(told[0]!, /请先到目标位置核对/u);
  await browser.evaluate("document.querySelectorAll('.placement-toast').forEach(card => card.remove())");

  // A copy does not follow the dialog. It fails after the person closed it, and they still learn of it.
  const { subject } = await actions.invoke(pagesContentActions.create!, { title: "场地清单" });
  await browser.evaluate(`{ const real = window.fetch; window.fetch = (url, init) => String(url).includes("/api/placement/copy")
    ? new Promise(answer => { window.failCopy = () => answer(new Response(JSON.stringify({ error: { code: "actions.unavailable", message: "x" } }), { status: 409, headers: { "content-type": "application/json" } })); }) : real(url, init); }`);
  await ask("molis:placement-request", { object: subject, action: "copy" });
  await browser.waitFor(`document.querySelector('${dialog} .placement-choice')`, 10_000);
  await browser.click(`${dialog} [data-placement-confirm]`);
  await browser.waitFor("typeof window.failCopy === 'function'", 10_000);
  await browser.click(`${dialog} .placement-dialog-foot .mw-btn--secondary`);
  await browser.waitFor("!document.querySelector('dialog.placement-dialog')", 10_000);
  await browser.evaluate("window.failCopy()");
  await browser.waitFor("document.querySelector('.placement-toast--error')?.checkVisibility()", 10_000);
  assert.match((await browser.evaluate<string[]>(cards)).join(), /暂时无法处理/u);
});

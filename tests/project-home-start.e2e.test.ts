import assert from "node:assert/strict";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import test from "node:test";

import { mkdir, writeFile } from "node:fs/promises";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { createProject, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { waitForHomeRow } from "./fixtures/home-rows.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";


test("The project button holds settings and the account, and opens settings in the stage", { timeout: 45_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const {command,sessionId,evaluate,navigate,click,origin,projectId,waitFor}=browser;
  const directory = reviewEvidenceUrl("home-footer-quotes/");
  await mkdir(directory,{recursive:true});
  await command("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]},sessionId);
  await command("Network.setCookie",{name:"molis_work_locale",value:"en",url:origin},sessionId);
  await navigate(()=>command("Page.navigate",{url:origin+"/projects/"+projectId+"/"},sessionId));
  await waitFor("document.body.dataset.desktopSurface==='home'");
  assert.equal(await evaluate("document.querySelector('.personal-account-copy strong').textContent"), "Not signed in");
  assert.equal(await evaluate("document.querySelector('.personal-account-copy small').textContent"), "Local space");
  assert.equal(await evaluate("document.querySelector('.personal-account').disabled"), false);
  await waitFor("document.querySelector('.personal-account').getAttribute('aria-controls') === 'mw-account-menu'");
  assert.equal(await evaluate("document.querySelector('[data-unified-account-link]').disabled"), false);
  assert.equal(await evaluate("document.querySelector('[data-unified-account-link]').getAttribute('aria-label')"), "Molis account");
  for(const width of [761,760,600,390]){
    await command("Emulation.setDeviceMetricsOverride",{width,height:844,deviceScaleFactor:1,mobile:width<=600},sessionId);
    for(const theme of ["light","dark"]){
      await evaluate(`document.documentElement.dataset.resolvedTheme=${JSON.stringify(theme)}`);
      // The person rides with the project: capabilities, settings and the account open from the round button at the top bar's end.
      await evaluate("document.querySelector('.titlebar-end [data-project-menu]').open=true");
      await waitFor("getComputedStyle(document.querySelector('.personal-account')).color===getComputedStyle(document.querySelector('.navigator-project-manage')).color");
      await evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
      const metrics=await evaluate<any>(`(()=>{const account=document.querySelector('.personal-account'),avatar=account.querySelector('.personal-account-avatar'),icon=avatar.querySelector('svg'),popover=account.closest('.navigator-project-menu-popover'),button=document.querySelector('.titlebar-end .navigator-project-selector');const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height}};return {avatar:rect(avatar),icon:rect(icon),account:rect(account),popover:rect(popover),button:rect(button),copyDisplay:getComputedStyle(account.querySelector('.personal-account-copy')).display,name:account.querySelector('strong').getBoundingClientRect().width,decoration:getComputedStyle(account).textDecorationLine}})()`);
      assert.notEqual(metrics.copyDisplay,"none",width+theme+": the account shows its name and space");
      assert.ok(metrics.name>0,width+theme+": the name is readable");
      assert.equal(metrics.decoration,"none",width+theme);
      assert.ok(await evaluate("Boolean(document.querySelector('[data-plugin-id=settings]').closest('.titlebar-end [data-project-menu] [data-personal-menu]'))"),width+theme+": settings live under the project button");
      assert.ok(Math.abs(metrics.avatar.x+metrics.avatar.width/2-metrics.icon.x-metrics.icon.width/2)<1,width+theme+": avatar centered horizontally");
      assert.ok(Math.abs(metrics.avatar.y+metrics.avatar.height/2-metrics.icon.y-metrics.icon.height/2)<1,width+theme+": avatar centered vertically");
      assert.ok(metrics.popover.x>=0 && metrics.popover.right<=width && metrics.popover.y>=0,width+theme+": the menu stays on screen");
      // Since WLN-16 the project button ends the top bar (specs/work-line「顶条」), so its menu drops below it.
      assert.ok(metrics.popover.y>=metrics.button.bottom,width+theme+": the menu opens below the button, never over it");
      // The project menu's rows are menu rows: 30–36px on a desktop, 44px targets at phone width (W2-18 decision 10, DESIGN.md
      // "Focus and accessibility": what the bar opens is 44px on a phone or with a coarse pointer).
      const [low,high]=width<=600?[44,44]:[30,36];
      assert.ok(metrics.account.height>=low && metrics.account.height<=high,width+theme+": the account is one menu row like the others ("+low+"–"+high+"px) "+metrics.account.height);
      const shot=await command<{data:string}>("Page.captureScreenshot",{format:"png",captureBeyondViewport:false},sessionId);
      await writeFile(new URL("footer-"+width+"-"+theme+".png",directory),Buffer.from(shot.data,"base64"));
      await evaluate("document.querySelector('.titlebar-end [data-project-menu]').open=false");
    }
  }
  await command("Emulation.setDeviceMetricsOverride",{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
  await evaluate("dispatchEvent(new Event('resize'))");
  await evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
  // From 960px who you are, the Molis account, 插件 and 设置 are in the foot's account bar, and 项目设置 in the first place's list
  // (POLISH-05 as rewritten, POLISH-71): the strip's right end has no project.
  await click(".bar-account [data-account-link]");
  await waitFor("!document.querySelector('#mw-account-menu').hidden");
  assert.equal(await evaluate("location.pathname"), "/projects/"+projectId+"/");
  // WORK-03 / T01-ACCOUNT-ENTRY-01: the enabled account entry opens in place and can return to this project.
  await click("#mw-account-menu [data-unified-account-link]");
  await waitFor("!!document.querySelector('.account-dialog[open] .account-form')");
  assert.equal(await evaluate("document.querySelector('#account-title').textContent"), "Molis account");
  assert.equal(await evaluate("location.pathname"), "/projects/"+projectId+"/");
  await click(".account-dialog > button");
  await waitFor("!document.querySelector('.account-dialog')");
  assert.equal(await evaluate("document.activeElement === document.querySelector('.bar-account [data-account-link]')"), true, "the focus goes back to the avatar that opened the account menu");
  await click(".bar-account [data-plugin-id=settings]");
  await waitFor("document.querySelector('#shell-directory-pane').dataset.desktopDirectory==='settings' && document.querySelector('#shell-directory-pane').getBoundingClientRect().width>80 && document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='settings' && document.querySelector('[data-work-surface=settings] [data-theme-option=dark]')");
  assert.equal(await evaluate("location.pathname"), "/projects/"+projectId+"/");
  assert.equal(await evaluate("document.body.classList.contains('settings-page')"), false);
  assert.equal(await evaluate("document.querySelector('.bar-account [data-plugin-id=settings]').getAttribute('aria-current')"), "page");
  assert.equal(await evaluate("!!document.querySelector('[data-directory-panel=settings] [data-theme-option=dark]')"), false);
  await evaluate("document.querySelector('[data-work-surface=settings] [data-theme-option=dark]').click()");
  await waitFor("document.documentElement.dataset.resolvedTheme==='dark'");
  await click("[data-plugin-id=goals]");
  await waitFor("document.querySelector('#shell-directory-pane').dataset.desktopDirectory==='root' && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty') && !document.querySelector('[data-tab-workspace]').dataset.exclusive");
  assert.equal(await evaluate("document.querySelector('.bar-account [data-plugin-id=settings]').hasAttribute('aria-current')"), false);
  await click("[data-top-corner-list] [data-directory-open=project-settings]");
  await waitFor("document.querySelector('#shell-directory-pane').dataset.desktopDirectory==='project-settings' && document.querySelector('#shell-directory-pane').getBoundingClientRect().width>80 && document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings' && document.querySelector('[data-work-surface=project-settings] [data-project-rename]') && !document.body.dataset.navigationPending");
  assert.equal(await evaluate("location.pathname"), "/projects/"+projectId+"/");
  assert.equal(await evaluate("document.body.classList.contains('settings-page')"), false);
  assert.equal(await evaluate("document.querySelector('[data-top-corner-list] [data-directory-open=project-settings]').getAttribute('aria-current')"), "page");
  assert.equal(await evaluate("document.querySelector('.bar-account [data-plugin-id=settings]').hasAttribute('aria-current')"), false);
  await click('[data-directory-panel=project-settings] [data-settings-section="guidance"]');
  await waitFor("!!document.querySelector('[data-work-surface=project-settings] [data-guidance-form]')");
  await click("[data-plugin-id=goals]");
  await waitFor("document.querySelector('#shell-directory-pane').dataset.desktopDirectory==='root' && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty') && !document.querySelector('[data-tab-workspace]').dataset.exclusive");
  assert.equal(await evaluate("document.querySelector('.navigator-project-settings').hasAttribute('aria-current')"), false);
});

const endpoint = "/api/host/surface-home";
// The margin of the first page: where its facts were read from. It is drawn with every composed home.
const homeSources = '[data-work-surface="home"] [data-home-sources]';
/** A plugin's own "start" on its row of the start page under ＋ (specs/screen-polish §八之二, POLISH-83). */
const startOf = (plugin: string) => '[data-plugin-picker-popover] .plugin-rail-tile[data-plugin-tile="' + plugin + '"] [data-rail-start]';
const homeRow = (kind: string, id: string) => '[data-home-subject-kind="' + kind + '"][data-home-subject-id="' + id + '"]';
const visible = (selector: string) => '!!document.querySelector(' + JSON.stringify(selector) + ')?.checkVisibility()';

test("WBR-24: Home opens the exact original Inbox item, Feed source, and a newly created Coding session", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null);
  if (!b) return;
  const { projectId, store } = b;
  assert.ok(projectId);
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, projectId);
  const active = sources.register({ kind: "research_library", repository: "molis-ai/research-library", research_source: "home-navigation" }).source;
  const source = feed.sources.upsert({ ...active, status: "error", last_error_code: "source_offline" });
  const material = feed.ingestItem({ source, externalId: "home-navigation", title: "The original material", summary: "Source metadata",
    occurredAt: new Date().toISOString(), attention: false }).item;
  const entry = feed.ensureInboxEntryForFeedItem(projectId, material.item_id, "manual").entry;
  // Home and the Inbox name an entry by its owner's key (the owner plugin's UUID and the entry's id).
  const entryKey = attentionEntryKey(entry);
  const inbox = await pluginFrameBrowser(t, b, "inbox"), sourceView = await pluginFrameBrowser(t, b, "sources"),
    coding = await pluginFrameBrowser(t, b, "coding"), feedView = await pluginFrameBrowser(t, b, "feed");
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + projectId + "/" }, b.sessionId));
  const open = async (selector: string) => {
    await b.waitFor(visible(selector), 15_000);
    await b.click(selector);
  };
  // The project home is a row of the list under the top strip's first place (§4「底栏第十三版」第 1 条).
  const home = async () => { await open('[data-top-corner-toggle]'); await b.click('[data-corner-home]'); };
  // Each owner answers the home under one budget; a slow one shows 重试, which openRow presses as a person would (fixtures/home-rows.ts).
  // The page opens with the latest few rows; the rest are one press away, in place (「另有 N 件」).
  const more = '[data-work-surface=home] [data-home-control="more"]', peekOpen = '[data-home-peek] [data-presentation-action$=":peek-open"]';
  const openRow = async (selector: string, owner: string) => {
    await b.waitFor(visible(homeSources), 15_000);
    if (!await b.evaluate<boolean>(visible(selector)) && await b.evaluate<boolean>(visible(more))) await b.click(more);
    await waitForHomeRow(b, selector, builtinPluginUuid(owner)); await b.click(selector);
    // A row's name opens the object: through its peek when the owner declares one, whose own "open" goes on to the owner's page.
    await b.waitFor(`${visible(peekOpen)} || !${visible(homeSources)}`, 15_000);
    if (await b.evaluate<boolean>(visible(peekOpen))) await b.click(peekOpen);
  };
  await openRow(homeRow("inbox_entry", entryKey) + ' .mw-presentation__row-title', "inbox");
  await inbox.waitFor(`document.querySelector('[data-inbox-detail="${entryKey}"]')?.hidden === false`);
  await home();
  await openRow(homeRow("source", source.source_id) + ' .mw-presentation__row-title', "feed");
  await sourceView.waitFor(`document.querySelector('[data-source-detail="${source.source_id}"]')?.hidden === false`);
  assert.equal(await b.evaluate("document.querySelectorAll('[data-tab-id][data-plugin=sources]').length"), 0);
  await home();
  await openRow(homeRow("feed_item", material.item_id) + ' .mw-presentation__row-title', "feed");
  await feedView.waitFor(`document.querySelector('[data-feed-detail="${material.item_id}"][data-feed-detail-read=read]')`);
  await home();
  const sessions = async () => (await b.web.post<SurfaceHomeDisplay>("/projects/" + projectId + endpoint, {})).display.rows
    .filter(row => row.subject.kind === "coding_session").map(row => row.subject.id);
  const before = await sessions();
  // The first page does not start work: a plugin's own "start" is on its row of the start page under ＋ (POLISH-83).
  assert.equal(await b.evaluate("document.querySelectorAll('[data-work-surface=home] [data-home-control*=\":start:\"]').length"), 0);
  // From here on is "since the last visit": the session begun next is what is new on the first page afterwards.
  const mark = new Date().toISOString();
  await b.click('[data-plugin-picker-toggle]');
  await open(startOf("coding"));
  // Coding takes the workbench bar's one input (batch 11): the new session is current in its frame and the bar's box takes words.
  await coding.waitFor("!!document.querySelector('[data-coding-session][aria-current=true]')");
  await b.waitFor(CODING_OPEN);
  const selected = await coding.evaluate<string>("document.querySelector('[data-coding-session][aria-current=true]').dataset.codingSession");
  assert.deepEqual((await sessions()).filter(id => !before.includes(id)), [selected]);

  // POLISH-77: back on the first page after something new. What is new since the last visit is listed; the rest is one press away
  // under 「更早」, and the new rows stay where they are when it opens — two lists of one section, each with its own rows.
  await b.evaluate(`(() => { const key = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).find(name => name?.startsWith('molis-work-home-seen:')); localStorage.setItem(key, ${JSON.stringify(mark)}); })()`);
  await home();
  const session = homeRow("coding_session", selected), less = '[data-work-surface=home] [data-home-control="less"]';
  await b.waitFor(`${visible(session)} && ${visible(more)}`, 15_000);
  const lists = () => b.evaluate<{ fresh: string[]; earlier: string[]; divider: boolean; focus: string | null }>(`(() => {
    const ids = part => [...document.querySelectorAll('[data-work-surface=home] [data-home-group="since"] [data-home-rows="' + part + '"] [data-home-row]')].map(node => node.getAttribute('data-home-subject-id'));
    return { fresh: ids('fresh'), earlier: ids('earlier'), divider: Boolean(document.querySelector('[data-work-surface=home] [data-home-earlier]')), focus: document.activeElement?.getAttribute('data-home-control') ?? null };
  })()`);
  const closed = await lists();
  assert.ok(closed.fresh.includes(selected) && !closed.fresh.includes(entryKey), `only what is new is listed first: ${closed.fresh}`);
  assert.deepEqual([closed.earlier, closed.divider], [[], false]);
  await b.click(more);
  await b.waitFor(visible(less), 10_000);
  const opened = await lists();
  assert.deepEqual(opened.fresh, closed.fresh, "the new rows stay as they were");
  assert.ok(opened.divider && opened.earlier.includes(entryKey) && !opened.earlier.some(id => opened.fresh.includes(id)), `the earlier ones are under their own word, each object once: ${opened.earlier}`);
  assert.equal(opened.focus, "less", "the focus stays on the key that was pressed");
  await b.click(less);
  await b.waitFor(visible(more), 10_000);
  assert.deepEqual(await lists(), { ...closed, focus: "more" });
});

test("WBR-21 QHR-01 QEA-164: a real background Home refresh keeps the current row, newer values win, and another project is isolated", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null);
  if (!b) return;
  const first = await createProject(b.web, "Refresh source"), second = await createProject(b.web, "Another Home view");
  for (const id of [first.project_id, second.project_id]) {
    await b.web.post(`/api/settings/projects/${id}/plugins`, { plugin_id: "goals", expected_revision: await projectPluginRevision(b.web, id) });
  }
  const project = (id: string) => "/projects/" + id;
  const go = (id: string) => b.navigate(() => b.command("Page.navigate", { url: b.origin + project(id) + "/" }, b.sessionId));
  const add = (id: string, title: string) => b.web.post<{ goal: { goal_id: string } }>(project(id) + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals",
    { title, idempotency_key: title });
  const goal = (id: string) => homeRow("goal", id) + ' .mw-presentation__row-title';
  await go(first.project_id);
  const kept = (await add(first.project_id, "Keep the focused row")).goal.goal_id;
  await go(first.project_id);
  const status = "document.querySelector('[data-home-status]')";
  await b.waitFor(`${visible(goal(kept))} && !${status}.textContent.trim()`);
  await b.evaluate(`(() => {
    const original = window.fetch, row = document.querySelector(${JSON.stringify(goal(kept))});
    row.focus();
    window.homeProbe = { row, top: row.getBoundingClientRect().top, requests: 0 };
    const held = new Promise(resolve => { window.homeProbe.release = resolve; });
    window.fetch = async (url, options) => {
      const first = String(url).endsWith(${JSON.stringify(endpoint)}) && ++window.homeProbe.requests === 1;
      const response = await original(url, options);
      if (first) { window.homeProbe.signal = options.signal; window.homeProbe.first = await response.clone().json(); await held; }
      return response;
    };
  })()`);
  const announce = async () => {
    const { observed_event_cursor: cursor } = await b.web.get<{ observed_event_cursor: number }>(project(first.project_id) + "/api/board/cursor");
    await b.evaluate(`document.dispatchEvent(new CustomEvent("molis-work:attention", {detail:{board_cursor:${cursor}}}))`);
  };
  const early = (await add(first.project_id, "An earlier Home response")).goal.goal_id;
  await announce();
  let later: string;
  try {
    await b.waitFor("!!window.homeProbe.first");
    assert.equal(await b.evaluate(`homeProbe.first.display.rows.some(row=>row.subject.id===${JSON.stringify(early)})`), true);
    assert.equal(await b.evaluate("homeProbe.row.isConnected && document.activeElement === homeProbe.row"), true);
    assert.deepEqual(await b.evaluate(`({ caption: ${status}.textContent.trim(),
      moved: Math.abs(homeProbe.row.getBoundingClientRect().top - homeProbe.top) > 0.5 })`),
      { caption: "", moved: false }, "the background read stays quiet and does not move the focused row");
    later = (await add(first.project_id, "A newer Home response")).goal.goal_id;
    await announce();
    await b.waitFor(visible(goal(later)), 15_000);
    assert.equal(await b.evaluate("homeProbe.signal.aborted"), true, "the superseded request was cancelled");
    assert.equal(await b.evaluate("homeProbe.row.isConnected && document.activeElement === homeProbe.row"), true, "unchanged row stays put");
  } finally { await b.evaluate("homeProbe.release()"); }
  await b.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  assert.equal(await b.evaluate(visible(goal(later))), true, "the older real reply did not replace the newer one");
  await b.evaluate(`(() => {
    const original = window.fetch;
    let failNext = true;
    const held = new Promise(resolve => { homeProbe.releaseRetry = resolve; });
    window.fetch = async (url, options) => {
      if (!String(url).endsWith(${JSON.stringify(endpoint)})) return original(url, options);
      if (failNext) { failNext = false; return new Response(null, { status: 503 }); }
      const response = await original(url, options);
      homeProbe.retryStarted = true;
      await held;
      return response;
    };
  })()`);
  const recovered = (await add(first.project_id, "A Home response after retry")).goal.goal_id;
  await announce();
  const retry = '[data-home-status] [data-home-control="refresh"]';
  try {
    await b.waitFor(visible(retry));
    assert.equal(await b.evaluate(`${status}.querySelector('p').textContent`), "暂时读不到首页");
    assert.equal(await b.evaluate(visible(goal(later))), true, "a temporary read failure keeps the current rows");
    await b.click(retry);
    await b.waitFor("homeProbe.retryStarted");
    assert.equal(await b.evaluate(`${status}.textContent.trim()`), "正在更新…", "an explicit retry reports progress");
  } finally { await b.evaluate("homeProbe.releaseRetry()"); }
  await b.waitFor(`${visible(goal(recovered))} && !${status}.textContent.trim()`);
  await go(second.project_id);
  await b.waitFor(visible(homeSources));
  assert.equal(await b.evaluate("document.querySelectorAll('[data-home-row]').length"), 0);
});

test("SCS-11 POLISH-83: a start pressed on the start page in an older focused split cannot open Goals in the other pane", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null);
  if (!b) return;
  const otherGoals = await pluginFrameBrowser(t, b, "goals", undefined, '[data-tab-pane][data-e2e-other] iframe[data-plugin-frame="goals"]');
  const start = startOf("goals");
  const go = () => b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
  await b.setViewport(1440, 960);
  await go();
  await b.click('[data-plugin-strip] [data-plugin-id="goals"]');
  await b.click('[data-layout-open]');
  await b.click('[data-layout-split="right"]');
  await b.waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  await b.click('[data-corner-home]');
  const homePane = "[...document.querySelectorAll('[data-tab-pane]')].find(p=>p.querySelector('[data-work-surface=home]:not([hidden])'))";
  await b.waitFor(`!!${homePane}`);
  await b.click('[data-plugin-picker-toggle]');
  await b.waitFor(visible(start));
  const from = await b.evaluate<string>(`${homePane}.dataset.tabPane`);
  const other = await b.evaluate<string>(`(() => { const pane = [...document.querySelectorAll('[data-tab-pane]')].find(pane=>pane.dataset.tabPane!==${JSON.stringify(from)}); pane.dataset.e2eOther = 'true'; return pane.dataset.tabPane; })()`);
  const otherTab = '[data-tab-pane="' + other + '"] [data-tab-id][data-plugin="goals"]';
  await b.evaluate(`(() => {
    const previous=window.fetch;
    const held=new Promise(resolve=>{window.releaseOldHomeClick=resolve});
    window.fetch=async (url, options)=>{
      const response=await previous(url, options);
      if(String(url).endsWith(${JSON.stringify(endpoint + "/click")})){ window.oldHomeClick=await response.clone().json(); await held; }
      return response;
    };
    document.querySelector(${JSON.stringify(start)}).click();
  })()`);
  try {
    await b.waitFor("window.oldHomeClick?.selection?.panel === 'create-dialog'");
    await b.click(otherTab);
    await b.waitFor(`document.querySelector('[data-tab-pane="${other}"]').classList.contains('is-focused')`);
  } finally { await b.evaluate("releaseOldHomeClick()"); }
  await b.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  assert.equal(await b.evaluate(`${homePane}?.dataset.tabPane`), from, "the stale reply did not navigate its own Home pane either");
  assert.equal(await b.evaluate("!document.querySelector('[data-create-dialog]')?.open"), true);
  assert.equal(await otherGoals.evaluate("!document.querySelector('[data-create-dialog]')?.open"), true);
});

test("WBR-21: the retired website shortcut entry does not delete its saved data", { timeout: 45_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null);
  if (!b) return;
  const key = "molis-work:home-shortcuts:" + b.projectId, saved = '[{"id":"website","name":"Existing link","url":"https://example.com/"}]';
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
  await b.evaluate(`localStorage.setItem(${JSON.stringify(key)},${JSON.stringify(saved)})`);
  await b.reloadPage();
  await b.waitFor(visible(homeSources));
  assert.equal(await b.evaluate(`localStorage.getItem(${JSON.stringify(key)})`), saved);
  assert.equal(await b.evaluate("document.querySelector('[data-home-shortcut-add], [data-home-shortcut-link], [data-home-day]') === null"), true);
});
